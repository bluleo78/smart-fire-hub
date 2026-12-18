package com.smartfirehub.pipeline.service.validator;

import com.smartfirehub.dataset.rowsearch.IndexRef;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.storage.mysql.MysqlSqlGuard;
import com.smartfirehub.dataset.storage.tibero.TiberoSqlGuard;
import com.smartfirehub.dataset.storage.tibero.TiberoSqlLexer;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.util.SqlValidationUtils;
import com.smartfirehub.pipeline.exception.TiberoUnqualifiedTableException;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.LastRunAtPlaceholder;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.reflect.Array;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import net.sf.jsqlparser.JSQLParserException;
import net.sf.jsqlparser.expression.AnalyticExpression;
import net.sf.jsqlparser.expression.Function;
import net.sf.jsqlparser.expression.StringValue;
import net.sf.jsqlparser.expression.operators.relational.ParenthesedExpressionList;
import net.sf.jsqlparser.parser.CCJSqlParserConstants;
import net.sf.jsqlparser.parser.CCJSqlParserUtil;
import net.sf.jsqlparser.parser.ParseException;
import net.sf.jsqlparser.parser.Token;
import net.sf.jsqlparser.schema.Column;
import net.sf.jsqlparser.schema.Table;
import net.sf.jsqlparser.statement.Statement;
import net.sf.jsqlparser.statement.Statements;
import net.sf.jsqlparser.statement.create.table.ColDataType;
import net.sf.jsqlparser.statement.delete.Delete;
import net.sf.jsqlparser.statement.insert.Insert;
import net.sf.jsqlparser.statement.select.AllTableColumns;
import net.sf.jsqlparser.statement.select.GroupByElement;
import net.sf.jsqlparser.statement.select.PlainSelect;
import net.sf.jsqlparser.statement.select.Select;
import net.sf.jsqlparser.statement.select.SelectItem;
import net.sf.jsqlparser.statement.select.TableStatement;
import net.sf.jsqlparser.statement.select.WithItem;
import net.sf.jsqlparser.statement.update.Update;
import org.springframework.stereotype.Component;

/**
 * 사용자 작성 SQL 이 도는 여러 호출 문맥(파이프라인 SQL 스텝, 데이터셋 애드혹 쿼리, 애널리틱스)이 공유하는 안전 정책 검증기.
 *
 * <p>허용 규칙:
 *
 * <ul>
 *   <li>정확히 1개의 SQL 스테이트먼트 (trailing 세미콜론 외 추가 금지)
 *   <li>최상위 형태가 SELECT / INSERT / UPDATE / DELETE 중 하나
 *   <li>참조하는 모든 테이블의 스키마가 {@link #allowedSchema}(문맥마다 다를 수 있음). 미한정(스키마 없음) 참조 허용 여부는 {@link
 *       #allowUnqualifiedTables} 참조
 *   <li>위험 함수({@code pg_read_file}, {@code lo_import}, {@code dblink_connect} 등) 호출 금지
 * </ul>
 *
 * <p>이중 방어 — DB 역할({@code pipeline_executor} 등)이 시스템 함수/스키마를 차단하지만, 애플리케이션 레이어에서 조기 차단하여 명확한 에러를
 * 제공한다. (#136, #385)
 *
 * <p><b>순회 방식 — 절을 열거하지 않고 AST 객체 그래프 전체를 리플렉션으로 훑는다(#385 재재리뷰 C1).</b> 예전에는 {@code
 * TablesNamesFinder}(절 단위 visitor)를 세 벌 상속해 테이블/함수/INTO 를 각각 검사했는데, 이 방식은 {@code ORDER BY}, {@code
 * GROUP BY}, {@code IS [NOT] NULL} 피연산자, {@code FILTER (WHERE ...)}, {@code OVER (...)}, {@code
 * RETURNING}, UPDATE/DELETE 의 {@code WHERE} 등 이미 다루는 절 밖의 함수·테이블 참조를 통째로 못 봤다(실측: {@code ORDER BY
 * pg_sleep(5)}, {@code RETURNING pg_sleep(5)}, {@code WHERE pg_sleep(5) IS NULL}, {@code ORDER BY
 * (SELECT count(*) FROM public.usr)} 전부 통과 — 마지막 것은 스키마 화이트리스트까지 뚫었다). 절을 하나씩 추가하는 방식은 다음 절에서 또
 * 뚫린다(이게 세 번째 재발이었다) — 그래서 {@link AstNodeCollector}가 절을 전혀 모른 채 파싱된 객체 그래프를 리플렉션 게터로 전수 방문해 모든
 * {@link Function}/{@link Table}/{@link PlainSelect} 노드를 모은다. 새 절이 생겨도(JSqlParser 버전업 등) 그 절의 필드도
 * 게터를 통해 자동으로 방문되므로 이 사각이 구조적으로 재발하지 않는다.
 *
 * <p><b>원리적 한계 — "AST 가 다 막아 준다"고 오해하지 말 것(#385 최종 리뷰 m5).</b> {@link #requireDataSchemaOnly}의 스키마
 * 화이트리스트는 SQL 문법상 <i>테이블 참조 노드</i>로 나타나는 이름만 볼 수 있다. 인자가 **문자열 리터럴**인 함수 — {@code
 * query_to_xml('SELECT ... FROM public.t', ...)}, {@code nextval('public.some_seq')}, {@code
 * 'public.v'::regclass} 등 — 는 그 문자열 안의 테이블 이름을 AST 파서가 볼 수 없다(문자열 리터럴 노드일 뿐 테이블 참조가 아니다). 이런 함수는
 * **deny-list({@link #BLOCKED_FUNCTIONS})가 유일한 방어**다 — 스키마 화이트리스트로 막을 수 있다고 가정하고 함수를 빠뜨리면 그 함수가 곧
 * 우회 경로가 된다. 새 함수를 검토할 때 "인자가 문자열이고 그 문자열이 SQL 조각으로 재해석되는가"를 반드시 확인하라.
 *
 * <p><b>캐스트의 대상 타입도 같은 사각이었다(#755).</b> 위의 {@code 'public.v'::regclass} 형태는 이름을 추측해야 하고 권한 없는
 * 스키마에서는 {@code permission denied} 로 막혔지만, <b>정수 OID → reg* 캐스트</b> ({@code g::regclass}, 타입 리터럴
 * {@code regclass '16384'})는 출력 함수가 권한 검사 없이 이름을 돌려줘 {@code generate_series} 범위 스캔만으로 다른 테넌트의
 * 스키마·테이블·롤 이름이 전부 열거됐다. 이제 {@link #requireNoOidAliasTypes}가 문자열 리터럴 형태까지 포함해 reg* 타입으로의 변환 자체를
 * 거부한다 — 새 규칙을 볼 때 "함수 노드·테이블 노드가 아닌 곳(타입 이름, 별칭 자리)에서 카탈로그가 읽히는가"도 확인하라.
 *
 * <p><b>또 다른 심층 방어 손실 — 한정된 컬럼 참조({@code SELECT public.usr.email FROM data.t})는 이 검증기를 통과한다(#385
 * 재재재리뷰 minor 2, 코드 변경 없이 기록만).</b> {@code public.usr.email} 은 {@link
 * net.sf.jsqlparser.schema.Column}(테이블 한정자 "public.usr" + 컬럼 "email")로 파싱되고, {@code
 * Column.getTable()} 은 위에서 이미 설명한 이유로(진짜 FROM 소스가 아니라 컬럼 한정자) {@link AstNodeCollector}가 의도적으로 walk
 * 하지 않는다. 실측상 우회는 아니다 — {@code data.t} 에 실제로 존재하지 않는 테이블을 컬럼 한정자로 대면 PostgreSQL 이 "missing
 * FROM-clause entry for table" 로 자연스럽게 거부한다(스스로 방어됨). 다만 이 검증기 레벨에서는 걸러지지 않으므로, DB 실행 전에 명확한 에러
 * 메시지를 주는 조기 차단 계층 하나가 빠진 상태다 — 트레이드오프다: 컬럼 한정자를 일반 테이블 참조처럼 취급하면 정상 쿼리(별칭 있는 JOIN 등, {@code
 * allows_cte_referencing_only_data_schema} 류)가 깨진다는 것을 이미 실측했으므로(Column/ AllTableColumns 제외 로직 참고)
 * 이 손실을 받아들인다.
 *
 * <p><b>이월 — {@code WITH c AS MATERIALIZED (...)}를 JSqlParser 가 못 파싱한다(#385 코드리뷰 후속, 고치지 않음).</b>
 * PostgreSQL 12+ 의 합법 구문({@code MATERIALIZED}/{@code NOT MATERIALIZED} 힌트)인데 실측(JSqlParser 5.0):
 * {@code ParseException: Encountered unexpected token: "MATERIALIZED"}. 이 검증기를 지나는 사용자가 이 구문을 쓰면 파싱
 * 실패로 400 이 되어(R8, 파싱 실패 폴백 없음) 합법 PG 문이 거부된다 — 밴드 범위 밖이라 지금은 고치지 않는다. 밴드 종료 시 별도 이슈로 올린다.
 */
@Slf4j
@Component
public class SqlValidator {

  /**
   * 허용 스키마를 <b>검증 시점에</b> 해석하는 공급자. 호출 문맥마다 다를 수 있어 인스턴스 필드로 둔다(스레드 안전 — 참조는 생성 후 불변이고, 공급자 구현은
   * 부수효과 없이 값만 돌려준다).
   *
   * <p><b>왜 {@code String} 이 아니라 {@code Supplier<String>} 인가(P3-b1 R7).</b> 이 클래스는
   * {@code @Component} <b>싱글턴</b>이고, 테넌트별 스키마명을 주는 {@link DataSchema#current()} 는 테넌트 컨텍스트를
   * <b>요구</b>한다(없으면 {@code MissingTenantScopeException}). 생성 시점에 스키마명을 확정하면 스프링이 빈을 만드는 그 순간(요청 밖 =
   * 테넌트 없음)에 기동이 깨진다. {@code DataTableQueryService}/{@code AnalyticsQueryExecutionService} 가 {@link
   * #forAdhocDataSchemaQueries()} 를 <b>필드 초기화</b>로 부르는 것도 같은 이유로 생성 시점이다. 그래서 값이 아니라 "값을 얻는 방법"을
   * 들고, 실제 해석은 {@link #validate(String)} 가 호출되는 시점(= 항상 테넌트 스코프 안)으로 미룬다.
   */
  private final Supplier<String> allowedSchemaSupplier;

  /**
   * 스키마 없는(미한정) 테이블 참조를 허용할지 여부.
   *
   * <p>⚠ 미한정 이름은 호출부가 {@code SET LOCAL search_path} 를 **단일 스키마**로 고정했을 때만 안전하다. 두 스키마(예: {@code
   * 'data', 'public'})를 세우는 호출부는 이 플래그를 켜면 안 된다 — 미한정 이름이 어느 스키마로 해석될지 애플리케이션 레이어에서 알 수 없기 때문이다.
   *
   * <p>⚠⚠ 그 전제에도 예외가 하나 있다: {@code pg_catalog} 는 {@code search_path} 설정과 무관하게 **항상 암묵적으로 가장 먼저
   * 검색된다**(PostgreSQL 고정 동작). 즉 {@code search_path = 'data'} 로만 좁혀도 미한정 {@code pg_tables}, {@code
   * pg_roles} 같은 카탈로그 뷰는 여전히 해석된다 — 다른 스키마의 테이블 이름, 롤 목록 등이 새는 경로다 (#385 Task 3 실측: {@code SELECT *
   * FROM pg_tables} 가 172행을 반환, 그중 104건이 {@code data}/{@code pg_catalog}/{@code information_schema}
   * 밖 스키마). {@link #requireDataSchemaOnly}가 미한정 이름의 {@code pg_} 접두어를 별도로 거부하는 이유가 이것이다 — 지우면 이 구멍이
   * 다시 열린다.
   */
  private final boolean allowUnqualifiedTables;

  /**
   * 대상 DB 모드(WD-77 Tibero, WD-1513 MySQL). Tibero 모드가 켜지면 세 가지가 달라진다.
   *
   * <ul>
   *   <li>식별자 접기 — 따옴표 없는 이름을 PG 처럼 소문자가 아니라 Tibero 처럼 <b>대문자</b>로 접는다. CTE 이름 대조·참조 테이블 추출이 모두 이
   *       규칙을 따른다(PG 접기로 대조하면 {@code WITH "orders" AS (…) SELECT * FROM orders} 의 {@code orders} 가
   *       CTE 로 오인돼 실제 테이블 {@code ORDERS} 가 판정에서 빠진다).
   *   <li>미한정 {@code DUAL} 하나만 허용 — FROM 절이 필수인 Tibero 에서 상수 조회에 쓰는 시스템 의사 테이블이다.
   *   <li>{@link #validate} 진입 시 Tibero 가드(대체 따옴표·문장 종류·위험 패키지·남의 스키마 함수 호출)를 먼저 돈다.
   * </ul>
   *
   * <p>PG 검증기(기본 생성자·{@link #forAdhocDataSchemaQueries()})는 항상 {@link Mode#POSTGRESQL} 이다 — 기존 동작은
   * 한 줄도 바뀌지 않는다. MySQL 모드(WD-1513)는 {@link #forMysqlSchema} 참조.
   */
  private final Mode mode;

  /**
   * 검증기가 판정하는 대상 DB 방언(WD-1513 — 예전 {@code boolean tibero} 이분법을 셋으로 넓혔다). PG·Tibero 분기 결과는 예전과 같다.
   */
  private enum Mode {
    POSTGRESQL,
    TIBERO,
    MYSQL
  }

  /** Tibero 모드인가 — 예전 {@code tibero} 필드 자리. */
  private boolean tibero() {
    return mode == Mode.TIBERO;
  }

  /** MySQL 모드인가(WD-1513). */
  private boolean mysql() {
    return mode == Mode.MYSQL;
  }

  /** Tibero 대체 따옴표({@code q'[..]'}) 거부 안내 — 검증기와 보안 게이트가 같은 문구를 쓴다. */
  public static final String TIBERO_ALTERNATIVE_QUOTING_MESSAGE =
      "Tibero 대체 따옴표(q'..')는 지원하지 않습니다. 작은따옴표 두 번('')으로 써 주세요.";

  /** Tibero 시스템 의사 테이블 이름(대문자 접기 결과) — 미한정으로 허용하는 유일한 이름. */
  public static final String TIBERO_DUAL = "DUAL";

  /**
   * 파이프라인 SQL 스텝 등 기존 호출부를 위한 기본 생성자(= 스프링 빈). 정책은 그대로 유지한다 — 허용 스키마는 <b>현재 테넌트의 데이터 스키마</b>, 미한정
   * 테이블 참조는 거부.
   *
   * <p>스키마명을 리터럴로 적지 않고 {@link DataSchema#current()} 에서 파생시킨다(P3-b1 R7). 리터럴을 남기면 P3-b2 가 스키마를
   * 테넌트별로 개명하는 순간 이 검증기만 남의 스키마 이름을 허용하게 된다.
   */
  public SqlValidator() {
    this(DataSchema::current, false);
  }

  /**
   * 허용 스키마와 미한정 테이블 허용 여부를 호출 문맥에서 주입받는 생성자.
   *
   * <p>스키마명을 <b>고정 문자열</b>로 받는 형태를 유지한다 — 단위 테스트가 리터럴 정책({@code new SqlValidator("data", true)} 등)을
   * 직접 세워 규칙 자체를 검증하는 용도다. 프로덕션 호출부는 이 생성자를 쓰지 않고 무인자 생성자나 {@link #forAdhocDataSchemaQueries()} 를
   * 쓴다(둘 다 테넌트에서 파생한다).
   *
   * @param allowedSchema 참조를 허용할 유일한 스키마명
   * @param allowUnqualifiedTables 스키마 없는 테이블 참조 허용 여부 — 안전 전제는 {@link #allowUnqualifiedTables} 참조
   */
  public SqlValidator(String allowedSchema, boolean allowUnqualifiedTables) {
    this(() -> allowedSchema, allowUnqualifiedTables);
  }

  /** 허용 스키마를 <b>검증 시점에</b> 해석하는 공급자를 주입받는 생성자 — 근거는 {@link #allowedSchemaSupplier} 참조. */
  private SqlValidator(Supplier<String> allowedSchemaSupplier, boolean allowUnqualifiedTables) {
    this(allowedSchemaSupplier, allowUnqualifiedTables, Mode.POSTGRESQL);
  }

  /**
   * 모든 생성 경로가 모이는 생성자 — TIBERO 는 {@link #forTiberoSchema}, MYSQL 은 {@link #forMysqlSchema} 만 켠다.
   */
  private SqlValidator(
      Supplier<String> allowedSchemaSupplier, boolean allowUnqualifiedTables, Mode mode) {
    this.allowedSchemaSupplier = allowedSchemaSupplier;
    this.allowUnqualifiedTables = allowUnqualifiedTables;
    this.mode = mode;
  }

  /**
   * Tibero 테넌트의 파이프라인 SQL 검증기를 만든다(WD-77, 스펙 §5.0·§5.4).
   *
   * <p>PG 와 같은 원칙이다 — 사용자는 실제 스키마({@code GENIA_T{id}})를 붙여 쓰고, 그 스키마로 한정된 참조만 허용한다. 비교는 Tibero 식별자
   * 규칙을 따른다 — 따옴표 없는 스키마는 대문자로 접어, 따옴표 스키마는 대소문자 그대로 정확히 비교한다(인용 소문자 {@code "genia_t5"} 는 다른 스키마라
   * 거부, {@link #isAllowedSchema} 참조). 미한정 참조는 거부하되 {@code DUAL} 하나만 예외다. PG 전용 카탈로그·함수 차단 목록과 함수
   * 허용목록은 그대로 공유한다(정책이 두 곳으로 갈라지지 않게).
   *
   * <p>테넌트별로 스키마가 달라 스프링 빈이 아니라 호출마다 만든다 — 생성 비용은 필드 셋이고 파싱 스레드 풀은 정적 공유다.
   *
   * @param tiberoSchema 테넌트 OWNER 스키마(예: {@code GENIA_T5})
   */
  public static SqlValidator forTiberoSchema(String tiberoSchema) {
    return new SqlValidator(() -> tiberoSchema, false, Mode.TIBERO);
  }

  /**
   * MySQL 테넌트의 사용자 SQL 검증기를 만든다(WD-1513).
   *
   * <ul>
   *   <li>식별자: 백틱만 벗기고 대소문자는 그대로 비교한다 — 리눅스 MySQL({@code lower_case_table_names=0})은 database·테이블
   *       이름이 대소문자를 가린다. 접어서 비교하면 {@code WITH t AS (…) SELECT * FROM T} 의 실제 테이블 {@code T} 가 CTE 로
   *       오인돼 판정에서 빠진다.
   *   <li>스키마: 한정 이름은 테넌트 database({@code GENIA_T{id}}) 하나만 허용 — {@code information_schema}·{@code
   *       mysql}·{@code performance_schema}·{@code sys}·다른 테넌트 database 는 모두 다른 이름이라 거부된다. 미한정 이름은
   *       허용한다 — 실행 연결(RO)의 기본 database 가 테넌트 database 라 그곳으로 해석된다.
   *   <li>함수: MySQL 전용 허용목록({@link #MYSQL_ALLOWED_FUNCTIONS})만 — 공용(PG) 목록은 쓰지 않는다. 한정 함수 호출({@code
   *       db.fn(…)})은 다른 database 의 저장 함수라 거부한다.
   *   <li>어휘: 파싱 전에 {@link MysqlSqlGuard#requireLexicallyUnambiguous}, {@link #validate} 는 그 위에
   *       {@link MysqlSqlGuard#requireAllowedStatement} 를 먼저 돈다. 파서는 백슬래시 이스케이프 모드로 읽는다(세션 모드에
   *       {@code NO_BACKSLASH_ESCAPES} 가 없다).
   * </ul>
   *
   * @param database 테넌트 database 이름(예: {@code GENIA_T5}) — 사용자가 쓴 이름과 대소문자까지 같아야 통과한다
   */
  public static SqlValidator forMysqlSchema(String database) {
    return new SqlValidator(() -> database, true, Mode.MYSQL);
  }

  /**
   * MySQL 테넌트의 어휘 모호성 검사 — 판정기(JSqlParser)와 MySQL 이 주석·문자열 경계를 다르게 자를 수 있는 표기를 거부한다. 규칙은 {@link
   * MysqlSqlGuard#requireLexicallyUnambiguous} 하나이고, 여기서는 기존 검증 예외로 감싼다(같은 400 경로).
   *
   * @throws UnsafeSqlException 모호한 표기가 있을 때(한국어 안내)
   */
  public static void requireMysqlLexicallyUnambiguous(String sql) {
    try {
      MysqlSqlGuard.requireLexicallyUnambiguous(sql);
    } catch (MysqlSqlGuard.Rejected e) {
      throw new UnsafeSqlException(e.getMessage(), e);
    }
  }

