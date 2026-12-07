package com.smartfirehub.analytics.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 저장 쿼리 실행 취소(WD-1245) 통합 테스트 — 실제 PG 에서 오래 도는 쿼리를 다른 스레드로 돌리고 등록부로 취소해, 쿼리가 끊기고 동시 실행 허가가 바로 돌아오는지
 * 본다. 이 테스트는 트랜잭션으로 감싸지 않는다(실행 서비스가 스스로 트랜잭션을 열고 다른 스레드에서 돌기 때문).
 */
class AnalyticsQueryRunCancelIntegrationTest extends IntegrationTestBase {

  /** 15초 이상 걸리는 쿼리 — 취소하지 않으면 statement_timeout(30초)까지 돈다. */
  private static final String SLOW_SQL =
      "SELECT count(*) FROM generate_series(1,30000) a, generate_series(1,30000) b";

  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private ClearanceResolver clearanceResolver;
  @Autowired private GuardedSqlExecutor guardedSqlExecutor;
  @Autowired private AnalyticsQueryRunRegistry registry;
  @Autowired private AnalyticsQueryConcurrencyGate gate;

  private SecurityFixture fx;
  private long userId;
  private long roleId;
  private Clearance clearance;
  private final ExecutorService pool = Executors.newSingleThreadExecutor();

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    userId = fx.createUser("runcancel_u");
    fx.removeUserRole(userId);
    roleId = fx.createRole("runcancel_r_" + System.nanoTime(), fx.levelId("민감"), "dataset:read");
    fx.assignRole(userId, roleId);
    clearance = clearanceResolver.resolve(userId);
  }

  @AfterEach
  void tearDown() {
    pool.shutdownNow();
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    fx.deleteUser(userId);
    fx.deleteRole(roleId);
  }

  /** 다른 스레드에서 등록부 범위 안에 느린 쿼리를 실행한다 — 운영의 요청 스레드처럼 테넌트를 세운다. */
  private Future<AnalyticsQueryResponse> runInScope(UUID key, String sql) {
    return pool.submit(
        () -> {
          TenantContext.set(DEFAULT_TEST_TENANT_ID);
          try (var scope = registry.open(userId, key)) {
            return guardedSqlExecutor.executeAnalytics(clearance, sql, 1000, true);
          } finally {
            TenantContext.clear();
          }
        });
  }

  @Test
  void cancel_stopsRunningQuery_andReleasesPermit() throws Exception {
    UUID key = UUID.randomUUID();
    long start = System.nanoTime();
    Future<AnalyticsQueryResponse> f = runInScope(key, SLOW_SQL);

    // 쿼리가 허가를 쥘 때까지 기다린다.
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    while (gate.activeFor(userId) != 1 && System.nanoTime() < deadline) {
      Thread.sleep(20);
    }
    assertThat(gate.activeFor(userId)).isEqualTo(1);
    // 쿼리가 실제로 DB 에서 돌기 시작하도록 잠깐 둔다.
    Thread.sleep(500);

    long cancelStart = System.nanoTime();
    registry.cancel(userId, key);
    long cancelMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - cancelStart);

    assertThat(cancelMs).as("취소 요청은 허가 반납까지 5초 안에 반환").isLessThan(5000);
    assertThat(gate.activeFor(userId)).as("반환 직후 허가가 돌아와 있다").isZero();

    AnalyticsQueryResponse r = f.get(5, TimeUnit.SECONDS);
    assertThat(r.error()).isEqualTo(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
    long totalMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    assertThat(totalMs).as("전체 경과 10초 미만").isLessThan(10_000);
  }

  @Test
  void tombstone_preventsExecution() throws Exception {
    UUID key = UUID.randomUUID();
    // 취소가 실행보다 먼저 도착 — 묘비가 남는다.
    registry.cancel(userId, key);

    long start = System.nanoTime();
    Future<AnalyticsQueryResponse> f = runInScope(key, SLOW_SQL);
    AnalyticsQueryResponse r = f.get(5, TimeUnit.SECONDS);
    long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);

    assertThat(r.error()).isEqualTo(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
    assertThat(ms).as("SQL 을 돌리지 않고 바로 취소 응답").isLessThan(1000);
    assertThat(gate.activeFor(userId)).isZero();
  }

  @Test
  void noScope_behavesAsBefore() {
    AnalyticsQueryResponse r = guardedSqlExecutor.executeAnalytics(clearance, "SELECT 1", 10, true);

    assertThat(r.error()).isNull();
    assertThat(r.rows()).hasSize(1);
  }
}
