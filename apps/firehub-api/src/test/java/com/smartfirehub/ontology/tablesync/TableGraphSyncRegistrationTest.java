package com.smartfirehub.ontology.tablesync;

import static com.smartfirehub.jooq.Tables.TABLE_GRAPH_SYNC;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.name;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.analytics.service.AnalyticsQueryExecutionService;
import com.smartfirehub.dataimport.service.DataImportService;
import com.smartfirehub.dataset.dto.BatchRowDataRequest;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.RowDataRequest;
import com.smartfirehub.dataset.dto.SqlQueryRequest;
import com.smartfirehub.dataset.dto.UpdateColumnRequest;
import com.smartfirehub.dataset.service.DatasetDataService;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 표 데이터를 바꾸는 지점마다 그래프 반영 작업이 등록되는지(WD-1833) — 활성 매핑이면 PENDING, 롤백되면 없음, 매핑이 없으면 행 없음.
 *
 * <p>테스트 트랜잭션을 두지 않는다 — 서비스의 실제 트랜잭션 경계(커밋·롤백)가 검증 대상이다.
 */
class TableGraphSyncRegistrationTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetDataService dataService;
  @Autowired private DataImportService importService;
  @Autowired private MappingService mappingService;
  @Autowired private MappingRepository mappingRepository;
  @Autowired private DatasetOntologyRepository bindingRepository;
  @Autowired private OntologyService ontologyService;
  @Autowired private GuardedSqlExecutor guardedSqlExecutor;
  @Autowired private ClearanceResolver clearanceResolver;
  @Autowired private DSLContext dsl;
  @Autowired @DataStoreDb private DSLContext dataDsl;
  @Autowired private AnalyticsQueryExecutionService analyticsExecution;
  @MockitoBean private ExecutorClient executorClient;
  @MockitoSpyBean private TableGraphSyncRequester requester;
  @MockitoSpyBean private TableGraphSyncRepository syncRepository;

  private Long userId;
  private Long ontologyId;
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId = TenantRlsTestSupport.insertUser(dsl, "wd1833reg_");
    inTenantFixture(
        () -> {
          TenantRlsTestSupport.insertActiveMembership(dsl, userId, DEFAULT_TEST_TENANT_ID);
          TenantRlsTestSupport.grantAdminRole(dsl, userId);
        });
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1833 등록", "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.clearContext();
  }

  @AfterEach
  void cleanup() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.cleanupAll(
        () ->
            inTenantFixture(
                () -> dsl.execute("delete from query_history where user_id = ?", userId)),
        () -> datasetIds.forEach(datasetService::deleteDataset),
        () ->
            OntologyTestSupport.deleteRowAsDefaultTenant(
                fixtureTransactionTemplate, dsl, ontologyId),
        () -> TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID));
  }

  // ---------- 픽스처 ----------

  /** 표 데이터셋 하나(name 텍스트, memo 텍스트). primaryKey 면 name 이 기본 키다. */
  private long dataset(boolean primaryKey) {
    String table = "tgreg_" + System.nanoTime();
    long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    table,
                    table,
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        new DatasetColumnRequest(
                            "name", "name", "TEXT", null, !primaryKey, false, null, primaryKey),
                        new DatasetColumnRequest("memo", "memo", "TEXT", null, true, false, null)),
                    null),
                userId)
            .id();
    datasetIds.add(id);
    return id;
  }

  private long mapped() {
    long id = dataset(false);
    activeMapping(id);
    return id;
  }

  private void activeMapping(long datasetId) {
    mapping(datasetId, "active");
  }

  private void mapping(long datasetId, String status) {
    mappingRepository.upsert(
        datasetId,
        ontologyId,
        "{\"entities\":[{\"entityType\":\"Alpha\",\"nameColumn\":\"name\",\"properties\":[]}],"
            + "\"relations\":[]}",
        status,
        userId);
  }

  private String table(long datasetId) {
    return inTenantFixture(
        () ->
            dsl.fetchSingle("select table_name from dataset where id = ?", datasetId)
                .get(0, String.class));
  }

  /** 작업 행의 상태 — 행이 없으면 null. */
  private String status(long datasetId) {
    return inTenantFixture(
        () ->
            dsl.select(TABLE_GRAPH_SYNC.STATUS)
                .from(TABLE_GRAPH_SYNC)
                .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
                .fetchOne(TABLE_GRAPH_SYNC.STATUS));
  }

  private void clearJob(long datasetId) {
    inTenantFixture(
        () ->
            dsl.deleteFrom(TABLE_GRAPH_SYNC)
                .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
                .execute());
  }

  private static RowDataRequest row(String name) {
    return new RowDataRequest(Map.of("name", name, "memo", "m"));
  }

  private static BatchRowDataRequest rows(String... names) {
    return new BatchRowDataRequest(
        java.util.Arrays.stream(names)
            .map(n -> Map.<String, Object>of("name", n, "memo", "m"))
            .toList());
  }

  private List<Long> rowIds(long datasetId) {
    return dataDsl
        .fetch("select id from " + DataSchema.qualify(table(datasetId)) + " order by id")
        .getValues(0, Long.class);
  }

  private int rowCount(long datasetId) {
    return dataDsl.fetchCount(DSL.table(name(DataSchema.current(), table(datasetId))));
  }

  /** 행 두 건을 미리 넣고, 그 준비가 만든 작업 행은 지운다. */
  private void seed(long datasetId) {
    dataService.addRowsBatch(datasetId, rows("a", "b"));
    clearJob(datasetId);
  }

  private void change(String operation, long datasetId) {
    switch (operation) {
      case "addRow" -> dataService.addRow(datasetId, row("c"));
      case "addRowsBatch" -> dataService.addRowsBatch(datasetId, rows("c", "d"));
      case "updateRow" -> dataService.updateRow(datasetId, rowIds(datasetId).get(0), row("z"));
      case "deleteDataRows" ->
          dataService.deleteDataRows(datasetId, List.of(rowIds(datasetId).get(0)));
      case "truncate" -> dataService.truncateDatasetData(datasetId);
      case "replace" -> dataService.replaceDatasetData(datasetId, rows("x"));
      default -> throw new IllegalArgumentException(operation);
    }
  }

  // ---------- 데이터 탭 ----------

  @ParameterizedTest
  @CsvSource({"addRow", "addRowsBatch", "updateRow", "deleteDataRows", "truncate", "replace"})
  void 데이터_탭_쓰기는_활성_매핑_데이터셋만_등록하고_롤백되면_남지_않는다(String operation) {
    long mapped = mapped();
    long draft = dataset(false);
    mapping(draft, "draft");
    long unmapped = dataset(false);
    seed(mapped);
    seed(draft);
    seed(unmapped);

    fixtureTransactionTemplate.executeWithoutResult(
        tx -> {
          change(operation, mapped);
          tx.setRollbackOnly();
        });
    assertThat(status(mapped)).isNull();

    change(operation, mapped);
    change(operation, draft);
    change(operation, unmapped);

    assertThat(status(mapped)).isEqualTo("PENDING");
    assertThat(status(draft)).isNull();
    assertThat(status(unmapped)).isNull();
  }

  // ---------- 필드 변경 · 매핑 활성화 ----------

  private long columnId(long datasetId, String column) {
    return inTenantFixture(
        () ->
            dsl.fetchSingle(
                    "select id from dataset_column where dataset_id = ? and column_name = ?",
                    datasetId,
                    column)
                .get(0, Long.class));
  }

  @Test
  void 필드_타입_변경과_삭제는_등록하고_설명_수정은_등록하지_않는다() {
    long id = mapped();
    long memo = columnId(id, "memo");

    datasetService.updateColumn(
        id, memo, new UpdateColumnRequest(null, null, null, null, null, null, "설명", null));
    assertThat(status(id)).isNull();

    datasetService.updateColumn(
        id, memo, new UpdateColumnRequest(null, null, "VARCHAR", 50, null, null, null, null));
    assertThat(status(id)).isEqualTo("PENDING");

    clearJob(id);
    fixtureTransactionTemplate.executeWithoutResult(
        tx -> {
          datasetService.deleteColumn(id, memo);
          tx.setRollbackOnly();
        });
    assertThat(status(id)).isNull();
    datasetService.deleteColumn(id, memo);
    assertThat(status(id)).isEqualTo("PENDING");
  }

  @Test
  void 매핑_활성화는_등록하고_롤백되면_남지_않는다() {
    long id = dataset(false);
    bindingRepository.bind(id, ontologyId, userId);
    mapping(id, "draft");

    fixtureTransactionTemplate.executeWithoutResult(
        tx -> {
          mappingService.activate(id, null, userId);
          tx.setRollbackOnly();
        });
    assertThat(status(id)).isNull();

    mappingService.activate(id, null, userId);
    assertThat(status(id)).isEqualTo("PENDING");
  }

  @Test
  void 실패로_물러난_작업은_매핑을_활성화하면_바로_다시_돈다() {
    long id = dataset(false);
    bindingRepository.bind(id, ontologyId, userId);
    mapping(id, "draft");
    mappingService.activate(id, null, userId);
    inTenantFixture(
        () ->
            dsl.execute(
                "update table_graph_sync set attempt_count = 4, last_error = '실패',"
                    + " last_error_at = now(), next_attempt_at = now() + interval '10 minutes'"
                    + " where dataset_id = ?",
                id));

    mappingService.activate(id, null, userId);

    var row =
        inTenantFixture(
            () ->
                dsl.fetchSingle(
                    "select status, attempt_count, last_error, last_error_at,"
                        + " next_attempt_at <= now() as due"
                        + " from table_graph_sync where dataset_id = ?",
                    id));
    assertThat(row.get("status", String.class)).isEqualTo("PENDING");
    assertThat(row.get("attempt_count", Integer.class)).isZero();
    assertThat(row.get("last_error")).isNull();
    assertThat(row.get("last_error_at")).isNull();
    assertThat(row.get("due", Boolean.class)).isTrue();
  }

  @Test
  void 도는_중의_매핑_활성화는_임대를_건드리지_않고_세대만_올린다() {
    long id = dataset(false);
    bindingRepository.bind(id, ontologyId, userId);
    mapping(id, "draft");
    mappingService.activate(id, null, userId);
    inTenantFixture(
        () ->
            dsl.execute(
                "update table_graph_sync set status = 'RUNNING', claim_token = 'tok',"
                    + " claimed_generation = generation, heartbeat_at = now()"
                    + " where dataset_id = ?",
                id));

    mappingService.activate(id, null, userId);

    var row =
        inTenantFixture(
            () ->
                dsl.fetchSingle(
                    "select status, claim_token, generation > claimed_generation as rerun"
                        + " from table_graph_sync where dataset_id = ?",
                    id));
    assertThat(row.get("status", String.class)).isEqualTo("RUNNING");
    assertThat(row.get("claim_token", String.class)).isEqualTo("tok");
    assertThat(row.get("rerun", Boolean.class)).isTrue();
  }

  // ---------- 사용자 SQL DML ----------

  @Test
  void 데이터셋_쿼리의_DML_은_쓰기_대상만_등록하고_SELECT_나_실패한_문장은_등록하지_않는다() {
    long target = mapped();
    long read = mapped();
    seed(target);
    seed(read);
    // 데이터셋 쿼리 판정은 요청 사용자의 자격을 본다.
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(userId, null, List.of()));

    dataService.executeQuery(
        read, new SqlQueryRequest("SELECT name FROM " + table(target), 10), userId);
    assertThat(status(target)).isNull();

    var failed =
        dataService.executeQuery(
            read,
            new SqlQueryRequest("UPDATE " + table(target) + " SET memo = no_such_column", 10),
            userId);
    assertThat(failed.error()).isNotNull();
    assertThat(status(target)).isNull();

    // 경로의 데이터셋이 아니라 SQL 이 쓰는 데이터셋이 대상이다.
    var updated =
        dataService.executeQuery(
            read, new SqlQueryRequest("UPDATE " + table(target) + " SET memo = 'q'", 10), userId);
    assertThat(updated.error()).isNull();
    assertThat(status(target)).isEqualTo("PENDING");
    assertThat(status(read)).isNull();

    clearJob(target);
    fixtureTransactionTemplate.executeWithoutResult(
        tx -> {
          dataService.executeQuery(
              read, new SqlQueryRequest("DELETE FROM " + table(target), 10), userId);
          tx.setRollbackOnly();
        });
    assertThat(status(target)).isNull();
    assertThat(rowCount(target)).isEqualTo(2);
  }

  @Test
  void 차트_실행의_DML_도_등록한다() {
    long target = mapped();
    seed(target);

    var response =
        guardedSqlExecutor.executeJudgedAnalytics(
            guardedSqlExecutor.judgeAnalytics(
                clearanceResolver.resolve(userId),
                "UPDATE " + table(target) + " SET memo = 'chart'"),
            1000,
            false);

    assertThat(response.error()).isNull();
    assertThat(status(target)).isEqualTo("PENDING");
  }

  @Test
  void 읽기_전용_트랜잭션의_직접_실행_차트_DML_은_행은_그대로고_등록은_한다() {
    // 직접 실행 경로는 읽기 전용 트랜잭션에서 쓰기가 거부된다(오류 응답) — 그래도 등록한다(다른 연결의 커밋 여부를 응답으로 알 수 없다).
    long target = mapped();
    seed(target);

    var response = chartInReadOnlyTx("DELETE FROM " + table(target), false);

    assertThat(response.error()).isNotNull();
    assertThat(rowCount(target)).isEqualTo(2);
    assertThat(status(target)).isEqualTo("PENDING");
  }

  // ---------- 실행기(executor) 경로의 차트 DML ----------

  @Test
  void 실행기_경로의_차트_DML_은_성공_응답이면_읽기_전용_트랜잭션에서도_등록한다() {
    long target = mapped();
    seed(target);
    executorReturns(true);

    var response = withExecutor(() -> chartInReadOnlyTx(delete(target), false));

    assertThat(response.error()).isNull();
    assertThat(status(target)).isEqualTo("PENDING");
  }

  @Test
  void 실행기_경로의_차트_DML_은_오류_응답이어도_등록한다() {
    // 실행기는 커밋한 뒤에도 실패를 돌려줄 수 있다.
    long target = mapped();
    seed(target);
    executorReturns(false);

    var response = withExecutor(() -> chartInReadOnlyTx(delete(target), false));

    assertThat(response.error()).isNotNull();
    assertThat(status(target)).isEqualTo("PENDING");
  }

  @Test
  void SELECT_차트는_등록을_부르지_않고_readOnly_DML_도_등록하지_않는다() {
    long target = mapped();
    seed(target);
    executorReturns(true);
    clearInvocations(requester);

    withExecutor(() -> chartInReadOnlyTx("SELECT name FROM " + table(target), false));
    var rejected = withExecutor(() -> chartInReadOnlyTx(delete(target), true));

    // 창구를 부르지 않으면 별도 트랜잭션(추가 커넥션)도 없다.
    verifyNoInteractions(requester);
    assertThat(rejected.error()).isNotNull();
    assertThat(status(target)).isNull();
  }

  @Test
  void 읽기_전용_트랜잭션에서_등록이_실패해도_차트_응답은_그대로다() {
    long target = mapped();
    seed(target);
    executorReturns(true);
    doThrow(new IllegalStateException("등록 실패"))
        .when(syncRepository)
        .request(anyLong(), any(), any());

    var response = withExecutor(() -> chartInReadOnlyTx(delete(target), false));

    assertThat(response.error()).isNull();
    assertThat(status(target)).isNull();
  }

  @Test
  void 실행기_경로의_DML_등록은_바깥_트랜잭션이_롤백돼도_남는다() {
    // 실행기는 다른 연결에서 이미 커밋했다 — 저장 쿼리 실행처럼 바깥 쓰기 트랜잭션이 뒤에 실패해도 행은 바뀌어 있다.
    long target = mapped();
    seed(target);
    executorReturns(true);

    withExecutor(() -> analyticsInRolledBackTx(delete(target)));

    assertThat(status(target)).isEqualTo("PENDING");
  }

  @Test
  void 실행기_경로에서_등록이_실패해도_응답은_그대로다() {
    long target = mapped();
    seed(target);
    executorReturns(true);
    doThrow(new IllegalStateException("등록 실패"))
        .when(syncRepository)
        .request(anyLong(), any(), any());

    var response = withExecutor(() -> analyticsInRolledBackTx(delete(target)));

    assertThat(response.error()).isNull();
    assertThat(status(target)).isNull();
  }

  @Test
  void 직접_실행한_DML_등록은_바깥_트랜잭션과_함께_롤백된다() {
    long target = mapped();
    seed(target);

    var response = analyticsInRolledBackTx(delete(target));

    assertThat(response.error()).isNull();
    assertThat(rowCount(target)).isEqualTo(2);
    assertThat(status(target)).isNull();
  }

  /** 쓰기 트랜잭션 안에서 실행한 뒤 롤백한다. */
  private AnalyticsQueryResponse analyticsInRolledBackTx(String sql) {
    var judgment = guardedSqlExecutor.judgeAnalytics(clearanceResolver.resolve(userId), sql);
    return fixtureTransactionTemplate.execute(
        tx -> {
          var response = guardedSqlExecutor.executeJudgedAnalytics(judgment, 1000, false);
          tx.setRollbackOnly();
          return response;
        });
  }

  private String delete(long datasetId) {
    return "DELETE FROM " + table(datasetId);
  }

  private void executorReturns(boolean success) {
    when(executorClient.executeQuery(anyString(), anyInt(), anyBoolean(), anyInt()))
        .thenReturn(
            new ExecutorClient.QueryExecuteResult(
                success,
                "DELETE",
                List.of(),
                List.of(),
                0,
                success ? 2 : 0,
                1L,
                false,
                success ? null : "RELEASE SAVEPOINT can only be used in transaction blocks"));
  }

  /** 차트 조회(ChartService.getChartData)와 같은 경계 — 읽기 전용 트랜잭션 안에서 판정 토큰을 실행한다. */
  private AnalyticsQueryResponse chartInReadOnlyTx(String sql, boolean readOnly) {
    var tx = new TransactionTemplate(fixtureTransactionTemplate.getTransactionManager());
    tx.setReadOnly(true);
    var judgment = guardedSqlExecutor.judgeAnalytics(clearanceResolver.resolve(userId), sql);
    return tx.execute(
        status -> guardedSqlExecutor.executeJudgedAnalytics(judgment, 1000, readOnly));
  }

  /** 운영 기본 구성(app.executor.enabled=true)으로 잠시 바꿔 실행한다. */
  private <T> T withExecutor(Supplier<T> action) {
    Object target = AopTestUtils.getTargetObject(analyticsExecution);
    ReflectionTestUtils.setField(target, "executorEnabled", true);
    try {
      return action.get();
    } finally {
      ReflectionTestUtils.setField(target, "executorEnabled", false);
    }
  }

  // ---------- 가져오기 ----------

  private void importCsv(long datasetId, String mode, String csv) throws Exception {
    Path file = Files.createTempFile("tgreg-", ".csv");
    Files.writeString(file, csv, StandardCharsets.UTF_8);
    importService.processImport(
        "tgreg-" + System.nanoTime(),
        datasetId,
        file.toString(),
        "",
        "",
        "tgreg.csv",
        Files.size(file),
        "CSV",
        userId,
        "tgreg",
        "",
        "",
        mode,
        DEFAULT_TEST_TENANT_ID);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  @ParameterizedTest
  @CsvSource({"APPEND,false", "UPSERT,true", "REPLACE,true", "REPLACE,false"})
  void 가져오기는_모드마다_등록한다(String mode, boolean primaryKey) throws Exception {
    long mapped = dataset(primaryKey);
    activeMapping(mapped);
    long unmapped = dataset(primaryKey);

    importCsv(mapped, mode, "name,memo\nk1,a\nk2,b\n");
    importCsv(unmapped, mode, "name,memo\nk1,a\nk2,b\n");

    assertThat(rowCount(mapped)).isEqualTo(2);
    assertThat(status(mapped)).isEqualTo("PENDING");
    assertThat(status(unmapped)).isNull();
    Long changedBy =
        inTenantFixture(
            () ->
                dsl.select(TABLE_GRAPH_SYNC.LAST_CHANGED_BY)
                    .from(TABLE_GRAPH_SYNC)
                    .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(mapped))
                    .fetchOne(TABLE_GRAPH_SYNC.LAST_CHANGED_BY));
    assertThat(changedBy).isEqualTo(userId);
  }

  @Test
  void 가져오기가_롤백되면_작업이_남지_않는다() throws Exception {
    long id = dataset(true);
    activeMapping(id);

    // 파일 안 기본 키 중복 — APPEND 트랜잭션 전체가 롤백된다.
    importCsv(id, "APPEND", "name,memo\nk1,a\nk1,b\n");

    assertThat(rowCount(id)).isZero();
    assertThat(status(id)).isNull();
  }

  @Test
  void 매핑_없는_데이터셋의_매핑_활성화_실패는_등록하지_않는다() {
    long id = dataset(false);

    assertThatThrownBy(() -> mappingService.activate(id, null, userId))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(status(id)).isNull();
  }
}
