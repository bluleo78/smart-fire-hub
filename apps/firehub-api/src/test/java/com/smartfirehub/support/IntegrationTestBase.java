package com.smartfirehub.support;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.dataimport.service.DataValidationService;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantPipelineRoleBootstrap;
import com.smartfirehub.job.service.AsyncJobService;
import com.smartfirehub.notification.service.NotificationService;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.platform.service.PlatformAuditRecorder;
import com.smartfirehub.securitylevel.pythonread.PythonReadSessionTerminator;
import com.smartfirehub.securitylevel.pythonread.PythonReadSyncExecutor;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.securitylevel.service.SecurityAuditRecorder;
import com.smartfirehub.user.repository.UserRepository;
import com.smartfirehub.user.service.TenantMemberAdder;
import com.smartfirehub.vectorstore.ChunkVectorIndex;
import com.smartfirehub.vectorstore.DatasetVectorIndex;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;
import org.jobrunr.storage.StorageProvider;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.extension.AfterTestExecutionCallback;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.junit.jupiter.SpringExtension;
import org.springframework.test.context.transaction.BeforeTransaction;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 통합 테스트 기반 클래스.
 *
 * <p>운영에서는 {@code JwtAuthenticationFilter} 가 요청마다 {@link TenantContext} 를 세우지만, 테스트는 필터를 거치지 않고
 * 서비스·리포지토리를 직접 호출한다. 컨텍스트가 없으면 트랜잭션 매니저가 GUC 를 주입하지 않아 {@code tenant_id} DEFAULT 가 NULL 이 되고, NOT
 * NULL 위반으로 삽입이 실패한다. 그래서 각 테스트 전에 기본 테넌트를 세워 요청 스코프를 흉내 낸다.
 *
 * <p><b>세션 레벨 GUC(connection-init-sql)로 대신하지 말 것.</b> 그렇게 하면 트랜잭션 없이 도는 코드에도 GUC 가 붙어, 운영에서만 조용히 빈
 * 결과가 되는 결함을 테스트가 가려 버린다. 여기서 세우는 것은 어디까지나 ThreadLocal 이며, GUC 는 여전히 트랜잭션이 열릴 때만 주입된다 — 즉 "트랜잭션 없이
 * RLS 테이블을 만지는" 결함은 이 설정으로 가려지지 않는다.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
public abstract class IntegrationTestBase {

  /** V81 이 시드한 기본 테넌트. 대부분의 픽스처가 이 테넌트에 속한다. */
  protected static final long DEFAULT_TEST_TENANT_ID = 1L;

  /** Spring DB, Flyway 소유자 DB, 파이프라인 DB를 같은 JVM 컨테이너로 연결한다. */
  @DynamicPropertySource
  static void postgresProperties(DynamicPropertyRegistry registry) {
    PostgresTestContainer.registerDatabaseProperties(registry);
  }

  /**
   * 두 훅이 모두 필요하다. 클래스 레벨 {@code @Transactional} 테스트에서는 {@code TransactionalTestExecutionListener} 가
   * {@code @BeforeEach} <b>보다 먼저</b> 트랜잭션을 열고 그 시점에 GUC 가 주입되므로 {@code @BeforeTransaction} 이어야 늦지
   * 않고, 반대로 {@code @Transactional} 이 없는 클래스에서는 {@code @BeforeTransaction} 이 아예 호출되지 않아
   * {@code @BeforeEach} 가 필요하다. 같은 값을 두 번 set 하는 것은 멱등이다.
   */
  @BeforeTransaction
  @BeforeEach
  void setDefaultTenantContext() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  /** 분리 모드 데이터 저장소에 기본 테넌트 롤을 이미 만들었는지 — 컨테이너가 JVM 하나에 하나라 JVM 당 한 번이면 된다. */
  private static final AtomicBoolean SEPARATE_DATA_STORE_TENANT_ROLES_READY = new AtomicBoolean();

  @Autowired private TenantPipelineRoleBootstrap tenantPipelineRoleBootstrap;

