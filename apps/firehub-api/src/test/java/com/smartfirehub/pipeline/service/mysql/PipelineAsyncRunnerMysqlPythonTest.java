package com.smartfirehub.pipeline.service.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.io.IOException;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * MySQL 테넌트 PYTHON 스텝의 실행 흐름(WD-1516 Task 9, 스펙 §7 시나리오 6·7).
 *
 * <p>실행기 켬: 가짜 executor 가 받은 요청(스테이징 이름·스크립트 토큰·읽기 슬롯)을 확인하고, api 가 스테이징 → 출력 옮기기를 실제 MySQL 에서 하는
 * 것을 본다. 이때 슬롯 권한은 <b>실제 {@code MysqlPythonReadGrantSync}</b> 가 러너 경로({@code
 * pythonReadGrants.prepareForRun})에서 만든 것이고, 그 슬롯 계정으로 직접 접속해 등급 허용 표는 읽히고 등급 밖 표는 1142 로 거부됨을
 * 실측한다. 실행기 끔: 실제 python3 자식 프로세스를 띄워 환경에 MySQL 접속 정보가 없음을 자식 안에서 확인한다.
 */
class PipelineAsyncRunnerMysqlPythonTest extends MysqlPipelineFlowTestBase {

  /** MySQL 의 「표 SELECT 명령 거부」 오류 번호. */
  private static final int SELECT_DENIED = 1142;

  private static final String SCRIPT = "import json\nprint(json.dumps([]))\n";

  private PipelineStepRequest pythonStep(
      String script, Long outputId, Long inputId, String strategy) {
    return new PipelineStepRequest(
        "py",
        null,
        "PYTHON",
        script,
        outputId,
        List.of(inputId),
        List.of(),
        strategy,
        null,
        null,
        null,
        null);
  }

  private Long output(String table, String... existing) {
    Long id =
        createDataset(table, "DERIVED", col("name", "VARCHAR", 200), col("amount", "INTEGER"));
    for (String row : existing) {
      env.dba("INSERT INTO " + env.qualified(table) + " (`name`, `amount`) VALUES (" + row + ")");
    }
    return id;
  }

