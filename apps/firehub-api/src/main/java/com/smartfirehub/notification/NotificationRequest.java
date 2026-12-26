package com.smartfirehub.notification;

import java.util.List;
import java.util.UUID;

/** 도메인이 NotificationDispatcher.enqueue로 전달하는 요청. */
public record NotificationRequest(
    String eventType,
    // 한 번의 발생마다 고유해야 한다(실행 id 등) — 최종 실패 때 "같은 알림" 을 이 값으로 묶는다(WD-2030)
    Long eventSourceId,
    Long createdByUserId,
    UUID correlationId, // null이면 enqueue가 자동 생성
    Payload standardPayload,
    PayloadRef payloadRef, // 참조 발송 시 (entity join 렌더), null이면 payload 직접 사용
    List<Recipient> recipients) {
  public record PayloadRef(String type, long id) {}
}
