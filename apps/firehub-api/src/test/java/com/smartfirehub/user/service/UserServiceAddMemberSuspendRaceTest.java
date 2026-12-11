package com.smartfirehub.user.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PostgresTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.user.dto.AddMemberRequest;
import com.smartfirehub.user.dto.AddMemberResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * 웹 멤버 추가와 테넌트 정지의 경합(WD-1417). 비트랜잭션 — 각 요청이 실제처럼 자기 트랜잭션으로 커밋해야 서로의 잠금을 기다린다.
 *
 * <p>멤버십 INSERT 의 외래 키 검사는 테넌트 행에 KEY SHARE 만 잡는데, 정지 UPDATE(status 열)는 키가 아닌 열이라 그와 충돌하지 않는다. 그래서
 * 멤버 추가가 정지 직전의 ACTIVE 판정으로 진행하면 정지된 테넌트에 멤버가 붙었다. {@code addMember} 는 쓰기 전에 테넌트 행을 FOR SHARE 로 읽어
 * 정지 UPDATE 와 충돌시킨다 — 이 테스트가 두 방향(정지가 먼저 / 멤버 추가가 먼저)을 결정적으로 재현한다.
 *
 * <p><b>결정성:</b> 시간으로 추측하지 않는다. 테스트 커넥션 풀이 2개라 관측용 커넥션을 따로({@link
 * PostgresTestContainer#platformOwnerDataSource()} 의 원시 JDBC) 열어, 상대 세션이 정말 잠금 대기({@code
 * pg_stat_activity.wait_event_type = 'Lock'}) 상태가 될 때까지 기다린다. 정지 쪽 트랜잭션도 같은 원시 커넥션으로 열어 풀 점유를 줄인다.
 */
class UserServiceAddMemberSuspendRaceTest extends IntegrationTestBase {

  private static final String TEMP = "TempPass1x";

  /** 대기 관측·완료 대기의 상한 — 정상이면 수십 ms 안에 끝나고, 넘으면 실패로 드러낸다. */
  private static final long WAIT_SECONDS = 30;

  /** 정지 UPDATE 를 pg_stat_activity 에서 식별하는 표식(SQL 주석은 query 열에 그대로 남는다). */
  private static final String SUSPEND_MARK = "wd1417-suspend";

  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private UserService userService;
  @Autowired private UserRepository userRepository;
  @Autowired private MembershipRepository membershipRepository;
  @Autowired private TenantProvisioningService provisioningService;

  /** 시나리오 ③ 에서 addMember 가 테넌트 행 잠금을 쥔 채 멈추는 지점 — 잠금 뒤에 부르는 멤버 추가 단계를 가로챈다. */
  @MockitoSpyBean private TenantMemberAdder tenantMemberAdder;

  private long tenantA;
  private long callerId;
  private final List<Long> createdUserIds = new ArrayList<>();
  private ExecutorService pool;

  @BeforeEach
  void setUp() {
    tenantA = TenantRlsTestSupport.createActiveTenant(dsl, "wd1417-race");
    provisioningService.provisionDefaults(tenantA);
    callerId = newMember(tenantA, "caller");
    pool = Executors.newFixedThreadPool(3);
  }

  @AfterEach
  void tearDown() {
    pool.shutdownNow();
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    List<Runnable> steps = new ArrayList<>();
    for (Long id : createdUserIds) {
      steps.add(
          () ->
              TestUsers.cleanup(
                  dsl, fixtureTransactionTemplate, id, tenantA, DEFAULT_TEST_TENANT_ID));
    }
    steps.add(
        () ->
            TenantRlsTestSupport.deleteProvisionedTenantCascade(
                dsl, fixtureTransactionTemplate, tenantA));
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  private long newMember(long tenantId, String prefix) {
    String username = prefix + "-" + System.nanoTime() + "@example.com";
    long id =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                passwordEncoder,
                username,
                username,
                "Password123",
                prefix,
                tenantId)
            .id();
    createdUserIds.add(id);
    return id;
  }

  private AddMemberResponse addInA(AddMemberRequest req) {
    AddMemberResponse res =
        TenantContext.runScopedGet(tenantA, () -> userService.addMember(req, callerId));
    if (res.created()) {
      createdUserIds.add(res.userId());
    }
    return res;
  }

