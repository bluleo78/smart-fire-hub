package com.smartfirehub.notification.auth;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.notification.BoundChannel.RefreshResult;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.channels.kakao.KakaoApiClient;
import com.smartfirehub.notification.channels.kakao.KakaoInvalidGrantException;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.JsonNode;

/**
 * Kakao OAuth 인증 흐름 서비스.
 *
 * <p>사용자가 카카오 로그인을 완료하면 authorization_code를 받아 access/refresh 토큰으로 교환하고 user_channel_binding 테이블에
 * upsert한다. 토큰은 AES-256-GCM으로 암호화하여 저장한다. 만료가 가까운 access token 은 저장한 refresh token 으로
 * 갱신한다(WD-2024).
 *
 * <p>설정값은 환경변수로 주입받는다 (application.yml notification.kakao.* 블록).
 */
@Service
public class KakaoOAuthService {

  private static final Logger log = LoggerFactory.getLogger(KakaoOAuthService.class);

  /** 만료까지 이만큼 남으면 미리 갱신한다 — 발송 도중 만료되는 것을 피한다. */
  private static final Duration REFRESH_MARGIN = Duration.ofMinutes(5);

  /** 같은 연결의 앞선 갱신을 기다리는 한도 — 앞 갱신은 카카오 응답 한도 안에 끝나므로 그보다 조금 길면 된다. */
  private static final Duration REFRESH_LOCK_WAIT = KakaoApiClient.REFRESH_TIMEOUT.plusSeconds(1);

  private final KakaoApiClient kakaoApiClient;
  private final UserChannelBindingRepository bindingRepo;
  private final EncryptionService encryption;
  private final PlatformLocks locks;
  private final TransactionTemplate transaction;

  /** 카카오 앱 REST API 키 */
  @Value("${notification.kakao.client_id:}")
  private String clientId;

  /** 카카오 앱 Client Secret */
  @Value("${notification.kakao.client_secret:}")
  private String clientSecret;

  /** 카카오 개발자 콘솔에 등록된 redirect_uri */
  @Value("${notification.kakao.redirect_uri:}")
  private String redirectUri;

  public KakaoOAuthService(
      KakaoApiClient kakaoApiClient,
      UserChannelBindingRepository bindingRepo,
      EncryptionService encryption,
      PlatformLocks locks,
      PlatformTransactionManager transactionManager) {
    this.kakaoApiClient = kakaoApiClient;
    this.bindingRepo = bindingRepo;
    this.encryption = encryption;
    this.locks = locks;
    this.transaction = new TransactionTemplate(transactionManager);
  }

  /**
   * Kakao OAuth 자격증명(client_id) 설정 여부 확인.
   *
   * <p>application.yml의 notification.kakao.client_id가 비어있으면 false를 반환한다. 미설정 상태에서 OAuth 흐름을 시작하면
   * client_id가 빈 URL이 생성되어 반드시 실패하므로, 컨트롤러에서 사전에 차단한다.
   *
   * @return client_id가 설정된 경우 true
   */
  public boolean isConfigured() {
    return clientId != null && !clientId.isBlank();
  }

  /**
   * 카카오 OAuth 인증 URL 생성.
   *
   * <p>프론트엔드가 새 창으로 열어 사용자 카카오 로그인을 유도한다. scope=talk_message 권한을 요청한다 (나에게 보내기에 필요).
   *
   * @param state CSRF 방어용 state (OAuthStateService.issue()로 발급)
   * @return 카카오 로그인 페이지 URL
   */
  public String authorizeUrl(String state) {
    return "https://kauth.kakao.com/oauth/authorize?response_type=code"
        + "&client_id="
        + clientId
        + "&redirect_uri="
        + redirectUri
        + "&scope=talk_message"
        + "&state="
        + state;
  }

