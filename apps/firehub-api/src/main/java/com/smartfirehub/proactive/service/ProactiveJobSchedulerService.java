package com.smartfirehub.proactive.service;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.global.util.DstAwareCron;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.exception.ProactiveJobAlreadyRunningException;
import com.smartfirehub.proactive.repository.ProactiveJobRepository;
import com.smartfirehub.proactive.util.ProactiveCron;
import com.smartfirehub.tenant.repository.TenantRepository;
import jakarta.annotation.PostConstruct;
import java.time.Clock;
import java.time.ZoneId;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Lazy;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
@Slf4j
public class ProactiveJobSchedulerService {

  private final TaskScheduler taskScheduler;
  private final ProactiveJobRepository proactiveJobRepository;
  private final ProactiveJobService proactiveJobService;
  private final TenantScopedRunner tenantScopedRunner;
  // 발화 시점 워크스페이스(테넌트) 상태 확인 — 정지된 워크스페이스의 예약 작업은 아예 시작하지 않는다(WD-174)
  private final TenantRepository tenantRepository;
  private final ConcurrentHashMap<Long, ScheduledFuture<?>> scheduledTasks =
      new ConcurrentHashMap<>();
  // 「다음 실행」 계산 기준 시계. 서머타임 전환일 계산을 테스트에서 고정 시각으로 검증할 수 있게 바꿔 끼울 수 있다(WD-391).
  private Clock clock = Clock.systemUTC();

  public ProactiveJobSchedulerService(
      ProactiveJobRepository proactiveJobRepository,
      TenantScopedRunner tenantScopedRunner,
      @Lazy ProactiveJobService proactiveJobService,
      TenantRepository tenantRepository) {
    this.proactiveJobRepository = proactiveJobRepository;
    this.tenantScopedRunner = tenantScopedRunner;
    this.tenantRepository = tenantRepository;
    this.proactiveJobService = proactiveJobService;

    ThreadPoolTaskScheduler scheduler = new ThreadPoolTaskScheduler();
    scheduler.setPoolSize(4);
    scheduler.setThreadNamePrefix("proactive-");
    scheduler.initialize();
    this.taskScheduler = scheduler;
  }

  /**
   * 기동 시 활성 프로액티브 잡의 크론을 전부 재등록한다.
   *
   * <p><b>왜 테넌트를 순회하는가</b>: {@code @PostConstruct} 에는 원 HTTP 요청이 없어 승계할 테넌트가 없다. V104 로 {@code
   * proactive_job} 에 RLS 가 걸리면 컨텍스트 없는 조회는 <b>0행</b>이 되고, 그 결과 크론이 하나도 등록되지 않은 채 부팅이 <b>성공</b>한다 —
   * 예외도 에러 로그도 없이 프로액티브 기능 전체가 조용히 죽는다. 선례: {@code TriggerSchedulerService.reloadAllSchedules}.
   *
   * <p>{@link TenantScopedRunner} 는 ThreadLocal 만 세우고 트랜잭션은 열지 않는다. 여기서 쓰는 {@link
   * ProactiveJobRepository} 는 클래스 레벨 {@code @Transactional} 이라 호출마다 트랜잭션이 열려 GUC 가 주입된다 — 조회({@code
   * findAllEnabled})뿐 아니라 {@code registerSchedule} 안의 <b>쓰기</b> ({@code updateNextExecuteAt})도 같은
   * 이유로 이 순회 안에 있어야 한다.
   */
  @PostConstruct
  public void reloadAllSchedules() {
    tenantScopedRunner.forEachActiveTenant(tenantId -> registerTenantSchedules(tenantId));
  }

