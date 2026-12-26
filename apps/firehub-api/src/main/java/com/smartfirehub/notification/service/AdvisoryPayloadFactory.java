package com.smartfirehub.notification.service;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.repository.NotificationOutboxRepository.NotificationOutboxRow;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

/**
 * 외부 채널로 보내지 못해 앱 알림(CHAT)으로 대신할 때 보일 안내 메시지 생성. 쌓을 때의 강제 폴백(스펙 6장)과 발송 최종 실패가 함께 쓴다. 내부 사유 코드는
 * 사용자에게 뜻이 없으므로 한국어 사유와 할 일로 바꾼다(WD-2030).
 */
class AdvisoryPayloadFactory {

  /** 문구에 쓰는 채널 이름과 그 이름 뒤에 붙는 조사. */
  private record ChannelLabel(ChannelType type, String name, String particle) {}

  /** 안내에 나오는 순서. 입력 맵(EnumMap·Map.of)의 순서에 따라 문구가 흔들리지 않게 고정한다. */
  private static final List<ChannelLabel> CHANNELS =
      List.of(
          new ChannelLabel(ChannelType.KAKAO, "카카오톡", "으로"),
          new ChannelLabel(ChannelType.SLACK, "슬랙", "으로"),
          new ChannelLabel(ChannelType.EMAIL, "이메일", "로"));

  /** 비공개 생성자 — 유틸리티 클래스. */
  private AdvisoryPayloadFactory() {}

  /**
   * 채널별 실패 사유로 안내 본문을 만든다. 쌓는 시점의 강제 폴백과 발송 최종 실패가 같은 문구를 쓰도록 여기 한 곳에서 만든다.
   *
   * @param reasons 채널 → 내부 사유 코드(null 허용)
   */
  static Payload build(Map<ChannelType, String> reasons) {
    return new Payload(
        Payload.PayloadType.STANDARD,
        "🔔 알림 채널 안내",
        summary(reasons),
        List.of(new Payload.Section("연동/설정 변경", "채널 연동 또는 수신 설정을 변경하려면 설정 페이지에서 진행하세요.")),
        List.of(new Payload.Link("설정 페이지", "/settings/channels")),
        List.of(),
        Map.of(),
        Map.of());
  }

  /** 첫 문장 + 채널별 "채널: 사유 — 할 일". 알림함이 마크다운으로 그려 홑 줄바꿈은 합쳐지므로 빈 줄로 나눈다. */
  private static String summary(Map<ChannelType, String> reasons) {
    List<String> names = new ArrayList<>();
    List<String> lines = new ArrayList<>();
    String particle = "";
    for (ChannelLabel channel : CHANNELS) {
      // 사유가 null 이어도 채널은 알려야 하므로 값이 아니라 키로 고른다
      if (!reasons.containsKey(channel.type())) {
        continue;
      }
      names.add(channel.name());
      lines.add(channel.name() + ": " + describe(channel.type(), reasons.get(channel.type())));
      particle = channel.particle(); // 조사는 마지막 채널 이름을 따른다
    }
    // 호출자는 외부 채널 사유가 있을 때만 부른다. 그래도 비면 채널 이름 없는 깨진 문장 대신 사실만 말한다
    if (names.isEmpty()) {
      return "앱 알림으로 보냈습니다.";
    }
    String head = String.join("·", names) + particle + " 보내지 못해 앱 알림으로 보냈습니다.";
    return head + "\n\n" + String.join("\n\n", lines);
  }

  /**
   * 사유 코드를 "사유 — 할 일" 로 바꾼다. 모르는 코드와 null 은 일반 발송 실패로 안내한다.
   *
   * <p>Slack 의 TOKEN_EXPIRED 는 사용자 연결이 아니라 워크스페이스 봇 토큰이 끊긴 것이라(SlackChannel) 관리자만 고칠 수 있다 — 쌓을 때
   * 건너뛴 WORKSPACE_REVOKED 와 같은 문구로 안내한다(WD-2035).
   */
  private static String describe(ChannelType channel, String code) {
    if (channel == ChannelType.SLACK && "TOKEN_EXPIRED".equals(code)) {
      return describe(channel, "WORKSPACE_REVOKED");
    }
    return switch (code) {
      case "BINDING_REQUIRED", "BINDING_MISSING" -> "연결 없음 — 설정 > 알림 채널에서 연결";
      case "TOKEN_EXPIRED" -> "연결 만료 — 설정 > 알림 채널에서 다시 연결";
      case "WORKSPACE_REVOKED" -> "워크스페이스 연결 끊김 — 관리자에게 재연결 요청";
      case "OPTED_OUT" -> "수신 꺼짐 — 설정 > 알림 채널에서 수신 켜기";
      case "RECIPIENT_INVALID" -> "받는 주소 확인 필요 — 관리자에게 문의";
      case null, default -> "발송 실패 — 계속되면 관리자에게 문의";
    };
  }

  /** 안내를 담은 발송 대기 CHAT 행. 쌓을 때의 강제 폴백과 최종 실패 대체가 같은 모양을 쓰도록 여기 한 곳에서 만든다. */
  static NotificationOutboxRow row(
      String idempotencyKey,
      UUID correlationId,
      Long userId,
      Map<ChannelType, String> reasons,
      ObjectMapper objectMapper) {
    String json;
    try {
      json = objectMapper.writeValueAsString(build(reasons));
    } catch (JacksonException e) {
      throw new IllegalStateException("advisory serialize failed", e);
    }
    return new NotificationOutboxRow(
        null,
        idempotencyKey,
        correlationId,
        "CHANNEL_ADVISORY",
        null,
        ChannelType.CHAT,
        userId,
        null,
        null,
        null,
        json,
        "STANDARD",
        "PENDING",
        0,
        Instant.now());
  }
}
