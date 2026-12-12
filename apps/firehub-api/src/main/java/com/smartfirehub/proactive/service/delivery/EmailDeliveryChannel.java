package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.global.util.AttachmentFilenames;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.proactive.service.PdfExportService;
import com.smartfirehub.proactive.service.ProactiveReportExportPolicy;
import com.smartfirehub.proactive.service.ProactiveReportExportPolicy.BlockReason;
import com.smartfirehub.proactive.service.ReportRenderUtils;
import com.smartfirehub.proactive.service.ReportRenderUtils.ChartImage;
import com.smartfirehub.proactive.util.ProactiveConfigParser;
import com.smartfirehub.proactive.util.ProactiveConfigParser.ChannelConfig;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.settings.service.SmtpFailureLog;
import com.smartfirehub.settings.service.SmtpFailureMessages;
import com.smartfirehub.settings.service.SmtpMailSenders;
import com.smartfirehub.user.dto.UserResponse;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;
import org.thymeleaf.TemplateEngine;
import org.thymeleaf.context.Context;

@Service
@Slf4j
@RequiredArgsConstructor
public class EmailDeliveryChannel implements DeliveryChannel {

  private static final DateTimeFormatter DISPLAY_FORMATTER =
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
  private static final String DEFAULT_FROM = "noreply@smartfirehub.io";

  private final SettingsService settingsService;
  private final TemplateEngine templateEngine;
  private final ReportRenderUtils reportRenderUtils;
  private final PdfExportService pdfExportService;
  // 정지·제거된 멤버를 수신자에서 거른다(WD-172) — 전역 user 조회는 멤버십·계정 활성을 보지 않는다.
  private final ActiveRecipientResolver recipientResolver;
  // PDF 첨부 전 보안 등급 내보내기 정책을 적용한다(WD-1421) — API PDF 다운로드와 같은 판정을 쓴다.
  // ProactiveJobService 에는 의존하지 않는다(빈 순환 방지) — 실행 행은 리포지토리에서 직접 읽는다.
  private final ProactiveJobExecutionRepository executionRepository;
  private final ProactiveReportExportPolicy exportPolicy;

  /** 이메일 내 "웹에서 보기" 링크 생성에 사용할 앱 기본 URL. application.yml에서 app.base-url로 설정하며, 없으면 빈 링크로 처리한다. */
  @Value("${app.base-url:}")
  private String appBaseUrl;

  /** 화이트라벨링용 브랜드명. 이메일 제목 접두어와 리포트 템플릿의 브랜드 표기에 사용한다. 배포처별 APP_BRANDING_NAME으로 주입. */
  @Value("${app.branding.name:Smart Fire Hub}")
  private String brandName;

  @Override
  public String type() {
    return "EMAIL";
  }

