package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.global.security.PermissionInterceptor;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.OAuthStateService.ConnectionDenial;
import com.smartfirehub.notification.auth.controller.SlackOAuthController;
import com.smartfirehub.notification.repository.OAuthStateRepository.ConsumedState;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.Optional;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;

/**
 * 채널 연결의 자격 판정(WD-2015). 콜백은 연결을 시작한 뒤 소속·권한을 잃은 사용자를, 연결 시작(state 발급)과 슬랙 회원 ID 연동은 이미 소속을 잃은 사용자를
 * 가려내는지 본다.
 *
 * <p>콜백은 컨텍스트 없이 도착하므로 콜백 판정은 {@code TenantContext.clear()} 뒤에 부른다. 나머지 둘은 인증된 요청이라 토큰의 워크스페이스 안에서
 * 부른다.
 */
class OAuthStateServiceDenialTest extends IntegrationTestBase {

  private static final String PERMISSION = "notification:admin";

  @Autowired private OAuthStateService stateService;
  @Autowired private DSLContext dsl;

  private long tenantId;
  private long otherTenantId;
  private Long userId;

  @BeforeEach
  void createFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "oauth-deny");
    otherTenantId = TenantRlsTestSupport.createActiveTenant(dsl, "oauth-deny-other");
    userId = TenantRlsTestSupport.insertUser(dsl, "oauthdeny");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.grantPermission(dsl, userId, PERMISSION));
  }

  @AfterEach
  void cleanupFixtures() {
    TenantRlsTestSupport.deleteProvisionedTenantCascade(dsl, fixtureTransactionTemplate, tenantId);
    TenantRlsTestSupport.deleteProvisionedTenantCascade(
        dsl, fixtureTransactionTemplate, otherTenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** 공개 콜백의 실제 조건(컨텍스트 없음)에서 판정한다. */
  private Optional<ConnectionDenial> denial(String requiredPermission) {
    TenantContext.clear();
    return stateService.findConnectionDenial(
        new ConsumedState(userId, ChannelType.SLACK, tenantId), requiredPermission);
  }

  private void suspendMembership() {
    dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", userId);
  }

  private void revokeRoles() {
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.revokeRoles(dsl, userId));
  }

  @Test
  void activeMemberWithPermission_isAllowed() {
    assertThat(denial(PERMISSION)).isEmpty();
  }

  @Test
  void suspendedMember_isDenied() {
    suspendMembership();

    assertThat(denial(PERMISSION)).contains(ConnectionDenial.NOT_ACTIVE_MEMBER);
  }

  @Test
  void removedMember_isDenied() {
    TenantRlsTestSupport.deleteMembership(dsl, userId);

    assertThat(denial(PERMISSION)).contains(ConnectionDenial.NOT_ACTIVE_MEMBER);
  }

  @Test
  void suspendedWorkspace_isDenied() {
    dsl.execute("update tenant set status = 'SUSPENDED' where id = ?", tenantId);

    assertThat(denial(PERMISSION)).contains(ConnectionDenial.NOT_ACTIVE_MEMBER);
  }

  @Test
  void revokedRole_isDenied() {
    revokeRoles();

    assertThat(denial(PERMISSION)).contains(ConnectionDenial.NO_PERMISSION);
  }

  @Test
  void permissionOnlyInOtherWorkspace_isDenied() {
    revokeRoles();
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, otherTenantId);
    inTenantFixture(
        otherTenantId, () -> TenantRlsTestSupport.grantPermission(dsl, userId, PERMISSION));

    assertThat(denial(PERMISSION)).contains(ConnectionDenial.NO_PERMISSION);
  }

  /** 계정 비활성과 멤버십 정지가 겹치면 계정 비활성으로 안내한다. */
  @Test
  void deactivatedAccount_winsOverSuspendedMembership() {
    dsl.execute("update \"user\" set is_active = false where id = ?", userId);
    suspendMembership();

    assertThat(denial(PERMISSION)).contains(ConnectionDenial.ACCOUNT_DEACTIVATED);
  }

  /** 요구 권한이 없는 연결(카카오)은 소속만 본다. */
  @Test
  void withoutRequiredPermission_onlyMembershipMatters() {
    revokeRoles();

    assertThat(denial(null)).isEmpty();
  }

  /** 인증된 요청의 조건(토큰의 워크스페이스가 선 상태)에서 카카오 연결을 시작한다. */
  private void issueKakaoState() {
    TenantContext.runScopedGet(tenantId, () -> stateService.issue(userId, ChannelType.KAKAO));
  }

  /** 이 사용자에게 발급된 state 수 — 거절이면 아무것도 저장하지 않았는지 본다. */
  private int issuedStateCount() {
    return dsl.fetchCount(DSL.table("oauth_state"), DSL.field("user_id", Long.class).eq(userId));
  }

  /** 403 과 까닭 코드·문구를 함께 본다 — 화면이 서버 문구를 그대로 보여 주기 때문이다. */
  private void assertRejected(ThrowingCallable call, String code, String message) {
    assertThatThrownBy(call)
        .isInstanceOfSatisfying(
            CodedApiException.class,
            ex -> {
              assertThat(ex.status()).isEqualTo(HttpStatus.FORBIDDEN);
              assertThat(ex.code()).isEqualTo(code);
              assertThat(ex).hasMessageContaining(message);
            });
  }

  /** 이 워크스페이스의 ACTIVE 멤버가 아니라는 까닭으로 거절되는지 본다. */
  private void assertNotActiveMember(ThrowingCallable call) {
    assertRejected(call, MemberEligibility.NOT_ACTIVE_MEMBER, "이 워크스페이스를 이용할 수 없는 상태라");
  }

  /** 소속이 정지된 사용자는 제공자 동의까지 가기 전에, 연결을 시작할 때 거절된다. */
  @Test
  void issue_suspendedMember_isRejectedBeforeConsent() {
    suspendMembership();

    assertNotActiveMember(this::issueKakaoState);
    assertThat(issuedStateCount()).isZero();
  }

  /** 멤버십은 그대로여도 워크스페이스 자체가 정지됐으면 연결을 시작할 수 없다. */
  @Test
  void issue_suspendedWorkspace_isRejected() {
    dsl.execute("update tenant set status = 'SUSPENDED' where id = ?", tenantId);

    assertNotActiveMember(this::issueKakaoState);
  }

  /** 계정 비활성은 지금까지의 코드·문구 그대로 거절한다(WD-2000). */
  @Test
  void issue_deactivatedAccount_keepsAccountReason() {
    dsl.execute("update \"user\" set is_active = false where id = ?", userId);
    suspendMembership();

    assertRejected(this::issueKakaoState, PermissionInterceptor.ACCOUNT_DEACTIVATED, "계정이 비활성화되어");
  }

  /** 관리 권한이 없는 일반 멤버도 카카오 연결은 시작할 수 있다. */
  @Test
  void issue_activeMemberWithoutPermission_isIssued() {
    revokeRoles();

    issueKakaoState();

    assertThat(issuedStateCount()).isOne();
  }

  /** 슬랙 회원 ID 연동을 부른다. 외부 호출·저장을 하는 서비스만 대체하고 자격 판정은 실제 빈이다. */
  private void linkSlackUser(SlackLinkService slackService) {
    var authentication = new UsernamePasswordAuthenticationToken(userId, null);
    var controller =
        new SlackOAuthController(mock(SlackOAuthService.class), stateService, slackService);
    TenantContext.runScoped(
        tenantId,
        () ->
            controller.linkUser(
                new SlackOAuthController.LinkUserRequest(42L, "U0123456"), authentication));
  }

  /** 소속이 정지된 사용자의 남은 토큰으로는 확인 DM 도 보내지 않고 연동도 저장하지 않는다. */
  @Test
  void linkUser_suspendedMember_isRejectedBeforeSlackCall() {
    suspendMembership();
    SlackLinkService slackService = mock(SlackLinkService.class);

    assertNotActiveMember(() -> linkSlackUser(slackService));
    verifyNoInteractions(slackService);
  }

  /** 멤버십이 지워진(제거된) 사용자도 정지와 같게 거절된다. */
  @Test
  void linkUser_removedMember_isRejectedBeforeSlackCall() {
    TenantRlsTestSupport.deleteMembership(dsl, userId);
    SlackLinkService slackService = mock(SlackLinkService.class);

    assertNotActiveMember(() -> linkSlackUser(slackService));
    verifyNoInteractions(slackService);
  }

  /** 관리 권한이 없는 일반 멤버의 회원 ID 연동은 그대로 된다. */
  @Test
  void linkUser_activeMemberWithoutPermission_links() {
    revokeRoles();
    SlackLinkService slackService = mock(SlackLinkService.class);

    linkSlackUser(slackService);

    verify(slackService).requestCode(userId, 42L, "U0123456");
  }

  /** 워크스페이스를 고르지 않은 토큰은 소속을 확인할 수 없으므로 거절하고, 워크스페이스를 고르라고 안내한다. */
  @Test
  void withoutTenant_asksToSelectWorkspace() {
    TenantContext.clear();

    assertRejected(
        () -> stateService.requireActiveMember(userId),
        PermissionInterceptor.TENANT_NOT_SELECTED,
        "워크스페이스를 선택해야");
  }

  /** 비활성 계정은 워크스페이스를 고를 수도 없으므로 계정 까닭을 먼저 알린다. */
  @Test
  void withoutTenant_deactivatedAccount_keepsAccountReason() {
    dsl.execute("update \"user\" set is_active = false where id = ?", userId);
    TenantContext.clear();

    assertRejected(
        () -> stateService.requireActiveMember(userId),
        PermissionInterceptor.ACCOUNT_DEACTIVATED,
        "계정이 비활성화되어");
  }
}