  /**
   * 분리 모드 회귀({@code separateDataStoreTest}, WD-494)에서만 기본 테넌트의 파이프라인 실행 롤·Python 읽기 슬롯 롤을 데이터 저장소
   * DB 에 만든다.
   *
   * <p>왜 테스트 지원 코드에서 하는가: 별칭 모드에서는 플랫폼 Flyway 시드(V111·V137)가 같은 DB 에 테넌트 1 롤을 만들어 두지만, 분리 모드 데이터
   * 저장소 기준선은 테넌트 롤을 시드하지 않는다(Task 4 — 테넌트 롤은 프로비저너 몫). 운영에서는 기동 치유({@link
   * TenantPipelineRoleBootstrap})가 자동 프로비저닝 켜짐 상태로 데이터 저장소에 만들지만, test 프로필은 그 루프를 꺼 둔다. 그래서 같은 운영
   * 경로({@code healTenant})를 테넌트 1 하나에만 직접 불러 운영과 같은 상태를 만든다.
   */
  @BeforeEach
  void prepareSeparateDataStoreDefaultTenantRoles() {
    // 성공한 뒤에만 표시한다 — 첫 호출이 실패하면 다음 테스트가 다시 시도해 원인이 그대로 드러나고, 롤이 없는 채로 연쇄 실패하지 않는다.
    if (PostgresTestContainer.SEPARATE_DATA_STORE
        && !SEPARATE_DATA_STORE_TENANT_ROLES_READY.get()) {
      tenantPipelineRoleBootstrap.healTenant(DEFAULT_TEST_TENANT_ID);
      SEPARATE_DATA_STORE_TENANT_ROLES_READY.set(true);
    }
  }

  @AfterEach
  void clearTenantContext() {
    TenantContext.clear();
  }

  @Autowired private SecurityAuditRecorder securityAuditRecorder;

  /**
   * 테스트 메서드가 끝난 직후(@AfterEach 정리 <b>전</b>) 비동기 감사 기록을 비운다. audit_log.user_id 는 사용자 FK 라, 늦게 도착한 감사
   * 행이 정리 중 "감사 삭제 → 사용자 삭제" 사이에 끼면 사용자 삭제가 FK 로 실패한다. 부모의 @AfterEach 는 자식 것보다 늦게 돌아 쓸 수 없어 확장 콜백을
   * 쓴다.
   */
  @RegisterExtension
  static final AfterTestExecutionCallback DRAIN_SECURITY_AUDIT =
      context ->
          SpringExtension.getApplicationContext(context)
              .getBean(SecurityAuditRecorder.class)
              .awaitIdle(Duration.ofSeconds(30));

  /**
   * 테스트 메서드가 끝난 직후(@AfterEach 정리 <b>전</b>) 커밋 뒤 PYTHON 읽기 권한 동기화(WD-594, 전용 실행기)를 비운다. 늦게 도는 동기화가
   * 정리 중인 테이블을 건드리거나 다음 테스트의 출발 상태(슬롯 ACL)를 바꾸지 않게 한다.
   */
  @RegisterExtension
  static final AfterTestExecutionCallback DRAIN_PYTHON_READ_SYNC =
      context ->
          awaitPythonReadSyncIdle(
              SpringExtension.getApplicationContext(context).getBean(PythonReadSyncExecutor.class),
              SpringExtension.getApplicationContext(context)
                  .getBean(PythonReadSessionTerminator.class));

  @Autowired private PythonReadSyncExecutor pythonReadSyncExecutor;

  /** 커밋 콜백이 기다리지 않고 넣은 슬롯 세션 끊기(WD-664 7·9)도 함께 비운다 — 늦은 끊기가 다음 단언의 새 슬롯 연결을 끊지 않게. */
  @Autowired private PythonReadSessionTerminator pythonReadSessionTerminator;

