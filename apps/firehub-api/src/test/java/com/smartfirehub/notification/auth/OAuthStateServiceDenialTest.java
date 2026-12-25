package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.OAuthStateService.ConnectionDenial;
import com.smartfirehub.notification.repository.OAuthStateRepository.ConsumedState;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 채널 연결 콜백의 거절 까닭 판정(WD-2015). 연결을 시작한 뒤 소속·권한을 잃은 사용자를 가려내는지 본다.
 *
 * <p>콜백은 컨텍스트 없이 도착하므로 판정은 {@code TenantContext.clear()} 뒤에 부른다.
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
}
