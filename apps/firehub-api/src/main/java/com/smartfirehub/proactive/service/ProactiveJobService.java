package com.smartfirehub.proactive.service;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.naming.ResourceKind;
import com.smartfirehub.global.naming.ResourceNameGuard;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.notification.dto.NotificationEvent;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.proactive.dto.AnomalyEvent;
import com.smartfirehub.proactive.dto.CreateProactiveJobRequest;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionSummaryResponse;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.RecipientResponse;
import com.smartfirehub.proactive.dto.ReportListItemResponse;
import com.smartfirehub.proactive.dto.UpdateProactiveJobRequest;
import com.smartfirehub.proactive.exception.ProactiveJobAlreadyRunningException;
import com.smartfirehub.proactive.exception.ProactiveJobException;
import com.smartfirehub.proactive.exception.ProactiveJobNotFoundException;
import com.smartfirehub.proactive.repository.AnomalyEventRepository;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.proactive.repository.ProactiveJobRepository;
import com.smartfirehub.proactive.repository.ReportTemplateRepository;
import com.smartfirehub.proactive.util.ProactiveCron;
import com.smartfirehub.proactive.util.ProactiveReportMasking;
import com.smartfirehub.proactive.util.ProactiveTime;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessPolicy;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.ai.PolicyBlockedException;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import com.smartfirehub.tenant.repository.TenantRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.time.DateTimeException;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Lazy;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Slf4j
public class ProactiveJobService {

  private final ProactiveJobRepository proactiveJobRepository;
  private final ProactiveJobExecutionRepository executionRepository;
  private final ProactiveJobSchedulerService schedulerService;
  private final UserRepository userRepository;
  // 이상 탐지 이벤트 저장 Repository — anomaly_event 테이블에 이벤트 이력을 영속화한다
  private final AnomalyEventRepository anomalyEventRepository;
  // SSE 에미터 레지스트리 — 사용자에게 실시간 이상 탐지 알림을 전송한다
  private final SseEmitterRegistry sseEmitterRegistry;
  // Spring AOP @Async 프록시를 우회하는 self-call 문제를 방지하기 위해 별도 빈으로 분리 (이슈 #192)
  private final ProactiveJobAsyncRunner asyncRunner;
  private final MetricSqlAccessChecker metricSqlAccessChecker;
  // 작업에 연결할 리포트 양식이 작성자가 쓸 수 있는 것(기본·본인)인지 확인한다(WD-163)
  private final ReportTemplateRepository reportTemplateRepository;
  // 이상 탐지 알림을 보내기 전에 작업 주인이 아직 자격이 있는지 본다(WD-166)
  private final ProactiveOwnerEligibility ownerEligibility;
  // 이상 탐지 처리 전에 워크스페이스(테넌트)가 정지됐는지 본다(WD-174)
  private final TenantRepository tenantRepository;
  // 리포트 열람 시 작성자의 현재 보안 등급을 계산한다(WD-198)
  private final ClearanceResolver clearanceResolver;
  // 스마트 작업 실행 중 AI 가 이전 리포트 본문을 읽으면 그 등급도 새 리포트 등급에 넣는다(WD-198)
  private final ProactiveReportLevelRecorder levelRecorder;
  // 작성자 본인의 생성·수정·삭제·켜기/끄기 감사(WD-464)
  private final ProactiveAuditRecorder auditRecorder;
  // 같은 소유자 안 이름 중복 방지(WD-824)
  private final ResourceNameGuard nameGuard;

  /**
   * 수정 감사의 바뀐 항목 키 → 설명용 라벨(WD-464). 켜기/끄기는 따로 STATUS_CHANGE 로 남기므로 여기 없다. 프롬프트·cron·설정(전달
   * 채널·수신자·메트릭 SQL) 값은 감사에 싣지 않고 키만 남긴다 — config 는 무엇이 바뀌었든 "config" 하나다.
   */
  private static final Map<String, String> AUDIT_FIELD_LABELS =
      Map.of(
          "name", "이름",
          "prompt", "프롬프트",
          "templateId", "리포트 양식",
          "cronExpression", "실행 주기",
          "timezone", "시간대",
          "triggerType", "실행 방식",
          "config", "전달·탐지 설정");

  /** 리포트 등급이 작성자의 현재 등급보다 높아 열 수 없을 때의 코드(WD-198). 웹이 이 코드로 안내 화면을 고른다. */
  public static final String REPORT_LEVEL_BLOCKED_CODE = "REPORT_SECURITY_LEVEL_BLOCKED";

  /** 리포트 등급 차단 문구(WD-198) — 사람이 정한 문구 그대로. */
  public static final String REPORT_LEVEL_BLOCKED_MESSAGE = "현재 보안 등급으로 열 수 없는 리포트입니다";

  // 동시 실행 방지: jobId -> running flag
  private final ConcurrentHashMap<Long, AtomicBoolean> runningJobs = new ConcurrentHashMap<>();

  // 이상 탐지 쿨다운: jobId -> 마지막 이상 탐지 실행 시각
  private final Map<Long, LocalDateTime> lastAnomalyExecution = new ConcurrentHashMap<>();

  public ProactiveJobService(
      ProactiveJobRepository proactiveJobRepository,
      ProactiveJobExecutionRepository executionRepository,
      @Lazy ProactiveJobSchedulerService schedulerService,
      UserRepository userRepository,
      AnomalyEventRepository anomalyEventRepository,
      SseEmitterRegistry sseEmitterRegistry,
      ProactiveJobAsyncRunner asyncRunner,
      MetricSqlAccessChecker metricSqlAccessChecker,
      ReportTemplateRepository reportTemplateRepository,
      ProactiveOwnerEligibility ownerEligibility,
      TenantRepository tenantRepository,
      ClearanceResolver clearanceResolver,
      ProactiveReportLevelRecorder levelRecorder,
      ProactiveAuditRecorder auditRecorder,
      ResourceNameGuard nameGuard) {
    this.proactiveJobRepository = proactiveJobRepository;
    this.executionRepository = executionRepository;
    this.schedulerService = schedulerService;
    this.userRepository = userRepository;
    this.anomalyEventRepository = anomalyEventRepository;
    this.sseEmitterRegistry = sseEmitterRegistry;
    this.asyncRunner = asyncRunner;
    this.metricSqlAccessChecker = metricSqlAccessChecker;
    this.reportTemplateRepository = reportTemplateRepository;
    this.ownerEligibility = ownerEligibility;
    this.tenantRepository = tenantRepository;
    this.clearanceResolver = clearanceResolver;
    this.levelRecorder = levelRecorder;
    this.auditRecorder = auditRecorder;
    this.nameGuard = nameGuard;
    // asyncRunner가 runningJobs 맵을 공유하여 슬롯 해제가 동일한 맵에 반영되도록 한다
    asyncRunner.setRunningJobs(this.runningJobs);
  }

  /**
   * 정기 실행(SCHEDULE·BOTH)인지 — ANOMALY 전용이 아니면 그렇다. 트리거가 null 인 옛 행은 SCHEDULE 로 본다(WD-607).
   *
   * @param triggerType 트리거 문자열(null 도 정기 실행으로 본다)
   */
  static boolean isScheduledTrigger(String triggerType) {
    return !ProactiveJobRepository.TRIGGER_ANOMALY.equals(triggerType);
  }

  /**
   * 스케줄러에 정기 예약되는 작업인지 — 정기 실행 트리거(SCHEDULE·BOTH·null)이고 cron 이 비어 있지 않다. 스케줄러 재예약과 관리자 목록(다음 실행
   * 표시, WD-1167)이 같은 기준을 쓰도록 한곳에 둔다.
   *
   * @param triggerType 트리거 문자열(null 은 정기 실행)
   * @param cronExpression cron 식(null·공백이면 예약하지 않는다)
   */
  static boolean isScheduledJob(String triggerType, String cronExpression) {
    return isScheduledTrigger(triggerType) && cronExpression != null && !cronExpression.isBlank();
  }

