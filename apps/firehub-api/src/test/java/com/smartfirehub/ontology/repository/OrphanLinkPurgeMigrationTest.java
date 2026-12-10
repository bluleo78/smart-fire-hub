package com.smartfirehub.ontology.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * V175 마이그레이션(남은 온톨로지 연결·매핑 고아 행 정리, WD-1329)이 고아 행만 지우는지 확인한다.
 *
 * <p>마이그레이션 SQL 파일을 그대로 읽어 실행한다 — 시험용 사본을 따로 두면 파일이 바뀌어도 시험이 모르기 때문이다. 테이블은 RLS 가 걸려 있어 기본 테넌트 트랜잭션
 * 안에서 넣고·읽고·지우며, 마지막에 롤백해 공유 DB 에 흔적을 남기지 않는다.
 */
class OrphanLinkPurgeMigrationTest extends IntegrationTestBase {

  private static final String MIGRATION =
      "db/migration/V175__purge_orphan_dataset_ontology_links.sql";

  // 이 테스트 전용 고아 dataset_id — 음수라 데이터셋이 될 수 없고, 다른 테스트의 픽스처 id 와 겹치지 않는 값이다.
  private static final long ORPHAN_ID = -1_329_001L;

  @Autowired private DSLContext dsl;

  // raw dsl 은 GUC(app.tenant_id) 가 트랜잭션 시작에만 주입되므로 트랜잭션 안에서 돌린다.
  @Autowired private TransactionTemplate tx;

  @Test
  void purge_removesOnlyOrphans() {
    Long createdBy = TenantRlsTestSupport.insertUser(dsl, "orphanpurge");
    try {
      // 픽스처 삽입 → 마이그레이션 실행 → 단언을 한 트랜잭션 안에서 하고 끝에 롤백한다. 마이그레이션의 정리 문장은 공유 테스트 DB 의
      // 모든 고아 행(다른 테스트가 남긴 픽스처 포함)을 지우므로, 커밋하면 다른 테스트의 데이터에 흔적을 남긴다. 롤백하면 이 테스트의 삽입과
      // 정리 모두 사라져 별도 정리도 필요 없다.
      TenantContext.runScoped(
          DEFAULT_TEST_TENANT_ID,
          () ->
              tx.executeWithoutResult(
                  status -> {
                    status.setRollbackOnly();
                    long liveId = insertLiveDataset(createdBy);
                    // 시퀀스(BIGSERIAL)는 양수만 내므로 음수 id 는 실존할 수 없다 — 시퀀스가 얼마나 자랐든 고아가 보장된다.
                    // 다른 테스트가 쓰는 임의 id(-1 등)와 겹치지 않도록 이 이슈 전용 값을 쓴다.
                    long orphanId = ORPHAN_ID;
                    seedLinks(liveId);
                    seedLinks(orphanId);

                    // 마이그레이션 SQL 을 파일 그대로 실행한다.
                    dsl.connection(
                        conn ->
                            ScriptUtils.executeSqlScript(conn, new ClassPathResource(MIGRATION)));

                    // 이 테스트가 넣은 행만 단언한다 — 마이그레이션은 공유 DB 의 다른 고아 행도 지우지만(롤백되므로 영향 없음) 그건 보지 않는다.
                    // 고아만 사라지고 살아 있는 쌍은 남아야 한다.
                    assertThat(count("dataset_ontology", liveId)).isEqualTo(1);
                    assertThat(count("dataset_mapping", liveId)).isEqualTo(1);
                    assertThat(count("dataset_ontology", orphanId)).isZero();
                    assertThat(count("dataset_mapping", orphanId)).isZero();
                  }));
    } finally {
      TenantRlsTestSupport.deleteUser(dsl, createdBy);
    }
  }

  /** 살아 있는 데이터셋 1건을 직접 넣고 id 를 돌려준다. */
  private long insertLiveDataset(Long createdBy) {
    return dsl.insertInto(table(name("dataset")))
        .set(field(name("name"), String.class), "orphan-purge-live")
        .set(field(name("table_name"), String.class), "tbl_orphan_purge_live")
        .set(field(name("storage_type"), String.class), "TABLE")
        .set(field(name("origin_type"), String.class), "SOURCE")
        .set(field(name("created_by"), Long.class), createdBy)
        .returning(field(name("id"), Long.class))
        .fetchOne()
        .get(field(name("id"), Long.class));
  }

  /** 주어진 dataset_id 로 연결·매핑 행을 하나씩 넣는다(FK 가 없어 데이터셋이 없어도 들어간다). */
  private void seedLinks(long datasetId) {
    dsl.execute(
        "INSERT INTO dataset_ontology (dataset_id, ontology_id, bound_by) VALUES (?, 1, 42)",
        datasetId);
    dsl.execute(
        "INSERT INTO dataset_mapping (dataset_id, ontology_id, spec) VALUES (?, 1, '{}'::jsonb)",
        datasetId);
  }

  /** 지정한 테이블에서 dataset_id 에 해당하는 행 수 — 호출자의 진행 중인 트랜잭션 안에서 센다(커밋 전 변경을 봐야 한다). */
  private int count(String table, long datasetId) {
    return dsl.fetchCount(table(name(table)), field(name("dataset_id"), Long.class).eq(datasetId));
  }
}
