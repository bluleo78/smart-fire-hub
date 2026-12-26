package com.smartfirehub.dataset.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.dto.*;
import com.smartfirehub.dataset.exception.SqlQueryException;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import com.smartfirehub.global.util.NormalizedSql;
import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.securitylevel.sql.ExternalQueryOutcome;
import com.smartfirehub.securitylevel.sql.MysqlQueryService;
import com.smartfirehub.securitylevel.sql.TiberoQueryService;
import com.smartfirehub.support.IntegrationTestBase;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * DataTableQueryService 통합 테스트.
 *
 * <p>사용자 SQL 실행 보안 로직을 중점적으로 검증한다: - SAVEPOINT 트랜잭션 격리: SQL 오류 후에도 외부 트랜잭션이 계속 동작해야 함 - search_path
 * 제한: data 스키마만 접근 가능, public 스키마 테이블 접근 차단 - SELECT 자동 LIMIT 주입: LIMIT 없는 SELECT에 maxRows 적용 - 기존
 * LIMIT 보존: 사용자가 지정한 LIMIT보다 maxRows가 크더라도 사용자 LIMIT 유지 - DDL 차단: SqlValidationUtils를 통한 키워드 필터링 -
 * 멀티스테이트먼트 차단: 세미콜론으로 구분된 복수 쿼리 거부 - 시스템 컬럼 필터링: id, import_id, created_at 컬럼 응답에서 제외 - DML 실행:
 * INSERT, UPDATE, DELETE affectedRows 반환 - CTE(WITH) 쿼리 지원 - SQL 문법 오류: error 필드에 메시지 기록, 트랜잭션 계속
 * 진행
 */
@Transactional
class DataTableQueryServiceTest extends IntegrationTestBase {

  @Autowired private DataTableQueryService dataTableQueryService;
  @Autowired private DatasetService datasetService;
  @Autowired private DatasetDataService datasetDataService;
  @Autowired private DSLContext dsl;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private ObjectMapper objectMapper;

  /** 테스트용 사용자 ID */
  private Long testUserId;

  /** 테스트용 데이터 테이블명 */
  private String testTableName;

  /** 테스트용 데이터셋 ID */
  private Long testDatasetId;

  // =========================================================================
  // Setup
  // =========================================================================

  @BeforeEach
  void setUp() {
    // 테스트 사용자 생성
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "query_service_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Query Service User")
            .set(USER.EMAIL, "query_service@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    // 테스트용 데이터셋 + 데이터 준비
    testTableName = "query_test_table";
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null),
            new DatasetColumnRequest("value", "Value", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Query Test DS", testTableName, null, null, "TABLE", "SOURCE", columns, null),
            testUserId);
    testDatasetId = dataset.id();

