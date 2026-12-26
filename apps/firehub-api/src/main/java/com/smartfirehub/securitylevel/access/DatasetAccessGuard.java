package com.smartfirehub.securitylevel.access;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.security.PermissionInterceptor;
import com.smartfirehub.global.util.SqlValidationUtils;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.pipeline.service.validator.PgLexicalAmbiguityCheck;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.proactive.service.ProactiveReportLevelRecorder;
import com.smartfirehub.securitylevel.ai.AiCall;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import com.smartfirehub.securitylevel.ai.PolicyBlockedException;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.AccessFacts;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.DeletedTable;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.StepDataset;
import com.smartfirehub.securitylevel.service.SecurityAuditRecorder;
import com.smartfirehub.securitylevel.service.SecurityAuditRecorder.AccessKind;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 데이터셋 열람 통제의 단일 진입점(스펙 §4.1). 판정은 {@link DatasetAccessPolicy} 에 위임하고, 이 클래스는 사실 조회와 결과 표현(404·SQL
 * 조각)만 맡는다.
 */
@Service
@RequiredArgsConstructor
public class DatasetAccessGuard {

  private final DatasetAccessRepository accessRepository;
  private final ClearanceResolver clearanceResolver;

  /** 거부 감사 기록기(보충 스펙 §3). 사용자 요청의 거부로 드러나는 require* 지점만 부른다 — 값 판정(check·checkSql)은 부르지 않는다. */
  private final SecurityAuditRecorder auditRecorder;

  /**
   * 현재 AI 문맥(S3 §4.3). 가시성 3-인자 조건·{@link #requireView(Clearance, long)}·대화형 {@link #checkSql} 이 이
   * 값을 읽어 AI(+SHARE) 정책을 함께 건다 — 호출처마다 AI 변형을 고르게 하면 하나만 빠져도 이름·행이 LLM 으로 샌다. 비AI 문맥(웹 JWT·배경
   * 작업)에서는 empty 라 기존 동작과 같다.
   */
  private final AiCallContext aiCallContext;

  /**
   * 테넌트 백엔드별 데이터 스키마·검증기(WD-77, 스펙 §5.0·§5.4). Tibero 테넌트의 SQL(파이프라인 SQL, 그리고 WD-76 부터 db-executor
   * 로 실행되는 대화형·분석·지표 SQL)은 이 빈이 주는 스키마({@code GENIA_T{id}})·Tibero 식별자 접기로 판정한다. MySQL 테넌트의 대화형
   * SQL(WD-1513)은 이 빈의 {@code queryValidator}·{@code queryDataSchema}(테넌트 database)로 판정한다 — PG 테넌트는
   * 이 빈을 거치지 않고 기존 PG 경로 그대로다.
   */
  private final PipelineDataSchema pipelineDataSchema;

  /**
   * 스마트 작업 리포트 등급 기록기(WD-198). 데이터셋 내용을 내주는 허용 지점(단건 VIEW·대화형 SQL·내보내기·다건 VIEW→AI)이 허용한 등급을 알린다 —
   * 스마트 작업 실행에 묶인 요청·범위가 아니면 기록기가 아무 일도 하지 않는다. 값 판정·목록 가시성(visibility)은 행 내용을 내주지 않으므로 알리지 않는다.
   */
  private final ProactiveReportLevelRecorder reportLevelRecorder;

  /**
   * 참조 테이블 추출 전용 인스턴스 — 스프링 빈이 아니다. 스키마 허용 여부는 이 인스턴스가 아니라 {@link #checkSql} 이 테넌트 data 스키마와 대조해
   * 판정한다(추출은 스키마를 거부하지 않는다).
   */
  private final SqlValidator sqlParser = SqlValidator.forAdhocDataSchemaQueries();

  /** "볼 수 없음·데이터셋 아님·없음" 을 구분하지 않는 단일 메시지(존재 은닉, 스펙 §2.5). */
  public static final String SQL_ACCESS_DENIED_MESSAGE =
      "쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.";

  /** VIEW 거부 코드 — 숨김·매핑 없음·없는 테이블·다른 스키마 모두 이 코드 하나다. 차트·대시보드가 거부 예외를 denied 로 바꿀 때도 쓴다. */
  public static final String SQL_ACCESS_DENIED_CODE = "DATASET_SQL_ACCESS_DENIED";

  /** 쓰기 하향 거부 코드(스펙 §4.1) — 읽기 집합보다 낮은 등급 데이터셋에 쓰는 SQL. */
  public static final String SQL_WRITE_DOWNGRADE_CODE = "SQL_WRITE_DOWNGRADE";

  /** 파이프라인 저장 검증이 {@code {{#N}}} 을 치환한 더미 테이블 이름(판단 사항 4). */
  private static final Pattern STEP_REF_PLACEHOLDER = Pattern.compile("step_ref_\\d+");

  /** 거부 상세 — 감사에만 쓴다. 응답·실행 이력에는 절대 싣지 않는다(존재 은닉, 스펙 §2.5). */
  public record DenialDetail(String reasonCode, Long datasetId, String tableName) {}

  /**
   * SQL 판정 결과 + 거부 상세 + (AI 차단이면) 상세 예외. {@link SqlAccessResult} 는 응답·실행 이력으로 나가므로 상세를 거기 싣지 않고 여기
   * 따로 둔다. 거부를 값으로 받았다가 나중에 던지는 호출부(애널리틱스 판정 토큰)와 {@link #requireSql} 이 차단 응답의 errors
   * 맵(action·levelName· policyKey)을 잃지 않게 blocked 를 함께 싣는다(흐름 A·B 통합 — 판정 결과 레코드는 이것 하나다).
   *
   * @param denial 거부 상세(감사 전용), 허용이면 null
   * @param blocked AI·공유 정책 차단이면 그 예외(result 는 같은 코드의 denied), 아니면 null
   * @param missingTables 살아 있는 참조는 모두 볼 수 있고 데이터셋이 없는 이름만 남아 거부됐을 때 그 이름들(WD-2043), 그 밖에는 빈 집합. 이름을
   *     응답·실행 이력에 싣기 전에 {@link #canSeeMissingTables} 를 반드시 거친다
   */
  public record SqlVerdict(
      SqlAccessResult result,
      DenialDetail denial,
      PolicyBlockedException blocked,
      Set<String> missingTables) {

    /** 없는 테이블 때문이 아닌 판정. */
    public SqlVerdict(SqlAccessResult result, DenialDetail denial, PolicyBlockedException blocked) {
      this(result, denial, blocked, Set.of());
    }

    /** AI 차단이 아닌 판정(허용·VIEW 계열·쓰기 하향 거부). */
    public SqlVerdict(SqlAccessResult result, DenialDetail denial) {
      this(result, denial, null);
    }
  }

  /**
   * 거부를 감사한다(보충 스펙 §3). 없는 데이터셋(LEVEL_UNKNOWN)은 거부가 아니라 "없음"이므로 남기지 않는다. 판정만 하는 값
   * 경로(check·checkSql) 는 이 메서드를 부르지 않는다 — 사용자 요청의 거부로 드러나는 지점(require*·게이트·실행기)만 부른다.
   */
  public void auditDenial(Clearance c, AccessDenialAction action, DenialDetail d) {
    if (d == null || "LEVEL_UNKNOWN".equals(d.reasonCode())) {
      return;
    }
    auditRecorder.recordDenial(c.userId(), action, d.reasonCode(), d.datasetId(), d.tableName());
  }

  /**
   * 목록 조건(visibleSql·visibility)으로만 걸러 내용을 돌려주는 경로(문서 청크 검색·검수 항목·지식그래프 읽기)가, 결과에 실린 데이터셋 id 를 스마트
   * 작업 리포트 등급 기록에 넘긴다(WD-198). 판정은 하지 않는다 — 실행에 묶인 요청이 아니면 아무 일도 하지 않는다.
   */
  public void noteReportReads(Collection<Long> datasetIds) {
    reportLevelRecorder.noteDatasetIds(datasetIds);
  }

  /** 현재 요청 사용자 기준 VIEW 강제. */
  public void requireView(long datasetId) {
    requireView(clearanceResolver.current(), datasetId);
  }

