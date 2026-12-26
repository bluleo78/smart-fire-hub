package com.smartfirehub.notification.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.user.repository.TenantPairContractBase;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DuplicateKeyException;

/**
 * UserChannelBindingRepository 계약 테스트 — 공개 메서드 전부(WD-709). jOOQ·MyBatis 는 PG, TiberoMyBatis 는
 * Tibero 실서버(두 계정 RLS)다.
 *
 * <p>핵심 계약: workspace_id 가 있으면 (user, channel, workspace) 가, NULL(EMAIL·KAKAO)이면 (user, channel) 이
 * 같은 upsert 는 한 행을 갱신한다(WD-2024). 토큰 갱신·만료 표시는 ACTIVE 이고 읽은 access token 이 그대로일 때만 된다. 토큰은 더미
 * 암호문이다. 같은 workspace·Slack ID 의 ACTIVE 연결은 하나뿐이다(WD-2017).
 */
abstract class UserChannelBindingRepositoryContractTest extends TenantPairContractBase {

  /** 계약 대상 리포지토리 — 구현별 하위 클래스가 제공한다. */
  protected abstract UserChannelBindingRepository repository();

  private long user;
  private long wsA1;
  private long wsA2;
  private String team1;
  private String team2;

  @BeforeEach
  void setUpUserAndWorkspaces() {
    user = fx.createUser(prefix + "-u", null);
    String uniq = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
    team1 = "T1" + uniq;
    team2 = "T2" + uniq;
    wsA1 = fx.createSlackWorkspace(tenantA, team1, false);
    wsA2 = fx.createSlackWorkspace(tenantA, team2, false);
  }

  private static Instant now() {
    return Instant.now().truncatedTo(ChronoUnit.MILLIS);
  }

  private UserChannelBinding binding(
      ChannelType type, Long ws, String ext, String access, String status, Instant created) {
    Instant t = now();
    return new UserChannelBinding(
        null,
        user,
        type,
        ws,
        ext,
        "addr-" + ext,
        access,
        "refresh-" + access,
        t.plus(Duration.ofHours(1)),
        status,
        t,
        created,
        created);
  }

  /** 다른 사용자가 연결한 Slack binding — 토큰 없이 연결 시각만 정한다. */
  private UserChannelBinding slackLink(long userId, String slackId, Instant at) {
    return new UserChannelBinding(
        null,
        userId,
        ChannelType.SLACK,
        wsA1,
        slackId,
        slackId,
        null,
        null,
        null,
        "ACTIVE",
        null,
        at,
        at);
  }

  private void upsertInA(UserChannelBinding b) {
    runA(() -> repository().upsert(b));
  }

  /** 시험 사용자의 그 외부 id binding 의 updated_at. */
  private Instant updatedAtOf(String externalUserId) {
    return inA(() -> repository().findByUser(user)).stream()
        .filter(b -> b.externalUserId().equals(externalUserId))
        .findFirst()
        .orElseThrow()
        .updatedAt();
  }

  /** A 테넌트에서 그 채널의 유일한 binding — 두 행 이상이면 실패한다. */
  private UserChannelBinding only(ChannelType type) {
    List<UserChannelBinding> rows =
        inA(() -> repository().findByUser(user)).stream()
            .filter(b -> b.channelType() == type)
            .toList();
    assertThat(rows).hasSize(1);
    return rows.get(0);
  }

  private static void assertClose(Instant actual, Instant expected) {
    assertThat(Duration.between(actual, expected).abs()).isLessThan(Duration.ofSeconds(1));
  }

