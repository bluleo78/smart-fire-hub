package com.smartfirehub.proactive.service;

import com.smartfirehub.global.json.JsonConversions;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.service.NotificationDispatcher;
import com.smartfirehub.proactive.dto.AnomalyEvent;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.exception.ProactiveJobException;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.proactive.repository.ProactiveJobRepository;
import com.smartfirehub.proactive.repository.ReportTemplateRepository;
import com.smartfirehub.proactive.service.delivery.ActiveRecipientResolver;
import com.smartfirehub.proactive.service.delivery.DeliveryAudience;
import com.smartfirehub.proactive.service.delivery.DeliveryChannel;
import com.smartfirehub.proactive.service.delivery.EmailDeliveryChannel;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccess;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccessResolver;
import com.smartfirehub.proactive.util.ProactiveConfigParser;
import com.smartfirehub.proactive.util.ProactiveCron;
import com.smartfirehub.proactive.util.ProactiveTime;
import com.smartfirehub.settings.model.AiCredential;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.tenant.repository.TenantRepository;
import com.smartfirehub.user.dto.UserResponse;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * ProactiveJobService의 비동기 Job 실행을 담당하는 별도 Spring Bean.
 *
 * <p>같은 클래스 내 자기호출(self-invocation)로는 Spring AOP 프록시를 우회하여 {@code @Async}가 적용되지 않는 문제를 방지하기 위해 별도
 * 빈으로 분리한다 (이슈 #192). ProactiveJobService가 이 빈을 주입받아 호출함으로써 프록시를 통한 정상적인 비동기 실행이 보장된다.
 *
 * <p>참고: DataExportAsyncRunner(이슈 #167), PipelineAsyncRunner(이슈 #189)와 동일한 패턴.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class ProactiveJobAsyncRunner {

  private final ProactiveJobRepository proactiveJobRepository;
  private final ProactiveJobExecutionRepository executionRepository;
  private final ReportTemplateRepository reportTemplateRepository;
  private final ProactiveContextCollector contextCollector;
  private final ProactiveAiClient aiClient;
  private final AiCredentialService aiCredentialService;
  // 테넌트 ai.model 을 읽는다 — 채팅·분류와 같이 모든 유형에 싣는다(WD-766).
  private final SettingsService settingsService;
  private final ObjectMapper objectMapper;
  private final List<DeliveryChannel> deliveryChannels;
  private final NotificationDispatcher notificationDispatcher;
  // 실행 직전 작업 주인 자격(계정 활성·ACTIVE 멤버·proactive:write) 재확인(WD-166)
  private final ProactiveOwnerEligibility ownerEligibility;
  // 실행 직전 워크스페이스(테넌트) 상태 재확인 — 「지금 실행」이 정지 워크스페이스에서 돌지 않게(WD-174)
  private final TenantRepository tenantRepository;
  // 실행 동안 읽은 데이터셋의 최고 등급을 실행(리포트)에 남긴다(WD-198)
  private final ProactiveReportLevelRecorder levelRecorder;
  // 이상 탐지 실행이면 이상을 일으킨 지표 SQL 의 등급을 리포트 등급에 넣는다(WD-198)
  private final MetricSqlAccessChecker metricSqlAccessChecker;
  private final ProactiveExecutionRegistry executionRegistry;
  // 발송 직전 작업 소유자의 현재 보안 등급으로 이 리포트를 열 수 있는지 판정한다(WD-1423)
  private final ReportDeliveryAccessResolver reportDeliveryAccessResolver;
  // 아웃박스 경로에서 외부 메일 주소가 등록 수신자 주소와 같은지 가리려고 수신자 메일 주소를 찾고(WD-1459),
  // 직접 경로(Email/ChatDeliveryChannel)와 같은 판정기로 받을 수 없는 사용자를 거른다(WD-1469)
  private final ActiveRecipientResolver recipientResolver;

  /** 워크스페이스(테넌트)가 정지돼 실행하지 않은 사유(WD-174). 실행 이력의 오류 메시지로 남는다. */
  public static final String REASON_TENANT_SUSPENDED = "워크스페이스가 정지되어 실행하지 않았습니다";

  /**
   * 받는 사람 조회(받을 수 있는 사용자 판정·등록 수신자 주소 거르기 — 한 번의 활성 사용자 조회)가 실패해 아웃박스에 넣지 않은 사유(WD-1504). 실행 이력의 오류
   * 메시지로 남는다. DB 일시 오류 같은 일시 장애라 다시 실행을 권한다. 이 실패에서는 결과를 저장하지 않으므로 「리포트가 남아 있다」는 뜻으로 읽히지 않게 쓴다.
   */
  public static final String REASON_RECIPIENTS_UNRESOLVED =
      "받는 사람을 확인하지 못해 리포트를 보내지 않았습니다. 잠시 뒤 다시 실행해 주세요";

  /**
   * 받는 사람 조회 밖의 이유로 아웃박스 요청을 만들지 못한 사유(WD-1504) — 결과·설정 모양 때문일 수 있어 다시 실행해도 같을 수 있으므로 재시도를 권하지 않는다.
   * 내부 원인은 로그에만 남긴다(개인정보 없음).
   */
  public static final String REASON_DELIVERY_NOT_PREPARED =
      "리포트 발송을 준비하지 못해 보내지 않았습니다. 계속되면 관리자에게 알려 주세요";

  // notification.outbox.enabled=true면 Dispatcher 경로, false면 기존 DeliveryChannel 직접 호출
  @Value("${notification.outbox.enabled:false}")
  private boolean notificationOutboxEnabled;

  // 동시 실행 방지 맵 — ProactiveJobService와 공유 (주입된 참조를 통해 접근)
  // ProactiveJobService가 setRunningJobs()로 참조를 주입한다
  private ConcurrentHashMap<Long, AtomicBoolean> runningJobs;

  /**
   * 동시 실행 방지 맵 참조를 설정한다.
   *
   * <p>ProactiveJobService 생성 시 자신의 runningJobs 맵을 이 빈에 주입하여, 슬롯 해제가 정확히 동일한 맵에 반영되도록 한다.
   *
   * @param runningJobs ProactiveJobService의 runningJobs 맵
   */
  public void setRunningJobs(ConcurrentHashMap<Long, AtomicBoolean> runningJobs) {
    this.runningJobs = runningJobs;
  }

  /**
   * 스마트 작업을 비동기로 실행한다.
   *
   * <p>전용 풀({@link com.smartfirehub.global.config.AsyncConfig#proactiveExecutor})에서 돌아 이벤트 리스너·HTTP
   * 요청 스레드를 블록하지 않는다. AI 호출, 컨텍스트 수집, 결과 저장, 알림 발송을 순차 수행한다.
   *
   * <p>진입점은 이것 하나다(WD-778) — 예전에는 이상 없는 실행용 2인자 판이 따로 있어 {@link ProactiveJobService#startRun} 이
   * {@code anomaly == null} 로 갈라 불렀지만, 두 판 모두 같은 {@code runJob} 에 닿을 뿐이라 가르는 의미가 없었다.
   *
   * @param jobId 실행할 Proactive Job ID
   * @param userId 실행 요청 사용자 ID(예약·이상 감지는 작업 주인)
   * @param anomaly 이상 탐지로 시작된 실행이면 그 이벤트 — 리포트 컨텍스트에 함께 싣는다(WD-171). 지금 실행·예약 실행은 {@code null}
   */
  @Async("proactiveExecutor")
  public void executeJob(Long jobId, Long userId, AnomalyEvent anomaly) {
    runJob(jobId, userId, anomaly);
  }

  /** 요청 수신자들의 requestedChannels 이름을 중복 없이(삽입 순서 유지) {@code into} 에 더한다. */
  private static void addRequestedChannels(
      List<String> into, com.smartfirehub.notification.NotificationRequest request) {
    for (com.smartfirehub.notification.Recipient recipient : request.recipients()) {
      for (com.smartfirehub.notification.ChannelType channelType : recipient.requestedChannels()) {
        if (!into.contains(channelType.name())) {
          into.add(channelType.name());
        }
      }
    }
  }

  /**
   * 발송 실패 사유 문구에 넣을 예외 설명 — 메시지가 없는 예외(NPE 등)는 원인이 통째로 사라지지 않게 예외 클래스 이름으로 대신한다.
   */
  private static String describeFailure(Exception e) {
    String message = e.getMessage();
    return (message == null || message.isBlank()) ? e.getClass().getSimpleName() : message;
  }

  private void runJob(Long jobId, Long userId, AnomalyEvent anomaly) {
    // 슬롯 획득(중복 실행 방지)은 ProactiveJobService.startRun() 이 제출 전에 동기로 한다(WD-778) —
    // @Async 특성상 이 메서드 내부에서 throw한 예외는 호출자에게 전파되지 않기 때문이다.
    AtomicBoolean running =
        runningJobs != null
            ? runningJobs.computeIfAbsent(jobId, k -> new AtomicBoolean(false))
            : new AtomicBoolean(false);

    // finally 에서 등록 해제·실행 시도 기록에 쓰려고 try 밖에 둔다 — 생성 전·잡을 읽기 전에 실패하면 null 로 남는다.
    Long executionId = null;
    ProactiveJobResponse job = null;
    // 바깥 try 의 finally 하나가 모든 경로(생성·등록 실패 포함)의 슬롯 해제·등록 해제를 맡는다(리뷰 M-10). 생성·등록은 안쪽 catch 밖에 둔다 —
    // 그 실패는 실행 행에 FAILED 를 쓰지 않고 원래 예외 그대로 올라간다. 생성만 되고 등록이 안 된 행은 하트비트가 없어 정리기가 stale-after 뒤
    // FAILED 로 닫는다.
    try {
      executionId = executionRepository.create(jobId);
      // 행 생성 직후 등록한다. 오래 막히는 AI 호출 동안 별도 스케줄러가 이 ID의 하트비트를 유지한다.
      executionRegistry.register(executionId, TenantContext.require("프로액티브 실행 등록"));
      try {
        if (lostRace(
            executionRepository.updateStatus(executionId, "RUNNING", ProactiveTime.nowUtc(), null),
            "시작",
            executionId)) {
          return;
        }
        job =
            proactiveJobRepository
                .findById(jobId, userId)
                .orElseThrow(() -> new ProactiveJobException("Job을 찾을 수 없습니다: " + jobId));

        // 작업 주인 자격 재확인(WD-166) — 컨텍스트 수집·AI 호출·전달보다 먼저 본다. 예약·이상 탐지·지금 실행이 모두 이 지점을 지난다.
        // 주인이 정지·제거됐거나 스마트 작업 권한을 잃었으면 리포트를 만들지도 보내지도 않고 실행 이력에 사유만 남긴다. 예외를 던지지 않고
        // log.info 한 줄로 끝내는 이유: 매분 예약 작업이면 실행마다 스택이 쌓여 로그가 폭주하고, 이것은 결함이 아니라 예정된 건너뜀이다.
        // 작업 enabled·스케줄은 그대로 둔다 — 주인을 복구하면 다음 실행부터 저절로 다시 돈다. finally 의 recordAttempt 는 그대로 돈다.
        // 워크스페이스 정지 확인(WD-174) — 주인 자격(WD-166)보다 먼저 본다. 주인 자격 판정은 테넌트가 ACTIVE 인지도 함께 봐서, 여기서 거르지
        // 않으면 정지 워크스페이스의 실행이 「작업 주인이 정지됐거나…」라는 틀린 사유로 남는다. 예약·이상 탐지 경로는 이보다 앞(발화 시점)에서 실행 행
        // 없이 조용히 건너뛰므로, 여기까지 오는 것은 정지 직후 아직 유효한 토큰으로 누른 「지금 실행」과 경합뿐이다 — 사람이 누른 실행이므로 사유를
        // 실행 이력에 한 번 남긴다. finally 가 실행 슬롯을 풀므로 정지를 해제한 뒤 「이미 실행 중」으로 막히지 않는다.
        long tenantId = TenantContext.require("스마트 작업 실행 워크스페이스 상태 확인");
        if (!tenantRepository.isActive(tenantId)) {
          log.info("Proactive job {} skipped: tenant {} is not active", jobId, tenantId);
          lostRace(
              executionRepository.updateError(executionId, REASON_TENANT_SUSPENDED),
              "상태 갱신",
              executionId);
          return;
        }

        var ineligible = ownerEligibility.findIneligibilityReason(job.userId());
        if (ineligible.isPresent()) {
          log.info(
              "Proactive job {} skipped: owner {} ineligible ({})",
              jobId,
              job.userId(),
              ineligible.get());
          lostRace(
              executionRepository.updateError(executionId, ineligible.get()), "상태 갱신", executionId);
          return;
        }

        // 컨텍스트 수집
        // 컨텍스트는 작업 소유자 자격으로 거른다(보안 등급 — 볼 수 없는 데이터셋 이름이 리포트에 실리지 않게).
        // 이상 탐지 실행이면 감지된 이상도 싣는다(WD-171)
        // 리포트 등급(WD-198): 컨텍스트에 싣는 api 내부 읽기(이전 리포트 본문·이상 탐지 지표 값)를 이 실행에 묶는다 — 범위 안에서 알린 등급은 그
        // 자리에서 실행 행에 기록된다. 이상 탐지 지표 값은 폴러(실행 밖)가 읽었으므로 지표 SQL 을 작성자 자격으로 다시 판정해 그 등급을 넣는다.
        final ProactiveJobResponse runJob = job;
        String context =
            levelRecorder.runInExecution(
                executionId,
                userId,
                () -> {
                  if (anomaly == null) {
                    return contextCollector.collectContext(runJob.config(), jobId, userId);
                  }
                  metricSqlAccessChecker.noteMetricLevel(
                      runJob.config(), anomaly.metricId(), userId);
                  return contextCollector.collectContext(runJob.config(), jobId, userId, anomaly);
                });

        // 템플릿 조회 (templateId가 있으면 sections/style 포함)
        // 작업 소유자가 쓸 수 있는 양식(기본·본인)만 읽는다(WD-163) — 수정 전에 남의 양식이 연결된 작업도 그 양식 내용을 계속 끌어 쓰지 않게,
        // 삭제된 양식과 같이 기본 형식으로 돌아간다.
        Map<String, Object> template = null;
        if (job.templateId() != null) {
          var tmpl = reportTemplateRepository.findVisibleTo(job.templateId(), userId);
          if (tmpl.isPresent()) {
            var t = tmpl.get();
            template = new HashMap<>();
            template.put("sections", t.sections());
            template.put("output_format", "structured");
            if (t.style() != null) {
              template.put("style", t.style());
            }
          }
        }

        // AI 설정 조회.
        // 배경 잡이지만 TenantScopedRunner 가 테넌트 컨텍스트를 세워 두므로 **그 잡 소유 테넌트의**
        // 자격증명으로 해석된다. resolve() 가 던지는 UnknownAgentTypeException 은 여기서 잡지
        // 않는다 — 아래 바깥의 catch(Exception e) 가 FAILED 로 기록하고 실행을 끝낸다. 조용히 빈
        // 자격증명으로 계속 진행하면 6b1c6383 과 같은 모양의 과금 혼입이 재발한다.
        //
        // 예전에는 여기에 유형별 switch 가 있어 평면 문자열을 풀어냈는데, 그 매핑이 채팅·분류와
        // 따로 유지되는 세 번째 사본이었다(이슈 #695). 이제 자격증명을 그대로 클라이언트에 넘기고
        // 필드 조립은 AiCredential.applyTo() 하나가 맡는다.
        //
        // 자격증명 자체가 불완전하면 모델 검사보다 **먼저** 막는다 — 순서가 뒤집히면 providerId/
        // baseUrl 이 비어 있는 테넌트에게 "모델을 다시 선택하세요"라는 엉뚱한 안내가 나간다(리뷰 3b).
        AiCredential credential = aiCredentialService.resolve().requireComplete();

        // 모델은 유형과 무관하게 채팅·분류와 같은 테넌트 ai.model 을 싣는다(WD-766).
        // 테넌트 값 → 코드 기본값으로 해석되므로 비지 않는다(SettingsService.getValue).
        String model = settingsService.getValue("ai.model").orElseThrow();
        // 모델 형식 가드(이슈 #695) — 채팅·분류와 같은 검사·같은 문구(AiCredential.modelProblem).
        credential.requireModelUsable(model);

        // AI 실행
        ProactiveResult result =
            aiClient.execute(
                userId,
                job.prompt(),
                context,
                credential,
                model,
                template,
                job.config(),
                executionId);

        // 발송 전 결과 검증 (이슈 #350) — 내용이 없거나 본문이 에이전트 실패 메시지인 결과를
        // COMPLETED로 기록하면 오류 원문이 그대로 CHAT/EMAIL로 나간다. 검증 실패 시 예외를 던져
        // 아래 catch에서 FAILED로 기록하게 하고, DeliveryChannel 발송은 아예 수행하지 않는다.
        var rejection = ProactiveResultValidator.findRejectionReason(result);
        if (rejection.isPresent()) {
          // 내부 사유(오류 원문 포함 가능)는 로그에만 남기고, 저장·노출 메시지는 번역된 문구를 쓴다.
          log.error(
              "Proactive job {} produced an undeliverable result: {}", jobId, rejection.get());
          throw new ProactiveJobException(ProactiveResultValidator.USER_FACING_FAILURE_MESSAGE);
        }

        // 요청 만들기까지 결과 저장 앞에서 한다(WD-1504) — 실패하면 바깥 catch 가 RUNNING→FAILED 로 기록해 화면에 「보내지 못함」이 보인다.
        // 경합에 지면 enqueue·발송은 없다(판정·조회 비용만 든다).
        // 리포트 열람 등급 판정(WD-1423) — 실행당 한 번. 판정은 예외를 던지지 않고(실패 시 UNKNOWN) 아웃박스·직접 경로가 같은 값을 쓴다.
        ReportDeliveryAccess access =
            reportDeliveryAccessResolver.resolve(executionId, job.userId());
        // 수신자별 판정(WD-1459) — 소유자 판정이 상한이다. 소유자가 못 보면 수신자 조회 없이 모두에게 소유자 판정을 쓰고,
        // 볼 수 있으면 수신자 id 를 모아 한 번에 판정한다(실행 행을 사람 수만큼 읽지 않는다). 직접 경로가 같은 audience 를 쓴다.
        DeliveryAudience audience = buildAudience(job, executionId, access);
        // config.channels 에 든 채널만 쓴다
        List<String> configChannels = ProactiveConfigParser.getChannelTypes(job.config());
        // 아웃박스 경로의 요청(WD-1459 수신자 판정별 묶음). 아웃박스를 끄면 비어 있다.
        List<com.smartfirehub.notification.NotificationRequest> notifRequests =
            notificationOutboxEnabled
                ? buildOutboxRequests(job, executionId, result, audience)
                : List.of();

        // 결과 저장
        Map<String, Object> resultMap =
            JsonConversions.convertValue(objectMapper, result, new TypeReference<>() {});
        // 정리기가 먼저 닫았으면 이 결과를 배달해서는 안 된다. DB의 FAILED 와 실제 알림이 갈라진다.
        if (lostRace(
            executionRepository.updateResult(
                executionId, "COMPLETED", resultMap, ProactiveTime.nowUtc()),
            "완료",
            executionId)) {
          return;
        }

        // DeliveryChannel 호출 (config.channels 에 든 채널만)
        // notification.outbox.enabled=true → 새 Dispatcher 경로 (비동기 Outbox + Worker).
        // false → 기존 직접 호출 경로 유지 (회귀 안전, Stage 1 마이그레이션 중).
        List<String> deliveredChannels = new ArrayList<>();
        // 발송 실패 판정용(WD-1508) — 보내려고 시도한 채널(중복 없이 시도 순서)과 첫 예외 메시지.
        // 일부라도 전달되면 기록하지 않고, 시도가 있었는데 전달된 채널이 없을 때만 완료 행에 사유를 남긴다.
        List<String> attemptedChannels = new ArrayList<>();
        String firstDeliveryError = null;
        if (notificationOutboxEnabled) {
          // 시도한 채널 = 모든 요청 수신자의 requestedChannels 합 — 적재가 전부 실패해도 어떤 채널로 보내려 했는지 알려야 한다.
          for (com.smartfirehub.notification.NotificationRequest notifRequest : notifRequests) {
            addRequestedChannels(attemptedChannels, notifRequest);
          }
          // 수신자 판정(WD-1459)별로 payload 를 나눈 요청을 각각 enqueue 한다 — 못 보는 수신자의 outbox 행에는 원문이 저장되지 않는다.
          // 요청마다 따로 try 한다: 뒤 묶음이 실패해도 이미 적재된 앞 묶음의 채널은 deliveredChannels 에 남겨야 기록이 거짓이 되지 않는다.
          // Outbox 경로에서는 즉시 발송 전이라 deliveredChannels를 확정할 수 없다 — 적재에 성공한 요청의 채널만 담는다.
          // 실제 성공 채널 집계는 outbox status aggregation view(Task 13 이후)로 대체.
          for (com.smartfirehub.notification.NotificationRequest notifRequest : notifRequests) {
            try {
              notificationDispatcher.enqueue(notifRequest);
              addRequestedChannels(deliveredChannels, notifRequest);
            } catch (Exception e) {
              if (firstDeliveryError == null) {
                firstDeliveryError = describeFailure(e);
              }
              log.warn(
                  "NotificationDispatcher enqueue failed for job {} (수신자 {}명 묶음 — 이 묶음의 채널은 기록하지 않는다): {}",
                  jobId,
                  notifRequest.recipients().size(),
                  e.getMessage(),
                  e);
            }
          }
        } else {
          for (DeliveryChannel channel : deliveryChannels) {
            // 채널이 없는 작업(키 없음·null·빈 목록)은 읽기(ProactiveConfigParser)에서 CHAT 하나가 되므로 configChannels 가
            // 비지 않는다.
            // 비는 경우는 목록이 아닌 값·type 없는 항목뿐일 때이고, 그때는 아무 데도 보내지 않는 게 맞다(예전 「비면 전부」는 아웃박스 경로와 갈렸다).
            if (configChannels.contains(channel.type())) {
              if (!attemptedChannels.contains(channel.type())) {
                attemptedChannels.add(channel.type());
              }
              try {
                channel.deliver(job, executionId, result, audience);
                deliveredChannels.add(channel.type());
              } catch (Exception e) {
                if (firstDeliveryError == null) {
                  firstDeliveryError = describeFailure(e);
                }
                log.warn(
                    "DeliveryChannel {} failed for job {}: {}",
                    channel.type(),
                    jobId,
                    e.getMessage());
              }
            }
          }
        }

        // 실제 전달된 채널 목록을 DB에 저장
        if (!deliveredChannels.isEmpty()) {
          executionRepository.updateDeliveredChannels(executionId, deliveredChannels);
        }

        // 보낼 것이 있었는데(시도한 채널이 있고, 아웃박스면 요청도 있고) 하나도 적재·발송되지 않았으면 실행은 COMPLETED 로 두되 사유를 남긴다(WD-1508).
        // 아웃박스 경로는 요청이 없으면 attemptedChannels 도 비어 이 조건에 걸리지 않는다.
        if (!attemptedChannels.isEmpty() && deliveredChannels.isEmpty()) {
          recordDeliveryFailure(executionId, attemptedChannels, firstDeliveryError);
        }

        log.info("Proactive job {} executed successfully", jobId);

      } catch (Exception e) {
        log.error("Proactive job {} execution failed", jobId, e);
        if (!executionRepository.updateError(executionId, e.getMessage())) {
          logFailureNotRecorded(executionId, e);
        }
        throw new ProactiveJobException("Job 실행 실패: " + e.getMessage(), e);
      }
    } finally {
      if (job != null) recordAttempt(jobId, job);
      if (executionId != null) executionRegistry.unregister(executionId);
      running.set(false);
    }
  }

  /**
   * 발송이 전부 실패했음을 완료 행의 메모(error_message)로 남긴다(WD-1508). 메모 쓰기가 실패해도 이미 COMPLETED 로 저장된 실행을 FAILED 로 뒤집으면 안
   * 되므로 예외는 경고 로그만 남기고 삼킨다 — 바깥 catch 로 새면 updateError 가 실행을 FAILED 로 바꾼다.
   */
  private void recordDeliveryFailure(
      Long executionId, List<String> attemptedChannels, String firstError) {
    try {
      executionRepository.updateDeliveryFailure(
          executionId, buildDeliveryFailureMessage(attemptedChannels, firstError));
    } catch (Exception e) {
      log.warn(
          "Failed to record delivery failure for execution {}: {}", executionId, e.getMessage());
    }
  }

  /**
   * 발송 실패 사유 문구를 만든다(WD-1508) — {@code 리포트 발송 실패 — 보낼 채널 n개(A, B) 모두 실패: <첫 예외 메시지>}. 첫 예외 메시지가 없거나 비어
   * 있으면 {@code : ...} 부분을 뺀다. 화면에 그대로 보이는 문구라 채널 이름과 첫 사유만 담는다.
   */
  private static String buildDeliveryFailureMessage(
      List<String> attemptedChannels, String firstError) {
    String message =
        "리포트 발송 실패 — 보낼 채널 "
            + attemptedChannels.size()
            + "개("
            + String.join(", ", attemptedChannels)
            + ") 모두 실패";
    if (firstError != null && !firstError.isBlank()) {
      message += ": " + firstError;
    }
    return message;
  }

  /**
   * 아웃박스 요청을 만든다(WD-1459 수신자 판정별 묶음). 결과 저장 앞에서 부른다(WD-1504) — 실패하면 사용자용 사유의 {@link
   * ProactiveJobException} 을 던져 호출부 바깥 catch 가 실행을 FAILED 로 기록한다. 받는 사람 조회 실패는 {@link #activeUsers}
   * 가 사유를 정하고, 그 밖의 실패(설정 파싱·NPE 등)는 다시 해도 같을 수 있어 재시도를 권하지 않는 사유로 던진다. 원인은 예외에 붙이지 않는다 — 개인정보가 섞일
   * 수 있어 클래스명·실행 id·맨 위 스택 위치만 로그에 남긴다(WD-1472).
   */
  private List<com.smartfirehub.notification.NotificationRequest> buildOutboxRequests(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience) {
    try {
      return ProactiveJobNotificationMapper.toRequestsByActiveUsers(
          job,
          executionId,
          result,
          audience,
          // 한 번 조회한 활성 사용자로 두 가지를 함께 한다(WD-1472) — 받을 수 있는 사용자 판정(WD-1469)과
          // 등록 수신자 주소와 같은 외부 주소 거르기(WD-1463)
          ids -> activeUsers(ids, executionId));
    } catch (ProactiveJobException e) {
      // 받는 사람 조회 실패 — activeUsers 가 사유를 정하고 원인을 이미 로그로 남겼다
      throw e;
    } catch (Exception e) {
      // 설정 파싱·NPE 같은 다른 실패 — 개인정보가 없는 맨 위 스택 위치(클래스·메서드·줄)를 함께 남겨 원인을 찾게 한다
      StackTraceElement[] trace = e.getStackTrace();
      log.warn(
          "NotificationDispatcher request build failed for job {}: execution={}, 원인={}, 위치={}",
          job.id(),
          executionId,
          e.getClass().getSimpleName(),
          trace.length > 0 ? trace[0] : "unknown");
      throw new ProactiveJobException(REASON_DELIVERY_NOT_PREPARED);
    }
  }

  /**
   * 아웃박스 경로의 활성 사용자 조회(WD-1469·WD-1472) — 직접 경로와 같은 {@link ActiveRecipientResolver#activeUsers} 결과를
   * 그대로 돌려준다. 매퍼가 이 한 번의 조회로 받을 수 있는 사용자 판정과 외부 주소 거르기를 함께 한다.
   *
   * <p>조회 실패는 fail-closed — 이번 발송을 아웃박스에 넣지 않는다. 주소 거르기도 같은 조회라 실패하면 함께 막힌다(중복 한 통을 허용하며 진행하는 경로는
   * 없다). 실패하면 원인 클래스 이름만 로그에 남기고 「받는 사람을 확인하지 못함」 사유의 {@link ProactiveJobException} 을 원인 없이
   * 던진다(WD-1504) — 호출부가 다른 요청 만들기 실패와 사유를 가르고, 바깥 catch 의 log.error 가 원인 메시지(SQL·주소가 들 수 있다)를 찍지
   * 않게.
   */
  private List<UserResponse> activeUsers(List<Long> userIds, Long executionId) {
    try {
      return recipientResolver.activeUsers(userIds);
    } catch (RuntimeException e) {
      log.warn(
          "받을 수 있는 수신자 판정 실패 — 이번 발송은 아웃박스에 넣지 않는다: execution={}, 원인={}",
          executionId,
          e.getClass().getSimpleName());
      throw new ProactiveJobException(REASON_RECIPIENTS_UNRESOLVED);
    }
  }

  /**
   * 설정된 모든 채널의 수신자 사용자 id 를 한데 모은다(WD-1459).
   *
   * <p>왜: 수신자별 등급 판정을 한 번에 하려면 발송 전에 받을 사람 전체를 알아야 한다. 채널이 쓰는 {@link ProactiveConfigParser} 와 같은
   * 설정에서 모으고, 채널의 수신자가 비어 있으면 채널이 쓰는 기본값(작업 소유자)을 따르는데, 소유자는 {@link DeliveryAudience#forUser} 가 판정
   * 맵을 읽기 전에 소유자 판정을 돌려주므로 맵에 넣지 않는다 — 수신자 목록이 빈 채널은 더 보태는 것이 없다.
   */
  private static Set<Long> collectRecipientUserIds(ProactiveJobResponse job) {
    Set<Long> ids = new LinkedHashSet<>();
    for (ProactiveConfigParser.ChannelConfig channel :
        ProactiveConfigParser.parseChannels(job.config())) {
      ids.addAll(channel.recipientUserIds());
    }
    return ids;
  }

  /** 설정된 모든 채널의 외부 메일 주소를 모은다(WD-1459) — 그 주소가 테넌트 구성원의 것이면 그 구성원 등급도 판정에 넣어야 하기 때문이다. */
  private static List<String> collectExternalAddresses(ProactiveJobResponse job) {
    return ProactiveConfigParser.parseChannels(job.config()).stream()
        .map(ProactiveConfigParser.ChannelConfig::recipientEmails)
        .filter(Objects::nonNull)
        .flatMap(List::stream)
        .toList();
  }

  /**
   * 수신자별 판정 묶음을 만든다(WD-1459). 결과 저장 앞에서 부른다(WD-1504). 예기치 않은 예외(잘못된 채널 설정 등)로 발송 전체가 중단되지 않게, 실패하면
   * 모두에게 UNKNOWN 을 적용(fail-closed — 전원 가림)한 채 발송을 계속한다. 로그에는 개인정보를 남기지 않는다.
   *
   * <p>외부 메일 주소가 테넌트 구성원의 주소와 같으면 그 구성원도 수신자와 함께 한 번에 판정한다 — 수신자로 고르지 않은 낮은 등급 구성원의 주소를 외부 칸에 적어
   * 원문을 받는 길을 막는다.
   *
   * <p>메일 판정은 따로 만든다(WD-1459 리뷰 후속): 메일은 주소로 나가므로 등록 수신자와 소유자의 주소를 함께 쓰는 구성원 판정을 더 엄격한 쪽으로 합쳐
   * {@code emailRecipients}·{@code ownerEmail} 에 담는다. CHAT 처럼 사용자 id 로 가는 채널이 쓰는 {@code recipients}
   * 는 개인 판정 그대로 둔다 — 합친 판정을 쓰면 볼 수 있는 사람의 채팅까지 가려진다. 주소 → 구성원 조회가 실패하면 외부 주소와 메일 판정(등록 수신자·소유자)만
   * UNKNOWN 과 더 엄격한 쪽으로 닫고 개인 판정은 그대로 쓴다.
   */
  private DeliveryAudience buildAudience(
      ProactiveJobResponse job, Long executionId, ReportDeliveryAccess access) {
    if (!access.visible()) {
      return DeliveryAudience.ofOwner(access);
    }
    try {
      Set<Long> recipientIds = collectRecipientUserIds(job);
      // 등록 수신자·소유자의 메일 주소 키 — 같은 주소를 쓰는 다른 구성원 판정과 함께 가리기 위해 주소 조회에 같이 넣는다.
      // 소유자는 메일 수신자가 비었을 때의 기본 주소이자 수신자로 고를 수도 있는 사람이라 함께 찾는다.
      Map<Long, String> addressKeys = new HashMap<>();
      Map<String, List<Long>> sharedUsers = Map.of();
      boolean lookupFailed = false;
      try {
        List<Long> withOwner = new ArrayList<>(recipientIds);
        withOwner.add(job.userId());
        for (UserResponse user : recipientResolver.activeUsers(withOwner)) {
          if (user.email() != null && !user.email().isBlank()) {
            addressKeys.put(user.id(), EmailDeliveryChannel.addressKey(user.email()));
          }
        }
        Set<String> addresses = new LinkedHashSet<>(collectExternalAddresses(job));
        addresses.addAll(addressKeys.values());
        sharedUsers = recipientResolver.membersByEmail(addresses);
      } catch (RuntimeException e) {
        lookupFailed = true;
        log.warn(
            "메일 주소의 구성원 조회 실패 — 외부 주소와 메일 수신자(등록 수신자·소유자)를 UNKNOWN 이상으로 가려 보낸다: execution={}, 원인={}",
            executionId,
            e.getClass().getSimpleName());
      }
      // 복사본에 더한다 — collectRecipientUserIds 의 반환 집합 가변성에 기대지 않는다.
      Set<Long> toJudge = new LinkedHashSet<>(recipientIds);
      sharedUsers.values().forEach(toJudge::addAll);
      // 소유자 주소도 조회하므로 소유자 id 가 공유 구성원으로 섞여 온다 — 소유자 판정은 이미 있고 forUser 가 먼저 돌려주므로 다시 판정하지 않는다.
      toJudge.remove(job.userId());
      Map<Long, ReportDeliveryAccess> verdicts =
          reportDeliveryAccessResolver.resolveRecipients(executionId, toJudge);
      // 개인 판정 묶음 — CHAT 등 사용자 id 채널과 공유 구성원 판정 조회(forUser)에 쓴다.
      DeliveryAudience personal =
          new DeliveryAudience(job.userId(), access, verdicts, sharedUsers, lookupFailed);
      Map<Long, ReportDeliveryAccess> emailVerdicts = new HashMap<>(personal.recipients());
      for (Long id : recipientIds) {
        if (!emailVerdicts.containsKey(id)) continue; // 판정이 없으면 forEmailUser 가 UNKNOWN 으로 닫는다
        emailVerdicts.put(
            id, foldSharedAddress(personal, personal.forUser(id), addressKeys.get(id)));
      }
      ReportDeliveryAccess ownerEmail =
          foldSharedAddress(personal, access, addressKeys.get(job.userId()));
      if (lookupFailed) {
        // 공유 여부를 알 수 없으므로 메일 판정만 닫는다 — 개인 판정(CHAT)은 주소와 무관하다.
        emailVerdicts.replaceAll((id, v) -> v.stricter(ReportDeliveryAccess.UNKNOWN));
        ownerEmail = ownerEmail.stricter(ReportDeliveryAccess.UNKNOWN);
      }
      return new DeliveryAudience(
          job.userId(),
          access,
          personal.recipients(),
          emailVerdicts,
          ownerEmail,
          sharedUsers,
          lookupFailed);
    } catch (RuntimeException e) {
      log.warn(
          "수신자별 열람 판정 구성 실패 — 모두에게 UNKNOWN 으로 가려 발송한다: execution={}, 원인={}",
          executionId,
          e.getClass().getSimpleName());
      return DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN);
    }
  }

  /**
   * 한 주소로 보낼 판정에 「그 주소를 쓰는 구성원」의 개인 판정을 더 엄격한 쪽으로 합친다(WD-1459 리뷰 후속).
   *
   * <p>왜: 메일은 사용자 id 가 아니라 주소로 나간다 — 등급이 높은 수신자(또는 소유자)와 낮은 구성원이 같은 주소를 쓰면 그 주소로 원문이 나가 낮은 구성원도
   * 읽는다. 그래서 주소를 공유하는 모두의 판정 중 가장 엄격한 것을 쓴다(판정이 없는 구성원은 {@link DeliveryAudience#forUser} 가
   * UNKNOWN).
   *
   * @param addressKey 그 사람의 주소 키 — 주소가 없거나 조회하지 못했으면 null(합칠 것이 없다)
   */
  private static ReportDeliveryAccess foldSharedAddress(
      DeliveryAudience personal, ReportDeliveryAccess base, String addressKey) {
    ReportDeliveryAccess verdict = base;
    if (addressKey == null) {
      return verdict;
    }
    for (Long sharerId : personal.externalAddressUsers().getOrDefault(addressKey, List.of())) {
      verdict = verdict.stricter(personal.forUser(sharerId));
    }
    return verdict;
  }

  /**
   * 조건부 상태 갱신({@code PENDING}·{@code RUNNING} 일 때만)이 0행이면 경합 패배 경고를 남기고 true — 정리기·다른 경로가 먼저 닫은
   * 실행이다. 갱신 결과 확인과 경고 문구를 호출부마다 되풀이하지 않게 한 곳에 둔다.
   *
   * @param stage 경고에 넣을 단계 이름(시작·상태 갱신·완료)
   */
  private static boolean lostRace(boolean updated, String stage, Long executionId) {
    if (!updated) {
      log.warn("프로액티브 실행 {} 경합 패배: execution={}", stage, executionId);
    }
    return !updated;
  }

  /**
   * 실패 기록(조건부 {@code updateError}, PENDING·RUNNING 일 때만)이 0행일 때 현재 상태를 보고 로그를 가른다(WD-258 최종 리뷰).
   *
   * <ul>
   *   <li>이미 COMPLETED — 완료를 기록한 뒤 뒤 단계(예: {@code updateDeliveredChannels})가 실패한 것이다. 정리기와의 경합이
   *       아니므로 「경합」이라 적지 않고 원래 예외를 ERROR 로 남긴다.
   *   <li>그 밖(정리기가 FAILED 로 닫음 등) — 기존처럼 경합 패배 경고.
   * </ul>
   *
   * <p>어느 경우든 상태는 덮어쓰지 않는다(정리된 행 보호). 상태 조회 자체가 실패해도 원래 예외를 가리지 않게 경고만 남긴다.
   */
  private void logFailureNotRecorded(Long executionId, Exception cause) {
    String status;
    try {
      status =
          executionRepository
              .findById(executionId)
              .map(ProactiveJobExecutionResponse::status)
              .orElse(null);
    } catch (RuntimeException lookupFailure) {
      log.warn(
          "프로액티브 실행 실패를 기록하지 못했고 현재 상태도 확인하지 못했습니다: execution={} 원인={}",
          executionId,
          lookupFailure.getMessage());
      return;
    }
    if ("COMPLETED".equals(status)) {
      log.error(
          "프로액티브 실행은 이미 COMPLETED 로 기록됐으나 뒤 단계에서 실패했습니다 — 상태는 그대로 둡니다: execution={}",
          executionId,
          cause);
      return;
    }
    log.warn("프로액티브 실행 실패 경합 패배: execution={} 현재 상태={}", executionId, status);
  }

  /**
   * 마지막 실행 시각과 다음 실행 예정 시각을 갱신한다 — 성공·실패 모두 (WD-134).
   *
   * <p>다음 실행 시각은 스케줄 등록 시점에 계산한 값이 이번 실행으로 소진됐으므로 다시 계산해야 목록의 "다음 실행"이 지나간 시각을 가리키지 않는다 (#348).
   * 예전에는 성공 경로에서만 불려서, 실행이 계속 실패하면 「마지막 실행」은 `-` 로, 「다음 실행」은 지난 시각으로 남아 한 번도 안 돈 작업처럼 보였다. 여기서 실패해도
   * 실행 결과 기록(이미 끝남)을 되돌리지 않도록 예외는 로그로만 남긴다.
   *
   * <p>다음 실행 시각은 스케줄러에 등록된 활성 잡(값이 이미 있는 잡)만 다시 계산한다. 비활성 잡을 「지금 실행」 했을 때 오지 않을 다음 실행이 생기거나, 등록에
   * 실패한 활성 잡의 「미등록」 표시(#354)가 가려지지 않게 하려는 것이다 — 그런 잡은 기존 값을 그대로 둔다(null 을 넘기면 저장소가 다음 실행을 건드리지
   * 않는다).
   *
   * <p>실행 도중 작업을 끄면 {@code job} 스냅샷(실행 시작 때 읽음)은 낡아 활성으로 보이므로, 계산값을 넘겨도 저장소가 쓰는 순간의 활성 여부로 한 번 더
   * 판정한다 — 끈 작업에 다음 실행이 되살아나지 않는다(WD-1320).
   *
   * <p>실행 도중 작업이 수정돼 일정이 다시 등록되면 다음 실행 시각이 새 값으로 바뀐다. 스냅샷의 다음 실행 시각을 기대값으로 함께 넘겨, 저장소가 쓰는 순간의 값이
   * 그대로일 때만 옛 스냅샷으로 계산한 값을 쓰게 한다(WD-1323).
   */
  private void recordAttempt(Long jobId, ProactiveJobResponse job) {
    boolean scheduled = Boolean.TRUE.equals(job.enabled()) && job.nextExecuteAt() != null;
    try {
      proactiveJobRepository.updateLastExecuted(
          jobId,
          ProactiveTime.nowUtc(),
          scheduled ? ProactiveCron.nextExecuteAtUtc(job.cronExpression(), job.timezone()) : null,
          job.nextExecuteAt());
    } catch (Exception e) {
      log.warn("Proactive job {} 실행 시각 갱신 실패: {}", jobId, e.getMessage(), e);
    }
  }
}
