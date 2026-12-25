package com.smartfirehub.notification.channels;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.notification.BoundChannel.RefreshResult;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryContext;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.PermanentFailureReason;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.auth.KakaoOAuthService;
import com.smartfirehub.notification.channels.kakao.KakaoTextFormatter;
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

/**
 * KakaoChannel 단위 테스트.
 *
 * <p>KakaoApiClient 대신 ChannelHttpClient를 사용하는 새 구현 검증. 주요 경로: 정상 발송, binding 누락, 토큰 만료 status, 토큰
 * 갱신·401 재발송, 5xx(TransientFailure).
 */
@ExtendWith(MockitoExtension.class)
class KakaoChannelTest {

  @Mock private ChannelHttpClient channelHttpClient;
  @Mock private KakaoTextFormatter textFormatter;
  @Mock private UserChannelBindingRepository bindingRepo;
  @Mock private EncryptionService encryptionService;
  @Mock private KakaoOAuthService oauthService;

  private KakaoChannel channel;

  private static final long USER_ID = 42L;
  private static final long OUTBOX_ID = 100L;
  private static final String ACCESS_TOKEN_ENC = "enc-access";
  private static final String ACCESS_TOKEN = "raw-access-token";

  @BeforeEach
  void setUp() {
    channel =
        new KakaoChannel(
            channelHttpClient, textFormatter, bindingRepo, encryptionService, oauthService);
  }

  // ----------------------------------------------------------------
  // 헬퍼
  // ----------------------------------------------------------------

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

  private UserChannelBinding activeBinding() {
    return binding(ACCESS_TOKEN_ENC, Instant.now().plusSeconds(3600), "ACTIVE");
  }

  private UserChannelBinding binding(String accessTokenEnc, Instant expiresAt, String status) {
    return new UserChannelBinding(
        1L,
        USER_ID,
        ChannelType.KAKAO,
        null,
        "kakao-user-id",
        "kakao@example.com",
        accessTokenEnc,
        null,
        expiresAt,
        status,
        Instant.now(),
        Instant.now(),
        Instant.now());
  }

  // ----------------------------------------------------------------
  // 정상 발송
  // ----------------------------------------------------------------