  @Test
  @DisplayName("workspace 가 있는 upsert 는 한 행을 갱신하고, Slack ID 가 바뀌면 표시 주소·연결 시각도 새것이 된다 (WD-2010)")
  void upsert_withWorkspace_updatesSameRow() {
    Instant created = now().minus(Duration.ofDays(1));
    upsertInA(binding(ChannelType.SLACK, wsA1, "U1", "acc-1", "ACTIVE", created));
    UserChannelBinding first =
        inA(() -> repository().findActive(user, ChannelType.SLACK)).orElseThrow();

    Instant expires = now().plus(Duration.ofHours(5));
    Instant relinked = now();
    UserChannelBinding second =
        new UserChannelBinding(
            null,
            user,
            ChannelType.SLACK,
            wsA1,
            "U-OTHER",
            "addr-other",
            "acc-2",
            null,
            expires,
            "TOKEN_EXPIRED",
            null,
            relinked,
            relinked);
    upsertInA(second);

    List<UserChannelBinding> all = inA(() -> repository().findByUser(user));
    assertThat(all).hasSize(1);
    UserChannelBinding b = all.get(0);
    assertThat(b.id()).isEqualTo(first.id());
    assertThat(b.accessTokenEnc()).isEqualTo("acc-2");
    assertThat(b.refreshTokenEnc()).isNull();
    assertClose(b.tokenExpiresAt(), expires);
    assertThat(b.status()).isEqualTo("TOKEN_EXPIRED");
    assertThat(b.lastVerifiedAt()).isNull();
    assertThat(b.externalUserId()).isEqualTo("U-OTHER");
    assertThat(b.displayAddress()).isEqualTo("addr-other");
    assertClose(b.createdAt(), relinked);
    assertThat(b.updatedAt()).isAfter(first.updatedAt().minusSeconds(1));
    assertThat(b.workspaceId()).isEqualTo(wsA1);
  }

  @Test
  @DisplayName("같은 Slack ID 로 다시 연결하면 처음 연결한 시각을 지킨다 (WD-2010)")
  void upsert_sameExternalId_keepsCreatedAt() {
    Instant created = now().minus(Duration.ofDays(1));
    upsertInA(binding(ChannelType.SLACK, wsA1, "U1", "acc-1", "ACTIVE", created));
    upsertInA(binding(ChannelType.SLACK, wsA1, "U1", "acc-2", "ACTIVE", now()));

    UserChannelBinding b =
        inA(() -> repository().findActive(user, ChannelType.SLACK)).orElseThrow();
    assertThat(b.accessTokenEnc()).isEqualTo("acc-2");
    assertClose(b.createdAt(), created);
  }

  @Test
  @DisplayName("다른 workspace 는 다른 행이다")
  void upsert_differentWorkspace_isNewRow() {
    upsertInA(binding(ChannelType.SLACK, wsA1, "U1", "acc-1", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA2, "U1", "acc-2", "ACTIVE", now()));

    assertThat(inA(() -> repository().findByUser(user))).hasSize(2);
  }

  @Test
  @DisplayName(
      "workspace 가 NULL 인 upsert 는 (user, channel) 당 한 행을 갱신하고 id·created_at 만 보존한다 (WD-2024)")
  void upsert_nullWorkspace_keepsOneRow() {
    Instant created = now().minus(Duration.ofDays(1));
    upsertInA(binding(ChannelType.KAKAO, null, "k1", "acc-1", "TOKEN_EXPIRED", created));
    UserChannelBinding first = only(ChannelType.KAKAO);

    upsertInA(binding(ChannelType.KAKAO, null, "k2", "acc-2", "ACTIVE", now()));

    UserChannelBinding b = only(ChannelType.KAKAO);
    assertThat(b.id()).isEqualTo(first.id());
    assertThat(b.externalUserId()).isEqualTo("k2");
    assertThat(b.displayAddress()).isEqualTo("addr-k2");
    assertThat(b.accessTokenEnc()).isEqualTo("acc-2");
    assertThat(b.refreshTokenEnc()).isEqualTo("refresh-acc-2");
    assertThat(b.status()).isEqualTo("ACTIVE");
    assertClose(b.tokenExpiresAt(), now().plus(Duration.ofHours(1)));
    assertClose(b.lastVerifiedAt(), now());
    assertClose(b.createdAt(), created);
    assertThat(b.updatedAt()).isAfter(first.updatedAt());

    // 다른 채널의 NULL workspace 는 따로 한 행이다.
    upsertInA(binding(ChannelType.EMAIL, null, "e1", "acc-e", "ACTIVE", now()));
    assertThat(only(ChannelType.EMAIL).accessTokenEnc()).isEqualTo("acc-e");
    assertThat(inA(() -> repository().findByUser(user))).hasSize(2);
  }

