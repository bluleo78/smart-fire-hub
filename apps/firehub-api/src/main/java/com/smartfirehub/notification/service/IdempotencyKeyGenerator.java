package com.smartfirehub.notification.service;

import com.smartfirehub.notification.ChannelType;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * correlationId + channel + recipient(userId 또는 'ext:<정규화 주소>', 주소 없으면 'ext') 기반 SHA-256 멱등성 키 생성.
 */
@Component
public class IdempotencyKeyGenerator {

  /**
   * key = sha256(correlationId|channel|수신자).hex 앞 64자.
   *
   * <p>외부 수신자(userId==null)는 주소가 비어 있지 않으면 "ext:" + 정규화한(trim·소문자) 주소로 구분한다. 그렇지 않으면 같은 이벤트·채널의 외부
   * 주소 여러 개가 모두 같은 키가 되어 첫 건 외에는 중복으로 버려지기 때문이다(WD-1461). 내부 사용자는 userId 로 구분되므로 주소를 키에 넣지 않는다.
   */
  public String generate(
      UUID correlationId, ChannelType channel, Long recipientUserId, String externalAddress) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      String who;
      if (recipientUserId != null) {
        who = String.valueOf(recipientUserId);
      } else if (externalAddress != null && !externalAddress.isBlank()) {
        // 로컬 파트까지 소문자로 맞춘다 — 대소문자만 다른 주소는 사실상 같은 사서함이라 한 번만 보내려는 선택이다(리뷰에서 논의)
        who = "ext:" + externalAddress.trim().toLowerCase(Locale.ROOT);
      } else {
        who = "ext";
      }
      String src = correlationId + "|" + channel + "|" + who;
      byte[] hash = md.digest(src.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(hash).substring(0, 64);
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * advisory(안내) 메시지를 본문 발송과 분리하기 위한 별도 키 변형. 안내는 내부 사용자 전용이라 recipientUserId 는 보통 null 이 아니며, null
   * 이면 "ext" 로 대체해 키만 만든다(외부 주소 안내는 만들지 않는다).
   */
  public String generateAdvisory(UUID correlationId, Long recipientUserId) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      String src =
          correlationId + "|ADVISORY|" + (recipientUserId == null ? "ext" : recipientUserId);
      byte[] hash = md.digest(src.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(hash).substring(0, 64);
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }
}