  /**
   * cronExpression / timezone 값을 Spring 스케줄러가 실제로 사용하는 파서로 사전 검증한다.
   *
   * <p>cron 형식 검사는 트리거와 무관하게 한다(WD-993 반려) — 파서가 읽지 못하는 값을 그대로 DB 에 넣으면 정기 실행으로 되돌렸을 때 어디서 깨질지 알 수
   * 없고, 이 검사는 이슈 이전부터 모든 트리거에 걸리던 것이다(WD-993 이 400 으로 막힌 것은 「1분보다 짧게」 간격 검사였다). ANOMALY 전용이 건너뛰는 것은
   * 주기 실행에만 뜻이 있는 두 검사 — 최소 실행 간격과 다음 실행 시각 유무(WD-1946) — 다.
   *
   * <p>둘 다 null 이면 「생략」이라 통과한다(생성은 기본값, 수정은 그대로). cron 이 빈 값·공백이면 형식 검사를 건너뛴다 — 정기 실행의 주기 필수는
   * {@link #requireCronForScheduledTrigger} 가 따로 판정한다. timezone 의 빈 값·공백은 400 이다(WD-607) — 예전엔 수정
   * 요청의 빈 시간대가 그대로 저장됐다(Tibero 에서는 NOT NULL 위반 500). 값이 들어 있으면 다음 조건을 만족해야 한다.
   *
   * <ul>
   *   <li>{@code cronExpression}: {@link CronExpression#parse} 통과 (6필드: 초 분 시 일 월 요일)
   *   <li>{@code cronExpression} 최소 실행 간격(정기 실행 트리거에서만): 1분보다 잦지 않을 것(WD-366)
   *   <li>{@code timezone}: {@link ZoneId#of} 통과 (IANA zone)
   *   <li>{@code cronExpression} 다음 실행 시각(정기 실행 트리거에서만): 2월 30일처럼 실행될 날이 없는 주기가 아닐 것(WD-1946)
   * </ul>
   *
   * 실패 시 {@link ProactiveJobException} 을 던지며, {@code GlobalExceptionHandler} 가 400 으로 매핑한다. 기존 동작은
   * 잘못된 값을 그대로 저장한 뒤 스케줄러 catch-all 에서 조용히 실패시키는 것이었는데, 이로 인해 사용자에게는 정상 생성처럼 보이지만 실제로는 한 번도 실행되지 않는
   * "좀비 잡" 이 발생했다 (#221).
   *
   * @param cronExpression 검증할 cron 식 (nullable)
   * @param timezone 검증할 IANA timezone 문자열 (nullable)
   * @param effectiveTriggerType 저장 후 적용될 트리거 — 정기 실행이 아니면 최소 실행 간격·다음 실행 시각 검사를 건너뛴다
   * @throws ProactiveJobException cron 형식·최소 실행 간격·시간대가 유효하지 않거나 다음 실행 시각이 없을 때
   */
  static void validateCronAndTimezone(
      String cronExpression, String timezone, String effectiveTriggerType) {
    if (cronExpression != null && !cronExpression.isBlank()) {
      // 등록 경로(ProactiveJobSchedulerService)와 같은 정규화를 거쳐 검증한다 (#354).
      // 원시 문자열로 검증하면 5필드를 거부하는데, 정작 작업 편집 폼의 CRON_PRESETS 은
      // 5필드('0 9 * * *')를 보내므로 UI 프리셋으로 만든 작업이 400 으로 막혔다.
      // 실패 사유는 Spring 의 영어·6필드 기준 문구 대신 화면 안내(5칸)와 같은 한국어로 알린다 (WD-138).
      String reason = ProactiveCron.describeInvalid(cronExpression);
      if (reason != null) {
        throw new ProactiveJobException(
            "유효하지 않은 cron 표현식입니다: \"" + cronExpression.trim() + "\" — " + reason);
      }
      // 파이프라인 트리거와 같은 최소 실행 간격(1분) — 매초 리포트 생성이 끝없이 이어지지 않게 한다(WD-366).
      // ANOMALY 전용은 주기로 실행되지 않아 간격 제한이 쓸모없고, 이 검사가 걸리면 웹이 숨긴 주기 칸의 값을
      // 못 고쳐 400 으로 막힌다 — 이슈가 겪은 현상이 바로 이 검사였다(WD-993).
      if (isScheduledTrigger(effectiveTriggerType)) {
        String tooFrequent = ProactiveCron.describeTooFrequent(cronExpression);
        if (tooFrequent != null) {
          throw new ProactiveJobException(tooFrequent + ": \"" + cronExpression.trim() + "\"");
        }
      }
    }
    if (timezone != null && timezone.isBlank()) {
      throw new ProactiveJobException(BLANK_TIMEZONE_MESSAGE);
    }
    if (timezone != null) {
      try {
        ZoneId.of(timezone);
      } catch (DateTimeException e) {
        throw new ProactiveJobException(
            "유효하지 않은 timezone: \"" + timezone + "\" — IANA zone ID 가 아닙니다");
      }
    }
    // 형식은 맞아도 실행될 날이 없는 주기(2월 30일 등)는 켜져 있어도 영원히 실행되지 않으므로 거절한다(WD-1946).
    // 스케줄러·화면과 같은 계산기를 쓴다. 계산기는 잘못된 시간대에도 null 이므로 시간대 검증 뒤에 둔다.
    if (cronExpression != null
        && !cronExpression.isBlank()
        && isScheduledTrigger(effectiveTriggerType)
        && ProactiveCron.nextExecuteAtUtc(cronExpression, timezone) == null) {
      throw new ProactiveJobException(
          "다음 실행 시각이 없는 cron 표현식입니다: \"" + cronExpression.trim() + "\"");
    }
  }

  /** 정기 실행(SCHEDULE·BOTH)인데 실행 주기가 비어 있을 때의 400 안내(WD-607). */
  static final String SCHEDULE_REQUIRES_CRON_MESSAGE = "정기 실행에는 실행 주기가 필요합니다";

  /** 요청의 시간대가 빈 값·공백일 때의 400 안내(WD-607). */
  static final String BLANK_TIMEZONE_MESSAGE = "시간대를 비워 둘 수 없습니다";

  /**
   * 정기 실행이 들어 있는 트리거(SCHEDULE·BOTH)면 실제로 쓰일 cron 이 비어 있지 않아야 한다(WD-607).
   *
   * <p>예전엔 주기 없는 정기 작업이 201/200 으로 「켜짐」 저장됐지만 스케줄러는 cron 이 없으면 등록하지 않아 영원히 실행되지 않았다. 그래서 저장 전에 400
   * 으로 막는다. ANOMALY 만 주기 없이 둘 수 있다 — 트리거가 null 인 옛 행은 컬럼 기본값과 같이 SCHEDULE 로 본다.
   *
   * @param effectiveTriggerType 저장 후 적용될 트리거(요청값, 없으면 기본값·저장값)
   * @param effectiveCron 저장 후 적용될 cron(요청값, 없으면 저장값). 빈 값·공백은 「주기 없음」이다.
   * @throws ProactiveJobException 정기 실행인데 주기가 비어 있을 때
   */
  static void requireCronForScheduledTrigger(String effectiveTriggerType, String effectiveCron) {
    if (isScheduledTrigger(effectiveTriggerType)
        && (effectiveCron == null || effectiveCron.isBlank())) {
      throw new ProactiveJobException(SCHEDULE_REQUIRES_CRON_MESSAGE);
    }
  }

  /**
   * 저장 후 적용될 트리거 — 요청값, 없으면 저장값, 그것도 없으면(생성 생략·트리거가 NULL 인 옛 행) 기본값 SCHEDULE 이다(WD-607).
   *
   * @param requested 요청의 트리거(null 이면 「안 바꿈」·「생략」)
   * @param stored 저장된 트리거(생성이면 null)
   */
  static String effectiveTrigger(String requested, String stored) {
    if (requested != null) {
      return requested;
    }
    return stored != null ? stored : ProactiveJobRepository.DEFAULT_TRIGGER_TYPE;
  }

