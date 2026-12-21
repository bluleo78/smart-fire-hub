package com.smartfirehub.ontology.sync.service;

import static com.smartfirehub.jooq.Tables.GRAPH_SYNC_JOB;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.graphreview.service.GraphMutationClient;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 그래프 반영 작업 워커(WD-1670) 통합 테스트 — 실제 PG(Testcontainers)·실제 저장소, ai-agent 클라이언트만 목.
 *
 * <p><b>무엇을.</b> 스케줄러·리스너는 꺼 두고({@code @TestPropertySource}) 워커의 {@code runOneBatch(Supplier)} 를 직접
 * 부른다. 시각은 공급자로 주입해 대기 행의 다음 시도 시각 앞뒤를 시계 조작 없이 가른다. 모든 단언은 이 테스트가 만든 스크래치 테넌트의 행·호출에만 건다(공유 DB 의
 * 남의 행이 같이 집힐 수 있으므로 {@code verifyNoMoreInteractions} 를 쓰지 않는다).
 */
@TestPropertySource(
    properties = {
      "firehub.graph-sync.scheduler.initial-delay-ms=3600000",
      "firehub.graph-sync.worker.listen-enabled=false"
    })
class GraphSyncJobWorkerIntegrationTest extends IntegrationTestBase {

  private static final long USER = 42L;

  @MockitoBean private GraphMutationClient client;

  @Autowired private GraphSyncJobWorker worker;
  @Autowired private GraphSyncJobRepository repository;
  @Autowired private DSLContext dsl;

  private long tenantId;
  private long ontologyId;
  private final List<Long> extraTenants = new ArrayList<>();
  private ListAppender<ILoggingEvent> logs;
  private Logger workerLogger;

