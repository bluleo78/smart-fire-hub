package com.smartfirehub.dataset.service;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.SqlQueryResponse;
import com.smartfirehub.dataset.exception.SqlQueryException;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트의 데이터셋 화면 SQL({@code /query}) 실서버 시험(WD-1513) — Testcontainers MySQL 8.4 위에서 관문 판정 →
 * {@link DataTableQueryService} 실행이 PG 가 아니라 MySQL 테이블을 읽고, 데이터 변경 SQL 은 MySQL 에 닿기 전에 거부되는지 본다.
 * Docker 가 없으면 클래스째 건너뛴다.
 */
class DataTableQueryServiceMysqlIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final String TABLE = "dq_mysql_orders";

  @Autowired private GuardedSqlExecutor gate;
  @Autowired private DatasetService datasetService;

  private Long userId;
  private Clearance clearance;

  @BeforeAll
  void prepare() {
    userId = TenantRlsTestSupport.insertUser(dsl, "dq-mysql-");
    TenantContext.set(env.tenantId);
    datasetService.createDataset(
        new CreateDatasetRequest(
            "MySQL 질의 주문",
            TABLE,
            null,
            null,
            "TABLE",
            "SOURCE",
            List.of(col("region", "TEXT"), col("qty", "INTEGER")),
            null),
        userId);
    env.dba("INSERT INTO " + env.qualified(TABLE) + " (region, qty) VALUES ('서울', 3), ('부산', 5)");
    clearance = new Clearance(userId, env.tenantId, 2, Set.of(), false, Set.of("dataset:read"));
  }

  @Override
  protected void cleanUpFixtures() {
    deleteDatasetFixtures(userId);
  }

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  private SqlQueryResponse query(String sql, int maxRows) {
    return gate.executeJudgedDatasetQuery(gate.judgeDatasetQuery(clearance, sql), maxRows, t -> {});
  }

  /** SELECT 는 MySQL 에서 읽고, 시스템 컬럼(id·import_id·created_at·_updated_at)은 응답에서 빠진다. */
  @Test
  void select는_MySQL_테이블을_읽고_시스템_컬럼은_뺀다() {
    SqlQueryResponse r = query("SELECT * FROM " + TABLE + " ORDER BY qty", 100);

    assertThat(r.error()).isNull();
    assertThat(r.queryType()).isEqualTo("SELECT");
    assertThat(r.columns()).containsExactly("region", "qty");
    assertThat(r.rows()).extracting(m -> m.get("region")).containsExactly("서울", "부산");
    assertThat(r.affectedRows()).isEqualTo(2);
  }

  /** 상한을 넘으면 잘라서 잘림으로 알리고, 정확히 상한 행이면 잘림이 아니다(WD-2039). */
  @Test
  void 상한을_넘을_때만_잘림이다() {
    String sql = "SELECT * FROM " + TABLE + " ORDER BY qty";

    SqlQueryResponse over = query(sql, 1);
    assertThat(over.rows()).hasSize(1);
    assertThat(over.truncated()).isTrue();

    SqlQueryResponse exact = query(sql, 2);
    assertThat(exact.rows()).hasSize(2);
    assertThat(exact.truncated()).isFalse();
  }

  /** 데이터 변경 SQL 은 MySQL 을 건드리지 않고 거부 문구로 끝난다 — 행은 그대로다. */
  @Test
  void dml은_거부되고_행은_그대로다() {
    for (String sql :
        List.of(
            "DELETE FROM " + TABLE,
            "UPDATE " + TABLE + " SET region = 'x'",
            "INSERT INTO " + TABLE + " (region, qty) VALUES ('x', 1)")) {
      assertThatThrownBy(() -> query(sql, 100))
          .as(sql)
          .isInstanceOf(SqlQueryException.class)
          .hasMessage("MySQL 저장소에서는 SQL 로 데이터를 바꿀 수 없습니다. 행 편집이나 가져오기를 써 주세요.");
    }
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(TABLE))).containsExactly("2");
  }
}