  @Test
  @DisplayName("다른 테넌트의 같은 (사용자, KAKAO, NULL) upsert 는 그 테넌트의 새 행이고 원래 행은 그대로다")
  void upsert_nullWorkspaceInOtherTenant_isNewRowThere() {
    upsertInA(binding(ChannelType.KAKAO, null, "ka", "acc-a", "ACTIVE", now()));
    inB(
        () -> {
          repository().upsert(binding(ChannelType.KAKAO, null, "kb", "acc-b", "ACTIVE", now()));
          return null;
        });

    assertThat(inB(() -> repository().findByUser(user)))
        .singleElement()
        .extracting(UserChannelBinding::accessTokenEnc)
        .isEqualTo("acc-b");
    assertThat(only(ChannelType.KAKAO).accessTokenEnc()).isEqualTo("acc-a");
  }

  @Test
  @DisplayName("updateTokens 는 해제되지 않았고 읽은 access token 이 그대로일 때만 토큰을 바꾼다")
  void updateTokens_onlyWhenNotRevokedAndUnchanged() {
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-1", "ACTIVE", now()));
    UserChannelBinding first = only(ChannelType.KAKAO);
    Instant expires = now().plus(Duration.ofHours(6));

    assertThat(
            inA(
                () ->
                    repository().updateTokens(first.id(), "acc-1", "acc-2", "refresh-2", expires)))
        .isTrue();
    UserChannelBinding updated = only(ChannelType.KAKAO);
    assertThat(updated.accessTokenEnc()).isEqualTo("acc-2");
    assertThat(updated.refreshTokenEnc()).isEqualTo("refresh-2");
    assertClose(updated.tokenExpiresAt(), expires);
    assertThat(updated.status()).isEqualTo("ACTIVE");
    assertThat(updated.updatedAt()).isAfter(first.updatedAt());

    // 그 사이 토큰이 바뀐 호출자(옛 access 값)는 덮지 못한다.
    assertThat(inA(() -> repository().updateTokens(first.id(), "acc-1", "acc-3", "r-3", expires)))
        .isFalse();
    assertThat(only(ChannelType.KAKAO)).isEqualTo(updated);

    // 해제한 연결은 되살아나지 않는다.
    runA(() -> repository().revoke(user, ChannelType.KAKAO, null));
    UserChannelBinding revoked = only(ChannelType.KAKAO);
    assertThat(inA(() -> repository().updateTokens(first.id(), "acc-2", "acc-3", "r-3", expires)))
        .isFalse();
    assertThat(only(ChannelType.KAKAO)).isEqualTo(revoked);
    assertThat(revoked.status()).isEqualTo("REVOKED");
  }

  @Test
  @DisplayName("updateTokens 는 같은 토큰의 만료 표시를 ACTIVE 로 되돌리고, 다시 연결한 행은 덮지 않는다")
  void updateTokens_revivesExpiredButNotReconnected() {
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-1", "ACTIVE", now()));
    UserChannelBinding first = only(ChannelType.KAKAO);
    Instant expires = now().plus(Duration.ofHours(6));

    // 겹친 갱신의 진 쪽이 먼저 만료로 표시해도, 이긴 쪽의 새 토큰은 저장된다.
    assertThat(inA(() -> repository().markExpired(first.id(), "acc-1"))).isTrue();
    assertThat(inA(() -> repository().updateTokens(first.id(), "acc-1", "acc-2", "r-2", expires)))
        .isTrue();
    UserChannelBinding revived = only(ChannelType.KAKAO);
    assertThat(revived.status()).isEqualTo("ACTIVE");
    assertThat(revived.accessTokenEnc()).isEqualTo("acc-2");
    assertThat(revived.refreshTokenEnc()).isEqualTo("r-2");

    // 다시 연결해 access token 이 바뀐 행은 만료 상태여도 덮지 않는다.
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-new", "TOKEN_EXPIRED", now()));
    UserChannelBinding reconnected = only(ChannelType.KAKAO);
    assertThat(inA(() -> repository().updateTokens(first.id(), "acc-2", "acc-3", "r-3", expires)))
        .isFalse();
    assertThat(only(ChannelType.KAKAO)).isEqualTo(reconnected);
  }

