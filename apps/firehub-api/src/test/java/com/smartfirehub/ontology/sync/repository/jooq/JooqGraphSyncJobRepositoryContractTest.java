package com.smartfirehub.ontology.sync.repository.jooq;

import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepositoryContractTest;
import org.springframework.beans.factory.annotation.Autowired;

/** GraphSyncJobRepositoryContractTest 를 jOOQ(PostgreSQL) 구현으로 실행한다(WD-1670). */
class JooqGraphSyncJobRepositoryContractTest extends GraphSyncJobRepositoryContractTest {

  @Autowired private JooqGraphSyncJobRepository repository;

  @Override
  protected GraphSyncJobRepository repository() {
    return repository;
  }
}
