package com.smartfirehub.ontology.tablesync.repository.mybatis;

import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepositoryContractTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;

/** TableGraphSyncRepositoryContractTest 를 MyBatis(PostgreSQL) 구현으로 실행한다(WD-1833). */
class MyBatisTableGraphSyncRepositoryContractTest extends TableGraphSyncRepositoryContractTest {

  @Autowired private ApplicationContext applicationContext;

  @Override
  protected TableGraphSyncRepository repository() {
    // MyBatis 구현 빈은 타입 주입 후보가 아니라 이름으로 꺼낸다(트랜잭션 프록시까지 함께 검증).
    return applicationContext.getBean(
        "myBatisTableGraphSyncRepository", TableGraphSyncRepository.class);
  }
}
