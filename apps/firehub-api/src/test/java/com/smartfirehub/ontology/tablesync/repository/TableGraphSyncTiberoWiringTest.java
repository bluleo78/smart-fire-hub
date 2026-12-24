package com.smartfirehub.ontology.tablesync.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.platformdb.PlatformDbErrors;
import com.smartfirehub.global.platformdb.PlatformTenantSession;
import com.smartfirehub.global.platformdb.mybatis.MyBatisPlatformConfig;
import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepositoryRegistrar;
import com.smartfirehub.global.platformdb.tibero.TiberoPlatformDbErrors;
import com.smartfirehub.ontology.tablesync.repository.mybatis.MyBatisTableGraphSyncPolicyRepository;
import com.smartfirehub.ontology.tablesync.repository.mybatis.MyBatisTableGraphSyncRepository;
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
 * Tibero 설치본에서 표 그래프 반영 작업 저장소 빈이 MyBatis 구현으로 뽑히는지 본다(WD-1833). 실 DB 없이 제품명만 "Tibero" 로 답하는
 * DataSource 로 도는 가벼운 컨텍스트다.
 */
class TableGraphSyncTiberoWiringTest {

  /** 운영과 같은 컴포넌트 스캔으로 jOOQ 구현을 후보에 올린다 — Tibero 에서는 조건이 빼야 한다. */
  @Configuration(proxyBeanMethods = false)
  @ComponentScan("com.smartfirehub.ontology.tablesync.repository.jooq")
  static class JooqTableGraphSyncRepositoriesScan {}

  private final ApplicationContextRunner runner =
      new ApplicationContextRunner()
          .withUserConfiguration(
              MyBatisPlatformConfig.class, JooqTableGraphSyncRepositoriesScan.class)
          .withBean(DataSource.class, TableGraphSyncTiberoWiringTest::tiberoDataSource)
          .withBean(PlatformDbErrors.class, TiberoPlatformDbErrors::new)
          .withBean(PlatformTenantSession.class, () -> mock(PlatformTenantSession.class))
          .withBean(PlatformTransactionManager.class, () -> mock(PlatformTransactionManager.class))
          .withPropertyValues(
              "firehub.platform-db.type=tibero",
              PlatformMyBatisRepositoryRegistrar.SCAN_PACKAGE_PROPERTY
                  + "=com.smartfirehub.ontology.tablesync");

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
  @DisplayName("Tibero 컨텍스트에서 TableGraphSyncRepository 빈은 MyBatisTableGraphSyncRepository 하나다")
  void tiberoContext_injectsMyBatisTableGraphSync() {
    runner.run(
        ctx -> {
          assertThat(ctx).hasNotFailed();
          assertThat(ctx).hasSingleBean(TableGraphSyncRepository.class);
          Object bean = ctx.getBean(TableGraphSyncRepository.class);
          assertThat(AopUtils.getTargetClass(bean))
              .isEqualTo(MyBatisTableGraphSyncRepository.class);
          assertThat(ctx).doesNotHaveBean("jooqTableGraphSyncRepository");
          // 정책 조회 저장소도 MyBatis 구현 하나여야 한다.
          assertThat(ctx).hasSingleBean(TableGraphSyncPolicyRepository.class);
          assertThat(AopUtils.getTargetClass(ctx.getBean(TableGraphSyncPolicyRepository.class)))
              .isEqualTo(MyBatisTableGraphSyncPolicyRepository.class);
        });
  }
}
