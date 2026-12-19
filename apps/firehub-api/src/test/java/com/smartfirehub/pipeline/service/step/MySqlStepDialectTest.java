package com.smartfirehub.pipeline.service.step;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.ArgumentMatchers.nullable;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import com.smartfirehub.dataset.storage.mysql.MysqlDataRowStore;
import com.smartfirehub.dataset.storage.mysql.MysqlPipelineSql;
import com.smartfirehub.pipeline.exception.PipelineExecutionCancelledException;
import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.pipeline.service.ColumnInfo;
import com.smartfirehub.pipeline.service.LocalPythonOutputLoader;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.pipeline.service.PipelineSqlErrorMessages;
import com.smartfirehub.pipeline.service.PythonScriptExecutor;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient;
import com.smartfirehub.pipeline.service.executor.ExecutionCancelCheck;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.executor.ScriptTokenIssuer;
import java.sql.Types;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.assertj.core.groups.Tuple;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

/**
 * {@link MySqlStepDialect} 단위 테스트(WD-1516). 협력 객체는 모두 목이다 — MySQL 방언이 db-executor 로만 탐침·실행하고, 출력
 * 비우기·적재 문장을 MySQL 판({@link MysqlPipelineSql})으로 만들며, Tibero 고유 처리(행 트리거·증분 커서·대문자 접기·Tibero 오류
 * 번역)를 하지 않는지 본다. MySQL 이 PG 방언·PG 싱크에 닿지 않음은 러너 배선 시험(Task 5, {@code
 * mysqlTenant_sqlStep_usesMySqlDialect_neverPg})이 맡는다.
 */
class MySqlStepDialectTest {

  private static final long TENANT_ID = 5L;
  private static final String SCHEMA = "GENIA_T5";
  private static final String OUT_TABLE = "orders";
  private static final Long OUT_ID = 10L;
  private static final ExecutionCancelCheck NO_CANCEL = () -> false;

  private PipelineDataSchema pipelineDataSchema;
  private DbExecutorClient dbExecutorClient;
  private ScriptTokenIssuer scriptTokenIssuer;
  private TenantDataStoreRepository tenantDataStoreRepository;
  private PythonScriptExecutor pythonExecutor;
  private LocalPythonOutputLoader localPythonOutputLoader;
  private DatasetColumnRepository columnRepository;
  private MysqlDataRowStore mysqlDataRowStore;

  private MySqlStepDialect d;

  @BeforeEach
  void setUp() {
    pipelineDataSchema = mock(PipelineDataSchema.class);
    dbExecutorClient = mock(DbExecutorClient.class);
    scriptTokenIssuer = mock(ScriptTokenIssuer.class);
    tenantDataStoreRepository = mock(TenantDataStoreRepository.class);
    pythonExecutor = mock(PythonScriptExecutor.class);
    localPythonOutputLoader = mock(LocalPythonOutputLoader.class);
    columnRepository = mock(DatasetColumnRepository.class);
    mysqlDataRowStore = mock(MysqlDataRowStore.class);
    // 키 비교 규칙을 따로 정하지 않은 시험은 값 그대로 비교하는 기본 규칙을 받는다(카탈로그를 읽는 쪽은 별도 시험이 본다).
    when(mysqlDataRowStore.mergeKeyRules(anyString(), anyList()))
        .thenAnswer(
            inv ->
                inv.<List<String>>getArgument(1).stream()
                    .map(MysqlPipelineSql.MergeKeyRule::plain)
                    .toList());
    when(pipelineDataSchema.current()).thenReturn(SCHEMA);
    d =
        new MySqlStepDialect(
            pipelineDataSchema,
            dbExecutorClient,
            scriptTokenIssuer,
            tenantDataStoreRepository,
            pythonExecutor,
            localPythonOutputLoader,
            columnRepository,
            mysqlDataRowStore);
  }

  // ── StepDialect 계약 ──────────────────────────────────────────────────────────────

  @Test
  void isRemoteStoreDialect() {
    assertThat(d).isInstanceOf(RemoteStoreStepDialect.class);
  }

