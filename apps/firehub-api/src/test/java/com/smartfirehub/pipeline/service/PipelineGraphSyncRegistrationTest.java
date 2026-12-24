package com.smartfirehub.pipeline.service;

import static com.smartfirehub.jooq.Tables.PIPELINE_STEP_EXECUTION;
import static com.smartfirehub.jooq.Tables.TABLE_GRAPH_SYNC;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.reset;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.dto.PipelineStepResponse;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import com.smartfirehub.pipeline.repository.PipelineStepRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/** 파이프라인 스텝 끝(성공·실패·취소)과 끊긴 실행 마감이 그래프 반영을 등록하는지(WD-1833). */
class PipelineGraphSyncRegistrationTest extends IntegrationTestBase {

  @Autowired private PipelineAsyncRunner runner;
  @Autowired private PipelineExecutionSweeper sweeper;
  @Autowired private PipelineExecutionRepository executionRepository;
  @Autowired private PipelineStepRepository stepRepository;
  @Autowired private PipelineService pipelineService;
  @Autowired private DatasetService datasetService;
  @Autowired private MappingRepository mappingRepository;
  @Autowired private OntologyService ontologyService;
  @Autowired private DSLContext dsl;
  @Autowired private ApplicationContext applicationContext;
  @MockitoSpyBean private TableGraphSyncRepository syncRepository;

