package com.smartfirehub.notification.repository;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;

/** SlackLinkCodeRepositoryContractTest 를 MyBatis(PostgreSQL) 구현으로 실행한다(WD-2017) — 빈 이름으로 꺼낸다. */
class MyBatisSlackLinkCodeRepositoryContractTest extends SlackLinkCodeRepositoryContractTest {

  @Autowired private ApplicationContext applicationContext;

  @Override
  protected SlackLinkCodeRepository repository() {
    return applicationContext.getBean(
        "myBatisSlackLinkCodeRepository", SlackLinkCodeRepository.class);
  }
}