  @Test
  void outputClear_isBacktickDelete() {
    assertThat(d.outputClearStatement("orders")).isEqualTo("DELETE FROM `GENIA_T5`.`orders`");
    // db-executor 선행문 규칙이 글자 그대로 받는 모양과 같은 생성기에서 나온다.
    assertThat(d.outputClearStatement("orders"))
        .isEqualTo(MysqlPipelineSql.deleteAll(SCHEMA, "orders"));
  }

  @Test
  void captureIncremental_rejects() {
    assertThatThrownBy(d::captureIncrementalCandidate)
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(MySqlStepDialect.INCREMENTAL_UNSUPPORTED)
        .hasMessage("MySQL 저장소에서는 증분 실행({{last_run_at}})을 아직 지원하지 않습니다");
  }

  @Test
  void stagesAppend_likeTibero() {
    assertThat(d.stagesAppend(false, "o")).isTrue();
    assertThat(d.stagesAppend(true, "o")).isFalse();
    assertThat(d.stagesAppend(false, null)).isFalse();
  }

  @Test
  void reserved_isMysql() {
    assertThat(d.reservedColumnNames()).isEqualTo(ReservedColumnNames.MYSQL);
  }

  @Test
  void takesOutputLock_neverLikeTibero() {
    assertThat(d.takesOutputLock(true)).isFalse();
    assertThat(d.takesOutputLock(false)).isFalse();
  }

  /** MySQL 표는 id·_updated_at 기본값이 있어 행 트리거가 필요 없다 — 어떤 협력 객체도 부르지 않는다. */
  @Test
  void prepareSqlExecution_isNoOp() {
    d.prepareSqlExecution("INSERT INTO t VALUES (1)", false, false, OUT_TABLE);
    d.prepareSqlExecution("SELECT 1", true, true, OUT_TABLE);

    verifyNoInteractions(dbExecutorClient, columnRepository);
  }

  @Test
  void issueScriptToken_readsEpochThenIssues() {
    when(tenantDataStoreRepository.findScriptTokenEpoch(TENANT_ID)).thenReturn(Optional.of(4L));
    when(scriptTokenIssuer.issue(TENANT_ID, 3, 4L, Duration.ofMinutes(5))).thenReturn("tok");

    assertThat(d.issueScriptToken(TENANT_ID, 3, Duration.ofMinutes(5))).isEqualTo("tok");
  }

  @Test
  void issueScriptToken_missingEpochOrSigningKey_failsClosedWithNeutralMessage() {
    when(tenantDataStoreRepository.findScriptTokenEpoch(TENANT_ID)).thenReturn(Optional.empty());
    assertThatThrownBy(() -> d.issueScriptToken(TENANT_ID, 3, Duration.ofMinutes(5)))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageNotContaining("Tibero")
        .hasMessageContaining("스크립트 토큰 세대");
    verifyNoInteractions(scriptTokenIssuer);

    when(tenantDataStoreRepository.findScriptTokenEpoch(TENANT_ID)).thenReturn(Optional.of(4L));
    when(scriptTokenIssuer.issue(TENANT_ID, 3, 4L, Duration.ofMinutes(5)))
        .thenThrow(new IllegalStateException("키 미설정 app.db-executor.script-token-key"));
    assertThatThrownBy(() -> d.issueScriptToken(TENANT_ID, 3, Duration.ofMinutes(5)))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(PythonScriptExecutor.TIBERO_SETUP_MISSING)
        .hasMessageNotContaining("script-token-key");
  }

  @Test
  void runLocalPython_usesRemoteStoreEnvironment_notSlotRole() {
    PythonScriptExecutor.RunResult run = new PythonScriptExecutor.RunResult(0, "o", "e");
    when(pythonExecutor.runRemoteStore("print(1)", "tok")).thenReturn(run);

    assertThat(d.runLocalPython("print(1)", 4, "tok")).isSameAs(run);
    // PG 슬롯 롤 실행(run)은 MySQL 에 닿지 않는다.
    verify(pythonExecutor, never()).run(anyString(), org.mockito.ArgumentMatchers.anyInt());
  }