  /**
   * 저장될 트리거가 정확히 SCHEDULE(미지정·빈 값 포함 — ANOMALY·BOTH 가 아님)이면 config.anomaly.enabled 를 끈 새 config 를
   * 돌려준다 (WD-1470).
   *
   * <p>이유: 이상 탐지 폴러는 trigger_type 이 ANOMALY·BOTH 인 행만 훑는다. SCHEDULE 작업에 enabled=true 가 남으면 화면은
   * 「활성」인데 탐지는 한 번도 돌지 않는 거짓 활성이 된다. 메트릭·민감도·쿨다운 등 나머지 anomaly 설정은 그대로 두어, 나중에 BOTH 로 되돌리면 다시 켤 수
   * 있게 한다.
   *
   * <p>바꿀 게 없으면(config 없음, anomaly 없음·맵 아님, 이미 꺼짐, 폴러 대상 트리거) 받은 config 를 같은 참조로 돌려준다 — 호출부가 참조 비교로
   * 「변경 없음」을 판정한다. 받은 맵은 수정하지 않고 복사본을 돌려준다.
   *
   * @param effectiveTriggerType 저장 후 적용될 트리거(요청값, 없으면 저장값·기본값)
   * @param config 저장할 설정(null 가능)
   */
  static Map<String, Object> disableAnomalyIfScheduleOnly(
      String effectiveTriggerType, Map<String, Object> config) {
    if (config == null) {
      return null;
    }
    if (ProactiveJobRepository.TRIGGER_ANOMALY.equals(effectiveTriggerType)
        || ProactiveJobRepository.TRIGGER_BOTH.equals(effectiveTriggerType)) {
      return config;
    }
    if (!(config.get("anomaly") instanceof Map<?, ?> anomaly)
        || !Boolean.TRUE.equals(anomaly.get("enabled"))) {
      return config;
    }
    Map<String, Object> disabledAnomaly = new LinkedHashMap<>();
    anomaly.forEach((key, value) -> disabledAnomaly.put(String.valueOf(key), value));
    disabledAnomaly.put("enabled", false);
    Map<String, Object> disabledConfig = new LinkedHashMap<>(config);
    disabledConfig.put("anomaly", disabledAnomaly);
    return disabledConfig;
  }

  /**
   * 수정 요청이 정기 실행을 실제로 바꾸거나 작업을 켤 때만 주기를 확인한다(WD-607).
   *
   * <p>부분 수정이라 null 은 「안 바꿈」이다 — 판정은 저장 후 적용될 트리거·cron(요청값, 없으면 저장값)으로 한다. 요청 cron 의 빈 값·공백은
   * 「지우기」다. 「바꿈」은 값을 보냈는지가 아니라 저장값과 다른지로 본다 — 웹 상세 화면의 충돌 뒤 덮어쓰기나 API 호출은 안 바뀐
   * triggerType·cronExpression(없으면 "")도 그대로 실어 보내므로, 보냈다는 것만으로 확인하면 주기 없는 BOTH 작업이나 V158 이 꺼 둔 주기
   * 없는 정기 작업의 이름만 고쳐도 400 이 났다. 주기 필수를 확인하는 경우는 셋이다.
   *
   * <ul>
   *   <li>트리거를 저장값과 다르게 보냈을 때 — 정기 실행으로 바꾸려면 주기가 있어야 한다.
   *   <li>cron 을 저장값과 다르게 보냈을 때(빈 값·공백·null 은 모두 「없음」으로 같게 본다) — 정기 실행이 남는데 주기를 지우면 400.
   *   <li>꺼진 작업을 켜는데 트리거가 SCHEDULE(NULL 인 옛 행 포함)일 때 — 주기 없이 켜면 다시 「켜짐인데 실행 안 되는」 작업이 된다.
   * </ul>
   *
   * <p>그 밖의 수정(이름·프롬프트·설정 등)은 확인하지 않는다. 주기 없는 BOTH 작업을 켜는 것도 막지 않는다 — 이상 탐지 쪽은 실제로 실행되기 때문이다. BOTH
   * 를 ANOMALY 로 바꾸며 cron 을 비우는 요청은 정기 실행이 없어지므로 통과한다.
   *
   * <p>트리거·cron 이 바뀌거나 꺼진 작업을 켜면(BOTH 포함, WD-1946) effective 주기의 형식·최소 간격·다음 실행 시각도 검사한다(WD-993) —
   * 요청이 cron 을 실어 보내지 않아도 저장 주기가 그대로 정기 실행에 쓰이므로, 검사하지 않으면 매초 주기의 ANOMALY 행이 정기 실행으로 바뀌며 스케줄러가 조용히
   * 예약을 건너뛰는 좀비 작업이 된다. 재검사는 effective 트리거가 정기 실행일 때만 한다(WD-993 반려 ②) — ANOMALY 로 바꾸는 요청은 쓰이지 않을
   * 주기에 막히지 않는다.
   */
  private static void requireCronIfSchedulingTouched(
      UpdateProactiveJobRequest request, ProactiveJobResponse before) {
    String storedTrigger = effectiveTrigger(null, before.triggerType());
    String effectiveTrigger = effectiveTrigger(request.triggerType(), before.triggerType());
    String effectiveCron =
        request.cronExpression() != null ? request.cronExpression() : before.cronExpression();
    // 트리거는 @Pattern 으로 저장 형태(대문자)만 들어오므로 그대로 비교한다
    boolean triggerChanged = !storedTrigger.equals(effectiveTrigger);
    boolean cronChanged =
        request.cronExpression() != null
            && !Objects.equals(
                blankToNull(request.cronExpression()), blankToNull(before.cronExpression()));
    boolean enabling =
        Boolean.TRUE.equals(request.enabled()) && !Boolean.TRUE.equals(before.enabled());
    boolean scheduleChanged = triggerChanged || cronChanged;
    // 주기 필수 — 켜기만 하는 요청은 SCHEDULE 만 본다. 주기 없는 BOTH 는 이상 탐지 쪽이 실행되므로 켤 수 있다(WD-607).
    if (scheduleChanged
        || (enabling && ProactiveJobRepository.TRIGGER_SCHEDULE.equals(effectiveTrigger))) {
      requireCronForScheduledTrigger(effectiveTrigger, effectiveCron);
    }
    // 주기 내용 검사는 켤 때 BOTH 도 한다(WD-1946) — 화면의 켜기가 이 경로라, 빠뜨리면 실행될 날이 없는 주기가 그대로 켜진다.
    // 빈 주기는 validateCronAndTimezone 이 건너뛴다.
    if (scheduleChanged || enabling) {
      // effective 주기의 형식·최소 간격·다음 실행 시각은 effective 트리거가 정기 실행일 때만 다시 본다(WD-993 반려 ②) —
      // ANOMALY 로 바꿀 때는 정기 실행에 쓰이지 않는 숨긴 저장 주기를 다시 검사하면, 사용자가 보이지도 않는 칸의 깨진 옛 주기에
      // 막혀 트리거를 바꿀 수 없다(WD-993 이 겪은 현상과 같은 막힘이다). 그 주기는 정기 실행으로 되돌릴 때 위처럼 그때 다시 검사한다.
      // 요청에 실린 주기는 호출부의 validateCronAndTimezone 에서 이미 검사했고, 여기는 요청에 없는 저장 주기를 보는 자리다.
      if (isScheduledTrigger(effectiveTrigger)) {
        // 같은 메서드를 쓰면 문구·규칙이 두 군데서 갈라지지 않는다. 전달하는 값은 cron 만 있고 시간대는 null —
        // 시간대는 요청 경로에서 이미 확인했고, 실행될 날이 있는지는 시간대와 무관해 기본 시간대로 계산해도 같다.
        validateCronAndTimezone(effectiveCron, null, effectiveTrigger);
      }
    }
  }

