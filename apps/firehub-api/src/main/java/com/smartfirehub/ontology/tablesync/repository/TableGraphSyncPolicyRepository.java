package com.smartfirehub.ontology.tablesync.repository;

import com.smartfirehub.securitylevel.access.ProviderHosting;

/**
 * 표 그래프 반영의 등급 정책 조회(WD-1833) — 구현은 jOOQ(PostgreSQL)·MyBatis(Tibero 플랫폼 DB) 두 벌이다. 트랜잭션·테넌트 문맥은
 * {@code TableGraphSyncPolicyGate} 가 세운다.
 */
public interface TableGraphSyncPolicyRepository {

  /**
   * 데이터셋이 이 테넌트에 있고 등급이 주어진 호스팅으로의 AI 전송(ai_policy)과 공유(share_policy)를 모두 허용하는가. 데이터셋이 없으면 false.
   * 호스팅 null 은 외부다.
   */
  boolean aiAndShareAllowed(long datasetId, long tenantId, ProviderHosting hosting);
}
