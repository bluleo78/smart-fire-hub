package com.smartfirehub.ontology.tablesync.repository.jooq;

import static com.smartfirehub.jooq.Tables.DATASET;
import static com.smartfirehub.jooq.Tables.SECURITY_LEVEL;

import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncPolicyRepository;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.securitylevel.repository.jooq.JooqDatasetVisibility;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 표 그래프 반영 정책 조회 jOOQ(PostgreSQL) 구현(WD-1833). 규칙은 {@link JooqDatasetVisibility} 의
 * ai_policy·share_policy 술어를 그대로 쓴다. 클래스 레벨 트랜잭션이 테넌트 GUC 를 심는다.
 */
@Repository
@ConditionalOnPostgresPlatformDb
@Transactional(readOnly = true)
class JooqTableGraphSyncPolicyRepository implements TableGraphSyncPolicyRepository {

  private final DSLContext dsl;

  JooqTableGraphSyncPolicyRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  @Override
  public boolean aiAndShareAllowed(long datasetId, long tenantId, ProviderHosting hosting) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(DATASET)
            .join(SECURITY_LEVEL)
            .on(SECURITY_LEVEL.ID.eq(DATASET.SECURITY_LEVEL_ID))
            .where(DATASET.ID.eq(datasetId))
            // RLS 와 별개로 테넌트를 명시한다 — 소유자 커넥션에서 불려도 다른 테넌트 데이터셋을 허용하지 않게.
            .and(DATASET.TENANT_ID.eq(tenantId))
            .and(JooqDatasetVisibility.aiPolicyAllows(SECURITY_LEVEL.AI_POLICY, hosting))
            .and(JooqDatasetVisibility.sharePolicyAllows(SECURITY_LEVEL.SHARE_POLICY)));
  }
}
