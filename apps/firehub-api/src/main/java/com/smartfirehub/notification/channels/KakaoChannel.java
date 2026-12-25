package com.smartfirehub.notification.channels;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.notification.AuthStrategy;
import com.smartfirehub.notification.BoundChannel;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryContext;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.PermanentFailureReason;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.auth.KakaoOAuthService;
import com.smartfirehub.notification.channels.kakao.KakaoTextFormatter;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * 카카오 채널 구현 — BoundChannel SPI.
 *
 * <p>firehub-channel 서비스에 메시지 발송을 위임한다 (ChannelHttpClient 경유). firehub-channel이 카카오 "나에게 보내기" API를
 * 직접 호출하며 인증 오류(401)를 반환한다.
 *
 * <p>access token 은 발송 직전(만료 임박)이나 401 수신 뒤에 {@link KakaoOAuthService} 로 갱신한다. 갱신할 수 없을 때만 binding
 * 이 TOKEN_EXPIRED 가 된다.
 */
@Component
public class KakaoChannel implements BoundChannel {

  private static final Logger log = LoggerFactory.getLogger(KakaoChannel.class);

  /** 저장된 토큰(access·refresh)을 복호화할 수 없을 때의 안내 — 다시 연결해야만 풀린다. */
  public static final String UNREADABLE_TOKEN_MESSAGE =
      "저장된 카카오 연결 정보를 읽을 수 없습니다. 「연결 해제」 후 다시 연결해주세요.";

  private final ChannelHttpClient channelHttpClient;
  private final KakaoTextFormatter textFormatter;
  private final UserChannelBindingRepository bindingRepo;
  private final EncryptionService encryptionService;

  private final KakaoOAuthService oauthService;

  public KakaoChannel(
      ChannelHttpClient channelHttpClient,
      KakaoTextFormatter textFormatter,
      UserChannelBindingRepository bindingRepo,
      EncryptionService encryptionService,
      KakaoOAuthService oauthService) {
    this.channelHttpClient = channelHttpClient;
    this.textFormatter = textFormatter;
    this.bindingRepo = bindingRepo;
    this.encryptionService = encryptionService;
    this.oauthService = oauthService;
  }

  @Override
  public ChannelType type() {
    return ChannelType.KAKAO;
  }

  @Override
  public AuthStrategy authStrategy() {
    return AuthStrategy.OAUTH;
  }

  @Override
  public boolean requiresBinding() {
    return true;
  }

  /**
   * 카카오톡 나에게 보내기로 메시지 발송.
   *
   * <p>처리 순서: 1. 활성 binding 조회 → 없으면 BINDING_REQUIRED 2. binding status != ACTIVE → TOKEN_EXPIRED
   * 3. access_token 복호화 4. 만료가 가까우면 갱신 5. channelHttpClient.send("KAKAO", ...) 위임 6. 401 이면 아직 갱신을
   * 시도하지 않은 경우에만 한 번 갱신하고 한 번 다시 발송(WD-2024). 다시 연결해야 하면 PermanentFailure(TOKEN_EXPIRED), 그 밖의
   * 발송·갱신 실패는 TransientFailure.
   */
  @Override
  public DeliveryResult deliver(DeliveryContext ctx) {
    long userId = ctx.recipientUserId();

    // 1. 활성 binding 조회
    var bindingOpt = bindingRepo.findActive(userId, ChannelType.KAKAO);
    if (bindingOpt.isEmpty()) {
      log.info("KakaoChannel: binding 없음 (userId={}, outboxId={})", userId, ctx.outboxId());
      return new DeliveryResult.PermanentFailure(
          PermanentFailureReason.BINDING_REQUIRED, "카카오 연동 없음");
    }

    UserChannelBinding binding = bindingOpt.get();

    // 2. binding 상태 확인 — ACTIVE가 아니면 토큰 만료로 처리
    if (!"ACTIVE".equals(binding.status())) {
      log.info("KakaoChannel: 토큰 만료 (userId={}, status={})", userId, binding.status());
      return new DeliveryResult.PermanentFailure(
          PermanentFailureReason.TOKEN_EXPIRED, binding.status());
    }

    // 3. access_token 복호화
    String accessToken = decryptAccessToken(binding);
    if (accessToken == null) {
      return undecryptable();
    }

    // 4. 만료가 가까우면 발송 전에 갱신. 갱신은 한 발송에 한 번만 — 결과를 남겨 401 뒤에 다시 부르지 않는다.
    boolean refreshed = false;
    RefreshResult.Failed failedRefresh = null;
    switch (refreshIfNeeded(binding)) {
      case RefreshResult.Refreshed r -> {
        binding = r.binding();
        accessToken = decryptAccessToken(binding);
        if (accessToken == null) {
          return undecryptable();
        }
        refreshed = true;
      }
      case RefreshResult.NeedsReauth ignored -> {
        return needsReauth();
      }
      case RefreshResult.Failed f -> {
        // 토큰이 아직 살아 있으면 그대로 보내고, 지났으면 보내도 401 이므로 재시도에 맡긴다.
        Instant expiresAt = binding.tokenExpiresAt();
        if (expiresAt != null && !expiresAt.isAfter(Instant.now())) {
          return refreshFailed(f);
        }
        failedRefresh = f;
      }
      case RefreshResult.StillValid ignored -> {}
    }

    String text = textFormatter.render(ctx.payload());

    // 5. firehub-channel 서비스에 발송 위임 — 빈 결과는 401
    Optional<DeliveryResult> sent = trySend(ctx, accessToken, text);
    if (sent.isPresent()) {
      return sent.get();
    }

    // 6. 401 — 방금 갱신한 토큰이면 내부 토큰 불일치 401 과 구별되지 않으므로 만료로 표시하지 않는다.
    if (refreshed) {
      return unauthorized();
    }
    // 발송 전 갱신이 이미 실패했다면 다시 시도하지 않고 재시도에 맡긴다(인증 서버가 멈췄을 때 두 번 기다리지 않는다).
    if (failedRefresh != null) {
      return refreshFailed(failedRefresh);
    }
    return switch (oauthService.refresh(binding)) {
      case RefreshResult.Refreshed r -> {
        String newToken = decryptAccessToken(r.binding());
        yield newToken == null
            ? undecryptable()
            : trySend(ctx, newToken, text).orElseGet(this::unauthorized);
      }
      case RefreshResult.NeedsReauth ignored -> needsReauth();
      case RefreshResult.Failed f -> refreshFailed(f);
      case RefreshResult.StillValid ignored -> unauthorized();
    };
  }