  /**
   * <b>SMTP 설정 조회와 빈 호스트 판정은 아래 {@code try} 밖에 둔다 — 그 위치가 이 수정의 핵심이다.</b>
   *
   * <p>예전에는 빈 호스트를 {@code log.debug} 한 줄 + 맨 {@code return} 으로 넘겼다. 그런데 이 메서드가 <b>정상 반환</b>하면
   * 호출부({@code ProactiveJobAsyncRunner:181})가 EMAIL 을 {@code deliveredChannels} 에 담고, 그 목록이 {@code
   * updateDeliveredChannels} 로 실행 기록에 저장된다 — <b>한 통도 안 나갔는데 실행 기록은 "EMAIL 로 전달됨"이라고 남는다.</b> 로그가 안
   * 보이는 정도가 아니라 기록이 적극적으로 거짓말을 한다.
   *
   * <p>같은 상태에서 {@code EmailChannel} 은 {@code PermanentFailure(UNRECOVERABLE, "SMTP 미설정 …")} 을 돌려주므로
   * 실제로 보인다. 두 소비자가 같은 조건에 대해 가시성이 달랐고, 밴드의 안전 성질이 "미설정 연결은 <b>눈에 보이게</b> 실패한다"인데 이 경로에서만 보이지 않았다.
   *
   * <p><b>이 상태는 드물지 않다 — 이 변경의 영향 범위를 낮게 잡지 말 것.</b> #712 로 SMTP 가 워크스페이스 전용이 되어, 자기 SMTP 를 등록하지 않은
   * <b>모든 워크스페이스</b>가 이 경로를 지난다(플랫폼 공용 서버로 폴백하지 않는다). 그래서 예외 문구가 등록 위치를 안내한다.
   *
   * <p>SMTP 미설정 상태로 프로액티브 이메일 리포트를 돌리던 기존 배포가 전부 "EMAIL 이 조용히 전달됨으로 기록"에서 "warn 로그 + EMAIL 이 {@code
   * deliveredChannels} 에서 제외"로 바뀐다. <b>의도한 개선</b>이다 — 그 기록은 처음부터 거짓이었다.
   *
   * <p>예외를 던지면 호출부의 {@code catch} 가 {@code log.warn} 으로 채널·잡 id 와 함께 남기고, <b>EMAIL 을 {@code
   * deliveredChannels} 에 담지 않는다</b> — 로그와 실행 기록 양쪽이 동시에 정직해진다. 새 배관을 만들지 않고 이미 있는 통로를 쓴다.
   *
   * <p>{@code getSmtpConfig()} 자체의 실패도 이제 함께 전파된다. 예전에는 아래 {@code catch} 가 삼키고 정상 반환해 <b>같은 거짓
   * 기록</b>을 남겼다 — 같은 결함의 두 번째 서식지라 함께 닫는다.
   */
  @Override
  public void deliver(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience) {
    Map<String, String> smtp = settingsService.getSmtpConfig();
    String host = smtp.getOrDefault("smtp.host", "");
    if (host.isBlank()) {
      throw new IllegalStateException(
          // 위치는 화면의 실제 메뉴 이름으로 안내한다(WD-304 — 「워크스페이스 설정」은 화면에 없는 이름이었다).
          "SMTP 서버가 설정되지 않아 이메일 리포트를 발송할 수 없습니다. 관리 › 설정 › 이메일 탭에서 등록하세요");
    }

    // config에서 EMAIL 채널의 수신자 목록 구성 — 발송 try/catch 밖에서 한다: 받을 사람이 없을 때의 예외(WD-172)가 catch 에
    // 삼켜지면 정상 반환이 되어 실행 기록에 「이메일로 전달됨」이 거짓으로 남는다(SMTP 미설정 검사와 같은 이유).
    List<String> toAddresses = new ArrayList<>();
    // 주소(소문자 키) → 그 주소에 적용할 접근 판정(WD-1459). 같은 주소가 둘 이상이면 더 엄격한 쪽을 남긴다.
    Map<String, ReportDeliveryAccess> accessByKey = new HashMap<>();

    Optional<ChannelConfig> emailConfig =
        ProactiveConfigParser.getChannelConfig(job.config(), "EMAIL");

    if (emailConfig.isPresent()) {
      ChannelConfig cfg = emailConfig.get();

      // 등록 사용자 이메일 — 지금 받을 수 있는 멤버만(정지·제거 제외, WD-172). 사용자마다 자기 등급 판정을 쓴다(WD-1459).
      // 메일은 주소로 나가므로 같은 주소를 쓰는 다른 구성원 판정까지 합친 메일 판정(forEmailUser)을 쓴다(WD-1459 리뷰 후속).
      for (UserResponse user : recipientResolver.activeUsers(cfg.recipientUserIds())) {
        String email = user.email();
        if (email == null || email.isBlank()) continue;
        toAddresses.add(email);
        mergeAccess(accessByKey, email, audience.forEmailUser(user.id()));
      }

      // 외부 이메일 추가 — 개인 등급이 없어 소유자 판정을 쓰되, 그 주소가 테넌트 구성원의 주소면 그 구성원 판정과 더 엄격한 쪽을 쓴다.
      for (String external : cfg.recipientEmails()) {
        toAddresses.add(external);
        mergeAccess(accessByKey, external, audience.forExternal(external));
      }

      // 같은 사람에게 같은 리포트가 여러 번 가지 않게 주소를 한 번씩만 남긴다(WD-299) — 메일 주소는 대소문자를 가리지 않으므로
      // 「QA@Example.COM」과 「qa@example.com」, 등록 사용자 주소와 같은 외부 이메일은 한 사람이다. 먼저 나온 표기를 쓴다.
      // 묶음으로 나누기 전에 합쳐야 같은 사람에게 가린 메일과 전문 메일이 둘 다 가지 않는다(WD-1459).
      toAddresses = distinctAddresses(toAddresses);
    }

    boolean recipientsConfigured =
        emailConfig
            .map(c -> !c.recipientUserIds().isEmpty() || !c.recipientEmails().isEmpty())
            .orElse(false);
    if (toAddresses.isEmpty() && recipientsConfigured) {
      // 수신자를 지정했는데 받을 사람이 없다(모두 정지·제거됐거나 메일 주소가 없다) — 작업 주인에게 대신 보내지 않고, 정상 반환하지도
      // 않는다(정상 반환이면 실행 기록에 「이메일로 전달됨」이 거짓으로 남는다).
      throw new IllegalStateException(
          "이메일 리포트를 받을 수 있는 수신자가 없습니다 — 지정한 사용자가 모두 정지·제거되었거나 이메일 주소가 없습니다");
    }

    // 미지정 시 생성자 이메일 (기존 동작) — 주인도 받을 수 있는 멤버일 때만
    if (toAddresses.isEmpty()) {
      String ownerEmail =
          recipientResolver.activeUsers(List.of(job.userId())).stream()
              .map(UserResponse::email)
              .findFirst()
              .orElse(null);
      if (ownerEmail == null || ownerEmail.isBlank()) {
        // 메일 코드는 Logger 를 직접 부르지 않는다(WD-693, SmtpFailureLog).
        SmtpFailureLog.warn(
            log, "EmailDeliveryChannel skipped: no email for userId {}", job.userId());
        return;
      }
      toAddresses.add(ownerEmail);
      // 주인 주소에는 주인 판정과 그 주소를 함께 쓰는 다른 구성원 판정 중 더 엄격한 쪽을 쓴다(WD-1459 리뷰 후속).
      mergeAccess(accessByKey, ownerEmail, audience.forEmailUser(job.userId()));
    }

    // 성공한 발송 수와 마지막 실패(WD-676) — 하나도 보내지 못했으면 예외로 알려 실행 기록에 「이메일로 전달됨」이 거짓으로 남지 않게 한다.
    // 성공 수·실패 기록·SMTP 연결은 묶음 사이에 공유한다 — 한 묶음이라도 보냈으면 정상 반환하고, 모두 실패했을 때만 예외로 알린다.
    int sent = 0;
    SmtpFailureMessages.CredentialMasker masker =
        SmtpFailureMessages.forCredentials(
            host, smtp.get("smtp.username"), smtp.get("smtp.password"));
    Failures failures = new Failures(masker);

    // 판정별로 주소를 묶는다(VISIBLE·BLOCKED·UNKNOWN 순, 빈 묶음은 건너뜀) — enum 선언 순서가 곧 엄격도 순서다({@link
    // ReportDeliveryAccess#stricter} 와 같은 기준).
    Map<ReportDeliveryAccess, List<String>> groups = new EnumMap<>(ReportDeliveryAccess.class);
    for (String address : toAddresses) {
      ReportDeliveryAccess access =
          accessByKey.getOrDefault(addressKey(address), ReportDeliveryAccess.UNKNOWN);
      groups.computeIfAbsent(access, k -> new ArrayList<>()).add(address);
    }

    JavaMailSenderImpl mailSender = null;
    try {
      // 연결 테스트와 같은 팩토리로 만든다(WD-627) — 포트·TLS·타임아웃 해석이 세 발송 경로에서 같다. 묶음마다 만들지 않고 1회만 만든다.
      mailSender = SmtpMailSenders.create(smtp);
    } catch (Exception e) {
      // sender 생성(옛 포트 형식 등) 실패 — 아무에게도 보내지 못했다.
      failures.record("delivery failed for job", job.id(), e);
    }
    if (mailSender != null) {
      String fromAddress = smtp.getOrDefault("smtp.from_address", DEFAULT_FROM);
      if (fromAddress.isBlank()) fromAddress = DEFAULT_FROM;
      boolean attachPdfRequested = emailConfig.map(ChannelConfig::attachPdf).orElse(false);
      for (Map.Entry<ReportDeliveryAccess, List<String>> group : groups.entrySet()) {
        try {
          sent +=
              deliverGroup(
                  job,
                  executionId,
                  result,
                  group.getKey(),
                  group.getValue(),
                  attachPdfRequested,
                  mailSender,
                  fromAddress,
                  masker,
                  failures);
        } catch (Exception e) {
          // 템플릿 렌더 등 묶음 준비 실패 — 이 묶음은 못 보냈지만 다른 묶음은 이어 간다(WD-1459).
          failures.record("delivery failed for job", job.id(), e);
        }
      }
    }
    if (sent == 0 && failures.lastMasked != null) {
      // 하나도 보내지 못했다(WD-676) — 예전에는 로그만 남기고 정상 반환해 실행 기록에 EMAIL 이 「전달됨」으로 남았다(STARTTLS 미지원·인증서
      // 불일치로 모든 발송이 실패해도 조용했다). 예외를 던지면 호출부가 EMAIL 을 전달 채널에서 빼고 사유를 warn 로그로 남긴다. 사유 문구는
      // 설정 화면 연결 테스트와 같은 분류(SmtpFailureMessages)를 쓴다. 일부만 실패하면 지금처럼 정상 반환한다(개별 주소 오류는 로그로만).
      // cause 는 가린 사본이다(WD-686, Failures 참고).
      throw new IllegalStateException(failures.lastDescribed, failures.lastMasked);
    }
  }

