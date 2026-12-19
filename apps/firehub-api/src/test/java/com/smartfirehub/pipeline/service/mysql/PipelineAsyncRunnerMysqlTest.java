package com.smartfirehub.pipeline.service.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.mysql.MysqlPipelineSql;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.service.ColumnInfo;
import com.smartfirehub.pipeline.service.OutputSelfReference;
import com.smartfirehub.pipeline.service.TempDatasetService;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트 SQL 스텝의 실행 흐름(WD-1516 Task 9, 스펙 §7 시나리오 1~5·9~10).
 *
 * <p>실제 러너가 MySQL 스텝 방언으로 문장을 만들어 {@link FakeDbExecutorServer} 에 HTTP 로 보내고, 가짜 서버가 그 문장을 <b>실제
 * MySQL(OWNER 연결 한 트랜잭션)</b>에서 돌린다. 시험은 (1) 러너가 보낸 문장과 (2) 실제 MySQL 에 남은 행을 함께 본다. 선행 문장 형식 거부 같은
 * db-executor 규칙은 재현하지 않는다(F-19) — 그 규칙은 db-executor 자체 시험의 몫이다.
 */
class PipelineAsyncRunnerMysqlTest extends MysqlPipelineFlowTestBase {

  @Autowired private TempDatasetService tempDatasetService;

  private static final String PIPELINE_OUTPUT_PREFIX = "ptmp_";