  /** python3 를 실행할 수 있는가 — 없으면 {@code start()} 가 IOException 을 던지므로 그것도 「없음」으로 본다. */
  private static boolean python3Available() {
    try {
      return new ProcessBuilder("python3", "--version").start().waitFor() == 0;
    } catch (IOException e) {
      return false;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  /** 이 테넌트 database 에 남은 스테이징({@code stg_…}) 표 — 실행 뒤에는 없어야 한다. */
  private List<String> leftoverStaging() {
    return env.dbaQuery(
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND"
            + " TABLE_NAME LIKE 'stg\\_%'",
        env.schema);
  }

  /** 슬롯 계정으로 직접 접속해 그 표를 읽는다. 읽히면 null, 거부되면 MySQL 오류 번호. */
  private Integer readAs(int slot, String table) {
    String user = DataStoreAccountRole.forSlot(slot).usernameFor(env.tenantId);
    String password =
        encryption.decrypt(
            storeRepository.findAccounts(env.tenantId).stream()
                .filter(a -> a.username().equals(user))
                .map(StoredAccount::encryptedPassword)
                .findFirst()
                .orElseThrow());
    String url =
        "jdbc:mysql://"
            + MysqlTestContainer.INSTANCE.getHost()
            + ":"
            + MysqlTestContainer.INSTANCE.getMappedPort(3306)
            + "/"
            + env.schema;
    try (Connection c = DriverManager.getConnection(url, user, password);
        Statement st = c.createStatement()) {
      st.executeQuery("SELECT COUNT(*) FROM " + env.qualified(table)).close();
      return null;
    } catch (SQLException e) {
      return e.getErrorCode();
    }
  }

  // ── 6. 실행기 켬: REPLACE·APPEND 가 스테이징을 거쳐 같은 표로 옮겨진다 ──────────────────

  @Test
  void python_executorOn_replaceAndAppend_viaStg_seqOrder_sameTable() {
    setExecutorEnabled(true);
    // 입력은 기본 등급(내부), 다른 표는 민감 — 슬롯은 입력 등급까지만 읽어야 한다.
    String allowed = uniqueTable("allowed");
    Long allowedId = createDataset(allowed, "SOURCE", col("name", "VARCHAR", 20));
    String sensitive = uniqueTable("secret");
    Long sensitiveId = createDataset(sensitive, "SOURCE", col("name", "VARCHAR", 20));
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.execute(
                "UPDATE dataset SET security_level_id = (SELECT id FROM security_level"
                    + " WHERE tenant_id = ? AND name = '민감') WHERE id = ?",
                env.tenantId,
                sensitiveId));
    // 적재 순서가 알파벳 순서와 다른 행 — 옮긴 뒤 출력의 id 순서가 _seq(적재 순서)와 같아야 한다.
    fakeExecutor.willLoad(
        List.of(
            Map.<String, Object>of("name", "zz", "amount", 3),
            Map.<String, Object>of("name", "mm", "amount", 2),
            Map.<String, Object>of("name", "aa", "amount", 1)));

    String replaceOut = uniqueTable("py_rep");
    Long replaceId = output(replaceOut, "'old', 9");
    String tableId = env.tableId(replaceOut);
    Observed replaced =
        run(createPipeline("py-rep", pythonStep(SCRIPT, replaceId, allowedId, "REPLACE")));

    assertThat(replaced.status()).as(replaced.error()).isEqualTo("COMPLETED");
    assertThat(rows(replaceOut, "`name`", "`amount`")).containsExactly("zz:3", "mm:2", "aa:1");
    assertThat(env.tableId(replaceOut)).isEqualTo(tableId);
    FakeExecutorClient.Call call = fakeExecutor.calls().get(0);
    assertThat(call.endpoint()).isEqualTo("python");
    assertThat(call.request().get("output_table").toString()).matches("stg_[0-9a-f]{24}");
    assertThat(call.request().get("script_token").toString()).startsWith("v1.");

    // 러너 경로의 prepareForRun 이 실제 GRANT 를 만들었다 — 이번 실행의 슬롯 계정으로 직접 접속해 확인한다.
    int slot = call.readSlot();
    assertThat(readAs(slot, allowed)).as("등급 허용 표").isNull();
    assertThat(readAs(slot, sensitive)).as("등급 밖 표").isEqualTo(SELECT_DENIED);

    // APPEND 도 스테이징을 거쳐 옮겨지고 기존 행 뒤에 순서대로 붙는다.
    fakeExecutor.reset();
    fakeExecutor.willLoad(
        List.of(
            Map.<String, Object>of("name", "n2", "amount", 20),
            Map.<String, Object>of("name", "n1", "amount", 10)));
    String appendOut = uniqueTable("py_app");
    Long appendId = output(appendOut, "'old', 9");
    Observed appended =
        run(createPipeline("py-app", pythonStep(SCRIPT, appendId, allowedId, "APPEND")));

    assertThat(appended.status()).as(appended.error()).isEqualTo("COMPLETED");
    assertThat(rows(appendOut, "`name`", "`amount`")).containsExactly("old:9", "n2:20", "n1:10");
    assertThat(fakeExecutor.calls().get(0).request().get("output_table").toString())
        .matches("stg_[0-9a-f]{24}");
    assertThat(fakeExecutor.violations()).isEmpty();
    assertThat(fakeExecutor.pgCalls()).isZero();
    // 실행기가 채운 스테이징은 옮긴 뒤 정리됐고, PG 협력 객체는 한 번도 불리지 않았다.
    assertThat(leftoverStaging()).isEmpty();
    verifyNoInteractions(sqlScriptExecutorSpy, sqlColumnProbeSpy, pgPythonReadGrantSyncSpy);
  }

  // ── 7. 실행기 끔: 로컬 자식 프로세스 환경에 MySQL 접속 정보가 없다 ─────────────────────

  @Test
  void python_executorOff_localRun_envHasNoMysqlCredentials() throws Exception {
    assumeTrue(python3Available(), "python3 가 없어 건너뜀");
    String host = MysqlTestContainer.INSTANCE.getHost();
    int port = MysqlTestContainer.INSTANCE.getMappedPort(3306);
    // 자식이 직접 자기 환경을 점검해 결과를 출력 행으로 낸다 — MySQL 주소·계정 이름이 어떤 키·값에도 없어야 한다.
    String script =
        "import json, os\n"
            + "needles = ['"
            + host
            + ":"
            + port
            + "', 'GENIA_T"
            + env.tenantId
            + "', 'jdbc:', 'mysql']\n"
            + "env = os.environ\n"
            + "leaks = [k for k, v in env.items() if any(n.lower() in (k + '=' + v).lower() for n"
            + " in needles)]\n"
            + "genia = ','.join(sorted(k for k in env if k.startswith('GENIA_')))\n"
            + "print(json.dumps([{'name': genia, 'amount': 1}, {'name': 'leaks', 'amount':"
            + " len(leaks)}]))\n";
    String src = uniqueTable("allowed");
    Long srcId = createDataset(src, "SOURCE", col("name", "VARCHAR", 20));
    String out = uniqueTable("py_local");
    Long outId = output(out, "'old', 9");
    String tableId = env.tableId(out);

    Observed result = run(createPipeline("py-local", pythonStep(script, outId, srcId, "REPLACE")));

    assertThat(result.status()).as(result.error()).isEqualTo("COMPLETED");
    // 자식 환경의 GENIA_* 는 조회 도우미용 둘뿐이고 접속 정보 누출은 0 이다.
    assertThat(rows(out, "`name`", "`amount`"))
        .containsExactly("GENIA_DB_TOKEN,GENIA_DB_URL:1", "leaks:0");
    assertThat(env.tableId(out)).isEqualTo(tableId);
    // 로컬 경로는 실행기를 부르지 않고, 로컬 적재가 만든 스테이징도 정리됐으며, PG 협력 객체는 불리지 않았다.
    assertThat(fakeExecutor.calls()).isEmpty();
    assertThat(leftoverStaging()).isEmpty();
    verifyNoInteractions(sqlScriptExecutorSpy, sqlColumnProbeSpy, pgPythonReadGrantSyncSpy);
  }
}
