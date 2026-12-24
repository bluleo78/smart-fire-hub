package com.smartfirehub.pipeline.service;

import com.smartfirehub.global.execution.ExecutionMessages;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester;
import com.smartfirehub.pipeline.event.PipelineCompletedEvent;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository.StaleExecution;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository.StartedStep;
import com.smartfirehub.pipeline.repository.PipelineRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 하트비트가 끊긴(주인 api 가 죽은) 파이프라인 실행을 「중단됨」으로 닫는다(WD-230).
 *
 * <p>닫지 않으면 RUNNING 행이 영구히 남아 고아 스테이징 정리 게이트({@code hasRunningExecution})를 막는다. 닫을 때는 실행을 FAILED 로,
 * 단계를 마감하고, 완료 이벤트를 {@code interrupted=true} 로 한 번 낸다 — 체인 트리거는 발화하지 않고 알림만 「중단」 문구로 나간다.
 */
@Slf4j
@Component
public class PipelineExecutionSweeper {

  private final PipelineExecutionRepository executionRepository;
  private final PipelineRepository pipelineRepository;
  private final PipelineExecutionRegistry registry;
  private final TenantScopedRunner tenantScopedRunner;
  private final ApplicationEventPublisher eventPublisher;
  private final Duration staleAfter;

  /** 그래프 반영 등록이 계속 실패할 때 마감을 미루는 상한 — 이 프로세스에서 처음 실패한 때부터 잰다. */
  private final Duration registerGrace;

  /** 끊긴 실행이 썼을 수 있는 데이터셋의 그래프 반영 등록(WD-1833). */
  private final TableGraphSyncRequester tableGraphSync;

  private final Clock clock;

  /**
   * 등록에 실패해 마감을 미룬 실행(실행 id 별). 메모리에만 둔다 — 재시작으로 잃으면 유예를 새로 잰다. 실행의 마지막 신호 시각으로 재면 api 가 오래 멈췄다 켜졌을
   * 때 첫 순회의 실패 한 번으로 마감돼 반영이 빠진다.
   */
  private final Map<Long, PendingRegistration> pending = new ConcurrentHashMap<>();

  /** 처음 실패한 시각과, 다음 순회에서 다시 등록하지 않을(이미 등록한) 데이터셋. */
  private record PendingRegistration(long tenantId, Instant firstFailedAt, Set<Long> registered) {}

  @Autowired
  public PipelineExecutionSweeper(
      PipelineExecutionRepository executionRepository,
      PipelineRepository pipelineRepository,
      PipelineExecutionRegistry registry,
      TenantScopedRunner tenantScopedRunner,
      ApplicationEventPublisher eventPublisher,
      @Value("${app.pipeline.stale-after:PT5M}") Duration staleAfter,
      TableGraphSyncRequester tableGraphSync,
      @Value("${app.pipeline.graph-sync-register-grace:PT5M}") Duration registerGrace) {
    this(
        executionRepository,
        pipelineRepository,
        registry,
        tenantScopedRunner,
        eventPublisher,
        staleAfter,
        tableGraphSync,
        registerGrace,
        Clock.systemUTC());
  }

  /** 시험이 시각을 옮길 수 있게 시계를 따로 받는 생성자. */
  PipelineExecutionSweeper(
      PipelineExecutionRepository executionRepository,
      PipelineRepository pipelineRepository,
      PipelineExecutionRegistry registry,
      TenantScopedRunner tenantScopedRunner,
      ApplicationEventPublisher eventPublisher,
      Duration staleAfter,
      TableGraphSyncRequester tableGraphSync,
      Duration registerGrace,
      Clock clock) {
    this.clock = clock;
    this.executionRepository = executionRepository;
    this.pipelineRepository = pipelineRepository;
    this.registry = registry;
    this.tenantScopedRunner = tenantScopedRunner;
    this.eventPublisher = eventPublisher;
    this.staleAfter = staleAfter;
    this.tableGraphSync = tableGraphSync;
    this.registerGrace = registerGrace;
  }

  /**
   * 활성 테넌트마다 오래된 실행을 정리한다. 스케줄 스레드에서 돈다(러너 스레드 아님, 스펙 §5.1). 초기 지연을 간격과 같게 둬 기동 직후 즉시 돌지 않게 한다(재시작
   * 직후 살아 있는 다른 인스턴스의 실행을 하트비트 갱신 전에 건드리지 않는다).
   */
  @Scheduled(
      fixedDelayString = "${app.pipeline.stale-sweep-interval:PT1M}",
      initialDelayString = "${app.pipeline.stale-sweep-interval:PT1M}")
  public void sweep() {
    tenantScopedRunner.forEachActiveTenant(this::sweepTenant);
  }

