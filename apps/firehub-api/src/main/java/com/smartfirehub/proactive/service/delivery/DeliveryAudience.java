package com.smartfirehub.proactive.service.delivery;

import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 한 번의 발송에서 「누구에게 리포트를 실어도 되는지」를 모은 판정 묶음(WD-1459).
 *
 * <p>왜 필요한가: 지금까지는 작업 소유자 한 명의 등급으로 모든 수신자를 한꺼번에 판정했다. 수신자가 소유자보다 낮은 등급이면 요약이 새고, 높은 등급이면 불필요하게
 * 가려진다. 그래서 수신자(사용자)마다 현재 등급으로 따로 판정하되, 소유자가 못 보는 리포트는 수신자가 볼 수 있어도 내보내지 않는다(소유자 판정이 상한).
 *
 * @param ownerUserId 작업 소유자 id. 소유자 판정이 VISIBLE 이 아니어서 수신자 판정이 필요 없을 때는 null
 * @param owner 소유자의 판정 — 사용자가 아닌 수신자(외부 메일 등)의 기본값이자 소유자 본인의 사용자 id 채널(CHAT 등) 판정이고, VISIBLE 이 아니면
 *     모두에게 적용되는 상한이다. 소유자 주소로 가는 메일은 {@code ownerEmail} 을 쓴다
 * @param recipients 사용자 id → 그 사용자의 판정. 키가 없는 사용자는 판정하지 못한 것으로 본다. 사용자 id 로 가는 채널(CHAT·Slack 등)이 쓰는
 *     개인 판정이다 — 메일 주소 공유를 합치지 않는다
 * @param emailRecipients 사용자 id → 그 사용자의 <b>메일 주소로</b> 보낼 때의 판정(WD-1459 리뷰 후속). 메일은 사용자가 아니라 주소로
 *     나가므로 그 주소를 함께 쓰는 다른 구성원 판정과 더 엄격한 쪽을 합친 값이다. null 이면 {@code recipients} 와 같다
 * @param ownerEmail 소유자의 메일 주소로 보낼 때의 판정 — 소유자 판정과 그 주소를 함께 쓰는 다른 구성원 판정 중 더 엄격한 쪽. null 이면 {@code
 *     owner} 와 같다
 * @param externalAddressUsers 외부 메일 주소({@link EmailDeliveryChannel#addressKey} 키) → 그 주소를 쓰는 테넌트
 *     구성원 id. 수신자로 고르지 않았어도 그 주소의 주인이 등록 사용자면 그 사람의 판정을 따르기 위해 쓴다. 이 id 들도 {@code recipients} 에 판정이
 *     들어 있어야 한다
 * @param externalLookupFailed 위 주소 → 구성원 조회가 실패했는가 — 그러면 외부 주소는 확인하지 못한 것이라 UNKNOWN 과 더 엄격한 쪽으로 닫는다
 */
public record DeliveryAudience(
    Long ownerUserId,
    ReportDeliveryAccess owner,
    Map<Long, ReportDeliveryAccess> recipients,
    Map<Long, ReportDeliveryAccess> emailRecipients,
    ReportDeliveryAccess ownerEmail,
    Map<String, List<Long>> externalAddressUsers,
    boolean externalLookupFailed) {

  /**
   * 맵을 방어적으로 복사한다 — 발송 중에 바뀌면 안 되고, null 이면 빈 맵으로 본다. 메일 판정({@code emailRecipients}·{@code
   * ownerEmail})이 없으면 주소 공유가 없는 것으로 보고 개인 판정을 그대로 쓴다.
   */
  public DeliveryAudience {
    recipients =
        recipients == null ? Map.of() : Collections.unmodifiableMap(new HashMap<>(recipients));
    emailRecipients =
        emailRecipients == null
            ? recipients
            : Collections.unmodifiableMap(new HashMap<>(emailRecipients));
    if (ownerEmail == null) {
      ownerEmail = owner;
    }
    externalAddressUsers =
        externalAddressUsers == null
            ? Map.of()
            : Collections.unmodifiableMap(new HashMap<>(externalAddressUsers));
  }

  /** 외부 주소와 겹치는 구성원이 없는(또는 따로 조회하지 않은) 판정 묶음 — 수신자 판정만 있는 경우의 단축. */
  public DeliveryAudience(
      Long ownerUserId, ReportDeliveryAccess owner, Map<Long, ReportDeliveryAccess> recipients) {
    this(ownerUserId, owner, recipients, null, null, Map.of(), false);
  }

  /** 메일 주소 공유를 합치지 않은(메일 판정 = 개인 판정) 판정 묶음 — 외부 주소 구성원만 따로 조회한 경우의 단축. */
  public DeliveryAudience(
      Long ownerUserId,
      ReportDeliveryAccess owner,
      Map<Long, ReportDeliveryAccess> recipients,
      Map<String, List<Long>> externalAddressUsers,
      boolean externalLookupFailed) {
    this(ownerUserId, owner, recipients, null, null, externalAddressUsers, externalLookupFailed);
  }

  /**
   * 소유자 판정이 VISIBLE 이 아닐 때의 단축 — 수신자 판정 없이 모두에게 소유자 판정을 쓴다.
   *
   * <p>왜 VISIBLE 을 막나: VISIBLE 이면 수신자별 판정이 있어야 하는데 이 단축은 수신자 맵이 비어 모두 UNKNOWN 이 되어 잘못 숨긴다. 호출 실수를
   * 바로 드러낸다.
   */
  public static DeliveryAudience ofOwner(ReportDeliveryAccess owner) {
    if (owner.visible()) {
      throw new IllegalArgumentException("소유자 판정이 VISIBLE 이면 수신자별 판정이 필요하다 — ofOwner 를 쓸 수 없다");
    }
    return new DeliveryAudience(null, owner, Map.of(), null, null, Map.of(), false);
  }

  /**
   * 사용자 한 명에게 적용할 판정.
   *
   * <p>소유자가 못 보면 그대로 소유자 판정, 소유자 본인이면 소유자 판정, 그 밖에 판정이 없는 사용자는 UNKNOWN(fail-closed — 확인 못 한 사람에게는
   * 싣지 않는다).
   */
  public ReportDeliveryAccess forUser(Long userId) {
    if (!owner.visible()) {
      return owner;
    }
    if (userId != null && userId.equals(ownerUserId)) {
      return owner;
    }
    ReportDeliveryAccess access = userId == null ? null : recipients.get(userId);
    return access != null ? access : ReportDeliveryAccess.UNKNOWN;
  }

  /**
   * 사용자 한 명의 <b>메일 주소로</b> 보낼 때의 판정(WD-1459 리뷰 후속).
   *
   * <p>왜 {@link #forUser} 와 따로 두나: 메일은 주소로 나가 그 주소를 함께 쓰는 낮은 등급 구성원도 읽는다 — 그래서 주소를 공유하는 모두의 판정 중 가장
   * 엄격한 쪽을 쓴다. 반면 CHAT 처럼 사용자 id 로 가는 채널은 본인만 보므로 이 합친 판정으로 가리면 볼 수 있는 사람까지 가려진다. 소유자가 못 보면 소유자 판정,
   * 소유자 본인이면 {@code ownerEmail}, 판정이 없는 사용자는 UNKNOWN(fail-closed)이다.
   */
  public ReportDeliveryAccess forEmailUser(Long userId) {
    if (!owner.visible()) {
      return owner;
    }
    if (userId != null && userId.equals(ownerUserId)) {
      return ownerEmail;
    }
    ReportDeliveryAccess access = userId == null ? null : emailRecipients.get(userId);
    return access != null ? access : ReportDeliveryAccess.UNKNOWN;
  }

  /**
   * 외부 메일 주소 한 곳에 적용할 판정.
   *
   * <p>외부 주소는 개인 등급이 없어 소유자 판정이 기본이다(소유자가 직접 외부로 보내기로 한 것). 단 그 주소가 테넌트 구성원의 메일 주소와 같으면(대소문자·공백 무시)
   * 같은 사람이므로 그 구성원 판정과 더 엄격한 쪽을 따른다 — 수신자로 고르지 않았어도 마찬가지다. 그렇지 않으면 낮은 등급 구성원의 주소를 외부 칸에 적는 것만으로 원문이
   * 간다. 구성원 조회에 실패했으면 UNKNOWN 과 더 엄격한 쪽으로 닫는다.
   */
  public ReportDeliveryAccess forExternal(String address) {
    ReportDeliveryAccess access = owner;
    if (!access.visible()) {
      return access;
    }
    if (externalLookupFailed) {
      return access.stricter(ReportDeliveryAccess.UNKNOWN);
    }
    if (address == null || address.isBlank()) {
      return access;
    }
    for (Long userId :
        externalAddressUsers.getOrDefault(EmailDeliveryChannel.addressKey(address), List.of())) {
      access = access.stricter(forUser(userId));
    }
    return access;
  }
}