  @BeforeEach
  void setUp() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "gs-worker");
    TenantContext.set(tenantId);
    ontologyId = createOntology(tenantId);
    // 목의 syncEntityTypeNodes 는 void 라 기본이 「성공」이다 — 실패가 필요한 테스트만 doThrow 로 덮는다.

    workerLogger = (Logger) LoggerFactory.getLogger(GraphSyncJobWorker.class);
    logs = new ListAppender<>();
    logs.start();
    workerLogger.addAppender(logs);
  }

  @AfterEach
  void cleanup() {
    workerLogger.detachAppender(logs);
    reset(client);
    List<Long> all = new ArrayList<>(extraTenants);
    all.add(tenantId);
    for (long t : all) {
      inTenantFixture(
          t,
          () -> {
            TenantRlsTestSupport.deleteOntologyGraphCascade(dsl, t);
          });
      TenantRlsTestSupport.deleteTenants(dsl, t);
    }
  }

  // ── 픽스처 ──

  private long createOntology(long forTenant) {
    return inTenantFixture(
        forTenant,
        () ->
            (Long)
                dsl.fetchValue(
                    "insert into ontology (domain, status) values (?, 'active') returning id",
                    "gsw-" + TenantRlsTestSupport.nextTenantId()));
  }

  private Map<String, Object> row(long forTenant, long forOntology, long typeId) {
    return inTenantFixture(
        forTenant,
        () -> {
          var r =
              dsl.fetchOne(
                  "select status, attempt_count, next_attempt_at, last_error, claimed_by,"
                      + " generation from graph_sync_job"
                      + " where ontology_id = ? and kind = 'ENTITY_TYPE' and target_id = ?",
                  forOntology,
                  typeId);
          return r == null ? null : r.intoMap();
        });
  }

  private void sql(long forTenant, String statement, Object... args) {
    inTenantFixture(forTenant, () -> dsl.execute(statement, args));
  }

  private static Instant at(Map<String, Object> row, String col) {
    return ((OffsetDateTime) row.get(col)).toInstant();
  }

  /**
   * 지금 시각(밀리초 정밀, 올림) — 밀리초 단위라 DB 의 시각 비교가 정확하다. 내림하면 방금 enqueue 한 행의 다음 시도 시각(마이크로초)이 더 늦어 아직
   * 「미래」로 보이므로 1ms 를 더한다.
   */
  private static Instant nowMs() {
    return Instant.now().truncatedTo(ChronoUnit.MILLIS).plusMillis(1);
  }

  /** 이 테스트의 테넌트에 대한 sync 호출이 한 번도 없었음을 확인한다(공유 DB 의 남의 테넌트 호출은 무시). */
  private void verifyNoSyncCall() {
    verify(client, never()).syncEntityTypeNodes(anyLong(), anyLong(), anyLong(), eq(tenantId));
  }

  // ── 성공·404 ──

  @Test
  @DisplayName("성공하면_DONE")
  void 성공하면_DONE() {
    repository.enqueue(ontologyId, 11L, USER);

    worker.runOneBatch(Instant::now);

    verify(client).syncEntityTypeNodes(ontologyId, 11L, USER, tenantId);
    assertThat(row(tenantId, ontologyId, 11L)).containsEntry("status", "DONE");
  }

  @Test
  @DisplayName("한_테넌트의_due_작업_여럿은_한_순회에_모두_처리")
  void 한_순회에_여러_작업을_모두_처리() {
    for (long type = 40L; type < 44L; type++) {
      repository.enqueue(ontologyId, type, USER);
    }

    worker.runOneBatch(Instant::now);

    // 한 건씩 집어도 한 순회(batchSize 이내) 안에서 전부 끝난다.
    for (long type = 40L; type < 44L; type++) {
      verify(client).syncEntityTypeNodes(ontologyId, type, USER, tenantId);
      assertThat(row(tenantId, ontologyId, type)).containsEntry("status", "DONE");
    }
  }

  @Test
  @DisplayName("404_인데_행이_남아_있으면_일반_실패로_재시도")
  void 행이_남은_404_는_일반_실패로_재시도() {
    // 클라이언트는 404 도 다른 비-2xx 와 같이 예외로 올린다 — 워커는 특례 없이 실패 기록·물러남을 한다.
    repository.enqueue(ontologyId, 13L, USER);
    doThrow(new ExternalServiceException("AI 그래프 서비스가 요청을 처리하지 못했습니다(응답 코드 404)."))
        .when(client)
        .syncEntityTypeNodes(ontologyId, 13L, USER, tenantId);
    Instant t0 = nowMs();

    worker.runOneBatch(() -> t0);

    var r = row(tenantId, ontologyId, 13L);
    assertThat(r).containsEntry("status", "PENDING").containsEntry("attempt_count", 1);
    assertThat((String) r.get("last_error")).contains("404");
    assertThat(at(r, "next_attempt_at")).isEqualTo(t0.plus(Duration.ofSeconds(30)));
  }

  @Test
  @DisplayName("행이_없으면_아무것도_안한다")
  void 행이_없으면_아무것도_안한다() {
    worker.runOneBatch(Instant::now);

    verifyNoSyncCall();
  }

  // ── 실패·물러남 ──

  @Test
  @DisplayName("연결_오류는_시도_증가_다음시도_백오프")
  void 연결_오류는_시도_증가_다음시도_백오프() {
    repository.enqueue(ontologyId, 14L, USER);
    doThrow(new IllegalStateException("connection refused"))
        .when(client)
        .syncEntityTypeNodes(ontologyId, 14L, USER, tenantId);
    Instant t0 = nowMs();

    worker.runOneBatch(() -> t0);
    var first = row(tenantId, ontologyId, 14L);
    assertThat(first).containsEntry("status", "PENDING").containsEntry("attempt_count", 1);
    assertThat(at(first, "next_attempt_at")).isEqualTo(t0.plusSeconds(30));
    assertThat((String) first.get("last_error")).contains("connection refused");

    // 다음 시도 시각 이후에 다시 실패하면 시도 2·60초.
    Instant t1 = t0.plusSeconds(31);
    worker.runOneBatch(() -> t1);
    var second = row(tenantId, ontologyId, 14L);
    assertThat(second).containsEntry("attempt_count", 2);
    assertThat(at(second, "next_attempt_at")).isEqualTo(t1.plusSeconds(60));
  }

  @Test
  @DisplayName("시도_11번째_실패는_ERROR_로그")
  void 시도_11번째_실패는_ERROR_로그() {
    repository.enqueue(ontologyId, 15L, USER);
    sql(tenantId, "update graph_sync_job set attempt_count = 9 where tenant_id = ?", tenantId);
    doThrow(new IllegalStateException("boom"))
        .when(client)
        .syncEntityTypeNodes(ontologyId, 15L, USER, tenantId);

    // 9 → 10 번째 실패까지는 ERROR 가 아니다.
    worker.runOneBatch(() -> nowMs().plusSeconds(1));
    assertThat(row(tenantId, ontologyId, 15L)).containsEntry("attempt_count", 10);
    assertThat(logs.list).noneMatch(e -> e.getLevel() == Level.ERROR);

    // 10 → 11 번째 실패는 ERROR 로 온톨로지 id·타입 id·시도 횟수·마지막 오류를 남긴다.
    worker.runOneBatch(() -> nowMs().plus(Duration.ofHours(1)));
    assertThat(row(tenantId, ontologyId, 15L)).containsEntry("attempt_count", 11);
    assertThat(logs.list)
        .filteredOn(e -> e.getLevel() == Level.ERROR)
        .singleElement()
        .satisfies(
            e -> {
              String msg = e.getFormattedMessage();
              assertThat(msg).contains(String.valueOf(ontologyId)).contains("15").contains("11");
              assertThat(msg).contains("boom");
            });
  }

  @Test
  @DisplayName("요청_사용자_null_은_던지지_않고_실패_기록")
  void 요청_사용자_null_은_던지지_않고_실패_기록() {
    repository.enqueue(ontologyId, 16L, null);

    worker.runOneBatch(Instant::now);

    verifyNoSyncCall();
    var r = row(tenantId, ontologyId, 16L);
    assertThat(r).containsEntry("status", "PENDING").containsEntry("attempt_count", 1);
    assertThat((String) r.get("last_error")).contains("요청 사용자");
  }

  @Test
  @DisplayName("한_작업이_실패해도_같은_배치의_나머지는_처리한다")
  void 한_작업의_실패가_다른_작업을_막지_않는다() {
    repository.enqueue(ontologyId, 17L, USER);
    repository.enqueue(ontologyId, 18L, USER);
    doThrow(new IllegalStateException("fail-17"))
        .when(client)
        .syncEntityTypeNodes(ontologyId, 17L, USER, tenantId);

    worker.runOneBatch(Instant::now);

    assertThat(row(tenantId, ontologyId, 17L)).containsEntry("attempt_count", 1);
    assertThat(row(tenantId, ontologyId, 18L)).containsEntry("status", "DONE");
  }

  // ── 재편집·회수·재시도 ──

  @Test
  @DisplayName("실행_중_재편집은_둘째_실행을_겹치지_않고_끝나면_다시_돈다")
  void 실행_중_재편집은_둘째_실행을_겹치지_않고_끝나면_다시_돈다() {
    repository.enqueue(ontologyId, 19L, USER);
    AtomicInteger calls = new AtomicInteger();
    // 첫 호출 도중 같은 키로 다시 편집(enqueue)이 들어온다 — 같은 스레드지만 워커의 트랜잭션 밖이라 별도 트랜잭션이다.
    doAnswer(
            inv -> {
              if (calls.incrementAndGet() == 1) repository.enqueue(ontologyId, 19L, USER);
              return null;
            })
        .when(client)
        .syncEntityTypeNodes(eq(ontologyId), eq(19L), eq(USER), eq(tenantId));

    worker.runOneBatch(Instant::now);

    // 첫 실행의 DONE 은 옛 세대의 결과라 버려지고, 다시 PENDING·시도 0 이다.
    var afterFirst = row(tenantId, ontologyId, 19L);
    assertThat(afterFirst).containsEntry("status", "PENDING").containsEntry("attempt_count", 0);
    assertThat(afterFirst.get("generation")).isEqualTo(2L);
    assertThat(calls).hasValue(1);

    // 둘째 배치가 다시 돌려 DONE 으로 끝난다.
    worker.runOneBatch(() -> nowMs().plusSeconds(1));
    assertThat(calls).hasValue(2);
    assertThat(row(tenantId, ontologyId, 19L)).containsEntry("status", "DONE");
  }

  @Test
  @DisplayName("lease_지난_RUNNING_은_회수")
  void lease_지난_RUNNING_은_회수() {
    repository.enqueue(ontologyId, 20L, USER);
    // 죽은 워커가 집은 채 남긴 행을 만든다 — 집은 뒤 claimed_at 을 lease(10분) 밖으로 민다.
    var claimed = repository.claimDue(Instant.now().plusSeconds(1), 10, "dead-worker");
    assertThat(claimed).hasSize(1);
    inTenantFixture(
        tenantId,
        () ->
            dsl.update(GRAPH_SYNC_JOB)
                .set(GRAPH_SYNC_JOB.CLAIMED_AT, OffsetDateTime.now().minusMinutes(11))
                .where(GRAPH_SYNC_JOB.TENANT_ID.eq(tenantId))
                .execute());

    worker.runOneBatch(Instant::now);

    verify(client).syncEntityTypeNodes(ontologyId, 20L, USER, tenantId);
    assertThat(row(tenantId, ontologyId, 20L)).containsEntry("status", "DONE");
  }

  @Test
  @DisplayName("lease_안의_RUNNING_은_건드리지_않는다")
  void lease_안의_RUNNING_은_건드리지_않는다() {
    repository.enqueue(ontologyId, 21L, USER);
    repository.claimDue(Instant.now().plusSeconds(1), 10, "live-worker");

    worker.runOneBatch(Instant::now);

    verifyNoSyncCall();
    assertThat(row(tenantId, ontologyId, 21L)).containsEntry("status", "RUNNING");
  }

  @Test
  @DisplayName("ai_agent_꺼짐_뒤_켜지면_다음_시도시각_이후_반영")
  void ai_agent_꺼짐_뒤_켜지면_다음_시도시각_이후_반영() {
    repository.enqueue(ontologyId, 22L, USER);
    doThrow(new IllegalStateException("ai-agent down"))
        .when(client)
        .syncEntityTypeNodes(ontologyId, 22L, USER, tenantId);
    Instant t0 = nowMs();
    worker.runOneBatch(() -> t0);
    assertThat(row(tenantId, ontologyId, 22L)).containsEntry("attempt_count", 1);

    // ai-agent 복구 — 그래도 다음 시도 시각(t0+30s) 전에는 부르지 않는다.
    // 던지는 스텁을 되돌린다 — void 메서드는 doNothing 으로 스텁한다.
    doNothing().when(client).syncEntityTypeNodes(ontologyId, 22L, USER, tenantId);
    worker.runOneBatch(() -> t0.plusSeconds(10));
    verify(client, times(1)).syncEntityTypeNodes(ontologyId, 22L, USER, tenantId);
    assertThat(row(tenantId, ontologyId, 22L)).containsEntry("status", "PENDING");

    // 시각이 지나면 반영된다.
    worker.runOneBatch(() -> t0.plusSeconds(31));
    verify(client, times(2)).syncEntityTypeNodes(ontologyId, 22L, USER, tenantId);
    assertThat(row(tenantId, ontologyId, 22L)).containsEntry("status", "DONE");
  }

  @Test
  @DisplayName("재편집하면_시도_10_넘은_행도_즉시_대기")
  void 재편집하면_시도_10_넘은_행도_즉시_대기() {
    repository.enqueue(ontologyId, 23L, USER);
    inTenantFixture(
        tenantId,
        () ->
            dsl.update(GRAPH_SYNC_JOB)
                .set(GRAPH_SYNC_JOB.ATTEMPT_COUNT, 11)
                .set(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT, OffsetDateTime.now().plusMinutes(10))
                .where(GRAPH_SYNC_JOB.TENANT_ID.eq(tenantId))
                .execute());

    repository.enqueue(ontologyId, 23L, USER);
    var r = row(tenantId, ontologyId, 23L);
    assertThat(r).containsEntry("status", "PENDING").containsEntry("attempt_count", 0);

    // 워커 흐름으로도 곧바로 반영된다(다음 시도 시각이 10분 뒤로 남아 있지 않다).
    worker.runOneBatch(() -> nowMs().plusSeconds(1));
    assertThat(row(tenantId, ontologyId, 23L)).containsEntry("status", "DONE");
  }

  // ── 테넌트 ──

  @Test
  @DisplayName("다른_테넌트_작업도_테넌트_범위로_처리")
  void 다른_테넌트_작업도_테넌트_범위로_처리() {
    long otherTenant = TenantRlsTestSupport.createActiveTenant(dsl, "gs-worker2");
    extraTenants.add(otherTenant);
    long otherOntology = createOntology(otherTenant);
    // 다른 테넌트 행은 그 테넌트 컨텍스트에서 적는다.
    TenantContext.runScoped(otherTenant, () -> repository.enqueue(otherOntology, 31L, 99L));
    repository.enqueue(ontologyId, 30L, USER);

    worker.runOneBatch(Instant::now);

    // 각 작업이 자기 테넌트 id 로 호출되고 둘 다 DONE.
    verify(client).syncEntityTypeNodes(ontologyId, 30L, USER, tenantId);
    verify(client).syncEntityTypeNodes(otherOntology, 31L, 99L, otherTenant);
    assertThat(row(tenantId, ontologyId, 30L)).containsEntry("status", "DONE");
    assertThat(row(otherTenant, otherOntology, 31L)).containsEntry("status", "DONE");
  }

  // ── 관계 작업(WD-1673) ──

  private Map<String, Object> relationRow(long relationId) {
    return inTenantFixture(
        tenantId,
        () ->
            dsl.fetchOne(
                    "select status, attempt_count, last_error from graph_sync_job"
                        + " where ontology_id = ? and kind = 'RELATION' and target_id = ?",
                    ontologyId,
                    relationId)
                .intoMap());
  }

  @Test
  @DisplayName("관계작업은_reconcileRelation을부르고_완료한다")
  void 관계작업은_reconcileRelation을부르고_완료한다() {
    repository.enqueueRelation(ontologyId, 70L, "옛이름", 5L, 6L, USER);

    worker.runOneBatch(Instant::now);

    verify(client).reconcileRelation(ontologyId, 70L, "옛이름", 5L, 6L, USER, tenantId);
    verify(client, never()).syncEntityTypeNodes(anyLong(), anyLong(), anyLong(), eq(tenantId));
    assertThat(relationRow(70L)).containsEntry("status", "DONE");
  }

  @Test
  @DisplayName("관계작업_failed응답은_재시도로_기록한다")
  void 관계작업_failed응답은_재시도로_기록한다() {
    repository.enqueueRelation(ontologyId, 71L, "옛이름", 5L, 6L, USER);
    doThrow(new ExternalServiceException("관계 반영 일부 실패(failed)"))
        .when(client)
        .reconcileRelation(ontologyId, 71L, "옛이름", 5L, 6L, USER, tenantId);

    worker.runOneBatch(Instant::now);

    var r = relationRow(71L);
    assertThat(r).containsEntry("status", "PENDING").containsEntry("attempt_count", 1);
    assertThat((String) r.get("last_error")).contains("failed");
  }

  @Test
  @DisplayName("엔티티타입작업은_기존대로_syncEntityTypeNodes")
  void 엔티티타입작업은_기존대로_syncEntityTypeNodes() {
    repository.enqueue(ontologyId, 72L, USER);

    worker.runOneBatch(Instant::now);

    verify(client).syncEntityTypeNodes(ontologyId, 72L, USER, tenantId);
    verify(client, never())
        .reconcileRelation(
            anyLong(),
            anyLong(),
            org.mockito.ArgumentMatchers.any(),
            anyLong(),
            anyLong(),
            anyLong(),
            eq(tenantId));
  }
}