  @Test
  void loadLocalPythonOutput_loadsIntoStaging_neverPgLoad() {
    Map<String, String> types = Map.of("a", "TEXT");
    when(localPythonOutputLoader.loadStaging("stg_x", "{}", types)).thenReturn(5L);

    assertThat(d.loadLocalPythonOutput("stg_x", "{}", types)).isEqualTo(5L);
    verify(localPythonOutputLoader, never())
        .load(anyString(), anyString(), org.mockito.ArgumentMatchers.<Map<String, String>>any());
  }

  // ── 탐침·결과 컬럼 ────────────────────────────────────────────────────────────────

  @Test
  void probeRemote_returnsSuccess_andFailureUsesDescribeMysqlError_notTibero() {
    DbExecutorClient.ProbeResult ok = new DbExecutorClient.ProbeResult(true, List.of(), null, null);
    when(dbExecutorClient.probe("SELECT 1")).thenReturn(ok);
    assertThat(d.probeRemote("SELECT 1")).isSameAs(ok);

    // 1146 은 Tibero 번역 규칙을 거치면 「참조한 테이블이 없습니다」 안내가 붙는다 — MySQL 은 executor 문구를 그대로 쓴다.
    DbExecutorClient.ProbeResult bad =
        new DbExecutorClient.ProbeResult(
            false, List.of(), "테이블을 찾을 수 없습니다", new ExecutorClient.DbError(1146, "raw"));
    when(dbExecutorClient.probe("SELECT 2")).thenReturn(bad);
    assertThatThrownBy(() -> d.probeRemote("SELECT 2"))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(PipelineSqlErrorMessages.PROBE_PREFIX + ": 테이블을 찾을 수 없습니다");
  }

  @Test
  void resultColumns_exactCase_uppercaseAliasRejected() {
    DbExecutorClient.ProbeResult lower = probeOf(col("total", "BIGINT", Types.BIGINT));
    assertThat(d.remoteResultColumns(lower)).extracting(ColumnInfo::name).containsExactly("total");

    // MySQL 은 이름을 접지 않는다 — Total 은 쓴 그대로 Total 이라 소문자 규칙에 어긋난다.
    DbExecutorClient.ProbeResult upper = probeOf(col("Total", "BIGINT", Types.BIGINT));
    assertThatThrownBy(() -> d.remoteResultColumns(upper))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageContaining("'Total'")
        .hasMessageContaining("컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다");
  }

  /** 예약어(id·_updated_at)·식 이름은 여기서 거르지 않는다 — 러너가 예약어 별칭을 먼저 붙인 뒤 이름 규칙을 확인한다. */
  @Test
  void resultColumns_reservedNamesPassThroughForRunnerAliasing() {
    DbExecutorClient.ProbeResult probe =
        probeOf(col("id", "BIGINT", Types.BIGINT), col("_updated_at", "DATETIME", Types.TIMESTAMP));
    assertThat(d.remoteResultColumns(probe))
        .extracting(ColumnInfo::name)
        .containsExactly("id", "_updated_at");
  }

  @Test
  void resultColumns_mapsMysqlTypes() {
    DbExecutorClient.ProbeResult probe =
        probeOf(
            col("a_text", "LONGTEXT", Types.LONGVARCHAR),
            col("a_varchar", "VARCHAR", Types.VARCHAR),
            col("a_bigint", "BIGINT", Types.BIGINT),
            col("a_int", "INT", Types.INTEGER),
            col("a_dec", "DECIMAL", Types.DECIMAL),
            col("a_double", "DOUBLE", Types.DOUBLE),
            col("a_date", "DATE", Types.DATE),
            col("a_dt", "DATETIME", Types.TIMESTAMP),
            col("a_ts", "TIMESTAMP", Types.TIMESTAMP),
            col("a_bit", "BIT", Types.BIT),
            col("a_tiny", "TINYINT", Types.TINYINT),
            col("a_tiny1", "TINYINT", Types.BIT),
            col("a_ubig", "BIGINT UNSIGNED", Types.BIGINT),
            col("a_json", "JSON", Types.LONGVARCHAR),
            col("a_time", "TIME", Types.TIME));

    assertThat(d.remoteResultColumns(probe))
        .extracting(ColumnInfo::name, ColumnInfo::appType)
        .containsExactly(
            Tuple.tuple("a_text", "TEXT"),
            Tuple.tuple("a_varchar", "TEXT"),
            Tuple.tuple("a_bigint", "INTEGER"),
            Tuple.tuple("a_int", "INTEGER"),
            Tuple.tuple("a_dec", "DECIMAL"),
            Tuple.tuple("a_double", "DECIMAL"),
            Tuple.tuple("a_date", "DATE"),
            Tuple.tuple("a_dt", "TIMESTAMP"),
            Tuple.tuple("a_ts", "TIMESTAMP"),
            Tuple.tuple("a_bit", "BOOLEAN"),
            // TINYINT(4) 는 정수 — BOOLEAN 으로 읽으면 2·127 이 true 가 된다. TINYINT(1)(jdbc BIT)만 BOOLEAN.
            Tuple.tuple("a_tiny", "INTEGER"),
            Tuple.tuple("a_tiny1", "BOOLEAN"),
            Tuple.tuple("a_ubig", "DECIMAL"),
            Tuple.tuple("a_json", "TEXT"),
            Tuple.tuple("a_time", "TEXT"));
  }

