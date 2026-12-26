package com.smartfirehub.notification.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.user.repository.TenantPairContractBase;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * SlackLinkCodeRepository 계약 테스트(WD-2017) — jOOQ·MyBatis 는 PG, TiberoMyBatis 는 Tibero 실서버(두 계정
 * RLS)다.
 *
 * <p>핵심 계약: (사용자, 워크스페이스)당 코드 한 행, 시도는 5번까지, 보낸 기록은 요청한 사람·받는 Slack ID 로 따로 센다. 코드 해시는 더미 값이다.
 */
abstract class SlackLinkCodeRepositoryContractTest extends TenantPairContractBase {

  /** 계약 대상 리포지토리 — 구현별 하위 클래스가 제공한다. */
  protected abstract SlackLinkCodeRepository repository();

  private long user;
  private long otherUser;
  private long ws;
  private long otherWs;

  @BeforeEach
  void setUpUsersAndWorkspaces() {
    user = fx.createUser(prefix + "-u", null);
    otherUser = fx.createUser(prefix + "-o", null);
    String uniq = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
    ws = fx.createSlackWorkspace(tenantA, "T1" + uniq, false);
    otherWs = fx.createSlackWorkspace(tenantA, "T2" + uniq, false);
  }

  private static Instant now() {
    return Instant.now().truncatedTo(ChronoUnit.MILLIS);
  }

  private SlackLinkCode code(long userId, String slackId, String hash, Instant expiresAt) {
    return new SlackLinkCode(null, userId, ws, slackId, "name-" + slackId, hash, expiresAt, 0);
  }

  private void saveInA(SlackLinkCode c) {
    runA(() -> repository().save(c));
  }

  private Optional<SlackLinkCode> usableInA(long userId) {
    return inA(() -> repository().findUsable(userId, ws, now()));
  }

  private Optional<SlackLinkCode> claimInA(long userId, String slackId) {
    return inA(() -> repository().claimAttempt(userId, ws, slackId, now()));
  }

  @Test
  @DisplayName("다시 저장하면 앞 코드를 덮고 틀린 횟수를 0 으로 돌린다")
  void save_replacesPreviousCodeAndResetsAttempts() {
    Instant expires = now().plus(Duration.ofMinutes(10));
    saveInA(code(user, "U1", "hash-1", expires));
    claimInA(user, "U1");

    saveInA(code(user, "U2", "hash-2", expires.plusSeconds(60)));

    SlackLinkCode found = usableInA(user).orElseThrow();
    assertThat(found.userId()).isEqualTo(user);
    assertThat(found.workspaceId()).isEqualTo(ws);
    assertThat(found.externalUserId()).isEqualTo("U2");
    assertThat(found.displayAddress()).isEqualTo("name-U2");
    assertThat(found.codeHash()).isEqualTo("hash-2");
    assertThat(found.failedAttempts()).isZero();
    assertThat(Duration.between(found.expiresAt(), expires.plusSeconds(60)).abs())
        .isLessThan(Duration.ofSeconds(1));
    // 다른 워크스페이스에는 코드가 없다.
    assertThat(inA(() -> repository().findUsable(user, otherWs, now()))).isEmpty();
  }

  @Test
  @DisplayName("표시 주소는 없어도 저장된다")
  void save_allowsNullDisplayAddress() {
    saveInA(new SlackLinkCode(null, user, ws, "U1", null, "h", now().plusSeconds(600), 0));

    assertThat(usableInA(user).orElseThrow().displayAddress()).isNull();
  }

  @Test
  @DisplayName("claimAttempt 는 5번까지만 올리고, 다 쓴 코드는 findUsable 에도 없다")
  void claimAttempt_incrementsUntilFive() {
    saveInA(code(user, "U1", "hash-1", now().plus(Duration.ofMinutes(10))));

    for (int i = 1; i <= SlackLinkCode.MAX_ATTEMPTS; i++) {
      SlackLinkCode claimed = claimInA(user, "U1").orElseThrow();
      assertThat(claimed.failedAttempts()).isEqualTo(i);
      assertThat(claimed.codeHash()).isEqualTo("hash-1");
    }

    assertThat(claimInA(user, "U1")).isEmpty();
    assertThat(usableInA(user)).isEmpty();
  }

  @Test
  @DisplayName("claimAttempt 는 만료·다른 Slack ID·다른 사용자·다른 워크스페이스면 empty 이고 횟수를 올리지 않는다")
  void claimAttempt_emptyWhenExpiredOrOtherIdOrOtherUser() {
    saveInA(code(user, "U1", "hash-1", now().plus(Duration.ofMinutes(10))));
    saveInA(code(otherUser, "U9", "hash-9", now().minusSeconds(1)));

    assertThat(claimInA(user, "U-OTHER")).isEmpty();
    assertThat(claimInA(otherUser, "U1")).isEmpty();
    assertThat(claimInA(otherUser, "U9")).isEmpty();
    assertThat(usableInA(otherUser)).isEmpty();
    assertThat(inA(() -> repository().claimAttempt(user, otherWs, "U1", now()))).isEmpty();
    assertThat(usableInA(user).orElseThrow().failedAttempts()).isZero();
  }

