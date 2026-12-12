package com.smartfirehub.proactive.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.NotificationRequest;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.service.delivery.DeliveryAudience;
import com.smartfirehub.proactive.service.delivery.DeliveryAudienceFixtures;
import com.smartfirehub.proactive.service.delivery.ReportDeliveryAccess;
import com.smartfirehub.user.dto.UserResponse;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.Test;

/**
 * ProactiveJob config → NotificationRequest 매핑 단위 검증.
 *
 * <p>구 형식(["CHAT", "EMAIL"])과 신 형식([{type, recipientUserIds, recipientEmails}]) 모두 수용, 같은 사용자에게 여러
 * 채널은 한 Recipient에 묶이는지, 외부 이메일이 user id 없이 별도 Recipient로 떨어지는지 확인.
 */
class ProactiveJobNotificationMapperTest {

  /** 주인(99)과 수신자(10)가 모두 열 수 있는 audience — 기존 단일 등급 시험의 기본 전제. */
  private static final DeliveryAudience ALL_VISIBLE =
      DeliveryAudienceFixtures.visibleFor(99L, 10L, 99L);

  /** 모든 사용자를 받을 수 있는 것으로 보는 필터 — 수신자 거르기(WD-1469)와 무관한 기존 시험의 기본 전제. */
  private static final UnaryOperator<List<Long>> ALL_RECEIVABLE = UnaryOperator.identity();

  /** 판정이 하나뿐이라 요청이 정확히 하나여야 하는 시험용 — 요청 수도 함께 검증한다. */
  private static NotificationRequest single(
      ProactiveJobResponse job, Long executionId, ProactiveResult result, DeliveryAudience a) {
    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(job, executionId, result, a, ALL_RECEIVABLE);
    assertThat(requests).hasSize(1);
    return requests.get(0);
  }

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

    NotificationRequest req = single(job, 100L, result, ALL_VISIBLE);

    assertThat(req.eventType()).isEqualTo("PROACTIVE_RESULT");
    assertThat(req.eventSourceId()).isEqualTo(100L);
    assertThat(req.createdByUserId()).isEqualTo(99L);
    assertThat(req.recipients()).hasSize(1);
    Recipient r = req.recipients().get(0);
    assertThat(r.userId()).isEqualTo(10L);
    assertThat(r.requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  /** WD-1477: type 이 빈 항목뿐인 config 는 어느 채널에도 맞지 않아 수신자 요청이 만들어지지 않는다. */
  @Test
  void blankTypeOnlyChannels_producesNoRequests() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of("type", "", "recipientUserIds", List.of(10), "recipientEmails", List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), ALL_VISIBLE, ALL_RECEIVABLE);