  /** MySQL 모드에서 PG 규칙 검증보다 먼저 도는 가드 — 문장 종류·위험 함수·잠금/파일 구절·변수. 거부는 {@link UnsafeSqlException}. */
  private static void requireMysqlGuards(String sql) {
    try {
      MysqlSqlGuard.requireAllowedStatement(sql);
    } catch (MysqlSqlGuard.Rejected e) {
      throw new UnsafeSqlException(e.getMessage(), e);
    }
  }

  /**
   * Tibero 테넌트의 어휘 모호성 검사(스펙 §4.3·§5.4) — PG 테넌트의 {@link PgLexicalAmbiguityCheck} 자리에 대신 쓴다.
   * 검증기(Tibero 모드)와 보안 게이트가 공유한다.
   *
   * <p>판정은 "JSqlParser 와 Tibero 가 주석·문자열 경계를 같게 자르는가"다. Tibero 규칙(중첩 없는 블록 주석, 백슬래시가 특수하지 않은 문자열)은
   * JSqlParser 와 같게 잘려서 PG 검사가 막던 {@code 'C:\'}·{@code /* a /* b *}{@code /} 는 통과한다. 이 Tibero 규칙은
   * 실서버로 고정했다(db-executor {@code TiberoLiveSqlTest.live_lexicalFacts}: {@code 'a\'} → {@code a\},
   * 중첩 없는 블록 주석, {@code \r} 로 끝나는 {@code --}, {@code q'[..]'} 지원). 다음만 거부한다.
   *
   * <ul>
   *   <li>Tibero 대체 따옴표({@code q'[..]'}·{@code nq'..'}) — 같은 값은 {@code ''} 로 쓸 수 있다.
   *   <li>닫히지 않은 따옴표·주석 — 어디까지가 코드인지 알 수 없다.
   *   <li>코드 영역의 {@code //}·백틱·단독 {@code E'..'}·{@code $$} — JSqlParser 만 주석·인용으로 읽는 표기다. 실측:
   *       {@code SELECT 0 * 1 //* c *}{@code / 1 + (SELECT a FROM hidden) …} 를 JSqlParser 는 {@code
   *       //} 뒤를 줄 주석으로 버려 테이블 0개로 보고, Tibero 는 나눗셈 + 블록 주석으로 읽어 hidden 을 읽는다. Tibero 에는 이 표기들의 정당한
   *       용도가 없다.
   * </ul>
   *
   * @throws UnsafeSqlException 위 표기가 있을 때(한국어 안내)
   */
  public static void requireTiberoLexicallyUnambiguous(String sql) {
    String masked;
    boolean alternative;
    try {
      alternative = TiberoSqlLexer.hasAlternativeQuoting(sql);
      masked = TiberoSqlLexer.maskLiteralsAndComments(sql);
    } catch (IllegalArgumentException e) {
      // 닫히지 않은 따옴표·주석은 어디까지가 코드인지 알 수 없다 — fail-closed
      // 문구는 Tibero 가드와 하나다(db-executor 재검증과 같은 안내).
      throw new UnsafeSqlException(TiberoSqlGuard.UNTERMINATED_MESSAGE, e);
    }
    if (alternative) {
      throw new UnsafeSqlException(TIBERO_ALTERNATIVE_QUOTING_MESSAGE);
    }
    rejectJsqlParserOnlyNotations(sql, masked);
  }

  /**
   * 코드 영역(문자열·주석을 공백으로 지운 {@code masked}, 큰따옴표 식별자 안은 건너뜀)에서 JSqlParser 만 특별하게 읽는 표기를 거부한다 — 근거는
   * {@link #requireTiberoLexicallyUnambiguous} 참조.
   */
  private static void rejectJsqlParserOnlyNotations(String sql, String masked) {
    boolean inQuotedIdentifier = false;
    for (int i = 0; i < masked.length(); i++) {
      char c = masked.charAt(i);
      if (c == '"') {
        inQuotedIdentifier = !inQuotedIdentifier; // "" 이스케이프는 두 번 뒤집혀 그대로다
        continue;
      }
      if (inQuotedIdentifier) {
        continue;
      }
      char next = i + 1 < masked.length() ? masked.charAt(i + 1) : '\0';
      // 다음 글자는 원문으로 본다 — "//*" 의 두 번째 / 는 Tibero 에겐 블록 주석 시작이라 masked 에서 공백이 되지만, JSqlParser 는 "//"
      // 를 줄 주석으로 읽는다(실측 우회 형태가 정확히 이것이다).
      if (c == '/' && i + 1 < sql.length() && sql.charAt(i + 1) == '/') {
        throw new UnsafeSqlException("Tibero SQL 에서 '//' 는 허용되지 않습니다. 주석은 -- 또는 /* */ 를 쓰세요.");
      }
      if (c == '`') {
        throw new UnsafeSqlException("Tibero SQL 에서 백틱(`)은 허용되지 않습니다. 식별자는 큰따옴표로 감싸세요.");
      }
      if (c == '$' && next == '$') {
        throw new UnsafeSqlException("Tibero SQL 에서 '$$' 는 허용되지 않습니다.");
      }
      // 단독 E/e 바로 뒤에서 문자열이 시작하면 JSqlParser 는 백슬래시 이스케이프 문자열로 읽는다(Tibero 에는 없는 표기).
      // masked 에서 문자열은 공백이 되므로 원문의 여는 따옴표 위치로 본다.
      if ((c == 'E' || c == 'e')
          && i + 1 < sql.length()
          && sql.charAt(i + 1) == '\''
          // 단어 경계는 어휘 분석기의 식별자 문자 규칙을 그대로 쓴다(규칙을 한 곳에 둔다).
          && (i == 0 || !TiberoSqlLexer.isIdentChar(masked.charAt(i - 1)))) {
        throw new UnsafeSqlException("Tibero SQL 에서 E'..' 문자열 표기는 허용되지 않습니다. 일반 '..' 를 쓰세요.");
      }
    }
  }

  /**
   * Tibero 모드에서 PG 검증보다 먼저 도는 가드(스펙 §5.4). 거부는 기존 검증 예외({@link UnsafeSqlException})로 감싸 같은 400 경로를
   * 탄다.
   *
   * <p>순서: Tibero 어휘 검사(대체 따옴표·닫히지 않은 리터럴 등) → 단일 문장·첫 키워드·위험 패키지({@code DBMS_}·{@code UTL_}·{@code
   * SYS.} 등) → 테넌트 스키마가 아닌 스키마로 한정된 함수 호출. 문자열 안 SQL 을 실행하는 함수는 AST 테이블 판정으로 볼 수 없어 이 이름 대조가 유일한
   * 방어다.
   */
  private void requireTiberoGuards(String sql, String tenantSchema) {
    requireTiberoLexicallyUnambiguous(sql);
    try {
      TiberoSqlGuard.requireAllowedStatement(sql);
      TiberoSqlGuard.requireNoForeignSchemaCalls(sql, tenantSchema);
    } catch (TiberoSqlGuard.Rejected e) {
      throw new UnsafeSqlException(e.getMessage(), e);
    }
  }

  /**
   * 이 검증기의 식별자 접기 규칙 — PG 모드는 {@link #foldIdentifier}, Tibero 모드는 {@link #foldTiberoIdentifier},
   * MySQL 모드는 {@link #foldMysqlIdentifier}.
   */
  private String fold(String raw) {
    return switch (mode) {
      case TIBERO -> foldTiberoIdentifier(raw);
      case MYSQL -> foldMysqlIdentifier(raw);
      case POSTGRESQL -> foldIdentifier(raw);
    };
  }

  /** 식별자 인용 문자 — MySQL 은 백틱, PG·Tibero 는 큰따옴표. 점 세기·따옴표 벗기기가 이 문자를 따른다. */
  private char quoteChar() {
    return mysql() ? '`' : '"';
  }

  /**
   * 이 검증 호출에서 허용할 스키마명. 호출마다 공급자에 다시 묻는다 — 싱글턴 검증기 하나가 여러 테넌트의 요청을 처리하므로, 한 번 해석해 캐시하면 첫 요청의 테넌트
   * 스키마가 이후 모든 테넌트에 적용되는 크로스 테넌트 결함이 된다.
   */
  private String allowedSchema() {
    return allowedSchemaSupplier.get();
  }

  /**
   * 데이터셋 애드혹 쿼리·애널리틱스 직접 실행 경로 전용 인스턴스를 만든다. (#385 코드리뷰 R1)
   *
   * <p>두 호출부({@code DataTableQueryService}, {@code AnalyticsQueryExecutionService})가 각자 리터럴 정책의
   * 검증기를 필드로 만들면서 "스프링 빈은 파이프라인 정책(무인자 = 미한정 거부)이라 재사용할 수 없다"는 거의 같은 근거 주석을 따로 적어 뒀다(이 저장소의 복붙 재발
   * 패턴) — 근거를 이 팩터리 한 곳에만 남기고 호출부는 이 메서드만 부르게 한다. <b>현재 테넌트의 데이터 스키마</b>만 허용하고 미한정(스키마 없음) 테이블·시퀀스
   * 참조도 허용하는 정책이다. 검증기는 불변(생성자만 정책을 갖고 이후 상태가 없음)이라 각 호출부가 필드로 캐시해 재사용해도 스레드 안전하다 — 허용 스키마를 값이 아니라
   * 공급자로 들기 때문에 <b>필드 초기화 시점에 테넌트가 없어도</b> 안전하다 ({@link #allowedSchemaSupplier} 참조).
   *
   * <p>파이프라인 SQL 스텝은 이 팩터리를 쓰지 않는다 — 스프링이 관리하는 무인자 빈({@code allowUnqualifiedTables=false})이 그 경로의
   * 정책이고, 애드혹/애널리틱스와 정책이 다르므로(미한정 허용 여부) 공유 빈을 쓰면 안 된다.
   */
  public static SqlValidator forAdhocDataSchemaQueries() {
    return new SqlValidator(DataSchema::current, true);
  }

  /**
   * SELECT 본문 등에서 호출 가능한 위험 함수 deny-list.
   *
   * <p>AST 통과(SELECT 형태)이지만 실제로는 파일/네트워크/DB 카탈로그를 노출하는 함수들. DB 역할이 EXECUTE 권한을 갖지 않더라도 애플리케이션 레이어에서
   * 조기 차단하여 명확한 에러를 제공한다.
   *
   * <p>{@code public} 스키마의 {@code SECURITY DEFINER} 함수 5개(RLS 를 의도적으로 우회하도록 설계된 함수 — {@code
   * TenantSchemaConformanceTest.KNOWN_SECURITY_DEFINER_FUNCTIONS} 참고)도 여기 포함한다. 이 함수들은 {@code
   * PUBLIC EXECUTE} 권한을 갖고 있어(정상적인 permitAll 호출부를 위한 것) 미한정 호출이 실제로 실행된다(#385 Task 4 리뷰어 실측).
   * {@code provision_tenant_defaults} 는 변경 함수라 위험이 특히 크다. deny-list 는 정확하고 값싸지만 "새 definer 함수가 추가돼도
   * 아무것도 빨개지지 않는" 사각을 못 막으므로, {@code SqlValidatorSecurityDefinerConformanceTest}가 {@code pg_proc}에서
   * 이 5개를 전수 발견해 이 목록(또는 문서화된 허용목록)에 있는지 구조적으로 검사한다 — 이 목록을 손으로만 믿지 마라.
   *
   * <p>PostGIS 함수(예: {@code ST_AsGeoJSON})는 {@code SECURITY DEFINER}가 아니고 미한정 호출이 정상 사용례이므로 여기 포함하지
   * 않는다 — {@code public} 함수 전면 차단은 하지 않는다.
   *
   * <p>{@code pg_sleep} 도 차단한다(#385 Task 2 실측: dev {@code saved_query} 에 {@code SELECT
   * pg_sleep(5)}가 저장돼 있었다 — 펜테스트 흔적으로 보인다). 데이터셋 애드혹/애널리틱스 두 경로 모두 {@code SET LOCAL
   * statement_timeout='30s'}가 걸려 있어 쿼리 **지속 시간**은 묶이지만, {@code pg_sleep} 은 그 시간 동안 **커넥션을 점유**한다 —
   * 커넥션 풀 고갈(DoS)로 이어질 수 있고 쿼리 UI 에 정당한 사용례가 없다. deny-list 는 파이프라인/애드혹/애널리틱스가 공유하므로 파이프라인 SQL 스텝에도
   * 함께 적용되는 것을 알고 받아들인 판정이다(dev 이력에 파이프라인에서 의도적 지연을 쓰는 사용례는 없었다).
   *
   * <p>{@code query_to_xml} 계열(및 형제 {@code table_to_xml}/{@code database_to_xml}, 각각의 {@code
   * _and_xmlschema}/{@code _xmlschema} 변형, {@code pg_get_viewdef})도 최종 리뷰에서 추가했다 — **가장 심각한 우회였다**:
   * 이 함수들은 인자로 **SQL 문자열 리터럴을 받아 그 안에서 별도 쿼리를 실행**한다. 그 문자열 안의 테이블 참조는 {@link AstNodeCollector}가
   * 아무리 절을 전수 방문해도 절대 못 본다 — 순회 사각이 아니라 AST 상 문자열 리터럴일 뿐 테이블 참조 노드가 아니기 때문이다(원리적 한계, 클래스 상단 문서 참고).
   * 실측: {@code search_path='data'} 로 좁힌 애드혹 경로에서도 {@code SELECT query_to_xml('SELECT count(*) c
   * FROM public."user"', true, false, '')} 가 성공했다(`<c>7777</c>` 반환) — 스키마 화이트리스트를 완전히 무력화한다. DML 은
   * "non-volatile function" 오류로 자체 차단되지만 **임의 SELECT 전면 열람**은 열려 있었다. {@code pg_get_viewdef}(뷰 정의
   * 노출)도 같은 성격 — 인자가 이름/oid 든 문자열이든 그 안에서 별도 조회를 도는 함수 계열은 원리적으로 AST 화이트리스트를 우회하므로 여기서만 막을 수
   * 있다({@link #unqualifiedTableNames} 근처 클래스 상단 주석의 "원리적 한계" 참고). 이 함수들은 파이프라인 SQL 스텝에도 정당한 용도가
   * 없다(테이블 값을 조회하는 것이 목적이면 일반 SELECT 로 충분) — 공유 deny-list 를 그대로 적용한다.
   *
   * <p>{@code resolve_trigger_tenant_by_token_hash} 등 정의자 함수 5개와 {@code query_to_xml} 계열은 파이프라인 SQL
   * 스텝 경로(무인자 {@code SqlValidator}, strict 모드)에도 함께 걸린다 — deny-list 를 공유하기 때문이다. 파이프라인 replay
   * 코퍼스({@code StoredUserSqlReplayTest})는 애드혹/애널리틱스 저장 쿼리만 덮고 파이프라인 SQL 스텝 이력은 덮지 않으므로, 이 함수들이 기존
   * 파이프라인 스텝에서 쓰인 적이 있는지는 이 초록 스위트로 보장되지 않는다. dev 파이프라인 SQL 스텝에 이 함수들을 호출하는 정당한 용도가 있다는 근거는
   * 없었고(카탈로그 열람·정의자 함수 호출은 ETL 변환 로직에 필요할 이유가 없다), 있다면 차단이 옳은 방향이라 판단했다 — 근거가 이 판단을 뒤집으면 파이프라인 전용
   * 예외를 검증기에 추가해야 한다(현재는 그런 신호가 없다).
   */
  static final Set<String> BLOCKED_FUNCTIONS =
      Set.of(
          "pg_read_file",
          "pg_read_binary_file",
          "pg_ls_dir",
          "pg_stat_file",
          "pg_sleep",
          "lo_import",
          "lo_export",
          "dblink",
          "dblink_connect",
          "dblink_connect_u",
          "dblink_exec",
          "current_setting",
          "set_config",
          "resolve_trigger_tenant_by_token_hash",
          "resolve_trigger_tenant_by_webhook_id",
          "provision_tenant_defaults",
          "resolve_slack_workspace_tenant_by_team_id",
          "outbox_tenant_ids",
          // V149: 프로액티브 정리기가 활성 실행이 있는 테넌트만 돌려고 쓰는 SECURITY DEFINER(outbox_tenant_ids 와 같은 모양).
          // 사용자 SQL 이 부를 이유가 없다 — 차단한다.
          "proactive_active_execution_tenant_ids",
          // V123: 증분 처리 책갈피 후보값(가장 오래된 활성 트랜잭션 시작 시각) 계산용 SECURITY DEFINER.
          // IncrementalCursorService 가 DSLContext 로 직접 호출하는 전용 경로이지, 사용자 파이프라인
          // SQL 스텝이 호출할 이유가 없다(카탈로그 열람과 마찬가지로 애드혹 SQL 경로에서 미한정 허용할
          // 근거가 없다) — 차단한다.
          "fh_incremental_cursor_candidate",
          // V159(WD-701 4차): PYTHON 읽기 슬롯 세션 수를 소유자 권한으로 세는 SECURITY DEFINER.
          // PythonReadGrantSync 전용 경로이며 사용자 SQL 이 다른 세션 정보를 엿볼 이유가 없다 — 차단한다.
          "fh_python_read_sessions_before",
          "query_to_xml",
          "query_to_xmlschema",
          "query_to_xml_and_xmlschema",
          "table_to_xml",
          "table_to_xmlschema",
          "table_to_xml_and_xmlschema",
          "database_to_xml",
          "database_to_xmlschema",
          "database_to_xml_and_xmlschema",
          "schema_to_xml",
          "schema_to_xmlschema",
          "schema_to_xml_and_xmlschema",
          "pg_get_viewdef",
          // #755: 인자 타입이 regclass 라 정수 OID 를 넘기면 PG 가 int→regclass 암묵 캐스트로 받아들인다 —
          // 캐스트 토큰이 전혀 없어 OID 별칭 타입 검사(requireNoOidAliasTypes)를 피해 가고, USAGE 권한이 없는
          // 다른 테넌트 테이블의 공간 인덱스 범위(행 데이터에서 유래한 값)를 그대로 돌려줬다(dev 실측). PostGIS
          // 허용목록은 카탈로그 스냅샷 파일이라(PostgisSafeFunctionsConformanceTest 가 파일=카탈로그를 강제)
          // 거기서 빼지 않고 이 deny-list 로 덮는다 — 이 검사가 허용목록 검사보다 먼저 돈다.
          "_postgis_index_extent");

