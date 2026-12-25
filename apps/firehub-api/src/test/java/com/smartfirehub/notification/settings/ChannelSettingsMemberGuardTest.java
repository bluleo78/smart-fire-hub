package com.smartfirehub.notification.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.Channel;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.repository.UserChannelPreferenceRepository;
import com.smartfirehub.notification.service.ChannelRegistry;
import com.smartfirehub.notification.settings.dto.ChannelTestResult;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Instant;
import java.util.List;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 채널 테스트 발송·수신 설정 변경의 소속 확인(WD-2031).
 *
 * <p>두 API 는 {@code @RequirePermission} 이 없어 소속이 정지·제거돼도 남은 access token 으로 서비스까지 온다. 자격 판정은 실제 빈으로
 * 보고, 외부로 나가는 채널 발송만 대체한다.
 */
class ChannelSettingsMemberGuardTest extends IntegrationTestBase {

  private static final String MESSAGE =
      "이 워크스페이스를 이용할 수 없는 상태라 이 작업을 할 수 없습니다. 워크스페이스 관리자나 운영자에게 문의하세요.";

  @Autowired private ChannelSettingsService service;
  @Autowired private UserChannelPreferenceRepository preferenceRepo;
  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private DSLContext dsl;
  @MockitoBean private ChannelRegistry channelRegistry;

  private final Channel emailChannel = mock(Channel.class);

  private long tenantId;
  private Long userId;

  /** 정상 멤버에서 소속을 잃는 세 가지 경로. */
  private enum Loss {
    MEMBERSHIP_SUSPENDED,
    MEMBERSHIP_REMOVED,
    WORKSPACE_SUSPENDED
  }

