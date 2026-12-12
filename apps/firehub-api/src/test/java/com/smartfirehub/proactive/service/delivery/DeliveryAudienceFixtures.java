package com.smartfirehub.proactive.service.delivery;

import java.util.HashMap;
import java.util.Map;

/**
 * 테스트용 DeliveryAudience 도우미(WD-1459).
 *
 * <p>왜 두나: 발송 테스트 대부분은 「모두 열 수 있다」는 전제로 쓰이는데, 수신자별 판정이 생긴 뒤로는 수신자마다 VISIBLE 항목이 있어야 UNKNOWN(맵에
 * 없음)으로 가려지지 않는다. 그 준비 코드를 한 곳에 모은다.
 */
public final class DeliveryAudienceFixtures {

  private DeliveryAudienceFixtures() {}

  /** 주인과 나열한 수신자 모두 VISIBLE 인 audience. */
  public static DeliveryAudience visibleFor(Long ownerUserId, Long... recipientIds) {
    Map<Long, ReportDeliveryAccess> recipients = new HashMap<>();
    for (Long id : recipientIds) {
      recipients.put(id, ReportDeliveryAccess.VISIBLE);
    }
    return new DeliveryAudience(ownerUserId, ReportDeliveryAccess.VISIBLE, recipients);
  }
}
