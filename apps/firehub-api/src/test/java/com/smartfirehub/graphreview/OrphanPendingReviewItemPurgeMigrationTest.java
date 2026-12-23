package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PostgresTestContainer;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/**
 * V178 마이그레이션(남은 고아 AI 검수 대기 항목 정리, WD-1819)이 고아 pending 행만 지우는지 확인한다.
 *
 * <p>마이그레이션 SQL 파일을 그대로 읽어, Flyway 와 같은 소유자 계정(RLS 를 받지 않는다)으로 실행한다 — 그래야 다른 테넌트의 고아까지 지워지는 것을 볼 수
 * 있다. 끝에 롤백해 공유 DB 에 흔적을 남기지 않는다.
 */
class OrphanPendingReviewItemPurgeMigrationTest extends IntegrationTestBase {

  private static final String MIGRATION =
      "db/migration/V178__purge_orphan_pending_review_items.sql";

  // 시퀀스(BIGSERIAL)는 양수만 내므로 음수 id 는 실존할 수 없는 고아다.
  private static final long ORPHAN_ID = -1_819_001L;

  @Test
  void purge_removesOnlyOrphanPendingRows_acrossTenants() throws SQLException {
    try (Connection conn = PostgresTestContainer.platformOwnerDataSource().getConnection()) {
      conn.setAutoCommit(false);
      try {
        JdbcTemplate jdbc = new JdbcTemplate(new SingleConnectionDataSource(conn, true));
        long otherTenant =
            jdbc.queryForObject(
                "INSERT INTO tenant (slug, name, status) VALUES ('wd1819-purge', 'wd1819-purge',"
                    + " 'ACTIVE') RETURNING id",
                Long.class);
        long userId =
            jdbc.queryForObject(
                "INSERT INTO \"user\" (username, password, name, email) VALUES ('wd1819purge', 'x',"
                    + " 'T', 'wd1819purge@example.com') RETURNING id",
                Long.class);
        long liveId =
            jdbc.queryForObject(
                "INSERT INTO dataset (name, table_name, storage_type, origin_type, created_by,"
                    + " tenant_id, security_level_id)"
                    + " SELECT 'wd1819-purge-live', 'tbl_wd1819_purge_live', 'TABLE', 'SOURCE', ?, ?,"
                    + " id FROM security_level WHERE tenant_id = ? LIMIT 1 RETURNING id",
                Long.class,
                userId,
                DEFAULT_TEST_TENANT_ID,
                DEFAULT_TEST_TENANT_ID);

        List<Long> removed = new ArrayList<>();
        List<Long> kept = new ArrayList<>();
        for (long tenant : new long[] {DEFAULT_TEST_TENANT_ID, otherTenant}) {
          removed.add(insert(jdbc, tenant, "pending", ORPHAN_ID, "orphan-pending"));
          kept.add(insert(jdbc, tenant, "approved", ORPHAN_ID, "orphan-approved"));
          kept.add(insert(jdbc, tenant, "rejected", ORPHAN_ID, "orphan-rejected"));
          kept.add(insert(jdbc, tenant, "pending", null, "legacy-pending"));
        }
        kept.add(insert(jdbc, DEFAULT_TEST_TENANT_ID, "pending", liveId, "live-pending"));

        ScriptUtils.executeSqlScript(conn, new ClassPathResource(MIGRATION));

        for (Long id : removed) {
          assertThat(exists(jdbc, id)).as("고아 pending %d", id).isFalse();
        }
        for (Long id : kept) {
          assertThat(exists(jdbc, id)).as("남아야 하는 행 %d", id).isTrue();
        }
      } finally {
        conn.rollback();
      }
    }
  }

  private static long insert(
      JdbcTemplate jdbc, long tenantId, String status, Long datasetId, String key) {
    return jdbc.queryForObject(
        "INSERT INTO graph_review_item (tenant_id, item_type, status, dataset_id, signal_type,"
            + " payload, dedupe_key) VALUES (?, 'synonym_merge', ?, ?, 'similarity', '{}'::jsonb, ?)"
            + " RETURNING id",
        Long.class,
        tenantId,
        status,
        datasetId,
        "wd1819|" + key);
  }

  private static boolean exists(JdbcTemplate jdbc, long id) {
    return jdbc.queryForObject(
            "SELECT count(*) FROM graph_review_item WHERE id = ?", Integer.class, id)
        == 1;
  }
}
