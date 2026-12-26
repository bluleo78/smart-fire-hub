package com.smartfirehub.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.NotificationRequest;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.notification.repository.NotificationOutboxRepository;
import com.smartfirehub.notification.repository.NotificationOutboxRepository.NotificationOutboxRow;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.repository.UserChannelPreferenceRepository;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.junit.jupiter.MockitoExtension;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/** NotificationDispatcher 라우팅/멱등성 키/forcedChat 분기 단위 검증. */
@ExtendWith(MockitoExtension.class)
class NotificationDispatcherTest {

  private final RoutingResolver routingResolver = org.mockito.Mockito.mock(RoutingResolver.class);
  private final NotificationOutboxRepository outboxRepo =
      org.mockito.Mockito.mock(NotificationOutboxRepository.class);
  private final IdempotencyKeyGenerator keyGen = new IdempotencyKeyGenerator();
  private final OutboxNotifier notifier = org.mockito.Mockito.mock(OutboxNotifier.class);
  private final ObjectMapper objectMapper = JsonMapper.builderWithJackson2Defaults().build();

  private NotificationDispatcher enabled() {
    return new NotificationDispatcher(
        routingResolver, outboxRepo, keyGen, notifier, objectMapper, true);
  }

  private NotificationDispatcher disabled() {
    return new NotificationDispatcher(
        routingResolver, outboxRepo, keyGen, notifier, objectMapper, false);
  }

  @Test
  void enqueue_insertsOneRowPerResolvedChannel() {
    Recipient r = new Recipient(1L, null, EnumSet.of(ChannelType.SLACK, ChannelType.EMAIL));
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT", null, 99L, UUID.randomUUID(), samplePayload(), null, List.of(r));
    when(routingResolver.resolve(r))
        .thenReturn(
            new ResolvedRouting(List.of(ChannelType.SLACK, ChannelType.EMAIL), Map.of(), false));

    enabled().enqueue(req);

    ArgumentCaptor<NotificationOutboxRow> captor =
        ArgumentCaptor.forClass(NotificationOutboxRow.class);
    verify(outboxRepo, times(2)).insertIfAbsent(captor.capture());
    assertThat(captor.getAllValues())
        .extracting(NotificationOutboxRow::channelType)
        .containsExactlyInAnyOrder(ChannelType.SLACK, ChannelType.EMAIL);
    verify(notifier).notifyOutboxNew();
  }

  @Test
  void enqueue_advisesUserWhenForcedChatFallback_withSkippedChannels() {
    // SLACK이 skip되어 CHAT 강제 폴백된 경우 → advisory 발송해야 함
    Recipient r = new Recipient(1L, null, EnumSet.of(ChannelType.SLACK));
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT", null, 99L, UUID.randomUUID(), samplePayload(), null, List.of(r));
    when(routingResolver.resolve(r))
        .thenReturn(
            new ResolvedRouting(
                List.of(ChannelType.CHAT), Map.of(ChannelType.SLACK, "BINDING_MISSING"), true));

    enabled().enqueue(req);

    // CHAT 본문 1건 + CHANNEL_ADVISORY 1건 = 2 INSERT
    verify(outboxRepo, times(2)).insertIfAbsent(any());
  }

  @Test
  void enqueue_noAdvisory_whenEmptyRequestedChannelsCauseForcedChat() {
    // requestedChannels가 비어있어 CHAT 강제 폴백된 경우 → advisory 발송 안 함
    Recipient r = new Recipient(1L, null, EnumSet.noneOf(ChannelType.class));
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT", null, 99L, UUID.randomUUID(), samplePayload(), null, List.of(r));
    when(routingResolver.resolve(r))
        .thenReturn(
            // skippedReasons 없음: requestedChannels가 비어있던 경우
            new ResolvedRouting(List.of(ChannelType.CHAT), Map.of(), true));

    enabled().enqueue(req);

    // CHAT 본문 1건만, CHANNEL_ADVISORY 없음
    ArgumentCaptor<NotificationOutboxRow> captor =
        ArgumentCaptor.forClass(NotificationOutboxRow.class);
    verify(outboxRepo, times(1)).insertIfAbsent(captor.capture());
    assertThat(captor.getValue().channelType()).isEqualTo(ChannelType.CHAT);
  }

