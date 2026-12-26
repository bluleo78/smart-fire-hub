package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.SmartLifecycle;
import org.springframework.stereotype.Component;

/**
 * 표 데이터 자동 그래프 반영 워커(WD-1833) — 줄(lane)마다 전용 스레드 하나가 활성 테넌트를 돌며 한 건씩 끝까지 처리한다. 처리한 것이 있으면 바로 다시 돌고,
 * 없으면 폴링 간격만큼 쉰다.
 *
 * <p>ANY 줄은 크기를 가리지 않고, SMALL 줄은 작은 표만 집는다 — 큰 표가 ANY 줄을 붙잡아도 작은 표는 계속 반영된다. 타입 편집 워커({@code
 * GraphSyncJobWorker})와 스레드가 따로다. {@code @Transactional} 을 붙이지 않는다(HTTP 를 트랜잭션 밖에서 부른다).
 *
 * <p>SMALL 줄은 삭제한 표 데이터셋의 그래프 정리({@link DeletedDatasetGraphCleaner}, WD-2041)도 테넌트마다 한 건씩 맡는다 — 큰
 * 표를 도는 ANY 줄에 정리가 밀리지 않게.
 */
@Component
public class TableGraphSyncWorker implements SmartLifecycle {

  private static final Logger log = LoggerFactory.getLogger(TableGraphSyncWorker.class);

  /** 종료 때 줄 스레드를 기다리는 시간. */
  private static final long STOP_WAIT_MS = 10_000;

  public enum Lane {
    ANY,
    SMALL
  }

  private final TableGraphSyncRepository repository;
  private final TableGraphSyncProcessor processor;
  private final DeletedDatasetGraphCleaner cleaner;
  private final TenantScopedRunner tenantRunner;
  private final boolean enabled;
  private final long pollIntervalMs;
  private final long largeRowThreshold;
  private final Duration lease;

  private final List<Thread> threads = new ArrayList<>();
  private volatile boolean running;

  public TableGraphSyncWorker(
      TableGraphSyncRepository repository,
      TableGraphSyncProcessor processor,
      DeletedDatasetGraphCleaner cleaner,
      TenantScopedRunner tenantRunner,
      @Value("${firehub.table-graph-sync.enabled:true}") boolean enabled,
      @Value("${firehub.table-graph-sync.poll-interval-ms:10000}") long pollIntervalMs,
      @Value("${firehub.table-graph-sync.large-row-threshold:10000}") long largeRowThreshold,
      @Value("${firehub.table-graph-sync.lease-seconds:180}") long leaseSeconds) {
    this.repository = repository;
    this.processor = processor;
    this.cleaner = cleaner;
    this.tenantRunner = tenantRunner;
    this.enabled = enabled;
    this.pollIntervalMs = pollIntervalMs;
    this.largeRowThreshold = largeRowThreshold;
    this.lease = Duration.ofSeconds(leaseSeconds);
  }

  @Override
  public synchronized void start() {
    if (!enabled || running) return;
    running = true;
    processor.setStopping(false);
    for (Lane lane : Lane.values()) {
      String threadName = "table-graph-sync-" + lane.name().toLowerCase(Locale.ROOT);
      Thread thread = new Thread(() -> loop(lane), threadName);
      thread.setDaemon(true);
      threads.add(thread);
      thread.start();
    }
  }

  /** 도는 작업을 내려놓게 하고 스레드를 깨워 끝낸다. DB 풀이 닫히기 전에 불린다(SmartLifecycle). */
  @Override
  public synchronized void stop() {
    if (!running) return;
    running = false;
    processor.setStopping(true);
    threads.forEach(Thread::interrupt);
    for (Thread thread : threads) {
      try {
        thread.join(STOP_WAIT_MS);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        break;
      }
    }
    threads.clear();
  }

  @Override
  public boolean isRunning() {
    return running;
  }

  private void loop(Lane lane) {
    while (running) {
      boolean worked = false;
      try {
        worked = runLaneOnce(lane);
      } catch (Throwable e) {
        // 줄 스레드는 어떤 오류에도 살아남는다(테넌트 목록 조회 실패 등).
        log.error("표 그래프 반영 {} 줄 순회 실패", lane, e);
      }
      if (!worked && running) {
        try {
          Thread.sleep(pollIntervalMs);
        } catch (InterruptedException e) {
          // 종료 신호 — running 이 false 라 빠져나간다. 그 밖의 인터럽트는 삼키고 계속 돈다.
        }
      }
    }
  }

  /**
   * 활성 테넌트를 한 바퀴 돈다 — 테넌트마다 끊긴 임대를 회수하고 때가 된 한 건을 집어 처리한다. SMALL 줄은 이어서 그래프 정리 한 건을 처리한다.
   *
   * @return 하나라도 처리했으면 true
   */
  boolean runLaneOnce(Lane lane) {
    AtomicBoolean worked = new AtomicBoolean();
    Long maxRowCount = lane == Lane.SMALL ? largeRowThreshold : null;
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          // 종료 중에는 남은 테넌트의 일감을 새로 집지 않는다.
          if (processor.isStopping()) return;
          Instant now = Instant.now();
          repository.reclaimStale(now.minus(lease), now);
          repository
              .claimDue(now, maxRowCount)
              .ifPresent(
                  job -> {
                    worked.set(true);
                    processor.process(job, tenantId, lane);
                  });
          // 반영하는 동안 종료가 시작됐으면 정리를 새로 집지 않는다.
          if (lane == Lane.SMALL && !processor.isStopping() && cleaner.cleanOne(tenantId)) {
            worked.set(true);
          }
        });
    return worked.get();
  }
}
