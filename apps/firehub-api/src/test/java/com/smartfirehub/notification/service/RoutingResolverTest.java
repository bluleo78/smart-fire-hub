package com.smartfirehub.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.repository.UserChannelPreferenceRepository;
import java.time.Instant;
import java.util.EnumSet;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** Spec 6장 라우팅 매트릭스 단위 검증. */
@ExtendWith(MockitoExtension.class)
class RoutingResolverTest {

  @Mock private UserChannelPreferenceRepository preferenceRepo;
  @Mock private UserChannelBindingRepository bindingRepo;

  @Mock private SlackWorkspaceRepository workspaceRepo;

  @InjectMocks private RoutingResolver resolver;

  private static final long USER_ID = 100L;
  private static final long WORKSPACE_ID = 7L;

  @BeforeEach
  void setUp() {
    // 디폴트: 모든 채널 enabled (AuthStrategy는 ChannelType enum에서 직접 참조하므로 mock 불필요)
    lenient().when(preferenceRepo.isEnabled(eq(USER_ID), any())).thenReturn(true);
  }

  @Test
  void slackEnabledWithBinding_resolvesSlackOnly() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(Optional.of(stubBinding(ChannelType.SLACK)));
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.SLACK);
    assertThat(result.forcedChatFallback()).isFalse();
    assertThat(result.skippedReasons()).isEmpty();
  }

  @Test
  void slackOptedOut_forcesChatFallback() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.SLACK)).thenReturn(false);
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.CHAT);
    assertThat(result.forcedChatFallback()).isTrue();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.SLACK, "OPTED_OUT");
  }

  /**
   * WD-1459: CHAT 폴백을 막은 수신자(같은 사용자가 다른 Recipient 로 이미 앱 알림을 받음)는 EMAIL 이 수신 거부로 빠져도 CHAT 을 강제하지
   * 않는다 — 빈 채널 목록, forced=false. 건너뛴 사유는 그대로 남는다.
   */
  @Test
  void emailOptedOut_suppressChatFallback_resolvesNothing() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(false);
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.EMAIL), true);

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).isEmpty();
    assertThat(result.forcedChatFallback()).isFalse();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.EMAIL, "OPTED_OUT");
  }

  /** 폴백을 막지 않은(기본) 수신자는 지금처럼 CHAT 으로 폴백한다. */
  @Test
  void emailOptedOut_defaultRecipient_stillForcesChatFallback() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(false);
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.EMAIL));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(r.suppressChatFallback()).isFalse();
    assertThat(result.resolvedChannels()).containsExactly(ChannelType.CHAT);
    assertThat(result.forcedChatFallback()).isTrue();
  }

  @Test
  void slackEnabledWithoutBinding_forcesChatFallback() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK)).thenReturn(Optional.empty());
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.CHAT);
    assertThat(result.forcedChatFallback()).isTrue();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.SLACK, "BINDING_MISSING");
  }

  @Test
  void slackOffEmailOn_resolvesEmailOnly() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.SLACK)).thenReturn(false);
    // EMAIL은 binding 불필요 (AuthStrategy.EMAIL_ADDRESS)
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK, ChannelType.EMAIL));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.EMAIL);
    assertThat(result.forcedChatFallback()).isFalse();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.SLACK, "OPTED_OUT");
  }

  @Test
  void emptyRequestedChannels_resolvesChatDefault() {
    Recipient r = new Recipient(USER_ID, null, EnumSet.noneOf(ChannelType.class));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.CHAT);
    assertThat(result.forcedChatFallback()).isTrue();
  }

  @Test
  void chatAndEmailRequested_bothResolved() {
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.CHAT, ChannelType.EMAIL));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  /** 외부 수신자(userId 없음)는 EMAIL 만 통과하고 저장소를 전혀 조회하지 않는다 — long 언박싱 NPE 방지. */
  @Test
  void externalRecipient_emailOnly_resolvesEmailWithoutRepoAccess() {
    Recipient r = new Recipient(null, "a@b.com", EnumSet.of(ChannelType.EMAIL));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.EMAIL);
    assertThat(result.forcedChatFallback()).isFalse();
    verifyNoInteractions(preferenceRepo, bindingRepo);
  }

  /** 외부 수신자의 주소가 비어 있으면 EMAIL 도 보낼 곳이 없어 skip 된다(리뷰). */
  @Test
  void externalRecipient_blankAddress_skipsEmail() {
    Recipient r = new Recipient(null, "  ", EnumSet.of(ChannelType.EMAIL));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).isEmpty();
    assertThat(result.skippedReasons())
        .containsEntry(ChannelType.EMAIL, "EXTERNAL_ADDRESS_MISSING");
    assertThat(result.forcedChatFallback()).isFalse();
  }

  /** 외부 수신자에게 SLACK·CHAT 은 대상이 없어 EXTERNAL_ONLY_EMAIL 로 skip 된다. */
  @Test
  void externalRecipient_mixedChannels_skipsNonEmail() {
    Recipient r =
        new Recipient(
            null, "a@b.com", EnumSet.of(ChannelType.EMAIL, ChannelType.SLACK, ChannelType.CHAT));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.EMAIL);
    assertThat(result.skippedReasons())
        .containsEntry(ChannelType.SLACK, "EXTERNAL_ONLY_EMAIL")
        .containsEntry(ChannelType.CHAT, "EXTERNAL_ONLY_EMAIL");
  }

  /** 외부 수신자가 EMAIL 없이 SLACK 만 요청하면 CHAT 폴백 없이 빈 결과가 된다. */
  @Test
  void externalRecipient_slackOnly_noChatFallback() {
    Recipient r = new Recipient(null, "a@b.com", EnumSet.of(ChannelType.SLACK));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).isEmpty();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.SLACK, "EXTERNAL_ONLY_EMAIL");
    assertThat(result.forcedChatFallback()).isFalse();
    verifyNoInteractions(preferenceRepo, bindingRepo);
  }

  /** WD-2035: 연결한 워크스페이스가 끊겼고 남는 채널이 없으면 CHAT 으로 강제 폴백한다. */
  @Test
  void slackWorkspaceRevoked_only_forcesChatFallback() {
    stubSlackBinding();
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.empty());
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.CHAT);
    assertThat(result.forcedChatFallback()).isTrue();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.SLACK, "WORKSPACE_REVOKED");
  }

  /** 다른 채널이 남으면 끊긴 Slack 만 빼고 CHAT 은 강제하지 않는다. */
  @Test
  void slackWorkspaceRevoked_withEmail_resolvesEmailOnly() {
    stubSlackBinding();
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.empty());
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK, ChannelType.EMAIL));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.EMAIL);
    assertThat(result.forcedChatFallback()).isFalse();
    assertThat(result.skippedReasons()).containsEntry(ChannelType.SLACK, "WORKSPACE_REVOKED");
  }

  /** 워크스페이스가 활성이면 Slack 을 그대로 보낸다. */
  @Test
  void slackWorkspaceActive_resolvesSlack() {
    stubSlackBinding();
    when(workspaceRepo.findActiveById(WORKSPACE_ID))
        .thenReturn(
            Optional.of(
                new SlackWorkspaceRepository.SlackWorkspace(
                    WORKSPACE_ID, "T1", "ws", "B1", "enc", null, null, null, 1L)));
    Recipient r = new Recipient(USER_ID, null, EnumSet.of(ChannelType.SLACK));

    ResolvedRouting result = resolver.resolve(r);

    assertThat(result.resolvedChannels()).containsExactly(ChannelType.SLACK);
    assertThat(result.skippedReasons()).isEmpty();
  }

  /** 워크스페이스에 속한 Slack 연결이 있는 상태를 만든다. */
  private void stubSlackBinding() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(
            Optional.of(
                new UserChannelBinding(
                    1L,
                    USER_ID,
                    ChannelType.SLACK,
                    WORKSPACE_ID,
                    "ext-id",
                    "addr",
                    null,
                    null,
                    null,
                    "ACTIVE",
                    null,
                    Instant.EPOCH,
                    Instant.EPOCH)));
  }

  private UserChannelBinding stubBinding(ChannelType ch) {
    return new UserChannelBinding(
        1L,
        USER_ID,
        ch,
        null,
        "ext-id",
        "addr",
        null,
        null,
        null,
        "ACTIVE",
        null,
        Instant.EPOCH,
        Instant.EPOCH);
  }
}
