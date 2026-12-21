package com.smartfirehub.ontology.sync.repository.mybatis;

import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepositoryContractTest;
import com.smartfirehub.support.tibero.TiberoLive;
import com.smartfirehub.support.tibero.TiberoPlatformSchema;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.TestInstance;

/**
 * GraphSyncJobRepositoryContractTest 를 MyBatis 구현 + Tibero 실서버로 실행한다(WD-1670).
 *
 * <p>게이트·준비 방식은 {@code TiberoMyBatisNotificationOutboxRepositoryContractTest} 와 같다. 리포지토리는 런타임 계정 +
 * DBMS_RLS 위에서 돌고, 픽스처(테넌트·온톨로지·정리·원시 조회·시각 바꾸기)는 정책을 우회하는 소유자 계정({@code poc.jdbc()})으로 한다. 시각 열은
 * UTC 벽시계 TIMESTAMP 라 읽을 때 UTC 로 해석한다. 로컬에는 Tibero 접속 정보가 없어 CI·Tibero 환경에서만 돈다.
 */
@TiberoLive
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class TiberoMyBatisGraphSyncJobRepositoryContractTest extends GraphSyncJobRepositoryContractTest {

  private TiberoPlatformSchema poc;
  private GraphSyncJobRepository repository;

  @BeforeAll
  void startTibero() {
    poc = TiberoPlatformSchema.shared();
    repository =
        poc.transactional(
            GraphSyncJobRepository.class,
            new MyBatisGraphSyncJobRepository(poc.mapper(GraphSyncJobMapper.class)));
  }

  @Override
  protected GraphSyncJobRepository repository() {
    return repository;
  }

  @Override
  protected long createTenant(String slugPrefix) {
    // 공유 서버의 다른 행과 id 가 겹치면 새 난수로 다시 시도한다(WD-736).
    return poc.insertTenantWithRandomId(slugPrefix);
  }

  @Override
  protected void cleanupTenant(long id) {
    poc.jdbc().update("DELETE FROM graph_sync_job WHERE tenant_id = ?", id);
    poc.jdbc().update("DELETE FROM ontology WHERE tenant_id = ?", id);
    poc.jdbc().update("DELETE FROM tenant WHERE id = ?", id);
  }

  @Override
  protected long createOntology(long forTenant, String domain) {
    return poc.insertReturningId(
        "INSERT INTO ontology (tenant_id, domain) VALUES (?, ?)", forTenant, domain);
  }

  @Override
  protected RawJob rawJob(long forTenant, long forOntology, String kind, long targetId) {
    var rows =
        poc.jdbc()
            .query(
                "SELECT tenant_id, status, attempt_count, next_attempt_at, last_error,"
                    + " last_error_at, claimed_at, claimed_by, claimed_generation, generation,"
                    + " requested_by_user_id, kind, old_name, subject_type_id, object_type_id"
                    + " FROM graph_sync_job"
                    + " WHERE ontology_id = ? AND kind = ? AND target_id = ?",
                (rs, i) ->
                    new RawJob(
                        rs.getLong("tenant_id"),
                        rs.getString("status"),
                        rs.getInt("attempt_count"),
                        utc(rs.getTimestamp("next_attempt_at")),
                        rs.getString("last_error"),
                        utc(rs.getTimestamp("last_error_at")),
                        utc(rs.getTimestamp("claimed_at")),
                        rs.getString("claimed_by"),
                        nullableLong(rs, "claimed_generation"),
                        rs.getLong("generation"),
                        nullableLong(rs, "requested_by_user_id"),
                        rs.getString("kind"),
                        rs.getString("old_name"),
                        nullableLong(rs, "subject_type_id"),
                        nullableLong(rs, "object_type_id")),
                forOntology,
                kind,
                targetId);
    return rows.isEmpty() ? null : rows.get(0);
  }

  @Override
  protected void backdateClaim(long forOntology, long typeId, Instant claimedAt) {
    poc.jdbc()
        .update(
            "UPDATE graph_sync_job SET claimed_at = ? WHERE ontology_id = ? AND kind = 'ENTITY_TYPE' AND target_id = ?",
            Timestamp.valueOf(LocalDateTime.ofInstant(claimedAt, ZoneOffset.UTC)),
            forOntology,
            typeId);
  }

  /** UTC 벽시계 TIMESTAMP → Instant. null 이면 null. */
  private static Instant utc(Timestamp ts) {
    return ts == null ? null : ts.toLocalDateTime().toInstant(ZoneOffset.UTC);
  }

  private static Long nullableLong(java.sql.ResultSet rs, String column)
      throws java.sql.SQLException {
    long v = rs.getLong(column);
    return rs.wasNull() ? null : v;
  }
}
