package com.smartfirehub.proactive.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.notification.dto.NotificationEvent;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.repository.ProactiveMessageRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.user.dto.UserResponse;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

class ChatDeliveryChannelTest extends IntegrationTestBase {

  @Autowired private ChatDeliveryChannel chatDeliveryChannel;

  @MockitoBean private ProactiveMessageRepository messageRepository;
  // SSE 알림 전송은 기반(IntegrationTestBase)의 공통 spy sseEmitterRegistrySpy 로 검증한다(WD-1428).
  // 여기서 다시 목으로 두면 기반 spy 필드가 목을 쥐고 컨텍스트가 갈린다.
  // 테스트 수신자에게 열린 SSE 연결이 없어 실제 전송은 아무 일도 하지 않는다.
  @MockitoBean private ActiveRecipientResolver recipientResolver;

  /** 기본: 지정한 수신자가 모두 받을 수 있다(해석기를 통과시킨다). 거르는 경우는 해당 테스트가 따로 스텁한다. */
  @BeforeEach
  void allRecipientsReceivable() {
    when(recipientResolver.activeUsers(any()))
        .thenAnswer(
            inv ->
                inv.<List<Long>>getArgument(0).stream()
                    .map(id -> new UserResponse(id, "u" + id, null, "u" + id, true, null))
                    .toList());
  }