  @Test
  @DisplayName("markExpired 는 ACTIVE 이고 읽은 access token 이 그대로일 때만 TOKEN_EXPIRED 로 바꾼다")
  void markExpired_onlyWhenActiveAndUnchanged() {
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-1", "ACTIVE", now()));
    UserChannelBinding first = only(ChannelType.KAKAO);

    // 토큰이 이미 바뀐 경우
    assertThat(inA(() -> repository().markExpired(first.id(), "acc-old"))).isFalse();
    assertThat(only(ChannelType.KAKAO)).isEqualTo(first);

    assertThat(inA(() -> repository().markExpired(first.id(), "acc-1"))).isTrue();
    UserChannelBinding expired = only(ChannelType.KAKAO);
    assertThat(expired.status()).isEqualTo("TOKEN_EXPIRED");
    assertThat(expired.accessTokenEnc()).isEqualTo("acc-1");
    assertThat(expired.updatedAt()).isAfter(first.updatedAt());
    assertThat(inA(() -> repository().findActive(user, ChannelType.KAKAO))).isEmpty();

    runA(() -> repository().revoke(user, ChannelType.KAKAO, null));
    assertThat(inA(() -> repository().markExpired(first.id(), "acc-1"))).isFalse();
    assertThat(only(ChannelType.KAKAO).status()).isEqualTo("REVOKED");
  }

  @Test
  @DisplayName("updateTokens·markExpired 는 다른 테넌트의 행을 바꾸지 못한다")
  void tokenUpdates_areTenantScoped() {
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-1", "ACTIVE", now()));
    UserChannelBinding first = only(ChannelType.KAKAO);

    assertThat(inB(() -> repository().updateTokens(first.id(), "acc-1", "acc-2", "r-2", now())))
        .isFalse();
    assertThat(inB(() -> repository().markExpired(first.id(), "acc-1"))).isFalse();
    assertThat(only(ChannelType.KAKAO)).isEqualTo(first);
  }

  @Test
  @DisplayName("findActive 는 ACTIVE 중 가장 최근 생성분이고 REVOKED·다른 채널은 건너뛴다")
  void findActive_newestActive() {
    Instant base = now().minus(Duration.ofHours(3));
    String team3 = "T3" + team1.substring(2);
    long wsA3 = fx.createSlackWorkspace(tenantA, team3, false);
    upsertInA(binding(ChannelType.SLACK, wsA1, "s-old", "acc-old", "ACTIVE", base));
    upsertInA(binding(ChannelType.SLACK, wsA2, "s-new", "acc-new", "ACTIVE", base.plusSeconds(60)));
    upsertInA(
        binding(ChannelType.SLACK, wsA3, "s-rev", "acc-rev", "REVOKED", base.plusSeconds(120)));

    UserChannelBinding b =
        inA(() -> repository().findActive(user, ChannelType.SLACK)).orElseThrow();
    assertThat(b.externalUserId()).isEqualTo("s-new");
    assertThat(b.channelType()).isEqualTo(ChannelType.SLACK);
    assertThat(inA(() -> repository().findActive(user, ChannelType.EMAIL))).isEmpty();
    assertThat(inA(() -> repository().findActive(user + 987_654L, ChannelType.SLACK))).isEmpty();
  }

