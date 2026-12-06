package com.smartfirehub.pipeline.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.CreateTriggerRequest;
import com.smartfirehub.pipeline.dto.TriggerEventResponse;
import com.smartfirehub.pipeline.dto.TriggerFireResult;
import com.smartfirehub.pipeline.dto.TriggerType;
import com.smartfirehub.pipeline.dto.UpdatePipelineRequest;
import com.smartfirehub.pipeline.dto.UpdateTriggerRequest;
import com.smartfirehub.pipeline.exception.PipelineAlreadyRunningException;
import com.smartfirehub.pipeline.exception.PipelineInactiveException;
import com.smartfirehub.pipeline.repository.TriggerEventRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.PipelineTestCleanup;
import com.smartfirehub.support.PipelineTestSteps;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 수동 실행과 일정 트리거의 「건너뛰기」 판정 경쟁(WD-827).
 *
 * <p>수동 실행이 커밋 전일 때 SKIP 트리거가 잠금 없이 판정하면 진행 중 실행을 못 보고 겹쳐 실행한다. SKIP 판정이 수동 실행 가드와 같은 파이프라인 행 잠금
 * 뒤에서 일어나는지, ALLOW 는 진행 중 실행을 판정하지 않아 그대로 겹치는지 본다.
 *
 * <p>WD-853: 파이프라인 비활성화가 커밋 전일 때 트리거(SKIP·ALLOW 모두)가 잠금 뒤에서 활성 여부를 읽어, 커밋을 기다렸다가 비활성으로 건너뛰는지 본다.
 *
 * <p>WD-855: 트리거 끄기·삭제가 커밋 전일 때 발화가 파이프라인 잠금 뒤 트리거 행도 잠그고 다시 읽어, 커밋을 기다렸다가 꺼짐·없음으로 건너뛰는지 본다.
 *
 * <p>WD-856: 수동 실행도 파이프라인 행을 잠근 뒤 활성 여부를 판정해, 커밋 전 비활성화를 기다렸다가 비활성으로 거절되는지 본다.
 *
 * <p>WD-857: API 트리거 허용 IP 좁히기가 커밋 전일 때 외부 호출이 잠금 뒤 다시 읽은 새 목록으로 거절되는지, 넓히기와는 겹쳐도 막히지 않는지 본다.
 *
 * <p>WD-858: 연쇄 깊이 상한 건너뜀도 같은 잠금·다시 읽기 뒤에서 판정해, 커밋 전 끄기·삭제와 겹쳐도 꺼진 트리거에 이벤트를 남기거나 FK 예외를 내지 않는지 본다.
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 커밋돼야 행 잠금 경쟁이 재현된다. 러너는 no-op 대역이라 접수된 실행이 PENDING 에
 * 머문다.
 */
class TriggerManualRunRaceTest extends IntegrationTestBase {

  @Autowired private PipelineService pipelineService;
  @Autowired private TriggerService triggerService;
  @Autowired private TriggerEventRepository triggerEventRepository;
  @Autowired private DSLContext dsl;

  /** WD-827: 비동기 러너를 no-op 으로 대체해 접수된 실행이 PENDING 에 고정되게 한다. */
  @MockitoBean private PipelineAsyncRunner asyncRunner;

  private Long userId;
  private Long pipelineId;
  private String unique;
  private final List<Long> triggers = new ArrayList<>();
  private final List<Long> upstreams = new ArrayList<>();

