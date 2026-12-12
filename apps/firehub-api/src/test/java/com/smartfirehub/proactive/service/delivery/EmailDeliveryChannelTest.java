package com.smartfirehub.proactive.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.util.StringUtils.countOccurrencesOf;

import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.proactive.service.PdfExportService;
import com.smartfirehub.proactive.service.ProactiveJobService;
import com.smartfirehub.proactive.service.ProactiveReportExportPolicy;
import com.smartfirehub.proactive.service.ProactiveReportExportPolicy.BlockReason;
import com.smartfirehub.proactive.service.ProactiveReportExportPolicy.Kind;
import com.smartfirehub.proactive.service.ReportRenderUtils;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.settings.service.SmtpFailureMessages;
import com.smartfirehub.settings.service.SmtpFailureMessages.MaskedSmtpException;
import com.smartfirehub.settings.service.SmtpMailSenders;
import com.smartfirehub.user.dto.UserResponse;
import jakarta.mail.MessagingException;
import jakarta.mail.Multipart;
import jakarta.mail.Part;
import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;
import jakarta.mail.internet.MimeUtility;
import java.io.ByteArrayOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Properties;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockedStatic;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.test.util.ReflectionTestUtils;
import org.thymeleaf.context.IContext;
import org.thymeleaf.spring6.SpringTemplateEngine;

