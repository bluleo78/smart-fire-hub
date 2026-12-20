package com.smartfirehub.ontology.sync.service;

import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 그래프 반영 작업 적체 지표 {@code graph_sync_job_stuck}(WD-1670) — {@code PENDING} 이면서 시도 10 을 넘은 작업의 수(활성
 * 테넌트 합).
 *
 * <p><b>왜 주기 갱신인가.</b> 게이지 콜백은 메트릭 스크레이프 스레드에서 도는데 거기에는 테넌트 컨텍스트가 없고, RLS 가 걸린 테이블은 컨텍스트 없이는 0 행으로
 * 보인다 — 콜백에서 직접 세면 게이지가 영원히 0 이다. 그래서 우리 스레드에서 테넌트마다 {@code runScoped} 를 열어 세고(러너가 연다) 결과를 {@link
 * AtomicLong} 에 넣어 둔다.
 *
 * <p><b>조회 실패는 0 이 아니다.</b> 한 테넌트의 조회가 실패하면 그 테넌트의 직전 값을 이월한다 — 0 으로 두면 적체가 있는데 「없음」으로 보이는 거짓
 * 음성이다(알림 메트릭과 같은 판단). 실패는 로그로 남긴다.
 */
@Component
public class GraphSyncJobMetrics {

  private static final Logger log = LoggerFactory.getLogger(GraphSyncJobMetrics.class);

  /** 적체 임계 — 이 시도 횟수를 넘은 대기 작업을 센다. 워커의 ERROR 로그 임계와 같다. */
  private static final int STUCK_ATTEMPT_THRESHOLD = GraphSyncJobWorker.ALERT_ATTEMPTS;

  private final GraphSyncJobRepository jobRepository;
  private final TenantScopedRunner tenantRunner;

  /** 게이지가 바라보는 값 — Micrometer 는 약참조로 쥐므로 필드로 강하게 들고 있어야 수집되지 않는다. */
  private final AtomicLong stuck = new AtomicLong();

  /** 테넌트별 직전 값 — 조회 실패 시 이월에 쓴다. */
  private final Map<Long, Long> lastByTenant = new ConcurrentHashMap<>();

  public GraphSyncJobMetrics(
      MeterRegistry registry,
      GraphSyncJobRepository jobRepository,
      TenantScopedRunner tenantRunner) {
    this.jobRepository = jobRepository;
    this.tenantRunner = tenantRunner;
    registry.gauge("graph_sync_job_stuck", stuck);
  }

  /**
   * 활성 테넌트마다 적체 수를 세어 합을 게이지에 반영한다. 합은 순회가 끝난 뒤 한 번에 대입한다 — 순회 도중 스크레이프가 들어와도 부분 합을 보지 않는다. 운영에서는
   * 스케줄러가, 테스트에서는 직접 부른다.
   */
  @Scheduled(
      initialDelayString = "${firehub.graph-sync.scheduler.initial-delay-ms:0}",
      fixedDelayString = "${firehub.graph-sync.metrics.refresh-interval-ms:30000}")
  void refresh() {
    AtomicLong sum = new AtomicLong();
    // 러너가 테넌트마다 TenantContext.runScoped 를 열고 콜백을 부른다. 콜백 안에서 직접 잡아 실패 테넌트를 이월한다.
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          long count;
          try {
            count = jobRepository.countStuck(STUCK_ATTEMPT_THRESHOLD);
            lastByTenant.put(tenantId, count);
          } catch (Exception e) {
            count = lastByTenant.getOrDefault(tenantId, 0L);
            log.warn("테넌트 {} 그래프 반영 적체 집계 실패 — 직전 값 {} 을 이월하고 나머지 테넌트는 계속 센다", tenantId, count, e);
          }
          sum.addAndGet(count);
        });
    stuck.set(sum.get());
  }
}