  /**
   * 한 테넌트의 오래된 실행을 정리하고 정리한 수를 돌려준다. 호출자는 그 테넌트 컨텍스트 안에 있어야 한다(RLS) — 이벤트도 같은 컨텍스트에서 발행해, 비동기 리스너가
   * 제출 시점의 테넌트를 승계한다.
   */
  public int sweepTenant(long tenantId) {
    Instant instant = clock.instant();
    LocalDateTime now = LocalDateTime.ofInstant(instant, ZoneOffset.UTC);
    LocalDateTime threshold = now.minus(staleAfter);
    int closed = 0;
    List<StaleExecution> staleExecutions =
        executionRepository.findStaleExecutions(tenantId, threshold);
    // 더는 끊긴 목록에 없는 실행(다른 곳에서 마감·취소)의 기록은 버린다.
    Set<Long> staleIds =
        staleExecutions.stream().map(StaleExecution::executionId).collect(Collectors.toSet());
    pending
        .entrySet()
        .removeIf(e -> e.getValue().tenantId() == tenantId && !staleIds.contains(e.getKey()));
    for (StaleExecution stale : staleExecutions) {
      // 이 인스턴스가 쥔 실행은 하트비트가 밀렸을 뿐 살아 있다 — 건드리지 않는다.
      if (registry.isRegistered(stale.executionId())) {
        continue;
      }
      // 그래프 반영 등록이 마감 커밋보다 먼저다(WD-1833) — 마감 뒤에 등록하다 실패하면 이 실행은 다시 조회되지 않아 반영이 영영 빠진다. 등록이 실패하면
      // 이번 순회는 마감하지 않고 다음 순회가 둘 다 다시 한다. 등록만 되고 마감이 안 돼도 반영이 한 번 더 도는 것뿐이다.
      // 다만 끝없이 미루지는 않는다: 처음 실패한 때부터 registerGrace 가 지났으면 등록하지 못했어도 마감한다.
      PendingRegistration state = pending.get(stale.executionId());
      if (state == null) {
        state = new PendingRegistration(tenantId, instant, new HashSet<>());
      }
      if (!registerTableGraphSync(tenantId, stale.executionId(), state.registered())) {
        pending.put(stale.executionId(), state);
        if (instant.isBefore(state.firstFailedAt().plus(registerGrace))) {
          log.warn("실행 {} 의 표 그래프 반영 등록 실패 — 마감을 다음 순회로 미룬다", stale.executionId());
          continue;
        }
        log.warn("실행 {} 의 표 그래프 반영을 등록하지 못한 채 마감한다(유예 {} 경과)", stale.executionId(), registerGrace);
      }
      // 실행 FAILED + 단계 닫기를 한 트랜잭션으로 — 조건부 쓰기라 그 사이 마감·취소됐거나 다른 인스턴스 정리기가 먼저 닫았으면 false 이고 아무것도 바꾸지
      // 않으며 이벤트도 내지 않는다. 이벤트 발행은 커밋 뒤(이 호출이 돌아온 뒤)다.
      if (!executionRepository.failInterruptedAndCloseSteps(
          stale.executionId(), now, ExecutionMessages.INTERRUPTED)) {
        continue;
      }
      pending.remove(stale.executionId());
      Long createdBy = pipelineRepository.findCreatedByIdById(stale.pipelineId()).orElse(null);
      TenantContext.runScoped(
          tenantId,
          () ->
              eventPublisher.publishEvent(
                  new PipelineCompletedEvent(
                      stale.pipelineId(), stale.executionId(), "FAILED", createdBy, true)));
      log.warn(
          "하트비트가 끊긴 파이프라인 실행을 중단 처리했습니다: execution={}, pipeline={}, tenant={}",
          stale.executionId(),
          stale.pipelineId(),
          tenantId);
      closed++;
    }
    return closed;
  }

  /**
   * 마감할 실행의 시작한 스텝이 썼을 수 있는 데이터셋을 그래프 반영에 등록한다(WD-1833) — 죽은 러너는 스텝 끝의 등록을 못 했다. SQL 스텝은 DML 이 어느
   * 데이터셋을 썼는지 알 수 없으므로(지워진 스텝은 종류를 모른다) 그때는 이 테넌트의 활성 매핑 데이터셋을 모두 등록한다. 앞 순회에서 등록한 것은 빼고, 이번에 등록한
   * 것은 {@code registered} 에 더한다.
   *
   * @return 모두 등록했으면 true
   */
  private boolean registerTableGraphSync(long tenantId, long executionId, Set<Long> registered) {
    try {
      return TenantContext.runScopedGet(
          tenantId,
          () -> {
            List<StartedStep> steps = executionRepository.findStartedSteps(executionId);
            boolean unknownWrites =
                steps.stream()
                    .anyMatch(s -> s.scriptType() == null || "SQL".equals(s.scriptType()));
            List<Long> datasetIds =
                unknownWrites
                    ? tableGraphSync.activeMappingDatasetIds()
                    : steps.stream().map(StartedStep::outputDatasetId).toList();
            Set<Long> targets = new HashSet<>(datasetIds);
            targets.removeAll(registered);
            List<Long> failed = tableGraphSync.requestEach(targets, null);
            targets.removeAll(failed);
            registered.addAll(targets);
            return failed.isEmpty();
          });
    } catch (RuntimeException e) {
      log.warn("실행 {} 의 표 그래프 반영 대상 조회 실패", executionId, e);
      return false;
    }
  }
}
