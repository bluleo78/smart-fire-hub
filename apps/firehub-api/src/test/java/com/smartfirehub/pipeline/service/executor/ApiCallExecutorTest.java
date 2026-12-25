package com.smartfirehub.pipeline.service.executor;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import com.github.tomakehurst.wiremock.verification.LoggedRequest;
import com.smartfirehub.apiconnection.dto.ApiConnectionResponse;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DataTableService;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.web.reactive.function.client.WebClient;

@ExtendWith(MockitoExtension.class)
class ApiCallExecutorTest {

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
   * 접속 시점 주소 검사(WD-613)를 끈 팩토리 — WireMock 은 루프백(localhost)에서 뜨므로, 사전 검사(validateUrl)를 우회하는 테스트는 접속
   * 검사도 함께 우회한다. 접속 검사 자체는 {@link SsrfSafeHttpClientFactoryTest} 와 아래 재바인딩 TC 가 검증한다.
   */
  static final SsrfSafeHttpClientFactory ALLOW_LOOPBACK_CONNECT =
      new SsrfSafeHttpClientFactory(address -> {});

  @Mock DataTableService dataTableService;
  @Mock DataTableRowService dataTableRowService;

  /** 출력 쓰기 잠금(WD-666) — 본문을 통과시키며, 어느 출력에 잠금을 걸었는지 verify 한다. */
  com.smartfirehub.dataset.service.DatasetDataWriteLock writeLock;

  SsrfProtectionService ssrfProtectionService;
  JsonResponseParser jsonParser;
  OffsetPaginationHandler paginationHandler;
  ApiCallExecutor executor;

