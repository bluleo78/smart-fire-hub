package com.smartfirehub.pipeline.service.executor;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.*;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import com.smartfirehub.global.tenant.MissingTenantScopeException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import com.smartfirehub.global.util.AppJsonWebClients;
import com.smartfirehub.global.util.JsSafeNumbers;
import com.smartfirehub.pipeline.service.PipelineSqlErrorMessages;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

class ExecutorClientTest {

  static WireMockServer wireMock;

  @BeforeAll
  static void startWireMock() {
    wireMock = new WireMockServer(WireMockConfiguration.wireMockConfig().dynamicPort());
    wireMock.start();
  }

  @AfterAll
  static void stopWireMock() {
    wireMock.stop();
  }

  @BeforeEach
  void resetWireMock() {
    wireMock.resetAll();
  }

  /**
   * executor 요청은 본문에 현재 테넌트 id 를 싣는다(P3-b1 Task 3) — 이 클래스는 스프링 컨텍스트를 띄우지 않는 순수 단위 테스트라 {@code
   * IntegrationTestBase} 의 테넌트 설정을 받지 못하므로 직접 세운다. 프로덕션 호출부(요청 필터·배경 잡의 테넌트 순회)는 언제나 이 전제 안에서 호출한다.
   */
  @BeforeEach
  void setTenantContext() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenantContext() {
    TenantContext.clear();
  }

  private ExecutorClient executorClient() {
    // 운영과 같은 기본 한도를 쓴다 — 256KB 초과 회귀 가드가 실제 기본값을 지키도록(#761).
    return client(
        ExecutorClient.DEFAULT_MAX_RESPONSE_BYTES,
        ExecutorClient.DEFAULT_PRE_STATEMENT_TIMEOUT_SECONDS);
  }

  /** 응답 바이트 한도·선행 상한만 바꿔 끼운 클라이언트(Python 시간 제한은 기본 1800초). 생성자 직접 호출은 여기 한 곳이다. */
  private ExecutorClient client(int maxResponseBytes, int preStatementTimeoutSeconds) {
    // 운영은 자동 구성 빌더(application.yml 의 spring.jackson.* 가 걸린 Jackson 3 매퍼)를 받는다 — 같은 규칙의 빌더를
    // 쓴다(WD-793).
    return new ExecutorClient(
        AppJsonWebClients.webClientBuilder(),
        "http://localhost:" + wireMock.port(),
        "test-token",
        maxResponseBytes,
        1800,
        preStatementTimeoutSeconds);
  }

  // -------------------------------------------------------------------------
  // executeSql
  // -------------------------------------------------------------------------

  private ExecutorClient clientWithPreStatementCap(int preStatementTimeoutSeconds) {
    return client(ExecutorClient.DEFAULT_MAX_RESPONSE_BYTES, preStatementTimeoutSeconds);
  }

  /** WD-262: 선행 문장이 있으면 HTTP 대기 = 60초 + 선행 상한(설정값). 실행기의 선행 합계 상한만큼 더 기다린다. */
  @Test
  void sqlWait_withPreStatements_addsCap() {
    ExecutorClient client = clientWithPreStatementCap(1800);

    assertThat(client.sqlWait(List.of("DELETE FROM \"S\".\"T\"")))
        .isEqualTo(Duration.ofSeconds(60 + 1800));
    // 상한은 설정값을 따른다(실행기 EXECUTOR_SQL_PRE_STATEMENT_TIMEOUT_SECONDS 와 같은 값으로 둔다).
    assertThat(clientWithPreStatementCap(600).sqlWait(List.of("DELETE FROM \"S\".\"T\"")))
        .isEqualTo(Duration.ofSeconds(660));
  }

