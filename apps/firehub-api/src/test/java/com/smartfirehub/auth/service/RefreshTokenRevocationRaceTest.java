package com.smartfirehub.auth.service;

import static com.smartfirehub.jooq.Tables.REFRESH_TOKEN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.auth.dto.LoginRequest;
import com.smartfirehub.auth.exception.InvalidTokenException;
import com.smartfirehub.auth.exception.RefreshTokenReusedException;
import com.smartfirehub.auth.repository.RefreshTokenRepository;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.platform.service.PlatformAccountService;
import com.smartfirehub.platform.service.PlatformAuthService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import com.smartfirehub.user.service.UserService;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 갱신과 겹친 세션 폐기가 갱신이 만든 후속 토큰까지 폐기하는지 본다(WD-2092).
 *
 * <p>먼저 하는 작업을 커밋 전에 멈춘 채 나중 작업을 겹친다({@link PausedTransactionRace}). 클래스에 {@code @Transactional} 을
 * 붙이지 않는다 — 각 작업이 자기 트랜잭션으로 커밋돼야 운영과 같은 경계가 된다.
 */
class RefreshTokenRevocationRaceTest extends IntegrationTestBase {

  private static final String PASSWORD = "Wd2092Passw0rd!";
  private static final String INVALID_MESSAGE = "만료되었거나 폐기된 토큰입니다. 다시 로그인해 주세요.";

  /** 운영자 평면은 테넌트 컨텍스트 없이 부른다. */
  private static final Long NO_TENANT = null;

  @Autowired private AuthService authService;
  @Autowired private PlatformAuthService platformAuthService;
  @Autowired private PlatformAccountService platformAccountService;
  @Autowired private UserService userService;
  @Autowired private RefreshTokenRepository refreshTokenRepository;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;

  private final List<Long> userIds = new ArrayList<>();

  @AfterEach
  void cleanup() {
    for (Long userId : userIds) {
      TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
    }
  }

  @Test
  void logout_revokesSuccessorOfOverlappingRefresh() throws Exception {
    Member member = createMember();
    String token = login(member);

    assertRevokesOverlappingRefresh(
        token, DEFAULT_TEST_TENANT_ID, () -> authService.logout(member.id()));
  }

  @Test
  void logoutSession_revokesSuccessorOfOverlappingRefresh() throws Exception {
    Member member = createMember();
    String token = login(member);

    assertRevokesOverlappingRefresh(
        token,
        DEFAULT_TEST_TENANT_ID,
        () -> assertThat(authService.logoutSession(token, member.id())).isTrue());
  }

  @Test
  void changePassword_revokesSuccessorOfOverlappingRefresh() throws Exception {
    Member member = createMember();
    String token = login(member);

    assertRevokesOverlappingRefresh(
        token,
        DEFAULT_TEST_TENANT_ID,
        () -> userService.changePassword(member.id(), PASSWORD, PASSWORD + "new"));
  }

  @Test
  void deactivate_revokesSuccessorOfOverlappingRefresh() throws Exception {
    Member member = createMember();
    Member operator = createMember();
    String token = login(member);

    assertRevokesOverlappingRefresh(
        token, NO_TENANT, () -> platformAccountService.deactivate(member.id(), operator.id()));
  }

  @Test
  void platformLogout_revokesSuccessorOfOverlappingRefresh() throws Exception {
    Member member = createMember();
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, member.id());
    // 운영자 로그인·갱신은 테넌트 컨텍스트 없이 부른다(WD-1311).
    TenantContext.clear();
    String token =
        platformAuthService.login(new LoginRequest(member.username(), PASSWORD)).refreshToken();

    Overlap overlap =
        overlap(
            NO_TENANT,
            () -> platformAuthService.refresh(token).refreshToken(),
            NO_TENANT,
            () -> platformAuthService.logout(token));