  @Test
  void appType_matchesCatalogLogicalTypesExceptCharacters_andFallsBackToJdbcType() {
    // MysqlCatalog.logicalType 과 같은 결과(bigint→INTEGER, decimal→DECIMAL, tinyint→BOOLEAN, date→DATE,
    // datetime→TIMESTAMP)
    // 의도적 차이: 카탈로그는 varchar→VARCHAR 이지만 probe 결과(ColumnInfo)에는 길이가 없고 길이 없는 VARCHAR 는 기본 255 라 잘리므로
    // PG 탐침·TiberoProbeTypes 처럼 문자는 모두 TEXT 다.
    assertThat(MysqlProbeTypes.appType("VARCHAR", Types.VARCHAR)).isEqualTo("TEXT");
    assertThat(MysqlProbeTypes.appType("BIGINT", Types.BIGINT)).isEqualTo("INTEGER");
    assertThat(MysqlProbeTypes.appType("decimal", Types.DECIMAL)).isEqualTo("DECIMAL");
    assertThat(MysqlProbeTypes.appType("DATETIME", Types.TIMESTAMP)).isEqualTo("TIMESTAMP");
    assertThat(MysqlProbeTypes.appType("BIT", Types.BIT)).isEqualTo("BOOLEAN");
    // 의도적 차이: 카탈로그는 tinyint→BOOLEAN 이지만 probe 는 JDBC 타입으로 폭을 안다 — TINYINT(4)→정수,
    // TINYINT(1)→BOOLEAN.
    assertThat(MysqlProbeTypes.appType("TINYINT", Types.TINYINT)).isEqualTo("INTEGER");
    assertThat(MysqlProbeTypes.appType("TINYINT UNSIGNED", Types.TINYINT)).isEqualTo("INTEGER");
    assertThat(MysqlProbeTypes.appType("TINYINT", Types.BIT)).isEqualTo("BOOLEAN");
    assertThat(MysqlProbeTypes.appType("TINYINT", Types.BOOLEAN)).isEqualTo("BOOLEAN");
    assertThat(MysqlProbeTypes.appType(null, Types.TINYINT)).isEqualTo("INTEGER");
    // 이름을 모르면 JDBC 타입으로, 그것도 모르면 TEXT
    assertThat(MysqlProbeTypes.appType(null, Types.INTEGER)).isEqualTo("INTEGER");
    assertThat(MysqlProbeTypes.appType("GEOMETRY", Types.BINARY)).isEqualTo("TEXT");
  }

  // ── SQL 실행 본체(executeSql) ─────────────────────────────────────────────────────

  @Test
  void executeSql_dmlSendsUserSqlVerbatimWithPreStatements() {
    stubExecuteSuccess();
    List<String> pre = List.of(MysqlPipelineSql.deleteAll(SCHEMA, OUT_TABLE));

    String log =
        d.executeSql(
            new SqlStepRun("UPDATE t SET a = 1", pre, false, OUT_TABLE, OUT_ID, false, false, null),
            NO_CANCEL);

    assertThat(log).isEqualTo("ok");
    verify(dbExecutorClient).executeSql(eq("UPDATE t SET a = 1"), eq(pre), isNull());
    verify(dbExecutorClient, never()).probe(anyString());
    verifyNoInteractions(columnRepository);
  }

