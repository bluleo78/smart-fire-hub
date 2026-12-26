package com.smartfirehub.pipeline.service.step;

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
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;

/**
 * MySQL 테넌트의 스텝 실행 방언(WD-1516). {@link TiberoStepDialect} 를 본뜨되 Tibero 고유 처리(행 트리거·증분 커서·대문자
 * 접기·Tibero 오류 번역)는 없다. 열 탐침·SQL 실행은 모두 db-executor 로 하고 PG 협력
 * 객체(SqlColumnProbe·SqlScriptExecutor·PG 실행기)를 갖지 않는다 — MySQL 이 PG 로 조용히 폴백하지 않게 필드 수준에서 막는다.
 *
 * <p><b>이름은 접지 않는다.</b> MySQL 은 별칭을 쓴 그대로 돌려주므로 결과 컬럼과 출력 컬럼은 글자 그대로 맞춘다. 대문자가 섞인 별칭({@code AS
 * Total})은 출력 컬럼과 같은 이름으로 적재할 수 없어 소문자 규칙으로 안내한다. 예약어(id·_updated_at)·식 이름은 여기서 거르지 않는다 — 러너가 예약어
 * 별칭을 붙인 뒤 이름 규칙을 확인한다.
 *
 * <p><b>증분({@code {{last_run_at}}})은 지원하지 않는다</b>(스펙 §5.9) — 후보 시각을 잡는 첫 호출에서 명시적으로 거부한다.
 */
@Slf4j
public class MySqlStepDialect implements RemoteStoreStepDialect {

  /** 증분 실행(SQL 의 {@code {{last_run_at}}}·증분 커서)을 MySQL 저장소가 아직 지원하지 않을 때의 거부 문구. */
  public static final String INCREMENTAL_UNSUPPORTED =
      "MySQL 저장소에서는 증분 실행({{last_run_at}})을 아직 지원하지 않습니다";

  /** 결과 컬럼 이름 규칙 안내(러너 {@code rejectInvalidResultColumnNames} 의 마지막 문장과 같다). */
  private static final String NAME_RULE = "컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다.";

  private final PipelineDataSchema pipelineDataSchema;
  private final DbExecutorClient dbExecutorClient;
  private final ScriptTokenIssuer scriptTokenIssuer;
  private final TenantDataStoreRepository tenantDataStoreRepository;
  private final PythonScriptExecutor pythonExecutor;
  private final LocalPythonOutputLoader localPythonOutputLoader;
  private final DatasetColumnRepository columnRepository;

  /** MERGE 원본 키 중복 검사가 출력 PK 색인의 비교 규칙(해시 키·문자셋·콜레이션)을 카탈로그에서 읽을 때 쓴다(WD-1620). */
  private final MysqlDataRowStore mysqlDataRowStore;

  /**
   * 협력 객체는 {@link TiberoStepDialect} 와 같은 구성에서 증분 커서와 {@code DataTableService} 를 뺀 것이다 — MySQL 표는
   * {@code id}·{@code _updated_at} 기본값이 있어 행 트리거 보장이 필요 없다.
   */
  public MySqlStepDialect(
      PipelineDataSchema pipelineDataSchema,
      DbExecutorClient dbExecutorClient,
      ScriptTokenIssuer scriptTokenIssuer,
      TenantDataStoreRepository tenantDataStoreRepository,
      PythonScriptExecutor pythonExecutor,
      LocalPythonOutputLoader localPythonOutputLoader,
      DatasetColumnRepository columnRepository,
      MysqlDataRowStore mysqlDataRowStore) {
    this.pipelineDataSchema = pipelineDataSchema;
    this.dbExecutorClient = dbExecutorClient;
    this.scriptTokenIssuer = scriptTokenIssuer;
    this.tenantDataStoreRepository = tenantDataStoreRepository;
    this.pythonExecutor = pythonExecutor;
    this.localPythonOutputLoader = localPythonOutputLoader;
    this.columnRepository = columnRepository;
    this.mysqlDataRowStore = mysqlDataRowStore;
  }

