package com.smartfirehub.support;

import static com.smartfirehub.jooq.Tables.PIPELINE;
import static com.smartfirehub.jooq.Tables.PIPELINE_EXECUTION;

import com.smartfirehub.pipeline.service.PipelineService;
import java.util.Collection;
import java.util.List;
import org.jooq.DSLContext;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 파이프라인을 실제로 실행한 시험의 정리 도우미(WD-1185 리뷰 후속).
 *
 * <p>왜: {@link PipelineTestSteps#oneStep()} 의 SQL 스텝이 실행되면 러너가 출력용 TEMP 데이터셋(created_by = 실행 주체)과
 * 물리 테이블을 만든다. 파이프라인 행만 지우면 TEMP 가 남아 사용자 삭제가 {@code dataset_created_by_fkey} 로 막히고, 고정 시간만 기다리면
 * 부하에서 늦게 끝난 실행이 정리 뒤에 TEMP 를 만들어 같은 실패가 난다. 그래서 진행 중 실행이 없어질 때까지 기다린 뒤 {@link
 * PipelineService#deletePipelineUnchecked} 로 TEMP 메타·물리 테이블까지 함께 지운다.
 */
public final class PipelineTestCleanup {

  /** 진행 중으로 보는 실행 상태 — 끝나지 않은 실행은 아직 TEMP 를 만들거나 채울 수 있다. */
  private static final List<String> ACTIVE_STATUSES = List.of("PENDING", "RUNNING", "CANCELLING");

  /** 비동기 연쇄(완료 → 리스너 → 다음 실행 생성) 틈을 넘기려고 「진행 중 없음」을 연달아 확인하는 간격. */
  private static final long QUIET_CHECK_MS = 300;

  private PipelineTestCleanup() {}

  /**
   * 주어진 파이프라인들의 진행 중 실행이 없어질 때까지(최대 {@code timeoutMs}) 기다린 뒤, 아직 남은 파이프라인을 TEMP 까지 지운다. 시험 본문이 이미
   * 지운 파이프라인은 건너뛴다.
   */
  public static void awaitIdleAndDelete(
      DSLContext dsl,
      TransactionTemplate tx,
      long tenantId,
      PipelineService pipelineService,
      Collection<Long> pipelineIds,
      long timeoutMs)
      throws InterruptedException {
    if (pipelineIds.isEmpty()) {
      return;
    }
    awaitNoActiveExecution(dsl, tx, tenantId, pipelineIds, timeoutMs);
    deleteWithTemp(dsl, tx, tenantId, pipelineService, pipelineIds);
  }

  /**
   * 기다리지 않고 아직 남은 파이프라인을 TEMP 까지 지운다. 러너를 목으로 대체해 실행이 진행되지 않는 시험용이다 — 그런 시험의 PENDING·RUNNING 행은 끝나지
   * 않으므로 {@link #awaitIdleAndDelete} 로 기다리면 시간 상한을 다 채운다(WD-1185 리뷰 후속 2).
   */
  public static void deleteWithTemp(
      DSLContext dsl,
      TransactionTemplate tx,
      long tenantId,
      PipelineService pipelineService,
      Collection<Long> pipelineIds) {
    if (pipelineIds.isEmpty()) {
      return;
    }
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        tenantId,
        () ->
            dsl.select(PIPELINE.ID)
                .from(PIPELINE)
                .where(PIPELINE.ID.in(pipelineIds))
                .fetch(PIPELINE.ID)
                .forEach(pipelineService::deletePipelineUnchecked));
  }

  /**
   * 시험이 러너 없이 직접 심은 실행 행 가운데 아직 진행 중 상태인 것을 FAILED 로 닫는다. 심은 행은 아무도 끝내지 않아 {@link
   * #awaitIdleAndDelete} 가 그 행을 기다리며 시간 상한을 다 채우기 때문이다 — 정리 전에 불러 실제 러너가 띄운 실행만 기다리게 한다(WD-1185 리뷰
   * 후속 2).
   */
  public static void finishPlantedExecutions(
      DSLContext dsl, TransactionTemplate tx, long tenantId, Collection<Long> executionIds) {
    if (executionIds.isEmpty()) {
      return;
    }
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        tenantId,
        () ->
            dsl.update(PIPELINE_EXECUTION)
                .set(PIPELINE_EXECUTION.STATUS, "FAILED")
                .where(PIPELINE_EXECUTION.ID.in(executionIds))
                .and(PIPELINE_EXECUTION.STATUS.in(ACTIVE_STATUSES))
                .execute());
  }

  /** 진행 중 실행이 두 번 연달아(간격 {@link #QUIET_CHECK_MS}) 0건이 될 때까지 기다린다. 시간이 다 되면 그냥 돌아간다. */
  private static void awaitNoActiveExecution(
      DSLContext dsl,
      TransactionTemplate tx,
      long tenantId,
      Collection<Long> pipelineIds,
      long timeoutMs)
      throws InterruptedException {
    long deadline = System.currentTimeMillis() + timeoutMs;
    int quietReads = 0;
    while (System.currentTimeMillis() < deadline) {
      int active =
          TenantRlsTestSupport.runInTenantTransaction(
              tx,
              tenantId,
              () ->
                  dsl.fetchCount(
                      PIPELINE_EXECUTION,
                      PIPELINE_EXECUTION
                          .PIPELINE_ID
                          .in(pipelineIds)
                          .and(PIPELINE_EXECUTION.STATUS.in(ACTIVE_STATUSES))));
      quietReads = active == 0 ? quietReads + 1 : 0;
      if (quietReads >= 2) {
        return;
      }
      Thread.sleep(QUIET_CHECK_MS);
    }
  }
}
