package com.smartfirehub.dataset.storage.mysql;

import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.external.ExternalAccountProvisioner;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트가 실제로 필요한 통합 시험의 공통 뼈대(WD-1511).
 *
 * <p>Spring 컨텍스트와 Testcontainers MySQL 8.4 위에서 클래스당 전용 테넌트·계정 하나({@link
 * MysqlTestEnvironment#provision})를 만들고 끝나면 지운다. 협력 객체 주입, 환경 준비·정리, Docker 가 없을 때 클래스째 건너뛰는 규칙을 한
 * 곳에 둔다. 서브클래스는 테넌트가 만든 추가 픽스처(사용자·데이터셋 등)를 {@link #cleanUpFixtures()} 에서 먼저 지운다. DBA 접속 확인 헬퍼는
 * {@link MysqlTestEnvironment.Provisioned} 에 있다.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
public abstract class MysqlTenantIntegrationTestBase extends IntegrationTestBase {

  @Autowired protected DSLContext dsl;
  @Autowired protected TenantDataStoreRepository storeRepository;
  @Autowired protected ExternalAccountProvisioner provisioner;
  @Autowired protected ExternalStoreConnections connections;
  @Autowired protected EncryptionService encryption;
  @Autowired protected DataStorePasswordGenerator passwordGenerator;

  /** 클래스 시작 때 만든 전용 테넌트와 계정. Docker 가 없어 건너뛰면 null 이다. */
  protected MysqlTestEnvironment.Provisioned env;

  @BeforeAll
  void prepareMysqlTenant() {
    assumeTrue(MysqlTestContainer.dockerAvailable(), "Docker 없음");
    env =
        MysqlTestEnvironment.provision(
            dsl,
            fixtureTransactionTemplate,
            storeRepository,
            provisioner,
            connections,
            encryption,
            passwordGenerator);
  }

  /** 정리 순서: 서브클래스 픽스처({@link #cleanUpFixtures}) → 테넌트·MySQL 계정. 앞이 남으면 뒤의 FK 삭제가 실패한다. */
  @AfterAll
  void cleanUpMysqlTenant() {
    try {
      if (env != null) {
        try {
          cleanUpFixtures();
        } finally {
          env.close();
          env = null;
        }
      }
    } finally {
      TenantContext.clear();
    }
  }

  /** 서브클래스가 테넌트 안에 만든 픽스처를 지운다. 기본은 아무것도 하지 않는다. */
  protected void cleanUpFixtures() {}

  /** 이 테넌트의 데이터셋·감사 로그와 시험 사용자를 지운다(데이터셋을 만드는 시험의 공통 정리). */
  protected final void deleteDatasetFixtures(Long userId) {
    TenantRlsTestSupport.deleteOwnAuditLogRows(dsl, fixtureTransactionTemplate, env.tenantId);
    TenantRlsTestSupport.deleteOwnDatasetRows(dsl, fixtureTransactionTemplate, env.tenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }
}
