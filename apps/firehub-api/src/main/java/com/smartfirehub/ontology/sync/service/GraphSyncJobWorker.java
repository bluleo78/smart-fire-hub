package com.smartfirehub.ontology.sync.service;

import com.smartfirehub.global.platformdb.mybatis.TiberoTextLimits;
import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.graphreview.service.GraphMutationClient;
import com.smartfirehub.ontology.sync.GraphSyncJob;
import com.smartfirehub.ontology.sync.GraphSyncKind;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 그래프 반영 작업 워커(WD-1670) — 커밋된 {@code graph_sync_job} 을 집어 ai-agent 의 sync 끝점으로 Neo4j 노드를 DB 상태에
 * 맞춘다.
 *
 * <p><b>진입점.</b> 30초 폴링({@link #pollOnce})과 {@code GraphSyncJobListenerLoop} 의 깨우기({@link
 * #onNotify})가 같은 순회({@link #runOneBatch(Supplier, boolean)})로 모인다. 깨우기는 타입 편집 직후 반영을 앞당기는 용도이고 폴링이
 * 폴백이다.
 *
 * <p><b>트랜잭션 경계 — 이 클래스의 메서드는 {@code @Transactional} 이 아니다.</b> 집기(선택 + {@code RUNNING} 표시)는 저장소 호출
 * 한 번(= 한 트랜잭션)으로 커밋하고, ai-agent HTTP 호출은 그 밖에서 하며, 완료·실패 갱신은 또 다른 저장소 호출이다. 원격 호출(최대 30초) 동안 행
 * 잠금·DB 커넥션을 쥐지 않기 위해서다. 이 클래스에 {@code @Transactional} 을 붙이지 말 것.
 *
 * <p><b>RLS.</b> 배경 스레드에는 테넌트 컨텍스트가 없다. {@code TenantScopedRunner.forEachActiveTenant} 가 테넌트마다
 * {@code TenantContext.runScoped} 를 열고, 그 안에서만 lease 회수·집기·완료·실패를 한다 — 컨텍스트 없이 부르면 PG 가 조용히 0 행을
 * 돌려준다.
 *
 * <p><b>단일 비행.</b> 한 JVM 에서는 {@link ReentrantLock#tryLock()} 으로 순회가 하나만 돈다(폴링과 깨우기가 겹칠 수 있다). 락을 못
 * 얻은 쪽은 기다리지 않고 돌아간다 — 진행 중인 순회가 일감을 처리하고, 못 본 일감은 다음 폴링이 잡는다. 여러 JVM 은 {@code SKIP LOCKED} 와 세대
 * 비교가 지킨다.
 */
@Component
public class GraphSyncJobWorker {

  private static final Logger log = LoggerFactory.getLogger(GraphSyncJobWorker.class);

  /** 시도가 이 횟수를 넘으면(= 11번째 실패부터) ERROR 로그를 남긴다 — 지표 {@code graph_sync_job_stuck} 의 임계와 같다. */
  static final int ALERT_ATTEMPTS = 10;

  /**
   * {@code last_error} 에 적는 오류 문자열 최대 글자 수 — 저장소가 Tibero 길이 한도로 한 번 더 자르지만, 로그·PG 열을 부풀리지 않으려 먼저
   * 자른다.
   */
  private static final int MAX_ERROR_LENGTH = 1000;

  private final GraphSyncJobRepository jobRepository;
  private final GraphMutationClient graphClient;
  private final TenantScopedRunner tenantRunner;
  private final boolean enabled;
  private final int batchSize;
  private final Duration lease;

  /** 이 인스턴스의 식별자 — {@code claimed_by} 에 적어 완료·실패 갱신이 내가 집은 행에만 적용되게 한다. */
  private final String instanceId = "graph-sync-" + UUID.randomUUID().toString().substring(0, 8);

  /** 한 JVM 에서 순회를 하나로 묶는 락(폴링·깨우기 경합 방지). */
  private final ReentrantLock batchLock = new ReentrantLock();

  public GraphSyncJobWorker(
      GraphSyncJobRepository jobRepository,
      GraphMutationClient graphClient,
      TenantScopedRunner tenantRunner,
      @Value("${firehub.graph-sync.worker.enabled:true}") boolean enabled,
      @Value("${firehub.graph-sync.worker.batch-size:10}") int batchSize,
      @Value("${firehub.graph-sync.worker.lease-minutes:10}") int leaseMinutes) {
    this.jobRepository = jobRepository;
    this.graphClient = graphClient;
    this.tenantRunner = tenantRunner;
    this.enabled = enabled;
    this.batchSize = batchSize;
    this.lease = Duration.ofMinutes(leaseMinutes);
  }

  /**
   * 폴링 폴백(기본 30초). 첫 실행 지연은 설정으로 늦출 수 있다 — 통합 테스트가 스프링 컨텍스트를 캐시해 스위트 도중에도 새 컨텍스트가 뜨는데, 그 기동 폴링이 다른
   * 테스트가 만든 행을 집어 가면 무관한 실패가 난다(테스트 프로파일이 지연을 길게 둔다).
   */
  @Scheduled(
      initialDelayString = "${firehub.graph-sync.scheduler.initial-delay-ms:0}",
      fixedDelayString = "${firehub.graph-sync.worker.poll-interval-ms:30000}")
  public void pollOnce() {
    if (!enabled) return;
    runOneBatch(Instant::now, true);
  }

  /**
   * 리스너 루프가 깨우기 신호를 받으면 부른다. lease 회수는 하지 않는다 — 좀비 회수는 느린 일이라 폴링 주기마다 한 번이면 충분하고, 편집마다 오는 깨우기가 테넌트
   * 수만큼 회수 쿼리를 되풀이할 이유가 없다.
   */
  public void onNotify() {
    if (!enabled) return;
    runOneBatch(Instant::now, false);
  }

  /** 한 순회를 lease 회수까지 포함해 돈다(폴링과 같은 경로). */
  void runOneBatch(Supplier<Instant> clock) {
    runOneBatch(clock, true);
  }

  /**
   * 활성 테넌트를 순회하며 테넌트마다 (폴링이면) lease 회수 → 작업을 <b>한 건씩</b> 집어 반영하기를 최대 {@code batchSize} 번 한다.
   *
   * <p>시각을 공급자로 받는 이유: 집기·lease 회수는 순회 시작 시각을, 실패의 다음 시도 시각은 <b>실패한 그 시점</b>을 기준으로 해야 한다(HTTP 호출이
   * 최대 30초라 시작 시각 기준이면 첫 물러남 30초가 사실상 사라진다). 운영은 {@code Instant::now}, 테스트는 고정 시각을 넘겨 다음 시도 시각 앞뒤를
   * 시계 조작 없이 가른다.
   *
   * <p>한 테넌트의 실패는 러너가 삼키고 다음 테넌트로 간다. 락을 못 얻으면(이미 순회 중) 아무것도 하지 않는다.
   *
   * @param reclaimZombies true 면 테넌트마다 순회 앞에서 lease 가 지난 RUNNING 을 회수한다(폴링 경로)
   */
  void runOneBatch(Supplier<Instant> clock, boolean reclaimZombies) {
    if (!batchLock.tryLock()) {
      return;
    }
    try {
      tenantRunner.forEachActiveTenant(tenantId -> processTenant(tenantId, clock, reclaimZombies));
    } finally {
      batchLock.unlock();
    }
  }

  /**
   * 한 테넌트의 일감을 처리한다. 러너가 이미 이 테넌트의 {@code runScoped} 를 열어 둔 안에서 불린다 — 아래 저장소 호출은 모두 그 컨텍스트에 의존한다.
   *
   * <p><b>한 건씩 집는다.</b> 한 번에 여럿을 집으면 앞 작업이 느릴 때(호출 최대 30초) 뒤 작업이 RUNNING 으로 줄 서서 lease 가 흐른다. 한 건
   * 집고 → 반영하고 → 기록한 뒤 다음을 집으면 RUNNING 은 실제로 일하는 동안만 유지된다. 집는 기준 시각은 순회 시작 시각으로 고정한다 — 실행 중 다시 편집돼
   * 「지금」으로 되돌아간 행이나 방금 물러남이 예약된 행을 같은 순회에서 또 집지 않는다(다음 순회 몫).
   */
  private void processTenant(long tenantId, Supplier<Instant> clock, boolean reclaimZombies) {
    Instant batchStart = clock.get();
    if (reclaimZombies) {
      // lease 가 지난 RUNNING(워커가 죽은 흔적)을 먼저 대기로 돌려, 같은 순회에서 다시 집을 수 있게 한다.
      int reclaimed = jobRepository.reclaimZombies(batchStart.minus(lease));
      if (reclaimed > 0) {
        log.warn("테넌트 {} 그래프 반영 작업 {}건의 lease 가 지나 대기로 되돌렸다", tenantId, reclaimed);
      }
    }

    for (int i = 0; i < batchSize; i++) {
      var claimed = jobRepository.claimDue(batchStart, 1, instanceId);
      if (claimed.isEmpty()) {
        return;
      }
      GraphSyncJob job = claimed.get(0);
      try {
        processJob(tenantId, job, clock);
      } catch (Throwable e) {
        // 상태 기록까지 실패한 경우 — 이 행은 RUNNING 으로 남아 lease 후 회수된다. 한 행의 문제가 나머지를 막지 않게 삼킨다.
        // Exception 이 아니라 Throwable 인 이유: Error 가 새면 이 테넌트의 남은 작업이 lease 회수까지 RUNNING 에 갇힌다.
        log.error(
            "그래프 반영 작업 {} (종류 {} 온톨로지 {} 대상 {}) 처리 중 기록 실패 — 건너뛰고 계속한다",
            job.id(),
            job.kind(),
            job.ontologyId(),
            job.targetId(),
            e);
      }
    }
  }

  /**
   * 작업 하나를 반영한다. ai-agent 호출은 트랜잭션 밖이고, 결과 기록(complete/fail)은 각각 별도 저장소 호출이다.
   *
   * <p>실패 사유는 {@link #trySync} 가 문자열로 돌려주고(성공이면 null), 이 메서드가 기록한다 — 호출 예외와 기록 예외가 섞여 「호출은 성공했는데 기록
   * 실패를 호출 실패로 다시 기록」하는 일이 없게 나눈다.
   */
  private void processJob(long tenantId, GraphSyncJob job, Supplier<Instant> clock) {
    String error = trySync(tenantId, job);
    if (error == null) {
      jobRepository.complete(job.id(), instanceId);
      return;
    }
    int newAttempt = job.attemptCount() + 1;
    String truncated = TiberoTextLimits.truncate(error, MAX_ERROR_LENGTH);
    jobRepository.fail(
        job.id(),
        instanceId,
        newAttempt,
        clock.get().plus(GraphSyncBackoff.delayFor(newAttempt)),
        truncated);
    if (newAttempt > ALERT_ATTEMPTS) {
      log.error(
          "그래프 반영 작업이 계속 실패합니다 — 종류 {} 온톨로지 {} 대상 {} 시도 {} 마지막 오류 {}",
          job.kind(),
          job.ontologyId(),
          job.targetId(),
          newAttempt,
          truncated);
    }
  }

  /**
   * ai-agent 에 sync 를 요청한다(작업 종류에 따라 엔티티 타입 노드 동기화 또는 관계 간선 정리). 404 를 포함해 2xx 가 아닌 응답은 모두 예외로 오며
   * 재시도 대상이다 — 온톨로지가 사라졌다면 이 작업 행도 FK CASCADE 로 같이 사라져 실패 기록이 아무 행도 바꾸지 않고, 행이 남아 있는 404 는 요청 사용자에게
   * 안 보이는 것이라 재시도·지표 알림으로 드러난다.
   *
   * @return 성공이면 null, 실패면 사유 문자열
   */
  private String trySync(long tenantId, GraphSyncJob job) {
    // 워커에는 SecurityContext 가 없어 호출 신원을 작업 행의 요청 사용자에서 만든다. 없으면 호출해도 원격이 400 으로 거부하므로 부르지 않고 실패로
    // 남긴다.
    if (job.requestedByUserId() == null) {
      return "요청 사용자가 기록되지 않아 ai-agent 를 호출할 수 없다";
    }
    try {
      if (job.kind() == GraphSyncKind.RELATION) {
        // 관계 작업은 편집 시점의 옛 이름·끝점 타입 id 가 있어야 ai-agent 가 옛 간선을 찾는다 — 없으면 호출하지 않고 실패로 남긴다.
        if (job.oldName() == null || job.subjectTypeId() == null || job.objectTypeId() == null) {
          return "관계 작업에 옛 이름·끝점 타입 id 가 기록되지 않아 ai-agent 를 호출할 수 없다";
        }
        graphClient.reconcileRelation(
            job.ontologyId(),
            job.targetId(),
            job.oldName(),
            job.subjectTypeId(),
            job.objectTypeId(),
            job.requestedByUserId(),
            tenantId);
      } else {
        graphClient.syncEntityTypeNodes(
            job.ontologyId(), job.targetId(), job.requestedByUserId(), tenantId);
      }
      return null;
    } catch (Exception e) {
      // 연결 오류·시간 초과·4xx·5xx·409 등 — 모두 재시도 대상이다.
      return e.getClass().getSimpleName() + ": " + e.getMessage();
    }
  }
}
