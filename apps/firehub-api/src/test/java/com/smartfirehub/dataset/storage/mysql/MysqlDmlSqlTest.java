package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.exception.InvalidTableNameException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** MySQL DML SQL 빌더 단위 시험(WD-1512) — DB 없이 문자열 모양만 고정한다. */
class MysqlDmlSqlTest {

  private static final String SCHEMA = "TENANT_1";

  @Test
  void 검색절은_컬럼마다_악센트_구분_대소문자_무시_LIKE_를_OR_로_잇는다() {
    String where = MysqlDmlSql.searchClause(List.of("a", "b"), Map.of());

    assertThat(where)
        .isEqualTo(
            " WHERE (CAST(`a` AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_as_ci"
                + " LIKE ? ESCAPE '\\\\'"
                + " OR CAST(`b` AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_as_ci"
                + " LIKE ? ESCAPE '\\\\')");
  }

  @Test
  void 검색_컬럼이_없으면_검색절이_없다() {
    assertThat(MysqlDmlSql.searchClause(List.of(), Map.of())).isEmpty();
  }

  @Test
  void 불리언_컬럼은_true_false_글자로_검색한다() {
    String where = MysqlDmlSql.searchClause(List.of("active"), Map.of("active", "BOOLEAN"));

    assertThat(where).contains("CASE WHEN `active` THEN 'true' WHEN NOT `active` THEN 'false' END");
  }

  @Test
  void 검색_패턴은_와일드카드_글자를_이스케이프한다() {
    assertThat(MysqlDmlSql.searchPattern("a%b_c\\d")).isEqualTo("%a\\%b\\_c\\\\d%");
  }

  @Test
  void 정렬_컬럼이_id_가_아니면_id_를_보조_정렬로_붙인다() {
    String sql =
        MysqlDmlSql.select(SCHEMA, "t", List.of("name"), List.of(), "name", "desc", Map.of());

    assertThat(sql).contains(" ORDER BY (`name` IS NULL), `name` DESC, `id` LIMIT ? OFFSET ?");
  }

  @Test
  void 정렬_컬럼이_id_이면_보조_정렬이_없다() {
    String sql =
        MysqlDmlSql.select(SCHEMA, "t", List.of("name"), List.of(), "id", "desc", Map.of());

    assertThat(sql).contains(" ORDER BY `id` DESC LIMIT ? OFFSET ?");
  }

  @Test
  void 정렬이_없으면_id_순이고_방향은_화이트리스트다() {
    assertThat(MysqlDmlSql.select(SCHEMA, "t", List.of("name"), List.of(), null, "DESC", Map.of()))
        .contains(" ORDER BY `id` LIMIT ? OFFSET ?");
    assertThat(
            MysqlDmlSql.select(
                SCHEMA, "t", List.of("name"), List.of(), "name", "ASC; DROP TABLE x", Map.of()))
        .contains(" ORDER BY (`name` IS NULL), `name` ASC, `id` ");
  }

  @Test
  void 조회는_id_와_요청_컬럼을_고르고_스키마_한정_이름을_쓴다() {
    String sql =
        MysqlDmlSql.select(SCHEMA, "t", List.of("a", "b"), List.of("a"), null, null, Map.of());

    assertThat(sql).startsWith("SELECT `id`, `a`, `b` FROM `TENANT_1`.`t` WHERE (");
  }

  @Test
  void 키셋_조회는_id_보다_큰_행을_id_순으로_제한해_읽는다() {
    assertThat(MysqlDmlSql.selectAfter(SCHEMA, "t", List.of("a", "b")))
        .isEqualTo(
            "SELECT `id`, `a`, `b` FROM "
                + MysqlDmlSql.tbl(SCHEMA, "t")
                + " WHERE `id` > ? ORDER BY `id` LIMIT ?");
    assertThat(MysqlDmlSql.selectAfter(SCHEMA, "t", List.of())).startsWith("SELECT `id` FROM ");
  }

