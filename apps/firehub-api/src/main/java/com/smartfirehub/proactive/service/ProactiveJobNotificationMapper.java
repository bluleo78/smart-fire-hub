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
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * ProactiveJob 실행 결과를 NotificationDispatcher가 받는 {@link NotificationRequest}로 변환.
 *
 * <p>config.channels(구·신 형식 모두 호환)를 순회하며 수신자별로 펼친다. 같은 사용자가 여러 채널로 지정되면 한 Recipient에 채널 집합을 묶어
 * outbox 행 수를 줄인다(멱등성 키 기반 중복 방지는 Dispatcher가 처리).
 *
 * <p>수신자별 열람 등급(WD-1459): 수신자를 판정(VISIBLE·BLOCKED·UNKNOWN)별로 묶어 묶음마다 그 판정의 payload 로 요청을 하나씩 만든다.
 * outbox 행에는 payload 가 요청 단위로 저장되므로, 한 요청에 서로 다른 등급의 수신자를 섞으면 낮은 등급 수신자에게 원문이 새거나 높은 등급 수신자가 불필요하게
 * 가려진다.
 */
public final class ProactiveJobNotificationMapper {

  private ProactiveJobNotificationMapper() {}

  /**
   * 실행 결과를 수신자 판정별 알림 요청 목록으로 변환한다.
   *
   * <p>수신자 펼치기(사용자별 채널 집합 + 외부 메일)는 그대로 두고, 펼친 수신자를 판정별로 묶는다 — 사용자는 {@link
   * DeliveryAudience#forUser}, 외부 주소는 {@link DeliveryAudience#forExternal(String)}(주소가 테넌트 구성원의 메일
   * 주소와 같으면 그 구성원 판정과 더 엄격한 쪽 — 수신자로 고르지 않았어도 같다). 묶음 순서는 처음 나온 순서(사용자 먼저, 외부 나중)이고, 한 사용자가 여러 채널을
   * 골라도 한 Recipient 라 한 요청에 남는다. 소유자가 못 열면 모두 같은 판정이라 요청 하나로 나온다. 수신자가 없으면 빈 목록.
   *
   * @return 판정 묶음마다 하나씩의 요청(수신자가 없으면 빈 목록)
   */
  public static List<NotificationRequest> toRequests(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience) {
    // 채널 설정 파싱 → 사용자별로 수신 채널 집합 묶기
    List<ChannelConfig> configs = ProactiveConfigParser.parseChannels(job.config());

    // userId → 이 사용자에게 보낼 채널들의 집합
    Map<Long, EnumSet<ChannelType>> userChannels = new LinkedHashMap<>();
    // 외부 이메일 주소 (user id 없이 발송)
    List<Recipient> externalRecipients = new ArrayList<>();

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
      }

      // 외부 이메일 (EMAIL 채널에만 해당)
      if (channelType == ChannelType.EMAIL && cfg.recipientEmails() != null) {
        // 대소문자만 다른 같은 주소는 한 사람이다 — 같은 리포트를 두 번 보내지 않는다(WD-299)
        for (String email : EmailDeliveryChannel.distinctAddresses(cfg.recipientEmails())) {
          externalRecipients.add(new Recipient(null, email, EnumSet.of(ChannelType.EMAIL)));
        }
      }
    }

    List<Recipient> recipients = new ArrayList<>();
    for (var entry : userChannels.entrySet()) {
      recipients.add(new Recipient(entry.getKey(), null, (Set<ChannelType>) entry.getValue()));
    }
    recipients.addAll(externalRecipients);

    // 수신자를 판정별로 묶는다(등장 순서 유지). 판정이 같은 수신자만 한 payload·한 요청을 공유한다.
    Map<ReportDeliveryAccess, List<Recipient>> byAccess = new LinkedHashMap<>();
    for (Recipient recipient : recipients) {
      ReportDeliveryAccess access =
          recipient.userId() != null
              ? audience.forUser(recipient.userId())
              : audience.forExternal(recipient.externalAddressIfAny());
      byAccess.computeIfAbsent(access, k -> new ArrayList<>()).add(recipient);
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