  /**
   * VIEW 강제. 볼 수 없으면 <b>존재하지 않는 데이터셋과 같은</b> 404 를 던진다(스펙 §2.5 존재 은닉) — 메시지 형식은 기존
   * DatasetNotFoundException 사용처와 바이트 단위로 같아야 한다.
   *
   * <p>가드 메서드에는 @Transactional 을 두지 않는다(판단 사항 19): 트랜잭션은 리포지토리가 보장하고, 가드가 던지는 예외가 호출자의 바깥 트랜잭션을
   * rollback-only 로 만들지 않게 한다.
   */
  public void requireView(Clearance c, long datasetId) {
    AccessFacts f = accessRepository.findFactsByDatasetIds(List.of(datasetId), c).get(datasetId);
    // 없는 데이터셋은 LEVEL_UNKNOWN — auditDenial 이 "없음"으로 보고 남기지 않는다.
    Decision d = viewDecision(c, f);
    if (!d.allowed()) {
      // 실제 사유는 감사에만 남긴다 — 응답은 "없음"과 같은 404 그대로.
      auditDenial(c, AccessDenialAction.VIEW, new DenialDetail(d.reasonCode(), datasetId, null));
      throw new DatasetNotFoundException();
    }
    // AI 대행 요청·AI 범위면 VIEW 통과 후에만 AI(+SHARE) 판정(스펙 §4.3). 볼 수 없는 데이터셋은 위에서 404 로 존재를 숨기고(스펙
    // §2.5), 볼 수 있는 것만 등급 이름이 실린 403 POLICY_BLOCKED 가 된다. 거부는 requireAiFacts 가 AI 동작으로 감사하고, 허용이면
    // 감사 등급 데이터셋의 AI 접근을 남긴다(스펙 §4.6 "AI 도구 접근").
    Optional<AiCall> ai = aiCallContext.current();
    if (ai.isPresent()) {
      requireAiFacts(c, f, ai.get());
      auditRecorder.recordAccess(c.userId(), AccessKind.AI, List.of(datasetId));
    }
    // 데이터셋 단위 경로(행 조회·행 검색·문서 청크·파일·/query 등)는 전부 이 VIEW 강제를 지난다(DatasetAccessInterceptor) — 스마트 작업
    // 실행
    // 중이면 그 등급을 리포트 등급에 넣는다(WD-198).
    reportLevelRecorder.noteRead(f.level());
  }

  /** 내보내기 엔드포인트 공통 권한 — exportAllowed 플래그는 이 권한까지 본다(UI 가 실제로 내려받을 수 있는가). */
  public static final String EXPORT_PERMISSION = "data:export";

  /** 쿼리 결과(여러 데이터셋) 내보내기 거부 문구 — 어느 데이터셋이 막혔는지 드러내지 않는다. */
  public static final String EXPORT_MULTI_MESSAGE = "쿼리가 참조하는 데이터 중 보안 등급 정책상 내보낼 수 없는 데이터가 있습니다.";

  /**
   * 쿼리 결과(여러 데이터셋) 내보내기 거부 응답 — levelName 없이 어느 데이터셋이 막혔는지 숨긴다. 가드와 쿼리 결과 내보내기 서비스가 같은 응답 형태를 쓰도록 한
   * 곳에서 만든다.
   */
  public static CodedApiException exportMultiBlocked() {
    return new CodedApiException(
        HttpStatus.FORBIDDEN,
        PolicyBlockedException.CODE,
        EXPORT_MULTI_MESSAGE,
        Map.of("action", "EXPORT", "policyKey", "export_policy"));
  }

  /** 현재 요청 사용자 기준 내보내기 강제. */
  public void requireExport(long datasetId) {
    requireExport(clearanceResolver.current(), datasetId);
  }

  /**
   * 내보내기 강제(스펙 §4.4). VIEW 거부는 존재 은닉 404(VIEW 로 감사), 정책 거부는 403 POLICY_BLOCKED(EXPORT 로 감사). 등급 이름은
   * VIEW 를 통과한 뒤에만 싣는다 — 사용자가 이미 볼 수 있는 정보다.
   *
   * <p>감사는 {@link SecurityAuditRecorder} 의 REQUIRES_NEW 로 남으므로 호출자 트랜잭션이 이 예외로 롤백돼도 거부 행은
   * 남는다(Review Focus 1).
   */
  public void requireExport(Clearance c, long datasetId) {
    AccessFacts f = accessRepository.findFactsByDatasetIds(List.of(datasetId), c).get(datasetId);
    if (f == null) {
      throw new DatasetNotFoundException();
    }
    Decision view = decide(c, f, DatasetAction.VIEW, null);
    if (!view.allowed()) {
      auditDenial(c, AccessDenialAction.VIEW, new DenialDetail(view.reasonCode(), datasetId, null));
      throw new DatasetNotFoundException();
    }
    Decision d = decide(c, f, DatasetAction.EXPORT, null);
    if (!d.allowed()) {
      auditDenial(
          c, AccessDenialAction.EXPORT, new DenialDetail(d.reasonCode(), datasetId, f.tableName()));
      String levelName = f.level().name();
      // 문구는 Global Constraints 바이트 지정 — PERMISSION 정책은 권한 안내, DENY 는 불가.
      String message =
          "EXPORT_PERMISSION_REQUIRED".equals(d.reasonCode())
              ? "'" + levelName + "' 등급 데이터를 내보내려면 제한 데이터 내보내기 권한이 필요합니다."
              : "'" + levelName + "' 등급 데이터는 내보낼 수 없습니다.";
      throw new CodedApiException(
          HttpStatus.FORBIDDEN,
          PolicyBlockedException.CODE,
          message,
          Map.of("action", "EXPORT", "levelName", levelName, "policyKey", "export_policy"));
    }
    reportLevelRecorder.noteRead(f.level());
  }

  /**
   * 파일 다운로드(presigned attachment) 강제 — 내보내기 엔드포인트와 달리 {@code @RequirePermission("data:export")} 가
   * 없는 경로(dataset:read)라 data:export 권한을 여기서 먼저 본다. 권한이 없으면 인터셉터와 같은 403, 있으면 {@link
   * #requireExport(Clearance, long)}.
   */
  public void requireExportDownload(long datasetId) {
    Clearance c = clearanceResolver.current();
    if (!c.permissions().contains(EXPORT_PERMISSION)) {
      throw new org.springframework.security.access.AccessDeniedException(
          PermissionInterceptor.missingPermissionMessage(EXPORT_PERMISSION));
    }
    requireExport(c, datasetId);
  }

  /**
   * 여러 데이터셋(쿼리 결과) 내보내기 강제 — 하나라도 막히면 403(등급 이름 없음, 첫 차단 데이터셋을 감사). VIEW 는 SQL 판정이 이미 했다.
   *
   * <p>errors 에 levelName 이 없다 — 어느 데이터셋이 막았는지 숨긴다(흐름 A 의 POLICY_BLOCKED 형태와 다름). 웹·ai-agent 의
   * policy-blocked 파서는 levelName 이 없으면 차단 표식이 아니라 일반 오류로 처리한다.
   */
  public void requireExportAll(Clearance c, Collection<Long> datasetIds) {
    Map<Long, AccessFacts> facts =
        datasetIds.isEmpty() ? Map.of() : accessRepository.findFactsByDatasetIds(datasetIds, c);
    for (Long id : datasetIds) {
      AccessFacts f = facts.get(id);
      Decision d =
          f == null
              ? Decision.deny("LEVEL_UNKNOWN", null, null)
              : decide(c, f, DatasetAction.EXPORT, null);
      if (!d.allowed()) {
        auditDenial(
            c,
            AccessDenialAction.EXPORT,
            new DenialDetail(d.reasonCode(), id, f == null ? null : f.tableName()));
        throw exportMultiBlocked();
      }
      reportLevelRecorder.noteRead(f.level());
    }
  }

  /**
   * 현재 요청 사용자(조회자) 기준 내보내기 가능 여부 — 응답 등급 요약의 export_policy 문자열로 판정한다. 등급 요약이 없으면
   * false(fail-closed). 웹이 다운로드 UI 를 숨기는 데 쓴다(UI 수준 — 서버 강제는 require*).
   */
  public boolean exportAllowedForCurrent(
      com.smartfirehub.securitylevel.dto.SecurityLevelSummary s) {
    if (s == null || s.exportPolicy() == null) {
      return false;
    }
    return exportAllowed(
        clearanceResolver.current(), LevelPolicy.ExportPolicy.valueOf(s.exportPolicy()));
  }

  /** 권한 AND 정책 — exportAllowedForCurrent 의 본문(data:export 권한 AND 등급 export_policy). */
  private static boolean exportAllowed(Clearance c, LevelPolicy.ExportPolicy p) {
    return c.permissions().contains(EXPORT_PERMISSION)
        && DatasetAccessPolicy.exportPolicyAllows(p, c.permissions());
  }

