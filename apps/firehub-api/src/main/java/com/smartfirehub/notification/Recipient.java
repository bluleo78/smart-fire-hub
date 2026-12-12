package com.smartfirehub.notification;

import java.util.Set;

/**
 * 단일 수신자의 발송 요청 (사용자 또는 외부 주소 단위).
 *
 * @param suppressChatFallback 요청 채널이 모두 빠졌을 때(수신 거부·바인딩 없음) CHAT 강제 폴백을 하지 않는다 — 같은 사용자가 다른
 *     Recipient 로 이미 앱 알림을 받는 경우(WD-1459 — 메일 판정이 달라 EMAIL 만 떼어 낸 Recipient) 중복 알림·안내를 막는다
 */
public record Recipient(
    Long userId, // null = 외부 주소 직접 발송
    String externalAddressIfAny,
    Set<ChannelType> requestedChannels,
    boolean suppressChatFallback) {

  /** 기본 — 채널이 모두 빠지면 CHAT 으로 폴백한다. */
  public Recipient(Long userId, String externalAddressIfAny, Set<ChannelType> requestedChannels) {
    this(userId, externalAddressIfAny, requestedChannels, false);
  }
}