  /**
   * 표준 SQL 내장 함수(집계/윈도/수학/문자열/날짜·시간/JSON/배열) — 손으로 큐레이션(아래 {@link #ALLOWED_FUNCTIONS} 주석 참고).
   * 파일/네트워크/GUC/세션/역할/카탈로그 정보를 노출하는 함수는 의도적으로 제외했다({@code current_setting}, {@code version}, {@code
   * has_table_privilege}, {@code pg_typeof}, {@code obj_description} 등 — 이 중 어느 것도 애널리틱스/애드혹 쿼리에
   * 정당한 필요가 없다). {@code current_user}/{@code session_user}/{@code current_catalog}/{@code
   * current_schema}는 여기서 "제외"한 게 아니라 애초에 함수가 아니라서 이 목록과 무관하다 — {@link
   * #requireNoReservedPseudoColumns}가 별도로 막는다(#385 코드리뷰 m4, 예전엔 이 문서가 그 넷도 "허용목록에서 제외한 함수"라고 잘못 적어
   * 뒀었다).
   *
   * <p><b>필드 선언 순서 주의</b> — 이 필드와 {@link #POSTGIS_SAFE_FUNCTIONS}는 {@link #ALLOWED_FUNCTIONS} 보다
   * <b>먼저</b> 선언돼야 한다. Java 는 static 필드를 선언 순서대로 초기화하므로, 반대 순서였을 때 {@code buildAllowedFunctions()}가
   * 아직 초기화 안 된 {@code null} 을 읽어 {@code NullPointerException}으로 전체 Spring 컨텍스트 기동이 깨졌다(실측 — 최초 구현에서
   * 실제로 발생, 전체 스위트가 컨텍스트 로드 실패로 대량 적색화됨).
   */
  private static final Set<String> SQL_STANDARD_FUNCTIONS =
      Set.of(
          // 집계
          // WD-768 — GROUPING(col) 은 ROLLUP/CUBE 결과의 소계 행 여부를 알려 주는 표준 집계형 함수(부작용 없음)
          "grouping",
          "count",
          "sum",
          "avg",
          "min",
          "max",
          "array_agg",
          "string_agg",
          "json_agg",
          "jsonb_agg",
          "json_object_agg",
          "jsonb_object_agg",
          "bool_and",
          "bool_or",
          "every",
          "bit_and",
          "bit_or",
          "variance",
          "var_pop",
          "var_samp",
          "stddev",
          "stddev_pop",
          "stddev_samp",
          "mode",
          "percentile_cont",
          "percentile_disc",
          "corr",
          "covar_pop",
          "covar_samp",
          // 윈도
          "row_number",
          "rank",
          "dense_rank",
          "percent_rank",
          "cume_dist",
          "ntile",
          "lag",
          "lead",
          "first_value",
          "last_value",
          "nth_value",
          // 수학
          "abs",
          "ceil",
          "ceiling",
          "floor",
          "round",
          "trunc",
          "sign",
          "power",
          "sqrt",
          "cbrt",
          "exp",
          "ln",
          "log",
          "log10",
          "mod",
          "pi",
          "radians",
          "degrees",
          "sin",
          "cos",
          "tan",
          "asin",
          "acos",
          "atan",
          "atan2",
          "sinh",
          "cosh",
          "tanh",
          "asinh",
          "acosh",
          "atanh",
          "gcd",
          "lcm",
          "factorial",
          "div",
          "width_bucket",
          "random",
          "greatest",
          "least",
          // NULL/조건
          "coalesce",
          "nullif",
          // 문자열
          "upper",
          "lower",
          "initcap",
          "length",
          "char_length",
          "character_length",
          "bit_length",
          "octet_length",
          "trim",
          "ltrim",
          "rtrim",
          "btrim",
          "substring",
          "substr",
          "replace",
          "translate",
          "concat",
          "concat_ws",
          "position",
          "strpos",
          "left",
          "right",
          "lpad",
          "rpad",
          "split_part",
          "regexp_replace",
          "regexp_match",
          "regexp_matches",
          "regexp_split_to_array",
          "regexp_split_to_table",
          "regexp_count",
          "regexp_instr",
          "regexp_like",
          "regexp_substr",
          "format",
          "repeat",
          "reverse",
          "quote_ident",
          "quote_literal",
          "quote_nullable",
          "ascii",
          "chr",
          "md5",
          "starts_with",
          "unaccent",
          "overlay",
          // 날짜/시간
          "now",
          "current_date",
          "current_time",
          "current_timestamp",
          "localtime",
          "localtimestamp",
          "date_trunc",
          "date_part",
          "to_char",
          "to_date",
          "to_timestamp",
          "age",
          "make_date",
          "make_time",
          "make_timestamp",
          "make_timestamptz",
          "make_interval",
          "justify_days",
          "justify_hours",
          "justify_interval",
          "timezone",
          // 형변환
          "to_number",
          // JSON/XML
          "json_build_object",
          "jsonb_build_object",
          "json_build_array",
          "jsonb_build_array",
          "json_extract_path",
          "jsonb_extract_path",
          "json_extract_path_text",
          "jsonb_extract_path_text",
          "json_array_elements",
          "jsonb_array_elements",
          "json_array_elements_text",
          "jsonb_array_elements_text",
          "json_each",
          "jsonb_each",
          "json_each_text",
          "jsonb_each_text",
          "json_object_keys",
          "jsonb_object_keys",
          "json_typeof",
          "jsonb_typeof",
          "row_to_json",
          "to_json",
          "to_jsonb",
          "json_strip_nulls",
          "jsonb_strip_nulls",
          "jsonb_set",
          "jsonb_path_exists",
          "jsonb_path_query",
          "jsonb_path_query_array",
          "jsonb_path_query_first",
          // xmlagg 는 집계 함수라 카탈로그 열람 함수(query_to_xml 등, BLOCKED_FUNCTIONS)와 다르다 — 인자로
          // 받은 XML 값을 그대로 연결할 뿐 SQL 을 재해석하지 않는다.
          "xmlagg",
          // 배열 — generate_series 도 여기: 정수/날짜 범위를 만들 뿐 카탈로그·시스템 접근이 없다(애널리틱스
          // 상용 함수, 재재리뷰 M2 실측으로 오탐 확인 후 추가).
          "array_length",
          "array_upper",
          "array_lower",
          "unnest",
          "array_to_string",
          "string_to_array",
          "array_append",
          "array_prepend",
          "array_cat",
          "array_remove",
          "array_replace",
          "array_position",
          "array_positions",
          "array_dims",
          "array_ndims",
          "cardinality",
          "num_nonnulls",
          "num_nulls",
          "generate_series",
          // 형변환/인코딩 — bytea<->text 변환일 뿐 카탈로그·세션 접근이 없다(#387-2).
          "encode",
          "decode",
          // UUID — 코어(PG13+)/uuid-ossp 확장, 무작위 생성일 뿐 정보 노출이 없다(#387-2). uuid_generate_v4
          // 는 uuid-ossp 확장 소유인데 이 저장소 마이그레이션은 그 확장을 설치하지 않는다(F8, 수정 라운드
          // 1) — 설치된 환경에서만 동작한다. 보안 문제도 아니고 목록에서 뺄 이유도 없다.
          "gen_random_uuid",
          "uuid_generate_v4",
          // JSON 추가 — 배열 길이·정렬 출력일 뿐 새 카테고리는 아니다(#387-2).
          "json_array_length",
          "jsonb_array_length",
          "array_to_json",
          "jsonb_pretty",
          // 전문검색 — 인자로 받은 텍스트만 다루고 카탈로그를 열람하지 않는다(#387-2).
          "to_tsvector",
          "plainto_tsquery",
          "ts_rank",
          // 시간 버케팅 — 코어(PG14+)(#387-2).
          "date_bin",
          // 유사도/거리 — pg_trgm/fuzzystrmatch 확장, 문자열 비교만 한다(#387-2). levenshtein 은
          // fuzzystrmatch 확장 소유인데 이 저장소 마이그레이션은 그 확장을 설치하지 않는다(F8, 수정 라운드
          // 1) — 설치된 환경에서만 동작한다.
          "similarity",
          "levenshtein",
          // 해시 — pgcrypto 확장(digest)/코어 PG11+(sha256), md5 와 동일 성격이다(#387-2). digest 는
          // pgcrypto 확장 소유인데 이 저장소 마이그레이션은 그 확장을 설치하지 않는다(F8, 수정 라운드 1) —
          // 설치된 환경에서만 동작한다.
          "digest",
          "sha256");

  /**
   * {@code postgis}/{@code postgis_topology} 확장 소유 함수 중 부작용 없는(provolatile ≠ volatile) 함수. {@code
   * src/main/resources/sql-validator/postgis-safe-functions.txt}에서 로드 — 그 파일의 생성 쿼리와 이름 단위(오버로드 아님)
   * 필터링 근거는 파일 헤더 주석 참고. 클래스로더 리소스를 못 찾으면(패키징 오류 등) 조용히 빈 집합으로 fail-open 되는 대신 예외를 던져 애플리케이션 기동 시점에
   * 드러나게 한다.
   *
   * <p><b>낡음 감지(#385 재재리뷰 M3)</b> — 이 리소스 파일은 특정 시점의 카탈로그 스냅샷이다. PostGIS 가 업그레이드되면 함수가 추가/제거될 수
   * 있는데, 이 필드 자체는 그 변화를 감지하지 못한다(방향은 fail-closed — 새로 생긴 정상 함수가 조용히 거부되는 유지보수 갭이지, 위험 함수가 새어 들어오는
   * 보안 구멍은 아니다). {@code PostgisSafeFunctionsConformanceTest}가 이 파일과 라이브 카탈로그를 양방향 대조해 드리프트를 구조적으로
   * 잡는다(`TenantSchemaConformanceTest` 선례). package-private 인 이유는 그 테스트가 같은 패키지에서 직접 참조하기 위해서다.
   */
  static final Set<String> POSTGIS_SAFE_FUNCTIONS = loadPostgisSafeFunctions();

  /**
   * 함수 허용목록의 정본 — 그 이하 함수는 전부 거부한다(fail-closed). (#385 재재리뷰 — deny-list 전면 폐기가 아니라 정본을 허용목록으로 바꾼다.)
   *
   * <p><b>왜 deny-list 를 정본으로 못 쓰는가.</b> 재재리뷰에서 이름 대조 자체를 무너뜨리는 우회 2건이 나왔다:
   *
   * <ol>
   *   <li>{@code schema_to_xml('public', true, false, '')} — {@code public} 스키마 전체를 XML 로 덤프한다 (실측:
   *       13,929,550자, {@code public."user"} 의 email·password 포함). 테이블 참조가 0개라 {@link
   *       #requireDataSchemaOnly}가 아예 관여하지 않는다 — strict 모드에서도 통과했다.
   *   <li>{@code U&"pg_sl\0065ep"(5)}(유니코드 이스케이프 식별자) — psql 실측으로 {@code
   *       U&"current_sett\0069ng"(...)}, {@code U&"query_to_x\006Dl"(...)} 이 실제로 실행됐다. 이건 이름이 빠졌다는
   *       문제가 아니라 <b>이름 대조라는 방식 자체가 무너지는 것</b>이다 — {@code \+XXXXXX}, {@code UESCAPE} 절 등 표기 변형이
   *       원리적으로 무한하다.
   * </ol>
   *
   * <p><b>단계 0 실측 — JSqlParser 는 {@code U&} 이스케이프를 디코딩하지 않는다.</b> {@code Function#getName()} 이
   * {@code "pg_sl\0065ep"} 를 <b>원문 그대로</b>(디코딩 없이) 돌려준다(스크래치 프로브 실측 후 삭제). 즉 이 이름은 이미 어떤 deny-list
   * 항목과도 매칭되지 않고, 어떤 허용목록 항목과도 매칭되지 않는다 — <b>허용목록은 "모르는 이름 = 거부"이므로 이 우회에 원리적으로 면역이다</b>(디코딩까지 갔다면
   * 이 필드에 별도 이스케이프 거부 로직이 필요했겠지만 실측상 불필요 — 다만 {@link #SIMPLE_IDENTIFIER} 검사가 방어 심층으로 비표준 식별자 표기 자체를
   * 별도로 거부한다).
   *
   * <p><b>구성 — 두 출처의 합집합, 둘 다 손으로 열거하지 않는다(원칙적으로).</b>
   *
   * <ul>
   *   <li>{@link #POSTGIS_SAFE_FUNCTIONS} — {@code postgis}/{@code postgis_topology} 확장 소유 함수 중
   *       {@code provolatile <> 'v'}(부작용 없음)만, 카탈로그 쿼리 결과를 리소스 파일로 그대로 옮긴 것(생성 쿼리는 그 파일 헤더에 있다).
   *       {@code addgeometrycolumn}/{@code droptopology} 등 스키마를 바꾸는 위험 함수는 전부 volatile 이라 이 필터로 자동
   *       제외됐다(실측).
   *   <li>{@link #SQL_STANDARD_FUNCTIONS} — 표준 SQL 집계/수학/문자열/날짜/JSON 내장 함수. <b>이건 카탈로그 유도가 아니라 손으로
   *       큐레이션했다</b> — {@code pg_catalog} 는 PostGIS 와 달리 provolatile 로 안전을 가를 수 없다({@code
   *       current_setting}/{@code pg_get_viewdef}/{@code table_to_xml}/{@code database_to_xml} 이 전부
   *       {@code provolatile='s'}(stable)로 표시돼 있어 그 필터로는 안 걸린다 — psql 실측). 표준 함수 표면이 PostGIS 보다 훨씬
   *       작고 안정적이라 손 큐레이션이 실용적이다.
   * </ul>
   *
   * <p>새 함수를 추가하려면 "파일/네트워크/GUC/카탈로그 접근이 없는가", "문자열 인자를 SQL 로 재해석하지 않는가"(위 원리적 한계 참고)를 반드시 확인하라.
   *
   * <p><b>이 정책은 파이프라인 SQL 스텝 경로에도 적용된다(#385 재재리뷰 M1).</b> 무인자 {@link #SqlValidator()} 생성자도 이 static
   * 필드를 공유하므로, 허용목록 밖의 함수는 파이프라인 SQL 스텝에서도 전부 거부된다 — "알려진 함수만 허용"에서 "알려진 함수만 허용, 기본값은 실패"로 뒤집는 것이므로
   * 명시적 근거가 필요하다. dev 실측: {@code pipeline_step} 12건 중 SQL 타입 5건 전부 함수 호출을 쓰지 않아 오늘 시점 깨지는 스텝은 0건이다.
   * 확장이 필요하면(파이프라인 전용 함수가 생기면) 이 목록에 이름과 사유를 추가하는 것으로 한다 — 파이프라인 전용 별도 허용목록을 만들지 않는다(정책이 두 곳으로 갈라지면
   * 한쪽만 갱신되는 사고가 난다).
   */
  static final Set<String> ALLOWED_FUNCTIONS = buildAllowedFunctions();

  /**
   * Tibero 모드에서만 공용 허용목록에 더하는 Oracle/Tibero 내장 함수(WD-77 결정, 소문자 대조). 공용 목록({@link
   * #ALLOWED_FUNCTIONS})에 이미 있는 이름(집계·윈도·문자열·숫자·{@code decode}·{@code to_char}·{@code regexp_*} 등)은
   * 다시 적지 않고 Oracle 전용 이름만 둔다 — 두 곳에 적으면 한쪽만 고쳤을 때 다른 쪽이 계속 허용해 정책이 갈라진다. 파일·네트워크·카탈로그 접근이나 문자열을
   * SQL 로 재해석하는 함수는 없다(그런 패키지는 {@code TiberoSqlGuard} 가 이름으로 먼저 막는다). PG 허용목록은 바뀌지 않는다 — PG 검증기는
   * {@link #ALLOWED_FUNCTIONS} 만 본다.
   */
  static final Set<String> TIBERO_EXTRA_FUNCTIONS =
      Set.of(
          "nvl",
          "nvl2",
          "instr",
          "add_months",
          "months_between",
          "last_day",
          "next_day",
          "extract",
          "listagg",
          "sysdate",
          "systimestamp");

  /**
   * Tibero 모드 허용목록 = 공용 허용목록 ∪ {@link #TIBERO_EXTRA_FUNCTIONS}. 선언 순서상 {@link #ALLOWED_FUNCTIONS}
   * 뒤에 둔다.
   */
  static final Set<String> TIBERO_ALLOWED_FUNCTIONS = buildTiberoAllowedFunctions();

  /**
   * MySQL 모드 함수 허용목록(WD-1513, 소문자 대조). 공용(PG) 목록과 합치지 않고 따로 둔다 — PG 이름 중 MySQL 에서 다른 뜻인 함수가 섞이지 않게,
   * 그리고 MySQL 에 없는 이름(PostGIS 등)이 열리지 않게 한다. 집계·윈도·흐름 제어·문자열·수학·날짜·JSON 내장 함수만 담는다. 파일·잠금·대기·세션 정보
   * 함수({@code LOAD_FILE}·{@code GET_LOCK}·{@code SLEEP}·{@code USER()}·{@code DATABASE()} 등)는 없다 —
   * 그 이름은 {@link MysqlSqlGuard} 가 원문에서 먼저 막고, 이 목록에 없어 여기서도 거부된다. {@code CAST}·{@code CASE}·{@code
   * EXTRACT}·{@code INTERVAL} 은 파서가 함수가 아닌 전용 노드로 만들어 이 목록과 무관하다.
   */
  static final Set<String> MYSQL_ALLOWED_FUNCTIONS =
      Set.of(
          // 집계
          "count",
          "sum",
          "avg",
          "min",
          "max",
          "group_concat",
          "std",
          "stddev",
          "stddev_pop",
          "stddev_samp",
          "variance",
          "var_pop",
          "var_samp",
          "bit_and",
          "bit_or",
          "bit_xor",
          "any_value",
          "json_arrayagg",
          "json_objectagg",
          // 윈도
          "row_number",
          "rank",
          "dense_rank",
          "percent_rank",
          "cume_dist",
          "ntile",
          "lag",
          "lead",
          "first_value",
          "last_value",
          "nth_value",
          // 흐름 제어·비교
          "if",
          "ifnull",
          "nullif",
          "coalesce",
          "isnull",
          "greatest",
          "least",
          // 형 변환(파서가 함수 노드로 만드는 형태)
          "convert",
          "cast",
          // 문자열
          "concat",
          "concat_ws",
          "length",
          "char_length",
          "character_length",
          "octet_length",
          "bit_length",
          "lower",
          "upper",
          "lcase",
          "ucase",
          "substring",
          "substr",
          "mid",
          "substring_index",
          "left",
          "right",
          "trim",
          "ltrim",
          "rtrim",
          "lpad",
          "rpad",
          "replace",
          "reverse",
          "repeat",
          "space",
          "instr",
          "locate",
          "position",
          "field",
          "find_in_set",
          "elt",
          "format",
          "strcmp",
          "ascii",
          "ord",
          "char",
          "hex",
          "unhex",
          "soundex",
          "regexp_like",
          "regexp_replace",
          "regexp_substr",
          "regexp_instr",
          "to_base64",
          "from_base64",
          "md5",
          "sha1",
          "sha2",
          "crc32",
          // 수학
          "abs",
          "ceil",
          "ceiling",
          "floor",
          "round",
          "truncate",
          "mod",
          "pow",
          "power",
          "sqrt",
          "exp",
          "ln",
          "log",
          "log2",
          "log10",
          "sign",
          "pi",
          "rand",
          "degrees",
          "radians",
          "sin",
          "cos",
          "tan",
          "asin",
          "acos",
          "atan",
          "atan2",
          "cot",
          "conv",
          "bin",
          "oct",
          // 날짜·시간
          "now",
          "curdate",
          "curtime",
          "current_date",
          "current_time",
          "current_timestamp",
          "localtime",
          "localtimestamp",
          "sysdate",
          "utc_date",
          "utc_time",
          "utc_timestamp",
          "date",
          "time",
          "timestamp",
          "year",
          "month",
          "day",
          "dayofmonth",
          "dayofweek",
          "dayofyear",
          "dayname",
          "monthname",
          "hour",
          "minute",
          "second",
          "microsecond",
          "week",
          "weekday",
          "weekofyear",
          "yearweek",
          "quarter",
          "last_day",
          "date_format",
          "time_format",
          "str_to_date",
          "date_add",
          "date_sub",
          "adddate",
          "subdate",
          "addtime",
          "subtime",
          "datediff",
          "timediff",
          "timestampdiff",
          "timestampadd",
          "from_unixtime",
          "unix_timestamp",
          "makedate",
          "maketime",
          "period_add",
          "period_diff",
          "to_days",
          "from_days",
          "to_seconds",
          "sec_to_time",
          "time_to_sec",
          "convert_tz",
          "get_format",
          "extract",
          // JSON
          "json_extract",
          "json_unquote",
          "json_object",
          "json_array",
          "json_contains",
          "json_contains_path",
          "json_keys",
          "json_length",
          "json_valid",
          "json_type",
          "json_search",
          "json_quote",
          "json_depth",
          "json_value",
          "json_overlaps");

  private static Set<String> buildTiberoAllowedFunctions() {
    Set<String> combined = new HashSet<>(ALLOWED_FUNCTIONS);
    combined.addAll(TIBERO_EXTRA_FUNCTIONS);
    return Set.copyOf(combined);
  }

  private static Set<String> buildAllowedFunctions() {
    Set<String> combined = new HashSet<>(SQL_STANDARD_FUNCTIONS);
    combined.addAll(POSTGIS_SAFE_FUNCTIONS);
    return Set.copyOf(combined);
  }

  /**
   * 파싱 타임아웃 실행용 스레드 풀. <b>검증기가 소유한다</b>(#387-1).
   *
   * <p>왜 필요한가: jsqlparser 5.0 의 {@code CCJSqlParserUtil.parseStatements(String)} 은 내부에서 {@code
   * Executors.newSingleThreadExecutor()} 를 만들고 파싱 <i>뒤에</i> {@code shutdown()} 한다 — {@code
   * try/finally} 가 아니다. 따라서 파싱이 예외를 던지면 executor 가 종료되지 않고 non-daemon 코어 스레드가 영구히 남는다(실측: 실패 200회 →
   * 151스레드). 3-인자 오버로드에 우리가 만든 풀을 넘기면 jsqlparser 는 그 풀을 종료하지 않고, 스레드는 풀에 반납돼 재사용된다.
   *
   * <p>왜 {@code static} 인가: 이 클래스는 Spring 싱글턴 빈이기도 하지만 {@link #forAdhocDataSchemaQueries()} 정적
   * 팩토리로도 만들어진다. 인스턴스 필드로 두면 누가 요청마다 검증기를 만드는 순간 "실패할 때만 누수"가 "생성할 때마다 누수"로 악화된다.
   *
   * <p>왜 단일 스레드가 아닌가: executor 의 목적이 <b>타임아웃</b>이므로, 단일 스레드를 공유하면 한 파싱이 타임아웃까지 매달릴 때 동시 호출자가 그 뒤에
   * 줄을 서서 실효 타임아웃이 배로 늘어난다. 소비자가 셋(파이프라인 스텝, 데이터셋 애드혹 쿼리, 애널리틱스)이라 동시 호출이 실제로 일어난다.
   *
   * <p>왜 데몬 + 이름인가: 데몬이라 JVM 종료를 막지 않는다(공유 정적 자원이라 특정 빈의 {@code @PreDestroy} 로 닫으면 나머지 검증기가 깨진다).
   * 이름을 붙이지 않으면 이 풀도 {@code pool-N-thread-M} 이라 누수 회귀 테스트가 우리 스레드와 남의 스레드를 구분하지 못한다.
   */
  private static final ExecutorService PARSE_EXECUTOR =
      Executors.newCachedThreadPool(
          new ThreadFactory() {
            private final AtomicInteger seq = new AtomicInteger();

            @Override
            public Thread newThread(Runnable r) {
              Thread t = new Thread(r, "sql-validator-parse-" + seq.incrementAndGet());
              t.setDaemon(true);
              return t;
            }
          });

