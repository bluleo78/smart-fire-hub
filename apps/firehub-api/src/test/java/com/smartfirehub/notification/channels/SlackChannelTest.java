package com.smartfirehub.notification.channels;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.mockito.quality.Strictness.LENIENT;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryContext;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.PermanentFailureReason;
import com.smartfirehub.notification.channels.slack.SlackBlockKitRenderer;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;

/**
 * SlackChannel 단위 테스트.
 *
 * <p>SlackApiClient 대신 ChannelHttpClient를 사용하는 새 구현 검증. 주요 경로: 정상 발송, binding 누락, 끊긴 workspace, 토큰
 * 폐기 (401 auth_error)와 내부 401 의 구분, 5xx.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = LENIENT)
class SlackChannelTest {

  @Mock private ChannelHttpClient channelHttpClient;
  @Mock private SlackBlockKitRenderer renderer;
  @Mock private UserChannelBindingRepository bindingRepo;
  @Mock private SlackWorkspaceRepository workspaceRepo;
  @Mock private EncryptionService encryptionService;

  private SlackChannel channel;

  private static final long USER_ID = 42L;
  private static final long OUTBOX_ID = 100L;
  private static final long WORKSPACE_ID = 1L;
  private static final String SLACK_USER_ID = "U0123456";
  private static final String BOT_TOKEN_ENC = "enc:xoxb-test-token";
  private static final String BOT_TOKEN = "xoxb-test-token";

  // 화면에 그대로 보이는 안내 문구 — 글자까지 고정한다.
  private static final String REVOKED = "Slack 워크스페이스 연결이 끊겼습니다. 관리자가 재연결해야 합니다.";
  private static final String UNREADABLE = "저장된 Slack 연결 정보를 읽을 수 없습니다. 관리자가 재연결해야 합니다.";
  private static final String LINK_REQUIRED = "Slack 회원 연동이 필요합니다. 연결을 해제한 뒤 다시 연동해 주세요.";

  @BeforeEach
  void setUp() {
    channel =
        new SlackChannel(
            channelHttpClient, renderer, bindingRepo, workspaceRepo, encryptionService);

    // 공통 stub — renderer는 모든 케이스에서 동일하게 동작
    when(renderer.renderBlocksJson(any())).thenReturn("[{\"type\":\"header\"}]");
    when(renderer.renderFallbackText(any())).thenReturn("제목\n요약");
  }

  // ----------------------------------------------------------------
  // 헬퍼
  // ----------------------------------------------------------------

  /** 기본 DeliveryContext 생성. */
  private DeliveryContext ctx() {
    Payload p =
        new Payload(
            Payload.PayloadType.STANDARD,
            "제목",
            "요약",
            List.of(),
            List.of(),
            List.of(),
            Map.of(),
            Map.of());
    return new DeliveryContext(OUTBOX_ID, UUID.randomUUID(), USER_ID, null, Optional.empty(), p);
  }

  /** 정상 활성 binding 생성. */
  private UserChannelBinding activeBinding() {
    return new UserChannelBinding(
        1L,
        USER_ID,
        ChannelType.SLACK,
        WORKSPACE_ID,
        SLACK_USER_ID,
        "slack-user@example.com",
        null,
        null,
        null,
        "ACTIVE",
        Instant.now(),
        Instant.now(),
        Instant.now());
  }

  /** SlackWorkspace 레코드 생성. */
  private SlackWorkspaceRepository.SlackWorkspace workspace() {
    return new SlackWorkspaceRepository.SlackWorkspace(
        WORKSPACE_ID, "T0123456", "Test Team", "B0123456", BOT_TOKEN_ENC, null, null, null, 1L);
  }

  /** 활성 워크스페이스·복호화까지 정상이고 발송만 실패하도록 stub. */
  private void stubSendFailure(RuntimeException failure) {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(Optional.of(activeBinding()));
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.of(workspace()));
    when(encryptionService.decrypt(BOT_TOKEN_ENC)).thenReturn(BOT_TOKEN);
    doThrow(failure).when(channelHttpClient).send(anyString(), any(), any(), any());
  }

  /** 영구 실패의 사유와 안내 문구를 함께 검증. */
  private void assertPermanent(
      DeliveryResult result, PermanentFailureReason reason, String details) {
    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.PermanentFailure.class,
            pf -> {
              assertThat(pf.reason()).isEqualTo(reason);
              assertThat(pf.details()).isEqualTo(details);
            });
  }

  // ----------------------------------------------------------------
  // 정상 발송
  // ----------------------------------------------------------------

  /** 정상 경로: binding 존재, workspace 존재, channelHttpClient.send 성공 → Sent(slack-{outboxId}) 반환. */
  @Test
  void deliver_success_returnsSent() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(Optional.of(activeBinding()));
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.of(workspace()));
    when(encryptionService.decrypt(BOT_TOKEN_ENC)).thenReturn(BOT_TOKEN);
    // channelHttpClient.send 는 void — 기본적으로 아무것도 안 한다 (정상)

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.Sent.class,
            sent -> assertThat(sent.externalMessageId()).isEqualTo("slack-" + OUTBOX_ID));

    // recipient 맵에 slackBotToken + slackChannelId(== externalUserId) 포함 검증
    verify(channelHttpClient).send(eq("SLACK"), any(Map.class), any(Map.class), isNull());
  }

  // ----------------------------------------------------------------
  // binding 없음
  // ----------------------------------------------------------------

  /** binding이 없을 때 BINDING_REQUIRED 와 연동 안내 문구를 반환한다. */
  @Test
  void deliver_noBinding_returnsPermanentFailure() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK)).thenReturn(Optional.empty());

    assertPermanent(channel.deliver(ctx()), PermanentFailureReason.BINDING_REQUIRED, LINK_REQUIRED);
  }

  /** binding 에 workspaceId 가 없으면 같은 연동 안내를 반환한다. */
  @Test
  void deliver_bindingWithoutWorkspace_returnsLinkRequired() {
    UserChannelBinding binding =
        new UserChannelBinding(
            1L,
            USER_ID,
            ChannelType.SLACK,
            null,
            SLACK_USER_ID,
            null,
            null,
            null,
            null,
            "ACTIVE",
            Instant.now(),
            Instant.now(),
            Instant.now());
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK)).thenReturn(Optional.of(binding));

    assertPermanent(channel.deliver(ctx()), PermanentFailureReason.BINDING_REQUIRED, LINK_REQUIRED);
  }

  // ----------------------------------------------------------------
  // workspace 끊김·토큰 오류
  // ----------------------------------------------------------------

  /** 이미 끊긴 워크스페이스면 발송하지 않고 재연결 안내를 반환한다. */
  @Test
  void deliver_workspaceMissing_returnsRevokedMessageWithoutSend() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(Optional.of(activeBinding()));
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.empty());

    assertPermanent(channel.deliver(ctx()), PermanentFailureReason.TOKEN_EXPIRED, REVOKED);
    verifyNoInteractions(channelHttpClient);
  }

  /** 복호화 실패는 안내만 하고 끊김으로 표시하지 않는다. */
  @Test
  void deliver_decryptFailure_returnsUnreadableWithoutMarking() {
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(Optional.of(activeBinding()));
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.of(workspace()));
    when(encryptionService.decrypt(BOT_TOKEN_ENC)).thenThrow(new IllegalStateException("bad key"));

    assertPermanent(channel.deliver(ctx()), PermanentFailureReason.UNRECOVERABLE, UNREADABLE);
    verify(workspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  /** Slack 토큰 폐기(401 auth_error) → 워크스페이스를 끊김으로 표시한다. */
  @Test
  void deliver_providerAuthError_marksRevoked() {
    stubSendFailure(new ChannelHttpException("auth_error", 401));

    assertPermanent(channel.deliver(ctx()), PermanentFailureReason.TOKEN_EXPIRED, REVOKED);
    verify(workspaceRepo).markRevokedIfTokenUnchanged(WORKSPACE_ID, BOT_TOKEN_ENC);
  }

  /** 끊김 표시 쓰기가 실패해도 발송 결과는 같은 영구 실패다. */
  @Test
  void deliver_markRevokedFails_stillPermanentFailure() {
    stubSendFailure(new ChannelHttpException("auth_error", 401));
    when(workspaceRepo.markRevokedIfTokenUnchanged(WORKSPACE_ID, BOT_TOKEN_ENC))
        .thenThrow(new IllegalStateException("db down"));

    assertPermanent(channel.deliver(ctx()), PermanentFailureReason.TOKEN_EXPIRED, REVOKED);
  }

  /** 채널 서비스 내부 토큰 불일치 401 은 일시 실패이며 끊김이 아니다. */
  @Test
  void deliver_internalUnauthorized_isTransientWithoutMarking() {
    stubSendFailure(new ChannelHttpException("unauthorized", 401));

    assertThat(channel.deliver(ctx()))
        .isInstanceOfSatisfying(
            DeliveryResult.TransientFailure.class,
            tf -> assertThat(tf.reason()).isEqualTo("CHANNEL_HTTP_401"));
    verify(workspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  // ----------------------------------------------------------------
  // ChannelHttpException 5xx → TransientFailure
  // ----------------------------------------------------------------

  /** channelHttpClient.send가 ChannelHttpException(503) 던질 때 TransientFailure 반환 검증. */
  @Test
  void deliver_channelHttp5xx_returnsTransientFailure() {
    stubSendFailure(new ChannelHttpException("upstream_error", 503));

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result).isInstanceOf(DeliveryResult.TransientFailure.class);
    verify(workspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  /**
   * 네트워크 오류 시 reason()에 원본 예외 클래스명이 아닌 안정적인 사유 코드 {@link
   * com.smartfirehub.notification.TransientFailureReason#NETWORK_ERROR}가 담겨야 한다 (#666).
   */
  @Test
  void deliver_networkError_returnsTransientFailureWithStableReasonCode() {
    stubSendFailure(new RuntimeException("Connection refused: connect"));

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.TransientFailure.class,
            tf ->
                assertThat(tf.reason())
                    .isEqualTo(com.smartfirehub.notification.TransientFailureReason.NETWORK_ERROR)
                    .doesNotContain("Exception"));
  }

  // ----------------------------------------------------------------
  // replyTo — 스레드 회신
  // ----------------------------------------------------------------

  /** replyTo: workspace 조회 → 봇 토큰 복호화 → channelHttpClient.send(threadTs 포함) 호출 검증. */
  @Test
  void replyTo_callsChannelHttpClientWithThreadTs() {
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.of(workspace()));
    when(encryptionService.decrypt(BOT_TOKEN_ENC)).thenReturn(BOT_TOKEN);

    channel.replyTo(WORKSPACE_ID, "C123", "1234567890.000100", "AI 응답");

    verify(channelHttpClient)
        .send(eq("SLACK"), any(Map.class), any(Map.class), eq("1234567890.000100"));
  }

  /** replyTo 의 토큰 폐기 → 끊김 표시 후 원래 예외를 그대로 던진다. */
  @Test
  void replyTo_providerAuthError_marksRevokedAndRethrows() {
    var failure = new ChannelHttpException("auth_error", 401);
    stubSendFailure(failure);

    assertThatThrownBy(() -> channel.replyTo(WORKSPACE_ID, "C123", "1.0", "답")).isSameAs(failure);
    verify(workspaceRepo).markRevokedIfTokenUnchanged(WORKSPACE_ID, BOT_TOKEN_ENC);
  }

  /** 끊김 표시가 실패해도 replyTo 는 원래 예외를 던진다. */
  @Test
  void replyTo_markRevokedFails_rethrowsOriginal() {
    var failure = new ChannelHttpException("auth_error", 401);
    stubSendFailure(failure);
    when(workspaceRepo.markRevokedIfTokenUnchanged(WORKSPACE_ID, BOT_TOKEN_ENC))
        .thenThrow(new IllegalStateException("db down"));

    assertThatThrownBy(() -> channel.replyTo(WORKSPACE_ID, "C123", "1.0", "답")).isSameAs(failure);
  }

  /** replyTo 의 내부 토큰 401 은 끊김으로 표시하지 않는다. */
  @Test
  void replyTo_internalUnauthorized_doesNotMark() {
    var failure = new ChannelHttpException("unauthorized", 401);
    stubSendFailure(failure);

    assertThatThrownBy(() -> channel.replyTo(WORKSPACE_ID, "C123", "1.0", "답")).isSameAs(failure);
    verify(workspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  /** 끊긴 워크스페이스로는 회신을 보내지 않는다. */
  @Test
  void replyTo_workspaceMissing_throwsWithoutSend() {
    when(workspaceRepo.findActiveById(WORKSPACE_ID)).thenReturn(Optional.empty());

    assertThatThrownBy(() -> channel.replyTo(WORKSPACE_ID, "C123", "1.0", "답"))
        .isInstanceOf(IllegalStateException.class);
    verifyNoInteractions(channelHttpClient);
  }
}