  /** 원천 표 — {@code name VARCHAR(20)}, {@code amount BIGINT} 두 컬럼에 (a,1)·(b,2). */
  private String source() {
    String table = uniqueTable("src");
    createDataset(table, "SOURCE", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO " + env.qualified(table) + " (`name`, `amount`) VALUES ('a', 1), ('b', 2)");
    return table;
  }

  private String selectOf(String table) {
    return "SELECT `name`, `amount` FROM " + env.qualified(table);
  }

  /** 이 파이프라인의 스텝이 만든 러너 TEMP 표 이름(스텝 하나당 최대 하나). */
  private List<String> tempTablesOf(Long pipelineId) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.fetch(
                    "SELECT d.table_name FROM dataset d JOIN pipeline_step s"
                        + " ON d.source_pipeline_step_id = s.id WHERE s.pipeline_id = ?"
                        + " ORDER BY s.step_order",
                    pipelineId)
                .getValues(0, String.class));
  }

  // ── 1. 출력 없는 SELECT → TEMP 자동 생성 ──────────────────────────────────────────────

  @Test
  void select_noOutput_createsTemp_ptmpName_probeColumns_rows() {
    String src = source();
    Long pipelineId = createPipeline("temp", sqlStep("s1", selectOf(src), null, "REPLACE"));

    Observed result = run(pipelineId);

    assertThat(result.status()).as(result.error()).isEqualTo("COMPLETED");
    List<String> temps = tempTablesOf(pipelineId);
    assertThat(temps).hasSize(1);
    String temp = temps.get(0);
    assertThat(temp).startsWith(PIPELINE_OUTPUT_PREFIX);
    // 탐침이 돌려준 컬럼 이름·타입으로 실제 MySQL 표가 만들어졌다.
    assertThat(env.columnTypes(temp)).containsKeys("name", "amount");
    assertThat(env.columnType(temp, "amount")).startsWith("bigint");
    assertThat(rows(temp, "`name`", "`amount`")).containsExactly("a:1", "b:2");
    // 러너가 db-executor 로 탐침(HTTP)을 보냈고, 적재 본문은 방언이 만든 INSERT … SELECT 다.
    assertThat(FakeDbExecutorServer.INSTANCE.requests("/execute/probe")).isNotEmpty();
    assertThat(FakeDbExecutorServer.INSTANCE.requests("/execute/sql").get(0).query())
        .startsWith("INSERT INTO `" + env.schema + "`.`" + temp + "`");
  }

  // ── 2. REPLACE: 선행 DELETE + INSERT … SELECT, 본문 실패 시 기존 행 유지 ──────────────

  @Test
  void select_replace_deletePlusInsertSelect_bodyFailureKeepsRows() {
    String src = source();
    String out = uniqueTable("out");
    Long outId =
        createDataset(out, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba("INSERT INTO " + env.qualified(out) + " (`name`, `amount`) VALUES ('old', 99)");
    String tableId = env.tableId(out);
    Long pipelineId = createPipeline("replace", sqlStep("s1", selectOf(src), outId, "REPLACE"));

    Observed ok = run(pipelineId);

    assertThat(ok.status()).as(ok.error()).isEqualTo("COMPLETED");
    assertThat(rows(out, "`name`", "`amount`")).containsExactly("a:1", "b:2");
    // 비우고 다시 채웠을 뿐 표를 새로 만들지 않는다(표 단위 GRANT 가 그대로 남는 근거).
    assertThat(env.tableId(out)).isEqualTo(tableId);
    FakeDbExecutorServer.Recorded sent =
        FakeDbExecutorServer.INSTANCE.requests("/execute/sql").get(0);
    assertThat(sent.preStatements()).containsExactly(MysqlPipelineSql.deleteAll(env.schema, out));
    assertThat(sent.query()).startsWith("INSERT INTO `" + env.schema + "`.`" + out + "`");

    // 본문 실패 — 탐침이 볼 수 없는 실행 시점 오류(출력 컬럼보다 긴 값)라 선행 DELETE 까지 성공한 뒤 INSERT 가 실패한다.
    String longSrc = uniqueTable("long");
    createDataset(longSrc, "SOURCE", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO " + env.qualified(longSrc) + " (`name`, `amount`) VALUES ('toolongvalue', 1)");
    String shortOut = uniqueTable("short");
    Long shortId =
        createDataset(shortOut, "DERIVED", col("name", "VARCHAR", 5), col("amount", "INTEGER"));
    env.dba("INSERT INTO " + env.qualified(shortOut) + " (`name`, `amount`) VALUES ('kp', 7)");
    Long failing =
        createPipeline("replace-fail", sqlStep("s1", selectOf(longSrc), shortId, "REPLACE"));

    Observed failed = run(failing);

    assertThat(failed.status()).isEqualTo("FAILED");
    assertThat(failed.error()).contains("column 'name'");
    // 선행 DELETE 와 본문이 한 트랜잭션이라 본문 실패가 DELETE 도 되돌렸다.
    assertThat(rows(shortOut, "`name`", "`amount`")).containsExactly("kp:7");
  }

  // ── 3. APPEND·MERGE ────────────────────────────────────────────────────────────

  @Test
  void select_append_and_merge_onDuplicateKey_updatesUpdatedAt() {
    String src = source();
    String appendOut = uniqueTable("app");
    Long appendId =
        createDataset(appendOut, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba("INSERT INTO " + env.qualified(appendOut) + " (`name`, `amount`) VALUES ('old', 9)");
    Long appendPipeline =
        createPipeline("append", sqlStep("s1", selectOf(src), appendId, "APPEND"));

    Observed appended = run(appendPipeline);

    assertThat(appended.status()).as(appended.error()).isEqualTo("COMPLETED");
    assertThat(rows(appendOut, "`name`", "`amount`")).containsExactly("old:9", "a:1", "b:2");
    // APPEND 는 비우지 않는다 — 선행 문장이 없다.
    assertThat(FakeDbExecutorServer.INSTANCE.requests("/execute/sql").get(0).preStatements())
        .isEmpty();

    String mergeOut = uniqueTable("mrg");
    Long mergeId =
        createDataset(mergeOut, "DERIVED", pk("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO "
            + env.qualified(mergeOut)
            + " (`name`, `amount`, `_updated_at`) VALUES ('a', 100, '2000-01-01 00:00:00')");
    Long mergePipeline = createPipeline("merge", sqlStep("s1", selectOf(src), mergeId, "MERGE"));
    FakeDbExecutorServer.INSTANCE.clear();

    Observed merged = run(mergePipeline);

    assertThat(merged.status()).as(merged.error()).isEqualTo("COMPLETED");
    assertThat(rows(mergeOut, "`name`", "`amount`")).containsExactly("a:1", "b:2");
    assertThat(FakeDbExecutorServer.INSTANCE.requests("/execute/sql").get(0).query())
        .contains("ON DUPLICATE KEY UPDATE");
    // 충돌한 행(a)의 _updated_at 이 갱신 절로 옮겨졌다 — 옛 시각(2000-01-01)이 남아 있지 않다.
    assertThat(
            env.dbaQuery(
                "SELECT `_updated_at` > '2001-01-01' FROM "
                    + env.qualified(mergeOut)
                    + " WHERE `name` = 'a'"))
        .containsExactly("1");
  }

  /**
   * MERGE 원본에 같은 키가 둘 이상이면(기존 키든 새 키든) 조용히 한 행으로 합쳐지지 않고 「같은 키가 두 번 이상」 안내로 실패하며 출력은 그대로다. 중복이 없으면
   * 같은 값으로 갱신해도 정상으로 끝난다(오탐 없음).
   */
  @Test
  void merge_duplicateKeysInSource_failsAndLeavesOutputUnchanged() {
    // 기존 키 'a' 가 원본에 두 번 + 새 키 'c' 도 두 번.
    String dupSrc = uniqueTable("dsrc");
    createDataset(dupSrc, "SOURCE", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO "
            + env.qualified(dupSrc)
            + " (`name`, `amount`) VALUES ('a', 1), ('a', 2), ('c', 3), ('c', 4)");
    String out = uniqueTable("mdup");
    Long outId = createDataset(out, "DERIVED", pk("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO "
            + env.qualified(out)
            + " (`name`, `amount`, `_updated_at`) VALUES ('a', 100, '2000-01-01 00:00:00'),"
            + " ('b', 200, '2000-01-01 00:00:00')");
    Long failing = createPipeline("merge-dup", sqlStep("s1", selectOf(dupSrc), outId, "MERGE"));

    Observed failed = run(failing);

    assertThat(failed.status()).isEqualTo("FAILED");
    assertThat(failed.error()).contains("같은 키(name)가 두 번 이상 나옵니다");
    assertThat(failed.error()).doesNotContain("FIREHUB_MERGE_DUPLICATE_KEY");
    // 문장째 롤백 — 기존 행의 값도 _updated_at 도 그대로이고 새 키는 들어가지 않았다.
    assertThat(rows(out, "`name`", "`amount`")).containsExactly("a:100", "b:200");
    assertThat(
            env.dbaQuery(
                "SELECT COUNT(*) FROM "
                    + env.qualified(out)
                    + " WHERE `_updated_at` = '2000-01-01 00:00:00'"))
        .containsExactly("2");

    // 대조군: 중복 없는 원본이 기존 값과 똑같은 값으로 갱신(행 변화 없음)해도 성공한다.
    String okSrc = uniqueTable("osrc");
    createDataset(okSrc, "SOURCE", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO "
            + env.qualified(okSrc)
            + " (`name`, `amount`) VALUES ('a', 100), ('b', 200), ('c', 3)");
    Long ok = createPipeline("merge-ok", sqlStep("s1", selectOf(okSrc), outId, "MERGE"));

    Observed done = run(ok);

    assertThat(done.status()).as(done.error()).isEqualTo("COMPLETED");
    assertThat(rows(out, "`name`", "`amount`")).containsExactly("a:100", "b:200", "c:3");
  }

  /**
   * 출력 PK 가 VARCHAR 이면 출력 색인은 대소문자를 구분(utf8mb4_0900_bin)하므로 원본에 'Seoul' 과 'seoul' 이 함께 있어도 서로 다른
   * 키다. 원본 키 중복 검사가 출력 색인과 같은 규칙으로 비교해야 이 둘을 중복으로 오탐하지 않고 두 행이 적재된다(WD-1620). 흐름 전체의 회귀 방지 시험이다 — 이
   * 경로의 원본 열은 표에서 읽어 출력과 같은 콜레이션이라 옛 식에서도 통과한다. 고침 자체는 리터럴 원본을 쓰는 {@code
   * MysqlDataTableStoreStagingTest} 의 대소문자 시험과 {@code MySqlStepDialectTest} 의 규칙 연결 시험이 지킨다.
   */
  @Test
  void merge_varcharKeysDifferingOnlyInCase_areDistinctKeys() {
    String src = uniqueTable("csrc");
    createDataset(src, "SOURCE", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba(
        "INSERT INTO "
            + env.qualified(src)
            + " (`name`, `amount`) VALUES ('Seoul', 1), ('seoul', 2)");
    String out = uniqueTable("mcase");
    Long outId = createDataset(out, "DERIVED", pk("name", "VARCHAR", 20), col("amount", "INTEGER"));
    Long pipelineId = createPipeline("merge-case", sqlStep("s1", selectOf(src), outId, "MERGE"));

    Observed done = run(pipelineId);

    assertThat(done.status()).as(done.error()).isEqualTo("COMPLETED");
    assertThat(rows(out, "`name`", "`amount`")).containsExactlyInAnyOrder("Seoul:1", "seoul:2");
  }

  // ── 4. 사용자 DML + {{#N}} ──────────────────────────────────────────────────────────

  @Test
  void userDml_stepRefResolvesToBacktickQualified() {
    String src = source();
    String out = uniqueTable("dml");
    Long outId =
        createDataset(out, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    Long pipelineId =
        createPipeline(
            "dml",
            sqlStep("s1", selectOf(src), null, "REPLACE"),
            // 사용자가 직접 쓴 INSERT … SELECT — {{#1}} 은 1번 스텝의 TEMP 표다.
            sqlStep(
                "s2",
                "INSERT INTO "
                    + env.qualified(out)
                    + " (`name`, `amount`)"
                    + " SELECT `name`, `amount` FROM {{#1}}",
                outId,
                "APPEND",
                "s1"),
            sqlStep(
                "s3",
                "UPDATE " + env.qualified(out) + " SET `amount` = `amount` + 10 WHERE `name` = 'a'",
                outId,
                "APPEND",
                "s2"),
            sqlStep(
                "s4",
                "DELETE FROM " + env.qualified(out) + " WHERE `name` = 'b'",
                outId,
                "APPEND",
                "s3"));

    Observed result = run(pipelineId);

    assertThat(result.status()).as(result.error()).isEqualTo("COMPLETED");
    String temp = tempTablesOf(pipelineId).get(0);
    assertThat(
            FakeDbExecutorServer.INSTANCE.requests("/execute/sql").stream()
                .map(FakeDbExecutorServer.Recorded::query))
        .anySatisfy(
            q ->
                assertThat(q)
                    .contains("FROM `" + env.schema + "`.`" + temp + "`")
                    .doesNotContain("{{#"));
    // INSERT → UPDATE → DELETE 가 차례로 적용돼 a 만 남고 값이 10 늘었다.
    assertThat(rows(out, "`name`", "`amount`")).containsExactly("a:11");
  }

  // ── 5. REPLACE 가 자기 출력을 읽으면 저장·실행 모두 거부 ───────────────────────────────

  @Test
  void replaceReadingOwnOutput_rejectedOnSaveAndRun() {
    String out = uniqueTable("self");
    Long outId =
        createDataset(out, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba("INSERT INTO " + env.qualified(out) + " (`name`, `amount`) VALUES ('keep', 5)");
    PipelineStepRequest selfRead = sqlStep("s1", selectOf(out), outId, "REPLACE");

    // 저장 — 거부된다.
    assertThatThrownBy(() -> createPipeline("self", selfRead))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining(OutputSelfReference.REMOTE_STORE_MESSAGE);

    // 실행 — 저장 검증을 우회한 레거시 행(APPEND 로 저장한 뒤 REPLACE 로 바꾼 행)도 러너가 거부하고 출력을 건드리지 않는다.
    Long pipelineId = createPipeline("self-legacy", sqlStep("s1", selectOf(out), outId, "APPEND"));
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.execute(
                "UPDATE pipeline_step SET load_strategy = 'REPLACE' WHERE pipeline_id = ?",
                pipelineId));
    FakeDbExecutorServer.INSTANCE.clear();

    Observed result = run(pipelineId);

    assertThat(result.status()).isEqualTo("FAILED");
    // 실행 기록의 오류가 저장 때와 같은 거부 문구다(다른 사유의 실패가 아니다). 저장소 이름이 없는 중립 문구다.
    assertThat(result.error()).contains(OutputSelfReference.REMOTE_STORE_MESSAGE);
    assertThat(result.error()).doesNotContain("Tibero").doesNotContain("MySQL");
    assertThat(FakeDbExecutorServer.INSTANCE.requests("/execute/sql")).isEmpty();
    assertThat(rows(out, "`name`", "`amount`")).containsExactly("keep:5");
  }

  // ── 9. 증분 거부 · TEMP 재생성 422 · 잠금 대기 1205 ───────────────────────────────────

  @Test
  void incremental_rejected_tempRebuild422_lockWait1205Message() throws Exception {
    String src = source();

    // 증분({{last_run_at}}) 스텝은 저장에서 거부된다.
    String incOut = uniqueTable("inc");
    Long incId =
        createDataset(incOut, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    assertThatThrownBy(
            () ->
                createPipeline(
                    "inc",
                    sqlStep(
                        "s1",
                        selectOf(src) + " WHERE `_updated_at` > {{last_run_at}}",
                        incId,
                        "APPEND")))
        .hasMessageContaining("증분");

    // TEMP 재생성 — 열 구성이 바뀐 자동 생성 TEMP 는 다시 만들지 못하고(422) 옛 TEMP 와 행이 그대로다.
    Long tempPipeline =
        createPipeline(
            "rebuild", sqlStep("s1", "SELECT `name` FROM " + env.qualified(src), null, "REPLACE"));
    assertThat(run(tempPipeline).status()).isEqualTo("COMPLETED");
    String temp = tempTablesOf(tempPipeline).get(0);
    Long tempDatasetId =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            env.tenantId,
            () ->
                dsl.fetchOne("SELECT id FROM dataset WHERE table_name = ?", temp)
                    .get(0, Long.class));
    assertThatThrownBy(
            () ->
                tempDatasetService.rebuildTempDataset(
                    tempDatasetId, List.of(new ColumnInfo("x", "TEXT"))))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
    // 러너를 거치는 경로 — SELECT 열이 바뀐 두 번째 실행은 행동 안내와 함께 단계 실패다.
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.execute(
                "UPDATE pipeline_step SET script_content = ? WHERE pipeline_id = ?",
                selectOf(src),
                tempPipeline));
    Observed rebuilt = run(tempPipeline);
    assertThat(rebuilt.status()).isEqualTo("FAILED");
    assertThat(rebuilt.error()).contains("다시 만들 수 없습니다");
    assertThat(rows(temp, "`name`")).containsExactly("a", "b");
    assertThat(env.columnTypes(temp)).doesNotContainKey("amount");

    // 잠금 대기 — 다른 세션이 출력 행을 잡고 있으면 REPLACE 의 선행 DELETE 가 기다리다 진짜 1205 로 실패하고 롤백된다.
    String out = uniqueTable("lock");
    Long outId =
        createDataset(out, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    env.dba("INSERT INTO " + env.qualified(out) + " (`name`, `amount`) VALUES ('held', 1)");
    Long lockPipeline = createPipeline("lock", sqlStep("s1", selectOf(src), outId, "REPLACE"));
    Observed blocked;
    try (Connection holder = MysqlTestContainer.openDba();
        Statement st = holder.createStatement()) {
      holder.setAutoCommit(false);
      st.execute("SELECT * FROM " + env.qualified(out) + " FOR UPDATE");
      blocked = run(lockPipeline);
      holder.rollback();
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
    assertThat(blocked.status()).isEqualTo("FAILED");
    // 진짜 잠금 대기 초과(1205)가 db-executor 의 중립 안내로 바뀌어 단계 오류에 실린다 — 드라이버 원문은 없다.
    assertThat(blocked.error()).contains(MysqlPipelineSql.OUTPUT_BUSY);
    assertThat(blocked.error()).doesNotContain("Lock wait timeout");
    assertThat(rows(out, "`name`", "`amount`")).containsExactly("held:1");
  }

  // ── 10. PG 싱크 무접촉 ────────────────────────────────────────────────────────────────

  @Test
  void neverTouchesPg() {
    String src = source();
    String out = uniqueTable("pg");
    Long outId =
        createDataset(out, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    Long pipelineId =
        createPipeline(
            "pg",
            sqlStep("s1", selectOf(src), null, "REPLACE"),
            sqlStep("s2", selectOf(src), outId, "REPLACE"));
    // 실행기 켠 경로도 PG 실행기로 폴백하지 않는다.
    setExecutorEnabled(true);

    Observed result = run(pipelineId);

    assertThat(result.status()).as(result.error()).isEqualTo("COMPLETED");
    assertThat(FakeDbExecutorServer.INSTANCE.requests("/execute/sql")).hasSize(2);
    assertThat(fakeExecutor.pgCalls()).isZero();
    verifyNoInteractions(sqlScriptExecutorSpy, sqlColumnProbeSpy, pgPythonReadGrantSyncSpy);
  }
}
