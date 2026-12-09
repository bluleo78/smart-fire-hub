package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.audit.dto.AuditLogResponse;
import com.smartfirehub.auth.dto.LoginRequest;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.platform.service.PlatformAuditLogService;
import com.smartfirehub.platform.service.PlatformAuthService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;

/** 운영자 콘솔 로그인 성공·실패가 감사 로그(tenant_id NULL)에 남는지 확인한다(WD-1311). 실패 응답(상태·본문)은 사유와 무관하게 그대로여야 한다. */
@AutoConfigureMockMvc
class PlatformLoginAuditTest extends IntegrationTestBase {

  private static final String PASSWORD = "P7aOpsPassw0rd!";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformAuditLogService platformAuditLogService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private PlatformAuthService platformAuthService;

  private Long previousTenant;
  private final List<Long> createdUserIds = new ArrayList<>();

  /** 로그인을 시도한 모든 아이디 — 실패 카운터·사용자 없는 감사 행을 지우는 데 쓴다. */
  private final List<String> triedUsernames = new ArrayList<>();

  /** 운영자 콘솔 요청은 테넌트 컨텍스트가 없다 — 시험도 같은 조건에서 돌려 행이 tenant_id NULL 로 들어가게 한다. */
  @BeforeEach
  void clearTenantContext() {
    previousTenant = TenantContext.get();
    TenantContext.clear();
  }

  @AfterEach
  void cleanup() {
    for (Long id : createdUserIds) {
      dsl.execute("delete from platform_user_role where user_id = ?", id);
      TestUsers.cleanup(dsl, fixtureTransactionTemplate, id, DEFAULT_TEST_TENANT_ID);
    }
    createdUserIds.clear();
    // 실패 카운터를 남기면 같은 묶음의 다른 로그인 시험이 IP 제한(127.0.0.1 계정 10개)에 걸려 429 가 될 수 있다.
    // user_id 가 없는 행(없는 아이디)은 TestUsers.cleanup 이 지우지 못하므로 아이디로 지운다.
    for (String name : triedUsernames) {
      dsl.execute("delete from login_attempts where username = ?", name);
      dsl.execute("delete from login_ip_failures where username = ?", name);
      TenantRlsTestSupport.runInTenantTransaction(
          fixtureTransactionTemplate,
          null,
          () -> dsl.execute("delete from audit_log where username = ? and user_id is null", name));
    }
    triedUsernames.clear();
    if (previousTenant != null) {
      TenantContext.set(previousTenant);
    }
  }