    assertThat(overlap.secondError()).isNull();
    assertRevoked(overlap.firstResult(), next -> platformAuthService.refresh(next).refreshToken());
  }

  /** 유예 밖 재사용 탐지의 패밀리 폐기도, 최신 토큰의 갱신과 겹치면 후속 토큰까지 닿아야 한다. */
  @Test
  void reuseDetection_revokesSuccessorOfOverlappingRefresh() throws Exception {
    Member member = createMember();
    String first = login(member);
    String second = refresh(first);
    backdateRevokedAt(first, 6);

    Overlap overlap =
        overlap(
            DEFAULT_TEST_TENANT_ID,
            () -> refresh(second),
            DEFAULT_TEST_TENANT_ID,
            () -> refresh(first));

    assertThat(overlap.secondError()).isInstanceOf(RefreshTokenReusedException.class);
    assertRevoked(overlap.firstResult(), this::refresh);
  }

  /**
   * 반대 순서 — 로그아웃이 먼저 잠갔으면, 기다린 갱신은 거절되고 살아 있는 토큰이 남지 않는다. 옛 토큰 행의 잠금만으로도 지켜지던 동작이라, 새 잠금의 증거가 아니라
   * 회귀 확인이다.
   */
  @Test
  void refreshWaitingForLogout_isRejected() throws Exception {
    Member member = createMember();
    String token = login(member);

    Overlap overlap =
        overlap(
            DEFAULT_TEST_TENANT_ID,
            () -> {
              authService.logout(member.id());
              return null;
            },
            DEFAULT_TEST_TENANT_ID,
            () -> refresh(token));

    assertThat(overlap.secondError())
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(INVALID_MESSAGE);
    assertThat(liveTokenCount(member.id())).isZero();
  }

  /** 5초 넘게 기다린 동시 갱신의 진 쪽은 재사용으로 몰리지 않는다 — 401 만 받고 이긴 쪽 세션은 유지된다. */
  @Test
  void concurrentRefreshLoser_afterGraceWait_keepsWinnerSession() throws Exception {
    Member member = createMember();
    String token = login(member);

    Overlap overlap =
        overlap(
            DEFAULT_TEST_TENANT_ID,
            () -> {
              String successor = refresh(token);
              // 실제로 기다리는 대신 같은 트랜잭션에서 폐기 시각을 되돌려, 커밋 직후의 진 쪽에게 유예 밖으로 보이게 한다.
              backdateRevokedAt(token, 6);
              return successor;
            },
            DEFAULT_TEST_TENANT_ID,
            () -> refresh(token));

    assertThat(overlap.secondError())
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(INVALID_MESSAGE);
    assertThat(
            refreshTokenRepository.isTokenRevoked(RefreshTokenHasher.hash(overlap.firstResult())))
        .isFalse();
  }

  private record Member(long id, String username) {}

  /** 겹친 두 작업의 결과 — 먼저 한 작업의 반환값과, 나중 작업이 던진 예외(성공이면 null). */
  private record Overlap(String firstResult, Throwable secondError) {}

  /** {@code first} 를 커밋 전에 멈춘 채 {@code second} 를 겹친다. 나중 작업이 실제로 기다렸는지까지 확인한다. */
  private Overlap overlap(
      Long firstTenant, Supplier<String> first, Long secondTenant, Runnable second)
      throws Exception {
    AtomicReference<String> firstResult = new AtomicReference<>();
    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            firstTenant,
            secondTenant,
            () -> firstResult.set(first.get()),
            () -> {
              second.run();
              return null;
            });
    assertThat(outcome.secondBlocked()).as("나중 작업이 먼저 연 트랜잭션을 기다려야 한다").isTrue();
    return new Overlap(firstResult.get(), outcome.secondError());
  }

  /** 웹 갱신이 커밋되기 전에 {@code revoke} 를 겹쳐도, 갱신이 만든 후속 토큰까지 폐기되는지 본다. */
  private void assertRevokesOverlappingRefresh(String token, Long revokeTenant, Runnable revoke)
      throws Exception {
    Overlap overlap = overlap(DEFAULT_TEST_TENANT_ID, () -> refresh(token), revokeTenant, revoke);

    assertThat(overlap.secondError()).isNull();
    assertRevoked(overlap.firstResult(), this::refresh);
  }

  /** 겹친 갱신이 만든 후속 토큰이 폐기됐고, 그 토큰으로 다시 갱신할 수 없어야 한다. */
  private void assertRevoked(String successor, UnaryOperator<String> refreshAgain) {
    assertThat(refreshTokenRepository.isTokenRevoked(RefreshTokenHasher.hash(successor)))
        .as("후속 토큰이 폐기돼야 한다")
        .isTrue();
    assertThatThrownBy(() -> refreshAgain.apply(successor))
        .isInstanceOf(InvalidTokenException.class);
  }

  /** 기본 테넌트의 ACTIVE 멤버를 만들고 정리 대상으로 기록한다. 공유 test DB 라 나노초로 유일화한다. */
  private Member createMember() {
    String username = "wd2092-" + System.nanoTime();
    long id =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                passwordEncoder,
                username,
                username + "@example.com",
                PASSWORD,
                username,
                DEFAULT_TEST_TENANT_ID)
            .id();
    userIds.add(id);
    return new Member(id, username);
  }

  private String login(Member member) {
    return authService.login(new LoginRequest(member.username(), PASSWORD)).refreshToken();
  }

  private String refresh(String token) {
    return authService.refresh(token).refreshToken();
  }

  private int liveTokenCount(long userId) {
    return dsl.fetchCount(
        REFRESH_TOKEN, REFRESH_TOKEN.USER_ID.eq(userId).and(REFRESH_TOKEN.REVOKED.eq(false)));
  }

  /** 폐기 시각을 과거로 되돌려 유예 밖을 재현한다(기준 시계는 유예 판정과 같다). */
  private void backdateRevokedAt(String refreshToken, int secondsAgo) {
    dsl.update(REFRESH_TOKEN)
        .set(
            REFRESH_TOKEN.REVOKED_AT,
            RefreshTokenRepository.revokedAtNow().minusSeconds(secondsAgo))
        .where(REFRESH_TOKEN.TOKEN_HASH.eq(RefreshTokenHasher.hash(refreshToken)))
        .execute();
  }
}