  /** 한 번 발송한다. 401 만 빈 값으로 돌려 호출자가 갱신 여부를 정하게 한다. */
  private Optional<DeliveryResult> trySend(DeliveryContext ctx, String accessToken, String text) {
    long userId = ctx.recipientUserId();
    Map<String, Object> recipient = Map.of("kakaoAccessToken", accessToken);
    Map<String, Object> message = Map.of("text", text);

    try {
      channelHttpClient.send("KAKAO", recipient, message);
      log.info("KakaoChannel: 발송 성공 (userId={}, outboxId={})", userId, ctx.outboxId());
      return Optional.of(new DeliveryResult.Sent("kakao-" + ctx.outboxId()));
    } catch (ChannelHttpException e) {
      if (e.isAuthError()) {
        log.warn("KakaoChannel: 인증 오류 401 (userId={}, outboxId={})", userId, ctx.outboxId());
        return Optional.empty();
      }
      log.warn(
          "KakaoChannel: 발송 오류 {} (userId={}, outboxId={})",
          e.getStatusCode(),
          userId,
          ctx.outboxId());
      return Optional.of(
          new DeliveryResult.TransientFailure(
              TransientFailureReason.CHANNEL_HTTP_PREFIX + e.getStatusCode(), e));
    } catch (Exception e) {
      // 원본 예외(클래스명 등)는 서버 로그에만 남기고, 사용자에게는 노출하지 않는다.
      log.warn("KakaoChannel: 네트워크 오류 (userId={}, outboxId={})", userId, ctx.outboxId(), e);
      return Optional.of(
          new DeliveryResult.TransientFailure(TransientFailureReason.NETWORK_ERROR, e));
    }
  }

  /** access token 원문. 복호화에 실패하면 null. */
  private String decryptAccessToken(UserChannelBinding binding) {
    try {
      return encryptionService.decrypt(binding.accessTokenEnc());
    } catch (Exception e) {
      log.warn("KakaoChannel: access_token 복호화 실패 (userId={})", binding.userId(), e);
      return null;
    }
  }

  /** access token 을 복호화할 수 없는 실패 — 다시 보내도 풀리지 않으므로 영구 실패로 끝낸다. details 는 테스트 발송 토스트에 그대로 보인다. */
  private DeliveryResult undecryptable() {
    return new DeliveryResult.PermanentFailure(
        PermanentFailureReason.UNRECOVERABLE, UNREADABLE_TOKEN_MESSAGE);
  }

  /** 다시 연결해야 하는 실패 — details 는 테스트 발송 토스트에 그대로 보인다. */
  private DeliveryResult needsReauth() {
    return new DeliveryResult.PermanentFailure(
        PermanentFailureReason.TOKEN_EXPIRED, "카카오 연결이 만료되었습니다. 「재연결」을 눌러 다시 연결해 주세요.");
  }

  /** 갱신의 일시 실패 — 나중에 재시도한다. 채널 서버 장애로 안내하지 않게 갱신 쪽 사유 코드를 그대로 싣는다. */
  private DeliveryResult refreshFailed(RefreshResult.Failed failed) {
    return new DeliveryResult.TransientFailure(
        failed.reason(), new IllegalStateException("카카오 토큰 갱신 실패: " + failed.reason()));
  }

  /** 갱신 직후에도 401 — 만료로 단정하지 않고 재시도에 맡긴다. */
  private DeliveryResult unauthorized() {
    return new DeliveryResult.TransientFailure(
        TransientFailureReason.CHANNEL_HTTP_PREFIX + 401,
        new ChannelHttpException("auth_error", 401));
  }

  /** 만료가 가까운 토큰의 갱신은 {@link KakaoOAuthService} 가 맡는다. */
  @Override
  public RefreshResult refreshIfNeeded(UserChannelBinding binding) {
    return oauthService.refreshIfNeeded(binding);
  }
}
