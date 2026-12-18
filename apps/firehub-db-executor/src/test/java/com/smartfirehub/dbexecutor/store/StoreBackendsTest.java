package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** 기술자의 backend 문자열로 전략을 고르는 규칙 — TIBERO·MYSQL 만 있고, 그 밖은 조용히 넘기지 않고 던진다. */
class StoreBackendsTest {

  @Test
  void picksTiberoAndMysql() {
    assertThat(StoreBackends.of("TIBERO").name()).isEqualTo("TIBERO");
    assertThat(StoreBackends.of("MYSQL").name()).isEqualTo("MYSQL");
  }

  @Test
  void rejectsEverythingElse() {
    assertThatThrownBy(() -> StoreBackends.of("POSTGRESQL"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> StoreBackends.of(null)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> StoreBackends.of("tibero"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** Tibero 전략은 기존 고정값 그대로(드라이버·URL·검증·초기화·풀 이름). */
  @Test
  void tiberoStrategyKeepsExistingValues() {
    StoreBackend b = StoreBackends.of("TIBERO");
    StoreDescriptor d =
        new StoreDescriptor(
            7L,
            "TIBERO",
            "h",
            8629,
            "tb",
            "GENIA_T7",
            new StoreDescriptor.Account("GENIA_T7", "x"),
            null);
    assertThat(b.driverClass()).isEqualTo(TiberoSession.DRIVER_CLASS);
    assertThat(b.validationQuery()).isEqualTo(TiberoSession.VALIDATION_QUERY);
    assertThat(b.jdbcUrl(d, PoolKind.OWNER)).isEqualTo("jdbc:tibero:thin:@h:8629:tb");
    assertThat(b.sessionInitSql(d, PoolKind.OWNER, 0)).isEqualTo(TiberoSession.SESSION_INIT_SQL);
    assertThat(b.sessionInitSql(d, PoolKind.READ_ONLY, 0))
        .isEqualTo(TiberoSession.SESSION_INIT_SQL);
    assertThat(b.sessionInitSql(d, PoolKind.SLOT, 3))
        .isEqualTo(TiberoSession.slotSessionInitSql(7L, "GENIA_T7"));
    assertThat(b.readOnlyPool(PoolKind.READ_ONLY)).isFalse();
    assertThat(b.poolNamePrefix()).isEqualTo("tibero");
  }

  @Test
  void mysqlStrategyValues() {
    StoreBackend b = StoreBackends.of("MYSQL");
    StoreDescriptor d =
        new StoreDescriptor(
            7L,
            "MYSQL",
            "h",
            3306,
            "GENIA_T7",
            "GENIA_T7",
            new StoreDescriptor.Account("GENIA_T7", "x"),
            null);
    assertThat(b.driverClass()).isEqualTo("com.mysql.cj.jdbc.Driver");
    assertThat(b.validationQuery()).isEqualTo("SELECT 1");
    // 소유 풀만 배치 INSERT 를 다중 행으로 다시 쓴다(WD-1516 — 적재 1200행을 3번 왕복으로).
    assertThat(b.jdbcUrl(d, PoolKind.OWNER))
        .isEqualTo(
            "jdbc:mysql://h:3306/GENIA_T7?connectTimeout=10000&sslMode=PREFERRED"
                + "&rewriteBatchedStatements=true");
    // 읽기 전용·슬롯(스트리밍 읽기)만 서버 커서 fetch 를 켠다(Ruling 9).
    String cursorUrl =
        "jdbc:mysql://h:3306/GENIA_T7?connectTimeout=10000&sslMode=PREFERRED&useCursorFetch=true";
    assertThat(b.jdbcUrl(d, PoolKind.READ_ONLY)).isEqualTo(cursorUrl);
    assertThat(b.jdbcUrl(d, PoolKind.SLOT)).isEqualTo(cursorUrl);
    assertThat(b.readOnlyPool(PoolKind.READ_ONLY)).isTrue();
    assertThat(b.readOnlyPool(PoolKind.OWNER)).isFalse();
    assertThat(b.poolNamePrefix()).isEqualTo("mysql");
    assertThat(b.sessionInitSql(d, PoolKind.OWNER, 0)).contains("STRICT_ALL_TABLES");
    assertThat(b.sessionInitSql(d, PoolKind.READ_ONLY, 0)).contains("ONLY_FULL_GROUP_BY");
  }

  /**
   * 슬롯 풀은 서버 쪽 60초 상한({@code max_execution_time})을 두지 않는다 — 슬롯 스트림의 기한은 스크립트 토큰 만료까지라 60초보다 길 수
   * 있고(Tibero 슬롯은 서버 상한이 없다), 상한은 클라이언트 {@code Deadline} 이 건다. 읽기 풀은 60초 안전망을 그대로 둔다. 나머지 세션 설정은 둘이
   * 같다.
   */
  @Test
  void mysqlSlotInitHasNoServerExecutionCapButReadOnlyKeepsIt() {
    StoreBackend b = StoreBackends.of("MYSQL");
    StoreDescriptor d =
        new StoreDescriptor(
            7L,
            "MYSQL",
            "h",
            3306,
            "GENIA_T7",
            "GENIA_T7",
            new StoreDescriptor.Account("GENIA_T7", "x"),
            null);
    String slot = b.sessionInitSql(d, PoolKind.SLOT, 3);
    String ro = b.sessionInitSql(d, PoolKind.READ_ONLY, 0);
    assertThat(slot).doesNotContain("max_execution_time");
    assertThat(ro).contains("max_execution_time = 60000");
    assertThat(slot).contains("time_zone = '+00:00'").contains("lock_wait_timeout = 30");
    assertThat(slot).contains(MysqlBackend.READ_ONLY_SQL_MODE);
    // 읽기 초기화 = 슬롯 초기화 + 60초 안전망 — 다른 세션 설정이 갈라지지 않는다.
    assertThat(ro).isEqualTo(slot + ", max_execution_time = 60000");
  }
}
