package com.smartfirehub.role;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.ObjectMapper;

/**
 * 역할 부여·회수·역할 권한 추가는 호출자 자신의 범위 안에서만 된다(WD-116, 사람 결정 A안).
 *
 * <p>실제 HTTP(MockMvc + 실제 JWT) 로 검증한다 — 결함 보고가 "role:read + role:assign 만 가진 사용자가 PUT 으로 204 를 받는다"
 * 였으므로, 서비스 가드가 컨트롤러·예외 매핑(403 + 한국어 메시지)까지 실제로 이어지는지를 같은 경로로 고정한다.
 *
 * <p>구성(새 테넌트 A, 비트랜잭션 — 요청이 각자 커밋되므로 정리는 tearDown 에서): admin1·admin2(ADMIN — 둘이라 "마지막 ADMIN" 409 가
 * 먼저 걸리지 않는다), delegate(DELEGATE 역할만 — role:read·role:assign·user:read·user:write, 등급 '내부'),
 * writer(WRITER 역할만 — role:read·role:write·dataset:read, 등급 '내부'), target(USER). 위임자·작성자는 USER 를 떼어
 * 범위가 정확히 그 역할로만 정해지게 한다.
 *
 * <p>WD-140(허용 목록): 역할에 붙은 데이터셋 허용 항목도 범위에 든다. 해당 테스트는 {@link #setUpAllowlistScenario()} 로 따로 구성한다
 * — '기밀'(허용 목록 필요) 데이터셋과 '민감'(허용 목록 불필요) 데이터셋, 그 허용 목록에 올라 있는 '공개' 역할(dataset:read 만 — 권한·등급은 위임자
 * 범위 안이라 거부가 오직 허용 목록 판정에서 나와야 한다), 등급 '기밀' 위임자(aclDelegate, 허용 목록에는 없음).
 *
 * <p>WD-141(역할 삭제): 삭제는 보유자 전원에게서의 회수이므로 같은 범위를 받는다. 삭제자(deleter — role:read·role:delete 만, 등급
 * '내부')는 {@link #deleter()} 로 필요한 테스트에서만 만든다.
 */
@AutoConfigureMockMvc
class RoleGrantScopeTest extends IntegrationTestBase {

  private static final String ROLE_SCOPE_MESSAGE = "자신에게 없는 권한·등급을 가진 역할은 부여하거나 회수할 수 없습니다";
  private static final String ADMIN_ROLE_MESSAGE = "시스템 ADMIN 역할은 ADMIN 만 부여하거나 회수할 수 있습니다";
  private static final String PERMISSION_SCOPE_MESSAGE = "자신에게 없는 권한은 역할에 추가할 수 없습니다";
  private static final String DELETE_SCOPE_MESSAGE = "자신에게 없는 권한·등급을 가진 역할은 삭제할 수 없습니다";
  private static final String DELETE_ALLOWLIST_MESSAGE =
      "자신이 열람할 수 없는 데이터셋의 허용 목록이 붙은 역할은 삭제할 수 없습니다";
  private static final String PERMISSIONS_EDIT_SCOPE_MESSAGE =
      "자신에게 없는 권한·등급을 가진 역할의 권한은 바꿀 수 없습니다";
  private static final String PERMISSIONS_EDIT_ALLOWLIST_MESSAGE =
      "자신이 열람할 수 없는 데이터셋의 허용 목록이 붙은 역할의 권한은 바꿀 수 없습니다";
  private static final String CLEARANCE_SCOPE_MESSAGE = "자신에게 없는 권한·등급을 가진 역할은 열람 등급을 바꿀 수 없습니다";
  private static final String CLEARANCE_ALLOWLIST_MESSAGE =
      "자신이 열람할 수 없는 데이터셋의 허용 목록이 붙은 역할은 열람 등급을 바꿀 수 없습니다";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private TenantProvisioningService provisioningService;
  @Autowired private ObjectMapper objectMapper;

  private long tenantA;
  private long admin1;
  private long admin2;
  private long delegate;
  private long writer;
  private long target;

  private long adminRole;
  private long userRole;
  private long delegateRole;
  private long writerRole;

  /** 위임자 범위 안: 위임자가 가진 권한(role:read)만, 등급 '내부'(= 위임자 등급). */
  private long inScopeRole;

  /** 위임자에게 없는 권한(audit:read), 등급 '내부'. */
  private long lackingPermRole;

  /** 권한은 범위 안(role:read)이지만 등급 '민감' — 위임자('내부')보다 높다. */
  private long highClearanceRole;

  private final List<Long> users = new ArrayList<>();

  // ── WD-140 허용 목록 시나리오(setUpAllowlistScenario 가 채운다) ──
  private static final String ALLOWLIST_SCOPE_MESSAGE =
      "자신이 열람할 수 없는 데이터셋의 허용 목록이 붙은 역할은 부여하거나 회수할 수 없습니다";

  /** 등급 '기밀' + dataset:read 를 가진 위임자 — 등급·권한으로는 기밀 데이터셋을 볼 수 있지만 허용 목록에 없다. */
  private long aclDelegate;

  private long aclDelegateRole;

  /** '기밀'(allowlist_required=TRUE) 데이터셋. */
  private long secretDs;

  /** 기밀 데이터셋 허용 목록에 올라 있는 역할(등급 '공개', dataset:read 만). */
  private long listedRole;

  /** '민감'(allowlist_required=FALSE) 데이터셋 허용 목록에 올라 있는 역할(등급 '공개', dataset:read 만). */
  private long sensitiveListedRole;

