package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.storage.DataTableNames;
import org.junit.jupiter.api.Test;

/** MySQL 식별자 인용·파생 이름 규칙 단위 테스트(WD-1511). */
class MysqlNamesTest {

  @Test
  void quote는_백틱으로_감싼다() {
    assertThat(MysqlNames.quote("abc")).isEqualTo("`abc`");
  }

  @Test
  void quote는_백틱과_NUL을_거부한다() {
    assertThatThrownBy(() -> MysqlNames.quote("a`b")).isInstanceOf(InvalidTableNameException.class);
    assertThatThrownBy(() -> MysqlNames.quote("a\0b"))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void qualified는_스키마를_그대로_인용한다() {
    assertThat(MysqlNames.qualified("GENIA_T7", "sales")).isEqualTo("`GENIA_T7`.`sales`");
  }

  @Test
  void 짧은_파생_이름은_그대로다() {
    assertThat(MysqlNames.fieldIndex("t", "c")).isEqualTo("ix_t_c");
    assertThat(MysqlNames.pkIndex("t")).isEqualTo("ux_t_pk");
    assertThat(MysqlNames.updatedAtIndex("t")).isEqualTo("ix_t__updated_at");
  }

  @Test
  void 긴_파생_이름은_64자_이하이고_결정적이다() {
    String table = "t".repeat(60);
    String first = MysqlNames.fieldIndex(table, "col");
    assertThat(first).hasSizeLessThanOrEqualTo(MysqlNames.MAX_IDENTIFIER_LENGTH);
    assertThat(MysqlNames.fieldIndex(table, "col")).isEqualTo(first);
    // 앞 53자 + '_' + md5(원래 이름) 앞 10자.
    String original = "ix_" + table + "_col";
    assertThat(first)
        .isEqualTo(
            original.substring(0, 53) + "_" + DataTableNames.md5Hex(original).substring(0, 10));
    assertThat(MysqlNames.fieldIndex(table, "col2")).isNotEqualTo(first);
    assertThat(MysqlNames.pkIndex(table)).hasSizeLessThanOrEqualTo(64);
    assertThat(MysqlNames.updatedAtIndex(table)).hasSizeLessThanOrEqualTo(64);
  }

  @Test
  void 정확히_64자면_해시하지_않는다() {
    // "ix_" + 59 + "_c" = 64
    String table = "t".repeat(59);
    assertThat(MysqlNames.fieldIndex(table, "c")).isEqualTo("ix_" + table + "_c").hasSize(64);
  }
}