  /** 행위 판정. 데이터셋이 없으면 LEVEL_UNKNOWN 거부(존재 여부를 따로 드러내지 않는다). */
  public Decision check(
      Clearance c, long datasetId, DatasetAction action, ProviderHosting hosting) {
    AccessFacts f = accessRepository.findFactsByDatasetIds(List.of(datasetId), c).get(datasetId);
    if (f == null) {
      return Decision.deny("LEVEL_UNKNOWN", null, null);
    }
    return decide(c, f, action, hosting);
  }

  /**
   * 여러 데이터셋의 열람(VIEW) 판정을 한 번의 조회로 하고, 거부된 것만 입력 순서대로 돌려준다(WD-310 — 파이프라인 삭제가 함께 지울 임시 데이터셋을 미리 판정할
   * 때 id 마다 조회하지 않게). 없는 데이터셋은 {@link #check} 와 같이 LEVEL_UNKNOWN 거부다.
   */
  public Map<Long, Decision> viewDenials(Clearance c, Collection<Long> datasetIds) {
    if (datasetIds.isEmpty()) {
      return Map.of();
    }
    Map<Long, AccessFacts> facts = accessRepository.findFactsByDatasetIds(datasetIds, c);
    Map<Long, Decision> denied = new LinkedHashMap<>();
    for (Long id : datasetIds) {
      Decision d = viewDecision(c, facts.get(id));
      if (!d.allowed()) {
        denied.put(id, d);
      }
    }
    return denied;
  }

  /** 이미 읽은 사실로 판정(SQL 경로가 여러 데이터셋을 한 번에 읽은 뒤 쓴다). */
  Decision decide(Clearance c, AccessFacts f, DatasetAction action, ProviderHosting hosting) {
    return DatasetAccessPolicy.decide(
        new AccessInput(
            c.rank(),
            f.onAllowlist(),
            c.tenantAdmin(),
            f.level(),
            action,
            c.permissions(),
            hosting));
  }

  /** 지금 요청이 AI 대행·AI 범위 문맥인지 — 그 문맥이면 {@link #visibility()} 가 등급 AI 정책까지 캡처한다. */
  public boolean inAiCall() {
    return aiCallContext.current().isPresent();
  }

  /**
   * 현재 사용자의 목록 가시성 — 요청 자격 + 지금의 AI 문맥을 캡처한다. 리포지토리 구현이 DatasetRepository 이름 관례({@code
   * "dataset"."id"}, {@code "dataset"."security_level_id"}) 등으로 SQL 에 옮긴다.
   */
  public DatasetVisibility visibility() {
    return visibility(clearanceResolver.current());
  }

  /**
   * 명시 자격의 목록 가시성. 요청 사용자가 아니라 서비스 인자 userId 로 자격을 계산하는 호출부(저장 쿼리·대시보드 등)가 쓴다.
   *
   * <p>AI 대행 요청·AI 범위(배경)이면 이름·설명도 LLM 으로 가므로 AI(+SHARE) 정책까지 건다(스펙 §4.3 2행). 모든 가시성 호출처(목록·검색·
   * 스키마·태그·대시보드·저장 쿼리·검수·그래프 게이트)가 이 메서드를 거치므로 한 곳의 훅으로 전부 덮인다. AI 문맥은 <b>지금</b> 캡처한다 — 나중에 다른 AI
   * 범위 안에서 렌더해도 SQL 이 바뀌지 않게(호출 시점의 AI 문맥을 고정한다). 비AI 문맥에서는 aiCall 이 null 이라 VIEW 규칙과 같은 SQL 이다.
   */
  public DatasetVisibility visibility(Clearance c) {
    // null 자격을 "제한 없음"으로 흘려보내지 않는다(fail-closed) — 제한 없음은 DatasetVisibility.UNRESTRICTED 로만 명시한다.
    Objects.requireNonNull(c, "clearance");
    return new DatasetVisibility(c, aiCallContext.current().orElse(null));
  }

  /**
   * id 목록(AI_CLASSIFY 입력·SQL 읽기/쓰기 집합·온톨로지 출처)의 AI(+SHARE) 강제. 볼 수 없는 id 는 {@link
   * #requireDatasetReads} 와 같은 구분 불가 403(DATASET_SQL_ACCESS_DENIED), 볼 수 있으나 정책 위반이면 첫 위반의
   * POLICY_BLOCKED.
   */
  public void requireAiForDatasets(Clearance c, Collection<Long> datasetIds, AiCall call) {
    if (datasetIds.isEmpty()) {
      return;
    }
    if (datasetIds.stream().anyMatch(Objects::isNull)) {
      throw new CodedApiException(
          HttpStatus.FORBIDDEN, SQL_ACCESS_DENIED_CODE, SQL_ACCESS_DENIED_MESSAGE);
    }
    Map<Long, AccessFacts> facts = accessRepository.findFactsByDatasetIds(datasetIds, c);
    // VIEW 를 전부 먼저 확인한다 — 앞쪽 id 의 POLICY_BLOCKED(등급 이름)가 뒤쪽 숨김 id 의 거부보다 먼저 나가도 숨김 존재는 드러나지 않지만,
    // 응답이 입력 순서에 따라 달라지지 않게 VIEW 계열 거부를 우선한다.
    for (Long id : datasetIds) {
      Decision view = viewDecision(c, facts.get(id));
      if (!view.allowed()) {
        // 실제 사유(숨김·없음)는 감사에만 — 응답은 구분 불가 403. 없는 id 는 LEVEL_UNKNOWN 이라 남지 않는다.
        auditDenial(
            c, AccessDenialAction.DATASET_REFS, new DenialDetail(view.reasonCode(), id, null));
        throw new CodedApiException(
            HttpStatus.FORBIDDEN, SQL_ACCESS_DENIED_CODE, SQL_ACCESS_DENIED_MESSAGE);
      }
    }
    for (Long id : datasetIds) {
      requireAiFacts(c, facts.get(id), call);
    }
    // 허용이어도 접근 기록은 남기지 않는다 — 다건 판정은 저장·생성·실행 전 정책 확인이라 데이터가 이 자리에서 AI 로 가지 않는다(실제 전달은
    // requireView·SQL 관문이 AI 종류로 남긴다).
    // 리포트 등급(WD-198)은 남긴다 — 검수 근거(원문 청크)처럼 이 판정 뒤에 데이터셋 내용을 돌려주는 호출부가 있다(보수적).
    for (Long id : datasetIds) {
      reportLevelRecorder.noteRead(facts.get(id).level());
    }
  }

  /**
   * id 목록의 VIEW → AI(+SHARE) 강제 — {@link #requireAiForDatasets} 와 같되 VIEW 거부가 <b>존재하지 않는 데이터셋과 같은
   * 404</b>다 (단건 {@link #requireView} 와 같은 존재 은닉 계약을 쓰는 다건 입력 — 온톨로지 출처 등). 사실은 한 번에 읽는다(N+1 없음).
   *
   * <p>VIEW 를 전부 먼저 판정한다 — [볼 수 있으나 AI 불허, 숨김] 순서에서도 404 가 나가 응답이 입력 순서에 달라지지 않는다. 전부 볼 수 있을 때만 정책
   * 판정으로 넘어가므로 403 POLICY_BLOCKED 의 등급 이름은 이미 볼 수 있는 정보다. null id 는 호출부가 먼저 거른다.
   */
  public void requireViewThenAiForDatasets(Clearance c, Collection<Long> datasetIds, AiCall call) {
    if (datasetIds.isEmpty()) {
      return;
    }
    Map<Long, AccessFacts> facts = accessRepository.findFactsByDatasetIds(datasetIds, c);
    for (Long id : datasetIds) {
      Decision view = viewDecision(c, facts.get(id));
      if (!view.allowed()) {
        // 메시지는 requireView 의 404 와 바이트 단위로 같아야 한다(존재 은닉). 실제 사유는 VIEW 로 감사(requireView 와 같은 규칙).
        auditDenial(c, AccessDenialAction.VIEW, new DenialDetail(view.reasonCode(), id, null));
        throw new DatasetNotFoundException();
      }
    }
    for (Long id : datasetIds) {
      requireAiFacts(c, facts.get(id), call);
    }
    // 허용이어도 접근 기록은 남기지 않는다 — 다건 판정은 저장·생성·실행 전 정책 확인이라 데이터가 이 자리에서 AI 로 가지 않는다(실제 전달은
    // requireView·SQL 관문이 AI 종류로 남긴다).
    // 리포트 등급(WD-198)은 남긴다 — 온톨로지 출처처럼 이 판정 뒤에 그 데이터셋에서 파생된 그래프가 만들어지고 리포트로 이어질 수 있다(보수적).
    for (Long id : datasetIds) {
      reportLevelRecorder.noteRead(facts.get(id).level());
    }
  }

