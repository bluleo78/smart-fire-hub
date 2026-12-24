package com.smartfirehub.analytics.service;

import static org.jooq.impl.DSL.*;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.analytics.dto.SchemaInfoResponse;
import com.smartfirehub.dataset.exception.SqlQueryException;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.DatasetSchemaMeta;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AdhocResultValues;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import com.smartfirehub.global.util.AdhocSqlStatements;
import com.smartfirehub.global.util.NormalizedSql;
import com.smartfirehub.global.util.ResultColumnNames;
import com.smartfirehub.global.util.SqlLexicalMask;
import com.smartfirehub.global.util.SqlValidationUtils;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.executor.ExecutorResponseTooLargeException;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.sql.ExternalQueryOutcome;
import com.smartfirehub.securitylevel.sql.MysqlQueryService;
import com.smartfirehub.securitylevel.sql.TiberoQueryService;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import lombok.extern.slf4j.Slf4j;
import org.jooq.DSLContext;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Slf4j
public class AnalyticsQueryExecutionService {

  private final DSLContext dsl;
  private final ExecutorClient executorClient;

  /** Tibero 테넌트의 분석 SQL 실행 창구(WD-76) — Tibero 면 PG(dsl·Python executor) 대신 이것으로만 실행한다. */
  private final TiberoQueryService tiberoQueryService;

  /** MySQL 테넌트의 분석 SQL 실행 창구(WD-1513) — MySQL 이면 PG 대신 RO 연결로만 실행한다. */
  private final MysqlQueryService mysqlQueryService;

  /** 스키마 정보의 플랫폼 메타(dataset·dataset_column) 조회 — 데이터 저장소 DSL 이 아니라 리포지토리로 읽는다(WD-494). */
  private final DatasetRepository datasetRepository;

  /**
   * 애널리틱스 경로 전용 인스턴스 — 스프링 빈이 아니라 {@link SqlValidator#forAdhocDataSchemaQueries()}로 직접 생성한다(#385
   * Task 4, 팩터리 도입 근거는 R1). 스프링 컨텍스트의 무인자 {@link SqlValidator} 빈은 파이프라인 경로 전용이라 여기서 재사용하면 안 된다.
   */
  private final SqlValidator sqlValidator = SqlValidator.forAdhocDataSchemaQueries();

  @Value("${app.executor.enabled:false}")
  private boolean executorEnabled;

  /** 저장 쿼리 실행 취소 등록부(WD-1245) — 실행 커넥션을 묶고 취소 여부를 확인한다. 등록부 구간 밖(스레드 로컬 없음)이면 아무 영향이 없다. */
  private final AnalyticsQueryRunRegistry runRegistry;

  @Autowired
  public AnalyticsQueryExecutionService(
      @DataStoreDb DSLContext dsl,
      ExecutorClient executorClient,
      TiberoQueryService tiberoQueryService,
      MysqlQueryService mysqlQueryService,
      DatasetRepository datasetRepository,
      AnalyticsQueryRunRegistry runRegistry) {
    this.runRegistry = runRegistry;
    this.datasetRepository = datasetRepository;
    this.dsl = dsl;
    this.executorClient = executorClient;
    this.tiberoQueryService = tiberoQueryService;
    this.mysqlQueryService = mysqlQueryService;
  }

  /** PG 실행이 실행기(다른 연결)로 가는가 — 쓰기가 호출자의 트랜잭션과 따로 커밋되므로 뒤따르는 기록도 따로 커밋해야 한다(WD-1833). */
  public boolean usesExecutor() {
    return executorEnabled;
  }

  /**
   * Execute SQL against the data schema. Routes to executor service when executorEnabled=true,
   * otherwise executes directly via jOOQ.
   *
   * <p>AST 기반 스키마/함수 화이트리스트 검증({@link SqlValidator})은 executor/direct 두 경로로 갈리기 **이전**에 이 메서드에서 공통
   * 수행한다 — 기존 부분문자열 대조({@code contains("PUBLIC.")} 등)가 있던 자리다. 그 대조는 executor 경로에도 걸려 있었으므로(Python
   * 유효성 검사기는 Java 측 스키마 차단을 우회할 수 있다), 자리를 그대로 지켜 executor 경로의 방어가 사라지지 않게 한다. 부분문자열 대조는 PostgreSQL
   * 이 허용하는 동등 표기 변형(따옴표, 점 주변 공백)에 뚫린다는 것이 실측됐다(#385 Task 3/4) — AST 스키마 화이트리스트가 정본이다.
   *
   * <p>{@code search_path}는 여전히 {@code 'data', 'public'} 두 스키마를 세운다({@link #executeDirectly} 참고) —
   * {@code 'data'} 단독으로 좁히면 PostGIS 함수 해석이 깨진다는 것을 직접 실측했다({@code function
   * st_asgeojson(public.geometry) does not exist}, geometry 컬럼 타입 자체도 {@code public} 스키마 소속). 따라서 이
   * 검증기는 {@code allowUnqualifiedTables=true}로 미한정 이름을 허용한다.
   *
   * <p><b>두 후속 검사의 적용 범위가 다르다 — 혼동하지 말 것.</b> {@code sqlValidator.validate(...)}(스키마 화이트리스트·차단 함수)는
   * 위에서 말한 대로 executor/direct 공통이다. 반면 {@link #rejectUnqualifiedNamesShadowedByPublic}(미한정 이름이
   * {@code data}엔 없고 {@code public}에만 있어 조용히 새는 경로 차단)은 {@link #executeDirectly} 안에서만 호출된다 — {@code
   * search_path='data','public'}은 이 서비스가 직접 여는 Java/jOOQ 커넥션에만 세팅되는 세션 상태이고, executor(Python) 경로는
   * 별도 프로세스·별도 DB 커넥션으로 돌기 때문에 이 카탈로그 조회가 그 경로에는 애초에 적용될 수 없다. executor 경로가 오늘 이 구멍에서 안전한 이유는 별도다 —
   * executor 가 사용하는 DB 역할({@code pipeline_executor})은 {@code public.role}에 대한 SELECT 권한 자체가
   * 없다({@code has_table_privilege('pipeline_executor', 'public.role','SELECT')} 실측 = {@code
   * false}). 즉 그 경로에서 미한정 {@code role}이 {@code public.role}로 풀리더라도 GRANT 단계에서 permission denied 로
   * 막힌다 — 이 판단이 뒤집히면(예: 향후 executor 역할에 더 넓은 public 권한이 부여되면) 이 카탈로그 조회를 executor 경로에도 확장해야 한다.
   *
   * @param sql raw SQL from user
   * @param maxRows maximum rows to return (1–10000)
   * @param readOnly if true, only SELECT/WITH is allowed (used by MCP tools and Web UI ad-hoc query
   *     — same flag, shared by both callers, so its error message must stay caller-neutral)
   */
  @Transactional
  public AnalyticsQueryResponse execute(String sql, int maxRows, boolean readOnly) {
    // 테스트 전용 진입점 — 프로덕션 호출은 SqlGateArchitectureTest 가 거부한다(판정 없이 실행되므로).
    NormalizedSql normalized;
    try {
      normalized = NormalizedSql.of(sql);
    } catch (SqlQueryException e) {
      return errorResponse(e.getMessage());
    }
    return execute(normalized, maxRows, readOnly);
  }