  /**
   * 빈 값·공백을 null 로, 아니면 앞뒤 공백을 걷어 돌려준다 — 「주기 없음」의 여러 표현(null·""·" ")과 공백만 다른 같은 주기를 같게 비교하려고
   * 쓴다(WD-995).
   */
  private static String blankToNull(String value) {
    return value == null || value.isBlank() ? null : value.strip();
  }

  /** 저장할 cron — null 이 아니면 앞뒤 공백을 걷는다(WD-995). 빈 값은 지금처럼 그대로 저장 경로를 탄다(저장 형태를 바꾸지 않음). */
  private static String stripCron(String cron) {
    return cron == null ? null : cron.strip();
  }

  @Transactional(readOnly = true)
  public List<ProactiveJobResponse> getJobs(Long userId) {
    return withOwnerEligibility(
        withLastExecutions(proactiveJobRepository.findByUserId(userId)), userId);
  }

  /**
   * 작업 주인의 실행 자격 판정을 붙인다(WD-192).
   *
   * <p>여기 오는 작업은 모두 요청자 본인 것이라 주인이 한 명뿐이다 — 판정을 한 번만 하고 모든 행에 같은 값을 싣는다(작업 수만큼 조회하지 않는다). 판정은 실행기가
   * 실행 직전에 보는 것과 같은 {@link ProactiveOwnerEligibility} 다.
   */
  private List<ProactiveJobResponse> withOwnerEligibility(
      List<ProactiveJobResponse> jobs, Long ownerId) {
    if (jobs.isEmpty()) {
      return jobs;
    }
    var code = ownerEligibility.findIneligibilityCode(ownerId);
    return jobs.stream().map(job -> job.withOwnerEligibility(code)).toList();
  }

  /**
   * 요청자가 이 작업의 주인인지 확인한다 — 남의 작업이거나 없는 작업이면 조회와 같은 404 (WD-164, 수정·삭제는 WD-165).
   *
   * <p>「지금 실행」은 실행 슬롯을 잡고 비동기 실행(실행 행 생성 → 소유자 확인)으로 넘긴 뒤 202 를 돌려준다. 소유자 확인이 비동기 쪽에만 있으면 남의 작업
   * 번호로도 202 가 나가고, 그 작업 주인의 실행 이력에 「Job을 찾을 수 없습니다」 실패가 쌓이며 그동안 주인의 실행이 409 로 막힐 수 있었다. 그래서 슬롯·실행
   * 행보다 먼저 동기로 확인한다.
   */
  @Transactional(readOnly = true)
  public void requireOwnJob(Long id, Long userId) {
    if (proactiveJobRepository.findById(id, userId).isEmpty()) {
      throw new ProactiveJobNotFoundException();
    }
  }

  @Transactional(readOnly = true)
  public ProactiveJobResponse getJob(Long id, Long userId) {
    // 존재하지 않는 Job 조회 시 404 반환 (#41)
    ProactiveJobResponse job =
        proactiveJobRepository
            .findById(id, userId)
            .orElseThrow(() -> new ProactiveJobNotFoundException());
    return withOwnerEligibility(withLastExecutions(List.of(job)), userId).get(0);
  }

  /**
   * 잡마다 가장 최근 실행(상태·오류 문구)을 붙인다 (WD-134).
   *
   * <p>화면은 이 값으로 목록의 실패 표시와 상세 「마지막 실행 상태」를 그린다. 잡 행과 실행 이력은 다른 테이블이라 잡 조회 뒤 한 번에 모아 읽는다 (잡 수만큼 따로
   * 조회하지 않는다).
   */
  private List<ProactiveJobResponse> withLastExecutions(List<ProactiveJobResponse> jobs) {
    Map<Long, ProactiveJobExecutionResponse> latest =
        executionRepository.findLatestByJobIds(
            jobs.stream().map(ProactiveJobResponse::id).toList());
    return jobs.stream().map(job -> job.withLastExecution(latest.get(job.id()))).toList();
  }

  /**
   * 작업에 연결하려는 리포트 양식이 작성자가 쓸 수 있는 양식(기본·본인)인지 확인한다(WD-163). 남의 양식 id 는 없는 양식과 같이 거절해 존재 여부도 드러내지
   * 않는다. templateId 가 없으면(기본 형식) 검사하지 않는다.
   */
  private void requireUsableTemplate(Long templateId, Long userId) {
    if (templateId != null
        && reportTemplateRepository.findVisibleTo(templateId, userId).isEmpty()) {
      throw new ProactiveJobException(ReportTemplateService.TEMPLATE_NOT_FOUND_MESSAGE);
    }
  }

  @Transactional
  public ProactiveJobResponse createJob(CreateProactiveJobRequest request, Long userId) {
    // cronExpression / timezone 형식을 사전 검증한다. 잘못된 값을 그대로 저장하면 스케줄러가 silent fail 하여
    // 사용자에게는 정상 생성처럼 보이지만 실제 실행이 한 번도 일어나지 않는 좀비 상태가 된다 (#221).
    // cron 앞뒤 공백은 맨 앞에서 한 번 잘라 검증·저장에 같은 값을 쓴다(WD-995) — 검증한 값과 저장한 값이 갈리지 않게.
    String cron = stripCron(request.cronExpression());
    // 최소 실행 간격 검사는 정기 실행 트리거에서만 한다(WD-993) — ANOMALY 전용은 주기로 실행되지 않아 간격 제한이 쓸모없다.
    validateCronAndTimezone(
        cron, request.timezone(), effectiveTrigger(request.triggerType(), null));
    // 주기 없는 정기 실행은 저장·스케줄러 등록·감사 전에 400 으로 막는다(WD-607). 꺼 둔 채(enabled=false) 만들어도 막는다 —
    // 켜는 순간 같은 「켜짐인데 실행 안 되는」 작업이 되므로 저장 자체를 막는 편이 단순하다.
    requireCronForScheduledTrigger(effectiveTrigger(request.triggerType(), null), cron);
    // 보안 등급(S2): 메트릭 SQL 이 작성자가 볼 수 없는 데이터셋을 참조하면 거부(스펙 §4.2 6행). update 도 같은 검사 — 우회로 차단.
    metricSqlAccessChecker.requireMetricQueriesAllowed(request.config(), userId);
    requireUsableTemplate(request.templateId(), userId);
    // 같은 소유자에게 같은 이름이 이미 있으면 409(WD-824) — 잠금 아래에서 검사해 동시 생성 둘이 모두 통과하지 못한다.
    // 앞뒤 유니코드 공백(전각 U+3000·NBSP 포함)을 걷어낸 이름으로 검사·저장한다(WD-1085) — 공백 붙인 이름이 중복 검사를 비켜 가던 것을 막는다.
    String name = TextRules.strip(request.name());
    nameGuard.requireUnused(
        ResourceKind.PROACTIVE_JOB,
        userId,
        name,
        () -> proactiveJobRepository.existsByOwnerAndName(userId, name, null));

    Long id =
        proactiveJobRepository.create(
            userId,
            name,
            request.prompt(),
            request.templateId(),
            cron,
            request.timezone(),
            request.enabled(),
            request.triggerType(),
            // 폴러가 trigger_type 만 봐서 SCHEDULE 에 남은 enabled=true 는 거짓 활성이 된다 — 저장 전에 끈다(WD-1470).
            disableAnomalyIfScheduleOnly(
                effectiveTrigger(request.triggerType(), null), request.config()));
    ProactiveJobResponse job =
        proactiveJobRepository
            .findById(id, userId)
            .orElseThrow(() -> new ProactiveJobException("Job 생성 실패"));
    // enabled=false로 명시 생성된 잡은 스케줄러에 등록하지 않는다 (#220).
    // job.enabled()는 DB에서 다시 읽어온 값이므로 null이 아니다.
    // 이상 탐지 전용은 cron 이 있어도 정기 실행이 아니다(WD-993).
    if (Boolean.TRUE.equals(job.enabled())
        && isScheduledJob(job.triggerType(), job.cronExpression())) {
      schedulerService.registerSchedule(job.id(), job.cronExpression(), job.timezone());
    }
    // 감사(WD-464) — 검증·저장이 끝난 뒤 같은 트랜잭션에서 남긴다. 이름·켜짐 여부만 싣고 프롬프트·설정은 싣지 않는다.
    auditRecorder.created(
        userId,
        ProactiveAuditRecorder.RESOURCE_JOB,
        ProactiveAuditRecorder.LABEL_JOB,
        job.id(),
        job.name(),
        Map.of("enabled", Boolean.TRUE.equals(job.enabled())));
    return withOwnerEligibility(List.of(job), userId).get(0);
  }