  private static Set<String> loadPostgisSafeFunctions() {
    String resourcePath = "/sql-validator/postgis-safe-functions.txt";
    try (InputStream in = SqlValidator.class.getResourceAsStream(resourcePath)) {
      if (in == null) {
        throw new IllegalStateException("리소스를 찾을 수 없습니다: " + resourcePath);
      }
      Set<String> names = new HashSet<>();
      try (BufferedReader reader =
          new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
        String line;
        while ((line = reader.readLine()) != null) {
          String trimmed = line.strip();
          if (trimmed.isEmpty() || trimmed.startsWith("#")) {
            continue;
          }
          names.add(trimmed.toLowerCase(Locale.ROOT));
        }
      }
      if (names.isEmpty()) {
        throw new IllegalStateException("PostGIS 안전 함수 목록이 비어 있습니다: " + resourcePath);
      }
      return Set.copyOf(names);
    } catch (IOException e) {
      throw new IllegalStateException("PostGIS 안전 함수 목록 로드 실패: " + resourcePath, e);
    }
  }

  /**
   * 함수 이름이 순수 식별자 형태({@code [A-Za-z_][A-Za-z0-9_]*})인지 검사한다. {@code U&"..."} 유니코드 이스케이프, 백슬래시 등은 이
   * 패턴에 안 걸려 별도의 명확한 에러로 거부된다 — {@link #ALLOWED_FUNCTIONS} 대조만으로도 결과적으로 막히지만("모르는 이름"이 되므로), 재발 방지
   * 차원에서 이 우회 형태 자체를 이름 대며 거부하는 편이 다음 사람이 원인을 바로 알 수 있다.
   */
  private static final Pattern SIMPLE_IDENTIFIER = Pattern.compile("^[A-Za-z_][A-Za-z0-9_]*$");

  /**
   * {@code nextval}/{@code currval} — 시퀀스 값을 문자열 리터럴 이름으로 조작하는 함수. (#385 재재리뷰 M2)
   *
   * <p>일반 허용목록 대조로는 못 막는다 — 인자가 시퀀스 이름을 담은 **문자열 리터럴**이라 그 문자열 안의 스키마는 {@link AstNodeCollector}가
   * 아무리 전수 방문해도 테이블 참조 노드가 아니라서 안 보인다(클래스 상단 "원리적 한계" 참고). 그렇다고 이름 자체를 deny 하면 파이프라인 SQL 스텝의 정상
   * INSERT(자동 증가 컬럼 시퀀스 사용)가 깨진다(재재리뷰 실측: dev pipeline_step 에 {@code nextval} 사용례 존재). 그래서 이 두 함수만
   * 허용하되 {@link #requireSafeSequenceArgument}가 리터럴 인자 자체를 파싱해 스키마를 검사한다 — 리터럴이 아니면(계산된 표현식이면) 정적으로
   * 검증할 수 없으므로 무조건 거부한다. 재재리뷰어가 {@code nextval('public. slack_workspace_id_seq')}로 남의 시퀀스를 754→755
   * 로 실제 진행시켰다 — 그냥 허용목록에 이름만 올리면 안 되는 이유다.
   *
   * <p><b>미한정 시퀀스는 항상 거부한다(#385 코드리뷰 C2, 테이블과 다른 정책).</b> 처음엔 테이블과 같은 정책 (permissive 모드에서 미한정 허용)을
   * 그대로 가져다 썼는데, 애널리틱스는 {@code ("data", true)} + {@code search_path='data','public'}이라 {@code
   * SELECT nextval('slack_workspace_id_seq')}가 public 시퀀스를 실제로 증가시켰다(코드리뷰 실측). 테이블의 "public 그림자"
   * 백스톱 ({@code rejectUnqualifiedNamesShadowedByPublic})은 {@code Table} 노드만 보므로 시퀀스에는 적용되지 않고,
   * executor 경로는 카탈로그 검사 자체가 없다 — 백스톱이 전혀 없다는 뜻이다. 시퀀스는 테이블과 달리 dev 이력에 정당한 미한정 사용례가 없었다(코드리뷰 실측) —
   * 그래서 "미한정도 카탈로그로 확인" 대신 더 단순한 "항상 스키마 한정을 요구"로 간다. 이 정책 차이(테이블은 미한정 허용, 시퀀스는 미한정 거부) 자체가 옳다 —
   * 시퀀스는 인자가 문자열이라 AST 로 이름 해석을 도울 방법이 원천적으로 없다.
   */
  private static final Set<String> SEQUENCE_FUNCTIONS = Set.of("nextval", "currval");

  /**
   * {@link #incrementalWarnings(String)} 이 위험 신호로 보는 집계 함수 이름 목록(소문자 정규화 대조). 새로 바뀐 행만으로 계산하면 틀린 부분
   * 집계가 되는 함수들이다.
   */
  private static final Set<String> AGGREGATE_FUNCTIONS =
      Set.of(
          "count",
          "sum",
          "avg",
          "min",
          "max",
          "array_agg",
          "string_agg",
          "json_agg",
          "jsonb_agg",
          "bool_and",
          "bool_or",
          "every",
          "percentile_cont",
          "percentile_disc",
          "mode");

  /**
   * 검증을 통과한 SQL 한 문장의 종류 — 파싱한 AST 의 최상위 문장 타입으로 정한다(WD-93).
   *
   * <p>파이프라인 SQL 스텝은 이 값으로 "조회 결과를 출력에 적재(INSERT/MERGE 래핑)할지, 사용자 DML 로 그대로 실행할지"를 가른다. 예전에는 첫
   * 단어·{@code startsWith} 같은 어휘 규칙으로 따로 판정해서 앞 주석({@code -- 설명\nSELECT …})·CTE 이름({@code WITH
   * updated AS …})·{@code VALUES}·괄호 시작 문을 DML 로 오판했다. 그러면 결과는 버려지고 REPLACE 출력만 비운 채 COMPLETED 가
   * 됐다(조용한 손실). 검증이 이미 파싱한 AST 를 쓰면 판정과 검증이 같은 해석을 공유하고, 파싱 실패는 판정 불가가 아니라 검증 실패가 된다(DML 경로로 새지
   * 않는다).
   */
  public enum StatementKind {
    /**
     * {@link Select} — PlainSelect·SetOperationList(UNION 등)·ParenthesedSelect·Values·WITH … SELECT
     * 를 모두 포함한다.
     */
    QUERY,
    /** {@link Insert}·{@link Update}·{@link Delete}(WITH … 로 시작해도 본문 기준). */
    DML
  }

  /**
   * 검증 실패 시 {@link UnsafeSqlException}을 던지고, 통과하면 문장 종류를 돌려준다. 종류는 검증과 같은 파싱 결과에서 얻는다 — 판정을 위해 다시
   * 파싱하지 않고, 검증한 문자열과 판정한 문자열이 갈릴 틈도 없다.
   */
  public StatementKind validate(String scriptContent) {
    if (scriptContent == null || scriptContent.isBlank()) {
      throw new UnsafeSqlException("SQL 스크립트가 비어 있습니다.");
    }
    if (tibero()) {
      // Tibero 가드를 PG 검증(파싱·스키마·함수)보다 먼저 — 위험 패키지 호출은 AST 로 판정할 수 없다(스펙 §5.4).
      requireTiberoGuards(scriptContent, allowedSchema());
    } else if (mysql()) {
      // MySQL 가드도 같은 자리 — SLEEP·잠금 구절·변수는 AST 허용목록과 별개로 원문에서 막는다(WD-1513).
      requireMysqlGuards(scriptContent);
    }

    Statement statement = parseSingleStatement(scriptContent);
    requireDmlOrSelect(statement);

    AstNodeCollector collected = collectSafely(statement, this::fold);
    // DML 쓰기 대상은 CTE 필터 없이 스키마 검사에 넣는다 — PG 는 DML 대상을 CTE 로 해석하지 않으므로
    // WITH pg_authid AS (SELECT 1) DELETE FROM pg_authid 가 실제 카탈로그 테이블을 겨눈다(referencedTables 와 같은
    // 규칙).
    requireDataSchemaOnly(collected.tableFqns(writeTargetsOf(statement, collected)));
    requireNoBlockedFunctions(collected.functions(), collected.analyticFunctionNames());
    requireOnlyKnownFunctions(
        collected.functions(),
        collected.analyticFunctionNames(),
        collected.groupByGroupingFunctions());
    requireNoReservedPseudoColumns(collected.columns());
    requireNoOidAliasTypes(collected.colDataTypes(), collected.selectItems());
    requireNoSelectInto(collected.plainSelects());
    // requireDmlOrSelect 를 통과했으므로 Select 가 아니면 Insert/Update/Delete 다.
    return statement instanceof Select ? StatementKind.QUERY : StatementKind.DML;
  }

  /**
   * {@code {{last_run_at}}} 을 쓰는 SELECT 를 부분 집계(GROUP BY·집계 함수·윈도우 함수·DISTINCT)로 짜면 위험하다는 경고를
   * 반환한다(Task 7). 새로 바뀐 행만 읽어 계산한 부분 집계를 MERGE 로 덮어쓰면, 이번에 바뀌지 않은 나머지 그룹/행이 반영된 전체 집계가 부분 집계로 대체돼
   * 결과가 틀린다 — 예를 들어 {@code SELECT code, count(*) FROM data.src WHERE _updated_at >= {{last_run_at}}
   * GROUP BY code} 는 이번 실행에 바뀐 행만으로 각 code 의 count 를 다시 세워 기존 총합을 지워 버린다.
   *
   * <p>저장을 막지는 않는다(어드바이저리) — 사용자가 의도적으로 "최근 구간만 집계"를 원하는 경우도 있으므로 판단은 사용자에게 맡긴다. 플레이스홀더가 없는 SQL(=증분
   * 스텝이 아님)은 항상 빈 목록을 반환한다.
   */
  public List<String> incrementalWarnings(String sql) {
    if (!LastRunAtPlaceholder.isUsedIn(sql)) {
      return List.of();
    }
    // 플레이스홀더는 SQL 문법이 아니므로 파싱 전에 유효한 타임스탬프 리터럴로 치환한다. 값 자체는
    // 구조 분석에 영향이 없으므로 고정된 epoch 를 쓴다.
    String parsed =
        LastRunAtPlaceholder.substitute(
            sql,
            java.time.OffsetDateTime.parse("1970-01-01T00:00:00Z"),
            // MySQL 은 아직 전용 리터럴이 없어 PG 형식으로 둔다 — 구조 분석용 치환이라 값 형식은 판정에 영향이 없다.
            tibero()
                ? com.smartfirehub.dataset.storage.DataStoreBackend.TIBERO
                : com.smartfirehub.dataset.storage.DataStoreBackend.POSTGRESQL);
    Statement stmt;
    try {
      stmt = parseSingleStatement(parsed);
    } catch (RuntimeException e) {
      // 구문 오류는 validate() 가 저장 시점에 별도로 보고한다 — 여기서는 조용히 넘어간다(어드바이저리
      // 경고 계산이 저장을 막는 검증과 다른 실패 경로로 새는 것을 막는다).
      return List.of();
    }
    AstNodeCollector collected = collectSafely(stmt, this::fold);
    boolean groupBy = collected.plainSelects().stream().anyMatch(ps -> ps.getGroupBy() != null);
    boolean distinct = collected.plainSelects().stream().anyMatch(ps -> ps.getDistinct() != null);
    boolean window = !collected.analyticFunctionNames().isEmpty();
    boolean aggregate =
        collected.functions().stream()
            .anyMatch(
                f ->
                    f.getName() != null
                        && AGGREGATE_FUNCTIONS.contains(f.getName().toLowerCase(Locale.ROOT)));
    if (groupBy || distinct || window || aggregate) {
      return List.of(
          "{{last_run_at}} 을 쓰는 SQL 에 집계(GROUP BY·집계 함수·윈도우 함수·DISTINCT)가 있습니다. "
              + "새로 바뀐 행만으로 계산한 부분 집계가 기존 값을 덮어써 결과가 틀릴 수 있습니다.");
    }
    return List.of();
  }

  /**
   * {@link AstNodeCollector#collect}를 {@link StackOverflowError}로부터 보호하는 단일 진입점(F3, 수정 라운드 1).
   * {@link #validate}와 {@link #unqualifiedTableNames} 둘 다 같은 {@code collect}를 부르는데, 이전에는 {@code
   * validate}만 이 방어를 갖고 있었다 — 순회 깊이 상한(MAX_TRAVERSAL_DEPTH)을 스택 한계보다 높게 잡는 실수가 생기면 한쪽은 거부(400)로, 다른
   * 쪽은 그대로 {@code StackOverflowError}(500)로 갈렸다. 그 실수가 생겨도 두 진입점이 같은 결과(거부)를 내도록 방어를 한 곳으로 모은다.
   *
   * <p>상한 자체가 1차 통제이고 이것은 2차 방어다 — {@code walk()}이 {@code RuntimeException}만 삼키므로 {@code Error}는 이
   * 경계까지 그대로 올라온다(여기서는 스택이 완전히 풀린 상태라 잡아도 안전하다). {@code e}를 버리지 않고 {@code log.warn}으로 남긴다 — 실제
   * 버그(상한 오설정 등)에서 온 SOE 라면 그 기원이 로그 없이는 완전히 소실된다.
   */
  private static AstNodeCollector collectSafely(Statement statement, UnaryOperator<String> fold) {
    try {
      return AstNodeCollector.collect(statement, fold);
    } catch (StackOverflowError e) {
      log.warn("SQL AST 순회 중 StackOverflowError 발생 — 순회 깊이 상한 설정을 점검하세요.", e);
      throw new UnsafeSqlException("SQL 표현식이 너무 복잡해 정적 검증을 완료할 수 없습니다.");
    }
  }

  /**
   * 파싱 실패 메시지 공통 머리말. "문법 오류"라 하지 않는다 — {@code AS MATERIALIZED} 처럼 PG 에선 맞지만 JSqlParser 가 모르는 구문도
   * 여기로 온다.
   */
  private static final String UNPARSABLE_PREFIX = "SQL 을 해석할 수 없습니다";

  /** 오류 토큰을 얻지 못한 파싱 실패(시간 초과·어휘 오류·null 결과)의 메시지. */
  private static final String UNPARSABLE_SQL_MESSAGE = UNPARSABLE_PREFIX + ". 철자와 괄호·따옴표 짝을 확인하세요.";

  /** 원인 사슬 탐색 상한 — 비정상적으로 깊은 사슬에서 끝없이 돌지 않게 한다. */
  private static final int MAX_CAUSE_DEPTH = 10;

  /**
   * 파싱 실패를 사용자가 고칠 수 있는 한국어 메시지로 바꾼다(파서 영문 원문은 싣지 않는다). CTE 안 데이터 수정 문이면 그 원인을, 아니면 오류 자리 토큰을 알린다.
   * 행·열은 싣지 않는다 — 검증 문자열이 주석 제거·자리표시자 치환을 거쳐 편집기 원문과 위치가 다르다.
   */
  private static String parseFailureMessage(String sql, JSQLParserException e) {
    String cteDml = SqlValidationUtils.cteInnerDmlKeyword(sql);
    if (cteDml != null) {
      return "WITH 절 안에서 데이터를 바꾸는 문(" + cteDml + ")은 실행할 수 없습니다.";
    }
    Token at = unexpectedToken(e);
    if (at == null) {
      return UNPARSABLE_SQL_MESSAGE;
    }
    if (at.kind == CCJSqlParserConstants.EOF || at.image == null || at.image.isBlank()) {
      return UNPARSABLE_PREFIX + ": 문장이 예상보다 일찍 끝났습니다. 빠진 부분이나 괄호·따옴표 짝을 확인하세요.";
    }
    return UNPARSABLE_PREFIX
        + ": '"
        + SqlValidationUtils.displayToken(at.image)
        + "' 근처를 확인하세요. 철자 오류이거나 지원하지 않는 구문일 수 있습니다.";
  }

  /**
   * 원인 사슬에서 {@link ParseException} 을 찾아 파서가 받아들이지 못한 토큰({@code currentToken.next})을 돌려준다. 예외가
   * {@code JSQLParserException → ExecutionException → ParseException} 으로 감싸여 오므로 사슬을 따라 내려간다.
   */
  private static Token unexpectedToken(Throwable e) {
    Throwable t = e;
    for (int depth = 0; t != null && depth < MAX_CAUSE_DEPTH; depth++, t = t.getCause()) {
      if (t instanceof ParseException pe) {
        return pe.currentToken == null ? null : pe.currentToken.next;
      }
    }
    return null;
  }

  /** JSqlParser로 파싱하고 단일 스테이트먼트인지 확인한다. */
  private Statement parseSingleStatement(String sql) {
    // PG 와 JSqlParser 가 주석·문자열 경계를 다르게 자르는 표기를 먼저 거부한다 — 그 틈에 넣은 테이블 참조는 JSqlParser 에겐
    // 주석·리터럴이고 PG 에겐 실제 참조다(PgLexicalAmbiguityCheck 문서). validate·unqualifiedTableNames·
    // referencedTables(·incrementalWarnings) 가 모두 이 경로를 지난다.
    // Tibero 모드는 PG 어휘 검사 대신 Tibero 어휘 규칙으로 같은 검사를 한다(스펙 §5.4) — 대상 DB 가 Tibero 라 비교 기준이 다르다.
    // MySQL 모드도 같은 원칙으로 MySQL 어휘 검사를 돈다(WD-1513) — 이 경로를 지나는 referencedTables(보안 등급 판정)도 같은 규칙을
    // 받는다.
    if (tibero()) {
      requireTiberoLexicallyUnambiguous(sql);
    } else if (mysql()) {
      requireMysqlLexicallyUnambiguous(sql);
    } else {
      PgLexicalAmbiguityCheck.requireUnambiguous(sql);
    }
    Statements parsed;
    try {
      // MySQL 은 문자열 안 백슬래시가 이스케이프라(세션 모드에 NO_BACKSLASH_ESCAPES 없음) 파서도 그 규칙으로 읽힌다 — 기본 규칙이면
      // 'a\'b' 의 경계를 MySQL 과 다르게 자른다. PG·Tibero 는 기존 그대로(null).
      parsed =
          CCJSqlParserUtil.parseStatements(
              sql, PARSE_EXECUTOR, mysql() ? p -> p.withBackslashEscapeCharacter(true) : null);
    } catch (JSQLParserException e) {
      // 파서 영문 원문은 메시지에 싣지 않고 원인 예외로만 남긴다.
      throw new UnsafeSqlException(parseFailureMessage(sql, e), e);
    }
    if (parsed == null) {
      // 선행 결함(#385 재재재리뷰 minor 1) — 특정 입력(깊은 우편향 표현식 등)에서 parseStatements 가
      // 예외 대신 null 을 돌려줄 수 있다. 이 null 검사가 없으면 바로 아래 parsed.getStatements() 에서
      // NPE 가 새어 나가 컨트롤러 레벨에서 400 대신 500 이 된다 — UnsafeSqlException 으로 명시 변환한다.
      throw new UnsafeSqlException(UNPARSABLE_SQL_MESSAGE);
    }

    List<Statement> statements = parsed.getStatements();
    if (statements == null || statements.isEmpty()) {
      throw new UnsafeSqlException("실행 가능한 SQL 문장이 없습니다.");
    }
    if (statements.size() > 1) {
      throw new UnsafeSqlException(
          "멀티 스테이트먼트는 금지됩니다. 1개의 SQL만 작성하세요. (감지된 문장 수: " + statements.size() + ")");
    }
    return statements.get(0);
  }

  /**
   * 최상위 statement가 SELECT / INSERT / UPDATE / DELETE 중 하나인지 검사한다.
   *
   * <p>{@code TABLE t} 는 Select 지만 거부한다(WD-94) — 파이프라인 러너의 래핑(probe·INSERT·MERGE)을 JSqlParser 가
   * 해석하지 못해 실행 때마다 실패하므로, 저장 시점에 고칠 방법과 함께 알린다.
   */
  private void requireDmlOrSelect(Statement statement) {
    if (statement instanceof TableStatement) {
      throw new UnsafeSqlException("TABLE 문은 실행할 수 없습니다. SELECT 컬럼, … FROM <테이블> 형태로 바꿔 주세요.");
    }
    if (statement instanceof Select
        || statement instanceof Insert
        || statement instanceof Update
        || statement instanceof Delete) {
      return;
    }
    throw new UnsafeSqlException(
        "허용되지 않는 SQL 형태입니다. SELECT / INSERT / UPDATE / DELETE만 허용됩니다. (감지: "
            + statement.getClass().getSimpleName()
            + ")");
  }

