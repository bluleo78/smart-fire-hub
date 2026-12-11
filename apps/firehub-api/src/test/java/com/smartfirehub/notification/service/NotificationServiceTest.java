package com.smartfirehub.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentCaptor.forClass;
import static org.mockito.Mockito.*;

import com.smartfirehub.notification.dto.NotificationEvent;
import com.smartfirehub.pipeline.event.PipelineCompletedEvent;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * NotificationService 통합 테스트.
 *
 * <p>onPipelineCompleted, notifyImportCompleted, notifyDatasetChanged 3개 public 메서드 커버.
 * SseEmitterRegistry는 기반의 공통 spy({@code sseEmitterRegistrySpy})로 broadcast 호출 및 NotificationEvent
 * 내용을 검증한다(WD-1428). @Async 메서드(onPipelineCompleted)는 직접 호출하여 동기적으로 검증한다.
 */
class NotificationServiceTest extends IntegrationTestBase {

  @Autowired private NotificationService notificationService;

  /*
   * 공유 컨텍스트에서 흔들리지 않게 이 시험만 쓰는 사용자·엔터티 ID(WD-1428). 공통 spy 는 같은 컨텍스트의 다른 시험이 남긴 @Async 알림
   * (예: 다른 시험의 파이프라인 완료 → 사용자 1·2 알림)도 기록하므로, 1L·2L 같은 흔한 ID 로 verify(times(n))·captor 를 걸면 남의
   * 호출이 섞일 수 있다. 시드·픽스처가 쓰지 않는 큰 값으로 고정해 사용자 키로 거르고, 사용자 키가 없는 호출(테넌트 단위 전송·「안 보냄」
   * 단언)은 argThat 으로 이 시험의 엔터티 ID 를 단 이벤트만 본다.
   */
  private static final long USER_A = 9_428_001L;
  private static final long USER_B = 9_428_002L;
  private static final long USER_C = 9_428_004L;
  private static final long PIPELINE_NO_OWNER = 9_428_130L;
  private static final long DATASET_CHANGED = 9_428_150L;

  /** 이 시험이 만든 엔터티 ID 를 단 알림만 고르는 매처. */
  private static NotificationEvent eventFor(long entityId) {
    return argThat(e -> e != null && Long.valueOf(entityId).equals(e.entityId()));
  }

  /*
   * SseEmitterRegistry 는 기반(IntegrationTestBase)의 공통 spy sseEmitterRegistrySpy 로 검증한다(WD-1428). 예전처럼 여기서
   * 다시 @MockitoBean 으로 두면 기반 spy 필드가 조용히 목을 쥐고 이 클래스만 따로 컨텍스트를 띄운다. 테스트 사용자에게 열린 SSE
   * 연결이 없으므로 실제 broadcast 는 보낼 곳이 없어 아무 일도 하지 않는다 — 호출 여부와 인자만 본다.
   */

  // =========================================================================
  // onPipelineCompleted — 성공 케이스
  // =========================================================================

  /**
   * 정상: 파이프라인 COMPLETED 이벤트 수신 시 registry.broadcast()가 호출되고 이벤트 타입이 PIPELINE_COMPLETED, severity가
   * INFO여야 한다.
   */
  @Test
  void onPipelineCompleted_success_broadcastsPipelineCompletedEvent() {
    PipelineCompletedEvent event = new PipelineCompletedEvent(10L, 100L, "COMPLETED", USER_A);

    // @Async 메서드이므로 Awaitility로 비동기 완료를 대기한다
    notificationService.onPipelineCompleted(event);

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(() -> verify(sseEmitterRegistrySpy).broadcast(eq(USER_A), captor.capture()));

    NotificationEvent notification = captor.getValue();
    assertThat(notification.eventType()).isEqualTo("PIPELINE_COMPLETED");
    assertThat(notification.severity()).isEqualTo("INFO");
    assertThat(notification.entityType()).isEqualTo("PIPELINE");
    assertThat(notification.entityId()).isEqualTo(10L);
    assertThat(notification.metadata()).containsEntry("executionId", 100L);
    assertThat(notification.metadata()).containsEntry("status", "COMPLETED");
    assertThat(notification.id()).isNotBlank();
    assertThat(notification.occurredAt()).isNotNull();
  }

