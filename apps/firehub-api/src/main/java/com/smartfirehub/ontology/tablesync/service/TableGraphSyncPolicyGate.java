package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncPolicyRepository;
import com.smartfirehub.securitylevel.ai.AiHostingResolver;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 표 데이터를 그래프에 반영해도 되는지의 판정(WD-1833). 사용자가 없으므로 VIEW 없이 <b>등급의 ai_policy 와 share_policy</b>만 본다.
 * 호스팅은 GraphRAG 와 같은 공유 목적 규칙({@link AiHostingResolver#forShare()})이다.
 *
 * <p>판정을 캐시하지 않는다 — 호출자가 행을 보낼 때마다 다시 불러 도중의 등급·호스팅 변경을 반영한다. 배경 스레드에서 불리므로 메서드 트랜잭션으로 RLS GUC 를
 * 세우고, 테넌트 문맥이 없으면 예외로 끝낸다.
 */
@Service
@RequiredArgsConstructor
public class TableGraphSyncPolicyGate {

  private final TableGraphSyncPolicyRepository policyRepository;
  private final AiHostingResolver hostingResolver;

  /** AI 사용과 공유를 모두 허용하면 true. 데이터셋이 없으면 false(fail-closed). */
  @Transactional(readOnly = true)
  public boolean allowed(long datasetId) {
    long tenantId = TenantContext.require("표 그래프 반영 정책 판정");
    return policyRepository.aiAndShareAllowed(datasetId, tenantId, hostingResolver.forShare());
  }
}