  @Test
  @DisplayName("findByUser 는 status 무관하게 채널 종류 오름차순, 같은 채널은 최근 생성순이다")
  void findByUser_order() {
    Instant base = now().minus(Duration.ofHours(3));
    upsertInA(binding(ChannelType.SLACK, wsA1, "s-old", "acc-s", "REVOKED", base));
    upsertInA(binding(ChannelType.SLACK, wsA2, "s-new", "acc-s2", "ACTIVE", base.plusSeconds(60)));
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-k", "ACTIVE", base));
    upsertInA(binding(ChannelType.EMAIL, null, "e", "acc-e", "ACTIVE", base));

    List<UserChannelBinding> all = inA(() -> repository().findByUser(user));

    assertThat(all)
        .extracting(UserChannelBinding::externalUserId)
        .containsExactly("e", "k", "s-new", "s-old");
    UserChannelBinding slack = all.get(3);
    assertThat(slack.status()).isEqualTo("REVOKED");
    assertThat(slack.accessTokenEnc()).isEqualTo("acc-s");
    assertThat(slack.refreshTokenEnc()).isEqualTo("refresh-acc-s");
    assertThat(slack.id()).isNotNull();
    assertThat(slack.userId()).isEqualTo(user);
  }

  @Test
  @DisplayName("revoke(workspace 값)은 그 workspace 의 행만 REVOKED 로 바꾼다")
  void revoke_withWorkspace() {
    upsertInA(binding(ChannelType.SLACK, wsA1, "U1", "acc-1", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA2, "U1", "acc-2", "ACTIVE", now()));

    runA(() -> repository().revoke(user, ChannelType.SLACK, wsA1));

    List<UserChannelBinding> all = inA(() -> repository().findByUser(user));
    assertThat(all)
        .filteredOn(b -> b.workspaceId() == wsA1)
        .singleElement()
        .extracting(UserChannelBinding::status)
        .isEqualTo("REVOKED");
    assertThat(all)
        .filteredOn(b -> b.workspaceId() == wsA2)
        .singleElement()
        .extracting(UserChannelBinding::status)
        .isEqualTo("ACTIVE");
  }

  @Test
  @DisplayName("revoke(null)은 workspace 가 NULL 인 해당 채널 행만 바꾸고 다른 채널은 그대로다")
  void revoke_nullWorkspace() {
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-k", "ACTIVE", now()));
    upsertInA(binding(ChannelType.EMAIL, null, "e", "acc-e", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA1, "s", "acc-s", "ACTIVE", now()));

    runA(() -> repository().revoke(user, ChannelType.KAKAO, null));

    assertThat(inA(() -> repository().findActive(user, ChannelType.KAKAO))).isEmpty();
    assertThat(inA(() -> repository().findActive(user, ChannelType.EMAIL))).isPresent();
    assertThat(inA(() -> repository().findActive(user, ChannelType.SLACK))).isPresent();
  }

  @Test
  @DisplayName("revoke(null)은 workspace 가 있는 같은 채널 행은 건드리지 않는다")
  void revoke_nullDoesNotTouchWorkspaceRows() {
    upsertInA(binding(ChannelType.SLACK, wsA1, "s", "acc-s", "ACTIVE", now()));

    runA(() -> repository().revoke(user, ChannelType.SLACK, null));

    assertThat(inA(() -> repository().findActive(user, ChannelType.SLACK))).isPresent();
  }

  @Test
  @DisplayName("revokeOtherWorkspaces 는 남길 workspace 밖의 그 사용자·채널 ACTIVE 행만 REVOKED 로 바꾼다 (WD-2035)")
  void revokeOtherWorkspaces_keepsGivenAndOtherChannels() {
    long other = fx.createUser(prefix + "-other", null);
    String team3 = "T3" + team1.substring(2);
    long wsA3 = fx.createSlackWorkspace(tenantA, team3, false);
    upsertInA(binding(ChannelType.SLACK, wsA1, "s1", "acc-1", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA2, "s2", "acc-2", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA3, "s3", "acc-3", "TOKEN_EXPIRED", now()));
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-k", "ACTIVE", now()));
    upsertInA(slackLink(other, "sOther", now()));

    Instant before = updatedAtOf("s1");

    runA(() -> repository().revokeOtherWorkspaces(user, ChannelType.SLACK, wsA2));

    // 상태를 바꾼 행은 updated_at 도 새로 잡아야 한다
    assertThat(updatedAtOf("s1")).isAfter(before);

    assertThat(inA(() -> repository().findByUser(user)))
        .extracting(UserChannelBinding::externalUserId, UserChannelBinding::status)
        .containsExactlyInAnyOrder(
            tuple("s1", "REVOKED"),
            tuple("s2", "ACTIVE"),
            tuple("s3", "TOKEN_EXPIRED"),
            tuple("k", "ACTIVE"));
    assertThat(inA(() -> repository().findByUser(other)))
        .singleElement()
        .extracting(UserChannelBinding::status)
        .isEqualTo("ACTIVE");
  }