  // =========================================================================
  // onPipelineCompleted — 실패 케이스
  // =========================================================================

  /** 정상: 파이프라인 FAILED 이벤트 수신 시 이벤트 타입이 PIPELINE_FAILED, severity가 WARNING이어야 한다. */
  @Test
  void onPipelineCompleted_failed_broadcastsPipelineFailedEvent() {
    PipelineCompletedEvent event = new PipelineCompletedEvent(20L, 200L, "FAILED", USER_B);

    notificationService.onPipelineCompleted(event);

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(() -> verify(sseEmitterRegistrySpy).broadcast(eq(USER_B), captor.capture()));

    NotificationEvent notification = captor.getValue();
    assertThat(notification.eventType()).isEqualTo("PIPELINE_FAILED");
    assertThat(notification.severity()).isEqualTo("WARNING");
    assertThat(notification.title()).isEqualTo("파이프라인 실행 실패");
    // 일반 실패 문구·메타는 불변(WD-230 회귀)
    assertThat(notification.description()).isEqualTo("파이프라인 실행(#200)이 실패했습니다.");
    assertThat(notification.metadata()).doesNotContainKey("interrupted");
  }

  /** WD-230: 중단된 실행은 api 재시작 문구와 interrupted 메타를 싣고, 종류는 PIPELINE_FAILED 다. */
  @Test
  void onPipelineCompleted_interrupted_broadcastsInterruptedMessage() {
    PipelineCompletedEvent event = new PipelineCompletedEvent(40L, 400L, "FAILED", USER_C, true);

    notificationService.onPipelineCompleted(event);

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(() -> verify(sseEmitterRegistrySpy).broadcast(eq(USER_C), captor.capture()));

    NotificationEvent notification = captor.getValue();
    assertThat(notification.eventType()).isEqualTo("PIPELINE_FAILED");
    assertThat(notification.title()).isEqualTo("파이프라인 실행 실패");
    assertThat(notification.description()).isEqualTo("파이프라인 실행(#400)이 api 재시작으로 중단되었습니다.");
    assertThat(notification.metadata()).containsEntry("interrupted", true);
  }

  /**
   * 엣지 케이스: createdBy가 null인 이벤트는 registry.broadcast()가 호출되지 않아야 한다. (알림을 보낼 대상 사용자를 특정할 수 없으므로
   * 스킵) @Async이므로 충분히 대기한 후 interaction이 없음을 검증한다.
   */
  @Test
  void onPipelineCompleted_nullCreatedBy_doesNotBroadcast() throws InterruptedException {
    PipelineCompletedEvent event =
        new PipelineCompletedEvent(PIPELINE_NO_OWNER, 300L, "COMPLETED", null);

    notificationService.onPipelineCompleted(event);

    // @Async 실행이 완료될 수 있도록 잠시 대기 후 이 파이프라인의 알림이 하나도 나가지 않았는지 검증한다.
    // spy 는 하트비트·다른 시험의 알림 같은 남의 호출도 기록하므로 verifyNoInteractions 대신 세 전송 메서드를 이 시험의
    // 파이프라인 ID 를 단 이벤트로 한정해 본다(WD-1428).
    Thread.sleep(500);
    verify(sseEmitterRegistrySpy, never()).broadcast(any(), eventFor(PIPELINE_NO_OWNER));
    verify(sseEmitterRegistrySpy, never())
        .broadcastToUserInTenant(anyLong(), any(), eventFor(PIPELINE_NO_OWNER));
    verify(sseEmitterRegistrySpy, never())
        .broadcastToTenant(anyLong(), eventFor(PIPELINE_NO_OWNER), any());
  }

  // =========================================================================
  // notifyImportCompleted
  // =========================================================================

