package com.smartfirehub.auth.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DuplicateKeyException;

/**
 * RefreshTokenRepository 계약 테스트 — 구현마다 하위 클래스로 실행한다(WD-706).
 *
 * <p>만료 비교는 JVM 시계({@code LocalDateTime.now()})라 경계는 ±1분으로 시험한다(정확히 같은 시각은 만들 수 없다). 시각은 UTC 벽시계
 * 그대로 왕복해야 한다(리뷰 포인트 5).
 */
abstract class RefreshTokenRepositoryContractTest extends AuthRepositoryContractBase {

  protected abstract RefreshTokenRepository repository();

  private String prefix;
  private long userId;
  private long otherUserId;

  @BeforeEach
  void createUsers() {
    prefix = "rt-" + UUID.randomUUID().toString().substring(0, 8) + "-";
    userId = createUser(prefix + "u1");
    otherUserId = createUser(prefix + "u2");
  }

  @AfterEach
  void cleanup() {
    fixtureUpdate("delete from refresh_token where user_id in (?, ?)", userId, otherUserId);
    deleteUser(userId);
    deleteUser(otherUserId);
    repository().deleteExpiredTokens();
  }

  private LocalDateTime future() {
    return LocalDateTime.now().plusDays(7);
  }

  @Test
  void save_thenExistsValidToken_true_andUnknownIsFalse() {
    repository().save(userId, prefix + "h1", future(), UUID.randomUUID());

    assertThat(repository().existsValidToken(prefix + "h1")).isTrue();
    assertThat(repository().existsValidToken(prefix + "unknown")).isFalse();
    assertThat(repository().isTokenRevoked(prefix + "h1")).isFalse();
    assertThat(repository().isTokenRevoked(prefix + "unknown")).isFalse();
  }

  @Test
  void expiresAt_roundTripsAsWallClock() {
    LocalDateTime at = LocalDateTime.of(2031, 3, 4, 5, 6, 7, 123_456_000);
    repository().save(userId, prefix + "rt", at, UUID.randomUUID());

    assertThat(
            fixtureLong(
                "select count(*) from refresh_token where token_hash = ? and expires_at = ?",
                prefix + "rt",
                at))
        .isEqualTo(1);
  }

  @Test
  void existsValidToken_expiredIsFalse_andJustBeforeExpiryIsTrue() {
    repository()
        .save(userId, prefix + "live", LocalDateTime.now().plusMinutes(1), UUID.randomUUID());
    repository()
        .save(userId, prefix + "gone", LocalDateTime.now().minusMinutes(1), UUID.randomUUID());

    assertThat(repository().existsValidToken(prefix + "live")).isTrue();
    assertThat(repository().existsValidToken(prefix + "gone")).isFalse();
  }

  @Test
  void findFamilyIdByTokenHash_returnsSavedFamily_orEmpty() {
    UUID family = UUID.randomUUID();
    repository().save(userId, prefix + "f1", future(), family);

    assertThat(repository().findFamilyIdByTokenHash(prefix + "f1")).contains(family);
    assertThat(repository().findFamilyIdByTokenHash(prefix + "none")).isEmpty();
  }

  @Test
  void findOwnerByTokenHash_returnsFamilyUserAndPlane_evenWhenExpired() {
    UUID family = UUID.randomUUID();
    repository().save(userId, prefix + "o1", future(), family);
    repository()
        .save(
            otherUserId,
            prefix + "o2",
            LocalDateTime.now().minusDays(1),
            family,
            RefreshTokenRepository.PLANE_PLATFORM);

    assertThat(repository().findOwnerByTokenHash(prefix + "o1"))
        .contains(
            new RefreshTokenRepository.TokenOwner(
                family, userId, RefreshTokenRepository.PLANE_WEB));
    assertThat(repository().findOwnerByTokenHash(prefix + "o2"))
        .contains(
            new RefreshTokenRepository.TokenOwner(
                family, otherUserId, RefreshTokenRepository.PLANE_PLATFORM));
    assertThat(repository().findOwnerByTokenHash(prefix + "none")).isEmpty();
  }

  @Test
  void revokeByTokenHash_firstTrue_thenFalse_unknownFalse() {
    repository().save(userId, prefix + "r1", future(), UUID.randomUUID());

    assertThat(repository().revokeByTokenHash(prefix + "r1")).isTrue();
    assertThat(repository().revokeByTokenHash(prefix + "r1")).isFalse();
    assertThat(repository().revokeByTokenHash(prefix + "none")).isFalse();

    assertThat(repository().isTokenRevoked(prefix + "r1")).isTrue();
    assertThat(repository().existsValidToken(prefix + "r1")).isFalse();
  }

