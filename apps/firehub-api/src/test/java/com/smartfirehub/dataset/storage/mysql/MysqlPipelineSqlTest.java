package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.storage.mysql.MysqlPipelineSql.MergeKeyRule;
import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import java.sql.SQLException;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * MySQL 파이프라인 적재 문장 생성기(WD-1516) 시험 — 순수 함수라 생성 SQL 을 글자 그대로 비교한다. 실제 MySQL 에서 도는지는 {@code
 * MysqlDataTableStoreStagingTest} 가 본다.
 */
class MysqlPipelineSqlTest {

  private static final String S = "GENIA_T5";

  /** MERGE 가 {@code _updated_at} 자리에 넣는 원본 키 중복 검사 식(SELECT 목록·갱신 절 공통). */
  private static final String DUP_CHECK_UPDATED_AT =
      "IF(src.`__firehub_dup_rn` > 1, CAST('FIREHUB_MERGE_DUPLICATE_KEY' AS DATETIME(6)),"
          + " CURRENT_TIMESTAMP(6))";

  /** db-executor {@code PreStatementRule} 의 MySQL 선행문 정규식과 같은 모양(스키마는 대문자 database 이름). */
  private static final Pattern EXECUTOR_PRE =
      Pattern.compile("^DELETE FROM `([A-Za-z0-9_]+)`\\.`([a-z][a-z0-9_]*)`$");

  @Test
  void deleteAll_matchesDbExecutorContract() {
    String sql = MysqlPipelineSql.deleteAll(S, "orders");
    assertThat(sql).isEqualTo("DELETE FROM `GENIA_T5`.`orders`");
    assertThat(EXECUTOR_PRE.matcher(sql).matches()).isTrue();
  }

  @Test
  void insertSelect_wrapsDerivedTableWithAlias() {
    assertThat(
            MysqlPipelineSql.insertSelect(
                S, "orders", List.of("a", "b"), List.of("a", "b"), "SELECT 1 a, 2 b"))
        .isEqualTo(
            "INSERT INTO `GENIA_T5`.`orders` (`a`, `b`) SELECT src.`a`, src.`b` FROM (\n"
                + "SELECT 1 a, 2 b\n) AS src");
  }

  @Test
  void insertSelect_stripsTrailingSemicolonAndUsesSourceNamesForSelectList() {
    // 끝이 -- 주석이어도 닫는 괄호가 다음 줄에 있다. 대상 컬럼과 원본 열 이름이 달라도 위치로 짝지어 인용한다(원본 이름은 소문자 규칙 밖일 수 있다).
    assertThat(
            MysqlPipelineSql.insertSelect(
                S, "orders", List.of("id_1"), List.of("ID"), "SELECT 1 AS `ID` -- c\n;"))
        .isEqualTo(
            "INSERT INTO `GENIA_T5`.`orders` (`id_1`) SELECT src.`ID` FROM (\n"
                + "SELECT 1 AS `ID` -- c\n) AS src");
  }

