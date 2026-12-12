package com.smartfirehub.proactive.service;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.NotificationRequest;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.service.delivery.DeliveryAudience;
import com.smartfirehub.proactive.service.delivery.EmailDeliveryChannel;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccess;
import com.smartfirehub.proactive.util.ProactiveConfigParser;
import com.smartfirehub.proactive.util.ProactiveConfigParser.ChannelConfig;
import com.smartfirehub.user.dto.UserResponse;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.UnaryOperator;

/**
 * ProactiveJob 실행 결과를 NotificationDispatcher가 받는 {@link NotificationRequest}로 변환.
 *
 * <p>config.channels(구·신 형식 모두 호환)를 순회하며 수신자별로 펼친다. 같은 사용자가 여러 채널로 지정되면 한 Recipient에 채널 집합을 묶어
 * outbox 행 수를 줄인다(멱등성 키 기반 중복 방지는 Dispatcher가 처리).
 *
 * <p>수신자별 열람 등급(WD-1459): 수신자를 판정(VISIBLE·BLOCKED·UNKNOWN)별로 묶어 묶음마다 그 판정의 payload 로 요청을 하나씩 만든다.
 * outbox 행에는 payload 가 요청 단위로 저장되므로, 한 요청에 서로 다른 등급의 수신자를 섞으면 낮은 등급 수신자에게 원문이 새거나 높은 등급 수신자가 불필요하게
 * 가려진다.
 *
 * <p>받을 수 있는 수신자(WD-1469): 정지·제거된 구성원과 비활성 계정에게 리포트가 나가지 않도록, 호출자가 넘긴 필터로 "지금 받을 수 있는" 사용자만 수신자로
 * 만든다 — 직접 발송 경로(채널별 {@code ActiveRecipientResolver#activeUsers})와 같은 기준이다. 판정별로 묶기 전에 거르므로 걸러진
 * 사용자는 어느 묶음에도 들어가지 않고, 받을 사람이 모두 걸러지면 요청도 없다. 저장된 config 의 id 는 건드리지 않는다. 외부 이메일 주소는 사용자가 아니므로 이
 * 필터 대상이 아니다.
 */
public final class ProactiveJobNotificationMapper {

  private ProactiveJobNotificationMapper() {}

  /**
   * 한 번의 조회 결과(WD-1472): 지금 받을 수 있는 사용자 id 집합과, 그중 메일 주소가 있는 사용자의 주소 키(id → {@link
   * EmailDeliveryChannel#addressKey}). 받을 수 있는 사용자 거르기와 외부 주소 중복 거르기가 같은 조회 결과를 공유한다.
   */
  private record ActiveLookup(Set<Long> receivableIds, Map<Long, String> addressKeys) {}

  /**
   * 실행 결과를 수신자 판정별 알림 요청 목록으로 변환한다.
   *
   * <p>수신자 펼치기(사용자별 채널 집합 + 외부 메일)는 그대로 두고, 펼친 수신자를 판정별로 묶는다 — 사용자는 {@link
   * DeliveryAudience#forUser}(EMAIL 채널은 {@link DeliveryAudience#forEmailUser} — 둘이 다르면 그 사용자를 EMAIL
   * 만 가진 Recipient 와 나머지 채널의 Recipient 로 나눈다), 외부 주소는 {@link
   * DeliveryAudience#forExternal(String)}(주소가 테넌트 구성원의 메일 주소와 같으면 그 구성원 판정과 더 엄격한 쪽 — 수신자로 고르지 않았어도
   * 같다). 묶음 순서는 처음 나온 순서(사용자 먼저, 외부 나중)이고, 한 사용자가 여러 채널을 골라도 (메일 판정이 다르지 않으면) 한 Recipient 라 한 요청에
   * 남는다. 소유자가 못 열면 모두 같은 판정이라 요청 하나로 나온다. 수신자가 없으면 빈 목록.
   *
   * <p>(WD-1472) 주소 해석 함수가 없는 형태라 등록 수신자 주소와 같은 외부 주소는 거르지 않는다 — 실제 발송 경로는 {@link
   * #toRequestsByActiveUsers} 를 쓴다. 필터 조회는 설정 전체에 대해 한 번만 하며, 실패하면 예외를 그대로 전파한다(fail-closed — 정지
   * 여부를 모르는 사람에게 보내지 않는다).
   *
   * @param receivableUsers 사용자 id 목록(설정 순서, 중복 없음)을 받아 그중 지금 받을 수 있는 id 만 돌려주는 필터(WD-1469). 설정 전체에
   *     대해 정확히 한 번 호출되며 null 일 수 없다 — 거르지 않은 호출이 생기지 않게 필수 인자로 둔다
   * @return 판정 묶음마다 하나씩의 요청(수신자가 없으면 빈 목록)
   */
  public static List<NotificationRequest> toRequests(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience,
      UnaryOperator<List<Long>> receivableUsers) {
    Objects.requireNonNull(receivableUsers, "receivableUsers");
    return build(
        job,
        executionId,
        result,
        audience,
        ids -> new ActiveLookup(Set.copyOf(receivableUsers.apply(ids)), Map.of()));
  }

