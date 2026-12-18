package com.smartfirehub.pipeline.service.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.when;

import com.smartfirehub.pipeline.dto.AiClassifyConfig;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.service.executor.AiAgentClient;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * MySQL 테넌트 API_CALL 스텝의 실행 흐름(WD-1516 Task 9, 스펙 §7 시나리오 8).
 *
 * <p>실행기 켬은 {@link FakeExecutorClient} 가 받은 요청(스테이징 이름·토큰 없음·구조 잠금 없음)을 확인하고 api 가 스테이징에서 출력으로 옮기는
 * 것을 실제 MySQL 에서 본다. 실행기 끔은 api 의 로컬 {@code ApiCallExecutor} 가 로컬 가짜 API 서버를 실제로 호출해 같은 출력에
 * 적재한다(SSRF 검사기만 목이라 루프백 서버를 부를 수 있다).
 */
class PipelineAsyncRunnerMysqlApiCallTest extends MysqlPipelineFlowTestBase {

  /** 호출 대상 API — {@code {"items":[{"n":"x","v":1},…]}} 를 돌려준다. */
  private HttpServer api;

  @BeforeEach
  void startApi() throws IOException {
    api = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    api.createContext(
        "/items",
        ex -> {
          byte[] body =
              "{\"items\":[{\"n\":\"x\",\"v\":10},{\"n\":\"y\",\"v\":20}]}"
                  .getBytes(StandardCharsets.UTF_8);
          ex.getResponseHeaders().add("Content-Type", "application/json");
          ex.sendResponseHeaders(200, body.length);
          ex.getResponseBody().write(body);
          ex.close();
        });
    api.start();
  }

  @AfterEach
  void stopApi() {
    api.stop(0);
  }

  private PipelineStepRequest apiStep(Long outputId, String strategy) {
    Map<String, Object> config =
        Map.of(
            "url",
            "http://127.0.0.1:" + api.getAddress().getPort() + "/items",
            "method",
            "GET",
            "dataPath",
            "$.items",
            "fieldMappings",
            List.of(
                Map.of("sourceField", "n", "targetColumn", "name", "dataType", "TEXT"),
                Map.of("sourceField", "v", "targetColumn", "amount", "dataType", "INTEGER")));
    return new PipelineStepRequest(
        "api",
        null,
        "API_CALL",
        null,
        outputId,
        null,
        List.of(),
        strategy,
        config,
        null,
        null,
        null);
  }

  private Long output(String table, String... existing) {
    Long id = createDataset(table, "DERIVED", col("name", "VARCHAR", 20), col("amount", "INTEGER"));
    for (String row : existing) {
      env.dba("INSERT INTO " + env.qualified(table) + " (`name`, `amount`) VALUES (" + row + ")");
    }
    return id;
  }

  private static final List<Map<String, Object>> FAKE_ROWS =
      List.of(Map.of("name", "x", "amount", 10), Map.of("name", "y", "amount", 20));

  // ── 실행기 켬 ─────────────────────────────────────────────────────────────────────────

  @Test
  void apiCall_executorOn_replaceAndAppend() {
    setExecutorEnabled(true);
    fakeExecutor.willLoad(FAKE_ROWS);

    String replaceOut = uniqueTable("on_rep");
    Long replaceId = output(replaceOut, "'old', 1");
    String tableId = env.tableId(replaceOut);
    Observed replaced = run(createPipeline("api-rep", apiStep(replaceId, "REPLACE")));

    assertThat(replaced.status()).as(replaced.error()).isEqualTo("COMPLETED");
    assertThat(rows(replaceOut, "`name`", "`amount`")).containsExactly("x:10", "y:20");
    // 스테이징에서 같은 표로 옮겼다 — 표가 새로 만들어지지 않았다.
    assertThat(env.tableId(replaceOut)).isEqualTo(tableId);
    FakeExecutorClient.Call call = fakeExecutor.calls().get(0);
    assertThat(call.endpoint()).isEqualTo("api-call");
    assertThat(call.request().get("output_table").toString()).matches("stg_[0-9a-f]{24}");
    // 스테이징은 옮긴 뒤 정리된다.
    assertThat(env.tableExists(call.request().get("output_table").toString())).isFalse();

    fakeExecutor.reset();
    fakeExecutor.willLoad(FAKE_ROWS);
    String appendOut = uniqueTable("on_app");
    Long appendId = output(appendOut, "'old', 1");
    Observed appended = run(createPipeline("api-app", apiStep(appendId, "APPEND")));

    assertThat(appended.status()).as(appended.error()).isEqualTo("COMPLETED");
    assertThat(rows(appendOut, "`name`", "`amount`")).containsExactly("old:1", "x:10", "y:20");
    // APPEND 도 실행기가 실제 출력 표가 아니라 스테이징에 쓴다(실행기는 MySQL 출력 표에 직접 쓸 수 없다).
    assertThat(fakeExecutor.calls().get(0).request().get("output_table").toString())
        .matches("stg_[0-9a-f]{24}");
    assertThat(fakeExecutor.violations()).isEmpty();
    assertThat(fakeExecutor.pgCalls()).isZero();
  }

