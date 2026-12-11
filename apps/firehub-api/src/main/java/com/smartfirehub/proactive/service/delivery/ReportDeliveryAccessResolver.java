package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 발송 직전에 작업 소유자의 현재 등급으로 리포트 열람 가능 여부를 판정한다(WD-1423).
 *
 * <p>비교 규칙은 ProactiveJobService#requireReportViewable 과 같다(등급 null → 열림, 소유자 rank &lt; 리포트 rank →
 * 막힘). 다만 여기서는 던지지 않고 결과 enum 을 돌려주며, 열람 기록(levelRecorder)은 남기지 않는다 — 시스템 발송은 사용자 열람이 아니다.
 */
@Slf4j
@Component
public class ReportDeliveryAccessResolver {

  private final ProactiveJobExecutionRepository executionRepository;
  private final ClearanceResolver clearanceResolver;

  public ReportDeliveryAccessResolver(
      ProactiveJobExecutionRepository executionRepository, ClearanceResolver clearanceResolver) {
    this.executionRepository = executionRepository;
    this.clearanceResolver = clearanceResolver;
  }

  /**
   * 실행 결과 리포트를 소유자가 열 수 있는지 판정한다.
   *
   * <p>왜 모든 RuntimeException 을 UNKNOWN 으로 삼키나: 판정 실패로 발송 자체가 멈추면 안 되고, 확인 못 한 리포트는 숨기는
   * 쪽(fail-closed)이 안전하다.
   */
  public ReportDeliveryAccess resolve(Long executionId, Long ownerUserId) {
    try {
      ProactiveJobExecutionResponse execution =
          executionRepository.findById(executionId).orElse(null);
      if (execution == null) {
        return ReportDeliveryAccess.UNKNOWN;
      }
      SecurityLevelSummary level = execution.securityLevel();
      if (level == null) {
        // 등급 데이터를 읽지 않은 리포트·이전 리포트 — 지금처럼 열린다.
        return ReportDeliveryAccess.VISIBLE;
      }
      return clearanceResolver.resolve(ownerUserId).rank() < level.rank()
          ? ReportDeliveryAccess.BLOCKED
          : ReportDeliveryAccess.VISIBLE;
    } catch (RuntimeException e) {
      log.warn(
          "리포트 등급 판정 실패 — UNKNOWN 으로 처리: executionId={}, ownerUserId={}",
          executionId,
          ownerUserId,
          e);
      return ReportDeliveryAccess.UNKNOWN;
    }
  }
}