  /**
   * MySQL 테넌트 SQL 스텝을 db-executor 로 실행한다. 호출 전에 검증·보안 게이트·출력 등급 처리가 끝나 있어야 한다. 컬럼 탐지·실행 모두
   * db-executor 로만 하고 PG 실행기로 폴백하지 않는다.
   *
   * <p>SELECT 적재는 탐침 → 출력 데이터셋 컬럼과 맞춤 → 적재 문장({@link MysqlPipelineSql}) → 실행 순서다. 사용자 DML 은 문장을 그대로
   * 보낸다. 두 경우 모두 REPLACE 비우기 선행문을 같은 요청(같은 InnoDB 트랜잭션)으로 보낸다.
   *
   * <p>실패는 db-executor 가 이미 중립 문구로 바꾼 {@code error} 에 접두만 붙인다({@link
   * PipelineSqlErrorMessages#describeMysqlError}).
   */
  @Override
  public String executeSql(SqlStepRun run, ExecutionCancelCheck cancel) {
    String sql = run.sql();
    if (!run.isSelect()) {
      // 사용자 DML — 문장을 그대로 보낸다(REPLACE 면 비우기 선행문이 같은 트랜잭션으로 함께 간다).
      return runOnDbExecutor(sql, run.preStatements(), cancel, null);
    }
    String outputTableName = run.outputTableName();
    if (outputTableName == null) {
      // 출력 테이블을 찾지 못했다(삭제 중 등) — 결과를 쓸 곳이 없으니 실행하지 않고 실패시킨다(Tibero 와 같다).
      throw new ScriptExecutionException("출력 데이터셋의 테이블을 찾을 수 없습니다.");
    }

    // TEMP 생성에서 이미 탐지했으면 재사용한다.
    DbExecutorClient.ProbeResult probe =
        run.probeReuse() != null ? run.probeReuse() : probeRemote(sql);
    List<DatasetColumnResponse> outputColumns =
        columnRepository.findByDatasetId(run.outputDatasetId());
    ColumnMatch match = matchColumns(probe.columns(), outputColumns, run.tempDatasetAutoCreated());

    String schema = pipelineDataSchema.current();
    if (!run.isMerge()) {
      return runOnDbExecutor(
          MysqlPipelineSql.insertSelect(
              schema, outputTableName, match.targets(), match.sources(), sql),
          run.preStatements(),
          cancel,
          null);
    }
    // PG 경로와 같이 출력 데이터셋의 기존 PK 를 병합 키로 쓴다 — 저장 이후 스키마가 바뀌었을 수 있어 실행 시점에 다시 확인한다.
    List<String> mergePkColumns = SqlOutputColumns.requireMergePk(outputColumns);
    // mergeSelect 는 대상 컬럼 이름 = SELECT 결과 열 이름을 전제한다 — 예약어 별칭 등으로 갈라지면 없는 열을 읽는 문장이 나가므로 보내기 전에 막는다.
    if (!match.targets().equals(match.sources())) {
      throw new ScriptExecutionException(
          "MERGE 출력은 SELECT 결과 컬럼 이름이 출력 데이터셋 컬럼 이름과 같아야 합니다. 예약된 이름(id 등)은 AS 로 바꿔 주세요: "
              + match.sources());
    }
    try {
      // 원본 키 중복 검사는 출력 PK 유일 색인이 키를 비교하는 방식과 같아야 한다(다르면 색인은 구분하는 'Seoul'·'seoul' 을 중복으로 오탐한다).
      // 그래서 문장을 만들기 전에 출력 테이블 카탈로그(해시 키 여부·문자셋·콜레이션)를 읽어 키별 규칙을 얻는다 — 문장의 스키마와 같은 테넌트 database 를
      // 읽는다.
      List<MysqlPipelineSql.MergeKeyRule> keyRules =
          mysqlDataRowStore.mergeKeyRules(outputTableName, mergePkColumns);
      return runOnDbExecutor(
          MysqlPipelineSql.mergeSelect(schema, outputTableName, match.targets(), keyRules, sql),
          run.preStatements(),
          cancel,
          keyRules);
    } catch (IllegalArgumentException e) {
      // 병합 키 컬럼이 SELECT 결과에 없다 — 사용자가 고칠 수 있는 입력 오류라 한국어 문구의 단계 실패로 알린다.
      throw new ScriptExecutionException(e.getMessage(), e);
    }
  }

  /** 결과 컬럼을 출력 데이터셋 컬럼과 맞춘 결과 — 같은 위치의 {@code targets}(메타데이터 이름)와 {@code sources}(탐지된 원래 이름). */
  private record ColumnMatch(List<String> targets, List<String> sources) {}

