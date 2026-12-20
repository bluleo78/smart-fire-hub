package com.smartfirehub.ontology.sync.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.platformdb.PlatformDbErrors;
import com.smartfirehub.global.platformdb.PlatformTenantSession;
import com.smartfirehub.global.platformdb.mybatis.MyBatisPlatformConfig;
import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepositoryRegistrar;
import com.smartfirehub.global.platformdb.tibero.TiberoPlatformDbErrors;
import com.smartfirehub.ontology.sync.repository.mybatis.MyBatisGraphSyncJobRepository;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.SQLException;
import javax.sql.DataSource;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.aop.support.AopUtils;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Tibero 설치본({@code firehub.platform-db.type=tibero})에서 그래프 반영 작업 저장소 빈이 MyBatis 구현으로 뽑히는지
 * 본다(WD-1670).
 *
 * <p>왜: jOOQ 구현은 PG 운영에서만 빈이어야 하고(@ConditionalOnPostgresPlatformDb), Tibero 에서는 MyBatis 구현 하나만 주입
 * 후보여야 한다. 둘이 함께 있을 때 Tibero 컨텍스트가 실제로 MyBatis 쪽을 주입하는지 {@code NotificationOutboxTiberoWiringTest}
 * 와 같은 방식으로 본다. 실 DB 없이 제품명만 "Tibero" 로 답하는 DataSource 로 도는 가벼운 컨텍스트다.
 */
class GraphSyncJobTiberoWiringTest {

  /** 운영과 같은 컴포넌트 스캔으로 jOOQ 구현을 후보에 올린다 — Tibero 에서는 조건이 빼야 한다. */
  @Configuration(proxyBeanMethods = false)
  @ComponentScan("com.smartfirehub.ontology.sync.repository.jooq")
  static class JooqGraphSyncRepositoriesScan {}

  private final ApplicationContextRunner runner =
      new ApplicationContextRunner()
          .withUserConfiguration(MyBatisPlatformConfig.class, JooqGraphSyncRepositoriesScan.class)
          .withBean(DataSource.class, GraphSyncJobTiberoWiringTest::tiberoDataSource)
          .withBean(PlatformDbErrors.class, TiberoPlatformDbErrors::new)
          .withBean(PlatformTenantSession.class, () -> mock(PlatformTenantSession.class))
          .withBean(PlatformTransactionManager.class, () -> mock(PlatformTransactionManager.class))
          .withPropertyValues(
              "firehub.platform-db.type=tibero",
              PlatformMyBatisRepositoryRegistrar.SCAN_PACKAGE_PROPERTY
                  + "=com.smartfirehub.ontology.sync");

  /** 제품명만 Tibero 로 답하는 DataSource — 팩토리가 databaseId 를 정하는 데만 쓰인다. */
  private static DataSource tiberoDataSource() {
    try {
      DataSource ds = mock(DataSource.class);
      Connection conn = mock(Connection.class);
      DatabaseMetaData meta = mock(DatabaseMetaData.class);
      when(ds.getConnection()).thenReturn(conn);
      when(conn.getMetaData()).thenReturn(meta);
      when(meta.getDatabaseProductName()).thenReturn("Tibero");
      return ds;
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  @Test
  @DisplayName("Tibero 컨텍스트에서 GraphSyncJobRepository 빈은 MyBatisGraphSyncJobRepository 하나다")
  void tiberoContext_injectsMyBatisGraphSyncJob() {
    runner.run(
        ctx -> {
          assertThat(ctx).hasNotFailed();
          assertThat(ctx).hasSingleBean(GraphSyncJobRepository.class);
          Object bean = ctx.getBean(GraphSyncJobRepository.class);
          assertThat(AopUtils.getTargetClass(bean)).isEqualTo(MyBatisGraphSyncJobRepository.class);
          assertThat(ctx).doesNotHaveBean("jooqGraphSyncJobRepository");
        });
  }
}