  @BeforeEach
  void setUp() {
    unique = String.valueOf(System.nanoTime());
    String username = "wd827_" + unique;
    userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, username)
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "WD-827 User")
            .set(USER.EMAIL, username + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> TenantRlsTestSupport.grantAdminRole(dsl, userId));
    pipelineId =
        pipelineService
            .createPipeline(
                new CreatePipelineRequest("wd827-" + unique, null, PipelineTestSteps.oneStep()),
                userId)
            .id();
  }

  @AfterEach
  void cleanup() {
    // 스케줄러 등록이 새지 않도록 트리거는 서비스로 지운다
    for (Long t : triggers) {
      inTenantFixture(() -> triggerService.deleteTrigger(t));
    }
    List<Long> created = new ArrayList<>(upstreams);
    created.add(pipelineId);
    // 러너를 목으로 대체해 접수된 실행이 PENDING 에 머문다 — 기다리지 않고 TEMP 까지 지운다(WD-1185 리뷰 후속 2)
    PipelineTestCleanup.deleteWithTemp(
        dsl, fixtureTransactionTemplate, DEFAULT_TEST_TENANT_ID, pipelineService, created);
    inTenantFixture(() -> dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(userId)).execute());
    TenantRlsTestSupport.deleteMembership(dsl, userId);
    dsl.deleteFrom(USER).where(USER.ID.eq(userId)).execute();
  }

  /** 먼 미래 cron 의 SCHEDULE 트리거를 만든다. */
  private Long createScheduleTrigger(String policy) {
    Long id =
        inTenantFixture(
            () ->
                triggerService
                    .createTrigger(
                        pipelineId,
                        new CreateTriggerRequest(
                            "wd827-" + policy,
                            TriggerType.SCHEDULE,
                            null,
                            Map.of(
                                "cron",
                                "0 0 1 1 *",
                                "timezone",
                                "Asia/Seoul",
                                "concurrencyPolicy",
                                policy)),
                        userId)
                    .id());
    triggers.add(id);
    return id;
  }

  /** 허용 IP 목록을 가진 API 트리거를 만든다(WD-857). */
  private Long createApiTrigger(List<String> allowedIps) {
    Long id =
        inTenantFixture(
            () ->
                triggerService
                    .createTrigger(
                        pipelineId,
                        new CreateTriggerRequest(
                            "wd857-api", TriggerType.API, null, Map.of("allowedIps", allowedIps)),
                        userId)
                    .id());
    triggers.add(id);
    return id;
  }

  private int executionCount() {
    return inTenantFixture(
        () -> dsl.fetchCount(PIPELINE_EXECUTION, PIPELINE_EXECUTION.PIPELINE_ID.eq(pipelineId)));
  }

  /** 커밋 전 수동 실행이 있으면 SKIP 트리거는 잠금에서 기다렸다가 진행 중 실행을 보고 건너뛴다. */
  @Test
  void skipTrigger_waitsForManualRun_thenSkipped() throws Exception {
    Long triggerId = createScheduleTrigger("SKIP");

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> pipelineService.executePipeline(pipelineId, userId),
            () -> triggerService.fireTrigger(triggerId, Map.of()));

    // 블로킹 여부만으로는 수정 전후를 구분할 수 없다. tx2 가 경합 구간을 지났다는 것만 확인하며,
    // 수정 전에도 트리거는 실행 행 FK 검사(FOR KEY SHARE 대 수동 실행의 FOR UPDATE)에서 막힌 뒤 FIRED 되었다.
    // 따라서 수정 전후를 가르는 것은 SKIPPED 결과와 실행 횟수 1 이다 (WD-827).
    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.SKIPPED);
    assertThat(outcome.secondResult().reason()).isEqualTo(TriggerService.REASON_CONCURRENT_SKIP);
    assertThat(executionCount()).isEqualTo(1);
    // 건너뜀은 트리거 이벤트로도 남아야 사용자가 이력에서 이유를 본다 — 실행 없이 SKIPPED·동시 실행 사유 하나만 (WD-827 리뷰 후속)
    List<TriggerEventResponse> events =
        inTenantFixture(() -> triggerEventRepository.findByTriggerId(triggerId, 10));
    assertThat(events)
        .singleElement()
        .satisfies(
            e -> {
              assertThat(e.eventType()).isEqualTo("SKIPPED");
              assertThat(e.executionId()).isNull();
              assertThat(e.detail()).containsEntry("reason", TriggerService.REASON_CONCURRENT_SKIP);
            });
  }

  /**
   * 커밋 전 SKIP 트리거 실행이 있으면 수동 실행은 기다렸다가 409 로 거부된다.
   *
   * <p>반대 방향(트리거가 먼저)도 하나만 시작됨을 고정하는 시험이다. 이 방향은 WD-827 수정 전에도 통과한다 — 트리거의 실행 행 INSERT 가 FK 검사로
   * 파이프라인 행을 잡아 수동 실행의 잠금이 그 커밋을 기다리고, 이어 수동 가드(WD-825)가 PENDING 을 보기 때문이다. 수정을 가리는 시험은 {@link
   * #skipTrigger_waitsForManualRun_thenSkipped} 다.
   */
  @Test
  void manualRun_waitsForSkipTrigger_thenRejected() throws Exception {
    Long triggerId = createScheduleTrigger("SKIP");

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> triggerService.fireTrigger(triggerId, Map.of()),
            () -> pipelineService.executePipeline(pipelineId, userId));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isInstanceOf(PipelineAlreadyRunningException.class);
    assertThat(executionCount()).isEqualTo(1);
  }

  /**
   * ALLOW 정책도 발화에서 파이프라인 행을 잠그지만(WD-853 활성 확인) 진행 중 실행을 판정하지 않으므로, 수동 실행 커밋을 기다린 뒤 건너뛰지 않고 겹쳐 실행된다.
   * 실행 행 FK 검사(WD-437)로도 기다리므로 대기 여부는 여기서 단언하지 않는다 — ALLOW 잠금은 {@link
   * #allowTrigger_waitsForUncommittedDeactivation_thenSkippedInactive} 가 가린다.
   */
  @Test
  void allowTrigger_notSkipped_overlaps() throws Exception {
    Long triggerId = createScheduleTrigger("ALLOW");

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> pipelineService.executePipeline(pipelineId, userId),
            () -> triggerService.fireTrigger(triggerId, Map.of()));

    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.FIRED);
    assertThat(executionCount()).isEqualTo(2);
  }

  /** 실제 사용자 경로(PipelineService.updatePipeline)로 비활성화하는 요청을 만든다 — 현재 값은 일시정지 트랜잭션 밖에서 읽어 둔다. */
  private UpdatePipelineRequest deactivateRequest() {
    var current = inTenantFixture(() -> pipelineService.getPipelineById(pipelineId));
    return new UpdatePipelineRequest(
        current.name(), current.description(), false, null, current.updatedAt());
  }

  /** 커밋 전 비활성화를 트리거 발화가 잠금에서 기다린 뒤 비활성으로 건너뛰는지 확인한다(WD-853). */
  private void assertWaitsForDeactivation(String policy) throws Exception {
    Long triggerId = createScheduleTrigger(policy);

    var deactivate = deactivateRequest();

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> pipelineService.updatePipeline(pipelineId, deactivate, userId),
            () -> triggerService.fireTrigger(triggerId, Map.of()));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.SKIPPED);
    assertThat(outcome.secondResult().reason()).isEqualTo(TriggerService.REASON_PIPELINE_INACTIVE);
    assertThat(executionCount()).isZero();
    var event = inTenantFixture(() -> triggerEventRepository.findByTriggerId(triggerId, 1)).get(0);
    assertThat(event.eventType()).isEqualTo("SKIPPED");
    assertThat(event.detail()).containsEntry("reason", TriggerService.REASON_PIPELINE_INACTIVE);
  }

  @Test
  void skipTrigger_waitsForUncommittedDeactivation_thenSkippedInactive() throws Exception {
    assertWaitsForDeactivation("SKIP");
  }

  @Test
  void allowTrigger_waitsForUncommittedDeactivation_thenSkippedInactive() throws Exception {
    assertWaitsForDeactivation("ALLOW");
  }

  /** 커밋 전 트리거 끄기를 발화가 트리거 행 잠금에서 기다린 뒤 꺼짐으로 건너뛴다(WD-855). */
  @Test
  void fire_waitsForUncommittedTriggerDisable_thenDisabled() throws Exception {
    Long triggerId = createScheduleTrigger("ALLOW");

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> triggerService.toggleTrigger(triggerId, false),
            () -> triggerService.fireTrigger(triggerId, Map.of()));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.DISABLED);
    assertThat(outcome.secondResult().reason()).isEqualTo(TriggerService.REASON_TRIGGER_DISABLED);
    assertThat(executionCount()).isZero();
    assertThat(inTenantFixture(() -> triggerEventRepository.findByTriggerId(triggerId, 10)))
        .isEmpty();
  }

  /** 커밋 전 트리거 삭제를 발화가 기다린 뒤 없음으로 건너뛴다(WD-855). */
  @Test
  void fire_waitsForUncommittedTriggerDelete_thenNotFound() throws Exception {
    Long triggerId = createScheduleTrigger("ALLOW");
    // 직접 지우므로 정리 목록에서 미리 뺀다(경쟁 도구가 실패해도 정리가 진짜 실패를 가리지 않게).
    triggers.remove(triggerId);

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> triggerService.deleteTrigger(triggerId),
            () -> triggerService.fireTrigger(triggerId, Map.of()));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.NOT_FOUND);
    assertThat(executionCount()).isZero();
  }

  /** 커밋 전 비활성화를 수동 실행이 파이프라인 행 잠금에서 기다린 뒤 비활성으로 거절된다(WD-856). */
  @Test
  void manualRun_waitsForUncommittedDeactivation_thenRejectedInactive() throws Exception {
    var deactivate = deactivateRequest();

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> pipelineService.updatePipeline(pipelineId, deactivate, userId),
            () -> pipelineService.executePipeline(pipelineId, userId));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError())
        .isInstanceOf(PipelineInactiveException.class)
        .hasMessage("비활성 파이프라인은 실행할 수 없습니다. 파이프라인 편집에서 활성화한 뒤 다시 실행하세요.");
    assertThat(executionCount()).isZero();
  }

  /** 커밋 전 허용 IP 좁히기를 API 호출이 트리거 잠금에서 기다린 뒤 새 목록으로 거절된다(WD-857). */
  @Test
  void apiFire_waitsForUncommittedAllowedIpNarrowing_thenRejected() throws Exception {
    Long triggerId = createApiTrigger(List.of("10.0.0.1"));

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                triggerService.updateTrigger(
                    triggerId,
                    new UpdateTriggerRequest(
                        null, null, null, Map.of("allowedIps", List.of("10.0.0.2"))),
                    userId),
            () ->
                triggerService.fireTrigger(
                    triggerId, Map.of(), t -> triggerService.isIpAllowed("10.0.0.1", t)));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.REJECTED);
    assertThat(executionCount()).isZero();
    assertThat(inTenantFixture(() -> triggerEventRepository.findByTriggerId(triggerId, 10)))
        .isEmpty();
  }

  /** 넓히기(허용 IP 추가)와 겹친 호출은 막지 않는다 — 옛 목록에 있던 IP 는 그대로 실행된다(WD-857). */
  @Test
  void apiFire_allowedIpWidening_stillFires() throws Exception {
    Long triggerId = createApiTrigger(List.of("10.0.0.1"));

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                triggerService.updateTrigger(
                    triggerId,
                    new UpdateTriggerRequest(
                        null, null, null, Map.of("allowedIps", List.of("10.0.0.1", "10.0.0.2"))),
                    userId),
            () ->
                triggerService.fireTrigger(
                    triggerId, Map.of(), t -> triggerService.isIpAllowed("10.0.0.1", t)));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.FIRED);
    assertThat(executionCount()).isEqualTo(1);
  }

  /** WD-858: 상류 파이프라인을 만들고 이 클래스 파이프라인을 대상으로 한 PIPELINE_CHAIN 트리거를 만든다. */
  private Long createChainTrigger() {
    Long upstreamId =
        inTenantFixture(
            () ->
                pipelineService
                    .createPipeline(
                        new CreatePipelineRequest(
                            "wd858-up-" + unique, null, PipelineTestSteps.oneStep()),
                        userId)
                    .id());
    upstreams.add(upstreamId);
    Long id =
        inTenantFixture(
            () ->
                triggerService
                    .createTrigger(
                        pipelineId,
                        new CreateTriggerRequest(
                            "wd858-chain",
                            TriggerType.PIPELINE_CHAIN,
                            null,
                            Map.of("upstreamPipelineId", upstreamId, "condition", "SUCCESS")),
                        userId)
                    .id());
    triggers.add(id);
    return id;
  }

  /** 깊이 상한을 넘는 연쇄 발화 params (WD-858). */
  private static Map<String, Object> overDepthParams() {
    return Map.of(TriggerService.CHAIN_DEPTH_PARAM, TriggerService.MAX_CHAIN_DEPTH + 1);
  }

  /**
   * 커밋 전 트리거 끄기를 깊이 초과 발화가 기다린 뒤 꺼짐으로 돌려준다(WD-858). 잠금 전에 깊이를 판정하던 때는 꺼진 트리거에 SKIPPED 이벤트가 남았다 — 꺼진
   * 트리거는 이벤트를 남기지 않는 규칙을 깼다.
   */
  @Test
  void chainDepthSkip_waitsForUncommittedTriggerDisable_thenDisabled() throws Exception {
    Long chainId = createChainTrigger();

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> triggerService.toggleTrigger(chainId, false),
            () -> triggerService.fireTrigger(chainId, overDepthParams()));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.DISABLED);
    assertThat(outcome.secondResult().reason()).isEqualTo(TriggerService.REASON_TRIGGER_DISABLED);
    assertThat(executionCount()).isZero();
    assertThat(inTenantFixture(() -> triggerEventRepository.findByTriggerId(chainId, 10)))
        .isEmpty();
  }

  /** 커밋 전 트리거 삭제를 깊이 초과 발화가 기다린 뒤 없음으로 돌려준다 — 이벤트 INSERT 의 FK 위반 예외가 나지 않는다(WD-858). */
  @Test
  void chainDepthSkip_waitsForUncommittedTriggerDelete_thenNotFound() throws Exception {
    Long chainId = createChainTrigger();
    triggers.remove(chainId);

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> triggerService.deleteTrigger(chainId),
            () -> triggerService.fireTrigger(chainId, overDepthParams()));

    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult().outcome()).isEqualTo(TriggerFireResult.Outcome.NOT_FOUND);
    assertThat(executionCount()).isZero();
  }
}