  /**
   * 현재 테넌트의 활성 스마트 작업 크론을 전부 (재)등록한다. 기동 순회와 워크스페이스 정지 해제(WD-174)가 같은 본문을 쓴다.
   *
   * <p>정지 해제에서 필요한 이유: 기동 재등록은 ACTIVE 테넌트만 돌므로, 정지 중 api 가 재기동되면 그 워크스페이스의 작업은 등록되지 않은 채 남는다 — 해제해도
   * 다음 재기동까지 예약 실행이 돌지 않았다. 이미 등록된 작업을 다시 불러도 {@link #doRegister} 의 {@code compute()} 가 옛 스케줄을 취소하고
   * 바꿔 끼우므로 중복 등록되지 않는다(멱등).
   *
   * <p><b>호출 규약</b>: 테넌트 컨텍스트가 {@code tenantId} 로 서 있고, 다른 트랜잭션에 묶이지 않은 스레드에서 불러야 한다 — 리포지토리 호출마다
   * 자기 트랜잭션이 열려 그 테넌트 GUC 가 주입된다(기동 순회, 정지 해제의 새 스레드 모두 그렇다).
   *
   * @return 조회된 활성 작업 수
   */
  public int registerTenantSchedules(long tenantId) {
    List<ProactiveJobResponse> jobs = proactiveJobRepository.findAllEnabled(tenantId);
    log.info("Reloading {} enabled proactive jobs (tenant={})", jobs.size(), tenantId);

    for (ProactiveJobResponse job : jobs) {
      try {
        if (!ProactiveJobService.isScheduledTrigger(job.triggerType())) {
          // 이상 탐지 전용 작업은 cron 이 있어도 정기 실행이 아니다(WD-993) — 재기동 재등록에서도 빼뜨린다.
          // 배포 전에 예약돼 DB 에 남은 next_execute_at 도 함께 비운다 — 비우지 않으면 목록·상세가 지난 시각을
          // 「다음 실행」으로 보여주고, 이상 탐지 실행의 recordAttempt 는 cron 으로 다시 채워 자가 치유도 없다.
          unregisterSchedule(job.id());
        } else if (job.cronExpression() != null && !job.cronExpression().isBlank()) {
          registerSchedule(job.id(), job.cronExpression(), job.timezone());
        }
      } catch (Exception e) {
        log.error(
            "Failed to register proactive job schedule {} (tenant={}): {}",
            job.id(),
            tenantId,
            e.getMessage());
      }
    }
    return jobs.size();
  }

  /** 이 작업의 크론이 현재 이 인스턴스에 걸려 있는지(WD-174 정지 해제 재등록 확인용). */
  public boolean isScheduled(Long jobId) {
    return scheduledTasks.containsKey(jobId);
  }

  /**
   * 크론 스케줄을 등록하고 다음 실행 예정 시각을 DB 에 반영한다.
   *
   * <p><b>등록 시점의 테넌트를 캡처한다</b>: 이 스케줄러 풀({@code ThreadPoolTaskScheduler})에는 {@code TaskDecorator} 가
   * 없고, 발화는 몇 시간 뒤 다른 풀 스레드에서 일어난다. 캡처하지 않으면 발화 스레드에 테넌트가 없어 RLS 가 걸린 테이블이 전부 0행이 된다. 호출 경로는 모두
   * 컨텍스트가 있다 — 기동 재등록은 테넌트 순회 안이고, 생성·수정·토글은 HTTP 요청 스코프다.
   *
   * <p>{@code require()} 를 {@code compute()} 람다 <b>밖</b>에서 부르는 이유는 선례 ({@code
   * TriggerSchedulerService.registerSchedule})와 같다: 맵의 bin lock 을 잡은 채 던지면 이미 {@code cancel} 된 기존
   * 스케줄이 대체 없이 사라진다.
   */
  public void registerSchedule(Long jobId, String cronExpression, String timezone) {
    final long tenantId = TenantContext.require();
    boolean registered = doRegister(jobId, tenantId, cronExpression, timezone);

    // 다음 실행 예정 시각을 DB에 반영한다 (#348).
    // 등록/해제 경로(생성·수정·활성화 토글·부팅 시 reloadAllSchedules)가 모두 이 메서드를 지나므로
    // 여기 한 곳만 채우면 "한 번도 실행되지 않은 잡"까지 포함해 전 행이 값을 갖는다.
    // compute() 람다 밖에서 쓴다 — ConcurrentHashMap 의 bin lock 을 잡은 채 DB I/O 를 하지 않기 위함.
    proactiveJobRepository.updateNextExecuteAt(
        jobId,
        registered
            ? ProactiveCron.nextExecuteAtUtc(cronExpression, timezone, clock.instant())
            : null);
  }

