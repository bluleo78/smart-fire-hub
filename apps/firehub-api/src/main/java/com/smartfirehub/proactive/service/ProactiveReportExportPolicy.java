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

  /** 차단 종류 — 메일 안내가 웹 확인 문장을 붙일지 가르는 기준이다. */
  public enum Kind {
    /** 작업 소유자의 자격으로 열 수 없는 등급(웹 열람도 막힌다). */
    LEVEL,
    /** 열람은 되지만 export_policy 가 내보내기를 막는다(웹에서는 볼 수 있다). */
    POLICY
  }

  /**
   * 내보내기 차단 사유 — 종류와 사용자에게 보일 문구.
   *
   * @param kind 차단 종류
   * @param message 안내 문구
   */
  public record BlockReason(Kind kind, String message) {}

  /**
   * 작성자의 현재 자격으로 리포트를 내보낼 수 없는 사유를 돌려준다.
   *
   * <p>등급이 null 이면 판정할 데이터가 없어 허용(empty). 자격 rank 가 등급 rank 보다 낮으면 열람 불가(종류 LEVEL), 내보내기
   * 정책(export_policy)이 허용하지 않으면 정책 차단(종류 POLICY)을 돌려준다. 허용이면 empty. 종류를 값으로 같이 돌려주는 이유: 호출부가 문구를
   * 비교해 종류를 추측하지 않게 하기 위해서다(문구가 바뀌어도 분기가 깨지지 않는다).
   *
   * @param level 리포트 보안 등급(null 가능)
   * @param ownerUserId 판정 주체인 작성자
   */
  public Optional<BlockReason> findBlockReason(SecurityLevelSummary level, long ownerUserId) {
    if (level == null) {
      return Optional.empty();
    }
    Clearance c = clearanceResolver.resolve(ownerUserId);
    if (c.rank() < level.rank()) {
      return Optional.of(
          new BlockReason(Kind.LEVEL, ProactiveJobService.REPORT_LEVEL_BLOCKED_MESSAGE));
    }
    LevelPolicy.ExportPolicy policy = LevelPolicy.ExportPolicy.valueOf(level.exportPolicy());
    if (!DatasetAccessPolicy.exportPolicyAllows(policy, c.permissions())) {
      return Optional.of(new BlockReason(Kind.POLICY, exportBlockedMessage(level)));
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