  /**
   * 한 번의 사용자 조회로 받을 수 있는 사용자 거르기(WD-1469)와 등록 수신자와 같은 외부 메일 주소 거르기(WD-1463)를 함께 한다(WD-1472).
   *
   * <p>직접 발송 경로(WD-299)는 등록 수신자 주소와 같은 외부 주소를 한 사람으로 본다. 아웃박스 경로도 같게 해 같은 리포트가 두 번 가지 않게 한다. 판정별로
   * 묶기 전에 거르므로 걸러진 주소는 어느 묶음에도 들어가지 않는다. 메일 수신을 끈(opt-out) 사용자의 주소도 거른다 — 그 사용자는 다른 채널로 받으므로 외부 칸으로
   * 수신 거부를 우회하지 않게 한다. 정지·제거 사용자는 {@code activeUsers} 가 돌려주지 않아 수신자에서 빠지고 그 주소는 외부 수신자로 남는다.
   *
   * <p>조회는 설정 전체에 대해 정확히 한 번(수신 사용자·외부 주소 유무와 무관) 불린다. 조회가 실패하면 예외를 그대로 전파한다 — fail-closed: 정지 여부를
   * 모르는 사람에게 보내지 않으므로 호출자가 요청 생성 실패로 다뤄야 한다.
   *
   * @param activeUsers 사용자 id 목록(설정 순서, 중복 없음) → 지금 받을 수 있는 사용자(주소 포함). null 일 수 없다
   */
  public static List<NotificationRequest> toRequestsByActiveUsers(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience,
      Function<List<Long>, List<UserResponse>> activeUsers) {
    Objects.requireNonNull(activeUsers, "activeUsers");
    return build(
        job,
        executionId,
        result,
        audience,
        ids -> {
          List<UserResponse> users = activeUsers.apply(ids);
          Set<Long> receivableIds = new HashSet<>();
          Map<Long, String> addressKeys = new HashMap<>();
          for (UserResponse u : users) {
            receivableIds.add(u.id());
            // 메일 주소가 없는 사용자는 주소 키가 없다 — 외부 주소와 대조할 대상이 아니다
            if (u.email() != null && !u.email().isBlank()) {
              addressKeys.put(u.id(), EmailDeliveryChannel.addressKey(u.email()));
            }
          }
          return new ActiveLookup(receivableIds, addressKeys);
        });
  }

