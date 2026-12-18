package com.smartfirehub.analytics.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import com.smartfirehub.global.util.NormalizedSql;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.executor.ExecutorClient.QueryExecuteResult;
import com.smartfirehub.securitylevel.sql.MysqlQueryService;
import com.smartfirehub.securitylevel.sql.TiberoQueryService;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * 실행기 경로(app.executor.enabled=true)의 저장 쿼리 실행 취소(WD-1245) 단위 테스트 — 실행기 클라이언트를 mock 으로 두고, 서비스가 서버
 * 생성 태그를 실어 보내고 등록부에 취소 함수를 묶는지 확인한다. DB 는 쓰지 않는다.
 */
class AnalyticsQueryExecutorPathCancelTest {

  private static final String UUID_PATTERN =
      "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

  private ExecutorClient executorClient;
  private AnalyticsQueryRunRegistry registry;
  private AnalyticsQueryExecutionService service;

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @BeforeEach
  void setUp() {
    // 직접 경로 밖이어도 검증 단계가 data 스키마 식별자를 해석하므로 테넌트 컨텍스트가 필요하다.
    TenantContext.set(1L);
    executorClient = mock(ExecutorClient.class);
    registry = new AnalyticsQueryRunRegistry();
    TiberoQueryService tibero = mock(TiberoQueryService.class);
    when(tibero.isTibero()).thenReturn(false);
    service =
        new AnalyticsQueryExecutionService(
            mock(DSLContext.class),
            executorClient,
            tibero,
            mock(MysqlQueryService.class),
            mock(DatasetRepository.class),
            registry);
    ReflectionTestUtils.setField(service, "executorEnabled", true);
  }

  private static QueryExecuteResult ok() {
    return new QueryExecuteResult(true, "SELECT", List.of(), List.of(), 0, 0, 1L, false, null);
  }

  private static QueryExecuteResult cancelledByServer() {
    return new QueryExecuteResult(
        false,
        "SELECT",
        List.of(),
        List.of(),
        0,
        0,
        1L,
        false,
        "canceling statement due to user request",
        new ExecutorClient.DbError(0, "canceling statement due to user request", "57014", null));
  }

  private AnalyticsQueryResponse run() {
    return service.execute(NormalizedSql.of("SELECT 1"), 100, true);
  }