  private String statusOfA() {
    return (String) dsl.fetchValue("select status from tenant where id = ?", tenantA);
  }

  private void suspendCommitted() {
    dsl.execute("update tenant set status = 'SUSPENDED' where id = ?", tenantA);
  }

  /** 새 이메일·기존 계정 양쪽 요청을 만든다. 기존 계정은 다른 테넌트(기본 테넌트) 멤버다. */
  private AddMemberRequest newAccountRequest(String email) {
    return new AddMemberRequest(email, "신입", TEMP, List.of());
  }

  private AddMemberRequest existingAccountRequest(long existingUserId) {
    String username = userRepository.findById(existingUserId).orElseThrow().username();
    return new AddMemberRequest(username, "x", TEMP, List.of());
  }

  /**
   * 관측용 원시 커넥션으로, {@code queryLike} 와 맞는 SQL 을 실행 중인 세션이 잠금 대기({@code wait_event_type = 'Lock'})에
   * 들어갈 때까지 기다린다. 대기 세션을 돌리는 {@code guard} 가 먼저 끝나면(=대기 없이 지나감) 즉시 실패한다 — 기다려야 할 곳에서 안 기다렸다는 뜻이다.
   */
  private void awaitLockWait(String queryLike, Future<?> guard) throws Exception {
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS);
    try (Connection observer = PostgresTestContainer.platformOwnerDataSource().getConnection();
        PreparedStatement ps =
            observer.prepareStatement(
                "select count(*) from pg_stat_activity where datname = current_database()"
                    + " and pid <> pg_backend_pid() and wait_event_type = 'Lock' and query ilike ?")) {
      ps.setString(1, queryLike);
      while (System.nanoTime() < deadline) {
        try (ResultSet rs = ps.executeQuery()) {
          rs.next();
          if (rs.getInt(1) > 0) {
            return;
          }
        }
        if (guard.isDone()) {
          throw new AssertionError("잠금 대기 없이 끝났습니다(경합 구간을 지나지 않음): " + queryLike);
        }
        Thread.sleep(10);
      }
    }
    throw new AssertionError("잠금 대기를 관측하지 못했습니다: " + queryLike);
  }

  /** 정지 UPDATE 를 커밋 전에 멈춘 원시 트랜잭션. close 가 롤백(미커밋 시)과 반환을 맡는다. */
  private Connection openSuspendTransaction() throws SQLException {
    Connection c = PostgresTestContainer.platformOwnerDataSource().getConnection();
    c.setAutoCommit(false);
    try (PreparedStatement ps =
        c.prepareStatement("update tenant set status = 'SUSPENDED' where id = ?")) {
      ps.setLong(1, tenantA);
      assertThat(ps.executeUpdate()).isEqualTo(1);
    }
    return c;
  }

  // ① 이미 정지된 테넌트 — 새 이메일·기존 계정 모두 409, 아무것도 남지 않는다.
  @Test
  void addMember_suspendedTenant_conflictAndNothingCreated() {
    long existing = newMember(DEFAULT_TEST_TENANT_ID, "existing");
    String email = "newbie-" + System.nanoTime() + "@acme.io";
    suspendCommitted();

    assertThatThrownBy(() -> addInA(newAccountRequest(email)))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.code()).isEqualTo("TENANT_SUSPENDED");
              assertThat(e.status().value()).isEqualTo(409);
              assertThat(e.getMessage()).isEqualTo("정지된 워크스페이스에는 멤버를 추가할 수 없습니다. 플랫폼 운영자에게 문의하세요");
            });
    assertThat(userRepository.findByUsernameIgnoreCase(email)).isEmpty();

    assertThatThrownBy(() -> addInA(existingAccountRequest(existing)))
        .isInstanceOf(CodedApiException.class)
        .extracting("code")
        .isEqualTo("TENANT_SUSPENDED");
    assertThat(membershipRepository.findInTenant(existing, tenantA)).isEmpty();
  }

  // ② 정지 UPDATE 가 커밋 전에 멈춘 동안 시작한 addMember 는 그 행 잠금에서 기다렸다가 409 로 끝난다.
  @Test
  void addMember_waitsForUncommittedSuspend_thenConflict() throws Exception {
    String email = "racer-" + System.nanoTime() + "@acme.io";
    try (Connection suspend = openSuspendTransaction()) {
      Future<AddMemberResponse> add = pool.submit(() -> addInA(newAccountRequest(email)));

      // 정지가 아직 커밋 전이므로 addMember 는 테넌트 행 공유 잠금에서 막혀 있어야 한다(없으면 그냥 지나가 201 로 붙는다).
      awaitLockWait("%for share%", add);
      assertThat(add.isDone()).as("정지 커밋 전에는 끝나지 않는다").isFalse();

      suspend.commit();

      assertThatThrownBy(() -> add.get(WAIT_SECONDS, TimeUnit.SECONDS))
          .isInstanceOf(ExecutionException.class)
          .cause()
          .isInstanceOfSatisfying(
              CodedApiException.class, e -> assertThat(e.code()).isEqualTo("TENANT_SUSPENDED"));
    }
    assertThat(statusOfA()).isEqualTo("SUSPENDED");
    assertThat(userRepository.findByUsernameIgnoreCase(email)).isEmpty();
    assertThat(
            ((Number)
                    dsl.fetchValue("select count(*) from membership where tenant_id = ?", tenantA))
                .intValue())
        .as("정지된 테넌트에는 호출자 외 멤버십이 없다")
        .isEqualTo(1);
  }

  // ③ 반대 방향 — addMember 가 잠금을 쥔 채 멈춘 동안 정지 UPDATE 는 기다리고, addMember 커밋 뒤에야 정지가 반영된다.
  @Test
  void suspend_waitsForInFlightAddMember_thenBothComplete() throws Exception {
    String email = "inflight-" + System.nanoTime() + "@acme.io";
    CountDownLatch lockedAndPaused = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    AtomicBoolean armed = new AtomicBoolean(true);
    // lockStatus 가 끝난 뒤(공유 잠금을 쥔 상태)에 호출되는 멤버 추가 단계에서 멈춘다.
    doAnswer(
            inv -> {
              if (armed.getAndSet(false)) {
                lockedAndPaused.countDown();
                if (!release.await(WAIT_SECONDS, TimeUnit.SECONDS)) {
                  throw new IllegalStateException("해제 신호가 오지 않았습니다");
                }
              }
              return inv.callRealMethod();
            })
        .when(tenantMemberAdder)
        .add(anyLong(), any(), any(), any(), any(), any());

    Future<AddMemberResponse> add = pool.submit(() -> addInA(newAccountRequest(email)));
    assertThat(lockedAndPaused.await(WAIT_SECONDS, TimeUnit.SECONDS)).isTrue();

    Future<Integer> suspend =
        pool.submit(
            () -> {
              try (Connection c = PostgresTestContainer.platformOwnerDataSource().getConnection();
                  PreparedStatement ps =
                      c.prepareStatement(
                          "update tenant set status = 'SUSPENDED' /* "
                              + SUSPEND_MARK
                              + " */ where id = ?")) {
                ps.setLong(1, tenantA);
                return ps.executeUpdate();
              }
            });
    try {
      // 정지 UPDATE 가 addMember 의 공유 잠금에 막혀 있어야 한다(없으면 즉시 반영돼 정지된 테넌트에 멤버가 붙는다).
      awaitLockWait("%" + SUSPEND_MARK + "%", suspend);
      assertThat(statusOfA()).as("addMember 커밋 전에는 정지가 반영되지 않는다").isEqualTo("ACTIVE");
    } finally {
      release.countDown();
    }

    AddMemberResponse res = add.get(WAIT_SECONDS, TimeUnit.SECONDS);
    assertThat(suspend.get(WAIT_SECONDS, TimeUnit.SECONDS)).isEqualTo(1);
    assertThat(res.created()).isTrue();
    assertThat(membershipRepository.findInTenant(res.userId(), tenantA)).isPresent();
    assertThat(statusOfA()).isEqualTo("SUSPENDED");
  }
}