  /**
   * 결과 컬럼을 출력 데이터셋 컬럼과 맞춘다 — PG·Tibero 와 같은 규칙(데이터셋 컬럼을 하나도 빼지 않고 결과에 있는 것만 대상). 이름은 접지 않고 글자 그대로
   * 비교한다.
   *
   * @param probed 실행기가 탐지한 결과 컬럼(쓴 그대로의 이름)
   * @param renameReserved 러너 자동 생성 TEMP 면 TEMP 만들 때와 같은 예약어 별칭을 대상 이름에 적용한다(원본 열은 탐지된 이름 그대로 읽는다)
   */
  private ColumnMatch matchColumns(
      List<DbExecutorClient.ProbeColumn> probed,
      List<DatasetColumnResponse> outputColumns,
      boolean renameReserved) {
    List<String> probedNames = probed.stream().map(DbExecutorClient.ProbeColumn::name).toList();
    Set<String> outputColumnNames = SqlOutputColumns.outputColumnNames(outputColumns);
    // 소문자 이름만 대상이 되고, 원본 열도 같은 탐지 이름이라 한 목록을 둘 다에 쓴다.
    List<String> selectColumns = new ArrayList<>();
    for (String name : probedNames) {
      if (isLowerCase(name)) {
        selectColumns.add(name);
      } else if (name != null && outputColumnNames.contains(name.toLowerCase(Locale.ROOT))) {
        // 대문자가 섞인 별칭(AS Total)은 출력 컬럼(total)을 노린 이름이지만 MySQL 에서는 다른 이름이라 맞지 않는다. 조용히 빼면 그 컬럼이
        // 비어(NULL) 적재되므로 먼저
        // 안내하고 실패시킨다.
        throw new ScriptExecutionException(uppercaseColumnMessage(name));
      }
    }
    List<String> targetNames =
        renameReserved
            // TEMP 생성(MySQL 저장소)과 같은 예약어 목록 — 이 방언의 reservedColumnNames() 를 쓴다
            ? SqlOutputColumns.renameReservedColumnNames(selectColumns, reservedColumnNames())
            : selectColumns;
    // 실패 안내에는 사용자가 쓴 그대로의(탐지된) 이름을 보여 준다.
    List<String> matched =
        SqlOutputColumns.matchOutputColumns(targetNames, probedNames, outputColumnNames);
    List<String> matchedSources = new ArrayList<>();
    for (int i = 0; i < targetNames.size(); i++) {
      if (outputColumnNames.contains(targetNames.get(i))) {
        matchedSources.add(selectColumns.get(i));
      }
    }
    return new ColumnMatch(matched, matchedSources);
  }

  /**
   * db-executor 로 문장을 실행하고 실패 응답을 한국어 문구로 바꾼다.
   *
   * @param cancel 협조적 취소 확인(WD-153)
   * @param mergeKeys MERGE 실행이면 키 규칙(그 외는 null). 있으면 원본 키 중복 검사({@link
   *     MysqlPipelineSql#mergeSelect})가 낸 오류를 PG·Tibero 와 같은 「같은 키가 두 번 이상」 안내로, 키 CAST 의 값 변환 오류를
   *     키 열·형 안내로 바꾼다 — 문장이 롤백돼 출력은 그대로다
   */
  private String runOnDbExecutor(
      String query,
      List<String> preStatements,
      ExecutionCancelCheck cancel,
      List<MysqlPipelineSql.MergeKeyRule> mergeKeys) {
    // 취소 체크포인트(WD-153) — 실행 직전. 아직 출력에 아무것도 쓰지 않았다(REPLACE 비우기도 이 요청과 같은 트랜잭션이다).
    cancel.checkpoint(0, false);
    // 실행 id 를 넘겨 db-executor 가 선행문 실행 뒤 사용자 SQL 전에 취소를 되묻게 한다(WD-482).
    ExecutorClient.SqlExecuteResult result =
        dbExecutorClient.executeSql(query, preStatements, cancel.executionId());
    // 잠금 뒤 취소를 확인해 롤백했다 — 실패가 아니라 취소다. 취소 응답은 success=false 로 오므로 실패 번역보다 먼저 본다.
    if (result.cancelled()) {
      throw new PipelineExecutionCancelledException(0, false);
    }
    if (!result.success()) {
      if (mergeKeys != null && MysqlPipelineSql.isMergeDuplicateKey(result.dbError())) {
        throw new ScriptExecutionException(
            PipelineSqlErrorMessages.EXECUTION_PREFIX
                + ": "
                + PipelineSqlErrorMessages.mergeDuplicateKeyMessage(
                    mergeKeys.stream().map(MysqlPipelineSql.MergeKeyRule::column).toList()));
      }
      // 키 CAST 의 값 변환 오류는 열 이름이 없어(「for column ''」) 어느 키가 문제인지 알 수 없다 — 의심되는 키 열·형을 알리는 안내로
      // 바꾼다(사용자 SQL 의 다른 CAST 일 수도 있어 단정하지 않는다, WD-1623 리뷰 후속).
      List<MysqlPipelineSql.MergeKeyRule> castFailed =
          MysqlPipelineSql.keysWithCastError(mergeKeys, result.dbError());
      if (!castFailed.isEmpty()) {
        throw new ScriptExecutionException(
            PipelineSqlErrorMessages.EXECUTION_PREFIX
                + ": "
                + PipelineSqlErrorMessages.mergeKeyValueMessage(
                    castFailed.stream()
                        .map(
                            k ->
                                k.column()
                                    + "("
                                    + MysqlPipelineSql.keyTypeLabel(k.castType())
                                    + ")")
                        .toList(),
                    result.dbError().message()));
      }
      throw new ScriptExecutionException(
          PipelineSqlErrorMessages.describeMysqlError(
              PipelineSqlErrorMessages.EXECUTION_PREFIX, result.dbError(), result.error()));
    }
    return result.executionLog();
  }

