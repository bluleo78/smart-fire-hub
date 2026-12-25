package com.smartfirehub.notification.auth;

import com.smartfirehub.global.security.PermissionInterceptor;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.repository.OAuthStateRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Optional;
import org.springframework.stereotype.Service;

/**
 * OAuth CSRF state 발급·소비 서비스.
 *
 * <p>OAuth 인증 시작 시 CSPRNG 32바이트 hex state를 발급하여 CSRF 공격을 방어한다. state는 단일 사용(single-use)이며 10분 TTL을
 * 가진다.
 *
 * <p>채널 연결은 GET 두 번(인증 URL 발급·콜백)으로 끝나 {@link PermissionInterceptor} 의 비활성 계정 쓰기 차단을 지나간다. 그래서 두
 * 흐름이 함께 쓰는 여기서 계정 활성 여부를 본다(WD-2000 리뷰 후속).
 */
@Service
public class OAuthStateService {

  private static final Duration TTL = Duration.ofMinutes(10);
  private static final SecureRandom RNG = new SecureRandom();
  private final OAuthStateRepository repo;
  private final UserRepository userRepository;

  public OAuthStateService(OAuthStateRepository repo, UserRepository userRepository) {
    this.repo = repo;
    this.userRepository = userRepository;
  }

  /**
   * 32바이트 CSPRNG hex state 생성 후 DB에 저장. 비활성 계정이면 발급하지 않고 {@code ACCOUNT_DEACTIVATED} 403.
   *
   * @param userId 인증을 시작한 사용자 ID
   * @param channelType 연동할 채널 종류
   * @return redirect_uri에 포함할 state 문자열
   */
  public String issue(long userId, ChannelType channelType) {
    if (isAccountDeactivated(userId)) {
      throw PermissionInterceptor.accountDeactivated();
    }
    byte[] bytes = new byte[32];
    RNG.nextBytes(bytes);
    String state = HexFormat.of().formatHex(bytes);
    repo.create(state, userId, channelType, Instant.now().plus(TTL));
    return state;
  }

  /**
   * OAuth 콜백에서 state를 소비하며 유효성 검증.
   *
   * <p>미소비·미만료 상태인 경우에만 Optional에 값이 존재한다. 소비 후 재사용 불가(single-use).
   *
   * @param state 콜백으로 전달받은 state 파라미터
   * @return 유효하면 userId·channelType, 무효/만료면 empty
   */
  public Optional<OAuthStateRepository.ConsumedState> consume(String state) {
    return repo.consume(state);
  }

  /**
   * state 를 발급받은 계정이 지금 비활성인지. state 는 10분 동안 유효해 발급 뒤 비활성화된 계정의 콜백이 올 수 있으므로, 콜백은 연결을 저장하기 전에 이것을
   * 본다.
   */
  public boolean isAccountDeactivated(long userId) {
    return userRepository.isDeactivated(userId);
  }
}
