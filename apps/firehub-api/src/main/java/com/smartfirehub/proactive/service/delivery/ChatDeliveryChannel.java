package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.notification.dto.NotificationEvent;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.repository.ProactiveMessageRepository;
import com.smartfirehub.proactive.util.ProactiveConfigParser;
import com.smartfirehub.proactive.util.ProactiveConfigParser.ChannelConfig;
import com.smartfirehub.proactive.util.ProactiveTime;
import com.smartfirehub.user.dto.UserResponse;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

@Service
@RequiredArgsConstructor
@Slf4j
public class ChatDeliveryChannel implements DeliveryChannel {

  private final ProactiveMessageRepository messageRepository;
  private final SseEmitterRegistry sseRegistry;
  private final ActiveRecipientResolver recipientResolver;

  @Override
  public String type() {
    return "CHAT";
  }

  @Override
  public void deliver(
      ProactiveJobResponse job,
      Long executionId,
      ProactiveResult result,
      DeliveryAudience audience) {
    try {
      // config에서 CHAT 채널의 recipientUserIds 추출
      Optional<ChannelConfig> chatConfig =
          ProactiveConfigParser.getChannelConfig(job.config(), "CHAT");

      List<Long> configuredIds =
          chatConfig
              .map(ChannelConfig::recipientUserIds)
              .filter(ids -> !ids.isEmpty())
              .orElse(List.of(job.userId())); // 미지정 시 생성자

      // 정지·제거된 멤버는 받지 않는다(WD-172) — 저장된 수신자는 그대로 두고 전달 시점에만 거른다.
      List<Long> userIds =
          recipientResolver.activeUsers(configuredIds).stream().map(UserResponse::id).toList();
      if (userIds.isEmpty()) {
        // 한 건도 안 보냈는데 정상 반환하면 실행 기록에 「채팅으로 전달됨」이 남는다 — 던져서 deliveredChannels 에서 빠지게 한다.
        throw new IllegalStateException("채팅 리포트를 받을 수 있는 수신자가 없습니다 — 지정한 수신자가 모두 정지·제거되었습니다");
      }

      // htmlContent는 수십 KB일 수 있으므로 채팅 메시지 contentMap에서 제외한다.
      // 대신 summary 텍스트만 저장하고, executionId를 메타데이터로 포함해
      // 프론트엔드에서 "리포트 보기" 링크를 생성할 수 있도록 한다.
      for (Long userId : userIds) {
        try {
          // WD-1459: 제목·요약을 수신자 본인의 등급 판정으로 가린다 — 수신자마다 따로 만들어야 낮은 등급 수신자에게만 가려진다.
          // 소유자가 못 보는 리포트는 forUser 가 모두에게 소유자 판정을 돌려준다(소유자 판정이 상한).
          ReportDeliveryAccess access = audience.forUser(userId);
          String title = access.reportTitle(result, job.name());
          Map<String, Object> contentMap = new HashMap<>();
          contentMap.put("title", title);
          // 열 수 없는 리포트(WD-1423)는 요약 원문 대신 고정 짧은 안내를 저장한다 — 채팅 메시지는 수신자가 언제든 다시 읽는 저장본이라 한 번 실리면
          // 회수할 수 없다. 요약 원문(출처 미확인 수치 경고 줄 포함)은 실리지 않는다.
          contentMap.put("summary", access.summaryOr(result.notificationSummary()));
          contentMap.put("executionId", String.valueOf(executionId));
          contentMap.put("jobId", String.valueOf(job.id()));

          Long messageId =
              messageRepository.create(userId, executionId, title, contentMap, "REPORT");

          Map<String, Object> metadata = new HashMap<>();
          metadata.put("messageId", messageId);
          metadata.put("jobName", job.name());
          metadata.put("executionId", executionId);

          NotificationEvent event =
              new NotificationEvent(
                  UUID.randomUUID().toString(),
                  "PROACTIVE_MESSAGE",
                  "INFO",
                  title,
                  "새로운 Proactive AI 리포트가 도착했습니다",
                  "PROACTIVE_JOB",
                  job.id(),
                  metadata,
                  ProactiveTime.nowUtc());

          sseRegistry.broadcast(userId, event);
          log.info(
              "ChatDeliveryChannel delivered message {} to userId {} for job {}",
              messageId,
              userId,
              job.id());
        } catch (Exception e) {
          log.error("ChatDeliveryChannel failed for userId {}: {}", userId, e.getMessage(), e);
          // 개별 전달 실패는 다른 수신자에게 영향을 주지 않도록 continue
        }
      }
    } catch (Exception e) {
      log.error("ChatDeliveryChannel delivery failed for job {}: {}", job.id(), e.getMessage(), e);
      throw new RuntimeException("Chat delivery failed: " + e.getMessage(), e);
    }
  }
}
