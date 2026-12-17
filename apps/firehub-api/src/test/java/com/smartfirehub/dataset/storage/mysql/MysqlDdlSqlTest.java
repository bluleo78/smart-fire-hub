package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import java.util.List;
import org.junit.jupiter.api.Test;

/** MySQL DDL 빌더가 만드는 SQL 문자열과 실행 순서를 고정한다. 실서버 없이 순수 문자열만 검증한다. */
class MysqlDdlSqlTest {

  private static final String S = "GENIA_T7";

  private static DatasetColumnRequest req(
      String name, String type, Integer len, boolean nullable, boolean indexed, boolean pk) {
    return new DatasetColumnRequest(name, name, type, len, nullable, indexed, null, pk);
  }

  @Test
  void createTable_exactStatementsInExecutionOrder() {
    List<String> sql =
        MysqlDdlSql.createTable(
            S,
            "t",
            List.of(
                req("name", "TEXT", null, false, false, true),
                req("qty", "INTEGER", null, true, true, false)));

    assertThat(sql)
        .containsExactly(
            "CREATE TABLE `GENIA_T7`.`t` (`id` BIGINT AUTO_INCREMENT PRIMARY KEY,"
                + " `import_id` BIGINT, `name` LONGTEXT NOT NULL, `qty` BIGINT,"
                + " `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),"
                + " `_updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)"
                + " ON UPDATE CURRENT_TIMESTAMP(6))"
                + " DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin",
            "CREATE INDEX `ix_t_qty` ON `GENIA_T7`.`t` (`qty`)",
            "CREATE UNIQUE INDEX `ux_t_pk` ON `GENIA_T7`.`t` ((SHA2(`name`,256)))",
            "CREATE INDEX `ix_t__updated_at` ON `GENIA_T7`.`t` (`_updated_at`)");
  }

  @Test
  void createTable_복합_PK가_키_한도를_넘으면_모든_문자열_열을_해시로_건다() {
    List<String> sql =
        MysqlDdlSql.createTable(
            S,
            "t",
            List.of(
                req("a", "VARCHAR", 255, false, false, true),
                req("b", "VARCHAR", 255, false, false, true),
                req("c", "VARCHAR", 255, false, false, true),
                req("d", "VARCHAR", 255, false, false, true),
                req("n", "INTEGER", null, false, false, true)));

    assertThat(sql)
        .contains(
            "CREATE UNIQUE INDEX `ux_t_pk` ON `GENIA_T7`.`t` ((SHA2(`a`,256)), (SHA2(`b`,256)),"
                + " (SHA2(`c`,256)), (SHA2(`d`,256)), `n`)");
  }

  @Test
  void createTable_firstStatementKeyFragments() {
    String first =
        MysqlDdlSql.createTable(S, "t", List.of(req("name", "TEXT", null, true, false, true)))
            .get(0);

    assertThat(first)
        .contains("CREATE TABLE `GENIA_T7`.`t`")
        .contains("`id` BIGINT AUTO_INCREMENT PRIMARY KEY")
        .contains("`name` LONGTEXT")
        .contains("ON UPDATE CURRENT_TIMESTAMP(6)")
        .contains("COLLATE=utf8mb4_0900_bin");
  }

  @Test
  void createTable_noPrimaryKeyOrIndex_onlyUpdatedAtIndex() {
    List<String> sql =
        MysqlDdlSql.createTable(S, "t", List.of(req("a", "VARCHAR", 100, true, false, false)));

    assertThat(sql).hasSize(2);
    assertThat(sql.get(0)).contains("`a` VARCHAR(100)");
    assertThat(sql.get(1)).startsWith("CREATE INDEX `ix_t__updated_at`");
  }

  @Test
  void createTable_shortPkUsesPlainColumn_longVarcharPkUsesHash() {
    List<String> shortPk =
        MysqlDdlSql.createTable(S, "t", List.of(req("k", "VARCHAR", 100, false, false, true)));
    assertThat(shortPk).contains("CREATE UNIQUE INDEX `ux_t_pk` ON `GENIA_T7`.`t` (`k`)");

    List<String> compound =
        MysqlDdlSql.createTable(
            S,
            "t",
            List.of(
                req("k", "INTEGER", null, false, false, true),
                req("v", "VARCHAR", 900, false, false, true)));
    assertThat(compound)
        .contains("CREATE UNIQUE INDEX `ux_t_pk` ON `GENIA_T7`.`t` (`k`, (SHA2(`v`,256)))");
  }