  /** 편집 충돌 안내 문구(WD-364) — 웹은 코드로 충돌 창을 띄우고, 코드를 모르는 호출부(AI 도구 등)는 이 문구를 그대로 보인다. */
  static final String EDIT_CONFLICT_MESSAGE = "이 작업은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /**
   * 작업을 고친다.
   *
   * @return 새로 저장된 수정 시각 — 웹이 다음 저장의 기준 버전으로 쓴다(WD-364). 돌려주지 않으면 저장 직후 재조회가 오기 전에 다시 고쳐 저장할 때 자기
   *     저장과 충돌한다.
   */
  @Transactional
  public LocalDateTime updateJob(Long id, UpdateProactiveJobRequest request, Long userId) {
    // 남의 작업·없는 작업은 404 — 저장소의 id+user_id 조건 UPDATE 는 0행이어도 조용히 지나가 204(무동작)가 나갔다 (WD-165)
    requireOwnJob(id, userId);
    // 낙관적 잠금(WD-364) — 소유자 확인(404) 뒤에 한다: 먼저 하면 남의 작업에 대한 낡은 요청이 409 를 받아 존재가 드러난다.
    // cron·메트릭 SQL·템플릿 검증보다 먼저 하는 이유: 낡은 화면에서 저장하면 낡은 내용으로 계산한 검증 오류 대신 "다른 곳에서 바뀌었다"를
    // 먼저 알려야 한다. 행 잠금은 트랜잭션 끝까지 유지되어 동시 저장 둘이 같은 버전으로 통과하지 못한다.
    LocalDateTime currentUpdatedAt =
        proactiveJobRepository
            .lockUpdatedAtById(id)
            .orElseThrow(() -> new ProactiveJobNotFoundException())
            .updatedAt();
    EditConflictException.check(
        request.expectedUpdatedAt(), currentUpdatedAt, EDIT_CONFLICT_MESSAGE);
    // 저장 전 값 — 시간대·「주기 없는 정기 실행」 판정(WD-607)과 감사 비교(WD-464)에 쓴다. 행 잠금 뒤에 읽어 동시 저장의 값이 섞이지
    // 않는다. 바로 위에서 잠근 행이라 보통 있다 — 없으면 검증을 건너뛰지 않고 소유자 확인과 같은 404 로 끝낸다.
    ProactiveJobResponse before =
        proactiveJobRepository
            .findById(id, userId)
            .orElseThrow(() -> new ProactiveJobNotFoundException());
    // 업데이트 요청에 포함된 cronExpression / timezone 도 동일하게 사전 검증한다 (#221). 시간대는 저장값과 같으면 「안 바꿈」이라 건너뛴다
    // (WD-607) — 예전 수정 경로가 빈 시간대를 저장해 둔 옛 행은 웹이 그 값을 그대로 다시 보내므로, 검사하면 이름만 고쳐도 400 이 났다.
    String changedTimezone =
        Objects.equals(request.timezone(), before.timezone()) ? null : request.timezone();
    // cron 앞뒤 공백은 한 번 잘라 검증·저장에 같은 값을 쓴다(WD-995). 변경 판정(requireCronIfSchedulingTouched)은
    // blankToNull 로 같은 정규화를 한다.
    String cron = stripCron(request.cronExpression());
    // 최소 실행 간격 검사는 정기 실행 트리거에서만 한다(WD-993) — ANOMALY 전용은 주기로 실행되지 않아 간격 제한이 쓸모없다.
    validateCronAndTimezone(
        cron, changedTimezone, effectiveTrigger(request.triggerType(), before.triggerType()));
    requireCronIfSchedulingTouched(request, before);
    // 보안 등급(S2): 메트릭 SQL 이 작성자가 볼 수 없는 데이터셋을 참조하면 거부(스펙 §4.2 6행). update 도 같은 검사 — 우회로 차단.
    metricSqlAccessChecker.requireMetricQueriesAllowed(request.config(), userId);
    requireUsableTemplate(request.templateId(), userId);
    // 이름이 바뀐 저장만 중복을 검사한다(WD-824) — 판정 기준·이유는 ResourceNameGuard.requireUnusedOnRename 참고. 기준값은 행 잠금
    // 뒤에 읽은 값이다.
    // 앞뒤 유니코드 공백을 걷어낸 이름으로 비교·저장한다(WD-1085) — null(변경 없음)은 그대로 null.
    String name = TextRules.strip(request.name());
    nameGuard.requireUnusedOnRename(
        ResourceKind.PROACTIVE_JOB,
        userId,
        before.name(),
        name,
        // 개명 판정은 저장소의 비교 기준을 따른다(WD-1108) — PG·Tibero 모두 유니코드 공백까지(WD-1172).
        proactiveJobRepository.nameComparison(),
        () -> proactiveJobRepository.existsByOwnerAndName(userId, name, id));

    // 폴러가 trigger_type 만 봐서 SCHEDULE 에 남은 anomaly.enabled=true 는 거짓 활성이 된다(WD-1470). 저장 후 트리거가
    // SCHEDULE 이면 대상 config(요청값, 없으면 저장값)의 anomaly 를 끈다 — 트리거만 바꾸거나 이름만 고치는 저장도, 이미 어긋난 옛 행도
    // 정리된다. 요청이 config 를 안 보냈고 바꿀 게 없으면(같은 참조) 기존대로 null 을 넘겨 config 를 건드리지 않는다.
    Map<String, Object> targetConfig =
        request.config() != null ? request.config() : before.config();
    Map<String, Object> configToSave =
        disableAnomalyIfScheduleOnly(
            effectiveTrigger(request.triggerType(), before.triggerType()), targetConfig);
    if (request.config() == null && configToSave == before.config()) {
      configToSave = null;
    }
    LocalDateTime savedUpdatedAt =
        proactiveJobRepository.update(
            id,
            userId,
            name,
            request.prompt(),
            request.templateId(),
            Boolean.TRUE.equals(request.clearTemplate()),
            cron,
            request.timezone(),
            request.enabled(),
            request.triggerType(),
            configToSave);
    ProactiveJobResponse updated = proactiveJobRepository.findById(id, userId).orElse(null);
    if (updated != null) {
      schedulerService.rescheduleJob(updated);
    }
    if (updated != null) {
      auditJobUpdate(userId, before, updated);
    }
    return savedUpdatedAt;
  }

