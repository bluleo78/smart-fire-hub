package com.smartfirehub.analytics.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import org.junit.jupiter.api.Test;

/**
 * {@link PermitWaitRejudger#afterPermit} 의 저장소별 갈림(WD-1513) — 외부 저장소(Tibero·MySQL)는 허가 대기가 없어 앞 판정을
 * 그대로 돌려주고, PG 만 자격을 새로 읽어 다시 판정한다.
 */
class PermitWaitRejudgerTest {

  private final ClearanceResolver resolver = mock(ClearanceResolver.class);
  private final GuardedSqlExecutor executor = mock(GuardedSqlExecutor.class);
  private final PermitWaitRejudger.Judged prior =
      new PermitWaitRejudger.Judged(
          mock(Clearance.class), mock(GuardedSqlExecutor.AnalyticsJudgment.class));

  private PermitWaitRejudger rejudger(PipelineDataSchema schema) {
    return new PermitWaitRejudger(schema, resolver, executor);
  }

  /** MySQL 은 isTibero() 가 false 라도 외부 저장소라 재판정하지 않고 앞 판정을 돌려준다. */
  @Test
  void mysql_returnsPriorWithoutRejudging() {
    PipelineDataSchema mysql = mock(PipelineDataSchema.class);
    when(mysql.isExternalStore()).thenReturn(true);

    assertThat(rejudger(mysql).afterPermit(7L, "SELECT 1", prior)).isSameAs(prior);

    verify(resolver, never()).resolve(7L);
    verify(executor, never()).judgeAnalytics(any(), anyString());
  }

  @Test
  void tibero_returnsPriorWithoutRejudging() {
    PipelineDataSchema tibero = mock(PipelineDataSchema.class);
    when(tibero.isTibero()).thenReturn(true);
    when(tibero.isExternalStore()).thenReturn(true);

    assertThat(rejudger(tibero).afterPermit(7L, "SELECT 1", prior)).isSameAs(prior);

    verify(executor, never()).judgeAnalytics(any(), anyString());
  }

  /** PG 는 허가를 기다린 뒤 자격을 DB 에서 새로 읽어 다시 판정한다. */
  @Test
  void pg_rejudgesWithFreshClearance() {
    PipelineDataSchema pg = mock(PipelineDataSchema.class);
    Clearance fresh = mock(Clearance.class);
    GuardedSqlExecutor.AnalyticsJudgment rejudged =
        mock(GuardedSqlExecutor.AnalyticsJudgment.class);
    when(resolver.resolve(7L)).thenReturn(fresh);
    when(executor.judgeAnalytics(fresh, "SELECT 1")).thenReturn(rejudged);

    PermitWaitRejudger.Judged out = rejudger(pg).afterPermit(7L, "SELECT 1", prior);

    assertThat(out.clearance()).isSameAs(fresh);
    assertThat(out.judgment()).isSameAs(rejudged);
  }
}
