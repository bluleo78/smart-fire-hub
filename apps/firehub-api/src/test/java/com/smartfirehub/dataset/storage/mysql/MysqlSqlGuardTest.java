package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * MySQL 어휘 분석기·가드 단위 시험(WD-1513). 공유 벡터(mysql-sql-lexical-vectors.json) 전부를 가드로 돌리고, 렉서 공개 정적 함수의
 * 경계 규칙을 고정한다. 실제 MySQL 해석과의 일치는 {@code MysqlSqlLexerVectorsIntegrationTest} 가 컨테이너에서 본다.
 */
class MysqlSqlGuardTest {

  static final String DB = "GENIA_T5";

  /** 공유 벡터 픽스처의 항목 목록. {@code {db}}·{@code {dbLower}} 자리표시는 호출부가 바꾼다. */
  static List<JsonNode> vectors() {
    try (InputStream in =
        MysqlSqlGuardTest.class.getResourceAsStream("/fixtures/mysql-sql-lexical-vectors.json")) {
      JsonNode root = JsonMapper.builderWithJackson2Defaults().build().readTree(in);
      List<JsonNode> out = new ArrayList<>();
      root.get("vectors").forEach(out::add);
      return out;
    } catch (IOException e) {
      throw new IllegalStateException("MySQL 어휘 벡터 픽스처를 읽지 못했다", e);
    }
  }

  /** 벡터 SQL 의 자리표시를 테넌트 database 로 바꾼다. */
  static String sql(JsonNode v, String db) {
    return v.get("sql")
        .asText()
        .replace("{dbLower}", db.toLowerCase(java.util.Locale.ROOT))
        .replace("{db}", db);
  }

