package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import java.util.List;
import org.junit.jupiter.api.Test;

/** MySQL 논리 타입 → DDL 타입 매핑과 키 길이 판정 단위 테스트(WD-1511). */
class MysqlTypesTest {

  @Test
  void MYSQL_VARCHAR_상한은_4000이다() {
    assertThat(DataStoreBackend.MYSQL.maxVarcharLength()).isEqualTo(4000);
    assertThat(DataStoreBackend.MYSQL.defaultVarcharLength()).isEqualTo(255);
  }

  @Test
  void TEXT는_LONGTEXT_로_만든다() {
    assertThat(MysqlTypes.columnDdl("TEXT", null)).isEqualTo("LONGTEXT");
  }

  @Test
  void VARCHAR는_길이_미지정이면_255_지정하면_그_길이다() {
    assertThat(MysqlTypes.columnDdl("VARCHAR", null)).isEqualTo("VARCHAR(255)");
    assertThat(MysqlTypes.columnDdl("VARCHAR", 4000)).isEqualTo("VARCHAR(4000)");
  }

  @Test
  void VARCHAR_상한을_넘으면_거부한다() {
    assertThatThrownBy(() -> MysqlTypes.columnDdl("VARCHAR", 4001))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> MysqlTypes.columnDdl("VARCHAR", 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void 숫자_논리_타입_매핑() {
    assertThat(MysqlTypes.columnDdl("INTEGER", null)).isEqualTo("BIGINT");
    assertThat(MysqlTypes.columnDdl("DECIMAL", null)).isEqualTo("DECIMAL(18,6)");
    assertThat(MysqlTypes.columnDdl("BOOLEAN", null)).isEqualTo("TINYINT(1)");
  }

  @Test
  void 날짜_시각_논리_타입_매핑() {
    assertThat(MysqlTypes.columnDdl("DATE", null)).isEqualTo("DATE");
    assertThat(MysqlTypes.columnDdl("TIMESTAMP", null)).isEqualTo("DATETIME(6)");
  }

  @Test
  void 소문자_타입도_받는다() {
    assertThat(MysqlTypes.columnDdl("text", null)).isEqualTo("LONGTEXT");
  }

  @Test
  void GEOMETRY는_지원하지_않는다() {
    assertThatThrownBy(() -> MysqlTypes.columnDdl("GEOMETRY", null))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class)
        .hasMessageContaining("MySQL");
  }

  @Test
  void 알_수_없는_타입은_거부한다() {
    assertThatThrownBy(() -> MysqlTypes.columnDdl("FOO", null))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void 키_한도_768자를_넘는_문자열만_긴_문자열이다() {
    assertThat(MysqlTypes.KEY_PREFIX_CHARS).isEqualTo(768);
    assertThat(MysqlTypes.isLongString("VARCHAR", 768)).isFalse();
    assertThat(MysqlTypes.isLongString("VARCHAR", 769)).isTrue();
    assertThat(MysqlTypes.isLongString("TEXT", null)).isTrue();
    // 길이 미지정 VARCHAR 는 기본 255 라 키에 그대로 쓸 수 있다.
    assertThat(MysqlTypes.isLongString("VARCHAR", null)).isFalse();
    assertThat(MysqlTypes.isLongString("INTEGER", null)).isFalse();
  }

  @Test
  void keyBytes_타입별_키_바이트() {
    assertThat(MysqlTypes.keyBytes("VARCHAR", 255)).isEqualTo(1020);
    assertThat(MysqlTypes.keyBytes("VARCHAR", null)).isEqualTo(1020);
    assertThat(MysqlTypes.keyBytes("INTEGER", null)).isEqualTo(8);
    assertThat(MysqlTypes.keyBytes("DECIMAL", null)).isEqualTo(9);
    assertThat(MysqlTypes.keyBytes("BOOLEAN", null)).isEqualTo(1);
    assertThat(MysqlTypes.keyBytes("DATE", null)).isEqualTo(3);
    assertThat(MysqlTypes.keyBytes("TIMESTAMP", null)).isEqualTo(8);
    assertThat(MysqlTypes.keyBytes("TEXT", null)).isGreaterThan(MysqlTypes.MAX_KEY_BYTES);
  }

  @Test
  void hashedKeyColumns_키_전체_크기로_해시를_정한다() {
    // VARCHAR(255) 세 개 = 3060 ≤ 3072 → 해시 없음
    assertThat(
            MysqlTypes.hashedKeyColumns(
                List.of(
                    new MysqlTypes.KeyColumn("a", "VARCHAR", 255),
                    new MysqlTypes.KeyColumn("b", "VARCHAR", 255),
                    new MysqlTypes.KeyColumn("c", "VARCHAR", 255))))
        .isEmpty();
    // 네 개 = 4080 > 3072 → 모든 문자열 열이 해시(정수는 그대로)
    assertThat(
            MysqlTypes.hashedKeyColumns(
                List.of(
                    new MysqlTypes.KeyColumn("A", "VARCHAR", 255),
                    new MysqlTypes.KeyColumn("b", "VARCHAR", 255),
                    new MysqlTypes.KeyColumn("c", "VARCHAR", 255),
                    new MysqlTypes.KeyColumn("d", "VARCHAR", 255),
                    new MysqlTypes.KeyColumn("n", "INTEGER", null))))
        .containsExactlyInAnyOrder("a", "b", "c", "d");
    // 긴 문자열 한 열은 항상 해시, 짧은 열은 합이 한도 안이면 그대로
    assertThat(
            MysqlTypes.hashedKeyColumns(
                List.of(
                    new MysqlTypes.KeyColumn("t", "TEXT", null),
                    new MysqlTypes.KeyColumn("s", "VARCHAR", 100))))
        .containsExactly("t");
  }

  @Test
  void MYSQL_예약_컬럼명은_앱_시스템_컬럼이고_전체_목록에_들어_있다() {
    assertThat(ReservedColumnNames.MYSQL).isEqualTo(ReservedColumnNames.APP_SYSTEM);
    assertThat(ReservedColumnNames.ALL_BACKENDS).contains(ReservedColumnNames.MYSQL);
    assertThat(ReservedColumnNames.contains(ReservedColumnNames.MYSQL, "_UPDATED_AT")).isTrue();
    // MySQL 예약어는 백틱 인용으로 쓸 수 있으므로 예약 목록에 없다.
    assertThat(ReservedColumnNames.contains(ReservedColumnNames.MYSQL, "select")).isFalse();
  }
}