  /** MySQL 증분은 아직 지원하지 않는다(스펙 §5.9) — 후보 시각을 잡으려는 첫 호출에서 명시적으로 거부한다. */
  @Override
  public OffsetDateTime captureIncrementalCandidate() {
    throw new ScriptExecutionException(INCREMENTAL_UNSUPPORTED);
  }

  /**
   * MySQL 판 비우기 문장 — db-executor 선행문 규칙이 받는 정확한 모양({@code DELETE FROM `스키마`.`표`})만 보낸다. {@code
   * TRUNCATE} 는 DDL 이라 암묵 커밋되어 같은 트랜잭션으로 롤백할 수 없어 쓰지 않는다.
   */
  @Override
  public String outputClearStatement(String outputTableName) {
    return MysqlPipelineSql.deleteAll(pipelineDataSchema.current(), outputTableName);
  }

  /**
   * MySQL 표는 {@code id AUTO_INCREMENT}·{@code _updated_at ON UPDATE} 기본값이 있어 사용자 DML 전에 보장할 트리거가
   * 없다.
   */
  @Override
  public void prepareSqlExecution(
      String sql, boolean isSelect, boolean incrementalStep, String outputTableName) {
    // 의도적으로 아무것도 하지 않는다.
  }

  /** Tibero 와 같다 — 실행기 원격 적재는 실제 출력에 쓸 수 없어, APPEND 도 스테이징에 모은 뒤 옮기기 한 번으로 반영한다. */
  @Override
  public boolean stagesAppend(boolean isReplace, String outputTable) {
    return !isReplace && outputTable != null;
  }

  /**
   * 원격 저장소 PYTHON 의 스크립트 토큰을 발급한다(WD-78). 세대({@code script_token_epoch})는 {@code tenant_id} 로만
   * 조회·증가해 MySQL 테넌트 행에도 적용된다. 세대가 없거나 발급하지 못하면(서명 키 미설정 등) 한국어 문구로 단계를 실패시킨다(fail-closed). 토큰은
   * 로그하지 않는다.
   */
  @Override
  public String issueScriptToken(long tenantId, int readSlot, Duration ttl) {
    long epoch =
        tenantDataStoreRepository
            .findScriptTokenEpoch(tenantId)
            .orElseThrow(
                () ->
                    new ScriptExecutionException(
                        "저장소 정보에서 스크립트 토큰 세대를 찾지 못해 Python 단계를 실행할 수 없습니다."));
    try {
      return scriptTokenIssuer.issue(tenantId, readSlot, epoch, ttl);
    } catch (IllegalStateException | IllegalArgumentException e) {
      // 발급기 문구는 설정 키 이름을 담는다 — 사용자 화면에는 일반 안내만 싣고 자세한 사유는 서버 WARN 로그로 남긴다(발급기 문구에는 키·토큰 값이 없다).
      log.warn("MySQL PYTHON 스크립트 토큰 발급 실패: tenantId={} — {}", tenantId, e.getMessage());
      throw new ScriptExecutionException(PythonScriptExecutor.TIBERO_SETUP_MISSING, e);
    }
  }