  /** WD-172: 정지·제거돼 해석기가 거른 수신자에게는 메시지도 알림도 만들지 않는다 — 남은 수신자는 그대로 받는다. */
  @Test
  void deliver_skipsRecipientsTheResolverDrops() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10, 20),
                    "recipientEmails", List.of())));
    when(recipientResolver.activeUsers(List.of(10L, 20L)))
        .thenReturn(List.of(new UserResponse(10L, "u10", null, "u10", true, null)));
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        makeJob(99L, config), 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(99L, 10L, 20L));

    verify(messageRepository).create(eq(10L), eq(1L), anyString(), any(), anyString());
    verify(messageRepository, never()).create(eq(20L), anyLong(), anyString(), any(), anyString());
    verify(sseEmitterRegistrySpy, never()).broadcast(eq(20L), any());
  }

  /** WD-172: 받을 사람이 아무도 없으면 던진다 — 정상 반환이면 실행 기록에 「채팅으로 전달됨」이 거짓으로 남는다. */
  @Test
  void deliver_noReceivableRecipient_throws() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(20),
                    "recipientEmails", List.of())));
    when(recipientResolver.activeUsers(List.of(20L))).thenReturn(List.of());

    assertThatThrownBy(
            () ->
                chatDeliveryChannel.deliver(
                    makeJob(99L, config),
                    1L,
                    makeResult(),
                    DeliveryAudienceFixtures.visibleFor(99L, 20L)))
        .hasMessageContaining("받을 수 있는 수신자가 없습니다");
    verify(messageRepository, never())
        .create(anyLong(), anyLong(), anyString(), any(), anyString());
  }

  /** WD-767: 출처 미확인 수치가 있으면 채팅 메시지 contentMap summary 에 경고 한 줄이 붙는다. */
  @Test
  @SuppressWarnings("unchecked")
  void deliver_미확인수치가_있으면_summary에_경고를_붙인다() {
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10),
                    "recipientEmails", List.of())));
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);
    ProactiveResult result =
        new ProactiveResult(
            "Test Report",
            List.of(),
            null,
            null,
            "요약",
            new ProactiveResult.NumberCheck(true, List.of(), 3));

    chatDeliveryChannel.deliver(
        makeJob(99L, config), 1L, result, DeliveryAudienceFixtures.visibleFor(99L, 10L));

    ArgumentCaptor<Map<String, Object>> content = ArgumentCaptor.forClass(Map.class);
    verify(messageRepository).create(eq(10L), eq(1L), anyString(), content.capture(), anyString());
    assertThat(content.getValue().get("summary"))
        .isEqualTo("⚠ 출처를 확인하지 못한 수치 3개가 있습니다 — 실행 결과 화면에서 확인하세요.\n\n요약");
  }

  private ProactiveResult makeResult() {
    return new ProactiveResult("Test Report", List.of(), null, null, null, null);
  }

  /**
   * id, userId, templateId, templateName, name, prompt, cronExpression, timezone, enabled, config,
   * lastExecutedAt, nextExecuteAt, createdAt, updatedAt, lastExecution
   */
  private ProactiveJobResponse makeJob(Long userId, Map<String, Object> config) {
    return new ProactiveJobResponse(
        1L,
        userId,
        null,
        null,
        "Test Job",
        "prompt",
        "0 9 * * *",
        "Asia/Seoul",
        true,
        null,
        config,
        null,
        null,
        null,
        null,
        null);
  }

  @Test
  void deliver_withRecipientUserIds_createsMessageForEach() {
    // 3 recipients in new-format config
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10, 20, 30),
                    "recipientEmails", List.of())));
    ProactiveJobResponse job = makeJob(99L, config);

    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L)
        .thenReturn(101L)
        .thenReturn(102L);

    chatDeliveryChannel.deliver(
        job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(99L, 10L, 20L, 30L));

    // 3 messages created, each to the correct userId
    verify(messageRepository, times(3)).create(anyLong(), eq(1L), anyString(), any(), anyString());
    verify(sseEmitterRegistrySpy).broadcast(eq(10L), any());
    verify(sseEmitterRegistrySpy).broadcast(eq(20L), any());
    verify(sseEmitterRegistrySpy).broadcast(eq(30L), any());
    // job owner (99) must NOT receive directly
    verify(sseEmitterRegistrySpy, never()).broadcast(eq(99L), any());
  }

  @Test
  void deliver_withEmptyRecipients_defaultsToJobOwner() {
    // new-format config with empty recipientUserIds -> fall back to owner
    Map<String, Object> config =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(),
                    "recipientEmails", List.of())));
    ProactiveJobResponse job = makeJob(99L, config);

    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(99L));

    verify(messageRepository, times(1)).create(eq(99L), eq(1L), anyString(), any(), anyString());
    verify(sseEmitterRegistrySpy).broadcast(eq(99L), any());
  }

  @Test
  void deliver_withOldConfig_defaultsToJobOwner() {
    // old-format config: channels as string list
    Map<String, Object> config = Map.of("channels", List.of("CHAT"), "targets", "ALL");
    ProactiveJobResponse job = makeJob(99L, config);

    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(job, 1L, makeResult(), DeliveryAudienceFixtures.visibleFor(99L));

    // old format -> recipientUserIds empty -> falls back to job owner
    verify(messageRepository, times(1)).create(eq(99L), eq(1L), anyString(), any(), anyString());
    verify(sseEmitterRegistrySpy).broadcast(eq(99L), any());
  }

  // ── WD-1423: 열 수 없는 리포트는 채팅 메시지에도 요약 대신 짧은 안내만 저장한다 ──────────

  private ProactiveJobResponse chatJobToUser10() {
    return makeJob(
        99L,
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(10),
                    "recipientEmails", List.of()))));
  }

  /** 요약 원문과 경고 줄이 붙는 결과. */
  private ProactiveResult secretResult() {
    return new ProactiveResult(
        "Test Report",
        List.of(),
        null,
        null,
        "비밀요약원문-XYZ",
        new ProactiveResult.NumberCheck(true, List.of(), 3));
  }

  @SuppressWarnings("unchecked")
  private String storedSummary() {
    ArgumentCaptor<Map<String, Object>> content = ArgumentCaptor.forClass(Map.class);
    verify(messageRepository).create(eq(10L), eq(1L), anyString(), content.capture(), anyString());
    return (String) content.getValue().get("summary");
  }

  /** 기준 3: BLOCKED — 저장 summary 는 짧은 BLOCKED 문구, 원문·경고 줄 없음. */
  @Test
  void deliver_blocked_storesShortNotice() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        chatJobToUser10(),
        1L,
        secretResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    assertThat(storedSummary())
        .isEqualTo("보안 등급 정책에 따라 리포트 요약을 싣지 않았습니다.")
        .doesNotContain("비밀요약원문")
        .doesNotContain("출처를 확인하지 못한 수치");
  }

  @Test
  void deliver_unknown_storesUnknownShortNotice() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        chatJobToUser10(),
        1L,
        secretResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    assertThat(storedSummary())
        .isEqualTo("리포트 보안 등급을 확인하지 못해 리포트 요약을 싣지 않았습니다.")
        .doesNotContain("비밀요약원문")
        .doesNotContain("출처를 확인하지 못한 수치");
  }

  /** 저장 title 인자·contentMap title·SSE title 을 한꺼번에 확인한다(WD-1442). */
  @SuppressWarnings("unchecked")
  private void assertAllTitlesAre(String expected) {
    ArgumentCaptor<String> titleArg = ArgumentCaptor.forClass(String.class);
    ArgumentCaptor<Map<String, Object>> content = ArgumentCaptor.forClass(Map.class);
    verify(messageRepository)
        .create(eq(10L), eq(1L), titleArg.capture(), content.capture(), anyString());
    assertThat(titleArg.getValue()).isEqualTo(expected);
    assertThat(content.getValue().get("title")).isEqualTo(expected);
    ArgumentCaptor<NotificationEvent> event = ArgumentCaptor.forClass(NotificationEvent.class);
    verify(sseEmitterRegistrySpy).broadcast(eq(10L), event.capture());
    assertThat(event.getValue().title()).isEqualTo(expected);
  }

  @Test
  void deliver_blocked_titleIsJobName() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        chatJobToUser10(),
        1L,
        secretResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    assertAllTitlesAre(chatJobToUser10().name());
  }

  @Test
  void deliver_unknown_titleIsJobName() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        chatJobToUser10(),
        1L,
        secretResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.UNKNOWN));

    assertAllTitlesAre(chatJobToUser10().name());
  }

  @Test
  void deliver_visible_titleIsAiTitle() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        chatJobToUser10(), 1L, secretResult(), DeliveryAudienceFixtures.visibleFor(99L, 10L));

    assertAllTitlesAre("Test Report");
  }

  // ── WD-1459: 수신자별 등급 판정 — 같은 리포트라도 받는 사람마다 가림이 다르다 ──────────

  private ProactiveJobResponse chatJobToUsers(Integer... ids) {
    return makeJob(
        99L,
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "CHAT",
                    "recipientUserIds", List.of(ids),
                    "recipientEmails", List.of()))));
  }

  /** 수신자 id → (저장 title 인자, 저장 summary) 를 모아 돌려준다. */
  @SuppressWarnings("unchecked")
  private Map<Long, String[]> storedByRecipient(int expectedCount) {
    ArgumentCaptor<Long> userArg = ArgumentCaptor.forClass(Long.class);
    ArgumentCaptor<String> titleArg = ArgumentCaptor.forClass(String.class);
    ArgumentCaptor<Map<String, Object>> content = ArgumentCaptor.forClass(Map.class);
    verify(messageRepository, times(expectedCount))
        .create(userArg.capture(), eq(1L), titleArg.capture(), content.capture(), anyString());
    Map<Long, String[]> stored = new java.util.HashMap<>();
    for (int i = 0; i < expectedCount; i++) {
      assertThat(content.getAllValues().get(i).get("title"))
          .isEqualTo(titleArg.getAllValues().get(i));
      stored.put(
          userArg.getAllValues().get(i),
          new String[] {
            titleArg.getAllValues().get(i), (String) content.getAllValues().get(i).get("summary")
          });
    }
    return stored;
  }

  private String sseTitleOf(Long userId) {
    ArgumentCaptor<NotificationEvent> event = ArgumentCaptor.forClass(NotificationEvent.class);
    verify(sseEmitterRegistrySpy).broadcast(eq(userId), event.capture());
    return event.getValue().title();
  }

  /**
   * 기준: 주인 VISIBLE, 수신자 A(주인)=VISIBLE · B=BLOCKED — A 는 AI 제목·원문 요약, B 는 작업 이름 제목·짧은 안내만 받는다(저장·SSE
   * 모두).
   */
  @Test
  void deliver_perRecipientAccess_masksOnlyBlockedRecipient() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(
                99L, ReportDeliveryAccess.VISIBLE,
                10L, ReportDeliveryAccess.BLOCKED));

    chatDeliveryChannel.deliver(chatJobToUsers(99, 10), 1L, secretResult(), audience);

    Map<Long, String[]> stored = storedByRecipient(2);
    assertThat(stored.get(99L)[0]).isEqualTo("Test Report");
    assertThat(stored.get(99L)[1]).contains("비밀요약원문-XYZ");
    assertThat(stored.get(10L)[0]).isEqualTo("Test Job");
    assertThat(stored.get(10L)[1])
        .isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice())
        .doesNotContain("비밀요약원문");
    assertThat(sseTitleOf(99L)).isEqualTo("Test Report");
    assertThat(sseTitleOf(10L)).isEqualTo("Test Job");
  }

  /** 주인이 못 보는 리포트는 수신자가 볼 수 있어도 모두에게 가린다(주인 판정이 상한). */
  @Test
  void deliver_ownerBlocked_masksEveryone() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);

    chatDeliveryChannel.deliver(
        chatJobToUsers(99, 10),
        1L,
        secretResult(),
        DeliveryAudience.ofOwner(ReportDeliveryAccess.BLOCKED));

    Map<Long, String[]> stored = storedByRecipient(2);
    for (Long id : List.of(99L, 10L)) {
      assertThat(stored.get(id)[0]).isEqualTo("Test Job");
      assertThat(stored.get(id)[1]).isEqualTo(ReportDeliveryAccess.BLOCKED.shortNotice());
      assertThat(sseTitleOf(id)).isEqualTo("Test Job");
    }
  }

  /** 한 수신자의 등급 조회가 실패(UNKNOWN)해도 그 사람만 가려지고 나머지는 그대로 받는다. */
  @Test
  void deliver_oneRecipientUnknown_othersStillDelivered() {
    when(messageRepository.create(anyLong(), anyLong(), anyString(), any(), anyString()))
        .thenReturn(100L);
    DeliveryAudience audience =
        new DeliveryAudience(
            99L,
            ReportDeliveryAccess.VISIBLE,
            Map.of(
                99L, ReportDeliveryAccess.VISIBLE,
                10L, ReportDeliveryAccess.UNKNOWN,
                20L, ReportDeliveryAccess.VISIBLE));

    chatDeliveryChannel.deliver(chatJobToUsers(99, 10, 20), 1L, secretResult(), audience);

    Map<Long, String[]> stored = storedByRecipient(3);
    assertThat(stored.get(10L)[0]).isEqualTo("Test Job");
    assertThat(stored.get(10L)[1]).isEqualTo(ReportDeliveryAccess.UNKNOWN.shortNotice());
    assertThat(stored.get(99L)[0]).isEqualTo("Test Report");
    assertThat(stored.get(20L)[0]).isEqualTo("Test Report");
    assertThat(stored.get(20L)[1]).contains("비밀요약원문-XYZ");
  }
}