  /**
   * 같은 접근 판정을 받는 수신자 묶음 하나에 메일을 보낸다(WD-1459). 묶음마다 리포트 내용(요약·전문·PDF·제목)이 달라지므로 내용 준비를 묶음 단위로 한다.
   *
   * <p>왜 묶음별인가: 열 수 있는 수신자에게는 AI 제목·요약·PDF 를, 열 수 없는 수신자에게는 작업 이름 제목과 고정 안내만 보내야 한다. 같은 메일을 모두에게
   * 보내면 낮은 등급 수신자에게 요약이 새거나 높은 등급 수신자가 불필요하게 가려진다.
   *
   * @param access 이 묶음에 적용할 접근 판정
   * @param addresses 이 묶음의 수신 주소(중복 제거 끝남)
   * @return 이 묶음에서 실제로 발송에 성공한 메일 수
   */
  private int deliverGroup(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      ReportDeliveryAccess access,
      List<String> addresses,
      boolean attachPdfRequested,
      JavaMailSenderImpl mailSender,
      String fromAddress,
      SmtpFailureMessages.CredentialMasker masker,
      Failures failures) {
    int sent = 0;
    // 이메일 공통 준비 (템플릿)
    // htmlContent가 있으면 요약(summary) 기반 이메일을 보내고, PDF에 전체 리포트를 첨부한다.
    // htmlContent가 없으면 기존 sections 기반 전체 내용을 이메일 본문에 포함한다.
    List<Map<String, Object>> templateSections;
    List<ChartImage> chartImages;

    boolean hasHtmlReport = result.htmlContent() != null && !result.htmlContent().isBlank();
    // 등급 판정(WD-1421) — 리포트 전문이 메일에 실릴 때만 한다: PDF 첨부를 요청했거나, HTML 리포트가 없어 섹션 전문이 본문에 실릴 때.
    // API PDF 내려받기(requireReportExportable)와 같은 export_policy 기준이다. 요약만 나가는 메일(HTML 리포트 + 첨부 없음)은
    // 내보낼 전문이 없어 실행 행을 읽지 않는다.
    boolean fullContentGoesOut = attachPdfRequested || !hasHtmlReport;
    // 열 수 없는 리포트(BLOCKED·UNKNOWN, WD-1423)는 이 묶음의 현재 등급 판정이 이미 끝난 값이다 — 요약·전문 모두 싣지 않고 안내
    // 한 줄만 둔다. 안내는 이번 메일에서 실제로 뺀 것만 적는다(WD-1449) — 요약만 빠지면 「리포트 요약」, 전문도 빠지면 뺀 이름을
    // 덧붙인다. export_policy 조회(checkContentExport)는 같은 사실을 다른 문구로 한 번 더 말하게 되므로 아예 부르지 않는다.
    // 웹 확인 문장은 export_policy 로 막힌 경우에만 붙는다 — 열람 자체가 막힌 리포트(BLOCKED)는 웹도 403 이라 안내가 막힌 길로
    // 이끈다(WD-1421 리뷰 후속).
    Optional<String> contentNotice =
        !access.visible()
            ? Optional.of(access.emailNotice(omittedContent(attachPdfRequested, hasHtmlReport)))
            : fullContentGoesOut
                ? contentNotice(
                    checkContentExport(job, executionId),
                    omittedContent(attachPdfRequested, hasHtmlReport))
                : Optional.empty();
    if (hasHtmlReport || contentNotice.isPresent()) {
      // 요약은 Thymeleaf 템플릿의 summary 박스에 이미 표시되므로 sections는 비운다.
      // HTML 리포트면 전체 리포트는 PDF 첨부 + "웹에서 보기" 링크로 제공하고, 정책에 막혔으면 섹션 전문도 본문에 싣지 않는다.
      // (열 수 없는 BLOCKED 리포트는 PDF·링크 모두 없다)
      templateSections = List.of();
      chartImages = List.of();
    } else {
      // 기존 경로: sections 전체를 이메일 본문에 포함
      templateSections = reportRenderUtils.buildTemplateSections(result.sections());
      chartImages = reportRenderUtils.renderChartImages(templateSections);
    }
    boolean shouldAttachPdf = attachPdfRequested && contentNotice.isEmpty();
    if (contentNotice.isPresent()) {
      // 메일 코드는 Logger 를 직접 부르지 않는다(WD-693, SmtpFailureLog). 수신자 주소는 로그에 남기지 않는다.
      SmtpFailureLog.info(
          log,
          "EmailDeliveryChannel 리포트 전문 생략 — job {}, execution {}: {}",
          job.id(),
          executionId,
          contentNotice.get());
    }
    // 제목은 한 번만 계산해 subject·로그·본문이 같이 쓴다 — 열 수 없으면 AI 제목 대신 작업 이름(WD-1442).
    String title = access.reportTitle(result, job.name());
    String html =
        renderTemplate(
            job, executionId, result, templateSections, contentNotice.orElse(null), access, title);

    // PDF 생성(위에서 첨부가 허용된 경우에만)
    byte[] pdfBytes = null;
    if (shouldAttachPdf) {
      try {
        pdfBytes = pdfExportService.generatePdf(result, job.name());
      } catch (Exception e) {
        SmtpFailureLog.warn(log, "PDF generation failed for job {}: {}", job.id(), e.getMessage());
      }
    }
    final byte[] finalPdfBytes = pdfBytes;

    // 각 수신자에게 개별 발송
    for (String toAddress : addresses) {
      try {
        var message = mailSender.createMimeMessage();
        boolean multipart = !chartImages.isEmpty() || finalPdfBytes != null;
        MimeMessageHelper helper = new MimeMessageHelper(message, multipart, "UTF-8");
        helper.setFrom(fromAddress);
        helper.setTo(toAddress);
        helper.setSubject("[" + brandName + "] " + title);
        helper.setText(html, true);

        for (ChartImage chart : chartImages) {
          byte[] imageBytes = Base64.getDecoder().decode(chart.base64());
          helper.addInline(chart.cid(), new ByteArrayResource(imageBytes), "image/png");
        }

        if (finalPdfBytes != null) {
          // 첨부 파일 이름도 위에서 구한 title 을 쓴다 — 발송 경로는 reportTitle 한 입구만 부른다.
          // 제목을 그대로 파일 이름으로 쓰면 /·:·줄바꿈에서 메일 클라이언트가 이름을 자르거나 첨부를 거부하므로,
          // 파일 이름에 쓸 수 없는 문자를 정리한 이름을 쓴다(제목이 쓸 수 없으면 작업 이름으로 대체, WD-1460).
          String pdfName = AttachmentFilenames.pdf(title, job.name());
          helper.addAttachment(pdfName, new ByteArrayResource(finalPdfBytes), "application/pdf");
        }

        // 발송 실패는 발송 지점에서 가린 실패로 바꾼다(WD-693) — 아래 catch 는 가리지 않은 메일 예외를 쥐지 않는다.
        masker.callMasked(() -> mailSender.send(message));
        sent++;
        SmtpFailureLog.info(
            log,
            "EmailDeliveryChannel sent report '{}' to {} for job {}",
            title,
            toAddress,
            job.id());
      } catch (Exception e) {
        // 개별 발송 실패는 다른 수신자에게 영향을 주지 않도록 continue
        failures.record("failed to send to", toAddress, e);
      }
    }
    return sent;
  }

