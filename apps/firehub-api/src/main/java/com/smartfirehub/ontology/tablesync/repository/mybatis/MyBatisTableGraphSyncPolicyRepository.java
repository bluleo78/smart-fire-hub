package com.smartfirehub.ontology.tablesync.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepository;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncPolicyRepository;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.securitylevel.repository.mybatis.MyBatisDatasetVisibility;
import org.springframework.transaction.annotation.Transactional;

/** 표 그래프 반영 정책 조회 MyBatis 구현(WD-1833) — jOOQ 구현과 같은 의미다. 클래스 레벨 트랜잭션이 테넌트 GUC 를 심는다. */
@PlatformMyBatisRepository
@Transactional(readOnly = true)
public class MyBatisTableGraphSyncPolicyRepository implements TableGraphSyncPolicyRepository {

  private final TableGraphSyncPolicyMapper mapper;

  public MyBatisTableGraphSyncPolicyRepository(TableGraphSyncPolicyMapper mapper) {
    this.mapper = mapper;
  }

  @Override
  public boolean aiAndShareAllowed(long datasetId, long tenantId, ProviderHosting hosting) {
    return mapper.countAllowed(
            datasetId,
            tenantId,
            MyBatisDatasetVisibility.aiPolicyValues(hosting),
            LevelPolicy.SharePolicy.ALLOW.name())
        > 0;
  }
}