  /** REPLACE: 비우기 DELETE 는 선행문으로, 적재 INSERT … SELECT 는 본문으로 한 요청에 보낸다. */
  @Test
  void replace_sendsDeletePreStatementAndInsertSelect() {
    when(dbExecutorClient.probe("SELECT a FROM s")).thenReturn(probeOf(col("a", "VARCHAR", 12)));
    when(columnRepository.findByDatasetId(OUT_ID)).thenReturn(List.of(outCol("a", false)));
    stubExecuteSuccess();
    List<String> pre = List.of("DELETE FROM `GENIA_T5`.`orders`");

    d.executeSql(
        new SqlStepRun("SELECT a FROM s", pre, true, OUT_TABLE, OUT_ID, false, false, null),
        NO_CANCEL);

    verify(dbExecutorClient)
        .executeSql(startsWith("INSERT INTO `GENIA_T5`.`orders`"), eq(pre), nullable(Long.class));
    verify(dbExecutorClient)
        .executeSql(
            eq(
                MysqlPipelineSql.insertSelect(
                    SCHEMA, OUT_TABLE, List.of("a"), List.of("a"), "SELECT a FROM s")),
            eq(pre),
            nullable(Long.class));
  }

  /** MERGE: 출력 PK 로 ON DUPLICATE KEY UPDATE 를 만들고 비우기 선행문은 없다. */
  @Test
  void merge_sendsOnDuplicateKey_noPreStatement() {
    when(dbExecutorClient.probe("SELECT k, v FROM s"))
        .thenReturn(probeOf(col("k", "VARCHAR", 12), col("v", "VARCHAR", 12)));
    when(columnRepository.findByDatasetId(OUT_ID))
        .thenReturn(List.of(outCol("k", true), outCol("v", false)));
    stubExecuteSuccess();

    d.executeSql(
        new SqlStepRun("SELECT k, v FROM s", List.of(), true, OUT_TABLE, OUT_ID, true, false, null),
        NO_CANCEL);

    verify(dbExecutorClient)
        .executeSql(
            eq(
                MysqlPipelineSql.mergeSelect(
                    SCHEMA,
                    OUT_TABLE,
                    List.of("k", "v"),
                    List.of(MysqlPipelineSql.MergeKeyRule.plain("k")),
                    "SELECT k, v FROM s")),
            eq(List.of()),
            nullable(Long.class));
    verify(dbExecutorClient)
        .executeSql(
            org.mockito.ArgumentMatchers.contains("ON DUPLICATE KEY UPDATE"),
            eq(List.of()),
            nullable(Long.class));
  }

  /**
   * 출력 색인이 해시 키(SHA2)로 거는 키는 카탈로그에서 읽은 규칙({@code mergeKeyRules})대로 원본 키 중복 검사를 한다 — 규칙을 PK 컬럼·출력
   * 테이블 이름으로 읽고, 그 규칙이 보낸 문장에 반영된다.
   */
  @Test
  void merge_usesCatalogKeyRules_forDuplicateCheck() {
    when(dbExecutorClient.probe("SELECT k, v FROM s"))
        .thenReturn(probeOf(col("k", "VARCHAR", 12), col("v", "VARCHAR", 12)));
    when(columnRepository.findByDatasetId(OUT_ID))
        .thenReturn(List.of(outCol("k", true), outCol("v", false)));
    MysqlPipelineSql.MergeKeyRule hashed =
        new MysqlPipelineSql.MergeKeyRule("k", true, "utf8mb4", "utf8mb4_0900_bin", null);
    when(mysqlDataRowStore.mergeKeyRules(OUT_TABLE, List.of("k"))).thenReturn(List.of(hashed));
    stubExecuteSuccess();

    d.executeSql(
        new SqlStepRun("SELECT k, v FROM s", List.of(), true, OUT_TABLE, OUT_ID, true, false, null),
        NO_CANCEL);

    String expected =
        MysqlPipelineSql.mergeSelect(
            SCHEMA, OUT_TABLE, List.of("k", "v"), List.of(hashed), "SELECT k, v FROM s");
    assertThat(expected).contains("PARTITION BY SHA2(CONVERT(u.`k` USING utf8mb4),256)");
    verify(dbExecutorClient).executeSql(eq(expected), eq(List.of()), nullable(Long.class));
  }

