package com.smartfirehub.ontology.sync.service;

import static com.smartfirehub.jooq.Tables.GRAPH_SYNC_JOB;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Instant;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;

/**
 * 적체 지표 {@code graph_sync_job_stuck}(WD-1670) — 실제 테넌트에 시도 11 인 행이 있으면 게이지가 1 이상이다.
 *
 * <p><b>왜 실제 테넌트인가.</b> 지표는 RLS 때문에 테넌트마다 {@code runScoped} 안에서 세어야 한다. 컨텍스트 없이 세면 PG 가 0 행을 보여
 * 게이지가 늘 0 이다 — 그 배선 결함은 기본 테넌트 컨텍스트가 깔린 테스트에서는 가려지므로, 스크래치 테넌트의 행으로 단언한다.
 */
@TestPropertySource(
    properties = {
      "firehub.graph-sync.scheduler.initial-delay-ms=3600000",
      "firehub.graph-sync.worker.listen-enabled=false"
    })
class GraphSyncJobMetricsTest extends IntegrationTestBase {

  @Autowired private GraphSyncJobMetrics metrics;
  @Autowired private GraphSyncJobRepository repository;
  @Autowired private MeterRegistry registry;
  @Autowired private DSLContext dsl;

  private long tenantId;
  private long ontologyId;

  @BeforeEach
  void createScratchTenant() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "gs-metrics");
    TenantContext.set(tenantId);
    ontologyId =
        inTenantFixture(
            tenantId,
            () ->
                (Long)
                    dsl.fetchValue(
                        "insert into ontology (domain, status) values (?, 'active') returning id",
                        "gsm-" + TenantRlsTestSupport.nextTenantId()));
  }

  @AfterEach
  void cleanup() {
    inTenantFixture(
        tenantId,
        () -> {
          TenantRlsTestSupport.deleteOntologyGraphCascade(dsl, tenantId);
        });
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
  }

  /**
   * 테넌트 컨텍스트가 <b>없는</b> 스레드에서 갱신한다 — 운영의 스케줄러 스레드와 같은 조건이다. 컨텍스트를 남겨 두면 {@code refresh()} 가 테넌트별
   * {@code runScoped} 를 빼먹어도 행이 보여 이 테스트가 통과해 버린다(RLS 배선 결함을 못 잡는다). 그래서 지우고 부르고, 끝나면 이 테스트의 나머지가
   * 쓰도록 되돌린다.
   */
  private void refreshWithoutTenantContext() {
    TenantContext.clear();
    try {
      metrics.refresh();
    } finally {
      TenantContext.set(tenantId);
    }
  }

  private double gauge() {
    return registry.get("graph_sync_job_stuck").gauge().value();
  }

  @Test
  @DisplayName("시도_11인_행이_실제_테넌트에_있으면_게이지_1_이상_반영되면_원래대로")
  void 시도_11인_행이_실제_테넌트에_있으면_게이지_1_이상() {
    // 공유 DB 의 다른 테넌트에 남은 행이 있을 수 있어 기준값을 먼저 잰다.
    refreshWithoutTenantContext();
    double baseline = gauge();

    repository.enqueue(ontologyId, 5L, 7L);
    inTenantFixture(
        tenantId,
        () ->
            dsl.update(GRAPH_SYNC_JOB)
                .set(GRAPH_SYNC_JOB.ATTEMPT_COUNT, 11)
                .set(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT, java.time.OffsetDateTime.now().plusMinutes(10))
                .where(GRAPH_SYNC_JOB.TENANT_ID.eq(tenantId))
                .execute());

    refreshWithoutTenantContext();
    assertThat(gauge()).isGreaterThanOrEqualTo(1.0).isEqualTo(baseline + 1);

    // 반영(DONE) — 집어 성공으로 끝내면 PENDING 이 아니라 지표에서 빠진다. 다음 시도가 미래라 시각을 앞세워 집는다.
    var claimed = repository.claimDue(Instant.now().plusSeconds(3600), 10, "metrics-test");
    assertThat(claimed).hasSize(1);
    repository.complete(claimed.get(0).id(), "metrics-test");

    refreshWithoutTenantContext();
    assertThat(gauge()).isEqualTo(baseline);
  }
}
