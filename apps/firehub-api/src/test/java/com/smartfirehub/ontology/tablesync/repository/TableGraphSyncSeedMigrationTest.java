package com.smartfirehub.ontology.tablesync.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PostgresTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * V179 의 시드(활성 매핑 데이터셋을 작업 표에 넣기, WD-1833)를 확인한다.
 *
 * <p>마이그레이션 파일에서 INSERT 문장을 그대로 읽어 실행한다(DDL 은 앱 계정 권한 밖이라 시드 문장만). 한 트랜잭션 안에서 넣고 확인한 뒤 롤백해 공유 DB 에
 * 흔적을 남기지 않는다.
 */
class TableGraphSyncSeedMigrationTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private TransactionTemplate tx;

  /** 파일의 시드 문장 — INSERT INTO table_graph_sync 부터 첫 세미콜론까지. */
  private static String seedSql() {
    try {
      String sql =
          new ClassPathResource("db/migration/V179__table_graph_sync.sql")
              .getContentAsString(StandardCharsets.UTF_8);
      int from = sql.indexOf("INSERT INTO table_graph_sync");
      assertThat(from).isNotNegative();
      return sql.substring(from, sql.indexOf(';', from));
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  @Test
  void 시드는_활성_매핑_데이터셋만_즉시_대기로_넣고_다시_돌려도_안전하다() {
    Long createdBy = TenantRlsTestSupport.insertUser(dsl, "tablesyncseed");
    try {
      TenantContext.runScoped(
          DEFAULT_TEST_TENANT_ID,
          () ->
              tx.executeWithoutResult(
                  status -> {
                    status.setRollbackOnly();
                    long active = insertDataset(createdBy, "active");
                    long draft = insertDataset(createdBy, "draft");

                    dsl.execute(seedSql());
                    dsl.execute(seedSql());

                    var rows =
                        dsl.fetch(
                            "select status, generation, attempt_count, last_synced_at,"
                                + " next_attempt_at <= now() as due"
                                + " from table_graph_sync where dataset_id = ?",
                            active);
                    assertThat(rows).hasSize(1);
                    assertThat(rows.get(0).get("status", String.class)).isEqualTo("PENDING");
                    assertThat(rows.get(0).get("generation", Long.class)).isEqualTo(1L);
                    assertThat(rows.get(0).get("attempt_count", Integer.class)).isZero();
                    assertThat(rows.get(0).get("last_synced_at")).isNull();
                    assertThat(rows.get(0).get("due", Boolean.class)).isTrue();
                    assertThat(
                            dsl.fetch("select 1 from table_graph_sync where dataset_id = ?", draft))
                        .isEmpty();
                  }));
    } finally {
      TenantRlsTestSupport.deleteUser(dsl, createdBy);
    }
  }

  /** Flyway 와 같은 조건(소유자 연결 — RLS 없음·테넌트 GUC 없음)에서, 시드 행의 tenant_id 가 데이터셋의 것인지 본다. */
  @Test
  void 시드는_데이터셋의_tenant_id_로_모든_테넌트를_넣는다() throws Exception {
    Long createdBy = TenantRlsTestSupport.insertUser(dsl, "tablesyncseed2");
    long otherTenant = TenantRlsTestSupport.createActiveTenant(dsl, "tgs-seed");
    try (Connection connection = PostgresTestContainer.platformOwnerDataSource().getConnection()) {
      connection.setAutoCommit(false);
      try {
        DSLContext owner = DSL.using(connection, SQLDialect.POSTGRES);
        long mine = insertDataset(owner, DEFAULT_TEST_TENANT_ID, createdBy);
        long theirs = insertDataset(owner, otherTenant, createdBy);

        owner.execute(seedSql());

        assertThat(tenantOf(owner, mine)).isEqualTo(DEFAULT_TEST_TENANT_ID);
        assertThat(tenantOf(owner, theirs)).isEqualTo(otherTenant);
      } finally {
        connection.rollback();
      }
    } finally {
      TenantRlsTestSupport.deleteTenants(dsl, otherTenant);
      TenantRlsTestSupport.deleteUser(dsl, createdBy);
    }
  }

  private static Long tenantOf(DSLContext owner, long datasetId) {
    return owner
        .fetchSingle("select tenant_id from table_graph_sync where dataset_id = ?", datasetId)
        .get(0, Long.class);
  }

  /** 소유자 연결에서 그 테넌트의 데이터셋·온톨로지·활성 매핑을 넣고 데이터셋 id 를 돌려준다. */
  private static long insertDataset(DSLContext owner, long tenantId, Long createdBy) {
    String table = "tbl_seed_" + TenantRlsTestSupport.nextTenantId();
    owner.execute("select set_config('app.tenant_id', ?, true)", String.valueOf(tenantId));
    long ontology =
        (Long)
            owner.fetchValue(
                "insert into ontology (tenant_id, domain, status) values (?, ?, 'active')"
                    + " returning id",
                tenantId,
                table);
    long id =
        (Long)
            owner.fetchValue(
                "insert into dataset (tenant_id, name, table_name, storage_type, origin_type,"
                    + " created_by) values (?, ?, ?, 'TABLE', 'SOURCE', ?) returning id",
                tenantId,
                table,
                table,
                createdBy);
    owner.execute(
        "insert into dataset_mapping (tenant_id, dataset_id, ontology_id, spec, status)"
            + " values (?, ?, ?, '{}'::jsonb, 'active')",
        tenantId,
        id,
        ontology);
    // 시드는 GUC 없이 돈다 — tenant_id 를 문장이 명시하지 않으면 NOT NULL 위반이 된다.
    owner.execute("select set_config('app.tenant_id', '', true)");
    return id;
  }

  /** 지정한 매핑 상태를 가진 데이터셋을 넣고 id 를 돌려준다. */
  private long insertDataset(Long createdBy, String mappingStatus) {
    String table = "tbl_seed_" + TenantRlsTestSupport.nextTenantId() + "_" + mappingStatus;
    long id =
        (Long)
            dsl.fetchValue(
                "insert into dataset (name, table_name, storage_type, origin_type, created_by)"
                    + " values (?, ?, 'TABLE', 'SOURCE', ?) returning id",
                table,
                table,
                createdBy);
    dsl.execute(
        "insert into dataset_mapping (dataset_id, ontology_id, spec, status)"
            + " values (?, 1, '{}'::jsonb, ?)",
        id,
        mappingStatus);
    return id;
  }
}
