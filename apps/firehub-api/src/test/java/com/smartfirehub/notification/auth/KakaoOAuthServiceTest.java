package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentCaptor.forClass;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.platformdb.PlatformLockWaitTimeoutException;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.notification.BoundChannel.RefreshResult;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.channels.kakao.KakaoApiClient;
import com.smartfirehub.notification.channels.kakao.KakaoInvalidGrantException;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.net.ConnectException;
import java.net.URI;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * KakaoOAuthService 단위 테스트.
 *
 * <p>KakaoApiClient·EncryptionService 모두 Mockito로 모킹하여 외부 호출 없이 비즈니스 로직만 검증한다. EncryptionService는
 * package-private 생성자 제약으로 @Mock을 사용하고, encrypt()가 "enc:{input}" 형태로 stub된다.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class KakaoOAuthServiceTest {

  @Mock private KakaoApiClient kakaoApiClient;
  @Mock private UserChannelBindingRepository bindingRepo;

  /** EncryptionService는 생성자가 package-private이므로 Mock으로 stub */
  @Mock private EncryptionService encryption;

  @Mock private PlatformLocks locks;
  @Mock private PlatformTransactionManager transactionManager;

  @InjectMocks private KakaoOAuthService kakaoOAuthService;

  private static final String TEST_CLIENT_ID = "test-client-id";
  private static final String TEST_CLIENT_SECRET = "test-secret";
  private static final String TEST_REDIRECT_URI =
      "https://app.example.com/api/v1/oauth/kakao/callback";

  @BeforeEach
  void setUp() {
    // encrypt()가 호출되면 "enc:{원문}" 형태로 반환 — 암호화 여부(원문과 다름) 검증 가능
    org.mockito.Mockito.when(encryption.encrypt(org.mockito.ArgumentMatchers.anyString()))
        .thenAnswer(inv -> "enc:" + inv.getArgument(0));

    // @Value 필드를 직접 주입 (Spring 컨텍스트 없이 단위 테스트)
    ReflectionTestUtils.setField(kakaoOAuthService, "clientId", TEST_CLIENT_ID);
    ReflectionTestUtils.setField(kakaoOAuthService, "clientSecret", TEST_CLIENT_SECRET);
    ReflectionTestUtils.setField(kakaoOAuthService, "redirectUri", TEST_REDIRECT_URI);

    // 잠금을 잡고 다시 읽은 행 — 기본은 그사이 바뀌지 않은 연결이다.
    when(bindingRepo.findActive(42L, ChannelType.KAKAO)).thenReturn(Optional.of(expiredBinding()));
  }

  // =========================================================================
  // completeAuthorization — 성공 케이스
  // =========================================================================

  /**
   * 정상: code → token 교환 성공 시 bindingRepo.upsert 호출, access_token·refresh_token이 암호화된 값으로 전달되어야 한다.
   */
  @Test
  void completeAuthorization_success_upsertBindingWithEncryptedTokens() {
    // given
    long userId = 42L;
    String code = "test-auth-code";
    String rawAccessToken = "raw-access-token-AAA";
    String rawRefreshToken = "raw-refresh-token-BBB";
    long expiresIn = 21599L;

    ObjectNode tokenResp = JsonMapper.builderWithJackson2Defaults().build().createObjectNode();
    tokenResp.put("access_token", rawAccessToken);
    tokenResp.put("refresh_token", rawRefreshToken);
    tokenResp.put("expires_in", expiresIn);

    when(kakaoApiClient.exchangeCode(
            eq(code), eq(TEST_CLIENT_ID), eq(TEST_CLIENT_SECRET), eq(TEST_REDIRECT_URI)))
        .thenReturn(tokenResp);

    // when
    Instant before = Instant.now();
    kakaoOAuthService.completeAuthorization(userId, code);

    // then: upsert 호출 확인
    ArgumentCaptor<UserChannelBinding> captor = forClass(UserChannelBinding.class);
    verify(bindingRepo).upsert(captor.capture());

    UserChannelBinding saved = captor.getValue();
    assertThat(saved.userId()).isEqualTo(userId);
    assertThat(saved.channelType()).isEqualTo(ChannelType.KAKAO);
    assertThat(saved.workspaceId()).isNull();
    assertThat(saved.status()).isEqualTo("ACTIVE");

    // 토큰이 암호화되어 있어야 한다 — 원문과 달라야 함
    assertThat(saved.accessTokenEnc()).isNotEqualTo(rawAccessToken);
    assertThat(saved.refreshTokenEnc()).isNotEqualTo(rawRefreshToken);
    // 암호화 형식: base64(iv):base64(ciphertext)
    assertThat(saved.accessTokenEnc()).contains(":");
    assertThat(saved.refreshTokenEnc()).contains(":");
  }

  /** 정상: expires_in이 tokenExpiresAt에 반영되어 미래 시각이어야 한다. */
  @Test
  void completeAuthorization_expiresInReflectedToFutureTokenExpiresAt() {
    // given
    long expiresIn = 21599L; // 약 6시간
    ObjectNode tokenResp = JsonMapper.builderWithJackson2Defaults().build().createObjectNode();
    tokenResp.put("access_token", "AAA");
    tokenResp.put("refresh_token", "BBB");
    tokenResp.put("expires_in", expiresIn);

    when(kakaoApiClient.exchangeCode(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(tokenResp);

    // when
    Instant before = Instant.now();
    kakaoOAuthService.completeAuthorization(1L, "code");

    // then
    ArgumentCaptor<UserChannelBinding> captor = forClass(UserChannelBinding.class);
    verify(bindingRepo).upsert(captor.capture());

    Instant tokenExpiresAt = captor.getValue().tokenExpiresAt();
    assertThat(tokenExpiresAt).isNotNull();
    // tokenExpiresAt는 현재 시각 + expiresIn 초 이후여야 함
    assertThat(tokenExpiresAt).isAfter(before.plusSeconds(expiresIn - 5));
    assertThat(tokenExpiresAt).isBefore(before.plusSeconds(expiresIn + 5));
  }

  // =========================================================================
  // completeAuthorization — 실패 케이스 (WD-2016)
  // =========================================================================

  /** 제공자의 HTTP 오류는 상태 코드를 사유로 남긴다. */
  @Test
  void completeAuthorization_httpError_throwsExchangeFailure() {
    when(kakaoApiClient.exchangeCode(anyString(), anyString(), anyString(), anyString()))
        .thenThrow(WebClientResponseException.create(401, "Unauthorized", null, null, null));

    assertExchangeFailure("http_401");
  }

  /** 제공자에 닿지 못하면 가장 안쪽 원인의 클래스 이름이 사유다. */
  @Test
  void completeAuthorization_connectionFailure_throwsExchangeFailure() {
    when(kakaoApiClient.exchangeCode(anyString(), anyString(), anyString(), anyString()))
        .thenThrow(
            new WebClientRequestException(
                new ConnectException("refused"),
                HttpMethod.POST,
                URI.create("https://kauth.kakao.com/oauth/token"),
                HttpHeaders.EMPTY));

    assertExchangeFailure("ConnectException");
  }

  /** 본문이 빈 200 응답 — 토큰이 없으므로 교환 실패다. */
  @Test
  void completeAuthorization_emptyBody_throwsExchangeFailure() {
    when(kakaoApiClient.exchangeCode(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(null);

    assertExchangeFailure("no_access_token");
  }

  /** access_token 이 없는 응답 — 빈 토큰을 「연결됨」으로 저장하지 않는다. */
  @Test
  void completeAuthorization_noAccessToken_throwsExchangeFailure() {
    when(kakaoApiClient.exchangeCode(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(tokenResponse(null, null, null));

    assertExchangeFailure("no_access_token");
  }

  /** 교환 뒤의 암호화 실패는 우리 쪽 결함이라 교환 실패로 감싸지 않는다 — 콜백이 500 으로 남긴다. */
  @Test
  void completeAuthorization_encryptFailure_isNotExchangeFailure() {
    when(kakaoApiClient.exchangeCode(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(tokenResponse("access", "refresh", 100L));
    var failure = new IllegalStateException("key missing");
    when(encryption.encrypt(anyString())).thenThrow(failure);

    assertThatThrownBy(() -> kakaoOAuthService.completeAuthorization(42L, "code"))
        .isSameAs(failure);
  }

  /** 교환 실패 예외의 사유를 확인하고, 연결이 저장되지 않았는지 본다. */
  private void assertExchangeFailure(String reason) {
    assertThatThrownBy(() -> kakaoOAuthService.completeAuthorization(42L, "code"))
        .isInstanceOfSatisfying(
            OAuthTokenExchangeException.class, e -> assertThat(e.getReason()).isEqualTo(reason));
    verify(bindingRepo, never()).upsert(any());
  }

  // =========================================================================
  // authorizeUrl — URL 구성 검증
  // =========================================================================

  /** authorizeUrl이 client_id, redirect_uri, scope=talk_message, state를 포함해야 한다. */
  @Test
  void authorizeUrl_containsRequiredParams() {
    String state = "test-state-value";

    String url = kakaoOAuthService.authorizeUrl(state);

    assertThat(url).startsWith("https://kauth.kakao.com/oauth/authorize");
    assertThat(url).contains("client_id=" + TEST_CLIENT_ID);
    assertThat(url).contains("redirect_uri=" + TEST_REDIRECT_URI);
    assertThat(url).contains("scope=talk_message");
    assertThat(url).contains("state=" + state);
    assertThat(url).contains("response_type=code");
  }

  // =========================================================================
  // isConfigured — 자격증명 설정 여부 검증
  // =========================================================================

  /** client_id가 설정된 경우 isConfigured()는 true를 반환해야 한다. */
  @Test
  void isConfigured_returnsTrue_whenClientIdIsSet() {
    // given: setUp()에서 clientId = TEST_CLIENT_ID 주입됨

    assertThat(kakaoOAuthService.isConfigured()).isTrue();
  }

  /** client_id가 빈 문자열인 경우 isConfigured()는 false를 반환해야 한다. */
  @Test
  void isConfigured_returnsFalse_whenClientIdIsBlank() {
    // given: @Value 기본값("")으로 주입되는 미설정 케이스
    ReflectionTestUtils.setField(kakaoOAuthService, "clientId", "");

    assertThat(kakaoOAuthService.isConfigured()).isFalse();
  }

  /** client_id가 null인 경우 isConfigured()는 false를 반환해야 한다. */
  @Test
  void isConfigured_returnsFalse_whenClientIdIsNull() {
    // given: 예외적으로 null이 주입된 경우 (방어 코드 검증)
    ReflectionTestUtils.setField(kakaoOAuthService, "clientId", null);

    assertThat(kakaoOAuthService.isConfigured()).isFalse();
  }

  // =========================================================================
  // refreshIfNeeded / refresh — 토큰 갱신 (WD-2024)
  // =========================================================================

  private static UserChannelBinding binding(String refreshEnc, Instant expiresAt) {
    Instant now = Instant.now();
    return new UserChannelBinding(
        7L,
        42L,
        ChannelType.KAKAO,
        null,
        null,
        null,
        "enc:old-access",
        refreshEnc,
        expiresAt,
        "ACTIVE",
        null,
        now,
        now);
  }

  private static UserChannelBinding expiredBinding() {
    return binding("enc:old-refresh", Instant.now().minusSeconds(60));
  }

  private static ObjectNode tokenResponse(String access, String refresh, Long expiresIn) {
    ObjectNode node = JsonMapper.builder().build().createObjectNode();
    if (access != null) node.put("access_token", access);
    if (refresh != null) node.put("refresh_token", refresh);
    if (expiresIn != null) node.put("expires_in", expiresIn);
    return node;
  }

  private void stubDecrypt() {
    when(encryption.decrypt(anyString()))
        .thenAnswer(inv -> ((String) inv.getArgument(0)).substring("enc:".length()));
  }

  private void stubRefresh(ObjectNode response) {
    stubDecrypt();
    when(kakaoApiClient.refresh("old-refresh", TEST_CLIENT_ID, TEST_CLIENT_SECRET))
        .thenReturn(response);
  }

  /** 만료 시각을 모르거나 5분보다 넉넉히 남았으면 갱신하지 않는다. */
  @Test
  void refreshIfNeeded_unknownOrFarExpiry_stillValid() {
    assertThat(kakaoOAuthService.refreshIfNeeded(binding("enc:r", null)))
        .isInstanceOf(RefreshResult.StillValid.class);
    assertThat(kakaoOAuthService.refreshIfNeeded(binding("enc:r", Instant.now().plusSeconds(330))))
        .isInstanceOf(RefreshResult.StillValid.class);
    verifyNoInteractions(kakaoApiClient, bindingRepo);
  }

  /** 만료 5분 전부터는 갱신한다. */
  @Test
  void refreshIfNeeded_withinFiveMinutes_refreshes() {
    stubRefresh(tokenResponse("new-access", null, 100L));
    when(bindingRepo.updateTokens(anyLong(), any(), any(), any(), any())).thenReturn(true);

    assertThat(
            kakaoOAuthService.refreshIfNeeded(
                binding("enc:old-refresh", Instant.now().plusSeconds(270))))
        .isInstanceOf(RefreshResult.Refreshed.class);
  }

  /** 성공 — 새 access·refresh token 을 암호화해 읽은 값 조건부로 저장한다. */
  @Test
  void refresh_success_savesNewTokens() {
    stubRefresh(tokenResponse("new-access", "new-refresh", 100L));
    when(bindingRepo.updateTokens(anyLong(), any(), any(), any(), any())).thenReturn(true);
    Instant before = Instant.now();

    var result = kakaoOAuthService.refresh(expiredBinding());

    var expiresAt = forClass(Instant.class);
    verify(bindingRepo)
        .updateTokens(
            eq(7L),
            eq("enc:old-access"),
            eq("enc:new-access"),
            eq("enc:new-refresh"),
            expiresAt.capture());
    assertThat(expiresAt.getValue())
        .isBetween(before.plusSeconds(100), Instant.now().plusSeconds(100));
    assertThat(result)
        .isInstanceOfSatisfying(
            RefreshResult.Refreshed.class,
            r -> {
              assertThat(r.binding().accessTokenEnc()).isEqualTo("enc:new-access");
              assertThat(r.binding().refreshTokenEnc()).isEqualTo("enc:new-refresh");
              assertThat(r.binding().tokenExpiresAt()).isEqualTo(expiresAt.getValue());
            });
  }

  /** 응답에 refresh_token·expires_in 이 없으면 옛 refresh token 을 지키고 만료 시각은 비운다. */
  @Test
  void refresh_withoutRefreshTokenInResponse_keepsOldOne() {
    stubRefresh(tokenResponse("new-access", null, null));
    when(bindingRepo.updateTokens(anyLong(), any(), any(), any(), any())).thenReturn(true);

    kakaoOAuthService.refresh(expiredBinding());

    verify(bindingRepo)
        .updateTokens(7L, "enc:old-access", "enc:new-access", "enc:old-refresh", null);
  }

  /** 응답의 refresh_token 이 빈 문자열이면 옛 값을 지키고, expires_in 이 0 이면 만료 시각을 비운다. */
  @Test
  void refresh_blankRefreshTokenAndZeroExpiresIn_keepsOldTokenAndUnknownExpiry() {
    stubRefresh(tokenResponse("new-access", "", 0L));
    when(bindingRepo.updateTokens(anyLong(), any(), any(), any(), any())).thenReturn(true);

    kakaoOAuthService.refresh(expiredBinding());

    verify(bindingRepo)
        .updateTokens(7L, "enc:old-access", "enc:new-access", "enc:old-refresh", null);
  }

  /** invalid_grant 뒤 만료 표시가 DB 오류로 실패해도 예외를 던지지 않고 일시 실패다. */
  @Test
  void refresh_invalidGrantAndMarkExpiredThrows_failed() {
    stubDecrypt();
    when(kakaoApiClient.refresh(anyString(), anyString(), anyString()))
        .thenThrow(new KakaoInvalidGrantException());
    when(bindingRepo.markExpired(7L, "enc:old-access")).thenThrow(new RuntimeException("db"));

    assertThat(kakaoOAuthService.refresh(expiredBinding()))
        .isInstanceOf(RefreshResult.Failed.class);
  }

  /** invalid_grant 면 만료로 표시하고 다시 연결이 필요하다고 알린다. */
  @Test
  void refresh_invalidGrant_marksExpired() {
    stubDecrypt();
    when(kakaoApiClient.refresh(anyString(), anyString(), anyString()))
        .thenThrow(new KakaoInvalidGrantException());
    when(bindingRepo.markExpired(7L, "enc:old-access")).thenReturn(true);

    assertThat(kakaoOAuthService.refresh(expiredBinding()))
        .isInstanceOf(RefreshResult.NeedsReauth.class);
    verify(bindingRepo).markExpired(7L, "enc:old-access");
  }

  /** refresh token 이 없으면(저장 안 됨·빈 값) 카카오를 부르지 않고 만료로 표시한다. */
  @Test
  void refresh_noRefreshToken_marksExpired() {
    stubDecrypt();
    when(bindingRepo.markExpired(7L, "enc:old-access")).thenReturn(true);

    for (String refreshEnc : new String[] {null, "", "enc:"}) {
      assertThat(kakaoOAuthService.refresh(binding(refreshEnc, Instant.now())))
          .isInstanceOf(RefreshResult.NeedsReauth.class);
    }
    verify(bindingRepo, times(3)).markExpired(7L, "enc:old-access");
    verifyNoInteractions(kakaoApiClient);
  }

  /** 일시 장애·복호화 실패·access_token 없는 응답은 상태를 바꾸지 않는다. */
  @Test
  void refresh_transientProblems_doNotTouchBinding() {
    stubDecrypt();
    when(kakaoApiClient.refresh(anyString(), anyString(), anyString()))
        .thenThrow(WebClientResponseException.create(503, "Service Unavailable", null, null, null))
        .thenThrow(WebClientResponseException.create(429, "Too Many Requests", null, null, null))
        .thenThrow(WebClientResponseException.create(401, "Unauthorized", null, null, null))
        .thenReturn(tokenResponse(null, null, 100L));
    when(encryption.decrypt("broken")).thenThrow(new IllegalStateException("decrypt"));

    // 사유 코드가 안내 문장을 가른다 — 앱 설정 오류(invalid_client)와 복호화 실패는 일시 장애와 다른 말로 알린다.
    assertFailed(expiredBinding(), TransientFailureReason.TOKEN_REFRESH_FAILED);
    assertFailed(expiredBinding(), TransientFailureReason.TOKEN_REFRESH_FAILED);
    assertFailed(expiredBinding(), TransientFailureReason.TOKEN_REFRESH_REJECTED);
    assertFailed(expiredBinding(), TransientFailureReason.TOKEN_REFRESH_FAILED);
    assertFailed(binding("broken", Instant.now()), TransientFailureReason.TOKEN_UNREADABLE);
    verify(bindingRepo, never()).updateTokens(anyLong(), any(), any(), any(), any());
    verify(bindingRepo, never()).markExpired(anyLong(), any());
  }

  private void assertFailed(UserChannelBinding binding, String reason) {
    assertThat(kakaoOAuthService.refresh(binding)).isEqualTo(new RefreshResult.Failed(reason));
  }

  /** 앞선 갱신을 기다리다 시간을 넘기면 카카오를 부르지 않고 일시 실패다. */
  @Test
  void refresh_lockWaitTimeout_failsWithoutCallingKakao() {
    doThrow(new PlatformLockWaitTimeoutException("busy", null)).when(locks).xactLock(any(), any());

    assertFailed(expiredBinding(), TransientFailureReason.TOKEN_REFRESH_FAILED);
    verifyNoInteractions(kakaoApiClient);
  }

  /** 잠금을 기다리는 사이 다른 발송이 갱신을 마쳤으면 이미 쓴 refresh token 을 보내지 않고 새 토큰을 쓴다. */
  @Test
  void refresh_alreadyRefreshedByOther_usesCurrentWithoutCallingKakao() {
    UserChannelBinding refreshed =
        new UserChannelBinding(
            7L,
            42L,
            ChannelType.KAKAO,
            null,
            null,
            null,
            "enc:newer-access",
            "enc:newer-refresh",
            Instant.now().plusSeconds(3600),
            "ACTIVE",
            null,
            Instant.now(),
            Instant.now());
    when(bindingRepo.findActive(42L, ChannelType.KAKAO)).thenReturn(Optional.of(refreshed));

    assertThat(kakaoOAuthService.refresh(expiredBinding()))
        .isEqualTo(new RefreshResult.Refreshed(refreshed));
    verifyNoInteractions(kakaoApiClient);
  }

  /** 갱신하는 사이 다시 연결한 경우 — 덮지 않고 새 연결을 돌려준다. */
  @Test
  void refresh_supersededByReconnect_returnsCurrentBinding() {
    stubRefresh(tokenResponse("new-access", null, 100L));
    UserChannelBinding reconnected = binding("enc:other", Instant.now().plusSeconds(3600));
    when(bindingRepo.updateTokens(anyLong(), any(), any(), any(), any())).thenReturn(false);
    when(bindingRepo.findActive(42L, ChannelType.KAKAO))
        .thenReturn(Optional.of(expiredBinding()), Optional.of(reconnected));

    assertThat(kakaoOAuthService.refresh(expiredBinding()))
        .isEqualTo(new RefreshResult.Refreshed(reconnected));
  }

  /** 갱신하는 사이 연결을 해제한 경우 — ACTIVE 연결이 없으니 다시 연결 필요다. */
  @Test
  void refresh_supersededByDisconnect_needsReauth() {
    stubDecrypt();
    when(kakaoApiClient.refresh(anyString(), anyString(), anyString()))
        .thenThrow(new KakaoInvalidGrantException());
    when(bindingRepo.markExpired(anyLong(), any())).thenReturn(false);
    when(bindingRepo.findActive(42L, ChannelType.KAKAO))
        .thenReturn(Optional.of(expiredBinding()), Optional.empty());

    assertThat(kakaoOAuthService.refresh(expiredBinding()))
        .isInstanceOf(RefreshResult.NeedsReauth.class);
  }
}