  /**
   * id 목록이 전부 VIEW + AI(+SHARE) 허용인가 — 예외 없이 값으로 답한다. 거부를 오류 응답이 아니라 원문 가림으로 바꾸는 호출부(파이프라인 실행 기록의
   * 원문 오류·로그 공개 판정)가 쓴다. 없는 id·null id·볼 수 없는 id 는 불허(fail-closed), 빈 목록은 허용(LLM 으로 갈 데이터셋 값이 없다).
   */
  public boolean checkAiForDatasets(Clearance c, Collection<Long> datasetIds, AiCall call) {
    if (datasetIds.isEmpty()) {
      return true;
    }
    if (datasetIds.stream().anyMatch(Objects::isNull)) {
      return false;
    }
    Map<Long, AccessFacts> facts = accessRepository.findFactsByDatasetIds(datasetIds, c);
    for (Long id : datasetIds) {
      AccessFacts f = facts.get(id);
      if (f == null || !decide(c, f, DatasetAction.VIEW, null).allowed()) {
        return false;
      }
      if (!decide(c, f, DatasetAction.AI, call.hosting()).allowed()) {
        return false;
      }
      if (call.share() && !decide(c, f, DatasetAction.SHARE, null).allowed()) {
        return false;
      }
    }
    return true;
  }

  /**
   * 이미 VIEW 를 통과한 사실에 AI·SHARE 를 강제한다. 위반이면 실제 사유(AI_EXTERNAL_DENIED·AI_DENIED·SHARE_DENIED)를 AI
   * 동작으로 감사한 뒤 던진다 — 강제(require*) 경로 전용. 값 판정(judgeSql·checkAiForDatasets)은 {@link #judgeAiFacts} 를
   * 써서 감사하지 않는다.
   */
  void requireAiFacts(Clearance c, AccessFacts f, AiCall call) {
    AiBlock b = judgeAiFacts(c, f, call);
    if (b != null) {
      auditDenial(
          c, AccessDenialAction.AI, new DenialDetail(b.reasonCode(), f.datasetId(), f.tableName()));
      throw b.exception();
    }
  }

  /**
   * AI·SHARE 정책 위반 — 응답으로 나갈 예외와 감사용 실제 사유를 함께 든다. 공유 목적 차단(SHARE_DENIED)도 AI 호출에서 생기므로 감사 동작은 AI
   * 하나다(사유로 구분).
   */
  private record AiBlock(PolicyBlockedException exception, String reasonCode) {}

  /** 이미 VIEW 를 통과한 사실의 AI(먼저)·SHARE 값 판정. 위반이면 첫 위반, 허용이면 null. 감사하지 않는다. */
  private AiBlock judgeAiFacts(Clearance c, AccessFacts f, AiCall call) {
    Decision ai = decide(c, f, DatasetAction.AI, call.hosting());
    if (!ai.allowed()) {
      return new AiBlock(
          new PolicyBlockedException(DatasetAction.AI, f.level().name(), ai.policyKey()),
          ai.reasonCode());
    }
    if (call.share()) {
      Decision share = decide(c, f, DatasetAction.SHARE, null);
      if (!share.allowed()) {
        return new AiBlock(
            new PolicyBlockedException(DatasetAction.SHARE, f.level().name(), share.policyKey()),
            share.reasonCode());
      }
    }
    return null;
  }

  /**
   * VIEW 판정 — 없는 데이터셋(f == null)은 LEVEL_UNKNOWN 거부(auditDenial 이 "없음"으로 보고 남기지 않는다). 단건·다건 VIEW 강제가
   * 같은 판정을 한 번만 계산해 허용 여부와 감사 사유에 함께 쓴다.
   */
  private Decision viewDecision(Clearance c, AccessFacts f) {
    return f == null
        ? Decision.deny("LEVEL_UNKNOWN", null, null)
        : decide(c, f, DatasetAction.VIEW, null);
  }

  /**
   * 감사 등급 접근 기록의 종류 — AI 대행 요청·AI 범위면 {@link AccessKind#AI}(결과가 LLM 으로 간다), 아니면 주어진 종류. SQL 관문처럼 같은
   * 경로를 웹과 AI 가 함께 쓰는 곳이 쓴다.
   */
  public AccessKind accessKind(AccessKind nonAi) {
    return aiCallContext.current().isPresent() ? AccessKind.AI : nonAi;
  }

  /**
   * SQL 이 아니라 <b>데이터셋 id 목록</b>을 직접 읽는 실행 지점(AI_CLASSIFY 스텝 입력)의 판정 — {@link #checkSql} 의 읽기 집합 규칙과
   * 같다: 전부 VIEW 여야 하고, 실효 등급은 최대 rank, 내보내기 허용은 전부의 EXPORT. 없는 id·null id·볼 수 없는 id 는 같은 거부(SQL 경로와
   * 같은 코드·메시지 — 실행 이력에 남는 문구로 숨김 데이터셋 존재를 구분할 수 없게).
   *
   * @return 빈 목록이면 허용 + 실효 등급 null(전파할 등급 없음)
   */
  public SqlAccessResult checkDatasetReads(Clearance c, Collection<Long> datasetIds) {
    return judgeDatasetReads(c, datasetIds).result();
  }

  /**
   * {@link #checkDatasetReads} 와 같은 판정 + 감사용 거부 상세. null·없는 id 는 LEVEL_UNKNOWN 상세라 {@link
   * #auditDenial} 이 남기지 않는다("없음"은 거부가 아니다).
   */
  private SqlVerdict judgeDatasetReads(Clearance c, Collection<Long> datasetIds) {
    if (datasetIds.stream().anyMatch(Objects::isNull)) {
      return deniedVerdict("LEVEL_UNKNOWN", null, null);
    }
    Map<Long, AccessFacts> facts =
        datasetIds.isEmpty() ? Map.of() : accessRepository.findFactsByDatasetIds(datasetIds, c);
    LevelPolicy effective = null;
    boolean exportAllowed = true;
    Set<Long> ids = new LinkedHashSet<>();
    for (Long id : datasetIds) {
      AccessFacts f = facts.get(id);
      if (f == null) {
        return deniedVerdict("LEVEL_UNKNOWN", id, null);
      }
      Decision d = decide(c, f, DatasetAction.VIEW, null);
      if (!d.allowed()) {
        return deniedVerdict(d.reasonCode(), id, null);
      }
      ids.add(id);
      if (effective == null || f.level().rank() > effective.rank()) {
        effective = f.level();
      }
      exportAllowed &= decide(c, f, DatasetAction.EXPORT, null).allowed();
    }
    return new SqlVerdict(
        new SqlAccessResult(true, null, null, effective, ids, Set.of(), exportAllowed), null);
  }

  /** {@link #checkDatasetReads} 를 강제한다 — 거부 시 403 {@link CodedApiException}(SQL 경로와 같은 코드·메시지). */
  public SqlAccessResult requireDatasetReads(Clearance c, Collection<Long> datasetIds) {
    SqlVerdict v = judgeDatasetReads(c, datasetIds);
    if (!v.result().allowed()) {
      auditDenial(c, AccessDenialAction.DATASET_REFS, v.denial());
      throw new CodedApiException(HttpStatus.FORBIDDEN, v.result().code(), v.result().message());
    }
    return v.result();
  }

  /**
   * SQL 참조 테이블 판정을 강제한다. 거부 시 403 {@link CodedApiException}(코드는 {@link SqlAccessResult#code()}). 파싱
   * 실패·빈 SQL·SELECT/DML 외 문장은 UnsafeSqlException(400) 이 그대로 올라간다.
   */
  public SqlAccessResult requireSql(Clearance c, String sql, SqlAccessMode mode) {
    SqlVerdict v = judgeSql(c, sql, mode);
    // AI 차단은 상세(action·levelName·policyKey)가 실린 원래 예외로 던진다 — 값 결과만으로는 errors 맵을 잃는다. 실제 사유는 AI
    // 동작으로 감사한다(값 판정 judgeSql 은 감사하지 않으므로 던지는 여기서).
    if (v.blocked() != null) {
      auditDenial(c, AccessDenialAction.AI, v.denial());
      throw v.blocked();
    }
    if (!v.result().allowed()) {
      // 대화형(애드혹·데이터셋 /query·메트릭)은 SQL, 파이프라인 저장·실행은 PIPELINE 으로 구분해 남긴다.
      auditDenial(
          c,
          mode.interactiveRules() ? AccessDenialAction.SQL : AccessDenialAction.PIPELINE,
          v.denial());
      // 실행 오류만, 없는 테이블만 남았고 그 이름을 볼 수 있던 자격일 때 무엇이 없는지 알려 준다(WD-2043) — 저장 403·대화형 응답은
      // 그대로다(존재 은닉). 상태·코드·감사는 바뀌지 않는다.
      String message = v.result().message();
      if (mode == SqlAccessMode.PIPELINE_RUN && canSeeMissingTables(c, v.missingTables())) {
        message = missingTablesMessage(v.missingTables());
      }
      throw new CodedApiException(HttpStatus.FORBIDDEN, v.result().code(), message);
    }
    return v.result();
  }

