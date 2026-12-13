package com.smartfirehub.proactive.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.service.NotificationDispatcher;
import com.smartfirehub.proactive.dto.AnomalyEvent;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.dto.ReportTemplateResponse;
import com.smartfirehub.proactive.exception.ProactiveJobException;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.proactive.repository.ProactiveJobRepository;
import com.smartfirehub.proactive.repository.ReportTemplateRepository;
import com.smartfirehub.proactive.service.delivery.DeliveryAudience;
import com.smartfirehub.proactive.service.delivery.DeliveryChannel;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccess;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccessResolver;
import com.smartfirehub.settings.model.AiBehaviorDefaults;
import com.smartfirehub.settings.model.AiCredential;
import com.smartfirehub.settings.model.UnknownAgentTypeException;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.tenant.repository.TenantRepository;
import com.smartfirehub.user.dto.UserResponse;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import tools.jackson.databind.json.JsonMapper;

/**
 * ProactiveJobAsyncRunner 의 AI 자격증명 분기(2026-09 타입형 전환) 단위 테스트.
 *
 * <p>(리뷰 라운드 1 지적) 이 클래스는 배경 잡(unattended)이라 잘못된 자격증명이 흘러도 사용자에게 보이는 오류가 없다 — 청구서에만 나타난다. {@code
 * executeJob()} 은 {@code @Async} 라 프록시를 거치지 않는 단위 테스트에서는 동기 호출로 검증한다({@code
 * PipelineAsyncRunnerTest} 와 같은 패턴). 무거운
 * 협력자(Repository/ContextCollector/AiClient/NotificationDispatcher)는 전부 Mockito 로 대체하고, 이 클래스가 직접
 * 만드는 스위치 하나(opencode 분기 / fail-closed)만 검증한다 — 나머지(템플릿 조회, 발송, 다음 실행 시각 계산 등)는 이 테스트의 관심사가 아니다.
 */
@ExtendWith(MockitoExtension.class)
class ProactiveJobAsyncRunnerTest {

  @Mock ProactiveJobRepository proactiveJobRepository;
  @Mock ProactiveJobExecutionRepository executionRepository;
  @Mock ReportTemplateRepository reportTemplateRepository;
  @Mock ProactiveContextCollector contextCollector;
  @Mock ProactiveAiClient aiClient;
  @Mock AiCredentialService aiCredentialService;
  @Mock SettingsService settingsService;
  @Mock NotificationDispatcher notificationDispatcher;
  @Mock ProactiveOwnerEligibility ownerEligibility;
  @Mock DeliveryChannel chatChannel;
  @Mock TenantRepository tenantRepository;
  @Mock MetricSqlAccessChecker metricSqlAccessChecker;
  @Mock ReportDeliveryAccessResolver reportDeliveryAccessResolver;
  @Mock com.smartfirehub.proactive.service.delivery.ActiveRecipientResolver recipientResolver;
  private final ProactiveExecutionRegistry executionRegistry = new ProactiveExecutionRegistry();

  /** 실행 테넌트(WD-174 워크스페이스 정지 확인이 컨텍스트에서 읽는다). */
  private static final long TENANT_ID = 1L;

  private ProactiveJobAsyncRunner runner;