/**
 * EmailDeliveryChannel 단위 테스트. Spring 컨텍스트 없이 순수 Mockito로 실행한다. 통합 테스트로 돌리면 테스트마다 Hikari 풀이 생성되어
 * Postgres `too many clients` 에러를 유발하므로, 의존성 전부 Mock으로 충분한 이 테스트는 단위 테스트 범주로 유지한다.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class EmailDeliveryChannelTest {

  @Mock private SettingsService settingsService;
  @Mock private ActiveRecipientResolver recipientResolver;
  @Mock private SpringTemplateEngine templateEngine;
  @Mock private ReportRenderUtils reportRenderUtils;
  @Mock private PdfExportService pdfExportService;
  @Mock private ProactiveJobExecutionRepository executionRepository;
  @Mock private ProactiveReportExportPolicy exportPolicy;

  @InjectMocks private EmailDeliveryChannel emailDeliveryChannel;

  /**
   * SMTP 팩토리 정적 mock(WD-676) — 실제 SMTP 없이 발송 성공·실패를 정한다. 예전 테스트는 「실제 SMTP 가 없어 내부에서 잡힌다」에 기댔는데, 이제
   * 한 통도 못 보내면 예외라 기본은 성공하는 mock sender 를 돌려준다.
   */
  private MockedStatic<SmtpMailSenders> smtpFactory;

  private JavaMailSenderImpl mailSender;

  @BeforeEach
  void mockSmtpFactory() {
    mailSender = mock(JavaMailSenderImpl.class);
    when(mailSender.createMimeMessage())
        .thenAnswer(inv -> new MimeMessage(Session.getInstance(new Properties())));
    smtpFactory = mockStatic(SmtpMailSenders.class);
    smtpFactory.when(() -> SmtpMailSenders.create(any())).thenReturn(mailSender);
  }

  @AfterEach
  void closeSmtpFactory() {
    smtpFactory.close();
  }

  @BeforeEach
  void setup() {
    // 기본값: 워크스페이스 SMTP 미설정 — #712 이후 getSmtpConfig 는 미설정이면 빈 맵을 준다.
    when(settingsService.getSmtpConfig()).thenReturn(Map.of());
    // Default: return empty lists so deliver() doesn't NPE when SMTP is configured
    when(reportRenderUtils.buildTemplateSections(any())).thenReturn(List.of());
    when(reportRenderUtils.renderChartImages(any())).thenReturn(List.of());
  }

  private ProactiveResult makeResult() {
    return new ProactiveResult("Test Report", List.of(), null, null, null, null);
  }

  private ProactiveJobResponse makeJob(Long userId, Map<String, Object> config) {
    return new ProactiveJobResponse(
        1L,
        userId,
        null,
        null,
        "Test Job",
        "prompt",
        "0 9 * * *",
        "Asia/Seoul",
        true,
        null,
        config,
        null,
        null,
        null,
        null,
        null);
  }

  private UserResponse makeUser(Long id, String name, String email) {
    return new UserResponse(id, "user" + id, email, name, true, null);
  }

  /**
   * 빈 호스트는 <b>조용한 건너뛰기가 아니라 예외</b>다(#390 item 5).
   *
   * <p>예전 이름은 {@code deliver_smtpNotConfigured_skips} 였고 "정상 반환한다"를 계약처럼 말했다. 그런데 정상 반환은 호출부({@code
   * ProactiveJobAsyncRunner})가 EMAIL 을 {@code deliveredChannels} 에 담아 <b>실행 기록에 "전달됨"으로 남기는</b> 것을
   * 뜻한다 — 한 통도 안 나갔는데. 같은 상태에서 {@code EmailChannel} 은 {@code PermanentFailure} 를 돌려주므로 두 소비자의 가시성이
   * 어긋나 있었다.
   *
   * <p><b>흔한 상태다.</b> #712 로 SMTP 가 워크스페이스 전용이 되어, 자기 SMTP 를 등록하지 않은 <b>모든 워크스페이스</b>가 여기를 지난다(플랫폼
   * 폴백 없음). 그래서 예외 문구가 등록 위치 (관리 › 설정 › 이메일 탭)를 안내하는지까지 본다.
   */
  @Test
  void deliver_smtpNotConfigured_throwsSoRunnerDoesNotRecordDelivery() {
    Map<String, Object> config = Map.of("channels", List.of("EMAIL"));
    ProactiveJobResponse job = makeJob(1L, config);

    assertThatThrownBy(
            () ->
                emailDeliveryChannel.deliver(
                    job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L)))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("SMTP 서버가 설정되지 않아")
        .hasMessageContaining("관리 › 설정 › 이메일 탭");

    // 던지기 전에 아무 일도 하지 않는다 — 수신자 조회조차 가지 않는다.
    verify(recipientResolver, never()).activeUsers(any());
  }

  @Test
  void deliver_noRecipients_defaultsToJobOwner() {
    // SMTP configured, no recipientUserIds -> falls back to job owner
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(recipientResolver.activeUsers(List.of(1L)))
        .thenReturn(List.of(makeUser(1L, "Owner", "owner@example.com")));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of())));
    ProactiveJobResponse job = makeJob(1L, config);

    // mock sender 로 보낸다(WD-676 — 실제 SMTP 실패를 삼키던 동작에 기대지 않는다)
    emailDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    // Verify owner email was resolved
    verify(recipientResolver).activeUsers(List.of(1L));
  }

  /** WD-767: 출처 미확인 수치가 있으면 이메일 summary 템플릿 변수에 경고 한 줄이 포함된다. */
  @Test
  void deliver_미확인수치가_있으면_summary변수에_경고를_포함한다() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(recipientResolver.activeUsers(List.of(1L)))
        .thenReturn(List.of(makeUser(1L, "Owner", "owner@example.com")));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(reportRenderUtils.markdownToHtml(anyString())).thenReturn("<p/>");
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of())));
    ProactiveResult result =
        new ProactiveResult(
            "Test Report",
            List.of(),
            null,
            null,
            "요약",
            new ProactiveResult.NumberCheck(true, List.of(), 3));

    emailDeliveryChannel.deliver(
        makeJob(1L, config), 1L, result, DeliveryAudienceFixtures.visibleFor(1L));

    verify(reportRenderUtils).markdownToHtml("⚠ 출처를 확인하지 못한 수치 3개가 있습니다 — 실행 결과 화면에서 확인하세요.\n\n요약");
  }

  @Test
  void deliver_withRecipientUserIds_loadsEachUserEmail() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(recipientResolver.activeUsers(List.of(10L, 20L)))
        .thenReturn(
            List.of(
                makeUser(10L, "Alice", "alice@example.com"),
                makeUser(20L, "Bob", "bob@example.com")));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(10, 20),
                    "recipientEmails", List.of())));
    ProactiveJobResponse job = makeJob(99L, config);

    // mock sender 로 두 사람에게 보낸다
    emailDeliveryChannel.deliver(
        job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L, 10L, 20L));
    verify(mailSender, times(2)).send(any(MimeMessage.class));

    verify(recipientResolver).activeUsers(List.of(10L, 20L));
    // owner should NOT be looked up (recipients specified)
    verify(recipientResolver, never()).activeUsers(List.of(99L));
  }

  @Test
  void deliver_withRecipientEmails_usesExternalEmailsDirectly() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of("external@example.com"))));
    ProactiveJobResponse job = makeJob(99L, config);

    emailDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    // 외부 메일만 지정 — 작업 주인으로 대체하지 않는다
    verify(recipientResolver, never()).activeUsers(List.of(99L));
  }

  /** WD-1471: 채널 type 이 소문자("email")로 저장돼도 외부 주소 설정을 찾아 작업 주인 대체 없이 그 주소로 보낸다. */
  @Test
  void deliver_lowercaseChannelType_sendsToExternalAddress() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "email",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of("ext@x.com"))));
    ProactiveJobResponse job = makeJob(99L, config);

    emailDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    // 소문자 type 이어도 설정을 찾으므로 작업 주인(99)으로 대체하지 않는다
    verify(recipientResolver, never()).activeUsers(List.of(99L));
    // 외부 주소 한 곳으로 실제로 한 통이 나갔는지(대체 없음만으로는 발송 여부를 알 수 없다)
    verify(mailSender, times(1)).send(any(MimeMessage.class));
  }

  /**
   * WD-172: 지정한 사용자 수신자가 모두 정지·제거돼 받을 사람이 없으면, 작업 주인에게 대신 보내지 않고 예외를 던진다 — 정상 반환이면 실행 기록에 「이메일로
   * 전달됨」이 거짓으로 남는다.
   */
  @Test
  void deliver_allRecipientsUnreachable_throwsInsteadOfFallingBackToOwner() {
    when(settingsService.getSmtpConfig())
        .thenReturn(Map.of("smtp.host", "smtp.example.com", "smtp.port", "587"));
    when(recipientResolver.activeUsers(List.of(10L))).thenReturn(List.of());

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(10),
                    "recipientEmails", List.of())));
    ProactiveJobResponse job = makeJob(99L, config);

    assertThatThrownBy(
            () ->
                emailDeliveryChannel.deliver(
                    job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L)))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("받을 수 있는 수신자가 없습니다");
    verify(recipientResolver, never()).activeUsers(List.of(99L));
    verify(templateEngine, never()).process(anyString(), any(IContext.class));
  }

  @Test
  void deliver_withMixedRecipients_combinesBoth() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(recipientResolver.activeUsers(List.of(10L)))
        .thenReturn(List.of(makeUser(10L, "Alice", "alice@example.com")));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(10),
                    "recipientEmails", List.of("external@example.com"))));
    ProactiveJobResponse job = makeJob(99L, config);

    emailDeliveryChannel.deliver(
        job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L, 10L));

    // Registered user resolved
    verify(recipientResolver).activeUsers(List.of(10L));
    // Owner not involved
    verify(recipientResolver, never()).activeUsers(List.of(99L));
  }

  @Test
  void deliver_attaches_pdf_when_attachPdf_is_true() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(pdfExportService.generatePdf(any(ProactiveResult.class), anyString()))
        .thenReturn(new byte[] {1, 2, 3});
    stubExecution(null);

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("pdf@example.com"),
                    "attachPdf",
                    true)));
    ProactiveJobResponse job = makeJob(99L, config);

    emailDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(pdfExportService).generatePdf(any(ProactiveResult.class), anyString());
  }

  /** PDF 첨부 이름에서 /·:·줄바꿈이 정리된다 — 메일 클라이언트가 이름을 자르지 않게 하려는 것이다(WD-1460). */
  @Test
  void deliver_pdf_attachment_name_is_sanitized() throws Exception {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(pdfExportService.generatePdf(any(ProactiveResult.class), anyString()))
        .thenReturn(new byte[] {1, 2, 3});
    stubExecution(null);
    ProactiveResult result =
        new ProactiveResult("매출/비용 분석: 1월\n요약", List.of(), null, null, null, null);

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, result, DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(sentPdfFileName()).isEqualTo("매출_비용 분석_ 1월 요약.pdf");
  }

  /** 제목이 점뿐이라 정리하면 비면 작업 이름으로 첨부 이름을 만든다(WD-1460). */
  @Test
  void deliver_pdf_attachment_name_falls_back_to_job_name() throws Exception {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(pdfExportService.generatePdf(any(ProactiveResult.class), anyString()))
        .thenReturn(new byte[] {1, 2, 3});
    stubExecution(null);
    ProactiveResult result = new ProactiveResult("...", List.of(), null, null, null, null);

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, result, DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(sentPdfFileName()).isEqualTo("Test Job.pdf");
  }

  @Test
  void deliver_skips_pdf_when_attachPdf_is_false() {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host", "smtp.example.com",
                "smtp.port", "587"));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");

    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("nopdf@example.com"),
                    "attachPdf",
                    false)));
    ProactiveJobResponse job = makeJob(99L, config);

    // HTML 리포트 + 첨부 없음 = 요약만 나가는 메일 — 내보낼 전문이 없어 등급 판정(실행 행 조회)도 하지 않는다(WD-1421).
    emailDeliveryChannel.deliver(
        job, 1L, makeHtmlResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(pdfExportService, never()).generatePdf(any(), anyString());
    verify(executionRepository, never()).findById(any());
  }

  /** HTML 리포트가 있는 결과 — 본문에는 요약만, 전문은 PDF·웹으로 가는 경로다. */
  private ProactiveResult makeHtmlResult() {
    return new ProactiveResult("Test Report", List.of(), null, "<html>report</html>", "요약", null);
  }

  /**
   * 첨부를 끈 메일이라도 HTML 리포트가 없으면 섹션 전문이 본문에 실린다 — 정책에 막히면 본문에서도 섹션을 빼고 안내한다(WD-1421 /code-review 지적).
   */
  @Test
  void deliver_noHtmlAndBlocked_omitsSectionsEvenWithoutAttachPdf() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(Optional.of(new BlockReason(Kind.POLICY, "'기밀' 등급 데이터는 내보낼 수 없습니다.")));
    ProactiveJobResponse job = emailJob(false);

    emailDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(reportRenderUtils, never()).buildTemplateSections(any());
    verify(pdfExportService, never()).generatePdf(any(), anyString());
    // 첨부를 끈 메일이라 받지 않은 PDF 를 뺐다고 쓰지 않는다 — 실제로 뺀 본문 상세만 적는다(WD-1421 리뷰 후속).
    assertThat(capturedContentNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 전문(본문 상세)을 메일에 싣지 않았습니다 — '기밀' 등급 데이터는 내보낼 수 없습니다.");
  }

  /** HTML 리포트 + 첨부 요청이면 본문에는 요약만 실리므로 빠지는 것은 PDF 첨부뿐이다 — 문구에 본문 상세를 적지 않는다. */
  @Test
  void deliver_htmlReportWithAttach_noticeNamesOnlyPdf() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(Optional.of(new BlockReason(Kind.POLICY, "'기밀' 등급 데이터는 내보낼 수 없습니다.")));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeHtmlResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 전문(PDF 첨부)을 메일에 싣지 않았습니다 — '기밀' 등급 데이터는 내보낼 수 없습니다.");
  }

  /** 열람 자체가 막힌 등급이면 웹 열람도 막히므로, 웹 링크가 있어도 「웹에서 확인」 문장을 붙이지 않는다(WD-1421 리뷰 후속). */
  @Test
  void deliver_levelBlockedWithBaseUrl_noticeDoesNotMentionWeb() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", "https://hub.example.com");
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(
            Optional.of(
                new BlockReason(Kind.LEVEL, ProactiveJobService.REPORT_LEVEL_BLOCKED_MESSAGE)));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 전문(PDF 첨부·본문 상세)을 메일에 싣지 않았습니다 — 현재 보안 등급으로 열 수 없는 리포트입니다.");
  }

  /**
   * 차단 종류는 문구가 아니라 종류 값으로 가른다(WD-1449) — 종류가 LEVEL 이면 문구가 무엇이든 웹 안내를 붙이지 않고, POLICY 면 문구가 열람 차단 문구와
   * 같아도 웹 안내를 붙인다.
   */
  @Test
  void deliver_levelKindWithArbitraryMessage_noWebHint() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", "https://hub.example.com");
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(Optional.of(new BlockReason(Kind.LEVEL, "열람 권한이 없는 등급입니다")));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 전문(PDF 첨부·본문 상세)을 메일에 싣지 않았습니다 — 열람 권한이 없는 등급입니다.")
        .doesNotContain("웹에서 전체 리포트를 확인하세요");
  }

  @Test
  void deliver_policyKindWithLevelBlockedMessage_keepsWebHint() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", "https://hub.example.com");
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(
            Optional.of(
                new BlockReason(Kind.POLICY, ProactiveJobService.REPORT_LEVEL_BLOCKED_MESSAGE)));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice()).contains("웹에서 전체 리포트를 확인하세요");
  }

  /** 등급을 확인하지 못했을 때도 웹에서 볼 수 있다고 단정하지 않는다 — 웹 문장 없이 확인 실패만 알린다. */
  @Test
  void deliver_unknownLevelWithBaseUrl_noticeDoesNotMentionWeb() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", "https://hub.example.com");
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(executionRepository.findById(1L)).thenReturn(Optional.empty());

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeHtmlResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice())
        .isEqualTo("리포트 보안 등급을 확인하지 못해 리포트 전문(PDF 첨부)을 메일에 싣지 않았습니다.");
  }

  /** 「웹에서 보기」 링크가 있을 때만(app.base-url 설정) 안내 끝에 웹 확인 문장을 붙인다. */
  @Test
  void deliver_blockedWithBaseUrl_noticeMentionsWeb() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", "https://hub.example.com");
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(Optional.of(new BlockReason(Kind.POLICY, "'기밀' 등급 데이터는 내보낼 수 없습니다.")));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice())
        .isEqualTo(
            "보안 등급 정책에 따라 리포트 전문(PDF 첨부·본문 상세)을 메일에 싣지 않았습니다 — '기밀' 등급 데이터는 내보낼 수 없습니다. 웹에서 전체 리포트를 확인하세요.");
  }

  // ── WD-1421: PDF 첨부에 내보내기 정책 적용 ─────────────────────────────────────────

  /** 실행 행을 돌려주도록 stub 한다(securityLevel 만 의미 있음). */
  private void stubExecution(SecurityLevelSummary level) {
    ProactiveJobExecutionResponse exec = mock(ProactiveJobExecutionResponse.class);
    when(exec.securityLevel()).thenReturn(level);
    when(executionRepository.findById(1L)).thenReturn(Optional.of(exec));
  }

  /** EMAIL 채널 하나만 가진 스마트 작업을 만든다(첨부 여부만 다르다). 내보내기 정책 판정 테스트의 공통 입력이다. */
  private ProactiveJobResponse emailJob(boolean attachPdf) {
    return makeJob(
        99L,
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("pdf@example.com"),
                    "attachPdf",
                    attachPdf))));
  }

  /** 보낸 MimeMessage 에 application/pdf 첨부가 있는지 본다. */
  private boolean sentWithPdf() throws Exception {
    ArgumentCaptor<MimeMessage> cap = ArgumentCaptor.forClass(MimeMessage.class);
    verify(mailSender).send(cap.capture());
    cap.getValue().saveChanges();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    cap.getValue().writeTo(out);
    return out.toString(StandardCharsets.ISO_8859_1).contains("application/pdf");
  }

  /** 보낸 MimeMessage 의 application/pdf 첨부 파일 이름을 디코드해 돌려준다(없으면 null). */
  private String sentPdfFileName() throws Exception {
    ArgumentCaptor<MimeMessage> cap = ArgumentCaptor.forClass(MimeMessage.class);
    verify(mailSender).send(cap.capture());
    cap.getValue().saveChanges();
    return findPdfFileName(cap.getValue());
  }

  /** 멀티파트를 재귀로 돌며 application/pdf 파트의 파일 이름을 찾는다(inline 이미지 등 중첩 파트 대응). */
  private String findPdfFileName(Part part) throws Exception {
    if (part.isMimeType("multipart/*")) {
      Multipart mp = (Multipart) part.getContent();
      for (int i = 0; i < mp.getCount(); i++) {
        String name = findPdfFileName(mp.getBodyPart(i));
        if (name != null) {
          return name;
        }
      }
      return null;
    }
    if (part.isMimeType("application/pdf") && part.getFileName() != null) {
      return MimeUtility.decodeText(part.getFileName());
    }
    return null;
  }

  /** 메일 본문 템플릿에 전달된 contentNotice 변수를 캡처해 돌려준다. 리포트 전문 생략 안내 문구 검증용이다. */
  private String capturedContentNotice() {
    ArgumentCaptor<IContext> cap = ArgumentCaptor.forClass(IContext.class);
    verify(templateEngine).process(anyString(), cap.capture());
    return (String) cap.getValue().getVariable("contentNotice");
  }

  @Test
  void deliver_denyLevel_skipsPdfAndAddsNotice() throws Exception {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(Optional.of(new BlockReason(Kind.POLICY, "'기밀' 등급 데이터는 내보낼 수 없습니다.")));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(pdfExportService, never()).generatePdf(any(), anyString());
    assertThat(sentWithPdf()).isFalse();
    assertThat(capturedContentNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 전문(PDF 첨부·본문 상세)을 메일에 싣지 않았습니다 — '기밀' 등급 데이터는 내보낼 수 없습니다.");
  }

  /** 사유가 마침표로 끝나지 않아도(열람 차단 문구) 문장이 깔끔히 이어진다. */
  @Test
  void deliver_reasonWithoutPeriod_appendsPeriod() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L))
        .thenReturn(Optional.of(new BlockReason(Kind.LEVEL, "열람 권한이 없는 등급입니다")));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContentNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 전문(PDF 첨부·본문 상세)을 메일에 싣지 않았습니다 — 열람 권한이 없는 등급입니다.");
  }

  @Test
  void deliver_allowedLevel_attachesPdf() throws Exception {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(pdfExportService.generatePdf(any(ProactiveResult.class), anyString()))
        .thenReturn(new byte[] {1, 2, 3});
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L)).thenReturn(Optional.empty());

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(pdfExportService).generatePdf(any(ProactiveResult.class), anyString());
    assertThat(sentWithPdf()).isTrue();
    assertThat(capturedContentNotice()).isNull();
  }

  @Test
  void deliver_executionMissing_skipsPdf() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(executionRepository.findById(1L)).thenReturn(Optional.empty());

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(pdfExportService, never()).generatePdf(any(), anyString());
    verify(exportPolicy, never()).findBlockReason(any(), anyLong());
    verify(mailSender, times(1)).send(any(MimeMessage.class));
    assertThat(capturedContentNotice())
        .isEqualTo("리포트 보안 등급을 확인하지 못해 리포트 전문(PDF 첨부·본문 상세)을 메일에 싣지 않았습니다.");
  }

  @Test
  void deliver_policyThrows_skipsPdfButSends() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 99L)).thenThrow(new IllegalStateException("boom"));

    emailDeliveryChannel.deliver(
        emailJob(true), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(1L));

    verify(pdfExportService, never()).generatePdf(any(), anyString());
    verify(mailSender, times(1)).send(any(MimeMessage.class));
  }

  // ── WD-1423: 열 수 없는 리포트는 요약을 싣지 않고 이번 메일에서 뺀 것만 안내한다 ─────────────────────────

  private static final String BASE_URL = "https://hub.example.com";

  /**
   * BLOCKED 메일 안내 — {@code omitted} 는 요약 말고 이번 메일에서 실제로 뺀 전문(없으면 빈 문자열). 웹 확인 문장은 붙지 않는다(WD-1449).
   */
  private static String blockedMail(String omitted) {
    String x = omitted.isEmpty() ? "리포트 요약" : "리포트 요약과 전문(" + omitted + ")";
    return "보안 등급 정책에 따라 " + x + "을 메일에 싣지 않았습니다 — 작업 소유자의 현재 보안 등급으로 열 수 없는 리포트입니다.";
  }

  /** UNKNOWN 메일 안내 — 규칙은 {@link #blockedMail(String)} 와 같다. 웹 확인 문장은 붙지 않는다. */
  private static String unknownMail(String omitted) {
    String x = omitted.isEmpty() ? "리포트 요약" : "리포트 요약과 전문(" + omitted + ")";
    return "리포트 보안 등급을 확인하지 못해 " + x + "을 메일에 싣지 않았습니다.";
  }

  private static final String SECRET_SUMMARY = "비밀요약원문-XYZ";

  /** 요약 원문과 출처 미확인 수치 경고 줄이 붙는 HTML 리포트 결과. */
  private ProactiveResult makeSecretHtmlResult() {
    return new ProactiveResult(
        "Test Report",
        List.of(),
        null,
        "<html>report</html>",
        SECRET_SUMMARY,
        new ProactiveResult.NumberCheck(true, List.of(), 3));
  }

  /** 섹션만 있고 HTML 리포트가 없는 결과 — 섹션 전문이 본문에 실리는 경로다. */
  private ProactiveResult makeSecretSectionResult() {
    return new ProactiveResult(
        "Test Report",
        List.of(new ProactiveResult.Section("s1", "상세섹션", "상세내용-ABC", "text", null)),
        null,
        null,
        SECRET_SUMMARY,
        null);
  }

  /** 템플릿에 넘어간 컨텍스트를 캡처한다. */
  private IContext capturedContext() {
    ArgumentCaptor<IContext> cap = ArgumentCaptor.forClass(IContext.class);
    verify(templateEngine).process(anyString(), cap.capture());
    return cap.getValue();
  }

  private void stubBlockedEnv() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(reportRenderUtils.markdownToHtml(any()))
        .thenAnswer(inv -> inv.getArgument(0) == null ? "" : "<p>" + inv.getArgument(0) + "</p>");
  }

  /** 기준 1: BLOCKED + HTML 리포트(첨부 없음) — 요약 박스 없이 안내 한 줄, 요약만 빠졌다고 쓰고 「웹에서 보기」 링크는 비운다. */
  @Test
  void deliver_blocked_htmlReport_noSummaryBoxOneNotice() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", BASE_URL);
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    IContext ctx = capturedContext();
    assertThat(ctx.getVariable("summary")).isEqualTo("");
    assertThat((String) ctx.getVariable("summary")).doesNotContain(SECRET_SUMMARY);
    // 열람 자체가 막힌 리포트라 웹 확인 문장도, 「웹에서 보기」 링크도 없다 — 웹 리포트는 주인만 열고 주인은 403 이다(WD-1449).
    assertThat(ctx.getVariable("contentNotice")).isEqualTo(blockedMail(""));
    assertThat(ctx.getVariable("reportUrl")).isEqualTo("");
    assertThat(ctx.getVariable("sections")).isEqualTo(List.of());
  }

  /** 보낸 MimeMessage 의 subject. */
  private String sentSubject() throws Exception {
    ArgumentCaptor<MimeMessage> cap = ArgumentCaptor.forClass(MimeMessage.class);
    verify(mailSender).send(cap.capture());
    return cap.getValue().getSubject();
  }

  /** WD-1442: BLOCKED — subject·본문 title 모두 AI 제목 대신 작업 이름. */
  @Test
  void deliver_blocked_titleIsJobName() throws Exception {
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    String jobName = emailJob(false).name();
    assertThat(capturedContext().getVariable("title")).isEqualTo(jobName);
    assertThat(sentSubject()).endsWith("] " + jobName).doesNotContain("Test Report");
  }

  /** WD-1442: UNKNOWN(fail-closed) 도 BLOCKED 와 같이 작업 이름. */
  @Test
  void deliver_unknown_titleIsJobName() throws Exception {
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    String jobName = emailJob(false).name();
    assertThat(capturedContext().getVariable("title")).isEqualTo(jobName);
    assertThat(sentSubject()).endsWith("] " + jobName).doesNotContain("Test Report");
  }

  /** WD-1442: VISIBLE — 기존대로 AI 제목. */
  @Test
  void deliver_visible_titleIsAiTitle() throws Exception {
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false), 1L, makeSecretHtmlResult(), DeliveryAudienceFixtures.visibleFor(1L));

    assertThat(capturedContext().getVariable("title")).isEqualTo("Test Report");
    assertThat(sentSubject()).endsWith("] Test Report");
  }

  /** 기준 2: BLOCKED + HTML 리포트 + PDF 첨부 요청 — PDF 없음, 정책 안내 문구 없음, export_policy 조회도 없음, 링크 없음. */
  @Test
  void deliver_blocked_attachPdf_noPdfNoPolicyNotice() throws Exception {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", BASE_URL);
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(true),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    verify(pdfExportService, never()).generatePdf(any(), anyString());
    assertThat(sentWithPdf()).isFalse();
    assertThat(capturedContentNotice())
        .isEqualTo(blockedMail("PDF 첨부"))
        .doesNotContain("보안 등급 정책에 따라 리포트 전문(");
    assertThat(capturedContext().getVariable("reportUrl")).isEqualTo("");
    verifyNoInteractions(exportPolicy);
    verify(executionRepository, never()).findById(any());
  }

  /** 기준 2: BLOCKED + HTML 리포트 없음(첨부 없음) — 섹션을 본문에 싣지 않고 본문 상세가 빠졌다고 쓴다. */
  @Test
  void deliver_blocked_noHtml_sectionsOmitted() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", BASE_URL);
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false),
        1L,
        makeSecretSectionResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    verify(reportRenderUtils, never()).buildTemplateSections(any());
    verify(reportRenderUtils, never()).renderChartImages(any());
    IContext ctx = capturedContext();
    assertThat(ctx.getVariable("sections")).isEqualTo(List.of());
    assertThat(ctx.getVariable("summary")).isEqualTo("");
    assertThat(ctx.getVariable("contentNotice")).isEqualTo(blockedMail("본문 상세"));
    assertThat(ctx.getVariable("reportUrl")).isEqualTo("");
    verifyNoInteractions(exportPolicy);
  }

  /** BLOCKED + HTML 리포트 없음 + PDF 첨부 요청 — 뺀 것은 PDF 첨부와 본문 상세 둘 다, 링크 없음. */
  @Test
  void deliver_blocked_noHtml_attachPdf_noticeNamesBoth() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", BASE_URL);
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(true),
        1L,
        makeSecretSectionResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    IContext ctx = capturedContext();
    assertThat(ctx.getVariable("contentNotice")).isEqualTo(blockedMail("PDF 첨부·본문 상세"));
    assertThat(ctx.getVariable("reportUrl")).isEqualTo("");
    assertThat(ctx.getVariable("sections")).isEqualTo(List.of());
  }

  /** 기준 5: 출처 미확인 수치 경고 줄은 요약과 함께 빠진다 — 요약 조립 자체를 하지 않는다. */
  @Test
  void deliver_blocked_unverifiedNumbers_noWarningLine() {
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    verify(reportRenderUtils, never()).markdownToHtml(any());
    IContext ctx = capturedContext();
    assertThat((String) ctx.getVariable("summary")).doesNotContain("출처를 확인하지 못한 수치");
    assertThat((String) ctx.getVariable("contentNotice")).doesNotContain("출처를 확인하지 못한 수치");
  }

  /** 기준 7: UNKNOWN + HTML 리포트 + PDF 첨부 요청 — 확인 실패 메일 문구, 그래도 메일은 나간다. */
  @Test
  void deliver_unknown_unknownMailNotice() {
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(true),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    IContext ctx = capturedContext();
    assertThat(ctx.getVariable("contentNotice")).isEqualTo(unknownMail("PDF 첨부"));
    assertThat(ctx.getVariable("summary")).isEqualTo("");
    // app.base-url 이 없으면 UNKNOWN 도 링크를 만들 수 없다 — 빈 문자열(템플릿이 링크 영역을 그리지 않는다)
    assertThat((String) ctx.getVariable("reportUrl")).isEmpty();
    verify(pdfExportService, never()).generatePdf(any(), anyString());
    verify(mailSender, times(1)).send(any(MimeMessage.class));
  }

  /**
   * UNKNOWN + HTML 리포트(첨부 없음) — 요약만 빠졌다고 쓰고, 「웹에서 보기」 링크는 남긴다. 판정 실패는 대개 일시 장애이고 웹이 열 때 다시
   * 판정한다(WD-1449).
   */
  @Test
  void deliver_unknown_htmlReport_keepsWebLink() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", BASE_URL);
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false),
        1L,
        makeSecretHtmlResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    IContext ctx = capturedContext();
    assertThat(ctx.getVariable("contentNotice")).isEqualTo(unknownMail(""));
    assertThat((String) ctx.getVariable("reportUrl"))
        .isEqualTo(BASE_URL + "/ai-insights/jobs/1/executions/1/report");
  }

  /** UNKNOWN + HTML 리포트 없음 — 뺀 전문의 이름이 조합대로 적히고 링크는 남는다. */
  @Test
  void deliver_unknown_noHtml_noticeNamesOmittedAndKeepsLink() {
    ReflectionTestUtils.setField(emailDeliveryChannel, "appBaseUrl", BASE_URL);
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(true),
        1L,
        makeSecretSectionResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    IContext ctx = capturedContext();
    assertThat(ctx.getVariable("contentNotice")).isEqualTo(unknownMail("PDF 첨부·본문 상세"));
    assertThat((String) ctx.getVariable("reportUrl")).contains("/executions/1/report");
    assertThat(ctx.getVariable("sections")).isEqualTo(List.of());
  }

  /** 기준 6: VISIBLE — 요약 원문과 경고 줄이 그대로 실린다. */
  @Test
  void deliver_visible_unchanged() {
    stubBlockedEnv();

    emailDeliveryChannel.deliver(
        emailJob(false), 1L, makeSecretHtmlResult(), DeliveryAudienceFixtures.visibleFor(1L));

    IContext ctx = capturedContext();
    assertThat((String) ctx.getVariable("summary"))
        .contains(SECRET_SUMMARY)
        .contains("출처를 확인하지 못한 수치");
    assertThat(ctx.getVariable("contentNotice")).isNull();
  }

  /** 대소문자만 다른 외부 이메일은 한 사람이다 — 한 번만 보낸다(WD-299). 먼저 나온 표기를 쓴다. */
  @Test
  void distinctAddresses_mergesCaseOnlyDifferences() {
    assertThat(
            EmailDeliveryChannel.distinctAddresses(
                List.of("QA@Example.COM", "qa@example.com", "workloop@example.com")))
        .containsExactly("QA@Example.COM", "workloop@example.com");
  }

  /** 등록 사용자로 고른 사람의 주소를 외부 이메일로 또 넣어도 그 사람에게는 한 통만 간다(WD-299). */
  @Test
  void distinctAddresses_dropsExternalEmailSameAsRegisteredUser() {
    // 등록 사용자 주소가 앞, 외부 이메일이 뒤 — deliver 가 잇는 순서 그대로
    assertThat(
            EmailDeliveryChannel.distinctAddresses(
                List.of("qa267low@example.com", " QA267LOW@example.com ", "other@example.com", "")))
        .containsExactly("qa267low@example.com", "other@example.com");
  }

  // ── WD-676: 한 통도 못 보내면 예외(실행 기록에 「전달됨」이 남지 않게) ─────────────────────────

  private static final Map<String, String> SMTP =
      Map.of("smtp.host", "smtp.example.com", "smtp.port", "587");

  private ProactiveJobResponse jobWithExternal(String... emails) {
    return makeJob(
        99L,
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of(emails)))));
  }

  /** 모든 수신자에서 STARTTLS 미지원으로 실패하면 한국어 분류 문구(설정 위치 포함)로 예외를 던진다. */
  @Test
  void deliver_allSendsFailWithStarttls_throwsClassifiedKoreanMessage() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    doThrow(
            new MailSendException(
                "Mail server connection failed",
                new MessagingException("STARTTLS is required but host does not support STARTTLS")))
        .when(mailSender)
        .send(any(MimeMessage.class));

    assertThatThrownBy(
            () ->
                emailDeliveryChannel.deliver(
                    jobWithExternal("a@example.com", "b@example.com"),
                    1L,
                    makeResult(),
                    DeliveryAudienceFixtures.visibleFor(1L)))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("STARTTLS")
        .hasMessageContaining(SmtpFailureMessages.SETTINGS_PLACE)
        .hasMessageContaining("smtp.example.com");
    verify(mailSender, times(2)).send(any(MimeMessage.class));
  }

  /** 두 수신자 중 하나만 실패하면 지금처럼 정상 반환한다(개별 주소 오류는 로그로만). */
  @Test
  void deliver_oneOfTwoFails_returnsNormally() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    doThrow(new MailSendException("Invalid Addresses"))
        .doNothing()
        .when(mailSender)
        .send(any(MimeMessage.class));

    emailDeliveryChannel.deliver(
        jobWithExternal("bad@example.com", "ok@example.com"),
        1L,
        makeResult(),
        DeliveryAudienceFixtures.visibleFor(1L));

    verify(mailSender, times(2)).send(any(MimeMessage.class));
  }

  /** sender 를 만들지 못하면(바깥 catch — 숫자가 아닌 옛 포트 등) 아무에게도 못 보냈으므로 예외다. */
  @Test
  void deliver_senderCreationFails_throws() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    smtpFactory
        .when(() -> SmtpMailSenders.create(any()))
        .thenThrow(new NumberFormatException("For input string: \"smtp\""));

    assertThatThrownBy(
            () ->
                emailDeliveryChannel.deliver(
                    jobWithExternal("a@example.com"),
                    1L,
                    makeResult(),
                    DeliveryAudienceFixtures.visibleFor(1L)))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("포트")
        .hasMessageContaining(SmtpFailureMessages.SETTINGS_PLACE);
  }

  // ── WD-686: 발송 실패 원문(비밀번호·서버 응답)이 던지는 예외의 cause·로그에 남지 않게 ─────────────────

  private static final String PW686 = "Pw686Secret!";

  /** UTF-8 바이트의 Base64 — 서버가 되울리는 AUTH LOGIN·PLAIN 형태를 만든다. */
  private static String b64(String text) {
    return Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
  }

  /** 스택 출력 전체(Caused by·Suppressed 포함) — 호출부가 스택을 찍으면 남는 문자열과 같다. */
  private static String stackOf(Throwable t) {
    StringWriter out = new StringWriter();
    t.printStackTrace(new PrintWriter(out));
    return out.toString();
  }

  /**
   * 모든 발송이 비밀번호가 든 서버 응답으로 실패하면, 던진 예외와 cause 사슬 전체(메시지·toString·스택 출력)와 이 채널의 error 로그 어디에도
   * 비밀번호(원문·Base64)가 없고, 가린 문구와 원래 예외 클래스 이름은 남는다. 예전에는 원래 예외를 cause 로 담아, 호출부가 스택을 찍으면 원문이 그대로
   * 나갔고, 이 채널의 error 로그도 원문 메시지를 찍었다. 스택은 첫 실패에만 찍힌다(수신자 수만큼 반복되지 않게).
   */
  @Test
  @ExtendWith(OutputCaptureExtension.class)
  void deliver_allSendsFail_causeChainAndLogsDoNotCarryRawPassword(CapturedOutput output) {
    String base64 = b64(PW686);
    // AUTH PLAIN 자격 증명 덩어리(WD-686) — Base64("\0" + user + "\0" + password)
    String plainBlob = b64("\0mailer\0" + PW686);
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of(
                "smtp.host",
                "smtp.example.com",
                "smtp.port",
                "587",
                "smtp.username",
                "mailer",
                "smtp.password",
                PW686));
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    doThrow(
            new MailSendException(
                "Failed messages: 554 relay denied for pass=" + PW686,
                new MessagingException(
                    "535 5.7.8 AUTH PLAIN "
                        + plainBlob
                        + " relay denied AUTH "
                        + base64
                        + " pass="
                        + PW686)))
        .when(mailSender)
        .send(any(MimeMessage.class));

    Throwable thrown =
        catchThrowable(
            () ->
                emailDeliveryChannel.deliver(
                    jobWithExternal("a@example.com", "b@example.com"),
                    1L,
                    makeResult(),
                    DeliveryAudienceFixtures.visibleFor(1L)));

    assertThat(thrown).isInstanceOf(IllegalStateException.class);
    assertThat(stackOf(thrown))
        .doesNotContain(PW686)
        .doesNotContain(base64)
        .doesNotContain(plainBlob)
        .contains("****")
        .contains("org.springframework.mail.MailSendException")
        .contains("jakarta.mail.MessagingException");
    assertThat(thrown.getCause()).isNotNull().isNotInstanceOf(MailSendException.class);
    for (Throwable t = thrown; t != null; t = t.getCause()) {
      assertThat(String.valueOf(t.getMessage()))
          .doesNotContain(PW686)
          .doesNotContain(base64)
          .doesNotContain(plainBlob);
      assertThat(t.toString()).doesNotContain(PW686).doesNotContain(base64);
    }
    // 이 채널의 error 로그(수신자별 실패)에도 원문이 없다. 가린 사본을 throwable 로 남기므로 원래 클래스 이름·스택 위치는 보인다(WD-686).
    assertThat(output.getAll())
        .contains("EmailDeliveryChannel failed to send to")
        .contains("org.springframework.mail.MailSendException")
        .contains("jakarta.mail.MessagingException: 535 5.7.8 AUTH PLAIN ****")
        .doesNotContain(PW686)
        .doesNotContain(base64)
        .doesNotContain(plainBlob);
    // 두 수신자 모두 실패를 남기지만 스택(가린 사본의 Caused by)은 첫 실패에만 있다.
    String all = output.getAll();
    assertThat(countOccurrencesOf(all, "EmailDeliveryChannel failed to send to")).isEqualTo(2);
    assertThat(countOccurrencesOf(all, "Caused by: " + MaskedSmtpException.class.getName()))
        .isEqualTo(1);
  }

  /** sender 생성·템플릿 단계 실패(바깥 catch)의 error 로그 스택에도 원문 비밀번호가 없다(WD-686). */
  @Test
  @ExtendWith(OutputCaptureExtension.class)
  void deliver_outerFailure_logStackDoesNotCarryRawPassword(CapturedOutput output) {
    when(settingsService.getSmtpConfig())
        .thenReturn(
            Map.of("smtp.host", "smtp.example.com", "smtp.port", "587", "smtp.password", PW686));
    smtpFactory
        .when(() -> SmtpMailSenders.create(any()))
        .thenThrow(new IllegalStateException("bad config with " + PW686));

    Throwable thrown =
        catchThrowable(
            () ->
                emailDeliveryChannel.deliver(
                    jobWithExternal("a@example.com"),
                    1L,
                    makeResult(),
                    DeliveryAudienceFixtures.visibleFor(1L)));

    assertThat(thrown).isInstanceOf(IllegalStateException.class);
    assertThat(output.getAll())
        .contains("EmailDeliveryChannel delivery failed for job")
        .contains("bad config with ****")
        .doesNotContain(PW686);
  }

  // ── WD-1459: 수신자 등급별 묶음 발송 ─────────────────────────────────────────────────

  private static final String ADDR_A = "a@example.com";
  private static final String ADDR_B = "b@example.com";
  private static final String ADDR_X = "x@ex.com";

  /** 작업 소유자(1)가 수신자 10·20 과 외부 주소 {@link #ADDR_X} 로 PDF 첨부 메일을 보내는 작업. */
  private ProactiveJobResponse groupedJob() {
    return makeJob(
        1L,
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(10, 20),
                    "recipientEmails",
                    List.of(ADDR_X),
                    "attachPdf",
                    true))));
  }

  /** 소유자는 VISIBLE, 수신자 10 과 20 의 판정을 따로 정한 audience(맵에 없는 사용자는 UNKNOWN). */
  private DeliveryAudience audienceOf(
      ReportDeliveryAccess owner, ReportDeliveryAccess a, ReportDeliveryAccess b) {
    Map<Long, ReportDeliveryAccess> recipients = new java.util.HashMap<>();
    if (a != null) recipients.put(10L, a);
    if (b != null) recipients.put(20L, b);
    return new DeliveryAudience(1L, owner, recipients);
  }

  /** 템플릿은 컨텍스트의 제목·안내를 그대로 본문에 적고, PDF 는 허용(등급 정책 통과)으로 준비한다. */
  private void stubGroupedEnv() {
    when(settingsService.getSmtpConfig()).thenReturn(SMTP);
    when(templateEngine.process(anyString(), any(IContext.class))).thenReturn("<html/>");
    when(reportRenderUtils.markdownToHtml(any()))
        .thenAnswer(inv -> inv.getArgument(0) == null ? "" : "<p>" + inv.getArgument(0) + "</p>");
    when(recipientResolver.activeUsers(List.of(10L, 20L)))
        .thenReturn(List.of(makeUser(10L, "A", ADDR_A), makeUser(20L, "B", ADDR_B)));
    try {
      when(pdfExportService.generatePdf(any(ProactiveResult.class), anyString()))
          .thenReturn(new byte[] {1, 2, 3});
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
    SecurityLevelSummary lv = mock(SecurityLevelSummary.class);
    stubExecution(lv);
    when(exportPolicy.findBlockReason(lv, 1L)).thenReturn(Optional.empty());
  }

  /** 발송된 메일 전부를 받는 사람(첫 수신자) 주소로 모은다. */
  private Map<String, MimeMessage> sentMailsByRecipient(int expectedCount) throws Exception {
    ArgumentCaptor<MimeMessage> cap = ArgumentCaptor.forClass(MimeMessage.class);
    verify(mailSender, times(expectedCount)).send(cap.capture());
    Map<String, MimeMessage> byRecipient = new java.util.LinkedHashMap<>();
    for (MimeMessage m : cap.getAllValues()) {
      m.saveChanges();
      byRecipient.put(m.getAllRecipients()[0].toString(), m);
    }
    return byRecipient;
  }

  private static boolean hasPdf(MimeMessage message) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    message.writeTo(out);
    return out.toString(StandardCharsets.ISO_8859_1).contains("application/pdf");
  }

  /** 템플릿이 받은 컨텍스트 전부(묶음마다 한 번). */
  private List<IContext> capturedContexts(int expectedCount) {
    ArgumentCaptor<IContext> cap = ArgumentCaptor.forClass(IContext.class);
    verify(templateEngine, times(expectedCount)).process(anyString(), cap.capture());
    return cap.getAllValues();
  }

  /** 리포트 2등급·소유자 3등급·수신자 A(3등급)·B(1등급)·외부 주소 — 열 수 있는 A·외부와 못 여는 B 가 따로 발송된다. */
  @Test
  void deliver_mixedAccess_sendsMaskedAndFullMailsSeparately() throws Exception {
    stubGroupedEnv();

    emailDeliveryChannel.deliver(
        groupedJob(),
        1L,
        makeSecretHtmlResult(),
        audienceOf(
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.BLOCKED));

    Map<String, MimeMessage> sent = sentMailsByRecipient(3);
    assertThat(sent.keySet()).containsExactlyInAnyOrder(ADDR_A, ADDR_B, ADDR_X);
    // A·외부: AI 제목 + PDF
    assertThat(sent.get(ADDR_A).getSubject()).endsWith("] Test Report");
    assertThat(sent.get(ADDR_X).getSubject()).endsWith("] Test Report");
    assertThat(hasPdf(sent.get(ADDR_A))).isTrue();
    assertThat(hasPdf(sent.get(ADDR_X))).isTrue();
    // B: 작업 이름 제목 + PDF 없음
    assertThat(sent.get(ADDR_B).getSubject()).endsWith("] Test Job").doesNotContain("Test Report");
    assertThat(hasPdf(sent.get(ADDR_B))).isFalse();
    // PDF 는 열 수 있는 묶음에서만 한 번 만든다
    verify(pdfExportService, times(1)).generatePdf(any(), anyString());
    // 본문: 열 수 있는 묶음은 요약 원문·안내 없음, 못 여는 묶음은 요약 없음·고정 안내
    List<IContext> contexts = capturedContexts(2);
    IContext full =
        contexts.stream().filter(c -> c.getVariable("contentNotice") == null).findFirst().get();
    IContext masked =
        contexts.stream().filter(c -> c.getVariable("contentNotice") != null).findFirst().get();
    assertThat((String) full.getVariable("summary")).contains(SECRET_SUMMARY);
    assertThat(masked.getVariable("contentNotice")).isEqualTo(blockedMail("PDF 첨부"));
    assertThat(masked.getVariable("summary")).isEqualTo("");
    assertThat(masked.getVariable("title")).isEqualTo("Test Job");
  }

  /** 같은 주소가 사내 사용자(BLOCKED)와 외부 목록에 함께 있으면 대소문자를 무시하고 한 사람으로 합쳐 가린 메일 한 통만 보낸다. */
  @Test
  void deliver_sameAddressInternalBlockedAndExternal_sendsMaskedOnce() throws Exception {
    stubGroupedEnv();
    when(recipientResolver.activeUsers(List.of(20L)))
        .thenReturn(List.of(makeUser(20L, "B", "Shared@Example.com")));
    ProactiveJobResponse job =
        makeJob(
            1L,
            Map.of(
                "channels",
                List.of(
                    Map.of(
                        "type",
                        "EMAIL",
                        "recipientUserIds",
                        List.of(20),
                        "recipientEmails",
                        List.of("shared@example.com"),
                        "attachPdf",
                        true))));

    emailDeliveryChannel.deliver(
        job,
        1L,
        makeSecretHtmlResult(),
        audienceOf(ReportDeliveryAccess.VISIBLE, null, ReportDeliveryAccess.BLOCKED));

    Map<String, MimeMessage> sent = sentMailsByRecipient(1);
    assertThat(sent.keySet()).containsExactly("Shared@Example.com");
    assertThat(sent.get("Shared@Example.com").getSubject()).endsWith("] Test Job");
    assertThat(hasPdf(sent.get("Shared@Example.com"))).isFalse();
    assertThat(capturedContexts(1).get(0).getVariable("contentNotice"))
        .isEqualTo(blockedMail("PDF 첨부"));
    verify(pdfExportService, never()).generatePdf(any(), anyString());
  }

  /**
   * WD-1459 리뷰 수정: 수신자로 고르지 않은 구성원(30, BLOCKED)의 주소를 외부 메일 칸에만 적어도 그 구성원 판정으로 가린 메일이 나간다 — 전문·PDF 가
   * 가지 않는다.
   */
  @Test
  void deliver_externalIsNonRecipientBlockedMember_sendsMasked() throws Exception {
    stubGroupedEnv();
    ProactiveJobResponse job =
        makeJob(
            1L,
            Map.of(
                "channels",
                List.of(
                    Map.of(
                        "type",
                        "EMAIL",
                        "recipientUserIds",
                        List.of(),
                        "recipientEmails",
                        List.of("Blocked@Example.com"),
                        "attachPdf",
                        true))));
    DeliveryAudience audience =
        new DeliveryAudience(
            1L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(30L, ReportDeliveryAccess.BLOCKED),
            Map.of("blocked@example.com", List.of(30L)),
            false);

    emailDeliveryChannel.deliver(job, 1L, makeSecretHtmlResult(), audience);

    Map<String, MimeMessage> sent = sentMailsByRecipient(1);
    assertThat(sent.keySet()).containsExactly("Blocked@Example.com");
    assertThat(sent.get("Blocked@Example.com").getSubject()).endsWith("] Test Job");
    assertThat(hasPdf(sent.get("Blocked@Example.com"))).isFalse();
    assertThat(capturedContexts(1).get(0).getVariable("contentNotice"))
        .isEqualTo(blockedMail("PDF 첨부"));
    verify(pdfExportService, never()).generatePdf(any(), anyString());
  }

  /**
   * WD-1459 리뷰 후속: 수신자를 비워 소유자 기본 주소로 보낼 때, 그 주소를 BLOCKED 구성원과 함께 쓰면(ownerEmail=BLOCKED) 소유자 개인 판정이
   * VISIBLE 이어도 가린 메일이 나간다 — 전문·PDF 가 그 주소로 가지 않는다.
   */
  @Test
  void deliver_ownerDefaultAddressSharedWithBlockedMember_sendsMasked() throws Exception {
    stubGroupedEnv();
    when(recipientResolver.activeUsers(List.of(1L)))
        .thenReturn(List.of(makeUser(1L, "Owner", "Owner@Example.com")));
    ProactiveJobResponse job =
        makeJob(
            1L,
            Map.of(
                "channels",
                List.of(
                    Map.of(
                        "type",
                        "EMAIL",
                        "recipientUserIds",
                        List.of(),
                        "recipientEmails",
                        List.of(),
                        "attachPdf",
                        true))));
    DeliveryAudience audience =
        new DeliveryAudience(
            1L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(),
            Map.of(),
            ReportDeliveryAccess.BLOCKED,
            Map.of(),
            false);

    emailDeliveryChannel.deliver(job, 1L, makeSecretHtmlResult(), audience);

    Map<String, MimeMessage> sent = sentMailsByRecipient(1);
    assertThat(sent.keySet()).containsExactly("Owner@Example.com");
    assertThat(sent.get("Owner@Example.com").getSubject()).endsWith("] Test Job");
    assertThat(hasPdf(sent.get("Owner@Example.com"))).isFalse();
    assertThat(capturedContexts(1).get(0).getVariable("contentNotice"))
        .isEqualTo(blockedMail("PDF 첨부"));
    verify(pdfExportService, never()).generatePdf(any(), anyString());
  }

  /**
   * WD-1459 리뷰 후속: 등록 수신자의 메일은 주소 공유를 합친 메일 판정(emailRecipients)을 쓴다 — 개인 판정(CHAT 용)이 VISIBLE 이어도 메일
   * 판정이 BLOCKED 면 가린 메일이 나간다.
   */
  @Test
  void deliver_registeredRecipientUsesFoldedEmailVerdict() throws Exception {
    stubGroupedEnv();
    when(recipientResolver.activeUsers(List.of(10L)))
        .thenReturn(List.of(makeUser(10L, "A", ADDR_A)));
    ProactiveJobResponse job =
        makeJob(
            1L,
            Map.of(
                "channels",
                List.of(
                    Map.of(
                        "type",
                        "EMAIL",
                        "recipientUserIds",
                        List.of(10),
                        "recipientEmails",
                        List.of(),
                        "attachPdf",
                        true))));
    DeliveryAudience audience =
        new DeliveryAudience(
            1L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(10L, ReportDeliveryAccess.VISIBLE),
            Map.of(10L, ReportDeliveryAccess.BLOCKED),
            null,
            Map.of(),
            false);

    emailDeliveryChannel.deliver(job, 1L, makeSecretHtmlResult(), audience);

    Map<String, MimeMessage> sent = sentMailsByRecipient(1);
    assertThat(sent.keySet()).containsExactly(ADDR_A);
    assertThat(sent.get(ADDR_A).getSubject()).endsWith("] Test Job");
    assertThat(hasPdf(sent.get(ADDR_A))).isFalse();
    verify(pdfExportService, never()).generatePdf(any(), anyString());
  }

  /** 소유자가 열 수 없으면 외부 주소를 포함해 모든 수신자가 가린 메일 한 묶음을 받는다(예전 동작). */
  @Test
  void deliver_ownerBlocked_allMasked() throws Exception {
    stubGroupedEnv();

    emailDeliveryChannel.deliver(
        groupedJob(),
        1L,
        makeSecretHtmlResult(),
        // 소유자가 못 열면 수신자 개인 판정은 쓰이지 않는다(상한)
        audienceOf(
            ReportDeliveryAccess.BLOCKED,
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.VISIBLE));

    Map<String, MimeMessage> sent = sentMailsByRecipient(3);
    for (MimeMessage m : sent.values()) {
      assertThat(m.getSubject()).endsWith("] Test Job");
      assertThat(hasPdf(m)).isFalse();
    }
    // 판정이 같으므로 본문은 한 번만 만든다
    assertThat(capturedContexts(1).get(0).getVariable("contentNotice"))
        .isEqualTo(blockedMail("PDF 첨부"));
    verify(pdfExportService, never()).generatePdf(any(), anyString());
  }

  /** 한 수신자만 판정을 못 구했으면(UNKNOWN) 그 사람만 확인 실패 안내 메일을 받고 나머지는 그대로 받는다. */
  @Test
  void deliver_oneRecipientUnknown_onlyThatRecipientMasked() throws Exception {
    stubGroupedEnv();

    emailDeliveryChannel.deliver(
        groupedJob(),
        1L,
        makeSecretHtmlResult(),
        // 수신자 20 은 판정 맵에 없다 — 판정 조회 실패와 같다
        audienceOf(ReportDeliveryAccess.VISIBLE, ReportDeliveryAccess.VISIBLE, null));

    Map<String, MimeMessage> sent = sentMailsByRecipient(3);
    assertThat(sent.get(ADDR_A).getSubject()).endsWith("] Test Report");
    assertThat(sent.get(ADDR_X).getSubject()).endsWith("] Test Report");
    assertThat(sent.get(ADDR_B).getSubject()).endsWith("] Test Job");
    assertThat(hasPdf(sent.get(ADDR_A))).isTrue();
    assertThat(hasPdf(sent.get(ADDR_B))).isFalse();
    List<Object> notices =
        capturedContexts(2).stream().map(c -> c.getVariable("contentNotice")).toList();
    assertThat(notices).containsExactlyInAnyOrder(null, unknownMail("PDF 첨부"));
  }

  /**
   * 먼저 도는 열 수 있는 묶음(A·외부)의 발송이 실패해도 뒤에 도는 가린 묶음(B)은 보낸다. 하나라도 보냈으면 예외 없이 끝난다.
   *
   * <p>실패시키는 쪽이 먼저 도는 묶음이어야 「한 묶음의 실패가 나머지를 막지 않는다」를 검증한다 — 나중 묶음을 실패시키면 앞 묶음이 이미 나간 뒤라 막는 설계도
   * 통과한다.
   */
  @Test
  void deliver_visibleGroupSendFails_maskedGroupStillSent() throws Exception {
    stubGroupedEnv();
    List<String> attempted = new java.util.ArrayList<>();
    List<String> succeeded = new java.util.ArrayList<>();
    org.mockito.Mockito.doAnswer(
            inv -> {
              MimeMessage m = inv.getArgument(0);
              String to = m.getAllRecipients()[0].toString();
              attempted.add(to);
              if (!to.equals(ADDR_B)) {
                throw new MailSendException("Invalid Addresses");
              }
              succeeded.add(to);
              return null;
            })
        .when(mailSender)
        .send(any(MimeMessage.class));

    emailDeliveryChannel.deliver(
        groupedJob(),
        1L,
        makeSecretHtmlResult(),
        audienceOf(
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.BLOCKED));

    // 열 수 있는 묶음(A·외부)이 먼저 시도되어 실패하고, 가린 묶음(B)이 그 뒤에 시도되어 성공한다
    assertThat(attempted).containsExactly(ADDR_A, ADDR_X, ADDR_B);
    assertThat(succeeded).containsExactly(ADDR_B);
  }

  /** 먼저 도는 열 수 있는 묶음의 본문 준비(템플릿)가 실패해도 가린 묶음(B)은 이어서 보낸다 — 묶음 단위 catch 가 있어야 통과한다. */
  @Test
  void deliver_visibleGroupTemplateFails_maskedGroupStillSent() throws Exception {
    stubGroupedEnv();
    when(templateEngine.process(anyString(), any(IContext.class)))
        .thenAnswer(
            inv -> {
              IContext ctx = inv.getArgument(1);
              // 열 수 있는 묶음은 안내(contentNotice)가 없다 — 먼저 도는 그 묶음만 실패시킨다
              if (ctx.getVariable("contentNotice") == null) {
                throw new IllegalStateException("template boom");
              }
              return "<html/>";
            });

    emailDeliveryChannel.deliver(
        groupedJob(),
        1L,
        makeSecretHtmlResult(),
        audienceOf(
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.VISIBLE,
            ReportDeliveryAccess.BLOCKED));

    Map<String, MimeMessage> sent = sentMailsByRecipient(1);
    assertThat(sent.keySet()).containsExactly(ADDR_B);
    assertThat(sent.get(ADDR_B).getSubject()).endsWith("] Test Job");
  }

  /** 모든 묶음이 실패하면 기존대로 예외를 던진다(실행 기록에 「전달됨」이 남지 않게). */
  @Test
  void deliver_allGroupsFail_throws() {
    stubGroupedEnv();
    doThrow(new MailSendException("Invalid Addresses"))
        .when(mailSender)
        .send(any(MimeMessage.class));

    assertThatThrownBy(
            () ->
                emailDeliveryChannel.deliver(
                    groupedJob(),
                    1L,
                    makeSecretHtmlResult(),
                    audienceOf(
                        ReportDeliveryAccess.VISIBLE,
                        ReportDeliveryAccess.VISIBLE,
                        ReportDeliveryAccess.BLOCKED)))
        .isInstanceOf(IllegalStateException.class);
    verify(mailSender, times(3)).send(any(MimeMessage.class));
  }
}