  /**
   * 커밋 뒤 전용 실행기로 넘어간 PYTHON 읽기 권한 동기화(WD-594)가 모두 끝날 때까지 기다린다. 데이터셋 생성·복제 등 트랜잭션 커밋 직후의 슬롯 GRANT 를
   * 단언하기 직전에 부른다.
   */
  protected void awaitPythonReadGrantSync() {
    awaitPythonReadSyncIdle(pythonReadSyncExecutor, pythonReadSessionTerminator);
  }

  /**
   * 실행기가 빌 때까지 최대 30초 기다린다(확장 콜백·{@link #awaitPythonReadGrantSync} 공용). 결과를 무시하면 끝나지 않은 동기화가 다음
   * 테스트로 새어 원인 모를 실패를 낳으므로, 시간 초과는 AssertionError 로 드러낸다. 인터럽트되면 인터럽트 상태를 되살린 뒤 AssertionError 로
   * 던진다.
   */
  private static void awaitPythonReadSyncIdle(
      PythonReadSyncExecutor executor, PythonReadSessionTerminator terminator) {
    try {
      // 끊기 → 실행기(끊기 실패 재시도 작업이 실행기로 갈 수 있다) → 끊기 순서로 비운다(WD-664 7·9).
      if (!terminator.awaitIdle(Duration.ofSeconds(30))
          || !executor.awaitIdle(Duration.ofSeconds(30))
          || !terminator.awaitIdle(Duration.ofSeconds(30))) {
        throw new AssertionError("커밋 뒤 PYTHON 읽기 권한 동기화·세션 끊기가 30초 안에 끝나지 않았다");
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new AssertionError(e);
    }
  }

  /**
   * 전용 실행기로 비동기로 넘어간(WD-682 부터 바깥 트랜잭션 유무와 무관) 접근 거부·감사 등급 접근 기록(SecurityAuditRecorder)이 모두 쓰일 때까지
   * 기다린다. 그 감사 행을 단언(있음·없음 모두)하거나 정리(DELETE)하기 직전에 부른다 — 부르지 않으면 "없음" 단언이 아직 안 쓴 행 때문에 공허하게 통과하거나,
   * 정리 뒤에 행이 늦게 남는다.
   */
  protected void awaitSecurityAudit() {
    try {
      if (!securityAuditRecorder.awaitIdle(Duration.ofSeconds(30))) {
        throw new AssertionError("보안 감사 비동기 기록이 30초 안에 끝나지 않았다");
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new AssertionError(e);
    }
  }

  /**
   * 픽스처 트랜잭션용 템플릿. RLS 테이블은 트랜잭션이 열릴 때만 GUC 가 주입되므로, 테스트가 직접 심는 픽스처 행은 반드시 트랜잭션 안에서 써야 한다.
   *
   * <p>지금까지 40여 개 테스트가 각자 이 필드를 선언해 왔다. <b>기존 테스트의 개종은 아직 하지 않았다</b> — 이 밴드는 {@link
   * #inTenantFixture} 를 도입하고 이 밴드가 만지는 테스트에만 적용한다. 43파일 일괄 개종은 테넌트 인자 오버로드와 {@code
   * TenantRlsTestSupport} 6시그니처 변경까지 물려 있어 리뷰 표면이 폭발하므로 다음 밴드로 미룬다.
   */
  @Autowired protected TransactionTemplate fixtureTransactionTemplate;

  /**
   * 픽스처를 <b>기본 테넌트</b> 컨텍스트 + 트랜잭션 안에서 실행한다. 진입 전 컨텍스트는 복원된다.
   *
   * <p><b>경계 — 반드시 지킬 것.</b> 이 헬퍼는 <b>픽스처 생성·정리·검증 조회만</b> 감싼다. 검증 대상 프로덕션 호출을 이 안에 넣지 마라. 넣는 순간
   * 테스트가 열어 준 트랜잭션이 GUC 를 공급해, "프로덕션 경로가 스스로 트랜잭션·테넌트 컨텍스트를 세우지 못한다"는 배선 결함을 영구히 가린다 — 이 이니셔티브에서 다섯
   * 번 반복된 실패 패턴이며, 클래스 레벨 {@code @Transactional} 금지 규칙과 같은 이유다. 검증 대상 호출은 이 블록 <b>밖</b>에 둔다.
   *
   * <p>이름을 {@code inTransaction} 이 아니라 {@code inTenantFixture} 로 둔 것도 그 때문이다 — 호출부만 읽어도 "여긴 픽스처
   * 구간"이라는 경계가 리뷰에서 보이게 하려는 것이다.
   */
  protected void inTenantFixture(Runnable action) {
    inTenantFixture(DEFAULT_TEST_TENANT_ID, action);
  }

  /** {@link #inTenantFixture(Runnable)} 의 값 반환 버전. */
  protected <T> T inTenantFixture(Supplier<T> action) {
    return inTenantFixture(DEFAULT_TEST_TENANT_ID, action);
  }

  /**
   * 지정한 테넌트로 픽스처를 실행한다(경계는 {@link #inTenantFixture(Runnable)} 과 동일).
   *
   * @param tenantId {@code null} 이면 "컨텍스트가 비어 있는 상태"를 재현한다 — fail-closed 검증용. 이 때문에 원시 타입 {@code
   *     long} 이 아니라 {@link Long} 이다.
   */
  protected void inTenantFixture(Long tenantId, Runnable action) {
    TenantRlsTestSupport.runInTenantTransaction(fixtureTransactionTemplate, tenantId, action);
  }

  /** {@link #inTenantFixture(Long, Runnable)} 의 값 반환 버전. */
  protected <T> T inTenantFixture(Long tenantId, Supplier<T> action) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate, tenantId, action);
  }

