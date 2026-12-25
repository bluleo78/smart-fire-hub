package com.smartfirehub.global.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.security.MemberEligibility.MemberState;
import com.smartfirehub.platform.repository.PlatformTenantRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.user.repository.UserRepository;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WD-2010: 멤버 상태 판정이 계정 비활성과 멤버십 정지를 가르는지 실제 DB 로 확인한다.
 *
 * <p>Slack 안내 문구가 까닭에 따라 달라지므로 두 상태가 섞이면 안 된다. 같은 사용자를 두 워크스페이스의 ACTIVE 멤버로 두고, 한쪽 상태 변화가 다른 쪽에 번지지
 * 않는지도 본다.
 */
class MemberEligibilityStateTest extends IntegrationTestBase {

  @Autowired private MemberEligibility memberEligibility;
  @Autowired private UserRepository userRepository;
  @Autowired private MembershipRepository membershipRepository;
  @Autowired private PlatformTenantRepository platformTenantRepository;
  @Autowired private DSLContext dsl;

  private long firstTenantId;
  private long secondTenantId;
  private Long userId;

  @BeforeEach
  void createFixtures() {
    firstTenantId = TenantRlsTestSupport.createActiveTenant(dsl, "member-state-a");
    secondTenantId = TenantRlsTestSupport.createActiveTenant(dsl, "member-state-b");
    userId = TenantRlsTestSupport.insertUser(dsl, "memberstate");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, firstTenantId);
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, secondTenantId);
  }

  /** 만든 것만 지운다 — 멤버십 → 테넌트 → 사용자 순이어야 FK 가 풀린다. */
  @AfterEach
  void cleanupFixtures() {
    TenantRlsTestSupport.deleteMembership(dsl, userId);
    TenantRlsTestSupport.deleteTenants(dsl, firstTenantId, secondTenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  @Test
  void 계정과_멤버십이_정상이면_ACTIVE() {
    assertState(firstTenantId, MemberState.ACTIVE);
  }

  @Test
  void 계정이_비활성이면_ACCOUNT_DEACTIVATED() {
    userRepository.setActive(userId, false);

    assertState(firstTenantId, MemberState.ACCOUNT_DEACTIVATED);
  }

  @Test
  void 한_워크스페이스에서만_정지되면_그곳만_NOT_ACTIVE_MEMBER() {
    membershipRepository.updateStatus(userId, firstTenantId, "SUSPENDED");

    assertState(firstTenantId, MemberState.NOT_ACTIVE_MEMBER);
    assertState(secondTenantId, MemberState.ACTIVE);
  }

  @Test
  void 멤버십이_제거되면_NOT_ACTIVE_MEMBER() {
    membershipRepository.delete(userId, firstTenantId);

    assertState(firstTenantId, MemberState.NOT_ACTIVE_MEMBER);
  }

  @Test
  void 워크스페이스가_정지되면_NOT_ACTIVE_MEMBER() {
    platformTenantRepository.updateStatus(firstTenantId, "SUSPENDED");

    assertState(firstTenantId, MemberState.NOT_ACTIVE_MEMBER);
  }

  /** 둘 다 걸리면 계정 비활성을 먼저 알린다 — 판정 순서가 계정 → 멤버십이다. */
  @Test
  void 계정_비활성과_멤버십_정지가_겹치면_ACCOUNT_DEACTIVATED() {
    userRepository.setActive(userId, false);
    membershipRepository.updateStatus(userId, firstTenantId, "SUSPENDED");

    assertState(firstTenantId, MemberState.ACCOUNT_DEACTIVATED);
  }

  /** 상태 판정과 함께 기존 예/아니오 판정이 ACTIVE 여부와 어긋나지 않는지도 본다. */
  private void assertState(long tenantId, MemberState expected) {
    MemberState state = memberEligibility.memberState(userId, tenantId);

    assertThat(state).isEqualTo(expected);
    assertThat(memberEligibility.isActiveMember(userId, tenantId))
        .isEqualTo(state == MemberState.ACTIVE);
  }
}