    // 샘플 데이터 3건 삽입
    for (int i = 1; i <= 3; i++) {
      datasetDataService.addRow(
          testDatasetId, new RowDataRequest(java.util.Map.of("name", "Row" + i, "value", i * 10)));
    }
  }

  // =========================================================================
  // SELECT 정상 케이스
  // =========================================================================

  /** 정상: SELECT 쿼리는 rows와 columns를 반환하고 error가 null */
  @Test
  void executeQuery_select_returnsRowsAndColumns() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 100);

    assertThat(response.queryType()).isEqualTo("SELECT");
    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(3);
    assertThat(response.executionTimeMs()).isGreaterThanOrEqualTo(0);
  }

  /** 정상: SELECT 응답의 columns 목록에 시스템 컬럼(id, import_id, created_at)이 포함되지 않는다 */
  @Test
  void executeQuery_select_filtersSystemColumns() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 100);

    assertThat(response.columns()).doesNotContain("id", "import_id", "created_at");
    assertThat(response.columns()).contains("name", "value");
  }

  /** 정상: 같은 이름 컬럼은 고유 이름으로 나뉘어 각 값을 그대로 담는다 — 앞 값이 덮이면 안 된다(WD-85) */
  @Test
  void executeQuery_select_duplicateColumnNames_keepsEachValue() {
    SqlQueryResponse response = dataTableQueryService.executeQuery("SELECT 1 AS a, 2 AS a", 100);

    assertThat(response.error()).isNull();
    assertThat(response.columns()).containsExactly("a", "a_2");
    assertThat(response.rows().get(0)).containsEntry("a", 1).containsEntry("a_2", 2);
  }

  /** 정상: LIMIT 없는 SELECT에 maxRows가 자동으로 주입된다 */
  @Test
  void executeQuery_select_withoutLimit_injectsMaxRows() {
    // 3건 데이터가 있고 maxRows=2로 요청 → 2건만 반환
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 2);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
  }

  /** 정상: 사용자가 명시한 LIMIT은 maxRows보다 우선한다 (LIMIT 재주입 없음) */
  @Test
  void executeQuery_select_withExplicitLimit_preservesUserLimit() {
    // 3건 데이터, 사용자가 LIMIT 1 지정, maxRows=100이지만 사용자 LIMIT 유지
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " LIMIT 1", 100);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(1);
  }

  /** 정상: LIMIT이 대소문자 혼용이어도 사용자 LIMIT 보존 */
  @Test
  void executeQuery_select_withMixedCaseLimit_preservesUserLimit() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " limit 2", 100);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
  }

  /** 정상: FETCH FIRST n 은 사용자 제한으로 존중 — LIMIT 을 또 붙여 구문 오류가 나지 않는다(#749) */
  @Test
  void executeQuery_select_withFetchFirst_preservesUserLimit() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "SELECT * FROM " + testTableName + " FETCH FIRST 2 ROWS ONLY", 1);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
  }

  /** 정상: LIMIT ALL 은 "제한 없음"이라 maxRows 로 치환된다(#749) */
  @Test
  void executeQuery_select_withLimitAll_capsAtMaxRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " LIMIT ALL", 2);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
  }

  /** 정상: 서브쿼리 속 LIMIT 은 최상위 제한이 아니므로 maxRows 가 적용된다(#749 공용 판정) */
  @Test
  void executeQuery_select_withSubqueryLimit_stillInjectsMaxRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "SELECT * FROM " + testTableName + " WHERE id > (SELECT 0 LIMIT 1)", 2);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
  }

  /** 상한을 넘는 결과는 상한 행까지만 싣고 잘림으로 알린다(WD-2039) */
  @Test
  void executeQuery_overMaxRows_isTruncated() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 2);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(response.truncated()).isTrue();
  }

  /** 정확히 상한 행인 결과는 잘림이 아니다(WD-2039) */
  @Test
  void executeQuery_exactlyMaxRows_isNotTruncated() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 3);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(3);
    assertThat(response.affectedRows()).isEqualTo(3);
    assertThat(response.truncated()).isFalse();
  }

  /** 사용자가 상한과 같은 LIMIT 을 쓰면 데이터가 더 있어도 잘림이 아니다(WD-2039) */
  @Test
  void executeQuery_userLimit_isNotTruncated() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " LIMIT 2", 2);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(response.truncated()).isFalse();
  }

  /** LIMIT ALL 은 제한이 없는 것이라 상한이 붙고 잘림으로 알린다(WD-2039) */
  @Test
  void executeQuery_limitAll_overMaxRows_isTruncated() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " LIMIT ALL", 2);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(response.truncated()).isTrue();
  }

  /** 정상: WHERE 조건으로 필터링하면 조건에 맞는 행만 반환 */
  @Test
  void executeQuery_select_withWhereClause_returnsFilteredRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "SELECT * FROM " + testTableName + " WHERE name = 'Row1'", 100);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(1);
    assertThat(response.rows().get(0).get("name")).isEqualTo("Row1");
  }

  /** 정상: 트레일링 세미콜론이 있는 SELECT도 정상 실행 */
  @Test
  void executeQuery_select_withTrailingSemicolon_success() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + ";", 100);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(3);
  }

  /** 정상: 블록 주석이 포함된 SELECT도 정상 실행 */
  @Test
  void executeQuery_select_withBlockComment_success() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("/* 데이터 조회 */ SELECT * FROM " + testTableName, 100);

    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(3);
  }

  /** 정상: 라인 주석이 포함된 SELECT도 정상 실행 */
  @Test
  void executeQuery_select_withLineComment_success() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " -- 전체 조회\n", 100);

    assertThat(response.error()).isNull();
  }

  /**
   * WD-91: 첫 키워드 바로 뒤에 구두점이 붙어도(공백 없음) PostgreSQL 이 받는 문장이므로 실행한다. 예전엔 공백으로만 첫 단어를 잘라 {@code
   * SELECT*FROM} 을 명령어가 아닌 것으로 거부했다. DML 도 같은 규칙으로 DML 로 분류돼야 한다(행 수 반환 경로).
   */
  @Test
  void executeQuery_punctuationRightAfterKeyword_isClassifiedAndExecuted() {
    SqlQueryResponse select =
        dataTableQueryService.executeQuery("SELECT*FROM " + testTableName, 100);
    assertThat(select.error()).isNull();
    assertThat(select.queryType()).isEqualTo("SELECT");
    assertThat(select.rows()).hasSize(3);

    SqlQueryResponse update =
        dataTableQueryService.executeQuery(
            "UPDATE\"" + testTableName + "\" SET value = 99 WHERE name = 'Row1'", 100);
    assertThat(update.error()).isNull();
    assertThat(update.queryType()).isEqualTo("UPDATE");
    assertThat(update.affectedRows()).isEqualTo(1);
  }

  // =========================================================================
  // DML 정상 케이스
  // =========================================================================

  /** 정상: INSERT 쿼리는 queryType=INSERT, affectedRows=1 반환 */
  @Test
  void executeQuery_insert_returnsAffectedRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "INSERT INTO " + testTableName + " (name, value) VALUES ('NewRow', 999)", 100);

    assertThat(response.queryType()).isEqualTo("INSERT");
    assertThat(response.error()).isNull();
    assertThat(response.affectedRows()).isEqualTo(1);
    assertThat(response.rows()).isEmpty();
  }

  /** 정상: UPDATE 쿼리는 queryType=UPDATE, affectedRows 반환 */
  @Test
  void executeQuery_update_returnsAffectedRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "UPDATE " + testTableName + " SET value = 999 WHERE name = 'Row1'", 100);

    assertThat(response.queryType()).isEqualTo("UPDATE");
    assertThat(response.error()).isNull();
    assertThat(response.affectedRows()).isEqualTo(1);
  }

  /** 정상: DELETE 쿼리는 queryType=DELETE, affectedRows 반환 */
  @Test
  void executeQuery_delete_returnsAffectedRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "DELETE FROM " + testTableName + " WHERE name = 'Row1'", 100);

    assertThat(response.queryType()).isEqualTo("DELETE");
    assertThat(response.error()).isNull();
    assertThat(response.affectedRows()).isEqualTo(1);
  }

  // =========================================================================
  // CTE (WITH) 쿼리
  // =========================================================================

  /** 정상: WITH ... SELECT (CTE) 쿼리는 SELECT로 분류되어 실행된다 */
  @Test
  void executeQuery_withCte_select_success() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "WITH cte AS (SELECT * FROM " + testTableName + ") SELECT * FROM cte", 100);

    assertThat(response.queryType()).isEqualTo("SELECT");
    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(3);
  }

  // =========================================================================
  // search_path 보안 — public 스키마 접근 차단
  // =========================================================================

  /**
   * 보안: search_path가 data로 제한되므로 public 스키마의 "user" 테이블에 스키마 없이 접근하면 실패한다.
   *
   * <p>SET LOCAL search_path = 'data' 로 인해 public."user" 테이블을 단순히 "user" 로만 참조하면 테이블을 찾지 못해야 한다.
   */
  @Test
  void executeQuery_select_publicSchemaWithoutPrefix_accessDenied() {
    // "user"는 public 스키마에 있으므로 search_path=data 상태에서 접근 불가
    SqlQueryResponse response = dataTableQueryService.executeQuery("SELECT * FROM \"user\"", 10);

    // error가 null이 아니어야 한다 (테이블 not found)
    assertThat(response.error()).isNotNull();
  }

  /** 보안: 실행 후 search_path가 public, data로 복원되어 이후 public 스키마 접근이 정상 동작해야 한다 (FINALLY 블록 검증). */
  @Test
  void executeQuery_afterExecution_searchPathRestored() {
    // 일단 쿼리 실행 (성공이든 실패든)
    dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 10);

    // search_path 복원 후 public 스키마의 user 테이블 접근 가능
    // DSLContext는 동일 트랜잭션을 사용하므로 복원된 search_path 확인 가능
    Long count = dsl.selectCount().from(USER).fetchOne(0, Long.class);
    assertThat(count).isGreaterThanOrEqualTo(0); // 접근 가능하면 예외 없이 실행됨
  }

  // =========================================================================
  // SAVEPOINT 트랜잭션 격리
  // =========================================================================

  /**
   * 보안/트랜잭션: DB 실행 단계에서만 드러나는 오류(0으로 나누기)가 발생해도 SAVEPOINT 롤백으로 외부 트랜잭션이 중단되지 않는다. 오류 응답 반환 후 동일
   * 트랜잭션에서 추가 쿼리를 실행할 수 있어야 한다.
   *
   * <p>이 쿼리는 문법상 유효해 {@link com.smartfirehub.pipeline.service.validator.SqlValidator}를 통과하고 실제 DB
   * 실행 단계에서 실패한다(#385 Task 3). 문법 자체가 잘못된 SQL(옛 "FORM" 오타)은 이제 검증기 단계에서 {@link
   * com.smartfirehub.pipeline.exception.UnsafeSqlException}으로 거부된다 — 아래 파싱 실패 케이스 참고.
   */
  @Test
  void executeQuery_sqlError_savepointRollback_transactionContinues() {
    // DB 실행 시점 오류(0으로 나누기) — 문법은 유효해 검증기를 통과하고 실행 단계에서 실패한다
    SqlQueryResponse errorResponse = dataTableQueryService.executeQuery("SELECT 1/0", 10);

    assertThat(errorResponse.error()).isNotNull();

    // 동일 트랜잭션에서 이후 정상 쿼리 실행 가능해야 함 (트랜잭션이 aborted 상태가 아님)
    SqlQueryResponse okResponse =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 10);

    assertThat(okResponse.error()).isNull();
    assertThat(okResponse.rows()).hasSize(3);
  }

  /** 보안/트랜잭션: 존재하지 않는 테이블 조회도 SAVEPOINT로 격리되어 이후 쿼리 정상 동작 */
  @Test
  void executeQuery_tableNotFound_savepointRollback_transactionContinues() {
    SqlQueryResponse errorResponse =
        dataTableQueryService.executeQuery("SELECT * FROM non_existent_table_xyz", 10);

    assertThat(errorResponse.error()).isNotNull();

    // 이후 정상 쿼리 실행 가능
    SqlQueryResponse okResponse =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName + " LIMIT 1", 100);

    assertThat(okResponse.error()).isNull();
  }

  // =========================================================================
  // DDL / 멀티스테이트먼트 차단 (SqlQueryException)
  // =========================================================================

  /** 보안: DDL(CREATE TABLE)은 SqlQueryException을 발생시켜야 한다 */
  @Test
  void executeQuery_createTable_throwsSqlQueryException() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery("CREATE TABLE data.hack_table (id BIGINT)", 100))
        .isInstanceOf(SqlQueryException.class);
  }

  /** 보안: DDL(DROP TABLE)은 SqlQueryException을 발생시켜야 한다 */
  @Test
  void executeQuery_dropTable_throwsSqlQueryException() {
    assertThatThrownBy(
            () -> dataTableQueryService.executeQuery("DROP TABLE data." + testTableName, 100))
        .isInstanceOf(SqlQueryException.class);
  }

  /** 보안: DDL(ALTER TABLE)은 SqlQueryException을 발생시켜야 한다 */
  @Test
  void executeQuery_alterTable_throwsSqlQueryException() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "ALTER TABLE data." + testTableName + " ADD COLUMN x TEXT", 100))
        .isInstanceOf(SqlQueryException.class);
  }

  /** 보안: TRUNCATE는 SqlQueryException을 발생시켜야 한다 */
  @Test
  void executeQuery_truncate_throwsSqlQueryException() {
    assertThatThrownBy(
            () -> dataTableQueryService.executeQuery("TRUNCATE data." + testTableName, 100))
        .isInstanceOf(SqlQueryException.class);
  }

  /** 보안: 멀티스테이트먼트(세미콜론으로 구분된 복수 쿼리)는 차단된다 */
  @Test
  void executeQuery_multiStatement_throwsSqlQueryException() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "SELECT 1; DROP TABLE data." + testTableName, 100))
        .isInstanceOf(SqlQueryException.class)
        .hasMessageContaining("SQL 문장은 한 번에 하나만 실행할 수 있습니다");
  }

  /** 데이터셋 SQL 탭의 오타는 허용 문장 목록이 아니라 토큰을 짚는 문법 오류로 답한다(문구 상세는 SqlValidationUtilsTest). */
  @Test
  void executeQuery_typoFirstWord_returnsSyntaxErrorNamingToken() {
    assertThatThrownBy(
            () -> dataTableQueryService.executeQuery("SELEC * FROM data." + testTableName, 100))
        .isInstanceOf(SqlQueryException.class)
        .hasMessageStartingWith("SQL 문법 오류")
        .hasMessageContaining("'SELEC'");
  }

  /** 보안: GRANT 문은 SqlQueryException을 발생시켜야 한다 */
  @Test
  void executeQuery_grant_throwsSqlQueryException() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "GRANT SELECT ON data." + testTableName + " TO public", 100))
        .isInstanceOf(SqlQueryException.class);
  }

  // =========================================================================
  // SQL 오류 케이스 (error 필드 반환)
  // =========================================================================

  /**
   * SQL 문법 오류(파서가 애초에 파싱할 수 없는 문자열)는 error 필드가 아니라 {@link
   * com.smartfirehub.pipeline.exception.UnsafeSqlException}으로 거부된다.
   *
   * <p>#385 Task 3 이전에는 이런 입력도 DB 실행까지 도달해 Postgres 문법 오류로 error 필드에 담겼다. 이제는 {@link
   * com.smartfirehub.pipeline.service.validator.SqlValidator}가 stripAndValidate 직후 AST 파싱을 시도하고, 파싱
   * 실패를 폴백 없이 그대로 거부한다 — 폴백을 두면 검증기 전체(스키마·차단 함수 검사)를 우회하는 새 경로가 되기 때문이다(DataTableQueryService 주석
   * 참고).
   */
  @Test
  void executeQuery_unparsableSyntax_throwsUnsafeSqlException() {
    assertThatThrownBy(() -> dataTableQueryService.executeQuery("SELECT * FORM broken_sql", 100))
        .isInstanceOf(com.smartfirehub.pipeline.exception.UnsafeSqlException.class);
  }

  /**
   * WD-571 — 데이터셋 SQL 편집기의 없는 테이블(42P01)도 첫 줄에 한국어 안내가 오고, 둘째 줄부터 ERROR/SQLState 원문이 남는다. 내부에서 덧붙인
   * 행 제한이 담긴 jOOQ 메아리({@code SQL [...]; })는 여전히 보이지 않는다(WD-421).
   */
  @Test
  void executeQuery_undefinedTable_prependsKoreanGuideAndStripsJooqEcho() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM non_existent_table_wd571", 100);

    assertThat(response.error()).isNotNull();
    String[] lines = response.error().split("\n", 2);
    assertThat(lines[0]).isEqualTo(AdhocSqlErrorMessages.UNDEFINED_TABLE_GUIDE);
    assertThat(lines[1])
        .startsWith("ERROR: ")
        .contains("non_existent_table_wd571")
        .contains("SQLState: 42P01");
    assertThat(response.error()).doesNotContain("SQL [").doesNotContain("LIMIT");
  }

  /** 존재하지 않는 컬럼 참조 오류는 error 필드로 반환된다 */
  @Test
  void executeQuery_unknownColumn_returnsErrorField() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT non_existent_col FROM " + testTableName, 100);

    assertThat(response.error()).isNotNull();
  }

  /** 타입 불일치 오류(문자열을 정수 컬럼에 INSERT)는 error 필드로 반환된다 */
  @Test
  void executeQuery_typeMismatch_returnsErrorField() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "INSERT INTO " + testTableName + " (name, value) VALUES ('x', 'not_a_number')", 100);

    assertThat(response.error()).isNotNull();
  }

  // =========================================================================
  // queryType 분류 검증
  // =========================================================================

  /** SELECT 쿼리의 queryType은 "SELECT" */
  @Test
  void executeQuery_queryType_select() {
    SqlQueryResponse response = dataTableQueryService.executeQuery("SELECT 1 AS num", 100);
    assertThat(response.queryType()).isEqualTo("SELECT");
  }

  /** INSERT 쿼리의 queryType은 "INSERT" */
  @Test
  void executeQuery_queryType_insert() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "INSERT INTO " + testTableName + " (name, value) VALUES ('T', 0)", 100);
    assertThat(response.queryType()).isEqualTo("INSERT");
  }

  /** UPDATE 쿼리의 queryType은 "UPDATE" */
  @Test
  void executeQuery_queryType_update() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "UPDATE " + testTableName + " SET value = 0 WHERE 1=0", 100);
    assertThat(response.queryType()).isEqualTo("UPDATE");
  }

  /** DELETE 쿼리의 queryType은 "DELETE" */
  @Test
  void executeQuery_queryType_delete() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("DELETE FROM " + testTableName + " WHERE 1=0", 100);
    assertThat(response.queryType()).isEqualTo("DELETE");
  }

  /** WITH ... INSERT CTE의 queryType은 "INSERT" */
  @Test
  void executeQuery_queryType_cteInsert() {
    // CTE로 감싼 INSERT — WITH절로 시작하지만 실제 DML은 INSERT
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "WITH src AS (SELECT 'CTE' AS name, 42 AS value) "
                + "INSERT INTO "
                + testTableName
                + " (name, value) SELECT name, value FROM src",
            100);
    assertThat(response.queryType()).isEqualTo("INSERT");
  }

  // =========================================================================
  // executionTimeMs 검증
  // =========================================================================

  /** 실행 시간(executionTimeMs)은 항상 0 이상이어야 한다 */
  @Test
  void executeQuery_executionTimeMs_isNonNegative() {
    SqlQueryResponse success =
        dataTableQueryService.executeQuery("SELECT * FROM " + testTableName, 100);
    assertThat(success.executionTimeMs()).isGreaterThanOrEqualTo(0);

    // 문법 오류("FORM" 오타)는 이제 검증기 단계에서 예외로 거부되므로(#385 Task 3), 여기서는 실행 단계
    // 오류(존재하지 않는 테이블)로 error 필드 반환 경로의 executionTimeMs 를 검증한다.
    SqlQueryResponse error =
        dataTableQueryService.executeQuery("SELECT * FROM non_existent_table_xyz", 100);
    assertThat(error.executionTimeMs()).isGreaterThanOrEqualTo(0);
  }

  // =========================================================================
  // #753 — 위치 파라미터($n)·JDBC 자리표시자(?) 처리
  // =========================================================================

  /**
   * $1 이 든 SQL 은 서버가 bind 개수 불일치(08P01, 프로토콜 오류)로 거부해 Hikari 가 커넥션을 폐기하고, 뒤이은 savepoint 롤백이
   * "Connection is closed" 로 원래 오류를 덮어 500 이 됐다(#753). 이제 실행 전에 원인 메시지와 함께 거부하고(400), 커넥션·트랜잭션은 멀쩡해
   * 같은 트랜잭션의 다음 쿼리가 정상이어야 한다.
   */
  @Test
  void executeQuery_positionalParameter_rejectedWithClearMessage_andConnectionSurvives() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "SELECT value FROM " + testTableName + " WHERE value = $1", 10))
        .isInstanceOf(SqlQueryException.class)
        .hasMessageContaining("$1");

    // 같은 트랜잭션(=같은 커넥션)에서 다음 쿼리가 정상이어야 한다 — 수정 전에는 "Connection is closed".
    SqlQueryResponse next =
        dataTableQueryService.executeQuery("SELECT value FROM " + testTableName, 10);
    assertThat(next.error()).isNull();
    assertThat(next.rows()).hasSize(3);
    assertThat(dsl.fetchValue("SELECT 1", Integer.class)).isEqualTo(1);
  }

  /**
   * 리터럴·주석·따옴표 식별자 속의 $1 은(달러 인용은 JSqlParser 가 못 읽어 SqlLexicalMaskTest 에서 본다) 위치 파라미터가 아니다 — 거부하지
   * 않고 그대로 실행한다.
   */
  @Test
  void executeQuery_dollarDigitInsideLiteralOrComment_isNotRejected() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "SELECT '$1' AS a, E'$2' AS \"$b\" /* $3 */ -- $4\n", 10);
    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(1);
    assertThat(response.rows().get(0)).containsEntry("a", "$1").containsEntry("$b", "$2");
  }

  /**
   * jsonb 키 존재 연산자 ?, ?|, ?& 는 유효한 PostgreSQL 이다. 예전에는 PreparedStatement 가 ? 를 바인드 자리로 해석해 "No
   * value specified for parameter 1" 로 실패했다(#753). 이제 원문 그대로 정적 Statement 로 실행한다.
   */
  @Test
  void executeQuery_jsonbQuestionOperators_work() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "SELECT '{\"a\":1}'::jsonb ? 'a' AS has, "
                + "'{\"a\":1}'::jsonb ?| array['a','z'] AS any_, "
                + "'{\"a\":1}'::jsonb ?& array['a','z'] AS all_",
            10);
    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(1);
    assertThat(response.rows().get(0))
        .containsEntry("has", true)
        .containsEntry("any_", true)
        .containsEntry("all_", false);
  }

  /**
   * ? 연산자를 실행 가능하게 만들면서 SQL 가드(#385)의 사각이 생기지 않는지 — ? 피연산자 서브쿼리로 public 스키마를 읽으려는 시도는 여전히 실행 전에
   * 거부돼야 한다.
   */
  @Test
  void executeQuery_jsonbQuestionOperator_withPublicSubquery_isStillRejected() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "SELECT '{}'::jsonb ? (SELECT username FROM public.\"user\" LIMIT 1) AS x", 10))
        .isInstanceOfAny(
            com.smartfirehub.pipeline.exception.UnsafeSqlException.class, SqlQueryException.class);
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "SELECT '{}'::jsonb ?| array(SELECT name FROM public.role) AS x", 10))
        .isInstanceOfAny(
            com.smartfirehub.pipeline.exception.UnsafeSqlException.class, SqlQueryException.class);
  }

  /** 실행 단계 SQL 오류는 여전히 error 필드에 DB 원인 메시지로 돌아온다(정적 Statement 전환 후에도). */
  @Test
  void executeQuery_executionError_keepsDatabaseMessage() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT * FROM non_existent_table_xyz", 10);
    assertThat(response.error()).contains("non_existent_table_xyz").contains("does not exist");
    assertThat(dsl.fetchValue("SELECT 1", Integer.class)).isEqualTo(1);
  }

  // =========================================================================
  // #754 — DML … RETURNING
  // =========================================================================

  /** 테이블의 현재 value 목록(정렬) — search_path 와 무관하게 data 스키마로 직접 읽는다. */
  private List<Integer> currentValues() {
    return dataDsl
        .fetch("SELECT value FROM data." + testTableName + " ORDER BY value")
        .getValues(0, Integer.class);
  }

  /**
   * INSERT … RETURNING 은 결과 집합을 돌려주므로 executeUpdate 로 실행하면 pgjdbc 가 "A result was returned when
   * none was expected" 로 실패하고 롤백됐다(#754). 이제 성공하고 영향 행 수가 실제 삽입 행 수와 같아야 한다.
   */
  @Test
  void executeQuery_insertReturning_succeedsWithActualAffectedRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "INSERT INTO "
                + testTableName
                + " (name, value) VALUES ('R4', 40), ('R5', 50) RETURNING value",
            100);
    assertThat(response.error()).isNull();
    assertThat(response.queryType()).isEqualTo("INSERT");
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(currentValues()).containsExactly(10, 20, 30, 40, 50);
  }

  /** UPDATE … RETURNING — 갱신된 행 수가 그대로 보고되고 실제로 갱신돼야 한다(#754). */
  @Test
  void executeQuery_updateReturning_succeedsWithActualAffectedRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "UPDATE " + testTableName + " SET value = value + 1 WHERE value >= 20 RETURNING value",
            100);
    assertThat(response.error()).isNull();
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(currentValues()).containsExactly(10, 21, 31);
  }

  /**
   * DELETE … RETURNING — 삭제된 행 수가 보고돼야 한다. maxRows(1) 보다 많은 행을 돌려줘도 영향 행 수는 잘리지 않는다 (행 제한은 SELECT
   * 결과 표시용이지 DML 영향 행 수와 무관하다).
   */
  @Test
  void executeQuery_deleteReturning_countsAllRowsRegardlessOfMaxRows() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("DELETE FROM " + testTableName + " RETURNING *", 1);
    assertThat(response.error()).isNull();
    assertThat(response.queryType()).isEqualTo("DELETE");
    assertThat(response.affectedRows()).isEqualTo(3);
    assertThat(currentValues()).isEmpty();
  }

  /** 데이터 수정 CTE 를 앞에 둔 WITH … INSERT … RETURNING 도 성공하고 삽입 행 수가 보고돼야 한다. */
  @Test
  void executeQuery_withCteInsertReturning_succeeds() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "WITH src AS (SELECT 70 AS v UNION ALL SELECT 80) INSERT INTO "
                + testTableName
                + " (name, value) SELECT 'cte', v FROM src RETURNING value",
            100);
    assertThat(response.error()).isNull();
    assertThat(response.queryType()).isEqualTo("INSERT");
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(currentValues()).containsExactly(10, 20, 30, 70, 80);
  }

  /**
   * 본문이 SELECT 인 데이터 수정 CTE({@code WITH d AS (DELETE … RETURNING …) SELECT …})는 현재 SQL
   * 가드(JSqlParser)가 파싱하지 못해 실행 전에 거부된다(#385 — 파싱 실패 시 폴백 없음). execute() 가 다중 결과를 소비하게 바뀌어도 이 경계는
   * 그대로이며 아무것도 삭제되지 않는다(#754 에서 확인·고정).
   */
  @Test
  void executeQuery_dataModifyingCteWithSelectBody_isRejectedBeforeExecution() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "WITH d AS (DELETE FROM "
                        + testTableName
                        + " WHERE value >= 20 RETURNING value) SELECT value FROM d",
                    100))
        .isInstanceOfAny(
            com.smartfirehub.pipeline.exception.UnsafeSqlException.class, SqlQueryException.class);
    assertThat(currentValues()).containsExactly(10, 20, 30);
  }

  /** RETURNING 이 없는 일반 DML 의 영향 행 수는 예전과 같다(execute() 루프 전환 후에도). */
  @Test
  void executeQuery_plainDml_affectedRowsUnchanged() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "UPDATE " + testTableName + " SET value = 0 WHERE value <= 20", 100);
    assertThat(response.error()).isNull();
    assertThat(response.affectedRows()).isEqualTo(2);
    assertThat(currentValues()).containsExactly(0, 0, 30);
  }

  /**
   * 다중 결과를 다루는 execute() 로 바꿔도 다중 문장은 실행 전 검증에서 거부돼야 한다 — 첫 문장도 실행되지 않는다 (#754 보안 경계: 검증 문자열 = 실행
   * 문자열, 단일 문장만).
   */
  @Test
  void executeQuery_multiStatementWithReturning_isRejectedBeforeExecution() {
    assertThatThrownBy(
            () ->
                dataTableQueryService.executeQuery(
                    "DELETE FROM "
                        + testTableName
                        + " WHERE value = 10 RETURNING value; DELETE FROM "
                        + testTableName
                        + " RETURNING value",
                    100))
        .isInstanceOf(SqlQueryException.class);
    assertThat(currentValues()).containsExactly(10, 20, 30);
  }

  /** RETURNING DML 의 실행 오류도 error 필드로 돌아오고 savepoint 로 되돌려져 트랜잭션이 계속된다. */
  @Test
  void executeQuery_returningDmlError_rollsBackAndKeepsTransaction() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "INSERT INTO " + testTableName + " (name, value) VALUES ('bad', 'x') RETURNING value",
            100);
    assertThat(response.error()).isNotNull();
    assertThat(currentValues()).containsExactly(10, 20, 30);
    assertThat(dsl.fetchValue("SELECT 1", Integer.class)).isEqualTo(1);
  }

  // =========================================================================
  // SQL 탭 응답 JSON 정밀도 (WD-104)
  // =========================================================================

  /**
   * 정상: 실제 사용자 SELECT 결과를 앱 ObjectMapper 로 쓰면 JS double 로 깎이는 값만 문자열이다. 집계·캐스팅 결과 타입은 jOOQ 가
   * 고르므로(sum(bigint)=BigDecimal, count=Long, numeric(30,0)=BigInteger, 배열=Object[]) 실제 DB 로 그 전제까지
   * 잇는다 — 컨트롤러 슬라이스 테스트는 목 값만 쓴다.
   */
  @Test
  void executeQuery_responseJson_keepsPrecisionOfUnsafeNumbers() throws Exception {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery(
            "SELECT 123456789012.123456::numeric(18,6) AS dec_val,"
                + " 1.500000::numeric(18,6) AS trailing_val,"
                + " 9007199254740993::bigint AS unsafe_big,"
                + " 5::bigint AS small_big,"
                + " 42 AS int4,"
                + " 0.1::float8 AS dbl,"
                + " NULL::numeric AS nul,"
                + " (SELECT count(*) FROM "
                + testTableName
                + ") AS cnt,"
                + " (SELECT sum(x) FROM (VALUES (9007199254740993::bigint), (1::bigint)) v(x))"
                + " AS sum_big,"
                + " (SELECT avg(value) FROM "
                + testTableName
                + ") AS avg_value,"
                + " 12345678901234567890123::numeric(30,0) AS cast30,"
                + " 12::numeric(30,0) AS cast30_small,"
                + " ARRAY[123456789012.123456, 1.5] AS dec_arr",
            10);
    assertThat(response.error()).isNull();

    JsonNode row = objectMapper.readTree(objectMapper.writeValueAsString(response)).at("/rows/0");

    assertThat(row.get("dec_val").isTextual()).isTrue();
    assertThat(row.get("dec_val").asText()).isEqualTo("123456789012.123456");
    assertThat(row.get("trailing_val").isTextual()).isTrue();
    assertThat(row.get("trailing_val").asText()).isEqualTo("1.5");
    assertThat(row.get("unsafe_big").isTextual()).isTrue();
    assertThat(row.get("unsafe_big").asText()).isEqualTo("9007199254740993");
    assertThat(row.get("small_big").isNumber()).isTrue();
    assertThat(row.get("small_big").asLong()).isEqualTo(5L);
    assertThat(row.get("int4").isNumber()).isTrue();
    assertThat(row.get("int4").asInt()).isEqualTo(42);
    assertThat(row.get("dbl").isNumber()).isTrue();
    assertThat(row.get("dbl").asDouble()).isEqualTo(0.1d);
    assertThat(row.get("nul").isNull()).isTrue();
    // count(*) 는 bigint(Long) — 작은 값이라 숫자 그대로
    assertThat(row.get("cnt").isNumber()).isTrue();
    assertThat(row.get("cnt").asLong()).isEqualTo(3L);
    // sum(bigint) 는 numeric(BigDecimal) — 2^53 을 넘는 합이 깎이지 않아야 한다
    assertThat(row.get("sum_big").isTextual()).isTrue();
    assertThat(row.get("sum_big").asText()).isEqualTo("9007199254740994");
    // avg 는 numeric — 끝자리 0 이 지워진 문자열(10·20·30 의 평균 20.0000…)
    assertThat(row.get("avg_value").isTextual()).isTrue();
    assertThat(row.get("avg_value").asText()).isEqualTo("20");
    // numeric(30,0) 은 BigInteger — 안전 범위 밖만 문자열
    assertThat(row.get("cast30").isTextual()).isTrue();
    assertThat(row.get("cast30").asText()).isEqualTo("12345678901234567890123");
    assertThat(row.get("cast30_small").isNumber()).isTrue();
    assertThat(row.get("cast30_small").asLong()).isEqualTo(12L);
    // 배열 원소도 같은 규칙
    JsonNode arr = row.get("dec_arr");
    assertThat(arr.isArray()).isTrue();
    assertThat(arr.get(0).isTextual()).isTrue();
    assertThat(arr.get(0).asText()).isEqualTo("123456789012.123456");
    assertThat(arr.get(1).isTextual()).isTrue();
    assertThat(arr.get(1).asText()).isEqualTo("1.5");
  }

  // =========================================================================
  // Tibero 테넌트(WD-76) — 데이터셋 화면 SQL 은 db-executor 읽기 전용 조회로 실행한다
  // =========================================================================

  /** Tibero 테넌트로 꾸민 데이터셋 조회 서비스와 협력자 목(스프링 컨텍스트를 늘리지 않게 직접 만든다). */
  private record TiberoSetup(
      DataTableQueryService service, DSLContext pg, DbExecutorClient dbExecutorClient) {}

  private static TiberoSetup tiberoSetup() {
    PipelineDataSchema schema = mock(PipelineDataSchema.class);
    when(schema.isTibero()).thenReturn(true);
    when(schema.validator()).thenReturn(SqlValidator.forTiberoSchema("GENIA_T5"));
    DbExecutorClient db = mock(DbExecutorClient.class);
    DSLContext pg = mock(DSLContext.class);
    return new TiberoSetup(
        new DataTableQueryService(
            pg, new TiberoQueryService(schema, db), mock(MysqlQueryService.class)),
        pg,
        db);
  }

  /**
   * Tibero 조회 결과에서도 시스템 컬럼(id·import_id·created_at·_updated_at)은 PG 경로와 같이 빠진다. PG 세션 문장은 하나도 없다.
   */
  @Test
  void tibero_select_filtersSystemColumns_andRunsNoPgSessionStatement() {
    TiberoSetup t = tiberoSetup();
    String sql = "SELECT * FROM genia_t5.orders";
    Map<String, Object> row1 = new java.util.LinkedHashMap<>();
    row1.put("id", 1);
    row1.put("region", "서울");
    row1.put("amount", 10);
    row1.put("import_id", 7);
    row1.put("created_at", "2026-10-23 00:00:00");
    row1.put("_updated_at", "2026-10-23 00:00:00");
    when(t.dbExecutorClient().executeQuery(sql, 100))
        .thenReturn(
            new DbExecutorClient.QueryResult(
                true,
                List.of("id", "region", "amount", "import_id", "created_at", "_updated_at"),
                List.of(row1),
                1,
                false,
                null,
                null));

    SqlQueryResponse r = t.service().executeQuery(NormalizedSql.of(sql), 100);

    assertThat(r.error()).isNull();
    assertThat(r.queryType()).isEqualTo("SELECT");
    assertThat(r.columns()).containsExactly("region", "amount");
    assertThat(r.rows()).hasSize(1);
    assertThat(r.rows().get(0)).containsOnlyKeys("region", "amount");
    assertThat(r.rows().get(0)).containsEntry("region", "서울").containsEntry("amount", 10);
    // SET LOCAL search_path·statement_timeout·SAVEPOINT 같은 PG 세션 문장을 실행하지 않는다.
    verifyNoInteractions(t.pg());
  }

  /** Tibero 실행기가 잘렸다고 알리면 시스템 컬럼을 뺀 뒤에도 응답에 전달한다(WD-2039). */
  @Test
  void tibero_select_truncatedOutcome_isPassedThrough() {
    TiberoSetup t = tiberoSetup();
    String sql = "SELECT * FROM genia_t5.orders";
    Map<String, Object> row = new java.util.LinkedHashMap<>();
    row.put("id", 1);
    row.put("region", "서울");
    when(t.dbExecutorClient().executeQuery(sql, 1))
        .thenReturn(
            new DbExecutorClient.QueryResult(
                true, List.of("id", "region"), List.of(row), 1, true, null, null));

    SqlQueryResponse r = t.service().executeQuery(NormalizedSql.of(sql), 1);

    assertThat(r.columns()).containsExactly("region");
    assertThat(r.truncated()).isTrue();
  }

  /** 데이터 변경 SQL 은 실행기를 부르지 않고 데이터셋 화면 전용 문구로 거부한다(파이프라인으로 안내). */
  @Test
  void tibero_dml_isRejectedWithDatasetScreenMessage() {
    TiberoSetup t = tiberoSetup();
    for (String sql :
        List.of(
            "DELETE FROM genia_t5.orders",
            "UPDATE genia_t5.orders SET region = 'x'",
            "INSERT INTO genia_t5.orders (region) VALUES ('x')")) {
      assertThatThrownBy(() -> t.service().executeQuery(NormalizedSql.of(sql), 100))
          .as(sql)
          .isInstanceOf(SqlQueryException.class)
          .hasMessage("Tibero 저장소에서는 이 화면에서 데이터를 바꾸는 SQL 을 실행할 수 없습니다. 파이프라인을 이용해 주세요.");
    }
    verifyNoInteractions(t.pg(), t.dbExecutorClient());
  }

  /** 실행 실패(검증 거부·Tibero 오류)는 PG 경로와 같이 200 + error 로 돌려준다. */
  @Test
  void tibero_failure_isReturnedAsErrorField() {
    TiberoSetup t = tiberoSetup();
    String sql = "SELECT * FROM genia_t5.orders";
    when(t.dbExecutorClient().executeQuery(sql, 100))
        .thenThrow(new ScriptExecutionException(DbExecutorClient.CONNECT_FAILURE_MESSAGE));

    SqlQueryResponse r = t.service().executeQuery(NormalizedSql.of(sql), 100);

    assertThat(r.error()).isEqualTo(DbExecutorClient.CONNECT_FAILURE_MESSAGE);
    assertThat(r.rows()).isEmpty();
    verifyNoInteractions(t.pg());
  }

  /** MySQL 시험 조립 — PG 쿼리 실행기·Tibero 서비스는 부르면 실패하는 대역이고, MySQL 서비스만 대역으로 응답한다. */
  private record MysqlSetup(
      DataTableQueryService service,
      DSLContext pg,
      DbExecutorClient dbExecutorClient,
      MysqlQueryService mysql) {}

  private static MysqlSetup mysqlSetup() {
    PipelineDataSchema schema = mock(PipelineDataSchema.class);
    DbExecutorClient db = mock(DbExecutorClient.class);
    DSLContext pg = mock(DSLContext.class);
    MysqlQueryService mysql = mock(MysqlQueryService.class);
    when(mysql.isMysql()).thenReturn(true);
    return new MysqlSetup(
        new DataTableQueryService(pg, new TiberoQueryService(schema, db), mysql), pg, db, mysql);
  }

  /**
   * MySQL 테넌트(WD-1513): SELECT 는 MySQL 서비스로만 실행하고 PG 세션 문장(SET LOCAL search_path 등)·Tibero 실행기는 하나도
   * 부르지 않는다. 결과에서는 PG·Tibero 경로와 같이 시스템 컬럼이 빠진다.
   */
  @Test
  void mysql_select_runsOnMysqlService_filtersSystemColumns_andRunsNoPgStatement() {
    MysqlSetup m = mysqlSetup();
    String sql = "SELECT * FROM GENIA_T5.orders";
    Map<String, Object> row1 = new java.util.LinkedHashMap<>();
    row1.put("id", 1);
    row1.put("region", "서울");
    row1.put("import_id", 7);
    row1.put("created_at", "2026-10-23 00:00:00");
    row1.put("_updated_at", "2026-10-23 00:00:00");
    when(m.mysql().run(sql, 100))
        .thenReturn(
            new ExternalQueryOutcome(
                List.of("id", "region", "import_id", "created_at", "_updated_at"),
                List.of(row1),
                false,
                3L,
                null));

    SqlQueryResponse r = m.service().executeQuery(NormalizedSql.of(sql), 100);

    assertThat(r.error()).isNull();
    assertThat(r.queryType()).isEqualTo("SELECT");
    assertThat(r.columns()).containsExactly("region");
    assertThat(r.rows()).hasSize(1);
    assertThat(r.rows().get(0)).containsOnlyKeys("region").containsEntry("region", "서울");
    assertThat(r.affectedRows()).isEqualTo(1);
    verifyNoInteractions(m.pg(), m.dbExecutorClient());
  }

  /** MySQL 실행기가 잘렸다고 알리면 시스템 컬럼을 뺀 뒤에도 응답에 전달한다(WD-2039). */
  @Test
  void mysql_select_truncatedOutcome_isPassedThrough() {
    MysqlSetup m = mysqlSetup();
    String sql = "SELECT * FROM GENIA_T5.orders";
    Map<String, Object> row = new java.util.LinkedHashMap<>();
    row.put("id", 1);
    row.put("region", "서울");
    when(m.mysql().run(sql, 1))
        .thenReturn(
            new ExternalQueryOutcome(List.of("id", "region"), List.of(row), true, 3L, null));

    SqlQueryResponse r = m.service().executeQuery(NormalizedSql.of(sql), 1);

    assertThat(r.columns()).containsExactly("region");
    assertThat(r.truncated()).isTrue();
  }

  /** MySQL 실행 실패(검증 거부·연결 실패 등)는 PG·Tibero 경로와 같이 200 + error 로 돌려준다. */
  @Test
  void mysql_failure_isReturnedAsErrorField() {
    MysqlSetup m = mysqlSetup();
    String sql = "SELECT * FROM GENIA_T5.orders";
    when(m.mysql().run(sql, 100))
        .thenReturn(
            new ExternalQueryOutcome(List.of(), List.of(), false, 0L, "MySQL 저장소에 연결하지 못했습니다."));

    SqlQueryResponse r = m.service().executeQuery(NormalizedSql.of(sql), 100);

    assertThat(r.error()).isEqualTo("MySQL 저장소에 연결하지 못했습니다.");
    assertThat(r.rows()).isEmpty();
    verifyNoInteractions(m.pg(), m.dbExecutorClient());
  }

  /** 데이터 변경 SQL 은 MySQL 서비스를 부르지 않고 데이터셋 화면 전용 문구로 거부한다(행 편집·가져오기로 안내). */
  @Test
  void mysql_dml_isRejectedWithDatasetScreenMessage() {
    MysqlSetup m = mysqlSetup();
    for (String sql :
        List.of(
            "DELETE FROM GENIA_T5.orders",
            "UPDATE GENIA_T5.orders SET region = 'x'",
            "INSERT INTO GENIA_T5.orders (region) VALUES ('x')")) {
      assertThatThrownBy(() -> m.service().executeQuery(NormalizedSql.of(sql), 100))
          .as(sql)
          .isInstanceOf(SqlQueryException.class)
          .hasMessage("MySQL 저장소에서는 SQL 로 데이터를 바꿀 수 없습니다. 행 편집이나 가져오기를 써 주세요.");
    }
    verify(m.mysql(), never()).run(anyString(), anyInt());
    verifyNoInteractions(m.pg(), m.dbExecutorClient());
  }

  // =========================================================================
  // DB 실행 오류 문구 (WD-421)
  // =========================================================================

  /**
   * 없는 컬럼(42703): jOOQ 메아리 {@code SQL [...]} 와 내부에서 덧붙인 행 제한({@code LIMIT})이 문구에 남지 않고, 분석
   * 편집기와 같은 ERROR/SQLState/Position 포맷 위에 한국어 안내가 붙는다(WD-421).
   */
  @Test
  void executeQuery_undefinedColumn_reportsUserSqlTermsWithKoreanGuide() {
    String sql = "SELECT nope FROM " + testTableName;
    SqlQueryResponse response = dataTableQueryService.executeQuery(sql, 1000);

    String error = response.error();
    assertThat(error).isNotNull();
    assertThat(error).doesNotContain("SQL [").doesNotContain("LIMIT");
    assertThat(error.split("\n")[0]).isEqualTo(AdhocSqlErrorMessages.UNDEFINED_COLUMN_GUIDE);
    assertThat(error)
        .contains("ERROR: column \"nope\" does not exist")
        .contains("SQLState: 42703")
        // Position 은 사용자 SQL 기준 — "SELECT " 다음 8번째 글자
        .contains("Position: 8");
  }

  /** 0 나눗셈(22012): 위치가 없는 오류도 같은 포맷이고 한국어 안내가 첫 줄이다(WD-421). */
  @Test
  void executeQuery_divisionByZero_reportsKoreanGuideAndSqlState() {
    SqlQueryResponse response = dataTableQueryService.executeQuery("SELECT 1/0", 1000);

    String error = response.error();
    assertThat(error).doesNotContain("SQL [").doesNotContain("LIMIT");
    assertThat(error.split("\n")[0]).isEqualTo(AdhocSqlErrorMessages.DIVISION_BY_ZERO_GUIDE);
    assertThat(error).contains("ERROR: division by zero").contains("SQLState: 22012");
  }

  /** 형 변환 실패(22P02): 한국어 안내가 붙는다(WD-421). */
  @Test
  void executeQuery_invalidCast_reportsKoreanGuide() {
    SqlQueryResponse response =
        dataTableQueryService.executeQuery("SELECT 'abc'::int FROM " + testTableName, 1000);

    String error = response.error();
    assertThat(error).doesNotContain("SQL [").doesNotContain("LIMIT");
    assertThat(error).startsWith("값을 지정한 타입으로 바꿀 수 없습니다.").contains("SQLState: 22P02");
  }

  /** 안내가 없는 오류 코드도 jOOQ 메아리 없이 ERROR/SQLState 포맷이다 — 여러 줄 SQL·대괄호 포함(WD-421). */
  @Test
  void executeQuery_multiLineSqlWithBrackets_noEchoAndNoGuide() {
    String sql = "SELECT (ARRAY[1,2])[1] AS a,\n  nope2\nFROM " + testTableName;
    SqlQueryResponse response = dataTableQueryService.executeQuery(sql, 1000);

    String error = response.error();
    assertThat(error).doesNotContain("SQL [").doesNotContain("LIMIT");
    assertThat(error).contains("SQLState: 42703");

    // 안내 대상이 아닌 코드(22003 numeric out of range)는 안내 줄 없이 ERROR 로 시작한다
    SqlQueryResponse overflow =
        dataTableQueryService.executeQuery("SELECT 2147483647::int + 1", 1000);
    assertThat(overflow.error()).startsWith("ERROR: ").contains("SQLState: 22003");
  }
}