  /**
   * 작업 수정 감사(WD-464). 저장 전후 DB 값을 비교해 바뀐 항목 이름만 모은다 — 켜기 외 항목은 UPDATE 1행, 켜기/끄기는 STATUS_CHANGE 1행.
   * 목록의 켜기 토글(enabled 만 보내는 PUT)은 STATUS_CHANGE 1행만 남는다. 아무것도 바뀌지 않았으면 남기지 않는다. 템플릿 이름·다음 실행 시각처럼
   * 저장의 부수 효과나 표시값은 비교하지 않는다.
   */
  private void auditJobUpdate(
      Long userId, ProactiveJobResponse before, ProactiveJobResponse after) {
    List<String> changed = new ArrayList<>();
    if (!Objects.equals(before.name(), after.name())) changed.add("name");
    if (!Objects.equals(before.prompt(), after.prompt())) changed.add("prompt");
    if (!Objects.equals(before.templateId(), after.templateId())) changed.add("templateId");
    // 앞뒤 공백만 다른 주기는 바뀐 게 아니다(WD-995) — 요청 검사와 같은 정규화로 비교한다.
    if (!Objects.equals(
        blankToNull(before.cronExpression()), blankToNull(after.cronExpression()))) {
      changed.add("cronExpression");
    }
    if (!Objects.equals(before.timezone(), after.timezone())) changed.add("timezone");
    if (!Objects.equals(before.triggerType(), after.triggerType())) changed.add("triggerType");
    if (!Objects.equals(before.config(), after.config())) changed.add("config");
    auditRecorder.updated(
        userId,
        ProactiveAuditRecorder.RESOURCE_JOB,
        ProactiveAuditRecorder.LABEL_JOB,
        after.id(),
        after.name(),
        changed,
        AUDIT_FIELD_LABELS);
    boolean wasEnabled = Boolean.TRUE.equals(before.enabled());
    boolean isEnabled = Boolean.TRUE.equals(after.enabled());
    if (wasEnabled != isEnabled) {
      auditRecorder.jobEnabledChanged(userId, after.id(), after.name(), isEnabled);
    }
  }

  @Transactional
  public void deleteJob(Long id, Long userId) {
    // 소유자 확인을 스케줄 해제보다 먼저 한다 (WD-165) — 예전엔 남의 삭제 요청이 행은 못 지우면서(204) 주인 작업의 예약 실행만 해제해, 작업은
    // 「켜짐」으로 남은 채 서버 재시작 전까지 돌지 않았다.
    requireOwnJob(id, userId);
    // 감사에 남길 이름은 지우기 전에 읽어 둔다(WD-464). 바로 위에서 소유자 확인을 했으므로 있다.
    ProactiveJobResponse target =
        proactiveJobRepository
            .findById(id, userId)
            .orElseThrow(() -> new ProactiveJobNotFoundException());
    // 동시 삭제(WD-584) — 위 확인은 먼저 지운 쪽이 커밋하기 전이면 통과한다. 진 쪽 DELETE 는 그 커밋을 기다린 뒤 0 행이므로, 순차 두 번째
    // 삭제(requireOwnJob)와 같은 404·문구로 끝내고 예약 해제·감사를 되풀이하지 않는다. 예약 해제는 삭제 앞에서 커밋 뒤로 옮겼다 — 감사
    // 실패 등으로 롤백되면 행은 남는데 예약만 풀리던 문제도 함께 막는다.
    if (proactiveJobRepository.delete(id, userId) == 0) {
      throw new ProactiveJobNotFoundException();
    }
    schedulerService.unregisterScheduleAfterCommit(id);
    auditRecorder.deleted(
        userId,
        ProactiveAuditRecorder.RESOURCE_JOB,
        ProactiveAuditRecorder.LABEL_JOB,
        id,
        target.name());
  }

  /**
   * 내 작업 끄기(WD-192) — 컨트롤러가 proactive:read 만으로 허용하는 유일한 상태 변경이다.
   *
   * <p>작성자가 스마트 작업 쓰기 권한을 잃으면 작업은 「활성」인 채 실행 때마다 건너뛰는데(WD-166), 끄기·삭제까지 쓰기 권한을 요구하면 본인조차 정리할 수 없었다.
   * 그래서 끄기는 읽기 권한으로 열되 <b>끄기만</b> 한다 — 켜기는 자동 실행을 늘리므로 여전히 쓰기 권한이 필요한 PUT 으로만 한다. 남의 작업·없는 작업은
   * 404(WD-165 와 같다).
   */
  @Transactional
  public void disableOwnJob(Long id, Long userId) {
    requireOwnJob(id, userId);
    toggleJob(id, userId, false);
  }

  @Transactional
  public void toggleJob(Long id, Long userId, boolean enabled) {
    // 켜기만 바뀌므로(cron·시간대 그대로) 한 번 읽은 잡으로 검증·재등록한다.
    ProactiveJobResponse job = proactiveJobRepository.findById(id, userId).orElse(null);
    if (enabled && job != null) {
      // 켜기 전에 저장된 cron 을 저장 때와 같은 규칙으로 확인한다(WD-366) — 매초처럼 너무 잦은 옛 잡을 다시 켜지 못하게 400 으로 알린다.
      // 단 ANOMALY 전용 잡은 최소 실행 간격·다음 실행 시각 검사를 건너뛴다(WD-993·WD-1946) — 주기로 실행되지 않아 쓸모없고,
      // 이 검사들이 걸리면 웹이 숨긴 주기 칸의 값을 못 고쳐 400 으로 막힌다. 형식·시간대 검사는 그대로 한다.
      validateCronAndTimezone(
          job.cronExpression(), job.timezone(), effectiveTrigger(null, job.triggerType()));
    }
    proactiveJobRepository.update(
        id, userId, null, null, null, false, null, null, enabled, null, null);
    if (job != null) {
      // 이상 탐지 전용은 cron 이 있어도 정기 실행이 아니다(WD-993) — 켜도 예약하지 않는다.
      if (enabled && isScheduledJob(job.triggerType(), job.cronExpression())) {
        schedulerService.registerSchedule(job.id(), job.cronExpression(), job.timezone());
      } else {
        schedulerService.unregisterSchedule(id);
      }
      // 감사(WD-464) — 실제로 켜짐 상태가 바뀐 경우만 남긴다(이미 꺼진 작업 끄기는 무동작이라 남기지 않는다).
      if (Boolean.TRUE.equals(job.enabled()) != enabled) {
        auditRecorder.jobEnabledChanged(userId, id, job.name(), enabled);
      }
    }
  }

  @Transactional(readOnly = true)
  public List<ProactiveJobExecutionSummaryResponse> getExecutions(
      Long jobId, Long userId, int limit, int offset) {
    // job 소유권 확인 — 실행 이력 탭이 실행 중 5초마다 부르므로 최근 실행까지 붙이는 getJob 대신 잡 행만 확인한다
    proactiveJobRepository
        .findById(jobId, userId)
        .orElseThrow(() -> new ProactiveJobNotFoundException());
    // 목록은 경량 뷰(result 미포함)를 반환한다 — 리포트 본문은 get_execution(단건)으로 조회 (#604)
    return executionRepository.findSummariesByJobId(jobId, limit, offset);
  }

  /** 없는 실행 id 와 다른 작업의 실행 id 가 함께 쓰는 404 문구(WD-1088) — 컨트롤러 소속 검증도 이 값을 쓴다. */
  public static final String EXECUTION_NOT_FOUND_MESSAGE = "실행을 찾을 수 없습니다.";

  /**
   * 실행 단건 조회. 없는 id 는 다른 작업의 실행 id 와 같은 404 「실행을 찾을 수 없습니다.」 — 상태·문구가 갈리면 남의 작업에 그 id 가 있는지 떠볼 수
   * 있어서다(WD-1088).
   */
  @Transactional(readOnly = true)
  public ProactiveJobExecutionResponse getExecution(Long executionId) {
    return executionRepository
        .findById(executionId)
        .orElseThrow(() -> new ProactiveJobNotFoundException(EXECUTION_NOT_FOUND_MESSAGE));
  }

