package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.ArgumentMatchers.nullable;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.ApiConnectionService;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.service.DatasetDataWriteLock;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.mysql.MysqlPipelineSql;
import com.smartfirehub.global.security.PermissionChecker;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.dto.PipelineStepResponse;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import com.smartfirehub.pipeline.repository.PipelineRepository;
import com.smartfirehub.pipeline.repository.PipelineStepRepository;
import com.smartfirehub.pipeline.service.executor.AiClassifyExecutor;
import com.smartfirehub.pipeline.service.executor.ApiCallExecutor;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient.ProbeColumn;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient.ProbeResult;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.executor.ExecutorClient.SqlExecuteResult;
import com.smartfirehub.pipeline.service.executor.ScriptTokenIssuer;
import com.smartfirehub.pipeline.service.validator.PythonScriptValidator;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.SqlAccessResult;
import com.smartfirehub.securitylevel.ai.AiHostingResolver;
import com.smartfirehub.securitylevel.pythonread.PythonReadGrants;
import com.smartfirehub.support.PassThroughWriteLock;
import java.sql.Types;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import tools.jackson.databind.ObjectMapper;

/**
 * MySQL 테넌트의 파이프라인 스텝 라우팅 시험(WD-1516) — MySQL 테넌트 스텝이 MySQL 스텝 방언으로 db-executor 에만 가고, PG 협력
 * 객체(실행기· 로컬 실행기·열 탐침·PG 검증기·PG 증분 커서)를 한 번도 부르지 않는지 고정한다(스펙 §2 실패 조건). Task 1 의 임시 거부(준비 중 문구) 시험을
 * 이 방언 시험으로 대체했다.
 *
 * <p>테넌트 백엔드 판정은 목이 아니라 실제 {@link PipelineDataSchema}(저장소 판정기만 목)를 쓴다 — {@link
 * PipelineAsyncRunnerTiberoTest} 와 같은 구성이다.
 */
@ExtendWith(MockitoExtension.class)
class PipelineAsyncRunnerMysqlRoutingTest {

  private static final long TENANT_ID = 5L;
  private static final Long STEP_EXEC_ID = 900L;
  private static final Long PIPELINE_ID = 77L;
  private static final Long USER_ID = 1L;
  private static final Long OUTPUT_ID = 10L;
  private static final String OUTPUT_TABLE = "orders";
  private static final String SCHEMA = "GENIA_T5";
  private static final String STG = "stg_0123456789abcdef01234567";
  private static final int SLOT = 4;

  @Mock PipelineStepRepository stepRepository;
  @Mock PipelineExecutionRepository executionRepository;
  @Mock PipelineExecutionRegistry executionRegistry;
  @Mock PipelineTenantAdmission tenantAdmission;
  @Mock PipelineRepository pipelineRepository;
  @Mock DataTableService dataTableService;
  // 출력 쓰기 잠금(WD-666) — 목 DataTableService 에는 실제 데이터셋 행이 없어 본문만 통과시키는 목으로 둔다.
  @Mock DatasetDataWriteLock datasetWriteLock;
  @Mock DataTableRowService dataTableRowService;
  @Mock DatasetRepository datasetRepository;
  @Mock DatasetColumnRepository columnRepository;
  @Mock SqlColumnProbe sqlColumnProbe;
  @Mock SqlScriptExecutor sqlExecutor;
  @Mock PythonScriptExecutor pythonExecutor;
  @Mock ApplicationEventPublisher applicationEventPublisher;
  @Mock ApiCallExecutor apiCallExecutor;
  @Mock AiClassifyExecutor aiClassifyExecutor;
  @Mock ApiConnectionService apiConnectionService;
  @Mock ObjectMapper objectMapper;
  @Mock PermissionChecker permissionChecker;
  @Mock TempDatasetService tempDatasetService;
  @Mock ExecutorClient executorClient;
  @Mock DbExecutorClient dbExecutorClient;

  /** 테넌트 저장소 판정기 — 이 테스트의 유일한 백엔드 입력. 각 시험 전에 MYSQL 로 고정한다. */
  private final DataStoreResolver dataStoreResolver = mock(DataStoreResolver.class);

  /** PG 테넌트용 기본 검증기 — MySQL 테넌트에서는 쓰이지 않아야 한다(PipelineDataSchema 가 MySQL 검증기를 고른다). */
  private final SqlValidator pgValidator = spy(new SqlValidator("data", true));

  @Spy
  PipelineDataSchema pipelineDataSchema = new PipelineDataSchema(dataStoreResolver, pgValidator);