  /**
   * 주소에 접근 판정을 기록한다. 같은 주소(대소문자 무시)가 이미 있으면 더 엄격한 판정을 남긴다(WD-1459) — 사내 사용자 등록과 외부 목록에 같은 주소가 겹쳐도
   * 가려야 하는 판정이 이긴다.
   */
  private static void mergeAccess(
      Map<String, ReportDeliveryAccess> accessByKey, String address, ReportDeliveryAccess access) {
    if (address == null || address.isBlank()) return;
    accessByKey.merge(addressKey(address), access, ReportDeliveryAccess::stricter);
  }

  /**
   * 발송 실패를 가려 기록한다(WD-686).
   *
   * <p>원래 예외는 서버 응답 원문을 담는다 — AUTH 단계 비밀번호·AUTH PLAIN 자격 증명(Base64)이 되울려 올 수 있다. 그래서 로그에는 가린 분류 문구와
   * 가린 사본(원래 클래스 이름·스택 위치는 그대로라 어느 단계에서 실패했는지는 보인다)만 남긴다. 스택은 첫 실패만 찍는다 — 수신자가 많으면 같은 스택이 수신자 수만큼
   * 반복된다. 마지막 실패의 문구·사본은 최종 예외에 그대로 다시 쓴다.
   */
  private static final class Failures {
    private final SmtpFailureMessages.CredentialMasker masker;
    private String lastDescribed;
    private Throwable lastMasked;