  @Test
  void createTable_rejectsSystemColumn() {
    assertThatThrownBy(
            () ->
                MysqlDdlSql.createTable(
                    S, "t", List.of(req("id", "INTEGER", null, true, false, false))))
        .isInstanceOf(InvalidTableNameException.class)
        .hasMessageContaining("'id'")
        .hasMessageContaining("시스템 예약어");
    assertThatThrownBy(
            () ->
                MysqlDdlSql.createTable(
                    S, "t", List.of(req("_UPDATED_AT", "INTEGER", null, true, false, false))))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void createTable_rejectsBacktickInNames() {
    assertThatThrownBy(() -> MysqlDdlSql.createTable(S, "t`x", List.of()))
        .isInstanceOf(InvalidTableNameException.class);
    assertThatThrownBy(
            () ->
                MysqlDdlSql.createTable(
                    S, "t", List.of(req("a`b", "TEXT", null, true, false, false))))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void createTable_geometryUnsupported() {
    assertThatThrownBy(
            () ->
                MysqlDdlSql.createTable(
                    S, "t", List.of(req("g", "GEOMETRY", null, true, false, false))))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  @Test
  void addColumn_withAndWithoutIndex() {
    assertThat(MysqlDdlSql.addColumn(S, "t", req("memo", "TEXT", null, true, true, false)))
        .containsExactly(
            "ALTER TABLE `GENIA_T7`.`t` ADD COLUMN `memo` LONGTEXT",
            "CREATE INDEX `ix_t_memo` ON `GENIA_T7`.`t` (`memo`(768))");
    assertThat(MysqlDdlSql.addColumn(S, "t", req("n", "INTEGER", null, false, false, false)))
        .containsExactly("ALTER TABLE `GENIA_T7`.`t` ADD COLUMN `n` BIGINT NOT NULL");
  }

  @Test
  void addColumn_rejectsSystemColumn() {
    assertThatThrownBy(
            () -> MysqlDdlSql.addColumn(S, "t", req("id", "INTEGER", null, true, false, false)))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void dropAndRenameColumn() {
    assertThat(MysqlDdlSql.dropColumn(S, "t", "a"))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` DROP COLUMN `a`");
    assertThat(MysqlDdlSql.renameColumn(S, "t", "a", "b"))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` RENAME COLUMN `a` TO `b`");
    assertThatThrownBy(() -> MysqlDdlSql.renameColumn(S, "t", "a", "import_id"))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void modifyColumn_keepsNullability() {
    assertThat(MysqlDdlSql.modifyColumn(S, "t", "a", "VARCHAR", 50, false))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` MODIFY COLUMN `a` VARCHAR(50) NOT NULL");
    assertThat(MysqlDdlSql.modifyColumn(S, "t", "a", "DECIMAL", null, true))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` MODIFY COLUMN `a` DECIMAL(18,6) NULL");
    assertThat(MysqlDdlSql.modifyColumn(S, "t", "a", "TIMESTAMP", null, false))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` MODIFY COLUMN `a` DATETIME(6) NOT NULL");
    assertThat(MysqlDdlSql.modifyColumn(S, "t", "a", "BOOLEAN", null, true))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` MODIFY COLUMN `a` TINYINT(1) NULL");
  }

  @Test
  void indexStatements() {
    assertThat(MysqlDdlSql.createFieldIndex(S, "t", "a", "INTEGER", null))
        .isEqualTo("CREATE INDEX `ix_t_a` ON `GENIA_T7`.`t` (`a`)");
    assertThat(MysqlDdlSql.createFieldIndex(S, "t", "a", "VARCHAR", 900))
        .isEqualTo("CREATE INDEX `ix_t_a` ON `GENIA_T7`.`t` (`a`(768))");
    assertThat(MysqlDdlSql.dropIndex(S, "t", "ix_t_a"))
        .isEqualTo("DROP INDEX `ix_t_a` ON `GENIA_T7`.`t`");
    assertThat(MysqlDdlSql.renameIndex(S, "t", "ix_t_a", "ix_t_b"))
        .isEqualTo("ALTER TABLE `GENIA_T7`.`t` RENAME INDEX `ix_t_a` TO `ix_t_b`");
    assertThat(
            MysqlDdlSql.createPkIndex(
                S,
                "t",
                List.of(new MysqlDdlSql.PkPart("a", false), new MysqlDdlSql.PkPart("b", true))))
        .isEqualTo("CREATE UNIQUE INDEX `ux_t_pk` ON `GENIA_T7`.`t` (`a`, (SHA2(`b`,256)))");
    assertThatThrownBy(() -> MysqlDdlSql.createPkIndex(S, "t", List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void longTableAndColumnNames_indexNamesAreShortened() {
    String table = "t".repeat(40);
    String col = "c".repeat(40);
    String sql = MysqlDdlSql.createFieldIndex(S, table, col, "INTEGER", null);
    String indexName = MysqlNames.fieldIndex(table, col);
    assertThat(indexName).hasSize(MysqlNames.MAX_IDENTIFIER_LENGTH);
    assertThat(sql).contains("`" + indexName + "`");
  }

  @Test
  void tableLevelStatements() {
    assertThat(MysqlDdlSql.dropTable(S, "t")).isEqualTo("DROP TABLE IF EXISTS `GENIA_T7`.`t`");
    assertThat(MysqlDdlSql.createLike(S, "src", "tgt"))
        .isEqualTo("CREATE TABLE `GENIA_T7`.`tgt` LIKE `GENIA_T7`.`src`");
    assertThat(MysqlDdlSql.copyRows(S, "src", "tgt", List.of("a", "b")))
        .isEqualTo(
            "INSERT INTO `GENIA_T7`.`tgt` (`a`, `b`, `created_at`)"
                + " SELECT `a`, `b`, `created_at` FROM `GENIA_T7`.`src` ORDER BY `id`");
    assertThat(MysqlDdlSql.copyRows(S, "src", "tgt", List.of()))
        .isEqualTo(
            "INSERT INTO `GENIA_T7`.`tgt` (`created_at`)"
                + " SELECT `created_at` FROM `GENIA_T7`.`src` ORDER BY `id`");
  }

  @Test
  void swap_isSingleAtomicRenameStatement() {
    assertThat(MysqlDdlSql.swap(S, "t", "t_tmp", "t_old"))
        .isEqualTo(
            "RENAME TABLE `GENIA_T7`.`t` TO `GENIA_T7`.`t_old`,"
                + " `GENIA_T7`.`t_tmp` TO `GENIA_T7`.`t`");
  }

  @Test
  void columnStats_andTopValues() {
    assertThat(MysqlDdlSql.columnStats(S, "t", "a", null))
        .isEqualTo(
            "SELECT /*+ MAX_EXECUTION_TIME(30000) */ COUNT(*) AS TOTAL, COUNT(*) - COUNT(`a`) AS"
                + " NULL_COUNT, COUNT(DISTINCT `a`) AS DISTINCT_COUNT, CAST(MIN(`a`) AS CHAR) AS"
                + " MIN_VAL, CAST(MAX(`a`) AS CHAR) AS MAX_VAL FROM `GENIA_T7`.`t`");
    assertThat(MysqlDdlSql.columnStats(S, "t", "a", "INTEGER"))
        .contains("AVG(CAST(`a` AS DOUBLE)) AS AVG_VAL");
    assertThat(MysqlDdlSql.columnStats(S, "t", "a", "TEXT")).doesNotContain("AVG_VAL");
    assertThat(MysqlDdlSql.topValues(S, "t", "a", 5))
        .isEqualTo(
            "SELECT /*+ MAX_EXECUTION_TIME(30000) */ CAST(`a` AS CHAR) AS VAL, COUNT(*) AS CNT FROM"
                + " `GENIA_T7`.`t` WHERE `a` IS NOT NULL GROUP BY `a` ORDER BY COUNT(*) DESC, `a`"
                + " LIMIT 5");
    assertThatThrownBy(() -> MysqlDdlSql.topValues(S, "t", "a", 0))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