  private static final Long JOB_ID = 10L;
  private static final Long USER_ID = 1L;
  private static final Long EXECUTION_ID = 100L;

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
    // 성공·실패·건너뜀·경합 패배 어느 경로든 실행이 끝나면 등록부에서 빠져야 한다 — 남으면 하트비트가 계속 돌아 정리기가 영영 닫지 못한다(리뷰 I-6).
    assertThat(executionRegistry.snapshot()).as("실행 종료 뒤 등록 해제").isEmpty();
  }

  /**
   * 행 생성이나 등록이 실패해도 사전에 잡은 실행 슬롯(runningJobs)이 풀려야 한다 — 안 풀리면 그 잡은 다시 실행할 수 없다(리뷰 M-10). 등록은 테넌트
   * 컨텍스트가 없으면 던진다.
   */
  @Test
  void 등록이_실패해도_실행_슬롯을_푼다() {
    ConcurrentHashMap<Long, AtomicBoolean> slots = new ConcurrentHashMap<>();
    slots.put(JOB_ID, new AtomicBoolean(true));
    runner.setRunningJobs(slots);
    TenantContext.clear();
    // 잡 조회까지 가지 않는 경로라 공통 스텁을 지운다(엄격 스텁의 미사용 경고 방지).
    reset(proactiveJobRepository);

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(RuntimeException.class);

    assertThat(slots.get(JOB_ID).get()).isFalse();
  }

  /** 실행 행 생성이 실패해도 실행 슬롯을 푼다(리뷰 M-10). */
  @Test
  void 실행_행_생성이_실패해도_실행_슬롯을_푼다() {
    ConcurrentHashMap<Long, AtomicBoolean> slots = new ConcurrentHashMap<>();
    slots.put(JOB_ID, new AtomicBoolean(true));
    runner.setRunningJobs(slots);
    // 행 생성에서 멈추는 경로라 공통 스텁을 지우고 생성 실패만 둔다(엄격 스텁의 미사용 경고 방지).
    reset(proactiveJobRepository, executionRepository);
    when(executionRepository.create(JOB_ID)).thenThrow(new IllegalStateException("db down"));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(IllegalStateException.class);

    assertThat(slots.get(JOB_ID).get()).isFalse();
  }

  @BeforeEach
  void setUp() {
    // deliveryChannels 는 목 채널 하나짜리 실제 리스트 — Mockito 로 List<DeliveryChannel> 자체를 모킹하면
    // for-each 순회에서 iterator() 가 null 을 돌려줘 NPE 가 난다. 채널 하나는 WD-166 건너뜀 테스트가
    // 「전달하지 않았다」를 확인하려고 둔다(다른 테스트에서는 deliver 가 아무것도 하지 않는 목이다).
    runner =
        new ProactiveJobAsyncRunner(
            proactiveJobRepository,
            executionRepository,
            reportTemplateRepository,
            contextCollector,
            aiClient,
            aiCredentialService,
            settingsService,
            JsonMapper.builderWithJackson2Defaults().build(),
            List.of(chatChannel),
            notificationDispatcher,
            ownerEligibility,
            tenantRepository,
            new ProactiveReportLevelRecorder(executionRepository),
            metricSqlAccessChecker,
            executionRegistry,
            reportDeliveryAccessResolver,
            recipientResolver);
    // 운영에서는 스케줄러·요청이 테넌트 컨텍스트를 세운 채 실행기를 부른다 — 기본은 ACTIVE 워크스페이스(WD-174)
    TenantContext.set(TENANT_ID);
    lenient().when(tenantRepository.isActive(TENANT_ID)).thenReturn(true);
    // 기본은 자격 있는 주인(WD-166) — 건너뜀 테스트만 사유를 돌려주게 바꾼다
    lenient().when(ownerEligibility.findIneligibilityReason(USER_ID)).thenReturn(Optional.empty());
    lenient().when(chatChannel.type()).thenReturn("CHAT");
    // 기본은 열 수 있는 리포트(VISIBLE) — 기존 테스트가 판정 도입 전 동작 그대로 통과하게 한다(WD-1423)
    lenient()
        .when(reportDeliveryAccessResolver.resolve(any(), any()))
        .thenReturn(ReportDeliveryAccess.VISIBLE);
    // 기본은 모든 수신자를 받을 수 있음(WD-1469) — 입력 id 를 그대로 활성 사용자로 돌려줘 기존 아웃박스 시험이 수신자 없는 요청으로 약해지지
    // 않게 한다. 거르기 시험만 특정 id 로 덮어쓴다.
    lenient()
        .when(recipientResolver.activeUsers(anyList()))
        .thenAnswer(
            inv -> {
              List<Long> ids = inv.getArgument(0);
              return ids.stream().map(ProactiveJobAsyncRunnerTest::activeUser).toList();
            });

    ProactiveJobResponse job =
        new ProactiveJobResponse(
            JOB_ID,
            USER_ID,
            null,
            null,
            "테스트 잡",
            "요약해줘",
            "0 0 * * *",
            "Asia/Seoul",
            true,
            "SCHEDULE",
            Map.of(),
            null,
            null,
            null,
            null,
            null);
    when(proactiveJobRepository.findById(JOB_ID, USER_ID)).thenReturn(Optional.of(job));
    when(executionRepository.create(JOB_ID)).thenReturn(EXECUTION_ID);
    lenient()
        .when(executionRepository.updateStatus(eq(EXECUTION_ID), eq("RUNNING"), any(), isNull()))
        .thenReturn(true);
    lenient()
        .when(executionRepository.updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any()))
        .thenReturn(true);
    lenient().when(executionRepository.updateError(eq(EXECUTION_ID), anyString())).thenReturn(true);
    // 이상 탐지 실행(WD-171)은 4인자 수집을 쓰므로 이 기본 스텁을 쓰지 않는다 — lenient
    lenient().when(contextCollector.collectContext(any(), eq(JOB_ID), any())).thenReturn("{}");
    // WD-766: 러너는 유형과 무관하게 ai.model 을 읽는다 — 운영처럼 코드 기본값을 돌려준다(opencode 테스트는 덮어쓴다).
    lenient()
        .when(settingsService.getValue("ai.model"))
        .thenReturn(Optional.of(AiBehaviorDefaults.MODEL));
  }

  /**
   * 옵션 3 폐기(2026-09-19, 이슈 #693, Ruling #32) — 이 테스트는 그 결정을 고정하던 이전 핀 테스트({@code apiKey=""}, {@code
   * oauthToken=null} 만 확인)를 뒤집는다. ai-agent 의 {@code buildOpenCodeConfig} 가 이제 provider 블록을 요청 바디로
   * 직접 받아 조립하므로, {@link ProactiveAiClient#execute} 가 실제 자격증명을 받아야 한다 — 예전처럼 빈 값을 보내면 그 provider 블록이
   * 빈 채로 조립돼 프로액티브 리포트 생성이 깨진다.
   *
   * <p>이슈 #695 이후 이 러너는 평면 문자열로 풀어내지 않고 {@link AiCredential} 을 그대로 넘긴다 — 바디 조립은 {@code applyTo()} 한
   * 곳이 맡는다. 그래서 여기서는 "해석된 자격증명이 손상 없이 그대로 전달되는가"와 "테넌트 ai.model 이 함께 실리는가"(WD-766 부터 모든 유형)를 본다.
   */
  @Test
  void opencode_자격증명이면_에이전트에_자격증명과_모델이_그대로_전달된다() {
    AiCredential.Opencode credential =
        new AiCredential.Opencode("openai", "https://api.openai.com/v1", "medium", "sk-oai-secret");
    when(aiCredentialService.resolve()).thenReturn(credential);
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("openai/gpt-4o"));
    when(aiClient.execute(eq(USER_ID), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(new ProactiveResult("제목", List.of(), null, null, "요약 내용", null));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<AiCredential> credentialCaptor = ArgumentCaptor.forClass(AiCredential.class);
    ArgumentCaptor<String> modelCaptor = ArgumentCaptor.forClass(String.class);
    verify(aiClient)
        .execute(
            eq(USER_ID),
            anyString(),
            anyString(),
            credentialCaptor.capture(),
            modelCaptor.capture(),
            any(),
            any(),
            any());

    assertThat(credentialCaptor.getValue()).isEqualTo(credential);
    assertThat(modelCaptor.getValue()).isEqualTo("openai/gpt-4o");
  }

  /**
   * [WD-163] 실행은 작업 소유자가 쓸 수 있는 양식(기본·본인)만 읽는다 — 수정 전에 남의 양식이 연결된 작업이 그 양식의 섹션·지시문을 계속 끌어 쓰지 않고,
   * 삭제된 양식처럼 기본 형식(template=null)으로 돌아간다. 같은 stub 이 양식을 돌려주면 그대로 실리는 것을 양성 대조로 함께 본다.
   */
  @Test
  void 작업_소유자가_쓸_수_없는_양식이면_양식_없이_실행한다() {
    long templateId = 77L;
    ProactiveJobResponse job =
        new ProactiveJobResponse(
            JOB_ID,
            USER_ID,
            templateId,
            "남의 양식",
            "테스트 잡",
            "요약해줘",
            "0 0 * * *",
            "Asia/Seoul",
            true,
            "SCHEDULE",
            Map.of(),
            null,
            null,
            null,
            null,
            null);
    when(proactiveJobRepository.findById(JOB_ID, USER_ID)).thenReturn(Optional.of(job));
    when(aiCredentialService.resolve())
        .thenReturn(new AiCredential.Opencode("openai", "https://api.openai.com/v1", "", "sk"));
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("openai/gpt-4o"));
    when(aiClient.execute(eq(USER_ID), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(new ProactiveResult("제목", List.of(), null, null, "요약 내용", null));

    // 소유자 범위 밖 → 양식 없이
    when(reportTemplateRepository.findVisibleTo(templateId, USER_ID)).thenReturn(Optional.empty());
    runner.executeJob(JOB_ID, USER_ID, null);

    // 양성 대조: 소유자 범위 안 → 양식이 실린다
    when(reportTemplateRepository.findVisibleTo(templateId, USER_ID))
        .thenReturn(
            Optional.of(
                new ReportTemplateResponse(
                    templateId,
                    "내 양식",
                    null,
                    List.of(Map.of("key", "s")),
                    "formal",
                    USER_ID,
                    false,
                    LocalDateTime.now(),
                    LocalDateTime.now())));
    runner.executeJob(JOB_ID, USER_ID, null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> templateCaptor = ArgumentCaptor.forClass(Map.class);
    verify(aiClient, times(2))
        .execute(
            eq(USER_ID),
            anyString(),
            anyString(),
            any(),
            any(),
            templateCaptor.capture(),
            any(),
            any());
    assertThat(templateCaptor.getAllValues().get(0)).isNull();
    assertThat(templateCaptor.getAllValues().get(1)).containsEntry("style", "formal");
    // 소유자 범위 없이 id 로만 읽는 경로는 쓰지 않는다
    verify(reportTemplateRepository, never()).findById(anyLong());
  }

  /** [WD-171] 이상 탐지로 시작된 실행은 감지된 이상을 컨텍스트 수집에 넘긴다 — 예약·수동 실행(이벤트 없음)은 기존 수집을 그대로 쓴다(대조). */
  @Test
  void 이상_탐지_실행은_이상을_컨텍스트_수집에_넘긴다() {
    when(aiCredentialService.resolve())
        .thenReturn(new AiCredential.Opencode("openai", "https://api.openai.com/v1", "", "sk"));
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("openai/gpt-4o"));
    when(aiClient.execute(eq(USER_ID), any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(new ProactiveResult("제목", List.of(), null, null, "요약 내용", null));
    AnomalyEvent event =
        new AnomalyEvent(
            JOB_ID, USER_ID, "m1", "실패율", 0.9, 0.1, 0.05, 16.0, "high", List.of(0.1, 0.12));
    when(contextCollector.collectContext(any(), eq(JOB_ID), any(), eq(event)))
        .thenReturn("{\"anomaly\":{}}");

    runner.executeJob(JOB_ID, USER_ID, event);

    verify(contextCollector).collectContext(any(), eq(JOB_ID), eq(USER_ID), eq(event));
    // WD-198: 실행 id 가 ai-agent 로 넘어가고(MCP 호출 헤더로 되돌아와 리포트 등급을 남긴다), 이상을 일으킨 지표 SQL 의 등급도 판정된다
    verify(aiClient)
        .execute(
            eq(USER_ID),
            anyString(),
            eq("{\"anomaly\":{}}"),
            any(),
            any(),
            any(),
            any(),
            eq(EXECUTION_ID));
    verify(metricSqlAccessChecker).noteMetricLevel(any(), eq("m1"), eq(USER_ID));
  }

  /**
   * 모델 접두사 가드(이슈 #695) — {@code ai.model} 이 opencode 형식이 아니면(설정 안 함이라 기본값 {@code claude-sonnet-5} 로
   * 떨어지는 경우 포함) 호출 <b>전에</b> 막는다.
   *
   * <p>이전 동작은 빈 모델을 그대로 넘겨 ai-agent 의 고정 기본값(슬래시 없음)이 대신 실리게 두는 것이었고, 실패는 ai-agent 안쪽에서 원인 불명으로 났다.
   * 채팅·분류에는 이미 있던 검사가 이 경로에만 없었다 — 이제 세 경로가 같은 검사와 같은 문구를 쓴다. 배경 잡이라 사용자에게 보이는 오류가 없으므로, 분명한 설정 오류로
   * {@code execution.error} 에 남는 것이 중요하다.
   */
  @Test
  void opencode_ai모델이_형식에_맞지_않으면_호출전에_FAILED로_기록된다() {
    when(aiCredentialService.resolve())
        .thenReturn(new AiCredential.Opencode("openai", "https://api.openai.com/v1", "", "sk-oai"));
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of(AiBehaviorDefaults.MODEL));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(ProactiveJobException.class);

    verify(aiClient, never()).execute(any(), any(), any(), any(), any(), any(), any(), any());
    verify(executionRepository).updateError(eq(EXECUTION_ID), anyString());
  }

  /**
   * [WD-134] 실패한 실행도 마지막 실행 시각과 다음 실행 시각을 갱신한다.
   *
   * <p>예전에는 성공 경로에서만 갱신해서, 계속 실패하는 예약 작업이 목록에서 「마지막 실행 -」·지난 시각의 「다음 실행」으로 남았다.
   */
  @Test
  void 실행이_실패해도_마지막_실행과_다음_실행_시각을_갱신한다() {
    // 스케줄에 등록된 활성 잡 — 등록 시점에 계산한 다음 실행 시각이 이미 지나간 상태
    LocalDateTime stale = LocalDateTime.of(2026, 1, 1, 0, 0);
    when(proactiveJobRepository.findById(JOB_ID, USER_ID))
        .thenReturn(Optional.of(job(true, stale)));
    when(aiCredentialService.resolve())
        .thenReturn(new AiCredential.Opencode("openai", "https://api.openai.com/v1", "", "sk-oai"));
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of(AiBehaviorDefaults.MODEL));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(ProactiveJobException.class);

    verify(executionRepository).updateError(eq(EXECUTION_ID), anyString());
    ArgumentCaptor<LocalDateTime> next = ArgumentCaptor.forClass(LocalDateTime.class);
    verify(proactiveJobRepository)
        .updateLastExecuted(eq(JOB_ID), notNull(), next.capture(), eq(stale));
    assertThat(next.getValue()).isAfter(stale);
  }

  /**
   * [WD-134] 비활성 잡을 「지금 실행」 해도 오지 않을 다음 실행 시각을 만들지 않는다.
   *
   * <p>스케줄에서 빠진 잡의 다음 실행 시각은 비어 있어야 상세에 「다음 실행」이 잘못 보이지 않고, 등록에 실패한 활성 잡의 「미등록」 표시(#354)도 남는다.
   */
  @Test
  void 스케줄에_없는_잡은_다음_실행_시각을_새로_만들지_않는다() {
    when(proactiveJobRepository.findById(JOB_ID, USER_ID))
        .thenReturn(Optional.of(job(false, null)));
    when(aiCredentialService.resolve())
        .thenReturn(new AiCredential.Opencode("openai", "https://api.openai.com/v1", "", "sk-oai"));
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of(AiBehaviorDefaults.MODEL));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(ProactiveJobException.class);

    verify(proactiveJobRepository).updateLastExecuted(eq(JOB_ID), notNull(), isNull(), isNull());
  }

  /** 활성 여부와 다음 실행 시각만 다른 테스트용 잡. */
  private static ProactiveJobResponse job(boolean enabled, LocalDateTime nextExecuteAt) {
    return new ProactiveJobResponse(
        JOB_ID,
        USER_ID,
        null,
        null,
        "테스트 잡",
        "요약해줘",
        "0 0 * * *",
        "Asia/Seoul",
        enabled,
        "SCHEDULE",
        Map.of(),
        null,
        nextExecuteAt,
        null,
        null,
        null);
  }

  /** [WD-134] 실행 시각 갱신이 실패해도 이미 기록한 실행 결과(성공)를 실패로 뒤집지 않는다. */
  @Test
  void 실행_시각_갱신이_실패해도_성공한_실행은_그대로_끝난다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(
            new ProactiveResult(
                "리포트",
                List.of(new ProactiveResult.Section("summary", "요약", "내용", null, null)),
                null,
                null,
                null,
                null));
    doThrow(new RuntimeException("DB 끊김"))
        .when(proactiveJobRepository)
        .updateLastExecuted(any(), any(), any(), any());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(executionRepository).updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any());
    verify(executionRepository, never()).updateError(any(), any());
  }

  /**
   * 불완전한 자격증명은 모델 검사보다 **먼저** 막힌다(리뷰 3b).
   *
   * <p>순서가 뒤집히면 providerId/baseUrl 이 비어 있는 테넌트가 "모델을 다시 선택하세요"라는 엉뚱한 안내를 받는다 — 고쳐야 할 것은 모델이 아니라 공급자
   * 설정이다. 배경 잡이라 그 문구가 {@code execution.error} 에 남는 것이 관리자가 얻는 유일한 단서다.
   */
  @Test
  void opencode_공급자설정이_비어있으면_모델안내가_아니라_공급자안내로_실패한다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Opencode("", "", "", "sk-oai"));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(ProactiveJobException.class);

    ArgumentCaptor<String> errorCaptor = ArgumentCaptor.forClass(String.class);
    verify(executionRepository).updateError(eq(EXECUTION_ID), errorCaptor.capture());
    assertThat(errorCaptor.getValue()).contains("공급자");
    assertThat(errorCaptor.getValue()).doesNotContain("모델을 다시 선택");
    verify(aiClient, never()).execute(any(), any(), any(), any(), any(), any(), any(), any());
  }

  /** [WD-766] sdk·cli·cli-api 도 채팅과 같은 테넌트 {@code ai.model} 을 싣는다(고정 haiku 가 아니다). */
  @Test
  void sdk_cli_cliApi_자격증명도_테넌트_ai모델을_싣는다() {
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("claude-opus-4-1"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(new ProactiveResult("제목", List.of(), null, null, "요약 내용", null));

    for (AiCredential credential :
        List.<AiCredential>of(
            new AiCredential.Sdk("", "sk-anthropic"),
            new AiCredential.Cli("oat-cli"),
            new AiCredential.CliApi("sk-cli-api"))) {
      clearInvocations(aiClient);
      when(aiCredentialService.resolve()).thenReturn(credential);

      runner.executeJob(JOB_ID, USER_ID, null);

      verify(aiClient)
          .execute(
              eq(USER_ID),
              anyString(),
              anyString(),
              eq(credential),
              eq("claude-opus-4-1"),
              any(),
              any(),
              any());
    }
  }

  /**
   * fail-closed 가드: 알 수 없는 agentType(손으로 고친 행 등)을 만나면 {@code resolve()} 가 던지는 {@code
   * UnknownAgentTypeException} 을 삼키고 빈 자격증명({@code Sdk("","")})으로 계속 진행하면 안 된다. {@code
   * executeJob()} 은 {@code @Async} 라 예외를 호출자에게 전파하지 않는 것이 정상 설계이므로(catch(Exception e) 가
   * executionRepository.updateError() 로 FAILED 기록 후 ProactiveJobException 으로 재포장), 이 테스트는 그 재포장된
   * 예외와 FAILED 기록 자체를 확인한다 — aiClient.execute() 가 전혀 불리지 않았다는 것도 함께 확인해 "빈 자격증명으로 계속 진행"이 일어나지 않았음을
   * 증명한다.
   */
  @Test
  void 알수없는_유형이면_빈_자격증명으로_계속하지_않고_FAILED로_기록된다() {
    when(aiCredentialService.resolve()).thenThrow(new UnknownAgentTypeException("martian"));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(ProactiveJobException.class);

    verify(aiClient, never()).execute(any(), any(), any(), any(), any(), any(), any(), any());
    verify(executionRepository).updateError(eq(EXECUTION_ID), anyString());
    verify(executionRepository, never()).updateResult(any(), any(), any(), any());
  }

  /**
   * [WD-166] 작업 주인이 실행 자격을 잃었으면(정지·제거·권한 회수) 리포트를 만들지도 보내지도 않는다 — 컨텍스트 수집·AI 호출·채널 전달·알림 큐가 모두 0
   * 이고, 실행 이력에는 사유 문구로 FAILED 가 남는다. 예외를 던지지 않고(매분 예약이면 오류 스택이 폭주) 마지막·다음 실행 시각 갱신은 그대로 돈다.
   */
  @Test
  void 작업_주인이_자격을_잃었으면_만들지도_보내지도_않고_사유를_남긴다() {
    for (String reason :
        List.of(
            ProactiveOwnerEligibility.REASON_OWNER_INACTIVE,
            ProactiveOwnerEligibility.REASON_OWNER_NO_PERMISSION)) {
      clearInvocations(executionRepository, proactiveJobRepository);
      when(ownerEligibility.findIneligibilityReason(USER_ID)).thenReturn(Optional.of(reason));

      // 예외 없이 끝난다
      runner.executeJob(JOB_ID, USER_ID, null);

      verify(executionRepository).updateError(EXECUTION_ID, reason);
      verify(executionRepository, never()).updateResult(any(), any(), any(), any());
      verify(proactiveJobRepository).updateLastExecuted(eq(JOB_ID), notNull(), any(), any());
    }
    verifyNoInteractions(contextCollector, aiClient, aiCredentialService, notificationDispatcher);
    verify(chatChannel, never()).deliver(any(), any(), any(), any());
  }

  /**
   * [WD-174] 워크스페이스가 정지됐으면 주인 자격 판정보다 먼저 멈춘다 — 「작업 주인이 정지됐거나…」라는 틀린 사유가 아니라 워크스페이스 정지 사유를 남기고, 컨텍스트
   * 수집·AI 호출·전달·알림 큐가 모두 0 이다. 여기까지 오는 것은 「지금 실행」(사람이 누른 실행)뿐이라 이력에 사유를 한 번 남긴다.
   */
  @Test
  void 워크스페이스가_정지됐으면_주인_자격을_보기_전에_정지_사유로_멈춘다() {
    when(tenantRepository.isActive(TENANT_ID)).thenReturn(false);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(executionRepository)
        .updateError(EXECUTION_ID, ProactiveJobAsyncRunner.REASON_TENANT_SUSPENDED);
    verify(executionRepository, never()).updateResult(any(), any(), any(), any());
    verifyNoInteractions(
        ownerEligibility, contextCollector, aiClient, aiCredentialService, notificationDispatcher);
    verify(chatChannel, never()).deliver(any(), any(), any(), any());
  }

  /** [WD-166] 양성 대조 — 자격 있는 주인의 작업은 그대로 실행되고 전달된다. */
  @Test
  void 자격_있는_주인의_작업은_그대로_실행되고_전달된다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(
            new ProactiveResult(
                "리포트",
                List.of(new ProactiveResult.Section("summary", "요약", "내용", null, null)),
                null,
                null,
                null,
                null));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(ownerEligibility).findIneligibilityReason(USER_ID);
    verify(executionRepository).updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any());
    verify(chatChannel).deliver(any(), eq(EXECUTION_ID), any(), any());
  }

  /** 정리기가 먼저 FAILED 로 닫았다면 늦은 AI 결과를 사용자에게 발송하지 않는다(WD-258). */
  @Test
  void 정리기와_경합에서_진_결과는_전달하지_않는다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenAnswer(
            ignored -> {
              assertThat(executionRegistry.snapshot()).containsEntry(EXECUTION_ID, TENANT_ID);
              return new ProactiveResult("리포트", List.of(), null, null, "요약 내용", null);
            });
    when(executionRepository.updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any()))
        .thenReturn(false);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel, never()).deliver(any(), any(), any(), any());
    verifyNoInteractions(notificationDispatcher);
    assertThat(executionRegistry.snapshot()).isEmpty();
  }

  // ---------- WD-1423: 발송 직전 리포트 등급 판정 ----------

  private void stubResultForDelivery() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(new ProactiveResult("리포트", List.of(), null, null, "요약 내용", null));
  }

  /** 기본 잡과 같되 config 만 바꿔 조회되게 한다(채널·수신자 시험용). */
  private void stubJobWithConfig(Map<String, Object> config) {
    when(proactiveJobRepository.findById(JOB_ID, USER_ID))
        .thenReturn(
            Optional.of(
                new ProactiveJobResponse(
                    JOB_ID,
                    USER_ID,
                    null,
                    null,
                    "테스트 잡",
                    "요약해줘",
                    "0 0 * * *",
                    "Asia/Seoul",
                    true,
                    "SCHEDULE",
                    config,
                    null,
                    null,
                    null,
                    null,
                    null)));
  }

  /**
   * WD-1478: 읽을 수 있는 항목이 없는 channels(type 없음)는 필터 없음이 아니라 어느 채널에도 안 맞는다 — 직접 경로가 아무 채널도 부르지 않는다.
   */
  @Test
  void execute_directPath_unreadableChannelsEntry_deliversToNoChannel() {
    stubResultForDelivery();
    stubJobWithConfig(Map.of("channels", List.of(Map.of("recipientUserIds", List.of(10)))));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel, never()).deliver(any(), any(), any(), any());
  }

  /** WD-1479: 목록이 아닌 channels 도 필터 없음이 아니라 어느 채널에도 안 맞는다 — 직접 경로가 아무 채널도 부르지 않는다. */
  @Test
  void execute_directPath_nonListChannels_deliversToNoChannel() {
    stubResultForDelivery();
    stubJobWithConfig(Map.of("channels", "EMAIL"));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel, never()).deliver(any(), any(), any(), any());
  }

  /** 직접 경로 — 판정 결과(BLOCKED)가 각 채널 deliver 에 그대로 넘어가고 deliveredChannels 는 지금처럼 기록된다. */
  @Test
  void execute_directPath_passesResolvedAccessToChannels() {
    stubResultForDelivery();
    when(reportDeliveryAccessResolver.resolve(EXECUTION_ID, USER_ID))
        .thenReturn(ReportDeliveryAccess.BLOCKED);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel)
        .deliver(
            any(),
            eq(EXECUTION_ID),
            any(),
            eq(DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED)));
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
    // 채널마다 다시 판정하지 않는다 — 실행당 한 번
    verify(reportDeliveryAccessResolver, times(1)).resolve(any(), any());
  }

  /**
   * WD-1459: 주인이 VISIBLE 이면 설정된 모든 채널의 수신자 id 를 모아(비면 주인 — forUser 가 주인 판정을 먼저 돌려주므로 맵에는 넣지 않는다)
   * resolveRecipients 를 실행당 정확히 한 번만 부르고, 그 결과로 만든 audience 를 채널에 넘긴다.
   */
  @Test
  void ownerVisible_resolvesRecipientsOnce_andPassesAudience() {
    stubResultForDelivery();
    // CHAT 은 수신자 10·20, EMAIL 은 수신자 비어 있음(주인으로 대체) — 주인은 id 모음에 넣지 않는다
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10, 20),
                    "recipientEmails", List.of()),
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of("a@example.com"))));
    when(proactiveJobRepository.findById(JOB_ID, USER_ID))
        .thenReturn(
            Optional.of(
                new ProactiveJobResponse(
                    JOB_ID,
                    USER_ID,
                    null,
                    null,
                    "테스트 잡",
                    "요약해줘",
                    "0 0 * * *",
                    "Asia/Seoul",
                    true,
                    "SCHEDULE",
                    config,
                    null,
                    null,
                    null,
                    null,
                    null)));
    Map<Long, ReportDeliveryAccess> recipients =
        Map.of(
            USER_ID,
            ReportDeliveryAccess.VISIBLE,
            10L,
            ReportDeliveryAccess.VISIBLE,
            20L,
            ReportDeliveryAccess.BLOCKED);
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(recipients);

    runner.executeJob(JOB_ID, USER_ID, null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<java.util.Collection<Long>> ids =
        ArgumentCaptor.forClass(java.util.Collection.class);
    verify(reportDeliveryAccessResolver, times(1))
        .resolveRecipients(eq(EXECUTION_ID), ids.capture());
    assertThat(ids.getValue()).containsExactlyInAnyOrder(10L, 20L);
    verify(chatChannel)
        .deliver(
            any(),
            eq(EXECUTION_ID),
            any(),
            eq(new DeliveryAudience(USER_ID, ReportDeliveryAccess.VISIBLE, recipients)));
  }

  /** WD-1459: 주인이 못 보는 리포트는 수신자 조회를 하지 않는다 — 어차피 모두에게 주인 판정이 적용된다. */
  @Test
  void ownerBlocked_doesNotResolveRecipients() {
    stubResultForDelivery();
    when(reportDeliveryAccessResolver.resolve(EXECUTION_ID, USER_ID))
        .thenReturn(ReportDeliveryAccess.BLOCKED);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(reportDeliveryAccessResolver, never()).resolveRecipients(any(), any());
  }

  /** 아웃박스 경로 — enqueue 전에 한 번 판정한 값이 매퍼에 쓰여 Payload 요약이 짧은 BLOCKED 문구가 된다. */
  @Test
  void execute_outboxPath_passesResolvedAccessToMapper() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    // 수신자가 있어야 요청이 만들어진다(WD-1459 — 수신자 없는 요청은 enqueue 하지 않는다)
    stubJobWithConfig(Map.of("channels", List.of("CHAT")));
    when(reportDeliveryAccessResolver.resolve(EXECUTION_ID, USER_ID))
        .thenReturn(ReportDeliveryAccess.BLOCKED);

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher).enqueue(captor.capture());
    assertThat(captor.getValue().standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    verify(reportDeliveryAccessResolver, times(1)).resolve(any(), any());
    verify(chatChannel, never()).deliver(any(), any(), any(), any());
  }

  /**
   * WD-1480: 직접 경로 — 채널이 없는 작업(config 비어 있음)은 CHAT 만 보낸다. 예전에는 「필터 없음」이라 등록된 모든 채널(EMAIL 포함)로 갔다.
   */
  @Test
  void execute_directPath_noChannelsConfig_deliversChatOnly() {
    stubResultForDelivery();
    DeliveryChannel emailChannel = mock(DeliveryChannel.class);
    lenient().when(emailChannel.type()).thenReturn("EMAIL");
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "deliveryChannels", List.of(chatChannel, emailChannel));
    stubJobWithConfig(Map.of());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel).deliver(any(), eq(EXECUTION_ID), any(), any());
    verify(emailChannel, never()).deliver(any(), any(), any(), any());
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  /** WD-1480: 아웃박스 경로 — 채널이 없는 작업도 작업 주인에게 CHAT 요청 하나를 적재한다(예전에는 아무것도 안 보냈다). */
  @Test
  void execute_outboxPath_noChannelsConfig_enqueuesOwnerChat() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(Map.of());

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher).enqueue(captor.capture());
    assertThat(captor.getValue().recipients()).hasSize(1);
    assertThat(captor.getValue().recipients().get(0).userId()).isEqualTo(USER_ID);
    assertThat(captor.getValue().recipients().get(0).requestedChannels())
        .containsExactly(com.smartfirehub.notification.ChannelType.CHAT);
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  /** 받을 수 있는 사용자 응답 — 아웃박스 수신자 거르기 시험용(WD-1469). */
  private static UserResponse activeUser(long id) {
    return new UserResponse(
        id, "u" + id, "u" + id + "@x.com", "u" + id, true, LocalDateTime.now(), false);
  }

  /** WD-1469: 아웃박스 경로도 받을 수 없는 사용자(정지·제거·비활성)를 수신자에서 빼고 남은 사용자만 enqueue 한다. */
  @Test
  void execute_outboxPath_dropsUnreceivableRecipients() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of("channels", List.of(Map.of("type", "EMAIL", "recipientUserIds", List.of(10, 20)))));
    when(recipientResolver.activeUsers(List.of(10L, 20L))).thenReturn(List.of(activeUser(10)));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher).enqueue(captor.capture());
    assertThat(captor.getAllValues())
        .flatExtracting(com.smartfirehub.notification.NotificationRequest::recipients)
        .extracting("userId")
        .containsExactly(10L);
  }

  /** WD-1469: 모두 걸러지면 아웃박스에 넣지 않고 전달 채널도 기록하지 않는다 — 아무도 받지 않은 리포트가 「보냄」으로 남지 않게. */
  @Test
  void execute_outboxPath_allFiltered_skipsEnqueueAndDeliveredChannels() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of("channels", List.of(Map.of("type", "EMAIL", "recipientUserIds", List.of(10, 20)))));
    when(recipientResolver.activeUsers(List.of(10L, 20L))).thenReturn(List.of());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(notificationDispatcher, never()).enqueue(any());
    verify(executionRepository, never()).updateDeliveredChannels(any(), any());
  }

  /** WD-1469: 한 채널의 수신자만 모두 걸러지면 그 채널은 전달 채널에서 빠지고 남은 채널만 기록된다. */
  @Test
  void execute_outboxPath_channelWithNoReceivableRecipient_notRecordedAsDelivered() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(20)),
                Map.of("type", "EMAIL", "recipientUserIds", List.of(10)))));
    when(recipientResolver.activeUsers(List.of(20L, 10L))).thenReturn(List.of(activeUser(10)));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(notificationDispatcher).enqueue(any());
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("EMAIL"));
  }

  // ---------- WD-1508: 보낼 것이 있었는데 하나도 발송되지 않으면 완료 행에 사유를 남긴다 ----------

  /** 아웃박스 경로 — 모든 enqueue 가 실패하면 COMPLETED 는 그대로 두고 사유(채널·첫 예외 메시지)만 기록한다. */
  @Test
  void execute_outboxPath_allEnqueueFail_recordsDeliveryFailure() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of("channels", List.of(Map.of("type", "CHAT", "recipientUserIds", List.of(10)))));
    doThrow(new IllegalStateException("redis down")).when(notificationDispatcher).enqueue(any());

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<String> message = ArgumentCaptor.forClass(String.class);
    verify(executionRepository, times(1))
        .updateDeliveryFailure(eq(EXECUTION_ID), message.capture());
    assertThat(message.getValue()).startsWith("리포트 발송 실패 — 보낼 채널 ");
    assertThat(message.getValue())
        .isEqualTo("리포트 발송 실패 — 보낼 채널 1개(CHAT) 모두 실패: redis down");
    verify(executionRepository, never()).updateDeliveredChannels(any(), any());
    verify(executionRepository, never()).updateError(any(), any());
  }

  /** 아웃박스 경로 — 예외에 메시지가 없으면(NPE 등) 사유 끝에 예외 클래스 이름을 넣어 원인이 비지 않게 한다. */
  @Test
  void execute_outboxPath_allEnqueueFailWithoutMessage_usesExceptionClassName() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of("channels", List.of(Map.of("type", "CHAT", "recipientUserIds", List.of(10)))));
    doThrow(new NullPointerException()).when(notificationDispatcher).enqueue(any());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(executionRepository)
        .updateDeliveryFailure(
            EXECUTION_ID, "리포트 발송 실패 — 보낼 채널 1개(CHAT) 모두 실패: NullPointerException");
  }

  /** 아웃박스 경로 — 앞 묶음은 적재되고 뒤 묶음만 실패하면 일부 성공이라 메모 없이 성공 채널만 기록한다. */
  @Test
  void execute_outboxPath_partialEnqueueFail_noDeliveryFailure() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10, 20),
                    "recipientEmails", List.of()))));
    // 수신자 판정이 갈려(10 VISIBLE, 20 BLOCKED) 요청이 두 묶음으로 나뉜다 — 첫 enqueue 는 성공, 둘째는 실패
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(
                USER_ID,
                ReportDeliveryAccess.VISIBLE,
                10L,
                ReportDeliveryAccess.VISIBLE,
                20L,
                ReportDeliveryAccess.BLOCKED));
    doNothing()
        .doThrow(new IllegalStateException("redis down"))
        .when(notificationDispatcher)
        .enqueue(any());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(notificationDispatcher, times(2)).enqueue(any());
    verify(executionRepository, never()).updateDeliveryFailure(any(), any());
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  /** 아웃박스 경로 — 보낼 요청이 처음부터 없으면(수신자 모두 걸러짐) 실패가 아니라 기록하지 않는다. */
  @Test
  void execute_outboxPath_noRequests_noDeliveryFailure() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of("channels", List.of(Map.of("type", "EMAIL", "recipientUserIds", List.of(10, 20)))));
    when(recipientResolver.activeUsers(List.of(10L, 20L))).thenReturn(List.of());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(notificationDispatcher, never()).enqueue(any());
    verify(executionRepository, never()).updateDeliveryFailure(any(), any());
  }

  /** 직접 경로 — 시도한 채널이 모두 deliver 예외면 채널 수·목록(시도 순서)·첫 예외 메시지로 사유를 기록한다. */
  @Test
  void execute_directPath_allDeliverFail_recordsDeliveryFailure() {
    stubResultForDelivery();
    DeliveryChannel emailChannel = mock(DeliveryChannel.class);
    lenient().when(emailChannel.type()).thenReturn("EMAIL");
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "deliveryChannels", List.of(chatChannel, emailChannel));
    stubJobWithConfig(Map.of("channels", List.of(Map.of("type", "CHAT"), Map.of("type", "EMAIL"))));
    doThrow(new IllegalStateException("chat boom"))
        .when(chatChannel)
        .deliver(any(), any(), any(), any());
    doThrow(new IllegalStateException("mail boom"))
        .when(emailChannel)
        .deliver(any(), any(), any(), any());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(executionRepository)
        .updateDeliveryFailure(
            EXECUTION_ID, "리포트 발송 실패 — 보낼 채널 2개(CHAT, EMAIL) 모두 실패: chat boom");
    verify(executionRepository, never()).updateDeliveredChannels(any(), any());
    verify(executionRepository, never()).updateError(any(), any());
  }

  /** 직접 경로 — 한 채널이라도 성공하면 메모 없이 성공 채널만 기록한다. */
  @Test
  void execute_directPath_partialDeliverFail_noDeliveryFailure() {
    stubResultForDelivery();
    DeliveryChannel emailChannel = mock(DeliveryChannel.class);
    lenient().when(emailChannel.type()).thenReturn("EMAIL");
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "deliveryChannels", List.of(chatChannel, emailChannel));
    stubJobWithConfig(Map.of("channels", List.of(Map.of("type", "CHAT"), Map.of("type", "EMAIL"))));
    doThrow(new IllegalStateException("mail boom"))
        .when(emailChannel)
        .deliver(any(), any(), any(), any());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(executionRepository, never()).updateDeliveryFailure(any(), any());
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  /** 직접 경로 — config 채널과 맞는 등록 채널이 없으면 시도한 것이 없으니 실패로 기록하지 않는다. */
  @Test
  void execute_directPath_noMatchingChannel_noDeliveryFailure() {
    stubResultForDelivery();
    stubJobWithConfig(Map.of("channels", List.of(Map.of("type", "EMAIL"))));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel, never()).deliver(any(), any(), any(), any());
    verify(executionRepository, never()).updateDeliveryFailure(any(), any());
  }

  /** 메모 쓰기가 예외를 던져도 실행은 COMPLETED 그대로 — 바깥 catch 로 새어 FAILED 가 되면 안 된다. */
  @Test
  void execute_deliveryFailureWriteThrows_keepsCompleted() {
    stubResultForDelivery();
    stubJobWithConfig(Map.of("channels", List.of(Map.of("type", "CHAT"))));
    doThrow(new IllegalStateException("chat boom"))
        .when(chatChannel)
        .deliver(any(), any(), any(), any());
    when(executionRepository.updateDeliveryFailure(any(), any()))
        .thenThrow(new IllegalStateException("db down"));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(executionRepository).updateDeliveryFailure(eq(EXECUTION_ID), anyString());
    verify(executionRepository).updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any());
    verify(executionRepository, never()).updateError(any(), any());
  }

  /**
   * WD-1469·WD-1504: 받을 수 있는지 판정이 실패하면 정지 여부를 모르는 사람에게 보내지 않는다(fail-closed) — enqueue·전달 기록 없이, 실행은
   * COMPLETED 가 아니라 사용자용 문구로 FAILED 가 된다(예전에는 COMPLETED 로 남아 화면이 성공으로 보였다).
   */
  @Test
  void execute_outboxPath_receivableLookupFails_recordsFailed() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of("channels", List.of(Map.of("type", "EMAIL", "recipientUserIds", List.of(10)))));
    when(recipientResolver.activeUsers(anyList())).thenThrow(new IllegalStateException("db down"));

    assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
        .isInstanceOf(ProactiveJobException.class);

    verify(executionRepository)
        .updateError(EXECUTION_ID, ProactiveJobAsyncRunner.REASON_RECIPIENTS_UNRESOLVED);
    verify(executionRepository, never()).updateResult(any(), eq("COMPLETED"), any(), any());
    verify(notificationDispatcher, never()).enqueue(any());
    verify(executionRepository, never()).updateDeliveredChannels(any(), any());
  }

  /**
   * WD-1504 리뷰: 받는 사람 조회 밖의 요청 만들기 실패(결과·설정 모양 등)는 「받는 사람 확인 실패·다시 실행」이 아니라 재시도를 권하지 않는 사유로 FAILED
   * 가 된다 — 다시 해도 같을 실패에 다시 실행을 권하지 않게.
   */
  @Test
  void execute_outboxPath_requestBuildFailsOtherwise_recordsNotPrepared() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    try (org.mockito.MockedStatic<ProactiveJobNotificationMapper> mapper =
        mockStatic(ProactiveJobNotificationMapper.class)) {
      mapper
          .when(
              () ->
                  ProactiveJobNotificationMapper.toRequestsByActiveUsers(
                      any(), any(), any(), any(), any()))
          .thenThrow(new IllegalStateException("payload"));

      assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
          .isInstanceOf(ProactiveJobException.class);
    }

    verify(executionRepository)
        .updateError(EXECUTION_ID, ProactiveJobAsyncRunner.REASON_DELIVERY_NOT_PREPARED);
    verify(executionRepository, never()).updateResult(any(), eq("COMPLETED"), any(), any());
    verify(notificationDispatcher, never()).enqueue(any());
  }

  /**
   * WD-1459: 아웃박스 경로 — 수신자 판정(10 VISIBLE, 20 BLOCKED)이 갈리면 판정별로 요청을 나눠 묶음 수만큼 enqueue 하고, 못 보는 묶음의
   * payload 는 작업 이름 제목 + 짧은 안내다. 직접 발송 채널은 호출되지 않는다.
   */
  @Test
  void execute_outboxPath_enqueuesOneRequestPerAccessGroup() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10, 20),
                    "recipientEmails", List.of())));
    stubJobWithConfig(config);
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(
                USER_ID,
                ReportDeliveryAccess.VISIBLE,
                10L,
                ReportDeliveryAccess.VISIBLE,
                20L,
                ReportDeliveryAccess.BLOCKED));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher, times(2)).enqueue(captor.capture());
    List<com.smartfirehub.notification.NotificationRequest> requests = captor.getAllValues();
    // 판정 등장 순서: 10(VISIBLE) 묶음 먼저, 20(BLOCKED) 묶음 다음
    assertThat(requests.get(0).standardPayload().title()).isEqualTo("리포트");
    assertThat(requests.get(0).standardPayload().summary()).isEqualTo("요약 내용");
    assertThat(requests.get(0).recipients()).extracting("userId").containsExactly(10L);
    assertThat(requests.get(1).standardPayload().title()).isEqualTo("테스트 잡");
    assertThat(requests.get(1).standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(requests.get(1).recipients()).extracting("userId").containsExactly(20L);
    verify(chatChannel, never()).deliver(any(), any(), any(), any());
  }

  /**
   * WD-1459 리뷰: 수신자 판정 구성(resolveRecipients)이 예외를 던져도 발송은 계속하되 모두에게 UNKNOWN 으로 가린다(fail-closed).
   */
  @Test
  void audienceBuildFails_fallsBackToUnknownAudienceAndStillDelivers() {
    stubResultForDelivery();
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenThrow(new IllegalStateException("db down"));

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel)
        .deliver(
            any(),
            eq(EXECUTION_ID),
            any(),
            eq(DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN)));
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  private static Map<String, Object> emailConfigWithExternal() {
    return Map.of(
        "channels",
        List.of(
            Map.of(
                "type", "EMAIL",
                "recipientUserIds", List.of(20),
                "recipientEmails", List.of("B@X.com"))));
  }

  /** WD-1459 리뷰: 외부 주소가 BLOCKED 구성원의 주소와 같으면(대소문자 무시) 그 구성원 판정의 묶음(가린 payload)으로 나간다. */
  @Test
  void outbox_externalSameAsBlockedUserEmail_goesToMaskedRequest() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(emailConfigWithExternal());
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(USER_ID, ReportDeliveryAccess.VISIBLE, 20L, ReportDeliveryAccess.BLOCKED));
    when(recipientResolver.membersByEmail(any())).thenReturn(Map.of("b@x.com", List.of(20L)));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher, times(1)).enqueue(captor.capture());
    com.smartfirehub.notification.NotificationRequest request = captor.getValue();
    assertThat(request.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(request.recipients()).hasSize(2);
  }

  /**
   * WD-1459 리뷰: 메일 주소 → 구성원 조회가 실패하면 공유 여부를 알 수 없으므로 외부 주소와 등록 수신자의 <b>메일</b>은 UNKNOWN 으로 닫는다. 리뷰
   * 후속: 사용자 id 로 가는 CHAT 은 주소와 무관하므로 가리지 않는다 — 수신자 20 의 CHAT 은 원문 요청, EMAIL 과 외부 주소는 가린 요청으로 정확히 두
   * 요청이 나간다.
   */
  @Test
  void outbox_recipientEmailLookupFails_emailFailsClosed_chatUnmasked() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT", "recipientUserIds", List.of(20), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(20),
                    "recipientEmails",
                    List.of("B@X.com")))));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(USER_ID, ReportDeliveryAccess.VISIBLE, 20L, ReportDeliveryAccess.VISIBLE));
    when(recipientResolver.membersByEmail(any())).thenThrow(new IllegalStateException("db down"));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher, times(2)).enqueue(captor.capture());
    com.smartfirehub.notification.NotificationRequest chat = captor.getAllValues().get(0);
    com.smartfirehub.notification.NotificationRequest mail = captor.getAllValues().get(1);
    // CHAT: 원문 그대로
    assertThat(chat.standardPayload().title()).isEqualTo("리포트");
    assertThat(chat.standardPayload().summary()).isEqualTo("요약 내용");
    assertThat(chat.recipients())
        .singleElement()
        .satisfies(
            rc -> {
              assertThat(rc.userId()).isEqualTo(20L);
              assertThat(rc.requestedChannels())
                  .containsExactly(com.smartfirehub.notification.ChannelType.CHAT);
            });
    // EMAIL: 등록 수신자(20)의 메일과 외부 주소 모두 UNKNOWN 으로 가린다
    assertThat(mail.standardPayload().title()).isEqualTo("테스트 잡");
    assertThat(mail.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.UNKNOWN.shortNotice());
    assertThat(mail.recipients())
        .extracting(
            com.smartfirehub.notification.Recipient::userId,
            com.smartfirehub.notification.Recipient::externalAddressIfAny)
        .containsExactly(
            org.assertj.core.api.Assertions.tuple(20L, null),
            org.assertj.core.api.Assertions.tuple(null, "B@X.com"));
    assertThat(mail.recipients())
        .allSatisfy(
            rc ->
                assertThat(rc.requestedChannels())
                    .containsExactly(com.smartfirehub.notification.ChannelType.EMAIL));
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT", "EMAIL"));
  }

  /**
   * WD-1459 리뷰 수정: 수신자로 고르지 않은 구성원(30, BLOCKED)의 주소를 외부 메일 칸에만 적어도 그 구성원 판정으로 가린다 — 구성원 id 도 수신자와
   * 함께 한 번에 판정 대상에 들어가고, 외부 주소 요청이 가린 payload 로 나간다.
   */
  @Test
  void outbox_externalIsNonRecipientBlockedMember_maskedAndMemberJudged() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of("B@X.com")))));
    when(recipientResolver.membersByEmail(any())).thenReturn(Map.of("b@x.com", List.of(30L)));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(USER_ID, ReportDeliveryAccess.VISIBLE, 30L, ReportDeliveryAccess.BLOCKED));

    runner.executeJob(JOB_ID, USER_ID, null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<java.util.Collection<Long>> ids =
        ArgumentCaptor.forClass(java.util.Collection.class);
    verify(reportDeliveryAccessResolver).resolveRecipients(eq(EXECUTION_ID), ids.capture());
    assertThat(ids.getValue()).contains(30L);
    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher, atLeastOnce()).enqueue(captor.capture());
    com.smartfirehub.notification.NotificationRequest external =
        captor.getAllValues().stream()
            .filter(r -> r.recipients().stream().anyMatch(rc -> rc.userId() == null))
            .findFirst()
            .orElseThrow();
    assertThat(external.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
  }

  /** 수신자 20 이 CHAT·EMAIL 로 받고, 그 주소를 수신자가 아닌 BLOCKED 구성원(30)과 함께 쓰는 설정·스텁. */
  private void stubRecipientSharingAddressWithBlockedMember() {
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT", "recipientUserIds", List.of(20), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(20),
                    "recipientEmails",
                    List.of()))));
    when(recipientResolver.activeUsers(any()))
        .thenReturn(
            List.of(
                new com.smartfirehub.user.dto.UserResponse(
                    20L, "r20", " Shared@X.com ", "수신자", true, null)));
    when(recipientResolver.membersByEmail(any()))
        .thenReturn(Map.of("shared@x.com", List.of(20L, 30L)));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(
                USER_ID,
                ReportDeliveryAccess.VISIBLE,
                20L,
                ReportDeliveryAccess.VISIBLE,
                30L,
                ReportDeliveryAccess.BLOCKED));
  }

  /**
   * WD-1459 리뷰 후속: 등급이 높은 등록 수신자(20, VISIBLE)가 수신자가 아닌 BLOCKED 구성원(30)과 같은 주소를 쓰면, 그 주소로 원문이 나가 30
   * 도 읽으므로 20 의 <b>메일</b>은 가린 payload 로 나간다 — 공유 구성원도 판정 대상에 들어간다. 20 의 CHAT 은 본인만 보므로 원문
   * 그대로다(EMAIL 만 떼어 나눈 두 요청).
   */
  @Test
  void outbox_recipientSharesAddressWithBlockedMember_emailMasked_chatUnmasked() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubRecipientSharingAddressWithBlockedMember();

    runner.executeJob(JOB_ID, USER_ID, null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<java.util.Collection<String>> addresses =
        ArgumentCaptor.forClass(java.util.Collection.class);
    verify(recipientResolver).membersByEmail(addresses.capture());
    assertThat(addresses.getValue()).contains("shared@x.com");
    @SuppressWarnings("unchecked")
    ArgumentCaptor<java.util.Collection<Long>> ids =
        ArgumentCaptor.forClass(java.util.Collection.class);
    verify(reportDeliveryAccessResolver).resolveRecipients(eq(EXECUTION_ID), ids.capture());
    assertThat(ids.getValue()).contains(20L, 30L);
    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher, times(2)).enqueue(captor.capture());
    com.smartfirehub.notification.NotificationRequest chat = captor.getAllValues().get(0);
    com.smartfirehub.notification.NotificationRequest mail = captor.getAllValues().get(1);
    assertThat(chat.standardPayload().summary()).isEqualTo("요약 내용");
    assertThat(chat.recipients().get(0).requestedChannels())
        .containsExactly(com.smartfirehub.notification.ChannelType.CHAT);
    assertThat(mail.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(mail.recipients())
        .singleElement()
        .satisfies(
            rc -> {
              assertThat(rc.userId()).isEqualTo(20L);
              assertThat(rc.requestedChannels())
                  .containsExactly(com.smartfirehub.notification.ChannelType.EMAIL);
            });
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT", "EMAIL"));
  }

  /** 직접 경로: 같은 상황에서 채널에 넘기는 audience 의 개인 판정(CHAT 용)은 그대로이고 메일 판정만 가려진다. */
  @Test
  void direct_recipientSharesAddressWithBlockedMember_onlyEmailVerdictFolded() {
    stubResultForDelivery();
    stubRecipientSharingAddressWithBlockedMember();

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<DeliveryAudience> audience = ArgumentCaptor.forClass(DeliveryAudience.class);
    verify(chatChannel).deliver(any(), eq(EXECUTION_ID), any(), audience.capture());
    assertThat(audience.getValue().forUser(20L)).isEqualTo(ReportDeliveryAccess.VISIBLE);
    assertThat(audience.getValue().forEmailUser(20L)).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.getValue().forUser(30L)).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  /**
   * WD-1459 리뷰 후속: 소유자의 주소도 주소 조회에 들어간다 — 수신자를 비워 소유자에게 보낼 때 그 주소를 BLOCKED 구성원(30)이 함께 쓰면 소유자의
   * 메일(ownerEmail)은 가리고, 소유자의 CHAT(개인 판정)은 그대로 둔다.
   */
  @Test
  void ownerSharesAddressWithBlockedMember_ownerEmailMasked_ownerChatUnmasked() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of()))));
    when(recipientResolver.activeUsers(List.of(USER_ID)))
        .thenReturn(
            List.of(
                new com.smartfirehub.user.dto.UserResponse(
                    USER_ID, "owner", "Owner@X.com", "주인", true, null)));
    when(recipientResolver.membersByEmail(any()))
        .thenReturn(Map.of("owner@x.com", List.of(USER_ID, 30L)));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(Map.of(30L, ReportDeliveryAccess.BLOCKED));

    runner.executeJob(JOB_ID, USER_ID, null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<java.util.Collection<String>> addresses =
        ArgumentCaptor.forClass(java.util.Collection.class);
    verify(recipientResolver).membersByEmail(addresses.capture());
    assertThat(addresses.getValue()).containsExactly("owner@x.com");
    ArgumentCaptor<com.smartfirehub.notification.NotificationRequest> captor =
        ArgumentCaptor.forClass(com.smartfirehub.notification.NotificationRequest.class);
    verify(notificationDispatcher, times(2)).enqueue(captor.capture());
    com.smartfirehub.notification.NotificationRequest chat = captor.getAllValues().get(0);
    com.smartfirehub.notification.NotificationRequest mail = captor.getAllValues().get(1);
    assertThat(chat.standardPayload().summary()).isEqualTo("요약 내용");
    assertThat(chat.recipients())
        .singleElement()
        .satisfies(
            rc -> {
              assertThat(rc.userId()).isEqualTo(USER_ID);
              assertThat(rc.requestedChannels())
                  .containsExactly(com.smartfirehub.notification.ChannelType.CHAT);
            });
    assertThat(mail.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(mail.recipients())
        .singleElement()
        .satisfies(
            rc -> {
              assertThat(rc.userId()).isEqualTo(USER_ID);
              assertThat(rc.requestedChannels())
                  .containsExactly(com.smartfirehub.notification.ChannelType.EMAIL);
            });
  }

  /** 직접 경로: 소유자 주소 공유 시 audience 의 ownerEmail 만 가려지고 소유자 개인 판정(forUser)은 VISIBLE 이다. */
  @Test
  void direct_ownerSharesAddressWithBlockedMember_onlyOwnerEmailFolded() {
    stubResultForDelivery();
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of()))));
    when(recipientResolver.activeUsers(List.of(USER_ID)))
        .thenReturn(
            List.of(
                new com.smartfirehub.user.dto.UserResponse(
                    USER_ID, "owner", "Owner@X.com", "주인", true, null)));
    when(recipientResolver.membersByEmail(any()))
        .thenReturn(Map.of("owner@x.com", List.of(USER_ID, 30L)));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(Map.of(30L, ReportDeliveryAccess.BLOCKED));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<DeliveryAudience> audience = ArgumentCaptor.forClass(DeliveryAudience.class);
    verify(chatChannel).deliver(any(), eq(EXECUTION_ID), any(), audience.capture());
    assertThat(audience.getValue().forUser(USER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
    assertThat(audience.getValue().forEmailUser(USER_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.getValue().ownerEmail()).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  /** 직접 경로: 주소 조회가 실패하면 메일 판정(등록 수신자·소유자)만 UNKNOWN 으로 닫고 개인 판정(CHAT)은 그대로다. */
  @Test
  void direct_lookupFails_onlyEmailVerdictsUnknown() {
    stubResultForDelivery();
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT", "recipientUserIds", List.of(20), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(20),
                    "recipientEmails",
                    List.of()))));
    when(recipientResolver.membersByEmail(any())).thenThrow(new IllegalStateException("db down"));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(Map.of(20L, ReportDeliveryAccess.VISIBLE));

    runner.executeJob(JOB_ID, USER_ID, null);

    ArgumentCaptor<DeliveryAudience> audience = ArgumentCaptor.forClass(DeliveryAudience.class);
    verify(chatChannel).deliver(any(), eq(EXECUTION_ID), any(), audience.capture());
    DeliveryAudience a = audience.getValue();
    assertThat(a.recipients()).isEqualTo(Map.of(20L, ReportDeliveryAccess.VISIBLE));
    assertThat(a.forUser(20L)).isEqualTo(ReportDeliveryAccess.VISIBLE);
    assertThat(a.forUser(USER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
    assertThat(a.forEmailUser(20L)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
    assertThat(a.forEmailUser(USER_ID)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
    assertThat(a.forExternal("x@y.com")).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  /**
   * WD-1459 리뷰 수정: 판정 묶음별 요청 중 뒤 묶음의 enqueue 가 실패해도 이미 적재된 앞 묶음의 채널은 deliveredChannels 에 남는다 — 실패한
   * 묶음의 채널만 빠진다.
   */
  @Test
  void outbox_laterGroupEnqueueFails_earlierGroupChannelStillRecorded() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    stubJobWithConfig(
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT", "recipientUserIds", List.of(10), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(20),
                    "recipientEmails",
                    List.of()))));
    when(reportDeliveryAccessResolver.resolveRecipients(eq(EXECUTION_ID), any()))
        .thenReturn(
            Map.of(
                USER_ID,
                ReportDeliveryAccess.VISIBLE,
                10L,
                ReportDeliveryAccess.VISIBLE,
                20L,
                ReportDeliveryAccess.BLOCKED));
    doNothing()
        .doThrow(new IllegalStateException("db down"))
        .when(notificationDispatcher)
        .enqueue(any());

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(notificationDispatcher, times(2)).enqueue(any());
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  /** 판정을 못 해 UNKNOWN 이어도 발송은 막지 않는다 — 채널은 호출되고 deliveredChannels 도 기록된다. */
  @Test
  void execute_resolverUnknown_stillDelivers() {
    stubResultForDelivery();
    when(reportDeliveryAccessResolver.resolve(EXECUTION_ID, USER_ID))
        .thenReturn(ReportDeliveryAccess.UNKNOWN);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel)
        .deliver(
            any(),
            eq(EXECUTION_ID),
            any(),
            eq(DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN)));
    verify(executionRepository).updateDeliveredChannels(EXECUTION_ID, List.of("CHAT"));
  }

  /**
   * 판정은 저장 앞에서 하지만 정리기와의 경합에 지면 enqueue·발송·전달 기록이 없다(WD-1504). 발송하지 않을 결과를 내보내면 DB 의 FAILED 와 실제
   * 알림이 갈라진다.
   */
  @Test
  void execute_lostRace_noDelivery() {
    stubResultForDelivery();
    org.springframework.test.util.ReflectionTestUtils.setField(
        runner, "notificationOutboxEnabled", true);
    when(executionRepository.updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any()))
        .thenReturn(false);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(notificationDispatcher, never()).enqueue(any());
    verify(executionRepository, never()).updateDeliveredChannels(any(), any());
  }

  /** WD-1504 리뷰: 직접 경로(아웃박스 끔)도 경합에 지면 채널 발송·전달 기록이 없다. */
  @Test
  void execute_directPath_lostRace_noDelivery() {
    stubResultForDelivery();
    when(executionRepository.updateResult(eq(EXECUTION_ID), eq("COMPLETED"), any(), any()))
        .thenReturn(false);

    runner.executeJob(JOB_ID, USER_ID, null);

    verify(chatChannel, never()).deliver(any(), any(), any(), any());
    verify(executionRepository, never()).updateDeliveredChannels(any(), any());
  }

  // ---------- 실패 기록이 0행일 때의 로그 구분(WD-258 최종 리뷰) ----------

  /** 러너 로거의 로그를 모으는 수집기를 붙인다(상위 전파는 끈다 — 스택이 콘솔로 새지 않게). */
  private ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>
      captureRunnerLogs() {
    ch.qos.logback.classic.Logger logger =
        (ch.qos.logback.classic.Logger)
            org.slf4j.LoggerFactory.getLogger(ProactiveJobAsyncRunner.class);
    ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
        new ch.qos.logback.core.read.ListAppender<>();
    appender.start();
    logger.setAdditive(false);
    logger.addAppender(appender);
    return appender;
  }

  private static void releaseRunnerLogs(
      ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender) {
    ch.qos.logback.classic.Logger logger =
        (ch.qos.logback.classic.Logger)
            org.slf4j.LoggerFactory.getLogger(ProactiveJobAsyncRunner.class);
    logger.detachAppender(appender);
    logger.setAdditive(true);
  }

  private static ProactiveJobExecutionResponse executionWithStatus(String status) {
    return new ProactiveJobExecutionResponse(
        EXECUTION_ID, JOB_ID, status, null, null, null, null, null, null, null);
  }

  /**
   * 이미 COMPLETED 로 기록된 뒤 뒤 단계(전달 채널 기록)가 실패하면 조건부 실패 기록은 0행이다 — 이것은 정리기와의 경합이 아니므로 「경합」이라 적지 않고 원래
   * 예외를 ERROR 로 남긴다. 상태는 덮어쓰지 않는다(조건부 갱신 그대로).
   */
  @Test
  void 완료_뒤_뒤단계_실패는_경합이_아니라_ERROR로_남긴다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(new ProactiveResult("리포트", List.of(), null, null, "요약 내용", null));
    RuntimeException deliveredFailure = new IllegalStateException("전달 채널 기록 실패");
    doThrow(deliveredFailure)
        .when(executionRepository)
        .updateDeliveredChannels(eq(EXECUTION_ID), any());
    when(executionRepository.updateError(eq(EXECUTION_ID), anyString())).thenReturn(false);
    when(executionRepository.findById(EXECUTION_ID))
        .thenReturn(Optional.of(executionWithStatus("COMPLETED")));
    var logs = captureRunnerLogs();
    try {
      assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
          .isInstanceOf(ProactiveJobException.class);

      assertThat(logs.list)
          .noneMatch(e -> e.getFormattedMessage().contains("경합"))
          .anySatisfy(
              e -> {
                assertThat(e.getLevel()).isEqualTo(ch.qos.logback.classic.Level.ERROR);
                assertThat(e.getFormattedMessage()).contains("COMPLETED").contains("뒤 단계");
                assertThat(e.getThrowableProxy()).isNotNull();
                assertThat(e.getThrowableProxy().getMessage()).isEqualTo("전달 채널 기록 실패");
              });
      // 상태는 덮어쓰지 않는다 — 완료 기록 한 번뿐이고 FAILED 로 바꾸는 갱신이 없다.
      verify(executionRepository, times(1)).updateResult(any(), any(), any(), any());
      verify(executionRepository, never()).updateStatus(any(), eq("FAILED"), any(), any());
    } finally {
      releaseRunnerLogs(logs);
    }
  }

  /** 정리기가 먼저 FAILED 로 닫아 실패 기록이 0행이면 기존처럼 「경합 패배」 경고다. */
  @Test
  void 정리기가_먼저_닫았으면_실패_기록_0행은_경합_패배_경고다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenThrow(new IllegalStateException("AI 실패"));
    when(executionRepository.updateError(eq(EXECUTION_ID), anyString())).thenReturn(false);
    when(executionRepository.findById(EXECUTION_ID))
        .thenReturn(Optional.of(executionWithStatus("FAILED")));
    var logs = captureRunnerLogs();
    try {
      assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
          .isInstanceOf(ProactiveJobException.class);

      assertThat(logs.list)
          .anySatisfy(
              e -> {
                assertThat(e.getLevel()).isEqualTo(ch.qos.logback.classic.Level.WARN);
                assertThat(e.getFormattedMessage()).contains("경합 패배").contains("FAILED");
              });
    } finally {
      releaseRunnerLogs(logs);
    }
  }

  /** 현재 상태 조회마저 실패해도 원래 예외를 가리지 않는다 — 원래 예외로 재포장해 던진다. */
  @Test
  void 실패_기록_0행_뒤_상태_조회가_실패해도_원래_예외로_끝난다() {
    when(aiCredentialService.resolve()).thenReturn(new AiCredential.Sdk("", "sk-test"));
    when(aiClient.execute(any(), any(), any(), any(), any(), any(), any(), any()))
        .thenThrow(new IllegalStateException("AI 실패"));
    when(executionRepository.updateError(eq(EXECUTION_ID), anyString())).thenReturn(false);
    when(executionRepository.findById(EXECUTION_ID)).thenThrow(new IllegalStateException("DB 끊김"));
    var logs = captureRunnerLogs();
    try {
      assertThatThrownBy(() -> runner.executeJob(JOB_ID, USER_ID, null))
          .isInstanceOf(ProactiveJobException.class)
          .hasMessageContaining("AI 실패");
    } finally {
      releaseRunnerLogs(logs);
    }
  }
}
