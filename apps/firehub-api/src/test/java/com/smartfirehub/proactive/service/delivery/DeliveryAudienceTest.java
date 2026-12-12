package com.smartfirehub.proactive.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * WD-1459: 수신자별 발송 판정 묶음(DeliveryAudience) — 주인이 막히면 모두 주인 판정, 주인이 열려 있으면 수신자 개인 판정, 맵에 없는 사용자는
 * UNKNOWN(fail-closed)이다.
 */
class DeliveryAudienceTest {

  private static final Long OWNER_ID = 7L;
  private static final Long RECIPIENT_ID = 8L;

  @Test
  void forUser_ownerBlocked_returnsOwnerEvenIfRecipientVisible() {
    DeliveryAudience audience =
        new DeliveryAudience(
            OWNER_ID,
            ReportDeliveryAccess.BLOCKED,
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.VISIBLE));

    assertThat(audience.forUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  @Test
  void forUser_ownerVisible_usesRecipientAccess() {
    DeliveryAudience audience =
        new DeliveryAudience(
            OWNER_ID,
            ReportDeliveryAccess.VISIBLE,
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.BLOCKED, 9L, ReportDeliveryAccess.VISIBLE));

    assertThat(audience.forUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.forUser(9L)).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  @Test
  void forUser_missingNonOwnerRecipient_isUnknown() {
    DeliveryAudience audience =
        new DeliveryAudience(OWNER_ID, ReportDeliveryAccess.VISIBLE, Map.of());

    assertThat(audience.forUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
    assertThat(audience.forUser(null)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  @Test
  void forUser_ownerId_usesOwnerAccess() {
    DeliveryAudience audience =
        new DeliveryAudience(OWNER_ID, ReportDeliveryAccess.VISIBLE, Map.of());

    assertThat(audience.forUser(OWNER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  @Test
  void forExternal_isOwner() {
    assertThat(
            new DeliveryAudience(
                    OWNER_ID,
                    ReportDeliveryAccess.VISIBLE,
                    Map.of(RECIPIENT_ID, ReportDeliveryAccess.BLOCKED))
                .forExternal("ext@example.com"))
        .isEqualTo(ReportDeliveryAccess.VISIBLE);
    assertThat(DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN).forExternal("e@x.com"))
        .isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  /** 외부 주소가 구성원 주소와 같으면(대소문자·공백 무시) 그 구성원 판정과 더 엄격한 쪽 — 수신자가 아니어도 같다. */
  @Test
  void forExternal_addressOfBlockedMember_followsMember() {
    DeliveryAudience audience =
        new DeliveryAudience(
            OWNER_ID,
            ReportDeliveryAccess.VISIBLE,
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.BLOCKED),
            Map.of("b@x.com", List.of(RECIPIENT_ID)),
            false);

    assertThat(audience.forExternal("  B@X.com ")).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.forExternal("other@x.com")).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  /** 주소의 구성원에게 판정이 없으면(맵 누락) UNKNOWN 으로 닫는다. */
  @Test
  void forExternal_memberWithoutVerdict_unknown() {
    DeliveryAudience audience =
        new DeliveryAudience(
            OWNER_ID,
            ReportDeliveryAccess.VISIBLE,
            Map.of(),
            Map.of("b@x.com", List.of(RECIPIENT_ID)),
            false);

    assertThat(audience.forExternal("b@x.com")).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  /** 주소 → 구성원 조회가 실패했으면 모든 외부 주소를 UNKNOWN 으로 닫는다. */
  @Test
  void forExternal_lookupFailed_unknown() {
    DeliveryAudience audience =
        new DeliveryAudience(OWNER_ID, ReportDeliveryAccess.VISIBLE, Map.of(), Map.of(), true);

    assertThat(audience.forExternal("ext@x.com")).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  // ── forEmailUser(WD-1459 리뷰 후속): 메일 주소 공유를 합친 메일 판정 ──────────────

  private static DeliveryAudience withEmailVerdicts(
      Map<Long, ReportDeliveryAccess> recipients,
      Map<Long, ReportDeliveryAccess> emailRecipients,
      ReportDeliveryAccess ownerEmail) {
    return new DeliveryAudience(
        OWNER_ID,
        ReportDeliveryAccess.VISIBLE,
        recipients,
        emailRecipients,
        ownerEmail,
        Map.of(),
        false);
  }

  /** 소유자가 못 보면 메일 판정도 소유자 판정이다 — 메일 판정 맵을 보지 않는다. */
  @Test
  void forEmailUser_ownerNotVisible_returnsOwner() {
    DeliveryAudience audience =
        new DeliveryAudience(
            OWNER_ID,
            ReportDeliveryAccess.BLOCKED,
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.VISIBLE),
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.VISIBLE),
            ReportDeliveryAccess.VISIBLE,
            Map.of(),
            false);

    assertThat(audience.forEmailUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.forEmailUser(OWNER_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  /** 소유자 본인의 메일은 ownerEmail(주소를 함께 쓰는 구성원과 합친 값)이고, 소유자 개인 판정(CHAT)은 그대로다. */
  @Test
  void forEmailUser_ownerId_usesOwnerEmail_forUserKeepsOwner() {
    DeliveryAudience audience = withEmailVerdicts(Map.of(), Map.of(), ReportDeliveryAccess.BLOCKED);

    assertThat(audience.forEmailUser(OWNER_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.forUser(OWNER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  /** 등록 수신자의 메일은 합친 메일 판정을 쓰고, 사용자 id 채널(forUser)은 개인 판정 그대로다. */
  @Test
  void forEmailUser_foldedRecipient_usesEmailVerdict_forUserKeepsPersonal() {
    DeliveryAudience audience =
        withEmailVerdicts(
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.VISIBLE),
            Map.of(RECIPIENT_ID, ReportDeliveryAccess.BLOCKED),
            null);

    assertThat(audience.forEmailUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(audience.forUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  /** 메일 판정이 없는 사용자는 forUser 와 같이 UNKNOWN(fail-closed)이다. */
  @Test
  void forEmailUser_missing_isUnknown() {
    DeliveryAudience audience =
        withEmailVerdicts(Map.of(RECIPIENT_ID, ReportDeliveryAccess.VISIBLE), Map.of(), null);

    assertThat(audience.forEmailUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
    assertThat(audience.forEmailUser(null)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  /** 메일 판정을 주지 않으면(null·짧은 생성자) 개인 판정·소유자 판정을 그대로 쓴다. */
  @Test
  void forEmailUser_defaultsToPersonalVerdicts() {
    Map<Long, ReportDeliveryAccess> recipients =
        Map.of(RECIPIENT_ID, ReportDeliveryAccess.BLOCKED, 9L, ReportDeliveryAccess.VISIBLE);
    DeliveryAudience nulls = withEmailVerdicts(recipients, null, null);
    DeliveryAudience shortCtor =
        new DeliveryAudience(OWNER_ID, ReportDeliveryAccess.VISIBLE, recipients);
    DeliveryAudience fiveArg =
        new DeliveryAudience(OWNER_ID, ReportDeliveryAccess.VISIBLE, recipients, Map.of(), false);

    for (DeliveryAudience audience : List.of(nulls, shortCtor, fiveArg)) {
      assertThat(audience.emailRecipients()).isEqualTo(recipients);
      assertThat(audience.ownerEmail()).isEqualTo(ReportDeliveryAccess.VISIBLE);
      assertThat(audience.forEmailUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
      assertThat(audience.forEmailUser(9L)).isEqualTo(ReportDeliveryAccess.VISIBLE);
      assertThat(audience.forEmailUser(OWNER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
    }
    assertThat(nulls).isEqualTo(shortCtor).isEqualTo(fiveArg);
  }

  @Test
  void ofOwner_nonVisible_everyoneGetsOwnerAccess() {
    DeliveryAudience audience = DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED);

    assertThat(audience.ownerUserId()).isNull();
    assertThat(audience.recipients()).isEmpty();
    assertThat(audience.forUser(RECIPIENT_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  @Test
  void ofOwner_visible_throws() {
    assertThatThrownBy(() -> DeliveryAudience.ofOwner(ReportDeliveryAccess.VISIBLE))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
