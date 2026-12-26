package com.smartfirehub.auth.service;

import static com.smartfirehub.jooq.Tables.REFRESH_TOKEN;
import static com.smartfirehub.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.auth.dto.LoginRequest;
import com.smartfirehub.auth.exception.InvalidTokenException;
import com.smartfirehub.auth.repository.RefreshTokenRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TestUsers;
import com.smartfirehub.user.exception.UserDeactivatedException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 갱신 응답을 잃은 같은 브라우저의 재전송(WD-2055) — 같은 재전송 키에만 같은 후속 토큰을 돌려주고, 키가 없는 쪽(쿠키만 훔친 쪽)은 아무것도 얻지 못하는지 본다.
 *
 * <p>{@link RefreshTokenReuseRevocationTest} 와 같이 클래스에 {@code @Transactional} 을 붙이지 않는다 — 갱신마다
 * 커밋되어야 운영과 같은 경계에서 판정되고, 동시 요청의 행 잠금도 재현된다.
 */
class RefreshTokenReplayTest extends IntegrationTestBase {

  private static final String PASSWORD = "Wd2055Passw0rd!";
  private static final String KEY = "k".repeat(64);
  private static final String OTHER_KEY = "x".repeat(64);
  private static final String REUSE_MESSAGE = "이미 사용된 토큰입니다. 다시 로그인해 주세요.";
  private static final String INVALID_MESSAGE = "만료되었거나 폐기된 토큰입니다. 다시 로그인해 주세요.";

  @Autowired private AuthService authService;
  @Autowired private RefreshTokenRepository refreshTokenRepository;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;

  private Long userId;
  private String username;

  @AfterEach
  void cleanup() {
    if (userId != null) {
      TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
    }
  }

  /** 핵심 시나리오: 응답을 잃은 브라우저가 같은 키로 다시 오면 같은 후속 토큰을 받고, 살아 있는 가지는 늘지 않는다. */
  @Test
  void sameKeyWithinGrace_returnsSameSuccessor_withoutNewRow() {
    String first = login();
    String second = authService.refresh(first, KEY).refreshToken();
    backdateRevokedAt(first, 4);

    assertThat(authService.refresh(first, KEY).refreshToken()).isEqualTo(second);
    assertThat(liveTokenCount()).as("살아 있는 가지는 하나").isEqualTo(1);
    assertThat(
            refreshTokenRepository.findSuccessorIssuedAt(
                RefreshTokenHasher.hash(first), RefreshTokenHasher.hash(KEY)))
        .as("키는 원문이 아니라 해시로만 남는다")
        .isPresent();
    assertThat(authService.refresh(second, KEY).refreshToken()).isNotBlank().isNotEqualTo(second);
  }

  /** 쿠키만 가진 쪽(키 없음·다른 키·형식 밖 키)은 오늘처럼 401 이고, 패밀리는 그대로다. */
  @Test
  void otherKeyOrNoKeyOrShortKey_getsNothing_andKeepsFamily() {
    String first = login();
    String second = authService.refresh(first, KEY).refreshToken();

    for (String key : new String[] {OTHER_KEY, null, "", "short"}) {
      assertThatThrownBy(() -> authService.refresh(first, key))
          .isInstanceOf(InvalidTokenException.class)
          .hasMessage(INVALID_MESSAGE);
    }
    assertThat(authService.refresh(second, KEY).refreshToken()).isNotBlank();
  }

  /** 짧은 키는 회전 때 기록되지 않으므로, 같은 짧은 키를 다시 보내도 재전송되지 않는다. */
  @Test
  void rotatedWithShortKey_cannotBeReplayedWithSameShortKey() {
    String first = login();
    authService.refresh(first, "short");

    assertThatThrownBy(() -> authService.refresh(first, "short"))
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(INVALID_MESSAGE);
  }

  /** 키 길이 경계: 32·128자는 유효하고 31·129자는 없는 것으로 본다. */
  @Test
  void keyLengthBounds_32to128AreUsable() {
    for (int length : new int[] {32, 128}) {
      String first = login();
      String key = "a".repeat(length);
      String second = authService.refresh(first, key).refreshToken();
      assertThat(authService.refresh(first, key).refreshToken()).isEqualTo(second);
    }
    for (int length : new int[] {31, 129}) {
      String first = login();
      String key = "a".repeat(length);
      authService.refresh(first, key);
      assertThatThrownBy(() -> authService.refresh(first, key)).hasMessage(INVALID_MESSAGE);
    }
  }

  /** 후속 토큰이 이미 쓰였으면 다시 주지 않는다 — 최신 토큰의 세션은 유지된다. */
  @Test
  void usedSuccessor_isNotReissued() {
    String first = login();
    String second = authService.refresh(first, KEY).refreshToken();
    String third = authService.refresh(second, KEY).refreshToken();

    assertThatThrownBy(() -> authService.refresh(first, KEY))
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(INVALID_MESSAGE);
    assertThat(authService.refresh(third, KEY).refreshToken()).isNotBlank();
  }

