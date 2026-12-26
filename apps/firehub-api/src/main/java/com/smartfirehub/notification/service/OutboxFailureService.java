package com.smartfirehub.notification.service;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.repository.NotificationOutboxRepository;
import com.smartfirehub.notification.repository.NotificationOutboxRepository.GroupRow;
import com.smartfirehub.notification.repository.NotificationOutboxRepository.NotificationOutboxRow;
import java.time.Instant;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

/**
 * outbox 행의 최종 실패를 기록하고, 같은 알림의 어느 채널도 닿지 못했으면 앱 알림(CHAT)과 안내를 한 번 대신 쌓는다(WD-2030).
 *
 * <p>"같은 알림" 의 정의는 {@link NotificationOutboxRepository#lockNotificationGroup} 참조. 실패 표시·판정·추가를 한
 * 트랜잭션에 묶어야 중간에 죽어도 알림이 빠지지 않고, 형제 채널이 동시에 실패해도 한 번만 보낸다. 호출자는 테넌트 컨텍스트 안에서 부른다.
 */
@Service
public class OutboxFailureService {

  private static final Logger log = LoggerFactory.getLogger(OutboxFailureService.class);

  private final NotificationOutboxRepository outboxRepo;
  private final IdempotencyKeyGenerator keyGen;
  private final ObjectMapper objectMapper;

  public OutboxFailureService(
      NotificationOutboxRepository outboxRepo,
      IdempotencyKeyGenerator keyGen,
      ObjectMapper objectMapper) {
    this.outboxRepo = outboxRepo;
    this.keyGen = keyGen;
    this.objectMapper = objectMapper;
  }

  /**
   * 행을 최종 실패로 표시하고 필요하면 대체 행을 쌓는다.
   *
   * @param claimId 이 행을 잡은 배치의 클레임 값. 행이 회수됐거나 다른 배치가 다시 잡았으면 아무것도 바꾸지 않는다
   * @return 대체 행을 쌓았으면 true — 호출자는 커밋 뒤에 워커를 깨운다
   */
  @Transactional
  public boolean recordPermanentFailure(
      NotificationOutboxRow row, String claimId, String reason, String error) {
    // 외부 주소 수신자는 앱 알림을 받을 수 없고, 앱 알림 자체의 실패는 대신 보낼 곳이 없다.
    if (row.recipientUserId() == null || row.channelType() == ChannelType.CHAT) {
      markFailed(row, claimId, reason, error);
      return false;
    }
    // 순서 고정: 잠금 → 표시 → 재조회. 표시를 먼저 하면 형제끼리 교착하고, 잠금 전에 읽으면 둘 다 "남은 채널 있음" 으로 본다.
    outboxRepo.lockNotificationGroup(row);
    // 그사이 회수된 행(대기 중이거나 다른 배치가 보내는 중·이미 보냄)이면 덮이지 않는다 — 대신 보낼지는 지금 주인이 정한다.
    if (!markFailed(row, claimId, reason, error)) {
      return false;
    }
    // 잠금을 기다리는 사이에 앞 트랜잭션이 넣은 행은 잠금 결과에 없다 — 판정은 새로 읽은 목록으로 한다.
    List<GroupRow> group = outboxRepo.findNotificationGroup(row);
    if (group.stream().anyMatch(OutboxFailureService::coversRecipient)) {
      return false;
    }

    List<GroupRow> failed =
        group.stream().filter(g -> "PERMANENT_FAILURE".equals(g.status())).toList();
    // 본문은 읽을 수 있는 것 중 메일이 아닌 것을 먼저 고른다 — 메일 본문은 메일 수신 판정으로 더 가려졌을 수 있다(WD-1459). 그다음은 id 순.
    Optional<GroupRow> source =
        failed.stream()
            .filter(g -> isReadable(g.payloadJson()))
            .min(
                Comparator.comparing((GroupRow g) -> g.channelType() == ChannelType.EMAIL)
                    .thenComparing(GroupRow::id));
    if (source.isEmpty()) {
      // 대신 실을 본문이 없으면 기록만 남긴다 — 운영에서 사라진 알림을 찾을 수 있게 로그를 남긴다.
      log.warn("outbox {} 최종 실패 — 읽을 수 있는 본문이 없어 앱 알림으로 대신 보내지 못한다", row.id());
      return false;
    }

    // 사유가 null 일 수 있어 toMap 대신 직접 담는다.
    Map<ChannelType, String> reasons = new EnumMap<>(ChannelType.class);
    failed.forEach(g -> reasons.put(g.channelType(), g.permanentFailureReason()));

    insertChatRow(row, source.get());
    UUID correlationId = source.get().correlationId();
    outboxRepo.insertIfAbsent(
        AdvisoryPayloadFactory.row(
            keyGen.generateAdvisory(correlationId, row.recipientUserId()),
            correlationId,
            row.recipientUserId(),
            reasons,
            objectMapper));
    return true;
  }

  /** 내 클레임이면 최종 실패로 표시한다. 아니면 늦은 결과를 버리고 흔적을 남긴다 — 같은 알림이 다시 발송된 까닭을 찾을 수 있게. */
  private boolean markFailed(
      NotificationOutboxRow row, String claimId, String reason, String error) {
    if (outboxRepo.markPermanentFailure(row.id(), claimId, reason, error) > 0) {
      return true;
    }
    log.warn("outbox {} 최종 실패 기록 생략 — 클레임이 회수됐다({})", row.id(), claimId);
    return false;
  }

  /** 앱 알림이 이미 있거나(상태 무관), 성공했거나 아직 시도 중인 채널이 있으면 대신 보낼 필요가 없다. */
  private static boolean coversRecipient(GroupRow g) {
    return g.channelType() == ChannelType.CHAT
        || switch (g.status()) {
          case "SENT", "PENDING", "SENDING" -> true;
          default -> false;
        };
  }

  /** 본문이 깨졌거나 없는 행은 앱 알림의 원본으로 쓸 수 없어 거른다. */
  private boolean isReadable(String payloadJson) {
    if (payloadJson == null) {
      return false;
    }
    try {
      return objectMapper.readValue(payloadJson, Payload.class) != null;
    } catch (JacksonException e) {
      return false;
    }
  }

  /**
   * 원래 본문을 그대로 담은 앱 알림 행. 원래 event_type·원천 id 를 유지해야 같은 묶음에 남아, 뒤에 실패하는 행(관리자 재투입 포함)이 "앱 알림 있음" 으로
   * 본다.
   */
  private void insertChatRow(NotificationOutboxRow failedRow, GroupRow source) {
    insert(
        keyGen.generate(
            source.correlationId(), ChannelType.CHAT, failedRow.recipientUserId(), null),
        source.correlationId(),
        failedRow.eventType(),
        failedRow.eventSourceId(),
        failedRow.recipientUserId(),
        source.payloadRefType(),
        source.payloadRefId(),
        source.payloadJson());
  }

  /** 바로 발송 대상이 되는 CHAT 대기 행을 넣는다. */
  private void insert(
      String key,
      UUID correlationId,
      String eventType,
      Long eventSourceId,
      Long userId,
      String payloadRefType,
      Long payloadRefId,
      String payloadJson) {
    outboxRepo.insertIfAbsent(
        new NotificationOutboxRow(
            null,
            key,
            correlationId,
            eventType,
            eventSourceId,
            ChannelType.CHAT,
            userId,
            null,
            payloadRefType,
            payloadRefId,
            payloadJson,
            "STANDARD",
            "PENDING",
            0,
            Instant.now()));
  }
}