  private Long userId;
  private Long ontologyId;
  private final List<Long> datasetIds = new ArrayList<>();
  private final List<Long> pipelineIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId = TenantRlsTestSupport.insertUser(dsl, "wd1833pl_");
    inTenantFixture(
        () -> {
          TenantRlsTestSupport.insertActiveMembership(dsl, userId, DEFAULT_TEST_TENANT_ID);
          TenantRlsTestSupport.grantAdminRole(dsl, userId);
        });
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1833 파이프라인", "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  @AfterEach
  void cleanup() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.cleanupAll(
        () -> pipelineIds.forEach(pipelineService::deletePipelineUnchecked),
        () -> datasetIds.forEach(datasetService::deleteDataset),
        () ->
            OntologyTestSupport.deleteRowAsDefaultTenant(
                fixtureTransactionTemplate, dsl, ontologyId),
        () -> TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID));
  }

  private record Ds(long id, String table) {}

  private Ds mapped() {
    String table = "tgpl_" + System.nanoTime();
    long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    table,
                    table,
                    null,
                    null,
                    "TABLE",
                    "DERIVED",
                    List.of(
                        new DatasetColumnRequest("name", "name", "TEXT", null, true, false, null)),
                    null),
                userId)
            .id();
    datasetIds.add(id);
    mappingRepository.upsert(
        id, ontologyId, "{\"entities\":[],\"relations\":[]}", "active", userId);
    return new Ds(id, DataSchema.qualify(table));
  }

  private long pipeline(PipelineStepRequest... steps) {
    long id =
        pipelineService
            .createPipeline(
                new CreatePipelineRequest("wd1833-" + System.nanoTime(), null, List.of(steps)),
                userId)
            .id();
    pipelineIds.add(id);
    return id;
  }

  private static PipelineStepRequest sql(String name, String script, Long outputDatasetId) {
    return new PipelineStepRequest(
        name,
        null,
        "SQL",
        script,
        outputDatasetId,
        List.of(),
        List.of(),
        "APPEND",
        null,
        null,
        null,
        null);
  }

  private String run(long pipelineId, ExecutionCancelCheckHolder cancel) {
    PipelineStepResponse step = stepRepository.findByPipelineId(pipelineId).get(0);
    long executionId = executionRepository.createExecution(pipelineId, userId);
    long stepExecId = executionRepository.createStepExecution(executionId, step.id(), step.name());
    return runner.executeStep(
        stepExecId, step, pipelineId, "wd1833", userId, false, cancel.check());
  }

  /** 취소 확인의 두 모양. */
  private enum ExecutionCancelCheckHolder {
    NONE,
    CANCELLED;

    com.smartfirehub.pipeline.service.executor.ExecutionCancelCheck check() {
      return this == NONE
          ? com.smartfirehub.pipeline.service.executor.ExecutionCancelCheck.NONE
          : () -> true;
    }
  }

  private String status(long datasetId) {
    return inTenantFixture(
        () ->
            dsl.select(TABLE_GRAPH_SYNC.STATUS)
                .from(TABLE_GRAPH_SYNC)
                .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
                .fetchOne(TABLE_GRAPH_SYNC.STATUS));
  }

  @Test
  void 성공한_스텝은_출력_데이터셋을_등록한다() {
    Ds out = mapped();
    Ds other = mapped();
    long pipelineId = pipeline(sql("s", "SELECT 'a' AS name", out.id()));

    assertThat(run(pipelineId, ExecutionCancelCheckHolder.NONE)).isEqualTo("COMPLETED");

    assertThat(status(out.id())).isEqualTo("PENDING");
    assertThat(status(other.id())).isNull();
  }

  @Test
  void 실패한_스텝도_출력_데이터셋을_등록한다() {
    Ds out = mapped();
    long pipelineId = pipeline(sql("s", "SELECT (1/0)::text AS name", out.id()));

    assertThat(run(pipelineId, ExecutionCancelCheckHolder.NONE)).isEqualTo("FAILED");

    assertThat(status(out.id())).isEqualTo("PENDING");
  }

  @Test
  void 취소된_스텝도_출력_데이터셋을_등록한다() {
    Ds out = mapped();
    long pipelineId = pipeline(sql("s", "SELECT 'a' AS name", out.id()));

    assertThat(run(pipelineId, ExecutionCancelCheckHolder.CANCELLED)).isEqualTo("CANCELLED");

    assertThat(status(out.id())).isEqualTo("PENDING");
  }

  @Test
  void 출력이_아닌_데이터셋을_고친_DML_도_등록한다() {
    Ds target = mapped();
    Ds other = mapped();
    long pipelineId =
        pipeline(sql("s", "INSERT INTO " + target.table() + " (name) VALUES ('d')", null));

    assertThat(run(pipelineId, ExecutionCancelCheckHolder.NONE)).isEqualTo("COMPLETED");

    assertThat(status(target.id())).isEqualTo("PENDING");
    assertThat(status(other.id())).isNull();
  }

  @Test
  void 등록이_실패해도_스텝_결과는_그대로다() {
    Ds out = mapped();
    long pipelineId = pipeline(sql("s", "SELECT 'a' AS name", out.id()));
    doThrow(new IllegalStateException("등록 실패"))
        .when(syncRepository)
        .request(anyLong(), any(), any());

    assertThat(run(pipelineId, ExecutionCancelCheckHolder.NONE)).isEqualTo("COMPLETED");

    assertThat(status(out.id())).isNull();
  }

  // ---------- 끊긴 실행 마감 ----------

  /** 주인이 죽은 실행을 심고 마감시킨다. started 인 스텝만 시작 시각을 갖는다. */
  private void sweepExecution(long pipelineId, boolean... started) {
    plantStaleExecution(pipelineId, started);
    sweep();
  }

  private void sweep() {
    TenantContext.runScoped(
        DEFAULT_TEST_TENANT_ID, () -> sweeper.sweepTenant(DEFAULT_TEST_TENANT_ID));
  }

  /** 주인이 죽은 실행을 심고 실행 id 를 돌려준다. */
  private long plantStaleExecution(long pipelineId, boolean... started) {
    List<PipelineStepResponse> steps = stepRepository.findByPipelineId(pipelineId);
    AtomicInteger index = new AtomicInteger();
    return inTenantFixture(
        () -> {
          long executionId = executionRepository.createExecution(pipelineId, userId);
          LocalDateTime old = LocalDateTime.now(ZoneOffset.UTC).minusHours(1);
          dsl.execute(
              "update pipeline_execution set status = 'RUNNING', heartbeat_at = ? where id = ?",
              old,
              executionId);
          for (PipelineStepResponse step : steps) {
            long stepExecId =
                executionRepository.createStepExecution(executionId, step.id(), step.name());
            if (started[index.getAndIncrement()]) {
              dsl.update(PIPELINE_STEP_EXECUTION)
                  .set(PIPELINE_STEP_EXECUTION.STATUS, "RUNNING")
                  .set(PIPELINE_STEP_EXECUTION.STARTED_AT, old)
                  .where(PIPELINE_STEP_EXECUTION.ID.eq(stepExecId))
                  .execute();
            }
          }
          return executionId;
        });
  }

  private String executionStatus(long executionId) {
    return inTenantFixture(
        () ->
            dsl.fetchSingle("select status from pipeline_execution where id = ?", executionId)
                .get(0, String.class));
  }

  private static PipelineStepRequest python(String name, Long outputDatasetId) {
    return new PipelineStepRequest(
        name,
        null,
        "PYTHON",
        "print('[]')",
        outputDatasetId,
        List.of(),
        List.of(),
        "APPEND",
        null,
        null,
        null,
        null);
  }

  @Test
  void 시작한_스텝_조회는_두_구현_모두_러너_TEMP_출력을_돌려준다() {
    long pipelineId = pipeline(sql("t", "SELECT 'a' AS name", null));
    assertThat(run(pipelineId, ExecutionCancelCheckHolder.NONE)).isEqualTo("COMPLETED");
    Long temp = stepRepository.findByPipelineId(pipelineId).get(0).outputDatasetId();
    assertThat(temp).isNotNull();
    long executionId =
        inTenantFixture(
            () ->
                dsl.fetchSingle(
                        "select max(id) from pipeline_execution where pipeline_id = ?", pipelineId)
                    .get(0, Long.class));
    var expected = new PipelineExecutionRepository.StartedStep("SQL", temp);

    assertThat(executionRepository.findStartedSteps(executionId)).containsExactly(expected);
    assertThat(
            applicationContext
                .getBean("myBatisPipelineExecutionRepository", PipelineExecutionRepository.class)
                .findStartedSteps(executionId))
        .containsExactly(expected);
  }

  @Test
  void 마감은_시작한_스텝의_출력만_등록한다() {
    Ds started = mapped();
    Ds notStarted = mapped();
    Ds other = mapped();
    long pipelineId =
        pipeline(python("a", started.id()), sql("b", "SELECT 'a' AS name", notStarted.id()));

    sweepExecution(pipelineId, true, false);

    assertThat(status(started.id())).isEqualTo("PENDING");
    assertThat(status(notStarted.id())).isNull();
    assertThat(status(other.id())).isNull();
  }

  @Test
  void 마감한_실행에_시작한_SQL_스텝이_있으면_활성_매핑을_모두_등록한다() {
    Ds out = mapped();
    Ds other = mapped();
    long pipelineId = pipeline(sql("a", "SELECT 'a' AS name", out.id()));

    sweepExecution(pipelineId, true);

    assertThat(status(out.id())).isEqualTo("PENDING");
    assertThat(status(other.id())).isEqualTo("PENDING");
  }

  @Test
  void 마감_전_등록이_실패하면_그_실행만_마감하지_않고_다음_순회가_둘_다_한다() {
    Ds broken = mapped();
    Ds healthy = mapped();
    long brokenExecution =
        plantStaleExecution(pipeline(python("a", broken.id())), new boolean[] {true});
    long healthyExecution =
        plantStaleExecution(pipeline(python("b", healthy.id())), new boolean[] {true});
    doThrow(new IllegalStateException("등록 실패"))
        .when(syncRepository)
        .request(eq(broken.id()), any(), any());

    sweep();

    // 등록이 마감보다 먼저라, 실패한 실행은 RUNNING 으로 남아 다음 순회가 다시 본다.
    assertThat(executionStatus(brokenExecution)).isEqualTo("RUNNING");
    assertThat(status(broken.id())).isNull();
    assertThat(executionStatus(healthyExecution)).isEqualTo("FAILED");
    assertThat(status(healthy.id())).isEqualTo("PENDING");

    reset(syncRepository);
    sweep();

    assertThat(executionStatus(brokenExecution)).isEqualTo("FAILED");
    assertThat(status(broken.id())).isEqualTo("PENDING");
  }

  @Test
  void 일괄_등록이_실패해도_마감하지_않는다() {
    Ds out = mapped();
    long executionId =
        plantStaleExecution(pipeline(sql("a", "SELECT 'a' AS name", out.id())), true);
    doThrow(new IllegalStateException("등록 실패")).when(syncRepository).requestAllActive(any());

    sweep();
    assertThat(executionStatus(executionId)).isEqualTo("RUNNING");

    reset(syncRepository);
    sweep();
    assertThat(executionStatus(executionId)).isEqualTo("FAILED");
    assertThat(status(out.id())).isEqualTo("PENDING");
  }
}