  /**
   * mergeSelect 는 대상 컬럼 이름 = SELECT 결과 열 이름을 전제한다(Task 3 리뷰). 예약어 별칭으로 대상 이름이 원본 열과 갈라지면 존재하지 않는 열을
   * 읽는 문장이 나가지 않도록, 실행 전에 실패시킨다.
   */
  @Test
  void merge_targetNameDifferingFromSourceColumn_failsBeforeExecuting() {
    when(dbExecutorClient.probe("SELECT id, v FROM s"))
        .thenReturn(probeOf(col("id", "BIGINT", Types.BIGINT), col("v", "VARCHAR", 12)));
    // 자동 생성 TEMP: id 는 id_1 로 별칭되어 만들어졌다.
    when(columnRepository.findByDatasetId(OUT_ID))
        .thenReturn(List.of(outCol("id_1", true), outCol("v", false)));
    SqlStepRun run =
        new SqlStepRun("SELECT id, v FROM s", List.of(), true, OUT_TABLE, OUT_ID, true, true, null);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageContaining("MERGE");
    verify(dbExecutorClient, never()).executeSql(anyString(), anyList(), nullable(Long.class));
  }

  /** 자동 생성 TEMP 의 APPEND·REPLACE 는 예약어 별칭 대상 이름(id_1)으로 적재하고 원본 열(id)은 쓴 그대로 읽는다. */
  @Test
  void executeSql_autoCreatedTempAliasesReservedTarget_readsSourceAsWritten() {
    when(columnRepository.findByDatasetId(OUT_ID))
        .thenReturn(List.of(outCol("id_1", false), outCol("v", false)));
    stubExecuteSuccess();

    d.executeSql(
        new SqlStepRun(
            "SELECT id, v FROM s",
            List.of(),
            true,
            OUT_TABLE,
            OUT_ID,
            false,
            true,
            probeOf(col("id", "BIGINT", Types.BIGINT), col("v", "VARCHAR", 12))),
        NO_CANCEL);

    verify(dbExecutorClient)
        .executeSql(
            eq(
                MysqlPipelineSql.insertSelect(
                    SCHEMA,
                    OUT_TABLE,
                    List.of("id_1", "v"),
                    List.of("id", "v"),
                    "SELECT id, v FROM s")),
            eq(List.of()),
            nullable(Long.class));
  }

  @Test
  void executeSql_reusesProbeFromTempCreation() {
    when(columnRepository.findByDatasetId(OUT_ID)).thenReturn(List.of(outCol("a", false)));
    stubExecuteSuccess();

    d.executeSql(
        new SqlStepRun(
            "SELECT a FROM s",
            List.of(),
            true,
            OUT_TABLE,
            OUT_ID,
            false,
            true,
            probeOf(col("a", "VARCHAR", 12))),
        NO_CANCEL);

    verify(dbExecutorClient, never()).probe(anyString());
  }

  /** 대문자 별칭(AS Total)이 출력 컬럼(total)을 노린 것이면 조용히 빼지 않고(NULL 적재) 안내하며 실패시킨다. */
  @Test
  void executeSql_uppercaseAliasTargetingOutputColumn_failsInsteadOfDroppingSilently() {
    when(dbExecutorClient.probe("SELECT 1 AS Total"))
        .thenReturn(probeOf(col("Total", "BIGINT", Types.BIGINT)));
    when(columnRepository.findByDatasetId(OUT_ID)).thenReturn(List.of(outCol("total", false)));
    SqlStepRun run =
        new SqlStepRun("SELECT 1 AS Total", List.of(), true, OUT_TABLE, OUT_ID, false, false, null);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageContaining("Total")
        .hasMessageContaining("컬럼 이름은 영문 소문자");
    verify(dbExecutorClient, never()).executeSql(anyString(), anyList(), nullable(Long.class));
  }