    Failures(SmtpFailureMessages.CredentialMasker masker) {
      this.masker = masker;
    }

    /** 실패 하나를 가려 로그로 남기고 마지막 실패로 기억한다. 첫 실패가 아니면 스택 없이 문구만 남긴다. */
    void record(String what, Object subject, Exception e) {
      boolean first = lastMasked == null;
      lastDescribed = masker.describe(e);
      if (first) {
        // 스택이 붙는 로그는 SmtpFailureLog 로만 남긴다(WD-693) — 가린 사본만 붙고, 그 사본을 최종 예외 cause 로도 쓴다.
        lastMasked =
            SmtpFailureLog.error(
                log, masker, e, "EmailDeliveryChannel {} {}: {}", what, subject, lastDescribed);
      } else {
        lastMasked = masker.maskedCopy(e);
        SmtpFailureLog.error(log, "EmailDeliveryChannel {} {}: {}", what, subject, lastDescribed);
      }
    }
  }

  /**
   * 리포트 전문 내보내기 판정 결과(WD-1421). 「허용」·「정책 차단」·「열람 차단」·「확인 불가」 네 가지를 이름으로 구분한다.
   *
   * <p>왜 별도 타입인가: 예전에는 {@code Optional<String>} 의 null 을 「모름」 세 번째 상태로 쓰고, 안내 문구도 차단 종류와 상관없이 같은
   * 문장에 웹 안내를 붙였다. 종류를 이름으로 두면 (1) null Optional 함정이 없고 (2) 웹 안내를 웹에서 실제로 볼 수 있는 종류(정책 차단)에만 붙일 수
   * 있다.
   *
   * @param kind 판정 종류
   * @param reason 차단 사유 문구 — 정책 차단·열람 차단일 때만 있다(그 밖은 null)
   */
  private record ContentCheck(Kind kind, String reason) {
    private enum Kind {
      /** 내보내도 된다(등급 없음 포함). */
      ALLOWED,
      /** export_policy 가 막는다 — 웹 열람은 되므로 웹 확인 안내를 붙일 수 있다. */
      POLICY_BLOCKED,
      /** 작업 소유자의 자격으로 열 수 없는 등급 — 웹 열람도 막혀 웹 확인 안내를 붙이지 않는다. */
      LEVEL_BLOCKED,
      /** 실행 행이 없거나 판정이 실패해 등급을 모른다(fail-closed). */
      UNKNOWN
    }

