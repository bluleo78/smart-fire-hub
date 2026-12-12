package com.smartfirehub.notification.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.notification.ChannelType;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** 외부 수신자(userId=null)의 멱등성 키가 주소별로 갈리는지 검증 (WD-1461). */
class IdempotencyKeyGeneratorTest {

  private final IdempotencyKeyGenerator gen = new IdempotencyKeyGenerator();
  private final UUID cid = UUID.randomUUID();

  // 같은 이벤트·채널이라도 외부 주소가 다르면 서로 다른 행이어야 한다(안 그러면 둘째 주소가 중복으로 버려진다).
  @Test
  void externalAddresses_differ() {
    assertThat(gen.generate(cid, ChannelType.EMAIL, null, "a@x.com"))
        .isNotEqualTo(gen.generate(cid, ChannelType.EMAIL, null, "b@x.com"));
  }

  // 대소문자·공백만 다른 같은 주소는 같은 키여야 중복 발송이 막힌다.
  @Test
  void externalAddress_normalized() {
    assertThat(gen.generate(cid, ChannelType.EMAIL, null, "A@X.com "))
        .isEqualTo(gen.generate(cid, ChannelType.EMAIL, null, "a@x.com"));
  }

  // 주소가 null 이든 공백이든 같은 키("ext")가 되어 주소 없는 외부 수신자의 기존 동작이 유지된다.
  @Test
  void nullAddress_sameAsLegacy() {
    assertThat(gen.generate(cid, ChannelType.EMAIL, null, null))
        .isEqualTo(gen.generate(cid, ChannelType.EMAIL, null, "  "));
  }

  // 내부 사용자는 userId 로 구분되므로 주소가 키에 영향을 주면 안 된다.
  @Test
  void internalUser_ignoresAddress() {
    assertThat(gen.generate(cid, ChannelType.EMAIL, 7L, "a@x.com"))
        .isEqualTo(gen.generate(cid, ChannelType.EMAIL, 7L, null));
  }
}
