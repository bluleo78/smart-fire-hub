package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.exception.FieldValidationException;
import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.global.tenant.TenantPipelineRoleProvisioner;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.platform.repository.PlatformTenantRepository;
import com.smartfirehub.platform.service.PlatformAccountService;
import com.smartfirehub.platform.service.PlatformAuditRecorder;
import com.smartfirehub.platform.service.PlatformTenantService;
import com.smartfirehub.platform.service.TenantDataStoreSetupService;
import com.smartfirehub.platform.service.TenantDataStoreSetupService.SetupOutcome;
import com.smartfirehub.platform.service.TenantScheduleResumer;
import com.smartfirehub.platform.service.TenantVectorStoreSetupService;
import com.smartfirehub.user.repository.UserRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WD-1324: 테넌트 생성과 운영자의 계정 정지가 겹쳐도 비활성 Owner 의 테넌트가 만들어지지 않는다.
 *
 * <p>생성이 Owner 행을 잠그지 않으면 "활성 확인 → 정지 커밋 → 멤버십 삽입" 순서로 비활성 Owner 테넌트가 생긴다. 두 테스트 모두 뒤 요청이 앞 요청의 행
 * 잠금에서 기다렸는지({@code secondBlocked})까지 단언해 경합 구간을 실제로 지났음을 보장한다(공허한 통과 방지).
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 두 요청이 각자 트랜잭션을 세우고 커밋돼야 경합이 재현된다.
 */
class PlatformTenantCreateOwnerRaceTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PlatformTenantService tenantService;
  @Autowired private PlatformAccountService accountService;
  // 외부 저장소 설정 창을 붙잡은 서비스를 직접 조립할 때 쓰는 실제 협력자들(WD-1324 리뷰 후속)
  @Autowired private PlatformTenantRepository tenantRepository;
  @Autowired private TenantProvisioningService provisioningService;
  @Autowired private UserRepository userRepository;
  @Autowired private TenantPipelineRoleProvisioner pipelineRoleProvisioner;
  @Autowired private PlatformAuditRecorder auditRecorder;
  @Autowired private TenantVectorStoreSetupService vectorStoreSetupService;
  @Autowired private TenantScheduleResumer scheduleResumer;
  @Autowired private SseEmitterRegistry sseEmitterRegistry;

  private String marker;
  private long operator;
  private long owner;
  private String slug;
  private final List<Long> users = new ArrayList<>();

  @BeforeEach
  void setUp() {
    marker = "wd1324" + System.nanoTime();
    slug = marker;
    operator = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-ops", "{noop}x");
    users.add(operator);
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, operator);
    owner = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-owner", "{noop}x");
    users.add(owner);
  }

  /** 테스트가 만든 테넌트(있다면)와 사용자를 지운다 — 공유 test DB 라 자기 것만. */
  @AfterEach
  void tearDown() {
    List<Runnable> steps = new ArrayList<>();
    Long created = tenantIdBySlug();
    if (created != null) {
      steps.add(
          () ->
              TenantRlsTestSupport.runInTenantTransaction(
                  fixtureTransactionTemplate,
                  null,
                  () ->
                      dsl.execute(
                          "delete from audit_log where resource = 'tenant' and resource_id = ?",
                          String.valueOf(created))));
      steps.add(
          () ->
              TenantRlsTestSupport.deleteProvisionedTenantCascade(
                  dsl, fixtureTransactionTemplate, created));
    }
    users.forEach(id -> steps.add(() -> TestUsers.cleanup(dsl, fixtureTransactionTemplate, id)));
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  /** 이 테스트의 Owner 로 테넌트를 만드는 요청 — 두 경합 테스트가 같은 요청을 쓴다. */
  private CreateTenantRequest ownerRequest() {
    return new CreateTenantRequest(slug, marker + "-name", owner);
  }

  private Long tenantIdBySlug() {
    var record = dsl.fetchOne("select id from tenant where slug = ?", slug);
    return record == null ? null : record.get(0, Long.class);
  }

  private boolean ownerActive() {
    return Boolean.TRUE.equals(
        dsl.fetchValue("select is_active from \"user\" where id = ?", owner));
  }

  /**
   * 정지(tx1, 커밋 전 멈춤)가 Owner 행을 잡은 사이 시작한 생성은 그 잠금에서 기다리고, 정지 커밋 뒤 비활성을 읽어 거절된다 — 순차("정지 후 생성")와 같은
   * 결과이며 테넌트는 남지 않는다.
   */
  @Test
  void create_waitsForConcurrentDeactivate_thenRejectsInactiveOwner() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            null,
            () -> accountService.deactivate(owner, operator),
            () ->
                tenantService.create(
                    ownerRequest(), operator));

    assertThat(race.secondBlocked()).as("생성이 정지의 Owner 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isInstanceOf(FieldValidationException.class);
    assertThat(((FieldValidationException) race.secondError()).getField()).isEqualTo("ownerUserId");
    assertThat(tenantIdBySlug()).as("비활성 Owner 의 테넌트는 만들어지지 않는다").isNull();
    assertThat(ownerActive()).isFalse();
  }

  /** 반대 순서: 생성(tx1, 커밋 전 멈춤)이 Owner 행을 잡은 사이 시작한 정지는 기다렸다가 생성 커밋 뒤 정상 적용된다("생성 후 정지"와 같다). */
  @Test
  void deactivate_waitsForConcurrentCreate_thenSucceeds() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            null,
            () ->
                tenantService.create(
                    ownerRequest(), operator),
            () -> {
              accountService.deactivate(owner, operator);
              return null;
            });

    assertThat(race.secondBlocked()).as("정지가 생성의 Owner 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isNull();
    assertThat(dsl.fetchCount(dsl.selectOne().from("tenant").where("slug = ?", slug)))
        .as("생성된 테넌트 1개")
        .isEqualTo(1);
    assertThat(ownerActive()).isFalse();
  }

  /**
   * WD-1324 리뷰 후속: 외부 저장소 설정(DBA_AUTO 면 고객 DB 계정 생성)이 도는 동안에는 Owner 행을 잠그지 않는다 — 그 사이 정지는 기다리지 않고
   * 바로 커밋된다. 설정이 끝난 뒤의 잠근 재확인이 커밋된 비활성을 읽어 생성을 거절하고, 테넌트는 남지 않는다(외부 계정은 롤백 보상이 지운다).
   *
   * <p>로컬에 고객 DB 가 없으므로 저장소 설정만 래치로 붙잡는 가짜로 바꿔 서비스를 직접 조립한다. 나머지 협력자와 트랜잭션은 실제다.
   */
  @Test
  void deactivateDuringExternalSetUp_doesNotWait_andCreateIsRejected() throws Exception {
    CountDownLatch inSetUp = new CountDownLatch(1);
    CountDownLatch releaseSetUp = new CountDownLatch(1);
    TenantDataStoreSetupService blockingSetUp = Mockito.mock(TenantDataStoreSetupService.class);
    Mockito.when(blockingSetUp.setUp(Mockito.anyLong(), Mockito.any()))
        .thenAnswer(
            invocation -> {
              inSetUp.countDown();
              // 외부 계정 생성이 오래 걸리는 상황 — 정지가 끝날 때까지 붙잡는다(최대 30초).
              releaseSetUp.await(30, TimeUnit.SECONDS);
              return SetupOutcome.none();
            });
    PlatformTenantService service =
        new PlatformTenantService(
            tenantRepository,
            provisioningService,
            userRepository,
            pipelineRoleProvisioner,
            auditRecorder,
            blockingSetUp,
            vectorStoreSetupService,
            scheduleResumer,
            sseEmitterRegistry);

    // 생성의 실패는 future 가 담는다 — 아래에서 원인 예외로 꺼내 본다.
    CompletableFuture<Void> create =
        CompletableFuture.runAsync(
            () ->
                TenantRlsTestSupport.runInTenantTransaction(
                    fixtureTransactionTemplate, null, () -> service.create(ownerRequest(), operator)));
    try {
      assertThat(inSetUp.await(30, TimeUnit.SECONDS)).as("생성이 외부 저장소 설정에 들어갔다").isTrue();

      // 생성 트랜잭션이 외부 설정에 멈춰 있는 동안 정지 — Owner 행이 잠겨 있지 않으므로 바로 끝나야 한다.
      CompletableFuture<Void> deactivate =
          CompletableFuture.runAsync(() -> accountService.deactivate(owner, operator));
      deactivate.get(10, TimeUnit.SECONDS);
      assertThat(ownerActive()).as("정지가 외부 설정을 기다리지 않고 커밋됐다").isFalse();
    } finally {
      releaseSetUp.countDown();
    }

    assertThatThrownBy(() -> create.get(30, TimeUnit.SECONDS))
        .isInstanceOf(ExecutionException.class)
        .cause()
        .isInstanceOfSatisfying(
            FieldValidationException.class, e -> assertThat(e.getField()).isEqualTo("ownerUserId"));
    assertThat(tenantIdBySlug()).as("비활성 Owner 의 테넌트는 만들어지지 않는다").isNull();
  }
}