  // ── 실행기 끔(로컬 ApiCallExecutor) ───────────────────────────────────────────────────

  @Test
  void apiCall_executorOff_replaceAndAppend() {
    String replaceOut = uniqueTable("off_rep");
    Long replaceId = output(replaceOut, "'old', 1");
    String tableId = env.tableId(replaceOut);
    Observed replaced = run(createPipeline("api-off-rep", apiStep(replaceId, "REPLACE")));

    assertThat(replaced.status()).as(replaced.error()).isEqualTo("COMPLETED");
    assertThat(rows(replaceOut, "`name`", "`amount`")).containsExactly("x:10", "y:20");
    assertThat(env.tableId(replaceOut)).isEqualTo(tableId);

    String appendOut = uniqueTable("off_app");
    Long appendId = output(appendOut, "'old', 1");
    Observed appended = run(createPipeline("api-off-app", apiStep(appendId, "APPEND")));

    assertThat(appended.status()).as(appended.error()).isEqualTo("COMPLETED");
    assertThat(rows(appendOut, "`name`", "`amount`")).containsExactly("old:1", "x:10", "y:20");
    // 로컬 경로는 실행기를 부르지 않는다.
    assertThat(fakeExecutor.calls()).isEmpty();
  }

  // ── AI_CLASSIFY 로컬 REPLACE ─────────────────────────────────────────────────────────

  /**
   * AI 분류는 실행기를 쓰지 않는 로컬 경로다. 에이전트 HTTP 경계만 목이고, 입력 읽기·캐시·스테이징 적재·옮기기는 실제로 돈다. 출력은 같은 표에서 옛 행이 사라지고
   * 분류 결과만 남는다.
   */
  @Test
  void aiClassify_local_replace() {
    String src = uniqueTable("ai_src");
    Long srcId = createDataset(src, "SOURCE", col("text", "VARCHAR", 20));
    env.dba("INSERT INTO " + env.qualified(src) + " (`text`) VALUES ('hello'), ('world')");
    String out = uniqueTable("ai_out");
    Long outId =
        createDataset(out, "DERIVED", col("source_id", "INTEGER"), col("category", "VARCHAR", 20));
    env.dba("INSERT INTO " + env.qualified(out) + " (`source_id`, `category`) VALUES (99, 'old')");
    String tableId = env.tableId(out);
    // 요청으로 온 행마다 source_id 와 분류 값을 돌려준다.
    when(aiAgentClient.classify(any(), any(), anyLong()))
        .thenAnswer(
            inv -> {
              AiAgentClient.ClassifyRequest req = inv.getArgument(0);
              List<AiAgentClient.ClassifyRowResult> results =
                  req.rows().stream()
                      .map(
                          r ->
                              new AiAgentClient.ClassifyRowResult(
                                  Map.of(
                                      "source_id", r.get("id"), "category", "c-" + r.get("text"))))
                      .toList();
              return new AiAgentClient.ClassifyResponse(results, results.size(), "m");
            });
    @SuppressWarnings("unchecked")
    Map<String, Object> aiConfig =
        JsonMapper.builderWithJackson2Defaults()
            .build()
            .convertValue(
                new AiClassifyConfig(
                    "분류",
                    List.of(new AiClassifyConfig.OutputColumn("category", "TEXT")),
                    List.of("id", "text"),
                    20,
                    "CONTINUE"),
                Map.class);
    PipelineStepRequest step =
        new PipelineStepRequest(
            "ai",
            null,
            "AI_CLASSIFY",
            null,
            outId,
            List.of(srcId),
            List.of(),
            "REPLACE",
            null,
            aiConfig,
            null,
            null);

    Observed result = run(createPipeline("ai", step));

    assertThat(result.status()).as(result.error()).isEqualTo("COMPLETED");
    assertThat(rows(out, "`category`")).containsExactlyInAnyOrder("c-hello", "c-world");
    assertThat(env.tableId(out)).isEqualTo(tableId);
    // 스테이징이 남지 않고 실행기·PG 는 건드리지 않았다.
    assertThat(
            env.dbaQuery(
                "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND"
                    + " TABLE_NAME LIKE 'stg\\_%'",
                env.schema))
        .isEmpty();
    assertThat(fakeExecutor.calls()).isEmpty();
  }
}
