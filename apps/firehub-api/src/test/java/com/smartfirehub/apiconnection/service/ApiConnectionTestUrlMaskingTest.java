package com.smartfirehub.apiconnection.service;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doCallRealMethod;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import com.github.tomakehurst.wiremock.verification.LoggedRequest;
import com.smartfirehub.apiconnection.dto.ApiConnectionResponse;
import com.smartfirehub.apiconnection.dto.CreateApiConnectionRequest;
import com.smartfirehub.apiconnection.dto.TestConnectionResponse;
import com.smartfirehub.apiconnection.exception.ApiConnectionException;
import com.smartfirehub.job.service.AsyncJobService;
import com.smartfirehub.pipeline.service.executor.ApiCallAuth;
import com.smartfirehub.pipeline.service.executor.ApiCallErrorMessages;
import com.smartfirehub.pipeline.service.executor.SsrfProtectionService;
import com.smartfirehub.support.IntegrationTestBase;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Table;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * API 연결 「테스트」 결과에 쿼리 인증 키 원문이 나가지 않는지 검증한다(WD-177).
 *
 * <p>API_KEY + placement=query 연결은 호출 URL 에 {@code serviceKey=<키>} 를 붙인다. 예전에는 그 URL 이 응답 {@code
 * requestUrl} 로 그대로 나가 화면·AI 챗에 키가 드러났다. 저장된 연결·저장 전 테스트 모두에서 응답·{@code lastErrorMessage} 에는 가린
 * 값({@code ****XXXX})만 있고, 외부 서버(WireMock)에는 원문이 실제로 도착하는지(호출은 그대로인지)를 함께 본다.
 *
 * <p>「테스트」·10분 상태 점검이 호출 직전에 주소를 다시 검사하는지(WD-178)도 이 클래스에서 본다. 같은 컨텍스트 구성({@code @MockitoBean
 * SsrfProtectionService} 하나)을 쓰는 테스트 클래스를 따로 더하면 전체 스위트가 테스트 JVM 메모리 한계를 넘어 멈추므로(실측), 컨텍스트를 공유하는 이
 * 클래스에 둔다. 목은 기본적으로 아무것도 하지 않고, 차단을 증명하는 TC 에서만 {@link #useRealSsrfJudgement()} 로 실제 판정을 건다.
 *
 * <p>「테스트」·전체 새로고침이 바꾼 상태도 끊김·복구 알림과 감사 STATUS_CHANGE 를 남기는지(WD-189)도 같은 이유로 여기서 본다. 알림과 감사는 {@link
 * ApiConnectionNotifier} 한 메서드에서 함께 나가므로 감사 행 수로 알림 횟수를 센다(알림 빈을 목으로 바꾸면 컨텍스트가 하나 더 뜬다).
 */
class ApiConnectionTestUrlMaskingTest extends IntegrationTestBase {

  @Autowired private ApiConnectionService apiConnectionService;
  @Autowired private ApiConnectionHealthCheckScheduler scheduler;
  @Autowired private AsyncJobService asyncJobService;
  @Autowired private DSLContext dsl;

  /** RLS 가 걸린 api_connection 을 테스트가 직접 지울 때 쓰는 트랜잭션 경계. */
  @Autowired private TransactionTemplate tx;

  /**
   * WireMock(localhost) 호출을 허용하려고 SSRF 검사를 끈다. 테스트마다 초기화되므로(기본 reset=AFTER) 기본은 아무것도 하지 않으며, WD-178
   * 차단 TC 만 {@link #useRealSsrfJudgement()} 로 실제 판정을 건다.
   */
  @MockitoBean private SsrfProtectionService ssrfProtectionService;

  static WireMockServer wireMock;

  /** 영숫자만 쓴 키 — 외부 서버에 원문 그대로 도착하는지 단언하기 위한 값. */
  private static final String KEY = "SecretKeyAbc0001239876";

  /** 쿼리에 그대로 쓸 수 없는 문자(=·한글·공백)와 +·/ 가 섞인 키. */
  private static final String SPECIAL_KEY = "ab+c/d==키값 Zz42";

  /** {@link #SPECIAL_KEY} 를 공용 규칙(QueryApiKeyEncoding)으로 한 번 인코딩한 값 — 대상 서버가 받아야 할 바이트(WD-182). */
  private static final String SPECIAL_KEY_SENT = "ab%2Bc%2Fd%3D%3D%ED%82%A4%EA%B0%92%20Zz42";

  /** 공공데이터포털이 주는 같은 키의 두 형태(시험용 가짜 키) — 어느 쪽을 넣어도 인코딩형이 한 번 인코딩된 값으로 나가야 한다(WD-182). */
  private static final String PUBLIC_KEY_ENCODED = "rP1x%2FAbC%2Bd%3D%3D";

  private static final String PUBLIC_KEY_DECODED = "rP1x/AbC+d==";

  private static final Table<?> USER_TABLE = table(name("user"));
  private static final Field<Long> U_ID = field(name("user", "id"), Long.class);
  private static final Table<?> API_CONNECTION = table(name("api_connection"));
  private static final Field<Long> AC_ID = field(name("api_connection", "id"), Long.class);
  private static final Field<Long> AC_CREATED_BY =
      field(name("api_connection", "created_by"), Long.class);
  private static final Field<String> AC_BASE_URL =
      field(name("api_connection", "base_url"), String.class);
  private static final Field<String> AC_LAST_STATUS =
      field(name("api_connection", "last_status"), String.class);
  private static final Field<String> AC_LAST_ERROR =
      field(name("api_connection", "last_error_message"), String.class);

  private static final Table<?> AUDIT_LOG = table(name("audit_log"));
  private static final Field<Long> AL_ID = field(name("audit_log", "id"), Long.class);
  private static final Field<Long> AL_USER_ID = field(name("audit_log", "user_id"), Long.class);
  private static final Field<String> AL_USERNAME =
      field(name("audit_log", "username"), String.class);
  private static final Field<String> AL_RESOURCE =
      field(name("audit_log", "resource"), String.class);
  private static final Field<String> AL_RESOURCE_ID =
      field(name("audit_log", "resource_id"), String.class);
  private static final Field<String> AL_ACTION_TYPE =
      field(name("audit_log", "action_type"), String.class);
  private static final Field<String> AL_RESULT = field(name("audit_log", "result"), String.class);
  private static final Field<String> AL_METADATA =
      field("{0}::text", String.class, field(name("audit_log", "metadata")));

  /** SsrfProtectionService 의 루프백 차단 문구 앞부분(WD-150) — API_CALL 실행·미리보기와 같은 문장이어야 한다. */
  private static final String LOOPBACK_BLOCKED = "내부망 주소는 호출할 수 없습니다(루프백)";

  private Long testUserId;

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
  void setUp() {
    wireMock.resetAll();
    testUserId =
        dsl.insertInto(USER_TABLE)
            .set(field(name("user", "username"), String.class), "wd177_" + System.nanoTime())
            .set(field(name("user", "password"), String.class), "password")
            .set(field(name("user", "name"), String.class), "WD-177 User")
            .set(
                field(name("user", "email"), String.class),
                "wd177_" + System.nanoTime() + "@example.com")
            .returning(U_ID)
            .fetchOne(r -> r.get(U_ID));
  }

  @AfterEach
  void tearDown() {
    tx.executeWithoutResult(
        s -> {
          // 주기 점검의 상태 전환 감사는 행위자가 없어(user_id NULL) 아래 user_id 삭제로 지워지지 않는다 — 이 사용자가 만든 연결의 감사를 먼저
          // 지운다(WD-189).
          dsl.deleteFrom(AUDIT_LOG)
              .where(AL_RESOURCE.eq("api_connection"))
              .and(
                  AL_RESOURCE_ID.in(
                      dsl.select(AC_ID.cast(String.class))
                          .from(API_CONNECTION)
                          .where(AC_CREATED_BY.eq(testUserId))))
              .execute();
          dsl.deleteFrom(API_CONNECTION).where(AC_CREATED_BY.eq(testUserId)).execute();
          // 생성·수정·삭제 감사(WD-181)가 이 사용자를 행위자로 남긴다 — audit_log.user_id 는 "user" FK 라 먼저 지운다(RLS 대상이라
          // 테넌트 트랜잭션 안에서).
          dsl.execute("delete from audit_log where user_id = ?", testUserId);
          // 전체 새로고침 TC(WD-189)가 이 사용자 소유의 비동기 작업을 남긴다 — async_job.user_id 도 "user" FK 다.
          dsl.execute("delete from async_job where user_id = ?", testUserId);
        });
    dsl.deleteFrom(USER_TABLE).where(U_ID.eq(testUserId)).execute();
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private String wireMockBase() {
    return "http://localhost:" + wireMock.port();
  }

  private CreateApiConnectionRequest queryKeyReq(String name, String baseUrl, String apiKey) {
    return new CreateApiConnectionRequest(
        name,
        null,
        "API_KEY",
        Map.of("placement", "query", "paramName", "serviceKey", "apiKey", apiKey),
        baseUrl,
        "/health");
  }

  /**
   * 아무도 듣지 않는 로컬 주소 — 연결 거부 경로 재현용. 특권 포트 1 은 임시 포트 범위가 아니라 남이 다시 잡을 일이 없다(WD-685: 예전엔 방금 닫은 포트를
   * 썼고, 부하 중 다른 프로세스가 그 포트를 다시 잡아 간헐 실패했다).
   */
  private static final String REFUSED_BASE = "http://127.0.0.1:1";

  /** 키의 원문·form 인코딩형·%20 인코딩형이 모두 없는지. */
  private static void assertNoSecret(String text, String key) {
    if (text == null) return;
    String formEncoded = URLEncoder.encode(key, StandardCharsets.UTF_8);
    assertThat(text)
        .doesNotContain(key)
        .doesNotContain(formEncoded)
        .doesNotContain(formEncoded.replace("+", "%20"));
  }

  /** WireMock 이 /health 로 받은 모든 요청 URL(받은 순서, 디코딩하지 않은 원형). */
  private static List<String> receivedUrls() {
    return wireMock.findAll(getRequestedFor(urlPathEqualTo("/health"))).stream()
        .map(LoggedRequest::getUrl)
        .toList();
  }

  /** WireMock 이 실제로 받은 요청 URL(쿼리 포함, 디코딩하지 않은 원형). */
  private static String receivedUrl() {
    List<LoggedRequest> reqs = wireMock.findAll(getRequestedFor(urlPathEqualTo("/health")));
    assertThat(reqs).hasSize(1);
    return reqs.get(0).getUrl();
  }

  /**
   * 목이 운영 코드와 같은 판정(DNS 해석 후 IP 검사)을 하게 한다(WD-178). SsrfProtectionService 는 상태가 없어 실제 메서드를 그대로 불러도
   * 된다.
   */
  private void useRealSsrfJudgement() {
    reset(ssrfProtectionService);
    doCallRealMethod().when(ssrfProtectionService).validateUrl(anyString());
    doCallRealMethod().when(ssrfProtectionService).validateResolvedAddress(any());
  }

  /** 판정이 꺼진 기본 목 상태에서 저장 시 검사를 통과시켜 연결을 만든 뒤, 실제 판정을 건다(WD-178). */
  private Long createBypassingSaveCheck(String name) {
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq(name, wireMockBase(), KEY), testUserId);
    useRealSsrfJudgement();
    return created.id();
  }

  /**
   * 저장 후 base_url 이 내부 주소로 바뀐 상황(규칙 강화 전 저장분·DB 직접 변경)을 DB 에서 직접 만든다. 0건 갱신이면 TC 가 공허하므로 1건을 단언한다.
   */
  private void repointToLoopback(Long id, String lastStatus) {
    int updated =
        inTenantFixture(
            () ->
                dsl.update(API_CONNECTION)
                    .set(AC_BASE_URL, "http://127.0.0.1:" + wireMock.port())
                    .set(AC_LAST_STATUS, lastStatus)
                    .where(AC_ID.eq(id))
                    .execute());
    assertThat(updated).as("base_url 을 내부 주소로 바꾼 행이 1건이어야 한다").isEqualTo(1);
  }

  /** 연결의 마지막 상태·오류 문구를 DB 에서 직접 읽는다. */
  private Record readStatus(Long id) {
    return inTenantFixture(
        () ->
            dsl.select(AC_LAST_STATUS, AC_LAST_ERROR)
                .from(API_CONNECTION)
                .where(AC_ID.eq(id))
                .fetchOne());
  }

  /** 검사가 빠지면 ok=true 로 깨지도록 /health 에 200 을 건다(404 면 검사 없이도 ok=false 라 차단 TC 가 공허해진다). */
  private static void stubHealthOk() {
    wireMock.stubFor(get(urlPathEqualTo("/health")).willReturn(aResponse().withStatus(200)));
  }

  // ── 저장된 연결 테스트 ───────────────────────────────────────────────────────

  @Test
  void testConnection_queryKey_responseUrlMasked_butServerReceivesRawKey() {
    wireMock.stubFor(get(urlPathEqualTo("/health")).willReturn(aResponse().withStatus(200)));
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD177 saved", wireMockBase(), KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isTrue();
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health?serviceKey=****9876");
    assertNoSecret(result.requestUrl(), KEY);
    // 호출 자체는 원문 키로 나가야 한다(가리기는 표시용만).
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + KEY);
  }

  /** 한글 헬스체크 경로의 표시 URL 은 미리보기와 같은 규칙으로 글자로 보인다(WD-1000) — 호출은 인코딩된 채 나간다. */
  @Test
  void testConnection_koreanHealthPath_requestUrlShowsLetters() {
    wireMock.stubFor(
        get(urlPathEqualTo("/%EA%B2%80%EC%83%89")).willReturn(aResponse().withStatus(200)));
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD1000 korean",
                null,
                "API_KEY",
                Map.of("placement", "query", "paramName", "serviceKey", "apiKey", KEY),
                wireMockBase(),
                "/%EA%B2%80%EC%83%89"),
            testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.requestUrl()).contains("/검색").doesNotContain("%EA%B2");
    assertNoSecret(result.requestUrl(), KEY);
  }

  /** 헤더 인증 연결을 만들어 주어진 헬스체크 경로로 테스트한다(WD-1000 리뷰 — 호출 URL 이중 인코딩 확인용). */
  private TestConnectionResponse testHeaderAuthWithPath(String name, String healthPath) {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                name,
                null,
                "API_KEY",
                Map.of("placement", "header", "headerName", "X-Key", "apiKey", KEY),
                wireMockBase(),
                healthPath),
            testUserId);
    return apiConnectionService.testConnection(created.id());
  }

  /** WireMock 이 받은 유일한 요청의 원문 경로·쿼리. */
  private static String onlyReceivedUrl() {
    List<LoggedRequest> reqs = wireMock.findAll(anyRequestedFor(anyUrl()));
    assertThat(reqs).hasSize(1);
    return reqs.get(0).getUrl();
  }

  /** 이미 인코딩된 한글 경로는 이중 인코딩 없이 그대로 나가고, 표시 URL 은 글자로 보인다(WD-1000). */
  @Test
  void testConnection_encodedKoreanPath_sentOnceAndDisplayedAsLetters() {
    wireMock.stubFor(
        get(urlEqualTo("/%EA%B2%80%EC%83%89")).willReturn(aResponse().withStatus(200)));
    TestConnectionResponse result =
        testHeaderAuthWithPath("WD1000 enc path", "/%EA%B2%80%EC%83%89");
    assertThat(onlyReceivedUrl()).isEqualTo("/%EA%B2%80%EC%83%89");
    assertThat(result.requestUrl()).contains("/검색");
  }

  /** 날것의 한글·공백 경로는 한 번 인코딩돼 나간다(현재 동작 유지). */
  @Test
  void testConnection_rawKoreanPathWithSpace_sentEncodedOnce() {
    wireMock.stubFor(
        get(urlEqualTo("/%EA%B2%80%EC%83%89%20a")).willReturn(aResponse().withStatus(200)));
    testHeaderAuthWithPath("WD1000 raw path", "/검색 a");
    assertThat(onlyReceivedUrl()).isEqualTo("/%EA%B2%80%EC%83%89%20a");
  }

  /** 날것의 방향 제어 글자는 표시 URL 에서도 %XX 로 남는다(WD-1000). */
  @Test
  void testConnection_rawRtlOverrideInPath_displayedEncoded() {
    TestConnectionResponse result = testHeaderAuthWithPath("WD1000 rlo", "/a\u202Eb");
    assertThat(result.requestUrl()).contains("%E2%80%AE").doesNotContain("\u202E");
  }

  /** 저장된 경로에 제어 문자가 있어 인코딩이 물러서도 응답 requestUrl 에 날것 U+202E·탭이 없다(WD-1000 후속). */
  @Test
  void testConnection_rawRtlAndTabInPath_requestUrlHasNoRawHiddenChars() {
    TestConnectionResponse result = testHeaderAuthWithPath("WD1000 rlo tab", "/a\u202Eb\t");
    assertThat(result.requestUrl()).doesNotContain("\u202E").doesNotContain("\t");
  }

  /** 4xx(WebClientResponseException) 경로도 표시 URL 을 쓴다. */
  @Test
  void testConnection_queryKey_http401_responseUrlMasked() {
    wireMock.stubFor(get(urlPathEqualTo("/health")).willReturn(aResponse().withStatus(401)));
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD177 401", wireMockBase(), KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isFalse();
    assertThat(result.status()).isEqualTo(401);
    assertThat(result.requestUrl()).endsWith("serviceKey=****9876");
    assertNoSecret(result.requestUrl(), KEY);
    assertNoSecret(result.errorMessage(), KEY);
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + KEY);
  }

  /** 연결 거부(catch-all 경로): 응답 URL·오류 문구·DB lastErrorMessage 에 원문이 없다. */
  @Test
  void testConnection_queryKey_connectionRefused_noSecretInUrlOrError() throws Exception {
    String base = REFUSED_BASE;
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD177 refused", base, KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isFalse();
    assertThat(result.requestUrl()).isEqualTo(base + "/health?serviceKey=****9876");
    assertNoSecret(result.errorMessage(), KEY);
    assertNoSecret(apiConnectionService.getById(created.id()).lastErrorMessage(), KEY);
    // WD-180: 영어 원문(「Connection refused: localhost/127.0.0.1:N」) 대신 API_CALL 실행·미리보기와 같은 한국어 문장이다 —
    // 응답과
    // 저장되는 lastErrorMessage 둘 다.
    assertKoreanConnectionRefused(result.errorMessage());
    assertKoreanConnectionRefused(apiConnectionService.getById(created.id()).lastErrorMessage());
  }

  /** 연결 거부 사유가 API_CALL 쪽 한국어 문장(WD-150)과 같고 영어 원문이 없는지 단언한다(WD-180). */
  private static void assertKoreanConnectionRefused(String message) {
    assertThat(message)
        .isEqualTo(ApiCallErrorMessages.connectionRefused())
        .startsWith("연결이 거부되었습니다")
        .doesNotContainIgnoringCase("refused")
        .doesNotContain("127.0.0.1");
  }

  /**
   * 쿼리에 그대로 쓸 수 없는 문자가 섞인 디코딩 키(WD-182): 예전에는 URL 을 만들지 못해 「URL 인코딩된 값을 넣으세요」 DOWN 으로 끝났다(그 전에는
   * Spring 이 키 원문을 담은 400 을 냈다, WD-177). 이제 공용 규칙으로 한 번 인코딩해 호출하고, 응답·DB 어디에도 원문·인코딩형이 없다.
   */
  @Test
  void testConnection_specialCharKey_encodedOnceAndNoSecretAnywhere() {
    stubHealthOk();
    ApiConnectionResponse created =
        apiConnectionService.create(
            queryKeyReq("WD177 special", wireMockBase(), SPECIAL_KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isTrue();
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + SPECIAL_KEY_SENT);
    assertNoSecret(result.requestUrl(), SPECIAL_KEY);
    assertThat(result.requestUrl()).doesNotContain(SPECIAL_KEY_SENT);
    assertNoSecret(result.errorMessage(), SPECIAL_KEY);
    assertNoSecret(apiConnectionService.getById(created.id()).lastErrorMessage(), SPECIAL_KEY);
  }

  /**
   * 이미 URL 인코딩된 키: 대상 서버엔 받은 그대로(한 번 인코딩된 값) 도착하고, 응답엔 인코딩형·디코딩형 모두 없다.
   *
   * <p>WD-182 이전에는 「테스트」 경로만 WebClient {@code .uri(String)} 이 문자열을 템플릿으로 다시 인코딩해 {@code %2B} 가
   * {@code %252B} 로 나가 테스트가 실패했다(미리보기·실행은 그대로 나감). 이 결함의 핵심 회귀 TC 다.
   */
  @Test
  void testConnection_preEncodedKey_sentAsIs_responseHasNoForm() {
    String encodedKey = "abc%2Bdef%2F%3D%3D9876";
    wireMock.stubFor(get(urlPathEqualTo("/health")).willReturn(aResponse().withStatus(200)));
    ApiConnectionResponse created =
        apiConnectionService.create(
            queryKeyReq("WD177 encoded", wireMockBase(), encodedKey), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isTrue();
    assertThat(result.requestUrl())
        .endsWith("serviceKey=****9876")
        .doesNotContain(encodedKey)
        .doesNotContain("abc+def/==9876");
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + encodedKey);
  }

  /**
   * 공공데이터포털처럼 같은 키를 인코딩 키·디코딩 키 두 형태로 넣어도 「테스트」·저장 전 테스트·10분 상태 점검이 대상 서버에 같은 바이트를 보낸다(WD-182).
   * 미리보기·Java 실행기는 같은 기대값을 각 테스트 클래스에서 단언한다.
   */
  @Test
  void encodedAndDecodedKeys_sameBytesOnTestPayloadAndScheduler() {
    stubHealthOk();
    String expected = "/health?serviceKey=" + PUBLIC_KEY_ENCODED;

    // 저장된 연결 「테스트」
    Long encId =
        apiConnectionService
            .create(queryKeyReq("WD182 enc", wireMockBase(), PUBLIC_KEY_ENCODED), testUserId)
            .id();
    Long decId =
        apiConnectionService
            .create(queryKeyReq("WD182 dec", wireMockBase(), PUBLIC_KEY_DECODED), testUserId)
            .id();
    assertThat(apiConnectionService.testConnection(encId).ok()).isTrue();
    assertThat(apiConnectionService.testConnection(decId).ok()).isTrue();
    assertThat(receivedUrls()).hasSizeGreaterThanOrEqualTo(2).allMatch(expected::equals);

    // 저장 전 테스트
    wireMock.resetRequests();
    assertThat(
            apiConnectionService
                .testConnectionPayload(
                    queryKeyReq("WD182 enc p", wireMockBase(), PUBLIC_KEY_ENCODED))
                .ok())
        .isTrue();
    assertThat(
            apiConnectionService
                .testConnectionPayload(
                    queryKeyReq("WD182 dec p", wireMockBase(), PUBLIC_KEY_DECODED))
                .ok())
        .isTrue();
    assertThat(receivedUrls()).hasSizeGreaterThanOrEqualTo(2).allMatch(expected::equals);

    // 10분 상태 점검 — testConnection 과 같은 경로다. 이 WireMock 포트를 가리키는 연결은 이 TC 가 만든 두 개뿐이다. 개수는 「두 개
    // 이상」으로 본다 — 테스트 프로필은 백그라운드 주기 실행을 끄지만(WD-451), 이 단언의 요점은 개수가 아니라 보내는 값이 모두 같다는 것이다.
    wireMock.resetRequests();
    scheduler.runOnce();
    assertThat(receivedUrls()).hasSizeGreaterThanOrEqualTo(2).allMatch(expected::equals);
  }

  /**
   * 따라가지 않는 3xx 응답(300 등, WD-693 부터 301·302·303·307·308 은 따라간다)의 {@code Location}(쿼리 포함)과 본문은 그대로
   * 결과에 실린다. 쿼리를 그대로 옮긴 Location 이 올 수 있으므로 헤더·본문 미리보기에서도 키를 가려야 한다.
   */
  @Test
  void testConnection_redirectEchoingKey_headersAndBodyMasked() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(300)
                    .withHeader("Location", "https://secure.example.com/health?serviceKey=" + KEY)
                    .withBody("moved: serviceKey=" + KEY)));
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD177 redirect", wireMockBase(), KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.responseHeaders()).containsKey("Location");
    assertThat(result.responseHeaders().get("Location")).endsWith("serviceKey=****9876");
    result.responseHeaders().values().forEach(v -> assertNoSecret(v, KEY));
    assertThat(result.responseBodyPreview()).isEqualTo("moved: serviceKey=****9876");
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + KEY);
  }

  /** 4xx 오류 본문이 요청 파라미터를 되울리는 경우(WebClientResponseException 경로)도 본문 미리보기에서 키를 가린다. */
  @Test
  void testConnectionPayload_errorBodyEchoingKey_bodyMasked() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(aResponse().withStatus(400).withBody("invalid serviceKey: " + KEY)));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            queryKeyReq("WD177 payload echo", wireMockBase(), KEY));

    assertThat(result.status()).isEqualTo(400);
    assertThat(result.responseBodyPreview()).isEqualTo("invalid serviceKey: ****9876");
    result.responseHeaders().values().forEach(v -> assertNoSecret(v, KEY));
  }

  // ── 저장 전 테스트(payload) ──────────────────────────────────────────────────

  @Test
  void testConnectionPayload_queryKey_responseUrlMasked_butServerReceivesRawKey() {
    wireMock.stubFor(get(urlPathEqualTo("/health")).willReturn(aResponse().withStatus(200)));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            queryKeyReq("WD177 payload", wireMockBase(), KEY));

    assertThat(result.ok()).isTrue();
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health?serviceKey=****9876");
    assertNoSecret(result.requestUrl(), KEY);
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + KEY);
  }

  @Test
  void testConnectionPayload_queryKey_connectionRefused_noSecret() throws Exception {
    String base = REFUSED_BASE;

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(queryKeyReq("WD177 payload refused", base, KEY));

    assertThat(result.ok()).isFalse();
    assertThat(result.requestUrl()).isEqualTo(base + "/health?serviceKey=****9876");
    assertNoSecret(result.errorMessage(), KEY);
    // WD-180: 저장 전 테스트도 같은 한국어 문장
    assertKoreanConnectionRefused(result.errorMessage());
  }

  /** 저장 전 테스트도 디코딩 키를 한 번 인코딩해 호출한다(WD-182). */
  @Test
  void testConnectionPayload_specialCharKey_encodedOnceAndNoSecret() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            queryKeyReq("WD177 payload special", wireMockBase(), SPECIAL_KEY));

    assertThat(result.ok()).isTrue();
    assertThat(receivedUrl()).isEqualTo("/health?serviceKey=" + SPECIAL_KEY_SENT);
    assertNoSecret(result.requestUrl(), SPECIAL_KEY);
    assertThat(result.requestUrl()).doesNotContain(SPECIAL_KEY_SENT);
    assertNoSecret(result.errorMessage(), SPECIAL_KEY);
  }

  /**
   * 정말로 URL 을 만들 수 없는 경우(헬스체크 경로 쿼리에 제어 문자)는 여전히 고정 문구의 DOWN 이고 호출하지 않는다 — 함께 붙는 키 원문·인코딩형은 응답 어디에도
   * 없다(WD-177 처리 유지). 공백·한글은 WD-991 부터 인코딩돼 호출되므로(아래 TC) 더는 「만들 수 없는」 입력이 아니다.
   */
  @Test
  void testConnectionPayload_unbuildableUrl_downWithoutCallOrSecret() {
    stubHealthOk();
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "WD182 unbuildable",
            null,
            "API_KEY",
            Map.of("placement", "query", "paramName", "serviceKey", "apiKey", SPECIAL_KEY),
            wireMockBase(),
            "/health?q=a\u0001b");

    TestConnectionResponse result = apiConnectionService.testConnectionPayload(req);

    assertThat(result.ok()).isFalse();
    assertThat(result.errorMessage())
        .startsWith("요청 URL 을 만들 수 없습니다")
        .doesNotContain("URL 인코딩된 값을 넣으세요");
    assertNoSecret(result.errorMessage(), SPECIAL_KEY);
    assertNoSecret(result.requestUrl(), SPECIAL_KEY);
    wireMock.verify(0, anyRequestedFor(anyUrl()));
  }

  // ── WD-991: 헬스체크 경로의 공백·한글을 실행기(httpx)처럼 인코딩해 부른다 ──

  /** WireMock 이 받은 모든 요청의 URL(경로 무관, 디코딩하지 않은 원형). */
  private static List<String> allReceivedUrls() {
    return wireMock.getAllServeEvents().stream().map(e -> e.getRequest().getUrl()).toList();
  }

  private CreateApiConnectionRequest bearerReq(String name, String healthPath) {
    return new CreateApiConnectionRequest(
        name, null, "BEARER", Map.of("token", "tok-wd991"), wireMockBase(), healthPath);
  }

  /** 공백·한글 경로는 한 번만 %XX 로 인코딩돼 나간다(%25 없음) — 파이프라인 실행과 같은 바이트. */
  @Test
  void testConnectionPayload_koreanSpaceHealthPath_callsEncodedPath() {
    wireMock.stubFor(
        com.github.tomakehurst.wiremock.client.WireMock.any(anyUrl())
            .willReturn(aResponse().withStatus(200)));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(bearerReq("WD991 path", "/상태 확인"));

    assertThat(result.ok()).isTrue();
    assertThat(allReceivedUrls()).containsExactly("/%EC%83%81%ED%83%9C%20%ED%99%95%EC%9D%B8");
  }

  /** 쿼리 인증이어도 인코딩된 경로 뒤에 인증 쿼리가 붙는다. */
  @Test
  void testConnectionPayload_koreanSpaceHealthPathWithQueryKey_callsEncodedPathAndKey() {
    wireMock.stubFor(
        com.github.tomakehurst.wiremock.client.WireMock.any(anyUrl())
            .willReturn(aResponse().withStatus(200)));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            new CreateApiConnectionRequest(
                "WD991 path key",
                null,
                "API_KEY",
                Map.of("placement", "query", "paramName", "serviceKey", "apiKey", KEY),
                wireMockBase(),
                "/상태 확인"));

    assertThat(result.ok()).isTrue();
    assertThat(allReceivedUrls())
        .containsExactly("/%EC%83%81%ED%83%9C%20%ED%99%95%EC%9D%B8?serviceKey=" + KEY);
    assertNoSecret(result.requestUrl(), KEY);
  }

  /** 이미 인코딩된 경로는 다시 인코딩하지 않는다(%25 없음). */
  @Test
  void testConnectionPayload_alreadyEncodedHealthPath_sentAsIs() {
    wireMock.stubFor(
        com.github.tomakehurst.wiremock.client.WireMock.any(anyUrl())
            .willReturn(aResponse().withStatus(200)));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            bearerReq("WD991 encoded", "/%EC%83%81%ED%83%9C"));

    assertThat(result.ok()).isTrue();
    assertThat(allReceivedUrls()).containsExactly("/%EC%83%81%ED%83%9C");
  }

  /** 저장된 연결(testConnection)도 같은 인코딩 경로로 부른다 — 저장이 공백 경로를 막지 않는 경우에만 성립한다. */
  @Test
  void testConnection_savedKoreanSpaceHealthPath_callsEncodedPath() {
    wireMock.stubFor(
        com.github.tomakehurst.wiremock.client.WireMock.any(anyUrl())
            .willReturn(aResponse().withStatus(200)));
    Long id = apiConnectionService.create(bearerReq("WD991 saved", "/상태 확인"), testUserId).id();

    TestConnectionResponse result = apiConnectionService.testConnection(id);

    assertThat(result.ok()).isTrue();
    assertThat(allReceivedUrls()).containsExactly("/%EC%83%81%ED%83%9C%20%ED%99%95%EC%9D%B8");
  }

  /** SSRF 로 막힌 결과의 표시 URL 도 인코딩된 같은 URL 이다(WD-991 리뷰) — 막기 전 원문 한글·공백이 응답에 나가지 않는다. */
  @Test
  void testConnection_ssrfBlocked_displayUrlIsEncodedPath() {
    stubHealthOk();
    Long id = apiConnectionService.create(bearerReq("WD991 blocked", "/상태 확인"), testUserId).id();
    useRealSsrfJudgement();
    repointToLoopback(id, null);

    TestConnectionResponse result = apiConnectionService.testConnection(id);

    assertThat(result.ok()).isFalse();
    // 표시 URL 은 한글을 글자로 되돌려 보인다(decodeForDisplay, WD-991 리뷰) — ASCII 이스케이프(%20)는 보낸 그대로다.
    assertThat(result.requestUrl()).endsWith("/상태%20확인");
    wireMock.verify(0, anyRequestedFor(anyUrl()));
  }

  // ── WD-178: 호출 직전 주소 재검사 ──

  /** 저장 뒤 내부 주소로 바뀐 연결의 「테스트」는 호출하지 않고 DOWN·한국어 사유를 돌려주고 저장한다. */
  @Test
  void testConnection_savedConnectionRepointedToLoopback_blockedWithoutCall() {
    stubHealthOk();
    Long id = createBypassingSaveCheck("WD178 saved");
    repointToLoopback(id, null);

    TestConnectionResponse result = apiConnectionService.testConnection(id);

    assertThat(result.ok()).isFalse();
    assertThat(result.status()).isNull();
    assertThat(result.errorMessage()).startsWith(LOOPBACK_BLOCKED).contains("127.0.0.1");
    assertThat(result.errorMessage()).doesNotContain(KEY);
    assertThat(result.responseBodyPreview()).isNull();
    assertThat(result.responseHeaders()).isEmpty();
    assertThat(result.responseContentType()).isNull();
    // 인증 헤더·키를 실은 요청이 내부 주소로 한 건도 나가지 않아야 한다.
    wireMock.verify(0, anyRequestedFor(anyUrl()));

    Record row = readStatus(id);
    assertThat(row.get(AC_LAST_STATUS)).isEqualTo("DOWN");
    assertThat(row.get(AC_LAST_ERROR)).isEqualTo(result.errorMessage());
  }

  /** 저장 전 테스트는 입력 검사에서 이미 막힌다(회귀) — 같은 한국어 사유로 거부되고 호출은 없다. */
  @Test
  void testConnectionPayload_loopback_rejectedWithoutCall() {
    stubHealthOk();
    useRealSsrfJudgement();

    assertThatThrownBy(
            () ->
                apiConnectionService.testConnectionPayload(
                    queryKeyReq("WD178 payload", "http://127.0.0.1:" + wireMock.port(), KEY)))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessageStartingWith(LOOPBACK_BLOCKED);
    wireMock.verify(0, anyRequestedFor(anyUrl()));
  }

  /** 상태 점검 스케줄러도 같은 검사를 거친다 — 호출 없이 DOWN 저장, UP→DOWN 전환 알림에 한국어 사유가 실린다. */
  @Test
  void scheduler_connectionRepointedToLoopback_storesDownAndNotifiesWithoutCall() {
    stubHealthOk();
    Long id = createBypassingSaveCheck("WD178 scheduler");
    repointToLoopback(id, "UP");

    scheduler.runOnce();

    wireMock.verify(0, anyRequestedFor(anyUrl()));
    Record row = readStatus(id);
    assertThat(row.get(AC_LAST_STATUS)).isEqualTo("DOWN");
    assertThat(row.get(AC_LAST_ERROR)).startsWith(LOOPBACK_BLOCKED).contains("127.0.0.1");
    // 상태 전환 알림은 감사 로그(STATUS_CHANGE)로 확인한다 — 알림 빈을 목으로 바꾸면 컨텍스트가 하나 더 뜬다(클래스 설명 참고).
    String auditDescription =
        inTenantFixture(
            () ->
                dsl.select(field(name("audit_log", "description"), String.class))
                    .from(table(name("audit_log")))
                    .where(field(name("audit_log", "resource"), String.class).eq("api_connection"))
                    .and(
                        field(name("audit_log", "resource_id"), String.class)
                            .eq(String.valueOf(id)))
                    .and(field(name("audit_log", "action_type"), String.class).eq("STATUS_CHANGE"))
                    .orderBy(field(name("audit_log", "id")).desc())
                    .limit(1)
                    .fetchOne(0, String.class));
    assertThat(auditDescription).as("UP→DOWN 전환 알림에 한국어 사유가 실린다").contains(LOOPBACK_BLOCKED);
  }

  /** 공개 주소로 판정되면 예전처럼 호출된다. 검사 대상은 키를 붙이기 전 URL(기준 URL + 헬스체크 경로)이다. */
  @Test
  void testConnection_publicJudged_stillCalls_andChecksUrlWithoutKey() {
    stubHealthOk();
    // 기본 목(판정 통과)으로 WireMock(localhost)을 공개 주소처럼 보이게 하는 기존 관례를 그대로 쓴다.
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD178 public", wireMockBase(), KEY), testUserId);
    clearInvocations(ssrfProtectionService);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isTrue();
    assertThat(result.status()).isEqualTo(200);
    wireMock.verify(1, getRequestedFor(urlEqualTo("/health?serviceKey=" + KEY)));
    verify(ssrfProtectionService, times(1)).validateUrl(wireMockBase() + "/health");
    verify(ssrfProtectionService, never()).validateUrl(argThat(u -> u != null && u.contains(KEY)));
  }

  /**
   * 리다이렉트는 미리보기·실행과 같은 규칙(RedirectFollower)으로 따라간다(WD-693) — 예전에는 따라가지 않고 3xx 를 결과로 돌려줘 같은 연결의 테스트와
   * 실행 결과가 달랐다. 결과는 마지막 응답이고, 표시 URL 은 처음 요청 주소(키 가림)다.
   */
  @Test
  void testConnection_302_followedLikeExecution() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse().withStatus(302).withHeader("Location", wireMockBase() + "/internal")));
    wireMock.stubFor(get(urlPathEqualTo("/internal")).willReturn(aResponse().withStatus(200)));
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD693 redirect", wireMockBase(), KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isTrue();
    assertThat(result.status()).isEqualTo(200);
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health?serviceKey=****9876");
    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/health")));
    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/internal")));
  }

  /** 리다이렉트 대상이 내부망이면 홉마다 하는 주소 검사로 막는다(WD-693) — 처음 주소(WireMock)만 검사를 통과시킨다. */
  @Test
  void testConnection_302ToInternalAddress_blocked() {
    org.mockito.Mockito.doAnswer(
            inv -> {
              String url = inv.getArgument(0);
              if (!url.startsWith(wireMockBase())) {
                inv.callRealMethod();
              }
              return null;
            })
        .when(ssrfProtectionService)
        .validateUrl(anyString());
    doCallRealMethod().when(ssrfProtectionService).validateResolvedAddress(any());
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse().withStatus(302).withHeader("Location", "http://127.0.0.1:1/meta")));
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD693 ssrf", wireMockBase(), KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isFalse();
    assertThat(result.status()).isNull();
    assertThat(result.errorMessage()).isEqualTo(LOOPBACK_BLOCKED + ": 127.0.0.1");
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health?serviceKey=****9876");
  }

  /** 리다이렉트 끝이 404 면 실패로 알린다(WD-693) — 상태·「HTTP 404」 문구는 예전 4xx 결과와 같다. */
  @Test
  void testConnection_302To404_reportedAsFailure() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse().withStatus(302).withHeader("Location", wireMockBase() + "/gone")));
    wireMock.stubFor(
        get(urlPathEqualTo("/gone")).willReturn(aResponse().withStatus(404).withBody("no such")));
    ApiConnectionResponse created =
        apiConnectionService.create(queryKeyReq("WD693 404", wireMockBase(), KEY), testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id());

    assertThat(result.ok()).isFalse();
    assertThat(result.status()).isEqualTo(404);
    assertThat(result.errorMessage()).isEqualTo("HTTP 404");
    assertThat(result.responseBodyPreview()).isEqualTo("no such");
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health?serviceKey=****9876");
  }

  /**
   * 300·304 는 따라가는 상태가 아니라 그대로 결과다(WD-693, RedirectLocations.isFollowed) — Location 으로 다시 요청하지 않는다.
   */
  @Test
  void testConnection_300And304_notFollowed() {
    for (int status : new int[] {300, 304}) {
      wireMock.resetAll();
      wireMock.stubFor(
          get(urlPathEqualTo("/health"))
              .willReturn(
                  aResponse()
                      .withStatus(status)
                      .withHeader("Location", wireMockBase() + "/internal")));
      wireMock.stubFor(get(urlPathEqualTo("/internal")).willReturn(aResponse().withStatus(200)));
      ApiConnectionResponse created =
          apiConnectionService.create(
              queryKeyReq("WD693 " + status, wireMockBase(), KEY), testUserId);

      TestConnectionResponse result = apiConnectionService.testConnection(created.id());

      assertThat(result.ok()).isFalse();
      assertThat(result.status()).isEqualTo(status);
      assertThat(result.errorMessage()).isEqualTo("HTTP " + status);
      wireMock.verify(1, getRequestedFor(urlPathEqualTo("/health")));
      wireMock.verify(0, getRequestedFor(urlPathEqualTo("/internal")));
    }
  }

  /**
   * 옛 연결(API_KEY + baseUrl 사용자 정보, WD-681 이관 안 함)의 비밀번호는 {@code SentSecrets} 에 없다(WD-699). 대상 서버가
   * 따라가지 않는 3xx(300)의 Location·다른 헤더로 사용자 정보가 든 URL 을 되울리면 예전에는 응답 헤더에 비밀번호가 그대로 나갔다 — 공용
   * 가림(scrubText)이 문장 안 URL 의 비밀번호를 {@code 아이디:****@} 로 가리므로 응답 헤더·오류 문구·요청 URL·DB 어디에도 비밀번호가 없다.
   */
  @Test
  void testConnection_legacyUserInfo_echoedInHeaders_passwordMasked() {
    String legacyPassword = "LegacyPw9";
    String echoed = "http://svc:" + legacyPassword + "@localhost:" + wireMock.port() + "/elsewhere";
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(300)
                    .withHeader("Location", echoed)
                    .withHeader("X-Echo-Url", "requested " + echoed + " ok")));
    Long id =
        apiConnectionService
            .create(queryKeyReq("WD699 legacy", wireMockBase(), KEY), testUserId)
            .id();
    int updated =
        inTenantFixture(
            () ->
                dsl.update(API_CONNECTION)
                    .set(
                        AC_BASE_URL,
                        "http://svc:" + legacyPassword + "@localhost:" + wireMock.port())
                    .where(AC_ID.eq(id))
                    .execute());
    assertThat(updated).as("옛 연결처럼 baseUrl 에 사용자 정보를 넣은 행이 1건이어야 한다").isEqualTo(1);

    TestConnectionResponse result = apiConnectionService.testConnection(id);

    assertThat(result.status()).isEqualTo(300);
    String masked = "http://svc:****@localhost:" + wireMock.port() + "/elsewhere";
    Map<String, String> headers = new java.util.TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    headers.putAll(result.responseHeaders());
    assertThat(headers.get("Location")).isEqualTo(masked);
    assertThat(headers.get("X-Echo-Url")).isEqualTo("requested " + masked + " ok");
    assertThat(String.valueOf(result.responseHeaders())).doesNotContain(legacyPassword);
    assertThat(String.valueOf(result.errorMessage())).doesNotContain(legacyPassword);
    assertThat(String.valueOf(result.requestUrl())).doesNotContain(legacyPassword);
    assertThat(String.valueOf(readStatus(id).get(AC_LAST_ERROR))).doesNotContain(legacyPassword);
  }

  // ── 상태 전환 알림·감사: 「테스트」·새로고침·주기 점검이 한 곳을 거친다(WD-189) ─────────────

  /** 연결을 만들고 직전 상태를 DB 에서 직접 맞춘다(주기 점검이 이미 한 번 본 연결). 0건 갱신이면 TC 가 공허하므로 1건을 단언한다. */
  private Long createWithStatus(String name, String lastStatus) {
    Long id = apiConnectionService.create(queryKeyReq(name, wireMockBase(), KEY), testUserId).id();
    int updated =
        inTenantFixture(
            () ->
                dsl.update(API_CONNECTION)
                    .set(AC_LAST_STATUS, lastStatus)
                    .where(AC_ID.eq(id))
                    .execute());
    assertThat(updated).isEqualTo(1);
    return id;
  }

  /** 이 연결의 상태 전환 감사(STATUS_CHANGE) 행 — 오래된 것부터. 알림과 같은 메서드에서 남으므로 행 수 = 알림 횟수다. */
  private List<Record> statusChanges(Long id) {
    return inTenantFixture(
        () ->
            dsl
                .select(AL_USER_ID, AL_USERNAME, AL_RESULT, AL_METADATA)
                .from(AUDIT_LOG)
                .where(AL_RESOURCE.eq("api_connection"))
                .and(AL_RESOURCE_ID.eq(String.valueOf(id)))
                .and(AL_ACTION_TYPE.eq("STATUS_CHANGE"))
                .orderBy(AL_ID.asc())
                .fetch()
                .stream()
                .map(r -> (Record) r)
                .toList());
  }

  private String testUsername() {
    return dsl.select(field(name("user", "username"), String.class))
        .from(USER_TABLE)
        .where(U_ID.eq(testUserId))
        .fetchOne(0, String.class);
  }

  private static void stubHealth(int status) {
    wireMock.stubFor(get(urlPathEqualTo("/health")).willReturn(aResponse().withStatus(status)));
  }

  /**
   * 끊긴 뒤 주기 점검 전에 「테스트」를 누르면 그 테스트가 끊김 알림·감사를 1회 남기고(행위자 = 누른 사용자), 이어진 주기 점검은 직전 상태가 이미 DOWN 이라 다시
   * 알리지 않는다. 다시 「테스트」해도 그대로면 알림이 없다. 예전에는 테스트가 상태만 DOWN 으로 저장해 주기 점검도 변화 없음으로 넘겨, 끊김이 알림·기록 없이
   * 사라졌다.
   */
  @Test
  void testConnection_upToDown_notifiesOnceAsUser_thenSchedulerAndRetestDoNotRepeat() {
    Long id = createWithStatus("WD189 down", "UP");
    stubHealth(503);

    TestConnectionResponse result = apiConnectionService.testConnection(id, testUserId);

    assertThat(result.ok()).isFalse();
    assertThat(readStatus(id).get(AC_LAST_STATUS)).isEqualTo("DOWN");
    List<Record> changes = statusChanges(id);
    assertThat(changes).as("테스트가 끊김을 처음 본 호출이므로 알림·감사 1회").hasSize(1);
    Record change = changes.get(0);
    assertThat(change.get(AL_USER_ID)).as("행위자는 테스트를 누른 사용자").isEqualTo(testUserId);
    assertThat(change.get(AL_USERNAME)).isEqualTo(testUsername());
    assertThat(change.get(AL_RESULT)).isEqualTo("FAILURE");
    assertThat(change.get(AL_METADATA)).contains("\"from\": \"UP\"").contains("\"to\": \"DOWN\"");

    // 이어진 주기 점검 — 같은 DOWN 이라 중복 알림이 없다.
    scheduler.runOnce();
    // 다시 「테스트」해도 상태 그대로면 알림이 없다.
    apiConnectionService.testConnection(id, testUserId);

    assertThat(statusChanges(id)).as("같은 끊김을 두 번 알리지 않는다").hasSize(1);
  }

  /** 끊긴 연결을 「테스트」로 복구 확인하면 복구 알림·감사가 1회 남는다(SUCCESS, DOWN→UP). */
  @Test
  void testConnection_downToUp_notifiesRecoveryAsUser() {
    Long id = createWithStatus("WD189 up", "DOWN");
    stubHealth(200);

    apiConnectionService.testConnection(id, testUserId);

    List<Record> changes = statusChanges(id);
    assertThat(changes).hasSize(1);
    assertThat(changes.get(0).get(AL_USER_ID)).isEqualTo(testUserId);
    assertThat(changes.get(0).get(AL_RESULT)).isEqualTo("SUCCESS");
    assertThat(changes.get(0).get(AL_METADATA))
        .contains("\"from\": \"DOWN\"")
        .contains("\"to\": \"UP\"");
  }

  /** 상태가 그대로(UP→UP)거나 첫 점검(null→UP)이면 알림·감사가 없다 — 기존 주기 점검 규칙과 같다. */
  @Test
  void testConnection_unchangedOrFirstCheck_noNotification() {
    stubHealth(200);
    Long same = createWithStatus("WD189 same", "UP");
    Long first =
        apiConnectionService
            .create(queryKeyReq("WD189 first", wireMockBase(), KEY), testUserId)
            .id();

    apiConnectionService.testConnection(same, testUserId);
    apiConnectionService.testConnection(first, testUserId);

    assertThat(statusChanges(same)).isEmpty();
    assertThat(statusChanges(first)).isEmpty();
    // 부하 중 가끔 DOWN 으로 저장돼 실패했다(WD-477) — 원인(헬스 체크 5초 시간 초과인지 다른 오류인지)을 다시 났을 때 로그로 가를 수 있게
    // 저장된 last_error 를 단언 설명에 싣는다(행은 한 번만 읽는다).
    Record firstRow = readStatus(first);
    assertThat(firstRow.get(AC_LAST_STATUS))
        .as("첫 점검도 상태는 저장된다 — last_error=%s", firstRow.get(AC_LAST_ERROR))
        .isEqualTo("UP");
  }

  /** 주기 점검이 먼저 전환을 보면 행위자는 시스템이다(user_id 없음, username=system). */
  @Test
  void scheduler_upToDown_notifiesOnceAsSystem() {
    Long id = createWithStatus("WD189 scheduler", "UP");
    stubHealth(503);

    scheduler.runOnce();

    List<Record> changes = statusChanges(id);
    assertThat(changes).hasSize(1);
    assertThat(changes.get(0).get(AL_USER_ID)).isNull();
    assertThat(changes.get(0).get(AL_USERNAME)).isEqualTo("system");
  }

  /** 「전체 새로고침」도 같은 경로 — 끊김을 처음 보면 알림·감사 1회, 행위자는 새로고침을 누른 사용자. */
  @Test
  void refreshAll_upToDown_notifiesOnceAsUser() throws Exception {
    Long id = createWithStatus("WD189 refresh", "UP");
    stubHealth(503);

    String jobId = apiConnectionService.refreshAllAsync(testUserId);
    awaitJobCompleted(jobId);

    assertThat(readStatus(id).get(AC_LAST_STATUS)).isEqualTo("DOWN");
    List<Record> changes = statusChanges(id);
    assertThat(changes).hasSize(1);
    assertThat(changes.get(0).get(AL_USER_ID)).isEqualTo(testUserId);
    assertThat(changes.get(0).get(AL_USERNAME)).isEqualTo(testUsername());
  }

  /** 새로고침 비동기 작업이 끝날 때까지 기다린다(다른 테스트가 남긴 느린 대상이 있어도 넉넉하게 60초). */
  private void awaitJobCompleted(String jobId) throws InterruptedException {
    long deadline = System.currentTimeMillis() + 60_000;
    while (System.currentTimeMillis() < deadline) {
      String stage = asyncJobService.getJobStatus(jobId, testUserId).stage();
      if ("COMPLETED".equals(stage) || "FAILED".equals(stage)) {
        assertThat(stage).isEqualTo("COMPLETED");
        return;
      }
      Thread.sleep(100);
    }
    throw new AssertionError("새로고침 작업이 60초 안에 끝나지 않았습니다: " + jobId);
  }

  // ── WD-639: 빈 비밀로 저장된 옛 연결과 주기 점검 ─────────────────────────────

  @Autowired private com.smartfirehub.apiconnection.repository.ApiConnectionRepository repository;
  @Autowired private EncryptionService encryptionService;
  @Autowired private tools.jackson.databind.ObjectMapper objectMapper;

  /**
   * 빈 비밀로 저장된 옛 연결(WD-588·WD-623 전 저장분)이 섞여 있어도 주기 점검은 멈추지 않는다 — 그 연결만 호출 없이 「… 입력하세요」 사유로 DOWN 이
   * 되고(전환 알림·감사 1회), 정상 연결은 그대로 UP 이며, 저장된 인증 정보는 손대지 않는다. 다음 점검은 이미 DOWN 이라 다시 알리지 않는다. 즉 일괄 DOWN
   * 은 「비밀이 빈 연결」에만, 한 번만 일어나고 데이터를 지우거나 바꾸지 않는다.
   */
  @Test
  void scheduler_legacyEmptySecretConnection_downOnceWithoutCall_othersUnaffected()
      throws Exception {
    stubHealthOk();
    Long healthy = createWithStatus("WD639 healthy", "UP");
    String encrypted =
        encryptionService.encrypt(objectMapper.writeValueAsString(Map.of("token", "")));
    Long legacy =
        inTenantFixture(
            () ->
                repository.save(
                    "WD639 legacy " + System.nanoTime(),
                    null,
                    "BEARER",
                    encrypted,
                    testUserId,
                    wireMockBase(),
                    "/health"));
    int marked =
        inTenantFixture(
            () ->
                dsl.update(API_CONNECTION)
                    .set(AC_LAST_STATUS, "UP")
                    .where(AC_ID.eq(legacy))
                    .execute());
    assertThat(marked).isEqualTo(1);

    scheduler.runOnce();
    scheduler.runOnce();

    // 빈 토큰 연결은 호출하지 않는다(쿼리 없는 /health 요청 0건), 정상 연결은 점검마다 호출된다
    wireMock.verify(0, getRequestedFor(urlEqualTo("/health")));
    wireMock.verify(2, getRequestedFor(urlEqualTo("/health?serviceKey=" + KEY)));
    Record legacyRow = readStatus(legacy);
    assertThat(legacyRow.get(AC_LAST_STATUS)).isEqualTo("DOWN");
    assertThat(legacyRow.get(AC_LAST_ERROR)).isEqualTo("Bearer 토큰을 입력하세요 (authConfig.token)");
    assertThat(readStatus(healthy).get(AC_LAST_STATUS)).isEqualTo("UP");
    assertThat(statusChanges(legacy)).as("UP→DOWN 알림·감사는 한 번뿐").hasSize(1);
    assertThat(statusChanges(healthy)).isEmpty();
    assertThat(apiConnectionService.getDecryptedAuthConfig(legacy)).containsEntry("token", "");
  }

  // ── WD-657: 연결 테스트도 파이프라인 실행과 같은 인증 규칙(ApiCallAuth.resolve) ─────────────────────────

  /** 저장 검사를 거치지 않고(검증 규칙 전 저장분·DB 직접 변경) authConfig 를 그대로 저장한 연결. */
  private Long saveRawConnection(String authType, Map<String, String> authConfig) throws Exception {
    String encrypted = encryptionService.encrypt(objectMapper.writeValueAsString(authConfig));
    return inTenantFixture(
        () ->
            repository.save(
                "WD657 raw " + System.nanoTime(),
                null,
                authType,
                encrypted,
                testUserId,
                wireMockBase(),
                "/health"));
  }

  /** 파이프라인 실행이 같은 연결로 보낼 인증 — 러너·실행기·미리보기가 쓰는 진입점 그대로다. */
  private ApiCallAuth.ResolvedAuth pipelineAuth(Long id) {
    return ApiCallAuth.resolve(
        apiConnectionService.getById(id), apiConnectionService.getDecryptedAuthConfig(id));
  }

  /**
   * 대문자 {@code QUERY} 로 저장된 API 키 연결 — 예전 연결 테스트는 소문자 query 만 알아 「키 위치는 header 또는 query 만」 으로 거절했지만
   * 파이프라인 실행은 쿼리로 보냈다. 이제 테스트도 실행과 같은 이름·키로 쿼리에 붙인다.
   */
  @Test
  void testConnection_upperCaseQueryPlacement_sendsSameQueryAsPipeline() throws Exception {
    stubHealthOk();
    Long id =
        saveRawConnection(
            "API_KEY", Map.of("placement", "QUERY", "paramName", "svc", "apiKey", "QKey657abc"));

    TestConnectionResponse result = apiConnectionService.testConnection(id, testUserId);

    var pipeline = pipelineAuth(id);
    assertThat(pipeline.isQueryApiKey()).isTrue();
    assertThat(result.ok()).isTrue();
    List<LoggedRequest> requests = wireMock.findAll(getRequestedFor(urlPathEqualTo("/health")));
    assertThat(requests).hasSize(1);
    assertThat(requests.get(0).getUrl())
        .isEqualTo("/health?" + pipeline.paramName() + "=" + pipeline.secret())
        .isEqualTo("/health?svc=QKey657abc");
    assertThat(requests.get(0).containsHeader("X-API-Key")).isFalse();
    assertThat(result.requestUrl()).doesNotContain("QKey657abc");
  }

  /**
   * 「Bearer abc」 처럼 접두어째 저장된 토큰 — 예전 연결 테스트는 「Authorization: Bearer Bearer abc」 를 보냈고 파이프라인 실행은
   * 「Bearer abc」 를 보냈다. 이제 둘이 같다. 대체 키(value)·key_name 도 실행처럼 읽는다.
   */
  @Test
  void testConnection_storedBearerPrefixAndAlternateKeys_sendSameHeaderAsPipeline()
      throws Exception {
    stubHealthOk();
    Long bearer = saveRawConnection("BEARER", Map.of("token", "Bearer abc657"));
    Long keyName =
        saveRawConnection("API_KEY", Map.of("key_name", " X-Alt657 ", "value", "AltKey657"));

    assertThat(apiConnectionService.testConnection(bearer, testUserId).ok()).isTrue();
    assertThat(apiConnectionService.testConnection(keyName, testUserId).ok()).isTrue();

    assertThat(pipelineAuth(bearer).secret()).isEqualTo("abc657");
    wireMock.verify(
        1,
        getRequestedFor(urlEqualTo("/health"))
            .withHeader("Authorization", equalTo("Bearer abc657")));
    assertThat(pipelineAuth(keyName).headerName()).isEqualTo("X-Alt657");
    wireMock.verify(
        1, getRequestedFor(urlEqualTo("/health")).withHeader("X-Alt657", equalTo("AltKey657")));
  }

  /**
   * 연결 테스트 응답 본문도 미리보기와 같은 본문 가림(AuthQueryMasker.maskBody)을 쓴다 — JSON 이스케이프(슬래시 앞 역슬래시)로 되울린 토큰은
   * 문자열 비교로 찾지 못해 예전에는 본문에 그대로 남았다.
   */
  @Test
  void testConnection_escapedEchoOfToken_bodyMasked() throws Exception {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"echo\":\"Esc\\/Tok657zz\"}")));
    Long id = saveRawConnection("BEARER", Map.of("token", "Esc/Tok657zz"));

    TestConnectionResponse result = apiConnectionService.testConnection(id, testUserId);

    assertThat(result.ok()).isTrue();
    assertThat(result.responseBodyPreview()).doesNotContain("Tok657").contains("****57zz");
  }

  // ── WD-681: BASIC 인증·baseUrl 사용자 정보 가림 ────────────────────────────────────

  /**
   * BASIC 연결 테스트는 「Authorization: Basic base64(아이디:비밀번호)」 를 보내고, 대상이 그 헤더·비밀번호를 되울려도 응답 본문에는 Base64
   * 덩어리도 비밀번호도 남지 않는다.
   */
  @Test
  void testConnection_basic_sendsBasicHeader_andEchoMasked() {
    String b64 =
        java.util.Base64.getEncoder()
            .encodeToString("alice:Pw681secret".getBytes(StandardCharsets.UTF_8));
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody(
                        "{\"headers\":{\"Authorization\":\"Basic "
                            + b64
                            + "\"},\"pw\":\"Pw681secret\"}")));
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD681 basic test",
                null,
                "BASIC",
                Map.of("username", "alice", "password", "Pw681secret"),
                wireMockBase(),
                "/health"),
            testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id(), testUserId);

    assertThat(result.ok()).isTrue();
    wireMock.verify(
        1,
        getRequestedFor(urlEqualTo("/health"))
            .withHeader("Authorization", equalTo("Basic " + b64)));
    assertThat(result.responseBodyPreview()).doesNotContain(b64).doesNotContain("Pw681secret");
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health");
  }

  /** 저장 전 테스트에서 baseUrl 의 사용자 정보는 BASIC 헤더로 옮겨 보내고, requestUrl 에는 남기지 않는다. */
  @Test
  void testConnectionPayload_basicUserInfo_sentAsHeaderNotInUrl() {
    stubHealthOk();
    String base = wireMockBase().replace("http://", "http://bob:Pw%40681@");

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            new CreateApiConnectionRequest("x", null, "BASIC", null, base, "/health"));

    assertThat(result.ok()).isTrue();
    String b64 =
        java.util.Base64.getEncoder().encodeToString("bob:Pw@681".getBytes(StandardCharsets.UTF_8));
    wireMock.verify(
        1,
        getRequestedFor(urlEqualTo("/health"))
            .withHeader("Authorization", equalTo("Basic " + b64)));
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health");
  }

  /**
   * 옛 연결(API_KEY + baseUrl 사용자 정보)의 연결 테스트 — 저장 원문으로 그대로 부르되(동작 유지), 응답 requestUrl·조회 응답 baseUrl 에는
   * 비밀번호가 가려진다.
   */
  @Test
  void testConnection_legacyUserInfo_requestUrlMasked() throws Exception {
    stubHealthOk();
    String raw = wireMockBase().replace("http://", "http://svc:LegacyPw681@");
    String encrypted =
        encryptionService.encrypt(
            objectMapper.writeValueAsString(Map.of("headerName", "X-Key", "apiKey", "k681key")));
    Long id =
        inTenantFixture(
            () ->
                repository.save(
                    "WD681 legacy " + System.nanoTime(),
                    null,
                    "API_KEY",
                    encrypted,
                    testUserId,
                    raw,
                    "/health"));

    TestConnectionResponse result = apiConnectionService.testConnection(id, testUserId);

    assertThat(result.requestUrl())
        .isEqualTo(wireMockBase().replace("http://", "http://svc:****@") + "/health")
        .doesNotContain("LegacyPw681");
    assertThat(apiConnectionService.getById(id).baseUrl()).doesNotContain("LegacyPw681");
    wireMock.verify(
        1, getRequestedFor(urlEqualTo("/health")).withHeader("X-Key", equalTo("k681key")));
  }

  // ── WD-753: 추가 인증 헤더 ─────────────────────────────────────────────────────

  /**
   * 저장된 연결 테스트는 메인 인증 헤더와 추가 헤더를 함께 보낸다 — 대상은 둘 다 있어야 200(없으면 401)이다. 대상이 받은 헤더 값을 본문으로 되울려도 결과 본문
   * 미리보기에는 두 값 모두 가려져 나간다.
   */
  @Test
  void testConnection_sendsExtraHeaders_andMasksEcho() {
    String apiKey = "wd753-main-key-1357";
    String keyId = "wd753-keyid-2468";
    wireMock.stubFor(
        get(urlPathEqualTo("/health")).atPriority(5).willReturn(aResponse().withStatus(401)));
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .atPriority(1)
            .withHeader("X-Key", equalTo(apiKey))
            .withHeader("X-Id", equalTo(keyId))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"X-Key\":\"" + apiKey + "\",\"X-Id\":\"" + keyId + "\"}")));
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD753 extra header test",
                null,
                "API_KEY",
                Map.of(
                    "placement",
                    "header",
                    "headerName",
                    "X-Key",
                    "apiKey",
                    apiKey,
                    "extraHeader:X-Id",
                    keyId),
                wireMockBase(),
                "/health"),
            testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id(), testUserId);

    assertThat(result.ok()).isTrue();
    assertThat(result.status()).isEqualTo(200);
    wireMock.verify(
        1,
        getRequestedFor(urlEqualTo("/health"))
            .withHeader("X-Key", equalTo(apiKey))
            .withHeader("X-Id", equalTo(keyId)));
    assertThat(result.responseBodyPreview())
        .isNotNull()
        .doesNotContain(apiKey)
        .doesNotContain(keyId)
        .contains("****2468");
    result.responseHeaders().values().forEach(v -> assertNoSecret(v, keyId));
    assertThat(readStatus(created.id()).get(AC_LAST_STATUS)).isEqualTo("UP");
  }

  // ── WD-998: 연결 테스트(GET)에 메서드를 바꾸는 헤더·쿼리 이름 거절 ──────────────────────────────

  /** API_KEY 헤더 배치의 평범한 설정 — 메서드 변경 이름이 없다. */
  private static final Map<String, String> HEADER_KEY_CFG =
      Map.of("placement", "header", "headerName", "X-Key", "apiKey", KEY);

  /** 시험 공용 — /health 가 /data?_method=DELETE 로 302 하고 /data 는 200 이다. */
  private void stubRedirectToMethodOverride() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(302)
                    .withHeader("Location", wireMockBase() + "/data?_method=DELETE")));
    wireMock.stubFor(get(urlPathEqualTo("/data")).willReturn(aResponse().withStatus(200)));
  }

  private CreateApiConnectionRequest overrideReq(
      String name, String authType, Map<String, String> cfg, String baseUrl, String path) {
    return new CreateApiConnectionRequest(name, null, authType, cfg, baseUrl, path);
  }

  /** 거절 공통 단언 — 이름만 담고 값(DELETE)·키는 없으며, 대상 서버에는 한 건도 가지 않는다. */
  private static void assertOverrideRejected(
      TestConnectionResponse r, String name, boolean header) {
    assertThat(r.ok()).isFalse();
    assertThat(r.errorMessage())
        .contains("연결 테스트에는 메서드를 바꾸는 " + (header ? "헤더" : "쿼리") + " " + name)
        .doesNotContain("DELETE")
        .doesNotContain(KEY);
    wireMock.verify(0, anyRequestedFor(anyUrl()));
  }

  /**
   * 기준 URL 쿼리의 _method — 저장된 연결 테스트가 호출 전에 막고 DOWN 상태를 남긴다. 헬스체크 경로를 비워 기준 URL 자체를 부르게 해, 경로가 쿼리 뒤에
   * 붙어 값이 「DELETE/health」 가 되지 않게 한다.
   */
  @Test
  void connectionTest_baseUrlMethodQuery_rejectsBeforeCall() {
    stubHealthOk();
    ApiConnectionResponse created =
        apiConnectionService.create(
            overrideReq(
                "WD998 base",
                "API_KEY",
                HEADER_KEY_CFG,
                wireMockBase() + "/api?_method=DELETE",
                null),
            testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id(), testUserId);

    assertOverrideRejected(result, "_method", false);
    assertThat(readStatus(created.id()).get(AC_LAST_STATUS)).isEqualTo("DOWN");
  }

  /** 헬스체크 경로의 쿼리 _method(평문 이름) — 저장 전 테스트 경로. 인코딩된 이름(%5Fmethod)은 아래 별도 시험. */
  @Test
  void connectionTest_methodQueryInHealthPath_rejects() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 path", "API_KEY", HEADER_KEY_CFG, wireMockBase(), "/health?_method=DELETE"));

    assertOverrideRejected(result, "_method", false);
    assertThat(result.errorMessage())
        .isEqualTo(
            "연결 테스트에는 메서드를 바꾸는 쿼리 _method 을(를) 보낼 수 없습니다 — 대상 서버가 GET 을 다른 메서드(쓰기)로 처리할 수 있습니다. 기본"
                + " URL·헬스체크 경로·인증 설정에서 이 이름을 빼세요");
  }

  /**
   * 쿼리 인증이 아닌 연결도 헬스체크 경로의 %5Fmethod 를 거절한다. 호출 URI 는 인코딩을 마친 URL 을 그대로 써(WD-991) %5F 가 대상에
   * 「_method」 로 디코딩돼 닿기 때문이다(WD-991 — %255F 로 다시 인코딩하지 않는다).
   */
  @Test
  void connectionTest_encodedMethodQueryInHealthPath_nonQueryAuth_rejects() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 enc path",
                "API_KEY",
                HEADER_KEY_CFG,
                wireMockBase(),
                "/health?%5Fmethod=DELETE"));

    assertOverrideRejected(result, "_method", false);
  }

  /** 추가 인증 헤더(extraHeader:)의 이름이 메서드 변경 헤더면 거절 — 값(DELETE)·토큰은 문구에 없다. */
  @Test
  void connectionTest_extraHeaderNamedOverride_rejects() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 extra",
                "BEARER",
                Map.of("token", KEY, "extraHeader:X-HTTP-Method-Override", "DELETE"),
                wireMockBase(),
                "/health"));

    assertOverrideRejected(result, "X-HTTP-Method-Override", true);
  }

  /** API_KEY 헤더 이름이 메서드 변경 헤더면 거절 — 저장 전 테스트 경로. */
  @Test
  void connectionTest_apiKeyHeaderNamedOverride_rejects() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 hdr",
                "API_KEY",
                Map.of(
                    "placement",
                    "header",
                    "headerName",
                    "X-HTTP-Method-Override",
                    "apiKey",
                    "DELETE"),
                wireMockBase(),
                "/health"));

    assertOverrideRejected(result, "X-HTTP-Method-Override", true);
  }

  /** API_KEY 쿼리 파라미터 이름이 _method 면 거절. */
  @Test
  void connectionTest_queryApiKeyNamedMethod_rejects() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 qkey",
                "API_KEY",
                Map.of("placement", "query", "paramName", "_method", "apiKey", "DELETE"),
                wireMockBase(),
                "/health"));

    assertOverrideRejected(result, "_method", false);
  }

  /** 리다이렉트 대상 쿼리에 _method 가 있으면 따라가지 않고 거절한다. */
  @Test
  void connectionTest_redirectToMethodOverrideQuery_rejectsWithoutFollowing() {
    stubRedirectToMethodOverride();

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq("WD998 redir", "API_KEY", HEADER_KEY_CFG, wireMockBase(), "/health"));

    assertThat(result.ok()).isFalse();
    assertThat(result.errorMessage())
        .isEqualTo(
            "연결 테스트 중 대상 서버가 메서드를 바꾸는 쿼리 _method 이(가) 붙은 주소로 리다이렉트해 따라가지 않았습니다 — 대상 서버가 GET 을 다른"
                + " 메서드(쓰기)로 처리할 수 있습니다. 대상 서버의 리다이렉트 주소를 확인하세요")
        .doesNotContain("DELETE")
        .doesNotContain(KEY);
    wireMock.verify(1, getRequestedFor(urlPathEqualTo("/health")));
    wireMock.verify(0, getRequestedFor(urlPathEqualTo("/data")));
  }

  /** 평범한 헤더·쿼리 이름이면 예전처럼 성공한다. */
  @Test
  void connectionTest_plainGet_stillSucceeds() {
    stubHealthOk();
    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 plain", "API_KEY", HEADER_KEY_CFG, wireMockBase(), "/health?page=1"));

    assertThat(result.ok()).isTrue();
  }

  /** 쿼리 API 키 연결은 호출 URI 를 확장 없이 만들어 %5Fmethod 가 대상에 디코딩돼 닿는다 — 헬스체크 경로·기준 URL 양쪽 모두 거절한다. */
  @Test
  void connectionTest_queryApiKey_encodedMethodName_rejects() {
    stubHealthOk();
    Map<String, String> cfg =
        Map.of("placement", "query", "paramName", "serviceKey", "apiKey", KEY);

    TestConnectionResponse inPath =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 qenc path", "API_KEY", cfg, wireMockBase(), "/health?%5Fmethod=DELETE"));
    assertOverrideRejected(inPath, "_method", false);

    // 헬스체크 경로를 비워(null) 기준 URL 자체를 부른다 — 경로가 쿼리 뒤에 붙지 않게.
    TestConnectionResponse inBase =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD998 qenc base", "API_KEY", cfg, wireMockBase() + "/api?%5Fmethod=DELETE", null));
    assertOverrideRejected(inBase, "_method", false);
  }

  /** 저장된 연결의 리다이렉트 거절도 DOWN 상태로 남는다(대상 /data 는 부르지 않음). */
  @Test
  void connectionTest_savedConnection_redirectToMethodOverride_endsDown() {
    stubRedirectToMethodOverride();
    ApiConnectionResponse created =
        apiConnectionService.create(
            overrideReq("WD998 saved redir", "API_KEY", HEADER_KEY_CFG, wireMockBase(), "/health"),
            testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id(), testUserId);

    assertThat(result.ok()).isFalse();
    assertThat(result.errorMessage()).contains("리다이렉트해 따라가지 않았습니다");
    wireMock.verify(0, getRequestedFor(urlPathEqualTo("/data")));
    assertThat(readStatus(created.id()).get(AC_LAST_STATUS)).isEqualTo("DOWN");
  }

  // ── WD-1999: Base URL 쿼리 토큰 ───────────────────────────────────────────────

  /** 기준 URL 쿼리의 토큰은 대상 서버에 원문으로 가고, 응답 requestUrl 에서만 가려진다(WD-1999). */
  @Test
  void baseUrlQueryToken_sentRawButMaskedInRequestUrl() {
    stubHealthOk();
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD1999 query token",
                null,
                "API_KEY",
                Map.of("placement", "header", "headerName", "X-Key", "apiKey", KEY),
                wireMockBase() + "/health?access_token=wd1999-secret",
                null),
            testUserId);

    TestConnectionResponse result = apiConnectionService.testConnection(created.id(), testUserId);

    assertThat(result.ok()).isTrue();
    assertThat(receivedUrl()).isEqualTo("/health?access_token=wd1999-secret");
    assertThat(result.requestUrl()).isEqualTo(wireMockBase() + "/health?access_token=****");
    assertThat(created.baseUrl()).doesNotContain("wd1999-secret");
  }

  /** 대상이 요청 URL 을 본문에 되울려도 연결 테스트 본문에는 Base URL 쿼리 토큰 원문이 남지 않는다(WD-1999). */
  @Test
  void baseUrlQueryToken_echoedBody_masked() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(200)
                    .withBody(
                        "{\"next\":\"https://e.com/api?access_token=wd1999-secret&page=2\"}")));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD1999 echo body",
                "API_KEY",
                HEADER_KEY_CFG,
                wireMockBase() + "/health?access_token=wd1999-secret",
                null));

    assertThat(receivedUrl()).isEqualTo("/health?access_token=wd1999-secret");
    assertThat(result.responseBodyPreview())
        .contains("access_token=****")
        .doesNotContain("wd1999-secret");
  }

  /** 따라가지 않는 3xx 의 Location 이 요청 쿼리를 되울려도 토큰 원문이 남지 않는다(WD-1999). */
  @Test
  void baseUrlQueryToken_echoedLocationHeader_masked() {
    wireMock.stubFor(
        get(urlPathEqualTo("/health"))
            .willReturn(
                aResponse()
                    .withStatus(300)
                    .withHeader("Location", "https://e.com/api?access_token=wd1999-secret")));

    TestConnectionResponse result =
        apiConnectionService.testConnectionPayload(
            overrideReq(
                "WD1999 echo location",
                "API_KEY",
                HEADER_KEY_CFG,
                wireMockBase() + "/health?access_token=wd1999-secret",
                null));

    assertThat(result.responseHeaders().toString())
        .contains("access_token=****")
        .doesNotContain("wd1999-secret");
  }
}
