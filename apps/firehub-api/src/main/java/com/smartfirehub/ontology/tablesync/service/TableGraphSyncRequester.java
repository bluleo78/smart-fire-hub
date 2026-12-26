package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/** 표 데이터를 바꾸는 곳들이 그래프 반영을 등록하는 창구(WD-1833). 쓰기 본문이 끝난 뒤(커밋 직전)에 부른다 — 긴 쓰기가 작업 행 잠금을 오래 쥐지 않게. */
@Slf4j
@Component
public class TableGraphSyncRequester {

  /** 등록이 실패했을 때 다시 시도하기 전 쉬는 시간 — 개수만큼 더 시도한다. */
  private static final List<Duration> RETRY_DELAYS =
      List.of(Duration.ofMillis(200), Duration.ofSeconds(1));

  /** {@link #requestAllSafely} 가 이 시간을 넘겼으면 더 시도하지 않는다 — 요청 스레드·커넥션을 오래 쥐지 않게. */
  private static final Duration RETRY_BUDGET = Duration.ofSeconds(5);

  private final TableGraphSyncRepository repository;
  private final GraphOntologySourceRepository sourceRepository;
  private final Duration lease;
  private final TransactionTemplate newTransaction;
  private final List<Duration> retryDelays;
  private final Duration retryBudget;

  @Autowired
  public TableGraphSyncRequester(
      TableGraphSyncRepository repository,
      GraphOntologySourceRepository sourceRepository,
      PlatformTransactionManager transactionManager,
      @Value("${firehub.table-graph-sync.lease-seconds:180}") long leaseSeconds) {
    this(
        repository,
        sourceRepository,
        transactionManager,
        Duration.ofSeconds(leaseSeconds),
        RETRY_DELAYS,
        RETRY_BUDGET);
  }

  /** 시험이 간격과 상한을 바꿀 수 있게 따로 받는 생성자. */
  TableGraphSyncRequester(
      TableGraphSyncRepository repository,
      GraphOntologySourceRepository sourceRepository,
      PlatformTransactionManager transactionManager,
      Duration lease,
      List<Duration> retryDelays,
      Duration retryBudget) {
    this.repository = repository;
    this.sourceRepository = sourceRepository;
    this.lease = lease;
    this.newTransaction = new TransactionTemplate(transactionManager);
    this.newTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    this.retryDelays = retryDelays;
    this.retryBudget = retryBudget;
  }

  /** 데이터셋 하나를 등록한다. null 은 무시하고, 활성 매핑이 없으면 저장소가 아무것도 하지 않는다. */
  public void request(Long datasetId) {
    request(datasetId, currentUserId());
  }

  /** {@link #request(Long)} 의 변경자 지정 판 — 요청 스레드가 아닌 곳(가져오기 작업 등)에서 사용자를 아는 호출자용. */
  public void request(Long datasetId, Long changedBy) {
    if (datasetId == null) return;
    repository.request(datasetId, changedBy, Instant.now());
  }

  /**
   * 등록하고 대기 시간 없이 바로 돌게 한다 — 사용자가 매핑을 활성화한 때처럼, 실패로 물러나 있던 작업도 곧바로 다시 돌아야 하는 곳용. 대기 중이면 시도 횟수·오류를
   * 지우고 즉시 대상이 되고, 도는 중이면 세대만 올라 끝난 뒤 다시 돈다. 호출자의 트랜잭션 안에서 부른다.
   */
  public void requestNow(Long datasetId, Long changedBy) {
    request(datasetId, changedBy);
    repository.retry(datasetId, Instant.now());
  }

  /**
   * 삭제할 표 데이터셋의 그래프 정리를 맡긴다(WD-2041). 삭제 트랜잭션 안에서 데이터셋 행을 지우기 전에 부른다 — 작업 행이 아직 있어야 도는 중인지 알 수
   * 있다(CASCADE 로 함께 사라진다). 반영이 도는 중이면 임대 시간 뒤로 잡는다: 그 실행이 삭제 뒤에도 잠시 그래프에 쓸 수 있어, 바로 지우면 늦게 쓴 것이
   * 남는다. 출처 행이 없으면 아무것도 하지 않는다.
   *
   * @return 정리를 잡은 시각({@link #retrySharedCleanups} 에 넘긴다) — 정리할 것이 없으면 비어 있다
   */
  public Optional<Instant> requestCleanupOnDelete(long datasetId) {
    Instant now = Instant.now();
    boolean running = repository.lockAndCheckRunning(datasetId);
    Instant dueAt = running ? now.plus(lease) : now;
    return sourceRepository.requestCleanup(datasetId, dueAt) > 0
        ? Optional.of(dueAt)
        : Optional.empty();
  }