  @BeforeEach
  void setUp() {
    // SsrfProtectionService performs DNS resolution — use a no-op subclass
    // so localhost (WireMock) passes SSRF checks in tests.
    ssrfProtectionService =
        new SsrfProtectionService() {
          @Override
          public void validateUrl(String url) {
            // bypass in tests — we control the WireMock server
          }
        };
    writeLock = com.smartfirehub.support.PassThroughWriteLock.create();
    jsonParser = new JsonResponseParser();
    paginationHandler = new OffsetPaginationHandler();
    executor =
        new ApiCallExecutor(
            ssrfProtectionService,
            jsonParser,
            paginationHandler,
            dataTableService,
            dataTableRowService,
            WebClient.builder(),
            writeLock,
            ALLOW_LOOPBACK_CONNECT);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private String baseUrl() {
    return "http://localhost:" + wireMock.port();
  }

  private ApiCallConfig simpleGetConfig(String path) {
    return new ApiCallConfig(
        baseUrl() + path,
        "GET",
        null,
        null,
        null,
        "JSON",
        "$.items",
        List.of(
            new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
            new ApiCallConfig.FieldMapping("age", "age", "INTEGER", null, null, null)),
        "UTC",
        null,
        new ApiCallConfig.RetryConfig(0, 100, 1000),
        5000,
        60000,
        100,
        null,
        null,
        null,
        null);
  }

  // -------------------------------------------------------------------------
  // Test 1: simple GET — parses and inserts data
  // -------------------------------------------------------------------------

  @Test
  void execute_simpleGet_parsesAndInsertsData() {
    wireMock.stubFor(
        get(urlEqualTo("/api/items"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"items":[{"name":"Alice","age":30},{"name":"Bob","age":25}]}
                        """)));

    ApiCallExecutor.ApiCallResult result =
        executor.execute(simpleGetConfig("/api/items"), "test_table", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(2);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<Map<String, Object>>> rowsCaptor = ArgumentCaptor.forClass(List.class);
    verify(dataTableRowService).insertBatch(eq("test_table"), anyList(), rowsCaptor.capture());
    // WD-666: APPEND 페이지 쓰기는 출력 테이블의 쓰기 잠금 안에서 한다.
    // WD-670: 이 페이지가 쓸 컬럼을 넘겨 잠금 뒤 현재 필드 목록과 대조한다.
    verify(writeLock).writeToOutput(eq("test_table"), anyCollection(), any(Runnable.class));

    List<Map<String, Object>> rows = rowsCaptor.getValue();
    assertThat(rows).hasSize(2);
    assertThat(rows.get(0)).containsEntry("name", "Alice");
    assertThat(rows.get(0)).containsEntry("age", 30L);
    assertThat(rows.get(1)).containsEntry("name", "Bob");
  }

  // -------------------------------------------------------------------------
  // Test 2: POST with body
  // -------------------------------------------------------------------------

  @Test
  void execute_postWithBody_success() {
    wireMock.stubFor(
        post(urlEqualTo("/api/search"))
            .withRequestBody(equalToJson("{\"query\":\"fire\"}"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"items":[{"name":"Station A","age":5}]}
                        """)));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/search",
            "POST",
            null,
            null,
            "{\"query\":\"fire\"}",
            "JSON",
            "$.items",
            List.of(new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null)),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "out_table", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(1);
    verify(dataTableRowService).insertBatch(eq("out_table"), anyList(), anyList());
  }

  // -------------------------------------------------------------------------
  // Test 3: API_KEY header auth
  // -------------------------------------------------------------------------

  @Test
  void execute_apiKeyHeaderAuth_sendsHeader() {
    wireMock.stubFor(
        get(urlEqualTo("/api/secure"))
            .withHeader("X-Api-Key", equalTo("secret-key"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    ApiCallConfig config = simpleGetConfig("/api/secure");
    Map<String, String> auth =
        Map.of(
            "authType", "API_KEY",
            "placement", "header",
            "headerName", "X-Api-Key",
            "apiKey", "secret-key");

    ApiCallExecutor.ApiCallResult result = executor.execute(config, "t", auth, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(0);
    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/secure")).withHeader("X-Api-Key", equalTo("secret-key")));
  }

  /**
   * WD-639 — 헤더 이름 없이 저장된 API_KEY 헤더 연결도 연결 테스트와 같은 기본 헤더(X-API-Key)로 키를 보낸다. 예전에는 헤더를 붙이지 않아 연결
   * 테스트는 통과하고 실행은 401 이었다.
   */
  @Test
  void execute_apiKeyHeaderAuthWithoutHeaderName_sendsDefaultHeader() {
    wireMock.stubFor(
        get(urlEqualTo("/api/default-header"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    executor.execute(
        simpleGetConfig("/api/default-header"),
        "t",
        Map.of("authType", "API_KEY", "apiKey", "wd639-default-key"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/default-header"))
            .withHeader("X-API-Key", equalTo("wd639-default-key")));
  }

  // -------------------------------------------------------------------------
  // WD-177: 쿼리 인증 키 원문이 실행 기록·오류 문구에 남지 않는다
  // -------------------------------------------------------------------------

  /** 정상 호출: 원문 키로 호출하되 실행 로그(DB 에 저장)엔 키가 없다. */
  @Test
  void execute_apiKeyQueryAuth_sendsRawKey_executionLogHasNoKey() {
    wireMock.stubFor(
        get(urlPathEqualTo("/api/q"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));
    String key = "ExecSecret000005555";
    Map<String, String> auth =
        Map.of(
            "authType", "API_KEY", "placement", "query", "paramName", "serviceKey", "apiKey", key);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(simpleGetConfig("/api/q"), "t", auth, "APPEND", null);

    assertThat(wireMock.findAll(getRequestedFor(urlPathEqualTo("/api/q"))).get(0).getUrl())
        .isEqualTo("/api/q?serviceKey=" + key);
    assertThat(result.log()).doesNotContain(key);
  }

  /** 한글 경로의 실행 기록 url= 은 미리보기와 같은 규칙으로 글자로 보인다(WD-1000). */
  @Test
  void execute_koreanPath_executionLogShowsLetters() {
    stubEmptyItems("/%EA%B2%80%EC%83%89");

    ApiCallExecutor.ApiCallResult result =
        executor.execute(simpleGetConfig("/%EA%B2%80%EC%83%89"), "t", null, "APPEND", null);

    assertThat(result.log()).contains("url=" + baseUrl() + "/검색").doesNotContain("%EA%B2");
  }

  /** 주소 쿼리에 직접 적은 토큰은 실행 기록 url= 에서 가리고, 실제 요청은 원문으로 보낸다(WD-1999). */
  @Test
  void execute_urlQueryToken_executionLogMasked_butServerReceivesRawToken() {
    stubEmptyItems("/api/wd1999");

    ApiCallExecutor.ApiCallResult result =
        executor.execute(
            simpleGetConfig("/api/wd1999?access_token=T1999secret"), "t", null, "APPEND", null);

    assertThat(receivedUrls("/api/wd1999")).containsExactly("/api/wd1999?access_token=T1999secret");
    assertThat(result.log())
        .contains("url=" + baseUrl() + "/api/wd1999?access_token=****")
        .doesNotContain("T1999secret");
  }

  /**
   * 쿼리에 그대로 쓸 수 없는 문자가 섞인 디코딩 키(WD-182): 예전에는 「URL 인코딩된 값을 넣으세요」로 즉시 실패했다(그 전에는 키 원문이 실행 기록에 실렸다,
   * WD-177). 이제 공용 규칙으로 한 번 인코딩해 호출하고, 실행 로그엔 원문·보낸 형태가 없다.
   */
  @Test
  void execute_apiKeyQueryAuth_specialCharKey_encodedOnce_logHasNoKey() {
    stubEmptyItems("/api/q");
    String key = "ex+k/y==비밀 Ww11";
    String sent = "ex%2Bk%2Fy%3D%3D%EB%B9%84%EB%B0%80%20Ww11";

    ApiCallExecutor.ApiCallResult result =
        executor.execute(simpleGetConfig("/api/q"), "t", queryAuth(key), "APPEND", null);

    assertThat(receivedUrls("/api/q")).containsExactly("/api/q?serviceKey=" + sent);
    assertThat(result.log())
        .doesNotContain(key)
        .doesNotContain(sent)
        .doesNotContain(java.net.URLEncoder.encode(key, java.nio.charset.StandardCharsets.UTF_8));
  }

  /**
   * 공공데이터포털이 주는 같은 키의 인코딩 키·디코딩 키(시험용 가짜 키)가 Java 실행기에서도 「테스트」·미리보기와 같은 바이트로 나간다(WD-182). 페이지네이션
   * 파라미터가 붙어도 키 인코딩은 같다.
   */
  @Test
  void execute_apiKeyQueryAuth_encodedAndDecodedKeys_sameBytes() {
    stubEmptyItems("/api/q");

    executor.execute(
        simpleGetConfig("/api/q"), "t", queryAuth("rP1x%2FAbC%2Bd%3D%3D"), "APPEND", null);
    executor.execute(simpleGetConfig("/api/q"), "t", queryAuth("rP1x/AbC+d=="), "APPEND", null);

    assertThat(receivedUrls("/api/q"))
        .containsExactly(
            "/api/q?serviceKey=rP1x%2FAbC%2Bd%3D%3D", "/api/q?serviceKey=rP1x%2FAbC%2Bd%3D%3D");
  }

  /** config 의 정적 쿼리 파라미터만 바꾼 사본. */
  private static ApiCallConfig withQueryParams(
      ApiCallConfig base, Map<String, String> queryParams) {
    return new ApiCallConfig(
        base.url(),
        base.method(),
        base.headers(),
        queryParams,
        base.body(),
        base.responseFormat(),
        base.dataPath(),
        base.fieldMappings(),
        base.sourceTimezone(),
        base.pagination(),
        base.retry(),
        base.timeoutMs(),
        base.maxDurationMs(),
        base.maxResponseSizeMb(),
        base.inlineAuth(),
        base.apiConnectionId(),
        base.path(),
        base.customUrl());
  }

  /**
   * 정적 쿼리 값에 {@code = 공백 한글} 이 있어도 이제 공용 규칙으로 한 번 인코딩해 호출한다(WD-200) — 예전에는 「URL 인코딩해 넣으세요」로 즉시
   * 실패했다. 함께 붙는 키 원문·보낸 형태는 실행 로그에 없다.
   */
  @Test
  void execute_unencodedStaticParam_encodedOnce_logHasNoKey() {
    stubEmptyItems("/api/q");
    String key = "ex+k/y==비밀 Ww11";
    ApiCallConfig config = withQueryParams(simpleGetConfig("/api/q"), Map.of("q", "a=b 한글"));

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "t", queryAuth(key), "APPEND", null);

    assertThat(receivedUrls("/api/q"))
        .containsExactly(
            "/api/q?q=a%3Db%20%ED%95%9C%EA%B8%80"
                + "&serviceKey=ex%2Bk%2Fy%3D%3D%EB%B9%84%EB%B0%80%20Ww11");
    assertThat(result.log()).doesNotContain(key).doesNotContain("ex%2Bk%2Fy%3D%3D");
  }

  /**
   * 같은 정적 토큰의 인코딩된 형태·인코딩 안 한 형태가 Java 실행기에서도 미리보기·Python 실행기와 같은 바이트로 나간다(WD-200, 공용 사례 표와 같은
   * 기대값).
   */
  @Test
  void execute_staticParam_encodedAndUnencoded_sameBytes() {
    stubEmptyItems("/api/q");

    executor.execute(
        withQueryParams(simpleGetConfig("/api/q"), Map.of("token", "abc%2Bd%3D%3D")),
        "t",
        null,
        "APPEND",
        null);
    executor.execute(
        withQueryParams(simpleGetConfig("/api/q"), Map.of("token", "abc+d==")),
        "t",
        null,
        "APPEND",
        null);

    assertThat(receivedUrls("/api/q"))
        .containsExactly("/api/q?token=abc%2Bd%3D%3D", "/api/q?token=abc%2Bd%3D%3D");
  }

  /** 직접 URL 의 쿼리에 공백이 있어도 SSRF 검사 전에 %20 으로 인코딩해 호출한다(WD-936). */
  @Test
  void execute_spaceInDirectUrl_encodedAndSucceeds() {
    stubEmptyItems("/api/q");
    ApiCallConfig config = simpleGetConfig("/api/q?q=seoul city");

    ApiCallExecutor.ApiCallResult result = executor.execute(config, "t", null, "APPEND", null);

    assertThat(result).isNotNull();
    assertThat(receivedUrls("/api/q")).containsExactly("/api/q?q=seoul%20city");
  }

  /**
   * 주소(기준 URL)의 쿼리 값에 인코딩 뒤에도 쓸 수 없는 문자(제어 문자, WD-991 부터 {@code =} 는 날것으로 받는다)가 있으면 여전히 URL 을 만들 수
   * 없다 — 원문 없는 고정 문구로, 재시도 없이 즉시 실패한다(WD-177 처리 유지, WD-936 복원). 함께 붙는 키 원문·보낸 형태도 문구에 없다.
   */
  @Test
  void execute_unbuildableBaseUrl_failsWithoutKeyAndWithoutRetry() {
    String key = "ex+k/y==비밀 Ww11";
    ApiCallConfig config = simpleGetConfig("/api/q?q=a\u0001b");

    assertThatThrownBy(() -> executor.execute(config, "t", queryAuth(key), "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        // 재시도 소진 문구로 감싸이지 않은 고정 문구여야 한다 — 재시도 경로를 타지 않았다는 뜻.
        .hasMessageStartingWith("요청 URL 을 만들 수 없습니다")
        .satisfies(
            e ->
                assertThat(e.getMessage())
                    .doesNotContain("쿼리 파라미터 값은 URL 인코딩해 넣으세요")
                    .doesNotContain(key)
                    .doesNotContain("ex%2Bk%2Fy%3D%3D")
                    .doesNotContain(
                        java.net.URLEncoder.encode(key, java.nio.charset.StandardCharsets.UTF_8)));
    assertThat(wireMock.getAllServeEvents()).isEmpty();
  }

  /** 기준 URL 쿼리 값 속 = 는 인코딩하지 않고 날것 그대로 보낸다 — httpx 와 같은 바이트(WD-991). */
  @Test
  void execute_queryValueWithEquals_sentRaw() {
    stubEmptyItems("/api/q");
    ApiCallConfig config = simpleGetConfig("/api/q?serviceKey=abc+d==");

    executor.execute(config, "t", Map.of("authType", "NONE"), "APPEND", null);

    assertThat(receivedUrls("/api/q")).containsExactly("/api/q?serviceKey=abc+d==");
  }

  /** 짝 없는 서로게이트가 든 주소는 %3F 로 바꿔 부르지 않고 URL 을 만들 수 없다고 즉시 실패한다(WD-936 리뷰 후속). */
  @Test
  void execute_loneSurrogateInUrl_failsWithoutCall() {
    ApiCallConfig config = simpleGetConfig("/api/q?q=a\uD800b");

    assertThatThrownBy(() -> executor.execute(config, "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessageStartingWith("요청 URL 을 만들 수 없습니다");
    assertThat(wireMock.getAllServeEvents()).isEmpty();
  }

  private static Map<String, String> queryAuth(String key) {
    return Map.of(
        "authType", "API_KEY", "placement", "query", "paramName", "serviceKey", "apiKey", key);
  }

  private static void stubEmptyItems(String path) {
    wireMock.stubFor(
        get(urlPathEqualTo(path))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));
  }

  /** WireMock 이 path 로 받은 요청 URL(디코딩하지 않은 원형). */
  private static List<String> receivedUrls(String path) {
    return wireMock.findAll(getRequestedFor(urlPathEqualTo(path))).stream()
        .map(LoggedRequest::getUrl)
        .toList();
  }

  // -------------------------------------------------------------------------
  // Test 4: BEARER auth
  // -------------------------------------------------------------------------

  @Test
  void execute_bearerAuth_sendsAuthorizationHeader() {
    wireMock.stubFor(
        get(urlEqualTo("/api/bearer"))
            .withHeader("Authorization", equalTo("Bearer my-token"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    ApiCallConfig config = simpleGetConfig("/api/bearer");
    Map<String, String> auth =
        Map.of(
            "authType", "BEARER",
            "token", "my-token");

    executor.execute(config, "t", auth, "APPEND", null);

    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/bearer"))
            .withHeader("Authorization", equalTo("Bearer my-token")));
  }

  // -------------------------------------------------------------------------
  // Test 5: OFFSET pagination — fetches multiple pages
  // -------------------------------------------------------------------------

  @Test
  void execute_offsetPagination_fetchesMultiplePages() {
    // 3 pages of 2 rows each, total=6 declared
    wireMock.stubFor(
        get(urlPathEqualTo("/api/paged"))
            .withQueryParam("offset", equalTo("0"))
            .withQueryParam("limit", equalTo("2"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"total\":6,\"items\":[{\"name\":\"A\",\"age\":1},{\"name\":\"B\",\"age\":2}]}")));

    wireMock.stubFor(
        get(urlPathEqualTo("/api/paged"))
            .withQueryParam("offset", equalTo("2"))
            .withQueryParam("limit", equalTo("2"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"total\":6,\"items\":[{\"name\":\"C\",\"age\":3},{\"name\":\"D\",\"age\":4}]}")));

    wireMock.stubFor(
        get(urlPathEqualTo("/api/paged"))
            .withQueryParam("offset", equalTo("4"))
            .withQueryParam("limit", equalTo("2"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"total\":6,\"items\":[{\"name\":\"E\",\"age\":5},{\"name\":\"F\",\"age\":6}]}")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/paged",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
                new ApiCallConfig.FieldMapping("age", "age", "INTEGER", null, null, null)),
            "UTC",
            new ApiCallConfig.PaginationConfig("OFFSET", 2, "offset", "limit", "$.total"),
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "paged_table", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(6);
    verify(dataTableRowService, times(3)).insertBatch(eq("paged_table"), anyList(), anyList());
  }

  // -------------------------------------------------------------------------
  // Test 6: partial last page stops correctly
  // -------------------------------------------------------------------------

  @Test
  void execute_offsetPagination_stopsOnEmptyPage() {
    // First page: full (2 rows), second page: partial (1 row) → should stop
    wireMock.stubFor(
        get(urlPathEqualTo("/api/partial"))
            .withQueryParam("offset", equalTo("0"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"items\":[{\"name\":\"A\",\"age\":1},{\"name\":\"B\",\"age\":2}]}")));

    wireMock.stubFor(
        get(urlPathEqualTo("/api/partial"))
            .withQueryParam("offset", equalTo("2"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"C\",\"age\":3}]}")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/partial",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
                new ApiCallConfig.FieldMapping("age", "age", "INTEGER", null, null, null)),
            "UTC",
            new ApiCallConfig.PaginationConfig("OFFSET", 2, "offset", "limit", null),
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "partial_table", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(3);
    verify(dataTableRowService, times(2)).insertBatch(eq("partial_table"), anyList(), anyList());
  }

  @Test
  void execute_offsetPagination_invalidTotalPath_fallsBackToPartialPageStop() {
    // WD-1002: totalPath 문법 오류여도 부분 페이지 멈춤으로 전부 가져온다
    // First page: full (2 rows), second page: partial (1 row) → should stop
    wireMock.stubFor(
        get(urlPathEqualTo("/api/bad-total"))
            .withQueryParam("offset", equalTo("0"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"items\":[{\"name\":\"A\",\"age\":1},{\"name\":\"B\",\"age\":2}]}")));

    wireMock.stubFor(
        get(urlPathEqualTo("/api/bad-total"))
            .withQueryParam("offset", equalTo("2"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"C\",\"age\":3}]}")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/bad-total",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
                new ApiCallConfig.FieldMapping("age", "age", "INTEGER", null, null, null)),
            "UTC",
            new ApiCallConfig.PaginationConfig("OFFSET", 2, "offset", "limit", "$.["),
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "bad_total_table", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(3);
    verify(dataTableRowService, times(2)).insertBatch(eq("bad_total_table"), anyList(), anyList());
    // WD-1002 리뷰: 잘못 적은 경로가 성공으로 묻히지 않게 실행 로그에 [WARN] 이 페이지 수와 상관없이 한 번만 남는다
    String warn = "[WARN] totalPath '$.['";
    assertThat(result.log()).contains(warn);
    assertThat(result.log().split(java.util.regex.Pattern.quote(warn), -1)).hasSize(2);
  }

  // -------------------------------------------------------------------------
  // Test 7: 401 fails immediately without retry
  // -------------------------------------------------------------------------

  @Test
  void execute_401_failsImmediately() {
    wireMock.stubFor(
        get(urlEqualTo("/api/auth-fail"))
            .willReturn(aResponse().withStatus(401).withBody("Unauthorized")));

    ApiCallConfig config = simpleGetConfig("/api/auth-fail");

    assertThatThrownBy(() -> executor.execute(config, "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessageContaining("401");

    // Only one request should have been made (no retries)
    wireMock.verify(1, getRequestedFor(urlEqualTo("/api/auth-fail")));
  }

  // -------------------------------------------------------------------------
  // Test 8: 5xx — retries then succeeds
  // -------------------------------------------------------------------------

  @Test
  void execute_500_retriesWithBackoff() {
    // First call: 500, second call: 200
    wireMock.stubFor(
        get(urlEqualTo("/api/flaky"))
            .inScenario("flaky")
            .whenScenarioStateIs("Started")
            .willReturn(aResponse().withStatus(500).withBody("Server Error"))
            .willSetStateTo("ok"));

    wireMock.stubFor(
        get(urlEqualTo("/api/flaky"))
            .inScenario("flaky")
            .whenScenarioStateIs("ok")
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"X\",\"age\":9}]}")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/flaky",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
                new ApiCallConfig.FieldMapping("age", "age", "INTEGER", null, null, null)),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(3, 50, 200),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "flaky_table", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(1);
    // 2 total requests: 1 failure + 1 success
    wireMock.verify(2, getRequestedFor(urlEqualTo("/api/flaky")));
  }

  // -------------------------------------------------------------------------
  // Test 9: all retries exhausted → throws
  // -------------------------------------------------------------------------

  @Test
  void execute_allRetriesFail_throwsAfterMaxRetries() {
    wireMock.stubFor(
        get(urlEqualTo("/api/always-fail"))
            .willReturn(aResponse().withStatus(503).withBody("Service Unavailable")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/always-fail",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(2, 50, 200),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    // WD-150: 재시도 소진 문구에 마지막 원인(대상 서버 오류 503)이 담긴다
    assertThatThrownBy(() -> executor.execute(config, "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("API 호출이 2회 재시도 후에도 실패했습니다 — 마지막 오류: 대상 서버 오류(HTTP 503)");

    // 1 initial + 2 retries = 3 total
    wireMock.verify(3, getRequestedFor(urlEqualTo("/api/always-fail")));
  }

  // -------------------------------------------------------------------------
  // Test 10: dataPath not found → throws ApiCallException
  // -------------------------------------------------------------------------

  @Test
  void execute_jsonPathNotFound_throwsException() {
    wireMock.stubFor(
        get(urlEqualTo("/api/wrong-path"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"data\":{\"records\":[]}}")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/wrong-path",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.nonexistent.items", // <-- wrong path
            List.of(),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    assertThatThrownBy(() -> executor.execute(config, "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("응답에서 데이터 경로를 찾을 수 없습니다: $.nonexistent.items");
  }

  // -------------------------------------------------------------------------
  // WD-212: 데이터 경로 규칙·문구 — Python 실행기(tests/test_api_call_executor.py)가 같은 규칙과 같은 문자열을 단언한다
  // -------------------------------------------------------------------------

  private static final String WD212_JSON =
      """
      {"data":{"items":[{"id":1},{"id":2}],"empty":[],"single":{"id":3},"nul":null},"list":[{"id":1},{"id":2}]}
      """;

  private static final List<ApiCallConfig.FieldMapping> WD212_MAPPING =
      List.of(new ApiCallConfig.FieldMapping("id", "id", null, null, null, null));

  @Test
  void parseAndMap_dataPathRules_matchPythonExecutor() {
    // 빈 배열 매치는 0행 정상, 단일 객체는 1행, JSON null 은 0행(예전에는 NPE), 와일드카드 뒤가 비면 0행
    assertThat(jsonParser.parseAndMap(WD212_JSON, "$.data.items", WD212_MAPPING, null, 0))
        .hasSize(2);
    assertThat(jsonParser.parseAndMap(WD212_JSON, "$.data.empty", WD212_MAPPING, null, 0))
        .isEmpty();
    assertThat(jsonParser.parseAndMap(WD212_JSON, "$.data.single", WD212_MAPPING, null, 0))
        .containsExactly(Map.of("id", 3));
    assertThat(jsonParser.parseAndMap(WD212_JSON, "$.data.nul", WD212_MAPPING, null, 0)).isEmpty();
    assertThat(jsonParser.parseAndMap(WD212_JSON, "$.list[*]", WD212_MAPPING, null, 0)).hasSize(2);
    assertThat(jsonParser.parseAndMap(WD212_JSON, "$.list[*].zz", WD212_MAPPING, null, 0))
        .isEmpty();
  }

  @Test
  void parseAndMap_pathNotFound_andSyntaxError_areKorean() {
    for (String path : List.of("$.data.missing", "$.list[5]", "$.data.items.id", "$.missing[*]")) {
      assertThatThrownBy(() -> jsonParser.parseAndMap(WD212_JSON, path, WD212_MAPPING, null, 0))
          .isInstanceOf(ApiCallException.class)
          .hasMessage("응답에서 데이터 경로를 찾을 수 없습니다: " + path);
    }
    // 문법 오류 — 예전에는 jayway 영어 원문(InvalidPathException)이 그대로 스텝 오류가 됐다
    assertThatThrownBy(() -> jsonParser.parseAndMap(WD212_JSON, "$..", WD212_MAPPING, null, 0))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("데이터 경로(JSONPath) 형식이 올바르지 않습니다: $.. — 예: $.data.items");
  }

  // -------------------------------------------------------------------------
  // Test 11: null dataType preserves native Jackson types (Integer, Boolean, String)
  // -------------------------------------------------------------------------

  @Test
  void execute_nullDataType_preservesNativeJacksonTypes() {
    wireMock.stubFor(
        get(urlEqualTo("/api/native-types"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"items":[{"user_id":12345,"name":"Alice","active":true,"score":3.14}]}
                        """)));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/native-types",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("user_id", "user_id", null, null, null, null),
                new ApiCallConfig.FieldMapping("name", "name", null, null, null, null),
                new ApiCallConfig.FieldMapping("active", "active", null, null, null, null),
                new ApiCallConfig.FieldMapping("score", "score", null, null, null, null)),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    executor.execute(config, "native_table", null, "APPEND", null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<Map<String, Object>>> rowsCaptor = ArgumentCaptor.forClass(List.class);
    verify(dataTableRowService).insertBatch(eq("native_table"), anyList(), rowsCaptor.capture());

    Map<String, Object> row = rowsCaptor.getValue().get(0);
    // Integer values must remain Integer (not String "12345")
    assertThat(row.get("user_id")).isInstanceOf(Integer.class);
    assertThat(row.get("user_id")).isEqualTo(12345);
    // String values stay as String
    assertThat(row.get("name")).isEqualTo("Alice");
    // Boolean values must remain Boolean (not String "true")
    assertThat(row.get("active")).isInstanceOf(Boolean.class);
    assertThat(row.get("active")).isEqualTo(true);
    // Double values must remain Double (not String "3.14")
    assertThat(row.get("score")).isInstanceOf(Double.class);
    assertThat(row.get("score")).isEqualTo(3.14);
  }

  // -------------------------------------------------------------------------
  // Test 11b: columnTypeMap overrides mapping.dataType — metadata-based conversion
  // -------------------------------------------------------------------------

  @Test
  void execute_columnTypeMap_convertsBasedOnDatasetMetadata() {
    wireMock.stubFor(
        get(urlEqualTo("/api/typed"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"items":[{"user_id":"999","name":"Bob","active":"true","score":"2.5"}]}
                        """)));

    // Field mappings have no dataType (simulating new frontend behavior)
    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/typed",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("user_id", "user_id", null, null, null, null),
                new ApiCallConfig.FieldMapping("name", "name", null, null, null, null),
                new ApiCallConfig.FieldMapping("active", "active", null, null, null, null),
                new ApiCallConfig.FieldMapping("score", "score", null, null, null, null)),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    // Column type map from dataset metadata
    Map<String, String> columnTypeMap =
        Map.of(
            "user_id", "INTEGER",
            "name", "TEXT",
            "active", "BOOLEAN",
            "score", "DECIMAL");

    executor.execute(config, "typed_table", null, "APPEND", columnTypeMap);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<Map<String, Object>>> rowsCaptor = ArgumentCaptor.forClass(List.class);
    verify(dataTableRowService).insertBatch(eq("typed_table"), anyList(), rowsCaptor.capture());

    Map<String, Object> row = rowsCaptor.getValue().get(0);
    // String "999" must be converted to Long via INTEGER type from metadata
    assertThat(row.get("user_id")).isEqualTo(999L);
    assertThat(row.get("name")).isEqualTo("Bob");
    assertThat(row.get("active")).isEqualTo(true);
    assertThat(row.get("score")).isEqualTo(new java.math.BigDecimal("2.5"));
  }

  // -------------------------------------------------------------------------
  // Test 12: REPLACE strategy — uses temp-table swap, not truncate
  // -------------------------------------------------------------------------

  @Test
  void execute_replaceStrategy_insertsTempTableAndSwaps() {
    wireMock.stubFor(
        get(urlEqualTo("/api/replace"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        """
                        {"items":[{"name":"NewA","age":10},{"name":"NewB","age":20}]}
                        """)));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/replace",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
                new ApiCallConfig.FieldMapping("age", "age", "INTEGER", null, null, null)),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    // 이번 실행 전용 임시 테이블 이름(WD-151) — 실행기는 이 이름을 적재·마무리에 그대로 써야 한다(다시 계산하면 다른 실행의 것과 섞인다).
    String runTemp = DataTableService.newTempTableName("rep_table");
    when(dataTableService.createTempTable("rep_table")).thenReturn(runTemp);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(config, "rep_table", null, "REPLACE", null);

    assertThat(result.totalRows()).isEqualTo(2);

    // Must create the temp table first
    verify(dataTableService).createTempTable("rep_table");

    // Rows must be inserted into this run's temp table, not the original
    verify(dataTableRowService).insertTempBatch(eq(runTemp), anyList(), anyList(), isNull());
    verify(dataTableRowService, never()).insertBatch(eq("rep_table"), anyList(), anyList());

    // On success, swap must be called
    // 스왑 여부의 판단은 DataTableService.finishReplace 가 단독으로 갖는다(#685) — 여기서는
    // 적재된 행 수가 그대로 전달되는지만 본다. API 가 0행을 돌려줘도 원본이 지워지지 않는 것은
    // finishReplace 의 책임이고 DataTableServiceTest 가 본다.
    verify(dataTableService).finishReplace("rep_table", runTemp, 2L);
    // WD-666: 임시 테이블 쓰기는 잠그지 않고, 출력에 닿는 맞바꿈만 출력 테이블 잠금 안에서 한다.
    verify(writeLock, times(1)).writeToOutput(eq("rep_table"), any(Runnable.class));
    verify(writeLock, never()).writeToOutput(eq(runTemp), any(Runnable.class));

    // dropTempTable must NOT be called on success
    verify(dataTableService, never()).dropTempTable(any(), any());

    // truncateTable must never be called (old behaviour is gone)
    verify(dataTableRowService, never()).truncateTable(any());
  }

  // -------------------------------------------------------------------------
  // Test 12: REPLACE strategy — drops temp table on API failure
  // -------------------------------------------------------------------------

  @Test
  void execute_replaceStrategy_dropsTempTableOnFailure() {
    // API returns 503 — non-retryable after 0 retries configured
    wireMock.stubFor(
        get(urlEqualTo("/api/replace-fail"))
            .willReturn(aResponse().withStatus(503).withBody("Service Unavailable")));

    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/replace-fail",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    // 실패 정리는 이번 실행이 만든 임시 테이블만 지운다(WD-151) — 같은 출력에 적재 중인 다른 실행의 것은 이름이 달라 닿지 않는다.
    String runTemp = DataTableService.newTempTableName("rep_fail_table");
    when(dataTableService.createTempTable("rep_fail_table")).thenReturn(runTemp);

    assertThatThrownBy(() -> executor.execute(config, "rep_fail_table", null, "REPLACE", null))
        .isInstanceOf(ApiCallException.class);

    // Temp table must be created and then dropped on failure
    verify(dataTableService).createTempTable("rep_fail_table");
    verify(dataTableService).dropTempTable("rep_fail_table", runTemp);

    // swap must NOT be called
    verify(dataTableService, never()).swapTable(any(), any());
  }

  // -------------------------------------------------------------------------
  // WD-431: 값 변환 실패는 행을 건너뛰지 않고 스텝을 실패시킨다
  // -------------------------------------------------------------------------

  /**
   * REPLACE + 페이지네이션에서 둘째 페이지의 값이 컬럼 타입으로 바뀌지 않으면 스텝이 실패하고(예전엔 그 행만 건너뛰고 「완료」), 임시 테이블을 버려 맞바꾸지 않는다
   * — 기존 데이터가 남는다. 행 번호는 페이지를 넘어 이어 센다(둘째 페이지 첫 행 = 3번째).
   */
  @Test
  void execute_replace_conversionErrorOnLaterPage_failsAndDropsTempTable() {
    wireMock.stubFor(
        get(urlPathEqualTo("/api/conv"))
            .withQueryParam("offset", equalTo("0"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"items\":[{\"name\":\"A\",\"age\":1},{\"name\":\"B\",\"age\":2}]}")));
    wireMock.stubFor(
        get(urlPathEqualTo("/api/conv"))
            .withQueryParam("offset", equalTo("2"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"items\":[{\"name\":\"C\",\"age\":\"not-a-number\"},{\"name\":\"D\",\"age\":4}]}")));
    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/api/conv",
            "GET",
            null,
            null,
            null,
            "JSON",
            "$.items",
            List.of(
                new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null),
                new ApiCallConfig.FieldMapping("age", "age_col", "INTEGER", null, null, null)),
            "UTC",
            new ApiCallConfig.PaginationConfig("OFFSET", 2, "offset", "limit", null),
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);
    String runTemp = DataTableService.newTempTableName("conv_table");
    when(dataTableService.createTempTable("conv_table")).thenReturn(runTemp);

    assertThatThrownBy(() -> executor.execute(config, "conv_table", null, "REPLACE", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(
            "응답 데이터의 3번째 행 'age' 필드 값 'not-a-number' 을(를) 'age_col' 컬럼의 정수(INTEGER)로 변환할 수 없습니다"
                + " — 필드 매핑의 타입·형식을 확인하세요");

    verify(dataTableService).dropTempTable("conv_table", runTemp);
    verify(dataTableService, never()).finishReplace(anyString(), anyString(), anyLong());
  }

  /** 정수·소수·날짜·일시 변환 실패는 ApiCallException(행 건너뛰기 아님) — 행 번호는 1부터, 값은 Python str() 표기로 50자에서 자른다. */
  @Test
  void parseAndMap_conversionErrors_failWithKoreanMessage() {
    assertThatThrownBy(() -> parseOne("DECIMAL", "\"1,2x\""))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(
            "응답 데이터의 1번째 행 'v' 필드 값 '1,2x' 을(를) 'c' 컬럼의 소수(DECIMAL)로 변환할 수 없습니다"
                + " — 필드 매핑의 타입·형식을 확인하세요");
    assertThatThrownBy(() -> parseOne("DATE", "\"2024-13-40\""))
        .hasMessageContaining("'2024-13-40' 을(를) 'c' 컬럼의 날짜(DATE)로 변환할 수 없습니다");
    assertThatThrownBy(() -> parseOne("TIMESTAMP", "\"nope\""))
        .hasMessageContaining("'nope' 을(를) 'c' 컬럼의 날짜시간(TIMESTAMP)으로 변환할 수 없습니다");
    assertThatThrownBy(() -> parseOne("INTEGER", "true")).hasMessageContaining("필드 값 'True' 을(를)");
    String longValue = "y".repeat(60);
    assertThatThrownBy(() -> parseOne("INTEGER", "\"" + longValue + "\""))
        .hasMessageContaining("필드 값 '" + "y".repeat(50) + "…' 을(를)");
  }

  /** 불리언은 true/false/1/0/yes/no·JSON 불리언·숫자 1/0 만 받는다 — 'Y'·'예' 는 거짓이 아니라 실패. 빈 문자열·null 은 NULL. */
  @Test
  void parseAndMap_boolean_strictTokens_blankIsNull() {
    assertThat(parseOne("BOOLEAN", "\"yes\"")).isEqualTo(true);
    assertThat(parseOne("BOOLEAN", "\"FALSE\"")).isEqualTo(false);
    assertThat(parseOne("BOOLEAN", "\"0\"")).isEqualTo(false);
    assertThat(parseOne("BOOLEAN", "\"no\"")).isEqualTo(false);
    assertThat(parseOne("BOOLEAN", "true")).isEqualTo(true);
    assertThat(parseOne("BOOLEAN", "1")).isEqualTo(true);
    assertThat(parseOne("BOOLEAN", "0")).isEqualTo(false);
    assertThat(parseOne("BOOLEAN", "\"\"")).isNull();
    assertThat(parseOne("BOOLEAN", "null")).isNull();
    assertThat(parseOne("INTEGER", "\" \"")).isNull();
    assertThatThrownBy(() -> parseOne("BOOLEAN", "\"Y\""))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(
            "응답 데이터의 1번째 행 'v' 필드 값 'Y' 을(를) 'c' 컬럼의 참/거짓(BOOLEAN)으로 변환할 수 없습니다"
                + "(허용 값: true/false/1/0/yes/no) — 필드 매핑의 타입·형식을 확인하세요");
    assertThatThrownBy(() -> parseOne("BOOLEAN", "\"예\"")).isInstanceOf(ApiCallException.class);
  }

  /**
   * WD-431: INTEGER 는 정수 값인 실수 표기(3.0·"3.0"·1e2)를 받고, 소수부(1.5)·64비트 범위 밖(1e20)은 변환 실패다 — 예전엔
   * longValue() 로 1.5 → 1 처럼 조용히 잘랐다.
   */
  @Test
  void parseAndMap_integer_acceptsIntegralFloats_rejectsFractionAndOverflow() {
    assertThat(parseOne("INTEGER", "3.0")).isEqualTo(3L);
    assertThat(parseOne("INTEGER", "\"3.0\"")).isEqualTo(3L);
    assertThat(parseOne("INTEGER", "1e2")).isEqualTo(100L);
    assertThat(parseOne("INTEGER", "\" 7 \"")).isEqualTo(7L);
    assertThatThrownBy(() -> parseOne("INTEGER", "1.5"))
        .isInstanceOf(ApiCallException.class)
        .hasMessageContaining("필드 값 '1.5' 을(를) 'c' 컬럼의 정수(INTEGER)로 변환할 수 없습니다");
    assertThatThrownBy(() -> parseOne("INTEGER", "1e20"))
        .hasMessageContaining("필드 값 '1e+20' 을(를) 'c' 컬럼의 정수(INTEGER)로");
    assertThatThrownBy(() -> parseOne("INTEGER", "\"9223372036854775808\""))
        .isInstanceOf(ApiCallException.class);
  }

  /** WD-431: 행 번호는 객체가 아닌 원소도 센다 — Python 실행기와 같은 번호. */
  @Test
  void parseAndMap_rowNumberCountsNonObjectItems() {
    assertThatThrownBy(
            () ->
                jsonParser.parseAndMap(
                    "{\"d\":[{\"v\":1},\"junk\",{\"v\":\"x\"}]}",
                    "$.d",
                    List.of(new ApiCallConfig.FieldMapping("v", "c", "INTEGER", null, null, null)),
                    null,
                    0))
        .hasMessageStartingWith("응답 데이터의 3번째 행 'v' 필드 값 'x'");
  }

  /**
   * WD-431: 매핑 설정 오류(잘못된 날짜 형식 패턴·시간대)는 값 변환 실패가 아니라 설정 오류 문구다 — 예전엔 행이 모두 건너뛰어져 0행 완료였다. Python
   * 실행기와 같은 문장이다.
   */
  @Test
  void parseAndMap_badDateFormatOrTimezone_isConfigError() {
    assertThatThrownBy(
            () ->
                jsonParser.parseAndMap(
                    "{\"d\":[{\"when\":\"2024-01-01\"}]}",
                    "$.d",
                    List.of(new ApiCallConfig.FieldMapping("when", "c", "DATE", "bbb", null, null)),
                    null,
                    0))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("'when' 필드 매핑의 날짜 형식 'bbb' 이(가) 올바르지 않습니다 — 필드 매핑 설정을 확인하세요");
    assertThatThrownBy(
            () ->
                jsonParser.parseAndMap(
                    "{\"d\":[{\"ts\":\"2024-01-01T00:00:00\"}]}",
                    "$.d",
                    List.of(
                        new ApiCallConfig.FieldMapping(
                            "ts", "c", "TIMESTAMP", null, null, "Mars/Phobos")),
                    null,
                    0))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("'ts' 필드 매핑의 시간대 'Mars/Phobos' 이(가) 올바르지 않습니다 — 필드 매핑 설정을 확인하세요");
  }

  /** {"d":[{"v": json}]} 를 v→c(dtype) 매핑으로 파싱해 c 값 하나를 돌려준다. */
  private Object parseOne(String dtype, String json) {
    List<Map<String, Object>> rows =
        jsonParser.parseAndMap(
            "{\"d\":[{\"v\":" + json + "}]}",
            "$.d",
            List.of(new ApiCallConfig.FieldMapping("v", "c", dtype, null, null, null)),
            null,
            0);
    assertThat(rows).hasSize(1);
    return rows.get(0).get("c");
  }

  // -------------------------------------------------------------------------
  // WD-150: 재시도 판정·한국어 원인 문구·쿼리 키 비노출
  // -------------------------------------------------------------------------

  /** 재시도·시간 제한만 바꾼 단순 GET 설정. */
  private ApiCallConfig retryConfig(String url, int maxRetries, int timeoutMs) {
    return new ApiCallConfig(
        url,
        "GET",
        null,
        null,
        null,
        "JSON",
        "$.items",
        List.of(new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null)),
        "UTC",
        null,
        new ApiCallConfig.RetryConfig(maxRetries, 10, 20),
        timeoutMs,
        60000,
        100,
        null,
        null,
        null,
        null);
  }

  /** 405 처럼 고쳐지지 않는 4xx 는 재시도하지 않는다 — 예전에는 400/401/403/404 만 즉시 실패라 405 를 N회 재시도했다. */
  @Test
  void execute_405_failsImmediatelyWithoutRetry() {
    wireMock.stubFor(get(urlEqualTo("/api/method")).willReturn(aResponse().withStatus(405)));

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/api/method", 3, 5000), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("허용되지 않는 요청 방식입니다(HTTP 405) — GET/POST 설정을 확인하세요");

    wireMock.verify(1, getRequestedFor(urlEqualTo("/api/method")));
  }

  /** 429(Too Many Requests)는 재시도한다. */
  @Test
  void execute_429_retriesThenSucceeds() {
    wireMock.stubFor(
        get(urlEqualTo("/api/rate"))
            .inScenario("rate")
            .whenScenarioStateIs("Started")
            .willReturn(aResponse().withStatus(429))
            .willSetStateTo("ok"));
    wireMock.stubFor(
        get(urlEqualTo("/api/rate"))
            .inScenario("rate")
            .whenScenarioStateIs("ok")
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"A\"}]}")));

    ApiCallExecutor.ApiCallResult result =
        executor.execute(retryConfig(baseUrl() + "/api/rate", 2, 5000), "t", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(1);
    wireMock.verify(2, getRequestedFor(urlEqualTo("/api/rate")));
  }

  /** 429 가 계속되면 재시도 소진 문구에 429 안내가 원인으로 담긴다. */
  @Test
  void execute_429_exhaustedMessageIncludesCause() {
    wireMock.stubFor(get(urlEqualTo("/api/rate-always")).willReturn(aResponse().withStatus(429)));

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/api/rate-always", 1, 5000),
                    "t",
                    null,
                    "APPEND",
                    null))
        .isInstanceOf(ApiCallException.class)
        .hasMessageContaining("1회 재시도 후에도 실패했습니다 — 마지막 오류: ")
        .hasMessageContaining("(HTTP 429)");
    wireMock.verify(2, getRequestedFor(urlEqualTo("/api/rate-always")));
  }

  /** 타임아웃은 재시도하고, 소진 문구에 「응답 시간 초과(N초)」 원인이 담긴다(예전: 「API call failed after N retries」만). */
  @Test
  void execute_timeout_retriesAndMessageIncludesCause() {
    wireMock.stubFor(
        get(urlEqualTo("/api/slow"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withFixedDelay(1500)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/api/slow", 1, 300), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("API 호출이 1회 재시도 후에도 실패했습니다 — 마지막 오류: 응답 시간 초과(0.3초) — 대상 서버 상태나 시간 제한을 확인하세요");
    wireMock.verify(2, getRequestedFor(urlEqualTo("/api/slow")));
  }

  /** 연결 거부도 재시도하고, 소진 문구에 원인이 담긴다. */
  @Test
  void execute_connectionRefused_retriesAndMessageIncludesCause() throws Exception {
    // 특권 포트 1 — 임시 포트 범위가 아니라 남이 다시 잡을 일이 없어 거부가 확실하다(WD-685: 방금 닫은 포트는 부하 중 재사용돼 간헐 실패)
    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig("http://127.0.0.1:1/api", 1, 5000), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("API 호출이 1회 재시도 후에도 실패했습니다 — 마지막 오류: 연결이 거부되었습니다 — 주소·포트와 서버 실행 여부를 확인하세요");
  }

  /** 401 문구에 query 로 붙인 API 키가 남지 않는다 — 예전 「Authentication failed (401): <requestUri>」는 키를 담았다. */
  @Test
  void execute_401_withQueryApiKey_messageHasNoSecret() {
    wireMock.stubFor(
        get(urlPathEqualTo("/api/keyed")).willReturn(aResponse().withStatus(401).withBody("no")));

    Map<String, String> auth =
        Map.of(
            "authType", "API_KEY",
            "placement", "query",
            "paramName", "serviceKey",
            "apiKey", "SECRET123");

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/api/keyed", 2, 5000), "t", auth, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("인증에 실패했습니다(HTTP 401) — API 키·토큰 설정을 확인하세요")
        .message()
        .doesNotContain("SECRET123")
        .doesNotContain("?");

    // 키는 실제로 쿼리로 보냈다(문구에서만 빠진 것) + 401 은 재시도하지 않는다
    wireMock.verify(
        1,
        getRequestedFor(urlPathEqualTo("/api/keyed"))
            .withQueryParam("serviceKey", equalTo("SECRET123")));
  }

  /** 리다이렉트 대상이 내부망이면 재시도하지 않고 한국어 차단 문구로 즉시 실패한다(예전: SsrfException 을 재시도). */
  @Test
  void execute_redirectToLoopback_failsImmediatelyWithKoreanMessage() {
    // 최초 URL(WireMock)만 검증을 건너뛰고 리다이렉트 대상은 실제 가드로 검증한다.
    SsrfProtectionService realGuardForRedirects =
        new SsrfProtectionService() {
          @Override
          public void validateUrl(String url) {
            if (!url.startsWith(baseUrl())) {
              super.validateUrl(url);
            }
          }
        };
    ApiCallExecutor redirectingExecutor =
        new ApiCallExecutor(
            realGuardForRedirects,
            jsonParser,
            paginationHandler,
            dataTableService,
            dataTableRowService,
            WebClient.builder(),
            com.smartfirehub.support.PassThroughWriteLock.create(),
            ALLOW_LOOPBACK_CONNECT);
    wireMock.stubFor(
        get(urlEqualTo("/api/redirect"))
            .willReturn(
                aResponse().withStatus(302).withHeader("Location", "http://127.0.0.1:1/meta")));

    assertThatThrownBy(
            () ->
                redirectingExecutor.execute(
                    retryConfig(baseUrl() + "/api/redirect", 2, 5000), "t", null, "APPEND", null))
        .isInstanceOf(SsrfException.class)
        .hasMessage("내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.1");
    wireMock.verify(1, getRequestedFor(urlEqualTo("/api/redirect")));
  }

  /**
   * 리다이렉트 대상이 비표준 숫자 IPv4 표기(0177.0.0.1)면 리다이렉트 전용 문구로 즉시 실패한다(WD-1309 리뷰 후속) — 사용자가 적은 주소가 아니므로
   * 「고쳐 적으라」는 입력용 문구가 나오면 안 된다. 다음 홉은 보내지 않는다.
   */
  @Test
  void execute_redirectToNonCanonicalIpv4_failsWithRedirectMessage() {
    // 최초 URL(WireMock)은 통과시키고, 그 밖의 주소가 validateUrl 까지 오면 테스트를 깨뜨린다 — 리다이렉트 대상은
    // RedirectFollower 가 validateUrl 전에 먼저 거부해야 한다.
    SsrfProtectionService skipAll =
        new SsrfProtectionService() {
          @Override
          public void validateUrl(String url) {
            if (!url.startsWith(baseUrl())) {
              throw new AssertionError("리다이렉트 대상이 validateUrl 까지 가면 안 된다: " + url);
            }
          }
        };
    ApiCallExecutor redirectingExecutor =
        new ApiCallExecutor(
            skipAll,
            jsonParser,
            paginationHandler,
            dataTableService,
            dataTableRowService,
            WebClient.builder(),
            com.smartfirehub.support.PassThroughWriteLock.create(),
            ALLOW_LOOPBACK_CONNECT);
    wireMock.stubFor(
        get(urlEqualTo("/api/redirect-octal"))
            .willReturn(
                aResponse().withStatus(302).withHeader("Location", "http://0177.0.0.1:1/meta")));

    assertThatThrownBy(
            () ->
                redirectingExecutor.execute(
                    retryConfig(baseUrl() + "/api/redirect-octal", 2, 5000),
                    "t",
                    null,
                    "APPEND",
                    null))
        .isInstanceOf(SsrfException.class)
        .hasMessage(SsrfProtectionService.nonCanonicalIpv4RedirectMessage("0177.0.0.1"));
    wireMock.verify(1, getRequestedFor(urlEqualTo("/api/redirect-octal")));
  }

  /**
   * DNS 재바인딩(WD-613) — 사전 검사(validateUrl) 때는 공인 IP 였던 호스트가 접속 때 루프백으로 풀리면, 접속 시점 해석기가 막아 요청이 나가지 않고
   * 사전 검사와 같은 차단 문구의 SsrfException 으로 즉시 실패한다(재시도해 「N회 재시도 후 실패」 문구로 묻히지 않는다).
   */
  @Test
  void execute_dnsRebindingToLoopbackAfterPreCheck_blockedAtConnectTime() {
    // 검사 시점: 공격자 DNS 가 공인 IP 를 준 상황 — 실제 판정 로직으로 공인 IP 를 검사해 통과시킨다.
    SsrfProtectionService preCheckSeesPublicIp =
        new SsrfProtectionService() {
          @Override
          public void validateUrl(String url) {
            validateResolvedAddress(FakeDnsResolverGroup.ip("8.8.8.8"));
          }
        };
    // 접속 시점: 같은 이름이 루프백(WireMock 이 뜬 곳)으로 풀린다.
    FakeDnsResolverGroup dns =
        new FakeDnsResolverGroup().answer("rebind.test", FakeDnsResolverGroup.ips("127.0.0.1"));
    ApiCallExecutor rebindingExecutor =
        new ApiCallExecutor(
            preCheckSeesPublicIp,
            jsonParser,
            paginationHandler,
            dataTableService,
            dataTableRowService,
            WebClient.builder(),
            writeLock,
            new SsrfSafeHttpClientFactory(dns, preCheckSeesPublicIp::validateResolvedAddress));
    wireMock.stubFor(get(urlPathEqualTo("/api/internal")).willReturn(okJson("{\"items\":[]}")));

    assertThatThrownBy(
            () ->
                rebindingExecutor.execute(
                    retryConfig("http://rebind.test:" + wireMock.port() + "/api/internal", 2, 5000),
                    "t",
                    null,
                    "APPEND",
                    null))
        .isInstanceOf(SsrfException.class)
        .hasMessage("내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.1");
    assertThat(dns.queries()).isPositive();
    wireMock.verify(0, anyRequestedFor(anyUrl()));
  }

  /**
   * 리다이렉트 홉의 DNS 재바인딩(WD-613 × WD-693) — 홉마다 하는 사전 검사(validateUrl)는 통과했지만 리다이렉트 대상 호스트가 접속 때 내부 주소로
   * 풀리면, RedirectFollower 의 클라이언트도 접속 시점 해석기를 거치므로 그 홉은 나가지 않는다. 사전 검사와 같은 차단 문구의 SsrfException 으로
   * 즉시 실패하고(재시도 대상으로 감싸지 않는다) 첫 요청만 한 번 나간다.
   */
  @Test
  void execute_dnsRebindingOnRedirectHop_blockedAtConnectTime() {
    // 사전 검사는 모든 주소를 통과시킨다 — 리다이렉트 대상도 검사 때는 공인 IP 였던 상황.
    SsrfProtectionService preCheckPasses =
        new SsrfProtectionService() {
          @Override
          public void validateUrl(String url) {
            // 통과
          }
        };
    // 첫 요청 호스트는 WireMock(127.0.0.1)로, 리다이렉트 대상은 접속 때 127.0.0.2 로 풀린다.
    FakeDnsResolverGroup dns =
        new FakeDnsResolverGroup()
            .answer("origin.test", FakeDnsResolverGroup.ips("127.0.0.1"))
            .answer("rebind.test", FakeDnsResolverGroup.ips("127.0.0.2"));
    // 접속 시점 정책: 127.0.0.2 만 막는다(첫 홉의 WireMock 접속은 허용).
    SsrfGuardedAddressResolverGroup.AddressPolicy blockRebound =
        address -> {
          if ("127.0.0.2".equals(address.getHostAddress())) {
            throw new SsrfException("내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.2");
          }
        };
    ApiCallExecutor rebindingExecutor =
        new ApiCallExecutor(
            preCheckPasses,
            jsonParser,
            paginationHandler,
            dataTableService,
            dataTableRowService,
            WebClient.builder(),
            writeLock,
            new SsrfSafeHttpClientFactory(dns, blockRebound));
    int port = wireMock.port();
    stubRedirect("/r613/start", "http://rebind.test:" + port + "/r613/internal");
    wireMock.stubFor(get(urlPathEqualTo("/r613/internal")).willReturn(okJson("{\"items\":[]}")));

    assertThatThrownBy(
            () ->
                rebindingExecutor.execute(
                    retryConfig("http://origin.test:" + port + "/r613/start", 2, 5000),
                    "t",
                    null,
                    "APPEND",
                    null))
        .isInstanceOf(SsrfException.class)
        .hasMessage("내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.2");
    // 재시도하지 않았고(첫 요청 한 번), 막힌 홉은 나가지 않았다.
    wireMock.verify(1, getRequestedFor(urlEqualTo("/r613/start")));
    wireMock.verify(0, getRequestedFor(urlPathEqualTo("/r613/internal")));
  }

  /** 응답 크기 초과 문구도 한국어이고, URL(쿼리 포함 가능)을 담지 않는다. */
  @Test
  void execute_responseTooLarge_koreanMessage() {
    String big = "{\"items\":[{\"name\":\"" + "x".repeat(1_200_000) + "\"}]}";
    wireMock.stubFor(
        get(urlPathEqualTo("/api/big"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(big)));
    ApiCallConfig base = retryConfig(baseUrl() + "/api/big?serviceKey=SECRET123", 2, 5000);
    ApiCallConfig oneMb =
        new ApiCallConfig(
            base.url(),
            base.method(),
            null,
            null,
            null,
            base.responseFormat(),
            base.dataPath(),
            base.fieldMappings(),
            base.sourceTimezone(),
            null,
            base.retry(),
            base.timeoutMs(),
            base.maxDurationMs(),
            1,
            null,
            null,
            null,
            null);

    assertThatThrownBy(() -> executor.execute(oneMb, "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("응답 크기가 제한(1MB)을 넘었습니다 — 응답 크기 제한을 늘리거나 페이지 크기를 줄이세요");
    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/api/big")));
  }

  /** JSON 이 아닌 200 응답(HTML 오류 페이지 등) — Python 실행기와 같은 안내, 재시도하지 않는다. */
  @Test
  void execute_nonJsonResponse_koreanMessage() {
    wireMock.stubFor(
        get(urlEqualTo("/api/html"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "text/html")
                    .withBody("<html><body>Service temporarily unavailable</body></html>")));

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/api/html", 2, 5000), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.notJson());
    wireMock.verify(1, getRequestedFor(urlEqualTo("/api/html")));
  }

  // -------------------------------------------------------------------------
  // WD-647: Python 실행기와 같은 대체 키·빈 헤더 이름 — 검사만 통과하고 빈 헤더가 나가면 안 된다
  // -------------------------------------------------------------------------

  /** 헤더 이름이 빈 문자열이면 기본 헤더(X-API-Key)로 보낸다 — 예전에는 이름 없는 헤더를 만들려 했다. */
  @Test
  void execute_apiKeyHeaderAuthWithBlankHeaderName_sendsDefaultHeader() {
    stubEmptyItems("/api/blank-header");

    executor.execute(
        simpleGetConfig("/api/blank-header"),
        "t",
        Map.of("authType", "API_KEY", "placement", "header", "headerName", "", "apiKey", "k647"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/blank-header")).withHeader("X-API-Key", equalTo("k647")));
  }

  /** 인라인 BEARER 의 {@code value}(AI 에이전트 create_pipeline 형식)도 토큰으로 보낸다. */
  @Test
  void execute_inlineBearerValueKey_sendsAuthorizationHeader() {
    stubEmptyItems("/api/bearer-value");

    executor.execute(
        simpleGetConfig("/api/bearer-value"),
        "t",
        Map.of("authType", "BEARER", "value", "abc"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/bearer-value"))
            .withHeader("Authorization", equalTo("Bearer abc")));
  }

  /** 인라인 API_KEY 의 key_value·key_name(헤더)도 Python 실행기처럼 보낸다. */
  @Test
  void execute_inlineApiKeyKeyValueAndKeyName_sendsHeader() {
    stubEmptyItems("/api/key-value");

    executor.execute(
        simpleGetConfig("/api/key-value"),
        "t",
        Map.of("authType", "API_KEY", "key_name", "X-Alt", "key_value", "kv647"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/key-value")).withHeader("X-Alt", equalTo("kv647")));
  }

  /** 쿼리 인증도 value 키를 보낸다 — 실행 로그엔 키가 없다. */
  @Test
  void execute_inlineQueryAuthValueKey_sendsKey_logHasNoKey() {
    stubEmptyItems("/api/q647");
    String key = "ValueKey0000647";

    ApiCallExecutor.ApiCallResult result =
        executor.execute(
            simpleGetConfig("/api/q647"),
            "t",
            Map.of("authType", "API_KEY", "placement", "query", "paramName", "svc", "value", key),
            "APPEND",
            null);

    assertThat(receivedUrls("/api/q647")).containsExactly("/api/q647?svc=" + key);
    assertThat(result.log()).doesNotContain(key);
  }

  /** WD-647 코드리뷰 — 검사가 정리한 토큰(「Bearer 」 접두어·앞뒤 공백 뗌)을 그대로 보낸다. 「Bearer Bearer abc」 가 나가면 안 된다. */
  @Test
  void execute_inlineBearerValueWithPrefix_sendsNormalizedToken() {
    stubEmptyItems("/api/bearer-prefix");

    executor.execute(
        simpleGetConfig("/api/bearer-prefix"),
        "t",
        Map.of("authType", "BEARER", "value", " Bearer abc647 "),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlEqualTo("/api/bearer-prefix"))
            .withHeader("Authorization", equalTo("Bearer abc647")));
  }

  // -------------------------------------------------------------------------
  // WD-657: 다른 출처 리다이렉트에 인증을 떼고, 실행기도 저장 연결과 함께 인증을 푼다
  // -------------------------------------------------------------------------

  /** 같은 WireMock 을 다른 출처(호스트가 다름)로 가리키는 주소 — localhost 와 127.0.0.1 은 출처가 다르다. */
  private String otherOrigin() {
    return "http://127.0.0.1:" + wireMock.port();
  }

  /** path 에서 Location 으로 302 하는 스텁. */
  private static void stubRedirect(String path, String location) {
    wireMock.stubFor(
        get(urlPathEqualTo(path))
            .willReturn(aResponse().withStatus(302).withHeader("Location", location)));
  }

  /** 다른 출처로 3xx 하면 Bearer 헤더와 같은 이름의 사용자 헤더를 떼고 따라간다 — 리다이렉트 자체는 따른다. */
  @Test
  void execute_crossOriginRedirect_dropsAuthorizationHeader() {
    stubRedirect("/r657/start", otherOrigin() + "/r657/other");
    stubEmptyItems("/r657/other");

    executor.execute(
        simpleGetConfig("/r657/start"),
        "t",
        Map.of("authType", "BEARER", "token", "CrossTok657"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/start"))
            .withHeader("Authorization", equalTo("Bearer CrossTok657")));
    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/other"))
            .withHeader("Host", equalTo("127.0.0.1:" + wireMock.port()))
            .withoutHeader("Authorization"));
  }

  /** 다른 출처로 가면 API 키 헤더도, Location 이 되울려 담아 온 쿼리 인증 키도 보내지 않는다. 다른 쿼리는 그대로다. */
  @Test
  void execute_crossOriginRedirect_dropsApiKeyHeaderAndQueryKey() {
    stubRedirect("/r657/hk", otherOrigin() + "/r657/hk-other");
    stubEmptyItems("/r657/hk-other");
    stubRedirect("/r657/qk", otherOrigin() + "/r657/qk-other?serviceKey=QryKey657&x=1");
    stubEmptyItems("/r657/qk-other");

    executor.execute(
        simpleGetConfig("/r657/hk"),
        "t",
        Map.of("authType", "API_KEY", "headerName", "X-Key", "apiKey", "HdrKey657"),
        "APPEND",
        null);
    executor.execute(simpleGetConfig("/r657/qk"), "t", queryAuth("QryKey657"), "APPEND", null);

    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/hk")).withHeader("X-Key", equalTo("HdrKey657")));
    wireMock.verify(getRequestedFor(urlPathEqualTo("/r657/hk-other")).withoutHeader("X-Key"));
    assertThat(receivedUrls("/r657/qk")).containsExactly("/r657/qk?serviceKey=QryKey657");
    assertThat(receivedUrls("/r657/qk-other")).containsExactly("/r657/qk-other?x=1");
  }

  /** 같은 출처(기본 포트가 아닌 같은 포트·같은 호스트)로 3xx 하면 지금처럼 인증을 붙인다. */
  @Test
  void execute_sameOriginRedirect_keepsAuth() {
    stubRedirect("/r657/same", baseUrl() + "/r657/same-next");
    stubEmptyItems("/r657/same-next");

    executor.execute(
        simpleGetConfig("/r657/same"),
        "t",
        Map.of("authType", "BEARER", "token", "SameTok657"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/same-next"))
            .withHeader("Authorization", equalTo("Bearer SameTok657")));
  }

  /** A→B→A — 판단 기준은 처음 요청 출처라 B 에는 떼고, 다시 A 로 올 때는 붙인다. */
  @Test
  void execute_redirectAtoBtoA_usesOriginalOrigin() {
    stubRedirect("/r657/a1", otherOrigin() + "/r657/b");
    stubRedirect("/r657/b", baseUrl() + "/r657/a2");
    stubEmptyItems("/r657/a2");

    executor.execute(
        simpleGetConfig("/r657/a1"),
        "t",
        Map.of("authType", "BEARER", "token", "AbaTok657"),
        "APPEND",
        null);

    wireMock.verify(getRequestedFor(urlPathEqualTo("/r657/b")).withoutHeader("Authorization"));
    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/a2"))
            .withHeader("Host", equalTo("localhost:" + wireMock.port()))
            .withHeader("Authorization", equalTo("Bearer AbaTok657")));
  }

  /** URL·사용자 헤더·저장 연결·경로만 바꾼 사본 — 18개 인자 생성자를 테스트마다 다시 쓰지 않게 한 곳에 둔다. */
  private static ApiCallConfig copy(
      ApiCallConfig c, String url, Map<String, String> headers, Long connectionId, String path) {
    return new ApiCallConfig(
        url,
        c.method(),
        headers,
        c.queryParams(),
        c.body(),
        c.responseFormat(),
        c.dataPath(),
        c.fieldMappings(),
        c.sourceTimezone(),
        c.pagination(),
        c.retry(),
        c.timeoutMs(),
        c.maxDurationMs(),
        c.maxResponseSizeMb(),
        c.inlineAuth(),
        connectionId,
        path,
        c.customUrl());
  }

  /** 저장 연결 스텝 사본 — URL 을 비우고 연결 id·경로를 넣는다. */
  private static ApiCallConfig withConnectionPath(ApiCallConfig c, Long connectionId, String path) {
    return copy(c, null, c.headers(), connectionId, path);
  }

  /**
   * 실행기도 러너 검사처럼 저장 연결과 함께 인증을 푼다 — 방식은 연결의 auth_type 컬럼이다. 예전엔 Map 만 봐서, Map 에 authType 이 없으면 검사는
   * BEARER 로 통과하고 실행기는 인증 없이 보냈다.
   */
  @Test
  void execute_withConnection_resolvesAuthTypeFromConnection() {
    stubEmptyItems("/c657/items");
    ApiConnectionResponse conn =
        new ApiConnectionResponse(
            1L, "wd657", null, "BEARER", Map.of(), baseUrl(), null, null, null, null, null, 1L,
            null, null);
    // 저장 연결 스텝 — URL 은 연결의 baseUrl + path 로 만든다.
    ApiCallConfig config = withConnectionPath(simpleGetConfig("/unused"), 1L, "/c657/items");

    executor.execute(config, "t", Map.of("value", "Bearer ConnTok657"), "APPEND", null, conn);

    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/c657/items"))
            .withHeader("Authorization", equalTo("Bearer ConnTok657")));
  }

  // -------------------------------------------------------------------------
  // WD-657 리뷰: 상대 Location·A→B→A 쿼리 키 복원·자격 증명 헤더·http→https 승격
  // -------------------------------------------------------------------------

  /** 사용자 헤더만 바꾼 사본. */
  private static ApiCallConfig withHeaders(ApiCallConfig c, Map<String, String> headers) {
    return copy(c, c.url(), headers, c.apiConnectionId(), c.path());
  }

  /**
   * 상대 Location 은 지금 요청 기준 절대 주소로 먼저 풀어 주소 검사·출처 판단·다음 요청에 쓴다 — 같은 출처라 인증이 그대로 붙고, 주소 검사는 절대 주소로
   * 한다.
   */
  @Test
  void execute_relativeLocation_followedAsSameOriginAndSsrfCheckedAbsolute() {
    List<String> checked = new ArrayList<>();
    ApiCallExecutor recording =
        new ApiCallExecutor(
            new SsrfProtectionService() {
              @Override
              public void validateUrl(String url) {
                checked.add(url);
              }
            },
            jsonParser,
            paginationHandler,
            dataTableService,
            dataTableRowService,
            WebClient.builder(),
            writeLock,
            ALLOW_LOOPBACK_CONNECT);
    stubRedirect("/r657/rel", "/r657/v2/items?page=2");
    stubEmptyItems("/r657/v2/items");

    recording.execute(
        simpleGetConfig("/r657/rel"),
        "t",
        Map.of("authType", "BEARER", "token", "RelTok657"),
        "APPEND",
        null);

    assertThat(receivedUrls("/r657/v2/items")).containsExactly("/r657/v2/items?page=2");
    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/v2/items"))
            .withHeader("Authorization", equalTo("Bearer RelTok657")));
    assertThat(checked).contains(baseUrl() + "/r657/v2/items?page=2");
  }

  /** A→B→A 쿼리 인증 — B 로 갈 때 뗀 키를 처음 출처로 돌아올 때 되붙인다(헤더 인증이 다시 붙는 것과 같게). */
  @Test
  void execute_redirectAtoBtoA_queryKeyRestoredOnReturn() {
    stubRedirect("/r657/aq1", otherOrigin() + "/r657/aqb?serviceKey=AbaQry657");
    stubRedirect("/r657/aqb", baseUrl() + "/r657/aq2?p=1");
    stubEmptyItems("/r657/aq2");

    executor.execute(simpleGetConfig("/r657/aq1"), "t", queryAuth("AbaQry657"), "APPEND", null);

    assertThat(receivedUrls("/r657/aqb")).containsExactly("/r657/aqb");
    assertThat(receivedUrls("/r657/aq2")).containsExactly("/r657/aq2?p=1&serviceKey=AbaQry657");
  }

  /** 쿼리 인증이어도 사용자가 직접 넣은 Authorization·Proxy-Authorization·Cookie 는 다른 출처로 보내지 않는다. 다른 헤더는 그대로다. */
  @Test
  void execute_crossOriginRedirect_dropsUserCredentialHeaders() {
    stubRedirect("/r657/ch", otherOrigin() + "/r657/ch-other");
    stubEmptyItems("/r657/ch-other");
    Map<String, String> headers = new LinkedHashMap<>();
    headers.put("authorization", "Basic dXNlcjpwdw==");
    headers.put("Proxy-Authorization", "Basic cHJveHk=");
    headers.put("Cookie", "sid=657");
    headers.put("X-Trace", "t657");

    executor.execute(
        withHeaders(simpleGetConfig("/r657/ch"), headers),
        "t",
        queryAuth("ChKey657"),
        "APPEND",
        null);

    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/ch"))
            .withHeader("Authorization", equalTo("Basic dXNlcjpwdw==")));
    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/r657/ch-other"))
            .withoutHeader("Authorization")
            .withoutHeader("Proxy-Authorization")
            .withoutHeader("Cookie")
            .withHeader("X-Trace", equalTo("t657")));
  }

  // -------------------------------------------------------------------------
  // WD-753: 연결의 추가 인증 헤더 — 스텝 헤더와 이름이 같으면 추가 헤더만, 다른 출처 홉에는 떼기
  // -------------------------------------------------------------------------

  /** 네이버 API HUB 모양 연결 — API 키 헤더 + 키 ID 추가 헤더. */
  private ApiConnectionResponse naverHubConnection() {
    return new ApiConnectionResponse(
        1L, "wd753", null, "API_KEY", Map.of(), baseUrl(), null, null, null, null, null, 1L, null,
        null);
  }

  private static Map<String, String> naverHubAuth() {
    return Map.of(
        "placement",
        "header",
        "headerName",
        "X-NCP-APIGW-API-KEY",
        "apiKey",
        "secretkey123",
        "extraHeader:X-NCP-APIGW-API-KEY-ID",
        "keyid-4567");
  }

  /**
   * 스텝 헤더에 같은 이름(대소문자만 다름)으로 옛 키 ID 가 남아 있어도 추가 헤더 값 하나만 나간다 — 연결에 추가 헤더를 더한 뒤 같은 헤더가 두 번 나가 깨지지
   * 않게(WebClient.header 는 값을 덧붙인다).
   */
  @Test
  void execute_extraHeader_winsOverSameNamedStepHeader_sentOnce() {
    stubEmptyItems("/w753/items");
    ApiCallConfig config =
        withHeaders(
            withConnectionPath(simpleGetConfig("/unused"), 1L, "/w753/items"),
            Map.of("x-ncp-apigw-api-key-id", "old-step-id"));

    executor.execute(config, "t", naverHubAuth(), "APPEND", null, naverHubConnection());

    List<LoggedRequest> requests = wireMock.findAll(getRequestedFor(urlPathEqualTo("/w753/items")));
    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).header("X-NCP-APIGW-API-KEY-ID").values())
        .containsExactly("keyid-4567");
    assertThat(requests.get(0).header("X-NCP-APIGW-API-KEY").values())
        .containsExactly("secretkey123");
  }

  /** 다른 출처로 3xx 하면 추가 헤더(와 같은 이름의 스텝 헤더)도 떼고 따라간다 — 추가 헤더도 자격 증명이다. */
  @Test
  void execute_crossOriginRedirect_dropsExtraHeader() {
    stubRedirect("/w753/start", otherOrigin() + "/w753/other");
    stubEmptyItems("/w753/other");
    ApiCallConfig config =
        withHeaders(
            withConnectionPath(simpleGetConfig("/unused"), 1L, "/w753/start"),
            Map.of("x-ncp-apigw-api-key-id", "old-step-id", "X-Trace", "t753"));

    executor.execute(config, "t", naverHubAuth(), "APPEND", null, naverHubConnection());

    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/w753/start"))
            .withHeader("X-NCP-APIGW-API-KEY-ID", equalTo("keyid-4567")));
    wireMock.verify(
        getRequestedFor(urlPathEqualTo("/w753/other"))
            .withoutHeader("X-NCP-APIGW-API-KEY-ID")
            .withoutHeader("X-NCP-APIGW-API-KEY")
            .withHeader("X-Trace", equalTo("t753")));
  }

  /**
   * http→https 승격(같은 호스트·기본 포트)은 같은 출처라 쿼리 키를 그대로 두고, https→http 강등은 다른 출처라 뗀다. 이 실행기는 HTTPS 시험 서버를
   * 붙일 수 없어(인증서 신뢰를 주입할 곳이 없다) 리다이렉트 대상 조정만 직접 본다 — 헤더는 같은 판정(isSameAuthOrigin)으로 붙인다.
   */
  @Test
  void adjustQueryAuth_upgradeKeepsKey_downgradeDropsKey() {
    ApiCallAuth.ResolvedAuth auth = ApiCallAuth.resolve(queryAuth("UpKey657"));
    URI origin = URI.create("http://api.example.com/data?serviceKey=UpKey657");
    URI upgraded = URI.create("https://api.example.com/data?serviceKey=UpKey657");
    assertThat(ApiCallAuth.isSameAuthOrigin(origin, upgraded)).isTrue();
    assertThat(RedirectFollower.adjustQueryAuth(upgraded, auth, true, false)).isEqualTo(upgraded);

    URI httpsOrigin = URI.create("https://api.example.com/data");
    URI downgraded = URI.create("http://api.example.com/data?serviceKey=UpKey657&x=1");
    assertThat(ApiCallAuth.isSameAuthOrigin(httpsOrigin, downgraded)).isFalse();
    assertThat(RedirectFollower.adjustQueryAuth(downgraded, auth, false, false).toString())
        .isEqualTo("http://api.example.com/data?x=1");
  }

  // -------------------------------------------------------------------------
  // WD-676: RFC 3986 Location 해석·Location 없는 3xx·다른 출처 307 POST
  // -------------------------------------------------------------------------

  /**
   * path 가 빈 base({@code http://localhost:port?k=v})가 슬래시 없는 상대 Location 을 받으면 「/r676/items」 로 간다 —
   * JDK {@code URI.resolve} 는 「localhost:portr676/items」 처럼 포트에 붙였다. Python urljoin 과 같은 결과다.
   */
  @Test
  void execute_redirectFromEmptyPathBase_resolvesRelativeLocationPerRfc3986() {
    wireMock.stubFor(
        get(urlPathEqualTo("/"))
            .withQueryParam("k", equalTo("v676"))
            .willReturn(aResponse().withStatus(302).withHeader("Location", "r676/items?page=2")));
    stubEmptyItems("/r676/items");

    executor.execute(simpleGetConfig("?k=v676"), "t", null, "APPEND", null);

    assertThat(receivedUrls("/r676/items")).containsExactly("/r676/items?page=2");
  }

  /** Location 없는 3xx 는 빈 본문 성공이 아니라 Python(redirect_without_location)과 같은 문구로, 재시도 없이 실패한다. */
  @Test
  void execute_redirectWithoutLocation_failsImmediately() {
    wireMock.stubFor(get(urlEqualTo("/r676/noloc")).willReturn(aResponse().withStatus(302)));

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/r676/noloc", 3, 5000), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.redirectWithoutLocation());
    wireMock.verify(1, getRequestedFor(urlEqualTo("/r676/noloc")));
  }

  /**
   * 문법 오류 Location(깨진 IPv6 호스트 — 제어 문자는 Jetty 가 헤더로 못 보내 단위 시험이 맡는다. 공백·한글은 WD-991 로 인코딩해 따라간다)은
   * 재시도하지 않는 고정 문구로 실패한다 — 주소(쿼리 비밀)는 싣지 않는다.
   */
  @Test
  void execute_redirectWithInvalidLocation_failsWithFixedMessage() {
    stubRedirect("/r676/badloc", "http://[bad/next?serviceKey=SECRET676");

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/r676/badloc", 3, 5000), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.invalidRedirectLocation());
    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/r676/badloc")));
  }

  /** Location 안의 탭은 Python urlsplit 처럼 지우고 따라간다(WD-1006). */
  @Test
  void execute_redirectLocationWithTab_followsWithTabRemoved() {
    stubRedirect("/r1006/tab", "/r1006/next\tpage");
    stubEmptyItems("/r1006/nextpage");

    executor.execute(retryConfig(baseUrl() + "/r1006/tab", 3, 5000), "t", null, "APPEND", null);

    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/r1006/nextpage")));
  }

  /**
   * base 와 같은 스킴이고 authority 가 없는 Location(「http:next」)은 Python urljoin 처럼 지금 요청 기준 상대 경로로
   * 따라간다(WD-1028) — 예전에는 호스트 없는 「http:next」 가 되어 주소 검사에서 실패했다.
   */
  @Test
  void execute_redirectSameSchemeWithoutAuthority_followsAsRelative() {
    stubRedirect("/r1028/items", "http:next");
    stubEmptyItems("/r1028/next");

    executor.execute(retryConfig(baseUrl() + "/r1028/items", 3, 5000), "t", null, "APPEND", null);

    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/r1028/next")));
  }

  /**
   * POST 가 다른 출처로 307 되면 본문 없는 GET 으로 따라간다 — Python 실행기도 다른 출처 홉부터 같은 규칙(WD-676)이라 두 실행기가 비밀을 담은
   * 본문을 다른 출처로 보내지 않는다.
   */
  @Test
  void execute_crossOrigin307Post_followsAsGetWithoutBody() {
    wireMock.stubFor(
        post(urlEqualTo("/r676/post"))
            .willReturn(
                aResponse().withStatus(307).withHeader("Location", otherOrigin() + "/r676/other")));
    stubEmptyItems("/r676/other");
    ApiCallConfig config =
        new ApiCallConfig(
            baseUrl() + "/r676/post",
            "POST",
            // 사용자 헤더에 본문 헤더(Content-Type)와 일반 헤더를 함께 둔다 — 리다이렉트 GET 홉에는 일반 헤더만 간다.
            Map.of("Content-Type", "application/json", "X-Trace", "t676"),
            null,
            "{\"client_secret\":\"x676\"}",
            "JSON",
            "$.items",
            List.of(new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null)),
            "UTC",
            null,
            new ApiCallConfig.RetryConfig(0, 100, 1000),
            5000,
            60000,
            100,
            null,
            null,
            null,
            null);

    executor.execute(config, "t", null, "APPEND", null);

    // 본문 없는 GET 이므로 본문 헤더를 보내지 않는다(WD-676, Python 과 같게). 본문과 상관없는 헤더는 그대로 간다.
    LoggedRequest hop = assertSingleBodylessGet("/r676/other");
    assertThat(hop.getHeader("Host")).isEqualTo("127.0.0.1:" + wireMock.port());
    // Content-Length 는 Reactor Netty 가 본문 없는 요청에도 「0」으로 붙일 수 있다 — 사용자 헤더의 값이 아니라 본문이 없다는 뜻이면 된다.
    if (hop.containsHeader("Content-Length")) {
      assertThat(hop.getHeader("Content-Length")).isEqualTo("0");
    }
    assertThat(hop.getHeader("X-Trace")).isEqualTo("t676");
  }

  /** HTTP 클라이언트가 못 부르는 밑줄 호스트는 요청 전에 호스트 이름을 담은 고정 문구로, 재시도 없이 실패한다(WD-676). */
  @Test
  void execute_underscoreHost_failsBeforeRequestWithFixedMessage() {
    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig("http://my_api.invalid:" + wireMock.port() + "/x", 3, 5000),
                    "t",
                    null,
                    "APPEND",
                    null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.unsupportedHostName("my_api.invalid"));
  }

  // -------------------------------------------------------------------------
  // WD-686: 같은 출처 리다이렉트의 메서드·본문 규칙을 Python 실행기와 하나로
  // -------------------------------------------------------------------------

  /** POST·사용자 Content-Type·본문을 가진 설정 — 리다이렉트 홉의 메서드·본문을 보려고 쓴다. */
  private ApiCallConfig postConfig(String path, String body) {
    return new ApiCallConfig(
        baseUrl() + path,
        "POST",
        Map.of("Content-Type", "application/json", "X-Trace", "t686"),
        null,
        body,
        "JSON",
        "$.items",
        List.of(new ApiCallConfig.FieldMapping("name", "name", "TEXT", null, null, null)),
        "UTC",
        null,
        new ApiCallConfig.RetryConfig(0, 100, 1000),
        5000,
        60000,
        100,
        null,
        null,
        null,
        null);
  }

  /**
   * path 로 간 홉이 POST 없이 GET 한 번이고 본문·Content-Type 이 없는지 본다 — 본문을 버린 리다이렉트 홉의 공통 검증. 홉을 돌려줘 그 밖의 헤더를
   * 더 볼 수 있게 한다.
   */
  private static LoggedRequest assertSingleBodylessGet(String path) {
    wireMock.verify(0, postRequestedFor(urlPathEqualTo(path)));
    List<LoggedRequest> hops = wireMock.findAll(getRequestedFor(urlPathEqualTo(path)));
    assertThat(hops).hasSize(1);
    assertThat(hops.get(0).getBodyAsString()).isEmpty();
    assertThat(hops.get(0).containsHeader("Content-Type")).isFalse();
    return hops.get(0);
  }

  /** POST path 가 status 로 Location 에 리다이렉트하는 스텁. */
  private static void stubPostRedirect(String path, int status, String location) {
    wireMock.stubFor(
        post(urlPathEqualTo(path))
            .willReturn(aResponse().withStatus(status).withHeader("Location", location)));
  }

  /** path 가 GET·POST 어느 쪽이든 빈 items 를 주는 스텁. */
  private static void stubEmptyItemsAnyMethod(String path) {
    wireMock.stubFor(
        any(urlPathEqualTo(path))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));
  }

  /**
   * 같은 출처 301·302·303 은 본문 없는 GET 으로 따라간다(WD-686, RFC 9110·브라우저 관례) — Python 실행기는 예전에 같은 출처 301·302
   * 에서 POST·본문을 유지해 두 실행기가 달랐다. 본문 헤더(사용자 Content-Type)도 보내지 않는다.
   */
  @ParameterizedTest(name = "same-origin {0} POST -> GET without body")
  @ValueSource(ints = {301, 302, 303})
  void execute_sameOrigin301to303Post_followsAsGetWithoutBody(int status) {
    stubPostRedirect("/r686/s" + status, status, baseUrl() + "/r686/next" + status);
    stubEmptyItemsAnyMethod("/r686/next" + status);

    executor.execute(postConfig("/r686/s" + status, "{\"k\":\"v686\"}"), "t", null, "APPEND", null);

    assertThat(assertSingleBodylessGet("/r686/next" + status).getHeader("X-Trace"))
        .isEqualTo("t686");
  }

  /**
   * 같은 출처 307·308 은 메서드·본문·Content-Type 을 유지한다(WD-686) — 예전 Java 실행기는 모든 홉을 본문 없는 GET 으로 보내 Python
   * 실행기(같은 출처 307·308 유지)와 달랐다. 307·308 은 메서드를 바꾸지 말라는 상태라 GET 으로 바꾸면 405·잘못된 조회가 된다.
   */
  @ParameterizedTest(name = "same-origin {0} POST keeps method and body")
  @ValueSource(ints = {307, 308})
  void execute_sameOrigin307or308Post_keepsMethodAndBody(int status) {
    stubPostRedirect("/r686/k" + status, status, baseUrl() + "/r686/kept" + status);
    stubEmptyItemsAnyMethod("/r686/kept" + status);

    executor.execute(postConfig("/r686/k" + status, "{\"k\":\"v686\"}"), "t", null, "APPEND", null);

    wireMock.verify(0, getRequestedFor(urlPathEqualTo("/r686/kept" + status)));
    List<LoggedRequest> hops =
        wireMock.findAll(postRequestedFor(urlPathEqualTo("/r686/kept" + status)));
    assertThat(hops).hasSize(1);
    assertThat(hops.get(0).getBodyAsString()).isEqualTo("{\"k\":\"v686\"}");
    assertThat(hops.get(0).getHeader("Content-Type")).startsWith("application/json");
  }

  /**
   * 한 번 본문을 버리면(303) 그 뒤 같은 출처 307 이 와도 본문 없는 GET 이 이어진다(WD-686) — Python {@code body_dropped} 와
   * 같다.
   */
  @Test
  void execute_bodyDroppedBy303_staysGetOnLaterSameOrigin307() {
    stubPostRedirect("/r686/d1", 303, baseUrl() + "/r686/d2");
    wireMock.stubFor(
        get(urlPathEqualTo("/r686/d2"))
            .willReturn(
                aResponse().withStatus(307).withHeader("Location", baseUrl() + "/r686/d3")));
    stubEmptyItemsAnyMethod("/r686/d3");

    executor.execute(postConfig("/r686/d1", "{\"k\":\"v686\"}"), "t", null, "APPEND", null);

    assertSingleBodylessGet("/r686/d3");
  }

  // -------------------------------------------------------------------------
  // WD-693: 따라가는 3xx 는 301·302·303·307·308 만 — 그 밖의 3xx 는 일반 응답(Python 과 같다)
  // -------------------------------------------------------------------------

  /**
   * 300·305 는 Location 이 있어도 따라가지 않고 그 응답 본문을 일반 응답으로 읽는다(WD-693) — Python 실행기는 다섯 상태만 따라가 JSON 본문을
   * 그대로 적재하는데, 예전 Java 는 모든 3xx 를 본문 없는 GET 으로 따라가 두 실행기 결과가 달랐다.
   */
  @ParameterizedTest(name = "{0} is a plain response")
  @ValueSource(ints = {300, 305})
  void execute_otherThreeXx_notFollowed_bodyReadAsResponse(int status) {
    wireMock.stubFor(
        get(urlPathEqualTo("/r693/o" + status))
            .willReturn(
                aResponse()
                    .withStatus(status)
                    .withHeader("Location", baseUrl() + "/r693/elsewhere" + status)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"n693\"}]}")));
    stubEmptyItems("/r693/elsewhere" + status);

    ApiCallExecutor.ApiCallResult result =
        executor.execute(
            retryConfig(baseUrl() + "/r693/o" + status, 0, 5000), "t", null, "APPEND", null);

    assertThat(result.totalRows()).isEqualTo(1);
    wireMock.verify(0, getRequestedFor(urlPathEqualTo("/r693/elsewhere" + status)));
  }

  /** 본문 없는 304 는 따라가지 않고, Python(resp.json() 실패)과 같은 「JSON 형식이 아닙니다」로 실패한다(WD-693). */
  @Test
  void execute_304_notFollowed_failsAsNotJson() {
    wireMock.stubFor(
        get(urlPathEqualTo("/r693/nm"))
            .willReturn(
                aResponse().withStatus(304).withHeader("Location", baseUrl() + "/r693/nm-next")));
    stubEmptyItems("/r693/nm-next");

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/r693/nm", 0, 5000), "t", null, "APPEND", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.notJson());
    wireMock.verify(0, getRequestedFor(urlPathEqualTo("/r693/nm-next")));
  }

  /** 리다이렉트 뒤 홉의 DNS 실패는 그 홉의 호스트를 문구에 쓴다(WD-693 — 예전에는 처음 호스트를 보였다). */
  @Test
  void execute_unknownHostOnRedirectHop_namesThatHop() {
    wireMock.stubFor(
        get(urlPathEqualTo("/e693/d1"))
            .willReturn(
                aResponse()
                    .withStatus(302)
                    .withHeader("Location", "http://wd693-no-such-host.invalid/x")));

    assertThatThrownBy(
            () ->
                executor.execute(
                    retryConfig(baseUrl() + "/e693/d1", 0, 5000), "t", null, "APPEND", null))
        .hasMessage(
            ApiCallErrorMessages.retriesExhausted(
                0, ApiCallErrorMessages.unknownHost("wd693-no-such-host.invalid")));
  }

  /** config 의 응답 크기 한도(MB)만 바꾼 사본. */
  private static ApiCallConfig withMaxResponseSize(ApiCallConfig base, Integer mb) {
    return new ApiCallConfig(
        base.url(),
        base.method(),
        base.headers(),
        base.queryParams(),
        base.body(),
        base.responseFormat(),
        base.dataPath(),
        base.fieldMappings(),
        base.sourceTimezone(),
        base.pagination(),
        base.retry(),
        base.timeoutMs(),
        base.maxDurationMs(),
        mb,
        base.inlineAuth(),
        base.apiConnectionId(),
        base.path(),
        base.customUrl());
  }

  /**
   * WD-810 후속 — 실행기도 돌 수 없는 응답 크기 한도(0·음수·2048 이상)를 스스로 거절한다: 한국어 ApiCallException, HTTP 호출·임시 테이블
   * 생성 없이. 러너가 변환 전에 먼저 막지만, 실행기를 직접 부르는 다른 경로(미리보기 등)에서도 음수가 코덱 한도를 없애지 못하게 하는 이중 방어다.
   */
  @ParameterizedTest
  @ValueSource(ints = {0, -1, 2048, 4096})
  void execute_unrunnableMaxResponseSize_rejectedBeforeAnyCall(int mb) {
    ApiCallConfig config = withMaxResponseSize(simpleGetConfig("/api/items"), mb);

    assertThatThrownBy(() -> executor.execute(config, "out_table", null, "REPLACE", null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.maxResponseSizeOutOfRange());

    assertThat(wireMock.getAllServeEvents()).isEmpty();
    verify(dataTableService, never()).createTempTable(anyString());
  }

  /** 페이지네이션만 바꾼 사본(WD-1455). */
  private static ApiCallConfig withPagination(
      ApiCallConfig base, ApiCallConfig.PaginationConfig pagination) {
    return new ApiCallConfig(
        base.url(),
        base.method(),
        base.headers(),
        base.queryParams(),
        base.body(),
        base.responseFormat(),
        base.dataPath(),
        base.fieldMappings(),
        base.sourceTimezone(),
        pagination,
        base.retry(),
        base.timeoutMs(),
        base.maxDurationMs(),
        base.maxResponseSizeMb(),
        base.inlineAuth(),
        base.apiConnectionId(),
        base.path(),
        base.customUrl());
  }

  /**
   * WD-1455 — OFFSET 이고 pageSize 가 1 미만(0·음수)이면 첫 호출 전에 한국어 ApiCallException 으로 막는다. 막지 않으면 offset
   * 이 늘지 않아 같은 페이지만 받고 끝나거나(외부 실행기는 100 으로 몰래 보정) 한다. type 은 대소문자를 구분하지 않는다. REPLACE 라도 임시 테이블이
   * 만들어지지 않아 정리할 것이 남지 않는다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"OFFSET", "offset"})
  void execute_offsetPageSizeZeroOrNegative_rejectedBeforeAnyCall(String type) {
    for (int size : new int[] {0, -1}) {
      ApiCallConfig config =
          withPagination(
              simpleGetConfig("/api/items"),
              new ApiCallConfig.PaginationConfig(type, size, "offset", "limit", null));

      assertThatThrownBy(() -> executor.execute(config, "out_table", null, "REPLACE", null))
          .isInstanceOf(ApiCallException.class)
          .hasMessage(ApiCallErrorMessages.pageSizeOutOfRange());
    }

    assertThat(wireMock.getAllServeEvents()).isEmpty();
    verify(dataTableService, never()).createTempTable(anyString());
  }

  /** WD-1455 — OFFSET 이 아닌 페이지네이션(NONE)은 pageSize 가 0 이어도 영향 없이 한 번 호출한다. */
  @Test
  void execute_nonOffsetWithPageSizeZero_unaffected() {
    wireMock.stubFor(
        get(urlEqualTo("/api/items"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"a\",\"age\":1}]}")));
    ApiCallConfig config =
        withPagination(
            simpleGetConfig("/api/items"),
            new ApiCallConfig.PaginationConfig("NONE", 0, null, null, null));

    executor.execute(config, "t", null, "APPEND", null);

    wireMock.verify(1, getRequestedFor(urlEqualTo("/api/items")));
  }

  /** WD-1455 — pageSize 1 은 막히지 않고 첫 호출까지 간다(경계값). */
  @Test
  void execute_offsetPageSizeOne_proceedsToCall() {
    wireMock.stubFor(
        get(urlPathEqualTo("/api/items"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));
    ApiCallConfig config =
        withPagination(
            simpleGetConfig("/api/items"),
            new ApiCallConfig.PaginationConfig("OFFSET", 1, "offset", "limit", null));

    executor.execute(config, "t", null, "APPEND", null);

    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/api/items")));
  }

  // -------------------------------------------------------------------------
  // WD-969: 받은 메서드를 그대로 보낸다 (PUT·DELETE)
  // -------------------------------------------------------------------------

  /** 메서드만 바꾼 설정(WD-969) — 받은 메서드를 그대로 보내는지 확인하는 데 쓴다. */
  private static ApiCallConfig withMethod(ApiCallConfig base, String method, String body) {
    return new ApiCallConfig(
        base.url(),
        method,
        base.headers(),
        base.queryParams(),
        body,
        base.responseFormat(),
        base.dataPath(),
        base.fieldMappings(),
        base.sourceTimezone(),
        base.pagination(),
        base.retry(),
        base.timeoutMs(),
        base.maxDurationMs(),
        base.maxResponseSizeMb(),
        base.inlineAuth(),
        base.apiConnectionId(),
        base.path(),
        base.customUrl());
  }

  /** WD-969: PUT 설정을 받으면 GET 이 아니라 실제로 PUT 으로 보낸다(Python 실행기와 같아진다). */
  @Test
  void execute_putMethod_sendsPutWithBody() {
    wireMock.stubFor(
        put(urlEqualTo("/api/put-target"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"a\",\"age\":1}]}")));

    executor.execute(
        withMethod(simpleGetConfig("/api/put-target"), "PUT", "{\"name\":\"a\"}"),
        "t",
        null,
        "APPEND",
        null);

    wireMock.verify(
        putRequestedFor(urlEqualTo("/api/put-target"))
            .withRequestBody(equalToJson("{\"name\":\"a\"}")));
    wireMock.verify(0, getRequestedFor(urlEqualTo("/api/put-target")));
  }

  /** WD-969: DELETE 도 그대로 보낸다 — 본문 없는 메서드는 본문 없이 간다(본문·Content-Type 부재 단언, 리뷰 후속 ③). */
  @Test
  void execute_deleteMethod_sendsDelete() {
    wireMock.stubFor(
        delete(urlEqualTo("/api/delete-target"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[{\"name\":\"a\",\"age\":1}]}")));

    // 본문을 일부러 싣는다 — 본문이 null 이면 단언이 본문 분기가 흐트러져도 항상 통과해, 이 테스트는 회귀를 잡지 못한다(리뷰 후속).
    executor.execute(
        withMethod(simpleGetConfig("/api/delete-target"), "DELETE", "{\"name\":\"a\"}"),
        "t",
        null,
        "APPEND",
        null);

    List<LoggedRequest> deletes =
        wireMock.findAll(deleteRequestedFor(urlEqualTo("/api/delete-target")));
    assertThat(deletes).hasSize(1);
    assertThat(deletes.get(0).getBody()).isEmpty();
    assertThat(deletes.get(0).getHeader("Content-Type")).isNull();
    wireMock.verify(0, getRequestedFor(urlEqualTo("/api/delete-target")));
  }

  /** WD-969 리뷰 후속 ①: 저장된 메서드가 빈 문자열이면 GET 으로 보낸다 — 빈 이름 요청이 전송 오류로 재시도되지 않는다. */
  @ParameterizedTest
  @ValueSource(strings = {"", "   "})
  void execute_blankMethod_sendsGet(String blank) {
    wireMock.stubFor(
        get(urlEqualTo("/api/blank-method"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    executor.execute(
        withMethod(simpleGetConfig("/api/blank-method"), blank, null), "t", null, "APPEND", null);

    wireMock.verify(getRequestedFor(urlEqualTo("/api/blank-method")));
    assertThat(wireMock.getAllServeEvents()).hasSize(1);
  }

  /** WD-969 리뷰 후속 ①: 표준이 아닌 메서드 값은 재시도하지 않는 안내 오류(ApiCallException)로 낸다 — 서버를 부르지 않는다. */
  @Test
  void execute_unknownMethod_failsWithoutRetrying() {
    assertThatThrownBy(
            () ->
                executor.execute(
                    withMethod(simpleGetConfig("/api/unknown-method"), "FETCH-IT", null),
                    "t",
                    null,
                    "APPEND",
                    null))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.unsupportedHttpMethod("FETCH-IT"));

    assertThat(wireMock.getAllServeEvents()).isEmpty();
  }

  // -------------------------------------------------------------------------
  // WD-986 ②: 실행 기록의 method= 는 실제로 보낸 값이다
  // -------------------------------------------------------------------------

  /** WD-986 ②: 실행 기록의 method= 는 실제로 보낸 값이다 — 설정 원본(소문자·공백)이 아니다. */
  @Test
  void execute_lowercaseMethod_logShowsSentMethod() {
    wireMock.stubFor(
        post(urlEqualTo("/api/lower"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    ApiCallExecutor.ApiCallResult result =
        executor.execute(
            withMethod(simpleGetConfig("/api/lower"), "post", null), "t", null, "APPEND", null);

    assertThat(result.log()).contains("method=POST");
    assertThat(result.log()).doesNotContain("method=post");
  }

  /** WD-986 ②: 빈 메서드는 GET 으로 보내므로 실행 기록에도 method=GET 이 남는다. */
  @Test
  void execute_blankMethod_logShowsGet() {
    wireMock.stubFor(
        get(urlEqualTo("/api/blank-method"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"items\":[]}")));

    ApiCallExecutor.ApiCallResult result =
        executor.execute(
            withMethod(simpleGetConfig("/api/blank-method"), "", null), "t", null, "APPEND", null);

    assertThat(result.log()).contains("method=GET");
  }
}