  @Mock PythonScriptValidator pythonScriptValidator;
  @Mock IncrementalCursorService incrementalCursorService;
  @Mock OutputSwapLock outputSwapLock;
  @Mock IncrementalStepLock incrementalStepLock;
  @Mock PipelineSecurityGate pipelineSecurityGate;
  @Mock DatasetAccessGuard datasetAccessGuard;
  @Mock AiHostingResolver aiHostingResolver;
  @Mock PythonReadGrants pythonReadGrantSync;
  @Mock LocalPythonOutputLoader localPythonOutputLoader;
  @Mock ScriptTokenIssuer scriptTokenIssuer;
  @Mock TenantDataStoreRepository tenantDataStoreRepository;

  @InjectMocks PipelineAsyncRunner runner;

  /** 그래프 반영 등록(WD-1833) — 목이 없으면 생성자 주입이 null 을 넣는다. */
  @Mock com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester tableGraphSync;

  @BeforeEach
  void mysqlTenant() {
    PassThroughWriteLock.stub(datasetWriteLock);
    TenantContext.set(TENANT_ID);
    lenient().when(dataStoreResolver.currentBackend()).thenReturn(DataStoreBackend.MYSQL);
    RunnerSqlAccessStubs.allowSqlWithoutDatasetsByDefault(pipelineSecurityGate);
    lenient()
        .when(pipelineSecurityGate.runAs(any()))
        .thenAnswer(
            inv -> {
              Long u = inv.getArgument(0);
              return new PipelineSecurityGate.RunAs(u, Clearance.none(u, TENANT_ID));
            });
    lenient()
        .when(datasetRepository.findTableNameById(OUTPUT_ID))
        .thenReturn(Optional.of(OUTPUT_TABLE));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ── SQL 스텝: MySQL 방언 + db-executor ──────────────────────────────────────────────────

  /**
   * MySQL 테넌트 SQL 스텝은 MySQL 방언으로 db-executor 에만 간다. 방언은 러너가 직접 만들므로(주입 빈이 아니다), 방언이 만든 MySQL 문장(백틱
   * {@code insertSelect}·{@code deleteAll})이 db-executor 로 간 것과 PG 협력 객체·PG 검증기가 한 번도 불리지 않은 것으로
   * 고정한다.
   */
  @Test
  void mysqlTenant_sqlStep_usesMySqlDialect_neverPg() {
    String sql = "SELECT amount, name FROM `GENIA_T5`.`src_orders`";
    stubProbe("amount", "name");
    stubOutputColumns(col("amount"), col("name"));
    stubExecuteSuccess();

    String status = run(sqlStep(sql, OUTPUT_ID, "REPLACE"), false);

    assertThat(status).isEqualTo("COMPLETED");
    verify(dbExecutorClient).probe(sql);
    SentSql sent = captureSent();
    assertThat(sent.query())
        .isEqualTo(
            MysqlPipelineSql.insertSelect(
                SCHEMA, OUTPUT_TABLE, List.of("amount", "name"), List.of("amount", "name"), sql));
    assertThat(sent.query()).startsWith("INSERT INTO `GENIA_T5`.`orders`");
    // 비우기는 본 문장과 같은 요청(같은 InnoDB 트랜잭션)의 선행문이다.
    assertThat(sent.preStatements())
        .containsExactly(MysqlPipelineSql.deleteAll(SCHEMA, OUTPUT_TABLE));
    verifyNoPgExecution();
  }

  /** 실행기 켬도 같다 — 원격 저장소는 {@code executorEnabled} 와 무관하게 PG 실행기로 폴백하지 않는다. */
  @Test
  void mysqlTenant_sqlStep_executorEnabled_stillUsesDbExecutorOnly() {
    String sql = "DELETE FROM `GENIA_T5`.`orders` WHERE amount < 0";
    stubExecuteSuccess();

    String status = run(sqlStep(sql, OUTPUT_ID, "APPEND"), true);

    assertThat(status).isEqualTo("COMPLETED");
    SentSql sent = captureSent();
    // 사용자 DML 은 문장 그대로, APPEND 라 선행문이 없다.
    assertThat(sent.query()).isEqualTo(sql);
    assertThat(sent.preStatements()).isEmpty();
    verify(dbExecutorClient, never()).probe(anyString());
    verifyNoPgExecution();
  }

  /** REPLACE 가 자기 출력을 읽는 SELECT 는 실행 전에 중립 문구로 실패한다 — db-executor 로는 probe·실행 어느 요청도 가지 않는다. */
  @Test
  void mysqlTenant_replaceReadingOwnOutput_failsBeforeAnyDbExecutorCall() {
    when(pipelineSecurityGate.checkStepSqlForRun(any(), any()))
        .thenReturn(new SqlAccessResult(true, null, null, null, Set.of(OUTPUT_ID), Set.of(), true));

    String status =
        run(sqlStep("SELECT amount FROM `GENIA_T5`.`orders`", OUTPUT_ID, "REPLACE"), false);

    assertThat(status).isEqualTo("FAILED");
    assertThat(failureMessage())
        .isEqualTo(OutputSelfReference.REMOTE_STORE_MESSAGE + ".")
        .doesNotContain("Tibero");
    verifyNoInteractions(dbExecutorClient);
    verifyNoPgExecution();
  }

  // ── TEMP 재생성: 열 구성이 바뀐 자동 생성 임시 데이터셋 ───────────────────────────────────

  /**
   * MySQL 저장소는 TEMP 재생성 보관을 지원하지 않아 422 를 던진다 — 러너는 그 422 를 「그 임시 데이터셋을 지운 뒤 다시 실행」 안내로 바꿔 스텝을
   * 실패시킨다(스펙 §5.4). 문구에는 임시 데이터셋 이름이 들어가고, 거부는 실행 전이라 db-executor 로는 적재 요청이 가지 않으며 재생성이 안 됐으니 보관본을
   * 확정·되돌릴 일도 없다.
   */
  @Test
  void mysql_tempColumnChange_422_guidanceMessage() {
    Long tempId = 55L;
    String tempName = "P > s1 (자동생성)";
    when(tempDatasetService.findExistingTempDataset(100L)).thenReturn(Optional.of(tempId));
    when(tempDatasetService.hasSchemaChanged(eq(tempId), anyList())).thenReturn(true);
    when(tempDatasetService.rebuildTempDataset(eq(tempId), anyList()))
        .thenThrow(
            new DataStoreFeatureUnsupportedException(DataStoreBackend.MYSQL, "임시 데이터셋 재생성 보관"));
    DatasetResponse temp = mock(DatasetResponse.class);
    when(temp.name()).thenReturn(tempName);
    when(datasetRepository.findById(tempId)).thenReturn(Optional.of(temp));
    stubProbe("amount");

    String status =
        run(sqlStep("SELECT amount FROM `GENIA_T5`.`src_orders`", null, "REPLACE"), false);

    assertThat(status).isEqualTo("FAILED");
    assertThat(failureMessage())
        .isEqualTo(String.format(PipelineAsyncRunner.MYSQL_TEMP_REBUILD_UNSUPPORTED, tempName))
        .contains(tempName)
        .doesNotContain("재생성 보관");
    verify(dbExecutorClient, never()).executeSql(anyString(), anyList(), nullable(Long.class));
    verify(tempDatasetService, never()).commitRebuild(any());
    verify(tempDatasetService, never())
        .rollbackRebuild(any(), org.mockito.ArgumentMatchers.anyLong());
  }

  /** 안내 문구의 고정 모양 — 이름 자리 하나뿐이고 「지운 뒤 다시 실행」 행동을 알려 준다. */
  @Test
  void mysqlTempRebuildMessage_isFixed() {
    assertThat(PipelineAsyncRunner.MYSQL_TEMP_REBUILD_UNSUPPORTED)
        .isEqualTo(
            "MySQL 저장소에서는 열 구성이 바뀐 자동 생성 임시 데이터셋 「%s」을 다시 만들 수 없습니다 — 그 임시 데이터셋을 지운 뒤 다시 실행하세요");
  }

  // ── PYTHON 스텝: 실행기 적재 요청의 구조 잠금 ─────────────────────────────────────────────

  /**
   * MySQL 은 구조 잠금(PG 전용)을 요청에 싣지 않는다 — 요청에는 {@code structure_locks} 키 자체가 없다. 스테이징 이름({@code
   * output_table})과 스크립트 토큰은 싣는다.
   */
  @Test
  void mysqlTenant_executorLoad_structureLocksEmpty() {
    lenient().when(dataTableService.createTempTable(OUTPUT_TABLE)).thenReturn(STG);
    lenient().when(pythonReadGrantSync.prepareForRun(any(), anyInt())).thenReturn(SLOT);
    lenient().when(pipelineSecurityGate.pythonReadRank(eq(OUTPUT_ID), any(), any())).thenReturn(1);
    lenient()
        .when(permissionChecker.hasPermission(USER_ID, "pipeline:python_execute"))
        .thenReturn(true);
    lenient()
        .when(tenantDataStoreRepository.findScriptTokenEpoch(TENANT_ID))
        .thenReturn(Optional.of(9L));
    lenient()
        .when(scriptTokenIssuer.issue(eq(TENANT_ID), eq(SLOT), eq(9L), any()))
        .thenReturn("tok");
    when(executorClient.executePython(anyMap(), eq(SLOT)))
        .thenReturn(new ExecutorClient.PythonExecuteResult(true, "log", 0, null, 10L, 3));

    String status = run(pyStep("REPLACE", OUTPUT_ID), true);

    assertThat(status).isEqualTo("COMPLETED");
    ArgumentCaptor<Map<String, Object>> request = requestCaptor();
    verify(executorClient).executePython(request.capture(), eq(SLOT));
    assertThat(request.getValue())
        .containsEntry("output_table", STG)
        .containsEntry("script_token", "tok")
        .doesNotContainKey("structure_locks");
    verifyNoInteractions(sqlExecutor, sqlColumnProbe, pythonExecutor, dbExecutorClient);
  }

  // ── 도우미 ─────────────────────────────────────────────────────────────────────────────

  private record SentSql(String query, List<String> preStatements) {}

  private String run(PipelineStepResponse step, boolean executorEnabled) {
    return runner.executeStep(STEP_EXEC_ID, step, PIPELINE_ID, "P", USER_ID, executorEnabled);
  }

  @SuppressWarnings("unchecked")
  private SentSql captureSent() {
    ArgumentCaptor<String> query = ArgumentCaptor.forClass(String.class);
    ArgumentCaptor<List<String>> pre = ArgumentCaptor.forClass(List.class);
    verify(dbExecutorClient).executeSql(query.capture(), pre.capture(), nullable(Long.class));
    return new SentSql(query.getValue(), pre.getValue());
  }

  @SuppressWarnings("unchecked")
  private static ArgumentCaptor<Map<String, Object>> requestCaptor() {
    return ArgumentCaptor.forClass(Map.class);
  }

  /** 단계 실패로 저장된 오류 문구. */
  private String failureMessage() {
    ArgumentCaptor<String> error = ArgumentCaptor.forClass(String.class);
    verify(executionRepository)
        .updateStepExecution(
            eq(STEP_EXEC_ID), eq("FAILED"), isNull(), isNull(), error.capture(), isNull(), any());
    return error.getValue();
  }

  /** PG 실행 경로(외부 실행기·로컬 실행기·로컬 probe)·PG 읽기 권한 동기화·PG 검증기·PG 증분 커서·로컬 Python 어느 것도 쓰지 않았다. */
  private void verifyNoPgExecution() {
    verifyNoInteractions(
        executorClient,
        sqlExecutor,
        sqlColumnProbe,
        pythonReadGrantSync,
        pythonExecutor,
        pgValidator,
        incrementalCursorService);
  }

  private void stubProbe(String... names) {
    List<ProbeColumn> columns =
        Arrays.stream(names)
            .map(n -> new ProbeColumn(n, Types.VARCHAR, "VARCHAR", 100, 0))
            .toList();
    when(dbExecutorClient.probe(anyString()))
        .thenReturn(new ProbeResult(true, columns, null, null));
  }

  private void stubOutputColumns(DatasetColumnResponse... columns) {
    when(columnRepository.findByDatasetId(OUTPUT_ID)).thenReturn(List.of(columns));
  }

  private void stubExecuteSuccess() {
    when(dbExecutorClient.executeSql(anyString(), anyList(), nullable(Long.class)))
        .thenReturn(
            new SqlExecuteResult(true, List.of(), List.of(), 2, "2 rows", null, null, null));
  }

  private static DatasetColumnResponse col(String columnName) {
    return new DatasetColumnResponse(
        null, columnName, null, "TEXT", null, true, false, null, 0, false);
  }

  private static PipelineStepResponse pyStep(String strategy, Long outputDatasetId) {
    return new PipelineStepResponse(
        300L,
        "py",
        null,
        "PYTHON",
        "print(1)",
        outputDatasetId,
        null,
        List.of(11L),
        List.of(),
        0,
        strategy,
        null,
        null,
        null,
        null);
  }

  private static PipelineStepResponse sqlStep(String sql, Long outputDatasetId, String strategy) {
    return new PipelineStepResponse(
        100L,
        "s1",
        null,
        "SQL",
        sql,
        outputDatasetId,
        null,
        List.of(),
        List.of(),
        0,
        strategy,
        null,
        null,
        null,
        null);
  }
}
