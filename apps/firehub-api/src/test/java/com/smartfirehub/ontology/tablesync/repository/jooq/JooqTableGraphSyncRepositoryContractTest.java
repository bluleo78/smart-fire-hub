package com.smartfirehub.ontology.tablesync.repository.jooq;

import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepositoryContractTest;
import org.springframework.beans.factory.annotation.Autowired;

/** TableGraphSyncRepositoryContractTest 를 jOOQ(PostgreSQL) 구현으로 실행한다(WD-1833). */
class JooqTableGraphSyncRepositoryContractTest extends TableGraphSyncRepositoryContractTest {

  @Autowired private JooqTableGraphSyncRepository repository;

  @Override
  protected TableGraphSyncRepository repository() {
    return repository;
  }
}