  @Test
  void revokeByFamilyId_revokesWholeFamilyOnly() {
    UUID family = UUID.randomUUID();
    repository().save(userId, prefix + "a", future(), family);
    repository().save(userId, prefix + "b", future(), family);
    repository().save(userId, prefix + "c", future(), UUID.randomUUID());

    repository().revokeByFamilyId(family);

    assertThat(repository().isTokenRevoked(prefix + "a")).isTrue();
    assertThat(repository().isTokenRevoked(prefix + "b")).isTrue();
    assertThat(repository().isTokenRevoked(prefix + "c")).isFalse();
  }

  @Test
  void save_defaultPlaneIsWeb_andRevokeAllWebKeepsPlatform() {
    repository().save(userId, prefix + "web", future(), UUID.randomUUID());
    repository()
        .save(
            userId,
            prefix + "plat",
            future(),
            UUID.randomUUID(),
            RefreshTokenRepository.PLANE_PLATFORM);
    repository().save(otherUserId, prefix + "otherweb", future(), UUID.randomUUID());

    repository().revokeAllWebByUserId(userId);

    assertThat(repository().isTokenRevoked(prefix + "web")).isTrue();
    assertThat(repository().isTokenRevoked(prefix + "plat")).isFalse();
    assertThat(repository().isTokenRevoked(prefix + "otherweb")).isFalse();
  }

  @Test
  void revokeAllByUserId_revokesEveryPlane_forThatUserOnly() {
    repository().save(userId, prefix + "web", future(), UUID.randomUUID());
    repository()
        .save(
            userId,
            prefix + "plat",
            future(),
            UUID.randomUUID(),
            RefreshTokenRepository.PLANE_PLATFORM);
    repository().save(otherUserId, prefix + "other", future(), UUID.randomUUID());

    repository().revokeAllByUserId(userId);

    assertThat(repository().isTokenRevoked(prefix + "web")).isTrue();
    assertThat(repository().isTokenRevoked(prefix + "plat")).isTrue();
    assertThat(repository().isTokenRevoked(prefix + "other")).isFalse();
  }

  /**
   * 네 폐기 경로가 모두 {@code revoked_at} 을 찍는지 본다 (WD-1141 — 회전 유예 판정의 근거).
   *
   * <p>이 열이 어느 경로에서만 빠지면 그 경로의 유예는 영원히 동작하지 않는다. 그런데 실패 방향이 fail-safe 라(유예가 안 되면 과거처럼 패밀리가 죽을
   * 뿐) 다른 시험은 전부 통과하고 회귀가 조용히 과거로 돌아온다 — 그래서 유예 시험 대신 여기서 경로별로 고정한다. jOOQ(PG)·MyBatis(PG)·MyBatis(Tibero)
   * 세 구현이 이 계약 테스트를 물려받아 한 번에 돈다(WD-1141 리뷰 Important).
   */
  @Test
  void allRevokePaths_stampRevokedAt_forGraceDecision() {
    UUID family = UUID.randomUUID();
    repository().save(userId, prefix + "g1", future(), family);
    repository().save(userId, prefix + "g2", future(), family);
    repository().save(userId, prefix + "g3", future(), UUID.randomUUID());
    repository()
        .save(
            userId,
            prefix + "g4",
            future(),
            UUID.randomUUID(),
            RefreshTokenRepository.PLANE_PLATFORM);
    repository().save(otherUserId, prefix + "g5", future(), UUID.randomUUID());

    assertThat(repository().revokeByTokenHash(prefix + "g1")).isTrue();
    repository().revokeByFamilyId(family);
    repository().revokeAllWebByUserId(userId);
    repository().revokeAllByUserId(userId);

    assertThat(repository().findRevokedAt(prefix + "g1"))
        .as("회전 폐기(revokeByTokenHash)")
        .isPresent();
    assertThat(repository().findRevokedAt(prefix + "g2"))
        .as("패밀리 폐기(revokeByFamilyId)")
        .isPresent();
    assertThat(repository().findRevokedAt(prefix + "g3"))
        .as("웹 로그아웃 폐기(revokeAllWebByUserId)")
        .isPresent();
    assertThat(repository().findRevokedAt(prefix + "g4"))
        .as("전량 폐기(revokeAllByUserId)")
        .isPresent();
    assertThat(repository().findRevokedAt(prefix + "g5"))
        .as("남의 토큰은 건드리지 않는다")
        .isEmpty();
  }

