package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dbexecutor.sql.TiberoSqlGuard;
import org.junit.jupiter.api.Test;

/** 실행 경로가 백엔드에 맡기는 값 — 컬럼 탐지 감싸기·컬럼 이름·선행 문장·표시 이름(WD-1515 Task 4). */
class StoreBackendRunShapeTest {

  private static final StoreBackend TIBERO = StoreBackends.of("TIBERO");
  private static final StoreBackend MYSQL = StoreBackends.of("MYSQL");

  /** Tibero 감싸기 문장은 한 글자도 바뀌지 않는다(별칭 없음). */
  @Test
  void probeSql_tiberoIsUnchanged() {
    assertThat(TIBERO.probeSql("SELECT 1 FROM DUAL"))
        .isEqualTo("SELECT * FROM (\nSELECT 1 FROM DUAL\n) WHERE 1 = 0");
  }

  /** MySQL 은 파생 테이블 별칭이 필수다(없으면 1248). 끝이 {@code --} 주석이어도 닫는 괄호가 먹히지 않게 개행으로 감싼다. */
  @Test
  void probeSql_mysqlHasDerivedTableAlias() {
    assertThat(MYSQL.probeSql("SELECT 1 -- c"))
        .isEqualTo("SELECT * FROM (\nSELECT 1 -- c\n) AS probe__ WHERE 1 = 0");
  }

  @Test
  void columnName_tiberoFoldsUpperCaseMysqlKeepsAsWritten() {
    assertThat(TIBERO.columnName("ABC")).isEqualTo("abc");
    assertThat(TIBERO.columnName("Abc")).isEqualTo("Abc");
    assertThat(MYSQL.columnName("ABC")).isEqualTo("ABC");
    assertThat(MYSQL.columnName("Abc")).isEqualTo("Abc");
  }

  @Test
  void preStatements_bothAccept() {
    assertThat(TIBERO.supportsPreStatements()).isTrue();
    // WD-1516: MySQL 도 정확한 DELETE 한 형태만 받는다(모양 검증은 preStatementLock).
    assertThat(MYSQL.supportsPreStatements()).isTrue();
  }

  @Test
  void displayName_isPerBackend() {
    assertThat(TIBERO.displayName()).isEqualTo("Tibero");
    assertThat(MYSQL.displayName()).isEqualTo("MySQL");
  }

  /**
   * 외부 스키마 검사: Tibero 는 SYS 류 호출, MySQL 은 시스템·남의 스키마 한정자(상세는 MysqlForeignSchemaTest). 한정 없는 질의는 둘 다
   * 통과.
   */
  @Test
  void foreignSchemaCheck_perBackend() {
    String sql = "SELECT OTHER_SCHEMA.F(1) FROM DUAL";
    assertThatThrownBy(() -> TIBERO.requireNoForeignSchemaCalls(sql, "GENIA_T5"))
        .isInstanceOf(TiberoSqlGuard.Rejected.class);
    assertThatCode(() -> MYSQL.requireNoForeignSchemaCalls("SELECT 1", "GENIA_T5"))
        .doesNotThrowAnyException();
  }
}