  /** WD-1459: 라우팅이 빈 채널 목록(폴백 억제)을 돌려주면 outbox 행도 안내도 만들지 않는다. */
  @Test
  void enqueue_emptyResolvedWithoutForcedFallback_insertsNothing() {
    Recipient r = new Recipient(1L, null, EnumSet.of(ChannelType.EMAIL), true);
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT", null, 99L, UUID.randomUUID(), samplePayload(), null, List.of(r));
    when(routingResolver.resolve(r))
        .thenReturn(new ResolvedRouting(List.of(), Map.of(ChannelType.EMAIL, "OPTED_OUT"), false));

    enabled().enqueue(req);

    verify(outboxRepo, never()).insertIfAbsent(any());
  }

  // 외부 수신자 둘(userId=null)이 실제 RoutingResolver 를 거쳐도 EMAIL 행 둘이 서로 다른 키로 적재돼야 한다.
  // 모킹된 resolver 로는 실제 NPE(저장소 조회 시 userId 언박싱)를 못 잡으므로 저장소만 모킹하고 호출 금지를 검증한다 (WD-1461).
  @Test
  void enqueue_externalRecipients_realResolver_insertsDistinctEmailRows() {
    UserChannelPreferenceRepository prefRepo =
        org.mockito.Mockito.mock(UserChannelPreferenceRepository.class);
    UserChannelBindingRepository bindingRepo =
        org.mockito.Mockito.mock(UserChannelBindingRepository.class);
    NotificationDispatcher dispatcher =
        new NotificationDispatcher(
            new RoutingResolver(
                prefRepo,
                bindingRepo,
                org.mockito.Mockito.mock(
                    com.smartfirehub.notification.repository.SlackWorkspaceRepository.class)),
            outboxRepo,
            keyGen,
            notifier,
            objectMapper,
            true);
    Recipient a = new Recipient(null, "a@x.com", EnumSet.of(ChannelType.EMAIL));
    Recipient b = new Recipient(null, "b@x.com", EnumSet.of(ChannelType.EMAIL));
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT", null, 99L, UUID.randomUUID(), samplePayload(), null, List.of(a, b));

    dispatcher.enqueue(req);

    ArgumentCaptor<NotificationOutboxRow> captor =
        ArgumentCaptor.forClass(NotificationOutboxRow.class);
    verify(outboxRepo, times(2)).insertIfAbsent(captor.capture());
    assertThat(captor.getAllValues())
        .extracting(NotificationOutboxRow::idempotencyKey)
        .doesNotHaveDuplicates();
    // CHAT·ADVISORY 행 없이 EMAIL 만 적재된다
    assertThat(captor.getAllValues())
        .extracting(NotificationOutboxRow::channelType)
        .containsExactly(ChannelType.EMAIL, ChannelType.EMAIL);
    // 외부 수신자는 선호·바인딩 저장소를 조회하지 않는다
    org.mockito.Mockito.verifyNoInteractions(prefRepo, bindingRepo);
  }

  @Test
  void enqueue_disabledFlag_doesNothing() {
    Recipient r = new Recipient(1L, null, EnumSet.of(ChannelType.CHAT));
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT", null, 99L, UUID.randomUUID(), samplePayload(), null, List.of(r));

    disabled().enqueue(req);

    verify(outboxRepo, never()).insertIfAbsent(any());
    verify(notifier, never()).notifyOutboxNew();
  }

  @Test
  void enqueue_autoGeneratesCorrelationIdWhenNull() {
    Recipient r = new Recipient(1L, null, EnumSet.of(ChannelType.CHAT));
    NotificationRequest req =
        new NotificationRequest(
            "TEST_EVENT",
            null,
            99L,
            null, // null correlationId
            samplePayload(),
            null,
            List.of(r));
    when(routingResolver.resolve(r))
        .thenReturn(new ResolvedRouting(List.of(ChannelType.CHAT), Map.of(), false));

    enabled().enqueue(req);

    ArgumentCaptor<NotificationOutboxRow> captor =
        ArgumentCaptor.forClass(NotificationOutboxRow.class);
    verify(outboxRepo).insertIfAbsent(captor.capture());
    assertThat(captor.getValue().correlationId()).isNotNull();
  }

  private Payload samplePayload() {
    return new Payload(
        Payload.PayloadType.STANDARD,
        "t",
        "s",
        List.of(),
        List.of(),
        List.of(),
        Map.of(),
        Map.of());
  }
}
