package com.smartfirehub.auth.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.same;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.global.platformdb.PlatformTenantSession;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.sql.Connection;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 로그인 성공 경로가 테넌트를 심은 커넥션을 풀에 돌려주기 전에 지우는지 고정하는 통합 테스트(WD-1380).
 *
 * <p>왜: {@code AuthService.login} 은 성공하면 활성 테넌트를 {@link
 * PlatformTenantSession#applyToCurrentTransaction} 으로 그 트랜잭션의 커넥션에 심는다. Tibero 처럼 값이 세션 범위로 남는 DB
 * 에서는 이 값이 트랜잭션 끝에 지워지지 않으면 풀로 돌아간 커넥션을 다음 요청이 물려받아 다른 테넌트를 보게 된다. 그 보장은 {@code
 * TenantAwareTransactionManager.doCleanupAfterCompletion}(WD-492)이 {@code clearConnection} 을 부르는
 * 것으로 이미 있다 — 이 테스트는 로그인 경로에서 그 보장이 유지되는지(심은 바로 그 커넥션이 지워지는지)를 고정한다.
 *
 * <p>실제 HTTP 경로(MockMvc → 컨트롤러 → AuthService → PostgreSQL)로 본다. 클래스 레벨 트랜잭션이 없어 로그인 트랜잭션이 운영처럼
 * 커밋된다. 테스트마다 새 아이디·새 테넌트·새 요청 IP 를 쓰고 끝나면 지운다.
 */
@AutoConfigureMockMvc
class LoginTenantContextCleanupTest extends IntegrationTestBase {

  private static final String PASSWORD = "CleanupPassw0rd!";
  private static final String LOGIN_URL = "/api/v1/auth/login";

  /** 테스트마다 다른 마지막 옥텟을 주기 위한 순번(같은 JVM 안에서 IP 키가 겹치지 않게). */
  private static final AtomicInteger NEXT_OCTET = new AtomicInteger(1);

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private TransactionTemplate tx;

  /** 트랜잭션에 묶인 커넥션 홀더를 찾는 키 — 트랜잭션 매니저가 쓰는 @Primary 데이터소스. */
  @Autowired private DataSource dataSource;

  /** 심기·지우기 호출을 가로채 보려고 감싼다(실제 동작은 그대로 부른다). 테스트마다 자동으로 초기화된다. */
  @MockitoSpyBean private PlatformTenantSession tenantSession;

  private String prefix;
  private Long userId;
  private Long tenantId;
  private String ipKey;

  @BeforeEach
  void setUp() {
    prefix = "lgclean-" + UUID.randomUUID().toString().substring(0, 8);
  }

  @AfterEach
  void tearDown() {
    // 로그인 감사 행은 테넌트 태그가 붙어 그 테넌트 컨텍스트에서만 지워진다(RLS) — 사용자 삭제 전에 비운다.
    TenantRlsTestSupport.runInTenantTransaction(
        tx, null, () -> dsl.execute("delete from audit_log where username like ? || '%'", prefix));
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () -> dsl.execute("delete from audit_log where username like ? || '%'", prefix));
    if (tenantId != null) {
      TenantRlsTestSupport.runInTenantTransaction(
          tx,
          tenantId,
          () -> dsl.execute("delete from audit_log where username like ? || '%'", prefix));
    }
    if (userId != null) {
      TenantRlsTestSupport.deleteMembership(dsl, userId);
      dsl.execute("delete from refresh_token where user_id = ?", userId);
      dsl.execute("delete from platform_user_role where user_id = ?", userId);
      TenantRlsTestSupport.deleteUser(dsl, userId);
    }
    dsl.execute("delete from login_attempts where username like ? || '%'", prefix);
    if (ipKey != null) {
      dsl.execute("delete from login_ip_failures where ip_key = ?", ipKey);
    }
    if (tenantId != null) {
      TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    }
    TenantContext.clear();
  }

  @Test
  @DisplayName("로그인 성공 뒤 테넌트를 심은 커넥션을 풀에 돌려주기 전에 지운다")
  void 로그인_성공_뒤_테넌트를_심은_커넥션을_반납_전에_지운다() throws Exception {
    loginAndAssertPlantedConnectionCleared(PASSWORD, 200);
  }

  @Test
  @DisplayName("실패 로그인 감사가 성공해도 심은 커넥션을 풀에 돌려주기 전에 지운다")
  void 실패_로그인_감사가_성공해도_심은_커넥션을_반납_전에_지운다() throws Exception {
    // 틀린 비밀번호여도 감사가 그 테넌트를 저장점(NESTED) 안에서 심는다 — 저장점은 바깥 로그인 트랜잭션과 같은 커넥션을 쓴다.
    loginAndAssertPlantedConnectionCleared("wrong-" + PASSWORD, 401);
    // 감사가 실패하지 않았으므로 실패 뒤 비우기 경로(clearTenantAfterFailure)는 타지 않는다.
    verify(tenantSession, never()).clearCurrentTransaction();
  }

  /**
   * 활성 멤버십이 하나인 사용자로 로그인하고, 테넌트를 심은 바로 그 커넥션이 그 뒤에(= 트랜잭션 끝, 풀에 돌려주기 전에) 지워졌는지 본다.
   *
   * <p>왜 커넥션 동일성까지 보나: 로그인 중 다른 트랜잭션(시도 카운터 등)도 끝날 때 {@code clearConnection} 을 부르므로, 「아무 커넥션이나
   * 지워짐」으로는 심은 커넥션이 지워졌다는 증거가 되지 않는다.
   */
  private void loginAndAssertPlantedConnectionCleared(String password, int expectedStatus)
      throws Exception {
    String username = prefix + "-u";
    userId =
        TenantRlsTestSupport.insertUserWithPassword(
            dsl, username, passwordEncoder.encode(PASSWORD));
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "lgclean");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    ipKey = "198.51.100." + (NEXT_OCTET.getAndIncrement() % 250 + 1);
    AtomicReference<Connection> planted = captureConnectionOnApply();

    int status =
        mockMvc
            .perform(
                post(LOGIN_URL)
                    .with(
                        req -> {
                          req.setRemoteAddr(ipKey);
                          return req;
                        })
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        "{\"username\":\"%s\",\"password\":\"%s\"}".formatted(username, password)))
            .andReturn()
            .getResponse()
            .getStatus();

    assertThat(status).isEqualTo(expectedStatus);
    Connection connection = planted.get();
    assertThat(connection).as("테넌트를 심을 때 트랜잭션에 묶여 있던 커넥션").isNotNull();
    InOrder order = inOrder(tenantSession);
    order.verify(tenantSession).applyToCurrentTransaction(tenantId);
    order.verify(tenantSession, atLeastOnce()).clearConnection(same(connection));
  }

  /**
   * {@code applyToCurrentTransaction} 이 불리는 순간 현재 트랜잭션에 묶인 커넥션을 담아 돌려주는 도우미(실제 심기는 그대로 수행한다).
   *
   * <p>왜: 「심은 커넥션」과 「나중에 지워진 커넥션」이 같은 객체인지 비교하려면 심는 시점의 커넥션을 붙잡아 둬야 한다. 트랜잭션 홀더에서 직접 꺼내므로 풀이 감싼 같은
   * 객체를 트랜잭션 매니저도 본다.
   */
  private AtomicReference<Connection> captureConnectionOnApply() {
    AtomicReference<Connection> captured = new AtomicReference<>();
    doAnswer(
            inv -> {
              ConnectionHolder holder =
                  (ConnectionHolder) TransactionSynchronizationManager.getResource(dataSource);
              captured.set(holder.getConnection());
              return inv.callRealMethod();
            })
        .when(tenantSession)
        .applyToCurrentTransaction(anyLong());
    return captured;
  }
}