  /** 자식은 PG 슬롯 롤이 아니라 조회 도우미 환경(db-executor 주소·스크립트 토큰)으로 띄운다 — MySQL 접속 정보는 넘기지 않는다. */
  @Override
  public PythonScriptExecutor.RunResult runLocalPython(
      String script, int readSlot, String scriptToken) {
    return pythonExecutor.runRemoteStore(script, scriptToken);
  }

  /**
   * 대상은 언제나 스테이징({@code stg_<24hex>})이다 — PG 트랜잭션 없이 스테이징 창구로 넣는다. Tibero 용으로 만든 값 변환(비유한 실수→NULL,
   * 중첩→JSON 문자열. 오프셋 시각은 그 전 타입 변환에서 KST 벽시계가 된다)이 MySQL 의 DATETIME(벽시계)·JDBC 바인딩 요건과도 같아 그대로 쓴다.
   */
  @Override
  public long loadLocalPythonOutput(
      String targetTable, String stdout, Map<String, String> columnTypes) {
    return localPythonOutputLoader.loadStaging(targetTable, stdout, columnTypes);
  }

  /** MySQL 은 출력 잠금(PG 출력 잠금)을 잡지 않는다 — 원자성은 스테이징 + 옮기기(한 InnoDB 트랜잭션)가 맡고 잡을 PG 연결도 없다. */
  @Override
  public boolean takesOutputLock(boolean isReplace) {
    return false;
  }

  /** MySQL 저장소와 같은 예약어 — 단일 출처 {@link ReservedColumnNames#MYSQL}. */
  @Override
  public List<String> reservedColumnNames() {
    return ReservedColumnNames.MYSQL;
  }

  /**
   * 결과 컬럼을 db-executor 로 탐지한다. 실패하면 PG 와 같은 접두({@link PipelineSqlErrorMessages#PROBE_PREFIX})의 문구로
   * 단계를 실패시킨다.
   */
  @Override
  public DbExecutorClient.ProbeResult probeRemote(String sql) {
    DbExecutorClient.ProbeResult probe = dbExecutorClient.probe(sql);
    if (!probe.success()) {
      throw new ScriptExecutionException(
          PipelineSqlErrorMessages.describeMysqlError(
              PipelineSqlErrorMessages.PROBE_PREFIX, probe.dbError(), probe.error()));
    }
    return probe;
  }

  /**
   * MySQL probe 결과를 임시 데이터셋 컬럼(메타데이터 이름·앱 타입)으로 바꾼다 — 이름은 쓴 그대로, 타입은 {@link MysqlProbeTypes}. 대문자가
   * 섞인 이름은 출력 컬럼과 글자 그대로 맞출 수 없으므로 TEMP 를 만들기 전에 안내하고 실패시킨다.
   */
  @Override
  public List<ColumnInfo> remoteResultColumns(DbExecutorClient.ProbeResult probe) {
    List<ColumnInfo> columns = new ArrayList<>();
    for (DbExecutorClient.ProbeColumn c : probe.columns()) {
      if (!isLowerCase(c.name())) {
        throw new ScriptExecutionException(uppercaseColumnMessage(c.name()));
      }
      columns.add(new ColumnInfo(c.name(), MysqlProbeTypes.appType(c.typeName(), c.jdbcType())));
    }
    return columns;
  }

  /** 이름에 대문자가 없는가 — MySQL 은 이름을 접지 않으므로 소문자 규칙은 쓴 그대로를 본다. null 은 아니다. */
  private static boolean isLowerCase(String name) {
    return name != null && name.equals(name.toLowerCase(Locale.ROOT));
  }

  /** 대문자가 섞인 결과 컬럼 이름의 안내 — SQL 에서 고칠 방법을 담는다. */
  private static String uppercaseColumnMessage(String name) {
    return "SQL 결과 컬럼 이름 '"
        + name
        + "' 은 쓸 수 없습니다. MySQL 은 별칭의 대소문자를 그대로 쓰므로 AS 로 소문자 이름을 붙여 주세요(예: SELECT 1 AS total). "
        + NAME_RULE;
  }
}
