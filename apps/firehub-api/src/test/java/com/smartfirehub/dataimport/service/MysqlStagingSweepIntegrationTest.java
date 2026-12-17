package com.smartfirehub.dataimport.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.tenant.TenantContext;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트가 READY 로 있어도 고아 staging 스윕이 오류 없이 끝나는지 본다(WD-1511 Task 5).
 *
 * <p>MySQL 행 저장소가 등록되면 {@code sweepExternalTenants} 의 순회 대상이 되므로 {@code dropStaleStagingTables} 가 0
 * 을 돌려줘야 한다. {@code sweepExternalTenants} 는 패키지 전용이라 이 시험은 서비스와 같은 패키지에 둔다. Docker 가 없으면 건너뛴다.
 */
class MysqlStagingSweepIntegrationTest extends MysqlTenantIntegrationTestBase {

  @Autowired private StagingTableCleanupService stagingTableCleanupService;
  @Autowired private DataStoreResolver dataStoreResolver;

  /**
   * 스윕은 테넌트마다 예외를 삼키고 로그만 남긴다({@code TenantScopedRunner.forEachTenant}) — 스윕이 정상 반환했다는 것만으로는 MySQL
   * 행 저장소가 연결됐는지 알 수 없다. 그래서 연결(등록)과 {@code dropStaleStagingTables} 의 직접 결과를 따로 단언한다.
   */
  @Test
  void 고아_스테이징_스윕은_MySQL_테넌트가_있어도_끝난다() {
    TenantContext.set(env.tenantId);
    // 순회에 이 MySQL 테넌트가 실제로 들어 있고, MySQL 행 저장소가 등록돼 있어야 스윕이 이 백엔드를 돈다.
    assertThat(storeRepository.findReadyTenantIds(DataStoreBackend.MYSQL)).contains(env.tenantId);
    assertThat(dataStoreResolver.rowStoreBackends()).contains(DataStoreBackend.MYSQL);
    // 저장소를 직접 불러 예외 없이 0 을 돌려주는지 본다(스윕은 예외를 삼키므로 여기서만 드러난다).
    assertThat(
            dataStoreResolver
                .rowStore(DataStoreBackend.MYSQL)
                .dropStaleStagingTables(env.tenantId, Duration.ZERO))
        .isZero();

    // 스윕은 MySQL 테넌트를 거쳐도 정상 반환한다.
    assertThatCode(() -> stagingTableCleanupService.sweepExternalTenants(false))
        .doesNotThrowAnyException();
  }
}