  // ---- 공통 spy (WD-1428) ----
  /*
   * spy 조합이 다르면 Spring 테스트 컨텍스트 캐시 키가 갈려 컨텍스트를 새로 띄우므로, spy 만 쓰던 시험들의 spy 를 여기 한 벌로
   * 모아 기본 컨텍스트를 함께 쓰게 한다. spy 는 실제 빈에 위임하므로 스터빙하지 않는 다른 시험의 동작은 바뀌지 않고, 시험이
   * 끝날 때마다 스터빙·호출 기록이 자동으로 reset 된다. 하위 시험은 같은 타입을 @Autowired 로 받아 쓰면 이미 spy 로 감싸진
   * 빈이다(스터빙은 doReturn/doAnswer 계열로 한다).
   * 이름 끝의 Spy 는 하위 클래스의 같은 이름 필드와 겹치지 않게 하려는 것이다.
   */
  @MockitoSpyBean protected DatasetVectorIndex datasetVectorIndexSpy;
  @MockitoSpyBean protected ChunkVectorIndex chunkVectorIndexSpy;
  @MockitoSpyBean protected UserRepository userRepositorySpy;
  @MockitoSpyBean protected AsyncJobService asyncJobServiceSpy;
  @MockitoSpyBean protected SseEmitterRegistry sseEmitterRegistrySpy;
  @MockitoSpyBean protected DataValidationService dataValidationServiceSpy;
  @MockitoSpyBean protected AuditLogService auditLogServiceSpy;
  @MockitoSpyBean protected PlatformAuditRecorder platformAuditRecorderSpy;
  @MockitoSpyBean protected DatasetColumnRepository datasetColumnRepositorySpy;
  @MockitoSpyBean protected TenantMemberAdder tenantMemberAdderSpy;
  @MockitoSpyBean protected DataTableRowService dataTableRowServiceSpy;
  @MockitoSpyBean protected StorageProvider storageProviderSpy;
  @MockitoSpyBean protected DatasetAccessRepository datasetAccessRepositorySpy;
  @MockitoSpyBean protected DataStoreResolver dataStoreResolverSpy;
  @MockitoSpyBean protected NotificationService notificationServiceSpy;
  @MockitoSpyBean protected PipelineDataSchema pipelineDataSchemaSpy;
}
