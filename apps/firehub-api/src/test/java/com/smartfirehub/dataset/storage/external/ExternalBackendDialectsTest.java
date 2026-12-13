package com.smartfirehub.dataset.storage.external;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.mysql.MysqlAccountPlan;
import com.smartfirehub.dataset.storage.tibero.TiberoAccountPlan;
import com.smartfirehub.dataset.storage.tibero.TiberoDialect;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** 백엔드 방언·계정 계획 조회(WD-1510) — Tibero 값이 기존 하드코딩과 한 글자도 다르지 않은지 고정한다. */
class ExternalBackendDialectsTest {

  @Test
  void tibero_valuesMatchFormerHardcodedConstants() {
    ExternalBackendDialect d = ExternalBackendDialects.of(DataStoreBackend.TIBERO);

    assertThat(d.backend()).isEqualTo(DataStoreBackend.TIBERO);
    assertThat(d.jdbcUrl("h", 8629, "tibero")).isEqualTo("jdbc:tibero:thin:@h:8629:tibero");
    assertThat(d.driverClassName()).isEqualTo(TiberoDialect.DRIVER_CLASS);
    assertThat(d.driverMissingMessage()).isEqualTo("Tibero JDBC 드라이버가 설치되지 않았습니다");
    assertThat(d.validationQuery()).isEqualTo(TiberoDialect.VALIDATION_QUERY);
    assertThat(d.sessionInitSql()).isEqualTo(TiberoDialect.SESSION_INIT_SQL);
    assertThat(d.poolNamePrefix()).isEqualTo("tibero");
    assertThat(d.displayName()).isEqualTo("Tibero");
    assertThat(d.requiredDbaPrivileges())
        .containsExactly("CREATE USER", "ALTER USER", "DROP USER", "GRANT ANY PRIVILEGE");
    assertThat(d.connectivitySql()).isEqualTo("SELECT 1 FROM DUAL");
    assertThat(d.useSchemaSql("GENIA_T5"))
        .isEqualTo(Optional.of("ALTER SESSION SET CURRENT_SCHEMA = \"GENIA_T5\""));
    assertThat(d.errorTranslator()).isNotNull();
    // DBA 접속 database·소유 접속 database 는 Tibero 에서 요청 값(SID) 그대로다.
    assertThat(d.adminDatabase("tibero")).isEqualTo("tibero");
    assertThat(d.ownerConnectDatabase("tibero", "GENIA_T5")).isEqualTo("tibero");
  }

  @Test
  void postgresql_isNotExternalBackend() {
    assertThatThrownBy(() -> ExternalBackendDialects.of(DataStoreBackend.POSTGRESQL))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("외부 저장소 백엔드가 아닙니다");
  }

  @Test
  void mysql_wired() {
    ExternalBackendDialect d = ExternalBackendDialects.of(DataStoreBackend.MYSQL);

    assertThat(d.backend()).isEqualTo(DataStoreBackend.MYSQL);
    assertThat(d.displayName()).isEqualTo("MySQL");
    // MySQL 은 DBA 에게 서버만(빈 database), 소유 계정에게는 소유 스키마 이름을 돌려준다.
    assertThat(d.adminDatabase("mysql")).isEmpty();
    assertThat(d.ownerConnectDatabase("mysql", "GENIA_T5")).isEqualTo("GENIA_T5");
  }

  @Test
  void queryTimeoutSeconds_isTen() {
    assertThat(ExternalBackendDialects.QUERY_TIMEOUT_SECONDS).isEqualTo(10);
  }

  @Test
  void loadDriver_presentClassIsNull_missingClassIsError() {
    assertThat(ExternalBackendDialects.loadDriver("java.lang.String")).isNull();
    assertThat(ExternalBackendDialects.loadDriver("com.smartfirehub.test.NoSuchDriver"))
        .isNotNull();
  }

  @Test
  void accountPlans_generatePerBackend_postgresRejected() {
    ExternalAccountPlan plan =
        ExternalAccountPlans.generate(
            DataStoreBackend.TIBERO, 5L, null, new DataStorePasswordGenerator());

    assertThat(plan).isInstanceOf(TiberoAccountPlan.class);
    assertThat(plan.schemaName()).isEqualTo("GENIA_T5");
    assertThat(plan.tablespace()).isEqualTo("USR");
    assertThat(
            ExternalAccountPlans.generate(
                DataStoreBackend.MYSQL, 5L, null, new DataStorePasswordGenerator()))
        .isInstanceOf(MysqlAccountPlan.class);
    assertThatThrownBy(
            () ->
                ExternalAccountPlans.generate(
                    DataStoreBackend.POSTGRESQL, 5L, null, new DataStorePasswordGenerator()))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