  /**
   * 모든 실제 테이블 참조가 {@code data} 스키마인지 검사한다.
   *
   * <p>{@link AstNodeCollector#tableFqns}가 (DML 쓰기 대상이 아닌) CTE 별칭을 제외한 실제 테이블 FQN 문자열만 돌려주므로 그 목록만
   * 검사하면 된다. 결과 형식 예: {@code "스키마.t"}, {@code "스키마.\"My Table\""}, {@code "public.\"user\""},
   * {@code "t"}(스키마 없음).
   *
   * <p>미한정 이름이 {@code pg_} 로 시작하면 {@link #allowUnqualifiedTables} 값과 무관하게 항상 거부한다(아래 미한정 분기보다 먼저
   * 검사) — {@code pg_catalog} 는 {@code search_path} 설정을 타지 않고 항상 암묵 검색되므로({@link
   * #allowUnqualifiedTables} 필드 문서 참고), 이 규칙이 없으면 미한정 허용 자체가 카탈로그 열람 경로가 된다. PostgreSQL 이 {@code
   * pg_} 접두어를 시스템 카탈로그 전용으로 예약하고 있어 정당한 사용자 테이블과 충돌할 일이 거의 없다.
   *
   * <p>strict 모드({@code allowUnqualifiedTables=false})에서는 이 검사를 지워도 **최종 결과(거부)는 바뀌지 않는다** — 바로 아래
   * 미한정 분기가 어차피 모든 미한정 이름을 거부하기 때문이다(단, 에러 메시지는 이 pg_ 전용 메시지 대신 일반 "스키마가 없습니다" 메시지로 바뀐다). 이 검사가
   * 통과/거부 결과 자체를 바꾸는 것은 permissive 모드(Task 3/4 배선)뿐이다 — 그래서 이 검사가 필요한 문맥은 permissive 모드지만, 검사 자체는 두
   * 모드 모두에서 실행된다.
   */
  private void requireDataSchemaOnly(List<String> tableFqns) {
    // 이 검증 호출 한 번 동안 쓸 스키마명을 한 번만 해석한다 — 참조가 여러 개인 쿼리에서 테이블마다
    // 다른 값이 나오면(공급자가 문맥에 따라 달라지는 경우) 일부만 통과하는 일관성 결함이 된다.
    String allowedSchema = allowedSchema();
    for (String fqn : tableFqns) {
      // m5(#385 코드리뷰) — 점이 2개 이상인 FQN(예: data.public.role, catalog.schema.table 형태)은
      // 거부한다. indexOf('.')로 앞부분만 잘라 스키마로 검사하면 "data.public.role"이 스키마
      // "data"(허용) + 이름 "public.role"(검사 안 됨)로 쪼개져 통과해버린다 — 오늘은 PostgreSQL 이
      // "cross-database references are not implemented"로 막아 주지만, 이 클래스의 전제는 "AST
      // 화이트리스트가 정본"이지 "DB 가 대신 막아 준다"가 아니다. 따옴표 안의 점(예: 스키마."my.table")은
      // 세지 않는다.
      if (countUnquotedDots(fqn, quoteChar()) > 1) {
        throw new UnsafeSqlException(
            "허용되지 않는 테이블 참조 표기(점이 2개 이상): '" + fqn + "'. 스키마.테이블 형식만 허용됩니다.");
      }
      // 스키마/테이블 이름의 양쪽 따옴표만 제거 (식별자 인용 보정)
      // indexOfUnquotedDot 사용 — 순수 indexOf('.')는 "my.table"처럼 이름 자체에 점이 있는 미한정
      // 테이블(따옴표 안의 점)을 "스키마.이름"으로 잘못 쪼개 엉뚱한 메시지를 냈다(위 m5 후속 정정).
      int dot = indexOfUnquotedDot(fqn, quoteChar());
      if (dot < 0) {
        // 유니코드 이스케이프 식별자(U&"...") 거부 — stripQuotes·접두사 대조보다 먼저, 미한정 허용보다 먼저
        rejectUnicodeEscapeIdentifier(fqn);
        String name = stripQuotes(fqn, quoteChar());
        // 행 검색 색인 보호 — 미한정 허용(애드혹) 모드의 continue 보다 먼저 검사해야 우회되지 않는다
        rejectSearchIndexTable(name);
        if (mysql()) {
          // MySQL 의 미한정 이름은 RO 연결의 기본 database(테넌트 database)로만 해석된다 — PG 의 pg_catalog 암묵 검색 같은 예외가
          // 없다.
          continue;
        }
        if (name.toLowerCase(Locale.ROOT).startsWith("pg_")) {
          throw new UnsafeSqlException(
              "테이블 참조에 스키마가 없습니다: '"
                  + name
                  + "'. pg_ 로 시작하는 이름은 search_path 설정과 무관하게 pg_catalog 로 해석될 수 있어 미한정 허용 여부와"
                  + " 관계없이 거부됩니다.");
        }
        if (allowUnqualifiedTables) {
          continue;
        }
        // Tibero 모드는 미한정 DUAL(따옴표 없거나 "DUAL")만 예외로 둔다 — 상수 조회에 FROM 절이 필수라서다.
        // 인용 소문자 "dual" 은 Tibero 에서 다른 이름이므로 접기 결과로 대조한다.
        if (tibero() && TIBERO_DUAL.equals(foldTiberoIdentifier(fqn))) {
          continue;
        }
        // F9(수정 라운드 1) — name 이 점을 포함한 인용 이름(예: "my.table")이면 인용 없이 이어 붙였을 때
        // "<스키마>.my.table"이 되어 유효하지 않은 SQL 을 권하게 된다(#387-5 와 같은 계열). 시퀀스 쪽
        // (requireSafeSequenceArgument)이 이미 같은 문제를 인용으로 고쳤으므로 같은 방식을 따른다.
        if (tibero()) {
          // Tibero 에서 따옴표 소문자("orders")는 대문자로 접히지 않아 다른(없는) 테이블이다 — PG 형식 안내가 틀리므로
          // 따옴표 없이 스키마를 소문자로 쓴 형식(genia_t5.orders)을 권한다.
          // UnsafeSqlException 의 하위 타입 — 기존 catch·400 핸들러는 그대로이고, 지표 SQL 저장 선검사만 이 타입을 골라 전파한다.
          throw new TiberoUnqualifiedTableException(
              tiberoUnqualifiedTableMessage(allowedSchema, name));
        }
        // 참조 조건(등록된 데이터셋 테이블만)을 먼저 알려 403 재시도 사다리를 막는다 — 이름의 존재 여부는 말하지 않는다(은닉 유지).
        throw new UnsafeSqlException(
            "테이블 참조에 스키마가 없습니다: '"
                + name
                + "'. 쿼리는 "
                + allowedSchema
                + " 스키마에 등록된 데이터셋 테이블만 참조할 수 있습니다 — 데이터셋 테이블이면 "
                + allowedSchema
                + ".\""
                + name
                + "\" 형식으로 명시하세요.");
      }
      // 한정 이름도 스키마·테이블 두 조각 모두 원문 기준으로 U& 표기를 먼저 거부한다
      rejectUnicodeEscapeIdentifier(fqn.substring(0, dot));
      rejectUnicodeEscapeIdentifier(fqn.substring(dot + 1));
      String schema = stripQuotes(fqn.substring(0, dot), quoteChar());
      String name = stripQuotes(fqn.substring(dot + 1), quoteChar());
      rejectSearchIndexTable(name);
      if (!isAllowedSchema(allowedSchema, fqn.substring(0, dot))) {
        throw new UnsafeSqlException(
            "허용되지 않는 스키마 참조: '"
                + schema
                + "."
                + name
                + "'. "
                + allowedSchema
                + " 스키마만 사용할 수 있습니다.");
      }
    }
  }

  /**
   * 유니코드 이스케이프 식별자({@code U&"fh\005fsearch_1"}, {@code UESCAPE} 변형 포함)를 거부한다.
   *
   * <p>JSqlParser 는 {@code U&} 이스케이프를 디코딩하지 않으므로 원문 그대로 이름 대조를 하면 {@code u&} 로 시작해 {@code
   * fh_search_} 접두사 검사를 빗나가지만, PostgreSQL 은 이를 {@code fh_search_1} 로 해석한다. 실측상 현재 JSqlParser 는 테이블
   * 위치의 {@code U&} 를 파싱 단계에서 거부하므로 이 검사는 방어 심층이다 — 파서 업그레이드로 그 전제가 깨져도 색인 보호가 조용히 무너지지 않도록 표기 자체를
   * 막는다. 정당한 사용자 테이블은 {@code [a-z][a-z0-9_]*} 이름만 쓰므로 이 표기가 필요할 일이 없다.
   *
   * @param rawPart 따옴표를 벗기기 전 원문 이름 조각(스키마 또는 테이블)
   */
  static void rejectUnicodeEscapeIdentifier(String rawPart) {
    String trimmed = rawPart.strip();
    if (trimmed.length() >= 2 && trimmed.substring(0, 2).equalsIgnoreCase("u&")) {
      throw new UnsafeSqlException("유니코드 이스케이프 식별자는 허용되지 않습니다: '" + rawPart + "'");
    }
  }

  /**
   * 시스템 소유 테이블은 사용자 SQL 에서 참조를 막는다 — 행 검색 색인(fh_search_*)과 REPLACE 임시 테이블(rtmp_*). 임시 테이블은 적재 중인
   * 데이터를 담고 데이터셋 등급 판정 대상이 아니므로 SQL 로 읽거나 쓰게 두면 안 된다.
   */
  private static void rejectSearchIndexTable(String name) {
    // 접두사 정본은 각 도메인(IndexRef·DataTableService)에 있다 — 검증기가 그 값을 그대로 참조해 어긋나지 않게 한다.
    String lower = name.toLowerCase(Locale.ROOT);
    if (lower.startsWith(IndexRef.TABLE_PREFIX)) {
      throw new UnsafeSqlException("검색 색인 테이블은 SQL 로 조회·수정할 수 없습니다: '" + name + "'");
    }
    if (lower.startsWith(DataTableService.TEMP_TABLE_PREFIX)) {
      throw new UnsafeSqlException("시스템 임시 테이블은 SQL 로 조회·수정할 수 없습니다: '" + name + "'");
    }
  }

  /**
   * 한정 이름의 스키마 조각(따옴표 포함 원문)이 허용 스키마인지.
   *
   * <ul>
   *   <li>PG 모드: 따옴표를 벗겨 대소문자 무관 비교 — 기존 동작 그대로다.
   *   <li>Tibero 모드: Tibero 식별자 규칙 그대로 — 따옴표 없는 이름은 대문자로 접고, 따옴표 이름은 대소문자 그대로 정확히 비교한다. 인용 소문자
   *       {@code "genia_t5"} 는 Tibero 에서 {@code GENIA_T5} 와 다른 스키마라 대소문자 무관 비교로 통과시키면 판정한 스키마와 실행되는
   *       스키마가 갈린다.
   *   <li>MySQL 모드: 백틱만 벗겨 대소문자 그대로 정확히 비교한다 — 리눅스 MySQL 은 database 이름이 대소문자를 가려 {@code genia_t5} 는
   *       {@code GENIA_T5} 와 다른 database 다.
   * </ul>
   */
  private boolean isAllowedSchema(String allowedSchema, String rawSchemaPart) {
    if (tibero()) {
      return allowedSchema.equals(foldTiberoIdentifier(rawSchemaPart.strip()));
    }
    if (mysql()) {
      return allowedSchema.equals(foldMysqlIdentifier(rawSchemaPart));
    }
    return allowedSchema.equalsIgnoreCase(stripQuotes(rawSchemaPart));
  }

  private static String stripQuotes(String s) {
    return stripQuotes(s, '"');
  }

  /** 양 끝이 quote 문자면 벗긴다 — MySQL 모드는 백틱, 그 밖은 큰따옴표. */
  private static String stripQuotes(String s, char quote) {
    if (s.length() >= 2 && s.charAt(0) == quote && s.charAt(s.length() - 1) == quote) {
      return s.substring(1, s.length() - 1);
    }
    return s;
  }

  /** 따옴표 밖(top-level)의 {@code .} 개수만 센다 — {@code 스키마."my.table"}의 따옴표 안 점은 세지 않는다. */
  private static int countUnquotedDots(String s) {
    return countUnquotedDots(s, '"');
  }

