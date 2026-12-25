package com.smartfirehub.notification.auth;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.global.security.PermissionChecker;
import com.smartfirehub.global.security.PermissionInterceptor;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.repository.OAuthStateRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * OAuth CSRF state 발급·소비 서비스.
 *
 * <p>OAuth 인증 시작 시 CSPRNG 32바이트 hex state를 발급하여 CSRF 공격을 방어한다. state는 단일 사용(single-use)이며 10분 TTL을
 * 가진다.
 *
 * <p>채널 연결은 GET 두 번(인증 URL 발급·콜백)으로 끝나 {@link PermissionInterceptor} 의 비활성 계정 쓰기 차단을 지나간다. 그래서 두
 * 흐름이 함께 쓰는 여기서 계정 활성·소속을 본다(WD-2000·WD-2015 리뷰 후속).
 *
 * <p>콜백은 공개 경로라 인터셉터의 권한·소속 확인도 받지 않는다. 연결을 시작한 뒤 소속·권한을 잃은 사용자를 콜백에서 가려낼 수 있게 거절 까닭 판정도 여기
 * 둔다(WD-2015).
 */
@Service
public class OAuthStateService {

  /** 이 워크스페이스의 ACTIVE 멤버가 아닌 사용자의 연결 요청을 거절하는 403 의 오류 코드(WD-2015 리뷰 후속). */
  public static final String NOT_ACTIVE_MEMBER = "NOT_ACTIVE_MEMBER";

  /** 위 거절의 안내 문구 — 콜백 안내 페이지도 같은 문구를 쓴다. */
  public static final String NOT_ACTIVE_MEMBER_MESSAGE =
      "이 워크스페이스를 이용할 수 없는 상태라 연결할 수 없습니다. 워크스페이스 관리자나 운영자에게 문의하세요.";

  private static final Duration TTL = Duration.ofMinutes(10);
  private static final SecureRandom RNG = new SecureRandom();
  private final OAuthStateRepository repo;
  private final UserRepository userRepository;
  private final MemberEligibility memberEligibility;
  private final PermissionChecker permissionChecker;

  public OAuthStateService(
      OAuthStateRepository repo,
      UserRepository userRepository,
      MemberEligibility memberEligibility,
      PermissionChecker permissionChecker) {
    this.repo = repo;
    this.userRepository = userRepository;
    this.memberEligibility = memberEligibility;
    this.permissionChecker = permissionChecker;
  }

  /** 콜백의 채널 연결을 거절하는 까닭(WD-2015). 까닭마다 안내 문구가 달라 가른다. */
  public enum ConnectionDenial {
    /** 계정이 비활성이다. */
    ACCOUNT_DEACTIVATED,
    /** 이 워크스페이스의 ACTIVE 멤버가 아니다(정지·제거·워크스페이스 정지). */
    NOT_ACTIVE_MEMBER,
    /** 소속은 정상인데 이 워크스페이스에서 요구 권한이 없다. */
    NO_PERMISSION
  }

  /**
   * 32바이트 CSPRNG hex state 생성 후 DB에 저장. 비활성 계정이거나 이 워크스페이스의 ACTIVE 멤버가 아니면 발급하지 않고 403({@link
   * #requireActiveMember}).
   *
   * @param userId 인증을 시작한 사용자 ID
   * @param channelType 연동할 채널 종류
   * @return redirect_uri에 포함할 state 문자열
   */
  public String issue(long userId, ChannelType channelType) {
    requireActiveMember(userId);
    byte[] bytes = new byte[32];
    RNG.nextBytes(bytes);
    String state = HexFormat.of().formatHex(bytes);
    repo.create(state, userId, channelType, Instant.now().plus(TTL));
    return state;
  }

  /**
   * 인증된 연결 요청(인증 URL 발급·슬랙 회원 ID 연동)의 사용자가 지금 이 워크스페이스의 ACTIVE 멤버인지 보고, 아니면 까닭을 실은 403 을
   * 던진다(WD-2015 리뷰 후속).
   *
   * <p>본인 계정 연결이라 {@code @RequirePermission} 이 없는 API 는 소속이 정지·제거돼도 남은 access token 으로 통과한다. 콜백과 같은
   * 판정을 요청 시점에 한 번 더 해, 정지된 사용자가 연결을 저장하거나 제공자 동의까지 마친 뒤에야 거절되지 않게 한다.
   *
   * @param userId 연결하려는 사용자 ID
   */
  public void requireActiveMember(long userId) {
    // 워크스페이스를 고르지 않은 토큰은 소속을 확인할 수 없어 거절한다. 비활성 계정이면 고를 수도 없으므로 그 까닭을 먼저 알린다
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      throw userRepository.isDeactivated(userId)
          ? PermissionInterceptor.accountDeactivated()
          : PermissionInterceptor.tenantNotSelected();
    }
    // default 없는 switch 식이라 MemberState 에 상태가 늘면 컴파일이 깨진다(허용으로 새지 않게)
    CodedApiException denial =
        switch (memberEligibility.memberState(userId, tenantId)) {
          case ACCOUNT_DEACTIVATED -> PermissionInterceptor.accountDeactivated();
          case NOT_ACTIVE_MEMBER -> notActiveMember();
          case ACTIVE -> null;
        };
    if (denial != null) {
      throw denial;
    }
  }

  /** 소속 거절 403 — 콜백 안내(OAuthCallbackPage.denied)와 같은 까닭을 알린다. */
  private static CodedApiException notActiveMember() {
    return new CodedApiException(
        HttpStatus.FORBIDDEN, NOT_ACTIVE_MEMBER, NOT_ACTIVE_MEMBER_MESSAGE);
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
   * 소비한 state 의 사용자가 지금도 그 워크스페이스에서 채널을 연결할 수 있는지 본다(WD-2015). 판정 순서는 계정 비활성 → ACTIVE 멤버 아님 → 권한
   * 없음이다.
   *
   * <p>콜백에는 테넌트 컨텍스트가 없고 권한 조회는 RLS 대상이라, 판정 전체를 state 의 테넌트 안에서 한다.
   *
   * @param state 소비한 state
   * @param requiredPermission 연결에 필요한 권한 코드. null 이면 권한을 보지 않는다
   * @return 거절 까닭, 연결해도 되면 empty
   */
  public Optional<ConnectionDenial> findConnectionDenial(
      OAuthStateRepository.ConsumedState state, String requiredPermission) {
    return TenantContext.runScopedGet(
        state.tenantId(),
        // 계정·소속을 먼저 본다 — 정지·제거된 사람에게 「권한이 없다」고 안내하지 않게.
        // default 없는 switch 식이라 MemberState 에 상태가 늘면 컴파일이 깨진다(허용으로 새지 않게).
        () ->
            switch (memberEligibility.memberState(state.userId(), state.tenantId())) {
              case ACCOUNT_DEACTIVATED -> Optional.of(ConnectionDenial.ACCOUNT_DEACTIVATED);
              case NOT_ACTIVE_MEMBER -> Optional.of(ConnectionDenial.NOT_ACTIVE_MEMBER);
              case ACTIVE ->
                  requiredPermission == null
                          || permissionChecker.hasPermission(state.userId(), requiredPermission)
                      ? Optional.empty()
                      : Optional.of(ConnectionDenial.NO_PERMISSION);
            });
  }
}