  /**
   * 요청 목록을 만드는 공통 본문. {@code lookup} 은 userChannels 가 다 채워진 뒤 사용자 id 목록(설정 순서, 중복 없음)으로 정확히 한 번
   * 불리고, 그 결과로 받을 수 없는 사용자와 등록 수신자와 같은 외부 주소를 거른다(WD-1472).
   */
  private static List<NotificationRequest> build(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience,
      Function<List<Long>, ActiveLookup> lookup) {
    // 채널 설정 파싱 → 사용자별로 수신 채널 집합 묶기
    List<ChannelConfig> configs = ProactiveConfigParser.parseChannels(job.config());

    // userId → 이 사용자에게 보낼 채널들의 집합
    Map<Long, EnumSet<ChannelType>> userChannels = new LinkedHashMap<>();
    // 외부 이메일 주소 (user id 없이 발송)
    List<Recipient> externalRecipients = new ArrayList<>();
    // EMAIL 채널로 받는 등록 사용자 id — 이들의 주소와 같은 외부 주소를 뒤에서 걸러 낸다
    Set<Long> emailUserIds = new LinkedHashSet<>();

    for (ChannelConfig cfg : configs) {
      ChannelType channelType = mapChannelType(cfg.type());
      if (channelType == null) continue; // 알 수 없는 타입은 skip

      // 수신자 사용자들
      List<Long> userIds = cfg.recipientUserIds();
      if (userIds == null || userIds.isEmpty()) {
        // 미지정이면 job 생성자 본인 — 단, EMAIL 채널에 외부 주소를 적어 두었으면 그 주소만 받는다.
        // 직접 발송 경로(EmailDeliveryChannel)는 등록 사용자를 비우고 외부 주소만 적으면 작업 주인에게 보내지 않는데,
        // 아웃박스 경로가 주인을 한 통 더 보내 두 경로 규칙이 갈렸다(WD-1466). 판정은 채널마다 따로 한다.
        // 직접 경로처럼 걸러내기 전의 원 목록으로 판정한다 — 공백뿐인 주소도 「적어 둔 것」이라 주인 기본값이 붙지 않는다.
        boolean externalListed =
            channelType == ChannelType.EMAIL
                && cfg.recipientEmails() != null
                && !cfg.recipientEmails().isEmpty();
        userIds = externalListed ? List.of() : List.of(job.userId());
      }
      for (Long uid : userIds) {
        userChannels.computeIfAbsent(uid, k -> EnumSet.noneOf(ChannelType.class)).add(channelType);
        if (channelType == ChannelType.EMAIL) emailUserIds.add(uid);
      }

      // 외부 이메일 (EMAIL 채널에만 해당)
      if (channelType == ChannelType.EMAIL && cfg.recipientEmails() != null) {
        // 대소문자만 다른 같은 주소는 한 사람이다 — 같은 리포트를 두 번 보내지 않는다(WD-299)
        for (String email : EmailDeliveryChannel.distinctAddresses(cfg.recipientEmails())) {
          externalRecipients.add(new Recipient(null, email, EnumSet.of(ChannelType.EMAIL)));
        }
      }
    }

    // 사용자 조회는 외부 주소 유무와 무관하게 정확히 한 번 — 받을 수 있는 사용자와 주소 키를 함께 얻는다(WD-1472).
    // 설정 순서를 따르도록 userChannels(LinkedHashMap)의 키를 그대로 넘긴다. 조회 실패는 예외 그대로 전파(fail-closed).
    ActiveLookup active = lookup.apply(new ArrayList<>(userChannels.keySet()));
    Set<Long> receivable = active.receivableIds();

    // 등록 사용자 주소와 같은 외부 이메일은 한 사람이다 — 판정별로 묶기 전에 걸러 같은 리포트가 두 번 가지 않게 한다(WD-1463).
    // (WD-1472) 외부 주소도 같은 addressKey(공백·대소문자 정규화)로 대조한다. EMAIL 로 받는 등록 사용자의 주소만 대상이다.
    if (!externalRecipients.isEmpty() && !emailUserIds.isEmpty()) {
      Set<String> registered = new HashSet<>();
      for (Long uid : emailUserIds) {
        String key = active.addressKeys().get(uid);
        if (key != null) registered.add(key);
      }
      externalRecipients.removeIf(
          r ->
              r.externalAddressIfAny() != null
                  && registered.contains(
                      EmailDeliveryChannel.addressKey(r.externalAddressIfAny())));
    }

    // 수신자를 판정별로 묶는다(등장 순서 유지). 판정이 같은 수신자만 한 payload·한 요청을 공유한다.
    Map<ReportDeliveryAccess, List<Recipient>> byAccess = new LinkedHashMap<>();
    for (var entry : userChannels.entrySet()) {
      Long userId = entry.getKey();
      if (!receivable.contains(userId)) continue; // 받을 수 없는 사용자는 어느 채널로도 보내지 않는다(WD-1469)
      EnumSet<ChannelType> channels = entry.getValue();
      ReportDeliveryAccess personal = audience.forUser(userId);
      // 메일은 주소로 나가 같은 주소를 쓰는 구성원 판정까지 합친 메일 판정을 쓴다(WD-1459 리뷰 후속). 그 판정이 개인 판정과 다르면 EMAIL 만
      // 떼어 따로 묶는다 — 한 Recipient 에 두면 CHAT 등 사용자 id 채널까지 메일 판정으로 가려지거나, 메일에 원문이 실린다.
      // EMAIL 만 받는 사용자는 나눌 것이 없으므로 메일 판정 하나로 묶는다(CHAT 폴백도 지금처럼 — 더 엄격한 메일 판정 payload 로).
      if (channels.contains(ChannelType.EMAIL)) {
        ReportDeliveryAccess email = audience.forEmailUser(userId);
        EnumSet<ChannelType> rest = EnumSet.copyOf(channels);
        rest.remove(ChannelType.EMAIL);
        if (rest.isEmpty()) {
          byAccess
              .computeIfAbsent(email, k -> new ArrayList<>())
              .add(new Recipient(userId, null, (Set<ChannelType>) channels));
          continue;
        }
        if (email != personal) {
          byAccess
              .computeIfAbsent(personal, k -> new ArrayList<>())
              .add(new Recipient(userId, null, (Set<ChannelType>) rest));
          // 떼어 낸 EMAIL 은 CHAT 폴백을 막는다: 메일 수신 거부·바인딩 없음으로 EMAIL 이 빠지면 라우팅이 CHAT 을 강제하는데, 이 사용자는 이미
          // 나머지 채널 Recipient 로 받으므로 가린 payload 의 중복 앱 알림·안내가 생긴다.
          byAccess
              .computeIfAbsent(email, k -> new ArrayList<>())
              .add(new Recipient(userId, null, EnumSet.of(ChannelType.EMAIL), true));
          continue;
        }
      }
      byAccess
          .computeIfAbsent(personal, k -> new ArrayList<>())
          .add(new Recipient(userId, null, (Set<ChannelType>) channels));
    }
    for (Recipient recipient : externalRecipients) {
      byAccess
          .computeIfAbsent(
              audience.forExternal(recipient.externalAddressIfAny()), k -> new ArrayList<>())
          .add(recipient);
    }

    List<NotificationRequest> requests = new ArrayList<>();
    for (var group : byAccess.entrySet()) {
      Payload payload = buildPayload(job, executionId, result, group.getKey());
      requests.add(
          new NotificationRequest(
              "PROACTIVE_RESULT",
              executionId,
              job.userId(),
              null, // dispatcher가 요청마다 correlation UUID 를 새로 생성 — 묶음끼리 멱등성 키가 겹치지 않는다
              payload,
              new NotificationRequest.PayloadRef("PROACTIVE_EXECUTION", executionId),
              group.getValue()));
    }
    return requests;
  }