  private String createUser(boolean operator) {
    String uniq = "wd1311-" + UUID.randomUUID().toString().substring(0, 8);
    long id =
        TenantRlsTestSupport.insertUserWithPassword(dsl, uniq, passwordEncoder.encode(PASSWORD));
    createdUserIds.add(id);
    triedUsernames.add(uniq);
    if (operator) {
      TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, id);
    }
    return uniq;
  }

  private int login(String username, String password) throws Exception {
    return mockMvc
        .perform(
            post("/api/platform/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"%s\",\"password\":\"%s\"}".formatted(username, password)))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  /** tenant 없이(= tenant_id NULL 행이 보이게) 사용자 이름으로 감사 행을 조회한다. */
  private List<Record> rows(String username) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        null,
        () ->
            dsl.fetch(
                "select user_id, username, action_type, result, tenant_id,"
                    + " metadata->>'plane' as plane, metadata->>'reason' as reason"
                    + " from audit_log where username = ? order by id",
                username));
  }

  @Test
  void login_success_auditedAsPlatformLogin() throws Exception {
    String username = createUser(true);

    assertThat(login(username, PASSWORD)).isEqualTo(200);

    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    Record r = rows.get(0);
    assertThat(r.get("action_type", String.class)).isEqualTo("LOGIN");
    assertThat(r.get("result", String.class)).isEqualTo("SUCCESS");
    assertThat(r.get("tenant_id")).isNull();
    assertThat(r.get("plane", String.class)).isEqualTo("platform");
    assertThat(r.get("user_id")).isNotNull();
  }

  @Test
  void login_wrongPassword_auditedBadPassword() throws Exception {
    String username = createUser(true);

    assertThat(login(username, "wrong-pass")).isEqualTo(401);

    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("action_type", String.class)).isEqualTo("LOGIN");
    assertThat(rows.get(0).get("result", String.class)).isEqualTo("FAILURE");
    assertThat(rows.get(0).get("reason", String.class)).isEqualTo("BAD_PASSWORD");
    assertThat(rows.get(0).get("tenant_id")).isNull();
  }

  @Test
  void login_unknownUser_auditedUnknownUser() throws Exception {
    String username = "ghost-" + UUID.randomUUID().toString().substring(0, 8);
    triedUsernames.add(username);

    assertThat(login(username, PASSWORD)).isEqualTo(401);

    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("reason", String.class)).isEqualTo("UNKNOWN_USER");
    assertThat(rows.get(0).get("user_id")).isNull();
    assertThat(rows.get(0).get("tenant_id")).isNull();
  }

  @Test
  void login_nonOperator_auditedNotOperator_responseUnchanged() throws Exception {
    String username = createUser(false);

    // 비밀번호가 맞아도 운영자가 아니면 401 — 틀린 비밀번호와 같은 응답이어야 한다.
    assertThat(login(username, PASSWORD)).isEqualTo(401);

    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("reason", String.class)).isEqualTo("NOT_OPERATOR");
  }

  @Test
  void login_deactivatedOperator_auditedDeactivated() throws Exception {
    String username = createUser(true);
    dsl.execute("update \"user\" set is_active = false where username = ?", username);

    // 비활성 계정 응답은 기존 그대로(UserDeactivatedException → 401).
    assertThat(login(username, PASSWORD)).isEqualTo(401);
    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("reason", String.class)).isEqualTo("DEACTIVATED");
  }

  @Test
  void login_fifthFailure_auditsAccountLocked() throws Exception {
    String username = createUser(true);

    for (int i = 0; i < 5; i++) {
      assertThat(login(username, "wrong-pass")).isEqualTo(401);
    }

    List<Record> rows = rows(username);
    assertThat(rows.stream().filter(r -> "ACCOUNT_LOCKED".equals(r.get("action_type"))).count())
        .isEqualTo(1);
    assertThat(rows.stream().filter(r -> "BAD_PASSWORD".equals(r.get("reason"))).count())
        .isEqualTo(5);
  }

  @Test
  void login_lockedRepeated_auditedOncePerMinute() throws Exception {
    String username = createUser(true);
    for (int i = 0; i < 5; i++) {
      login(username, "wrong-pass");
    }

    // 잠김 응답 코드는 기존 그대로(AccountLockedException → 429).
    for (int i = 0; i < 3; i++) {
      assertThat(login(username, "wrong-pass")).isEqualTo(429);
    }

    List<Record> rows = rows(username);
    assertThat(rows.stream().filter(r -> "LOCKED".equals(r.get("reason"))).count()).isEqualTo(1);
  }

  @Test
  void login_auditVisibleInPlatformAuditSearch() throws Exception {
    String username = createUser(true);
    assertThat(login(username, "wrong-pass")).isEqualTo(401);
    assertThat(login(username, PASSWORD)).isEqualTo(200);

    PageResponse<AuditLogResponse> page =
        platformAuditLogService.search(username, null, "LOGIN", null, null, 0, 20);

    assertThat(page.content()).hasSize(2);
  }

  /**
   * 같은 브라우저에 열린 테넌트 화면이 살아 있는 테넌트 Bearer 를 함께 보내도 운영자 로그인 감사 행은 tenant_id NULL 이어야 한다 — 그 테넌트 관리자에게
   * 운영자 계정·시도가 보이지 않고, 운영자 감사 조회에서 빠지지 않게(WD-1311).
   */
  @Test
  void login_withTenantBearer_stillAuditedWithoutTenant() throws Exception {
    String username = createUser(true);
    String tenantToken = jwtTokenProvider.generateAccessToken(1L, "user", DEFAULT_TEST_TENANT_ID);

    int wrong =
        mockMvc
            .perform(
                post("/api/platform/auth/login")
                    .header("Authorization", "Bearer " + tenantToken)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        "{\"username\":\"%s\",\"password\":\"wrong-pass\"}".formatted(username)))
            .andReturn()
            .getResponse()
            .getStatus();

    assertThat(wrong).isEqualTo(401);
    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("tenant_id")).isNull();
    assertThat(platformAuditLogService.search(username, null, "LOGIN", null, null, 0, 20).content())
        .hasSize(1);
  }

  /**
   * 테넌트 컨텍스트가 남은 채 운영자 로그인을 부르면 거부한다(WD-1311 리뷰 후속) — 그대로 두면 감사 행이 그 테넌트로 들어가 운영자 감사 조회에서 빠진다. 거부는
   * 트랜잭션·감사 쓰기 전이라 행도 남지 않는다.
   */
  @Test
  void login_withTenantContext_rejectedBeforeAudit() {
    String username = createUser(true);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);

    assertThatThrownBy(() -> platformAuthService.login(new LoginRequest(username, PASSWORD)))
        .isInstanceOf(IllegalStateException.class);

    TenantContext.clear();
    assertThat(rows(username)).isEmpty();
  }
}
