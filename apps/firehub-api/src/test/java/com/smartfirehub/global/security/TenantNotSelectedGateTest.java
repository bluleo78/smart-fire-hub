package com.smartfirehub.global.security;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TestUsers;
import org.hamcrest.Matchers;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * 테넌트 미선택 토큰의 권한 필요 요청 구분(WD-1412) — 실제 필터·인터셉터·JWT 로 검증한다.
 *
 * <p>미선택 토큰은 권한이 0 이라 예전에는 「관리자에게 권한을 요청하세요」 403 을 받아 원인(워크스페이스를 안 고름)을 알 수 없었다. 이제는 code
 * TENANT_NOT_SELECTED 와 select-tenant 안내 문구로 구분해 거절한다. 비트랜잭션이라 필터가 TenantContext 를 지우므로 @AfterEach
 * 에서 기본 테넌트를 다시 세운 뒤 정리한다(PasswordChangeGateTest 와 같은 함정).
 */
@AutoConfigureMockMvc
class TenantNotSelectedGateTest extends IntegrationTestBase {

  private static final String NOT_SELECTED_MESSAGE =
      "워크스페이스를 선택해야 이 작업을 할 수 있습니다. 워크스페이스를 고른 뒤 다시 시도하세요. (API: POST /api/v1/auth/select-tenant)";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private JwtTokenProvider jwtTokenProvider;

  private long userId;
  private String username;
  private long secondTenantId;

  @BeforeEach
  void setUp() {
    username = "tns-" + System.nanoTime() + "@example.com";
    // 기본 테넌트 USER 역할 — pipeline:read 가 없다(ADMIN 에만 있음).
    userId =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                passwordEncoder,
                username,
                username,
                "TempPass1x",
                "TNS",
                DEFAULT_TEST_TENANT_ID)
            .id();
    // 멤버십이 둘인 사용자 — 로그인하면 테넌트 미선택 토큰을 받는 실제 상황.
    secondTenantId =
        dsl.fetchOne(
                "insert into tenant (slug, name, status) values (?, ?, 'ACTIVE') returning id",
                "tns-" + System.nanoTime(),
                "TNS 두번째")
            .get(0, Long.class);
    dsl.execute(
        "insert into membership (user_id, tenant_id, role, status) values (?, ?, 'MEMBER', 'ACTIVE')",
        userId,
        secondTenantId);
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
    dsl.execute("delete from tenant where id = ?", secondTenantId);
  }

  private String tenantlessToken() {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, username, null);
  }

  @Test
  void tenantlessToken_permissionEndpoint_rejectedAsTenantNotSelected() throws Exception {
    mockMvc
        .perform(get("/api/v1/pipelines").header("Authorization", tenantlessToken()))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("TENANT_NOT_SELECTED"))
        .andExpect(jsonPath("$.message").value(NOT_SELECTED_MESSAGE))
        .andExpect(jsonPath("$.message").value(Matchers.not(Matchers.containsString("필요 권한"))));
  }

  @Test
  void tenantToken_withoutPermission_keepsMissingPermissionMessage() throws Exception {
    String token =
        "Bearer " + jwtTokenProvider.generateAccessToken(userId, username, DEFAULT_TEST_TENANT_ID);
    mockMvc
        .perform(get("/api/v1/pipelines").header("Authorization", token))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(Matchers.containsString("필요 권한: pipeline:read")))
        .andExpect(jsonPath("$.code").doesNotExist());
  }

  @Test
  void deactivatedAccount_tenantlessToken_reportsAccountDeactivated() throws Exception {
    dsl.execute("update \"user\" set is_active = false where id = ?", userId);
    mockMvc
        .perform(get("/api/v1/pipelines").header("Authorization", tenantlessToken()))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ACCOUNT_DEACTIVATED"));
  }

  /** 고를 수 있는 워크스페이스가 없으면(전부 정지) select-tenant 안내가 무의미하므로 기존 권한 안내를 유지한다. */
  @Test
  void tenantlessToken_noActiveMembership_keepsMissingPermissionMessage() throws Exception {
    dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", userId);
    mockMvc
        .perform(get("/api/v1/pipelines").header("Authorization", tenantlessToken()))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(Matchers.containsString("필요 권한: pipeline:read")))
        .andExpect(jsonPath("$.code").doesNotExist());
  }

  @Test
  void tenantlessToken_nonPermissionEndpoint_unchanged() throws Exception {
    mockMvc
        .perform(get("/api/v1/users/me").header("Authorization", tenantlessToken()))
        .andExpect(status().isOk());
  }

  @Test
  void afterSelectTenant_sameUser_allowed() throws Exception {
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID, "ADMIN");
    MvcResult selected =
        mockMvc
            .perform(
                post("/api/v1/auth/select-tenant")
                    .header("Authorization", tenantlessToken())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{\"tenantId\":" + DEFAULT_TEST_TENANT_ID + "}"))
            .andExpect(status().isOk())
            .andReturn();
    String accessToken =
        JsonPath.read(selected.getResponse().getContentAsString(), "$.accessToken");
    mockMvc
        .perform(get("/api/v1/pipelines").header("Authorization", "Bearer " + accessToken))
        .andExpect(status().isOk());
  }
}