  /** 채널 타입 문자열 → enum. 알 수 없는 타입이면 null. */
  private static ChannelType mapChannelType(String type) {
    if (type == null) return null;
    try {
      return ChannelType.valueOf(type.toUpperCase(Locale.ROOT));
    } catch (IllegalArgumentException e) {
      return null;
    }
  }

  /** Proactive 결과를 Standard Payload로 변환. metadata에 execution/job 정보를 싣는다. */
  private static Payload buildPayload(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      ReportDeliveryAccess access) {
    String title = access.reportTitle(result, job.name());
    // 열 수 없는 리포트(WD-1423)는 모든 수신 채널이 같은 payload 를 쓰므로 여기서 한 번에 요약을 짧은 안내로 바꾼다 — 아웃박스에 저장되는
    // 시점에 원문(경고 줄 포함)이 남지 않는다.
    String summary = access.summaryOr(result.notificationSummary());

    Map<String, Object> metadata = new HashMap<>();
    metadata.put("executionId", executionId);
    metadata.put("jobId", job.id());
    metadata.put("jobName", job.name());
    metadata.put("messageType", "REPORT");

    return new Payload(
        Payload.PayloadType.STANDARD,
        title,
        summary == null ? "" : summary,
        List.of(),
        List.of(),
        List.of(),
        metadata,
        Map.of());
  }
}
