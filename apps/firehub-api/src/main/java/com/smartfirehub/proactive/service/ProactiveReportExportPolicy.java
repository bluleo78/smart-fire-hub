package com.smartfirehub.proactive.service;

import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessPolicy;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 리포트 내보내기(PDF 다운로드·이메일 첨부) 가능 여부 판정(WD-1421).
 *
 * <p>ProactiveJobService 에서 판정을 떼어 낸 이유: EmailDeliveryChannel 이 ProactiveJobService 에 의존하면
 * ProactiveJobService → ProactiveJobAsyncRunner → DeliveryChannel 목록과 순환이 생긴다. 이 컴포넌트는
 * ClearanceResolver 만 의존해 순환 없이 양쪽에서 쓸 수 있다.
 */
@Component
@RequiredArgsConstructor
public class ProactiveReportExportPolicy {

  private final ClearanceResolver clearanceResolver;

  /**
   * 작성자의 현재 자격으로 리포트를 내보낼 수 없는 사유를 돌려준다.
   *
   * <p>등급이 null 이면 판정할 데이터가 없어 허용(empty). 자격 rank 가 등급 rank 보다 낮으면 열람 불가 문구, 내보내기
   * 정책(export_policy)이 허용하지 않으면 정책 문구를 돌려준다. 허용이면 empty.
   *
   * @param level 리포트 보안 등급(null 가능)
   * @param ownerUserId 판정 주체인 작성자
   */
  public Optional<String> findBlockReason(SecurityLevelSummary level, long ownerUserId) {
    if (level == null) {
      return Optional.empty();
    }
    Clearance c = clearanceResolver.resolve(ownerUserId);
    if (c.rank() < level.rank()) {
      return Optional.of(ProactiveJobService.REPORT_LEVEL_BLOCKED_MESSAGE);
    }
    LevelPolicy.ExportPolicy policy = LevelPolicy.ExportPolicy.valueOf(level.exportPolicy());
    if (!DatasetAccessPolicy.exportPolicyAllows(policy, c.permissions())) {
      return Optional.of(exportBlockedMessage(level));
    }
    return Optional.empty();
  }

  /** 내보내기 정책 차단 문구 — PERMISSION 은 권한 안내, 그 밖(DENY)은 불가 안내. 데이터셋 내보내기와 같은 문구다. */
  public static String exportBlockedMessage(SecurityLevelSummary level) {
    return LevelPolicy.ExportPolicy.valueOf(level.exportPolicy())
            == LevelPolicy.ExportPolicy.PERMISSION
        ? "'" + level.name() + "' 등급 데이터를 내보내려면 제한 데이터 내보내기 권한이 필요합니다."
        : "'" + level.name() + "' 등급 데이터는 내보낼 수 없습니다.";
  }
}