    assertThat(requests).isEmpty();
  }

  /** WD-1479: channels 가 목록이 아니거나(문자열·맵) type 없는 항목뿐이면 자리 항목으로 읽혀 수신자 요청이 만들어지지 않는다. */
  @Test
  void placeholderChannels_nonListOrTypeless_producesNoRequests() {
    List<Map<String, Object>> configs =
        List.of(
            Map.of("channels", "EMAIL"),
            Map.of("channels", Map.of("type", "CHAT")),
            Map.of("channels", List.of(Map.of("recipientUserIds", List.of(10)))));

    for (Map<String, Object> config : configs) {
      List<NotificationRequest> requests =
          ProactiveJobNotificationMapper.toRequests(
              sampleJob(config, 99L), 100L, sampleResult(), ALL_VISIBLE, ALL_RECEIVABLE);

      assertThat(requests).as("config=%s", config).isEmpty();
    }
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

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(2);
    // 첫 번째: user id 10, EMAIL
    assertThat(req.recipients().get(0).userId()).isEqualTo(10L);
    // 두 번째: 외부 이메일
    assertThat(req.recipients().get(1).userId()).isNull();
    assertThat(req.recipients().get(1).externalAddressIfAny()).isEqualTo("external@example.com");
    assertThat(req.recipients().get(1).requestedChannels()).containsExactly(ChannelType.EMAIL);
  }

  /** WD-1471: type 이 소문자("email")여도 외부 주소가 외부 Recipient 로 나온다. */
  @Test
  void lowercaseEmailType_externalRecipientIsEmitted() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "email",
                    "recipientUserIds",
                    List.of(10),
                    "recipientEmails",
                    List.of("external@example.com"))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients())
        .extracting(Recipient::externalAddressIfAny)
        .contains("external@example.com");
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

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(2);
    assertThat(req.recipients().get(1).externalAddressIfAny()).isEqualTo("QA@Example.COM");
  }

  @Test
  void oldFormat_channelListOnly_defaultsToJobOwner() {
    // 구 형식: channels = ["CHAT", "EMAIL"]
    Map<String, Object> config = Map.of("channels", List.of("CHAT", "EMAIL"));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(1);
    assertThat(req.recipients().get(0).userId()).isEqualTo(99L); // job owner
    assertThat(req.recipients().get(0).requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  @Test
  void payloadRef_populatedWithExecutionId() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT"));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 555L, sampleResult(), ALL_VISIBLE);

    assertThat(req.payloadRef()).isNotNull();
    assertThat(req.payloadRef().type()).isEqualTo("PROACTIVE_EXECUTION");
    assertThat(req.payloadRef().id()).isEqualTo(555L);
  }

  @Test
  void payload_metadataIncludesExecutionJobInfo() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT"));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 555L, sampleResult(), ALL_VISIBLE);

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

    NotificationRequest req = single(job, 555L, result, ALL_VISIBLE);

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
        single(job, 555L, result, DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    assertThat(req.standardPayload().summary()).isEqualTo("보안 등급 정책에 따라 리포트 요약을 싣지 않았습니다.");
  }

  @Test
  void toRequest_unknown_payloadSummaryUnknownNotice() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    NotificationRequest req =
        single(job, 555L, sampleResult(), DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    assertThat(req.standardPayload().summary()).isEqualTo("리포트 보안 등급을 확인하지 못해 리포트 요약을 싣지 않았습니다.");
  }

  @Test
  void toRequest_visible_unchanged() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);
    ProactiveResult result =
        new ProactiveResult(
            "제목", List.of(), null, null, "요약", new ProactiveResult.NumberCheck(true, List.of(), 3));

    NotificationRequest req = single(job, 555L, result, ALL_VISIBLE);

    assertThat(req.standardPayload().summary())
        .isEqualTo("⚠ 출처를 확인하지 못한 수치 3개가 있습니다 — 실행 결과 화면에서 확인하세요.\n\n요약");
  }

  /** WD-1442: BLOCKED·UNKNOWN 은 알림 payload 제목도 AI 제목 대신 작업 이름, VISIBLE 은 그대로. */
  @Test
  void toRequest_blockedAndUnknown_payloadTitleIsJobName() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    for (ReportDeliveryAccess access :
        List.of(ReportDeliveryAccess.BLOCKED, ReportDeliveryAccess.UNKNOWN)) {
      NotificationRequest req = single(job, 555L, sampleResult(), DeliveryAudience.ofOwner(access));
      assertThat(req.standardPayload().title()).isEqualTo(job.name());
    }
  }

  @Test
  void toRequest_visible_payloadTitleIsAiTitle() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    NotificationRequest req = single(job, 555L, sampleResult(), ALL_VISIBLE);

    assertThat(req.standardPayload().title()).isEqualTo("제목");
  }

  // ---------- 수신자 판정별 분리(WD-1459) ----------

  private static Map<String, Object> chatEmailConfig(List<Integer> userIds, List<String> emails) {
    return Map.of(
        "channels",
        List.of(
            Map.of("type", "CHAT", "recipientUserIds", userIds, "recipientEmails", List.of()),
            Map.of("type", "EMAIL", "recipientUserIds", userIds, "recipientEmails", emails)));
  }

  /**
   * A(VISIBLE)·B(BLOCKED)·외부 주소(주인 판정 VISIBLE) → 요청 2개: A+외부는 원문, B 는 작업 이름·짧은 안내. 수신자 합집합은 그대로.
   */
  @Test
  void toRequests_splitsRecipientsByAccess() {
    ProactiveJobResponse job =
        sampleJob(chatEmailConfig(List.of(10, 20), List.of("ext@example.com")), 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(
                10L, ReportDeliveryAccess.VISIBLE,
                20L, ReportDeliveryAccess.BLOCKED,
                99L, ReportDeliveryAccess.VISIBLE));

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), audience, ALL_RECEIVABLE);

    assertThat(requests).hasSize(2);
    NotificationRequest open = requests.get(0);
    NotificationRequest masked = requests.get(1);
    assertThat(open.standardPayload().title()).isEqualTo("제목");
    assertThat(open.standardPayload().summary()).isEqualTo("요약");
    assertThat(open.recipients())
        .extracting(Recipient::userId, Recipient::externalAddressIfAny)
        .containsExactly(
            org.assertj.core.api.Assertions.tuple(10L, null),
            org.assertj.core.api.Assertions.tuple(null, "ext@example.com"));
    assertThat(masked.standardPayload().title()).isEqualTo("Test Job");
    assertThat(masked.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(masked.recipients()).extracting(Recipient::userId).containsExactly(20L);
    // 요청 공통 필드는 묶음과 무관하게 같다
    for (NotificationRequest r : requests) {
      assertThat(r.eventType()).isEqualTo("PROACTIVE_RESULT");
      assertThat(r.eventSourceId()).isEqualTo(100L);
      assertThat(r.payloadRef().id()).isEqualTo(100L);
      assertThat(r.standardPayload().metadata()).containsEntry("executionId", 100L);
    }
    // 수신자 합집합 == 판정 없이 펼친 원래 수신자(3명)
    assertThat(requests.stream().flatMap(r -> r.recipients().stream()).toList()).hasSize(3);
  }

  /** 주인이 못 열면 사용자·외부 가릴 것 없이 요청 하나(가려진 payload). */
  @Test
  void toRequests_ownerBlocked_singleMaskedRequest() {
    ProactiveJobResponse job =
        sampleJob(chatEmailConfig(List.of(10, 20), List.of("ext@example.com")), 99L);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job,
            100L,
            sampleResult(),
            DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED),
            ALL_RECEIVABLE);

    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).standardPayload().title()).isEqualTo("Test Job");
    assertThat(requests.get(0).standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(requests.get(0).recipients()).hasSize(3);
  }

  /** 한 사용자가 여러 채널을 골라도 한 Recipient 로 한 요청에 남는다(채널별로 쪼개지지 않는다). */
  @Test
  void toRequests_userWithTwoChannels_staysInOneRequest() {
    ProactiveJobResponse job = sampleJob(chatEmailConfig(List.of(10), List.of()), 99L);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), ALL_VISIBLE, ALL_RECEIVABLE);

    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).recipients()).hasSize(1);
    assertThat(requests.get(0).recipients().get(0).requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  /** 판정 맵에 없는 수신자는 UNKNOWN(fail-closed) payload 묶음으로 나간다. */
  @Test
  void toRequests_oneRecipientUnknown() {
    ProactiveJobResponse job = sampleJob(chatEmailConfig(List.of(10, 20), List.of()), 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(10L, ReportDeliveryAccess.VISIBLE, 99L, ReportDeliveryAccess.VISIBLE));

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), audience, ALL_RECEIVABLE);

    assertThat(requests).hasSize(2);
    assertThat(requests.get(1).standardPayload().title()).isEqualTo("Test Job");
    assertThat(requests.get(1).standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.UNKNOWN.shortNotice());
    assertThat(requests.get(1).recipients()).extracting(Recipient::userId).containsExactly(20L);
  }

  /** 외부 주소가 BLOCKED 구성원의 주소와 같으면(대소문자 무시) 그 구성원 판정을 따른다 — 그 구성원을 수신자로 고르지 않았어도 전문이 새지 않는다. */
  @Test
  void toRequests_externalSameAsBlockedMemberEmail_followsMemberAccess() {
    ProactiveJobResponse job =
        sampleJob(chatEmailConfig(List.of(10), List.of("B@X.com", "other@example.com")), 99L);
    // 20 은 수신자가 아니다 — 외부 주소 b@x.com 의 주인으로만 판정에 들어왔다.
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(
                10L, ReportDeliveryAccess.VISIBLE,
                20L, ReportDeliveryAccess.BLOCKED,
                99L, ReportDeliveryAccess.VISIBLE),
            Map.of("b@x.com", List.of(20L)),
            false);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), audience, ALL_RECEIVABLE);

    assertThat(requests).hasSize(2);
    NotificationRequest open = requests.get(0);
    NotificationRequest masked = requests.get(1);
    assertThat(open.standardPayload().title()).isEqualTo("제목");
    assertThat(open.recipients())
        .extracting(Recipient::externalAddressIfAny)
        .containsExactly(null, "other@example.com");
    assertThat(masked.standardPayload().title()).isEqualTo("Test Job");
    assertThat(masked.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(masked.recipients())
        .extracting(Recipient::userId, Recipient::externalAddressIfAny)
        .containsExactly(org.assertj.core.api.Assertions.tuple(null, "B@X.com"));
  }

  /** 어떤 구성원 주소와도 겹치지 않는 외부 주소는 소유자 판정을 따른다. */
  @Test
  void toRequests_externalNotMatchingAnyMember_followsOwner() {
    ProactiveJobResponse job =
        sampleJob(chatEmailConfig(List.of(20), List.of("nobody@example.com")), 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(20L, ReportDeliveryAccess.BLOCKED, 99L, ReportDeliveryAccess.VISIBLE));

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), audience, ALL_RECEIVABLE);

    // 묶음 순서는 사용자 먼저(20 BLOCKED), 외부 나중(소유자 판정 VISIBLE)
    assertThat(requests).hasSize(2);
    assertThat(requests.get(0).recipients()).extracting(Recipient::userId).containsExactly(20L);
    assertThat(requests.get(1).standardPayload().title()).isEqualTo("제목");
    assertThat(requests.get(1).recipients())
        .extracting(Recipient::externalAddressIfAny)
        .containsExactly("nobody@example.com");
  }

  /** 외부 주소 → 구성원 조회가 실패했으면 외부 주소는 UNKNOWN 으로 닫고, 사용자는 각자 판정을 따른다. */
  @Test
  void toRequests_externalLookupFailed_externalUnknown() {
    ProactiveJobResponse job =
        sampleJob(chatEmailConfig(List.of(10), List.of("ext@example.com")), 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(10L, ReportDeliveryAccess.VISIBLE, 99L, ReportDeliveryAccess.VISIBLE),
            Map.of(),
            true);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), audience, ALL_RECEIVABLE);

    assertThat(requests).hasSize(2);
    assertThat(requests.get(0).standardPayload().title()).isEqualTo("제목");
    assertThat(requests.get(1).standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.UNKNOWN.shortNotice());
    assertThat(requests.get(1).recipients())
        .extracting(Recipient::externalAddressIfAny)
        .containsExactly("ext@example.com");
  }

  /**
   * WD-1459 리뷰 후속: 메일 판정(주소 공유를 합친 값)이 개인 판정과 다르면 그 사용자를 EMAIL 만 가진 Recipient(메일 판정 묶음)와 나머지 채널
   * Recipient(개인 판정 묶음)로 나눈다 — CHAT 은 가리지 않고, 메일에는 원문이 실리지 않는다.
   */
  @Test
  void toRequests_emailVerdictDiffers_splitsEmailFromOtherChannels() {
    ProactiveJobResponse job = sampleJob(chatEmailConfig(List.of(10), List.of()), 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(10L, ReportDeliveryAccess.VISIBLE),
            Map.of(10L, ReportDeliveryAccess.BLOCKED),
            null,
            Map.of(),
            false);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), audience, ALL_RECEIVABLE);

    assertThat(requests).hasSize(2);
    NotificationRequest open = requests.get(0);
    NotificationRequest masked = requests.get(1);
    assertThat(open.standardPayload().title()).isEqualTo("제목");
    assertThat(open.recipients()).hasSize(1);
    assertThat(open.recipients().get(0).userId()).isEqualTo(10L);
    assertThat(open.recipients().get(0).requestedChannels()).containsExactly(ChannelType.CHAT);
    // 나머지 채널 Recipient 는 기본 폴백 그대로
    assertThat(open.recipients().get(0).suppressChatFallback()).isFalse();
    assertThat(masked.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(masked.recipients()).hasSize(1);
    assertThat(masked.recipients().get(0).userId()).isEqualTo(10L);
    assertThat(masked.recipients().get(0).requestedChannels()).containsExactly(ChannelType.EMAIL);
    // 떼어 낸 EMAIL 은 CHAT 폴백을 막는다 — 메일 수신 거부여도 가린 중복 앱 알림이 생기지 않는다
    assertThat(masked.recipients().get(0).suppressChatFallback()).isTrue();
  }

  /**
   * WD-1459: EMAIL 만 받는 사용자는 메일 판정이 개인 판정과 달라도 나누지 않는다 — 메일 판정 묶음의 한 Recipient 이고, CHAT 폴백도 지금처럼
   * 둔다(더 엄격한 메일 판정 payload 로).
   */
  @Test
  void toRequests_emailOnlyUser_emailVerdictDiffers_noSplit_fallbackKept() {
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
                    List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(10L, ReportDeliveryAccess.VISIBLE),
            Map.of(10L, ReportDeliveryAccess.BLOCKED),
            null,
            Map.of(),
            false);

    NotificationRequest req = single(job, 100L, sampleResult(), audience);

    assertThat(req.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(req.recipients()).hasSize(1);
    assertThat(req.recipients().get(0).requestedChannels()).containsExactly(ChannelType.EMAIL);
    assertThat(req.recipients().get(0).suppressChatFallback()).isFalse();
  }

  /** 메일 판정이 개인 판정과 같으면 나누지 않는다 — 한 Recipient 에 채널을 묶은 그대로다. */
  @Test
  void toRequests_emailVerdictSame_keepsOneRecipient() {
    ProactiveJobResponse job = sampleJob(chatEmailConfig(List.of(10), List.of()), 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(10L, ReportDeliveryAccess.BLOCKED),
            Map.of(10L, ReportDeliveryAccess.BLOCKED),
            null,
            Map.of(),
            false);

    NotificationRequest req = single(job, 100L, sampleResult(), audience);

    assertThat(req.recipients()).hasSize(1);
    assertThat(req.recipients().get(0).requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
    assertThat(req.recipients().get(0).suppressChatFallback()).isFalse();
  }

  /** EMAIL 만 받는 사용자는 메일 판정으로 묶이고, 소유자 기본 수신(수신자 미지정)의 메일은 ownerEmail 을 따른다. */
  @Test
  void toRequests_emailOnlyUserAndOwnerDefault_useEmailVerdicts() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL", "recipientUserIds", List.of(), "recipientEmails", List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(),
            Map.of(),
            ReportDeliveryAccess.BLOCKED,
            Map.of(),
            false);

    NotificationRequest req = single(job, 100L, sampleResult(), audience);

    assertThat(req.standardPayload().summary())
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
    assertThat(req.recipients()).extracting(Recipient::userId).containsExactly(99L);
  }

  /** WD-1480: 채널 설정이 없거나 비면 작업 주인에게 채팅만 보낸다 — 읽기 기본값이라 직접 경로와 같은 규칙이다. */
  @Test
  void toRequests_noChannelsConfig_defaultsToOwnerChat() {
    List<Map<String, Object>> configs =
        List.of(Map.<String, Object>of(), Map.<String, Object>of("channels", List.of()));
    for (Map<String, Object> config : configs) {
      ProactiveJobResponse job = sampleJob(config, 99L);

      NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

      assertThat(req.recipients()).hasSize(1);
      assertThat(req.recipients().get(0).userId()).isEqualTo(99L);
      assertThat(req.recipients().get(0).requestedChannels()).containsExactly(ChannelType.CHAT);
    }
  }

  /** 수신자가 하나도 없으면(받을 수 있는 수신자가 없으면) 요청도 없다. */
  @Test
  void toRequests_noRecipients_emptyList() {
    ProactiveJobResponse job = sampleJob(Map.of("channels", List.of("CHAT")), 99L);

    assertThat(
            ProactiveJobNotificationMapper.toRequests(
                job, 100L, sampleResult(), ALL_VISIBLE, ids -> List.of()))
        .isEmpty();
  }

  /** WD-1469: 받을 수 없는 사용자(정지·제거·비활성)는 CHAT·EMAIL 어느 채널에서도 수신자가 되지 않는다. */
  @Test
  void toRequests_unreceivableUser_droppedFromAllChannels() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(10, 20)),
                Map.of("type", "EMAIL", "recipientUserIds", List.of(10, 20))));
    ProactiveJobResponse job = sampleJob(config, 99L);
    DeliveryAudience audience = DeliveryAudienceFixtures.visibleFor(99L, 10L, 20L, 99L);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job,
            100L,
            sampleResult(),
            audience,
            ids -> ids.stream().filter(id -> id != 20L).toList());

    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).recipients()).extracting(Recipient::userId).containsExactly(10L);
    assertThat(requests.get(0).recipients().get(0).requestedChannels())
        .containsExactlyInAnyOrder(ChannelType.CHAT, ChannelType.EMAIL);
  }

  /** WD-1469: 수신자를 비워 기본값이 된 작업 주인도 받을 수 없으면 빠지고, 받을 사람이 없으니 요청도 없다. */
  @Test
  void toRequests_ownerDefaultNotReceivable_noRequest() {
    Map<String, Object> config =
        Map.of("channels", List.of(Map.of("type", "EMAIL", "recipientUserIds", List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);

    assertThat(
            ProactiveJobNotificationMapper.toRequests(
                job, 100L, sampleResult(), ALL_VISIBLE, ids -> List.of()))
        .isEmpty();
  }

  /** WD-1469: 외부 이메일 주소는 사용자 필터 대상이 아니다 — 사용자가 모두 걸러져도 외부 주소 요청은 남는다. */
  @Test
  void toRequests_externalEmail_keptWhenAllUsersFiltered() {
    ProactiveJobResponse job =
        sampleJob(chatEmailConfig(List.of(10), List.of("ext@example.com")), 99L);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), ALL_VISIBLE, ids -> List.of());

    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).recipients())
        .extracting(Recipient::externalAddressIfAny)
        .containsExactly("ext@example.com");
    assertThat(requests.get(0).recipients()).extracting(Recipient::userId).containsOnlyNulls();
  }

  /** WD-1469: 필터는 설정 순서의 중복 없는 사용자 id 목록으로 정확히 한 번 불리고, 수신자 순서가 유지된다. */
  @Test
  void toRequests_filterCalledOnceWithDistinctIdsInOrder() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(30, 10)),
                Map.of("type", "EMAIL", "recipientUserIds", List.of(10, 40))));
    ProactiveJobResponse job = sampleJob(config, 99L);
    DeliveryAudience audience = DeliveryAudienceFixtures.visibleFor(99L, 30L, 10L, 40L, 99L);
    List<List<Long>> calls = new ArrayList<>();

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job,
            100L,
            sampleResult(),
            audience,
            ids -> {
              calls.add(new ArrayList<>(ids));
              return ids;
            });

    assertThat(calls).containsExactly(List.of(30L, 10L, 40L));
    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).recipients())
        .extracting(Recipient::userId)
        .containsExactly(30L, 10L, 40L);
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

  /** WD-1466: EMAIL 채널에서 등록 사용자를 비우고 외부 주소만 적었다면 작업 주인에게 한 통 더 보내지 않는다 — 직접 발송 경로와 같은 규칙. */
  @Test
  void email_noRegisteredUsers_externalOnly_doesNotAddJobOwner() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("ext@x.com"))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(1);
    assertThat(req.recipients().get(0).userId()).isNull();
    assertThat(req.recipients().get(0).externalAddressIfAny()).isEqualTo("ext@x.com");
  }

  /** WD-1466: 등록 사용자도 외부 주소도 모두 비었을 때만 작업 주인이 기본 수신자다. */
  @Test
  void email_noRegisteredUsers_noExternal_defaultsToJobOwner() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "EMAIL", "recipientUserIds", List.of(), "recipientEmails", List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(1);
    assertThat(req.recipients().get(0).userId()).isEqualTo(99L);
    assertThat(req.recipients().get(0).requestedChannels()).containsExactly(ChannelType.EMAIL);
  }

  /**
   * WD-1466: 공백뿐인 외부 주소도 「적어 둔 것」으로 본다 — 직접 발송(EmailDeliveryChannel)이 원 목록으로 판정해 주인에게 대신 보내지 않고
   * 「수신자 없음」으로 실패하는 것과 같다. 아웃박스도 주인을 넣지 않아 두 경로가 같은 판정이다(공백 주소는 수신자가 되지 못하므로 요청이 없다).
   */
  @Test
  void email_noRegisteredUsers_blankOnlyExternal_noOwnerDefault() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("  "))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    List<NotificationRequest> requests =
        ProactiveJobNotificationMapper.toRequests(
            job, 100L, sampleResult(), ALL_VISIBLE, ALL_RECEIVABLE);

    assertThat(requests).isEmpty();
  }

  /** WD-1466: 외부 주소 예외는 EMAIL 채널에만 적용된다 — CHAT 채널은 사용자를 비우면 여전히 작업 주인에게 간다. */
  @Test
  void chat_noRegisteredUsers_stillDefaultsToJobOwner_whenEmailHasExternal() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("ext@x.com"))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(2);
    Recipient owner = req.recipients().get(0);
    assertThat(owner.userId()).isEqualTo(99L);
    assertThat(owner.requestedChannels()).containsExactly(ChannelType.CHAT);
    Recipient external = req.recipients().get(1);
    assertThat(external.userId()).isNull();
    assertThat(external.externalAddressIfAny()).isEqualTo("ext@x.com");
    assertThat(external.requestedChannels()).containsExactly(ChannelType.EMAIL);
  }

  /** WD-1466: EMAIL 채널이 둘이면 채널마다 따로 판정한다 — 주소가 빈 두 번째 채널 때문에 주인이 EMAIL 수신자가 된다. */
  @Test
  void email_twoChannels_judgedPerChannel() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("a@x.com")),
                Map.of(
                    "type", "EMAIL", "recipientUserIds", List.of(), "recipientEmails", List.of())));
    ProactiveJobResponse job = sampleJob(config, 99L);

    NotificationRequest req = single(job, 100L, sampleResult(), ALL_VISIBLE);

    assertThat(req.recipients()).hasSize(2);
    assertThat(req.recipients().get(0).userId()).isEqualTo(99L);
    assertThat(req.recipients().get(0).requestedChannels()).containsExactly(ChannelType.EMAIL);
    assertThat(req.recipients().get(1).externalAddressIfAny()).isEqualTo("a@x.com");
  }

  /** 채널 하나짜리 config — 수신자 id·외부 주소만 바꿔 쓴다. */
  private static Map<String, Object> channelConfig(
      String type, List<Integer> userIds, List<String> emails) {
    return Map.of(
        "channels",
        List.of(Map.of("type", type, "recipientUserIds", userIds, "recipientEmails", emails)));
  }

  private static UserResponse user(long id, String email) {
    return new UserResponse(id, "u" + id, email, "이름" + id, true, LocalDateTime.now(), false);
  }

  /**
   * toRequestsByActiveUsers 로 만든 요청들의 수신자를 모두 펼친다 — 판정 묶음이 갈려도 주소 거르기를 한 번에 본다(WD-1463·WD-1472).
   */
  private List<Recipient> recipientsOf(
      ProactiveJobResponse job, Function<List<Long>, List<UserResponse>> activeUsers) {
    return ProactiveJobNotificationMapper.toRequestsByActiveUsers(
            job, 100L, sampleResult(), DeliveryAudienceFixtures.visibleFor(99L, 20L), activeUsers)
        .stream()
        .flatMap(r -> r.recipients().stream())
        .toList();
  }

  @Test
  void externalEmailSameAsRegisteredUser_isNotDuplicated() {
    ProactiveJobResponse job =
        sampleJob(channelConfig("EMAIL", List.of(20), List.of("B@X.com")), 99L);

    List<Recipient> recipients = recipientsOf(job, ids -> List.of(user(20L, "b@x.com")));

    // 등록 사용자 20 하나뿐 — 같은 주소의 외부 수신자는 만들지 않는다(직접 발송 경로 WD-299 와 같게)
    assertThat(recipients).hasSize(1);
    assertThat(recipients.get(0).userId()).isEqualTo(20L);
  }

  @Test
  void externalEmailSameAsChatOnlyUser_isKept() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT", "recipientUserIds", List.of(20), "recipientEmails", List.of()),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(),
                    "recipientEmails",
                    List.of("b@x.com"))));
    // EMAIL 채널은 등록 사용자 없이 외부 주소만 적어 작업 주인도 EMAIL 수신자가 아니다(WD-1466) — 20 은 CHAT 만
    ProactiveJobResponse job = sampleJob(config, 99L);

    // 실제 리졸버처럼 요청한 id 만 돌려준다 — EMAIL 로 받는 등록 사용자가 없어 20 은 해석 대상이 아니다
    List<Recipient> recipients =
        recipientsOf(job, ids -> ids.contains(20L) ? List.of(user(20L, "b@x.com")) : List.of());

    assertThat(recipients).anyMatch(r -> r.userId() == null);
  }

  @Test
  void externalEmailOfInactiveUser_isKept() {
    ProactiveJobResponse job =
        sampleJob(channelConfig("EMAIL", List.of(20), List.of("b@x.com")), 99L);

    // 정지·제거돼 activeUsers 가 못 찾은 사용자의 주소는 외부 수신자로 그대로 간다
    assertThat(recipientsOf(job, ids -> List.of())).anyMatch(r -> r.userId() == null);
  }

  /**
   * 사용자 조회(DB)가 실패하면 예외가 그대로 전파되고 요청은 하나도 만들어지지 않는다(WD-1472) — fail-closed. 정지 여부를 모르는 사람에게 보내지
   * 않는다.
   */
  @Test
  void externalEmailLookupFailure_propagatesAndBuildsNoRequest() {
    ProactiveJobResponse job =
        sampleJob(channelConfig("EMAIL", List.of(20), List.of("b@x.com")), 99L);

    assertThatThrownBy(
            () ->
                recipientsOf(
                    job,
                    ids -> {
                      throw new IllegalStateException("db down");
                    }))
        .isInstanceOf(IllegalStateException.class);
  }

  /** 외부 주소의 앞뒤 공백·대소문자가 달라도 등록 사용자 주소와 같은 사람으로 본다 — addressKey 로 대조(WD-1472). */
  @Test
  void externalEmail_paddedAndMixedCase_matchesRegisteredUser() {
    ProactiveJobResponse job =
        sampleJob(channelConfig("EMAIL", List.of(20), List.of("  B@X.COM ")), 99L);

    List<Recipient> recipients = recipientsOf(job, ids -> List.of(user(20L, "b@x.com")));

    assertThat(recipients).extracting(Recipient::userId).containsExactly(20L);
  }

  /** 조회는 설정 순서의 중복 없는 사용자 id 목록으로 정확히 한 번만 불린다(WD-1472). */
  @Test
  void activeUsers_calledOnceWithDistinctIdsInOrder() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(30, 10)),
                Map.of(
                    "type",
                    "EMAIL",
                    "recipientUserIds",
                    List.of(10, 40),
                    "recipientEmails",
                    List.of("ext@example.com"))));
    ProactiveJobResponse job = sampleJob(config, 99L);
    List<List<Long>> calls = new ArrayList<>();

    List<Recipient> recipients =
        recipientsOf(
            job,
            ids -> {
              calls.add(new ArrayList<>(ids));
              return ids.stream().map(id -> user(id, id + "@x.com")).toList();
            });

    assertThat(calls).isEqualTo(List.of(List.of(30L, 10L, 40L)));
    assertThat(recipients).extracting(Recipient::userId).containsExactly(30L, 10L, 40L, null);
    assertThat(recipients.get(3).externalAddressIfAny()).isEqualTo("ext@example.com");
  }

  /** 조회가 돌려주지 않은(받을 수 없는) 사용자는 모든 채널에서 빠진다(WD-1472). */
  @Test
  void activeUsers_notReceivable_droppedFromAllChannels() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of("type", "CHAT", "recipientUserIds", List.of(10, 20)),
                Map.of("type", "EMAIL", "recipientUserIds", List.of(10, 20))));
    ProactiveJobResponse job = sampleJob(config, 99L);

    List<Recipient> recipients = recipientsOf(job, ids -> List.of(user(10L, "10@x.com")));

    assertThat(recipients).extracting(Recipient::userId).containsExactly(10L);
  }

  /**
   * 수신 사용자가 없어도 조회는 한 번(빈 id 목록) 불리고 사용자 수신자는 없다(WD-1472). 채널이 빈 목록이면 소유자 CHAT 이 되므로(WD-1480)
   * 외부 주소만 적은 EMAIL 채널로 「사용자 없음」을 만든다 — 외부 주소를 적으면 소유자 기본값이 붙지 않는다(WD-1466).
   */
  @Test
  void activeUsers_calledOnceEvenWithoutUsers() {
    ProactiveJobResponse job =
        sampleJob(channelConfig("EMAIL", List.of(), List.of("ext@example.com")), 99L);
    List<List<Long>> calls = new ArrayList<>();

    List<Recipient> recipients =
        recipientsOf(
            job,
            ids -> {
              calls.add(new ArrayList<>(ids));
              return List.of();
            });

    assertThat(calls).isEqualTo(List.of(List.of()));
    // 남는 것은 외부 주소 수신자 하나뿐이다(사용자 id 없음)
    assertThat(recipients).extracting(Recipient::userId).containsOnlyNulls().hasSize(1);
  }

  @Test
  void externalEmailDifferentFromUser_isKept() {
    ProactiveJobResponse job =
        sampleJob(channelConfig("EMAIL", List.of(20), List.of("other@x.com")), 99L);

    assertThat(recipientsOf(job, ids -> List.of(user(20L, "b@x.com")))).hasSize(2);
  }
}