    static ContentCheck allowed() {
      return new ContentCheck(Kind.ALLOWED, null);
    }

    static ContentCheck unknown() {
      return new ContentCheck(Kind.UNKNOWN, null);
    }

    /** 차단 사유의 종류로 판정 종류를 정한다 — 문구를 비교하지 않으므로 문구가 바뀌어도 분기는 그대로다(WD-1449). */
    static ContentCheck blocked(BlockReason reason) {
      // switch 식이라 정책 쪽 종류가 늘면 여기서 컴파일 오류가 나 새 종류가 조용히 정책 차단으로 취급되지 않는다
      Kind kind =
          switch (reason.kind()) {
            case LEVEL -> Kind.LEVEL_BLOCKED;
            case POLICY -> Kind.POLICY_BLOCKED;
          };
      return new ContentCheck(kind, reason.message());
    }
  }

  /**
   * 리포트 전문(PDF 첨부·본문 섹션)을 메일에 실어도 되는지 판정한다(WD-1421).
   *
   * <p>실행 행이 없거나 판정이 예외를 던지면 등급을 확인할 수 없으므로 안전하게 싣지 않는다(fail-closed) — 이때 안내는 「정책이 막았다」가 아니라 「확인하지
   * 못했다」로 쓴다. 메일 자체는 계속 나간다 — 판정 실패가 리포트 알림을 막아서는 안 된다.
   */
  private ContentCheck checkContentExport(ProactiveJobResponse job, Long executionId) {
    try {
      return executionRepository
          .findById(executionId)
          .map(exec -> exportPolicy.findBlockReason(exec.securityLevel(), job.userId()))
          .map(reason -> reason.map(ContentCheck::blocked).orElseGet(ContentCheck::allowed))
          .orElseGet(ContentCheck::unknown); // 실행 행 없음 — 등급을 모른다.
    } catch (Exception e) {
      // 메일 코드는 Logger 를 직접 부르지 않는다(WD-693, SmtpFailureLog).
      SmtpFailureLog.warn(
          log,
          "EmailDeliveryChannel 등급 판정 실패 — job {}, execution {}: {}",
          job.id(),
          executionId,
          e.getMessage());
      return ContentCheck.unknown();
    }
  }