  /**
   * 리포트 전문(실행 상세·HTML·PDF) 열람 판정(WD-198). 리포트 등급이 있고 작성자의 <b>현재</b> 최대 등급 rank 가 그보다 낮으면 403 + 「현재
   * 보안 등급으로 열 수 없는 리포트입니다」.
   *
   * <p>등급이 null(이 기능 이전의 리포트·등급 데이터를 읽지 않은 리포트)이면 지금처럼 열린다(사람이 고른 설계 D). 비교 기준은 데이터셋 열람과 같은
   * security_level.rank 이며 등급의 rank 는 조회 시점 값을 쓴다(순서 변경 반영). 역할이 하나도 없는 작성자(NO_RANK)는 등급 있는 리포트를 모두
   * 못 연다(fail-closed). 리포트 전문은 작성자만 열 수 있으므로(WD-162) 판정 주체는 작성자다.
   *
   * @return 판정에 쓴 작성자 자격(등급이 null 이면 null) — PDF 판정이 재사용한다
   */
  public Clearance requireReportViewable(
      ProactiveJobExecutionResponse execution, Long ownerUserId) {
    SecurityLevelSummary level = execution.securityLevel();
    if (level == null) {
      return null;
    }
    Clearance c = clearanceResolver.resolve(ownerUserId);
    if (c.rank() < level.rank()) {
      throw new CodedApiException(
          HttpStatus.FORBIDDEN, REPORT_LEVEL_BLOCKED_CODE, REPORT_LEVEL_BLOCKED_MESSAGE);
    }
    // 열람 허용 = 리포트 본문이 호출자에게 간다. 스마트 작업 실행 중의 AI 호출(get_execution 등)이면 이 리포트 등급을 지금 실행의 리포트
    // 등급에 넣는다 — 이전 리포트 내용이 새 리포트로 옮겨 가는 경로(WD-198). 실행에 묶이지 않은 요청이면 아무 일도 없다.
    levelRecorder.noteLevelId(level.id());
    return c;
  }

  /**
   * 리포트 PDF 내려받기 판정(WD-198) — 열람 판정 + 리포트 등급의 내보내기 정책(export_policy). 데이터셋 내보내기({@code
   * DatasetAccessGuard#requireExport})와 같은 규칙·문구·응답 형태(403 POLICY_BLOCKED, errors 에
   * action·levelName·policyKey)다: PERMISSION 정책은 제한 데이터 내보내기 권한(data:export_restricted) 보유자만, DENY
   * 는 누구도 못 받는다. 등급이 null 이면 판정할 데이터가 없어 지금처럼 내려받는다.
   */
  public void requireReportExportable(ProactiveJobExecutionResponse execution, Long ownerUserId) {
    Clearance c = requireReportViewable(execution, ownerUserId);
    SecurityLevelSummary level = execution.securityLevel();
    if (level == null) {
      return;
    }
    LevelPolicy.ExportPolicy policy = LevelPolicy.ExportPolicy.valueOf(level.exportPolicy());
    if (DatasetAccessPolicy.exportPolicyAllows(policy, c.permissions())) {
      return;
    }
    // 차단 문구는 이메일 첨부 판정과 공유하는 ProactiveReportExportPolicy 에서 만든다(WD-1421).
    String message = ProactiveReportExportPolicy.exportBlockedMessage(level);
    throw new CodedApiException(
        HttpStatus.FORBIDDEN,
        PolicyBlockedException.CODE,
        message,
        Map.of("action", "EXPORT", "levelName", level.name(), "policyKey", "export_policy"));
  }

  /**
   * 사용자가 소유한 모든 스마트 작업의 리포트를 잡 횡단으로 조회한다.
   *
   * <p>잡 단위 조회와 달리 getJob() 소유권 검증을 거치지 않으므로, 스코핑은 리포지토리 쿼리의 user_id 조건이 전담한다.
   */
  @Transactional(readOnly = true)
  public List<ReportListItemResponse> getReports(Long userId, int limit, int offset) {
    List<ReportListItemResponse> reports =
        executionRepository.findReportsByUserId(userId, limit, offset);
    // 목록의 한 줄 요약도 리포트 본문의 일부다(WD-198) — 작성자의 현재 등급으로 열 수 없는 리포트는 요약을 비우고 AI 제목(제목에 내용이 담길 수 있다,
    // WD-1442)은 작업 이름으로
    // 가린다. 등급 배지는 남겨 「등급 때문에 열 수 없는 리포트가 있다」는 것은 알 수 있게 한다. 등급 있는 리포트가 없으면 자격 계산도 하지 않는다.
    if (reports.stream().noneMatch(r -> r.securityLevel() != null)) {
      return reports;
    }
    int rank = clearanceResolver.resolve(userId).rank();
    return reports.stream()
        .map(
            r ->
                r.securityLevel() != null && rank < r.securityLevel().rank()
                    ? new ReportListItemResponse(
                        r.executionId(),
                        r.jobId(),
                        r.jobName(),
                        r.jobTimezone(),
                        ProactiveReportMasking.fallbackTitle(r.jobName()),
                        null,
                        r.completedAt(),
                        r.securityLevel())
                    : r)
        .toList();
  }

  /**
   * 동시 실행 방지 슬롯을 획득한다. 이미 실행 중인 경우 ProactiveJobAlreadyRunningException(→ 409 Conflict)을 던진다.
   *
   * <p>실행을 시작하는 경로는 이 메서드 대신 {@link #startRun} 을 쓴다(WD-778). 공개로 남긴 것은 시험이 「지금 잡혀 있는가」를 확인하기 위해서다.
   */
  public void tryAcquireRunSlot(Long jobId) {
    AtomicBoolean running = runningJobs.computeIfAbsent(jobId, k -> new AtomicBoolean(false));
    if (!running.compareAndSet(false, true)) {
      throw new ProactiveJobAlreadyRunningException();
    }
  }

  /**
   * 동시 실행 방지 슬롯을 강제 해제한다. {@link #startRun} 이 비동기 제출 실패(TaskRejectedException 등) 때 불러 슬롯이 영구 점유되지
   * 않게 한다. 정상 실행의 해제는 러너({@link ProactiveJobAsyncRunner}) 의 {@code finally} 가 맡는다.
   */
  public void releaseRunSlot(Long jobId) {
    AtomicBoolean running = runningJobs.get(jobId);
    if (running != null) {
      running.set(false);
    }
  }

  /**
   * 스마트 작업 한 번을 시작한다 — 실행 슬롯 획득 → 비동기 제출 → 제출이 실패하면 슬롯 해제(WD-778).
   *
   * <p><b>왜 한 메서드인가</b>: 지금 실행(컨트롤러)·예약 실행(스케줄러)·이상 감지 세 경로가 각자 획득·해제를 하던 때, 예약 실행은 슬롯을 아예 잡지 않아 같은
   * 작업이 자기 자신·수동 실행과 겹쳐 돌았고, 러너의 {@code finally} 해제가 남(수동 실행)의 슬롯을 풀었다. 이상 감지는 제출이 거절되면(큐 가득) 로그만
   * 남기고 슬롯을 쥔 채라 재시작 전까지 그 작업이 「이미 실행 중」(409)으로 막혔다. 모든 경로가 여기서 슬롯을 잡은 뒤 제출하므로 러너 {@code finally} 의
   * 해제는 늘 자기 슬롯이다.
   *
   * <p>실행 자체는 {@link ProactiveJobAsyncRunner} 에 위임한다 — Spring AOP {@code @Async} 프록시를 거치도록 별도 빈을
   * 부른다 (self-call 우회 방지, 이슈 #192). 이 메서드는 동기라 아래 예외가 호출부에 그대로 전파된다.
   *
   * @param jobId 실행할 작업 ID
   * @param userId 실행 사용자(예약·이상 감지는 작업 주인)
   * @param anomaly 이상 감지로 시작된 실행이면 그 이벤트(리포트 컨텍스트에 싣는다, WD-171), 아니면 {@code null}
   * @throws ProactiveJobAlreadyRunningException 이미 실행 중 — 컨트롤러는 409 로 알리고, 예약·이상 감지는 그 회차를 건너뛴다
   * @throws RuntimeException 비동기 제출 실패(TaskRejectedException 등) — 이때 슬롯은 이미 놓았다
   */
  public void startRun(Long jobId, Long userId, AnomalyEvent anomaly) {
    tryAcquireRunSlot(jobId);
    try {
      // 이상 없는 실행은 anomaly 가 null 인 채로 같은 진입점을 지난다 — 러너가 null 이면 이상 컨텍스트를 싣지 않는다
      asyncRunner.executeJob(jobId, userId, anomaly);
    } catch (RuntimeException e) {
      // 제출이 안 됐으면 러너의 finally 도 돌지 않는다 — 여기서 놓지 않으면 슬롯이 영구 점유된다
      releaseRunSlot(jobId);
      throw e;
    }
  }