  /** 스텝 실행이 다룬 데이터셋 기록(WD-2065) — 게이트가 생성자를 바꾸지 않고 저장소에 닿게 하는 위임. 의미는 저장소 메서드와 같다. */
  public void recordStepDatasets(long stepExecutionId, Collection<Long> datasetIds) {
    accessRepository.recordStepDatasets(stepExecutionId, datasetIds);
  }

  /** 실행 기록 조회 위임(WD-2065) — 실행당 한 번 부른다. 의미는 저장소 메서드와 같다(기록 없는 스텝 실행은 키가 없다). */
  public Map<Long, List<StepDataset>> stepDatasets(long executionId) {
    return accessRepository.findStepDatasets(executionId);
  }

  /**
   * 스텝 실행 기록 가운데 조회자가 볼 수 없는 것(WD-2065). 옛 오류·로그는 그 실행이 다룬 데이터셋으로 판정한다. 사실과 삭제 기록은 전체를 한 번에 읽는다.
   *
   * <p>살아 있는 id 는 지금 등급·허용 목록의 VIEW 판정이다. 지워진 id 는(같은 이름이 다시 생겨도 id 가 다르면 지워진 것) 기록 등급과 같은 이름의 삭제
   * 기록 등급을 전부 통과해야 보인다(가장 엄한 쪽). superseded 기록(다시 채워지며 열람 범위가 넓어진 TEMP)도 그때 내용이 없으므로 지워진 것으로 판정하되,
   * id 가 살아 있으면 지금 판정도 함께 통과해야 한다 — 표시가 넓히는 쪽으로 작용하지 않게. 지운 데이터셋의 허용 목록은 남지 않으므로 허용 목록에 없는 것으로 보고,
   * 등급이 뒤에 지워져 모르면 테넌트 관리자만 본다. 삭제 기록이 없으면(TEMP) 기록 등급만 본다.
   *
   * <p>AI 대행 요청({@code ai})이면 원문이 LLM 으로 가므로 AI(+SHARE) 허용도 요구한다. 지워졌거나 superseded 인 것은 그때 내용의 AI
   * 노출 정책을 알 수 없어 언제나 숨긴다.
   */
  public Set<StepDataset> hiddenStepDatasets(
      Clearance viewer, Collection<StepDataset> records, Optional<AiCall> ai) {
    if (records.isEmpty()) {
      return Set.of();
    }
    Set<Long> ids = new LinkedHashSet<>();
    records.forEach(r -> ids.add(r.datasetId()));
    Map<Long, AccessFacts> facts = accessRepository.findFactsByDatasetIds(ids, viewer);
    Predicate<StepDataset> gone = r -> r.superseded() || !facts.containsKey(r.datasetId());
    Set<String> goneNames = new LinkedHashSet<>();
    records.stream().filter(gone).forEach(r -> goneNames.add(r.tableName()));
    Map<String, List<DeletedTable>> deleted =
        goneNames.isEmpty() ? Map.of() : accessRepository.findDeletedTables(goneNames);
    Set<StepDataset> hidden = new LinkedHashSet<>();
    for (StepDataset r : records) {
      AccessFacts f = facts.get(r.datasetId());
      boolean visible =
          (f == null || decide(viewer, f, DatasetAction.VIEW, null).allowed())
              && (!gone.test(r)
                  || canViewDeletedLevel(viewer, r.level())
                      && deleted.getOrDefault(r.tableName(), List.of()).stream()
                          .allMatch(d -> canViewDeletedLevel(viewer, d.level())))
              && (ai.isEmpty() || !gone.test(r) && judgeAiFacts(viewer, f, ai.get()) == null);
      if (!visible) {
        hidden.add(r);
      }
    }
    return hidden;
  }

  /** 지워진 데이터셋에 남은 등급을 볼 수 있는가. 허용 목록은 남지 않으므로 없는 것으로 보고, 등급이 뒤에 지워져 모르면(null) 테넌트 관리자만이다. */
  private static boolean canViewDeletedLevel(Clearance c, LevelPolicy level) {
    return level == null
        ? c.tenantAdmin()
        : DatasetAccessPolicy.canView(c.rank(), false, c.tenantAdmin(), level);
  }