  /** 테스트 전용 — 「다음 실행」 계산 기준 시계를 바꾼다(WD-391). 실제 발화 시점은 스케줄러 풀의 시계를 따른다. */
  void setClockForTest(Clock clock) {
    this.clock = clock;
  }

  /**
   * 실제 스케줄 등록. 등록에 성공하면 true.
   *
   * <p>DB 갱신과 분리한 이유는 {@link ConcurrentHashMap#compute} 람다 안에서 I/O 를 피하기 위함이다.
   */
  private boolean doRegister(Long jobId, long tenantId, String cronExpression, String timezone) {
    return scheduledTasks.compute(
            jobId,
            (id, existing) -> {
              if (existing != null) {
                existing.cancel(false);
              }
              String tz = timezone != null && !timezone.isBlank() ? timezone : "Asia/Seoul";
              // 1분보다 잦은 주기는 걸지 않는다(WD-366) — 저장 검증 전에 매초로 저장된 잡이 재기동·재예약으로 다시 걸리지 않게.
              if (ProactiveCron.describeTooFrequent(cronExpression) != null) {
                log.warn("Skip too-frequent proactive job {} (cron '{}')", jobId, cronExpression);
                return null;
              }
              try {
                // DB에는 5필드(Unix 표준)와 6필드가 섞여 있어(#347) 정규화해 받는다 — 원시 문자열을 넘기면
                // 5필드 레거시 잡이 등록에 실패해 enabled=true 인 채로 영구 미실행 상태가 된다(#354).
                // Spring CronTrigger 대신 서머타임 전환일을 Linux cron 규칙으로 다루는 트리거를 쓴다(WD-391) —
                // 다음 실행 시각 계산(nextExecuteAtUtc)·미리보기 API 와 같은 계산기라 "표시값 = 실제 발화 시각"(#348)이
                // 전환일에도 유지된다.
                var cronTrigger = DstAwareCron.of(cronExpression, ZoneId.of(tz)).toTrigger();
                ScheduledFuture<?> future =
                    taskScheduler.schedule(
                        () -> TenantContext.runScoped(tenantId, () -> runScheduledJob(jobId)),
                        cronTrigger);
                log.info(
                    "Registered proactive job {} with cron '{}' timezone '{}' (tenant={})",
                    jobId,
                    cronExpression,
                    tz,
                    tenantId);
                return future;
              } catch (Exception e) {
                log.error(
                    "Failed to register cron for proactive job {}: {}", jobId, e.getMessage());
                return null;
              }
            })
        != null;
  }