  @Test
  void 컬럼_이름_형식이_틀리면_거부한다() {
    assertThatThrownBy(
            () -> MysqlDmlSql.select(SCHEMA, "t", List.of("a`b"), List.of(), null, null, Map.of()))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void 입력은_import_id_와_수정시각을_포함한다() {
    assertThat(MysqlDmlSql.insert(SCHEMA, "t", List.of("a", "b"), false))
        .isEqualTo(
            "INSERT INTO `TENANT_1`.`t` (`a`, `b`, `_updated_at`)"
                + " VALUES (?, ?, CURRENT_TIMESTAMP(6))");
    assertThat(MysqlDmlSql.insert(SCHEMA, "t", List.of("a"), true))
        .isEqualTo(
            "INSERT INTO `TENANT_1`.`t` (`import_id`, `a`, `_updated_at`)"
                + " VALUES (?, ?, CURRENT_TIMESTAMP(6))");
  }

  @Test
  void 수정과_삭제_모양() {
    assertThat(MysqlDmlSql.update(SCHEMA, "t", List.of("a", "b")))
        .isEqualTo(
            "UPDATE `TENANT_1`.`t` SET `a` = ?, `b` = ?, `_updated_at` = CURRENT_TIMESTAMP(6)"
                + " WHERE `id` = ?");
    assertThat(MysqlDmlSql.deleteByIds(SCHEMA, "t", 3))
        .isEqualTo("DELETE FROM `TENANT_1`.`t` WHERE `id` IN (?, ?, ?)");
    assertThat(MysqlDmlSql.deleteAll(SCHEMA, "t")).isEqualTo("DELETE FROM `TENANT_1`.`t`");
  }

  @Test
  void 복합_PK_유일성은_NULL_조합도_한_묶음으로_센다() {
    assertThat(MysqlDmlSql.uniqueness(SCHEMA, "t", List.of("a")))
        .isEqualTo("SELECT COUNT(*), COUNT(DISTINCT `a`) FROM `TENANT_1`.`t`");
    assertThat(MysqlDmlSql.uniqueness(SCHEMA, "t", List.of("a", "b")))
        .contains("GROUP BY `a`, `b`")
        .doesNotContain("COUNT(DISTINCT");
  }

  @Test
  void 중복_조회는_duplicate_count_를_낸다() {
    assertThat(MysqlDmlSql.duplicates(SCHEMA, "t", List.of("a")))
        .isEqualTo(
            "SELECT `a`, COUNT(*) AS duplicate_count FROM `TENANT_1`.`t`"
                + " GROUP BY `a` HAVING COUNT(*) > 1 LIMIT ?");
  }

  @Test
  void upsert_는_행_별칭을_쓰고_VALUES_함수와_PK_갱신을_쓰지_않는다() {
    String sql = MysqlDmlSql.upsert(SCHEMA, "t", List.of("k", "v"), List.of("k"), true);

    assertThat(sql)
        .isEqualTo(
            "INSERT INTO `TENANT_1`.`t` (`import_id`, `k`, `v`, `_updated_at`)"
                + " VALUES (?, ?, ?, CURRENT_TIMESTAMP(6)) AS new"
                + " ON DUPLICATE KEY UPDATE `v` = new.`v`, `import_id` = new.`import_id`,"
                + " `_updated_at` = new.`_updated_at`")
        .doesNotContain("VALUES(");
  }

  @Test
  void 기존_키_조회는_단일_키는_IN_복합_키는_OR_of_AND_이다() {
    assertThat(MysqlDmlSql.existingKeys(SCHEMA, "t", List.of("a"), 2, Set.of()))
        .isEqualTo("SELECT `a` FROM `TENANT_1`.`t` WHERE `a` IN (?, ?)");
    assertThat(MysqlDmlSql.existingKeys(SCHEMA, "t", List.of("a", "b"), 2, Set.of()))
        .isEqualTo(
            "SELECT `a`, `b` FROM `TENANT_1`.`t` WHERE (`a` = ? AND `b` = ?) OR (`a` = ? AND `b` ="
                + " ?)");
  }

  @Test
  void 해시_키_컬럼의_기존_키_조회는_SHA2_로_비교한다() {
    assertThat(MysqlDmlSql.existingKeys(SCHEMA, "t", List.of("a"), 2, Set.of("a")))
        .isEqualTo(
            "SELECT `a` FROM `TENANT_1`.`t` WHERE SHA2(`a`, 256) IN (SHA2(?, 256), SHA2(?, 256))");
    assertThat(MysqlDmlSql.existingKeys(SCHEMA, "t", List.of("a", "b"), 1, Set.of("a")))
        .endsWith("WHERE (SHA2(`a`, 256) = SHA2(?, 256) AND `b` = ?)");
  }

  @Test
  void 스테이징_개수_집계는_상관_EXISTS_이고_해시_키는_SHA2_조건을_더한다() {
    String sql =
        MysqlDmlSql.promoteUpsertCount(
            SCHEMA,
            "t",
            "stg_x",
            List.of("k", "n", "v"),
            List.of("k", "n"),
            Set.of("k"),
            Set.of("k"));

    assertThat(sql)
        .contains("EXISTS (SELECT 1 FROM `TENANT_1`.`t` t WHERE ")
        .contains("SHA2(t.`k`, 256) = SHA2(s.`k`, 256) AND t.`k` = s.`k` AND t.`n` = s.`n`")
        .endsWith(" WHERE s.rn__ = 1")
        .doesNotContain("JOIN");
    assertThat(
            MysqlDmlSql.promoteUpsertCount(
                SCHEMA, "t", "stg_x", List.of("k"), List.of("k"), Set.of("k"), Set.of()))
        .contains("WHERE t.`k` = s.`k`) THEN 1");
  }

  @Test
  void 스테이징_DDL_은_대상_타입_컬럼과_자동_증가_seq_만_갖는다() {
    String sql =
        MysqlDmlSql.createStaging(
            SCHEMA, "stg_x", List.of("a", "b"), List.of("LONGTEXT", "VARCHAR(20)"));

    assertThat(sql)
        .isEqualTo(
            "CREATE TABLE `TENANT_1`.`stg_x` (`a` LONGTEXT NULL, `b` VARCHAR(20) NULL,"
                + " `_seq` BIGINT NOT NULL AUTO_INCREMENT, PRIMARY KEY (`_seq`))"
                + " DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin");
  }

  @Test
  void 스테이징_upsert_반영은_마지막_행_우선_파생_별칭을_갱신절에서_참조한다() {
    String sql =
        MysqlDmlSql.promoteUpsert(
            SCHEMA, "t", "stg_x", List.of("k", "v"), List.of("k"), true, Set.of("k"));

    assertThat(sql)
        .contains("PARTITION BY SHA2(`k`, 256) ORDER BY `_seq` DESC")
        .contains("? AS import_id__")
        .contains(
            "ON DUPLICATE KEY UPDATE `v` = s.`v`, `import_id` = s.`import_id__`,"
                + " `_updated_at` = CURRENT_TIMESTAMP(6)")
        .doesNotContain("VALUES(");
  }

  @Test
  void 교체_반영은_PK_가_없으면_정리_없이_입력_순서로_복사한다() {
    assertThat(MysqlDmlSql.promoteReplace(SCHEMA, "t", "stg_x", List.of("v"), List.of(), Set.of()))
        .isEqualTo(
            "INSERT INTO `TENANT_1`.`t` (`v`, `_updated_at`) SELECT s.`v`, CURRENT_TIMESTAMP(6)"
                + " FROM (SELECT `v`, `_seq` FROM `TENANT_1`.`stg_x`) s ORDER BY s.`_seq`");
    assertThat(
            MysqlDmlSql.promoteReplace(SCHEMA, "t", "stg_x", List.of("k"), List.of("k"), Set.of()))
        .contains("ROW_NUMBER() OVER (PARTITION BY `k` ORDER BY `_seq` DESC)")
        .endsWith("ORDER BY s.`_seq`");
  }

  @Test
  void 스테이징_이름_판별은_소문자_stg_24hex_만_받는다() {
    String name = MysqlNames.stagingTableName();

    assertThat(name).matches("stg_[0-9a-f]{24}");
    assertThat(MysqlNames.isStagingName(name)).isTrue();
    assertThat(MysqlNames.isStagingName("stg_report")).isFalse();
    assertThat(MysqlNames.isStagingName("STG_0123456789ABCDEF01234567")).isFalse();
    assertThat(MysqlNames.isStagingName(null)).isFalse();
    assertThatThrownBy(() -> MysqlNames.requireStagingName("orders"))
        .isInstanceOf(InvalidTableNameException.class);
  }
}