  /**
   * 관문(GuardedSqlExecutor)이 정규화·판정을 마친 문자열을 그대로 실행한다. 여기서 다시 정규화하지 않는다 — 판정한 String 과 실행하는 String 이
   * 같은 인스턴스여야 한다(스펙 §4.1, {@link NormalizedSql} 참고). 실행 문자열 = 판정 문자열 + 최상위 행 제한, 또는 판정 문자열을 그대로 품은
   * geometry 래핑 CTE(바깥 투영은 결과 메타데이터의 컬럼명을 인용해 코드가 만든다)다. 검증·오류 계약은 위 문자열 오버로드와 같다.
   */
  @Transactional
  public AnalyticsQueryResponse execute(NormalizedSql normalized, int maxRows, boolean readOnly) {
    String cleanSql = normalized.text();

    // Tibero 테넌트(WD-76): 데이터가 Tibero 에 있으므로 PG(직접 실행·Python executor)가 아니라 db-executor 읽기 전용 조회로만
    // 실행한다. 아래 PG 검증기(data_t{id} 스키마 허용목록)·readOnly 검사보다 먼저 갈라야 한다 — PG 검증기는 GENIA_T{id} 참조를
    // 거부하고, Tibero 경로는 readOnly 와 무관하게 조회만 실행한다(차트는 readOnly=false 로 오지만 DML 은 조회 전용 문구로 거부).
    // 검증(Tibero 스키마·조회 전용·위치 파라미터)은 TiberoQueryService 가 한다. PG 폴백은 없다.
    // 관문(GuardedSqlExecutor)은 Tibero 테넌트면 이 @Transactional 메서드 대신 executeOnTibero 를 직접 불러 PG 트랜잭션
    // 밖에서
    // 실행한다. 여기 분기는 그 밖의 진입(테스트용 문자열 오버로드 등)에서도 Tibero 데이터를 PG 로 실행하지 않게 하는 방어선이다.
    if (tiberoQueryService.isTibero()) {
      return executeOnTibero(normalized, maxRows);
    }
    // MySQL 테넌트(WD-1513)도 같다 — 데이터가 MySQL 에 있어 PG 로 실행하면 조용히 다른 데이터를 읽는다. 관문은 트랜잭션 없는
    // executeOnMysql 을 직접 부르고, 여기는 그 밖의 진입에서 PG 로 새지 않게 하는 방어선이다.
    if (mysqlQueryService.isMysql()) {
      return executeOnMysql(normalized, maxRows);
    }

    String queryType = SqlValidationUtils.detectQueryType(cleanSql);

    if (readOnly && !"SELECT".equals(queryType)) {
      // #511: 이 readOnly 검사는 MCP AI 도구 호출과 웹 UI 애드혹 쿼리 실행이 동일 엔드포인트/플래그를
      // 공유하기 때문에 호출 맥락(AI vs 웹 UI)을 구분할 수 없다 — 메시지를 "AI 도구" 특정 문구가 아닌
      // 컨텍스트 중립적인 문구로 유지해야 웹 UI 사용자에게 혼란을 주지 않는다.
      return errorResponse("SELECT 쿼리만 실행할 수 있습니다. 데이터 수정은 데이터셋 상세의 '데이터' 탭을 이용하세요.");
    }

    try {
      sqlValidator.validate(cleanSql);
    } catch (UnsafeSqlException e) {
      return errorResponse(e.getMessage());
    }

    // 위치 파라미터($1 …)는 실행 경로와 무관하게 같은 메시지로 거부한다(#753). 직접 경로에서는 바인드 값이
    // 없어 서버가 08P01(프로토콜 위반)로 거부하고 Hikari 가 커넥션을 폐기해 트랜잭션을 잃었고(500), executor
    // 경로는 "there is no parameter $1" 로 답해 두 경로가 달랐다. 다른 검증 실패와 같은 error 응답으로 돌린다.
    String paramMessage = AdhocSqlStatements.positionalParameterMessage(cleanSql);
    if (paramMessage != null) {
      return errorResponse(paramMessage);
    }

    // 취소 요청이 실행보다 먼저 도착했으면(묘비) 실행기·직접 두 경로 모두 SQL 을 돌리지 않고 바로 취소로 답한다(WD-1245).
    if (runRegistry.isCurrentCancelled()) {
      return errorResponse(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
    }

    if (executorEnabled) {
      return executeViaExecutor(cleanSql, maxRows, readOnly);
    }
    return executeDirectly(cleanSql, queryType, maxRows, readOnly);
  }

  /**
   * Tibero 테넌트 분석 SQL 을 db-executor 읽기 전용 조회로 실행해 PG 경로와 같은 응답 모양으로 바꾼다(WD-76). 조회만 실행하므로 queryType
   * 은 항상 SELECT, affectedRows·totalRows 는 PG SELECT 응답처럼 행 수다. 실패(검증 거부·Tibero 오류·연결 실패)는 이미 사용자
   * 문구라 그대로 200 + error 로 돌려준다.
   *
   * <p><b>트랜잭션 없음(의도).</b> PG 를 건드리지 않으므로 {@code @Transactional} 을 두지 않는다 — 붙이면 {@code
   * TenantAwareTransactionManager} 가 시작 때 PG 커넥션을 잡아 GUC 를 세우고, db-executor 응답(최대 35초)을 기다리는 내내 그
   * 커넥션을 쥔다. 관문({@link com.smartfirehub.securitylevel.sql.GuardedSqlExecutor})이 판정을 마친 뒤 Tibero
   * 테넌트면 {@link #execute(NormalizedSql, int, boolean)} 대신 이것을 부른다. 판정 없이 실행되는 일이 없도록 호출자는
   * 관문뿐이다({@code SqlGateArchitectureTest}). 호출자가 이미 트랜잭션 안이면(저장 쿼리·차트·대시보드) 그 트랜잭션은 그대로 남는다.
   */
  public AnalyticsQueryResponse executeOnTibero(NormalizedSql normalized, int maxRows) {
    return toExternalResponse(tiberoQueryService.run(normalized.text(), maxRows));
  }

  /**
   * MySQL 테넌트 분석 SQL 을 테넌트 RO 계정의 읽기 전용 연결로 실행해 PG·Tibero 경로와 같은 응답 모양으로 바꾼다(WD-1513). 조회만 실행하므로
   * queryType 은 항상 SELECT 이고 affectedRows·totalRows 는 행 수다. 검증 거부·MySQL 오류·연결 실패는 이미 사용자 문구라 그대로
   * 200 + error 로 돌려준다.
   *
   * <p><b>트랜잭션 없음(의도).</b> {@code @Transactional} 을 두지 않는다 — 붙이면 PG 커넥션을 잡고 MySQL 응답을 기다린다. 호출자는
   * 판정을 마친 관문뿐이다({@code SqlGateArchitectureTest}).
   */
  public AnalyticsQueryResponse executeOnMysql(NormalizedSql normalized, int maxRows) {
    return toExternalResponse(mysqlQueryService.run(normalized.text(), maxRows));
  }

  /**
   * 외부 저장소(Tibero·MySQL) 실행 결과를 PG 경로와 같은 응답 모양으로 바꾼다. 조회만 실행하므로 queryType 은 항상 SELECT,
   * affectedRows·totalRows 는 행 수다. 실패는 이미 사용자 문구라 그대로 200 + error 로 돌려준다.
   */
  private AnalyticsQueryResponse toExternalResponse(ExternalQueryOutcome out) {
    if (out.error() != null) {
      return errorResponse(out.error());
    }
    int rowCount = out.rows().size();
    return new AnalyticsQueryResponse(
        "SELECT",
        out.columns(),
        out.rows(),
        rowCount,
        out.executionTimeMs(),
        rowCount,
        out.truncated(),
        null);
  }

  private AnalyticsQueryResponse executeViaExecutor(String sql, int maxRows, boolean readOnly) {
    // 취소 가능한 실행(등록부 구간 안)이면 서버가 새 UUID 태그를 만들어 실행기에 싣고, 취소 함수로 묶는다(WD-1245). 사용자가 보낸 실행 키는
    // 쓰지 않는다 — 실행기 세션 이름에 들어가는 값을 사용자가 정하지 못하게 해, 남의 실행 태그를 흉내 내는 일을 막는다. 구간 밖이면 태그 없이
    // 지금과 같은 요청을 보낸다.
    String runTag = runRegistry.hasCurrent() ? UUID.randomUUID().toString() : null;
    try {
      if (runTag != null) {
        // 테넌트 id 는 지금(실행 스레드)에 캡처한다 — 취소 호출은 취소 요청 스레드에서 불린다. 실행기가 아직 세션에 태그를 걸기 전이라 못 맞췄으면
        // false 를 돌려주고 등록부가 다시 시도한다(실행기 대기·접속 창).
        long tenantId = TenantContext.require("저장 쿼리 실행 취소");
        runRegistry.bindCurrent(() -> executorClient.cancelQuery(runTag, tenantId) > 0);
        // 묶는 순간 이미 취소돼 있을 수 있다(위 확인과 묶기 사이에 온 취소) — 실행기를 부르지 않고 취소로 끝낸다.
        if (runRegistry.isCurrentCancelled()) {
          return errorResponse(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
        }
      }
      // 문장 제한은 시간 초과 안내 문구와 같은 상수로 실행기에 보낸다(WD-641) — 안내 숫자와 실제 제한이 한곳에서 나온다.
      var result =
          runTag == null
              ? executorClient.executeQuery(
                  sql, maxRows, readOnly, AdhocSqlErrorMessages.ADHOC_STATEMENT_TIMEOUT_SECONDS)
              : executorClient.executeQuery(
                  sql,
                  maxRows,
                  readOnly,
                  AdhocSqlErrorMessages.ADHOC_STATEMENT_TIMEOUT_SECONDS,
                  runTag);
      // 실행이 돌아오면 바로 푼다 — 끝난 실행에 뒤늦은 취소가 실행기로 가지 않게 한다(아래 응답 가공은 취소 대상이 아니다).
      runRegistry.unbindCurrent();
      if (!result.success()) {
        // 운영 기본 경로라 직접 실행 경로와 같은 한국어 안내를 첫 줄에 붙인다(WD-571) — 실행기는 예외 대신 원문 문자열과
        // db_error.sql_state 만 주므로 SQLState 로 안내를 고르고, 실행기 원문은 둘째 줄부터 둔다. 직접 경로와 같은 모양이 되게
        // 끝에 SQLState 줄을 붙이고 같은 2000자 상한(꼬리 보존)을 건다(WD-641).
        // 위치(db_error.position)도 받아 직접 경로처럼 Position 줄을 만든다(WD-641).
        ExecutorClient.DbError dbError = result.dbError();
        String sqlState = dbError != null ? dbError.sqlState() : null;
        Integer position = dbError != null ? dbError.position() : null;
        // 사용자가 취소해 끊긴 실행이면 시간 초과(57014) 안내 대신 취소 문구를 돌려준다.
        if (runRegistry.isCurrentCancelled()) {
          return errorResponse(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
        }
        return errorResponse(AdhocSqlErrorMessages.withGuide(sqlState, position, result.error()));
      }
      return new AnalyticsQueryResponse(
          result.queryType(),
          result.columns(),
          result.rows(),
          result.rowCount(),
          result.executionTimeMs(),
          result.rows().size(),
          result.truncated(),
          null);
    } catch (ExecutorResponseTooLargeException e) {
      // 결과가 응답 버퍼 한도를 넘은 것은 연결 장애가 아니라 사용자가 줄일 수 있는 조건이다(#761) —
      // "Executor 연결 실패" 로 뭉뚱그리지 않고 LIMIT·컬럼을 줄이라는 안내를 그대로 돌려준다.
      log.warn("Executor query result exceeded response size limit: {}", e.getMessage());
      return errorResponse(e.getMessage());
    } catch (Exception e) {
      log.error("Executor query execution failed", e);
      return errorResponse("Executor 연결 실패: " + e.getMessage());
    } finally {
      // 예외로 끝나도 반드시 푼다(멱등) — 위 정상 경로의 unbind 와 이중이어도 무해하다.
      if (runTag != null) {
        runRegistry.unbindCurrent();
      }
    }
  }

  /**
   * 사용자 SQL 을 API 자신의 커넥션으로 직접 실행하는 경로(executor 를 쓰지 않는 폴백·local 경로).
   *
   * <p><b>⚠ 테넌트별 파이프라인 롤 격리는 이 경로에 적용되지 않는다(P3-b1 Task 3 Step 4b).</b> 파이프라인 SQL 스텝은 P3-b1 부터 테넌트별
   * DB 롤({@code pipeline_executor_t{tenantId}}) 자격증명으로 접속하므로, 잘못된 문장이 검증기를 빠져나가도 DB 권한이 두 번째 벽으로
   * 남는다. 그러나 이 메서드는 메인 애플리케이션 {@code DSLContext}(= {@code app_tenant} 롤) 로 실행한다 — 그 롤은 데이터셋 생성 시
   * {@code data} 스키마에 런타임 DDL 을 하는 주체라 권한을 좁힐 수 없고, 좁히면 데이터셋 생성이 깨진다. <b>따라서 이 경로의 통제는 RLS + {@link
   * SqlValidator} 두 가지뿐이며, grant 계층의 이중 방어가 없다.</b> 이 경로를 grant 계층으로 덮는 것은 별도 과제다(#383/#384).
   */
  private AnalyticsQueryResponse executeDirectly(
      String cleanSql, String queryType, int maxRows, boolean readOnly) {
    // 미한정 이름의 public 그림자 차단 — search_path='data','public' 이므로 AST 검증기
    // (allowUnqualifiedTables=true)를 통과한 미한정 이름이 data 스키마엔 없고 public 스키마에만
    // 있으면 조용히 public.<name>으로 해석된다(#385 R1). AST 는 이름 해석을 못 하므로 카탈로그
    // 조회로만 판단 가능 — SET LOCAL search_path 를 세우기 전에 먼저 걸러 불필요한 savepoint를
    // 만들지 않는다.
    try {
      rejectUnqualifiedNamesShadowedByPublic(cleanSql);
    } catch (UnsafeSqlException e) {
      return errorResponse(e.getMessage());
    }

    long startTime = System.currentTimeMillis();

    // search_path에 data 스키마와 public 스키마(PostGIS 확장 함수 위치) 포함 (#121)
    // public 스키마 직접 참조(PUBLIC. prefix)는 보안상 여전히 차단되지만,
    // ST_AsGeoJSON 등 PostGIS 함수는 search_path를 통한 암묵적 참조로 사용 가능하도록 허용
    // 데이터 스키마명은 현재 테넌트에서 파생시킨다(DataSchema.current() = 인용 없는 식별자).
    // search_path 는 한정 이름이 아니라 스키마 식별자 목록이므로 qualify() 가 아니라 current() 다.
    //
    // P3-b2 T4 — 무변경 판정(실측 근거). current() 가 숫자 접미사 스키마(data_t{id})를 돌려주게
    // 된 뒤에도 이 손 조립이 여전히 올바른지 PostgreSQL 로 직접 확인했다 — 실측은
    // data_t900000123 라는 한 이름으로만 확인했다(자릿수 자체는 식별자 해석에 아무 역할을 하지
    // 않으므로 다른 자릿수도 같은 결론이라고 추론한다). 작은따옴표로 인용한
    // 스키마명은 숫자를 포함해도 인용 없는 형태와 동일하게 해석되고,
    // 콤마로 이은 두 번째 스키마('public')도 문제없이 병기된다(실측: SHOW search_path 로 확인한
    // 문자열이 그대로 실제 테이블 조회에도 반영됨). AnalyticsQueryExecutionServiceTenantSchemaTest
    // 가 접미사 붙은 테넌트로 이 문장을 실제 프로덕션 경로로 재확인한다. 그래서 이 줄은 고치지
    // 않는다 — 인용이 이미 있어 안전하다.
    dsl.execute("SET LOCAL search_path = '" + DataSchema.current() + "', 'public'");
    // 제한 시간은 시간 초과 안내 문구와 같은 상수에서 만든다(WD-571).
    dsl.execute(AdhocSqlErrorMessages.SET_STATEMENT_TIMEOUT_SQL);
    dsl.execute("SAVEPOINT analytics_query");
    // 이 실행의 PG 커넥션을 등록부에 묶는다(WD-1245) — 취소 요청이 이 커넥션에 cancelQuery 를 보낸다. SAVEPOINT 뒤에 묶는 이유: 롤백이
    // 가능한 상태(SAVEPOINT 이후)에서만 취소가 닿게 하기 위해서다. 묶기 전에 온 취소는 묶을 때 쏘지 않고, 바로 아래 확인이 SQL 없이 끝낸다.
    dsl.connection(c -> runRegistry.bindCurrent(c));

    try {
      // 바인딩 전에 온 취소는 쿼리가 아직 안 돌아 cancelQuery 가 효과가 없다 — 여기서 확인해 SQL 을 돌리지 않고 취소로 끝낸다(WD-1245).
      if (runRegistry.isCurrentCancelled()) {
        throw new IllegalStateException(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
      }
      AnalyticsQueryResponse response;

      if ("SELECT".equals(queryType)) {
        // 최상위 행 제한이 없거나 LIMIT ALL 이면 maxRows 를 적용한다(#749 — FETCH FIRST 도 사용자 제한으로
        // 존중하고, 서브쿼리·CTE·문자열 속 LIMIT 에는 속지 않는다 #750). executor 의 _apply_row_limit 과 같은 규칙.
        // 서버가 상한을 붙일 때는 한 행 더(maxRows+1) 읽어 「상한을 넘는 결과가 있었는지」를 정확히 판정한다(WD-454) —
        // 예전엔 정확히 maxRows 행인 결과도 잘린 것으로 표시했다. 사용자가 최상위 LIMIT/FETCH FIRST 를 직접 썼으면(#749
        // 존중) 서버 상한을 붙이지도 조이지도 않으므로 드라이버 maxRows 도 걸지 않고(0), 잘림도 아니다.
        boolean userRowLimit = SqlLexicalMask.hasTopLevelRowLimit(cleanSql);
        int fetchLimit = userRowLimit ? 0 : maxRows + 1;
        String limitedSql = SqlLexicalMask.applyRowLimit(cleanSql, maxRows + 1);

        org.jooq.Result<?> result;
        try {
          // 정적 Statement 로 원문 그대로 실행한다(#753) — PreparedStatement 는 jsonb ? 연산자를 바인드
          // 자리로 오해한다. 실행 문자열 = 위에서 검증한 문자열 + 행 제한이다(AdhocSqlStatements 참고).
          result = AdhocSqlStatements.fetch(dsl, limitedSql, fetchLimit);
          // 사용자 SQL 이 돌아오면 바로 푼다(WD-1245) — 이후 ROLLBACK/RELEASE·메타데이터 감지에 뒤늦은 취소 신호가 닿지 않게 한다.
          runRegistry.unbindCurrent();
        } catch (Exception fetchEx) {
          // 던졌어도 같다 — geometry 재시도·ROLLBACK TO SAVEPOINT 전에 푼다. 재시도 SQL 은 fetchCancellable 이 다시
          // 묶는다.
          runRegistry.unbindCurrent();
          // 취소로 끝난 실행은 geometry 재시도를 하지 않는다 — 재시도하면 취소된 쿼리가 다시 돈다(WD-1245). 바깥 catch 가 취소 응답을 만든다.
          if (runRegistry.isCurrentCancelled()) {
            throw fetchEx;
          }
          // jOOQ/JDBC may fail to read raw GEOMETRY/GEOGRAPHY binary data.
          // Rollback to savepoint, detect geometry columns via JDBC metadata, wrap with
          // ST_AsGeoJSON, and retry.
          // 되돌리기마저 실패하면(커넥션 끊김) 원래 오류를 보존해 던진다(#753).
          AdhocSqlStatements.rollbackToSavepointOrRethrow(dsl, "analytics_query", fetchEx);
          dsl.execute("SAVEPOINT analytics_query");

          List<ColumnMeta> columnMetas;
          try {
            columnMetas = detectColumnsViaMetadata(cleanSql);
          } catch (Exception metaEx) {
            throw fetchEx; // Metadata detection also failed — rethrow original
          }

          boolean hasGeometry = columnMetas.stream().anyMatch(ColumnMeta::isGeometry);
          if (!hasGeometry) {
            throw fetchEx; // Not a geometry issue — rethrow original
          }

          String wrappedSql = buildGeoJsonWrappedSql(cleanSql, columnMetas);
          // 판정은 사용자 SQL 로 한다 — 래핑 CTE 안의 제한은 최상위가 아니다. LIMIT ALL 이면 안쪽은
          // 그대로 두고 바깥에 maxRows 를 붙인다(#749).
          if (!SqlLexicalMask.hasTopLevelRowLimit(cleanSql)) {
            wrappedSql = wrappedSql + "\nLIMIT " + fetchLimit; // 판정용 +1 행(WD-454)
          }
          result = fetchCancellable(wrappedSql, fetchLimit);
        }

        // 행을 컬럼 이름 키 Map 으로 담으므로 JOIN 의 id·region 처럼 이름이 겹치면 앞 값이 덮인다(WD-85).
        // 겹치는 이름에 번호를 붙여 고유하게 만들고, 값은 이름이 아닌 위치로 읽는다. 아래 GeoJSON 래핑은 이
        // 이름을 CTE 별칭으로 붙이므로 래핑한 결과의 컬럼도 같은 이름·순서다.
        List<String> columns = ResultColumnNames.unique(result.fields());

        // Detect GEOMETRY/GEOGRAPHY columns from successfully fetched PGobject data
        // (covers cases where JDBC read succeeded but data is raw binary)
        Set<Integer> geomColumns = detectGeometryColumns(result);
        if (!geomColumns.isEmpty()) {
          // 같은 이름 컬럼이 있어도 위치로 판정한다(WD-85)
          List<ColumnMeta> metas = new ArrayList<>();
          for (int i = 0; i < columns.size(); i++) {
            metas.add(new ColumnMeta(columns.get(i), geomColumns.contains(i)));
          }
          String wrappedSql = buildGeoJsonWrappedSql(cleanSql, metas);
          // 판정은 사용자 SQL 로 한다 — 래핑 CTE 안의 제한은 최상위가 아니다. LIMIT ALL 이면 안쪽은
          // 그대로 두고 바깥에 maxRows 를 붙인다(#749).
          if (!SqlLexicalMask.hasTopLevelRowLimit(cleanSql)) {
            wrappedSql = wrappedSql + "\nLIMIT " + fetchLimit; // 판정용 +1 행(WD-454)
          }
          result = fetchCancellable(wrappedSql, fetchLimit);
        }

        long executionTimeMs = System.currentTimeMillis() - startTime;

        // 서버 상한을 붙였으면 판정용으로 한 행 더 읽었으므로(WD-454) 상한을 넘었을 때만 잘림이고, 응답에는 maxRows 행까지만
        // 싣는다. 사용자 제한이면 사용자가 요청한 행을 그대로 돌려주고 잘림이 아니다(서버가 자른 것이 아님).
        // GeoJSON 재실행이 result 를 바꿀 수 있으므로 판정은 최종 result 로 한 번만 한다.
        boolean truncated = !userRowLimit && result.size() > maxRows;
        int returnedRows = userRowLimit ? result.size() : Math.min(result.size(), maxRows);
        List<Map<String, Object>> rows = new ArrayList<>(returnedRows);
        for (int r = 0; r < returnedRows; r++) {
          var record = result.get(r);
          Map<String, Object> row = new HashMap<>();
          for (int i = 0; i < columns.size(); i++) {
            // jsonb/json/xml/interval 등 Jackson 이 못 쓰는 값은 PG 텍스트로 바꾼다(#756)
            row.put(columns.get(i), AdhocResultValues.toResponseValue(record.get(i)));
          }
          rows.add(row);
        }

        // totalRows 는 전체 결과 수(COUNT)가 아니라 응답에 실은 행 수다 — 상한을 넘었는지는 truncated 로만 알린다.
        response =
            new AnalyticsQueryResponse(
                queryType,
                columns,
                rows,
                rows.size(),
                executionTimeMs,
                rows.size(),
                truncated,
                null);
      } else {
        int affectedRows;
        try {
          affectedRows = AdhocSqlStatements.execute(dsl, cleanSql);
        } finally {
          // 사용자 SQL 이 돌아오거나 던진 직후 푼다(WD-1245) — 아래 RELEASE/ROLLBACK 에 취소 신호가 닿지 않게 한다.
          runRegistry.unbindCurrent();
        }
        long executionTimeMs = System.currentTimeMillis() - startTime;
        response =
            new AnalyticsQueryResponse(
                queryType, List.of(), List.of(), affectedRows, executionTimeMs, 0, false, null);
      }

      dsl.execute("RELEASE SAVEPOINT analytics_query");
      return response;

    } catch (Exception e) {
      // 어느 지점에서 던졌든 ROLLBACK TO SAVEPOINT 전에 푼다(멱등, WD-1245).
      runRegistry.unbindCurrent();
      long executionTimeMs = System.currentTimeMillis() - startTime;
      // 되돌리기마저 실패하면 원래 SQL 오류를 덮지 않도록 suppressed 로 붙여 원래 예외를 던진다(#753).
      AdhocSqlStatements.rollbackToSavepointOrRethrow(dsl, "analytics_query", e);
      // 사용자가 취소해 끊긴 실행이면 시간 초과(57014) 안내 대신 취소 문구를 돌려준다(WD-1245).
      String errorMessage =
          runRegistry.isCurrentCancelled()
              ? AnalyticsQueryRunRegistry.CANCELLED_MESSAGE
              : formatExecutionError(e);
      return new AnalyticsQueryResponse(
          queryType, List.of(), List.of(), 0, executionTimeMs, 0, false, errorMessage);
    } finally {
      // 안전망 — 위에서 이미 풀었더라도(멱등) 커넥션을 풀로 돌려주기(트랜잭션 종료) 전에 한 번 더 푼다(WD-1245).
      runRegistry.unbindCurrent();
      try {
        dsl.execute("SET LOCAL search_path TO public");
      } catch (Exception ignored) {
        // May fail if connection is broken; non-critical
      }
    }
  }

  /**
   * 미한정 테이블 이름이 {@code data} 스키마엔 없고 {@code public} 스키마에만 있으면 거부한다 (#385 R1).
   *
   * <p>{@code search_path = 'data', 'public'}에서 미한정 이름은 {@code data}에 동명 테이블이 있으면 그쪽이 먼저 해석되어 안전하다.
   * 문제는 {@code data}엔 없고 {@code public}에만 있는 경우 — {@link SqlValidator}의 {@code
   * allowUnqualifiedTables=true}는 이름 해석을 하지 않으므로 이 쿼리를 그대로 통과시키고, 실행 시점에 조용히 {@code
   * public.<name>}으로 풀려 다른 도메인 테이블(예: {@code public.role}, {@code public."user"})이 새는 경로가 된다.
   *
   * <p>반대로 {@code data}에도 {@code public}에도 없는 이름은 여기서 막지 않는다 — Postgres 가 그대로 "relation does not
   * exist"(42P01)를 던지며, 그 결과는 새로운 노출이 아니다({@code
   * executeDirectly_undefinedTable_returnsCleanErrorWithSqlState42P01} 계약 유지).
   *
   * <p>미한정 참조가 없는 쿼리(가장 흔한 경우 — 대부분의 프로그래밍 방식 쿼리는 {@code data.*}로 명시)는 카탈로그 조회를 아예 건너뛴다. 미한정 참조가 있는
   * 쿼리만 쿼리 실행 전 1회 추가 카탈로그 조회 비용이 붙는다 — 애널리틱스 쿼리 UI는 초당 다건이 아닌 사용자 상호작용 경로라 이 비용은 무시할 만하다.
   *
   * <p><b>정본은 {@code pg_class}+{@code pg_namespace} 다 — {@code information_schema.tables} 가
   * 아니다.</b> {@code information_schema.tables} 는 relkind {@code r/p/v/f}(테이블·파티션·뷰·외래 테이블)만 담고
   * **시퀀스({@code S})는 담지 않는다**(리뷰어 실측: app_tenant 기준 public 가시/전체 = r 68/68, v 3/3, S 0/49). 그 결과
   * {@code SELECT last_value, log_cnt FROM oauth_state_id_seq}처럼 시퀀스를 미한정으로 참조하면 이전
   * 구현(information_schema)에서는 검사 대상에 아예 안 잡혀 그대로 통과·실행됐다(실측: 값 반환 확인). {@code pg_class.relkind}를
   * {@code r/p/v/m/f/S}(테이블/파티션/뷰/구체화 뷰/외래 테이블/시퀀스)로 넓혀 이 사각을 없앤다 — 권한 때문에 {@code
   * information_schema}에 안 보이던 객체도 이 카탈로그 조회는 여전히 존재 자체는 볼 수 있다({@code has_table_privilege}가 아니라
   * 오브젝트 존재만 확인하면 되므로).
   */
  private void rejectUnqualifiedNamesShadowedByPublic(String cleanSql) {
    Set<String> unqualified = sqlValidator.unqualifiedTableNames(cleanSql);
    if (unqualified.isEmpty()) {
      return;
    }

    // R2(#385 코드리뷰) — 손으로 "?,?,?" 자리표시자를 조립하는 대신 jOOQ 네이티브 컬렉션 바인딩
    // (field.in(Collection))을 쓴다. 동작은 동일(파라미터 바인딩, 인젝션 경로 아님)하고 문자열 조립
    // 실수(개수 불일치 등) 여지가 없다. pg_class/pg_namespace 는 jOOQ 코드젠 대상(public 스키마)이
    // 아니라 DSL.table/field 로 이름만 참조한다.
    // 카탈로그 필터의 스키마명 — 낡은 리터럴을 남기면 스키마가 분리되는 순간 이 조회가 **예외도
    // 로그도 없이 0행**을 돌려주고, 그러면 아래 그림자 판정이 "data 에도 public 에도 없음" 으로
    // 오판해 이 방어가 조용히 무력화된다. 그래서 현재 테넌트에서 파생시킨다.
    // (early return 뒤에 놓은 것은 의도적이다 — 미한정 참조가 없어 아무 일도 하지 않던 경로에
    //  테넌트 컨텍스트 요구를 새로 붙이지 않는다.)
    String dataSchema = DataSchema.current();

    var relnameField = field(name("c", "relname"), String.class);
    var nspnameField = field(name("n", "nspname"), String.class);
    var relkindField = field(name("c", "relkind"), String.class);
    var rows =
        dsl.select(nspnameField, relnameField)
            .from(table(name("pg_class")).as("c"))
            .join(table(name("pg_namespace")).as("n"))
            .on(field(name("n", "oid")).eq(field(name("c", "relnamespace"))))
            .where(relnameField.in(unqualified))
            .and(nspnameField.in(dataSchema, "public"))
            .and(relkindField.in("r", "p", "v", "m", "f", "S"))
            .fetch();

    Set<String> inData = new HashSet<>();
    Set<String> inPublic = new HashSet<>();
    for (var r : rows) {
      String schema = r.get(nspnameField);
      String name = r.get(relnameField);
      // 리터럴 대조가 아니라 위에서 파생시킨 스키마명과 비교한다 — 리터럴을 남기면 스키마가
      // 분리된 뒤 이 분기가 **던지지 않고 조용히 else 로 떨어져** 잘못된 경로를 탄다.
      if (dataSchema.equals(schema)) {
        inData.add(name);
      } else if ("public".equals(schema)) {
        inPublic.add(name);
      }
    }

    for (String name : unqualified) {
      if (!inData.contains(name) && inPublic.contains(name)) {
        // WD-1369 — 「등록된 데이터셋 테이블만 참조 가능」이라는 조건을 먼저 알린다(WD-1332 SqlValidator 와 같은 문구).
        // 조건 없이 형식만 권하면 데이터셋이 아닌 내부 테이블에 스키마를 붙여 재시도하다 403(존재 은닉)에 막힌다.
        // public 에 존재한다는 사실은 말하지 않는다(존재 은닉 유지). 스키마명은 리터럴이 아니라 파생시킨다.
        throw new UnsafeSqlException(
            "테이블 참조에 스키마가 없습니다: '"
                + name
                + "'. 쿼리는 "
                + dataSchema
                + " 스키마에 등록된 데이터셋 테이블만 참조할 수 있습니다 — 데이터셋 테이블이면 "
                + DataSchema.qualify(name)
                + " 형식으로 명시하세요.");
      }
    }
  }

  /**
   * 데이터셋 필터 없이 전체(열람 가능한 데이터셋만) 스키마를 반환하는 진입점. datasetIds=null 오버로드에 위임한다.
   *
   * @param visibility 조회자 가시성({@code DatasetAccessGuard.visibility}) — SQL 로 옮기는 일은 리포지토리 구현이 한다(스펙
   *     D3)
   */
  public SchemaInfoResponse getSchemaInfo(DatasetVisibility visibility) {
    return getSchemaInfo(null, visibility);
  }

  /**
   * data 스키마의 테이블·컬럼 정보를 반환한다.
   *
   * @param datasetIds 필터링할 dataset id 목록.
   *     <ul>
   *       <li>{@code null} — 전체 반환 (BC: 기존 인자 없는 호출과 동일)
   *       <li>비어있음 — 빈 응답 (defensive: 외부에서 ?datasetIds= 빈값으로 호출 시 전체 폴백 방지)
   *       <li>값 있음 — 해당 id 들만 필터
   *     </ul>
   *
   * @param visibility 보안 등급(S2): 조회자 가시성. 조회자가 볼 수 있는 데이터셋의 테이블만 반환한다(스펙 D3 — 예전에는 PG 렌더 SQL 문자열을
   *     받아 Tibero 메타 조회에도 그대로 이어 붙였다).
   *     <p>#596: {@code @Transactional}이 없으면 {@code TenantAwareTransactionManager.doBegin()}이 실행되지
   *     않아 {@code app.tenant_id} GUC가 주입되지 않는다. 그 결과 V107 이후 RLS가 걸린 {@code dataset}/{@code
   *     dataset_column} 테이블에 대한 이 raw-SQL LEFT JOIN이 예외 없이 항상 0행을 반환해(fail-closed)
   *     datasetId/datasetName이 늘 null이 된다(형제 메서드 {@link #execute}는 이미 {@code @Transactional}이 있어
   *     문제가 없었다).
   */
  @Transactional(readOnly = true)
  public SchemaInfoResponse getSchemaInfo(List<Long> datasetIds, DatasetVisibility visibility) {
    // 응답의 방언·스키마는 두 백엔드 모두에 싣는다(빈 결과 경로 포함) — 웹 편집기가 한정 이름(genia_t5.orders)과 ROWNUM/LIMIT
    // 스니펫을 고르는 근거다. Tibero 스키마는 쿼리에 소문자로 써도 대문자로 접히므로 소문자로 내려 PG 쪽 표기와 맞춘다.
    boolean tibero = tiberoQueryService.isTibero();
    // MySQL(WD-1513)은 database 이름이 대소문자를 구분(리눅스)하므로 Tibero 처럼 내리지 않고 {@code GENIA_T{id}} 그대로 낸다.
    boolean mysql = mysqlQueryService.isMysql();
    String dialect = tibero ? "TIBERO" : mysql ? "MYSQL" : "POSTGRESQL";
    String schema =
        tibero
            ? tiberoQueryService.schemaName().toLowerCase(java.util.Locale.ROOT)
            : mysql ? mysqlQueryService.schemaName() : DataSchema.current();

    if (datasetIds != null && datasetIds.isEmpty()) {
      return new SchemaInfoResponse(List.of(), dialect, schema);
    }

    if (tibero || mysql) {
      // Tibero·MySQL 은 테이블이 PG 에 없으므로 information_schema 가 아니라 데이터셋 메타로
      // 만든다(getExternalStoreTables).
      return new SchemaInfoResponse(
          getExternalStoreTables(datasetIds, visibility), dialect, schema);
    }

    // 플랫폼 메타(열람 가능한 데이터셋 + 컬럼 표시 이름)는 리포지토리로, 물리 컬럼은 데이터 저장소에서 따로 읽어 앱에서 합친다(WD-494).
    // 예전에는 information_schema.columns 와 dataset 을 한 SQL 로 조인했다 — 데이터셋이 아닌 data 스키마 테이블(stg_import_*
    // 등)이
    // INNER JOIN 으로 사라지던 것은 메타 맵에 없는 테이블을 건너뛰는 것으로 같다.
    List<DatasetSchemaMeta> metas = datasetRepository.findSchemaMetas(datasetIds, visibility);
    // 테이블 이름 → 메타, 테이블 이름 → (컬럼 → 표시 이름). 같은 테이블 이름이 두 번 오면 둘 다 뒤의 메타가 이긴다(예전과 같은 마지막 우선).
    Map<String, DatasetSchemaMeta> metaByTable = new HashMap<>();
    Map<String, Map<String, String>> displayNamesByTable = new HashMap<>();
    for (DatasetSchemaMeta m : metas) {
      if (m.tableName() != null) {
        metaByTable.put(m.tableName(), m);
        // 표시 이름이 null 일 수 있어 Collectors.toMap 대신 put 루프로 만든다(같은 컬럼 이름은 뒤의 값이 이긴다).
        Map<String, String> displayNames = new HashMap<>();
        for (DatasetSchemaMeta.Column c : m.columns()) {
          displayNames.put(c.columnName(), c.displayName());
        }
        displayNamesByTable.put(m.tableName(), displayNames);
      }
    }
    if (metaByTable.isEmpty()) {
      return new SchemaInfoResponse(List.of(), dialect, schema);
    }

    // 정렬은 예전과 같은 SQL 의 ORDER BY(table_name, ordinal_position) 가 정한다.
    var infoRecords =
        dsl.fetch(
            "SELECT c.table_name, c.column_name, c.data_type "
                + "FROM information_schema.columns c "
                + "WHERE c.table_schema = ? AND c.table_name::text = ANY(?::text[]) "
                + "ORDER BY c.table_name, c.ordinal_position",
            DataSchema.current(),
            metaByTable.keySet().toArray(new String[0]));

    // 물리 컬럼 행을 테이블별로 바로 묶는다. 행이 table_name 순으로 오므로 LinkedHashMap 이 그 순서를 지킨다. 메타 맵에 없는 테이블
    // (데이터셋이 아닌 data 스키마 테이블)은 건너뛰고, 물리 컬럼이 없는 테이블은 행이 없으니 나오지 않는다(예전 INNER JOIN 과 같다).
    // 컬럼 표시 이름은 그 테이블 메타의 컬럼 목록에서 찾는다 — 예전 LEFT JOIN dataset_column 과 같다.
    Map<String, SchemaInfoResponse.TableInfo> tables = new LinkedHashMap<>();
    for (var r : infoRecords) {
      String tableName = r.get("table_name", String.class);
      DatasetSchemaMeta m = metaByTable.get(tableName);
      if (m == null) {
        continue;
      }
      String columnName = r.get("column_name", String.class);
      tables
          .computeIfAbsent(
              tableName,
              k ->
                  new SchemaInfoResponse.TableInfo(
                      m.tableName(), m.datasetName(), m.datasetId(), new ArrayList<>()))
          .columns()
          .add(
              new SchemaInfoResponse.ColumnInfo(
                  columnName,
                  r.get("data_type", String.class),
                  displayNamesByTable.get(tableName).get(columnName)));
    }

    return new SchemaInfoResponse(new ArrayList<>(tables.values()), dialect, schema);
  }

  /**
   * Tibero·MySQL 테넌트의 스키마 정보 — 테이블이 PG 에 없으므로 {@code information_schema} 대신 데이터셋 메타데이터({@code
   * dataset}·{@code dataset_column})로 만든다. 컬럼 순서는 {@code column_order}, 테이블 이름은 스키마 없는 원래 {@code
   * table_name} 이다. 보안 등급(S2) 가시성은 PG 경로와 같은 값을 리포지토리에 넘겨 반드시 건다. 컬럼 없는 데이터셋도 LEFT JOIN 으로 빈 컬럼 목록의
   * 테이블로 나온다.
   */
  // 주의: 이 경로는 메타데이터({@code dataset_column}) 컬럼만 나열한다. PG 경로는 물리 컬럼을 나열하므로 메타 행이 없는 컬럼도 포함하지만
  // 여기서는 나오지 않고, 컬럼 메타가 없는 TABLE 데이터셋은 빈 컬럼 목록의 테이블로 나온다.
  private List<SchemaInfoResponse.TableInfo> getExternalStoreTables(
      List<Long> datasetIds, DatasetVisibility visibility) {
    // 메타는 전부 플랫폼 테이블이라 리포지토리로 읽는다(WD-494). TABLE 저장 방식만 거르는 것은 예전 SQL 조건과 같다.
    // 메타 하나가 곧 테이블 하나다 — table_name 은 테넌트 안에서 유일(idx_dataset_table_name)하고 메타 조회는 테넌트 범위라 묶을 일이
    // 없다. 컬럼 없는 데이터셋은 LEFT JOIN 처럼 빈 컬럼 목록의 테이블로 나온다.
    List<SchemaInfoResponse.TableInfo> tables = new ArrayList<>();
    for (DatasetSchemaMeta m : datasetRepository.findSchemaMetas(datasetIds, visibility)) {
      if (!"TABLE".equals(m.storageType())) {
        continue;
      }
      List<SchemaInfoResponse.ColumnInfo> columns = new ArrayList<>();
      for (DatasetSchemaMeta.Column c : m.columns()) {
        columns.add(
            new SchemaInfoResponse.ColumnInfo(c.columnName(), c.dataType(), c.displayName()));
      }
      tables.add(
          new SchemaInfoResponse.TableInfo(m.tableName(), m.datasetName(), m.datasetId(), columns));
    }
    return tables;
  }

  /**
   * Detect GEOMETRY/GEOGRAPHY columns by inspecting PGobject type via reflection. PostgreSQL driver
   * is runtime-only, so we cannot import PGobject directly.
   */
  private Set<Integer> detectGeometryColumns(org.jooq.Result<?> result) {
    // 이름이 겹치는 컬럼도 구분하도록 위치(0부터)로 돌려준다(WD-85)
    Set<Integer> geomColumns = new LinkedHashSet<>();
    if (result.isEmpty()) return geomColumns;

    var firstRecord = result.get(0);
    int fieldCount = result.fields().length;
    for (int i = 0; i < fieldCount; i++) {
      Object val = firstRecord.get(i);
      if (val != null && "org.postgresql.util.PGobject".equals(val.getClass().getName())) {
        try {
          String pgType = (String) val.getClass().getMethod("getType").invoke(val);
          // PostGIS type can be "geometry", "geography", or schema-qualified like
          // "public"."geometry"
          if (pgType != null
              && (pgType.toLowerCase(Locale.ROOT).contains("geometry")
                  || pgType.toLowerCase(Locale.ROOT).contains("geography"))) {
            geomColumns.add(i);
          }
        } catch (ReflectiveOperationException ignored) {
          // Not accessible — skip
        }
      }
    }
    return geomColumns;
  }

  /** Column name + whether it is a GEOMETRY/GEOGRAPHY type. */
  private record ColumnMeta(String name, boolean isGeometry) {}

  /**
   * Detect column names and geometry types via JDBC ResultSetMetaData using a LIMIT 0 query. This
   * avoids reading actual row data, which can fail for GEOMETRY columns.
   */
  private List<ColumnMeta> detectColumnsViaMetadata(String sql) {
    List<ColumnMeta> columns = new ArrayList<>();
    // 사용자 SQL 을 자기 줄에 얹는다(#741) — 끝이 한 줄 주석(--)이면 닫는 괄호까지 주석이 된다(executor 와 같은 형태)
    String metaSql = "SELECT * FROM (\n" + sql + "\n) _geom_detect LIMIT 0";
    dsl.connection(
        conn -> {
          // 사용자 SQL 이 들어가므로 정적 Statement 로 원문 그대로 보낸다(#753 — ? 를 바인드 자리로 오해하지 않게).
          try (var st = conn.createStatement()) {
            st.setEscapeProcessing(false);
            var rs = st.executeQuery(metaSql);
            var meta = rs.getMetaData();
            for (int i = 1; i <= meta.getColumnCount(); i++) {
              String typeName = meta.getColumnTypeName(i);
              boolean isGeom =
                  typeName != null
                      && (typeName.equalsIgnoreCase("geometry")
                          || typeName.equalsIgnoreCase("geography"));
              columns.add(new ColumnMeta(meta.getColumnLabel(i), isGeom));
            }
          }
        });
    // 래핑 CTE 가 컬럼을 이름으로 가리키므로 겹치는 이름은 고유하게 바꾼다(WD-85)
    List<String> unique = ResultColumnNames.unique(columns.stream().map(ColumnMeta::name).toList());
    for (int i = 0; i < unique.size(); i++) {
      columns.set(i, new ColumnMeta(unique.get(i), columns.get(i).isGeometry()));
    }
    return columns;
  }

  /**
   * GeoJSON 으로 감싼 재실행 SQL 을 취소 가능하게 돌린다(WD-1245 리뷰 후속) — 사용자 SQL 과 같은 무게로 다시 도는 문장이라 취소 등록부에 다시 묶고,
   * 묶은 뒤 이미 취소됐으면 돌리지 않는다. 문장이 돌아오거나 던지면 바로 푼다(뒤의 ROLLBACK/RELEASE 에 취소 신호가 닿지 않게).
   */
  private org.jooq.Result<?> fetchCancellable(String sql, int fetchLimit) {
    dsl.connection(c -> runRegistry.bindCurrent(c));
    try {
      if (runRegistry.isCurrentCancelled()) {
        throw new IllegalStateException(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
      }
      return AdhocSqlStatements.fetch(dsl, sql, fetchLimit);
    } finally {
      runRegistry.unbindCurrent();
    }
  }

  /**
   * Build a CTE-wrapped SQL that replaces GEOMETRY columns with public.ST_AsGeoJSON() calls. Does
   * NOT append LIMIT — caller adds it if needed.
   */
  private String buildGeoJsonWrappedSql(String originalSql, List<ColumnMeta> columns) {
    // CTE 컬럼 별칭으로 원래 이름 대신 columns 의 (고유한) 이름을 붙인다 — 같은 이름 컬럼이 있으면
    // 바깥 SELECT 의 "id" 가 모호해 실행이 실패하기 때문이다(WD-85).
    StringBuilder sb = new StringBuilder("WITH _src(");
    for (int i = 0; i < columns.size(); i++) {
      if (i > 0) sb.append(", ");
      sb.append("\"").append(columns.get(i).name().replace("\"", "\"\"")).append("\"");
    }
    sb.append(") AS (\n");
    sb.append(originalSql);
    // 사용자 SQL 을 자기 줄에 얹는다(#741) — 끝의 한 줄 주석(--)이 닫는 괄호를 삼키지 않게
    sb.append("\n) SELECT ");
    boolean first = true;
    for (var col : columns) {
      if (!first) sb.append(", ");
      first = false;
      String escaped = col.name().replace("\"", "\"\"");
      if (col.isGeometry()) {
        sb.append("public.ST_AsGeoJSON(\"")
            .append(escaped)
            .append("\") AS \"")
            .append(escaped)
            .append("\"");
      } else {
        sb.append("\"").append(escaped).append("\"");
      }
    }
    sb.append(" FROM _src");
    return sb.toString();
  }

  private AnalyticsQueryResponse errorResponse(String message) {
    return new AnalyticsQueryResponse("UNKNOWN", List.of(), List.of(), 0, 0, 0, false, message);
  }

  // ============================================================
  // SQL 실행 에러 포맷터 (PR-2, refs #267, #272)
  //  - PSQLException.getServerErrorMessage() 분해로 LLM 친화적 자연어 인라인 포맷 반환
  //  - jOOQ 가 prefix 로 echo 하는 SQL 본문 제거 (회당 6KB → ~150B)
  //  - 모든 경로 2000자 truncate 가드
  //  - 본문은 데이터셋 SQL 편집기와 함께 쓰도록 AdhocSqlErrorMessages 로 옮겼다(WD-421).
  //  - 흔한 오류(시간 초과·없는 테이블/컬럼 등)는 첫 줄에 한국어 안내를 붙이고 둘째 줄부터 기존 포맷을 둔다(WD-571).
  // ============================================================

  /**
   * 실행 catch 블록에서 응답 error 필드 문자열을 생성한다 — {@link AdhocSqlErrorMessages#formatWithGuide} 에
   * 맡긴다(WD-571: 영어 원문·SQLState 만 나가 시간 초과 등에서 제한·해결 방법을 알 수 없던 문제). 원문 포맷은 둘째 줄부터 그대로 남는다.
   *
   * <p>package-private — same-package 테스트에서 분기 커버리지(truncate, sem==null fallback) 직접 검증을 위해 노출. 외부
   * 호출은 위 catch 블록 한 곳뿐.
   */
  String formatExecutionError(Exception e) {
    return AdhocSqlErrorMessages.formatWithGuide(e);
  }
}
