package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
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
      return compare(ownerUserId, level);
    } catch (RuntimeException e) {
      log.warn(
          "리포트 등급 판정 실패 — UNKNOWN 으로 처리: executionId={}, ownerUserId={}",
          executionId,
          ownerUserId,
          e);
      return ReportDeliveryAccess.UNKNOWN;
    }
  }

  /**
   * 여러 사용자가 같은 리포트를 열 수 있는지 한 번에 판정한다(WD-1459).
   *
   * <p>왜 따로 두나: 수신자마다 {@link #resolve} 를 부르면 실행 행을 사람 수만큼 읽는다. 여기서는 한 번만 읽고 사용자별로 현재 등급만 비교한다. 요청한
   * 모든 id 를 키로 돌려준다 — 실행이 없으면 전원 UNKNOWN, 리포트 등급이 없으면 전원 VISIBLE, 한 사용자의 등급 조회가 실패하면 그 사용자만
   * UNKNOWN(fail-closed).
   */
  public Map<Long, ReportDeliveryAccess> resolveRecipients(
      Long executionId, Collection<Long> userIds) {
    Map<Long, ReportDeliveryAccess> result = new LinkedHashMap<>();
    SecurityLevelSummary level;
    try {
      ProactiveJobExecutionResponse execution =
          executionRepository.findById(executionId).orElse(null);
      if (execution == null) {
        userIds.forEach(id -> result.put(id, ReportDeliveryAccess.UNKNOWN));
        return result;
      }
      level = execution.securityLevel();
    } catch (RuntimeException e) {
      // 실행 행을 못 읽으면 누구도 판정할 수 없다 — 전원 가린다.
      log.warn("리포트 등급 판정 실패(실행 조회) — 전원 UNKNOWN 으로 처리: executionId={}", executionId, e);
      userIds.forEach(id -> result.put(id, ReportDeliveryAccess.UNKNOWN));
      return result;
    }
    for (Long userId : userIds) {
      if (level == null) {
        // 등급 데이터를 읽지 않은 리포트·이전 리포트 — 지금처럼 열린다.
        result.put(userId, ReportDeliveryAccess.VISIBLE);
        continue;
      }
      try {
        result.put(userId, compare(userId, level));
      } catch (RuntimeException e) {
        log.warn(
            "리포트 등급 판정 실패 — 해당 사용자만 UNKNOWN 으로 처리: executionId={}, userId={}",
            executionId,
            userId,
            e);
        result.put(userId, ReportDeliveryAccess.UNKNOWN);
      }
    }
    return result;
  }

  /**
   * 사용자의 현재 등급(rank)이 리포트 등급보다 낮으면 BLOCKED, 아니면 VISIBLE — resolve 와 resolveRecipients 가 공유하는 비교 규칙.
   */
  private ReportDeliveryAccess compare(Long userId, SecurityLevelSummary level) {
    return clearanceResolver.resolve(userId).rank() < level.rank()
        ? ReportDeliveryAccess.BLOCKED
        : ReportDeliveryAccess.VISIBLE;
  }
}
