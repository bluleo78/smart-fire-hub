package com.smartfirehub.pipeline.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.pipeline.dto.TriggerEventResponse;
import com.smartfirehub.pipeline.dto.TriggerFireResult;
import com.smartfirehub.pipeline.exception.PipelineHasNoStepsException;
import com.smartfirehub.pipeline.repository.TriggerEventRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 스텝 0개 파이프라인 실행 가드(WD-1185).
 *
 * <p>스텝이 없는 파이프라인은 아무것도 안 하고 COMPLETED 로 끝나 성공처럼 보였다. 수동 실행은 409 로 거절하고 실행 행을 만들지 않는지, 트리거 발화는 오류가
 * 아닌 SKIPPED 이벤트로 남기고 실행 행을 만들지 않는지 본다. 저장 API 는 0스텝을 막으므로 파이프라인 행을 직접 넣어 이미 저장된 0스텝 파이프라인을 재현한다.
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 서비스가 스스로 트랜잭션·테넌트 컨텍스트를 세워야 하는 경로를 검증한다.
 */
class PipelineNoStepsExecutionGuardTest extends IntegrationTestBase {

  private static final String EXPECTED_MESSAGE =
      "스텝이 없는 파이프라인은 실행할 수 없습니다. 파이프라인 편집에서 스텝을 추가한 뒤 다시 실행하세요.";

  @Autowired private PipelineService pipelineService;
  @Autowired private TriggerService triggerService;
  @Autowired private TriggerEventRepository triggerEventRepository;
  @Autowired private DSLContext dsl;

  /** 러너가 돌지 않게 대체한다 — 가드가 빠지면 실행 행이 남아 단언이 실패한다. */
  @MockitoBean private PipelineAsyncRunner asyncRunner;

  private Long userId;
  private Long pipelineId;
  private Long triggerId;

  @BeforeEach
  void setUp() {
    String unique = String.valueOf(System.nanoTime());
    String username = "wd1185_" + unique;
    userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, username)
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "WD-1185 User")
            .set(USER.EMAIL, username + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, DEFAULT_TEST_TENANT_ID);
    inTenantFixture(
        () -> {
          TenantRlsTestSupport.grantAdminRole(dsl, userId);
          // 스텝 행 없는 파이프라인 + API 트리거
          pipelineId =
              dsl.insertInto(PIPELINE)
                  .set(PIPELINE.NAME, "wd1185_" + unique)
                  .set(PIPELINE.IS_ACTIVE, true)
                  .set(PIPELINE.CREATED_BY, userId)
                  .returning(PIPELINE.ID)
                  .fetchOne()
                  .getId();
          triggerId =
              dsl.insertInto(PIPELINE_TRIGGER)
                  .set(PIPELINE_TRIGGER.PIPELINE_ID, pipelineId)
                  .set(PIPELINE_TRIGGER.TRIGGER_TYPE, "API")
                  .set(PIPELINE_TRIGGER.NAME, "스텝 0개")
                  .set(PIPELINE_TRIGGER.IS_ENABLED, true)
                  .set(PIPELINE_TRIGGER.CONFIG, JSONB.valueOf("{}"))
                  .set(PIPELINE_TRIGGER.TRIGGER_STATE, JSONB.valueOf("{}"))
                  .set(PIPELINE_TRIGGER.CREATED_BY, userId)
                  .returning(PIPELINE_TRIGGER.ID)
                  .fetchOne()
                  .getId();
        });
  }

  @AfterEach
  void cleanup() {
    inTenantFixture(() -> dsl.deleteFrom(PIPELINE).where(PIPELINE.ID.eq(pipelineId)).execute());
    inTenantFixture(() -> dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(userId)).execute());
    TenantRlsTestSupport.deleteMembership(dsl, userId);
    dsl.deleteFrom(USER).where(USER.ID.eq(userId)).execute();
  }

  private int executionCount() {
    return inTenantFixture(
        () -> dsl.fetchCount(PIPELINE_EXECUTION, PIPELINE_EXECUTION.PIPELINE_ID.eq(pipelineId)));
  }

  /** 수동 실행은 409 용 예외와 안내 문구로 거절되고 실행 행이 생기지 않는다. */
  @Test
  void manualExecution_noSteps_rejectedWithoutExecutionRow() {
    assertThatThrownBy(() -> pipelineService.executePipeline(pipelineId, userId))
        .isInstanceOf(PipelineHasNoStepsException.class)
        .hasMessage(EXPECTED_MESSAGE);

    assertThat(executionCount()).isZero();
  }

  /** 트리거 발화는 오류가 아니라 SKIPPED + 사유로 끝나고, 실행 행·FIRED 이벤트가 없다. */
  @Test
  void fireTrigger_noSteps_recordsSkippedEventWithoutExecutionRow() {
    TriggerFireResult result = triggerService.fireTrigger(triggerId, Map.of());

    assertThat(result.outcome()).isEqualTo(TriggerFireResult.Outcome.SKIPPED);
    assertThat(result.reason()).isEqualTo("파이프라인에 스텝이 없어 실행하지 않았습니다");
    assertThat(result.executionId()).isNull();

    List<TriggerEventResponse> events = triggerEventRepository.findByTriggerId(triggerId, 10);
    assertThat(events).hasSize(1);
    assertThat(events.get(0).eventType()).isEqualTo("SKIPPED");
    assertThat(events.get(0).detail())
        .containsEntry("reason", TriggerService.REASON_PIPELINE_NO_STEPS);
    assertThat(executionCount()).isZero();
  }
}