  @Test
  void insertSelect_columnCountMismatch_throws() {
    assertThatThrownBy(
            () ->
                MysqlPipelineSql.insertSelect(
                    S, "orders", List.of("a", "b"), List.of("a"), "SELECT 1 a"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void insertSelect_sourceNameWithBacktick_isRejected() {
    assertThatThrownBy(
            () ->
                MysqlPipelineSql.insertSelect(
                    S, "orders", List.of("a"), List.of("a`; DROP"), "SELECT 1 a"))
        .isInstanceOf(RuntimeException.class);
  }

  @Test
  void mergeSelect_onDuplicateKey_updatesUpdatedAt() {
    String sql =
        MysqlPipelineSql.mergeSelect(
            S,
            "orders",
            List.of("k", "v", "w"),
            List.of(MergeKeyRule.plain("k")),
            "SELECT 1 k, 2 v, 3 w;");
    assertThat(sql)
        .isEqualTo(
            "INSERT INTO `GENIA_T5`.`orders` (`k`, `v`, `w`, `_updated_at`)"
                + " SELECT src.`k`, src.`v`, src.`w`, "
                + DUP_CHECK_UPDATED_AT
                + " FROM (SELECT u.*, ROW_NUMBER() OVER (PARTITION BY u.`k`) AS `__firehub_dup_rn`"
                + " FROM (\nSELECT 1 k, 2 v, 3 w\n) AS u) AS src"
                + " ON DUPLICATE KEY UPDATE `v` = src.`v`, `w` = src.`w`,"
                + " `_updated_at` = "
                + DUP_CHECK_UPDATED_AT);
    assertThat(sql).contains("ON DUPLICATE KEY UPDATE");
    // 대상 행의 _updated_at 은 읽지 않는다(한정 없는 읽기가 없다).
    assertThat(sql).doesNotContain("`_updated_at` = CURRENT_TIMESTAMP");
    // PK 컬럼은 충돌 키라 갱신하지 않는다.
    assertThat(sql).doesNotContain("`k` = src.`k`");
  }

  @Test
  void mergeSelect_allColumnsAreKeys_stillUpdatesUpdatedAtOnly() {
    assertThat(
            MysqlPipelineSql.mergeSelect(
                S,
                "orders",
                List.of("k1", "k2"),
                List.of(MergeKeyRule.plain("k1"), MergeKeyRule.plain("k2")),
                "SELECT 1 k1, 2 k2"))
        .endsWith(" ON DUPLICATE KEY UPDATE `_updated_at` = " + DUP_CHECK_UPDATED_AT);
  }

  @Test
  void mergeSelect_pkMissing_throws() {
    assertThatThrownBy(
            () ->
                MysqlPipelineSql.mergeSelect(
                    S,
                    "orders",
                    List.of("a", "b"),
                    List.of(MergeKeyRule.plain("k")),
                    "SELECT 1 a, 2 b"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("k");
  }

  @Test
  void partitionExpression_hashedKey_usesSha2() {
    assertThat(
            MysqlPipelineSql.partitionExpression(
                new MergeKeyRule("k", true, "utf8mb4", "x_bin", null)))
        .isEqualTo("SHA2(CONVERT(u.`k` USING utf8mb4),256)");
  }

  @Test
  void partitionExpression_hashedKeyWithoutCharset_usesPlainSha2() {
    assertThat(MysqlPipelineSql.partitionExpression(new MergeKeyRule("k", true, null, null, null)))
        .isEqualTo("SHA2(u.`k`,256)");
  }

  @Test
  void partitionExpression_stringKey_convertsToOutputCollation() {
    assertThat(
            MysqlPipelineSql.partitionExpression(
                new MergeKeyRule("k", false, "utf8mb4", "utf8mb4_0900_bin", null)))
        .isEqualTo("CONVERT(u.`k` USING utf8mb4) COLLATE utf8mb4_0900_bin");
  }

  @Test
  void partitionExpression_unsafeCollationName_fallsBackToPlainColumn() {
    assertThat(
            MysqlPipelineSql.partitionExpression(
                new MergeKeyRule("k", false, "utf8mb4", "x; DROP", null)))
        .isEqualTo("u.`k`");
  }

  @Test
  void partitionExpression_castKey_castsToOutputType() {
    // 정수 키(INTEGER 표식)는 열 저장 반올림을 따라 원본 형으로 가르는 CASE 식이 된다(WD-1631)
    assertThat(MysqlPipelineSql.partitionExpression(MergeKeyRule.cast("k", "INTEGER")))
        .isEqualTo(
            "CASE WHEN JSON_TYPE(JSON_EXTRACT(JSON_ARRAY(u.`k`), '$[0]')) = 'DOUBLE' THEN CAST(ROUND(u.`k`) AS DECIMAL(65,0)) ELSE CAST(ROUND(CAST(u.`k` AS DECIMAL(65,30))) AS DECIMAL(65,0)) END");
    assertThat(MysqlPipelineSql.partitionExpression(MergeKeyRule.cast("d", "DECIMAL(18,6)")))
        .isEqualTo("CAST(u.`d` AS DECIMAL(18,6))");
  }

  @Test
  void partitionExpression_unsafeCastType_fallsBackToPlainColumn() {
    assertThat(MysqlPipelineSql.partitionExpression(MergeKeyRule.cast("k", "SIGNED); DROP")))
        .isEqualTo("u.`k`");
  }

  @Test
  void mergeSelect_compositeKey_castAndCollation() {
    String sql =
        MysqlPipelineSql.mergeSelect(
            "s",
            "t",
            List.of("a", "b"),
            List.of(
                MergeKeyRule.cast("a", "INTEGER"),
                new MergeKeyRule("b", false, "utf8mb4", "utf8mb4_0900_bin", null)),
            "SELECT 1 AS a, 'x' AS b");
    assertThat(sql)
        .contains(
            "PARTITION BY CASE WHEN JSON_TYPE(JSON_EXTRACT(JSON_ARRAY(u.`a`), '$[0]')) = 'DOUBLE' THEN CAST(ROUND(u.`a`) AS DECIMAL(65,0)) ELSE CAST(ROUND(CAST(u.`a` AS DECIMAL(65,30))) AS DECIMAL(65,0)) END, CONVERT(u.`b` USING utf8mb4) COLLATE utf8mb4_0900_bin)");
  }

  @Test
  void castTypeFor_mapsCatalogTypes() {
    assertThat(MysqlCatalog.castTypeFor("bigint", null, null, null)).isEqualTo("INTEGER");
    assertThat(MysqlCatalog.castTypeFor("int", null, null, null)).isEqualTo("INTEGER");
    assertThat(MysqlCatalog.castTypeFor("tinyint", null, null, null)).isEqualTo("INTEGER");
    assertThat(MysqlCatalog.castTypeFor("smallint", null, null, null)).isEqualTo("INTEGER");
    assertThat(MysqlCatalog.castTypeFor("mediumint", null, null, null)).isEqualTo("INTEGER");
    assertThat(MysqlCatalog.castTypeFor("decimal", 18, 6, null)).isEqualTo("DECIMAL(18,6)");
    assertThat(MysqlCatalog.castTypeFor("decimal", null, null, null)).isNull();
    assertThat(MysqlCatalog.castTypeFor("date", null, null, null)).isEqualTo("DATE");
    assertThat(MysqlCatalog.castTypeFor("datetime", null, null, 6)).isEqualTo("DATETIME(6)");
    assertThat(MysqlCatalog.castTypeFor("timestamp", null, null, null)).isEqualTo("DATETIME(0)");
    assertThat(MysqlCatalog.castTypeFor("time", null, null, 3)).isEqualTo("TIME(3)");
    assertThat(MysqlCatalog.castTypeFor("double", null, null, null)).isEqualTo("DOUBLE");
    assertThat(MysqlCatalog.castTypeFor("float", null, null, null)).isEqualTo("FLOAT");
    assertThat(MysqlCatalog.castTypeFor("varchar", null, null, null)).isNull();
    assertThat(MysqlCatalog.castTypeFor("json", null, null, null)).isNull();
    assertThat(MysqlCatalog.castTypeFor(null, null, null, null)).isNull();
  }

  @Test
  void partitionExpression_nonStringKey_isPlainColumn() {
    assertThat(MysqlPipelineSql.partitionExpression(MergeKeyRule.plain("k"))).isEqualTo("u.`k`");
  }

  @Test
  void mergeSelect_hashedKey_partitionsBySha2() {
    assertThat(
            MysqlPipelineSql.mergeSelect(
                S,
                "orders",
                List.of("k", "v"),
                List.of(new MergeKeyRule("k", true, "utf8mb4", "utf8mb4_0900_bin", null)),
                "SELECT 1 k, 2 v"))
        .contains("PARTITION BY SHA2(CONVERT(u.`k` USING utf8mb4),256)");
  }

  @Test
  void moveFromStaging_ordersBySeq() {
    String sql =
        MysqlPipelineSql.moveFromStaging(
            S, "orders", "stg_0123456789abcdef01234567", List.of("a", "b"));
    assertThat(sql)
        .isEqualTo(
            "INSERT INTO `GENIA_T5`.`orders` (`a`, `b`, `_updated_at`)"
                + " SELECT `a`, `b`, CURRENT_TIMESTAMP(6)"
                + " FROM `GENIA_T5`.`stg_0123456789abcdef01234567` ORDER BY `_seq`");
    assertThat(sql).endsWith("ORDER BY `_seq`");
  }

  @Test
  void isMergeDuplicateKey_needsBothCodeAndMarker() {
    String marked =
        "Incorrect datetime value: '" + MysqlPipelineSql.MERGE_DUPLICATE_KEY_MARKER + "'";
    assertThat(MysqlPipelineSql.isMergeDuplicateKey(1292, marked)).isTrue();
    assertThat(MysqlPipelineSql.isMergeDuplicateKey(1292, "Incorrect datetime value: 'abc'"))
        .isFalse();
    assertThat(MysqlPipelineSql.isMergeDuplicateKey(1062, marked)).isFalse();
    assertThat(MysqlPipelineSql.isMergeDuplicateKey(1292, null)).isFalse();
  }

  @Test
  void outputBusy_text_isTheSameAsDbExecutor() {
    assertThat(MysqlPipelineSql.OUTPUT_BUSY).isEqualTo("같은 출력에 다른 실행이 쓰는 중입니다 — 잠시 뒤 다시 실행하세요");
  }

  @Test
  void busyOrNull_mapsOnlyLockWaitAndDeadlock() {
    SQLException timeout = new SQLException("Lock wait timeout", "HY000", 1205);
    SQLException deadlock = new SQLException("Deadlock", "40001", 1213);
    SQLException other = new SQLException("Duplicate", "23000", 1062);

    ScriptExecutionException fromTimeout = MysqlPipelineSql.busyOrNull(timeout);
    ScriptExecutionException fromDeadlock = MysqlPipelineSql.busyOrNull(deadlock);

    assertThat(fromTimeout).hasMessage(MysqlPipelineSql.OUTPUT_BUSY).hasCause(timeout);
    assertThat(fromDeadlock).hasMessage(MysqlPipelineSql.OUTPUT_BUSY).hasCause(deadlock);
    assertThat(MysqlPipelineSql.busyOrNull(other)).isNull();
    // 예외 체인 안쪽의 코드도 본다.
    assertThat(MysqlPipelineSql.isOutputBusy(new RuntimeException("wrapped", timeout))).isTrue();
  }

  /** 실측한 키 CAST 오류 모양(WD-1623 리뷰 후속)만 그 형의 키를 고르고, 열 이름을 실은 INSERT 오류·중복 표식·문자열 키는 고르지 않는다. */
  @Test
  void keysWithCastError_matchesOnlyCastShapedErrorsOfThatKeyType() {
    MergeKeyRule intKey = MergeKeyRule.cast("k", MysqlPipelineSql.INTEGER_ROUND_CAST);
    MergeKeyRule decKey = MergeKeyRule.cast("m", "DECIMAL(18,6)");
    MergeKeyRule dateKey = MergeKeyRule.cast("d", "DATE");
    MergeKeyRule textKey = MergeKeyRule.plain("s");
    List<MergeKeyRule> keys = List.of(intKey, decKey, dateKey, textKey);

    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys, err(1366, "Incorrect DECIMAL value: '0' for column '' at row -1")))
        .containsExactly(intKey, decKey);
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys,
                err(1264, "Data truncation: Out of range value for column '(null)' at row 1")))
        .containsExactly(intKey, decKey);
    // 정수 키 식(WD-1631)의 범위 오류는 키 이름을 실어 그 키만 고른다(MySQL 8.4 실측 문구)
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys,
                err(
                    1264,
                    "Data truncation: Out of range value for column 'CAST(u.`k` AS DECIMAL(65,30))' at row 1")))
        .containsExactly(intKey);
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys, err(1292, "Data truncation: Incorrect datetime value: '2024-02-30'")))
        .containsExactly(dateKey);

    // INSERT 자신의 오류(키 열 이름 있음)·중복 표식·다른 코드는 고르지 않는다
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys, err(1366, "Incorrect integer value: 'abc' for column 'k' at row 2")))
        .isEmpty();
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys, err(1292, "Incorrect date value: '2024-02-30' for column 'd' at row 2")))
        .isEmpty();
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys,
                err(
                    1292,
                    "Incorrect datetime value: '"
                        + MysqlPipelineSql.MERGE_DUPLICATE_KEY_MARKER
                        + "'")))
        .isEmpty();
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                keys, err(1064, "Incorrect DECIMAL value: '0' for column '' at row -1")))
        .isEmpty();
    // 문자열 키뿐이면 날짜 변환 오류라도 사용자 SQL 의 것이다
    assertThat(
            MysqlPipelineSql.keysWithCastError(
                List.of(textKey), err(1292, "Incorrect datetime value: 'abc'")))
        .isEmpty();
    assertThat(MysqlPipelineSql.keysWithCastError(keys, null)).isEmpty();
    assertThat(MysqlPipelineSql.keysWithCastError(null, err(1366, "x"))).isEmpty();
  }

  /** 키 형 이름 — CAST 대상을 사용자 말로. */
  @Test
  void keyTypeLabel_namesCastTypes() {
    assertThat(MysqlPipelineSql.keyTypeLabel(MysqlPipelineSql.INTEGER_ROUND_CAST)).isEqualTo("정수");
    assertThat(MysqlPipelineSql.keyTypeLabel("DECIMAL(18,6)")).isEqualTo("숫자");
    assertThat(MysqlPipelineSql.keyTypeLabel("DATE")).isEqualTo("날짜");
    assertThat(MysqlPipelineSql.keyTypeLabel("DATETIME(6)")).isEqualTo("날짜·시각");
    assertThat(MysqlPipelineSql.keyTypeLabel("TIME(0)")).isEqualTo("시각");
    assertThat(MysqlPipelineSql.keyTypeLabel("DOUBLE")).isEqualTo("실수");
  }

  private static ExecutorClient.DbError err(int code, String message) {
    return new ExecutorClient.DbError(code, message, null, null);
  }
}