  @Test
  @DisplayName("findAllByExternalId 는 team_id 의 활성 SLACK binding 만 돌려주고 없는 조합·REVOKED 는 empty 이다")
  void findAllByExternalId() {
    upsertInA(binding(ChannelType.SLACK, wsA1, "UEXT1", "acc-1", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA2, "UEXT2", "acc-2", "ACTIVE", now()));

    UserChannelBinding b = inA(() -> repository().findAllByExternalId(team1, "UEXT1")).getFirst();
    assertThat(b.workspaceId()).isEqualTo(wsA1);
    assertThat(b.userId()).isEqualTo(user);
    assertThat(b.accessTokenEnc()).isEqualTo("acc-1");

    // 다른 팀의 외부 id 로는 맞지 않는다.
    assertThat(inA(() -> repository().findAllByExternalId(team1, "UEXT2"))).isEmpty();
    assertThat(inA(() -> repository().findAllByExternalId(team2 + "x", "UEXT2"))).isEmpty();
    assertThat(inA(() -> repository().findAllByExternalId(team2, "UEXT2"))).hasSize(1);

    runA(() -> repository().revoke(user, ChannelType.SLACK, wsA1));
    assertThat(inA(() -> repository().findAllByExternalId(team1, "UEXT1"))).isEmpty();
  }

  @Test
  @DisplayName("같은 workspace·Slack ID 의 두 번째 ACTIVE 연결은 중복 키로 막힌다 (WD-2017)")
  void upsert_secondActiveSameSlackId_throwsDuplicateKey() {
    long other = fx.createUser(prefix + "-other", null);
    upsertInA(binding(ChannelType.SLACK, wsA1, "USAME", "acc-1", "ACTIVE", now()));

    assertThatThrownBy(() -> upsertInA(slackLink(other, "USAME", now())))
        .isInstanceOf(DuplicateKeyException.class);
    assertThat(inA(() -> repository().findAllByExternalId(team1, "USAME")))
        .extracting(UserChannelBinding::userId)
        .containsExactly(user);
  }

  @Test
  @DisplayName("ACTIVE 가 아닌 연결과 다른 workspace 는 같은 Slack ID 를 가질 수 있다 (WD-2017)")
  void upsert_sameSlackIdAllowedWhenNotActiveOrOtherWorkspace() {
    long other = fx.createUser(prefix + "-other", null);
    upsertInA(binding(ChannelType.SLACK, wsA1, "USAME", "acc-1", "UNVERIFIED", now()));
    upsertInA(binding(ChannelType.SLACK, wsA2, "USAME", "acc-2", "ACTIVE", now()));
    upsertInA(slackLink(other, "USAME", now()));

    assertThat(inA(() -> repository().findAllByExternalId(team1, "USAME")))
        .extracting(UserChannelBinding::userId)
        .containsExactly(other);
  }