  /**
   * 알림 수신자 후보 검색. <b>현재 테넌트 멤버만</b> 나온다 — {@code "user"} 는 전역 테이블이라 RLS 가 걸러 주지 못하므로, 좁히지 않으면 이 피커가
   * 다른 테넌트 사용자의 이름·이메일을 그대로 노출한다.
   */
  @Transactional(readOnly = true)
  /**
   * 알림 수신자 검색/조회.
   *
   * <p>{@code userIds}가 주어지면 검색어를 무시하고 해당 ID들의 사용자 정보를 그대로 반환한다 (#555) — 저장된 채널 수신자를 편집 화면 재오픈 시
   * 이름/이메일로 복원하는 용도. 검색 없이 벌크 조회이므로 20건 제한을 두지 않는다.
   */
  public List<RecipientResponse> searchRecipients(String search, List<Long> userIds) {
    long tenantId = TenantContext.require("알림 수신자 검색");
    if (userIds != null && !userIds.isEmpty()) {
      return userRepository.findByIds(tenantId, userIds).stream()
          .map(u -> new RecipientResponse(u.id(), u.name(), u.email()))
          .toList();
    }
    return userRepository.findAllPaginated(tenantId, search, 0, 20).stream()
        .map(u -> new RecipientResponse(u.id(), u.name(), u.email()))
        .toList();
  }

  /**
   * 특정 작업의 이상 탐지 이벤트 이력을 조회한다. 최근 순(detected_at DESC)으로 limit 건을 반환한다.
   *
   * @param jobId 조회할 proactive_job ID
   * @param limit 최대 반환 건수
   * @return 이상 탐지 이벤트 목록
   */
  @Transactional(readOnly = true)
  public List<AnomalyEventRepository.AnomalyEventRecord> getAnomalyEvents(Long jobId, int limit) {
    return anomalyEventRepository.findByJobId(jobId, limit);
  }

  // ── 이상 탐지 이벤트 처리 ──

  @EventListener
  @Async("pipelineExecutor")
  public void onAnomalyDetected(AnomalyEvent event) {
    // 워크스페이스 정지 관문(WD-174) — 이상 이벤트 저장·SSE 알림·실행보다 먼저 본다. 지표 폴러(MetricPollerService)는 ACTIVE 테넌트만
    // 돌아
    // 정지 워크스페이스에서는 이 이벤트가 새로 생기지 않지만, 폴링 도중 정지되는 경합에서도 AI 호출·전달이 시작되지 않게 같은 규칙을 둔다.
    // 실행 행·알림 없이 log.info 한 줄로 끝낸다 — 정지는 운영자가 의도한 상태다.
    long tenantId = TenantContext.require("이상 탐지 실행 워크스페이스 상태 확인");
    if (!tenantRepository.isActive(tenantId)) {
      log.info(
          "Anomaly for job {} ignored: tenant {} is not active (metric={})",
          event.jobId(),
          tenantId,
          event.metricName());
      return;
    }
    if (isInCooldown(event.jobId())) {
      log.info(
          "Anomaly detected for job {} but in cooldown, skipping (metric={})",
          event.jobId(),
          event.metricName());
      return;
    }

    log.info(
        "Anomaly detected for job {}, executing with anomaly context"
            + " (metric={}, value={}, deviation={})",
        event.jobId(),
        event.metricName(),
        event.currentValue(),
        event.deviation());

    // 이상 탐지 이벤트를 DB에 영속화한다 — 이력 조회 API에서 활용된다
    // 저장 실패가 job 실행을 막지 않도록 예외를 포획한다.
    // ERROR 로 남기는 이유(P2-e): anomaly_event 는 V103/V104 로 tenant_id + RLS 대상이 됐다.
    // 이 리스너는 @Async 스레드라 테넌트 컨텍스트·트랜잭션 배선이 어긋나면 NOT NULL 위반으로
    // 전부 실패하는데, WARN 한 줄에 묻히면 이상탐지 이력이 통째로 비어 가는 것을 아무도 모른다.
    // 스택트레이스도 함께 남긴다 — 메시지만으로는 RLS 위반과 다른 원인을 구분할 수 없다.
    try {
      anomalyEventRepository.save(event);
    } catch (Exception e) {
      log.error("Failed to save anomaly event for job {}: {}", event.jobId(), e.getMessage(), e);
    }

    // 해당 사용자에게 SSE를 통해 실시간 이상 탐지 알림을 전송한다
    // 연결이 없거나 전송 실패해도 job 실행에는 영향을 주지 않는다
    // 정지·제거·권한 회수된 주인에게는 보내지 않는다(WD-166) — 실행 자체는 아래 실행기가 건너뛰며 이력에 사유를 남긴다
    try {
      var notification =
          new NotificationEvent(
              UUID.randomUUID().toString(),
              "ANOMALY_DETECTED",
              "WARNING",
              "이상 탐지",
              String.format(
                  "메트릭 '%s'에서 이상이 감지되었습니다 (%.2fσ 편차)", event.metricName(), event.deviation()),
              "PROACTIVE_JOB",
              event.jobId(),
              Map.of(
                  "metricId", event.metricId(),
                  "metricName", event.metricName(),
                  "currentValue", event.currentValue(),
                  "deviation", event.deviation()),
              ProactiveTime.nowUtc());
      if (ownerEligibility.findIneligibilityReason(event.userId()).isEmpty()) {
        sseEmitterRegistry.broadcast(event.userId(), notification);
      } else {
        log.info(
            "Anomaly notification skipped for job {} (owner no longer eligible)", event.jobId());
      }
    } catch (Exception e) {
      log.warn(
          "Failed to send SSE notification for anomaly event (job={}): {}",
          event.jobId(),
          e.getMessage());
    }

    // 감지된 이상을 함께 넘겨 리포트가 무엇 때문에 왔는지 설명하게 한다(WD-171). 이미 실행 중이면 조용히 건너뛴다(WD-778).
    try {
      startRun(event.jobId(), event.userId(), event);
    } catch (ProactiveJobAlreadyRunningException e) {
      log.info("Anomaly-triggered execution skipped for job {} (already running)", event.jobId());
      return;
    } catch (Exception e) {
      // 제출 거절(큐 가득) 등 — 슬롯은 startRun 이 이미 놓았다. 쿨다운은 남기지 않는다: 실행되지 않았으므로 다음 이상에서 다시 시도한다.
      log.warn(
          "Anomaly-triggered execution not submitted for job {}: {}",
          event.jobId(),
          e.getMessage());
      return;
    }
    // 쿨다운은 제출이 성공했을 때만 기록한다
    recordCooldown(event.jobId());
  }

  private boolean isInCooldown(Long jobId) {
    LocalDateTime lastExec = lastAnomalyExecution.get(jobId);
    if (lastExec == null) return false;

    int cooldownMinutes = getCooldownMinutes(jobId);
    return ProactiveTime.nowUtc().isBefore(lastExec.plusMinutes(cooldownMinutes));
  }

  private void recordCooldown(Long jobId) {
    lastAnomalyExecution.put(jobId, ProactiveTime.nowUtc());
  }

  private int getCooldownMinutes(Long jobId) {
    try {
      ProactiveJobResponse job = proactiveJobRepository.findById(jobId).orElse(null);
      if (job != null && job.config() != null) {
        Object anomalyConfig = job.config().get("anomaly");
        if (anomalyConfig instanceof Map<?, ?> anomalyMap) {
          Object cooldown = anomalyMap.get("cooldownMinutes");
          if (cooldown instanceof Number n) {
            return n.intValue();
          }
        }
      }
    } catch (Exception e) {
      log.debug("Failed to read cooldown config for job {}: {}", jobId, e.getMessage());
    }
    return 60; // 기본 쿨다운: 60분
  }
}