  /** WD-2055 — 회전 기록(재전송 키 해시·후속 토큰 발급 시각)은 폐기된 행에서만, 벽시계 그대로 읽힌다. */
  @Test
  void recordRotation_roundTrips_onlyWhenRevokedAndRecorded() {
    repository().save(userId, prefix + "rot", future(), UUID.randomUUID());
    LocalDateTime issuedAt = LocalDateTime.of(2026, 12, 26, 3, 39, 18);
    String keyHash = "a".repeat(64);

    repository().recordRotation(prefix + "rot", keyHash, issuedAt);
    assertThat(repository().findSuccessorIssuedAt(prefix + "rot", keyHash))
        .as("폐기 전에는 비어 있다")
        .isEmpty();

    repository().revokeByTokenHash(prefix + "rot");
    assertThat(repository().findSuccessorIssuedAt(prefix + "rot", keyHash)).contains(issuedAt);
    assertThat(repository().findSuccessorIssuedAt(prefix + "rot", "b".repeat(64)))
        .as("다른 키면 비어 있다")
        .isEmpty();
  }

  /** WD-2055 — 키 없이 회전했거나 없는 토큰은 재전송 근거가 없다. */
  @Test
  void findSuccessorIssuedAt_emptyWhenRevokedWithoutRecord() {
    String keyHash = "a".repeat(64);
    repository().save(userId, prefix + "norot", future(), UUID.randomUUID());
    repository().revokeByTokenHash(prefix + "norot");

    assertThat(repository().findSuccessorIssuedAt(prefix + "norot", keyHash)).isEmpty();
    assertThat(repository().findSuccessorIssuedAt(prefix + "none", keyHash)).isEmpty();
  }

  @Test
  void deleteExpiredTokens_removesExpired_andOldRevoked_keepsLiveAndRecentRevoked() {
    repository()
        .save(userId, prefix + "expired", LocalDateTime.now().minusMinutes(1), UUID.randomUUID());
    repository().save(userId, prefix + "oldrev", future(), UUID.randomUUID());
    repository().save(userId, prefix + "newrev", future(), UUID.randomUUID());
    repository().save(userId, prefix + "live", future(), UUID.randomUUID());
    repository().revokeByTokenHash(prefix + "oldrev");
    repository().revokeByTokenHash(prefix + "newrev");
    // 폐기 뒤 7일이 지난 행 — 7일 경계는 JVM 시계 기준 1시간 여유로 시험한다.
    fixtureUpdate(
        "update refresh_token set created_at = ? where token_hash = ?",
        LocalDateTime.now().minusDays(7).minus(1, ChronoUnit.HOURS),
        prefix + "oldrev");
    fixtureUpdate(
        "update refresh_token set created_at = ? where token_hash = ?",
        LocalDateTime.now().minusDays(7).plus(1, ChronoUnit.HOURS),
        prefix + "newrev");

    int deleted = repository().deleteExpiredTokens();

    assertThat(deleted).isGreaterThanOrEqualTo(2);
    assertThat(
            fixtureLong(
                "select count(*) from refresh_token where token_hash in (?, ?)",
                prefix + "expired",
                prefix + "oldrev"))
        .isZero();
    assertThat(repository().existsValidToken(prefix + "live")).isTrue();
    assertThat(repository().isTokenRevoked(prefix + "newrev")).isTrue();
  }

  @Test
  void save_duplicateTokenHash_throwsDuplicateKeyException() {
    repository().save(userId, prefix + "dup", future(), UUID.randomUUID());

    assertThatThrownBy(
            () -> repository().save(otherUserId, prefix + "dup", future(), UUID.randomUUID()))
        .isInstanceOf(DuplicateKeyException.class);
  }

  /** Tibero 는 빈 문자열을 NULL 로 보지만(NOT NULL 열이면 -10005) PG 와 같이 빈 해시도 저장·조회돼야 한다(리뷰 포인트 2). */
  @Test
  void emptyTokenHash_isSavedFoundAndRevoked() {
    UUID family = UUID.randomUUID();
    repository().save(userId, "", future(), family);

    assertThat(repository().existsValidToken("")).isTrue();
    assertThat(repository().findFamilyIdByTokenHash("")).contains(family);
    assertThat(repository().revokeByTokenHash("")).isTrue();
    assertThat(repository().isTokenRevoked("")).isTrue();
  }
}
