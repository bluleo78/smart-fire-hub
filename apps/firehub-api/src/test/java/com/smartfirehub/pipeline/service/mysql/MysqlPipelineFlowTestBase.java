package com.smartfirehub.pipeline.service.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.clearInvocations;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.ExecutionDetailResponse;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.service.PipelineExecutionService;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.pipeline.service.SqlColumnProbe;
import com.smartfirehub.pipeline.service.SqlScriptExecutor;
import com.smartfirehub.pipeline.service.executor.AiAgentClient;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.executor.SsrfProtectionService;
import com.smartfirehub.securitylevel.pythonread.PythonReadGrantSync;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * MySQL 테넌트 파이프라인 <b>실행 흐름</b> 통합 시험의 공통 뼈대(WD-1516 Task 9).
 *
 * <p>실제 api 러너({@code PipelineAsyncRunner})·저장소·보안 게이트·슬롯 권한 동기화를 그대로 두고, 외부 프로세스 경계만 가짜로 바꾼다:
 * db-executor 는 {@link FakeDbExecutorServer}(HTTP, Testcontainers MySQL OWNER 연결로 문장을 실행), executor
 * 는 {@link FakeExecutorClient}(빈 교체). 서비스 함수를 목으로 바꿔 경로를 건너뛰지 않는다.
 *
 * <p><b>컨텍스트 하나를 공유한다.</b> 컨텍스트를 쪼개는 요소(동적
 * 속성·{@code @MockitoBean}·{@code @MockitoSpyBean}·{@code @Import})는 모두 여기에만 둔다 — 세 시험 클래스가 같은 스프링
 * 컨텍스트를 써서 기동 비용을 한 번만 낸다. 가짜 서버가 JVM 하나에 하나({@link FakeDbExecutorServer#INSTANCE})인 것도 같은 이유다(주소가
 * 속성에 들어가므로 바뀌면 캐시 키가 갈린다).
 */
@Import(MysqlPipelineFlowTestBase.FakeExecutorConfig.class)
public abstract class MysqlPipelineFlowTestBase extends MysqlTenantIntegrationTestBase {

  /** 가짜 executor 를 {@code @Primary} 로 올려 러너가 받는 {@link ExecutorClient} 가 이것이 되게 한다. */
  @TestConfiguration
  static class FakeExecutorConfig {
    @Bean
    @Primary
    FakeExecutorClient fakeExecutorClient() {
      return new FakeExecutorClient();
    }
  }

  @DynamicPropertySource
  static void fakeProcessBoundaries(DynamicPropertyRegistry registry) {
    registry.add("app.db-executor.base-url", FakeDbExecutorServer.INSTANCE::baseUrl);
    registry.add("app.db-executor.internal-token", () -> FakeDbExecutorServer.TOKEN);
    // 스크립트 토큰 서명 키(32바이트 이상) — 없으면 토큰 발급이 실행기 호출 전에 막힌다.
    registry.add(
        "app.db-executor.script-token-key", () -> "mysql-flow-test-script-token-key-0123456789");
    // 로컬(실행기 끔) PYTHON 자식 프로세스가 쓰는 조회 도우미 경로 — 테스트 작업 디렉터리는 apps/firehub-api 다.
    registry.add("app.pipeline.python-helper-dir", () -> "../firehub-executor/sandbox");
  }

  /** 가짜 executor — {@link FakeExecutorConfig} 가 올린 그 빈. */
  @Autowired protected FakeExecutorClient fakeExecutor;

  /** PG 전용 협력 객체 — 호출되지 않아야 한다(스펙 §2·§5.1). spy 라 실제 빈에 위임하되 호출 기록만 본다. */
  @MockitoSpyBean protected SqlScriptExecutor sqlScriptExecutorSpy;

  @MockitoSpyBean protected SqlColumnProbe sqlColumnProbeSpy;
  @MockitoSpyBean protected PythonReadGrantSync pgPythonReadGrantSyncSpy;

  /** SSRF 검증기 — 목이면 모든 주소를 통과시켜 로컬 가짜 API 서버를 부를 수 있다(API_CALL 실행기 끔 경로). */
  @MockitoBean protected SsrfProtectionService ssrfProtection;

  /** AI 에이전트 HTTP 경계 — 목이다(AI_CLASSIFY 로컬 경로). */
  @MockitoBean protected AiAgentClient aiAgentClient;

  @Autowired protected PipelineService pipelineService;
  @Autowired protected PipelineExecutionService executionService;
  @Autowired protected DatasetService datasetService;
  @Autowired private TenantProvisioningService provisioningService;

  /** 시험 사용자 — ADMIN 역할(python_execute·ai_execute 권한, 최상위 등급 자격). */
  protected Long userId;

  private final List<Long> pipelineIds = new ArrayList<>();
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeAll
  void prepareFlowTenant() {
    // 가짜 db-executor·executor 가 이 테넌트 OWNER 계정으로 문장을 실행한다.
    FakeDbExecutorServer.INSTANCE.register(env.tenantId, this::openOwner);
    // 시험 테넌트는 등급 1개·역할 0개로 만들어진다 — 운영 프로비저닝과 같은 기본값(4등급·시스템 역할)을 채운다.
    provisioningService.provisionDefaults(env.tenantId);
    userId = TenantRlsTestSupport.insertUser(dsl, "mysql-flow-");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, env.tenantId);
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, userId, env.tenantId, "ADMIN");
  }

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
    FakeDbExecutorServer.INSTANCE.clear();
    fakeExecutor.reset();
    setExecutorEnabled(false);
    // 컨텍스트 기동 때 빈이 부른 호출(예: PG 슬롯 동기화의 기동 점검)이 spy 기록에 남아 있을 수 있다 — 이 시험이 시작한 뒤의 호출만 본다.
    clearInvocations(sqlScriptExecutorSpy, sqlColumnProbeSpy, pgPythonReadGrantSyncSpy);
  }

  @AfterEach
  void restoreExecutorFlagAndCleanUp() {
    setExecutorEnabled(false);
    TenantContext.set(env.tenantId);
    // 파이프라인이 먼저다 — 러너 TEMP 데이터셋과 출력 참조가 함께 지워진다. 그다음 시험이 만든 데이터셋.
    for (Long id : pipelineIds) {
      TenantRlsTestSupport.cleanupAll(() -> pipelineService.deletePipelineUnchecked(id));
    }
    pipelineIds.clear();
    for (Long id : datasetIds) {
      TenantRlsTestSupport.cleanupAll(() -> datasetService.deleteDataset(id));
    }
    datasetIds.clear();
  }

  @Override
  protected void cleanUpFixtures() {
    FakeDbExecutorServer.INSTANCE.unregister(env.tenantId);
    // 멤버십·역할이 남아 있으면 사용자 삭제가 FK 로 막히므로 TestUsers.cleanup 이 한꺼번에 지운다.
    // AI 분류 시험이 남긴 추론 캐시 — 테넌트 FK 라 남기면 테넌트 삭제가 막힌다.
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () -> dsl.execute("DELETE FROM ai_inference_cache WHERE tenant_id = ?", env.tenantId));
    TenantRlsTestSupport.deleteOwnAuditLogRows(dsl, fixtureTransactionTemplate, env.tenantId);
    TenantRlsTestSupport.deleteOwnDatasetRows(dsl, fixtureTransactionTemplate, env.tenantId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, env.tenantId);
  }

  // ------------------------------------------------------------------ 접속·실행기 켬끔

  /** 테넌트 OWNER 계정의 JDBC 연결 — 가짜 서버들이 문장을 실행할 때 쓴다. */
  private Connection openOwner() {
    String owner = DataStoreAccountRole.OWNER.usernameFor(env.tenantId);
    String password =
        encryption.decrypt(
            storeRepository.findAccounts(env.tenantId).stream()
                .filter(a -> a.username().equals(owner))
                .map(StoredAccount::encryptedPassword)
                .findFirst()
                .orElseThrow());
    String url =
        "jdbc:mysql://"
            + MysqlTestContainer.INSTANCE.getHost()
            + ":"
            + MysqlTestContainer.INSTANCE.getMappedPort(3306)
            + "/"
            + env.schema;
    try {
      return DriverManager.getConnection(url, owner, password);
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * 실행기 사용 여부를 바꾼다. 값은 {@code PipelineExecutionService#executorEnabled} 필드에서 오는데 서비스가
   * {@code @Transactional} 프록시라, 프록시가 아니라 대상 객체에 써야 반영된다.
   */
  protected void setExecutorEnabled(boolean enabled) {
    // 제네릭 반환형이 setField(Class, …) 오버로드로 추론되지 않게 Object 로 받는다.
    Object target = AopTestUtils.getUltimateTargetObject(executionService);
    ReflectionTestUtils.setField(target, "executorEnabled", enabled);
  }

  // ------------------------------------------------------------------ 데이터셋·파이프라인 픽스처

  /**
   * 컬럼 하나짜리 정의 도우미 — 시험 컬럼 요청은 {@link
   * com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment#col}.
   */
  protected static DatasetColumnRequest pk(String name, String type, Integer maxLength) {
    return new DatasetColumnRequest(name, name, type, maxLength, false, false, null, true);
  }

  /** 이 테넌트에 데이터셋을 만든다(정리는 시험 뒤 자동). 표 이름 뒤에 난수를 붙이지 않으므로 호출부가 고유하게 짓는다. */
  protected Long createDataset(String table, String originType, DatasetColumnRequest... columns) {
    Long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "flow " + table,
                    table,
                    null,
                    null,
                    "TABLE",
                    originType,
                    List.of(columns),
                    null),
                userId)
            .id();
    datasetIds.add(id);
    return id;
  }

  /** 시험마다 겹치지 않는 표 이름. */
  protected static String uniqueTable(String prefix) {
    return prefix + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
  }

  /** 파이프라인을 만든다(정리는 시험 뒤 자동). */
  protected Long createPipeline(String name, PipelineStepRequest... steps) {
    Long id =
        pipelineService
            .createPipeline(
                new CreatePipelineRequest(name + " " + uniqueTable("p"), null, List.of(steps)),
                userId)
            .id();
    pipelineIds.add(id);
    return id;
  }

  /** SQL 스텝 요청. */
  protected static PipelineStepRequest sqlStep(
      String name, String sql, Long outputDatasetId, String strategy, String... dependsOn) {
    return new PipelineStepRequest(
        name, null, "SQL", sql, outputDatasetId, null, List.of(dependsOn), strategy);
  }

  // ------------------------------------------------------------------ 실행·관찰

  /** 실행의 최종 상태와 첫 실패 스텝의 오류 원문. */
  protected record Observed(String status, String error) {}

  /** 파이프라인을 수동 실행하고 종료까지 기다린다(수동 실행 한 번 = 비동기 러너 한 번). */
  protected Observed run(Long pipelineId) {
    Long executionId = executionService.executePipeline(pipelineId, userId);
    long deadline = System.currentTimeMillis() + 90_000;
    ExecutionDetailResponse detail = null;
    while (System.currentTimeMillis() < deadline) {
      detail = pipelineService.getExecutionById(pipelineId, executionId);
      if ("COMPLETED".equals(detail.status()) || "FAILED".equals(detail.status())) {
        break;
      }
      try {
        Thread.sleep(200);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new IllegalStateException(e);
      }
    }
    assertThat(detail).isNotNull();
    // 조회 API 는 조회자 판정으로 오류를 가리므로 실행 이력 원문을 읽는다.
    String error =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            env.tenantId,
            () ->
                dsl.fetchOne(
                        "SELECT max(error_message) FROM pipeline_step_execution WHERE execution_id"
                            + " = ?",
                        executionId)
                    .get(0, String.class));
    return new Observed(detail.status(), error);
  }

  /** 표의 행을 {@code id} 순으로 「값:값」 문자열 목록으로(DBA 접속 — 시험 대상 코드와 독립). */
  protected List<String> rows(String table, String... columns) {
    String concat = "CONCAT_WS(':', " + String.join(", ", columns) + ")";
    return env.dbaQuery("SELECT " + concat + " FROM " + env.qualified(table) + " ORDER BY `id`");
  }
}
