package com.smartfirehub.ontology.tablesync.repository;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;

/** 정책 조회 계약을 MyBatis 구현으로 실행한다(WD-1833) — 빈 이름으로 꺼낸다. */
class MyBatisTableGraphSyncPolicyRepositoryContractTest
    extends TableGraphSyncPolicyRepositoryContractTest {

  @Autowired private ApplicationContext applicationContext;

  @Override
  protected TableGraphSyncPolicyRepository repository() {
    return applicationContext.getBean(
        "myBatisTableGraphSyncPolicyRepository", TableGraphSyncPolicyRepository.class);
  }
}