  /** 정상 경로: binding 존재, 토큰 유효 → channelHttpClient.send 호출 → Sent 반환. */
  @Test
  void deliver_success_returnsSent() {
    when(bindingRepo.findActive(USER_ID, ChannelType.KAKAO))
        .thenReturn(Optional.of(activeBinding()));
    when(encryptionService.decrypt(ACCESS_TOKEN_ENC)).thenReturn(ACCESS_TOKEN);
    when(textFormatter.render(any())).thenReturn("렌더된 텍스트");
    when(oauthService.refreshIfNeeded(any())).thenReturn(new RefreshResult.StillValid());

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.Sent.class,
            sent -> assertThat(sent.externalMessageId()).isEqualTo("kakao-" + OUTBOX_ID));
    verify(channelHttpClient).send(eq("KAKAO"), any(Map.class), any(Map.class));
  }

  // ----------------------------------------------------------------
  // binding 없음
  // ----------------------------------------------------------------

  /** binding이 없을 때 BINDING_REQUIRED PermanentFailure 반환 검증. */
  @Test
  void deliver_noBinding_returnsPermanentFailureBindingRequired() {
    when(bindingRepo.findActive(USER_ID, ChannelType.KAKAO)).thenReturn(Optional.empty());

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.PermanentFailure.class,
            pf -> assertThat(pf.reason()).isEqualTo(PermanentFailureReason.BINDING_REQUIRED));
    verify(channelHttpClient, never()).send(anyString(), any(), any());
  }

  // ----------------------------------------------------------------
  // binding status != ACTIVE
  // ----------------------------------------------------------------

  /** binding status가 ACTIVE가 아닐 때 TOKEN_EXPIRED PermanentFailure 반환 검증. */
  @Test
  void deliver_bindingStatusNotActive_returnsPermanentFailureTokenExpired() {
    UserChannelBinding expiredBinding =
        binding(ACCESS_TOKEN_ENC, Instant.now().minusSeconds(100), "TOKEN_EXPIRED");
    when(bindingRepo.findActive(USER_ID, ChannelType.KAKAO))
        .thenReturn(Optional.of(expiredBinding));

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.PermanentFailure.class,
            pf -> assertThat(pf.reason()).isEqualTo(PermanentFailureReason.TOKEN_EXPIRED));
    verify(channelHttpClient, never()).send(anyString(), any(), any());
  }

  // ----------------------------------------------------------------
  // 토큰 갱신 (WD-2024)
  // ----------------------------------------------------------------

  private static final String REAUTH_MESSAGE = "카카오 연결이 만료되었습니다. 「재연결」을 눌러 다시 연결해 주세요.";

  private UserChannelBinding refreshedBinding() {
    return binding("enc-new", Instant.now().plusSeconds(3600), "ACTIVE");
  }

  /** ACTIVE 연결과 두 access token 의 복호화·렌더링을 준비한다. */
  private UserChannelBinding stubBinding(UserChannelBinding binding) {
    when(bindingRepo.findActive(USER_ID, ChannelType.KAKAO)).thenReturn(Optional.of(binding));
    when(encryptionService.decrypt(ACCESS_TOKEN_ENC)).thenReturn(ACCESS_TOKEN);
    lenient().when(encryptionService.decrypt("enc-new")).thenReturn("new-token");
    lenient().when(textFormatter.render(any())).thenReturn("텍스트");
    lenient()
        .when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.StillValid());
    return binding;
  }

  private void verifySentWith(String token) {
    verify(channelHttpClient)
        .send(eq("KAKAO"), eq(Map.of("kakaoAccessToken", token)), any(Map.class));
  }

  private static void assertReauth(DeliveryResult result) {
    assertThat(result)
        .isEqualTo(
            new DeliveryResult.PermanentFailure(
                PermanentFailureReason.TOKEN_EXPIRED, REAUTH_MESSAGE));
  }

  /** 만료가 가까우면 갱신한 토큰으로 보낸다. */
  @Test
  void deliver_expiringToken_sendsWithRefreshedToken() {
    var binding = stubBinding(activeBinding());
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.Refreshed(refreshedBinding()));

    assertThat(channel.deliver(ctx())).isInstanceOf(DeliveryResult.Sent.class);

    verifySentWith("new-token");
  }

  /** 갱신할 수 없으면 보내지 않고 다시 연결을 안내한다. */
  @Test
  void deliver_refreshNeedsReauth_returnsPermanentFailureWithoutSending() {
    var binding = stubBinding(activeBinding());
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.NeedsReauth("invalid_grant"));

    assertReauth(channel.deliver(ctx()));

    verify(channelHttpClient, never()).send(anyString(), any(), any());
  }

  /** 401 → 갱신 → 새 토큰으로 한 번 더 보낸다. */
  @Test
  void deliver_401_refreshesAndRetriesOnce() {
    var binding = stubBinding(activeBinding());
    doThrow(new ChannelHttpException("auth_error", 401))
        .doNothing()
        .when(channelHttpClient)
        .send(anyString(), any(), any());
    when(oauthService.refresh(binding)).thenReturn(new RefreshResult.Refreshed(refreshedBinding()));

    assertThat(channel.deliver(ctx())).isInstanceOf(DeliveryResult.Sent.class);

    verifySentWith(ACCESS_TOKEN);
    verifySentWith("new-token");
  }

  /** 401 → 갱신 불가 → 영구 실패. 연결 행을 새로 쓰지 않는다. */
  @Test
  void deliver_401_needsReauth_returnsPermanentFailure() {
    var binding = stubBinding(activeBinding());
    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(anyString(), any(), any());
    when(oauthService.refresh(binding)).thenReturn(new RefreshResult.NeedsReauth("invalid_grant"));

    assertReauth(channel.deliver(ctx()));

    verify(bindingRepo, never()).upsert(any());
  }

  /** 401 → 갱신 일시 실패 → 일시 실패. */
  @Test
  void deliver_401_refreshFailed_returnsTransientFailure() {
    var binding = stubBinding(activeBinding());
    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(anyString(), any(), any());
    when(oauthService.refresh(binding))
        .thenReturn(new RefreshResult.Failed(TransientFailureReason.TOKEN_REFRESH_FAILED));

    assertThat(channel.deliver(ctx())).isInstanceOf(DeliveryResult.TransientFailure.class);
  }

  /** 방금 갱신한 토큰도 401 이면 만료로 표시하지 않고 일시 실패 — 두 번까지만 보낸다. */
  @Test
  void deliver_401Twice_returnsTransientFailure() {
    var binding = stubBinding(activeBinding());
    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(anyString(), any(), any());
    when(oauthService.refresh(binding)).thenReturn(new RefreshResult.Refreshed(refreshedBinding()));

    assertThat(channel.deliver(ctx()))
        .isInstanceOfSatisfying(
            DeliveryResult.TransientFailure.class,
            tf -> assertThat(tf.reason()).isEqualTo("CHANNEL_HTTP_401"));

    verify(channelHttpClient, times(2)).send(anyString(), any(), any());
    verify(bindingRepo, never()).markExpired(anyLong(), anyString());
  }

  /** 발송 전에 이미 갱신했다면 401 이어도 다시 갱신하지 않는다. */
  @Test
  void deliver_401AfterProactiveRefresh_doesNotRefreshAgain() {
    var binding = stubBinding(activeBinding());
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.Refreshed(refreshedBinding()));
    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(anyString(), any(), any());

    assertThat(channel.deliver(ctx())).isInstanceOf(DeliveryResult.TransientFailure.class);

    verify(channelHttpClient).send(anyString(), any(), any());
    verify(oauthService, never()).refresh(any());
  }

  /** 발송 전 갱신이 일시 실패했고 그 토큰이 401 이면, 같은 발송에서 다시 갱신하지 않고 일시 실패다. */
  @Test
  void deliver_401AfterFailedProactiveRefresh_doesNotRefreshAgain() {
    var binding = stubBinding(binding(ACCESS_TOKEN_ENC, Instant.now().plusSeconds(60), "ACTIVE"));
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.Failed(TransientFailureReason.TOKEN_REFRESH_FAILED));
    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(anyString(), any(), any());

    assertThat(channel.deliver(ctx()))
        .isInstanceOfSatisfying(
            DeliveryResult.TransientFailure.class,
            tf -> assertThat(tf.reason()).isEqualTo(TransientFailureReason.TOKEN_REFRESH_FAILED));

    verify(channelHttpClient).send(anyString(), any(), any());
    verify(oauthService, never()).refresh(any());
  }

  /** 갱신한 access token 을 복호화하지 못하면(발송 전·401 뒤 어느 쪽이든) UNRECOVERABLE 이다. */
  @Test
  void deliver_refreshedTokenUndecryptable_returnsUnrecoverable() {
    var binding = stubBinding(activeBinding());
    when(encryptionService.decrypt("enc-new")).thenThrow(new IllegalStateException("decrypt"));
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.Refreshed(refreshedBinding()))
        .thenReturn(new RefreshResult.StillValid());

    assertUnrecoverable(channel.deliver(ctx()));
    verify(channelHttpClient, never()).send(anyString(), any(), any());

    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(anyString(), any(), any());
    when(oauthService.refresh(binding)).thenReturn(new RefreshResult.Refreshed(refreshedBinding()));

    assertUnrecoverable(channel.deliver(ctx()));
    verify(channelHttpClient).send(anyString(), any(), any());
  }

  private static void assertUnrecoverable(DeliveryResult result) {
    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.PermanentFailure.class,
            pf -> assertThat(pf.reason()).isEqualTo(PermanentFailureReason.UNRECOVERABLE));
  }

  /** 갱신이 일시 실패해도 토큰이 아직 살아 있으면 그대로 보낸다. */
  @Test
  void deliver_refreshFailedBeforeExpiry_sendsWithCurrentToken() {
    var binding = stubBinding(binding(ACCESS_TOKEN_ENC, Instant.now().plusSeconds(60), "ACTIVE"));
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.Failed(TransientFailureReason.TOKEN_REFRESH_FAILED));

    assertThat(channel.deliver(ctx())).isInstanceOf(DeliveryResult.Sent.class);

    verifySentWith(ACCESS_TOKEN);
  }

  /** 갱신이 일시 실패했고 토큰이 이미 지났으면 보내지 않고 재시도에 맡긴다. */
  @Test
  void deliver_refreshFailedAfterExpiry_returnsTransientFailureWithoutSending() {
    var binding = stubBinding(binding(ACCESS_TOKEN_ENC, Instant.now().minusSeconds(60), "ACTIVE"));
    when(oauthService.refreshIfNeeded(binding))
        .thenReturn(new RefreshResult.Failed(TransientFailureReason.TOKEN_REFRESH_FAILED));

    assertThat(channel.deliver(ctx()))
        .isInstanceOfSatisfying(
            DeliveryResult.TransientFailure.class,
            tf -> assertThat(tf.reason()).isEqualTo(TransientFailureReason.TOKEN_REFRESH_FAILED));

    verify(channelHttpClient, never()).send(anyString(), any(), any());
  }

  // ----------------------------------------------------------------
  // ChannelHttpException 5xx → TransientFailure
  // ----------------------------------------------------------------

  /** channelHttpClient.send 5xx → TransientFailure 반환 검증. */
  @Test
  void deliver_channelHttp5xx_returnsTransientFailure() {
    when(bindingRepo.findActive(USER_ID, ChannelType.KAKAO))
        .thenReturn(Optional.of(activeBinding()));
    when(encryptionService.decrypt(ACCESS_TOKEN_ENC)).thenReturn(ACCESS_TOKEN);
    when(textFormatter.render(any())).thenReturn("텍스트");
    when(oauthService.refreshIfNeeded(any())).thenReturn(new RefreshResult.StillValid());
    doThrow(new ChannelHttpException("upstream_error", 500))
        .when(channelHttpClient)
        .send(anyString(), any(), any());

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result).isInstanceOf(DeliveryResult.TransientFailure.class);
  }

  /**
   * 네트워크 오류 시 reason()에 원본 예외 클래스명이 아닌 안정적인 사유 코드 {@link
   * com.smartfirehub.notification.TransientFailureReason#NETWORK_ERROR}가 담겨야 한다 (#666).
   */
  @Test
  void deliver_networkError_returnsTransientFailureWithStableReasonCode() {
    when(bindingRepo.findActive(USER_ID, ChannelType.KAKAO))
        .thenReturn(Optional.of(activeBinding()));
    when(encryptionService.decrypt(ACCESS_TOKEN_ENC)).thenReturn(ACCESS_TOKEN);
    when(textFormatter.render(any())).thenReturn("텍스트");
    when(oauthService.refreshIfNeeded(any())).thenReturn(new RefreshResult.StillValid());
    doThrow(new RuntimeException("Connection refused: connect"))
        .when(channelHttpClient)
        .send(anyString(), any(), any());

    DeliveryResult result = channel.deliver(ctx());

    assertThat(result)
        .isInstanceOfSatisfying(
            DeliveryResult.TransientFailure.class,
            tf ->
                assertThat(tf.reason())
                    .isEqualTo(com.smartfirehub.notification.TransientFailureReason.NETWORK_ERROR)
                    .doesNotContain("Exception"));
  }
}