  @BeforeEach
  void setUp() {
    tenantA = TenantRlsTestSupport.createActiveTenant(dsl, "wd116-a");
    provisioningService.provisionDefaults(tenantA);
    adminRole = roleId("ADMIN");
    userRole = roleId("USER");

    admin1 = member("admin1");
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, admin1, tenantA, "ADMIN");
    admin2 = member("admin2");
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, admin2, tenantA, "ADMIN");

    delegateRole =
        createRole("DELEGATE", "내부", "role:read", "role:assign", "user:read", "user:write");
    delegate = member("delegate");
    replaceRoles(delegate, delegateRole);

    writerRole = createRole("WRITER", "내부", "role:read", "role:write", "dataset:read");
    writer = member("writer");
    replaceRoles(writer, writerRole);

    target = member("target");

    inScopeRole = createRole("IN_SCOPE", "내부", "role:read");
    lackingPermRole = createRole("LACKING_PERM", "내부", "audit:read");
    highClearanceRole = createRole("HIGH_CLEARANCE", "민감", "role:read");
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    List<Runnable> steps = new ArrayList<>();
    // 허용 항목·데이터셋은 role·security_level·user(created_by) 를 참조하므로 가장 먼저 지운다.
    steps.add(
        () ->
            inTenantFixture(
                tenantA,
                () -> {
                  dsl.execute("delete from dataset_access_grant where tenant_id = ?", tenantA);
                  dsl.execute("delete from dataset where tenant_id = ?", tenantA);
                }));
    users.forEach(
        id -> steps.add(() -> TestUsers.cleanup(dsl, fixtureTransactionTemplate, id, tenantA)));
    steps.add(
        () ->
            TenantRlsTestSupport.deleteProvisionedTenantCascade(
                dsl, fixtureTransactionTemplate, tenantA));
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  // ── 역할 부여·회수(PUT /users/{id}/roles) ─────────────────────────────────────

  /** 결함 재현 1: role:assign 위임자가 자기에게 시스템 ADMIN 을 붙이면 403, 역할은 그대로. */
  @Test
  void delegate_cannotGrantSelfAdmin() throws Exception {
    putRoles(delegate, delegate, delegateRole, adminRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ADMIN_ROLE_MESSAGE));

    assertThat(roleIdsOf(delegate)).containsExactly(delegateRole);
  }

  /** 결함 재현 2: 위임자가 다른 관리자의 ADMIN 을 떼면 403, 그 관리자는 ADMIN 유지. */
  @Test
  void delegate_cannotRemoveAnotherAdminsAdmin() throws Exception {
    putRoles(delegate, admin2, userRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ADMIN_ROLE_MESSAGE));

    assertThat(roleIdsOf(admin2)).contains(adminRole);
  }

  /** 위임자에게 없는 권한을 가진 역할은 부여할 수 없다. */
  @Test
  void delegate_cannotGrantRoleWithPermissionTheyLack() throws Exception {
    putRoles(delegate, target, userRole, lackingPermRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ROLE_SCOPE_MESSAGE));

    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  /** 위임자보다 열람 등급이 높은 역할은 부여할 수 없다(권한은 범위 안이어도). */
  @Test
  void delegate_cannotGrantRoleWithHigherClearance() throws Exception {
    putRoles(delegate, target, userRole, highClearanceRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ROLE_SCOPE_MESSAGE));

    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  /** 범위 밖 역할은 회수도 할 수 없다 — 회수도 "바뀌는 역할" 이다. */
  @Test
  void delegate_cannotRevokeOutOfScopeRole() throws Exception {
    grant(target, highClearanceRole);

    putRoles(delegate, target, userRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ROLE_SCOPE_MESSAGE));

    assertThat(roleIdsOf(target)).contains(highClearanceRole);
  }

  /** 범위 안의 역할은 부여할 수 있다(과잉 차단 방지). */
  @Test
  void delegate_canGrantInScopeRole() throws Exception {
    putRoles(delegate, target, userRole, inScopeRole).andExpect(status().isNoContent());

    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, inScopeRole);
  }

  /**
   * WD-1197: USER 가 빠진 회원을 role:assign 위임자가 저장하면 서버가 USER 를 자동으로 더한다. 이 자동 추가는 위임자가 고른 변경이 아니므로 범위
   * 판정에 들지 않아야 한다 — 들어가면 USER 가 위임자 범위 밖일 때 403 이 난다. 그래서 USER 에 위임자에게 없는 권한을 붙인 채 좁은 위임자를 따로 만들어,
   * USER 가 범위 밖일 때도 자동 추가만 일어나는 저장이 403 없이 통과하는지 본다.
   */
  @Test
  void delegate_savingMemberWithoutUser_autoAddsUserWithoutForbidden() throws Exception {
    long narrowRole = createRole("NARROW_DELEGATE", "내부", "role:read", "role:assign");
    long narrow = member("narrow");
    replaceRoles(narrow, narrowRole);
    replaceRoles(target, inScopeRole); // USER 없는 회원
    // 이 테넌트(테스트 전용)의 USER 에 위임자에게 없는 권한을 붙여 USER 를 위임자 범위 밖으로 만든다.
    inTenantFixture(
        tenantA,
        () ->
            dsl.execute(
                "insert into role_permission (role_id, permission_id)"
                    + " select ?, id from permission where code = 'audit:read'"
                    + " on conflict do nothing",
                userRole));

    // USER 자동 추가만 일어나는 저장은 범위 판정에서 USER 가 빠져 통과한다.
    putRoles(narrow, target, inScopeRole).andExpect(status().isNoContent());

    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, inScopeRole);
  }

  /**
   * 대상이 이미 가진 범위 밖 역할(권한 초과·등급 초과·ADMIN)은 그대로 두면 검사하지 않는다 — 바뀌는 역할(대칭차)만 본다. 그렇지 않으면 위임자가 상위 역할을 가진
   * 사람의 다른 역할을 전혀 편집할 수 없다.
   */
  @Test
  void delegate_unchangedOutOfScopeRoles_doNotBlockInScopeChange() throws Exception {
    grant(target, highClearanceRole);
    grant(target, lackingPermRole);

    putRoles(delegate, target, userRole, highClearanceRole, lackingPermRole, inScopeRole)
        .andExpect(status().isNoContent());
    putRoles(delegate, admin2, userRole, adminRole, inScopeRole).andExpect(status().isNoContent());

    assertThat(roleIdsOf(target))
        .containsExactlyInAnyOrder(userRole, highClearanceRole, lackingPermRole, inScopeRole);
    assertThat(roleIdsOf(admin2)).containsExactlyInAnyOrder(userRole, adminRole, inScopeRole);
  }

  /**
   * 의도된 판정 순서 고정: 마지막 활성 ADMIN 의 ADMIN 을 위임자가 빼려 하면 범위 403 보다 기존 잠금 방지 409 가 먼저 난다(범위 가드는 400/409
   * 판정 뒤에 있다 — 기존 계약과 동시 상호 강등 동작을 유지하기 위해). 어느 쪽이든 ADMIN 은 그대로 남는다.
   */
  @Test
  void delegate_removingLastActiveAdmin_getsLockout409First() throws Exception {
    // admin1 의 ADMIN 을 떼어 admin2 를 마지막 활성 ADMIN 으로 만든다.
    inTenantFixture(
        tenantA,
        () ->
            dsl.execute(
                "delete from user_role where user_id = ? and role_id = ?", admin1, adminRole));

    putRoles(delegate, admin2, userRole)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이 워크스페이스의 마지막 활성 ADMIN 에게서 ADMIN 역할을 뺄 수 없습니다"));

    assertThat(roleIdsOf(admin2)).contains(adminRole);
  }

  /**
   * 보이지 않는 역할 id(존재하지 않음·다른 테넌트 역할)는 위임자에게도 409 ROLE_REFERENCE_GONE 이다(WD-1322 리뷰 후속) — 범위 판정 앞에서
   * 거부해, 지워진 역할이 섞인 위임자의 저장이 403 으로 되풀이되지 않고 화면이 역할 목록을 다시 읽는다. 다른 테넌트 역할도 RLS 로 「없음」과 같아 존재가 새지
   * 않는다. 어느 쪽이든 저장하지 않고 대상 역할은 그대로다(fail-closed).
   */
  @Test
  void delegate_unknownOrOtherTenantRoleId_isGone() throws Exception {
    long otherTenantRole =
        inTenantFixture(
            DEFAULT_TEST_TENANT_ID,
            () -> ((Number) dsl.fetchValue("select id from role where name = 'USER'")).longValue());

    putRoles(delegate, target, userRole, 987_654_321L)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("ROLE_REFERENCE_GONE"));
    putRoles(delegate, target, userRole, otherTenantRole)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("ROLE_REFERENCE_GONE"));

    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  /** 시스템 ADMIN 호출자는 범위 제한이 없다 — ADMIN·권한 초과·등급 초과 역할 모두 부여·회수. */
  @Test
  void admin_isUnrestricted() throws Exception {
    putRoles(admin1, target, userRole, adminRole, lackingPermRole, highClearanceRole)
        .andExpect(status().isNoContent());
    assertThat(roleIdsOf(target))
        .containsExactlyInAnyOrder(userRole, adminRole, lackingPermRole, highClearanceRole);

    putRoles(admin1, target, userRole).andExpect(status().isNoContent());
    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  // ── 허용 목록이 붙은 역할(WD-140) ─────────────────────────────────────────────

  /**
   * 결함 재현(WD-140): 등급·권한은 충분하지만 기밀 데이터셋 허용 목록에 없는 위임자가, 그 허용 목록에 올라 있는 역할을 자기에게 붙이면 403 — 역할은 그대로이고
   * 데이터셋은 여전히 보이지 않는다(404). 수정 전에는 204 후 열람이 열렸다.
   */
  @Test
  void delegate_cannotGrantSelfRoleOnAllowlistTheyAreNotOn() throws Exception {
    setUpAllowlistScenario();
    getAccessGrants(aclDelegate, secretDs).andExpect(status().isNotFound());

    putRoles(aclDelegate, aclDelegate, aclDelegateRole, listedRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_GRANT_ALLOWLIST_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(ALLOWLIST_SCOPE_MESSAGE));

    assertThat(roleIdsOf(aclDelegate)).containsExactly(aclDelegateRole);
    getAccessGrants(aclDelegate, secretDs).andExpect(status().isNotFound());
  }

  /** 남에게서 그런 역할을 회수하는 것도 막는다 — 회수도 "바뀌는 역할" 이다(WD-116 과 같은 대칭). */
  @Test
  void delegate_cannotRevokeRoleOnAllowlistTheyAreNotOn() throws Exception {
    setUpAllowlistScenario();
    grant(target, listedRole);

    putRoles(aclDelegate, target, userRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ALLOWLIST_SCOPE_MESSAGE));

    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, listedRole);
  }

  /** 멤버 추가 경로에서도 같은 역할은 403 이고 계정도 생기지 않는다. */
  @Test
  void delegate_cannotAddMemberWithRoleOnAllowlistTheyAreNotOn() throws Exception {
    setUpAllowlistScenario();
    String email = "wd140-acl-" + System.nanoTime() + "@acme.io";

    addMember(aclDelegate, email, listedRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ALLOWLIST_SCOPE_MESSAGE));

    assertThat(dsl.fetchExists(dsl.selectOne().from("\"user\"").where("username = ?", email)))
        .isFalse();
  }

  // ── 부여할 수 없는 역할 목록(GET /roles/grant-blocked, WD-291) ───────────────────────────

  /**
   * 위임자에게는 ADMIN·권한 초과·등급 초과 역할이 실제 부여 때와 같은 코드·문구로 나오고, 범위 안 역할은 나오지 않는다. 멤버 추가 화면은 이 목록으로 체크박스를
   * 잠그므로, 목록과 실제 부여 판정이 어긋나면 안 된다.
   */
  @Test
  void grantBlocked_delegate_listsOutOfScopeRolesWithGrantErrors() throws Exception {
    Map<Long, List<String>> blocked = grantBlocked(delegate);

    assertThat(blocked.get(adminRole))
        .containsExactly("SYSTEM_ADMIN_ROLE_ADMIN_ONLY", ADMIN_ROLE_MESSAGE);
    assertThat(blocked.get(lackingPermRole))
        .containsExactly("ROLE_GRANT_BEYOND_SCOPE", ROLE_SCOPE_MESSAGE);
    assertThat(blocked.get(highClearanceRole))
        .containsExactly("ROLE_GRANT_BEYOND_SCOPE", ROLE_SCOPE_MESSAGE);
    assertThat(blocked.get(writerRole))
        .containsExactly("ROLE_GRANT_BEYOND_SCOPE", ROLE_SCOPE_MESSAGE);
    assertThat(blocked).doesNotContainKeys(inScopeRole, delegateRole);
  }

  /**
   * 목록은 실제 부여 판정과 같다: 테넌트의 모든 역할(기본 USER 제외)에 대해 「목록에 있음 ⇔ 부여하면 403」. 화면이 목록만 믿고 잠그므로 기준이 갈리면 열린
   * 체크박스가 추가 시점에 실패하거나, 줄 수 있는 역할이 잠긴다.
   */
  @Test
  void grantBlocked_matchesActualGrantDecision() throws Exception {
    Map<Long, List<String>> blocked = grantBlocked(delegate);
    List<Long> roleIds =
        inTenantFixture(
            tenantA,
            () ->
                dsl.fetch("select id from role where name <> 'USER'").stream()
                    .map(r -> ((Number) r.get(0)).longValue())
                    .toList());

    for (long roleId : roleIds) {
      ResultActions result = putRoles(delegate, target, userRole, roleId);
      if (blocked.containsKey(roleId)) {
        result
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.code").value(blocked.get(roleId).get(0)));
      } else {
        result.andExpect(status().isNoContent());
        putRoles(delegate, target, userRole).andExpect(status().isNoContent());
      }
    }
  }

  /** 허용 목록 판정(WD-140)도 목록에 들어간다 — 허용 목록 필요 데이터셋의 항목이 붙은 역할만, 허용 목록 전용 코드로. */
  @Test
  void grantBlocked_includesAllowlistRolesTheCallerCannotView() throws Exception {
    setUpAllowlistScenario();

    Map<Long, List<String>> blocked = grantBlocked(aclDelegate);

    assertThat(blocked.get(listedRole))
        .containsExactly("ROLE_GRANT_ALLOWLIST_BEYOND_SCOPE", ALLOWLIST_SCOPE_MESSAGE);
    assertThat(blocked).doesNotContainKey(sensitiveListedRole);
  }

  /** 시스템 ADMIN 은 막히는 역할이 없다 — 빈 목록. */
  @Test
  void grantBlocked_admin_isEmpty() throws Exception {
    assertThat(grantBlocked(admin1)).isEmpty();
  }

  /** 부여 권한(role:assign)이 없으면 목록도 볼 수 없다. */
  @Test
  void grantBlocked_withoutRoleAssign_isForbidden() throws Exception {
    mockMvc
        .perform(get("/api/v1/roles/grant-blocked").header("Authorization", token(writer)))
        .andExpect(status().isForbidden());
  }

  /** 위임자 본인이 허용 목록에 직접 올라 있으면 부여할 수 있다(과잉 차단 방지). */
  @Test
  void delegate_onAllowlistDirectly_canGrantListedRole() throws Exception {
    setUpAllowlistScenario();
    grantAllowlistUser(secretDs, aclDelegate);

    putRoles(aclDelegate, target, userRole, listedRole).andExpect(status().isNoContent());

    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, listedRole);
  }

  /**
   * 허용 목록에는 있어도 데이터셋 등급('기밀')보다 열람 등급이 낮으면('민감') 그 데이터셋을 볼 수 없으므로 부여할 수 없다 — "자기가 볼 수 있는 것만 나눠 준다".
   * 부여 대상 역할('공개', dataset:read)은 권한·등급 상한으로는 위임자 범위 안이라, 거부는 오직 등급 절에서 나와야 한다.
   */
  @Test
  void delegate_onAllowlistButBelowDatasetLevel_cannotGrantListedRole() throws Exception {
    setUpAllowlistScenario();
    long lowRole =
        createRole(
            "LOW_ACL_DELEGATE",
            "민감",
            "role:read",
            "role:assign",
            "user:read",
            "user:write",
            "dataset:read");
    long lowDelegate = member("low-acl-delegate");
    replaceRoles(lowDelegate, lowRole);
    grantAllowlistUser(secretDs, lowDelegate);

    putRoles(lowDelegate, target, userRole, listedRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_GRANT_ALLOWLIST_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(ALLOWLIST_SCOPE_MESSAGE));

    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  /** 위임자 자기 역할이 허용 목록에 올라 있어도 "이미 열람 가능" 이므로 부여·회수할 수 있다(열람 판정과 같은 기준). */
  @Test
  void delegate_onAllowlistViaOwnRole_canGrantAndRevokeListedRole() throws Exception {
    setUpAllowlistScenario();
    grantAllowlistRole(secretDs, aclDelegateRole);

    putRoles(aclDelegate, target, userRole, listedRole).andExpect(status().isNoContent());
    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, listedRole);

    putRoles(aclDelegate, target, userRole).andExpect(status().isNoContent());
    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  /** 허용 목록이 필요 없는 등급('민감')의 허용 항목은 열람 때 참조되지 않으므로 부여를 막지 않는다. */
  @Test
  void delegate_roleOnNonAllowlistLevelGrant_isNotBlocked() throws Exception {
    setUpAllowlistScenario();

    putRoles(aclDelegate, target, userRole, sensitiveListedRole).andExpect(status().isNoContent());

    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, sensitiveListedRole);
  }

  /** 시스템 ADMIN 은 허용 목록에 없어도(기밀은 admin_bypass=FALSE) 제한 없이 부여·회수한다. */
  @Test
  void admin_canGrantAndRevokeListedRole() throws Exception {
    setUpAllowlistScenario();

    putRoles(admin1, target, userRole, listedRole).andExpect(status().isNoContent());
    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, listedRole);

    putRoles(admin1, target, userRole).andExpect(status().isNoContent());
    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  // ── 멤버 추가(POST /users) ────────────────────────────────────────────────────

  /** 결함 재현 3: user:write + role:assign 위임자가 ADMIN 계정을 만들면 403, 계정도 생기지 않는다. */
  @Test
  void delegate_cannotCreateAdminViaAddMember() throws Exception {
    String email = "wd116-adm-" + System.nanoTime() + "@acme.io";

    addMember(delegate, email, adminRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ADMIN_ROLE_MESSAGE));

    assertThat(dsl.fetchExists(dsl.selectOne().from("\"user\"").where("username = ?", email)))
        .isFalse();
  }

  /** 멤버 추가에서도 범위 밖(권한 초과) 역할은 403. */
  @Test
  void delegate_cannotAddMemberWithOutOfScopeRole() throws Exception {
    String email = "wd116-oos-" + System.nanoTime() + "@acme.io";

    addMember(delegate, email, lackingPermRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(ROLE_SCOPE_MESSAGE));
  }

  /** 범위 안 역할로 멤버 추가는 201. 자동으로 붙는 기본 USER 는 검사하지 않는다 — 위임자는 USER 를 떼어 USER 의 권한이 없는데도 통과한다. */
  @Test
  void delegate_canAddMemberWithInScopeRole() throws Exception {
    String email = "wd116-ok-" + System.nanoTime() + "@acme.io";

    String body =
        addMember(delegate, email, inScopeRole)
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    long created = objectMapper.readTree(body).get("userId").asLong();
    users.add(created);

    assertThat(roleIdsOf(created)).containsExactlyInAnyOrder(userRole, inScopeRole);
  }

  // ── 역할 권한 변경(PUT /roles/{id}/permissions) ────────────────────────────────

  /** role:write 만 가진 사용자는 자기에게 없는 권한을 역할에 추가할 수 없다. */
  @Test
  void writer_cannotAddPermissionTheyLack() throws Exception {
    putPermissions(writer, inScopeRole, "role:read", "audit:read")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(PERMISSION_SCOPE_MESSAGE));

    assertThat(permissionCodesOf(inScopeRole)).containsExactly("role:read");
  }

  /** 자기 역할에 없는 권한을 붙여 권한을 올리는 것도 막힌다(결함 보고의 "자기 역할 포함"). */
  @Test
  void writer_cannotAddLackingPermissionToOwnRole() throws Exception {
    putPermissions(writer, writerRole, "role:read", "role:write", "dataset:read", "role:assign")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(PERMISSION_SCOPE_MESSAGE));

    assertThat(permissionCodesOf(writerRole))
        .containsExactlyInAnyOrder("role:read", "role:write", "dataset:read");
  }

  /**
   * 범위 안의 역할(권한·등급 모두 자기 범위)에는 자기가 가진 권한을 추가하고, 어떤 권한이든 뺄 수 있다(과잉 차단 방지). 범위 안 역할의 권한은 모두 자기 것이므로
   * "뺄 수 있는 권한" 도 자기 범위 안이다.
   */
  @Test
  void writer_canAddHeldPermission_andRemoveFromInScopeRole() throws Exception {
    putPermissions(writer, inScopeRole, "role:read", "dataset:read")
        .andExpect(status().isNoContent());
    assertThat(permissionCodesOf(inScopeRole))
        .containsExactlyInAnyOrder("role:read", "dataset:read");

    putPermissions(writer, inScopeRole, "dataset:read").andExpect(status().isNoContent());
    assertThat(permissionCodesOf(inScopeRole)).containsExactly("dataset:read");

    putPermissions(writer, inScopeRole).andExpect(status().isNoContent());
    assertThat(permissionCodesOf(inScopeRole)).isEmpty();
  }

  /**
   * 결함 재현(WD-285): role:write 위임자가 자기에게 없는 권한을 가진 역할의 권한을 빼면 403 — 삭제(WD-141)와 같은 범위 검사다. 수정 전에는 전부
   * 빼기가 204 였다. 자기가 가진 권한만 추가하는 것도 범위 밖 역할이면 막힌다(이슈 기대 — 추가·제거 모두 403).
   */
  @Test
  void writer_cannotChangePermissionsOfRoleWithPermissionTheyLack() throws Exception {
    putPermissions(writer, lackingPermRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_PERMISSIONS_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(PERMISSIONS_EDIT_SCOPE_MESSAGE));
    putPermissions(writer, lackingPermRole, "audit:read", "dataset:read")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_PERMISSIONS_BEYOND_SCOPE"));

    assertThat(permissionCodesOf(lackingPermRole)).containsExactly("audit:read");
  }

  /** 자기보다 열람 등급이 높은 역할도 권한이 범위 안이어도 빼거나 더할 수 없다(CR7 등급 보호와 같은 이유). */
  @Test
  void writer_cannotChangePermissionsOfHigherClearanceRole() throws Exception {
    putPermissions(writer, highClearanceRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_PERMISSIONS_BEYOND_SCOPE"));
    putPermissions(writer, highClearanceRole, "role:read", "dataset:read")
        .andExpect(status().isForbidden());

    assertThat(permissionCodesOf(highClearanceRole)).containsExactly("role:read");
  }

  /** 자기가 열람할 수 없는 기밀 데이터셋 허용 목록에 붙은 역할의 권한도 바꿀 수 없다(삭제와 같은 허용 목록 검사). */
  @Test
  void writer_cannotChangePermissionsOfRoleOnAllowlistTheyCannotView() throws Exception {
    setUpAllowlistScenario();
    long role = createRole("ACL_WRITER", "기밀", "role:read", "role:write", "dataset:read");
    long aclWriter = member("acl-writer");
    replaceRoles(aclWriter, role);

    putPermissions(aclWriter, listedRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_PERMISSIONS_ALLOWLIST_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(PERMISSIONS_EDIT_ALLOWLIST_MESSAGE));

    assertThat(permissionCodesOf(listedRole)).containsExactly("dataset:read");
  }

  // ── WD-444: 역할 열람 등급 변경도 권한 변경·삭제와 같은 범위 검사를 받는다 ─────────────────

  /**
   * 결함 재현(WD-444): role:write 위임자가 자기에게 없는 권한(audit:read)을 가진 역할의 열람 등급을 낮추면 403. 수정 전에는 등급 숫자만 비교해
   * 204 가 나고 등급이 「공개」로 바뀌었다 — 권한 빼기(WD-285)로 막힌 일을 등급 쪽으로 할 수 있었다. 영향 미리보기도 같은 이유로 거부한다.
   */
  @Test
  void writer_cannotChangeClearanceOfRoleWithPermissionTheyLack() throws Exception {
    long internal = levelIdOf("내부");
    clearance(writer, lackingPermRole, levelIdOf("공개"), false)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_CLEARANCE_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(CLEARANCE_SCOPE_MESSAGE));
    clearance(writer, lackingPermRole, levelIdOf("공개"), true)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_CLEARANCE_BEYOND_SCOPE"));

    assertThat(clearanceLevelOf(lackingPermRole)).isEqualTo(internal);
  }

  /** 범위 안 역할(권한·등급·허용 목록 모두 자기 범위)의 열람 등급은 그대로 바꿀 수 있다(과잉 차단 방지). */
  @Test
  void writer_canChangeClearanceOfInScopeRole() throws Exception {
    long open = levelIdOf("공개");
    clearance(writer, inScopeRole, open, true).andExpect(status().isOk());
    clearance(writer, inScopeRole, open, false).andExpect(status().isNoContent());

    assertThat(clearanceLevelOf(inScopeRole)).isEqualTo(open);
  }

  /**
   * WD-2111 — JSON 필드 expectedSecurityLevelId 가 바인딩되어 낡은 기준값이면 409 EDIT_CONFLICT. 필드 이름이 어긋나면 비교가
   * 조용히 꺼지므로 HTTP 로 확인한다. 문구에는 등급 이름을 넣지 않는다.
   */
  @Test
  void clearance_staleExpectedLevel_returns409EditConflict() throws Exception {
    long internal = levelIdOf("내부");
    Map<String, Object> body =
        Map.of(
            "securityLevelId",
            levelIdOf("공개"),
            "expectedSecurityLevelId",
            levelIdOf("민감")); // 대상 역할의 지금 등급(내부)이 아닌 값

    mockMvc
        .perform(
            put("/api/v1/roles/" + inScopeRole + "/clearance")
                .header("Authorization", token(writer))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("EDIT_CONFLICT"))
        .andExpect(jsonPath("$.message").value("그사이 이 역할의 열람 등급이 바뀌었습니다. 지금 등급을 확인한 뒤 다시 저장하세요."));

    assertThat(clearanceLevelOf(inScopeRole)).isEqualTo(internal);
  }

  /** 자기가 열람할 수 없는 기밀 데이터셋 허용 목록에 붙은 역할의 열람 등급도 바꿀 수 없다(권한 변경과 같은 허용 목록 검사). */
  @Test
  void writer_cannotChangeClearanceOfRoleOnAllowlistTheyCannotView() throws Exception {
    setUpAllowlistScenario();
    long role = createRole("ACL_CLEARANCE_WRITER", "기밀", "role:read", "role:write", "dataset:read");
    long aclWriter = member("acl-clearance-writer");
    replaceRoles(aclWriter, role);
    long before = clearanceLevelOf(listedRole);

    clearance(aclWriter, listedRole, levelIdOf("내부"), false)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_CLEARANCE_ALLOWLIST_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(CLEARANCE_ALLOWLIST_MESSAGE));

    assertThat(clearanceLevelOf(listedRole)).isEqualTo(before);
  }

  /** 시스템 ADMIN 은 범위 밖 역할의 열람 등급도 바꿀 수 있다. */
  @Test
  void admin_canChangeClearanceOfAnyRole() throws Exception {
    long open = levelIdOf("공개");
    clearance(admin1, lackingPermRole, open, false).andExpect(status().isNoContent());

    assertThat(clearanceLevelOf(lackingPermRole)).isEqualTo(open);
  }

  /** 범위 밖 역할이어도 아무것도 바꾸지 않는 저장은 막지 않는다 — 판정할 변경이 없다. */
  @Test
  void writer_unchangedSaveOfOutOfScopeRole_isAllowed() throws Exception {
    putPermissions(writer, lackingPermRole, "audit:read").andExpect(status().isNoContent());

    assertThat(permissionCodesOf(lackingPermRole)).containsExactly("audit:read");
  }

  /** 시스템 ADMIN 은 권한 추가에 제한이 없다. */
  @Test
  void admin_canAddAnyPermission() throws Exception {
    putPermissions(admin1, inScopeRole, "role:read", "audit:read", "security:settings")
        .andExpect(status().isNoContent());

    assertThat(permissionCodesOf(inScopeRole))
        .containsExactlyInAnyOrder("role:read", "audit:read", "security:settings");
  }

  // ── 역할 삭제(DELETE /roles/{id}, WD-141) ─────────────────────────────────────

  /** 결함 재현: role:delete 위임자가 자기에게 없는 권한을 가진 역할을 지우면 403 — 역할은 남고 보유자도 그대로다(수정 전에는 204). */
  @Test
  void deleter_cannotDeleteRoleWithPermissionTheyLack() throws Exception {
    long deleter = deleter();
    grant(target, lackingPermRole);

    deleteRole(deleter, lackingPermRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_DELETE_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(DELETE_SCOPE_MESSAGE));

    assertThat(roleExists(lackingPermRole)).isTrue();
    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, lackingPermRole);
  }

  /** 자기보다 열람 등급이 높은 역할도 지울 수 없다(권한은 범위 안이어도). */
  @Test
  void deleter_cannotDeleteRoleWithHigherClearance() throws Exception {
    long deleter = deleter();
    grant(target, highClearanceRole);

    deleteRole(deleter, highClearanceRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_DELETE_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(DELETE_SCOPE_MESSAGE));

    assertThat(roleExists(highClearanceRole)).isTrue();
    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, highClearanceRole);
  }

  /**
   * 자기가 열람할 수 없는 기밀 데이터셋의 허용 목록에 붙은 역할도 지울 수 없다. 데이터셋 허용 목록에 다른 항목(admin1)을 더해 "유일 허용 항목" 409 가 아닌
   * 범위 403 만이 거부 사유가 되게 한다 — 역할('공개', dataset:read)은 권한·등급으로는 삭제자('기밀') 범위 안이다.
   */
  @Test
  void deleter_cannotDeleteRoleOnAllowlistTheyCannotView() throws Exception {
    setUpAllowlistScenario();
    grantAllowlistUser(secretDs, admin1);
    long aclDeleter = aclDeleter();
    grant(target, listedRole);

    deleteRole(aclDeleter, listedRole)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_DELETE_ALLOWLIST_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(DELETE_ALLOWLIST_MESSAGE));

    assertThat(roleExists(listedRole)).isTrue();
    assertThat(roleIdsOf(target)).containsExactlyInAnyOrder(userRole, listedRole);
  }

  /** 범위 안의 역할은 지울 수 있다(과잉 차단 방지) — 보유자에게서도 함께 사라진다. */
  @Test
  void deleter_canDeleteInScopeRole() throws Exception {
    long deleter = deleter();
    grant(target, inScopeRole);

    deleteRole(deleter, inScopeRole).andExpect(status().isNoContent());

    assertThat(roleExists(inScopeRole)).isFalse();
    assertThat(roleIdsOf(target)).containsExactly(userRole);
  }

  /** 삭제자 본인이 기밀 데이터셋 허용 목록에 있으면(= 이미 열람 가능) 그 허용 목록에 붙은 역할도 지울 수 있다(과잉 차단 방지). */
  @Test
  void deleter_onAllowlist_canDeleteListedRole() throws Exception {
    setUpAllowlistScenario();
    long aclDeleter = aclDeleter();
    grantAllowlistUser(secretDs, aclDeleter);

    deleteRole(aclDeleter, listedRole).andExpect(status().isNoContent());

    assertThat(roleExists(listedRole)).isFalse();
  }

  /** 시스템 ADMIN 은 범위 제한 없이 사용자 정의 역할을 지운다(권한 초과·등급 초과·허용 목록 역할 모두). */
  @Test
  void admin_canDeleteAnyCustomRole() throws Exception {
    setUpAllowlistScenario();
    grantAllowlistUser(secretDs, admin2); // 유일 허용 항목 409 를 피한다

    deleteRole(admin1, lackingPermRole).andExpect(status().isNoContent());
    deleteRole(admin1, highClearanceRole).andExpect(status().isNoContent());
    deleteRole(admin1, listedRole).andExpect(status().isNoContent());

    assertThat(roleExists(lackingPermRole)).isFalse();
    assertThat(roleExists(highClearanceRole)).isFalse();
    assertThat(roleExists(listedRole)).isFalse();
  }

  /**
   * 기존 계약 유지: 시스템 역할 삭제는 누구든 400(시스템 역할 보호가 범위 403 보다 먼저 — ADMIN 역할도 "ADMIN 만" 403 이 아니라 400), 없는
   * 역할은 404.
   */
  @Test
  void systemRoleAndUnknownRoleDeletion_contractsUnchanged() throws Exception {
    long deleter = deleter();

    deleteRole(deleter, adminRole)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("Cannot delete system role: ADMIN"));
    deleteRole(deleter, userRole)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("Cannot delete system role: USER"));
    deleteRole(admin1, userRole).andExpect(status().isBadRequest());
    deleteRole(deleter, 987_654_321L).andExpect(status().isNotFound());

    assertThat(roleExists(adminRole)).isTrue();
    assertThat(roleExists(userRole)).isTrue();
  }

  // ── 역할 이름·설명 수정(PUT /roles/{id}, WD-284) ─────────────────────────────────

  private static final String EDIT_SCOPE_MESSAGE = "자신에게 없는 권한·등급을 가진 역할은 이름·설명을 바꿀 수 없습니다";
  private static final String EDIT_ALLOWLIST_MESSAGE =
      "자신이 열람할 수 없는 데이터셋의 허용 목록이 붙은 역할은 이름·설명을 바꿀 수 없습니다";

  /** 결함 재현: role:write 위임자가 자기보다 등급이 높은 역할을 「손님용 읽기 전용」으로 바꾸면 403 — 이름·설명은 그대로(수정 전에는 204). */
  @Test
  void writer_cannotRenameRoleWithHigherClearance() throws Exception {
    putRole(writer, highClearanceRole, "GUEST_READONLY", "외부 손님용 읽기 전용(권한 거의 없음)")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_EDIT_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(EDIT_SCOPE_MESSAGE));

    assertThat(roleNameAndDescription(highClearanceRole)).containsExactly("HIGH_CLEARANCE", null);
  }

  /** 자기에게 없는 권한을 가진 역할도 이름·설명을 바꿀 수 없다(등급은 범위 안이어도). */
  @Test
  void writer_cannotEditRoleWithPermissionTheyLack() throws Exception {
    putRole(writer, lackingPermRole, "LACKING_PERM", "아무 권한 없음")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_EDIT_BEYOND_SCOPE"));

    assertThat(roleNameAndDescription(lackingPermRole)).containsExactly("LACKING_PERM", null);
  }

  /** 자기가 열람할 수 없는 기밀 데이터셋 허용 목록에 붙은 역할도 이름·설명을 바꿀 수 없다. */
  @Test
  void editor_cannotEditRoleOnAllowlistTheyCannotView() throws Exception {
    setUpAllowlistScenario();
    long role = createRole("ACL_EDITOR", "기밀", "role:read", "role:write", "dataset:read");
    long aclEditor = member("acl-editor");
    replaceRoles(aclEditor, role);

    putRole(aclEditor, listedRole, "LISTED_X", "바뀐 설명")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("ROLE_EDIT_ALLOWLIST_BEYOND_SCOPE"))
        .andExpect(jsonPath("$.message").value(EDIT_ALLOWLIST_MESSAGE));
  }

  /** 범위 안의 역할은 이름·설명을 바꿀 수 있다(과잉 차단 방지). */
  @Test
  void writer_canEditInScopeRole() throws Exception {
    putRole(writer, inScopeRole, "IN_SCOPE_RENAMED", "새 설명").andExpect(status().isNoContent());

    assertThat(roleNameAndDescription(inScopeRole)).containsExactly("IN_SCOPE_RENAMED", "새 설명");
  }

  /** 같은 값으로 다시 저장(화면의 무변경 저장)은 범위 밖 역할이어도 막지 않는다 — 바뀌는 것이 없으니 속일 것도 없다. */
  @Test
  void writer_unchangedSaveOfOutOfScopeRole_isNoop() throws Exception {
    putRole(writer, highClearanceRole, "HIGH_CLEARANCE", null).andExpect(status().isNoContent());

    assertThat(roleNameAndDescription(highClearanceRole)).containsExactly("HIGH_CLEARANCE", null);
  }

  /** 설명이 빈 문자열로 저장된 역할을 화면이 그대로 저장하면(빈 설명 → null 전송) 변경 없음으로 본다 — 범위 밖이어도 403 이 아니다. */
  @Test
  void writer_unchangedSaveWithEmptyDescription_isNoop() throws Exception {
    inTenantFixture(
        tenantA,
        () -> dsl.execute("update role set description = '' where id = ?", highClearanceRole));

    putRole(writer, highClearanceRole, "HIGH_CLEARANCE", null).andExpect(status().isNoContent());

    assertThat(roleNameAndDescription(highClearanceRole)).containsExactly("HIGH_CLEARANCE", "");
  }

  /** 다른 역할이 쓰는 이름으로 바꾸면 DB 오류 대신 400 「이미 존재하는 역할 이름입니다」, 이름은 그대로. */
  @Test
  void writer_renameToExistingName_isBadRequest() throws Exception {
    putRole(writer, inScopeRole, "WRITER", "겹치는 이름")
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("이미 존재하는 역할 이름입니다: WRITER"));

    assertThat(roleNameAndDescription(inScopeRole)).containsExactly("IN_SCOPE", null);
  }

  /** 결함 재현: 시스템 역할은 설명도 바꿀 수 없다 — 위임자든 ADMIN 이든 400, 설명은 그대로(수정 전에는 204). */
  @Test
  void systemRoleDescription_cannotBeChangedByAnyone() throws Exception {
    List<String> before = roleNameAndDescription(adminRole);

    putRole(writer, adminRole, "ADMIN", "사용하지 않는 옛 역할(부여 금지)")
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("시스템 역할의 이름·설명은 바꿀 수 없습니다: ADMIN"));
    putRole(admin1, adminRole, "ADMIN", "사용하지 않는 옛 역할(부여 금지)").andExpect(status().isBadRequest());
    putRole(admin1, userRole, "USER", "바뀐 설명").andExpect(status().isBadRequest());

    assertThat(roleNameAndDescription(adminRole)).isEqualTo(before);
  }

  /** 시스템 ADMIN 은 범위 제한 없이 사용자 정의 역할의 이름·설명을 바꾼다. */
  @Test
  void admin_canEditAnyCustomRole() throws Exception {
    putRole(admin1, highClearanceRole, "HIGH_CLEARANCE_X", "관리자가 바꿈")
        .andExpect(status().isNoContent());

    assertThat(roleNameAndDescription(highClearanceRole))
        .containsExactly("HIGH_CLEARANCE_X", "관리자가 바꿈");
  }

  // ── WD-277: 멤버 정지·제거도 "그 멤버의 역할 전부 회수" 라 같은 범위를 받는다 ─────────────────

  private static final String MEMBER_ADMIN_MESSAGE =
      "시스템 ADMIN 역할을 가진 멤버는 ADMIN 만 정지·재활성하거나 제거할 수 있습니다";
  private static final String MEMBER_SCOPE_MESSAGE =
      "자신에게 없는 권한·등급의 역할을 가진 멤버는 정지·재활성하거나 제거할 수 없습니다";

  /** 결함 재현: user:write 위임자가 ADMIN 멤버를 정지하면 403, 멤버십은 ACTIVE 그대로. */
  @Test
  void delegate_cannotSuspendAdminMember() throws Exception {
    putActive(delegate, admin2, false)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(MEMBER_ADMIN_MESSAGE));

    assertThat(membershipStatus(admin2)).isEqualTo("ACTIVE");
  }

  /** 결함 재현: user:write 위임자가 ADMIN 멤버를 제거하면 403, 멤버십·ADMIN 역할 그대로. */
  @Test
  void delegate_cannotRemoveAdminMember() throws Exception {
    removeMembership(delegate, admin2)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(MEMBER_ADMIN_MESSAGE));

    assertThat(membershipStatus(admin2)).isEqualTo("ACTIVE");
    assertThat(roleIdsOf(admin2)).contains(adminRole);
  }

  /** 위임자에게 없는 권한의 역할을 가진 멤버도 정지·제거할 수 없다(ADMIN 이 아니어도). */
  @Test
  void delegate_cannotSuspendOrRemoveMemberWithRoleBeyondScope() throws Exception {
    replaceRoles(target, lackingPermRole);

    putActive(delegate, target, false)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(MEMBER_SCOPE_MESSAGE));
    removeMembership(delegate, target)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(MEMBER_SCOPE_MESSAGE));

    assertThat(membershipStatus(target)).isEqualTo("ACTIVE");
  }

  /** 위임자보다 열람 등급이 높은 역할을 가진 멤버도 정지할 수 없다(권한은 범위 안이어도). */
  @Test
  void delegate_cannotSuspendMemberWithHigherClearanceRole() throws Exception {
    replaceRoles(target, highClearanceRole);

    putActive(delegate, target, false)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(MEMBER_SCOPE_MESSAGE));

    assertThat(membershipStatus(target)).isEqualTo("ACTIVE");
  }

  /** 범위 안 역할만 가진 멤버는 위임자가 정지·재활성·제거할 수 있다 — 위임 자체는 그대로 동작. */
  @Test
  void delegate_canSuspendReactivateAndRemoveMemberWithinScope() throws Exception {
    replaceRoles(target, inScopeRole);

    putActive(delegate, target, false).andExpect(status().isNoContent());
    assertThat(membershipStatus(target)).isEqualTo("SUSPENDED");
    putActive(delegate, target, true).andExpect(status().isNoContent());
    assertThat(membershipStatus(target)).isEqualTo("ACTIVE");
    removeMembership(delegate, target).andExpect(status().isNoContent());
    assertThat(membershipStatus(target)).isNull();
  }

  /**
   * 기본 USER 역할은 범위 검사에서 뺀다 — 모든 멤버가 갖는 기본값이라, 검사하면 USER 권한을 일부 갖지 않은 위임자는 평범한 멤버도 정지·제거할 수 없다 (멤버
   * 추가가 USER 를 빼는 것과 같은 이유).
   */
  @Test
  void delegate_canSuspendAndRemoveMemberWithDefaultUserRole() throws Exception {
    grant(target, inScopeRole); // target = USER(기본) + 범위 안 역할 — 위임자(DELEGATE 만)에게는 USER 의 권한이 없다

    putActive(delegate, target, false).andExpect(status().isNoContent());
    assertThat(membershipStatus(target)).isEqualTo("SUSPENDED");
    removeMembership(delegate, target).andExpect(status().isNoContent());
    assertThat(membershipStatus(target)).isNull();
  }

  /** 재활성도 대상의 역할을 되살리는 일이라 같은 범위를 받는다 — ADMIN 이 정지한 ADMIN 을 위임자가 되살릴 수 없다. */
  @Test
  void delegate_cannotReactivateSuspendedAdmin() throws Exception {
    putActive(admin1, admin2, false).andExpect(status().isNoContent());

    putActive(delegate, admin2, true)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value(MEMBER_ADMIN_MESSAGE));

    assertThat(membershipStatus(admin2)).isEqualTo("SUSPENDED");
  }

  /** 시스템 ADMIN 은 제한하지 않는다 — 다른 ADMIN 정지(마지막 ADMIN 이 아니므로)는 기존처럼 204. */
  @Test
  void admin_canStillSuspendAnotherAdmin() throws Exception {
    putActive(admin1, admin2, false).andExpect(status().isNoContent());

    assertThat(membershipStatus(admin2)).isEqualTo("SUSPENDED");
  }

  // ── 요청 헬퍼 ─────────────────────────────────────────────────────────────────

  private String token(long userId) {
    return "Bearer " + jwt.generateAccessToken(userId, "u" + userId, tenantA);
  }

  private ResultActions putRoles(long caller, long userId, Long... roleIds) throws Exception {
    return mockMvc.perform(
        put("/api/v1/users/" + userId + "/roles")
            .header("Authorization", token(caller))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of("roleIds", Arrays.asList(roleIds)))));
  }

  private ResultActions addMember(long caller, String email, Long... roleIds) throws Exception {
    return mockMvc.perform(
        post("/api/v1/users")
            .header("Authorization", token(caller))
            .contentType(MediaType.APPLICATION_JSON)
            .content(
                objectMapper.writeValueAsString(
                    Map.of(
                        "email",
                        email,
                        "name",
                        "위임 테스트",
                        "temporaryPassword",
                        "TempPass1x",
                        "roleIds",
                        Arrays.asList(roleIds)))));
  }

  /** GET /roles/grant-blocked — 역할 id → [code, message]. */
  private Map<Long, List<String>> grantBlocked(long caller) throws Exception {
    String body =
        mockMvc
            .perform(get("/api/v1/roles/grant-blocked").header("Authorization", token(caller)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    Map<Long, List<String>> result = new HashMap<>();
    for (var node : objectMapper.readTree(body)) {
      result.put(
          node.get("roleId").asLong(),
          List.of(node.get("code").asText(), node.get("message").asText()));
    }
    return result;
  }

  private ResultActions putActive(long caller, long userId, boolean active) throws Exception {
    return mockMvc.perform(
        put("/api/v1/users/" + userId + "/active")
            .header("Authorization", token(caller))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of("active", active))));
  }

  private ResultActions removeMembership(long caller, long userId) throws Exception {
    return mockMvc.perform(
        delete("/api/v1/users/" + userId + "/membership").header("Authorization", token(caller)));
  }

  private ResultActions putPermissions(long caller, long roleId, String... codes) throws Exception {
    List<Long> ids =
        Arrays.stream(codes)
            .map(
                c ->
                    ((Number) dsl.fetchValue("select id from permission where code = ?", c))
                        .longValue())
            .toList();
    return mockMvc.perform(
        put("/api/v1/roles/" + roleId + "/permissions")
            .header("Authorization", token(caller))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of("permissionIds", ids))));
  }

  private ResultActions deleteRole(long caller, long roleId) throws Exception {
    return mockMvc.perform(
        delete("/api/v1/roles/" + roleId).header("Authorization", token(caller)));
  }

  /** PUT /roles/{id} — 이름·설명 수정(WD-284). 설명이 null 이면 JSON 에 null 로 보낸다. */
  private ResultActions putRole(long caller, long roleId, String name, String description)
      throws Exception {
    Map<String, Object> body = new HashMap<>();
    body.put("name", name);
    body.put("description", description);
    return mockMvc.perform(
        put("/api/v1/roles/" + roleId)
            .header("Authorization", token(caller))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(body)));
  }

  /** 역할의 [이름, 설명] — 거부 뒤 그대로인지 확인한다. */
  private List<String> roleNameAndDescription(long roleId) {
    return inTenantFixture(
        tenantA,
        () -> {
          var r = dsl.fetchOne("select name, description from role where id = ?", roleId);
          return Arrays.asList(r.get(0, String.class), r.get(1, String.class));
        });
  }

  /** 데이터셋 하위 경로 — DatasetAccessInterceptor 가 VIEW(등급 + 허용 목록)를 강제하므로 열람 가능 여부를 그대로 드러낸다. */
  private ResultActions getAccessGrants(long caller, long datasetId) throws Exception {
    return mockMvc.perform(
        get("/api/v1/datasets/" + datasetId + "/access-grants")
            .header("Authorization", token(caller)));
  }

  // ── 픽스처 헬퍼(role·user_role·role_permission 은 RLS 대상이라 A 컨텍스트 안에서) ──────────────

  private long member(String prefix) {
    // username 컬럼은 varchar(50) — nanoTime 십진수(15~16자리)를 그대로 붙이면 긴 prefix 에서 머신 가동 시간에 따라 50자를 넘는다.
    // 36진수로 줄여 유일성은 유지하고 길이는 고정 범위로 둔다.
    String username =
        "wd116-" + prefix + "-" + Long.toString(System.nanoTime(), 36) + "@example.com";
    long id =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                passwordEncoder,
                username,
                username,
                "Password123",
                prefix,
                tenantA)
            .id();
    users.add(id);
    return id;
  }

  /** 삭제자(WD-141): role:read·role:delete 만, 등급 '내부'. USER 를 떼어 범위가 정확히 이 역할로만 정해진다. */
  private long deleter() {
    long role = createRole("DELETER", "내부", "role:read", "role:delete");
    long id = member("deleter");
    replaceRoles(id, role);
    return id;
  }

  /** 허용 목록 시나리오용 삭제자: 등급 '기밀' + dataset:read — 등급·권한으로는 listedRole 범위를 덮지만 허용 목록에는 없다. */
  private long aclDeleter() {
    long role = createRole("ACL_DELETER", "기밀", "role:read", "role:delete", "dataset:read");
    long id = member("acl-deleter");
    replaceRoles(id, role);
    return id;
  }

  private boolean roleExists(long roleId) {
    return inTenantFixture(
        tenantA, () -> dsl.fetchExists(dsl.selectOne().from("role").where("id = ?", roleId)));
  }

  private long roleId(String name) {
    return inTenantFixture(
        tenantA,
        () -> ((Number) dsl.fetchValue("select id from role where name = ?", name)).longValue());
  }

  /** A 에 지정 등급·권한의 사용자 정의 역할을 만든다. */
  private long createRole(String name, String levelName, String... codes) {
    return inTenantFixture(
        tenantA,
        () -> {
          long id =
              ((Number)
                      dsl.fetchValue(
                          "insert into role (name, is_system, max_security_level_id)"
                              + " values (?, false, (select id from security_level where name = ?))"
                              + " returning id",
                          name,
                          levelName))
                  .longValue();
          for (String code : codes) {
            dsl.execute(
                "insert into role_permission (role_id, permission_id)"
                    + " select ?, id from permission where code = ?",
                id,
                code);
          }
          return id;
        });
  }

  /** 사용자의 A 역할을 지정 역할로만 바꾼다(USER 포함 전부 삭제 후 삽입). */
  private void replaceRoles(long userId, long roleId) {
    inTenantFixture(
        tenantA,
        () -> {
          dsl.execute("delete from user_role where user_id = ?", userId);
          dsl.execute("insert into user_role (user_id, role_id) values (?, ?)", userId, roleId);
        });
  }

  private void grant(long userId, long roleId) {
    inTenantFixture(
        tenantA,
        () ->
            dsl.execute("insert into user_role (user_id, role_id) values (?, ?)", userId, roleId));
  }

  /** WD-140 시나리오 구성(클래스 Javadoc 참고). 데이터셋은 메타 행만 — 열람 판정은 메타만으로 이뤄진다. */
  private void setUpAllowlistScenario() {
    aclDelegateRole =
        createRole(
            "ACL_DELEGATE",
            "기밀",
            "role:read",
            "role:assign",
            "user:read",
            "user:write",
            "dataset:read");
    aclDelegate = member("acl-delegate");
    replaceRoles(aclDelegate, aclDelegateRole);

    secretDs = createDatasetRow("wd140_secret_" + System.nanoTime(), "기밀");
    long sensitiveDs = createDatasetRow("wd140_sensitive_" + System.nanoTime(), "민감");

    listedRole = createRole("WD140_LISTED", "공개", "dataset:read");
    grantAllowlistRole(secretDs, listedRole);
    sensitiveListedRole = createRole("WD140_SENSITIVE_LISTED", "공개", "dataset:read");
    grantAllowlistRole(sensitiveDs, sensitiveListedRole);
  }

  private long createDatasetRow(String tableName, String levelName) {
    return inTenantFixture(
        tenantA,
        () ->
            ((Number)
                    dsl.fetchValue(
                        "insert into dataset (name, table_name, created_by, storage_type,"
                            + " origin_type, security_level_id) values (?, ?, ?, 'TABLE', 'SOURCE',"
                            + " (select id from security_level where name = ?)) returning id",
                        "sf_" + tableName,
                        tableName,
                        admin1,
                        levelName))
                .longValue());
  }

  private void grantAllowlistRole(long datasetId, long roleId) {
    inTenantFixture(
        tenantA,
        () ->
            dsl.execute(
                "insert into dataset_access_grant (dataset_id, role_id) values (?, ?)",
                datasetId,
                roleId));
  }

  private void grantAllowlistUser(long datasetId, long userId) {
    inTenantFixture(
        tenantA,
        () ->
            dsl.execute(
                "insert into dataset_access_grant (dataset_id, user_id) values (?, ?)",
                datasetId,
                userId));
  }

  /** 테넌트 A 에서의 멤버십 상태(ACTIVE·SUSPENDED), 멤버십이 없으면 null. */
  private String membershipStatus(long userId) {
    return inTenantFixture(
        tenantA,
        () ->
            dsl.fetchOptionalValue(
                    "select status from membership where user_id = ? and tenant_id = ?",
                    userId,
                    tenantA)
                .map(Object::toString)
                .orElse(null));
  }

  private List<Long> roleIdsOf(long userId) {
    return inTenantFixture(
        tenantA,
        () ->
            dsl.fetch("select role_id from user_role where user_id = ? order by role_id", userId)
                .getValues(0, Long.class));
  }

  /** 역할 열람 등급 저장(PUT) 또는 영향 미리보기(POST preview) 요청. */
  private ResultActions clearance(long caller, long roleId, long levelId, boolean preview)
      throws Exception {
    String path = "/api/v1/roles/" + roleId + "/clearance" + (preview ? "/preview" : "");
    var builder = preview ? post(path) : put(path);
    return mockMvc.perform(
        builder
            .header("Authorization", token(caller))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(Map.of("securityLevelId", levelId))));
  }

  /** 테넌트 A 의 보안 등급 id(이름으로). */
  private long levelIdOf(String name) {
    return inTenantFixture(
        tenantA,
        () ->
            ((Number) dsl.fetchValue("select id from security_level where name = ?", name))
                .longValue());
  }

  /** 역할의 현재 열람 등급 id. */
  private long clearanceLevelOf(long roleId) {
    return inTenantFixture(
        tenantA,
        () ->
            ((Number) dsl.fetchValue("select max_security_level_id from role where id = ?", roleId))
                .longValue());
  }

  private List<String> permissionCodesOf(long roleId) {
    return inTenantFixture(
        tenantA,
        () ->
            dsl.fetch(
                    "select p.code from role_permission rp join permission p on p.id ="
                        + " rp.permission_id where rp.role_id = ? order by p.code",
                    roleId)
                .getValues(0, String.class));
  }
}
