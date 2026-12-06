package com.smartfirehub.pipeline.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.pipeline.dto.*;
import com.smartfirehub.pipeline.exception.CyclicTriggerDependencyException;
import com.smartfirehub.pipeline.exception.PipelineNotFoundException;
import com.smartfirehub.pipeline.exception.TriggerNotFoundException;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PipelineTestSteps;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.Collections;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class TriggerServiceTest extends IntegrationTestBase {

  @Autowired private TriggerService triggerService;

  @Autowired private PipelineService pipelineService;

  @Autowired private DSLContext dsl;

  private Long testUserId;
  private Long pipelineId;
  private Long pipelineId2;

  @BeforeEach
  void setUp() {
    // Create test user
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "trigger_test_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Trigger Test User")
            .set(USER.EMAIL, "trigger_test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    TenantRlsTestSupport.insertActiveMembership(dsl, testUserId, DEFAULT_TEST_TENANT_ID);
    // WD-167: 트리거는 실행 주체(생성자)의 pipeline:execute 를 발화 시점에 확인한다 — 실행 권한을 준다
    TenantRlsTestSupport.grantAdminRole(dsl, testUserId);

    // Create test pipelines
    PipelineDetailResponse pipeline =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Test Pipeline 1", "Description 1", PipelineTestSteps.oneStep()),
            testUserId);
    pipelineId = pipeline.id();

    PipelineDetailResponse pipeline2 =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Test Pipeline 2", "Description 2", PipelineTestSteps.oneStep()),
            testUserId);
    pipelineId2 = pipeline2.id();
  }

  @Test
  void createScheduleTrigger_success() {
    CreateTriggerRequest request =
        new CreateTriggerRequest(
            "Daily Schedule",
            TriggerType.SCHEDULE,
            "Run every day at 9 AM",
            Map.of("cron", "0 9 * * *", "timezone", "Asia/Seoul", "concurrencyPolicy", "SKIP"));

    TriggerResponse response = triggerService.createTrigger(pipelineId, request, testUserId);

    assertThat(response.id()).isNotNull();
    assertThat(response.name()).isEqualTo("Daily Schedule");
    assertThat(response.triggerType()).isEqualTo("SCHEDULE");
    assertThat(response.isEnabled()).isTrue();
    assertThat(response.config()).containsKey("cron");
    assertThat(response.config().get("cron")).isEqualTo("0 0 9 * * *");
  }

  @Test
  void createApiTrigger_returnsRawToken() {
    CreateTriggerRequest request =
        new CreateTriggerRequest("API Trigger", TriggerType.API, "External API trigger", Map.of());

    TriggerResponse response = triggerService.createTrigger(pipelineId, request, testUserId);

    assertThat(response.id()).isNotNull();
    assertThat(response.triggerType()).isEqualTo("API");
    assertThat(response.config()).containsKey("rawToken");
    // 토큰 해시는 서버 소유 키라 생성 응답에도 싣지 않는다(WD-243) — 원본 토큰만 한 번 보인다.
    assertThat(response.config()).doesNotContainKey("tokenHash");
    assertThat(response.config().get("rawToken")).isNotNull();
  }

  @Test
  void createPipelineChainTrigger_success() {
    CreateTriggerRequest request =
        new CreateTriggerRequest(
            "Chain Trigger",
            TriggerType.PIPELINE_CHAIN,
            "Run after pipeline 2",
            Map.of("upstreamPipelineId", pipelineId2.intValue(), "condition", "SUCCESS"));

    TriggerResponse response = triggerService.createTrigger(pipelineId, request, testUserId);

    assertThat(response.id()).isNotNull();
    assertThat(response.triggerType()).isEqualTo("PIPELINE_CHAIN");
  }

  @Test
  void createPipelineChainTrigger_selfReference_throwsException() {
    CreateTriggerRequest request =
        new CreateTriggerRequest(
            "Self Chain",
            TriggerType.PIPELINE_CHAIN,
            "Self reference",
            Map.of("upstreamPipelineId", pipelineId.intValue(), "condition", "SUCCESS"));

    assertThatThrownBy(() -> triggerService.createTrigger(pipelineId, request, testUserId))
        .isInstanceOf(CyclicTriggerDependencyException.class);
  }

  @Test
  void createWebhookTrigger_success() {
    CreateTriggerRequest request =
        new CreateTriggerRequest(
            "Webhook Trigger", TriggerType.WEBHOOK, "Receive webhooks", Map.of());

    TriggerResponse response = triggerService.createTrigger(pipelineId, request, testUserId);

    assertThat(response.id()).isNotNull();
    assertThat(response.triggerType()).isEqualTo("WEBHOOK");
    assertThat(response.config()).containsKey("webhookId");
  }

  /** 보이는 글자가 없는 시크릿(공백·전각 공백·제로폭 문자 등)은 저장하지 않고 "시크릿 없음"으로 처리한다(WD-1192). */
  @ParameterizedTest
  @ValueSource(strings = {"   ", "\u3000", "\u00a0", "\u200b", " \t "})
  void createWebhookTrigger_blankSecret_storesNoSecret(String secret) {
    TriggerResponse response =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest(
                "Webhook Blank", TriggerType.WEBHOOK, null, Map.of("secret", secret)),
            testUserId);

    assertThat(response.config().get("hasSecret")).isEqualTo(false);
    String webhookId = (String) response.config().get("webhookId");
    // 시크릿이 없으면 서명 없이도 모두 받는다.
    assertThat(triggerService.verifyWebhookSignature(webhookId, "{\"hello\":\"world\"}", null))
        .isTrue();
  }

  /** 보이는 글자가 있는 시크릿은 trim 하지 않고 받은 그대로 HMAC 키로 쓴다(WD-1192). */
  @Test
  void createWebhookTrigger_secretWithEdgeSpaces_keptAsIs() {
    TriggerResponse response =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest(
                "Webhook Edge", TriggerType.WEBHOOK, null, Map.of("secret", " a ")),
            testUserId);

    assertThat(response.config().get("hasSecret")).isEqualTo(true);
    String webhookId = (String) response.config().get("webhookId");
    String body = "{\"hello\":\"world\"}";
    assertThat(triggerService.verifyWebhookSignature(webhookId, body, hmacHex(" a ", body)))
        .isTrue();
    assertThat(triggerService.verifyWebhookSignature(webhookId, body, hmacHex("a", body)))
        .isFalse();
  }

  /**
   * 수정 전에 공백뿐인 시크릿으로 만든 웹훅(암호문이 남아 있음)도 「시크릿 없음」으로 다룬다(WD-1192 리뷰 후속) — 조회 응답 hasSecret=false 와 서명
   * 없는 수신이 맞아야 한다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"   ", "\u3000", "\u200b"})
  void legacyBlankSecretWebhook_treatedAsNoSecret(String legacySecret) {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest(
                "Webhook Legacy", TriggerType.WEBHOOK, null, Map.of("secret", "real-secret")),
            testUserId);
    assertThat(created.config().get("hasSecret")).isEqualTo(true);

    // 수정 전 서버가 저장했던 모양을 만든다 — 공백 시크릿의 암호문을 config 에 직접 넣는다.
    WebhookSecretCipher cipher =
        (WebhookSecretCipher) ReflectionTestUtils.getField(triggerService, "webhookSecretCipher");
    String legacyEncrypted = cipher.encrypt(legacySecret);
    dsl.execute(
        "update pipeline_trigger set config = jsonb_set(config, '{secretEncrypted}', to_jsonb(?::text)) where id = ?",
        legacyEncrypted,
        created.id());

    TriggerResponse fetched = triggerService.getTriggerById(pipelineId, created.id());
    assertThat(fetched.config().get("hasSecret")).isEqualTo(false);
    assertThat(fetched.config()).doesNotContainKey("secretEncrypted");
    String webhookId = (String) fetched.config().get("webhookId");
    assertThat(triggerService.verifyWebhookSignature(webhookId, "{\"hello\":\"world\"}", null))
        .isTrue();
  }

  /** 진짜 시크릿 웹훅은 그대로 「시크릿 설정됨」이고 서명 없는 호출은 막힌다(WD-1192 리뷰 후속 회귀 방지). */
  @Test
  void realSecretWebhook_stillRequiresSignature() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest(
                "Webhook Real", TriggerType.WEBHOOK, null, Map.of("secret", "real-secret")),
            testUserId);

    TriggerResponse fetched = triggerService.getTriggerById(pipelineId, created.id());
    assertThat(fetched.config().get("hasSecret")).isEqualTo(true);
    String webhookId = (String) fetched.config().get("webhookId");
    String body = "{\"hello\":\"world\"}";
    assertThat(triggerService.verifyWebhookSignature(webhookId, body, null)).isFalse();
    assertThat(triggerService.verifyWebhookSignature(webhookId, body, hmacHex("real-secret", body)))
        .isTrue();
  }

  /** 시험용 HMAC-SHA256 서명 계산 — "sha256=" + 소문자 16진. */
  private static String hmacHex(String key, String body) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return "sha256="
          + HexFormat.of().formatHex(mac.doFinal(body.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  @Test
  void createDatasetChangeTrigger_missingDatasetIds_throwsException() {
    CreateTriggerRequest request =
        new CreateTriggerRequest(
            "Dataset Change", TriggerType.DATASET_CHANGE, "Detect changes", Map.of());

    assertThatThrownBy(() -> triggerService.createTrigger(pipelineId, request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("datasetIds");
  }

  @Test
  void getTriggers_returnsListForPipeline() {
    triggerService.createTrigger(
        pipelineId,
        new CreateTriggerRequest("Trigger 1", TriggerType.API, null, Map.of()),
        testUserId);
    triggerService.createTrigger(
        pipelineId,
        new CreateTriggerRequest("Trigger 2", TriggerType.WEBHOOK, null, Map.of()),
        testUserId);

    List<TriggerResponse> triggers = triggerService.getTriggers(pipelineId);

    assertThat(triggers).hasSize(2);
  }

  @Test
  void updateTrigger_success() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest("Original", TriggerType.API, "Original desc", Map.of()),
            testUserId);

    triggerService.updateTrigger(
        created.id(), new UpdateTriggerRequest("Updated", null, "Updated desc", null), testUserId);

    TriggerResponse updated = triggerService.getTriggerById(created.id());
    assertThat(updated.name()).isEqualTo("Updated");
    assertThat(updated.description()).isEqualTo("Updated desc");
  }

  /**
   * 설명을 지우고 저장하면 실제로 지워지고(빈 문자열 = 지움), 설명 키 없이(null) 보낸 부분 수정은 기존 설명을 그대로 둔다(WD-113). 예전엔 빈 설명도
   * null 로 와서 "바꾸지 않음"으로 처리돼 옛 설명이 남았다.
   */
  @Test
  void updateTrigger_blankDescriptionClears_nullKeepsExisting() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest("With desc", TriggerType.API, "Original desc", Map.of()),
            testUserId);

    triggerService.updateTrigger(
        created.id(), new UpdateTriggerRequest("Renamed", null, null, null), testUserId);
    assertThat(triggerService.getTriggerById(created.id()).description())
        .isEqualTo("Original desc");

    triggerService.updateTrigger(
        created.id(), new UpdateTriggerRequest("Renamed", null, "", null), testUserId);
    assertThat(triggerService.getTriggerById(created.id()).description()).isNull();
  }

  @Test
  void deleteTrigger_success() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest("To Delete", TriggerType.API, null, Map.of()),
            testUserId);

    triggerService.deleteTrigger(created.id());

    // WD-226: 내부 id 없는 한국어 문구로 404
    assertThatThrownBy(() -> triggerService.getTriggerById(created.id()))
        .isInstanceOf(TriggerNotFoundException.class)
        .hasMessage("트리거를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");
  }

  @Test
  void toggleTrigger_disablesAndEnables() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest("Toggle Test", TriggerType.API, null, Map.of()),
            testUserId);

    assertThat(created.isEnabled()).isTrue();

    triggerService.toggleTrigger(created.id(), false);
    TriggerResponse disabled = triggerService.getTriggerById(created.id());
    assertThat(disabled.isEnabled()).isFalse();

    triggerService.toggleTrigger(created.id(), true);
    TriggerResponse enabled = triggerService.getTriggerById(created.id());
    assertThat(enabled.isEnabled()).isTrue();
  }

  @Test
  void resolveApiToken_findsCorrectTrigger() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest("API Token Test", TriggerType.API, null, Map.of()),
            testUserId);

    String rawToken = (String) created.config().get("rawToken");
    assertThat(rawToken).isNotNull();

    TriggerResponse resolved = triggerService.resolveApiToken(rawToken);
    assertThat(resolved).isNotNull();
    assertThat(resolved.id()).isEqualTo(created.id());
  }

  @Test
  void resolveApiToken_invalidToken_returnsNull() {
    TriggerResponse resolved = triggerService.resolveApiToken("invalid-token-value");
    assertThat(resolved).isNull();
  }

  @Test
  void fireTrigger_inactivePipeline_recordsSkippedEvent() {
    // Create trigger
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest("Fire Test", TriggerType.API, null, Map.of()),
            testUserId);

    // Deactivate pipeline
    pipelineService.updatePipeline(
        pipelineId,
        new UpdatePipelineRequest("Test Pipeline 1", "Description 1", false, null),
        testUserId);

    // Fire trigger
    TriggerFireResult result = triggerService.fireTrigger(created.id(), Map.of());

    // 발화 결과가 "건너뜀 + 한국어 사유"여야 외부 트리거 컨트롤러가 409 로 알릴 수 있다(WD-152)
    assertThat(result.outcome()).isEqualTo(TriggerFireResult.Outcome.SKIPPED);
    assertThat(result.reason()).isEqualTo("파이프라인이 비활성 상태라 실행하지 않았습니다");
    assertThat(result.executionId()).isNull();

    // 이벤트 로그의 사유도 같은 한국어 문구다 — 예전엔 영어 원문("Pipeline is not active")이었다
    List<TriggerEventResponse> events = triggerService.getTriggerEvents(pipelineId, 10);
    assertThat(events)
        .anyMatch(
            e ->
                "SKIPPED".equals(e.eventType())
                    && TriggerService.REASON_PIPELINE_INACTIVE.equals(e.detail().get("reason")));
  }

  /**
   * 회귀 테스트(WD-152): 스케줄 트리거가 동시 실행 정책(건너뛰기)에 걸리면 건너뜀 이벤트의 사유가 한국어로 남고, 발화 결과도 같은 사유를 돌려준다. 동시 실행
   * 정책은 스케줄 트리거에만 적용된다(API·웹훅 트리거는 이 분기를 타지 않는다).
   */
  @Test
  void fireTrigger_scheduleSkipPolicyWithRunningExecution_recordsKoreanReason() {
    TriggerResponse created =
        triggerService.createTrigger(
            pipelineId,
            new CreateTriggerRequest(
                "Skip Policy",
                TriggerType.SCHEDULE,
                null,
                Map.of("cron", "0 0 1 1 *", "timezone", "Asia/Seoul", "concurrencyPolicy", "SKIP")),
            testUserId);

    // 진행 중인 실행을 직접 만든다 — 실제 실행을 띄우면 비동기 러너가 끝내 버려 판정이 경합한다
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, pipelineId)
        .set(PIPELINE_EXECUTION.STATUS, "RUNNING")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .execute();

    TriggerFireResult result = triggerService.fireTrigger(created.id(), Map.of());

    assertThat(result.outcome()).isEqualTo(TriggerFireResult.Outcome.SKIPPED);
    assertThat(result.reason()).isEqualTo("이미 실행 중인 실행이 있어 동시 실행 정책(건너뛰기)에 따라 실행하지 않았습니다");
    List<TriggerEventResponse> events = triggerService.getTriggerEvents(pipelineId, 10);
    assertThat(events)
        .anyMatch(
            e ->
                "SKIPPED".equals(e.eventType())
                    && TriggerService.REASON_CONCURRENT_SKIP.equals(e.detail().get("reason")));
  }

  @Test
  void createScheduleTrigger_missingCron_throwsException() {
    CreateTriggerRequest request =
        new CreateTriggerRequest(
            "Bad Schedule", TriggerType.SCHEDULE, null, Map.of("timezone", "Asia/Seoul"));

    assertThatThrownBy(() -> triggerService.createTrigger(pipelineId, request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("cron");
  }

  // ── WD-228: 단건 API 는 경로의 파이프라인 소속 트리거만 다룬다 ──

  /** 파이프라인 1 에 스케줄 트리거를 하나 만든다 — 다른 파이프라인 경로로 건드려 보는 대상. */
  private TriggerResponse createScheduleTriggerOnPipeline1() {
    return triggerService.createTrigger(
        pipelineId,
        new CreateTriggerRequest(
            "Owned Trigger", TriggerType.SCHEDULE, "orig", Map.of("cron", "0 9 * * *")),
        testUserId);
  }

  @Test
  void getTriggerById_otherPipeline_throwsNotFound() {
    TriggerResponse created = createScheduleTriggerOnPipeline1();

    // 다른(존재하는) 파이프라인과 없는 파이프라인 모두 없는 트리거와 같은 404 여야 한다.
    assertThatThrownBy(() -> triggerService.getTriggerById(pipelineId2, created.id()))
        .isInstanceOf(TriggerNotFoundException.class)
        .hasMessage(TriggerNotFoundException.MESSAGE);
    assertThatThrownBy(() -> triggerService.getTriggerById(99_999_999L, created.id()))
        .isInstanceOf(TriggerNotFoundException.class);
    // 맞는 파이프라인이면 그대로 조회된다.
    assertThat(triggerService.getTriggerById(pipelineId, created.id()).name())
        .isEqualTo("Owned Trigger");
  }

  @Test
  void updateTrigger_otherPipeline_throwsNotFoundAndLeavesTriggerUnchanged() {
    TriggerResponse created = createScheduleTriggerOnPipeline1();
    TriggerResponse before = triggerService.getTriggerById(created.id());

    assertThatThrownBy(
            () ->
                triggerService.updateTrigger(
                    pipelineId2,
                    created.id(),
                    new UpdateTriggerRequest("renamed", false, "changed", null),
                    testUserId))
        .isInstanceOf(TriggerNotFoundException.class);

    TriggerResponse after = triggerService.getTriggerById(created.id());
    assertThat(after.name()).isEqualTo(before.name());
    assertThat(after.description()).isEqualTo(before.description());
    assertThat(after.isEnabled()).isTrue();

    // 맞는 파이프라인이면 수정된다.
    triggerService.updateTrigger(
        pipelineId,
        created.id(),
        new UpdateTriggerRequest("renamed", null, null, null),
        testUserId);
    assertThat(triggerService.getTriggerById(created.id()).name()).isEqualTo("renamed");
  }

  @Test
  void deleteTrigger_otherPipeline_throwsNotFoundAndKeepsTrigger() {
    TriggerResponse created = createScheduleTriggerOnPipeline1();

    assertThatThrownBy(() -> triggerService.deleteTrigger(pipelineId2, created.id(), testUserId))
        .isInstanceOf(TriggerNotFoundException.class);
    assertThat(triggerService.getTriggers(pipelineId))
        .extracting(TriggerResponse::id)
        .contains(created.id());

    // 맞는 파이프라인이면 지워진다.
    triggerService.deleteTrigger(pipelineId, created.id(), testUserId);
    assertThat(triggerService.getTriggers(pipelineId))
        .extracting(TriggerResponse::id)
        .doesNotContain(created.id());
  }

  @Test
  void toggleTrigger_otherPipeline_throwsNotFoundAndKeepsState() {
    TriggerResponse created = createScheduleTriggerOnPipeline1();

    assertThatThrownBy(
            () -> triggerService.toggleTrigger(pipelineId2, created.id(), false, testUserId))
        .isInstanceOf(TriggerNotFoundException.class);
    assertThat(triggerService.getTriggerById(created.id()).isEnabled()).isTrue();

    // 맞는 파이프라인이면 꺼진다.
    triggerService.toggleTrigger(pipelineId, created.id(), false, testUserId);
    assertThat(triggerService.getTriggerById(created.id()).isEnabled()).isFalse();
  }

  @Test
  void toggleTrigger_sameStateTwice_keepsRequestedState() {
    // WD-435: 다른 사람이 이미 끈 트리거를 옛 화면에서 다시 「비활성화」해도 꺼진 채여야 한다(예전엔 다시 켜졌다).
    TriggerResponse created = createScheduleTriggerOnPipeline1();

    triggerService.toggleTrigger(pipelineId, created.id(), false, testUserId);
    triggerService.toggleTrigger(pipelineId, created.id(), false, testUserId);
    assertThat(triggerService.getTriggerById(created.id()).isEnabled()).isFalse();

    // 활성화도 같다 — 이미 켜진 트리거를 다시 켜도 켜진 채다.
    triggerService.toggleTrigger(pipelineId, created.id(), true, testUserId);
    triggerService.toggleTrigger(pipelineId, created.id(), true, testUserId);
    assertThat(triggerService.getTriggerById(created.id()).isEnabled()).isTrue();
  }

  @Test
  void createTrigger_missingPipeline_throwsPipelineNotFound() {
    // 예전엔 FK 위반으로 409 「연결할 항목을 찾을 수 없습니다」가 났다 — 이제는 파이프라인 없음 404.
    assertThatThrownBy(
            () ->
                triggerService.createTrigger(
                    99_999_999L,
                    new CreateTriggerRequest(
                        "Orphan", TriggerType.SCHEDULE, null, Map.of("cron", "0 9 * * *")),
                    testUserId))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage(PipelineNotFoundException.PIPELINE_MESSAGE);
    assertThat(dsl.fetchCount(PIPELINE_TRIGGER, PIPELINE_TRIGGER.NAME.eq("Orphan"))).isZero();
  }

  // ── WD-244: 트리거 목록·이벤트 조회도 파이프라인 존재를 확인하고 limit 범위를 검사한다 ──

  @Test
  void getTriggers_missingPipeline_throwsPipelineNotFound() {
    // 예전엔 없는 파이프라인 id 로도 빈 목록이 나갔다 — 상세·실행 목록과 같은 404 로 맞춘다.
    assertThatThrownBy(() -> triggerService.getTriggers(99_999_999L))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage(PipelineNotFoundException.PIPELINE_MESSAGE);
  }

  @Test
  void getTriggers_deletedPipeline_throwsPipelineNotFound() {
    // 열린 상세 화면에서 다른 사람이 지운 뒤 다시 불러오는 경우 — 방금 삭제한 id 도 404.
    pipelineService.deletePipelineUnchecked(pipelineId2);
    assertThatThrownBy(() -> triggerService.getTriggers(pipelineId2))
        .isInstanceOf(PipelineNotFoundException.class);
    assertThatThrownBy(() -> triggerService.getTriggerEvents(pipelineId2, 20))
        .isInstanceOf(PipelineNotFoundException.class);
  }

  @Test
  void getTriggerEvents_missingPipeline_throwsPipelineNotFoundBeforeLimitCheck() {
    // 존재 확인이 limit 검증보다 먼저다 — 없는 파이프라인이면 limit 이 틀려도 404.
    assertThatThrownBy(() -> triggerService.getTriggerEvents(99_999_999L, 20))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage(PipelineNotFoundException.PIPELINE_MESSAGE);
    assertThatThrownBy(() -> triggerService.getTriggerEvents(99_999_999L, -1))
        .isInstanceOf(PipelineNotFoundException.class);
  }

  @Test
  void getTriggersAndEvents_existingPipelineWithoutTriggers_returnEmpty() {
    // 있는 파이프라인에 트리거·이벤트가 없으면 여전히 빈 목록이다(404 가 아니다).
    assertThat(triggerService.getTriggers(pipelineId)).isEmpty();
    assertThat(triggerService.getTriggerEvents(pipelineId, 20)).isEmpty();
    // 경계값 1·상한은 허용한다.
    assertThat(triggerService.getTriggerEvents(pipelineId, 1)).isEmpty();
    assertThat(triggerService.getTriggerEvents(pipelineId, TriggerService.MAX_TRIGGER_EVENT_LIMIT))
        .isEmpty();
  }

  @Test
  void getTriggerEvents_limitOutOfRange_throwsKoreanBadRequest() {
    // 음수는 예전엔 DB 오류(「저장할 수 없는 값…」)로, 상한 초과는 그대로 통과했다.
    for (int limit : new int[] {-1, 0, TriggerService.MAX_TRIGGER_EVENT_LIMIT + 1, 100_000}) {
      assertThatThrownBy(() -> triggerService.getTriggerEvents(pipelineId, limit))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("limit 은 1~200 사이여야 합니다.");
    }
  }

  /** WD-402: 단일 주소 항목은 /128 로 비교해 IPv6 축약·전개 표기가 같은 주소로 맞는다. */
  @Test
  void isIpAllowed_singleIpv6Entry_matchesAcrossNotations() {
    assertThat(
            triggerService.isIpAllowed(
                "2001:db8::1", apiTriggerWith(List.of("2001:db8:0:0:0:0:0:1"))))
        .isTrue();
    assertThat(
            triggerService.isIpAllowed(
                "2001:db8:0:0:0:0:0:1", apiTriggerWith(List.of("2001:db8::1"))))
        .isTrue();
    assertThat(triggerService.isIpAllowed("2001:db8::2", apiTriggerWith(List.of("2001:db8::1"))))
        .isFalse();
    assertThat(triggerService.isIpAllowed("10.0.0.1", apiTriggerWith(List.of("10.0.0.1"))))
        .isTrue();
  }

  /**
   * WD-402: 숫자 리터럴이 아닌 옛 항목(앞자리 0·호스트 이름)은 DNS 없이 문자열 비교로만 남는다 — 정규 주소와는 맞지 않고, 같은 문자열을 헤더로 보내는 위조
   * 값도 리터럴이 아니라 통과하지 못한다.
   */
  @Test
  void isIpAllowed_nonLiteralEntryOrSource_neverMatchesBySpoofing() {
    assertThat(triggerService.isIpAllowed("10.0.0.1", apiTriggerWith(List.of("010.0.0.1"))))
        .isFalse();
    assertThat(triggerService.isIpAllowed("010.0.0.1", apiTriggerWith(List.of("010.0.0.1"))))
        .isFalse();
    assertThat(triggerService.isIpAllowed("myhost", apiTriggerWith(List.of("myhost")))).isFalse();
    assertThat(triggerService.isIpAllowed("garbage", apiTriggerWith(List.of("10.0.0.0/8"))))
        .isFalse();
    assertThat(
            triggerService.isIpAllowed("[2001:db8::7]", apiTriggerWith(List.of("2001:db8::/32"))))
        .isTrue();
  }

  /** WD-868: 공백뿐인 원소만 있는 목록은 저장 때 건너뛰는 값이라 제한 없음으로 판정한다. */
  @Test
  void isIpAllowed_blankOnlyEntries_meansUnrestricted() {
    for (String blank : List.of(" ", "", "\t")) {
      assertThat(triggerService.isIpAllowed("192.168.0.1", apiTriggerWith(List.of(blank))))
          .as("blank=[%s]", blank)
          .isTrue();
    }
  }

  /** WD-868: 공백 원소가 섞여 있어도 나머지 CIDR 로 판정한다. */
  @Test
  void isIpAllowed_blankMixedWithCidr_ignoresBlank() {
    assertThat(triggerService.isIpAllowed("10.1.2.3", apiTriggerWith(List.of("", "10.0.0.0/8"))))
        .isTrue();
    assertThat(triggerService.isIpAllowed("192.168.0.1", apiTriggerWith(List.of("", "10.0.0.0/8"))))
        .isFalse();
  }

  /** WD-868: 공백이 아닌 잘못된 항목만 있으면 여전히 제한이고, 빈 목록은 제한 없음이다. */
  @Test
  void isIpAllowed_malformedOnly_stillRestricted() {
    assertThat(triggerService.isIpAllowed("10.0.0.1", apiTriggerWith(List.of("abc")))).isFalse();
    assertThat(triggerService.isIpAllowed("10.0.0.1", apiTriggerWith(List.of()))).isTrue();
  }

  /**
   * WD-868 리뷰 후속: 공백 항목은 거르되 형식이 틀린 비공백 항목은 남으므로, 둘이 섞인 목록은 여전히 제한(모든 IP 거절)이다. 형식이 틀린 항목까지 거르는 변경이
   * 들어와 이 목록이 조용히 「제한 없음」으로 풀리는 것을 막는다.
   */
  @Test
  void isIpAllowed_blankMixedWithMalformed_stillRestricted() {
    assertThat(triggerService.isIpAllowed("10.0.0.1", apiTriggerWith(List.of(" ", "abc"))))
        .isFalse();
  }

  /**
   * WD-859: 잠금 뒤 재검사 경로(TriggerResponse 를 받는 isIpAllowed)도 옛 잘못된 allowedIps(문자열·비문자열 원소)를 형 변환
   * 오류(500)나 통과 없이 거절한다. 정상 목록은 그대로 판정한다.
   */
  @Test
  void isIpAllowed_triggerResponseWithLegacyBadShape_failsClosed() {
    assertThat(triggerService.isIpAllowed("127.0.0.1", apiTriggerWith("127.0.0.1"))).isFalse();
    assertThat(triggerService.isIpAllowed("127.0.0.1", apiTriggerWith(List.of("127.0.0.0/8", 5))))
        .isFalse();
    assertThat(triggerService.isIpAllowed("127.0.0.1", apiTriggerWith(List.of("127.0.0.0/8"))))
        .isTrue();
  }

  /** WD-859 리뷰 후속: 차단 로그용 설명은 문자열 목록이면 목록을, 옛 잘못된 값이면 원값 대신 형 이름만 낸다(큰 중첩 값이 호출마다 찍히지 않게). */
  @Test
  void allowedIpsForLog_listShowsValues_badShapeShowsTypeOnly() {
    assertThat(TriggerService.allowedIpsForLog(apiTriggerWith(List.of("10.0.0.0/8"))))
        .isEqualTo("[10.0.0.0/8]");
    assertThat(TriggerService.allowedIpsForLog(apiTriggerWith(null))).isEqualTo("null");
    Object nested = Map.of("secret", "big-nested");
    assertThat(TriggerService.allowedIpsForLog(apiTriggerWith(nested)))
        .isEqualTo("<" + nested.getClass().getName() + ">");
    Object mixed = List.of("10.0.0.1", 5);
    assertThat(TriggerService.allowedIpsForLog(apiTriggerWith(mixed)))
        .isEqualTo("<" + mixed.getClass().getName() + ">");
  }

  /** config 에 allowedIps 원본 값만 담은 API 트리거 응답(저장 검증을 거치지 않은 옛 값 재현용). */
  private static TriggerResponse apiTriggerWith(Object allowedIps) {
    return new TriggerResponse(
        1L,
        2L,
        "API",
        "legacy",
        null,
        true,
        Collections.singletonMap("allowedIps", allowedIps), // null 값도 담을 수 있게(Map.of 는 null 거절)
        null,
        null,
        1L,
        LocalDateTime.now(),
        LocalDateTime.now());
  }
}