  @Test
  void executeSql_selectWithoutOutputTableFailsWithoutExecuting() {
    SqlStepRun run = new SqlStepRun("SELECT 1", List.of(), true, null, OUT_ID, false, false, null);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage("출력 데이터셋의 테이블을 찾을 수 없습니다.");
    verifyNoInteractions(dbExecutorClient);
  }

  /** 실행 실패 문구는 executor 가 이미 중립화한 error 에 접두만 붙인다 — Tibero 오류 번역(guide)을 거치지 않는다. */
  @Test
  void dbExecutorFailure_usesDescribeMysqlError_notTibero() {
    String busy = "같은 출력에 다른 실행이 쓰는 중입니다 — 잠시 뒤 다시 실행하세요";
    when(dbExecutorClient.executeSql(anyString(), anyList(), nullable(Long.class)))
        .thenReturn(
            new ExecutorClient.SqlExecuteResult(
                false,
                List.of(),
                List.of(),
                0,
                null,
                busy,
                null,
                new ExecutorClient.DbError(1213, "Deadlock found")));
    SqlStepRun run =
        new SqlStepRun("DELETE FROM t", List.of(), false, null, null, false, false, null);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(PipelineSqlErrorMessages.EXECUTION_PREFIX + ": " + busy);
  }

  /** MERGE 출력(PK k)에 대한 SQL 스텝을 준비하고, 실행기가 오류 1292(원문 {@code raw})로 실패하게 해 그 스텝을 돌려준다. */
  private SqlStepRun failMerge(String raw) {
    return failMerge(1292, raw);
  }

  /** {@link #failMerge(String)} 와 같되 실행기 오류 코드를 정한다. */
  private SqlStepRun failMerge(int code, String raw) {
    when(dbExecutorClient.probe("SELECT k, v FROM s"))
        .thenReturn(probeOf(col("k", "VARCHAR", 12), col("v", "VARCHAR", 12)));
    when(columnRepository.findByDatasetId(OUT_ID))
        .thenReturn(List.of(outCol("k", true), outCol("v", false)));
    when(dbExecutorClient.executeSql(anyString(), anyList(), nullable(Long.class)))
        .thenReturn(
            new ExecutorClient.SqlExecuteResult(
                false,
                List.of(),
                List.of(),
                0,
                null,
                raw,
                null,
                new ExecutorClient.DbError(code, raw, "22007")));
    SqlStepRun run =
        new SqlStepRun("SELECT k, v FROM s", List.of(), true, OUT_TABLE, OUT_ID, true, false, null);
    return run;
  }

  /**
   * MERGE 원본 키 중복 검사(오류 1292 + 표식)는 PG·Tibero 와 같은 「같은 키가 두 번 이상」 안내가 되고 원문(내부 문장·표식)을 싣지 않는다. 같은
   * 오류라도 표식이 없거나 MERGE 가 아니면 가로채지 않고 원문 그대로다.
   */
  @Test
  void merge_duplicateKeyError_isTranslatedToSameKeyGuide() {
    String raw = "Incorrect datetime value: '" + MysqlPipelineSql.MERGE_DUPLICATE_KEY_MARKER + "'";
    SqlStepRun run = failMerge(raw);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(
            PipelineSqlErrorMessages.EXECUTION_PREFIX
                + ": SQL 결과에 같은 키(k)가 두 번 이상 나옵니다. 키별로 한 행만 나오도록 SQL을 수정하세요.");
  }

  /** 표식 없는 1292(사용자 SQL 의 변환 오류)는 MERGE 라도 원문 그대로 보인다. */
  @Test
  void merge_other1292_isNotHijacked() {
    String raw = "Incorrect datetime value: 'abc'";
    SqlStepRun run = failMerge(raw);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(PipelineSqlErrorMessages.EXECUTION_PREFIX + ": " + raw);
  }

