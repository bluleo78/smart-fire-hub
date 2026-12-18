package com.smartfirehub.analytics.service;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.analytics.dto.SchemaInfoResponse;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.NormalizedSql;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트의 분석 실행·스키마 정보 시험(WD-1513) — 실제 Spring 컨텍스트와 Testcontainers MySQL 8.4 위에서, 분석 SQL 이 PG 가 아니라 MySQL
 * 테이블을 읽는지와 스키마 정보가 데이터셋 메타 기준·방언 {@code MYSQL} 인지 본다. Docker 가 없으면 클래스째 건너뛴다.
 */
class AnalyticsQueryExecutionServiceMysqlIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final String TABLE = "an_mysql_orders";

  @Autowired private AnalyticsQueryExecutionService executionService;
  @Autowired private DatasetService datasetService;

  private Long userId;
  private Long datasetId;

  @BeforeAll
  void prepare() {
    userId = TenantRlsTestSupport.insertUser(dsl, "an-mysql-");
    TenantContext.set(env.tenantId);
    datasetId =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "MySQL 주문",
                    TABLE,
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(col("region", "TEXT"), col("qty", "INTEGER")),
                    null),
                userId)
            .id();
    env.dba(
        "INSERT INTO " + env.qualified(TABLE) + " (region, qty) VALUES ('서울', 3), ('부산', 5)");
  }

  @Override
  protected void cleanUpFixtures() {
    deleteDatasetFixtures(userId);
  }

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  /** 실행 서비스의 정규화 진입(관문이 PG 트랜잭션 서비스로 넘기는 오버로드)도 MySQL 로 가는 방어선을 지킨다. */
  @Test
  void execute는_PG가_아니라_MySQL_테이블을_읽는다() {
    String sql = "SELECT region, qty FROM " + env.qualified(TABLE) + " ORDER BY qty";

    AnalyticsQueryResponse r = executionService.execute(NormalizedSql.of(sql), 100, true);

    assertThat(r.error()).isNull();
    assertThat(r.queryType()).isEqualTo("SELECT");
    assertThat(r.columns()).containsExactly("region", "qty");
    assertThat(r.rows()).extracting(m -> m.get("region")).containsExactly("서울", "부산");
    assertThat(r.affectedRows()).isEqualTo(2);
    assertThat(r.truncated()).isFalse();
  }

  @Test
  void executeOnMysql은_같은_응답_모양이고_잘림을_알린다() {
    String sql = "SELECT region FROM " + env.qualified(TABLE) + " ORDER BY qty";

    AnalyticsQueryResponse r = executionService.executeOnMysql(NormalizedSql.of(sql), 1);

    assertThat(r.error()).isNull();
    assertThat(r.rows()).hasSize(1);
    assertThat(r.truncated()).isTrue();
    assertThat(r.totalRows()).isEqualTo(1);
  }

  @Test
  void executeOnMysql_조회가_아니면_200_error() {
    AnalyticsQueryResponse r =
        executionService.executeOnMysql(
            NormalizedSql.of("DELETE FROM " + env.qualified(TABLE)), 100);

    assertThat(r.error()).isNotNull();
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(TABLE))).containsExactly("2");
  }

  @Test
  void 스키마_정보는_MYSQL_방언과_테넌트_database와_메타_기준_테이블() {
    SchemaInfoResponse info = executionService.getSchemaInfo(null, DatasetVisibility.UNRESTRICTED);

    assertThat(info.dialect()).isEqualTo("MYSQL");
    assertThat(info.schema()).isEqualTo(env.schema);
    assertThat(info.tables()).extracting(SchemaInfoResponse.TableInfo::tableName).contains(TABLE);
    SchemaInfoResponse.TableInfo table =
        info.tables().stream().filter(t -> TABLE.equals(t.tableName())).findFirst().orElseThrow();
    assertThat(table.datasetId()).isEqualTo(datasetId);
    assertThat(table.columns())
        .extracting(SchemaInfoResponse.ColumnInfo::columnName)
        .containsExactly("region", "qty");

    // 빈 id 목록은 빈 응답이지만 방언·스키마는 그대로 싣는다.
    SchemaInfoResponse empty = executionService.getSchemaInfo(List.of(), DatasetVisibility.UNRESTRICTED);
    assertThat(empty.tables()).isEmpty();
    assertThat(empty.dialect()).isEqualTo("MYSQL");
    assertThat(empty.schema()).isEqualTo(env.schema);
  }
}