  @Test
  @DisplayName("delete 는 그 코드를 지우고, 이미 없으면 false 다")
  void delete_removesCodeOnce() {
    saveInA(code(user, "U1", "hash-1", now().plus(Duration.ofMinutes(10))));
    long id = usableInA(user).orElseThrow().id();

    assertThat(inA(() -> repository().delete(id))).isTrue();
    assertThat(usableInA(user)).isEmpty();
    assertThat(inA(() -> repository().delete(id))).isFalse();
  }

  @Test
  @DisplayName("deleteByUser 는 그 사용자의 모든 워크스페이스 코드만 지운다")
  void deleteByUser_removesAllWorkspacesOfThatUserOnly() {
    Instant expires = now().plus(Duration.ofMinutes(10));
    saveInA(code(user, "U1", "hash-1", expires));
    saveInA(new SlackLinkCode(null, user, otherWs, "U1", null, "hash-2", expires, 0));
    saveInA(code(otherUser, "U9", "hash-9", expires));

    assertThat(inB(() -> repository().deleteByUser(user))).isZero();
    assertThat(inA(() -> repository().deleteByUser(user))).isEqualTo(2);

    assertThat(usableInA(user)).isEmpty();
    assertThat(usableInA(otherUser)).isPresent();
  }

  @Test
  @DisplayName("보낸 기록은 요청한 사람과 받는 Slack ID 로 따로 세고, since 이전은 빠지며 최신순이다")
  void recentSends_countByRequesterAndRecipientSeparately() {
    Instant base = now().minus(Duration.ofMinutes(30));
    runA(
        () -> {
          for (int i = 0; i < 3; i++) {
            repository().recordSend(user, ws, "U1", base.plusSeconds(i));
          }
          for (int i = 3; i < 5; i++) {
            repository().recordSend(otherUser, ws, "U1", base.plusSeconds(i));
          }
          // since 이전 기록은 어느 쪽에도 세지 않는다.
          repository().recordSend(user, ws, "U1", base.minus(Duration.ofHours(1)));
          // 다른 Slack ID·다른 워크스페이스는 받는 쪽 집계에 들지 않는다.
          repository().recordSend(otherUser, ws, "U2", base);
          repository().recordSend(otherUser, otherWs, "U1", base);
        });
    Instant since = base.minusSeconds(1);

    List<Instant> recipient = inA(() -> repository().recentSendsByRecipient(ws, "U1", since, 10));
    assertThat(recipient).hasSize(5).isSortedAccordingTo((a, b) -> b.compareTo(a));
    assertThat(Duration.between(recipient.get(0), base.plusSeconds(4)).abs())
        .isLessThan(Duration.ofSeconds(1));
    assertThat(inA(() -> repository().recentSendsByRequester(user, since, 10))).hasSize(3);
    assertThat(inA(() -> repository().recentSendsByRequester(otherUser, since, 10))).hasSize(4);
    // limit 은 최신 것부터 자른다.
    assertThat(inA(() -> repository().recentSendsByRecipient(ws, "U1", since, 2)))
        .containsExactlyElementsOf(recipient.subList(0, 2));
  }

  @Test
  @DisplayName("deleteSendsBefore 는 그보다 오래된 기록만 지운다")
  void deleteSendsBefore_removesOnlyOld() {
    Instant cutoff = now().minus(Duration.ofHours(1));
    runA(
        () -> {
          repository().recordSend(user, ws, "U1", cutoff.minusSeconds(10));
          repository().recordSend(user, ws, "U1", cutoff.plusSeconds(10));
        });

    assertThat(inA(() -> repository().deleteSendsBefore(cutoff))).isEqualTo(1);
    assertThat(inA(() -> repository().recentSendsByRequester(user, Instant.EPOCH, 10))).hasSize(1);
  }

  @Test
  @DisplayName("발송 잠금은 트랜잭션 안에서 잡힌다")
  void lockSends_insideTransaction() {
    runA(() -> repository().lockSends(tenantA));
  }

  @Test
  @DisplayName("코드와 보낸 기록은 테넌트별로 격리된다")
  void codesAndSends_areTenantIsolated() {
    saveInA(code(user, "U1", "hash-1", now().plus(Duration.ofMinutes(10))));
    Instant sent = now().minus(Duration.ofHours(2));
    runA(() -> repository().recordSend(user, ws, "U1", sent));
    long id = usableInA(user).orElseThrow().id();

    assertThat(inB(() -> repository().findUsable(user, ws, now()))).isEmpty();
    assertThat(inB(() -> repository().claimAttempt(user, ws, "U1", now()))).isEmpty();
    assertThat(inB(() -> repository().delete(id))).isFalse();
    assertThat(inB(() -> repository().recentSendsByRequester(user, Instant.EPOCH, 10))).isEmpty();
    assertThat(inB(() -> repository().recentSendsByRecipient(ws, "U1", Instant.EPOCH, 10)))
        .isEmpty();
    assertThat(inB(() -> repository().deleteSendsBefore(now()))).isZero();

    assertThat(usableInA(user).orElseThrow().failedAttempts()).isZero();
    assertThat(inA(() -> repository().recentSendsByRequester(user, Instant.EPOCH, 10))).hasSize(1);
  }
}