  @Test
  void vectors_guardLayerRejectsOnlyGuardVectors() {
    List<JsonNode> all = vectors();
    assertThat(all).hasSizeGreaterThanOrEqualTo(40);
    for (JsonNode v : all) {
      String sql = sql(v, DB);
      String note = v.get("note").asText() + " / " + sql;
      boolean guardReject =
          v.get("expect").asText().equals("reject") && v.get("layer").asText().equals("guard");
      if (guardReject) {
        assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement(sql))
            .as(note)
            .isInstanceOf(MysqlSqlGuard.Rejected.class);
      } else {
        assertThatCode(() -> MysqlSqlGuard.requireAllowedStatement(sql))
            .as(note)
            .doesNotThrowAnyException();
      }
    }
  }

  /**
   * 작은따옴표 문자열 안의 백슬래시는 전부 거부한다(WD-1513). MySQL 은 이스케이프로, 정규화가 쓰는 PG 어휘기는 리터럴 글자로 읽어 경계가
   * 갈리기 때문이다. 따옴표는 '' 로 쓰면 통과한다.
   */
  @Test
  void backslashInsideSingleQuotedString_isRejectedWithGuidance() {
    for (String sql :
        new String[] {
          "SELECT 'O\\'Brien'",
          "SELECT 'it\\'s -- x'",
          "SELECT 'a\\\\' AS x",
          "SELECT 'a\\n'"
        }) {
      assertThatThrownBy(() -> MysqlSqlGuard.requireLexicallyUnambiguous(sql))
          .as(sql)
          .isInstanceOf(MysqlSqlGuard.Rejected.class)
          .hasMessage(MysqlSqlGuard.BACKSLASH_IN_STRING_MESSAGE);
    }
    assertThat(MysqlSqlGuard.BACKSLASH_IN_STRING_MESSAGE)
        .isEqualTo("MySQL SQL 문자열 안에서는 백슬래시(\\)를 쓸 수 없습니다. 작은따옴표는 '' 로 두 번 쓰세요.");
    assertThatCode(() -> MysqlSqlGuard.requireLexicallyUnambiguous("SELECT 'O''Brien'"))
        .doesNotThrowAnyException();
    assertThatCode(() -> MysqlSqlGuard.requireLexicallyUnambiguous("SELECT 'it''s -- x'"))
        .doesNotThrowAnyException();
  }

  @Test
  void lexer_semicolonsAndFirstKeyword() {
    assertThat(MysqlSqlLexer.countTopLevelSemicolons("SELECT ';', `a;b` /* ; */ -- ;\n")).isZero();
    assertThat(MysqlSqlLexer.countTopLevelSemicolons("SELECT 'a\\';' ; SELECT 2")).isEqualTo(1);
    assertThat(MysqlSqlLexer.stripTrailingSemicolon("SELECT 1 ;  ")).isEqualTo("SELECT 1");
    assertThat(MysqlSqlLexer.stripTrailingSemicolon("SELECT ';'")).isEqualTo("SELECT ';'");
    assertThat(MysqlSqlLexer.firstKeyword("/* c */ -- x\n ( select 1)")).isEqualTo("SELECT");
    assertThat(MysqlSqlLexer.firstKeyword("# c\nwith x")).isEqualTo("WITH");
    assertThat(MysqlSqlLexer.firstKeyword("'x'")).isEmpty();
  }

  @Test
  void lexer_maskBlanksStringsAndCommentsButKeepsBackticks() {
    String sql = "SELECT 'a\\'b', \"c\" , `d;e` /* x */ -- y\nFROM t";
    String masked = MysqlSqlLexer.maskLiteralsAndComments(sql);
    assertThat(masked).hasSameSizeAs(sql);
    assertThat(masked).doesNotContain("a\\'b").doesNotContain("\"c\"").doesNotContain("x */");
    assertThat(masked).doesNotContain("-- y").contains("`d;e`").contains("FROM t");
  }

  @Test
  void lexer_dashDashNeedsWhitespaceToBeComment() {
    // MySQL: 1--1 은 1 - (-1), -- 뒤 공백이면 주석
    assertThat(MysqlSqlLexer.maskLiteralsAndComments("1--1")).isEqualTo("1--1");
    assertThat(MysqlSqlLexer.maskLiteralsAndComments("1-- 1")).isEqualTo("1    ");
  }

  @Test
  void lexer_unterminatedThrows() {
    for (String sql :
        new String[] {"SELECT 'abc", "SELECT \"a", "SELECT `a", "SELECT /* a", "SELECT 'a\\'"}) {
      assertThatThrownBy(() -> MysqlSqlLexer.countTopLevelSemicolons(sql))
          .as(sql)
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Test
  void guard_allowsWritesForValidatorToJudge_andCommonColumnNames() {
    // 쓰기 문장 종류는 검증기가 따로 판정한다 — 가드는 첫 키워드로만 막지 않는다.
    assertThatCode(() -> MysqlSqlGuard.requireAllowedStatement("INSERT INTO t (id) VALUES (1)"))
        .doesNotThrowAnyException();
    assertThatCode(() -> MysqlSqlGuard.requireAllowedStatement("DELETE FROM t WHERE id = 1"))
        .doesNotThrowAnyException();
    // 괄호 없는 USER·VERSION·SCHEMA·DATABASE 는 컬럼 이름이다(함수 호출이 아님).
    assertThatCode(
            () ->
                MysqlSqlGuard.requireAllowedStatement(
                    "SELECT `user`, version, `schema`, `database` FROM t WHERE email LIKE '%@x'"))
        .doesNotThrowAnyException();
    // -- 뒤 탭도 주석
    assertThatCode(() -> MysqlSqlGuard.requireAllowedStatement("SELECT 1 --\tc\n"))
        .doesNotThrowAnyException();
  }

  @Test
  void guard_messagesAreKorean() {
    assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement("SELECT SLEEP(1)"))
        .hasMessage("MySQL 에서 허용하지 않는 함수(SLEEP)가 포함되어 있습니다.");
    assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement("SELECT 'a"))
        .hasMessage(MysqlSqlGuard.UNTERMINATED_MESSAGE);
    assertThatThrownBy(
            () -> MysqlSqlGuard.requireAllowedStatement("SELECT * FROM t FOR  /* x */ UPDATE"))
        .hasMessage("MySQL 실행 SQL 에서 FOR UPDATE 구절은 허용되지 않습니다.");
  }

  /** 브리프의 위험 이름 19개는 모두 호출 형태로 거부된다(대소문자·공백 무관). */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "SLEEP",
        "BENCHMARK",
        "GET_LOCK",
        "RELEASE_LOCK",
        "IS_FREE_LOCK",
        "IS_USED_LOCK",
        "LOAD_FILE",
        "SYSTEM_USER",
        "USER",
        "CURRENT_USER",
        "SESSION_USER",
        "DATABASE",
        "SCHEMA",
        "VERSION",
        "CONNECTION_ID",
        "LAST_INSERT_ID",
        "UUID_SHORT",
        "MASTER_POS_WAIT",
        "SOURCE_POS_WAIT"
      })
  void guard_rejectsEveryDangerousNameInCallForm(String name) {
    assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement("SELECT " + name + "(1)"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatThrownBy(
            () ->
                MysqlSqlGuard.requireAllowedStatement(
                    "SELECT `" + name.toLowerCase(java.util.Locale.ROOT) + "` (1)"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatThrownBy(
            () -> MysqlSqlGuard.requireAllowedStatement("SELECT " + name + " /* c */\n(1) FROM t"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
  }

  /** 괄호 없이도 함수로 실행되는 이름은 맨 단어로도 거부된다. */
  @ParameterizedTest
  @ValueSource(strings = {"CURRENT_USER", "SESSION_USER", "SYSTEM_USER", "current_user"})
  void guard_rejectsBareSessionUserWords(String name) {
    assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement("SELECT " + name))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
  }

  /** 공백·주석·줄바꿈을 사이에 둔 문자셋 소개자도 거부한다 — 판정기는 컬럼 + 별칭으로 읽는다. 평범한 _ 컬럼 비교는 통과한다. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "SELECT _binary 'x' FROM t",
        "SELECT _utf8mb4 /* c */ 'x'",
        "SELECT _latin1\n'x'",
        "SELECT _utf8mb4 -- c\n 'x'",
        "SELECT _utf8mb4'x'"
      })
  void guard_rejectsCharsetIntroducerEvenWhenSeparated(String sql) {
    assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement(sql))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
  }

  @Test
  void guard_allowsUnderscoreColumnsCompared() {
    assertThatCode(
            () ->
                MysqlSqlGuard.requireAllowedStatement(
                    "SELECT _flag FROM t WHERE _flag = 'x' AND `_b` IN ('y', 'z')"))
        .doesNotThrowAnyException();
  }

  /**
   * TABLE 문·VALUES ROW 문 거부(WD-1513 리뷰 Critical 1) — 판정기는 {@code (TABLE hidden) x} 를 {@code table}
   * 테이블 + 별칭으로 읽지만 MySQL 은 hidden 을 읽는다. 어휘 검사에서 거부해 판정 전 원문 검사·판정·실행 검증이 모두 막는다.
   */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "TABLE t",
        "table t",
        "SELECT * FROM (TABLE t) x",
        "SELECT * FROM (table t) x",
        "SELECT * FROM (\nTable\n t) x",
        "SELECT * FROM t WHERE id IN (TABLE t2)",
        "WITH x AS (TABLE t) SELECT * FROM x",
        "SELECT * FROM (TABLE t ORDER BY id LIMIT 1) x",
        "SELECT * FROM (VALUES ROW(1)) v",
        "SELECT * FROM (values /* c */ row(1, 2)) v",
        "VALUES ROW(1)",
        "WITH x AS (VALUES ROW(1)) SELECT * FROM x",
        "SELECT * FROM GENIA_T5.table"
      })
  void lexical_rejectsTableAndValuesRowStatements(String sql) {
    assertThatThrownBy(() -> MysqlSqlGuard.requireLexicallyUnambiguous(sql))
        .as(sql)
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement(sql))
        .as(sql)
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
  }

  /** 백틱 이름·문자열·주석 안의 table, 다른 단어의 일부(JSON_TABLE·tables), INSERT .. VALUES (..) 는 그대로 허용한다. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "SELECT * FROM `table`",
        "SELECT * FROM `GENIA_T5`.`table` t",
        "SELECT 'table' AS x, `values` FROM t -- table\n",
        "SELECT /* TABLE t */ 1 FROM t",
        "SELECT j.a FROM t, JSON_TABLE(t.doc, '$[*]' COLUMNS (a INT PATH '$.a')) j",
        "SELECT table_name FROM tables_x",
        "INSERT INTO t (id) VALUES (1), (2)",
        "SELECT row_count, values_x FROM t"
      })
  void lexical_allowsTableWordInsideIdentifiersAndInsertValues(String sql) {
    assertThatCode(() -> MysqlSqlGuard.requireAllowedStatement(sql))
        .as(sql)
        .doesNotThrowAnyException();
  }
}