  @Test
  @DisplayName("revokeOthersByExternalId 는 남의 ACTIVE 연결만 REVOKED 로 바꾼다 (WD-2017)")
  void revokeOthersByExternalId_revokesOnlyOtherUsersActive() {
    long owner = fx.createUser(prefix + "-owner", null);
    upsertInA(slackLink(owner, "USAME", now()));
    // 내 행, 다른 workspace 의 같은 ID, 다른 ID 는 건드리지 않는다.
    upsertInA(binding(ChannelType.SLACK, wsA1, "USAME", "acc-1", "UNVERIFIED", now()));
    upsertInA(binding(ChannelType.SLACK, wsA2, "USAME", "acc-2", "ACTIVE", now()));
    long bystander = fx.createUser(prefix + "-bystander", null);
    upsertInA(slackLink(bystander, "UELSE", now()));

    // 다른 테넌트에서는 아무것도 바뀌지 않는다.
    assertThat(inB(() -> repository().revokeOthersByExternalId(wsA1, "USAME", user))).isZero();
    // 주인이 남기는 대상이면 바꿀 행이 없다.
    assertThat(inA(() -> repository().revokeOthersByExternalId(wsA1, "USAME", owner))).isZero();

    assertThat(inA(() -> repository().revokeOthersByExternalId(wsA1, "USAME", user))).isEqualTo(1);

    assertThat(inA(() -> repository().findByUser(owner)))
        .singleElement()
        .extracting(UserChannelBinding::status)
        .isEqualTo("REVOKED");
    assertThat(inA(() -> repository().findByUser(user)))
        .extracting(UserChannelBinding::status)
        .containsExactlyInAnyOrder("UNVERIFIED", "ACTIVE");
    assertThat(inA(() -> repository().findActive(bystander, ChannelType.SLACK))).isPresent();
  }

  @Test
  @DisplayName("binding 은 테넌트별로 격리된다 — 다른 테넌트에서는 보이지 않는다")
  void bindings_areTenantScoped() {
    upsertInA(binding(ChannelType.KAKAO, null, "k", "acc-k", "ACTIVE", now()));
    upsertInA(binding(ChannelType.SLACK, wsA1, "UEXT1", "acc-1", "ACTIVE", now()));

    assertThat(inB(() -> repository().findByUser(user))).isEmpty();
    assertThat(inB(() -> repository().findActive(user, ChannelType.KAKAO))).isEmpty();
    assertThat(inB(() -> repository().findAllByExternalId(team1, "UEXT1"))).isEmpty();

    // B 에서의 revoke 는 A 의 행에 영향이 없다.
    inB(
        () -> {
          repository().revoke(user, ChannelType.KAKAO, null);
          return null;
        });
    assertThat(inA(() -> repository().findActive(user, ChannelType.KAKAO))).isPresent();
  }

  /**
   * 유일 키는 테넌트를 포함한다(PG uk_user_channel(tenant_id, …)·Tibero CASE 함수 색인). B 의 upsert 는 RLS 로 A 의 행을
   * 못 보므로 같은 (user, SLACK, workspace) 라도 B 의 새 행이 되고 A 의 행은 그대로여야 한다.
   */
  @Test
  @DisplayName("다른 테넌트가 같은 (사용자, SLACK, workspace) 를 upsert 하면 그 테넌트의 새 행이 되고 원래 행은 그대로다")
  void upsert_sameKeyInOtherTenant_isNewRowThere() {
    upsertInA(binding(ChannelType.SLACK, wsA1, "UA", "acc-a", "ACTIVE", now()));
    inB(
        () -> {
          repository().upsert(binding(ChannelType.SLACK, wsA1, "UB", "acc-b", "ACTIVE", now()));
          return null;
        });

    List<UserChannelBinding> inTenantB = inB(() -> repository().findByUser(user));
    assertThat(inTenantB).hasSize(1);
    assertThat(inTenantB.get(0).accessTokenEnc()).isEqualTo("acc-b");
    assertThat(inTenantB.get(0).workspaceId()).isEqualTo(wsA1);

    List<UserChannelBinding> inTenantA = inA(() -> repository().findByUser(user));
    assertThat(inTenantA).hasSize(1);
    assertThat(inTenantA.get(0).accessTokenEnc()).as("A 의 행은 바뀌지 않는다").isEqualTo("acc-a");
    assertThat(inTenantA.get(0).externalUserId()).isEqualTo("UA");
  }
}