  /**
   * 없는 테이블의 이름(과 그 이름이 든 SQL)을 이 자격에게 보여도 되는가(WD-2043). 지울 때 남긴 (이름, 당시 등급) 기록으로 판정한다. 기록이 없거나 등급이
   * 뒤에 지워져 모르면 관리자만이고, 같은 이름의 기록이 여럿이면 전부 통과해야 한다(가장 엄한 쪽). 지운 데이터셋의 허용 목록은 남지 않으므로 허용 목록에 없는 것으로
   * 본다. 빈 목록은 false — 없는 테이블 때문이 아닌 거부까지 풀지 않게 한다(fail-closed).
   *
   * <p>살아 있는 데이터셋은 보지 않고 삭제 기록만 본다 — {@link SqlVerdict#missingTables} 처럼 데이터셋이 없는 이름이나, 저장된 오류에서 뽑은
   * 이름({@link #missingTableNamesIn} — 같은 이름이 다시 생겼어도 옛 등급을 요구해야 한다)만 넘긴다.
   */
  public boolean canSeeMissingTables(Clearance c, Collection<String> tableNames) {
    if (tableNames.isEmpty()) {
      return false;
    }
    Map<String, List<DeletedTable>> deleted = accessRepository.findDeletedTables(tableNames);
    for (String name : tableNames) {
      List<DeletedTable> records = deleted.getOrDefault(name, List.of());
      if (records.isEmpty() && !c.tenantAdmin()) {
        return false;
      }
      for (DeletedTable record : records) {
        if (!canViewDeletedLevel(c, record.level())) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * {@link #missingTablesMessage} 의 고정 앞부분 — {@link #missingTableNamesIn} 이 이 문구를 알아보는 표지다. 이미 저장된
   * 실행 오류도 이 표지로 가리므로, 문구를 바꾸면 옛 표지도 계속 알아보게 해야 한다(아니면 옛 기록의 이름이 드러난다).
   */
  private static final String MISSING_TABLES_PREFIX = "SQL 이 참조하는 테이블의 데이터셋을 찾을 수 없습니다: ";

  /** {@link #missingTablesMessage} 의 고정 뒷부분 — 이름 목록이 끝나는 자리를 알려 준다. */
  private static final String MISSING_TABLES_SUFFIX = ". 데이터셋이 삭제되었는지 확인하고 스텝 SQL 을 고쳐 주세요.";

  private static final String MISSING_TABLES_SEPARATOR = ", ";

  /** 없는 테이블 때문에 실행이 막혔을 때의 오류 문구. 이름은 자연 순서로 잇는다. */
  public static String missingTablesMessage(Collection<String> tableNames) {
    return MISSING_TABLES_PREFIX
        + String.join(MISSING_TABLES_SEPARATOR, new TreeSet<>(tableNames))
        + MISSING_TABLES_SUFFIX;
  }

  /**
   * 저장된 실행 오류·로그에 {@link #missingTablesMessage} 문구가 들어 있으면 거기 실린 테이블 이름을 뽑는다(WD-2043). 저장본을 다시 읽는
   * 쪽이 지금의 스텝 SQL 과 무관하게 그 이름을 볼 자격을 따지기 위한 것이다. 앞뒤에 다른 말이 감싸여 있어도 찾는다.
   *
   * @return 이 문구가 없으면 빈 Optional. 문구는 있는데 이름을 뽑지 못하면(뒷부분이 잘림 등) 빈 집합 — 호출자는 관리자에게만 보여야
   *     한다(fail-closed)
   */
  public static Optional<Set<String>> missingTableNamesIn(String text) {
    int prefix = text == null ? -1 : text.indexOf(MISSING_TABLES_PREFIX);
    if (prefix < 0) {
      return Optional.empty();
    }
    int from = prefix + MISSING_TABLES_PREFIX.length();
    int to = text.lastIndexOf(MISSING_TABLES_SUFFIX);
    if (to <= from) {
      return Optional.of(Set.of());
    }
    Set<String> names =
        new LinkedHashSet<>(List.of(text.substring(from, to).split(MISSING_TABLES_SEPARATOR, -1)));
    return Optional.of(names.stream().anyMatch(String::isBlank) ? Set.of() : names);
  }

  /**
   * 참조 테이블 → 데이터셋 매핑 → 판정(스펙 §4.1). 거부를 값으로 돌려준다(차트가 {@code denied} 로 쓴다).
   *
   * <p>fail-closed: 다른 스키마, 데이터셋에 매핑되지 않는 data 스키마 테이블(stg_import_* 등), 없는 테이블은 전부 "볼 수 없음"과 같은
   * 코드·메시지다 — 응답으로 숨김 데이터셋의 존재를 추측할 수 없게(존재 은닉). 쓰기 대상(INSERT/UPDATE/DELETE)도 VIEW 를 요구한다 —
   * UPDATE/DELETE 대상은 WHERE·RETURNING 으로 읽히고, 쓰기만 허용하면 존재를 탐지하는 경로가 된다.
   *
   * <p>파싱(referencedTables)을 DB 접근보다 먼저 한다 — 파싱 예외를 잡아 계속 진행하는 호출자(차트·메트릭)의 트랜잭션이 오염되지 않게.
   *
   * <p><b>받은 문자열을 그대로 판정한다(주석 정규화 없음).</b> WD-563 전의 정규식 주석 제거({@code
   * SqlValidationUtils.stripAndValidate})는 리터럴 안의 {@code /*}·{@code --} 를 주석으로 오인해 그 사이의 테이블 참조를
   * 지웠다(실측 우회: {@code ... WHERE b = '/*' OR EXISTS (SELECT 1 FROM hidden) OR b = '*}{@code /'}). 끝
   * 세미콜론만 뗀다. 단 JSqlParser 의 어휘 규칙도 PG 와 완전히 같지 않다 — 중첩 블록 주석, 백슬래시가 든 E 문자열, 태그 달러 인용 등에서 주석·문자열
   * 경계를 다르게 자른다. 그래서 파싱 전에 받은 문자열 그대로 {@link PgLexicalAmbiguityCheck#requireUnambiguous} 로 그런 표기를
   * 거부한다 (fail-closed, 400). 멀티 스테이트먼트는 파서가 거부한다.
   *
   * <p><b>전제(호출자 계약):</b> 호출자는 <b>실행할 바로 그 문자열</b>을 넘겨야 하고, 같은 문자열에 {@code SqlValidator.validate} 를
   * 실행해야 한다 — 다른 문자열을 실행하면 판정이 본 테이블과 실행되는 테이블이 달라질 수 있고, validate 없이 쓰면 함수·타입 경유 참조(query_to_xml
   * 등)를 못 본다.
   */
  public SqlAccessResult checkSql(Clearance c, String sql, SqlAccessMode mode) {
    return judgeSql(c, sql, mode).result();
  }

  /**
   * {@link #checkSql} 과 같은 판정 + 감사용 거부 상세 + (AI 차단이면) 상세 예외. 규칙·순서·메시지는 checkSql Javadoc 그대로다 —
   * 응답으로 나가는 {@link SqlAccessResult} 는 거부 사유를 구분하지 않고, 상세(실제 사유·테이블·데이터셋)는 {@link DenialDetail} 에만
   * 싣는다.
   */
  public SqlVerdict judgeSql(Clearance c, String sql, SqlAccessMode mode) {
    ViewScan scan = scanViewable(c, sql, mode, false);
    if (scan.denied() != null) {
      return scan.denied();
    }
    Set<String> readNames = scan.readNames();
    Set<String> writeNames = scan.writeNames();
    Set<String> all = scan.all();
    Map<String, AccessFacts> facts = scan.facts();

    // 2-1) AI 대행 대화형 SQL(MCP 쿼리·차트·대시보드 위젯): 결과가 LLM 으로 가므로 읽기·쓰기 대상 전부 AI(+SHARE). VIEW 를 전부 통과한
    //      뒤에만 오므로 숨김 테이블은 위의 구분 불가 거부가 먼저다(존재 은닉). 파이프라인 모드는 제외 — 파이프라인 SQL 은 LLM 으로 가지 않고,
    //      AI_CLASSIFY 는 분류 공급자 호스팅으로 호출부가 따로 판정한다.
    // INTERACTIVE_SAVE(저장 쿼리 저장, WD-409)는 의도적으로 제외한다 — 저장은 데이터를 읽지 않아 LLM 으로 가는 행이 없다.
    if (mode == SqlAccessMode.INTERACTIVE) {
      Optional<AiCall> ai = aiCallContext.current();
      if (ai.isPresent()) {
        for (String name : all) {
          AccessFacts f = facts.get(name);
          AiBlock b = judgeAiFacts(c, f, ai.get());
          if (b != null) {
            // 값 판정 — 감사는 이 결과를 던지는 지점(requireSql·executeJudgedAnalytics)이 denial 로 한다.
            return new SqlVerdict(
                SqlAccessResult.denied(PolicyBlockedException.CODE, b.exception().getMessage()),
                new DenialDetail(b.reasonCode(), f.datasetId(), name),
                b.exception());
          }
        }
      }
    }

    // 3) 실효 등급 = 읽기 집합의 최대 rank. 내보내기 허용은 읽기·쓰기 대상 전부의 EXPORT 판정 —
    //    UPDATE/DELETE ... RETURNING 은 쓰기 대상 행을 그대로 돌려주므로 쓰기 대상도 내보내기 판정에 넣는다.
    LevelPolicy effective = null;
    boolean exportAllowed = true;
    Set<Long> readIds = new LinkedHashSet<>();
    for (String name : readNames) {
      AccessFacts f = facts.get(name);
      readIds.add(f.datasetId());
      if (effective == null || f.level().rank() > effective.rank()) {
        effective = f.level();
      }
      exportAllowed &= decide(c, f, DatasetAction.EXPORT, null).allowed();
    }
    Set<Long> writeIds = new LinkedHashSet<>();
    for (String name : writeNames) {
      AccessFacts f = facts.get(name);
      writeIds.add(f.datasetId());
      exportAllowed &= decide(c, f, DatasetAction.EXPORT, null).allowed();
      // 4) 쓰기 하향 금지(스펙 §4.1)는 대화형 SQL 만. 파이프라인 실행은 게이트가 쓰기 대상을 자동 상향한다(§4.5), 저장은 VIEW 만
      //    본다(판단 사항 4). VIEW 를 모두 통과한 뒤에만 오는 분기라 메시지의 등급 이름은 사용자가 이미 볼 수 있는 정보다.
      if (mode.interactiveRules() && effective != null && f.level().rank() < effective.rank()) {
        return new SqlVerdict(
            SqlAccessResult.denied(
                SQL_WRITE_DOWNGRADE_CODE, "'" + effective.name() + "' 데이터를 더 낮은 등급 데이터셋에 쓸 수 없습니다"),
            new DenialDetail(SQL_WRITE_DOWNGRADE_CODE, f.datasetId(), name));
      }
    }
    // 대화형 SQL(MCP 쿼리·분석 쿼리·차트·대시보드 위젯·데이터셋 /query)은 결과 행이 호출자에게 간다 — 스마트 작업 실행 중이면 읽기·쓰기 대상
    // (RETURNING 으로 쓰기 대상 행도 돌려줄 수 있다) 전부의 등급을 리포트 등급에 넣는다(WD-198). 파이프라인 모드는 결과가 호출자에게 가지 않는다.
    // INTERACTIVE_SAVE(저장 쿼리 저장, WD-409)는 의도적으로 제외한다 — 읽은 데이터가 없으니 리포트 등급을 올리지 않는다.
    if (mode == SqlAccessMode.INTERACTIVE) {
      for (String name : all) {
        reportLevelRecorder.noteRead(facts.get(name).level());
      }
    }
    return new SqlVerdict(
        new SqlAccessResult(true, null, null, effective, readIds, writeIds, exportAllowed), null);
  }

  /**
   * {@link #judgeSql} 과 {@link #canViewSqlReferences} 가 함께 쓰는 1~2단계 — 어휘 검사·참조 추출·스키마 검사·VIEW 판정. 두
   * 판정의 열람 규칙이 갈라지지 않게 한 곳에 둔다. 거부면 {@link ViewScan#denied} 가 채워진다.
   *
   * @param viewOnly 열람 전용 판정이면 true — Tibero 미한정 이름을 400 으로 막지도, 백스톱으로 거부하지도 않고 테넌트 데이터 스키마의 이름으로
   *     보고 매핑·VIEW 판정한다(실행 판정은 읽기 전용 세션이 미한정 이름을 다른 스키마로 해석해 막지만, 이미 실행된 SQL 을 보는 이력 열람에는 해당이 없다)
   */
  private ViewScan scanViewable(Clearance c, String sql, SqlAccessMode mode, boolean viewOnly) {
    if (sql == null || sql.isBlank()) {
      throw new UnsafeSqlException("SQL 이 비어 있습니다.");
    }
    // 판정은 SQL 이 실행될 곳의 규칙을 따른다(§5.4). Tibero 테넌트의 SQL 은 모드와 무관하게 Tibero 에서 실행된다.
    // 파이프라인 SQL 단계(PIPELINE_SAVE·PIPELINE_RUN)는 러너가, 대화형·분석·지표 SQL(INTERACTIVE)은 WD-76 부터
    // 관문 뒤 세 진입점(분석 실행·데이터셋 화면·지표 수집)이 db-executor 읽기 전용 조회로 실행한다. 그래서 Tibero 어휘 규칙과
    // 테넌트 스키마(GENIA_T{id})로 판정해야 한다 — PG 규칙(data_t{id})으로 보면 판정이 본 스키마와 실행되는 스키마가 갈라진다.
    // 전제: Tibero 테넌트의 INTERACTIVE 판정 뒤 실행은 반드시 그 세 진입점의 Tibero 분기로 간다. PG 에서 실행하는 INTERACTIVE
    // 호출자가 새로 생기면 이 판정은 안전하지 않다(PG 어휘 검사를 건너뛴 판정으로 PG 에서 실행된다).
    // PG 테넌트는 모드와 무관하게 PG 규칙 그대로다.
    boolean tibero = pipelineDataSchema.isTibero();
    // MySQL 테넌트의 SQL 은 모드와 무관하게 MySQL 에서 실행된다 — 대화형(INTERACTIVE·INTERACTIVE_SAVE, 열람 전용 판정
    // 포함, WD-1513)은 api 가 테넌트 RO 연결로(MysqlQueryService) 실행하고, 파이프라인(PIPELINE_*, WD-1516)은 러너가 MySQL
    // 스텝 방언(MySqlStepDialect)으로 db-executor·api 의 MySQL 연결에서 실행한다. 그래서 MySQL 어휘 규칙·MySQL 검증기·테넌트
    // database(GENIA_T{id})로 판정한다. 파이프라인 모드를 PG 규칙으로 두면 판정이 본 스키마(data_t{id})와 실행될
    // 스키마(GENIA_T{id})가 갈린다.
    // 저장 검증의 {{#N}} 더미(step_ref_N)도 같은 한정 이름(`GENIA_T{id}`.`step_ref_N`)으로 만들어져 아래 collect 가 건너뛴다.
    boolean mysql = pipelineDataSchema.isMysql();
    Set<String> readNames = new LinkedHashSet<>();
    Set<String> writeNames = new LinkedHashSet<>();
    // 어휘 검사: 받은 문자열 그대로 먼저 거부한다(위 Javadoc). PG 는 PG·JSqlParser 어휘가 갈리는 표기, Tibero 는 Tibero 어휘 규칙(대체
    // 따옴표·닫히지 않은 리터럴·JSqlParser 전용 표기 — SqlValidator#requireTiberoLexicallyUnambiguous)이다.
    // MySQL 은 MySQL 어휘 규칙(큰따옴표·# 주석·버전 주석 등 —
    // MysqlSqlGuard#requireLexicallyUnambiguous)이고, 거부는 Tibero 와 같은 400 경로다.
    if (tibero) {
      SqlValidator.requireTiberoLexicallyUnambiguous(sql);
    } else if (mysql) {
      SqlValidator.requireMysqlLexicallyUnambiguous(sql);
    } else {
      PgLexicalAmbiguityCheck.requireUnambiguous(sql);
    }
    // 끝 세미콜론(뒤 공백 포함)만 뗀다 — 그 외 정규화는 판정 문자열과 실행 문자열을 어긋나게 한다(위 Javadoc).
    String exact = SqlValidationUtils.removeTrailingSemicolon(sql.strip());
    // 참조 추출·데이터 스키마도 실행될 곳의 규칙을 따른다 — Tibero 는 테넌트 Tibero 검증기(따옴표 없으면 대문자 접기)·GENIA_T{id}.
    SqlValidator tiberoValidator = tibero ? pipelineDataSchema.validator() : null;
    // 참조 추출 파서 선택(스펙 §4.2: 판정 파서 = 실행 검증 파서). Tibero 는 모드와 무관하게 Tibero 검증기, PG 는 대화형(INTERACTIVE)만
    // 대화형 파서(sqlParser)로 두고, PG 파이프라인 모드(PIPELINE_SAVE·PIPELINE_RUN)는 실행 때 쓰는 파이프라인 검증기로 참조를 뽑는다.
    // 판정이 허용한 SQL 을 실행 검증기가 다르게 해석하면 판정과 실행의 참조 집합이 갈라지기 때문이다. 미한정 이름은 여기서 거부하지 않는다 —
    // referencedTables 는 스키마 null 로 돌려줄 뿐이고, 실행 시점의 validate 가 같은 400(UnsafeSqlException)으로 거부한다.
    SqlValidator.ReferencedTables refs;
    if (tibero) {
      refs = tiberoValidator.referencedTables(exact);
    } else if (mysql) {
      // MySQL 은 실행 경로(MysqlQueryService)가 validate 하는 것과 같은 테넌트 MySQL 검증기 —
      // 백틱만 벗기고 대소문자는 그대로 둔다.
      refs = pipelineDataSchema.queryValidator().referencedTables(exact);
    } else if (mode.interactiveRules()) {
      refs = sqlParser.referencedTables(exact);
    } else {
      refs = pipelineDataSchema.validator().referencedTables(exact);
    }
    // Tibero 대화형(WD-76)은 읽기 전용 계정 세션에서 실행돼 미한정 이름이 테넌트 스키마로 해석되지 않는다. 이는 등급 거부가 아니라 문법
    // 요구라 403 이 아니라 실행 경로 검증기와 같은 문구의 UnsafeSqlException(400)으로 거부한다 — 숨김·허용 테이블에 똑같이 나오므로
    // 존재를 드러내지 않고, 감사(거부 기록)에도 남지 않는다(requireSql 은 판정 거부만 감사한다). 미한정 DUAL 은 통과.
    // 던져지는 TiberoUnqualifiedTableException 하위 타입은 그대로 전파한다(지표 SQL 저장 선검사가 구분한다).
    if (tibero && !viewOnly && mode.interactiveRules()) {
      tiberoValidator.requireQualifiedTables(exact);
    }
    // 테넌트 데이터 스키마 이름 — current() 가 백엔드에 맞는 값을 낸다: PG 는 data_t{id}, Tibero 와 MySQL 은 GENIA_T{id}
    // (MySQL 은 테넌트 database 이름). queryDataSchema() 도 current() 에 위임하는 같은 값이다.
    String dataSchema = pipelineDataSchema.current();

    // 1) 스키마 검사 + 이름 수집. 다른 스키마 참조는 매핑을 볼 것도 없이 거부.
    for (SqlValidator.TableName t : refs.reads()) {
      SqlVerdict denied = collect(t, dataSchema, mode, readNames, tibero, false, viewOnly);
      if (denied != null) {
        return ViewScan.denied(denied);
      }
    }
    for (SqlValidator.TableName t : refs.writes()) {
      SqlVerdict denied = collect(t, dataSchema, mode, writeNames, tibero, true, viewOnly);
      if (denied != null) {
        return ViewScan.denied(denied);
      }
    }

    // 2) 읽기 ∪ 쓰기 전부 VIEW 판정. 데이터셋에 매핑되지 않는 이름(f == null)도 같은 거부 — fail-closed.
    //    매핑 없는 이름은 모아 두고 끝까지 돈다(WD-2043) — 못 보는 데이터셋이 하나라도 있으면 그 거부가 먼저여야 한다.
    Set<String> all = new HashSet<>(readNames);
    all.addAll(writeNames);
    Map<String, AccessFacts> facts = accessRepository.findFactsByTableNames(all, c);
    TreeSet<String> missing = new TreeSet<>();
    for (String name : all) {
      AccessFacts f = facts.get(name);
      if (f == null) {
        missing.add(name);
        continue;
      }
      Decision d = decide(c, f, DatasetAction.VIEW, null);
      if (!d.allowed()) {
        return ViewScan.denied(deniedVerdict(d.reasonCode(), f.datasetId(), name));
      }
    }
    if (!missing.isEmpty()) {
      // 응답은 다른 VIEW 거부와 같고, 없는 이름들만 따로 싣는다. 감사 상세는 정렬 첫 이름.
      return ViewScan.denied(
          new SqlVerdict(
              accessDenied(),
              new DenialDetail("SQL_UNMAPPED_TABLE", null, missing.first()),
              null,
              missing));
    }
    return new ViewScan(null, readNames, writeNames, all, facts);
  }

  /** {@link #scanViewable} 결과 — 거부 판정(있으면 나머지는 null) 또는 읽기·쓰기 이름과 매핑 사실. */
  private record ViewScan(
      SqlVerdict denied,
      Set<String> readNames,
      Set<String> writeNames,
      Set<String> all,
      Map<String, AccessFacts> facts) {
    static ViewScan denied(SqlVerdict v) {
      return new ViewScan(v, null, null, null, null);
    }
  }

  /**
   * 이 자격이 SQL 이 참조하는 테이블(읽기·쓰기 대상 전부)을 모두 열람(VIEW)할 수 있는지 값으로만 묻는다(WD-1409) — 쿼리 이력이 행마다 SQL 텍스트를
   * 보여 줄지 정하는 데 쓴다. 실행 판정({@link #judgeSql})의 어휘 검사·참조 추출·스키마 검사·VIEW 규칙만 따르고, AI 정책·쓰기 하향 금지·리포트
   * 등급 기록(noteRead)·감사는 하지 않는다. Tibero 미한정 이름은 막지 않고 테넌트 데이터 스키마의 이름으로 보고 판정한다. 이력은 과거에 실행된 SQL 을
   * 훑는 열람이라, 실행 규칙(하향 DML 거부 등)으로 가리면 두 데이터셋을 다 볼 수 있는 사람의 이력까지 가려진다. 파서는 대화형 파서(PG {@code
   * sqlParser}, Tibero 테넌트 검증기)다. 빈 SQL·어휘/파싱 예외({@link UnsafeSqlException}·SQL 쿼리 예외)는 던진다 — 호출자가
   * 가림으로 처리한다.
   */
  public boolean canViewSqlReferences(Clearance c, String sql) {
    return scanViewable(c, sql, SqlAccessMode.INTERACTIVE_SAVE, true).denied() == null;
  }

  /** VIEW 계열 거부 — 사유(숨김·매핑 없음·없는 테이블·다른 스키마)를 구분하지 않는 단일 결과. */
  private static SqlAccessResult accessDenied() {
    return SqlAccessResult.denied(SQL_ACCESS_DENIED_CODE, SQL_ACCESS_DENIED_MESSAGE);
  }

  /** VIEW 계열 거부 판정 — 응답은 구분 불가 단일 결과, 실제 사유·대상은 감사용 상세에만. */
  private static SqlVerdict deniedVerdict(String reason, Long datasetId, String tableName) {
    return new SqlVerdict(accessDenied(), new DenialDetail(reason, datasetId, tableName));
  }

  /**
   * 참조 하나의 스키마 검사 + 메타데이터 이름 수집. 거부면 그 판정을, 통과면 null 을 돌려준다.
   *
   * <ul>
   *   <li>스키마: 테넌트 데이터 스키마가 아닌 한정 이름이면 거부. 이름은 접기(PG 소문자·Tibero 대문자)가 끝난 값이라 바이트 비교한다 — PG 에서 인용된
   *       대문자 {@code "DATA_T1"}, Tibero 에서 인용 소문자 {@code "genia_t5"} 는 다른 스키마다. 미한정 이름은 데이터 스키마
   *       이름으로 보고 매핑 단계에 맡긴다 — 다른 스키마로 해석될 미한정 이름(public 테이블 등)은 데이터셋 매핑이 없어 어차피 거부된다.
   *   <li>Tibero 이름({@code tibero}, WD-77 스펙 §5.0·§5.4): 테이블 물리명은 메타데이터 이름의 대문자이므로 소문자로 되돌려 데이터셋
   *       매핑에 넘긴다. 소문자가 섞인 인용 이름은 우리 테이블일 수 없어 매핑 없음으로 거부한다. 미한정 {@code DUAL} 은 읽기면 시스템 의사 테이블이라
   *       판정에서 빼고(데이터셋이 아니다 — {@code dual} 데이터셋 이름은 {@code TiberoNames.validateUserName} 이 막는다), 쓰기
   *       대상이면 정당한 용도가 없어 거부한다. 한정된 {@code genia_t5.dual} 은 일반 테이블처럼 판정한다. 대화형(INTERACTIVE, WD-76)의
   *       미한정 이름은 judgeSql 이 먼저 400 으로 막고, 여기서는 백스톱으로 거부한다 — 읽기 전용 계정 세션에서 실행돼 테넌트 스키마로 해석되지 않는다.
   *   <li>MySQL 이름(WD-1513·1516, 대화형·파이프라인 모드): {@code tibero=false} 인 PG 갈래를 그대로 탄다 — 검증기가 백틱만 벗기고
   *       대소문자를 두므로 스키마는 테넌트 database({@code GENIA_T{id}})와 바이트 비교({@code `genia_t1`} 은 다른
   *       database), 테이블은 메타데이터 이름 그대로 매핑한다(대문자 {@code ORDERS} 는 우리 테이블이 아니어서 매핑 없음으로 거부). 미한정 이름은
   *       RO 연결의 기본 database(테넌트 database)로 해석되므로 Tibero 처럼 막지 않고 그 이름으로 판정한다. DUAL 예외도 없다.
   *   <li>PIPELINE_SAVE 의 step_ref 더미는 건너뛴다.
   * </ul>
   *
   * @param tibero Tibero 테넌트의 파이프라인 SQL(Tibero 에서 실행될 SQL)인지
   * @param write 쓰기 대상인지(Tibero DUAL 규칙에만 쓴다)
   * @param viewOnly 열람 전용 판정인지 — Tibero 미한정 이름 백스톱을 건너뛰고 테넌트 스키마 이름으로 본다
   */
  private static SqlVerdict collect(
      SqlValidator.TableName t,
      String dataSchema,
      SqlAccessMode mode,
      Set<String> out,
      boolean tibero,
      boolean write,
      boolean viewOnly) {
    if (t.schema() != null && !t.schema().equals(dataSchema)) {
      return deniedVerdict("SQL_OTHER_SCHEMA", null, t.schema() + "." + t.name());
    }
    String metadataName = t.name();
    if (tibero) {
      if (t.schema() == null && SqlValidator.TIBERO_DUAL.equals(t.name())) {
        return write ? deniedVerdict("SQL_UNMAPPED_TABLE", null, t.name()) : null;
      }
      if (!t.name().toUpperCase(Locale.ROOT).equals(t.name())) {
        return deniedVerdict("SQL_UNMAPPED_TABLE", null, t.name());
      }
      // 대화형(WD-76)의 미한정 이름은 judgeSql 이 requireQualifiedTables 로 먼저 400 으로 막는다. 여기는 그 검사와 이 루프의 대상
      // 집합이 어긋날 때를 위한 백스톱이다(fail-closed, 위 DUAL 만 예외) — 미한정 이름이 판정에 들어가면 판정이 본 테이블(GENIA_T{id}.X)과
      // 읽기 전용 세션이 해석하는 테이블이 다르다. 파이프라인 모드는 OWNER 세션이라 미한정 이름이 테넌트 스키마로 해석되므로 그대로 둔다.
      if (t.schema() == null && mode.interactiveRules() && !viewOnly) {
        return deniedVerdict("SQL_OTHER_SCHEMA", null, t.name());
      }
      metadataName = t.name().toLowerCase(Locale.ROOT);
    }
    if (mode == SqlAccessMode.PIPELINE_SAVE
        && STEP_REF_PLACEHOLDER.matcher(metadataName).matches()) {
      return null;
    }
    out.add(metadataName);
    return null;
  }
}
