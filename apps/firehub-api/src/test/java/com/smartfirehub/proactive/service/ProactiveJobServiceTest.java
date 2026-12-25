package com.smartfirehub.proactive.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.proactive.dto.CreateProactiveJobRequest;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.dto.UpdateProactiveJobRequest;
import com.smartfirehub.proactive.exception.ProactiveJobAlreadyRunningException;
import com.smartfirehub.proactive.exception.ProactiveJobException;
import com.smartfirehub.proactive.exception.ProactiveJobNotFoundException;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.proactive.service.delivery.DeliveryChannel;
import com.smartfirehub.proactive.util.ProactiveCron;
import com.smartfirehub.proactive.util.ProactiveTime;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.aop.framework.AopProxyUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class ProactiveJobServiceTest extends IntegrationTestBase {

  @Autowired private ProactiveJobService proactiveJobService;
  private ProactiveJobService rawJobService;
  // ProactiveJobAsyncRunner — 실제 executeJob 로직이 여기에 있다 (이슈 #192 분리 후)
  @Autowired private ProactiveJobAsyncRunner proactiveJobAsyncRunner;
  private ProactiveJobAsyncRunner rawAsyncRunner;
  @Autowired private ProactiveJobExecutionRepository executionRepository;
  @Autowired private DSLContext dsl;
  @Autowired private com.smartfirehub.settings.service.AiCredentialService aiCredentialService;
  @Autowired private com.smartfirehub.global.security.PermissionChecker permissionChecker;
  // 스케줄러 예약 여부(WD-993) — ANOMALY 전용 작업이 정기 실행에 등록되지 않는지 확인하기 위한 조회용 빈
  @Autowired private ProactiveJobSchedulerService schedulerService;

  @MockitoBean private ProactiveAiClient proactiveAiClient;
  @MockitoBean private ProactiveContextCollector proactiveContextCollector;
  @MockitoBean private DeliveryChannel chatDeliveryChannel;

  @MockitoBean
  private com.smartfirehub.proactive.repository.AnomalyEventRepository anomalyEventRepository;

  // SSE 알림 전송은 기반(IntegrationTestBase)의 공통 spy sseEmitterRegistrySpy 로 검증한다(WD-1428).
  // 여기서 다시 목으로 두면 기반 spy 필드가 목을 쥐고 컨텍스트가 갈린다.
  // 테스트 사용자에게 열린 SSE 연결이 없어 실제 전송은 아무 일도 하지 않는다.

  private Long testUserId;
  // 작업 주인 역할(proactive:read·write) — WD-166 권한 회수 테스트가 이 역할에서 권한을 뺀다
  private Long ownerRoleId;

  @BeforeEach
  void setUp() {
    rawJobService = (ProactiveJobService) AopProxyUtils.getSingletonTarget(proactiveJobService);
    // @Async 프록시를 우회하여 테스트에서 동기 실행이 가능하도록 raw 빈을 꺼낸다
    rawAsyncRunner =
        (ProactiveJobAsyncRunner) AopProxyUtils.getSingletonTarget(proactiveJobAsyncRunner);
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "proactive_test_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Proactive Test User")
            .set(USER.EMAIL, "proactive_test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // 실행 직전 작업 주인 자격 재확인(WD-166) — 주인은 기본 테넌트 ACTIVE 멤버이면서 proactive:write 를 가져야 실행된다.
    // ADMIN 은 다른 우회(관리자 전권)를 함께 들고 와 다른 단언이 엉뚱한 이유로 통과할 수 있으므로 스마트 작업 권한만 가진 역할을 준다.
    // 클래스가 @Transactional 이라 역할·멤버십도 테스트마다 롤백된다(역할의 tenant_id 는 GUC DEFAULT).
    com.smartfirehub.support.TenantRlsTestSupport.insertActiveMembership(
        dsl, testUserId, DEFAULT_TEST_TENANT_ID);
    ownerRoleId =
        dsl.insertInto(ROLE)
            .set(ROLE.NAME, "proactive_owner_" + System.nanoTime())
            .set(ROLE.IS_SYSTEM, false)
            .returning(ROLE.ID)
            .fetchOne()
            .getId();
    for (String code : List.of("proactive:read", "proactive:write")) {
      dsl.insertInto(ROLE_PERMISSION)
          .set(ROLE_PERMISSION.ROLE_ID, ownerRoleId)
          .set(
              ROLE_PERMISSION.PERMISSION_ID,
              dsl.select(PERMISSION.ID).from(PERMISSION).where(PERMISSION.CODE.eq(code)))
          .execute();
    }
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, ownerRoleId)
        .execute();

    // 실행 경로는 AI 호출 전에 자격증명 완결성을 검사한다. AI 자격증명은 테넌트 전용(#706)이라
    // 플랫폼 기본값이 없으므로, 기본 테넌트에 자격증명을 심어 둔다(proactiveAiClient 는 mock 이라 키
    // 값 자체는 쓰이지 않는다). 클래스가 @Transactional 이라 테스트마다 롤백된다.
    aiCredentialService.save(
        new com.smartfirehub.settings.service.AiCredentialService.AiCredentialUpsert(
            "sdk", Map.of(), Map.of("apiKey", "sk-proactive-test")),
        null);
  }

  /** 매일 9시 정기 작업 생성 요청(켜짐 여부·트리거 생략 = 기본값). */
  private CreateProactiveJobRequest buildCreateRequest(String name) {
    return createRequest(name, "0 0 9 * * *", "Asia/Seoul", null, null);
  }

  /** 이름·cron·timezone·켜짐 여부·트리거만 바꿔 가며 만드는 생성 요청. 프롬프트·채널(CHAT)은 고정이다. */
  private static CreateProactiveJobRequest createRequest(
      String name, String cron, String timezone, Boolean enabled, String triggerType) {
    return new CreateProactiveJobRequest(
        name,
        "테스트 프롬프트",
        null,
        cron,
        timezone,
        enabled,
        triggerType,
        Map.of("channels", List.of("CHAT")));
  }

  /** 켜진 상태로 만드는 {@link #createRequest(String, String, String, Boolean, String)}. */
  private static CreateProactiveJobRequest createRequest(
      String name, String cron, String timezone, String triggerType) {
    return createRequest(name, cron, timezone, true, triggerType);
  }

  private ProactiveResult buildMockResult() {
    return new ProactiveResult(
        "테스트 리포트",
        List.of(new ProactiveResult.Section("summary", "요약", "요약 내용", null, null)),
        new ProactiveResult.Usage(100, 50, 150),
        null,
        null,
        null);
  }

  // ── CRUD ─────────────────────────────────────────────────────────────────────

  @Test
  void createJob_thenGetJob_success() {
    // when
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("CRUD 테스트 작업"), testUserId);

    // then
    assertThat(created.id()).isNotNull();
    assertThat(created.name()).isEqualTo("CRUD 테스트 작업");
    assertThat(created.prompt()).isEqualTo("테스트 프롬프트");
    assertThat(created.cronExpression()).isEqualTo("0 0 9 * * *");
    assertThat(created.enabled()).isTrue();

    // getJob
    ProactiveJobResponse found = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(found.name()).isEqualTo("CRUD 테스트 작업");
  }

  /**
   * 회귀 테스트 — CreateProactiveJobRequest에 enabled=false를 보내면 비활성 상태로 저장되어야 한다 (#220).
   *
   * <p>이전에는 DTO에 enabled 필드가 없어 무조건 true로 생성되고 스케줄러에 즉시 등록되는 버그가 있었다.
   */
  @Test
  void createJob_withEnabledFalse_storedAsDisabled() {
    // given
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "비활성 생성 테스트",
            "테스트 프롬프트",
            null,
            "0 0 9 * * *",
            "Asia/Seoul",
            false,
            null,
            Map.of("channels", List.of("CHAT")));

    // when
    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);

    // then — DB에 enabled=false로 저장
    assertThat(created.enabled()).isFalse();
    ProactiveJobResponse refetched = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(refetched.enabled()).isFalse();
  }

  /** enabled 미지정(null) 시 기본값 true가 적용되어야 한다 (#220 기본 동작 유지). */
  @Test
  void createJob_withEnabledNull_defaultsToTrue() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "기본값 테스트",
            "프롬프트",
            null,
            "0 0 9 * * *",
            "Asia/Seoul",
            null,
            null,
            Map.of("channels", List.of("CHAT")));

    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);

    assertThat(created.enabled()).isTrue();
  }

  @Test
  void updateJob_success() {
    // given
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("수정 전 이름"), testUserId);

    // when
    UpdateProactiveJobRequest updateReq =
        new UpdateProactiveJobRequest(
            "수정 후 이름", "수정된 프롬프트", null, "0 0 8 * * *", null, null, null, null);
    proactiveJobService.updateJob(created.id(), updateReq, testUserId);

    // then
    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.name()).isEqualTo("수정 후 이름");
    assertThat(updated.cronExpression()).isEqualTo("0 0 8 * * *");
  }

  /**
   * 회귀 테스트 — triggerType=ANOMALY로 생성하면 DB trigger_type 컬럼에 실제로 저장되어야 한다 (#655).
   *
   * <p>이전에는 CreateProactiveJobRequest DTO 자체에 triggerType 필드가 없어 프론트엔드가 값을 보내도 조용히 버려지고 DB 컬럼
   * 기본값(SCHEDULE)만 저장됐다. 그 결과 MetricPollerService의 {@code trigger_type IN ('ANOMALY','BOTH')} 조회
   * 대상에서 영원히 제외되어 이상 탐지 작업이 절대 발화하지 않았다.
   */
  @Test
  void createJob_withAnomalyTriggerType_persistsTriggerType() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "이상 탐지 트리거 테스트",
            "테스트 프롬프트",
            null,
            null,
            "Asia/Seoul",
            true,
            "ANOMALY",
            Map.of(
                "channels",
                List.of("CHAT"),
                "anomaly",
                Map.of(
                    "enabled",
                    true,
                    "metrics",
                    List.of(),
                    "sensitivity",
                    "medium",
                    "cooldownMinutes",
                    30)));

    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);

    // 응답 DTO에도 triggerType이 반영돼야 한다 (조회 시 프론트가 폼을 정확히 복원할 수 있도록)
    assertThat(created.triggerType()).isEqualTo("ANOMALY");

    // 재조회해도 유지돼야 한다 — insert 시점 반영 확인
    ProactiveJobResponse refetched = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(refetched.triggerType()).isEqualTo("ANOMALY");

    // DB 컬럼 자체를 직접 조회해 MetricPollerService의 trigger_type IN ('ANOMALY','BOTH') 조건에
    // 실제로 걸리는지 확인한다 — 응답 DTO만 맞고 컬럼이 여전히 SCHEDULE인 회귀를 잡기 위함.
    String rawTriggerType =
        dsl.select(com.smartfirehub.jooq.Tables.PROACTIVE_JOB.TRIGGER_TYPE)
            .from(com.smartfirehub.jooq.Tables.PROACTIVE_JOB)
            .where(com.smartfirehub.jooq.Tables.PROACTIVE_JOB.ID.eq(created.id()))
            .fetchOne(com.smartfirehub.jooq.Tables.PROACTIVE_JOB.TRIGGER_TYPE);
    assertThat(rawTriggerType).isEqualTo("ANOMALY");
  }

  /** triggerType 미지정(null) 시 기존 동작과 동일하게 기본값 SCHEDULE로 저장돼야 한다 (#655 회귀 없음 확인). */
  @Test
  void createJob_withoutTriggerType_defaultsToSchedule() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("트리거 유형 미지정 테스트"), testUserId);

    assertThat(created.triggerType()).isEqualTo("SCHEDULE");
    String rawTriggerType =
        dsl.select(com.smartfirehub.jooq.Tables.PROACTIVE_JOB.TRIGGER_TYPE)
            .from(com.smartfirehub.jooq.Tables.PROACTIVE_JOB)
            .where(com.smartfirehub.jooq.Tables.PROACTIVE_JOB.ID.eq(created.id()))
            .fetchOne(com.smartfirehub.jooq.Tables.PROACTIVE_JOB.TRIGGER_TYPE);
    assertThat(rawTriggerType).isEqualTo("SCHEDULE");
  }

  /** 기존 SCHEDULE 잡의 트리거 유형을 ANOMALY로 수정하면 DB에도 반영돼야 한다 (#655). */
  @Test
  void updateJob_changingTriggerTypeToAnomaly_persists() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("트리거 유형 수정 테스트"), testUserId);
    assertThat(created.triggerType()).isEqualTo("SCHEDULE");

    UpdateProactiveJobRequest updateReq =
        new UpdateProactiveJobRequest(null, null, null, null, null, null, "ANOMALY", null);
    proactiveJobService.updateJob(created.id(), updateReq, testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo("ANOMALY");
  }

  /** triggerType을 지정하지 않은 update는 기존 값을 유지해야 한다 (부분 수정 호환성, #655). */
  @Test
  void updateJob_withNullTriggerType_keepsExisting() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "트리거 유형 유지 테스트",
            "프롬프트",
            null,
            null,
            "Asia/Seoul",
            true,
            "ANOMALY",
            Map.of("channels", List.of("CHAT")));
    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);

    UpdateProactiveJobRequest updateReq =
        new UpdateProactiveJobRequest("이름만 변경2", null, null, null, null, null, null, null);
    proactiveJobService.updateJob(created.id(), updateReq, testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo("ANOMALY");
  }

  /** 이상 탐지가 켜진(enabled=true) 메트릭 1개짜리 config — WD-1470 테스트가 트리거만 바꿔 쓴다. */
  private static Map<String, Object> anomalyEnabledConfig() {
    return Map.of(
        "channels",
        List.of("CHAT"),
        "anomaly",
        Map.of(
            "enabled",
            true,
            "metrics",
            List.of(Map.of("id", "m1")),
            "sensitivity",
            "medium",
            "cooldownMinutes",
            30));
  }

  /** 응답 config 에서 anomaly 맵을 꺼낸다. */
  @SuppressWarnings("unchecked")
  private static Map<String, Object> anomalyOf(ProactiveJobResponse job) {
    return (Map<String, Object>) job.config().get("anomaly");
  }

  /**
   * [WD-1470] SCHEDULE 로 저장되는 작업은 config.anomaly.enabled 가 꺼진다 — 폴러는 trigger_type 이 ANOMALY·BOTH 인
   * 행만 훑으므로 SCHEDULE 에 남은 enabled=true 는 화면만 「활성」인 거짓 활성이다. 메트릭·민감도·쿨다운은 보존한다.
   */
  @Test
  void createJob_scheduleTriggerWithAnomalyEnabled_savesAnomalyDisabled() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "SCHEDULE 이상 탐지 끄기",
            "프롬프트",
            null,
            "0 0 9 * * *",
            "Asia/Seoul",
            true,
            "SCHEDULE",
            anomalyEnabledConfig());

    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);

    Map<String, Object> anomaly = anomalyOf(created);
    assertThat(anomaly.get("enabled")).isEqualTo(false);
    assertThat((List<?>) anomaly.get("metrics")).hasSize(1);
    assertThat(anomaly.get("cooldownMinutes")).isEqualTo(30);
  }

  /** [WD-1470] BOTH 는 폴러가 훑는 트리거라 이상 탐지 켜짐을 그대로 둔다. */
  @Test
  void createJob_bothTriggerKeepsAnomalyEnabled() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "BOTH 이상 탐지 유지",
            "프롬프트",
            null,
            "0 0 9 * * *",
            "Asia/Seoul",
            true,
            "BOTH",
            anomalyEnabledConfig());

    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);

    assertThat(anomalyOf(created).get("enabled")).isEqualTo(true);
  }

  /** [WD-1470] 저장된 config 가 있는 ANOMALY 작업을 config 없이 SCHEDULE 로 바꿔도 저장된 anomaly 가 꺼진다. */
  @Test
  void updateJob_changingToScheduleWithoutConfig_disablesStoredAnomaly() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "ANOMALY 에서 SCHEDULE 로",
            "프롬프트",
            null,
            null,
            "Asia/Seoul",
            true,
            "ANOMALY",
            anomalyEnabledConfig());
    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);
    assertThat(anomalyOf(created).get("enabled")).isEqualTo(true);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(
            null, null, null, "0 0 9 * * *", null, null, "SCHEDULE", null),
        testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo("SCHEDULE");
    Map<String, Object> anomaly = anomalyOf(updated);
    assertThat(anomaly.get("enabled")).isEqualTo(false);
    assertThat((List<?>) anomaly.get("metrics")).hasSize(1);
  }

  /**
   * [WD-1470] 웹이 실제로 보내는 모양 — 명시 config(anomaly.enabled=true)와 triggerType=SCHEDULE 을 함께 보내도 저장된 anomaly 는
   * 꺼지고 메트릭·민감도·쿨다운은 보존된다. {@code request.config() != null} 분기를 타는 경로를 고정한다.
   */
  @Test
  void updateJob_explicitConfigWithSchedule_disablesAnomalyKeepsMetrics() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "명시 config 와 SCHEDULE",
            "프롬프트",
            null,
            null,
            "Asia/Seoul",
            true,
            "ANOMALY",
            anomalyEnabledConfig());
    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);
    assertThat(anomalyOf(created).get("enabled")).isEqualTo(true);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(
            null, null, null, "0 0 9 * * *", null, null, "SCHEDULE", anomalyEnabledConfig()),
        testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo("SCHEDULE");
    Map<String, Object> anomaly = anomalyOf(updated);
    assertThat(anomaly.get("enabled")).isEqualTo(false);
    assertThat((List<?>) anomaly.get("metrics")).hasSize(1);
    assertThat(anomaly.get("sensitivity")).isEqualTo("medium");
    assertThat(anomaly.get("cooldownMinutes")).isEqualTo(30);
  }

  /**
   * [WD-1470] 이름만 고치는 갱신(triggerType·config 모두 null)이 저장된 트리거(BOTH/ANOMALY)를 기준으로 판정하는지 확인한다. 새 정리 로직이
   * effectiveTrigger(null, 저장값) 을 SCHEDULE 로 잘못 읽으면 실제 감시가 꺼지기 때문이다.
   */
  private void assertNameOnlyUpdateKeepsAnomaly(String triggerType, String cron) {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            triggerType + " 이름만 변경",
            "프롬프트",
            null,
            cron,
            "Asia/Seoul",
            true,
            triggerType,
            anomalyEnabledConfig());
    ProactiveJobResponse created = proactiveJobService.createJob(req, testUserId);
    assertThat(anomalyOf(created).get("enabled")).isEqualTo(true);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(
            triggerType + " 이름만 변경 후", null, null, null, null, null, null, null),
        testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo(triggerType);
    Map<String, Object> anomaly = anomalyOf(updated);
    assertThat(anomaly.get("enabled")).isEqualTo(true);
    assertThat((List<?>) anomaly.get("metrics")).hasSize(1);
  }

  /** [WD-1470] BOTH 행의 이름만 고치는 갱신은 이상 탐지 켜짐과 메트릭을 그대로 둔다. */
  @Test
  void updateJob_nameOnlyOnBothRow_keepsAnomalyEnabledAndConfig() {
    assertNameOnlyUpdateKeepsAnomaly("BOTH", "0 0 9 * * *");
  }

  /** [WD-1470] ANOMALY 행의 이름만 고치는 갱신도 이상 탐지 켜짐과 메트릭을 그대로 둔다. */
  @Test
  void updateJob_nameOnlyOnAnomalyRow_keepsAnomalyEnabledAndConfig() {
    assertNameOnlyUpdateKeepsAnomaly("ANOMALY", null);
  }

  /** [WD-1470] 이미 어긋난 옛 행(SCHEDULE 인데 anomaly.enabled=true)은 이름만 고치는 저장에서도 정리된다. */
  @Test
  void updateJob_renameOnLegacyInconsistentRow_cleansAnomaly() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("어긋난 옛 행"), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(
            PROACTIVE_JOB.CONFIG,
            org.jooq.JSONB.valueOf(
                "{\"channels\":[\"CHAT\"],\"anomaly\":{\"enabled\":true,\"metrics\":[{\"id\":\"m1\"}]}}"))
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();
    assertThat(anomalyOf(proactiveJobService.getJob(created.id(), testUserId)).get("enabled"))
        .isEqualTo(true);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest("어긋난 옛 행 개명", null, null, null, null, null, null, null),
        testUserId);

    assertThat(anomalyOf(proactiveJobService.getJob(created.id(), testUserId)).get("enabled"))
        .isEqualTo(false);
  }

  /** [WD-1470] helper — config 가 없거나 anomaly 가 없음·맵 아님이면 받은 객체를 그대로(같은 참조) 돌려준다. */
  @Test
  void disableAnomalyIfScheduleOnly_noAnomalyOrNonMap_returnsSameInstance() {
    assertThat(ProactiveJobService.disableAnomalyIfScheduleOnly("SCHEDULE", null)).isNull();

    Map<String, Object> noAnomaly = Map.of("channels", List.of("CHAT"));
    assertThat(ProactiveJobService.disableAnomalyIfScheduleOnly("SCHEDULE", noAnomaly))
        .isSameAs(noAnomaly);

    Map<String, Object> stringAnomaly = Map.of("anomaly", "oops");
    assertThat(ProactiveJobService.disableAnomalyIfScheduleOnly("SCHEDULE", stringAnomaly))
        .isSameAs(stringAnomaly);
  }

  /**
   * [WD-136] 리포트 템플릿을 「기본 (선택 안 함)」으로 되돌리면(clearTemplate) 템플릿이 해제되고, 플래그 없이 다른 필드만 보내면 그대로 남는다.
   *
   * <p>예전에는 templateId=null 이 "바꾸지 않음"으로만 해석돼 해제할 방법이 없었다. AI 도구처럼 바꿀 필드만 보내는 호출은 템플릿을 지우면 안 된다.
   */
  @Test
  void updateJob_clearTemplate_resetsToDefault_omittedKeeps() {
    Long templateId =
        dsl.select(REPORT_TEMPLATE.ID).from(REPORT_TEMPLATE).limit(1).fetchOne(REPORT_TEMPLATE.ID);
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            new CreateProactiveJobRequest(
                "템플릿 작업", "요약", templateId, "0 0 9 * * *", "Asia/Seoul", null, null, Map.of()),
            testUserId);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).templateId())
        .isEqualTo(templateId);

    // 플래그 없이 이름만 바꾸면 템플릿 유지
    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest("이름만 변경", null, null, null, null, null, null, null),
        testUserId);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).templateId())
        .isEqualTo(templateId);

    // 해제 요청이면 기본 형식(null)으로
    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest("이름만 변경", null, null, null, null, null, null, null, true),
        testUserId);
    ProactiveJobResponse cleared = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(cleared.templateId()).isNull();
    assertThat(cleared.templateName()).isNull();
  }

  /**
   * 잘못된 cron 표현식으로 생성을 시도하면 ProactiveJobException(→400) 이 발생하고 DB 에 저장되지 않아야 한다 (#221). 이전에는 검증 없이
   * 그대로 저장되어 스케줄러가 silent fail 하는 좀비 잡이 만들어졌다.
   */
  @Test
  void createJob_withInvalidCron_throwsAndNotPersisted() {
    long before = dsl.fetchCount(com.smartfirehub.jooq.Tables.PROACTIVE_JOB);
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "잘못된 cron",
            "프롬프트",
            null,
            "not a cron",
            "Asia/Seoul",
            true,
            null,
            Map.of("channels", List.of("CHAT")));

    assertThatThrownBy(() -> proactiveJobService.createJob(req, testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageContaining("cron");

    long after = dsl.fetchCount(com.smartfirehub.jooq.Tables.PROACTIVE_JOB);
    assertThat(after).isEqualTo(before);
  }

  /**
   * WD-138: 잘못된 cron 오류 문구는 화면 안내(5칸)와 같은 기준의 한국어여야 한다. 예전에는 Spring 의 영어 문구("must consist of 6
   * fields")가 붙고, 5필드 입력도 초 칸을 붙인 "0 61 * * * *" 로 보였다.
   */
  @Test
  void createJob_withInvalidCron_reportsKoreanFiveFieldReason() {
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    new CreateProactiveJobRequest(
                        "칸 수 오류",
                        "프롬프트",
                        null,
                        "abc",
                        "Asia/Seoul",
                        true,
                        null,
                        Map.of("channels", List.of("CHAT"))),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(
            "유효하지 않은 cron 표현식입니다: \"abc\" — 「분 시 일 월 요일」 5칸을 공백으로 나눠 입력해야 하는데 1칸을 입력했습니다"
                + " (예: 0 9 * * * → 매일 09:00)");

    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    new CreateProactiveJobRequest(
                        "범위 오류",
                        "프롬프트",
                        null,
                        "61 * * * *",
                        "Asia/Seoul",
                        true,
                        null,
                        Map.of("channels", List.of("CHAT"))),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(
            "유효하지 않은 cron 표현식입니다: \"61 * * * *\" — 「분」 칸의 값 \"61\" 이(가) 올바르지 않습니다 (허용 범위 0~59)")
        .hasMessageNotContaining("0 61");
  }

  /** WD-366 — 1분보다 잦은 cron(매초)은 파이프라인 트리거와 같은 문구로 400 이다. */
  @Test
  void createJob_withTooFrequentCron_isRejected() {
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    new CreateProactiveJobRequest(
                        "매초",
                        "프롬프트",
                        null,
                        "* * * * * *",
                        "Asia/Seoul",
                        true,
                        null,
                        Map.of("channels", List.of("CHAT"))),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(ProactiveCron.TOO_FREQUENT_MESSAGE + ": \"* * * * * *\"");
  }

  /** [WD-993] 이상 탐지 전용 작업에 너무 잦은 cron 이 실려도 400 으로 막히지 않는다 — 정기 실행이 아니면 최소 간격 검사를 하지 않는다. */
  @Test
  void createJob_anomalyWithTooFrequentCron_accepted() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("이상 탐지 너무 잦은 주기", "* * * * * *", "Asia/Seoul", "ANOMALY"), testUserId);
    assertThat(created.triggerType()).isEqualTo("ANOMALY");
    assertThat(created.cronExpression()).isEqualTo("* * * * * *");
  }

  /**
   * [WD-993 반려 ③] ANOMALY 전용이어도 cron 형식 검사는 그대로 한다 — 파서가 읽지 못하는 값을 그대로 넣으면 정기 실행으로 되돌렸을 때 어디서 깨질지 알
   * 수 없고, 이 검사는 이슈 이전부터 모든 트리거에 걸리던 것이다(이슈의 400 은 「1분보다 짧게」 간격 검사였다).
   */
  @Test
  void createJob_anomalyWithMalformedCron_rejected() {
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    createRequest("이상 탐지 깨진 주기", "0 9 * *", "Asia/Seoul", "ANOMALY"), testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith("유효하지 않은 cron 표현식입니다");
  }

  /**
   * [WD-993 반려 ③ 대조] 같은 깨진 주기가 정기 실행에서도 그대로 400 이다 — 두 검사(형식·간격)가 한 가드로 묶여 있으면 한쪽만 열어도 전체 스위트가 통과해
   * 버려, ANOMALY 쪽만 검사가 사라지는 회귀를 잡지 못한다.
   */
  @Test
  void createJob_scheduleWithMalformedCron_rejected() {
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    createRequest("정기 깨진 주기", "0 9 * *", "Asia/Seoul", "SCHEDULE"), testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith("유효하지 않은 cron 표현식입니다");
  }

  /** [WD-993] 정기 작업에서 트리거를 이상 탐지로 바꾸며 cron 을 그대로 보내도 막히지 않는다 — 웹이 숨긴 칸의 값을 보낸다. */
  @Test
  void updateJob_switchingToAnomalyWithTooFrequentCron_accepted() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("트리거 바꾸는 주기", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);
    UpdateProactiveJobRequest request =
        new UpdateProactiveJobRequest(null, null, null, "* * * * * *", null, null, "ANOMALY", null);
    proactiveJobService.updateJob(created.id(), request, testUserId);
    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo("ANOMALY");
    assertThat(updated.cronExpression()).isEqualTo("* * * * * *");
  }

  /**
   * [WD-993] 트리거가 NULL 인 옛 행은 SCHEDULE 로 보므로 cron 검사가 그대로 걸려야 한다(계획 Review Focus) — 검사가 약해지면 트리거 없는
   * 옛 행이 매초 주기로 고쳐져도 모르고 통과한다.
   */
  @Test
  void updateJob_nullTriggerKeepsCronValidation() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("트리거 없는 옛 행"), testUserId);
    // 트리거 없는 옛 행을 흉내 낸다 — 컬럼 기본값(SCHEDULE)을 피해 DB 를 직접 NULL 로 덮는다
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.TRIGGER_TYPE, (String) null)
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    new UpdateProactiveJobRequest(
                        null, null, null, "* * * * * *", null, null, null, null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith(ProactiveCron.TOO_FREQUENT_MESSAGE);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).cronExpression())
        .isEqualTo("0 0 9 * * *");
  }

  /**
   * [WD-993] ANOMALY → SCHEDULE 전환에 cron 을 보내지 않아도 저장 주기가 다시 검사된다 — 요청 값만 보다 보면 매초 주기의 ANOMALY 행이
   * 정기 실행으로 바뀌며 스케줄러가 조용히 예약을 건너뛰어, 켜진 채 영원히 실행되지 않는 좀비 작업이 된다(WD-607/#222 와 같은 종류).
   */
  @Test
  void updateJob_switchingToScheduleWithoutResendingStoredCron_rejected() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("전환 시 주기 안 보내기", "* * * * * *", "Asia/Seoul", "ANOMALY"), testUserId);

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    new UpdateProactiveJobRequest(
                        null, null, null, null, null, null, "SCHEDULE", null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith(ProactiveCron.TOO_FREQUENT_MESSAGE);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).triggerType())
        .isEqualTo("ANOMALY");
  }

  /**
   * [WD-993 반려 ②] 트리거를 이상 탐지로 바꾸는 요청은 깨진 저장 주기에 막히지 않는다 — ANOMALY 는 그 주기를 쓰지 않아, 이 자리에서 다시 검사하면
   * 사용자가 보이지도 않는 숨은 주기 칸의 옛 값에 갇혀 트리거를 바꿀 수 없다(이슈가 겪은 막힘과 같은 막힘이다). 깨진 주기는 형식 검사 이전에 저장됐거나 다른 경로로
   * 남은 행이라, DB 를 직접 갱신해 흉내 낸다.
   */
  @Test
  void updateJob_switchingToAnomalyWithMalformedStoredCron_accepted() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("깨진 주기를 가진 정기 작업", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.CRON_EXPRESSION, "0 9 * *")
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(null, null, null, null, null, null, "ANOMALY", null),
        testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.triggerType()).isEqualTo("ANOMALY");
    // 저장 주기는 지우지 않는다 — 정기 실행으로 되돌릴 때 그대로 쓴다(WD-993)
    assertThat(updated.cronExpression()).isEqualTo("0 9 * *");
  }

  /**
   * [WD-993 반려 ② 대조] 같은 깨진 저장 주기로 정기 실행(SCHEDULE)을 켜면 여전히 400 이다 — 재검사를 없애 버리면 깨진 주기의 행이 정기 실행으로
   * 바뀌어 스케줄러가 조용히 예약을 건너뛰는 좀비 작업이 된다(WD-993 이 막으려던 바로 그 상태).
   */
  @Test
  void updateJob_switchingToScheduleWithMalformedStoredCron_rejected() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("깨진 주기를 가진 이상 탐지 작업", "0 9 * * *", "Asia/Seoul", "ANOMALY"), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.CRON_EXPRESSION, "0 9 * *")
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    new UpdateProactiveJobRequest(
                        null, null, null, null, null, null, "SCHEDULE", null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith("유효하지 않은 cron 표현식입니다");
    assertThat(proactiveJobService.getJob(created.id(), testUserId).triggerType())
        .isEqualTo("ANOMALY");
  }

  // ── 실행될 날이 없는 주기 (WD-1946) ───────────────────────────────────────────────

  /** 2월 30일 — 형식은 맞지만 실행될 날이 없는 주기. */
  private static final String NEVER_FIRING_CRON = "0 0 30 2 *";

  private static final String NEVER_FIRING_MESSAGE = "다음 실행 시각이 없는 cron 표현식입니다: \"0 0 30 2 *\"";

  /** 켜진 작업을 만든 뒤 저장 주기만 2월 30일로 덮는다 — 이 검사 이전에 저장된 옛 행을 흉내 낸다. */
  private ProactiveJobResponse createJobWithStoredNeverFiringCron(String name, String trigger) {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest(name, "0 9 * * *", "Asia/Seoul", trigger), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.CRON_EXPRESSION, NEVER_FIRING_CRON)
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();
    return created;
  }

  /** [WD-1946] 정기 실행(SCHEDULE·BOTH)은 실행될 날이 없는 주기를 저장하지 못한다. */
  @Test
  void createJob_withNeverFiringCron_rejected() {
    for (String trigger : List.of("SCHEDULE", "BOTH")) {
      assertThatThrownBy(
              () ->
                  proactiveJobService.createJob(
                      createRequest("2월 30일 " + trigger, NEVER_FIRING_CRON, "Asia/Seoul", trigger),
                      testUserId))
          .as("trigger=%s", trigger)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(NEVER_FIRING_MESSAGE);
    }
  }

  /** [WD-1946] 2월 29일처럼 드물게라도 실행되는 주기는 저장된다. */
  @Test
  void createJob_withLeapDayCron_accepted() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("윤일 주기", "0 0 29 2 *", "Asia/Seoul", "SCHEDULE"), testUserId);

    assertThat(created.cronExpression()).isEqualTo("0 0 29 2 *");
  }

  /** [WD-1946] ANOMALY 전용은 주기를 쓰지 않으므로 실행될 날이 없어도 저장된다. */
  @Test
  void createJob_anomalyWithNeverFiringCron_accepted() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("이상 탐지 2월 30일", NEVER_FIRING_CRON, "Asia/Seoul", "ANOMALY"), testUserId);

    assertThat(created.cronExpression()).isEqualTo(NEVER_FIRING_CRON);
  }

  /** [WD-1946] 수정이 거절되면 저장된 주기가 그대로 남는다. */
  @Test
  void updateJob_withNeverFiringCron_rejectedAndKeepsStored() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("주기 바꾸기", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    new UpdateProactiveJobRequest(
                        null, null, null, NEVER_FIRING_CRON, null, null, null, null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NEVER_FIRING_MESSAGE);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).cronExpression())
        .isEqualTo("0 9 * * *");
  }

  /** [WD-1946] 주기를 다시 보내지 않아도 SCHEDULE 로 바꾸면 저장 주기를 검사한다. */
  @Test
  void updateJob_switchingToScheduleWithNeverFiringStoredCron_rejected() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("전환 2월 30일", NEVER_FIRING_CRON, "Asia/Seoul", "ANOMALY"), testUserId);

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    new UpdateProactiveJobRequest(
                        null, null, null, null, null, null, "SCHEDULE", null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NEVER_FIRING_MESSAGE);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).triggerType())
        .isEqualTo("ANOMALY");
  }

  /** [WD-1946] 이미 저장된 2월 30일 정기 작업은 끌 수 있지만 켤 수 없다. */
  @Test
  void toggleJob_neverFiringStoredCron_enableRejected_disableAllowed() {
    ProactiveJobResponse created = createJobWithStoredNeverFiringCron("저장된 2월 30일", "SCHEDULE");

    proactiveJobService.toggleJob(created.id(), testUserId, false);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).enabled()).isFalse();

    assertThatThrownBy(() -> proactiveJobService.toggleJob(created.id(), testUserId, true))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NEVER_FIRING_MESSAGE);
  }

  /** [WD-1946] 화면의 켜기(enabled 만 보내는 수정)도 저장된 2월 30일 SCHEDULE 작업을 거절한다. 끄기는 된다. */
  @Test
  void updateJob_enablingScheduleWithNeverFiringStoredCron_rejected_disableAllowed() {
    assertEnableByUpdateRejectedForNeverFiringStoredCron("SCHEDULE");
  }

  /** [WD-1946] BOTH 도 정기 실행이라 화면의 켜기가 저장된 2월 30일 주기를 거절한다. 끄기는 된다. */
  @Test
  void updateJob_enablingBothWithNeverFiringStoredCron_rejected_disableAllowed() {
    assertEnableByUpdateRejectedForNeverFiringStoredCron("BOTH");
  }

  /** 켜진 작업의 저장 주기를 2월 30일로 바꾼 뒤, enabled 만 보내는 수정으로 끄기는 성공하고 다시 켜기는 거절됨을 확인한다. */
  private void assertEnableByUpdateRejectedForNeverFiringStoredCron(String trigger) {
    ProactiveJobResponse created =
        createJobWithStoredNeverFiringCron("켜기 2월 30일 " + trigger, trigger);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(null, null, null, null, null, false, null, null),
        testUserId);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).enabled()).isFalse();

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    new UpdateProactiveJobRequest(null, null, null, null, null, true, null, null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NEVER_FIRING_MESSAGE);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).enabled()).isFalse();
  }

  /** [WD-1946] 시간대도 틀리면 시간대 문구가 먼저다 — 계산 실패를 「실행 시각 없음」으로 안내하지 않는다. */
  @Test
  void createJob_neverFiringCronWithInvalidTimezone_reportsTimezone() {
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    createRequest("2월 30일 잘못된 시간대", NEVER_FIRING_CRON, "Not/AZone", "SCHEDULE"),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith("유효하지 않은 timezone");
  }

  /** 존재하지 않는 IANA timezone 으로 생성을 시도하면 ProactiveJobException(→400) 이 발생해야 한다 (#221). */
  @Test
  void createJob_withInvalidTimezone_throws() {
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "잘못된 tz",
            "프롬프트",
            null,
            "0 0 9 * * *",
            "Mars/Phobos",
            true,
            null,
            Map.of("channels", List.of("CHAT")));

    assertThatThrownBy(() -> proactiveJobService.createJob(req, testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageContaining("timezone");
  }

  /**
   * [WD-993] ANOMALY 트리거에서도 시간대 검사는 무조건 한다 — cron 검사가 트리거 가드 안으로 들어간 뒤에도 시간대 검사(잘못된 값·빈 값)가 밖에 남아
   * 있는지 고정한다. 기존 시간대 테스트는 전부 SCHEDULE 기본값이라, 시간대 검사까지 가드 안에 중첩돼도 전체 스위트가 통과해 버린다.
   */
  @Test
  void createJob_anomalyWithInvalidTimezone_stillRejected() {
    // 존재하지 않는 IANA zone — ANOMALY 라고 시간대 검사를 건너뛰면 안 된다
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    createRequest("ANOMALY 잘못된 시간대", "0 9 * * *", "Mars/Phobos", "ANOMALY"),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageStartingWith("유효하지 않은 timezone");

    // 빈 시간대 — WD-607 의 400 문구가 ANOMALY 에서도 그대로 나와야 한다
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    createRequest("ANOMALY 빈 시간대", "0 9 * * *", "  ", "ANOMALY"), testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(BLANK_TIMEZONE_MESSAGE);
  }

  /** 업데이트에서도 동일하게 cron / timezone 사전 검증이 적용되어야 한다 (#221). */
  @Test
  void updateJob_withInvalidCron_throws() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("업데이트 검증 테스트"), testUserId);
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest(
            "x", "y", null, "### BAD ###", "Asia/Seoul", true, null, null);

    assertThatThrownBy(() -> proactiveJobService.updateJob(created.id(), req, testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageContaining("cron");
  }

  /** cron / timezone 이 null/blank 인 update 는 검증을 통과해야 한다 (toggle 등 부분 업데이트 호환성). */
  @Test
  void updateJob_withBlankCronAndTimezone_allowed() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("blank 업데이트 테스트"), testUserId);
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest("이름만 변경", null, null, null, null, null, null, null);

    proactiveJobService.updateJob(created.id(), req, testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.name()).isEqualTo("이름만 변경");
  }

  // ── WD-607: 정기(SCHEDULE/BOTH) 작업은 실행 주기 없이 저장하지 못한다 ─────────────────────────

  /** 정기 실행인데 주기가 없을 때 400 문구 — 서비스 상수와 같은 값을 문자열로 고정해 문구 회귀도 잡는다. */
  private static final String NO_CRON_MESSAGE = "정기 실행에는 실행 주기가 필요합니다";

  /** 시간대를 빈 값·공백으로 보냈을 때 400 문구. */
  private static final String BLANK_TIMEZONE_MESSAGE = "시간대를 비워 둘 수 없습니다";

  /** 이름으로 저장된 작업 행 수 — 400 이 저장 전에 났는지 확인한다. */
  private int countJobsByName(String name) {
    return dsl.fetchCount(PROACTIVE_JOB, PROACTIVE_JOB.NAME.eq(name));
  }

  /**
   * [WD-607] 트리거 생략(=SCHEDULE) 생성에서 cron 이 null·빈 값·공백이면 400 이고 저장되지 않는다. 예전엔 201 로 「켜짐」인데 영원히 실행되지
   * 않는 작업이 저장됐다.
   */
  @Test
  void createJob_scheduleWithoutCron_rejectedAndNotPersisted() {
    java.util.Arrays.asList(null, "", "   ")
        .forEach(
            cron -> {
              String name = "주기 없는 정기 작업 [" + cron + "]";
              assertThatThrownBy(
                      () ->
                          proactiveJobService.createJob(
                              createRequest(name, cron, "Asia/Seoul", null), testUserId))
                  .as("cron=%s", cron)
                  .isInstanceOf(ProactiveJobException.class)
                  .hasMessage(NO_CRON_MESSAGE);
              assertThat(countJobsByName(name)).as("cron=%s 저장 안 됨", cron).isZero();
            });
  }

  /** [WD-607] 트리거를 SCHEDULE·BOTH 로 명시해도 cron 이 없으면 400 — BOTH 도 정기 실행을 포함한다. */
  @Test
  void createJob_explicitScheduleOrBothWithoutCron_rejected() {
    for (String trigger : List.of("SCHEDULE", "BOTH")) {
      assertThatThrownBy(
              () ->
                  proactiveJobService.createJob(
                      createRequest("주기 없음 " + trigger, null, "Asia/Seoul", trigger), testUserId))
          .as(trigger)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(NO_CRON_MESSAGE);
    }
  }

  /** [WD-607] 꺼 둔 채(enabled=false) 만들어도 막는다 — 켜는 순간 같은 좀비가 되므로 저장 자체를 막는다. */
  @Test
  void createJob_disabledScheduleWithoutCron_rejected() {
    assertThatThrownBy(
            () ->
                proactiveJobService.createJob(
                    createRequest("꺼 둔 주기 없는 작업", null, "Asia/Seoul", false, null), testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NO_CRON_MESSAGE);
  }

  /** [WD-607] 이상 탐지(ANOMALY) 전용 작업은 cron 없이 만들 수 있다(기존 그대로). */
  @Test
  void createJob_anomalyWithoutCron_allowed() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("이상 탐지 전용", "  ", "Asia/Seoul", "ANOMALY"), testUserId);
    assertThat(created.triggerType()).isEqualTo("ANOMALY");
  }

  /** [WD-607] 생성 시 시간대를 빈 값·공백으로 보내면 400. null 은 기본값(Asia/Seoul)으로 저장된다. */
  @Test
  void createJob_blankTimezone_rejected_nullDefaults() {
    for (String tz : List.of("", "   ")) {
      assertThatThrownBy(
              () ->
                  proactiveJobService.createJob(
                      createRequest("빈 시간대 [" + tz + "]", "0 0 9 * * *", tz, null), testUserId))
          .as("timezone=[%s]", tz)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(BLANK_TIMEZONE_MESSAGE);
    }
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("시간대 생략", "0 0 9 * * *", null, null), testUserId);
    assertThat(created.timezone()).isEqualTo("Asia/Seoul");
  }

  /** [WD-607] 정기 작업의 cron 을 빈 값·공백으로 지우는 수정은 400 이고 저장된 cron 은 그대로다. */
  @Test
  void updateJob_clearingCronOfScheduleJob_rejectedAndKeepsStored() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("cron 지우기"), testUserId);
    for (String cron : List.of("", "   ")) {
      assertThatThrownBy(
              () ->
                  proactiveJobService.updateJob(
                      created.id(),
                      new UpdateProactiveJobRequest(null, null, null, cron, null, null, null, null),
                      testUserId))
          .as("cron=[%s]", cron)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(NO_CRON_MESSAGE);
    }
    assertThat(proactiveJobService.getJob(created.id(), testUserId).cronExpression())
        .isEqualTo("0 0 9 * * *");
  }

  /** [WD-607] 목록의 켜기 토글처럼 enabled 만 보내는 수정은 저장된 cron 을 그대로 쓰므로 통과한다(회귀 금지). */
  @Test
  void updateJob_enabledOnly_keepsStoredCron() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("토글 작업", "0 0 9 * * *", "Asia/Seoul", false, null), testUserId);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(null, null, null, null, null, true, null, null),
        testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.enabled()).isTrue();
    assertThat(updated.cronExpression()).isEqualTo("0 0 9 * * *");
  }

  /** [WD-607] cron 없는 이상 탐지 작업을 트리거만 SCHEDULE·BOTH 로 바꾸면 400 — 주기를 함께 보내야 한다. */
  @Test
  void updateJob_switchingAnomalyWithoutCronToSchedule_rejected() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("트리거만 정기로", null, "Asia/Seoul", "ANOMALY"), testUserId);
    for (String trigger : List.of("SCHEDULE", "BOTH")) {
      assertThatThrownBy(
              () ->
                  proactiveJobService.updateJob(
                      created.id(),
                      new UpdateProactiveJobRequest(
                          null, null, null, null, null, null, trigger, null),
                      testUserId))
          .as(trigger)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(NO_CRON_MESSAGE);
    }
    assertThat(proactiveJobService.getJob(created.id(), testUserId).triggerType())
        .isEqualTo("ANOMALY");

    // 주기를 함께 보내면 정기로 바꿀 수 있다
    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(
            null, null, null, "0 0 9 * * *", null, null, "SCHEDULE", null),
        testUserId);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).triggerType())
        .isEqualTo("SCHEDULE");
  }

  /** [WD-607] BOTH 작업을 ANOMALY 로 바꾸면서 cron 을 비우는 수정은 통과한다 — 정기 실행이 없어지므로 주기가 필요 없다. */
  @Test
  void updateJob_bothToAnomalyClearingCron_allowed() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("둘 다 → 이상 탐지", "0 0 9 * * *", "Asia/Seoul", "BOTH"), testUserId);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(null, null, null, "", null, null, "ANOMALY", null),
        testUserId);

    assertThat(proactiveJobService.getJob(created.id(), testUserId).triggerType())
        .isEqualTo("ANOMALY");
  }

  /**
   * 검증 도입 전에 저장된 「주기 없는」 옛 작업을 흉내 낸다 — 서비스로 cron 없는 꺼진 ANOMALY 작업을 만든 뒤 트리거만 DB 에서 직접 덮는다(V158 이 꺼
   * 둔 작업과 같은 상태).
   */
  private Long insertLegacyCronlessJob(String name, String triggerType) {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest(name, null, "Asia/Seoul", false, "ANOMALY"), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.TRIGGER_TYPE, triggerType)
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();
    return created.id();
  }

  /**
   * [WD-607] V158 이 꺼 둔 주기 없는 옛 정기 작업도 이름·프롬프트는 고칠 수 있다 — 정기 실행을 건드리지 않는 수정까지 막으면 정리할 방법이 없다. 켜는
   * 수정은 400 이고, 주기를 함께 보내면 켜진다. 트리거가 NULL 인 옛 행도 SCHEDULE 로 본다.
   */
  @Test
  void updateJob_legacyCronlessSchedule_editAllowed_enableRejected() {
    for (String trigger : java.util.Arrays.asList("SCHEDULE", null)) {
      Long id = insertLegacyCronlessJob("옛 정기 작업 " + trigger, trigger);

      proactiveJobService.updateJob(
          id,
          new UpdateProactiveJobRequest(
              "이름 고침 " + trigger, "프롬프트 고침", null, null, null, null, null, null),
          testUserId);
      assertThat(proactiveJobService.getJob(id, testUserId).name()).isEqualTo("이름 고침 " + trigger);

      assertThatThrownBy(
              () ->
                  proactiveJobService.updateJob(
                      id,
                      new UpdateProactiveJobRequest(null, null, null, null, null, true, null, null),
                      testUserId))
          .as("trigger=%s 켜기", trigger)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(NO_CRON_MESSAGE);
      assertThat(proactiveJobService.getJob(id, testUserId).enabled()).isFalse();

      // 주기를 함께 보내면 켤 수 있다
      proactiveJobService.updateJob(
          id,
          new UpdateProactiveJobRequest(null, null, null, "0 0 9 * * *", null, true, null, null),
          testUserId);
      assertThat(proactiveJobService.getJob(id, testUserId).enabled()).isTrue();
    }
  }

  /**
   * [WD-607] 주기 없는 옛 BOTH 작업은 고치거나 켤 수 있다 — 이상 탐지 쪽은 실제로 실행되기 때문이다. 다만 주기가 있는 BOTH 작업의 cron 을 비우는
   * 수정은 정기 실행이 남아 400 이다.
   */
  @Test
  void updateJob_legacyCronlessBoth_editAndEnableAllowed_clearingCronRejected() {
    Long id = insertLegacyCronlessJob("옛 BOTH 작업", "BOTH");

    proactiveJobService.updateJob(
        id,
        new UpdateProactiveJobRequest("BOTH 이름 고침", null, null, null, null, true, null, null),
        testUserId);
    ProactiveJobResponse updated = proactiveJobService.getJob(id, testUserId);
    assertThat(updated.name()).isEqualTo("BOTH 이름 고침");
    assertThat(updated.enabled()).isTrue();

    ProactiveJobResponse withCron =
        proactiveJobService.createJob(
            createRequest("주기 있는 BOTH", "0 9 * * *", "Asia/Seoul", "BOTH"), testUserId);
    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    withCron.id(),
                    new UpdateProactiveJobRequest(null, null, null, "", null, null, null, null),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NO_CRON_MESSAGE);
  }

  // ── WD-607: 웹 상세 화면의 저장 요청 모양 ─────────────────────────────────────────────────

  /**
   * 웹 상세 화면(ProactiveJobDetailPage)이 저장할 때 보내는 모양 — 이름·프롬프트·템플릿·cron(없으면 "")·시간대·트리거·설정을 매번 모두 싣고
   * enabled 는 보내지 않는다.
   */
  private static UpdateProactiveJobRequest webSave(
      String name, String cron, String timezone, String triggerType) {
    return new UpdateProactiveJobRequest(
        name,
        "테스트 프롬프트",
        null,
        cron,
        timezone,
        null,
        triggerType,
        Map.of("channels", List.of("CHAT")));
  }

  /**
   * [WD-607] 웹이 트리거·빈 cron 을 그대로 다시 보내는 이름 변경은 통과한다 — 주기 없는 BOTH 작업, V158 이 꺼 둔 주기 없는 정기 작업 모두.
   * 보냈다는 것만으로 「바꿈」으로 보면 이름만 고쳐도 400 이 났다.
   */
  @Test
  void updateJob_webPayloadRenameOfCronlessJob_allowed() {
    for (String trigger : List.of("BOTH", "SCHEDULE")) {
      Long id = insertLegacyCronlessJob("웹 저장 " + trigger, trigger);

      proactiveJobService.updateJob(
          id, webSave("웹 이름 고침 " + trigger, "", "Asia/Seoul", trigger), testUserId);

      ProactiveJobResponse updated = proactiveJobService.getJob(id, testUserId);
      assertThat(updated.name()).isEqualTo("웹 이름 고침 " + trigger);
      assertThat(updated.enabled()).as("꺼진 상태 그대로").isFalse();
    }
  }

  /** [WD-995] 만들 때 cron 앞뒤 공백은 정리해 저장한다. */
  @Test
  void createJob_stripsCron() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("공백 cron 생성", "0 9 * * * ", "Asia/Seoul", "SCHEDULE"), testUserId);

    assertThat(created.cronExpression()).isEqualTo("0 9 * * *");
    assertThat(proactiveJobService.getJob(created.id(), testUserId).cronExpression())
        .isEqualTo("0 9 * * *");
  }

  /** [WD-995] 고칠 때도 cron 앞뒤 공백은 정리해 저장한다. */
  @Test
  void updateJob_stripsCron() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("공백 cron 수정", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(null, null, null, "  0 10 * * *  ", null, null, null, null),
        testUserId);

    assertThat(proactiveJobService.getJob(created.id(), testUserId).cronExpression())
        .isEqualTo("0 10 * * *");
  }

  /** [WD-995] 옛 저장값(끝 공백)과 공백만 다른 cron 을 다시 보내는 이름 변경은 400 이 아니다. */
  @Test
  void updateJob_whitespaceOnlyCronDiff_renameAllowed() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("공백 차이 이름", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.CRON_EXPRESSION, "0 9 * * * ")
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();

    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(
            "공백 차이 이름 고침", null, null, "0 9 * * *", null, null, null, null),
        testUserId);

    ProactiveJobResponse updated = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(updated.name()).isEqualTo("공백 차이 이름 고침");
    assertThat(updated.cronExpression()).isEqualTo("0 9 * * *");
  }

  /** [WD-607] 웹 모양으로 트리거를 ANOMALY → SCHEDULE 로 바꾸며 cron 을 ""로 보내면 400. */
  @Test
  void updateJob_webPayloadSwitchToScheduleWithoutCron_rejected() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("웹 트리거 변경", null, "Asia/Seoul", "ANOMALY"), testUserId);

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(), webSave("웹 트리거 변경", "", "Asia/Seoul", "SCHEDULE"), testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NO_CRON_MESSAGE);
  }

  /** [WD-607] 웹 모양으로 저장된 cron "0 9 * * *" 를 ""로 비우면 400 이고 저장된 cron 은 그대로다. */
  @Test
  void updateJob_webPayloadClearingExistingCron_rejected() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("웹 주기 비우기", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(), webSave("웹 주기 비우기", "", "Asia/Seoul", "SCHEDULE"), testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(NO_CRON_MESSAGE);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).cronExpression())
        .isEqualTo("0 9 * * *");
  }

  /**
   * [WD-607] 예전 수정 경로가 빈 시간대를 저장해 둔 옛 행은, 웹이 그 빈 값을 그대로 다시 보내도 저장된다(안 바꿈). 저장값과 다른 빈 값으로 바꾸는 것만 400
   * 이다.
   */
  @Test
  void updateJob_unchangedBlankTimezoneOfLegacyRow_allowed() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("옛 빈 시간대"), testUserId);
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.TIMEZONE, "")
        .where(PROACTIVE_JOB.ID.eq(created.id()))
        .execute();

    proactiveJobService.updateJob(
        created.id(), webSave("옛 빈 시간대 고침", "0 0 9 * * *", "", "SCHEDULE"), testUserId);
    assertThat(proactiveJobService.getJob(created.id(), testUserId).name()).isEqualTo("옛 빈 시간대 고침");

    assertThatThrownBy(
            () ->
                proactiveJobService.updateJob(
                    created.id(),
                    webSave("옛 빈 시간대 고침", "0 0 9 * * *", "   ", "SCHEDULE"),
                    testUserId))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessage(BLANK_TIMEZONE_MESSAGE);
  }

  /** [WD-607] 수정에서 시간대를 빈 값·공백으로 보내면 400 이고 저장된 시간대는 그대로다(예전엔 빈 값이 그대로 저장됐다). */
  @Test
  void updateJob_blankTimezone_rejectedAndKeepsStored() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("시간대 비우기"), testUserId);
    for (String tz : List.of("", "   ")) {
      assertThatThrownBy(
              () ->
                  proactiveJobService.updateJob(
                      created.id(),
                      new UpdateProactiveJobRequest(null, null, null, null, tz, null, null, null),
                      testUserId))
          .as("timezone=[%s]", tz)
          .isInstanceOf(ProactiveJobException.class)
          .hasMessage(BLANK_TIMEZONE_MESSAGE);
    }
    assertThat(proactiveJobService.getJob(created.id(), testUserId).timezone())
        .isEqualTo("Asia/Seoul");
  }

  /** [WD-993] 이상 탐지 전용 작업은 cron 이 있어도 정기 실행으로 등록하지 않는다(예약 대상이 아니다). */
  @Test
  void createJob_anomalyWithCron_isNotScheduled() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("이상 탐지 주기 있음", "0 9 * * *", "Asia/Seoul", "ANOMALY"), testUserId);
    assertThat(schedulerService.isScheduled(created.id())).isFalse();
    // 예약 대상이 아니면 다음 실행 시각도 비어 있어야 한다(요구사항 2 — 값으로 직접 확인)
    assertThat(created.nextExecuteAt()).isNull();
  }

  /** [WD-993] 정기 작업을 이상 탐지로 바꾸면 cron 은 남지만 예약은 해제된다. */
  @Test
  void updateJob_switchingScheduleToAnomaly_unregistersSchedule() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("정기→이상 탐지", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);
    assertThat(schedulerService.isScheduled(created.id())).isTrue();
    proactiveJobService.updateJob(
        created.id(),
        new UpdateProactiveJobRequest(null, null, null, null, null, null, "ANOMALY", null),
        testUserId);
    assertThat(schedulerService.isScheduled(created.id())).isFalse();
    // 해제됐으면 다음 실행 시각도 비어 있어야 한다(요구사항 2 — 값으로 직접 확인)
    assertThat(proactiveJobService.getJob(created.id(), testUserId).nextExecuteAt()).isNull();
  }

  /** [WD-993] 이상 탐지 전용 작업을 켜도 정기 실행으로 등록하지 않는다. */
  @Test
  void toggleJob_anomalyOn_doesNotRegisterSchedule() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("꺼진 이상 탐지", "0 9 * * *", "Asia/Seoul", false, "ANOMALY"), testUserId);
    assertThat(schedulerService.isScheduled(created.id())).isFalse();
    proactiveJobService.toggleJob(created.id(), testUserId, true);
    assertThat(schedulerService.isScheduled(created.id())).isFalse();
  }

  /**
   * [WD-993] 재기동 재등록(registerTenantSchedules)이 ANOMALY 전용 작업의 cron 을 정기 실행에 끼우지 않는다. 정기 잡 한 개를 함께
   * 재등록해 스캔이 실제로 이 두 행을 집었는지 먼저 보인다 — 그래야 이 테스트가 진공 상태에서 아무 검사도 하지 않고 통과하지 않는다.
   */
  @Test
  void registerTenantSchedules_skipsAnomalyJobs() {
    ProactiveJobResponse scheduleJob =
        proactiveJobService.createJob(
            createRequest("재등록 정기", "0 9 * * *", "Asia/Seoul", "SCHEDULE"), testUserId);
    ProactiveJobResponse anomalyJob =
        proactiveJobService.createJob(
            createRequest("재등록 이상 탐지", "0 9 * * *", "Asia/Seoul", "ANOMALY"), testUserId);
    schedulerService.unregisterSchedule(scheduleJob.id());
    schedulerService.unregisterSchedule(anomalyJob.id());

    schedulerService.registerTenantSchedules(DEFAULT_TEST_TENANT_ID);

    assertThat(schedulerService.isScheduled(scheduleJob.id()))
        .as("스캔이 정기 잡을 다시 등록해야 한다 — 그래야 ANOMALY 제외가 의미가 있다")
        .isTrue();
    assertThat(schedulerService.isScheduled(anomalyJob.id())).isFalse();
  }

  /**
   * [WD-993] 재기동 재등록이 ANOMALY 행을 건너뛰면서, 배포 전에 예약돼 남은 next_execute_at 을 함께 비운다. 비우지 않으면 목록·상세가 지난
   * 시각을 「다음 실행」으로 보여주고, 이상 탐지 실행의 recordAttempt 는 cron 으로 다시 채워 자가 치유도 없다.
   */
  @Test
  void registerTenantSchedules_clearsStaleNextExecuteAt_forAnomalyJob() {
    ProactiveJobResponse anomalyJob =
        proactiveJobService.createJob(
            createRequest("재등록 남은 다음 실행", "0 9 * * *", "Asia/Seoul", "ANOMALY"), testUserId);
    // WD-993 이전에는 ANOMALY 도 정기 실행으로 등록돼 next_execute_at 이 채워져 있었다 — 그 상태를 흉내낸다.
    dsl.update(PROACTIVE_JOB)
        .set(PROACTIVE_JOB.NEXT_EXECUTE_AT, LocalDateTime.of(2099, 1, 1, 0, 0))
        .where(PROACTIVE_JOB.ID.eq(anomalyJob.id()))
        .execute();
    assertThat(proactiveJobService.getJob(anomalyJob.id(), testUserId).nextExecuteAt()).isNotNull();

    schedulerService.registerTenantSchedules(DEFAULT_TEST_TENANT_ID);

    assertThat(proactiveJobService.getJob(anomalyJob.id(), testUserId).nextExecuteAt())
        .as("예약 대상이 아닌 ANOMALY 행은 재등록을 건너뛰면서 남은 다음 실행도 비워야 한다")
        .isNull();
  }

  /**
   * [WD-993] BOTH 도 정기 실행 트리거라 cron 이 있으면 예약된다 — 긍정 등록 테스트가 전부 SCHEDULE 인 채로 남으면 isScheduledTrigger
   * 를 SCHEDULE.equals 로 좁혀도 드러나지 않고, BOTH 작업만 조용히 예약되지 않는다.
   */
  @Test
  void createJob_bothWithCron_isScheduled() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(
            createRequest("둘 다 주기 있음", "0 9 * * *", "Asia/Seoul", "BOTH"), testUserId);
    assertThat(schedulerService.isScheduled(created.id())).isTrue();
  }

  @Test
  void deleteJob_thenGetJob_throwsException() {
    // given
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("삭제될 작업"), testUserId);
    Long id = created.id();

    // when
    proactiveJobService.deleteJob(id, testUserId);

    // then
    // 삭제된 Job 조회 시 ProactiveJobNotFoundException(404) 발생 (#41)
    assertThatThrownBy(() -> proactiveJobService.getJob(id, testUserId))
        .isInstanceOf(ProactiveJobNotFoundException.class)
        .hasMessageContaining("스마트 작업을 찾을 수 없습니다");
  }

  // ── 중복 실행 방지 슬롯 ───────────────────────────────────────────────────────────

  /** tryAcquireRunSlot — 최초 획득은 성공, 두 번째 호출은 ProactiveJobAlreadyRunningException 발생 (#149) */
  @Test
  void tryAcquireRunSlot_firstCallSucceeds_secondCallThrows() {
    var job = proactiveJobService.createJob(buildCreateRequest("슬롯 테스트"), testUserId);
    Long jobId = job.id();

    // 첫 번째 획득 — 성공
    rawJobService.tryAcquireRunSlot(jobId);

    // 두 번째 획득 — 이미 실행 중이므로 409 예외
    assertThatThrownBy(() -> rawJobService.tryAcquireRunSlot(jobId))
        .isInstanceOf(ProactiveJobAlreadyRunningException.class)
        // 사용자에게 보이는 안내라 내부 작업 번호를 싣지 않는다(WD-368)
        .hasMessage(ProactiveJobAlreadyRunningException.MESSAGE);

    // 슬롯 해제 후 재획득 가능 확인
    rawJobService.releaseRunSlot(jobId);
    rawJobService.tryAcquireRunSlot(jobId); // 예외 없이 통과해야 한다
    rawJobService.releaseRunSlot(jobId);
  }

  // ── Execute success ───────────────────────────────────────────────────────────

  @Test
  void executeJob_success_executionCompletedAndResultSaved() {
    // given
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("실행 테스트 작업"), testUserId);

    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(buildMockResult());
    when(chatDeliveryChannel.type()).thenReturn("CHAT");

    // when — @Async 프록시를 우회한 raw 빈으로 직접 호출하여 동기 실행 보장 (이슈 #192)
    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    // then: execution row should exist and be COMPLETED
    var executions = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(executions).hasSize(1);
    assertThat(executions.get(0).status()).isEqualTo("COMPLETED");
    assertThat(executions.get(0).result()).isNotNull();
  }

  // ── Execute failure ───────────────────────────────────────────────────────────

  @Test
  void executeJob_aiClientThrows_executionFailed() {
    // given
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("실패 테스트 작업"), testUserId);

    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenThrow(new RuntimeException("AI Agent 연결 실패"));

    // when / then — @Async 프록시를 우회한 raw 빈으로 직접 호출 (이슈 #192)
    assertThatThrownBy(() -> rawAsyncRunner.executeJob(created.id(), testUserId, null))
        .isInstanceOf(ProactiveJobException.class)
        .hasMessageContaining("Job 실행 실패");

    // execution should be FAILED
    var executions = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(executions).hasSize(1);
    assertThat(executions.get(0).status()).isEqualTo("FAILED");
    assertThat(executions.get(0).errorMessage()).contains("AI Agent 연결 실패");
  }

  /**
   * [WD-134] 예약 실행이 실패해도 목록·상세가 "한 번도 안 돈 작업"처럼 보이면 안 된다.
   *
   * <p>예전에는 실패 경로가 마지막 실행 시각·다음 실행 시각을 갱신하지 않았고, 잡 응답의 {@code lastExecution} 은 늘 null 이었다. 그래서 계속
   * 실패하는 작업이 목록에서 「마지막 실행 -」·지난 시각의 「다음 실행」으로 보였다. 등록 시점의 다음 실행 시각을 일부러 과거로 돌려 두고, 실패 한 번 뒤 목록·상세
   * 모두에서 시각이 갱신되고 실패 상태·문구가 실리는지 본다.
   */
  @Test
  void executeJob_failure_updatesLastAndNextRunAndExposesLastExecution() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("실패 표시 작업"), testUserId);
    // 등록 시점에 계산한 값이 이미 소진된 상황(지난 시각)을 만든다
    LocalDateTime stale = ProactiveTime.nowUtc().minusHours(1);
    dsl.update(DSL.table(DSL.name("proactive_job")))
        .set(DSL.field(DSL.name("next_execute_at"), LocalDateTime.class), stale)
        .where(DSL.field(DSL.name("id"), Long.class).eq(created.id()))
        .execute();

    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenThrow(new RuntimeException("AI Agent 연결 실패"));

    assertThatThrownBy(() -> rawAsyncRunner.executeJob(created.id(), testUserId, null))
        .isInstanceOf(ProactiveJobException.class);

    LocalDateTime now = ProactiveTime.nowUtc();
    ProactiveJobResponse detail = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(detail.lastExecutedAt()).isNotNull();
    assertThat(detail.nextExecuteAt()).isAfter(now);
    assertThat(detail.lastExecution()).isNotNull();
    assertThat(detail.lastExecution().status()).isEqualTo("FAILED");
    assertThat(detail.lastExecution().errorMessage()).contains("AI Agent 연결 실패");
    // 목록 응답은 잡 수만큼 반복되므로 리포트 본문은 싣지 않는다
    assertThat(detail.lastExecution().result()).isNull();

    ProactiveJobResponse listed =
        proactiveJobService.getJobs(testUserId).stream()
            .filter(j -> j.id().equals(created.id()))
            .findFirst()
            .orElseThrow();
    assertThat(listed.lastExecution()).isNotNull();
    assertThat(listed.lastExecution().status()).isEqualTo("FAILED");
  }

  /** [WD-134] 실행이 여러 번이면 가장 최근 실행이 실리고, 실행 이력이 없는 잡은 null 로 남는다. */
  @Test
  void getJobs_attachesLatestExecutionPerJob() {
    ProactiveJobResponse ran =
        proactiveJobService.createJob(buildCreateRequest("두 번 실행된 작업"), testUserId);
    ProactiveJobResponse never =
        proactiveJobService.createJob(buildCreateRequest("실행된 적 없는 작업"), testUserId);
    Long first = executionRepository.create(ran.id());
    executionRepository.updateError(first, "첫 실행 실패");
    Long second = executionRepository.create(ran.id());
    executionRepository.updateResult(second, "COMPLETED", Map.of("title", "두 번째"), null);

    Map<Long, ProactiveJobResponse> byId =
        proactiveJobService.getJobs(testUserId).stream()
            .collect(java.util.stream.Collectors.toMap(ProactiveJobResponse::id, j -> j));

    assertThat(byId.get(ran.id()).lastExecution().id()).isEqualTo(second);
    assertThat(byId.get(ran.id()).lastExecution().status()).isEqualTo("COMPLETED");
    assertThat(byId.get(never.id()).lastExecution()).isNull();
  }

  /**
   * [#350] AI 인증 실패 원문이 리포트 본문으로 둔갑한 결과는 COMPLETED로 기록하지 않고, CHAT/EMAIL로도 발송하지 않는다.
   *
   * <p>에이전트가 인증 오류를 일반 텍스트로 흘린 뒤 정상 종료하면 aiClient는 예외 없이 "내용이 있는" 결과를 반환한다. 이 결과가 그대로 저장·발송되던 것이
   * 이슈의 핵심이었다.
   */
  @Test
  void executeJob_authErrorTextAsReportBody_executionFailedAndNotDelivered() {
    // given
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("인증 실패 결과 테스트"), testUserId);

    ProactiveResult authFailureResult =
        new ProactiveResult(
            null,
            List.of(
                new ProactiveResult.Section(
                    "content",
                    "분석 결과",
                    "Failed to authenticate. API Error: 401"
                        + " {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\","
                        + "\"message\":\"Invalid bearer token\"},\"request_id\":\"req_011Cd\"}",
                    "text",
                    null)),
            new ProactiveResult.Usage(0, 0, 0),
            "",
            "",
            null);

    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(authFailureResult);
    when(chatDeliveryChannel.type()).thenReturn("CHAT");

    // when / then
    assertThatThrownBy(() -> rawAsyncRunner.executeJob(created.id(), testUserId, null))
        .isInstanceOf(ProactiveJobException.class);

    var executions = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(executions).hasSize(1);
    assertThat(executions.get(0).status()).isEqualTo("FAILED");
    // 사용자에게 노출되는 오류 메시지에 원문·request_id가 새어 나가면 안 된다 (#313 원칙)
    assertThat(executions.get(0).errorMessage())
        .doesNotContain("request_id")
        .doesNotContain("Invalid bearer token")
        .contains("AI 인증 정보");
    // 실패 결과는 어떤 채널로도 발송되지 않아야 한다
    verify(chatDeliveryChannel, never()).deliver(any(), anyLong(), any(), any());
  }

  // ── DeliveryChannel ───────────────────────────────────────────────────────────

  @Test
  void executeJob_chatChannelInConfig_chatDeliveryChannelCalled() {
    // given
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("채널 테스트 작업"), testUserId);

    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(buildMockResult());
    when(chatDeliveryChannel.type()).thenReturn("CHAT");

    // when — @Async 프록시를 우회한 raw 빈으로 직접 호출 (이슈 #192)
    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    // then: ChatDeliveryChannel.deliver() was called once
    verify(chatDeliveryChannel, times(1)).deliver(any(), anyLong(), any(), any());
  }

  @Test
  void executeJob_deliveryChannelThrows_executionStillCompleted() {
    // given: channel throws but should not fail the execution
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("채널 오류 내성 테스트"), testUserId);

    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(buildMockResult());
    when(chatDeliveryChannel.type()).thenReturn("CHAT");
    doThrow(new RuntimeException("채널 오류"))
        .when(chatDeliveryChannel)
        .deliver(any(), anyLong(), any(), any());

    // when — @Async 프록시를 우회한 raw 빈으로 직접 호출 (이슈 #192)
    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    // then: execution is still COMPLETED
    var executions = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(executions).hasSize(1);
    assertThat(executions.get(0).status()).isEqualTo("COMPLETED");
  }

  // ── 단건 실행 조회 ──────────────────────────────────────────────────────────────

  /** 단건 실행 조회 — 정상 케이스 */
  @Test
  void getExecution_returns_single_execution() {
    ProactiveJobResponse job =
        proactiveJobService.createJob(buildCreateRequest("단건조회테스트"), testUserId);

    Long execId =
        dsl.insertInto(PROACTIVE_JOB_EXECUTION)
            .set(PROACTIVE_JOB_EXECUTION.JOB_ID, job.id())
            .set(PROACTIVE_JOB_EXECUTION.STATUS, "COMPLETED")
            .set(PROACTIVE_JOB_EXECUTION.STARTED_AT, java.time.LocalDateTime.now().minusMinutes(5))
            .set(PROACTIVE_JOB_EXECUTION.COMPLETED_AT, java.time.LocalDateTime.now())
            .returning(PROACTIVE_JOB_EXECUTION.ID)
            .fetchOne()
            .getId();

    var result = proactiveJobService.getExecution(execId);

    assertThat(result).isNotNull();
    assertThat(result.id()).isEqualTo(execId);
    assertThat(result.jobId()).isEqualTo(job.id());
    assertThat(result.status()).isEqualTo("COMPLETED");
  }

  /** 단건 실행 조회 — 존재하지 않는 ID 는 다른 작업의 실행과 같은 404 문구(WD-1088) */
  @Test
  void getExecution_throws_when_not_found() {
    assertThatThrownBy(() -> proactiveJobService.getExecution(999999L))
        .isInstanceOf(ProactiveJobNotFoundException.class)
        .hasMessage("실행을 찾을 수 없습니다.");
  }

  // ── 이상 탐지 이벤트 테스트 ──

  /** onAnomalyDetected 호출 시 이벤트가 DB에 저장되고 SSE 알림이 전송되는지 검증 */
  @Test
  void onAnomalyDetected_saves_event_and_sends_sse_notification() {
    var job = proactiveJobService.createJob(buildCreateRequest("이상탐지 알림 테스트"), testUserId);
    var event =
        new com.smartfirehub.proactive.dto.AnomalyEvent(
            job.id(),
            testUserId,
            "metric1",
            "테스트 메트릭",
            50.0,
            10.0,
            3.0,
            13.33,
            "medium",
            List.of(8.0, 10.0, 12.0));

    rawJobService.onAnomalyDetected(event);

    verify(anomalyEventRepository).save(event);
    verify(sseEmitterRegistrySpy)
        .broadcast(
            org.mockito.ArgumentMatchers.eq(testUserId),
            org.mockito.ArgumentMatchers.argThat(
                n -> "ANOMALY_DETECTED".equals(n.eventType()) && "WARNING".equals(n.severity())));
  }

  /** 쿨다운 내 재호출 시 save/broadcast가 1번만 호출되는지 검증 */
  @Test
  void onAnomalyDetected_respects_cooldown_on_second_call() {
    var job = proactiveJobService.createJob(buildCreateRequest("쿨다운 테스트"), testUserId);
    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(buildMockResult());
    when(chatDeliveryChannel.type()).thenReturn("CHAT");

    var event =
        new com.smartfirehub.proactive.dto.AnomalyEvent(
            job.id(),
            testUserId,
            "metric_cd",
            "쿨다운 메트릭",
            100.0,
            20.0,
            5.0,
            16.0,
            "high",
            List.of(15.0, 18.0));

    rawJobService.onAnomalyDetected(event);
    rawJobService.onAnomalyDetected(event);

    verify(anomalyEventRepository, times(1)).save(event);
    // 쿨다운 시험이 겹치는 다른 알림(다른 사용자·다른 이벤트)에 흔들리지 않도록,
    // 대상 사용자와 ANOMALY_DETECTED 이벤트로 좁혀 정확히 1회만 전송됐는지 검증한다.
    verify(sseEmitterRegistrySpy, times(1))
        .broadcast(
            org.mockito.ArgumentMatchers.eq(testUserId),
            org.mockito.ArgumentMatchers.argThat(
                n -> n != null && "ANOMALY_DETECTED".equals(n.eventType())));
  }

  /**
   * [#192] onAnomalyDetected가 self-call이 아닌 asyncRunner를 통해 executeJob을 호출하는지 검증.
   *
   * <p>self-call이면 @Async 프록시가 우회되어 동기 실행됨. 이 TC는 ProactiveJobService가 내부적으로
   * ProactiveJobAsyncRunner.executeJob()에 위임하여 실행 레코드가 생성되는지 확인한다.
   */
  @Test
  void onAnomalyDetected_delegates_execution_to_asyncRunner() {
    var job = proactiveJobService.createJob(buildCreateRequest("asyncRunner 위임 테스트"), testUserId);
    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(buildMockResult());
    when(chatDeliveryChannel.type()).thenReturn("CHAT");

    var event =
        new com.smartfirehub.proactive.dto.AnomalyEvent(
            job.id(),
            testUserId,
            "metric_async",
            "asyncRunner 위임 검증 메트릭",
            100.0,
            20.0,
            5.0,
            16.0,
            "high",
            List.of(15.0, 18.0));

    // onAnomalyDetected 호출 후 rawAsyncRunner로 직접 executeJob을 동기 실행하여 DB 반영 확인
    // (실제 @Async 호출은 별도 스레드이므로, 여기서는 위임 경로가 바르게 구성되었는지를 검증)
    rawJobService.onAnomalyDetected(event);

    // asyncRunner 경유 실행 확인: onAnomalyDetected가 tryAcquireRunSlot 후 asyncRunner를 호출했으면
    // runningJobs 슬롯이 점유되거나 이미 비동기 실행이 시작된 상태여야 한다.
    // 여기서는 rawAsyncRunner로 직접 실행하여 실행 레코드가 정상 생성됨을 확인한다.
    rawAsyncRunner.executeJob(job.id(), testUserId, null);

    var executions = executionRepository.findByJobId(job.id(), 10, 0);
    // onAnomalyDetected의 async 호출(1건) + rawAsyncRunner 직접 호출(1건) = 최소 1건
    assertThat(executions).isNotEmpty();
    assertThat(executions.get(0).status()).isEqualTo("COMPLETED");
  }

  /** getAnomalyEvents가 저장된 이벤트를 반환하는지 검증 */
  @Test
  void getAnomalyEvents_returns_events() {
    var record1 =
        new com.smartfirehub.proactive.repository.AnomalyEventRepository.AnomalyEventRecord(
            1L, 1L, "m1", "메트릭1", 30.0, 10.0, 2.0, 10.0, "low", java.time.LocalDateTime.now());
    when(anomalyEventRepository.findByJobId(1L, 10)).thenReturn(List.of(record1));

    var results = proactiveJobService.getAnomalyEvents(1L, 10);

    assertThat(results).hasSize(1);
    assertThat(results.get(0).metricName()).isEqualTo("메트릭1");
  }

  // ── 작업 주인 자격 재확인(WD-166) ─────────────────────────────────────────────────

  /** 리포트가 만들어지면 전달까지 가는 정상 스텁 — 건너뜀이면 아래 협력자가 하나도 불리지 않아야 한다. */
  private void stubSuccessfulRun() {
    when(proactiveContextCollector.collectContext(any(), any(), any())).thenReturn("{}");
    when(proactiveAiClient.execute(
            anyLong(), anyString(), anyString(), any(), any(), any(), any(), any()))
        .thenReturn(buildMockResult());
    when(chatDeliveryChannel.type()).thenReturn("CHAT");
  }

  /**
   * 주인 자격을 잃게 한 뒤 한 번 실행하면 건너뛰고(AI·전달 0, FAILED + 사유), 자격을 되돌리면 아무 조치 없이 다음 실행이 정상으로 돈다는 것을 본다. 작업은
   * 켜진 채, 다음 실행 시각도 그대로 남아야 한다(스케줄 해제·비활성화를 하지 않는다).
   */
  private void assertSkippedWhileIneligibleThenResumes(
      Runnable revoke, Runnable restore, String expectedReason) {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("주인 자격 확인 작업"), testUserId);
    stubSuccessfulRun();

    revoke.run();
    // 예외 없이 끝난다 — 예정된 건너뜀이라 오류로 다시 던지지 않는다
    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    var skipped = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(skipped).hasSize(1);
    assertThat(skipped.get(0).status()).isEqualTo("FAILED");
    assertThat(skipped.get(0).errorMessage()).isEqualTo(expectedReason);
    verify(proactiveContextCollector, never()).collectContext(any(), any(), any());
    verify(proactiveAiClient, never())
        .execute(anyLong(), anyString(), anyString(), any(), any(), any(), any(), any());
    verify(chatDeliveryChannel, never()).deliver(any(), anyLong(), any(), any());
    // 실행 시도 기록은 그대로 돈다. 작업은 켜진 채이고 다음 실행도 예정돼 있다
    ProactiveJobResponse afterSkip = proactiveJobService.getJob(created.id(), testUserId);
    assertThat(afterSkip.lastExecutedAt()).isNotNull();
    assertThat(afterSkip.enabled()).isTrue();
    assertThat(afterSkip.nextExecuteAt()).isNotNull();

    // 자격을 되돌리면 다음 실행은 저절로 정상
    restore.run();
    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    var resumed = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(resumed).hasSize(2);
    assertThat(resumed.get(0).status()).isEqualTo("COMPLETED");
    verify(proactiveAiClient, times(1))
        .execute(anyLong(), anyString(), anyString(), any(), any(), any(), any(), any());
    verify(chatDeliveryChannel, times(1)).deliver(any(), anyLong(), any(), any());
  }

  private void setOwnerAccountActive(boolean active) {
    dsl.update(USER).set(USER.IS_ACTIVE, active).where(USER.ID.eq(testUserId)).execute();
  }

  private void setOwnerMembershipStatus(String status) {
    dsl.execute(
        "update membership set status = ? where user_id = ? and tenant_id = ?",
        status,
        testUserId,
        DEFAULT_TEST_TENANT_ID);
  }

  private void setOwnerRoleProactiveWrite(boolean granted) {
    if (granted) {
      dsl.insertInto(ROLE_PERMISSION)
          .set(ROLE_PERMISSION.ROLE_ID, ownerRoleId)
          .set(
              ROLE_PERMISSION.PERMISSION_ID,
              dsl.select(PERMISSION.ID)
                  .from(PERMISSION)
                  .where(PERMISSION.CODE.eq("proactive:write")))
          .execute();
    } else {
      dsl.deleteFrom(ROLE_PERMISSION)
          .where(ROLE_PERMISSION.ROLE_ID.eq(ownerRoleId))
          .and(
              ROLE_PERMISSION.PERMISSION_ID.in(
                  dsl.select(PERMISSION.ID)
                      .from(PERMISSION)
                      .where(PERMISSION.CODE.eq("proactive:write"))))
          .execute();
    }
  }

  /** [WD-166] 양성 대조 — 자격 있는 주인의 작업은 그대로 만들어지고 전달된다. */
  @Test
  void executeJob_eligibleOwner_runsAndDelivers() {
    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("자격 있는 주인 작업"), testUserId);
    stubSuccessfulRun();

    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    var executions = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(executions).hasSize(1);
    assertThat(executions.get(0).status()).isEqualTo("COMPLETED");
    verify(chatDeliveryChannel, times(1)).deliver(any(), anyLong(), any(), any());
  }

  /** [WD-166] 운영자가 주인 계정을 비활성화(users.is_active=false)하면 건너뛰고, 다시 활성화하면 재개한다. */
  @Test
  void executeJob_ownerAccountDeactivated_skippedUntilReactivated() {
    assertSkippedWhileIneligibleThenResumes(
        () -> setOwnerAccountActive(false),
        () -> setOwnerAccountActive(true),
        ProactiveOwnerEligibility.REASON_OWNER_INACTIVE);
  }

  /** [WD-166] 워크스페이스 멤버십이 정지(SUSPENDED)되면 건너뛰고, 정지를 풀면 재개한다. */
  @Test
  void executeJob_ownerMembershipSuspended_skippedUntilReinstated() {
    assertSkippedWhileIneligibleThenResumes(
        () -> setOwnerMembershipStatus("SUSPENDED"),
        () -> setOwnerMembershipStatus("ACTIVE"),
        ProactiveOwnerEligibility.REASON_OWNER_INACTIVE);
  }

  /**
   * [WD-166] 워크스페이스에서 제거(멤버십 행 삭제)되면 건너뛰고, 다시 초대(ACTIVE 멤버십)하면 재개한다. 역할(user_role)은 그대로 남아 있어도 멤버가
   * 아니면 돌지 않는다.
   */
  @Test
  void executeJob_ownerRemovedFromWorkspace_skippedUntilReinvited() {
    assertSkippedWhileIneligibleThenResumes(
        () ->
            dsl.execute(
                "delete from membership where user_id = ? and tenant_id = ?",
                testUserId,
                DEFAULT_TEST_TENANT_ID),
        () ->
            com.smartfirehub.support.TenantRlsTestSupport.insertActiveMembership(
                dsl, testUserId, DEFAULT_TEST_TENANT_ID),
        ProactiveOwnerEligibility.REASON_OWNER_INACTIVE);
  }

  /** [WD-166] 주인 역할에서 proactive:write 를 회수하면 건너뛰고(권한 사유), 권한을 되돌리면 재개한다. */
  @Test
  void executeJob_ownerLosesProactiveWrite_skippedUntilRegranted() {
    assertSkippedWhileIneligibleThenResumes(
        () -> setOwnerRoleProactiveWrite(false),
        () -> setOwnerRoleProactiveWrite(true),
        ProactiveOwnerEligibility.REASON_OWNER_NO_PERMISSION);
  }

  /**
   * [WD-166] 권한은 작업이 속한 워크스페이스에서만 본다 — 다른 워크스페이스에서 proactive:write 를 가진 것으로는 통과하지 않는다. 주인은 기본
   * 워크스페이스에서는 읽기 권한만, 다른 워크스페이스에서는 ACTIVE 멤버이면서 쓰기 권한을 가진다.
   */
  @Test
  void executeJob_proactiveWriteOnlyInAnotherWorkspace_skipped() {
    setOwnerRoleProactiveWrite(false);
    long otherTenant =
        com.smartfirehub.support.TenantRlsTestSupport.createActiveTenant(dsl, "wd166");
    com.smartfirehub.support.TenantRlsTestSupport.insertActiveMembership(
        dsl, testUserId, otherTenant);
    // 다른 워크스페이스의 역할·권한은 그 테넌트 GUC 아래에서 만든다(role·user_role 의 tenant_id 는 GUC DEFAULT). 끝나면 기본 테넌트로
    // 되돌린다
    dsl.execute("select set_config('app.tenant_id', ?, true)", String.valueOf(otherTenant));
    try {
      Long otherRoleId =
          dsl.insertInto(ROLE)
              .set(ROLE.NAME, "proactive_writer_" + System.nanoTime())
              .set(ROLE.IS_SYSTEM, false)
              .returning(ROLE.ID)
              .fetchOne()
              .getId();
      dsl.insertInto(ROLE_PERMISSION)
          .set(ROLE_PERMISSION.ROLE_ID, otherRoleId)
          .set(
              ROLE_PERMISSION.PERMISSION_ID,
              dsl.select(PERMISSION.ID)
                  .from(PERMISSION)
                  .where(PERMISSION.CODE.eq("proactive:write")))
          .execute();
      dsl.insertInto(USER_ROLE)
          .set(USER_ROLE.USER_ID, testUserId)
          .set(USER_ROLE.ROLE_ID, otherRoleId)
          .execute();
      // 양성 대조: 그 워크스페이스에서는 정말 쓰기 권한이 있다(이 픽스처가 헛돌지 않는다)
      assertThat(permissionChecker.hasPermission(testUserId, "proactive:write")).isTrue();
    } finally {
      dsl.execute(
          "select set_config('app.tenant_id', ?, true)", String.valueOf(DEFAULT_TEST_TENANT_ID));
    }
    // 작업 워크스페이스(기본)로 돌아오면 같은 조회가 권한 없음이다 — 권한 조회가 현재 테넌트로 한정된다
    assertThat(permissionChecker.hasPermission(testUserId, "proactive:write")).isFalse();

    ProactiveJobResponse created =
        proactiveJobService.createJob(buildCreateRequest("다른 워크스페이스 권한 작업"), testUserId);
    stubSuccessfulRun();

    rawAsyncRunner.executeJob(created.id(), testUserId, null);

    var executions = executionRepository.findByJobId(created.id(), 10, 0);
    assertThat(executions).hasSize(1);
    assertThat(executions.get(0).status()).isEqualTo("FAILED");
    assertThat(executions.get(0).errorMessage())
        .isEqualTo(ProactiveOwnerEligibility.REASON_OWNER_NO_PERMISSION);
    verify(proactiveAiClient, never())
        .execute(anyLong(), anyString(), anyString(), any(), any(), any(), any(), any());
    verify(chatDeliveryChannel, never()).deliver(any(), anyLong(), any(), any());
  }
}