  /**
   * 방금 지운 데이터셋들과 같은 온톨로지에서 물러나 있는 다른 정리를, 방금 지운 것의 정리 바로 뒤에 다시 하게 한다(WD-2041) — 함께 쓰던 표가 모두 지워졌는데도
   * 먼저 지운 표의 재시도(최대 1시간 뒤)까지 열람이 막히지 않게. 삭제 트랜잭션 끝에서 지운 것을 모두 모아 한 번만 부른다: 데이터셋마다 부르면 일괄 삭제끼리 남의 행을
   * 서로 거꾸로 잠글 수 있다.
   *
   * @param requested 지운 데이터셋 id → {@link #requestCleanupOnDelete} 가 잡은 시각
   */
  public void retrySharedCleanups(Map<Long, Instant> requested) {
    if (requested.isEmpty()) return;
    // 같은 시각이면 데이터셋 번호 순으로 집혀 먼저 지운 쪽이 앞설 수 있어 조금 뒤로 잡는다.
    Instant dueAt = Collections.max(requested.values()).plusMillis(1);
    sourceRepository.rescheduleCleanupsSharedWith(ordered(requested.keySet()), dueAt);
  }

  /** 여러 데이터셋을 등록한다 — 서로 거꾸로 잠그지 않게 중복을 없애고 id 오름차순. */
  public void requestAll(Collection<Long> ids, Long changedBy) {
    ordered(ids).forEach(id -> request(id, changedBy));
  }

  /**
   * {@link #requestAll} 의 로그만 남기는 판 — 이미 끝난 일(파이프라인 스텝, 다른 연결에서 커밋한 DML)의 결과를 등록 실패가 바꾸지 않아야 하는 곳용.
   * 한 바퀴 돈 뒤 실패한 것만 간격을 두고 다시 돈다(최대 3바퀴, 시작한 지 5초를 넘기면 그만). 인터럽트되면 플래그를 되살리고 그만둔다.
   */
  public void requestAllSafely(Collection<Long> ids, Long changedBy) {
    long started = System.nanoTime();
    List<Long> failed = requestEach(ids, changedBy);
    for (Duration delay : retryDelays) {
      if (failed.isEmpty() || System.nanoTime() - started > retryBudget.toNanos()) break;
      try {
        Thread.sleep(delay.toMillis());
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        break;
      }
      failed = requestEach(failed, changedBy);
    }
    if (!failed.isEmpty()) {
      log.warn("표 그래프 반영을 등록하지 못했다: datasetIds={}", failed);
    }
  }

  /**
   * 데이터셋마다 새 트랜잭션에서 한 번씩 등록한다(id 오름차순, 중복 제거). 한 건의 실패가 나머지를 막지 않고, 새 트랜잭션이라 호출자의 트랜잭션이 읽기 전용이거나
   * 실패로 끝나는 중이어도 된다.
   *
   * @return 등록하지 못한 id
   */
  public List<Long> requestEach(Collection<Long> ids, Long changedBy) {
    List<Long> failed = new ArrayList<>();
    for (Long datasetId : ordered(ids)) {
      try {
        newTransaction.executeWithoutResult(
            status -> repository.request(datasetId, changedBy, Instant.now()));
      } catch (RuntimeException e) {
        log.warn("데이터셋 {} 표 그래프 반영 등록 실패", datasetId, e);
        failed.add(datasetId);
      }
    }
    return failed;
  }

  /** 현재 테넌트의 활성 매핑 데이터셋 id(오름차순). */
  public List<Long> activeMappingDatasetIds() {
    return repository.findActiveMappingDatasetIds();
  }

  private static List<Long> ordered(Collection<Long> ids) {
    if (ids == null) return List.of();
    return ids.stream().filter(Objects::nonNull).distinct().sorted().toList();
  }

  /** 기록용 변경자. 권한 판단에는 쓰지 않는다. 배경 작업처럼 로그인 사용자가 없으면 null. */
  private static Long currentUserId() {
    Authentication auth = SecurityContextHolder.getContext().getAuthentication();
    return auth != null && auth.getPrincipal() instanceof Long userId ? userId : null;
  }
}
