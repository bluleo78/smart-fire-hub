package com.smartfirehub.securitylevel.sql;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.analytics.service.AnalyticsQueryConcurrencyGate;
import com.smartfirehub.analytics.service.AnalyticsQueryExecutionService;
import com.smartfirehub.dataset.dto.SqlQueryResponse;
import com.smartfirehub.dataset.exception.SqlQueryException;
import com.smartfirehub.dataset.service.DataTableQueryService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.util.NormalizedSql;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.securitylevel.access.AccessDenialAction;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.SqlAccessMode;
import com.smartfirehub.securitylevel.access.SqlAccessResult;
import com.smartfirehub.securitylevel.service.SecurityAuditRecorder;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 애드혹 SQL 실행의 단일 관문(스펙 §4.1). 실행 서비스(DataTableQueryService·AnalyticsQueryExecutionService)를 직접 부르는
 * 코드는 ArchUnit(SqlGateArchitectureTest)이 거부한다.
 *
 * <p><b>판정 = 실행(구조적 보장).</b> 사용자 원문을 여기서 {@link NormalizedSql#of} 로 단 한 번 정규화하고, 그 {@link
 * NormalizedSql#text()} String 인스턴스를 판정({@link DatasetAccessGuard#requireSql})에 넘긴 뒤 같은 {@link
 * NormalizedSql} 을 실행 서비스의 정규화 오버로드에 넘긴다 — 실행 서비스는 다시 정규화하지 않는다. WD-563 전에는 리터럴을 인지하지 못하는 주석 제거 때문에
 * 원문과 정규화본이 다른 테이블을 참조할 수 있었다(리터럴 안의 블록 주석 시작·줄 주석 표기가 지워지며 숨김 테이블 서브쿼리가 코드로 드러났다). 지금은 리터럴 밖 주석만
 * 지우지만(GuardedSqlExecutorTest 가 그 문자열이 더는 새지 않음을 고정), 정규화 규칙이 바뀌어도 판정과 실행이 갈리지 않도록 이 구조를 유지한다
 * (원문·정규화본 판정이 갈리는 리터럴 밖 중첩 블록 주석으로 GuardedSqlExecutorTest·ChartDeniedTest 가 이 구조를 고정한다). 같은 문자열에
 * 대한 {@code SqlValidator.validate} 는 실행 서비스가 실행 직전에 한다(가드 계약).
 *
 * <p><b>트랜잭션.</b> 이 클래스와 가드에는 {@code @Transactional} 이 없다 — 판정 거부(403)가 {@code @Transactional} 프록시
 * 안에서 던져지면 호출자의 바깥 트랜잭션이 rollback-only 로 오염된다(판단 사항 19). 판정은 실행 서비스 프록시에 들어가기 <b>전</b>에 끝난다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GuardedSqlExecutor {

  private final DatasetAccessGuard guard;
  private final DataTableQueryService dataTableQueryService;
  private final AnalyticsQueryExecutionService analyticsExecution;
  private final ExecutorClient executorClient;

  /** 감사 등급 접근 기록(스펙 §4.6). 거부 감사는 가드(requireSql·auditDenial)가 한다. */
  private final SecurityAuditRecorder auditRecorder;

  /**
   * Tibero 테넌트 판정·지표 SQL 실행 창구(WD-76). 판정은 위 가드 그대로, 실행만 이것으로 바꾼다. 애널리틱스는 {@link
   * TiberoQueryService#isTibero} 판정만 쓰고 실행은 {@link AnalyticsQueryExecutionService#executeOnTibero}
   * 로 한다(PG 트랜잭션 밖).
   */
  private final TiberoQueryService tiberoQueryService;

  /**
   * MySQL 테넌트 판정·지표 SQL 실행 창구(WD-1513). 애널리틱스는 {@link MysqlQueryService#isMysql} 판정만 쓰고 실행은 {@link
   * AnalyticsQueryExecutionService#executeOnMysql} 로 한다(PG 트랜잭션·동시성 게이트 밖).
   */
  private final MysqlQueryService mysqlQueryService;

  /**
   * 분석 쿼리 동시 실행 상한(WD-553). 애드혹·저장 쿼리 실행({@link #executeAnalytics})과 결과 내보내기 재실행({@link
   * #executeJudgedAnalyticsGated})의 PG 실행 구간만 지난다 — 차트·대시보드는 위젯을 병렬로 불러오므로 지나지 않는다.
   */
  private final AnalyticsQueryConcurrencyGate concurrencyGate;

  /** 사용자 DML 이 쓴 데이터셋의 그래프 반영 등록(WD-1833). */
  private final TableGraphSyncRequester tableGraphSync;

  /**
   * 데이터셋 /query — 정규화 실패({@link SqlQueryException})·파싱 실패({@link UnsafeSqlException})는 기존과 같이
   * 예외(400), 열람 거부는 403.
   */
  public SqlQueryResponse executeDatasetQuery(Clearance c, String sql, int maxRows) {
    return executeJudgedDatasetQuery(judgeDatasetQuery(c, sql), maxRows, writeTargets -> {});
  }

  /**
   * 데이터셋 /query 판정을 통과한 토큰 — 판정한 정규화본과 허용 판정 결과를 함께 들고 다닌다. 판정과 실행을 나눠 부르는 호출자(WD-638 — 허가 전 앞 판정,
   * 실행 직전 재판정)도 실행에서는 다시 판정하지 않고 토큰에 담긴 바로 그 문자열을 실행한다(판정 = 실행). {@link AnalyticsJudgment} 와 달리 거부는
   * 값이 아니라 판정 시점의 예외(403)라, 이 토큰은 언제나 허용 판정이다.
   *
   * <p>{@link AnalyticsJudgment} 와 공통 형태로 묶지 않는다(WD-682) — 겹치는 것은 정규화본·자격 두 필드뿐이고, 판정 결과 타입({@link
   * SqlAccessResult} 대 {@code SqlVerdict}·파싱 오류)과 거부 처리 시점(판정 때 던짐 대 실행 때 던짐)이 달라 묶으면 실행 쪽에 갈래만 는다.
   *
   * <p>생성자는 이 관문만 부른다 — 바깥에서 판정 없이 실행할 토큰을 만들 수 없게 한다.
   */
  public static final class DatasetQueryJudgment {
    /** 판정·실행할 정규화본. */
    private final NormalizedSql normalized;

    /** 허용 판정 결과 — 쓰기 대상 id(WD-666 잠금)와 감사 등급 접근 기록에 쓴다. */
    private final SqlAccessResult result;

    /** 판정한 자격 — 감사 등급 접근 기록의 행위자. */
    private final Clearance clearance;

    private DatasetQueryJudgment(
        NormalizedSql normalized, SqlAccessResult result, Clearance clearance) {
      this.normalized = normalized;
      this.result = result;
      this.clearance = clearance;
    }
  }

  /**
   * 데이터셋 /query SQL 을 실행하지 않고 판정만 한다 — 원문을 한 번 정규화하고 그 정규화본을 판정한다. 정규화 실패({@link
   * SqlQueryException})·파싱 실패({@link UnsafeSqlException})는 400, 열람 거부는 거부 감사 뒤 403 예외로 끝난다({@link
   * DatasetAccessGuard#requireSql}). DB 는 데이터셋 매핑 조회만 하고, 리포지토리가 트랜잭션을 보장하므로 호출자 트랜잭션 밖에서 불러도 된다.
   */
  public DatasetQueryJudgment judgeDatasetQuery(Clearance c, String sql) {
    requireMysqlRawText(sql);
    NormalizedSql normalized = NormalizedSql.of(sql);
    SqlAccessResult r = guard.requireSql(c, normalized.text(), SqlAccessMode.INTERACTIVE);
    return new DatasetQueryJudgment(normalized, r, c);
  }

  /**
   * 이 자격이 이 SQL 이 참조하는 테이블을 모두 열람(VIEW)할 수 있는지 값으로만 묻는다(WD-1409) — 쿼리 이력이 행마다 SQL 텍스트를 보여 줄지 정하는 데
   * 쓴다. 실행 판정({@link #judgeDatasetQuery})과 같은 정규화를 거치되 열람 규칙({@link
   * DatasetAccessGuard#canViewSqlReferences})만 본다 — 쓰기 하향 금지 같은 실행 전용 규칙은 보지 않는다(이미 실행된 과거 SQL 을 보는
   * 것이므로). 거부를 던지지도 감사하지도 않고 리포트 등급 기록(noteRead)도 하지 않는다. 정규화·파싱·어휘 문제는 물론 그 밖의 예외로 판정 자체가 안 되는 SQL
   * 도 열람 불가(false)로 본다 — 읽을 수 있음을 증명하지 못하면 가리고, 옛 SQL 한 행이 이력 전체를 500 으로 만들지 않게 한다(fail-closed).
   */
  public boolean allowsDatasetQuery(Clearance c, String sql) {
    try {
      requireMysqlRawText(sql);
      return guard.canViewSqlReferences(c, NormalizedSql.of(sql).text());
    } catch (SqlQueryException | UnsafeSqlException e) {
      return false;
    } catch (RuntimeException e) {
      // 예상 밖 예외(파서 내부 오류·판정 조회 실패 등)도 가림으로 처리하되 warn 으로 남긴다 — debug 면 판정 조회가 통째로 실패할 때
      // 모든 행이 말없이 가려져 원인을 찾을 수 없다(리뷰 후속). 쪽을 열 때마다 반복될 수 있어 스택 없이 한 줄로 남긴다.
      // 예상한 거부(SqlQueryException·UnsafeSqlException — 파싱 불가·허용 밖 구문)는 위에서 로그 없이 가린다.
      log.warn("쿼리 이력 행 판정 실패 — 가림으로 처리: {}", e.toString());
      return false;
    }
  }

  /**
   * 판정 토큰을 실행한다 — 판정한 정규화본 그대로, 다시 판정하지 않는다. 판정이 알아낸 DML 쓰기 대상 데이터셋 id({@link
   * SqlAccessResult#writeDatasetIds()}, SELECT 면 빈 집합)를 실행 바로 전에 {@code beforeExecute} 로
   * 넘긴다(WD-666) — 호출자(데이터셋 /query)가 같은 트랜잭션에서 그 데이터셋들의 쓰기 잠금을 잡아, DML 이 truncate·NOT NULL 필드 추가·삭제와
   * 줄 서게 한다.
   */
  public SqlQueryResponse executeJudgedDatasetQuery(
      DatasetQueryJudgment judgment, int maxRows, Consumer<Set<Long>> beforeExecute) {
    Clearance c = judgment.clearance;
    SqlAccessResult r = judgment.result;
    beforeExecute.accept(r.writeDatasetIds());
    SqlQueryResponse response = dataTableQueryService.executeQuery(judgment.normalized, maxRows);
    // 감사 등급 데이터셋을 읽은 사용자 SQL 은 접근 기록을 남긴다(거부는 requireSql 이 감사한다). 허용 판정이 아니라 실행이 성공해 결과가
    // 나가는 지점에서 남긴다 — 검증 예외·실행 오류(200 + error)는 데이터가 나가지 않았다(executeJudgedAnalytics 와 같은 규칙, 코드리뷰
    // 3).
    // AI 대행 요청이면 AI 종류로 남긴다(결과가 LLM 으로 간다 — 스펙 §4.6 "AI 도구 접근").
    if (response.error() == null) {
      registerWrites(c, r);
      recordDelivered(c, r);
    }
    return response;
  }

  /**
   * 애널리틱스 — 기존 계약상 문법·검증 오류는 200 + error 필드다(AnalyticsQueryExecutionService.execute). 정규화·판정 전 파싱
   * 오류도 같은 형태로 돌려 웹 쿼리 편집기 표시가 바뀌지 않게 한다. 열람 거부는 403(구조화 코드 — {@code CodedApiException} 이 그대로
   * 올라간다). 판정({@link #judgeAnalytics})과 실행({@link #executeJudgedAnalytics})을 한 번에 한다.
   *
   * <p>호출자는 애드혹 실행과 저장 쿼리 실행뿐이라 동시 실행 상한(WD-553)을 건다 — 초과면 429 {@code QUERY_CONCURRENCY_LIMIT}.
   */
  public AnalyticsQueryResponse executeAnalytics(
      Clearance c, String sql, int maxRows, boolean readOnly) {
    AnalyticsJudgment j = judgeAnalytics(c, sql);
    AnalyticsQueryResponse r = executeJudgedAnalyticsGated(j, maxRows, readOnly);
    // 캐시되지 않는 직접 실행 응답(애드혹·저장 쿼리)에만 조회자 기준 내보내기 플래그를 싣는다(설계 결정 5). 대시보드 공유 캐시는
    // executeJudgedAnalytics 결과를 담으므로 이 플래그가 다른 조회자에게 새지 않는다.
    return r.withExportInfo(j.exportAllowedFor(), null);
  }

  /**
   * 애널리틱스 SQL 판정 결과 — 판정한 정규화본({@link NormalizedSql})과 판정 결과를 함께 들고 다니는 토큰. 차트·대시보드는 거부를 예외가 아니라
   * 값으로 받아 위젯만 denied 로 바꾸고(스펙 §4.2 4행), 통과한 토큰만 {@link #executeJudgedAnalytics} 로 실행한다 — 판정을 두 번
   * 하지 않고, 판정한 바로 그 문자열이 실행된다(판정 = 실행).
   *
   * <p>{@link DatasetQueryJudgment} 와 따로 두는 이유(WD-682): 이 토큰은 거부·파싱 실패도 값으로 담아야 해서(위젯 denied, 200 +
   * error 계약) 결과가 nullable {@code SqlVerdict}·{@code parseError} 이고, 거부 감사·403 을 실행 때 한다 — 언제나 허용인
   * 데이터셋 토큰과 공통 형태로 묶으면 그쪽에 쓸모없는 상태와 분기가 생긴다.
   *
   * <p>생성자는 이 관문만 부른다 — 바깥에서 "허용" 토큰을 만들어 판정 없이 실행할 수 없게 한다.
   */
  public static final class AnalyticsJudgment {
    /** 판정·실행할 정규화본. 정규화·파싱 실패면 null. */
    private final NormalizedSql normalized;

    /** 판정 결과 + 감사용 거부 상세. 정규화·파싱 실패면 null. */
    private final DatasetAccessGuard.SqlVerdict verdict;

    /** 정규화·파싱 실패 메시지(실행 시 200 + error 로 돌려준다). 성공이면 null. */
    private final String parseError;

    /** 판정한 자격 — 거부 감사의 행위자, 내보내기 플래그 계산에 쓴다. */
    private final Clearance clearance;

    private AnalyticsJudgment(
        NormalizedSql normalized,
        DatasetAccessGuard.SqlVerdict verdict,
        String parseError,
        Clearance clearance) {
      this.normalized = normalized;
      this.verdict = verdict;
      this.parseError = parseError;
      this.clearance = clearance;
    }

    /**
     * 조회자가 SQL 이 참조하는 데이터셋 중 하나라도 볼 수 없는가. 정규화·파싱 실패는 "거부 아님"(false) — 실행 시 기존 계약대로 200 + error 가
     * 된다.
     */
    public boolean denied() {
      return verdict != null && !verdict.result().allowed();
    }

    /**
     * 허용이고 참조(읽기·쓰기) 데이터셋 전부가 EXPORT 정책을 통과하는가(스펙 §4.4). {@code data:export} 권한은 호출자가 따로 본다. 정규화·파싱
     * 실패는 false.
     */
    public boolean exportAllowed() {
      return verdict != null && verdict.result().allowed() && verdict.result().exportAllowed();
    }

    /** 판정한 자격. */
    public Clearance clearance() {
      return clearance;
    }

    /**
     * 판정한 조회자가 이 결과를 실제로 내려받을 수 있는가 — EXPORT 정책 AND {@code data:export} 권한(내보내기 엔드포인트가
     * {@code @RequirePermission("data:export")} 이므로). 웹이 다운로드 UI 를 숨기는 데 쓰는 UI 수준 플래그다. 조회자 자격으로 방금
     * 판정한 토큰에서 계산하므로 대시보드 공유 결과 캐시와 무관하게 조회자별이다(설계 결정 5).
     */
    public boolean exportAllowedFor() {
      return exportAllowed()
          && clearance.permissions().contains(DatasetAccessGuard.EXPORT_PERMISSION);
    }

    /** 허용 판정이 참조한 데이터셋 id(읽기 ∪ 쓰기) — 내보내기 거부 시 어느 데이터셋이 막는지 가리는 데 쓴다. 거부·파싱 실패면 빈 집합. */
    public Set<Long> touchedDatasetIds() {
      if (verdict == null || !verdict.result().allowed()) {
        return Set.of();
      }
      return verdict.result().touchedDatasetIds();
    }
  }

  /**
   * MySQL 테넌트면 사용자 원문을 {@link NormalizedSql#of} 보다 먼저 MySQL 어휘 규칙으로 검사한다(WD-1513). 정규화는 PG
   * 어휘(주석·문자열 경계)로 주석을 걷어내므로, 큰따옴표·{@code #} 주석·버전 주석처럼 PG 와 MySQL 이 경계를 다르게 자르는 원문은 정규화 단계에서 이미 다른
   * 문장으로 바뀔 수 있다. 그런 원문은 정규화 전에 거부해 판정한 문자열과 MySQL 이 읽는 문자열이 갈리지 않게 한다. 거부는 Tibero 어휘 거부와 같은 {@link
   * UnsafeSqlException}(호출자별로 400·파싱 오류 토큰·열람 불가)이다. PG·Tibero 테넌트는 아무것도 하지 않는다.
   */
  private void requireMysqlRawText(String sql) {
    if (sql != null && mysqlQueryService.isMysql()) {
      SqlValidator.requireMysqlLexicallyUnambiguous(sql);
    }
  }

  /**
   * 애널리틱스 SQL 을 실행하지 않고 판정만 한다. 원문을 {@link NormalizedSql#of} 로 한 번 정규화하고 그 정규화본을 판정한다 — 원문을 판정하면
   * 정규화가 리터럴 안에 숨은 테이블 참조를 드러내는 SQL 에서 판정은 통과하고 실행 문자열은 숨김 테이블을 읽는다.
   */
  public AnalyticsJudgment judgeAnalytics(Clearance c, String sql) {
    try {
      requireMysqlRawText(sql);
      NormalizedSql normalized = NormalizedSql.of(sql);
      DatasetAccessGuard.SqlVerdict v =
          guard.judgeSql(c, normalized.text(), SqlAccessMode.INTERACTIVE);
      // 판정은 값이라 감사하지 않는다 — 허용 판정만으로는 데이터가 나가지 않는다(내보내기 재판정이 정책 거부로 끝나거나 위젯이 denied 일 수
      // 있다). 감사 등급 접근은 결과가 실제로 조회자에게 가는 지점(executeJudgedAnalytics 성공, 캐시 히트 recordDelivered)에서 남긴다.
      return new AnalyticsJudgment(normalized, v, null, c);
    } catch (SqlQueryException | UnsafeSqlException e) {
      return new AnalyticsJudgment(null, null, e.getMessage(), c);
    }
  }

  /**
   * 판정 토큰을 실행한다 — 판정한 정규화본 그대로. 정규화·파싱 실패 토큰은 AnalyticsQueryExecutionService.errorResponse 와 같은
   * 모양(queryType "UNKNOWN", 200 + error)으로, 거부 토큰은 {@link DatasetAccessGuard#requireSql} 과 같은 403
   * 으로 끝난다.
   *
   * <p>동시 실행 상한을 걸지 않는다 — 차트·대시보드 경로(위젯 병렬 로딩)가 쓴다. 상한이 필요한 경로는 {@link
   * #executeJudgedAnalyticsGated}.
   */
  public AnalyticsQueryResponse executeJudgedAnalytics(
      AnalyticsJudgment judgment, int maxRows, boolean readOnly) {
    return runJudgedAnalytics(judgment, maxRows, readOnly, false);
  }

  /**
   * 판정 토큰을 실행한다 — {@link #executeJudgedAnalytics} 와 같고, PG 실행 구간을 동시 실행 상한(WD-553)으로 감싼다. 이름으로 구분해
   * readOnly 와 뒤바뀔 수 있는 위치 boolean 을 두지 않는다.
   *
   * <p>허가는 판정 거부(403)·파싱 오류 뒤, {@code @Transactional} 실행 서비스가 커넥션을 열기 <b>전</b>에 얻고, 실행이 어떻게
   * 끝나든(정상·200 + error·statement timeout·예외) try-with-resources 로 돌려준다. 기다리지 않고 즉시 거절한다 — 저장 쿼리 실행은
   * 바깥 트랜잭션이 이미 커넥션을 쥐고 있어 기다리면 풀 고갈이 되풀이된다. Tibero 실행은 공용 PG 커넥션을 쥐지 않으므로 걸지 않는다.
   */
  public AnalyticsQueryResponse executeJudgedAnalyticsGated(
      AnalyticsJudgment judgment, int maxRows, boolean readOnly) {
    return runJudgedAnalytics(judgment, maxRows, readOnly, true);
  }

  /** 판정 토큰 실행 공통부 — {@code gated} 면 PG 실행 구간만 동시 실행 상한으로 감싼다. */
  private AnalyticsQueryResponse runJudgedAnalytics(
      AnalyticsJudgment judgment, int maxRows, boolean readOnly, boolean gated) {
    if (judgment.parseError != null) {
      return new AnalyticsQueryResponse(
          "UNKNOWN", List.of(), List.of(), 0, 0L, 0, false, judgment.parseError);
    }
    // AI 대행 요청의 정책 차단은 상세(action·levelName·policyKey)가 실린 원래 예외로 — 값 결과만으로는 errors 맵을 잃는다.
    // 실제 사유(AI_EXTERNAL_DENIED 등)는 AI 동작으로 감사한다 — 판정(judgeAnalytics)은 값이라 감사하지 않고 403 으로 드러나는 여기서만.
    if (judgment.verdict.blocked() != null) {
      guard.auditDenial(judgment.clearance, AccessDenialAction.AI, judgment.verdict.denial());
      throw judgment.verdict.blocked();
    }
    SqlAccessResult r = judgment.verdict.result();
    if (!r.allowed()) {
      // 사용자 요청이 403 으로 끝나는 지점이라 실제 사유·테이블을 감사한다(응답에는 싣지 않는다).
      guard.auditDenial(judgment.clearance, AccessDenialAction.SQL, judgment.verdict.denial());
      throw new CodedApiException(HttpStatus.FORBIDDEN, r.code(), r.message());
    }
    // Tibero 테넌트(WD-76)는 PG 트랜잭션 밖에서 실행한다 — @Transactional execute 로 들어가면 db-executor 응답(최대 35초)을
    // 기다리는
    // 내내 PG 커넥션(테넌트 GUC 설정됨)을 쥔다. 판정은 위에서 이미 끝났고, 판정한 같은 정규화본을 실행한다. isTibero 는 RLS 없는
    // tenant_data_store 를 테넌트별 캐시로 읽고 테넌트는 스레드 로컬이라 트랜잭션 없이도 맞게 판정된다. PG 테넌트는 기존 그대로다.
    boolean tibero = tiberoQueryService.isTibero();
    // MySQL 테넌트(WD-1513)도 PG 트랜잭션 밖에서 RO 연결로 실행한다. 동시성 게이트는 공용 PG 커넥션을 보호하는 것이라 둘 다 걸지 않는다.
    boolean mysql = !tibero && mysqlQueryService.isMysql();
    boolean writes = !readOnly && !r.writeDatasetIds().isEmpty();
    AnalyticsQueryResponse response;
    boolean completed = false;
    // 허가가 쿼리 시간 전체를 덮도록 실행 호출 자체를 감싼다(공용 풀 커넥션을 쥐는 구간과 같다). 상한에 막히면(429) 아무것도 쓰지 않았으므로
    // 등록하는 finally 에 들어가기 전에 얻는다.
    AnalyticsQueryConcurrencyGate.Permit permit =
        gated && !tibero && !mysql ? concurrencyGate.acquire(judgment.clearance.userId()) : null;
    try (permit) {
      if (tibero) {
        response = analyticsExecution.executeOnTibero(judgment.normalized, maxRows);
      } else if (mysql) {
        response = analyticsExecution.executeOnMysql(judgment.normalized, maxRows);
      } else {
        response = analyticsExecution.execute(judgment.normalized, maxRows, readOnly);
      }
      completed = true;
    } finally {
      // 쓰기 대상이 있으면 결과와 무관하게 등록한다. 별도 트랜잭션으로 하는 때: 예외로 끝나는 중(원래 예외를 바꾸지 않게), 실행기 경로(다른 연결에서 이미
      // 커밋해 호출자 트랜잭션이 롤백돼도 행이 남는다), 읽기 전용 트랜잭션(차트·대시보드 조회 — 그 안에서는 등록할 수 없다). (WD-1833)
      if (writes) {
        if (!completed
            || analyticsExecution.usesExecutor()
            || TransactionSynchronizationManager.isCurrentTransactionReadOnly()) {
          registerWritesSeparately(judgment.clearance, r);
        } else {
          registerWrites(judgment.clearance, r);
        }
      }
    }
    // 실제로 실행돼 결과가 나가는 지점에서 감사 등급 접근을 남긴다(실행 오류 응답은 데이터가 없으므로 남기지 않는다).
    if (response.error() == null) {
      recordDelivered(judgment);
    }
    return response;
  }

  /**
   * 허용 판정 토큰의 결과를 조회자에게 넘길 때 감사 등급 접근을 남긴다. {@link #executeJudgedAnalytics} 가 실행 성공 뒤 부르고, 대시보드는 공유
   * 캐시 히트(이 조회자가 실행하지 않고 남이 데운 결과를 받음)일 때 조회자별로 부른다 — 캐시 안에 넣으면 먼저 데운 조회자만 남는다. 거부·파싱 실패 토큰은 아무것도
   * 남기지 않는다.
   */
  public void recordDelivered(AnalyticsJudgment judgment) {
    if (judgment.verdict == null || !judgment.verdict.result().allowed()) {
      return;
    }
    recordDelivered(judgment.clearance, judgment.verdict.result());
  }

  /**
   * 사용자 DML 의 쓰기 대상에 그래프 반영을 등록한다(WD-1833) — SELECT 면 쓰기 집합이 비어 아무것도 하지 않는다. 데이터셋 /query 는 오류 없이
   * 끝났을 때만 부르고, 애널리틱스(차트·대시보드)는 응답이 오류여도 부른다. 호출자의 쓰기 트랜잭션이 있으면 합류해 함께 커밋·롤백되고, 없으면(실행 서비스가 이미 커밋)
   * 쓰기 뒤에 등록한다.
   */
  private void registerWrites(Clearance c, SqlAccessResult r) {
    if (!r.writeDatasetIds().isEmpty()) {
      tableGraphSync.requestAll(r.writeDatasetIds(), c.userId());
    }
  }

  /**
   * {@link #registerWrites} 를 별도 트랜잭션에서 한다. 행은 이미 다른 연결에서 커밋됐을 수 있으므로 등록 실패는 로그만 남기고 응답을 바꾸지 않는다.
   */
  private void registerWritesSeparately(Clearance c, SqlAccessResult r) {
    try {
      tableGraphSync.requestAllInNewTransaction(r.writeDatasetIds(), c.userId());
    } catch (RuntimeException e) {
      log.warn("표 그래프 반영 등록 실패: datasetIds={}", r.writeDatasetIds(), e);
    }
  }

  /** 허용 결과가 조회자에게 나갈 때의 감사 등급 접근 기록 — 데이터셋 /query 와 애널리틱스가 같은 규칙(읽기 ∪ 쓰기, AI 문맥이면 AI 종류)을 쓴다. */
  private void recordDelivered(Clearance c, SqlAccessResult r) {
    auditRecorder.recordAccess(
        c.userId(), guard.accessKind(SecurityAuditRecorder.AccessKind.SQL), r.touchedDatasetIds());
  }

  /**
   * 이상탐지 메트릭 수집(폴러) — 소유자 자격({@code c})으로 판정한 뒤 executor 로 한 행만 읽는다(스펙 §4.2 6행). 호출자가 만든 {@link
   * NormalizedSql} 의 같은 String 을 판정하고 실행하므로 판정 = 실행이다. 열람 거부는 403({@code CodedApiException});
   * 호출자(폴러)는 이를 메트릭 수집 실패로 취급해 건너뛴다. 구분 불가 메시지라 로그·이력에 숨김 데이터셋 이름이 남지 않는다.
   */
  public ExecutorClient.QueryExecuteResult executeMetricQuery(
      Clearance c, NormalizedSql normalized) {
    // 끝 공백만 뗀 같은 문자열을 판정·실행한다(주석을 걷어낸 자리에 공백이 남을 수 있다 — 가드도 판정 시 strip 하므로 동일).
    String sql = normalized.text().strip();
    // 폴러(@Scheduled 30초)의 판정은 사용자 요청이 아닌 내부 값 판정이다(설계 결정 3) — requireSql 을 쓰면 거부가 매 주기 감사돼
    // 메트릭당 하루 ~1440행이 쌓이고, 사용자 SQL 거부로 오인된다. 그래서 judgeSql 로 판정만 하고 감사 없이 같은 403 을 던진다.
    // 작업 생성·수정 시점(MetricSqlAccessChecker)의 거부는 사용자 요청이라 그대로 감사한다.
    DatasetAccessGuard.SqlVerdict v = guard.judgeSql(c, sql, SqlAccessMode.INTERACTIVE);
    // 공유 범위 AI 차단(흐름 A, MetricPollerService 가 AI 문맥으로 감쌈)은 원래 예외 그대로 — 역시 감사 없이.
    if (v.blocked() != null) {
      throw v.blocked();
    }
    SqlAccessResult r = v.result();
    if (!r.allowed()) {
      throw new CodedApiException(HttpStatus.FORBIDDEN, r.code(), r.message());
    }
    // Tibero 테넌트(WD-76)는 판정한 같은 문자열을 db-executor 읽기 전용 조회로 한 행만 읽는다 — PG executor 로 보내면 Tibero 데이터가
    // 아닌 PG 를 읽는다. 폴러가 쓰는 결과 모양(QueryExecuteResult)으로 맞춘다: truncated 는 실행기가 정한 값(1행 초과 시 true,
    // WD-454),
    // 실패는 success=false + 사용자 문구(폴러는 rows 가 비어 건너뛴다). PG 폴백은 없다.
    if (tiberoQueryService.isTibero()) {
      return tiberoQueryService.run(sql, 1).toQueryExecuteResult();
    }
    // MySQL 테넌트(WD-1513)도 같다 — 판정한 같은 문자열을 RO 연결로 한 행만 읽고, PG executor 로 보내지 않는다.
    if (mysqlQueryService.isMysql()) {
      return mysqlQueryService.run(sql, 1).toQueryExecuteResult();
    }
    return executorClient.executeQuery(sql, 1, true);
  }
}