  /** 정상: 임포트 성공 시 registry.broadcast()가 IMPORT_COMPLETED 이벤트로 호출되어야 한다. */
  @Test
  void notifyImportCompleted_success_broadcastsImportCompletedEvent() {
    notificationService.notifyImportCompleted(USER_A, 100L, "Sales Data", true);

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    verify(sseEmitterRegistrySpy).broadcast(eq(USER_A), captor.capture());

    NotificationEvent notification = captor.getValue();
    assertThat(notification.eventType()).isEqualTo("IMPORT_COMPLETED");
    assertThat(notification.severity()).isEqualTo("INFO");
    assertThat(notification.entityType()).isEqualTo("DATASET");
    assertThat(notification.entityId()).isEqualTo(100L);
    assertThat(notification.metadata()).containsEntry("datasetName", "Sales Data");
    assertThat(notification.title()).isEqualTo("임포트 완료");
  }

  /** 정상: 임포트 실패 시 registry.broadcast()가 IMPORT_FAILED 이벤트 + WARNING severity로 호출되어야 한다. */
  @Test
  void notifyImportCompleted_failure_broadcastsImportFailedEvent() {
    notificationService.notifyImportCompleted(USER_B, 200L, "Bad Data", false);

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    verify(sseEmitterRegistrySpy).broadcast(eq(USER_B), captor.capture());

    NotificationEvent notification = captor.getValue();
    assertThat(notification.eventType()).isEqualTo("IMPORT_FAILED");
    assertThat(notification.severity()).isEqualTo("WARNING");
    assertThat(notification.title()).isEqualTo("임포트 실패");
    assertThat(notification.description()).contains("Bad Data");
  }

  // =========================================================================
  // notifyDatasetChanged
  // =========================================================================

  /** 정상: 데이터셋 변경 알림은 현재 테넌트(1) 범위 브로드캐스트로 DATASET_CHANGED 이벤트를 보낸다(Task 3 D2 — 전체 브로드캐스트 금지). */
  @Test
  void notifyDatasetChanged_broadcastsToCurrentTenant() {
    notificationService.notifyDatasetChanged(DATASET_CHANGED, "Geo Dataset");

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    // 테넌트 단위 전송은 사용자 키가 없어, 같은 테넌트(1)의 다른 시험 알림과 섞이지 않게 이 시험의 데이터셋 ID 로 거른다(WD-1428).
    // 횟수는 argThat 으로 이 시험 이벤트만 세고, 내용은 붙잡은 값들 가운데 이 시험 이벤트를 골라 본다(캡터는 매처 결합 안에서는 붙잡지 않는다).
    verify(sseEmitterRegistrySpy).broadcastToTenant(eq(1L), eventFor(DATASET_CHANGED), any());
    verify(sseEmitterRegistrySpy, atLeastOnce()).broadcastToTenant(eq(1L), captor.capture(), any());
    verify(sseEmitterRegistrySpy, never()).broadcast(any(), eventFor(DATASET_CHANGED));

    NotificationEvent notification =
        captor.getAllValues().stream()
            .filter(e -> Long.valueOf(DATASET_CHANGED).equals(e.entityId()))
            .findFirst()
            .orElseThrow();
    assertThat(notification.eventType()).isEqualTo("DATASET_CHANGED");
    assertThat(notification.severity()).isEqualTo("INFO");
    assertThat(notification.entityType()).isEqualTo("DATASET");
    assertThat(notification.entityId()).isEqualTo(DATASET_CHANGED);
    assertThat(notification.metadata()).containsEntry("datasetName", "Geo Dataset");
    assertThat(notification.title()).isEqualTo("데이터셋 변경");
  }

  /** 정상: 각 NotificationEvent는 고유한 UUID id를 가져야 한다. 두 번 호출 시 서로 다른 id가 생성되어야 한다. */
  @Test
  void notifyImportCompleted_eachCallGeneratesUniqueId() {
    notificationService.notifyImportCompleted(USER_A, 100L, "Dataset A", true);
    notificationService.notifyImportCompleted(USER_A, 101L, "Dataset B", true);

    ArgumentCaptor<NotificationEvent> captor = forClass(NotificationEvent.class);
    verify(sseEmitterRegistrySpy, times(2)).broadcast(eq(USER_A), captor.capture());

    assertThat(captor.getAllValues().get(0).id()).isNotEqualTo(captor.getAllValues().get(1).id());
  }
}