  @BeforeEach
  void createFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "channel-guard");
    userId = TenantRlsTestSupport.insertUser(dsl, "channelguard");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    dsl.execute("update \"user\" set email = 'guard@example.com' where id = ?", userId);
    when(channelRegistry.get(ChannelType.EMAIL)).thenReturn(emailChannel);
    when(emailChannel.deliver(any())).thenReturn(new DeliveryResult.Sent("msg-1"));
  }

  @AfterEach
  void cleanupFixtures() {
    // 채널·감사 행은 테넌트·사용자를 참조하므로 먼저 지운다
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId));
    TenantRlsTestSupport.deleteOwnAuditLogRows(dsl, fixtureTransactionTemplate, tenantId);
    TenantRlsTestSupport.deleteProvisionedTenantCascade(dsl, fixtureTransactionTemplate, tenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** 사용자가 소속을 잃은 상태를 만든다. */
  private void lose(Loss loss) {
    switch (loss) {
      case MEMBERSHIP_SUSPENDED ->
          dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", userId);
      case MEMBERSHIP_REMOVED -> TenantRlsTestSupport.deleteMembership(dsl, userId);
      case WORKSPACE_SUSPENDED ->
          dsl.execute("update tenant set status = 'SUSPENDED' where id = ?", tenantId);
    }
  }

  /** 인증된 요청처럼 토큰의 워크스페이스 안에서 부른다. */
  private void updateEmail(boolean enabled) {
    TenantContext.runScoped(
        tenantId, () -> service.updatePreference(userId, ChannelType.EMAIL, enabled));
  }

  /** 인증된 요청처럼 토큰의 워크스페이스 안에서 테스트 발송을 부른다. */
  private ChannelTestResult testSend(ChannelType type) {
    return TenantContext.runScopedGet(tenantId, () -> service.testChannel(userId, type));
  }

  /** 저장된 이메일 수신 설정 — RLS 때문에 테넌트 안에서 읽는다. */
  private boolean emailEnabled() {
    return inTenantFixture(tenantId, () -> preferenceRepo.isEnabled(userId, ChannelType.EMAIL));
  }

  /** 이 사용자의 감사 행 수 — 거절이면 아무것도 남지 않아야 한다. */
  private int auditCount() {
    return inTenantFixture(
        tenantId, () -> dsl.fetchCount(dsl.selectFrom("audit_log").where("user_id = ?", userId)));
  }

  /** 403 과 까닭 코드·문구를 함께 본다 — 화면이 서버 문구를 그대로 보여 준다. */
  private void assertRejected(ThrowingCallable call, String code, String message) {
    assertThatThrownBy(call)
        .isInstanceOfSatisfying(
            CodedApiException.class,
            ex -> {
              assertThat(ex.status()).isEqualTo(HttpStatus.FORBIDDEN);
              assertThat(ex.code()).isEqualTo(code);
              assertThat(ex.getMessage()).isEqualTo(message);
            });
  }

  /** 소속 까닭의 거절인지 본다. */
  private void assertNotActiveMember(ThrowingCallable call) {
    assertRejected(call, "NOT_ACTIVE_MEMBER", MESSAGE);
  }

  /** 소속을 잃은 사용자는 설정을 바꾸지 못하고 감사도 남지 않는다. */
  @ParameterizedTest
  @EnumSource(Loss.class)
  void updatePreference_lostMember_isRejectedWithoutChange(Loss loss) {
    lose(loss);

    assertNotActiveMember(() -> updateEmail(false));
    assertThat(emailEnabled()).isTrue();
    assertThat(auditCount()).isZero();
  }

  /** 소속을 잃은 사용자에게는 테스트 메시지가 나가지 않는다. */
  @ParameterizedTest
  @EnumSource(Loss.class)
  void testChannel_lostMember_isRejectedWithoutDelivery(Loss loss) {
    lose(loss);

    assertNotActiveMember(() -> testSend(ChannelType.EMAIL));
    verifyNoInteractions(emailChannel);
  }

  /** 꺼 둔 채널의 200 안내보다 소속 확인이 먼저다. */
  @Test
  void testChannel_disabledChannel_suspendedMember_isRejected() {
    updateEmail(false);
    lose(Loss.MEMBERSHIP_SUSPENDED);

    assertNotActiveMember(() -> testSend(ChannelType.EMAIL));
  }

  /** CHAT 의 400 보다 소속 확인이 먼저다. */
  @Test
  void chatChannel_suspendedMember_isRejected() {
    lose(Loss.MEMBERSHIP_SUSPENDED);

    assertNotActiveMember(() -> testSend(ChannelType.CHAT));
    assertNotActiveMember(
        () ->
            TenantContext.runScoped(
                tenantId, () -> service.updatePreference(userId, ChannelType.CHAT, false)));
  }

  /** 비활성 계정은 소속 까닭이 아니라 계정 까닭으로 거절한다. */
  @Test
  void deactivatedAccount_keepsAccountReason() {
    dsl.execute("update \"user\" set is_active = false where id = ?", userId);

    assertThatThrownBy(() -> updateEmail(false))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            ex -> {
              assertThat(ex.status()).isEqualTo(HttpStatus.FORBIDDEN);
              assertThat(ex.code()).isEqualTo("ACCOUNT_DEACTIVATED");
              assertThat(ex).hasMessageContaining("계정이 비활성화되어");
            });
    assertThatThrownBy(() -> testSend(ChannelType.EMAIL))
        .isInstanceOfSatisfying(
            CodedApiException.class, ex -> assertThat(ex.code()).isEqualTo("ACCOUNT_DEACTIVATED"));
    verifyNoInteractions(emailChannel);
  }

  /** 워크스페이스를 고르지 않은 토큰은 소속을 확인할 수 없어 거절한다. */
  @Test
  void withoutTenant_asksToSelectWorkspace() {
    for (ThrowingCallable call :
        List.<ThrowingCallable>of(
            () -> service.updatePreference(userId, ChannelType.EMAIL, false),
            () -> service.testChannel(userId, ChannelType.EMAIL))) {
      TenantContext.clear();

      assertThatThrownBy(call)
          .isInstanceOfSatisfying(
              CodedApiException.class,
              ex -> {
                assertThat(ex.status()).isEqualTo(HttpStatus.FORBIDDEN);
                assertThat(ex.code()).isEqualTo("TENANT_NOT_SELECTED");
              });
    }
    verifyNoInteractions(emailChannel);
  }

  /** 소속이 정지돼도 자기 외부 연결을 끊는 일은 막지 않는다. */
  @Test
  void disconnectBinding_suspendedMember_isAllowed() {
    Instant now = Instant.now();
    inTenantFixture(
        tenantId,
        () ->
            bindingRepo.upsert(
                new UserChannelBinding(
                    0L,
                    userId,
                    ChannelType.KAKAO,
                    null,
                    "kakao-1",
                    null,
                    "a",
                    "r",
                    now,
                    "ACTIVE",
                    null,
                    now,
                    now)));
    // 끊기 전에 연결이 실제로 있었는지 확인한다 — 없었다면 아래 isEmpty 단언이 헛통과한다
    TenantContext.runScoped(
        tenantId, () -> assertThat(bindingRepo.findActive(userId, ChannelType.KAKAO)).isPresent());
    lose(Loss.MEMBERSHIP_SUSPENDED);

    TenantContext.runScoped(tenantId, () -> service.disconnectBinding(userId, ChannelType.KAKAO));

    assertThat(inTenantFixture(tenantId, () -> bindingRepo.findActive(userId, ChannelType.KAKAO)))
        .isEmpty();
  }

  /** 정상 멤버는 지금까지처럼 설정을 바꾸고 테스트 발송을 한다. */
  @Test
  void activeMember_updatesPreferenceAndSends() {
    updateEmail(false);
    assertThat(emailEnabled()).isFalse();
    updateEmail(true);
    assertThat(emailEnabled()).isTrue();
    // 끄고 켠 두 번이 감사에 남는다 — 위 거절 테스트의 0건 확인이 헛돌지 않는다는 근거이기도 하다
    assertThat(auditCount()).isEqualTo(2);

    assertThat(testSend(ChannelType.EMAIL).success()).isTrue();
    verify(emailChannel).deliver(any());
  }
}
