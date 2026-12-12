package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;

/** 스마트 작업 리포트를 한 채널(CHAT·EMAIL 등)로 직접 발송하는 전략 인터페이스. */
public interface DeliveryChannel {

  String type();

  /**
   * 리포트를 발송한다.
   *
   * @param audience 수신자별 열람 판정(WD-1459) — 채널은 수신자마다 {@code audience.forUser(id)} 로 가림 여부를 정한다. 소유자
   *     한 명의 판정을 모든 수신자에게 쓰면 낮은 등급 수신자에게 요약이 새거나 높은 등급 수신자가 불필요하게 가려지기 때문이다.
   */
  void deliver(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience);
}