  /** quote 로 인용된 구간 밖의 {@code .} 개수 — MySQL 모드는 백틱 인용({@code `db`.`my.t`})을 본다. */
  private static int countUnquotedDots(String s, char quote) {
    int count = 0;
    boolean inQuotes = false;
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == quote) {
        inQuotes = !inQuotes;
      } else if (c == '.' && !inQuotes) {
        count++;
      }
    }
    return count;
  }

  /**
   * 따옴표 밖(top-level)의 첫 {@code .} 위치를 찾는다. 없으면 -1.
   *
   * <p>m5 메시지 정정(#385 코드리뷰 후속) — {@link #requireDataSchemaOnly}가 이 헬퍼 대신 순수 {@code
   * String.indexOf('.')}을 썼을 때, {@code "my.table"}처럼 이름 자체에 점이 포함된 <b>미한정</b> 테이블(따옴표 안의 점)을
   * "스키마.이름 표기"로 잘못 쪼개 엉뚱한 "허용되지 않는 스키마 참조" 메시지를 냈다(거부/허용 여부 자체는 정책대로였지만 진단 메시지가 틀렸다). {@link
   * #countUnquotedDots}로 이미 2개 이상인 표기는 먼저 걸러지므로, 여기서는 남은 유일한 점(있다면)의 위치만 따옴표를 무시하고 찾는다.
   */
  private static int indexOfUnquotedDot(String s) {
    return indexOfUnquotedDot(s, '"');
  }

  /** quote 로 인용된 구간 밖의 첫 {@code .} 위치(없으면 -1). */
  private static int indexOfUnquotedDot(String s, char quote) {
    boolean inQuotes = false;
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == quote) {
        inQuotes = !inQuotes;
      } else if (c == '.' && !inQuotes) {
        return i;
      }
    }
    return -1;
  }

  /**
   * PostgreSQL 식별자 폴딩 규칙 — 인용된 식별자는 원문 대소문자를 보존하고, 인용되지 않은 식별자만 소문자화한다(PG 파서가 인용 없는 식별자를 항상 소문자로 접기
   * 때문). CTE 별칭 스코프 대조와 미한정 테이블 이름 정규화가 이 규칙을 공유한다(#385 코드리뷰 Medium — 전에는 CTE 별칭 등록만 무조건 소문자화해서
   * {@code WITH role AS (...) SELECT * FROM "ROLE"}처럼 인용된 혼합 대소문자 이름이 실제로는 CTE 참조가 아닌데도 별칭과 잘못
   * 매칭되거나, 반대로 진짜 별칭 매칭이 빠지는 fail-open 여지가 있었다).
   */
  private static String foldIdentifier(String raw) {
    boolean quoted = raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"");
    return quoted ? stripQuotes(raw) : raw.toLowerCase(Locale.ROOT);
  }

  /**
   * Tibero(Oracle) 식별자 접기 규칙 — 인용된 식별자는 원문 그대로, 인용되지 않은 식별자는 대문자로 접는다(로캘 독립). 물리 테이블명이 메타데이터 이름의
   * 대문자({@code TiberoNames.physical})인 것과 같은 규칙이다.
   */
  static String foldTiberoIdentifier(String raw) {
    boolean quoted = raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"");
    return quoted ? stripQuotes(raw) : raw.toUpperCase(Locale.ROOT);
  }

  /**
   * MySQL 식별자 접기 규칙(WD-1513) — 백틱만 벗기고 대소문자는 그대로 둔다. 리눅스 MySQL 은 database·테이블 이름이 대소문자를 가리고, CTE
   * 이름도 정확히 같은 이름만 CTE 로 본다. 접지 않는 쪽이 fail-closed 다 — 실제와 달리 CTE 로 오인해 판정에서 빠지는 일이 없다.
   */
  static String foldMysqlIdentifier(String raw) {
    return stripQuotes(raw.strip(), '`');
  }

  /**
   * 함수 이름(schema.fn 표기 가능)에서 실제 함수명만 뽑아 정규화한다(마지막 dot 뒤 토큰, {@code quote} 로 감싼 따옴표 제거). MySQL 은 백틱({@code
   * `CONCAT`}), PG·Tibero 는 큰따옴표를 넘긴다.
   */
  private static String simpleFunctionName(String rawName, char quote) {
    int dot = rawName.lastIndexOf('.');
    String simple = dot >= 0 ? rawName.substring(dot + 1) : rawName;
    return stripQuotes(simple, quote);
  }

  /**
   * {@code validate(sql)} 를 통과시킬 SQL 에서 미한정(스키마 없는) 테이블 이름만 추출한다.
   *
   * <p>애널리틱스 경로처럼 {@code search_path} 가 복수 스키마({@code 'data', 'public'})인 호출부는 AST 만으로는 미한정 이름이 실제로
   * 어느 스키마로 해석될지 알 수 없다(이름 해석은 DB 카탈로그의 몫). 이 메서드는 그 판단에 필요한 "미한정 이름 목록"만 돌려준다 — 카탈로그 대조는 호출부(DB 접근
   * 가능한 서비스 레이어)의 책임이다(#385 Task 4, R1 옵션 2).
   *
   * <p><b>대소문자 규칙은 PostgreSQL 식별자 폴딩을 따른다</b> — 따옴표로 감싼 식별자는 원문 대소문자를 그대로 보존하고(PG 도 그렇게 저장한다), 따옴표
   * 없는 식별자만 소문자화한다(PG 파서가 따옴표 없는 식별자를 항상 소문자로 접기 때문). 무조건 소문자화하면 {@code "MyTable"}처럼 인용된 혼합 대소문자
   * 테이블을 호출부가 {@code pg_class.relname}과 대조할 때 놓친다(리뷰 지적) — 반환값이 {@code pg_class.relname}과 바이트 단위로
   * 일치해야 카탈로그 대조가 정확하다.
   *
   * <p>{@code validate(sql)} 와 별개로 다시 파싱한다(추가 파싱 비용 발생) — 두 메서드가 같은 SQL 을 각자 파싱하는 것은 이 검증기를 DB 접근
   * 없는 순수 AST 컴포넌트로 유지하기 위한 트레이드오프다. 짧은 사용자 SQL 문 하나를 다시 파싱하는 비용은 이어지는 DB 카탈로그 조회·쿼리 실행 비용에 비해 무시할
   * 만하다.
   */
  public Set<String> unqualifiedTableNames(String sql) {
    Statement statement = parseSingleStatement(sql);
    AstNodeCollector collected = collectSafely(statement, this::fold);
    Set<String> result = new LinkedHashSet<>();
    // DML 쓰기 대상은 CTE 와 이름이 같아도 실제 테이블이다 — 카탈로그 백스톱이 그 이름을 보도록 남긴다.
    for (String fqn : collected.tableFqns(writeTargetsOf(statement, collected))) {
      // indexOfUnquotedDot 사용 — 순수 indexOf('.')는 "my.table"(따옴표 안에 점이 있는 미한정 테이블)을
      // "점이 있으니 한정됐다"고 오판해 이 결과 집합에서 빠뜨렸다(m5 후속 정정과 같은 근본 원인).
      if (indexOfUnquotedDot(fqn, quoteChar()) < 0) {
        result.add(fold(fqn));
      }
    }
    return result;
  }

  /**
   * Tibero 테넌트의 "스키마 없는 테이블" 거부 문구 — {@link #validate} 와 대화형 판정({@link #requireQualifiedTables})이
   * 같은 문구를 쓰도록 한 곳에서 만든다. Tibero 에서 따옴표 소문자({@code "orders"})는 대문자로 접히지 않아 다른(없는) 테이블이므로 PG 형식 안내
   * 대신 따옴표 없이 스키마를 소문자로 쓴 형식({@code genia_t5.orders})을 권한다.
   *
   * @param tiberoSchema 테넌트 스키마(예: {@code GENIA_T5}) — 안내에는 소문자로 싣는다
   * @param name 사용자가 쓴 그대로의 이름(따옴표만 뗀 값)
   */
  public static String tiberoUnqualifiedTableMessage(String tiberoSchema, String name) {
    // 참조 조건(등록된 데이터셋 테이블만)을 먼저 알려, 스키마만 붙여 재시도하다 403 으로 막히는 사다리를 끊는다(PG 문구와 같은 구조).
    String schemaLower = tiberoSchema.toLowerCase(java.util.Locale.ROOT);
    return "테이블 참조에 스키마가 없습니다: '"
        + name
        + "'. 쿼리는 "
        + schemaLower
        + " 스키마에 등록된 데이터셋 테이블만 참조할 수 있습니다 — 데이터셋 테이블이면 "
        + schemaLower
        + "."
        + name
        + " 처럼 스키마와 함께 써 주세요.";
  }

  /**
   * 스키마 없는(미한정) 테이블 참조를 {@link #validate} 와 같은 문구의 {@link UnsafeSqlException} 으로 거부한다(WD-76, Tibero
   * 검증기 전용). 미한정 {@code DUAL} 만 예외다 — validate 의 Tibero 규칙과 같다.
   *
   * <p>왜 따로 있나: 보안 게이트({@code DatasetAccessGuard})는 {@link #referencedTables} 의 접힌 이름({@code
   * ORDERS})만 받아 쓴 그대로의 이름을 모른다. Tibero 대화형 SQL 은 읽기 전용 계정 세션에서 실행돼 미한정 이름이 테넌트 스키마로 해석되지 않으므로 게이트가
   * 미한정 이름을 막아야 하는데, 이는 등급 거부(403)가 아니라 문법 요구라 실행 경로의 검증기와 같은 400 문구여야 한다. 검사 대상은 validate 와 같은
   * 집합(CTE 이름 제외, DML 쓰기 대상 포함)이다.
   *
   * @throws TiberoUnqualifiedTableException 미한정 이름(문구는 {@link #tiberoUnqualifiedTableMessage}) —
   *     감싸거나 일반 {@link UnsafeSqlException} 으로 다시 던지지 말 것(지표 SQL 저장 선검사가 이 하위 타입으로 구분한다)
   * @throws IllegalStateException PG 검증기에서 부른 경우(PG 의 미한정 정책은 모드별로 다르다 — 이 메서드의 계약 밖)
   */
  public void requireQualifiedTables(String sql) {
    if (!tibero()) {
      throw new IllegalStateException("requireQualifiedTables 는 Tibero 검증기 전용입니다.");
    }
    Statement statement = parseSingleStatement(sql);
    AstNodeCollector collected = collectSafely(statement, this::fold);
    for (String fqn : collected.tableFqns(writeTargetsOf(statement, collected))) {
      if (indexOfUnquotedDot(fqn) >= 0 || TIBERO_DUAL.equals(foldTiberoIdentifier(fqn))) {
        continue;
      }
      // 첫 미한정 이름에서 바로 거부한다
      throw new TiberoUnqualifiedTableException(
          tiberoUnqualifiedTableMessage(allowedSchema(), stripQuotes(fqn)));
    }
  }

  /**
   * 참조 테이블 이름. 검증기의 식별자 접기(PG: 소문자, Tibero: 대문자, MySQL: 백틱만 벗김) 적용 결과. 미한정이면 schema 는 null(MySQL
   * 에서는 테넌트 database 로 해석되는 이름).
   */
  public record TableName(String schema, String name) {}

  /** 읽기 집합과 쓰기 집합(INSERT/UPDATE/DELETE 대상, SELECT INTO 대상). */
  public record ReferencedTables(Set<TableName> reads, Set<TableName> writes) {}

  /**
   * 보안 등급 판정용 참조 테이블 추출(스펙 §4.1). validate 와 같은 파서·같은 CTE 스코프 규칙·같은 이름 정규화를 재사용한다 — 두 경로가 다른 규칙을 쓰면
   * validate 는 통과하고 판정은 다른 테이블을 보는 틈이 생긴다.
   *
   * <p>fail-closed: 파싱 실패, SELECT/INSERT/UPDATE/DELETE 외 문장, 3단 이름, 유니코드 이스케이프 식별자는
   * UnsafeSqlException. 쓰기 대상은 AST 노드 <b>동일성</b>으로 구분한다(같은 이름이 읽기에도 나오면 각각 따로 센다).
   *
   * <p><b>전제:</b> 이 메서드는 함수·타입(query_to_xml, dblink, regclass 등)을 검사하지 않는다. 같은 SQL 에 {@link
   * #validate} 가 함께 실행될 때만 안전하다.
   */
  public ReferencedTables referencedTables(String sql) {
    Statement statement = parseSingleStatement(sql);
    requireDmlOrSelect(statement);
    AstNodeCollector collected = collectSafely(statement, this::fold);
    Set<Table> writeTargets = writeTargetsOf(statement, collected);
    Set<TableName> reads = new LinkedHashSet<>();
    Set<TableName> writes = new LinkedHashSet<>();
    // 쓰기 대상은 CTE 필터를 적용하지 않는다 — PG 는 DML 대상을 CTE 로 해석하지 않고 실제 테이블을 변경한다
    // (WITH hidden AS (...) DELETE FROM hidden 이 두 집합에서 사라지던 결함). 읽기 참조만 CTE 를 제외한다.
    for (Table target : writeTargets) {
      writes.add(toTableName(target));
    }
    for (Table table : collected.realTables(writeTargets)) {
      if (!writeTargets.contains(table)) {
        reads.add(toTableName(table));
      }
    }
    return new ReferencedTables(reads, writes);
  }

  /**
   * 이미 있는 행을 고치는 문장(UPDATE·DELETE, WITH … 로 시작해도 본문 기준)인가 — INSERT·SELECT 는 false(WD-426).
   *
   * <p>{@link #referencedTables} 는 INSERT 대상과 UPDATE/DELETE 대상을 같은 쓰기 집합에 넣는다. 출력 비우기(REPLACE) 뒤에
   * 도는 사용자 DML 이 출력을 INSERT 로 채우는 것은 정상이지만 UPDATE/DELETE 로 고치면 비워진 테이블을 고쳐 늘 0행이 되므로, 둘을 가를 때 쓴다.
   * 파싱 실패는 {@link #referencedTables} 와 같이 UnsafeSqlException 이다.
   *
   * <p>최상위 문장만 본다 — CTE 안의 UPDATE/DELETE({@code WITH x AS (UPDATE …) …})는 JSqlParser 5.0 이 파싱하지 못해
   * {@link #validate} 가 먼저 거부하므로 여기까지 오지 않는다(SqlValidatorReferencedTablesTest 가 고정). 파서가 그 구문을 읽기
   * 시작하면 그 테스트가 깨져 이 판정도 중첩 DML 로 넓히라고 알린다.
   */
  public boolean isUpdateOrDelete(String sql) {
    Statement statement = parseSingleStatement(sql);
    return statement instanceof Update || statement instanceof Delete;
  }

  /**
   * 쓰기 대상 테이블 노드(동일성 집합) — INSERT/UPDATE/DELETE 대상과 SELECT INTO 대상. validate·unqualifiedTableNames·
   * referencedTables 가 공유한다: 이 노드들은 같은 이름의 CTE 가 스코프에 있어도 CTE 로 제외하지 않는다(PG 는 DML 대상을 CTE 로 해석하지
   * 않는다). 세 경로가 다른 규칙을 쓰면 검증은 통과하고 판정은 다른 테이블을 보는 틈이 생긴다.
   */
  private static Set<Table> writeTargetsOf(Statement statement, AstNodeCollector collected) {
    Set<Table> writeTargets = Collections.newSetFromMap(new IdentityHashMap<>());
    if (statement instanceof Insert insert) {
      writeTargets.add(insert.getTable());
    } else if (statement instanceof Update update) {
      writeTargets.add(update.getTable());
    } else if (statement instanceof Delete delete) {
      if (delete.getTable() != null) {
        writeTargets.add(delete.getTable());
      }
      if (delete.getTables() != null) {
        writeTargets.addAll(delete.getTables());
      }
    }
    // validate 는 SELECT INTO 를 거부하지만, 판정 단독 호출에서도 쓰기로 분류해 둔다(이중 방어).
    for (PlainSelect ps : collected.plainSelects()) {
      if (ps.getIntoTables() != null) {
        writeTargets.addAll(ps.getIntoTables());
      }
    }
    return writeTargets;
  }

  /** requireDataSchemaOnly 와 같은 분해·거부 규칙으로 이름을 정규화한다. 접기는 이 검증기의 규칙({@link #fold})을 따른다. */
  private TableName toTableName(Table table) {
    String fqn = table.getFullyQualifiedName();
    if (countUnquotedDots(fqn, quoteChar()) > 1) {
      throw new UnsafeSqlException("허용되지 않은 테이블 이름 형식입니다: " + fqn);
    }
    int dot = indexOfUnquotedDot(fqn, quoteChar());
    if (dot < 0) {
      rejectUnicodeEscapeIdentifier(fqn);
      return new TableName(null, fold(fqn));
    }
    String schema = fqn.substring(0, dot);
    String name = fqn.substring(dot + 1);
    rejectUnicodeEscapeIdentifier(schema);
    rejectUnicodeEscapeIdentifier(name);
    return new TableName(fold(schema), fold(name));
  }

  /**
   * AST 내 모든 함수 호출이 deny-list({@link #BLOCKED_FUNCTIONS})에 포함되지 않는지 검사한다 — 알려진 위험 함수에 더 구체적인 메시지를
   * 주는 심층 방어. 정본은 {@link #requireOnlyKnownFunctions}(허용목록)다.
   *
   * <p>{@code analyticFunctionNames}(#385 코드리뷰 M3) — {@code SELECT count(*) OVER ()} 같은 윈도 호출은
   * JSqlParser 5.0 에서 {@link Function} 이 아니라 {@code AnalyticExpression} 을 만든다. 이 함수 목록에도 같은 이름
   * 정규화·대조를 적용하지 않으면 윈도 형태로 감싸는 것만으로 deny-list/허용목록 양쪽을 우회한다 (PG 가 {@code OVER} 뒤에 집계/윈도 함수를 요구해 지금
   * 당장 시연 가능한 익스플로잇은 아니지만, fail-closed 허용목록의 불변식 — "이름이 있으면 반드시 검사한다" — 이 깨진 상태였다).
   */
  private void requireNoBlockedFunctions(
      List<Function> functions, List<String> analyticFunctionNames) {
    for (Function function : functions) {
      String fnName = function.getName();
      if (fnName == null) {
        continue;
      }
      requireNotBlocked(fnName);
    }
    for (String fnName : analyticFunctionNames) {
      if (fnName == null) {
        continue;
      }
      requireNotBlocked(fnName);
    }
  }

  private void requireNotBlocked(String fnName) {
    // 따옴표 제거(식별자 인용 보정) — 최종 리뷰 지적(C2): 테이블 경로(stripQuotes 적용됨)와 달리
    // 처음엔 이 보정이 없어 SELECT "pg_sleep"(5), "current_setting"(...),
    // "resolve_trigger_tenant_by_token_hash"(...) 처럼 함수 이름을 따옴표로 감싸기만 해도
    // deny-list 전체가 무력화됐다(psql 실측: 인용 형태가 그대로 실행됨). PostgreSQL 은 함수 호출에서도
    // 따옴표 유무를 구분하지 않고 같은 함수로 해석하므로, 검증기도 똑같이 취급해야 한다.
    String unquoted = simpleFunctionName(fnName, quoteChar());
    if (BLOCKED_FUNCTIONS.contains(unquoted.toLowerCase(Locale.ROOT))) {
      throw new UnsafeSqlException("허용되지 않는 함수 호출: '" + fnName + "'. 시스템/네트워크 접근 함수는 차단됩니다.");
    }
  }

  /**
   * AST 내 모든 함수 호출이 {@link #ALLOWED_FUNCTIONS} 허용목록에 있는지 검사한다 — <b>이 검증의 정본</b>(#385 재재리뷰). {@link
   * #requireNoBlockedFunctions}(deny-list)는 이보다 먼저 실행돼 알려진 위험 함수에 더 구체적인 에러 메시지를 주는 심층 방어일 뿐이고, 최종
   * 판단은 이 메서드가 한다 — 목록에 없으면 무조건 거부하므로 새 위험 함수가 추가돼도(또는 이름이 이스케이프로 위장돼도) 안전한 쪽으로 실패한다.
   *
   * <p>{@link #SIMPLE_IDENTIFIER} 검사와 이 허용목록 대조는 서로 다른 것을 본다 — 헷갈리지 말 것. 허용목록 대조만 있었다면 {@code
   * U&"..."} 이스케이프도 "모르는 이름"으로 결국 거부되긴 한다(결과적으로 안전). 그런데도 {@link #SIMPLE_IDENTIFIER} 검사를 별도로 앞에 두는
   * 이유는 순전히 <b>진단성</b>이다 — 허용목록 대조만 실패하면 에러 메시지가 "알려진 안전 함수 목록에 없습니다"가 되어 다음 사람이 "왜?"를 알기 어렵다.
   * 이스케이프 표기 자체를 먼저 잡으면 "유니코드 이스케이프는 거부됩니다"라는 원인이 바로 보인다 — 독립된 보안 경계가 두 겹이라는 뜻이 아니다.
   *
   * <p>{@code analyticFunctionNames} — {@link #requireNoBlockedFunctions} 문서 참고(M3, {@code
   * AnalyticExpression}은 {@link Function}이 아니라서 별도 목록으로 들어온다). 윈도 호출은 인자로 시퀀스 이름을 받을 문법이 없으므로
   * {@link #SEQUENCE_FUNCTIONS} 특례는 적용하지 않는다 — 이름 검사만 한다.
   */
  private void requireOnlyKnownFunctions(
      List<Function> functions,
      List<String> analyticFunctionNames,
      Set<Function> groupByGroupingFunctions) {
    for (Function function : functions) {
      String fnName = function.getName();
      if (fnName == null) {
        continue;
      }
      // WD-768 — GROUP BY 최상위의 ROLLUP/CUBE 는 함수가 아니라 그룹화 문법이다. 이름 허용목록 대조만 건너뛰고
      // (식별자 형태·인자 검사는 그대로), 그 인자 안의 함수 호출은 별도 노드로 수집돼 계속 검사된다.
      if (groupByGroupingFunctions.contains(function)) {
        continue;
      }
      requireUnqualifiedMysqlFunction(fnName);
      String unquoted = simpleFunctionName(fnName, quoteChar());
      requireSimpleIdentifierForm(unquoted, fnName);
      String lower = unquoted.toLowerCase(Locale.ROOT);
      // MySQL 에는 PG 시퀀스 함수가 없다 — 특례 없이 허용목록 대조로 보낸다(WD-1513).
      if (!mysql() && SEQUENCE_FUNCTIONS.contains(lower)) {
        requireSafeSequenceArgument(function, fnName);
        continue;
      }
      requireKnownFunctionName(lower, fnName);
    }
    for (String fnName : analyticFunctionNames) {
      if (fnName == null) {
        continue;
      }
      requireUnqualifiedMysqlFunction(fnName);
      String unquoted = simpleFunctionName(fnName, quoteChar());
      requireSimpleIdentifierForm(unquoted, fnName);
      requireKnownFunctionName(unquoted.toLowerCase(Locale.ROOT), fnName);
    }
  }

  /**
   * MySQL 모드에서 database 로 한정한 함수 호출({@code other_db.fn(1)})을 거부한다 — 다른 database 의 저장 함수다. 내장 함수는
   * 한정해 부를 수 없으므로 정당한 쓰임이 없다. PG·Tibero 는 아무것도 하지 않는다.
   */
  private void requireUnqualifiedMysqlFunction(String rawName) {
    if (mysql() && rawName.indexOf('.') >= 0) {
      throw new UnsafeSqlException(
          "허용되지 않는 함수 호출: '" + rawName + "'. MySQL 에서는 database 로 한정한 함수를 호출할 수 없습니다.");
    }
  }

  private void requireSimpleIdentifierForm(String unquoted, String rawName) {
    if (!SIMPLE_IDENTIFIER.matcher(unquoted).matches()) {
      throw new UnsafeSqlException(
          "허용되지 않는 함수 이름 표기: '" + rawName + "'. 유니코드 이스케이프 등 비표준 식별자 표기는 거부됩니다.");
    }
  }

  private void requireKnownFunctionName(String lower, String rawName) {
    // Tibero 모드만 Oracle/Tibero 함수를 더한 목록을 쓴다 — PG 모드는 기존 목록 그대로. MySQL 은 전용 목록만(WD-1513).
    Set<String> allowed =
        switch (mode) {
          case TIBERO -> TIBERO_ALLOWED_FUNCTIONS;
          case MYSQL -> MYSQL_ALLOWED_FUNCTIONS;
          case POSTGRESQL -> ALLOWED_FUNCTIONS;
        };
    if (!allowed.contains(lower)) {
      throw new UnsafeSqlException("허용되지 않는 함수 호출: '" + rawName + "'. 알려진 안전 함수 목록에 없습니다.");
    }
  }

  /**
   * {@code current_user}/{@code session_user}/{@code current_catalog}/{@code current_schema}/
   * {@code current_role}/{@code user} — PostgreSQL 예약 의사 상수(pseudo-constant). (#385 코드리뷰 m4,
   * `current_role`/`user` 는 코드리뷰 후속 지적으로 추가)
   *
   * <p>이 이름들은 함수 호출이 아니라 {@link net.sf.jsqlparser.schema.Column}(한정자 없는 컬럼 참조)으로 파싱돼 {@link
   * #requireOnlyKnownFunctions}의 함수 허용목록을 아예 지나가지 않는다 — 클래스 문서에 이 이름들이 "허용목록에서 의도적으로 제외했다"고 적어 뒀지만,
   * 함수가 아니므로 애초에 허용목록 대조 대상이 아니었다(문서와 실제가 어긋남, 실측: 두 경로 모두 통과해 DB 롤 이름을 반환). 세션 정보 노출이 데이터 유출 자체는
   * 아니지만 이 검증기의 "알려진 안전한 것만 통과"라는 불변식에 어긋나므로 명시적으로 막는다.
   *
   * <p><b>인용된 형태는 의사 상수가 아니다(실측) — {@link #requireNoReservedPseudoColumns}가 인용 여부로 분기한다.</b> psql
   * 실측: {@code SELECT "user"}, {@code SELECT "current_user"}는 둘 다 {@code column
   * "user"/"current_user" does not exist}로 실패한다 — PG 는 <b>인용 없는 키워드 형태만</b> 의사 상수로 해석한다. 인용된 {@code
   * "user"}는 진짜(존재한다면) 컬럼 참조이므로 막으면 안 된다 — 이 시스템은 실제로 {@code user} 테이블이 있어 그 컬럼을 인용해 다루는 정상 쿼리를 깨뜨릴
   * 수 있다.
   *
   * <p><b>맨몸 {@code user} 차단은 유지한다(#387-3, 사용자 판정).</b> {@code user}를 목록에 추가하면서 생기는 트레이드오프가 "드문" 정상
   * 쿼리 거부에 그친다고 적었던 이전 서술은 틀렸다 — 데이터셋 컬럼명 규칙상 {@code user}는 흔히 생길 수 있는 이름이다. 그래도 부분 해제(예: {@code
   * user}만 허용목록에서 뺌)는 성립하지 않는다 — PostgreSQL 에서 {@code user}는 {@code current_user}의 정확한 동의어라, {@code
   * user}를 빼면 나머지 다섯 개를 막는 의미가 없어진다(누구든 {@code user}로 우회해 세션/역할 정보를 그대로 읽는다). 그래서 값이 오는 자리의 맨몸
   * {@code user}(예: {@code SELECT user}, {@code ORDER BY user})는 계속 거부한다.
   *
   * <p><b>"INSERT 대상 컬럼 목록·CTE 컬럼 별칭 목록은 예외 처리가 필요하다"는 이전 판단은 틀렸다(수정 라운드 1, F1 — jsqlparser 로만 재고
   * PostgreSQL 로 재지 않은 결과).</b> 이 여섯 이름은 전부 PG 예약어라 그 두 자리(문법상 {@code ColId}를 요구)에 맨몸으로 <b>올 수
   * 없다</b> — PG16 실측:
   *
   * <pre>{@code
   * INSERT INTO zz (user, amount) VALUES ('a',1);    -- ERROR: syntax error at or near "user"
   * WITH c(user, n) AS (SELECT 1,2) SELECT n FROM c; -- ERROR: syntax error at or near "user"
   * WITH c("user", n) AS (SELECT 1,2) SELECT n FROM c; -- 정상 동작(인용형은 통과)
   * }</pre>
   *
   * 검증기가 이 형태를 거부하는 것은 오탐이 아니라 <b>PG 가 먼저 거부하는 SQL</b>이다 — 즉 카브아웃은 발동 조건 자체가 존재하지 않는 죽은 코드였다(도달
   * 불가능해서 보안 회귀는 아니었다). 근거를 잘못 세운 이유는 파서(jsqlparser)가 판다는 것이 DB 가 받는다는 근거가 아니기 때문이다 — 이 파일이 이미
   * {@code WITH ... AS MATERIALIZED}(PG 합법인데 jsqlparser 가 못 팜, 클래스 상단 문서 참고)로 반대 방향의 괴리를 기록해 두었다.
   * 정당한 {@code user} 컬럼 소유자의 탈출구는 여전히 인용형 {@code "user"}이고, 그건 이미 통과한다({@link
   * #requireNoReservedPseudoColumns} 참고).
   */
  private static final Set<String> RESERVED_PSEUDO_CONSTANTS =
      Set.of(
          "current_user",
          "session_user",
          "current_catalog",
          "current_schema",
          "current_role",
          "user");

  private void requireNoReservedPseudoColumns(List<Column> columns) {
    for (Column column : columns) {
      if (column.getTable() != null) {
        continue; // 한정된 컬럼 참조(t.current_user 등)는 실제 컬럼명일 뿐 의사 상수가 아니다.
      }
      String raw = column.getColumnName();
      boolean quoted = raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"");
      if (quoted) {
        continue; // 인용된 형태는 PG 가 의사 상수로 해석하지 않는다(위 문서의 실측 참고) — 진짜 컬럼일 수 있다.
      }
      // Locale.ROOT 필수(WD-635) — 기본 로캘이 터키어면 SESSION_USER 가 "sessıon_user" 로 바뀌어 차단을 지나갔다. 이 파일의 모든
      // 식별자 소문자화가 같은 이유로 Locale.ROOT 를 쓴다.
      if (RESERVED_PSEUDO_CONSTANTS.contains(raw.toLowerCase(Locale.ROOT))) {
        // F2(수정 라운드 1) — 이 이름의 실제 컬럼을 가진 사용자에게 탈출구(인용)를 알려준다. 차단 자체는
        // 유지한다(#387-3 사용자 판정) — 안내만 보강한다.
        // MySQL 의 인용 문자는 백틱이다. 큰따옴표 안내를 따르면 MySQL 가드가 큰따옴표 식별자를 다시 거부하므로(1턴 자가 교정이 두 번째
        // 거부로 이어짐) 모드에 맞는 인용 형태를 안내한다. 차단 대상은 그대로다.
        char quote = quoteChar();
        throw new UnsafeSqlException(
            "허용되지 않는 참조: '"
                + raw
                + "'. 세션/역할 정보를 노출하는 의사 상수는 차단됩니다. 같은 이름의 실제 컬럼을 참조하려면 "
                + (mysql() ? "백틱으로" : "큰따옴표로")
                + " 인용하세요(예: "
                + quote
                + raw
                + quote
                + ").");
      }
    }
  }

  /**
   * 카탈로그 OID 별칭 타입({@code regclass}/{@code regnamespace}/{@code regrole}/{@code regtype}/{@code
   * regproc} … 및 그 배열)으로의 변환을 거부한다(#755).
   *
   * <p><b>왜 막는가.</b> 이 타입들의 출력 함수({@code regclassout} 등)는 OID 를 이름으로 바꿀 때 <b>권한 검사를 하지 않는다</b>. 그래서
   * {@code SELECT g::regclass::text FROM generate_series(…) g} 한 줄로 USAGE 권한이 없는 다른 테넌트의 데이터
   * 스키마·데이터셋 테이블·테넌트 롤 이름이 추측 없이 전부 열거됐다(dev API 데이터셋·애널리틱스 경로 실측 — 행 데이터는 아니지만 테넌트 수·ID·테이블명 노출).
   * {@link #requireDataSchemaOnly}의 스키마 화이트리스트는 테이블 참조 노드만 보고, 함수 허용목록은 {@link Function} 노드만 보므로
   * <b>캐스트의 대상 타입은 아무 검사도 받지 않았다</b>. DB 권한으로는 닫을 수 없다 — {@code pg_catalog} 는 PUBLIC 읽기이고 reg* 출력
   * 함수는 ACL 을 보지 않는다(이슈 코멘트 참고).
   *
   * <p><b>세 형태를 본다(전부 psql 에서 {@code app_tenant} 로 실측해 이름이 반환됨을 확인했다).</b>
   *
   * <ol>
   *   <li><b>타입 이름 노드</b>({@link ColDataType}) — {@code ::}, {@code CAST(… AS …)}, 배열 캐스트가 모두 이 노드를
   *       만든다. 순회가 절을 모르는 전수 방문이라 ORDER BY·서브쿼리·CTE 어디에 있어도 잡힌다.
   *   <li><b>{@code U&"…"} 타입 이름</b> — JSqlParser 는 {@code g::U&"reg\0063lass"} 를 "타입 {@code U} 로
   *       캐스트한 뒤 컬럼과 비트 AND" 로 잘못 읽지만 PG 는 이를 {@code regclass} 로 해석한다. 이름 대조는 이스케이프 표기 앞에서 원리적으로
   *       무너지므로(#385 — 함수 허용목록 전환의 근거) 디코딩하지 않고 그 표기 자체를 거부한다.
   *   <li><b>타입 리터럴</b>({@code regclass '16384'}) — 캐스트 토큰이 없다. JSqlParser 는 이를 "컬럼 {@code
   *       regclass} + 문자열 별칭 {@code '16384'}" 로 읽는다. PG 에서 별칭은 반드시 식별자라 문자열 별칭은 존재할 수 없으므로, 그 자리에
   *       문자열이 오면 PG 는 앞 토큰을 타입 이름으로 읽는다 — 그 "컬럼" 이름을 타입 이름으로 보고 같은 규칙을 적용한다. 앞이 컬럼이 아니면(예: {@code
   *       U&"…" '…'}) 타입 이름을 확정할 수 없으므로 거부한다.
   * </ol>
   *
   * <p><b>정당한 사용을 막지 않는가.</b> dev 의 파이프라인 스텝·저장 쿼리·쿼리 이력에 reg* 타입 사용은 0건이었다 (이번 재현 쿼리 제외). 데이터셋 컬럼
   * 타입은 닫힌 열거(TEXT/VARCHAR/…/GEOMETRY)라 reg* 타입 컬럼이 생길 수 없다 — 캐스트 없이 reg* 값을 출력할 경로가 없다는 뜻이다.
   * {@code ::oid} 는 숫자를 그대로 출력하므로 막지 않는다.
   */
  private void requireNoOidAliasTypes(
      List<ColDataType> colDataTypes, List<SelectItem<?>> selectItems) {
    for (ColDataType colDataType : colDataTypes) {
      requireNotOidAliasTypeName(colDataType.getDataType());
    }
    for (SelectItem<?> item : selectItems) {
      if (item.getAlias() == null || !isStringLiteralToken(item.getAlias().getName())) {
        continue; // 일반 식별자 별칭 — 타입 리터럴이 아니다.
      }
      if (item.getExpression() instanceof Column typeNameAsColumn) {
        // 타입 리터럴: 컬럼으로 오독된 이름(스키마 한정 포함)이 곧 타입 이름이다.
        requireNotOidAliasTypeName(typeNameAsColumn.getFullyQualifiedName());
      } else {
        throw new UnsafeSqlException(
            "허용되지 않는 표현: 문자열 리터럴 별칭 '"
                + item.getAlias().getName()
                + "'. 별칭은 식별자여야 합니다(타입 리터럴로 해석될 수 있는 형태는 거부됩니다).");
      }
    }
  }

  /**
   * 별칭 자리의 토큰이 문자열 리터럴인가 — {@code '…'}, 달러 인용 {@code $$…$$}/{@code $tag$…$tag$}, 접두 문자열({@code
   * E'…'}, {@code B'…'}, {@code X'…'}, {@code N'…'}). 식별자는 {@code '}·{@code $} 로 시작할 수 없고, 한 글자 뒤
   * 바로 {@code '} 가 오는 식별자도 없다.
   */
  private static boolean isStringLiteralToken(String token) {
    if (token == null || token.isEmpty()) {
      return false;
    }
    char first = token.charAt(0);
    return first == '\'' || first == '$' || (token.length() >= 2 && token.charAt(1) == '\'');
  }

  /**
   * 타입 이름(스키마 한정·인용·타입 수식자·배열 접미 포함 가능)이 OID 별칭 타입이면 거부한다.
   *
   * <p>정규화: 인용 밖 마지막 점 뒤의 부분만 본다(스키마는 무관 — {@code pg_catalog.regclass} 와 {@code regclass} 는 같다). 인용
   * 부분은 대소문자를 보존하고({@code "RegClass"} 는 다른 타입), 미인용 부분은 첫 공백·괄호·대괄호 앞까지를 소문자로 접는다({@code numeric
   * (10, 2)}, {@code timestamp with time zone}). 배열 타입의 내부 이름 ({@code _regclass})도 출력이 이름이므로 앞의 밑줄을
   * 걷어 같은 규칙을 적용한다. {@code reg} 접두로 판정한다 — PG 의 OID 별칭 타입은 전부 {@code reg} 로 시작하고(PG16 기준 11종) 그 외
   * {@code reg} 로 시작하는 내장 타입은 없으므로, 새 OID 별칭 타입이 추가돼도 자동으로 막힌다(fail-closed).
   */
  private static void requireNotOidAliasTypeName(String rawTypeName) {
    if (rawTypeName == null || rawTypeName.isBlank()) {
      return;
    }
    String trimmed = rawTypeName.strip();
    int lastDot = indexOfLastUnquotedDot(trimmed);
    String lastPart = trimmed.substring(lastDot + 1).strip();
    String name;
    if (lastPart.startsWith("\"")) {
      int close = lastPart.indexOf('"', 1);
      name = close > 0 ? lastPart.substring(1, close) : lastPart.substring(1);
    } else {
      int end = 0;
      while (end < lastPart.length()
          && !Character.isWhitespace(lastPart.charAt(end))
          && lastPart.charAt(end) != '('
          && lastPart.charAt(end) != '[') {
        end++;
      }
      name = lastPart.substring(0, end).toLowerCase(Locale.ROOT);
      if (name.equals("u")) {
        // U&"…" 유니코드 이스케이프 타입 이름의 파서 오독 흔적 — PG 에 "u" 라는 타입은 없다.
        throw new UnsafeSqlException(
            "허용되지 않는 타입 이름 표기: '" + rawTypeName + "'. 유니코드 이스케이프 등 비표준 식별자 표기는 거부됩니다.");
      }
    }
    String base = name;
    while (base.startsWith("_")) {
      base = base.substring(1);
    }
    if (base.startsWith("reg")) {
      throw new UnsafeSqlException(
          "허용되지 않는 타입: '"
              + rawTypeName
              + "'. 카탈로그 OID 별칭 타입(regclass/regnamespace/regrole 등)으로의 변환은 권한 밖 객체 이름을"
              + " 노출하므로 차단됩니다.");
    }
  }

  /** 인용({@code "…"}) 밖의 마지막 점 위치(없으면 -1) — 타입 이름의 스키마 한정자 분리용. */
  private static int indexOfLastUnquotedDot(String s) {
    boolean inQuote = false;
    int last = -1;
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"') {
        inQuote = !inQuote;
      } else if (c == '.' && !inQuote) {
        last = i;
      }
    }
    return last;
  }

  /**
   * {@code nextval}/{@code currval} 의 인자가 안전한지 검사한다 — {@link #SEQUENCE_FUNCTIONS} 참고. 인자가 정확히 하나의
   * 문자열 리터럴이어야 하고(계산된 표현식이면 정적 검증이 불가능하므로 거부), 그 리터럴을 스키마 한정 이름으로 파싱해 {@link #allowedSchema}인지
   * 확인한다. 미한정 시퀀스는 {@link #allowUnqualifiedTables} 값과 무관하게 항상 거부한다(테이블과 다른 정책 — 위 {@link
   * #SEQUENCE_FUNCTIONS} 문서의 "미한정 시퀀스는 항상 거부한다" 근거 참고).
   *
   * <p><b>인용 식별자의 점 처리(#387-5)</b> — 이전에는 {@code String.lastIndexOf('.')}로 스키마 구분자를 찾았다. {@code
   * requireDataSchemaOnly}가 같은 문제로 이미 {@link #indexOfUnquotedDot}/ {@link #countUnquotedDots}로 고쳤던
   * 결함을 여기는 그대로 갖고 있었다 — 허용 스키마를 앞에 붙인 {@code <스키마>."my.seq"}처럼 인용된 시퀀스명 안에 점이 있으면 마지막 점을 스키마 구분자로
   * 오인해 스키마를 {@code my}(존재하지 않음)로, 이름을 {@code seq"}로 잘못 쪼갠다. 결과는 우회가 아니라 <b>틀린 거부</b>였다(fail-closed
   * 라 보안 구멍은 아니지만, 정당한 인용 시퀀스명을 오진단으로 막는다). {@link #indexOfUnquotedDot}로 인용 밖 첫 점만 구분자로 취급하도록 바꾸고,
   * {@code requireDataSchemaOnly}의 선례를 따라 점이 2개 이상인 다단 FQN(예: {@code db.<스키마>.seq})은 별도로 거부한다.
   *
   * <p>※ 예시에 물리 스키마명을 직접 적지 않는 이유: {@code DataSchemaResolutionTest} 의 규약 가드가 {@code DataSchema} 밖의
   * 프로덕션 소스에서 한정 이름 리터럴을 금지한다(P3-a). 주석도 스캔 대상이다.
   */
  private void requireSafeSequenceArgument(Function function, String fnName) {
    String allowedSchema = allowedSchema();
    var params = function.getParameters();
    List<?> exprs = params == null ? List.of() : params.getExpressions();
    if (exprs.size() != 1 || !(exprs.get(0) instanceof StringValue literal)) {
      throw new UnsafeSqlException(
          "허용되지 않는 함수 호출: '"
              + fnName
              + "'. 시퀀스 이름은 문자열 리터럴 하나여야 합니다(계산된 표현식은 정적으로 검증할 수 없어 거부됩니다).");
    }
    String seqRef = literal.getValue();
    if (countUnquotedDots(seqRef) > 1) {
      throw new UnsafeSqlException(
          "허용되지 않는 함수 호출: '" + fnName + "'. 시퀀스 참조는 스키마 한 단계까지만 허용합니다: '" + seqRef + "'.");
    }
    int dot = indexOfUnquotedDot(seqRef);
    if (dot < 0) {
      String name = stripQuotes(seqRef);
      throw new UnsafeSqlException(
          "허용되지 않는 함수 호출: '"
              + fnName
              + "'. 시퀀스 참조에 스키마를 명시하세요(예: "
              + allowedSchema
              + ".\""
              + name
              + "\") — 미한정 시퀀스는 허용하지 않습니다.");
    }
    if (!isAllowedSchema(allowedSchema, seqRef.substring(0, dot))) {
      throw new UnsafeSqlException(
          "허용되지 않는 함수 호출: '"
              + fnName
              + "'. 시퀀스가 "
              + allowedSchema
              + " 스키마 밖입니다: '"
              + seqRef
              + "'.");
    }
  }

  /**
   * 최상위 {@code SELECT ... INTO <table>} / {@code SELECT ... INTO TEMP <table>} 형태를 거부한다. (#385 최종
   * 리뷰 지적 M4)
   *
   * <p>JSqlParser 는 이 형태를 {@link PlainSelect}로 그대로 모델링해 {@link #requireDmlOrSelect}를 통과시키고, INTO
   * 대상은 별개의 접근자({@code getIntoTables()}/{@code getIntoTempTable()})에만 담겨 일반 테이블 참조 목록에는 나타나지 않는다 —
   * 즉 {@link #requireDataSchemaOnly}의 스키마 화이트리스트가 INTO 대상에는 아예 적용되지 않는다. 실측: {@code SELECT * INTO
   * public.pwned FROM data.t}가 검증기를 통과했고, 실제 DB 에서 {@code SELECT 1 AS x INTO data.zz_probe}가 테이블을
   * 생성했다. {@code public} 스키마로의 INTO 는 GRANT 로만 막히는데, 그건 "AST 스키마 화이트리스트가 정본"이라는 이 클래스의 전제와 어긋난다. 더
   * 나쁜 점 — {@code SqlValidationUtils.detectQueryType}은 이 문장을 {@code SELECT}로 분류해 애널리틱스의 {@code
   * readOnly=true}(MCP 도구) 게이트까지 통과시킨다. 사용자 SQL 경로(파이프라인/애드혹/ 애널리틱스) 어디에도 INTO 로 새 테이블을 만드는 정당한 용도가
   * 없으므로 전면 거부한다.
   */
  private void requireNoSelectInto(List<PlainSelect> plainSelects) {
    for (PlainSelect plainSelect : plainSelects) {
      if ((plainSelect.getIntoTables() != null && !plainSelect.getIntoTables().isEmpty())
          || plainSelect.getIntoTempTable() != null) {
        throw new UnsafeSqlException("SELECT ... INTO 는 허용되지 않습니다. 조회 결과로 새 테이블을 만들 수 없습니다.");
      }
    }
  }

  /**
   * 파싱된 AST 객체 그래프를 리플렉션으로 전수 순회해 모든 {@link Function}/{@link Table}/{@link PlainSelect} 노드를 수집한다.
   * (#385 재재리뷰 C1 — 절 단위 visitor 폐기, 클래스 상단 "순회 방식" 문서 참고)
   *
   * <p>사이클 방지: 방문한 객체를 {@link IdentityHashMap} 기반 집합에 기록한다(부모 포인터 {@code
   * ASTNodeAccessImpl.getParent()} 등으로 인한 순환을 막는다 — equals/hashCode 오버라이드에 기대지 않도록 항등성 비교를 쓴다). 순회
   * 대상은 {@code net.sf.jsqlparser} 패키지 소속 객체로 한정하고, 그중에서도 {@code net.sf.jsqlparser.parser}
   * 패키지(JJTree 파서 내부 CST — {@code getASTNode()}가 돌려주는 {@code SimpleNode} 등)는 명시적으로 제외한다 — AST 와 별개의
   * 파서 내부 구조라 우리 관심사가 아니고, 자칫 파서 내부 대형 객체를 끌고 들어올 위험이 있다.
   *
   * <p><b>깊이 상한 도달 = 거부(fail-closed), 조용한 통과가 아니다(#385 재재재리뷰 C).</b> 최초 구현은 상한 도달 시 그냥 {@code
   * return} 해서 그 아래 서브트리 전체가 미검사 통과였다 — 재리뷰어 실측: {@code WHERE a IN (SELECT ...)} 를 169단 중첩하고 최내부에
   * {@code FROM public.usr} 를 심으면 검증기를 통과했고, DB 도 같은 형태 200단을 실제로 실행했다({@code public."user"} 7853행
   * 반환). 같은 뿌리로 스키마 화이트리스트· INTO 차단·{@link #unqualifiedTableNames}(카탈로그 대조용 미한정 이름 목록)가 전부 조용히 무너졌다
   * — {@code unqualifiedTableNames}가 빈 집합을 반환하는 쪽이 특히 나빴다(호출부는 "미한정 참조 없음"으로 잘못 읽는다). 상한 도달은 이제
   * {@link UnsafeSqlException}을 던진다 — 상한의 의미와 근거는 {@link #MAX_TRAVERSAL_DEPTH} Javadoc 참고(F4, 수정
   * 라운드 1 — 이전 버전은 여기서 "정상 SQL 은 이 상한 근처에 가지 않는다"는 벤치마크를 근거로 들었는데, 그 벤치마크가 전부 평평한 구조라 이 경로를 못 건드렸다는
   * 사실이 바로 아래 {@code MAX_TRAVERSAL_DEPTH} Javadoc 에 나온다 — 두 문서가 정면 충돌하던 허위 산문을 정리했다).
   *
   * <p>부수 효과 — 절 열거 방식({@code TablesNamesFinder} 상속)을 버리면서 그 유틸리티의 알려진 버그(윈도 프레임 {@code ROWS
   * BETWEEN ... PRECEDING}에서 {@code WindowOffset.getExpression()}이 null 일 때 발생하는 NPE)도 함께 사라졌다 — 정상
   * 윈도 SQL 이 "SQL 테이블 분석 실패"로 오탐 거부되던 선행 결함이었다 (재재리뷰어 실측, 이 클래스가 처음 만들어졌을 때부터 있던 결함). 리플렉션 순회는 null
   * 값을 만나면 그냥 멈추므로 이 오탐이 재현되지 않는다({@code SqlValidatorTest}에 회귀 테스트 고정).
   */
  private static final class AstNodeCollector {
    private static final String PARSER_INTERNAL_PACKAGE = "net.sf.jsqlparser.parser";

    /**
     * 재귀 순회 깊이 상한. <b>SQL 중첩 단계가 아니라 리플렉션 순회 홉 수</b>다(#387-4).
     *
     * <p>왜 이 값인가: 이 상한이 지키는 것은 보안이 아니라 {@link #walk}의 <b>자바 스택</b>이다. 총 작업량은 {@code visited} 집합이 이미
     * 한정한다(같은 노드를 두 번 걷지 않는다). 실측(JUnit 테스트 워커 스레드, 기본 스택 크기)으로 평평한 {@code WHERE a=0 OR a=1 OR ...}
     * 연쇄가 {@code StackOverflowError}를 내는 순회 깊이는 JIT 예열 상태에 따라 약 5,390~15,325 사이로 변동했다 — 예열 전(인터프리터
     * 모드) 쪽이 스택 프레임이 커서 더 얕은 깊이에서 넘쳤다. 더 작은 쪽(예열 전 최소 관측치 약 5,390)을 기준으로 삼아, 그 1/3(약 1,797) 에도 못
     * 미치는 1500 을 상한으로 잡았다. 기본 스택 크기의 순수 {@code new Thread}에서는 항상 더 깊은 약 15,438 에서 넘쳐 테스트 스레드 쪽이 더
     * 보수적이었다(작은 쪽 채택).
     *
     * <p>이전 값 500 은 <b>SQL 중첩</b> 상한으로 의도됐지만 실제로는 getter 한 홉마다 1 씩 늘어난다. 그래서 중첩이 전혀 없는 평평한 {@code
     * WHERE a=0 OR a=1 OR ...}가 450항은 통과하고 500항은 거부됐다 — {@code OrExpression}이 left-deep 이진 트리를 만들기
     * 때문이다. 근거로 삼았던 벤치마크(UNION×500, 컬럼 1000개, 40단 CTE)는 전부 깊이가 낮은 평평한 구조라 이 경로를 건드리지 못했다.
     */
    private static final int MAX_TRAVERSAL_DEPTH = 1500;

    private static final Map<Class<?>, List<Method>> GETTER_CACHE = new ConcurrentHashMap<>();

    private final Set<Object> visited = Collections.newSetFromMap(new IdentityHashMap<>());
    private final List<Function> functions = new ArrayList<>();
    private final List<String> analyticFunctionNames = new ArrayList<>();

    /**
     * WD-768 — GROUP BY 절의 최상위 요소로 놓인 {@code ROLLUP(...)}/{@code CUBE(...)} Function 노드(동일성 비교).
     * JSqlParser 5.0 은 이를 일반 Function 으로 파싱하므로, 위치(GROUP BY 최상위)로 한정해야 {@code SELECT rollup(x)} 같은
     * 다른 위치의 사용은 계속 허용목록에서 거부된다.
     */
    private final Set<Function> groupByGroupingFunctions =
        Collections.newSetFromMap(new IdentityHashMap<>());

    private final List<Column> columns = new ArrayList<>();
    private final List<PlainSelect> plainSelects = new ArrayList<>();

    /** 캐스트·배열 캐스트·타입 리터럴 등 AST 어디에 있든 모든 타입 이름 노드(#755). */
    private final List<ColDataType> colDataTypes = new ArrayList<>();

    /** 모든 SELECT 목록 항목 — 타입 리터럴이 "컬럼 + 문자열 별칭"으로 오독되는 형태를 잡기 위함(#755). */
    private final List<SelectItem<?>> selectItems = new ArrayList<>();

    /** 현재 방문 지점에서 유효한 CTE 별칭 스코프 스택 — 스코프 단위 처리 근거는 {@link #tableFqns} 문서 참고. */
    private final Deque<Set<String>> cteScopeStack = new ArrayDeque<>();

    /** {@code Table} 노드와 그 노드를 만난 시점에 유효했던 CTE 별칭 집합을 함께 보관한다. */
    private record TableRef(Table table, Set<String> activeCteAliases) {}

    private final List<TableRef> tables = new ArrayList<>();

    /**
     * CTE 별칭 등록·대조에 쓰는 식별자 접기. 검증기 모드(PG/Tibero/MySQL)를 따른다 — 대상 DB 와 다른 접기로 대조하면 CTE 가 아닌 실제 테이블이
     * CTE 로 오인돼 판정에서 빠진다({@link SqlValidator#mode} 문서).
     */
    private final UnaryOperator<String> fold;

    private AstNodeCollector(UnaryOperator<String> fold) {
      this.fold = fold;
    }

    static AstNodeCollector collect(Statement statement, UnaryOperator<String> fold) {
      AstNodeCollector collector = new AstNodeCollector(fold);
      collector.walk(statement, 0);
      return collector;
    }

    List<Function> functions() {
      return functions;
    }

    Set<Function> groupByGroupingFunctions() {
      return groupByGroupingFunctions;
    }

    /**
     * {@code AnalyticExpression}(윈도 호출)의 함수 이름 목록 — M3 문서는 {@link #requireNoBlockedFunctions} 참고.
     */
    List<String> analyticFunctionNames() {
      return analyticFunctionNames;
    }

    List<Column> columns() {
      return columns;
    }

    List<PlainSelect> plainSelects() {
      return plainSelects;
    }

    List<ColDataType> colDataTypes() {
      return colDataTypes;
    }

    List<SelectItem<?>> selectItems() {
      return selectItems;
    }

    /**
     * CTE 별칭을 <b>스코프 단위로</b> 제외한 실제 테이블 FQN 문자열 목록. (#385 코드리뷰 C1 — 전역 제외에서 스코프 인식으로 전환)
     *
     * <p><b>왜 전역 제외가 틀렸는가.</b> 최초 구현은 트리 전체에서 발견한 모든 CTE 별칭을 하나의 집합으로 모아 이름만 같으면 무조건 제외했다. 파생 테이블
     * 안의 {@code WITH} 는 그 서브쿼리에만 스코프되는데, 코드리뷰 실측(PG, {@code search_path='data','public'}): {@code
     * SELECT count(*) FROM (WITH role AS (SELECT 1 AS x) SELECT x FROM role) s, role} 가 {@code
     * public.role} 3행을 반환했다 — 두 번째 {@code role}(스코프 밖의 진짜 테이블)까지 "CTE 별칭과 이름이 같다"는 이유로 검사 목록에서
     * 사라졌다. 스키마 화이트리스트뿐 아니라 {@code pg_} 접두어 가드도 같은 방식으로 뚫린다(CTE 이름을 {@code pg_roles} 로 지으면 스코프 밖의
     * 진짜 {@code pg_roles} 참조까지 가드에서 빠진다).
     *
     * <p><b>수정 — CTE 별칭이 실제로 유효한 스코프에서 발견된 {@code Table}만 제외한다.</b> {@link #walk}가 {@code
     * Select}(또는 그 하위 타입) 노드에 진입할 때 그 노드 자신의 {@code getWithItemsList()}로 별칭을 스코프 스택에 push 하고, 그 노드의
     * 서브트리를 다 훑은 뒤 pop 한다. 각 {@code Table}을 기록할 때 <b>그 시점에 유효했던 스코프 스냅샷</b>을 함께 저장해 두므로, 스코프 밖에서 만난
     * 동명의 {@code Table}은 그 스냅샷에 별칭이 없어 제외되지 않는다. 정확한 스코프 추적이라 "이름이 같으면 fail-closed로 남긴다" 같은 근사치가 필요
     * 없다.
     */
    List<String> tableFqns(Set<Table> writeTargets) {
      List<String> result = new ArrayList<>();
      for (TableRef ref : tables) {
        String fqn = ref.table().getFullyQualifiedName();
        if (isCteReference(ref, writeTargets)) {
          continue; // 그 스코프에서 유효한 CTE 참조 — 실제 테이블이 아니다.
        }
        result.add(fqn);
      }
      return result;
    }

    /** CTE 참조를 뺀 실제 테이블 노드(동일성 보존) — referencedTables 가 쓰기 대상 판별에 쓴다. tableFqns 와 같은 제외 규칙. */
    List<Table> realTables(Set<Table> writeTargets) {
      List<Table> result = new ArrayList<>();
      for (TableRef ref : tables) {
        if (isCteReference(ref, writeTargets)) {
          continue;
        }
        result.add(ref.table());
      }
      return result;
    }

    /**
     * 이 참조가 그 스코프에서 유효한 CTE 별칭을 가리키는가. 쓰기 대상 노드는 이름이 같아도 항상 실제 테이블이다 — PG 는 INSERT/UPDATE/DELETE
     * 대상을 CTE 로 해석하지 않으므로({@code WITH users AS (SELECT 1) DELETE FROM users} 는 실제 users 를 지운다) 여기서
     * 제외하면 스키마 검사·판정에서 그 대상이 사라진다.
     */
    private boolean isCteReference(TableRef ref, Set<Table> writeTargets) {
      if (writeTargets.contains(ref.table())) {
        return false;
      }
      String fqn = ref.table().getFullyQualifiedName();
      return indexOfUnquotedDot(fqn) < 0 && ref.activeCteAliases().contains(fold.apply(fqn));
    }

    private void walk(Object node, int depth) {
      if (node == null) {
        return;
      }
      if (depth > MAX_TRAVERSAL_DEPTH) {
        // fail-open 금지(#385 재재재리뷰 C) — 여기서 조용히 return 하면 그 아래 서브트리 전체가
        // 미검사 통과였다(실측: 169단 중첩 서브쿼리 최내부의 public.usr 참조가 검증기를 통과, DB 도
        // 200단을 실제 실행). 상한의 의미와 근거는 클래스 상단 MAX_TRAVERSAL_DEPTH Javadoc 참고(F4,
        // 수정 라운드 1 — 이전 문구는 "정상 SQL 은 이 상한 근처에 가지 않는다"고 했지만 그 벤치마크가
        // 이 경로를 못 건드렸다는 사실이 그 Javadoc 에 있다).
        throw new UnsafeSqlException(
            // F5(수정 라운드 1) — 이전 문구는 두 가지가 틀렸었다: (a) a=1 AND b=2 ... 형태의 AND 연쇄는
            // 원리적으로 IN 으로 못 바꾼다, (b) 이미 IN 을 쓰고 있는 깊은 중첩 서브쿼리에도 "IN 으로
            // 바꾸라"는 무의미한 조언을 줬다(#387-5 계열 재발). 조건을 좁혀 긴 OR 연쇄 한정으로만 조언한다.
            "SQL 표현식이 너무 복잡합니다(순회 깊이 "
                + MAX_TRAVERSAL_DEPTH
                + " 초과). "
                + "긴 OR 연쇄라면 IN 목록으로 줄일 수 있습니다.");
      }
      if (node instanceof Iterable<?> iterable) {
        for (Object element : iterable) {
          walk(element, depth + 1);
        }
        return;
      }
      if (node instanceof Map<?, ?> map) {
        for (Object value : map.values()) {
          walk(value, depth + 1);
        }
        return;
      }
      if (node.getClass().isArray()) {
        int length = Array.getLength(node);
        for (int i = 0; i < length; i++) {
          walk(Array.get(node, i), depth + 1);
        }
        return;
      }

      String packageName = node.getClass().getPackageName();
      boolean isAstNode =
          packageName.startsWith("net.sf.jsqlparser")
              && !packageName.equals(PARSER_INTERNAL_PACKAGE);
      if (!isAstNode) {
        return; // 문자열/enum/boxed 타입 등 리프 값이거나 파서 내부 CST — 더 내려갈 것이 없다.
      }
      if (!visited.add(node)) {
        return; // 이미 방문(사이클 방지)
      }

      // 이 노드(Select/PlainSelect/WithItem/ParenthesedSelect 또는 Update/Delete/Insert)가 자기 소유의
      // WITH 절을 가지면 그 별칭을 스코프 스택에 push 한다. (#385 코드리뷰 B1/B2)
      //
      // B1(자기그림자, self-shadowing) — 비재귀 CTE 의 본문은 PostgreSQL 이 "그 CTE 자신의 스코프 밖"에서
      // 해석한다. {@code WITH "user" AS (SELECT * FROM "user") SELECT * FROM "user"} 의 안쪽 "user" 는
      // CTE 자신이 아니라 바깥의 진짜 {@code public."user"} 를 가리킨다(psql 실측: 7967행 반환,
      // {@code WITH pg_roles AS (SELECT * FROM pg_roles) ...} 는 17행 — pg_ 가드도 같은 경로로 뚫렸다).
      // 최초 구현은 노드 진입 즉시 전체 별칭을 push 해 자기 본문 안에서도 자기 자신을 참조하는 것처럼
      // 오분류했다({@code unqualifiedTableNames()}가 빈 집합을 반환해 카탈로그 백스톱까지 무력화됨). 수정:
      // 비재귀 항목은 **그 항목의 본문을 walk 한 뒤에** 자기 별칭을 push 한다 — 항목 N 은 1..N-1 만 보고
      // 자기 자신은 못 본다(PG 의 순차적 가시성과 일치). {@code RECURSIVE} 로 표시된 항목이 하나라도 있으면
      // 그 WITH 절 전체를 재귀로 취급해(PG 의미상 WITH RECURSIVE 는 목록 전체가 상호 참조 가능) 본문을
      // walk 하기 전에 전체 별칭을 미리 push 한다(자기/상호 참조가 합법이므로).
      //
      // B2(DML-WITH 회귀, 이번 스코프 전환이 새로 낸 결함) — Update/Delete/Insert 는 Select 가 아니라서
      // {@code node instanceof Select} 만으로는 그들이 소유한 {@code getWithItemsList()}가 push 되지
      // 않았다 — {@code WITH role AS (...) UPDATE data.t ...} 에서 CTE 별칭 "role"이 진짜 미한정 테이블로
      // 오독돼 정당한 쿼리가 거부됐다(예전 전역 수집 방식은 이 형태를 처리하고 있었다 — 회귀였다).
      // {@link #ownWithItemsOf}로 네 타입을 함께 처리한다.
      boolean pushedCteScope = false;
      List<WithItem> ownWithItems = ownWithItemsOf(node);
      if (ownWithItems != null && !ownWithItems.isEmpty()) {
        Set<String> inherited = cteScopeStack.isEmpty() ? Set.of() : cteScopeStack.peek();
        boolean recursive = ownWithItems.stream().anyMatch(WithItem::isRecursive);
        if (recursive) {
          Set<String> combined = new HashSet<>(inherited);
          for (WithItem withItem : ownWithItems) {
            addAlias(combined, withItem);
          }
          cteScopeStack.push(Set.copyOf(combined));
        } else {
          Set<String> running = new HashSet<>(inherited);
          for (WithItem withItem : ownWithItems) {
            // 이 항목은 이전 항목까지만 본다 — 자기 자신은 아직 running 에 없다(B1 의 핵심).
            cteScopeStack.push(Set.copyOf(running));
            walk(withItem, depth + 1);
            cteScopeStack.pop();
            addAlias(running, withItem);
          }
          cteScopeStack.push(Set.copyOf(running)); // 본문(메인 쿼리)은 전체 CTE 를 본다
        }
        pushedCteScope = true;
      }

      if (node instanceof Function function) {
        functions.add(function);
      } else if (node instanceof AnalyticExpression analytic) {
        // M3(#385 코드리뷰) — SELECT count(*) OVER () 는 Function 이 아니라 AnalyticExpression 을 만든다
        // (JSqlParser 5.0). 이름만 별도로 수집해 같은 정규화·대조 경로를 태운다(클래스 상단 관련 메서드
        // 문서 참고).
        if (analytic.getName() != null) {
          analyticFunctionNames.add(analytic.getName());
        }
      } else if (node instanceof Table table) {
        Set<String> activeAliases = cteScopeStack.isEmpty() ? Set.of() : cteScopeStack.peek();
        tables.add(new TableRef(table, activeAliases));
      } else if (node instanceof PlainSelect plainSelect) {
        plainSelects.add(plainSelect);
        registerGroupByGroupingFunctions(plainSelect);
      } else if (node instanceof Column column) {
        columns.add(column);
      } else if (node instanceof ColDataType colDataType) {
        colDataTypes.add(colDataType);
      } else if (node instanceof SelectItem<?> selectItem) {
        selectItems.add(selectItem);
      }

      // Column("t.id")/AllTableColumns("t.*") 의 getTable() 은 FROM/JOIN 소스가 아니라 이미 FROM/JOIN 이
      // 도입한 별칭(또는 실제 테이블 이름)을 다시 가리키는 "한정자" 참조일 뿐이다 — 반면 Delete/Update/
      // Insert.getTable() 은 진짜 DML 대상 테이블이라 반드시 walk 해야 한다. 두 역할이 같은 메서드 이름
      // (getTable)을 쓰지만 의미가 다르므로, 메서드 이름이 아니라 "한정자 보유 타입인가"로 구분한다.
      // 이 필드까지 일반 Table 노드처럼 수집하면 별칭이 스키마 없는 "테이블 참조"로 오분류돼 정상 쿼리
      // (`FROM data.t ... SELECT t.id`)가 거부된다(회귀 실측: `allows_cte_referencing_only_data_schema`).
      // 절 단위가 아니라 타입 단위 규칙이라 C1 이 겨냥한 "절을 몰라서 뚫리는" 사각과는 다른 종류다 —
      // Column/AllTableColumns 는 어느 절에 있든 이 필드의 의미가 같다.
      boolean isQualifierHolder = node instanceof Column || node instanceof AllTableColumns;
      try {
        for (Method getter : gettersOf(node.getClass())) {
          if (isQualifierHolder && getter.getName().equals("getTable")) {
            continue;
          }
          try {
            walk(getter.invoke(node), depth + 1);
          } catch (UnsafeSqlException e) {
            // 재재재리뷰 실측 버그: 이 catch 가 없으면 깊이 상한 초과로 던진 UnsafeSqlException 이 바로
            // 아래 넓은 catch(RuntimeException)에 "게터 실패"로 오인돼 삼켜져 fail-closed 처방이 무력화됐다
            // (재현: 169단 중첩에서도 계속 PASS). 검증 실패는 반드시 호출자까지 전파해야 한다.
            throw e;
          } catch (ReflectiveOperationException | RuntimeException ignored) {
            // 특정 상태에서만 값을 갖는 게터가 실패해도(또는 접근 불가여도) 순회는 계속한다.
          }
        }
      } finally {
        if (pushedCteScope) {
          cteScopeStack.pop();
        }
      }
    }

    /** GROUP BY 최상위의 ROLLUP/CUBE 호출만 골라 {@link #groupByGroupingFunctions} 에 등록한다(WD-768). */
    private void registerGroupByGroupingFunctions(PlainSelect plainSelect) {
      GroupByElement groupBy = plainSelect.getGroupBy();
      if (groupBy == null || groupBy.getGroupByExpressionList() == null) {
        return;
      }
      // 목록 전체를 괄호로 묶은 GROUP BY((ROLLUP(a)), (a, CUBE(a)))는 PG 에서 그룹화 문법이 아니라 일반
      // rollup/cube 함수 호출이다. 아무것도 등록하지 않아 함수 허용목록 검사를 그대로 받게 한다(WD-768 리뷰).
      if (groupBy.getGroupByExpressionList() instanceof ParenthesedExpressionList<?>) {
        return;
      }
      for (Object expr : groupBy.getGroupByExpressionList()) {
        if (expr instanceof Function f && f.getName() != null) {
          String n = f.getName().toLowerCase(Locale.ROOT);
          if (n.equals("rollup") || n.equals("cube")) {
            groupByGroupingFunctions.add(f);
          }
        }
      }
    }

    /**
     * 노드가 소유한 {@code WITH} 절 목록을 돌려준다(없으면 {@code null}). {@code Select}(및 하위 타입)와 {@code
     * Update}/{@code Delete}/{@code Insert}가 각자 독립적으로 {@code getWithItemsList()}를 선언하고 있어(공통 상위 타입이
     * 없다) 타입별로 나눠 확인한다 — B2(#385 코드리뷰)의 원인이 정확히 이 목록에서 DML 세 타입이 빠졌던 것이었다.
     */
    private static List<WithItem> ownWithItemsOf(Object node) {
      if (node instanceof Select select) {
        return select.getWithItemsList();
      }
      if (node instanceof Update update) {
        return update.getWithItemsList();
      }
      if (node instanceof Delete delete) {
        return delete.getWithItemsList();
      }
      if (node instanceof Insert insert) {
        return insert.getWithItemsList();
      }
      return null;
    }

    /**
     * {@code WithItem}의 별칭을 검증기의 식별자 접기({@link #fold}, PG 는 {@link SqlValidator#foldIdentifier})로
     * 집합에 더한다.
     */
    private void addAlias(Set<String> aliases, WithItem withItem) {
      if (withItem.getAlias() != null && withItem.getAlias().getName() != null) {
        aliases.add(fold.apply(withItem.getAlias().getName()));
      }
    }

    private static List<Method> gettersOf(Class<?> clazz) {
      return GETTER_CACHE.computeIfAbsent(
          clazz,
          c -> {
            List<Method> getters = new ArrayList<>();
            for (Method m : c.getMethods()) {
              if (m.getParameterCount() != 0 || m.getReturnType() == void.class) {
                continue;
              }
              String name = m.getName();
              if (name.equals("getClass") || !(name.startsWith("get") || name.startsWith("is"))) {
                continue;
              }
              m.setAccessible(true);
              getters.add(m);
            }
            return List.copyOf(getters);
          });
    }
  }
}