  /**
   * cron 발화 1회의 본문. 잡 소유자의 테넌트 컨텍스트 안에서 실행을 위임한다.
   *
   * <p><b>왜 테넌트 컨텍스트가 필요한가</b>: 스케줄러 스레드에는 원 HTTP 요청이 없어 승계할 테넌트가 없다. V99 로 {@code report_template}
   * 에 RLS 가 걸렸으므로, 컨텍스트 없이 실행하면 양식 조회가 예외도 로그도 없이 0행이 되어 사용자의 sections·style 없는 리포트가 생성된다. 트랜잭션만
   * 붙여도 GUC 값이 비어 있으면 결과는 같다 — 컨텍스트와 트랜잭션 둘 다 있어야 한다.
   *
   * <p><b>왜 {@code TaskDecorator} 가 아닌가</b>: {@code ThreadPoolTaskScheduler} 의 데코레이터는 {@code
   * schedule()} 호출 시점에 Runnable 을 감싸는데, 이 풀은 생성자에서 직접 만들고 데코레이터를 붙이지 않는다. 대신 {@link
   * #registerSchedule} 이 등록 시점 테넌트를 람다에 명시적으로 담는다 — 선례 {@code TriggerSchedulerService} 와 같은 형태이며,
   * 어느 경로로 등록되든(기동 재등록의 테넌트 순회, 소유자의 HTTP 요청) 캡처되는 값이 곧 잡 행의 테넌트가 된다.
   *
   * <p><b>테넌트는 등록 시점에 캡처된다</b>(P2-e): 잡 행이 {@code tenant_id} 를 직접 들고 있고, 등록은 항상 그 테넌트의 컨텍스트 안(기동
   * 재등록의 테넌트 순회, 또는 소유자의 HTTP 요청)에서 일어나므로 {@link #registerSchedule} 이 그 값을 람다에 담아 둔다. 따라서 이 메서드는
   * <b>이미 올바른 테넌트 컨텍스트 안</b>에서 호출된다.
   *
   * <p><b>왜 발화 시점에 소유자 멤버십으로 추론하지 않는가</b>(P2-e 에서 제거된 옛 방식): 소유자가 여러 워크스페이스에 속하면 어느 테넌트의 잡인지 판별할 수
   * 없어 발화를 통째로 건너뛰어야 했다. 이제 잡 행이 소속 테넌트를 들고 있으므로 모호함 자체가 없다 — 옛 방식보다 엄격하게 강한 보장이다.
   *
   * <p><b>순서 주의</b>: {@code proactive_job} 은 V104 로 RLS 대상이 되므로, 컨텍스트 없이 {@code findById} 를 먼저 불러
   * 테넌트를 알아내는 순서는 <b>불가능하다</b>(0행). 컨텍스트가 먼저, 잡 조회가 나중이다.
   */
  public void runScheduledJob(Long jobId) {
    // 워크스페이스 정지 관문(WD-174) — 잡 조회·비동기 실행 제출보다 먼저 본다. 정지 후에도 등록된 크론이 남아 매 주기 그 워크스페이스 AI 자격증명으로
    // AI 를 부르고 메일을 보내던 결함의 수정이다. WD-166 의 주인 자격 확인에 맡기면 매 주기 「작업 주인이 정지됐거나…」라는 틀린 사유의 FAILED
    // 실행 행이 쌓이므로, 그보다 앞에서 실행 행·전달 없이 log.info 한 줄로 끝낸다. 크론은 그대로 둔다 — 해제하면 다음 주기부터 저절로 돈다.
    long tenantId = TenantContext.require("스마트 작업 예약 발화 워크스페이스 상태 확인");
    if (!tenantRepository.isActive(tenantId)) {
      log.info("Scheduled proactive job {} not run: tenant {} is not active", jobId, tenantId);
      return;
    }
    try {
      // system execution — userId를 job owner로 단일 조회
      proactiveJobRepository.findById(jobId).ifPresent(job -> startScheduledRun(jobId, job));
    } catch (Exception e) {
      log.error("Scheduled proactive job {} execution failed", jobId, e);
    }
  }

  /**
   * 예약 실행 한 회차(WD-778). 「다음 실행」 시각을 먼저 다음 회차로 옮긴 뒤 {@link ProactiveJobService#startRun} 으로 시작한다.
   *
   * <p>시각은 결과와 상관없이 옮긴다 — 이번 회차로 저장된 값이 소진됐는데, 건너뜀(이미 실행 중)·제출 거절은 러너를 거치지 않아 실행 뒤 기록이 돌지 않는다. 계산식은
   * {@link #registerSchedule} 과 같다. 이미 돌고 있으면(앞 회차·수동 실행) 그 회차는 건너뛰고 log.info 한 줄로 끝낸다 — 예정된 건너뜀이라
   * 스택을 남기지 않는다. 제출 거절 등 그 밖의 예외는 바깥 catch 가 로그로 남기고, 크론은 그대로라 다음 주기에 다시 돈다.
   */
  private void startScheduledRun(Long jobId, ProactiveJobResponse job) {
    advanceNextExecuteAt(jobId, job);
    try {
      proactiveJobService.startRun(jobId, job.userId(), null);
    } catch (ProactiveJobAlreadyRunningException e) {
      log.info("Scheduled proactive job {} skipped: previous run still in progress", jobId);
    }
  }

