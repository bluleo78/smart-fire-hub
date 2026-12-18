package com.smartfirehub.pipeline.service.validator;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.storage.mysql.MysqlSqlGuard;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.validator.SqlValidator.TableName;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * MySQL 테넌트용 검증기({@link SqlValidator#forMysqlSchema})의 스키마·함수·문장 종류·참조 테이블 규칙을 고정한다(WD-1513).
 *
 * <p>허용 database 는 테넌트의 {@code GENIA_T5} 하나다. 백틱만 벗기고 대소문자는 그대로 비교하며, 미한정 이름은 테넌트 database 로 본다. 어휘
 * 모호성 검사는 {@code referencedTables} 처럼 {@code validate} 를 거치지 않는 경로에서도 돈다.
 */
class SqlValidatorMysqlTest {

  private static final String DB = "GENIA_T5";

  private final SqlValidator validator = SqlValidator.forMysqlSchema(DB);

  @Test
  void vectors_allRejectsRejected_allAcceptsAccepted() throws IOException {
    JsonNode root;
    try (InputStream in =
        getClass().getResourceAsStream("/fixtures/mysql-sql-lexical-vectors.json")) {
      root = JsonMapper.builderWithJackson2Defaults().build().readTree(in);
    }
    for (JsonNode v : root.get("vectors")) {
      String sql =
          v.get("sql")
              .asText()
              .replace("{dbLower}", DB.toLowerCase(Locale.ROOT))
              .replace("{db}", DB);
      String note = v.get("note").asText() + " / " + sql;
      if (v.get("expect").asText().equals("accept")) {
        assertThatCode(() -> validator.validate(sql)).as(note).doesNotThrowAnyException();
        assertThat(validator.validate(sql)).as(note).isEqualTo(SqlValidator.StatementKind.QUERY);
      } else {
        assertThatThrownBy(() -> validator.validate(sql))
            .as(note)
            .isInstanceOf(UnsafeSqlException.class);
      }
    }
  }

  @Test
  void schema_backtickAndPlainQualifiedTenantDatabase() {
    validator.validate("SELECT * FROM `GENIA_T5`.`orders`");
    validator.validate("SELECT * FROM GENIA_T5.orders");
    validator.validate("SELECT * FROM `GENIA_T5`.`my.table`");
    validator.validate("SELECT * FROM orders o JOIN `orders2` p ON o.id = p.id");
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "SELECT * FROM genia_t5.orders",
        "SELECT * FROM `genia_t5`.`orders`",
        "SELECT * FROM GENIA_T6.orders",
        "SELECT * FROM `information_schema`.`TABLES`",
        "SELECT * FROM INFORMATION_SCHEMA.TABLES",
        "SELECT * FROM `mysql`.`user`",
        "SELECT * FROM performance_schema.threads",
        "SELECT * FROM sys.sys_config",
        "SELECT * FROM orders WHERE id IN (SELECT id FROM mysql.user)",
        "SELECT * FROM `GENIA_T5`.`fh_search_1`",
        "SELECT * FROM fh_search_1"
      })
  void schema_rejectsOtherDatabasesAndSystemTables(String sql) {
    assertThatThrownBy(() -> validator.validate(sql)).isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void functions_mysqlAllowlist() {
    validator.validate(
        "SELECT DATE_FORMAT(d, '%Y-%m'), STR_TO_DATE(s, '%Y'), TIMESTAMPDIFF(DAY, d, e),"
            + " DATE_ADD(d, INTERVAL 1 DAY), DATE_SUB(d, INTERVAL 1 MONTH) FROM t");
    validator.validate(
        "SELECT CONCAT(a, b), CONCAT_WS(',', a, b), GROUP_CONCAT(a ORDER BY a SEPARATOR ','),"
            + " JSON_EXTRACT(j, '$.a'), JSON_UNQUOTE(JSON_EXTRACT(j, '$.a')) FROM t GROUP BY c");
    validator.validate(
        "SELECT IFNULL(a, 0), COALESCE(a, b), NULLIF(a, b), IF(a > 1, 'x', 'y'),"
            + " CASE WHEN a > 1 THEN 1 ELSE 0 END, CAST(a AS SIGNED), CONVERT(a, CHAR) FROM t");
    validator.validate(
        "SELECT COUNT(*), SUM(n), AVG(n), MIN(n), MAX(n), ROUND(n, 2), ABS(n), FLOOR(n),"
            + " ROW_NUMBER() OVER (ORDER BY n) FROM t");
    validator.validate("SELECT `CONCAT`(a, b) FROM t");
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "SELECT SOME_UNKNOWN_FN(1) FROM t",
        "SELECT other_db.fn(1)",
        "SELECT `GENIA_T5`.fn(1)",
        "SELECT pg_read_file('x')",
        "SELECT nextval('s')",
        "SELECT st_astext(g) FROM t",
        "SELECT UUID()",
        "SELECT VERSION()",
        "SELECT `version`(1)"
      })
  void functions_rejectUnlistedQualifiedAndPgFunctions(String sql) {
    assertThatThrownBy(() -> validator.validate(sql)).isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void kind_queryAndDml() {
    assertThat(validator.validate("SELECT 1")).isEqualTo(SqlValidator.StatementKind.QUERY);
    assertThat(validator.validate("WITH c AS (SELECT 1 AS n) SELECT n FROM c"))
        .isEqualTo(SqlValidator.StatementKind.QUERY);
    assertThat(validator.validate("INSERT INTO t (id) VALUES (1)"))
        .isEqualTo(SqlValidator.StatementKind.DML);
    assertThat(validator.validate("UPDATE `GENIA_T5`.`t` SET a = 1"))
        .isEqualTo(SqlValidator.StatementKind.DML);
    assertThat(validator.validate("DELETE FROM t WHERE id = 1"))
        .isEqualTo(SqlValidator.StatementKind.DML);
  }

  @Test
  void referencedTables_extractsFromBacktickQualifiedAndUnqualifiedNames() {
    SqlValidator.ReferencedTables refs =
        validator.referencedTables(
            "SELECT * FROM `GENIA_T5`.`Orders` o JOIN GENIA_T5.items i ON o.id = i.oid"
                + " JOIN `plain` p ON p.id = o.id WHERE 'a''b' = o.x");
    assertThat(refs.reads())
        .containsExactlyInAnyOrder(
            new TableName("GENIA_T5", "Orders"),
            new TableName("GENIA_T5", "items"),
            new TableName(null, "plain"));
    assertThat(refs.writes()).isEmpty();

    SqlValidator.ReferencedTables dml =
        validator.referencedTables("INSERT INTO `GENIA_T5`.`out` SELECT * FROM src");
    assertThat(dml.writes()).containsExactly(new TableName("GENIA_T5", "out"));
    assertThat(dml.reads()).containsExactly(new TableName(null, "src"));
  }

  @Test
  void referencedTables_cteNamesMatchExactCaseOnly() {
    // 대소문자가 다른 이름은 CTE 가 아니라 실제 테이블로 본다(접지 않는 쪽이 fail-closed).
    SqlValidator.ReferencedTables refs =
        validator.referencedTables("WITH t AS (SELECT 1 AS n) SELECT * FROM t, T");
    assertThat(refs.reads()).containsExactly(new TableName(null, "T"));
  }

  /**
   * 어휘 모호성 검사는 validate 를 거치지 않는 referencedTables(보안 등급 판정) 에서도 돈다 — 그렇지 않으면 MySQL 이 실행하는 숨은 참조를
   * 판정이 못 본다.
   */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "SELECT 1 /*! , (SELECT x FROM hidden) */",
        "SELECT 1 /*+ x */ FROM t",
        "SELECT 1 # , (SELECT x FROM hidden)\n",
        "SELECT 1 --x\n",
        "SELECT \"a\" FROM t",
        "SELECT 'abc",
        "SELECT 4 //* c */ 2, (SELECT x FROM hidden)",
        "SELECT `a``b` FROM t",
        "SELECT 'a\\'', (SELECT x FROM hidden), 'b\\''",
        "SELECT 1 -- c\r, (SELECT x FROM hidden)\n",
        "SELECT $$ , (SELECT x FROM hidden) , $$",
        "SELECT E'x' FROM t"
      })
  void referencedTables_runsMysqlLexicalCheck(String sql) {
    assertThatThrownBy(() -> validator.referencedTables(sql))
        .isInstanceOf(UnsafeSqlException.class);
    assertThatThrownBy(() -> validator.unqualifiedTableNames(sql))
        .isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void backslashInString_isRejectedBeforeJudging() {
    // 문자열 안의 백슬래시는 MySQL(이스케이프)과 PG 정규화(리터럴)의 경계가 갈리므로 판정 전에 거부한다(WD-1513).
    for (String sql :
        new String[] {
          "SELECT 'x\\', ' , (SELECT 1 FROM hidden) , ''",
          "SELECT 'a\\\\' , (SELECT 1 FROM hidden2) , 'z'"
        }) {
      assertThatThrownBy(() -> validator.referencedTables(sql))
          .as(sql)
          .isInstanceOf(UnsafeSqlException.class)
          .hasMessage(MysqlSqlGuard.BACKSLASH_IN_STRING_MESSAGE);
    }
    // 따옴표 두 개 이스케이프는 통과하고 뒤의 실제 참조를 본다.
    SqlValidator.ReferencedTables refs =
        validator.referencedTables("SELECT 'O''Brien' , (SELECT 1 FROM hidden) , 'z'");
    assertThat(refs.reads()).containsExactly(new TableName(null, "hidden"));
  }

  @Test
  void guardViolationsSurfaceAsUnsafeSqlException() {
    assertThatThrownBy(() -> validator.validate("SELECT SLEEP(1)"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessage("MySQL 에서 허용하지 않는 함수(SLEEP)가 포함되어 있습니다.");
    assertThatThrownBy(() -> validator.validate("SELECT * FROM t FOR UPDATE"))
        .isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void requireQualifiedTables_isTiberoOnly() {
    assertThatThrownBy(() -> validator.requireQualifiedTables("SELECT 1"))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void pgAndTiberoValidatorsUnchanged() {
    // PG·Tibero 는 백틱을 그대로 거부·해석한다(MySQL 모드가 새지 않음).
    assertThatThrownBy(
            () -> SqlValidator.forTiberoSchema(DB).validate("SELECT * FROM `GENIA_T5`.t"))
        .isInstanceOf(UnsafeSqlException.class);
    assertThatThrownBy(
            () -> new SqlValidator("data", false).validate("SELECT IFNULL(a, 0) FROM data.t"))
        .isInstanceOf(UnsafeSqlException.class);
    assertThatCode(
            () -> new SqlValidator("data", false).validate("SELECT a FROM data.t WHERE a = 'x'"))
        .doesNotThrowAnyException();
  }

  @Test
  void pseudoConstant_mysqlMessageGuidesBackticks() {
    // MySQL 은 큰따옴표 식별자를 거부하므로 안내가 백틱이어야 한다 — 큰따옴표를 안내하면 두 번째 거부로 이어진다.
    assertThatThrownBy(() -> validator.validate("SELECT user FROM t"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("백틱")
        .hasMessageContaining("`user`")
        .hasMessageNotContaining("큰따옴표");
    // 안내한 형태는 실제로 통과한다.
    validator.validate("SELECT `user` FROM t");
  }

  @Test
  void pseudoConstant_pgMessageStillGuidesDoubleQuotes() {
    // PG 모드 문구는 그대로다(MySQL 분기가 새지 않음).
    assertThatThrownBy(() -> new SqlValidator("data", false).validate("SELECT user FROM data.t"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("큰따옴표로 인용하세요(예: \"user\")");
  }
}