  /**
   * api 의 선행 문장 상한 기본값이 두 실행기와 공유하는 계약 벡터({@code expectedPreStatementTimeoutSeconds})와 같다.
   *
   * <p>왜: 이 값이 실행기 쪽보다 작으면 큰 출력을 비우는 동안 api 가 먼저 포기하고, 계약 벡터만 고치고 api 기본값을 두면 조용히 어긋난다. 기본값은 생성자
   * {@code @Value} 기본값이 쓰는 상수({@link ExecutorClient#DEFAULT_PRE_STATEMENT_TIMEOUT_SECONDS})와
   * application.yml 의 환경변수 기본값 두 곳에 있어 둘 다 대조한다.
   */
  @Test
  void preStatementTimeoutDefaults_matchContractVector() throws Exception {
    ObjectMapper mapper = JsonMapper.builderWithJackson2Defaults().build();
    JsonNode vectors;
    try (var in =
        getClass()
            .getClassLoader()
            .getResourceAsStream("fixtures/executor-db-contract-vectors.json")) {
      assertThat(in).as("계약 벡터 파일").isNotNull();
      vectors = mapper.readTree(in);
    }
    Integer expected = null;
    for (JsonNode example : vectors.path("endpoints").path("sql").path("examples")) {
      if (example.has("expectedPreStatementTimeoutSeconds")) {
        expected = example.get("expectedPreStatementTimeoutSeconds").asInt();
      }
    }
    assertThat(expected).as("벡터의 expectedPreStatementTimeoutSeconds").isNotNull();

    // 1) 생성자 @Value 기본값이 쓰는 상수
    assertThat(ExecutorClient.DEFAULT_PRE_STATEMENT_TIMEOUT_SECONDS)
        .as("ExecutorClient @Value 기본값 상수")
        .isEqualTo(expected);

    // 2) application.yml 의 EXECUTOR_SQL_PRE_STATEMENT_TIMEOUT_SECONDS 기본값
    String yml;
    try (var in = getClass().getClassLoader().getResourceAsStream("application.yml")) {
      assertThat(in).as("application.yml").isNotNull();
      yml = new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
    assertThat(defaultOf(yml, "EXECUTOR_SQL_PRE_STATEMENT_TIMEOUT_SECONDS"))
        .as("application.yml 기본값")
        .isEqualTo(expected);
  }

  /** {@code ${name:기본값}} 꼴에서 숫자 기본값을 꺼낸다. 없으면 null. */
  private static Integer defaultOf(String text, String name) {
    Matcher m = Pattern.compile("\\$\\{" + name + ":(\\d+)\\}").matcher(text);
    return m.find() ? Integer.valueOf(m.group(1)) : null;
  }

  /** 선행 문장이 비었거나 null 이면 예전과 같이 60초다. */
  @Test
  void sqlWait_withoutPreStatements_is60s() {
    ExecutorClient client = clientWithPreStatementCap(1800);

    assertThat(client.sqlWait(List.of())).isEqualTo(Duration.ofSeconds(60));
    assertThat(client.sqlWait(null)).isEqualTo(Duration.ofSeconds(60));
  }

  /** 1 미만은 기동을 거부한다(0 이하로 두면 선행 문장 요청도 60초만 기다린다). */
  @Test
  void preStatementTimeout_belowOne_rejected() {
    assertThatThrownBy(() -> clientWithPreStatementCap(0))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("app.executor.pre-statement-timeout-seconds");
    assertThatThrownBy(() -> clientWithPreStatementCap(-5))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(clientWithPreStatementCap(1)).isNotNull();
  }

  /** 선행 문장이 있는 요청은 실제로도 기본 60초를 넘겨 기다린다(여기서는 상한을 줄여 확인하지 않고 배선만 본다). */
  @Test
  void executeSql_withPreStatements_sendsPreStatementsAndSucceeds() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"success\":true,\"rows\":null,\"columns\":null,\"row_count\":1,"
                            + "\"execution_log\":\"1 row(s) affected\",\"error\":null}")));

    var result =
        clientWithPreStatementCap(1800)
            .executeSql("INSERT INTO t SELECT 1", List.of("DELETE FROM \"S\".\"T\""));

    assertThat(result.success()).isTrue();
    // 선행 문장이 요청 본문(preStatements, camelCase)에 순서대로 실렸는지 — 대기 연장만 하고 문장을 빠뜨리면 비우기 없이 적재된다.
    wireMock.verify(
        postRequestedFor(urlEqualTo("/execute/sql"))
            .withRequestBody(matchingJsonPath("$.query", equalTo("INSERT INTO t SELECT 1")))
            .withRequestBody(
                matchingJsonPath("$.preStatements[0]", equalTo("DELETE FROM \"S\".\"T\"")))
            .withRequestBody(matchingJsonPath("$.preStatements.length()", equalTo("1"))));
  }

  /**
   * 실행 id 를 넘기면 본문에 executionId 로 싣고, 실행기의 잠금 뒤 취소 응답(cancelled=true)을 받는다(WD-466). 실행 id 가 없으면 키를
   * 싣지 않고, cancelled 가 없는 응답은 false 다(구버전 실행기·db-executor 호환).
   */
  @Test
  void executeSql_withExecutionId_sendsIdAndReadsCancelled() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .withRequestBody(matchingJsonPath("$.executionId", equalTo("42")))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"success\":false,\"rows\":null,\"columns\":null,\"row_count\":0,"
                            + "\"execution_log\":\"\",\"error\":\"취소\",\"cancelled\":true}")));
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .atPriority(10)
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"success\":true,\"rows\":null,\"columns\":null,\"row_count\":1,"
                            + "\"execution_log\":\"1 row(s) affected\",\"error\":null}")));

    var cancelled =
        executorClient()
            .executeSql("INSERT INTO t SELECT 1", List.of("DELETE FROM \"S\".\"T\""), 42L);
    assertThat(cancelled.cancelled()).isTrue();
    assertThat(cancelled.success()).isFalse();

    var plain = executorClient().executeSql("INSERT INTO t SELECT 1", List.of());
    assertThat(plain.cancelled()).isFalse();
    assertThat(plain.success()).isTrue();
    wireMock.verify(
        1,
        postRequestedFor(urlEqualTo("/execute/sql"))
            .withRequestBody(matchingJsonPath("$.executionId")));
  }

  /**
   * 실행기가 PG 오류의 구조화 필드(pg_error, snake_case)를 보내면 그대로 받는다(WD-111) — 러너가 이 SQLState 로 한국어 안내를 고른다.
   * 구조화 필드가 없는 응답(구버전 실행기)은 pgError=null 로 받아 오류 문자열만 쓴다.
   */
  @Test
  void executeSql_failure_deserializesStructuredPgError() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": false,
                            "rows": null,
                            "columns": null,
                            "row_count": 0,
                            "execution_log": "",
                            "error": "duplicate key value violates unique constraint \\"ux\\"",
                            "pg_error": {
                                "sql_state": "23505",
                                "message": "duplicate key value violates unique constraint \\"ux\\"",
                                "detail": "Key (k)=(1) already exists.",
                                "hint": null,
                                "column": null
                            }
                        }
                        """)));

    ExecutorClient.SqlExecuteResult result = executorClient().executeSql("INSERT INTO t SELECT 1");

    assertThat(result.success()).isFalse();
    assertThat(result.pgError()).isNotNull();
    assertThat(result.pgError().sqlState()).isEqualTo("23505");
    assertThat(result.pgError().message())
        .isEqualTo("duplicate key value violates unique constraint \"ux\"");
    assertThat(result.pgError().detail()).isEqualTo("Key (k)=(1) already exists.");
    assertThat(result.pgError().hint()).isNull();
  }

  @Test
  void executeSql_failureWithoutPgError_hasNullPgError() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"success": false, "row_count": 0, "execution_log": "", "error": "boom"}
                        """)));

    ExecutorClient.SqlExecuteResult result = executorClient().executeSql("SELECT 1");

    assertThat(result.error()).isEqualTo("boom");
    assertThat(result.pgError()).isNull();
  }

  /**
   * 실행기 시간 초과 응답(WD-261) — 구조화 오류 없이(pg_error·db_error null) 한국어 문구만 온다. 받은 그대로 러너의 실패 문구 변환({@code
   * PgStepDialect#translateExecutorFailure} 가 부르는 {@link
   * PipelineSqlErrorMessages#describeExecutorError})을 거치면 「50초」 문구가 화면 문구에 남는다.
   *
   * <p>api 쪽 계약 고정이다 — 실행기가 시간 초과 때 구조화 오류를 실제로 비우는지의 회귀 방어는 executor(Python) 테스트가 맡는다.
   */
  @Test
  void executeSql_timeoutResponse_keepsExecutorKoreanSecondsInStepMessage() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"success": false, "rows": null, "columns": null, "row_count": 0,
                         "execution_log": "", "error": "실행 시간이 50초를 넘어 취소했습니다.",
                         "pg_error": null, "db_error": null}
                        """)));

    ExecutorClient.SqlExecuteResult result = executorClient().executeSql("INSERT INTO t SELECT 1");

    assertThat(result.pgError()).isNull();
    assertThat(result.dbError()).isNull();
    assertThat(
            PipelineSqlErrorMessages.describeExecutorError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX, result.pgError(), result.error()))
        .isEqualTo("SQL 실행 실패: 실행 시간이 50초를 넘어 취소했습니다.");
  }

  @Test
  void executeSql_success() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .withHeader("Authorization", equalTo("Internal test-token"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": true,
                            "rows": [{"id": 1, "name": "Alice"}],
                            "columns": ["id", "name"],
                            "row_count": 1,
                            "execution_log": "1 row(s) returned",
                            "error": null
                        }
                        """)));

    var result = executorClient().executeSql("SELECT * FROM test");

    assertThat(result.success()).isTrue();
    assertThat(result.rowCount()).isEqualTo(1);
    assertThat(result.columns()).containsExactly("id", "name");
    assertThat(result.rows()).hasSize(1);
    assertThat(result.executionLog()).isEqualTo("1 row(s) returned");
    assertThat(result.error()).isNull();
  }

  @Test
  void executeSql_errorResponse() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": false,
                            "rows": null,
                            "columns": null,
                            "row_count": 0,
                            "execution_log": "",
                            "error": "SQL 스크립트에 차단된 키워드가 포함되어 있습니다: DROP"
                        }
                        """)));

    var result = executorClient().executeSql("DROP TABLE users");

    assertThat(result.success()).isFalse();
    assertThat(result.error()).contains("DROP");
  }

  @Test
  void executeSql_serverError_throwsException() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/sql"))
            .willReturn(aResponse().withStatus(500).withBody("Internal Server Error")));

    assertThatThrownBy(() -> executorClient().executeSql("SELECT 1")).isInstanceOf(Exception.class);
  }

  // -------------------------------------------------------------------------
  // executePython
  // -------------------------------------------------------------------------

  @Test
  void executePython_success() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/python"))
            .withHeader("Authorization", equalTo("Internal test-token"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": true,
                            "output": "hello\\n",
                            "exit_code": 0,
                            "error": null,
                            "execution_time_ms": 150,
                            "rows_loaded": 0
                        }
                        """)));

    var result = executorClient().executePython(Map.of("script", "print('hello')"), 2);

    assertThat(result.success()).isTrue();
    assertThat(result.output()).isEqualTo("hello\n");
    assertThat(result.exitCode()).isEqualTo(0);
    assertThat(result.executionTimeMs()).isEqualTo(150);
    assertThat(result.error()).isNull();
    assertThat(result.rowsLoaded()).isEqualTo(0);
  }

  @Test
  void executePython_withMapRequest_sendsCorrectBody() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/python"))
            .withHeader("Authorization", equalTo("Internal test-token"))
            .withRequestBody(matchingJsonPath("$.script"))
            .withRequestBody(matchingJsonPath("$.output_table"))
            .withRequestBody(matchingJsonPath("$.column_type_map"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": true,
                            "output": "",
                            "exit_code": 0,
                            "error": null,
                            "execution_time_ms": 200,
                            "rows_loaded": 5
                        }
                        """)));

    var result =
        executorClient()
            .executePython(
                Map.of(
                    "script", "print('done')",
                    "output_table", "my_table_tmp",
                    "column_type_map", Map.of("col1", "TEXT", "col2", "INTEGER")),
                2);

    assertThat(result.success()).isTrue();
    assertThat(result.rowsLoaded()).isEqualTo(5);
  }

  @Test
  void executePython_returnsRowsLoaded() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/python"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": true,
                            "output": "loaded 42 rows",
                            "exit_code": 0,
                            "error": null,
                            "execution_time_ms": 300,
                            "rows_loaded": 42
                        }
                        """)));

    var result =
        executorClient().executePython(Map.of("script", "import json; print(json.dumps([]))"), 2);

    assertThat(result.success()).isTrue();
    assertThat(result.rowsLoaded()).isEqualTo(42);
  }

  @Test
  void executePython_errorResponse() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/python"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": false,
                            "output": "",
                            "exit_code": 1,
                            "error": "SyntaxError: invalid syntax",
                            "execution_time_ms": 50,
                            "rows_loaded": 0
                        }
                        """)));

    var result = executorClient().executePython(Map.of("script", "invalid python !!!@#"), 2);

    assertThat(result.success()).isFalse();
    assertThat(result.exitCode()).isEqualTo(1);
    assertThat(result.error()).contains("SyntaxError");
  }

  @Test
  void executePython_serverError_throwsException() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/python"))
            .willReturn(aResponse().withStatus(500).withBody("Internal Server Error")));

    assertThatThrownBy(() -> executorClient().executePython(Map.of("script", "print('hello')"), 2))
        .isInstanceOf(Exception.class);
  }

  // -------------------------------------------------------------------------
  // executeQuery
  // -------------------------------------------------------------------------

  @Test
  void executeQuery_success() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .withHeader("Authorization", equalTo("Internal test-token"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": true,
                            "query_type": "SELECT",
                            "columns": ["count"],
                            "rows": [{"count": 42}],
                            "row_count": 1,
                            "affected_rows": 0,
                            "execution_time_ms": 25,
                            "truncated": false,
                            "error": null
                        }
                        """)));

    var result = executorClient().executeQuery("SELECT count(*) FROM test", 1000, true);

    assertThat(result.success()).isTrue();
    assertThat(result.queryType()).isEqualTo("SELECT");
    assertThat(result.columns()).containsExactly("count");
    assertThat(result.rowCount()).isEqualTo(1);
    assertThat(result.affectedRows()).isEqualTo(0);
    assertThat(result.truncated()).isFalse();
    assertThat(result.error()).isNull();
  }

  /**
   * WD-2027 — executor 의 jsonb 객체 칸이 원문 자릿수를 지닌 채 화면 원문(exactValues)까지 이어지는지 확인한다. 파싱 결과의 타입이 바뀌면
   * 객체 안 큰 정수가 다시 조용히 깎이므로 실제 응답 JSON 에서 시작한다.
   */
  @Test
  void executeQuery_jsonObjectBigInteger_reachesExactValues() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .willReturn(
                okJson(
                    """
                    {
                        "success": true,
                        "query_type": "SELECT",
                        "columns": ["obj", "arr", "safe"],
                        "rows": [{
                            "obj": {"id": 9007199254740993},
                            "arr": [{"id": 9007199254740993}],
                            "safe": {"id": 42}
                        }],
                        "row_count": 1
                    }
                    """)));

    var result = executorClient().executeQuery("SELECT obj, arr, safe FROM t", 1000, true);

    assertThat(JsSafeNumbers.exactValues(result.rows()))
        .isEqualTo(
            Map.of(
                0,
                Map.of("obj", "{\"id\":9007199254740993}", "arr", "[{\"id\":9007199254740993}]")));
  }

  @Test
  void executeQuery_errorResponse() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": false,
                            "query_type": null,
                            "columns": null,
                            "rows": null,
                            "row_count": 0,
                            "affected_rows": 0,
                            "execution_time_ms": 10,
                            "truncated": false,
                            "error": "statement timeout exceeded"
                        }
                        """)));

    var result = executorClient().executeQuery("SELECT pg_sleep(60)", 1000, true);

    assertThat(result.success()).isFalse();
    assertThat(result.error()).contains("timeout");
  }

  /**
   * WD-571 — 분석 조회 실패 응답의 {@code db_error}(파이썬 실행기 {@code db_error_of(str(exc), sqlstate(exc))})를
   * 읽어 SQLState 를 꺼낸다. 분석 서비스가 이 값으로 한국어 안내를 고른다. 위 테스트처럼 db_error 가 없는 응답은 null(하위 호환).
   */
  @Test
  void executeQuery_errorResponse_deserializesDbErrorSqlState() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": false,
                            "query_type": "SELECT",
                            "error": "canceling statement due to statement timeout",
                            "db_error": {
                                "code": 0,
                                "sql_state": "57014",
                                "message": "canceling statement due to statement timeout"
                            }
                        }
                        """)));

    var result = executorClient().executeQuery("SELECT pg_sleep(60)", 1000, true);

    assertThat(result.success()).isFalse();
    assertThat(result.dbError()).isNotNull();
    assertThat(result.dbError().sqlState()).isEqualTo("57014");
    assertThat(result.dbError().message())
        .isEqualTo("canceling statement due to statement timeout");
  }

  /** WD-571 — db_error 가 없는 구버전 실행기 응답은 dbError 가 null 이다. */
  @Test
  void executeQuery_errorResponseWithoutDbError_hasNullDbError() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"success": false, "query_type": "SELECT", "error": "boom"}
                        """)));

    var result = executorClient().executeQuery("SELECT 1", 1000, true);

    assertThat(result.error()).isEqualTo("boom");
    assertThat(result.dbError()).isNull();
  }

  @Test
  void executeQuery_serverError_throwsException() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .willReturn(aResponse().withStatus(500).withBody("Internal Server Error")));

    assertThatThrownBy(() -> executorClient().executeQuery("SELECT count(*) FROM test", 1000, true))
        .isInstanceOf(Exception.class);
  }

  /**
   * WD-641 — 문장 제한을 받는 executeQuery 는 본문에 {@code timeout_seconds} 를 싣는다. 실행기는 이 값으로 {@code
   * statement_timeout} 을 건다. 기존 필드(query·max_rows·read_only·tenantId)는 그대로다.
   */
  @Test
  void executeQuery_withStatementTimeout_sendsTimeoutSeconds() {
    stubOkFor("/execute/query", "{\"success\": true}");

    executorClient()
        .executeQuery("SELECT 1", 10, true, AdhocSqlErrorMessages.ADHOC_STATEMENT_TIMEOUT_SECONDS);

    wireMock.verify(
        postRequestedFor(urlEqualTo("/execute/query"))
            .withRequestBody(
                matchingJsonPath(
                    "$.timeout_seconds",
                    equalTo(String.valueOf(AdhocSqlErrorMessages.ADHOC_STATEMENT_TIMEOUT_SECONDS))))
            .withRequestBody(matchingJsonPath("$.query", equalTo("SELECT 1")))
            .withRequestBody(matchingJsonPath("$.max_rows", equalTo("10")))
            .withRequestBody(matchingJsonPath("$.read_only", equalTo("true")))
            .withRequestBody(matchingJsonPath("$.tenantId", equalTo("1"))));
  }

  /**
   * WD-641 — 3인자 executeQuery(GuardedSqlExecutor 등)는 문장 제한을 싣지 않는다 — 실행기 기본값(30초)이 적용된다(예전과 같다).
   */
  @Test
  void executeQuery_withoutStatementTimeout_omitsTimeoutSeconds() {
    stubOkFor("/execute/query", "{\"success\": true}");

    executorClient().executeQuery("SELECT 1", 10, true);

    wireMock.verify(
        postRequestedFor(urlEqualTo("/execute/query"))
            .withRequestBody(notMatching(".*timeout_seconds.*")));
  }

  /** WD-641 — 실행기 db_error.position 을 DbError.position 으로 읽는다(없으면 null). */
  @Test
  void executeQuery_errorResponse_deserializesDbErrorPosition() {
    stubOkFor(
        "/execute/query",
        """
        {"success": false, "error": "boom", "db_error": {"code": 0, "sql_state": "42703", "message": "boom", "position": 8}}
        """);

    var result = executorClient().executeQuery("SELECT nope", 10, true);

    assertThat(result.dbError().sqlState()).isEqualTo("42703");
    assertThat(result.dbError().position()).isEqualTo(8);
  }

  // -------------------------------------------------------------------------
  // executeApiCall
  // -------------------------------------------------------------------------

  @Test
  void executeApiCall_success() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/api-call"))
            .withHeader("Authorization", equalTo("Internal test-token"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": true,
                            "rows_loaded": 100,
                            "total_pages": 1,
                            "execution_log": "url=https://api.example.com method=GET pages=1 rows=100 duration=500ms",
                            "error": null,
                            "execution_time_ms": 500
                        }
                        """)));

    var result =
        executorClient()
            .executeApiCall(
                Map.of(
                    "url", "https://api.example.com",
                    "data_path", "$.data",
                    "output_table", "test_table",
                    "field_mappings", List.of()));

    assertThat(result.success()).isTrue();
    assertThat(result.rowsLoaded()).isEqualTo(100);
    assertThat(result.totalPages()).isEqualTo(1);
    assertThat(result.executionTimeMs()).isEqualTo(500);
    assertThat(result.error()).isNull();
  }

  @Test
  void executeApiCall_ssrfError() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/api-call"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {
                            "success": false,
                            "rows_loaded": 0,
                            "total_pages": 0,
                            "execution_log": "",
                            "error": "SSRF: Requests to loopback addresses are not allowed",
                            "execution_time_ms": 5
                        }
                        """)));

    var result =
        executorClient()
            .executeApiCall(
                Map.of(
                    "url", "http://127.0.0.1/secret",
                    "data_path", "$.data",
                    "output_table", "test_table",
                    "field_mappings", List.of()));

    assertThat(result.success()).isFalse();
    assertThat(result.error()).contains("SSRF");
    assertThat(result.rowsLoaded()).isEqualTo(0);
  }

  @Test
  void executeApiCall_serverError_throwsException() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/api-call"))
            .willReturn(aResponse().withStatus(500).withBody("Internal Server Error")));

    assertThatThrownBy(
            () ->
                executorClient()
                    .executeApiCall(
                        Map.of(
                            "url", "https://api.example.com",
                            "data_path", "$.data",
                            "output_table", "test_table",
                            "field_mappings", List.of())))
        .isInstanceOf(Exception.class);
  }

  // -------------------------------------------------------------------------
  // 테넌트 전달 (P3-b1 Task 3)
  // -------------------------------------------------------------------------

  /**
   * 네 엔드포인트 전부가 본문에 {@code tenantId}(camelCase) 를 싣는지 고정한다. executor 는 별도 프로세스라 ThreadLocal 을 볼 수
   * 없고, 이 필드가 그쪽에서 테넌트별 자격증명·스키마를 고르는 유일한 근거다. 필드명이 바뀌면 executor 쪽이 조용히 기본값으로 떨어지므로 이름까지 단언한다.
   */
  @Test
  void allEndpoints_sendTenantIdInBody() {
    stubOkFor("/execute/sql", "{\"success\": true}");
    stubOkFor("/execute/query", "{\"success\": true}");
    stubOkFor("/execute/python", "{\"success\": true}");
    stubOkFor("/execute/api-call", "{\"success\": true}");

    executorClient().executeSql("SELECT 1");
    executorClient().executeQuery("SELECT 1", 10, true);
    executorClient().executePython(Map.of("script", "pass"), 2);
    executorClient().executeApiCall(Map.of("url", "https://example.com"));

    for (String path :
        List.of("/execute/sql", "/execute/query", "/execute/python", "/execute/api-call")) {
      wireMock.verify(
          postRequestedFor(urlEqualTo(path))
              .withRequestBody(matchingJsonPath("$.tenantId", equalTo("1"))));
    }
  }

  /** readSlot 이 본문에 실린다(WD-29) — executor 는 이 값이 없으면 422(fail-closed). 테넌트 id 와 함께 실린다. */
  @Test
  void executePython_sendsReadSlot() {
    stubOkFor("/execute/python", "{\"success\": true}");

    executorClient().executePython(Map.of("script", "pass"), 3);

    wireMock.verify(
        postRequestedFor(urlEqualTo("/execute/python"))
            .withRequestBody(matchingJsonPath("$.readSlot", equalTo("3")))
            .withRequestBody(matchingJsonPath("$.tenantId", equalTo("1"))));
  }

  /** 범위 밖 슬롯(0·11)은 요청을 보내지 않고 즉시 거부한다 — 잘못된 값이 네트워크로 나가지 않게. */
  @Test
  void executePython_rejectsOutOfRangeSlotWithoutCalling() {
    assertThatThrownBy(() -> executorClient().executePython(Map.of("script", "pass"), 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> executorClient().executePython(Map.of("script", "pass"), 11))
        .isInstanceOf(IllegalArgumentException.class);
    wireMock.verify(0, postRequestedFor(urlEqualTo("/execute/python")));
  }

  /** 테넌트가 없으면 요청을 보내지 않고 즉시 실패한다 — 조용히 남의 테넌트로 실행되지 않게. */
  @Test
  void executeSql_withoutTenantContext_failsClosed() {
    TenantContext.clear();

    assertThatThrownBy(() -> executorClient().executeSql("SELECT 1"))
        .isInstanceOf(MissingTenantScopeException.class);
    wireMock.verify(0, postRequestedFor(urlEqualTo("/execute/sql")));
  }

  // -------------------------------------------------------------------------
  // 응답 크기 한도 (#761)
  // -------------------------------------------------------------------------

  /**
   * 1000행 × md5 8컬럼 ≈ 330KB 응답 — Spring WebClient 기본 버퍼 한도(256KB)를 넘는다. 운영 기본 경로 (executor 켬)에서 기본
   * maxRows=1000 조회가 DataBufferLimitException 으로 실패하던 결함(#761)의 회귀 가드.
   */
  @Test
  void executeQuery_responseLargerThan256Kb_isDecoded() {
    String body = queryResponseJson(1000, 8);
    assertThat(body.length()).isGreaterThan(256 * 1024);
    stubOkFor("/execute/query", body);

    var result = executorClient().executeQuery("SELECT * FROM wide", 1000, true);

    assertThat(result.success()).isTrue();
    assertThat(result.rows()).hasSize(1000);
    assertThat(result.rows().get(999)).containsEntry("g", 1000);
  }

  /**
   * 응답이 설정 한도를 넘으면 원인 사슬의 DataBufferLimitException 을 찾아 ExecutorResponseTooLargeException(한도 표기 포함
   * 안내 메시지)으로 바꿔 던진다 — "연결 실패" 로 오인되지 않게.
   */
  @Test
  void executeQuery_responseOverConfiguredLimit_throwsTooLarge() {
    stubOkFor("/execute/query", queryResponseJson(100, 8));
    ExecutorClient smallLimit = smallLimitClient(4 * 1024);

    assertThatThrownBy(() -> smallLimit.executeQuery("SELECT * FROM wide", 100, true))
        .isInstanceOf(ExecutorResponseTooLargeException.class)
        .hasMessageStartingWith("결과가 너무 큽니다(응답 한도 4KB 초과)")
        .hasRootCauseInstanceOf(org.springframework.core.io.buffer.DataBufferLimitException.class);
  }

  /** 다른 엔드포인트(Python stdout 등)도 같은 한도·같은 예외 변환을 받는다. */
  @Test
  void executePython_outputOverConfiguredLimit_throwsTooLarge() {
    stubOkFor(
        "/execute/python",
        "{\"success\":true,\"output\":\""
            + "x".repeat(8 * 1024)
            + "\",\"exit_code\":0,\"error\":null,\"execution_time_ms\":1,\"rows_loaded\":0}");
    ExecutorClient smallLimit = smallLimitClient(4 * 1024);

    assertThatThrownBy(() -> smallLimit.executePython(Map.of("script", "print('x')"), 2))
        .isInstanceOf(ExecutorResponseTooLargeException.class);
  }

  /** 무제한(-1)·0 은 메모리 보호를 없애거나 모든 응답을 실패시키므로 생성 시점에 거부한다. */
  @Test
  void constructor_nonPositiveLimit_isRejected() {
    assertThatThrownBy(() -> smallLimitClient(-1)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> smallLimitClient(0)).isInstanceOf(IllegalArgumentException.class);
  }

  private ExecutorClient smallLimitClient(int maxResponseBytes) {
    return client(maxResponseBytes, ExecutorClient.DEFAULT_PRE_STATEMENT_TIMEOUT_SECONDS);
  }

  /** 행 수 n, md5 텍스트 컬럼 수 cols 인 executor /execute/query 성공 응답 JSON 을 만든다. */
  private static String queryResponseJson(int n, int cols) {
    StringBuilder rows = new StringBuilder();
    for (int g = 1; g <= n; g++) {
      if (g > 1) {
        rows.append(',');
      }
      rows.append("{\"g\":").append(g);
      for (int c = 0; c < cols; c++) {
        // md5 결과와 같은 32자 16진 문자열
        String hex = String.format("%032x", (long) g * 31 + c);
        rows.append(",\"h").append(c).append("\":\"").append(hex).append('"');
      }
      rows.append('}');
    }
    StringBuilder columns = new StringBuilder("\"g\"");
    for (int c = 0; c < cols; c++) {
      columns.append(",\"h").append(c).append('"');
    }
    return "{\"success\":true,\"query_type\":\"SELECT\",\"columns\":["
        + columns
        + "],\"rows\":["
        + rows
        + "],\"row_count\":"
        + n
        + ",\"affected_rows\":0,\"execution_time_ms\":5,\"truncated\":true,\"error\":null}";
  }

  private void stubOkFor(String path, String body) {
    wireMock.stubFor(
        post(urlEqualTo(path))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(body)));
  }

  /** 실행 태그를 넘기면 요청 JSON 에 run_tag 로 싣고, 태그가 null 이면 필드가 없다(WD-1245). */
  @Test
  void executeQuery_runTag_serializedOnlyWhenPresent() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"success\":true,\"query_type\":\"SELECT\",\"rows\":[]}")));

    executorClient().executeQuery("SELECT 1", 10, true, 30, "123e4567-e89b-12d3-a456-426614174000");
    executorClient().executeQuery("SELECT 1", 10, true, 30, null);

    wireMock.verify(
        1,
        postRequestedFor(urlEqualTo("/execute/query"))
            .withRequestBody(
                matchingJsonPath("$.run_tag", equalTo("123e4567-e89b-12d3-a456-426614174000"))));
    wireMock.verify(
        1,
        postRequestedFor(urlEqualTo("/execute/query")).withRequestBody(notMatching(".*run_tag.*")));
  }

  /** cancelQuery 는 /execute/query/cancel 로 테넌트와 run_tag 를 보내고 내부 인증 헤더를 단다. */
  @Test
  void cancelQuery_postsTenantAndRunTagWithInternalAuth() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query/cancel"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"cancelled\":1}")));

    int cancelled = executorClient().cancelQuery("123e4567-e89b-12d3-a456-426614174000", 9L);
    assertThat(cancelled).isEqualTo(1);

    wireMock.verify(
        1,
        postRequestedFor(urlEqualTo("/execute/query/cancel"))
            .withHeader("Authorization", equalTo("Internal test-token"))
            .withRequestBody(matchingJsonPath("$.tenantId", equalTo("9")))
            .withRequestBody(
                matchingJsonPath("$.run_tag", equalTo("123e4567-e89b-12d3-a456-426614174000"))));
  }

  /** 오류 응답은 예외로 던진다(등록부가 경고 로그만 남긴다). */
  @Test
  void cancelQuery_errorResponse_throws() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query/cancel")).willReturn(aResponse().withStatus(500)));

    assertThatThrownBy(
            () -> executorClient().cancelQuery("123e4567-e89b-12d3-a456-426614174000", 1L))
        .isInstanceOf(RuntimeException.class);
  }

  /** 응답이 2초 상한을 넘으면 예외로 끝난다(취소 요청 스레드를 오래 붙잡지 않는다). */
  @Test
  void cancelQuery_slowResponse_timesOutWithinBound() {
    wireMock.stubFor(
        post(urlEqualTo("/execute/query/cancel"))
            .willReturn(aResponse().withStatus(200).withFixedDelay(4000)));

    long start = System.nanoTime();
    assertThatThrownBy(
            () -> executorClient().cancelQuery("123e4567-e89b-12d3-a456-426614174000", 1L))
        .isInstanceOf(RuntimeException.class);
    assertThat(Duration.ofNanos(System.nanoTime() - start)).isLessThan(Duration.ofMillis(3500));
  }
}