  /**
   * 판정 결과를 본문 안내 문구로 바꾼다(허용이면 비어 있음). 문구에는 이번 메일에서 실제로 뺀 것({@code omitted})만 적는다 — 첨부를 끈 메일에 받지 않은
   * PDF 를 뺐다고 쓰지 않게. 웹 확인 문장은 웹 열람이 되는 정책 차단에만 붙인다.
   */
  private Optional<String> contentNotice(ContentCheck check, String omitted) {
    return switch (check.kind()) {
      case ALLOWED -> Optional.empty();
      case UNKNOWN -> Optional.of("리포트 보안 등급을 확인하지 못해 리포트 전문(" + omitted + ")을 메일에 싣지 않았습니다.");
      case LEVEL_BLOCKED -> Optional.of(blockedNotice(omitted, check.reason()));
      case POLICY_BLOCKED -> Optional.of(withWebHint(blockedNotice(omitted, check.reason())));
    };
  }

  private static String blockedNotice(String omitted, String reason) {
    return "보안 등급 정책에 따라 리포트 전문("
        + omitted
        + ")을 메일에 싣지 않았습니다 — "
        + (reason.endsWith(".") ? reason : reason + ".");
  }

  /**
   * 이번 메일에서 요약 말고 실제로 빠지는 전문의 이름(WD-1449). HTML 리포트가 있으면 본문에는 요약만 실리므로 PDF 첨부만 전문이고(첨부도 없으면 빠질 전문이
   * 없어 빈 문자열), HTML 리포트가 없으면 본문 섹션 전문(본문 상세)이 실리므로 첨부 여부와 상관없이 본문 상세가 빠지고 첨부를 요청했으면 PDF 첨부도 더해진다.
   *
   * <p>빈 문자열은 열람 판정(BLOCKED·UNKNOWN)에서만 나온다 — 요약만 빠지는 메일이다. export_policy 갈래는 전문이 나갈 때만 이 값을 쓰므로 빈
   * 문자열이 되지 않는다.
   */
  private static String omittedContent(boolean attachPdfRequested, boolean hasHtmlReport) {
    if (attachPdfRequested) return hasHtmlReport ? "PDF 첨부" : "PDF 첨부·본문 상세";
    return hasHtmlReport ? "" : "본문 상세";
  }

  /** 「웹에서 확인」 문장은 본문에 「웹에서 보기」 링크가 있을 때만 붙인다 — 링크 없는 안내가 되지 않게. */
  private String withWebHint(String notice) {
    return hasWebLink() ? notice + " 웹에서 전체 리포트를 확인하세요." : notice;
  }

  /** 「웹에서 보기」 링크를 만들 수 있는지(app.base-url 설정 여부). */
  private boolean hasWebLink() {
    return appBaseUrl != null && !appBaseUrl.isBlank();
  }