  /**
   * 정수 키 CAST 가 낸 열 이름 없는 변환 오류(1366 「for column ''」)는 의심되는 키 열·형을 알리는 안내가 되고 원문을 원인으로 붙인다(WD-1623
   * 리뷰 후속).
   */
  @Test
  void merge_keyCastError_isTranslatedToKeyTypeGuide() {
    when(mysqlDataRowStore.mergeKeyRules(OUT_TABLE, List.of("k")))
        .thenReturn(
            List.of(MysqlPipelineSql.MergeKeyRule.cast("k", MysqlPipelineSql.INTEGER_ROUND_CAST)));
    String raw = "Incorrect DECIMAL value: '0' for column '' at row -1";
    SqlStepRun run = failMerge(1366, raw);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(
            PipelineSqlErrorMessages.EXECUTION_PREFIX
                + ": SQL 결과의 키 값을 출력 열 형으로 바꾸다 실패했을 수 있습니다(형식이 틀렸거나 범위를 넘는 값) — 키: k(정수). "
                + "키 값이나 SQL 의 다른 CAST 를 확인하세요."
                + "\n원인: "
                + raw);
  }

  /** 키 열 이름을 싣는 1366(INSERT 자신의 오류)은 CAST 키라도 원문 그대로 보인다. */
  @Test
  void merge_insertConversionError_withColumnName_isNotHijacked() {
    when(mysqlDataRowStore.mergeKeyRules(OUT_TABLE, List.of("k")))
        .thenReturn(
            List.of(MysqlPipelineSql.MergeKeyRule.cast("k", MysqlPipelineSql.INTEGER_ROUND_CAST)));
    String raw = "Incorrect integer value: 'abc' for column 'k' at row 2";
    SqlStepRun run = failMerge(1366, raw);

    assertThatThrownBy(() -> d.executeSql(run, NO_CANCEL))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(PipelineSqlErrorMessages.EXECUTION_PREFIX + ": " + raw);
  }

  @Test
  void executeSql_cancelledByExecutorAfterLock_throwsCancelled() {
    when(dbExecutorClient.executeSql(anyString(), anyList(), nullable(Long.class)))
        .thenReturn(
            new ExecutorClient.SqlExecuteResult(false, null, null, 0, "", "취소", null, null, true));
    ExecutionCancelCheck cancel = ExecutionCancelCheck.of(77L, () -> false);
    SqlStepRun run =
        new SqlStepRun(
            "DELETE FROM t",
            List.of("DELETE FROM `GENIA_T5`.`orders`"),
            false,
            null,
            null,
            false,
            false,
            null);

    assertThatThrownBy(() -> d.executeSql(run, cancel))
        .isInstanceOf(PipelineExecutionCancelledException.class);
    verify(dbExecutorClient)
        .executeSql(eq("DELETE FROM t"), eq(List.of("DELETE FROM `GENIA_T5`.`orders`")), eq(77L));
  }

  @Test
  void executeSql_cancelCheckpointBeforeExecuting() {
    ExecutionCancelCheck cancel = mock(ExecutionCancelCheck.class);
    stubExecuteSuccess();

    d.executeSql(
        new SqlStepRun("DELETE FROM t", List.of(), false, null, null, false, false, null), cancel);

    InOrder order = inOrder(cancel, dbExecutorClient);
    order.verify(cancel).checkpoint(0, false);
    order
        .verify(dbExecutorClient)
        .executeSql(eq("DELETE FROM t"), eq(List.of()), nullable(Long.class));
  }

  // ── 도우미 ────────────────────────────────────────────────────────────────────────

  private void stubExecuteSuccess() {
    when(dbExecutorClient.executeSql(anyString(), anyList(), nullable(Long.class)))
        .thenReturn(
            new ExecutorClient.SqlExecuteResult(
                true, List.of(), List.of(), 1, "ok", null, null, null));
  }

  private static DbExecutorClient.ProbeColumn col(String name, String typeName, int jdbcType) {
    return new DbExecutorClient.ProbeColumn(name, jdbcType, typeName, null, null);
  }

  private static DbExecutorClient.ProbeResult probeOf(DbExecutorClient.ProbeColumn... columns) {
    return new DbExecutorClient.ProbeResult(true, Arrays.asList(columns), null, null);
  }

  private static DatasetColumnResponse outCol(String name, boolean pk) {
    return new DatasetColumnResponse(null, name, null, "TEXT", null, true, false, null, 0, pk);
  }
}