  /**
   * 「다음 실행」 시각을 다음 회차로 옮긴다(WD-778). 부가 정보라 실패해도 경고만 남기고 실행은 그대로 시작한다.
   *
   * <p>러너의 {@code recordAttempt} 와 같은 가드 — 활성이고 값이 이미 있는(스케줄러에 등록된) 잡만 옮긴다. 발화와 거의 같은 순간에 비활성화·스케줄
   * 해제({@link #unregisterSchedule} 이 값을 비움)가 끝났다면 방금 읽은 행이 그 상태를 보여 주므로, 오지 않을 다음 실행 시각을 비활성 잡에 다시
   * 써넣지 않는다. 스냅샷 가드로도 못 막는 그 사이(읽은 뒤 끄기)는 저장소의 {@code advanceNextExecuteAt} 가 쓰는 순간의 행(활성·값 있음)으로
   * 닫는다(WD-1320).
   *
   * <p>발화와 같은 순간 일정이 다시 등록돼 다음 실행 시각이 바뀌었을 수 있으므로, 스냅샷의 값을 기대값으로 넘겨 저장소가 그대로일 때만 옮기게 한다(WD-1323).
   */
  private void advanceNextExecuteAt(Long jobId, ProactiveJobResponse job) {
    if (!Boolean.TRUE.equals(job.enabled()) || job.nextExecuteAt() == null) {
      return;
    }
    try {
      proactiveJobRepository.advanceNextExecuteAt(
          jobId,
          ProactiveCron.nextExecuteAtUtc(job.cronExpression(), job.timezone(), clock.instant()),
          job.nextExecuteAt());
    } catch (Exception e) {
      log.warn("Proactive job {} 다음 실행 시각 갱신 실패: {}", jobId, e.getMessage(), e);
    }
  }

  public void unregisterSchedule(Long jobId) {
    cancelScheduledTask(jobId);
    // 스케줄이 없어졌으므로 "다음 실행" 표시도 비운다 (#348).
    // 비활성화/삭제 후에도 과거 계산값이 남아 있으면 곧 실행될 것처럼 보인다.
    proactiveJobRepository.updateNextExecuteAt(jobId, null);
  }

  /**
   * 지운 작업의 예약 실행을 <b>커밋 뒤</b> 해제한다(WD-584) — 트리거 삭제(TriggerService.deleteTriggerAs)와 같은 방식.
   *
   * <p>삭제 트랜잭션 안에서 해제하면, 뒤의 감사 기록 등이 실패해 롤백될 때 행은 「켜짐」으로 돌아오는데 예약만 풀려 서버 재시작 전까지 돌지 않는다. 커밋 뒤라면 행이
   * 정말 사라진 뒤에만 해제된다. 행이 없으니 {@code next_execute_at} 을 비우는 UPDATE 는 하지 않는다(메모리 예약만 취소). 커밋 전에 예약이 한
   * 번 발화해도 실행 경로가 작업을 다시 조회하므로 지워진 뒤면 아무것도 하지 않는다.
   */
  public void unregisterScheduleAfterCommit(Long jobId) {
    if (!TransactionSynchronizationManager.isSynchronizationActive()) {
      cancelScheduledTask(jobId);
      return;
    }
    TransactionSynchronizationManager.registerSynchronization(
        new TransactionSynchronization() {
          @Override
          public void afterCommit() {
            cancelScheduledTask(jobId);
          }
        });
  }

  /** 메모리에 걸린 예약 실행만 취소한다(DB 는 건드리지 않는다). */
  private void cancelScheduledTask(Long jobId) {
    scheduledTasks.computeIfPresent(
        jobId,
        (id, future) -> {
          future.cancel(false);
          log.info("Unregistered proactive job schedule {}", jobId);
          return null;
        });
  }

  public void rescheduleJob(ProactiveJobResponse job) {
    unregisterSchedule(job.id());
    // 이상 탐지 전용은 cron 이 있어도 정기 실행이 아니다(WD-993) — 해제는 그대로 두어 예약이 없으면 무해하다.
    if (Boolean.TRUE.equals(job.enabled())
        && ProactiveJobService.isScheduledJob(job.triggerType(), job.cronExpression())) {
      registerSchedule(job.id(), job.cronExpression(), job.timezone());
    }
  }
}