  /**
   * OAuth 콜백의 code를 토큰으로 교환하고 binding을 저장.
   *
   * <p>access_token, refresh_token 모두 AES-256-GCM으로 암호화하여 DB에 저장한다. 이미 연동된 경우 ON CONFLICT upsert로
   * 토큰을 갱신한다.
   *
   * @param userId 인증을 완료한 사용자 ID
   * @param code 카카오 OAuth 콜백의 authorization_code
   * @throws OAuthTokenExchangeException 호출 실패·access_token 없음(WD-2016)
   */
  public void completeAuthorization(long userId, String code) {
    // 교환 호출만 감싼다 — 뒤의 암호화·저장 실패는 우리 쪽 결함이라 500 으로 남아야 한다.
    JsonNode resp;
    try {
      resp = kakaoApiClient.exchangeCode(code, clientId, clientSecret, redirectUri);
    } catch (RuntimeException e) {
      throw OAuthTokenExchangeException.fromCallFailure(e);
    }

    // 본문이 없거나 토큰이 없으면 저장하지 않는다 — 빈 토큰이 「연결됨」으로 보이면 안 된다.
    String accessToken = resp == null ? "" : resp.path("access_token").asString("");
    if (accessToken.isBlank()) {
      throw new OAuthTokenExchangeException("no_access_token");
    }
    String refreshToken = resp.path("refresh_token").asString("");
    long expiresInSeconds = resp.path("expires_in").asLong(0L);

    Instant now = Instant.now();
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            userId,
            ChannelType.KAKAO,
            null, // workspace_id: 카카오는 워크스페이스 개념 없음
            null, // external_user_id: 필요 시 /v2/user/me로 조회 가능
            null, // display_address: 동일
            encryption.encrypt(accessToken),
            encryption.encrypt(refreshToken),
            now.plusSeconds(expiresInSeconds),
            "ACTIVE",
            null, // last_verified_at
            now,
            now));
  }

  /**
   * 만료 5분 전부터만 갱신한다. 만료 시각을 모르면 그대로 쓰고, 실제로 만료됐다면 발송의 401 이 {@link #refresh} 를 부른다.
   *
   * @param binding ACTIVE 인 카카오 연결
   */
  public RefreshResult refreshIfNeeded(UserChannelBinding binding) {
    Instant expiresAt = binding.tokenExpiresAt();
    if (expiresAt == null || expiresAt.isAfter(Instant.now().plus(REFRESH_MARGIN))) {
      return new RefreshResult.StillValid();
    }
    return refresh(binding);
  }

  /**
   * refresh token 으로 무조건 갱신하고 결과를 저장한다.
   *
   * <p>만료로 표시하는 것은 refresh token 이 없거나 카카오가 invalid_grant 로 거절한 때뿐이다. 그 밖의 실패(인증 서버 장애·시간 초과·앱 설정
   * 오류·복호화 실패)는 다시 연결해도 풀리지 않거나 곧 풀릴 수 있어 상태를 바꾸지 않는다. 로그에는 토큰·응답 본문을 남기지 않는다.
   *
   * <p>같은 연결의 갱신은 서버가 여러 대여도 한 번에 하나만 한다. 카카오가 refresh token 을 바꿔 주면 겹친 쪽은 이미 쓴 토큰으로 invalid_grant
   * 를 받아, 멀쩡한 연결인데도 알림이 영구 실패하기 때문이다. 잠금은 트랜잭션 범위라 카카오 응답을 기다리는 동안(최대 {@link
   * KakaoApiClient#REFRESH_TIMEOUT}) DB 연결 하나를 쥔다.
   *
   * @param binding 갱신을 시작하는 시점에 읽은 연결 — 저장은 이 값이 그대로일 때만 한다
   */
  public RefreshResult refresh(UserChannelBinding binding) {
    // 만료 표시의 DB 오류까지 모두 여기서 Failed 로 바꾼다 — 호출자에게 예외를 던지지 않는다.
    try {
      return transaction.execute(status -> refreshExclusively(binding));
    } catch (Exception e) {
      String reason = failureReason(e);
      String status =
          e instanceof WebClientResponseException response
              ? String.valueOf(response.getStatusCode().value())
              : "-";
      log.warn(
          "카카오 토큰 갱신 실패 (userId={}, reason={}, error={}, status={})",
          binding.userId(),
          reason,
          // 시간 초과는 Reactor 예외에 싸여 오므로 원인 쪽 이름을 남긴다.
          NestedExceptionUtils.getMostSpecificCause(e).getClass().getSimpleName(),
          status);
      return new RefreshResult.Failed(reason);
    }
  }

  /** 예외를 안내 문장이 갈리는 사유 코드로 나눈다. 429 를 뺀 4xx 는 앱 설정 오류로 본다(invalid_grant 는 여기 오지 않는다). */
  private static String failureReason(Exception e) {
    if (e instanceof WebClientResponseException response
        && response.getStatusCode().is4xxClientError()
        && response.getStatusCode().value() != 429) {
      return TransientFailureReason.TOKEN_REFRESH_REJECTED;
    }
    return TransientFailureReason.TOKEN_REFRESH_FAILED;
  }

  /** 잠금을 잡고 행을 다시 읽는다 — 기다리는 사이 다른 쪽이 갱신·재연결·해제했으면 카카오를 부르지 않고 그 결과를 따른다. */
  private RefreshResult refreshExclusively(UserChannelBinding binding) {
    locks.xactLock("kakao-token-refresh:" + binding.id(), REFRESH_LOCK_WAIT);
    var now = bindingRepo.findActive(binding.userId(), ChannelType.KAKAO);
    boolean unchanged =
        now.isPresent() && Objects.equals(now.get().accessTokenEnc(), binding.accessTokenEnc());
    return unchanged ? requestRefresh(binding) : follow(now, "superseded");
  }

  /** 갱신 요청과 저장. refresh token 이 없거나 거절되면 만료로 표시한다. */
  private RefreshResult requestRefresh(UserChannelBinding binding) {
    String refreshToken;
    try {
      refreshToken = decryptRefreshToken(binding);
    } catch (RuntimeException e) {
      log.warn("카카오 refresh token 복호화 실패 (userId={})", binding.userId(), e);
      return new RefreshResult.Failed(TransientFailureReason.TOKEN_UNREADABLE);
    }
    if (refreshToken.isBlank()) {
      return expire(binding, "no_refresh_token");
    }
    JsonNode resp;
    try {
      resp = kakaoApiClient.refresh(refreshToken, clientId, clientSecret);
    } catch (KakaoInvalidGrantException e) {
      return expire(binding, "invalid_grant");
    }
    return save(binding, resp);
  }

  /** 저장된 refresh token 원문. 저장한 적이 없으면 빈 문자열. */
  private String decryptRefreshToken(UserChannelBinding binding) {
    String encrypted = binding.refreshTokenEnc();
    return encrypted == null || encrypted.isBlank() ? "" : encryption.decrypt(encrypted);
  }

  /** 갱신 응답을 조건부로 저장하고 ACTIVE 로 둔다. 그사이 다시 연결했거나 해제했으면 덮지 않고 지금 연결을 따른다. */
  private RefreshResult save(UserChannelBinding binding, JsonNode resp) {
    String accessToken = resp == null ? "" : resp.path("access_token").asString("");
    if (accessToken.isBlank()) {
      log.warn("카카오 토큰 갱신 응답에 access_token 없음 (userId={})", binding.userId());
      return new RefreshResult.Failed(TransientFailureReason.TOKEN_REFRESH_FAILED);
    }
    // 카카오는 refresh token 의 남은 기간이 짧을 때만 새 값을 준다 — 없으면 옛 값을 지킨다.
    String refreshToken = resp.path("refresh_token").asString("");
    String refreshTokenEnc =
        refreshToken.isBlank() ? binding.refreshTokenEnc() : encryption.encrypt(refreshToken);
    long expiresInSeconds = resp.path("expires_in").asLong(0L);
    Instant now = Instant.now();
    Instant expiresAt = expiresInSeconds > 0 ? now.plusSeconds(expiresInSeconds) : null;
    String accessTokenEnc = encryption.encrypt(accessToken);

    if (!bindingRepo.updateTokens(
        binding.id(), binding.accessTokenEnc(), accessTokenEnc, refreshTokenEnc, expiresAt)) {
      return current(binding.userId(), "superseded");
    }
    return new RefreshResult.Refreshed(
        new UserChannelBinding(
            binding.id(),
            binding.userId(),
            binding.channelType(),
            binding.workspaceId(),
            binding.externalUserId(),
            binding.displayAddress(),
            accessTokenEnc,
            refreshTokenEnc,
            expiresAt,
            "ACTIVE",
            binding.lastVerifiedAt(),
            binding.createdAt(),
            now));
  }

  /** 연결을 TOKEN_EXPIRED 로 표시한다(조건부). 그사이 연결이 바뀌었으면 지금 연결을 따른다. */
  private RefreshResult expire(UserChannelBinding binding, String reason) {
    if (bindingRepo.markExpired(binding.id(), binding.accessTokenEnc())) {
      log.info("카카오 연결 만료 표시 (userId={}, reason={})", binding.userId(), reason);
      return new RefreshResult.NeedsReauth(reason);
    }
    return current(binding.userId(), reason);
  }

  /** 다른 쪽이 먼저 바꾼 뒤의 연결 — ACTIVE 가 있으면 그것을 쓰고, 없으면(해제 등) 다시 연결해야 한다. */
  private RefreshResult current(long userId, String reason) {
    return follow(bindingRepo.findActive(userId, ChannelType.KAKAO), reason);
  }

  /** 읽은 연결을 그대로 결과로 바꾼다. */
  private static RefreshResult follow(Optional<UserChannelBinding> active, String reason) {
    return active
        .<RefreshResult>map(RefreshResult.Refreshed::new)
        .orElseGet(() -> new RefreshResult.NeedsReauth(reason));
  }
}