  /**
   * 이메일 본문 HTML을 Thymeleaf 템플릿으로 렌더링한다.
   *
   * <p>summary 텍스트를 본문 상단에 표시하고, "웹에서 보기" 링크(reportUrl)를 포함한다. reportUrl은 appBaseUrl이 설정된 경우에만
   * 생성되며, 열 수 없는 리포트(BLOCKED)에는 appBaseUrl 이 있어도 비운다(WD-1449).
   */
  private String renderTemplate(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      List<Map<String, Object>> templateSections,
      String contentNotice,
      ReportDeliveryAccess access,
      String title) {
    // "웹에서 보기" URL 구성: baseUrl이 없으면 빈 문자열(템플릿에서 조건부 표시)
    // BLOCKED 는 링크도 비운다(WD-1449) — 웹 리포트는 작업 소유자만 열 수 있고 그 소유자가 requireReportViewable 에서
    // 403 이라 누구에게도 열리지 않는다(열 수 없는 링크는 막힌 길로 이끈다).
    // UNKNOWN 은 링크를 남긴다 — 판정 실패는 대개 일시 장애이고 웹이 열 때 다시 판정한다.
    String reportUrl = "";
    if (hasWebLink() && access != ReportDeliveryAccess.BLOCKED) {
      reportUrl =
          appBaseUrl + "/ai-insights/jobs/" + job.id() + "/executions/" + executionId + "/report";
    }

    Context ctx = new Context();
    ctx.setVariable("title", title);
    ctx.setVariable("jobName", job.name());
    ctx.setVariable("generatedAt", LocalDateTime.now().format(DISPLAY_FORMATTER));
    ctx.setVariable("sections", templateSections);
    // summary 마크다운을 HTML로 변환하여 이메일에서 굵게, 목록 등이 렌더링되도록 한다
    // 열 수 없는 리포트면 요약을 만들지 않는다(notificationSummary 도 부르지 않아 출처 미확인 수치 경고 줄도 빠진다) — 빈 문자열이면 요약 박스가
    // 그려지지 않는다(WD-1423).
    ctx.setVariable(
        "summary",
        access.visible() ? reportRenderUtils.markdownToHtml(result.notificationSummary()) : "");
    ctx.setVariable("reportUrl", reportUrl);
    // 정책(또는 등급 확인 실패)으로 리포트 전문을 싣지 않은 경우의 안내 문구(아니면 null) — 템플릿에서 th:text 로만 출력한다(WD-1421)
    ctx.setVariable("contentNotice", contentNotice);
    // 화이트라벨링: 템플릿 푸터의 브랜드명 표기에 사용
    ctx.setVariable("brandName", brandName);
    return templateEngine.process("proactive-report", ctx);
  }

  /**
   * 주소 비교 키 — 앞뒤 공백을 떼고 대소문자를 무시한다(WD-299).
   *
   * <p>왜 한 곳에 두나: 이 키가 「같은 주소」의 유일한 정의여야 한다. 중복 제거({@link #distinctAddresses})와 주소별 열람 판정 조회, 아웃박스
   * 경로의 외부 주소 대조가 각자 규칙을 쓰면 서로 어긋나 같은 사람이 다른 판정으로 두 번 받거나 가려야 할 주소가 새 나간다.
   */
  public static String addressKey(String address) {
    return address.trim().toLowerCase(Locale.ROOT);
  }

  /**
   * 대소문자를 가리지 않고 같은 주소를 하나로 합친다(WD-299). 순서는 처음 나온 순서, 표기는 처음 나온 것을 유지한다. 알림 아웃박스 경로({@code
   * ProactiveJobNotificationMapper})의 외부 이메일을 합칠 때도 이 메서드를 쓴다.
   *
   * @param addresses 등록 사용자 주소와 외부 이메일을 이은 목록
   * @return 받는 사람마다 한 번씩만 남긴 목록
   */
  public static List<String> distinctAddresses(List<String> addresses) {
    Map<String, String> byKey = new LinkedHashMap<>();
    for (String address : addresses) {
      if (address == null || address.isBlank()) continue;
      String trimmed = address.trim();
      byKey.putIfAbsent(addressKey(trimmed), trimmed);
    }
    return new ArrayList<>(byKey.values());
  }
}
