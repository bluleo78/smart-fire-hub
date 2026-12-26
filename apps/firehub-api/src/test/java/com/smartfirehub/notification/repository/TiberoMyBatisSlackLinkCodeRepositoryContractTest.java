package com.smartfirehub.notification.repository;

import com.smartfirehub.global.platformdb.tibero.TiberoPlatformLocks;
import com.smartfirehub.notification.repository.mybatis.MyBatisSlackLinkCodeRepository;
import com.smartfirehub.notification.repository.mybatis.SlackLinkCodeMapper;
import com.smartfirehub.support.tibero.TiberoLive;
import com.smartfirehub.support.tibero.TiberoPlatformSchema;
import com.smartfirehub.user.repository.AccessFixtures;
import com.smartfirehub.user.repository.TiberoAccessFixtures;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.TestInstance;

/** SlackLinkCodeRepositoryContractTest 를 MyBatis 구현 + Tibero 실서버로 실행한다(WD-2017). */
@TiberoLive
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class TiberoMyBatisSlackLinkCodeRepositoryContractTest extends SlackLinkCodeRepositoryContractTest {

  private TiberoPlatformSchema poc;
  private SlackLinkCodeRepository repository;

  @BeforeAll
  void startTibero() {
    poc = TiberoPlatformSchema.shared();
    TiberoPlatformLocks locks = new TiberoPlatformLocks(poc.dataSource());
    locks.afterPropertiesSet();
    repository =
        poc.transactional(
            SlackLinkCodeRepository.class,
            new MyBatisSlackLinkCodeRepository(poc.mapper(SlackLinkCodeMapper.class), locks));
  }

  @Override
  protected SlackLinkCodeRepository repository() {
    return repository;
  }

  @Override
  protected AccessFixtures newFixtures() {
    return new TiberoAccessFixtures(poc);
  }
}
