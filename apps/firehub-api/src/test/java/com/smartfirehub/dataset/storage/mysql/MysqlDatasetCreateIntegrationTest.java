package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트의 데이터셋 생성 API 시험(WD-1511 Task 5) — 실제 Spring 컨텍스트와 Testcontainers MySQL 8.4 위에서 {@link
 * DatasetService#createDataset} 이 끝까지 도는지 본다.
 *
 * <p>생성 끝에서 {@code getDatasetById} 가 행 수를 세려고 행 저장소를 찾는다. MySQL 행 저장소가 없으면 그 조회가 500 으로 실패하고 롤백이 방금
 * 만든 테이블을 지웠다 — 그 회귀를 막는다. 물리 확인은 시험 대상 코드가 아니라 DBA 접속({@link MysqlTestContainer#openDba})으로 해 둘이
 * 독립적이다. Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlDatasetCreateIntegrationTest extends MysqlTenantIntegrationTestBase {

  @Autowired private DatasetService datasetService;

  /** 데이터셋 생성자로 쓰는 시험 사용자(dataset.created_by 가 NOT NULL). */
  private Long userId;

  @BeforeAll
  void prepare() {
    userId = TenantRlsTestSupport.insertUser(dsl, "mysql-create-");
  }

  @Override
  protected void cleanUpFixtures() {
    deleteDatasetFixtures(userId);
  }

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  private CreateDatasetRequest request(String tableName, List<DatasetColumnRequest> columns) {
    return new CreateDatasetRequest(
        "이름 " + tableName, tableName, null, null, "TABLE", "SOURCE", columns, null);
  }

  /** 이 테넌트의 dataset 메타 행 수(테이블 이름 기준). */
  private int datasetRows(String table) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.fetchCount(
                table(name("dataset")), field(name("table_name"), String.class).eq(table)));
  }

  @Test
  void MySQL_테넌트에서_데이터셋_생성이_끝까지_돈다() {
    String table = "mysql_create_ok";

    DatasetDetailResponse created =
        datasetService.createDataset(
            request(table, List.of(col("title", "TEXT"), col("qty", "INTEGER"))), userId);

    assertThat(created.tableName()).isEqualTo(table);
    assertThat(created.rowCount()).isZero();
    assertThat(created.columns()).extracting("columnName").contains("title", "qty");
    assertThat(env.tableExists(table)).isTrue();
    assertThat(datasetRows(table)).isEqualTo(1);
  }

  @Test
  void GEOMETRY_컬럼은_422_이고_테이블과_메타_행이_남지_않는다() {
    String table = "mysql_create_geo";

    assertThatThrownBy(
            () ->
                datasetService.createDataset(
                    request(table, List.of(col("title", "TEXT"), col("shape", "GEOMETRY"))),
                    userId))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class)
        .hasFieldOrPropertyWithValue("code", DataStoreFeatureUnsupportedException.CODE);

    assertThat(env.tableExists(table)).isFalse();
    assertThat(datasetRows(table)).isZero();
  }
}