  /** 유예 창 밖이면 키가 맞아도 재사용(탈취)으로 보아 패밀리를 폐기한다. */
  @Test
  void sameKeyAfterGrace_revokesFamily() {
    String first = login();
    String second = authService.refresh(first, KEY).refreshToken();
    backdateRevokedAt(first, 6);

    assertThatThrownBy(() -> authService.refresh(first, KEY))
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(REUSE_MESSAGE);
    assertThat(refreshTokenRepository.isTokenRevoked(RefreshTokenHasher.hash(second))).isTrue();
  }

  /** 로그아웃 직후 유예 안에 같은 키로 와도 세션이 되살아나지 않는다. */
  @Test
  void afterLogout_sameKeyDoesNotReviveSession() {
    String first = login();
    authService.refresh(first, KEY);
    authService.logout(userId);

    assertThatThrownBy(() -> authService.refresh(first, KEY))
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(INVALID_MESSAGE);
    assertThat(liveTokenCount()).isZero();
  }

  /** 재전송도 계정 활성 검사를 그대로 거친다. */
  @Test
  void deactivatedUser_replayIsRejected() {
    String first = login();
    authService.refresh(first, KEY);
    dsl.update(USER).set(USER.IS_ACTIVE, false).where(USER.ID.eq(userId)).execute();

    assertThatThrownBy(() -> authService.refresh(first, KEY))
        .isInstanceOf(UserDeactivatedException.class);
  }

  /** 회전과 재전송 사이에 멤버십이 정지되면(강등) 다시 만든 토큰이 달라져 401 이다 — 정지된 워크스페이스의 세션을 이어 주지 않는다. */
  @Test
  void membershipSuspendedAfterRotation_replayIsRejected() {
    String first = login();
    authService.refresh(first, KEY);
    dsl.update(table(name("membership")))
        .set(field(name("status"), String.class), "SUSPENDED")
        .where(field(name("user_id"), Long.class).eq(userId))
        .execute();

    assertThatThrownBy(() -> authService.refresh(first, KEY))
        .isInstanceOf(InvalidTokenException.class)
        .hasMessage(INVALID_MESSAGE);
  }

  /** 앞 요청이 커밋되기 전에 같은 토큰이 다시 와도(새로고침 연타) 둘 다 같은 후속 토큰을 받는다. */
  @Test
  void concurrentSameKey_bothGetSameSuccessor() throws Exception {
    ExecutorService executor = Executors.newFixedThreadPool(2);
    try {
      for (int round = 0; round < 10; round++) {
        String first = login();
        CountDownLatch start = new CountDownLatch(1);
        Future<String> a = executor.submit(() -> refreshAfter(start, first));
        Future<String> b = executor.submit(() -> refreshAfter(start, first));
        start.countDown();

        assertThat(a.get(30, TimeUnit.SECONDS)).isEqualTo(b.get(30, TimeUnit.SECONDS));
        assertThat(liveTokenCount()).as("살아 있는 가지는 하나").isEqualTo(1);
        refreshTokenRepository.revokeAllByUserId(userId);
      }
    } finally {
      executor.shutdownNow();
    }
  }

  private String refreshAfter(CountDownLatch start, String token) throws InterruptedException {
    start.await();
    return authService.refresh(token, KEY).refreshToken();
  }

  /** 처음 부를 때 사용자를 만들고, 새 로그인(새 패밀리)의 리프레시 토큰을 돌려준다. */
  private String login() {
    if (userId == null) {
      username = "wd2055-" + System.nanoTime();
      userId =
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
    }
    return authService.login(new LoginRequest(username, PASSWORD)).refreshToken();
  }

  /** 이 사용자의 폐기되지 않은 토큰 수. */
  private int liveTokenCount() {
    return dsl.fetchCount(
        REFRESH_TOKEN, REFRESH_TOKEN.USER_ID.eq(userId).and(REFRESH_TOKEN.REVOKED.eq(false)));
  }

  /** 폐기 시각을 과거로 되돌려 유예 안/밖을 재현한다(기준 시계는 유예 판정과 같다). */
  private void backdateRevokedAt(String refreshToken, int secondsAgo) {
    dsl.update(REFRESH_TOKEN)
        .set(
            REFRESH_TOKEN.REVOKED_AT,
            RefreshTokenRepository.revokedAtNow().minusSeconds(secondsAgo))
        .where(REFRESH_TOKEN.TOKEN_HASH.eq(RefreshTokenHasher.hash(refreshToken)))
        .execute();
  }
}
