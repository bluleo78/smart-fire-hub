package com.smartfirehub.proactive.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.NotificationRequest;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccess;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * ProactiveJob config → NotificationRequest 매핑 단위 검증.
 *
 * <p>구 형식(["CHAT", "EMAIL"])과 신 형식([{type, recipientUserIds, recipientEmails}]) 모두 수용, 같은 사용자에게 여러
 * 채널은 한 Recipient에 묶이는지, 외부 이메일이 user id 없이 별도 Recipient로 떨어지는지 확인.
 */
class ProactiveJobNotificationMapperTest {

  @Test
  void newFormat_twoChannels_singleUser_mergedToOneRecipient() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT", "recipientUserIds", List.of(10), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(10),
                    "recipientEmails",
                    List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);
    ProactiveResult result = sampleResult();

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(job, 100L, result, ReportDeliveryAccess.VISIBLE);

    assertThat(req.eventType()).isEqualTo("PROACTIVE_RESULT");
    assertThat(req.eventSourceId()).isEqualTo(100L);
    assertThat(req.createdByUserId()).isEqualTo(99L);
    assertThat(req.recipients()).hasSize(1);
    Recipient r = req.recipients().get(0);
    assertThat(r.userId()).isEqualTo(10L);
    assertThat(r.requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  @Test
  void newFormat_externalEmail_addedAsSeparateRecipient() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(10),
                    "recipientEmails",
                    List.of("external@example.com"))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 100L, sampleResult(), ReportDeliveryAccess.VISIBLE);

    assertThat(req.recipients()).hasSize(2);
    // 첫 번째: user id 10, EMAIL
    assertThat(req.recipients().get(0).userId()).isEqualTo(10L);
    // 두 번째: 외부 이메일
    assertThat(req.recipients().get(1).userId()).isNull();
    assertThat(req.recipients().get(1).externalAddressIfAny()).isEqualTo("external@example.com");
    assertThat(req.recipients().get(1).requestedChannels()).containsExactly(ChannelType.EMAIL);
  }

  /** 대소문자만 다른 외부 이메일은 한 사람이다 — 아웃박스 경로에서도 한 번만 보낸다(WD-299). */
  @Test
  void newFormat_caseOnlyDuplicateExternalEmails_mergedToOneRecipient() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(10),
                    "recipientEmails",
                    List.of("QA@Example.COM", "qa@example.com"))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 100L, sampleResult(), ReportDeliveryAccess.VISIBLE);

    assertThat(req.recipients()).hasSize(2);
    assertThat(req.recipients().get(1).externalAddressIfAny()).isEqualTo("QA@Example.COM");
  }

  @Test
  void oldFormat_channelListOnly_defaultsToJobOwner() {
    // 구 형식: channels = ["CHAT", "EMAIL"]
    Map<String, Object> config = Map.of("channels", List.of("CHAT", "EMAIL"));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 100L, sampleResult(), ReportDeliveryAccess.VISIBLE);

    assertThat(req.recipients()).hasSize(1);
    assertThat(req.recipients().get(0).userId()).isEqualTo(99L); // job owner
    assertThat(req.recipients().get(0).requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  @Test
  void payloadRef_populatedWithExecutionId() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT"));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 555L, sampleResult(), ReportDeliveryAccess.VISIBLE);

    assertThat(req.payloadRef()).isNotNull();
    assertThat(req.payloadRef().type()).isEqualTo("PROACTIVE_EXECUTION");
    assertThat(req.payloadRef().id()).isEqualTo(555L);
  }

  @Test
  void payload_metadataIncludesExecutionJobInfo() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT"));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 555L, sampleResult(), ReportDeliveryAccess.VISIBLE);

    assertThat(req.standardPayload().metadata())
        .containsEntry("executionId", 555L)
        .containsEntry("jobId", job.id())
        .containsEntry("messageType", "REPORT");
  }

  /** WD-767: 출처 미확인 수치가 있으면 알림 payload summary 에 경고 한 줄이 붙는다. */
  @Test
  void payload_summary에_미확인수치_경고가_붙는다() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);
    ProactiveResult result =
        new ProactiveResult(
            "제목", List.of(), null, null, "요약", new ProactiveResult.NumberCheck(true, List.of(), 3));

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(job, 555L, result, ReportDeliveryAccess.VISIBLE);

    assertThat(req.standardPayload().summary())
        .isEqualTo("⚠ 출처를 확인하지 못한 수치 3개가 있습니다 — 실행 결과 화면에서 확인하세요.\n\n요약");
  }

  /** 기준 4: BLOCKED — 알림 payload summary 는 짧은 BLOCKED 문구(모든 수신 채널 공통), 경고 줄 없음. */
  @Test
  void toRequest_blocked_payloadSummaryShortNotice() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);
    ProactiveResult result =
        new ProactiveResult(
            "제목", List.of(), null, null, "요약", new ProactiveResult.NumberCheck(true, List.of(), 3));

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(job, 555L, result, ReportDeliveryAccess.BLOCKED);

    assertThat(req.standardPayload().summary()).isEqualTo("보안 등급 정책에 따라 리포트 요약을 싣지 않았습니다.");
  }

  @Test
  void toRequest_unknown_payloadSummaryUnknownNotice() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 555L, sampleResult(), ReportDeliveryAccess.UNKNOWN);

    assertThat(req.standardPayload().summary()).isEqualTo("리포트 보안 등급을 확인하지 못해 리포트 요약을 싣지 않았습니다.");
  }

  @Test
  void toRequest_visible_unchanged() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);
    ProactiveResult result =
        new ProactiveResult(
            "제목", List.of(), null, null, "요약", new ProactiveResult.NumberCheck(true, List.of(), 3));

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(job, 555L, result, ReportDeliveryAccess.VISIBLE);

    assertThat(req.standardPayload().summary())
        .isEqualTo("⚠ 출처를 확인하지 못한 수치 3개가 있습니다 — 실행 결과 화면에서 확인하세요.\n\n요약");
  }

  /** WD-1442: BLOCKED·UNKNOWN 은 알림 payload 제목도 AI 제목 대신 작업 이름, VISIBLE 은 그대로. */
  @Test
  void toRequest_blockedAndUnknown_payloadTitleIsJobName() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    for (ReportDeliveryAccess access :
        List.of(ReportDeliveryAccess.BLOCKED, ReportDeliveryAccess.UNKNOWN)) {
      NotificationRequest req =
          ProactiveJobNotificationMapper.toRequest(job, 555L, sampleResult(), access);
      assertThat(req.standardPayload().title()).isEqualTo(job.name());
    }
  }

  @Test
  void toRequest_visible_payloadTitleIsAiTitle() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    NotificationRequest req =
        ProactiveJobNotificationMapper.toRequest(
            job, 555L, sampleResult(), ReportDeliveryAccess.VISIBLE);

    assertThat(req.standardPayload().title()).isEqualTo("제목");
  }

  private ProactiveJobResponse sampleJob(Map<String, Object> config, long ownerUserId) {
    return new ProactiveJobResponse(
        42L,
        ownerUserId,
        null,
        null, // templateId, templateName
        "Test Job",
        "prompt",
        null,
        null, // cronExpression, timezone
        true,
        null, // triggerType
        config,
        null,
        null, // lastExecutedAt, nextExecuteAt
        LocalDateTime.now(),
        LocalDateTime.now(),
        null); // lastExecution
  }

  private ProactiveResult sampleResult() {
    return new ProactiveResult("제목", List.of(), null, null, "요약", null);
  }
}
