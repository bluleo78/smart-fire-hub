package com.smartfirehub.global.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import org.hamcrest.Matchers;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * 비활성화된 계정의 권한 표시 없는 쓰기 요청 차단(WD-2000) — 실제 필터·인터셉터·JWT 로 검증한다.
 *
 * <p>토큰은 비활성화 <b>전에</b> 발급한다 — 열려 있던 세션이 살아 있는 access token 으로 계속 쓰던 상황이다. 비활성화·재활성화는 운영자 API 로 한다.
 * 실제 필터가 TenantContext 를 지우므로 @AfterEach 에서 기본 테넌트를 다시 세운 뒤 정리한다.
 */
@AutoConfigureMockMvc
class DeactivatedAccountWriteGateTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Changed1234x";

  /** application-test.yml 의 {@code agent.internal-token} 값. */
  private static final String INTERNAL_TOKEN = "test-internal-token";

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private TenantProvisioningService provisioningService;

  @Autowired
  @Qualifier("requestMappingHandlerMapping")
  private RequestMappingHandlerMapping handlerMapping;

  private String marker;
  private long tenantId;
  private long operator;
  private String operatorToken;
  private long target;
  private String username;
  private String token;
  private final List<Long> users = new ArrayList<>();

  /** 테넌트·운영자·대상 사용자를 만들고, 열려 있던 세션을 재현하려고 토큰을 비활성화 전에 발급해 둔다. */
  @BeforeEach
  void setUp() {
    marker = "wd2000gate" + System.nanoTime();
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, marker);
    provisioningService.provisionDefaults(tenantId);
    operator = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-ops", "{noop}x");
    users.add(operator);
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, operator);
    operatorToken = jwtTokenProvider.generatePlatformAccessToken(operator, marker + "-ops");
    username = marker + "-target@example.com";
    target =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                passwordEncoder,
                username,
                username,
                PASSWORD,
                marker + "-target",
                tenantId)
            .id();
    users.add(target);
    token = jwtTokenProvider.generateAccessToken(target, username, tenantId);
    TenantContext.clear(); // 운영 조건 재현 — 플랫폼 요청은 TenantContext 없이 돈다
  }

  /** 커밋된 사용자·테넌트가 다른 테스트에 남지 않게 지운다. */
  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    List<Runnable> steps = new ArrayList<>();
    users.forEach(
        id -> steps.add(() -> TestUsers.cleanup(dsl, fixtureTransactionTemplate, id, tenantId)));
    steps.add(
        () ->
            TenantRlsTestSupport.deleteProvisionedTenantCascade(
                dsl, fixtureTransactionTemplate, tenantId));
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  /** 본인 정보 수정이 막히고 값이 그대로인지, 재활성화하면 같은 토큰으로 다시 되는지 본다. */
  @Test
  void deactivated_profileUpdate_isRejected_andKeepsValues() throws Exception {
    String nameBefore = column("name");
    String emailBefore = column("email");
    platformAccountAction("deactivate");

    expectRejected(perform(profileUpdate(), token));
    assertThat(column("name")).isEqualTo(nameBefore);
    assertThat(column("email")).isEqualTo(emailBefore);

    // 재활성화하면 같은 토큰으로 다시 된다
    platformAccountAction("activate");
    perform(profileUpdate(), token).andExpect(status().isNoContent());
  }

  /** 현재 비밀번호를 알아도 바꿀 수 없어야 한다 — 저장된 해시가 그대로인지 본다. */
  @Test
  void deactivated_passwordChange_isRejected_andKeepsPassword() throws Exception {
    String hashBefore = column("password");
    platformAccountAction("deactivate");

    expectRejected(perform(passwordChange(), token));
    assertThat(column("password")).isEqualTo(hashBefore);
  }

  /** 막힌 계정도 세션을 끝낼 수 있어야 하므로 로그아웃은 그대로 된다. */
  @Test
  void deactivated_logout_stillWorks() throws Exception {
    platformAccountAction("deactivate");

    perform(post("/api/v1/auth/logout"), token).andExpect(status().isNoContent());
  }

  /** 권한이 0 인 토큰이라도 활성 계정이면 막지 않는지 본다(테넌트 미선택). */
  @Test
  void activeWithoutTenant_passwordChange_stillWorks() throws Exception {
    String tenantless = jwtTokenProvider.generateAccessToken(target, username, null);

    perform(passwordChange(), tenantless).andExpect(status().isNoContent());
  }

  /** 멤버십 정지는 계정 비활성이 아니므로 본인 정보 수정은 그대로 된다. */
  @Test
  void suspendedMembership_profileUpdate_stillWorks() throws Exception {
    fixtureTransactionTemplate.executeWithoutResult(
        tx ->
            dsl.execute(
                "UPDATE membership SET status = 'SUSPENDED' WHERE user_id = ? AND tenant_id = ?",
                target,
                tenantId));

    perform(profileUpdate(), token).andExpect(status().isNoContent());
  }

  /** 예외 표시가 늘거나 줄면 실패한다 — 비활성 계정에 쓰기를 여는 것은 의도한 변경이어야 한다. */
  @Test
  void exemptHandlers_areExactlyTheSixAuthWrites() {
    Set<String> actual = new TreeSet<>();
    handlerMapping
        .getHandlerMethods()
        .forEach(
            (info, method) -> {
              if (method.hasMethodAnnotation(AllowedForDeactivatedAccount.class)) {
                // 한 핸들러가 여러 동사를 받아도 빠지지 않게 동사마다 적는다
                info.getMethodsCondition()
                    .getMethods()
                    .forEach(
                        verb ->
                            info.getPatternValues()
                                .forEach(p -> actual.add(verb.name() + " " + p)));
              }
            });

    assertThat(actual)
        .containsExactlyInAnyOrder(
            "POST /api/v1/auth/signup",
            "POST /api/v1/auth/login",
            "POST /api/v1/auth/refresh",
            "POST /api/v1/auth/logout",
            "POST /api/v1/auth/logout/session",
            "POST /api/v1/auth/select-tenant");
  }

  /** PUT 이 아닌 PATCH·DELETE 쓰기 API 도 같은 규칙으로 막히는지 본다. */
  @Test
  void deactivated_channelSettingsWrites_areRejected() throws Exception {
    platformAccountAction("deactivate");

    expectRejected(
        perform(
            patch("/api/v1/channels/settings/EMAIL/preference")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":false}"),
            token));
    expectRejected(perform(delete("/api/v1/channels/settings/SLACK"), token));
  }

  /** ai-agent 가 내부 토큰으로 대행하는 쓰기도 막혀야 한다 — 막힌 사용자가 AI 를 거쳐 우회하지 못하게. */
  @Test
  void deactivated_internalOnBehalfOfWrite_isRejected() throws Exception {
    platformAccountAction("deactivate");

    expectRejected(
        mockMvc.perform(
            profileUpdate()
                .header("Authorization", "Internal " + INTERNAL_TOKEN)
                .header(InternalCallHeaders.ON_BEHALF_OF, target)
                .header(InternalCallHeaders.ON_BEHALF_OF_TENANT, tenantId)));
  }

  /** 차단은 쓰기에만 걸리고 읽기 동작은 바뀌지 않는지 본다. */
  @Test
  void deactivated_profileRead_isUnchanged() throws Exception {
    platformAccountAction("deactivate");

    perform(get("/api/v1/users/me"), token).andExpect(status().isOk());
  }

  /** 주어진 access token 을 실어 요청한다 — 토큰 주인을 바꿔 가며 같은 요청을 쓰기 위함이다. */
  private ResultActions perform(MockHttpServletRequestBuilder request, String accessToken)
      throws Exception {
    return mockMvc.perform(request.header("Authorization", "Bearer " + accessToken));
  }

  /** 저장값이 바뀌었는지 가릴 수 있게 현재와 다른 이름·이메일로 본인 정보를 수정하는 요청. */
  private MockHttpServletRequestBuilder profileUpdate() {
    return put("/api/v1/users/me")
        .contentType(MediaType.APPLICATION_JSON)
        .content("{\"name\":\"바뀐이름\",\"email\":\"" + marker + "-new@example.com\"}");
  }

  /** 현재 비밀번호를 맞게 보내, 거절 원인이 비밀번호가 아니라 계정 상태임이 드러나는 변경 요청. */
  private MockHttpServletRequestBuilder passwordChange() {
    return put("/api/v1/users/me/password")
        .contentType(MediaType.APPLICATION_JSON)
        .content(
            "{\"currentPassword\":\"" + PASSWORD + "\",\"newPassword\":\"" + NEW_PASSWORD + "\"}");
  }

  /** 권한 안내가 아니라 계정 비활성 사유의 403 으로 막혔는지 확인한다. */
  private void expectRejected(ResultActions result) throws Exception {
    result
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ACCOUNT_DEACTIVATED"))
        .andExpect(jsonPath("$.message").value(Matchers.containsString("계정이 비활성화")));
  }

  /** 운영자 콘솔의 전역 계정 비활성화(deactivate)·재활성화(activate) API 를 부른다. */
  private void platformAccountAction(String action) throws Exception {
    perform(post("/api/platform/accounts/{id}/" + action, target), operatorToken)
        .andExpect(status().isNoContent());
  }

  /** 대상 사용자 행의 컬럼 값. 컬럼 이름은 이 테스트가 정한 상수만 넘긴다. */
  private String column(String name) {
    return (String) dsl.fetchValue("select " + name + " from \"user\" where id = ?", target);
  }
}