  /** 범위 안 실행: UUID 태그를 싣고, 다른 스레드의 취소가 같은 태그로 실행기 취소를 부르며, 응답은 취소 문구다. */
  @Test
  void insideScope_sendsServerTag_cancelCallsExecutorCancelWithSameTag() throws Exception {
    UUID runKey = UUID.randomUUID();
    CountDownLatch cancelSent = new CountDownLatch(1);
    doAnswer(
            inv -> {
              cancelSent.countDown();
              return 1;
            })
        .when(executorClient)
        .cancelQuery(anyString(), anyLong());
    when(executorClient.executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), anyString()))
        .thenAnswer(
            inv -> {
              // 취소는 다른 스레드에서 온다 — 실행이 돌고 있는 동안 취소 신호가 실행기로 간 뒤에야 실행기가 57014 로 답한 셈이다.
              Thread t = new Thread(() -> registry.cancel(7L, runKey));
              t.start();
              assertThat(cancelSent.await(5, TimeUnit.SECONDS)).isTrue();
              return cancelledByServer();
            });

    AtomicReference<AnalyticsQueryResponse> response = new AtomicReference<>();
    try (var scope = registry.open(7L, runKey)) {
      response.set(run());
    }

    ArgumentCaptor<String> runTag = ArgumentCaptor.forClass(String.class);
    verify(executorClient)
        .executeQuery(
            anyString(),
            anyInt(),
            anyBoolean(),
            eq(AdhocSqlErrorMessages.ADHOC_STATEMENT_TIMEOUT_SECONDS),
            runTag.capture());
    assertThat(runTag.getValue()).matches(UUID_PATTERN).isNotEqualTo(runKey.toString());
    verify(executorClient).cancelQuery(runTag.getValue(), 1L);
    assertThat(response.get().error()).isEqualTo(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
  }

  /** 범위 밖 실행: 태그 없이 기존 4-인자 요청을 보내고 취소 호출도 없다. */
  @Test
  void outsideScope_sendsNoTag_andNeverCancels() {
    when(executorClient.executeQuery(anyString(), anyInt(), anyBoolean(), anyInt()))
        .thenReturn(ok());

    AnalyticsQueryResponse response = run();

    assertThat(response.error()).isNull();
    verify(executorClient, never())
        .executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), any());
    verify(executorClient, never()).cancelQuery(anyString(), anyLong());
  }

  /** 묘비: 취소가 먼저 왔으면 실행기를 부르지 않고 취소 문구로 답한다. */
  @Test
  void tombstone_doesNotCallExecutor_returnsCancelledMessage() {
    UUID runKey = UUID.randomUUID();
    registry.cancel(7L, runKey);

    AnalyticsQueryResponse response;
    try (var scope = registry.open(7L, runKey)) {
      response = run();
    }

    assertThat(response.error()).isEqualTo(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
    verify(executorClient, never()).executeQuery(anyString(), anyInt(), anyBoolean(), anyInt());
    verify(executorClient, never())
        .executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), any());
    verify(executorClient, never()).cancelQuery(anyString(), anyLong());
  }

  /** 실행기 응답이 돌아온 뒤 온 취소는 실행기로 가지 않는다(이미 풀렸다). */
  @Test
  void cancelAfterExecuteQueryReturned_doesNotCallExecutorCancel() {
    UUID runKey = UUID.randomUUID();
    when(executorClient.executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), anyString()))
        .thenReturn(ok());

    try (var scope = registry.open(7L, runKey)) {
      AnalyticsQueryResponse response = run();
      assertThat(response.error()).isNull();
      registry.cancel(7L, runKey);
    }

    verify(executorClient, never()).cancelQuery(anyString(), anyLong());
  }

  /** 실행기 호출이 예외로 끝나도 풀린다 — 뒤이은 취소가 실행기로 가지 않는다. */
  @Test
  void executorThrows_unbindsCanceller() {
    UUID runKey = UUID.randomUUID();
    when(executorClient.executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), anyString()))
        .thenThrow(new RuntimeException("connection refused"));

    try (var scope = registry.open(7L, runKey)) {
      AnalyticsQueryResponse response = run();
      assertThat(response.error()).contains("Executor 연결 실패");
      registry.cancel(7L, runKey);
    }

    verify(executorClient, never()).cancelQuery(anyString(), anyLong());
  }

  /** 첫 취소 호출이 0 건(실행기가 아직 태그를 걸기 전)이면 등록부가 다시 시도하고, 1 건이 되면 멈춘다. */
  @Test
  void firstCancelHitsNothing_laterCancelHits_retriesUntilHit() throws Exception {
    UUID runKey = UUID.randomUUID();
    CountDownLatch hit = new CountDownLatch(1);
    when(executorClient.cancelQuery(anyString(), anyLong()))
        .thenReturn(0)
        .thenAnswer(
            inv -> {
              hit.countDown();
              return 1;
            });
    when(executorClient.executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), anyString()))
        .thenAnswer(
            inv -> {
              Thread t = new Thread(() -> registry.cancel(7L, runKey));
              t.start();
              assertThat(hit.await(5, TimeUnit.SECONDS)).isTrue();
              return cancelledByServer();
            });

    AnalyticsQueryResponse response;
    try (var scope = registry.open(7L, runKey)) {
      response = run();
    }

    verify(executorClient, times(2)).cancelQuery(anyString(), eq(1L));
    assertThat(response.error()).isEqualTo(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
  }

  /** 묶는 순간 이미 취소돼 있으면(확인과 묶기 사이의 취소) 실행기에 SQL 을 보내지 않는다. */
  @Test
  void cancelledRightAfterBind_doesNotCallExecutorQuery() {
    UUID runKey = UUID.randomUUID();
    // 첫 isCurrentCancelled 확인(execute 진입)은 통과하고 묶은 직후 확인에서 취소가 보이는 상황을 spy 로 만든다.
    var spyRegistry = org.mockito.Mockito.spy(registry);
    org.mockito.Mockito.doReturn(false).doReturn(true).when(spyRegistry).isCurrentCancelled();
    var racing =
        new AnalyticsQueryExecutionService(
            mock(DSLContext.class),
            executorClient,
            tiberoStub(),
            mock(MysqlQueryService.class),
            mock(DatasetRepository.class),
            spyRegistry);
    ReflectionTestUtils.setField(racing, "executorEnabled", true);

    AnalyticsQueryResponse response;
    try (var scope = spyRegistry.open(7L, runKey)) {
      response = racing.execute(NormalizedSql.of("SELECT 1"), 100, true);
    }

    assertThat(response.error()).isEqualTo(AnalyticsQueryRunRegistry.CANCELLED_MESSAGE);
    verify(executorClient, never())
        .executeQuery(anyString(), anyInt(), anyBoolean(), anyInt(), any());
  }

  private static TiberoQueryService tiberoStub() {
    TiberoQueryService tibero = mock(TiberoQueryService.class);
    when(tibero.isTibero()).thenReturn(false);
    return tibero;
  }
}
