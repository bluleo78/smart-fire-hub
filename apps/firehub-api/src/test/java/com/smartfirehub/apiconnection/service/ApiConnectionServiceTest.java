package com.smartfirehub.apiconnection.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.*;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doCallRealMethod;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.smartfirehub.apiconnection.dto.ApiConnectionReferencesResponse;
import com.smartfirehub.apiconnection.dto.ApiConnectionResponse;
import com.smartfirehub.apiconnection.dto.ApiConnectionSelectableResponse;
import com.smartfirehub.apiconnection.dto.CreateApiConnectionRequest;
import com.smartfirehub.apiconnection.dto.UpdateApiConnectionRequest;
import com.smartfirehub.apiconnection.exception.ApiConnectionException;
import com.smartfirehub.apiconnection.exception.ApiConnectionNameAlreadyExistsException;
import com.smartfirehub.apiconnection.exception.ApiConnectionNotFoundException;
import com.smartfirehub.apiconnection.repository.ApiConnectionRepository;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.CryptoException;
import com.smartfirehub.pipeline.service.executor.SsrfException;
import com.smartfirehub.pipeline.service.executor.SsrfProtectionService;
import com.smartfirehub.support.IntegrationTestBase;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Table;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * ApiConnectionService 통합 테스트. Phase 9: baseUrl 정규화, SSRF 검증(로컬 테스트 환경에서 localhost는 차단됨),
 * findSelectable slim 목록, testConnection은 Scheduler Task에서 통합 커버.
 */
class ApiConnectionServiceTest extends IntegrationTestBase {

  @Autowired private ApiConnectionService apiConnectionService;

  @Autowired private ApiConnectionRepository apiConnectionRepository;

  @Autowired private DSLContext dsl;

  /** RLS 가 걸린 테이블을 테스트가 직접 만질 때 쓰는 트랜잭션 경계 — GUC 주입의 유일한 통로다. */
  @Autowired private TransactionTemplate tx;

  @Autowired private ObjectMapper objectMapper;

  /**
   * SSRF 보호 서비스를 mock으로 교체 — 테스트 환경에서 DNS 해석이 불가한 외부 도메인 사용 허용. validateUrl은 아무 동작도 하지 않도록 기본
   * no-op으로 유지.
   */
  @MockitoBean private SsrfProtectionService ssrfProtectionService;

  private Long testUserId;

  private static final Table<?> USER_TABLE = table(name("user"));
  private static final Field<Long> U_ID = field(name("user", "id"), Long.class);
  private static final Field<String> U_USERNAME = field(name("user", "username"), String.class);
  private static final Field<String> U_PASSWORD = field(name("user", "password"), String.class);
  private static final Field<String> U_NAME = field(name("user", "name"), String.class);
  private static final Field<String> U_EMAIL = field(name("user", "email"), String.class);

  private static final Table<?> API_CONNECTION = table(name("api_connection"));
  private static final Field<Long> AC_CREATED_BY =
      field(name("api_connection", "created_by"), Long.class);

  /** 기본 테스트용 유효 요청 빌더 — 외부 URL 사용 (SSRF 검증 통과) */
  private CreateApiConnectionRequest validReq(String baseUrl) {
    return validReq(baseUrl, "Test Conn");
  }

  /**
   * 이름을 지정할 수 있는 오버로드. (#647) 이름 중복 검증이 추가된 이후로는 같은 테스트 안에서 커넥션을 여러 개 만들 때 이름이 겹치면 안 되므로, 겹칠 가능성이
   * 있는 호출부는 이 오버로드로 서로 다른 이름을 지정한다.
   */
  private CreateApiConnectionRequest validReq(String baseUrl, String name) {
    return new CreateApiConnectionRequest(
        name,
        null,
        "API_KEY",
        Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
        baseUrl,
        null);
  }

  @BeforeEach
  void setUp() {
    testUserId =
        dsl.insertInto(USER_TABLE)
            .set(U_USERNAME, "apiconn_testuser_" + System.nanoTime())
            .set(U_PASSWORD, "password")
            .set(U_NAME, "API Conn Test User")
            .set(U_EMAIL, "apiconn_" + System.nanoTime() + "@example.com")
            .returning(U_ID)
            .fetchOne(r -> r.get(U_ID));
  }

  @AfterEach
  void tearDown() {
    // FK 순서: api_connection → user
    // V96 이후 api_connection 에는 RLS 정책이 걸려 있다 — 트랜잭션 밖에서 지우면 GUC 가 없어
    // 정책이 전 행을 차단하고 0행 삭제로 조용히 끝난 뒤, 이어지는 user 삭제가 FK 로 터진다.
    // 그래서 도메인 정리는 반드시 테넌트 트랜잭션 안에서 한다("user" 는 전역 테이블이라 무관).
    tx.executeWithoutResult(
        s -> {
          dsl.deleteFrom(API_CONNECTION).where(AC_CREATED_BY.eq(testUserId)).execute();
          // 생성·수정·삭제 감사(WD-181)가 이 사용자를 행위자로 남긴다 — audit_log.user_id 는 "user" FK 라 먼저 지운다(RLS 대상이라
          // 테넌트 트랜잭션 안에서).
          dsl.execute("delete from audit_log where user_id = ?", testUserId);
        });
    dsl.deleteFrom(USER_TABLE).where(U_ID.eq(testUserId)).execute();
  }

  // ── 기존 테스트 (baseUrl 추가) ──────────────────────────────────────────────

  @Test
  void createAndGet_apiKeyConnection() {
    Map<String, String> authConfig =
        Map.of(
            "headerName", "X-API-Key",
            "apiKey", "my-super-secret-key-1234");
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "My API Key Conn",
            "Test API key connection",
            "API_KEY",
            authConfig,
            "https://api.example.com",
            null);

    ApiConnectionResponse created = apiConnectionService.create(req, testUserId);

    assertThat(created.id()).isNotNull();
    assertThat(created.name()).isEqualTo("My API Key Conn");
    assertThat(created.authType()).isEqualTo("API_KEY");
    assertThat(created.baseUrl()).isEqualTo("https://api.example.com");

    // 민감 키 "apiKey"는 마스킹
    assertThat(created.maskedAuthConfig().get("apiKey")).startsWith("****");
    // headerName은 민감하지 않으므로 원본 반환
    assertThat(created.maskedAuthConfig().get("headerName")).isEqualTo("X-API-Key");

    ApiConnectionResponse fetched = apiConnectionService.getById(created.id());
    assertThat(fetched.id()).isEqualTo(created.id());
    assertThat(fetched.name()).isEqualTo("My API Key Conn");
  }

  @Test
  void createAndGet_bearerConnection() {
    Map<String, String> authConfig = Map.of("token", "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig");
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "Bearer Conn",
            "A bearer token connection",
            "BEARER",
            authConfig,
            "https://auth.example.com",
            "/health");

    ApiConnectionResponse created = apiConnectionService.create(req, testUserId);

    assertThat(created.authType()).isEqualTo("BEARER");
    assertThat(created.healthCheckPath()).isEqualTo("/health");
    // "token" 키는 민감 — 마스킹
    assertThat(created.maskedAuthConfig().get("token")).startsWith("****");
    assertThat(created.maskedAuthConfig().get("token")).doesNotContain("eyJhbGciOiJIUzI1NiJ9");
  }

  /**
   * 추가 인증 헤더(WD-753) 값은 이름에 key/token 조각이 없어도 비밀 — 응답에서 API 키 규칙(****+끝 4자)으로 가리고, 저장값(복호화)은 원문이다.
   */
  @Test
  void createAndGet_extraHeaderValueMasked() {
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "WD753 extra header",
            null,
            "BEARER",
            Map.of("token", "tok12345", "extraHeader:X-Tenant", "tenant-9999"),
            "https://wd753.example.com",
            null);

    ApiConnectionResponse created = apiConnectionService.create(req, testUserId);

    assertThat(created.maskedAuthConfig()).containsEntry("extraHeader:X-Tenant", "****9999");
    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("extraHeader:X-Tenant", "tenant-9999");
  }

  @Test
  void getDecryptedAuthConfig_returnsPlaintext() {
    Map<String, String> authConfig = Map.of("token", "plaintext-bearer-token-xyz");
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "Decrypt Test", null, "BEARER", authConfig, "https://svc.example.com", null);
    ApiConnectionResponse created = apiConnectionService.create(req, testUserId);

    Map<String, String> decrypted = apiConnectionService.getDecryptedAuthConfig(created.id());

    assertThat(decrypted.get("token")).isEqualTo("plaintext-bearer-token-xyz");
  }

  // WD-588 — 새 연결에 비밀 필드가 없으면 500(null)·비밀 없는 저장({}) 대신 400 으로 거절한다.

  private CreateApiConnectionRequest createRequest(String authType, Map<String, String> config) {
    return new CreateApiConnectionRequest(
        "WD588 " + authType + " " + System.nanoTime(),
        null,
        authType,
        config,
        "https://a.example.com",
        null);
  }

  @Test
  void create_bearerWithNullAuthConfig_rejected400() {
    assertThatThrownBy(() -> apiConnectionService.create(createRequest("BEARER", null), testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");
  }

  @Test
  void create_bearerWithBlankToken_rejected400() {
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    createRequest("BEARER", Map.of("token", "  ")), testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");
  }

  @Test
  void create_apiKeyWithEmptyAuthConfig_rejected400() {
    assertThatThrownBy(
            () -> apiConnectionService.create(createRequest("API_KEY", Map.of()), testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");
  }

  @Test
  void create_apiKeyWithNullAuthConfig_rejected400() {
    assertThatThrownBy(
            () -> apiConnectionService.create(createRequest("API_KEY", null), testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");
  }

  @Test
  void update_changesNameAndDescription() {
    Map<String, String> authConfig = Map.of("apiKey", "original-key-value-5678");
    CreateApiConnectionRequest createReq =
        new CreateApiConnectionRequest(
            "Original Name",
            "Original Desc",
            "API_KEY",
            authConfig,
            "https://orig.example.com",
            null);
    ApiConnectionResponse created = apiConnectionService.create(createReq, testUserId);

    // name/description만 변경 — authConfig/baseUrl 미변경
    UpdateApiConnectionRequest updateReq =
        new UpdateApiConnectionRequest("Updated Name", "Updated Desc", null, null, null, null);
    ApiConnectionResponse updated =
        apiConnectionService.update(created.id(), updateReq, testUserId);

    assertThat(updated.name()).isEqualTo("Updated Name");
    assertThat(updated.description()).isEqualTo("Updated Desc");

    // 자격증명은 원본 유지
    Map<String, String> decrypted = apiConnectionService.getDecryptedAuthConfig(created.id());
    assertThat(decrypted.get("apiKey")).isEqualTo("original-key-value-5678");
  }

  @Test
  void update_changesAuthConfig() {
    Map<String, String> originalConfig = Map.of("token", "old-token-aaaa");
    CreateApiConnectionRequest createReq =
        new CreateApiConnectionRequest(
            "Token Conn", null, "BEARER", originalConfig, "https://token.example.com", null);
    ApiConnectionResponse created = apiConnectionService.create(createReq, testUserId);

    Map<String, String> newConfig = Map.of("token", "new-token-bbbb");
    UpdateApiConnectionRequest updateReq =
        new UpdateApiConnectionRequest("Token Conn", null, "BEARER", newConfig, null, null);
    apiConnectionService.update(created.id(), updateReq, testUserId);

    Map<String, String> decrypted = apiConnectionService.getDecryptedAuthConfig(created.id());
    assertThat(decrypted.get("token")).isEqualTo("new-token-bbbb");
  }

  /**
   * (#115) healthCheckPath 를 빈 문자열로 update 하면 DB 의 기존 값이 NULL 로 clear 되어야 한다. 기존에는 service 가
   * ""→null 로 정규화하고 repository 가 null 을 "미변경"으로 해석해서 clear 가 불가능했다.
   */
  @Test
  void update_emptyHealthCheckPath_clearsToNull() {
    CreateApiConnectionRequest createReq =
        new CreateApiConnectionRequest(
            "HC Clear",
            null,
            "API_KEY",
            Map.of("apiKey", "k"),
            "https://hc-clear.example.com",
            "/health");
    ApiConnectionResponse created = apiConnectionService.create(createReq, testUserId);
    assertThat(created.healthCheckPath()).isEqualTo("/health");

    // 빈 문자열로 update → clear
    UpdateApiConnectionRequest clearReq =
        new UpdateApiConnectionRequest(null, null, null, null, null, "");
    apiConnectionService.update(created.id(), clearReq, testUserId);

    ApiConnectionResponse afterClear = apiConnectionService.getById(created.id());
    assertThat(afterClear.healthCheckPath()).isNull();
  }

  /** (#115) healthCheckPath 가 null 인 update 는 기존 값을 유지해야 한다 (PATCH semantics). */
  @Test
  void update_nullHealthCheckPath_preservesExisting() {
    CreateApiConnectionRequest createReq =
        new CreateApiConnectionRequest(
            "HC Keep",
            null,
            "API_KEY",
            Map.of("apiKey", "k"),
            "https://hc-keep.example.com",
            "/health");
    ApiConnectionResponse created = apiConnectionService.create(createReq, testUserId);

    // healthCheckPath=null → 미변경
    UpdateApiConnectionRequest keepReq =
        new UpdateApiConnectionRequest("Renamed", null, null, null, null, null);
    apiConnectionService.update(created.id(), keepReq, testUserId);

    ApiConnectionResponse afterKeep = apiConnectionService.getById(created.id());
    assertThat(afterKeep.name()).isEqualTo("Renamed");
    assertThat(afterKeep.healthCheckPath()).isEqualTo("/health");
  }

  @Test
  void delete_removesConnection() {
    Map<String, String> authConfig = Map.of("apiKey", "delete-me-key-9999");
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "To Delete", null, "API_KEY", authConfig, "https://del.example.com", null);
    ApiConnectionResponse created = apiConnectionService.create(req, testUserId);
    Long id = created.id();

    apiConnectionService.delete(id, testUserId);

    assertThatThrownBy(() -> apiConnectionService.getById(id))
        .isInstanceOf(ApiConnectionNotFoundException.class)
        .hasMessage("API 연결을 찾을 수 없습니다: " + id);
  }

  @Test
  void getAll_returnsMultiple() {
    Map<String, String> config1 = Map.of("apiKey", "key-one-1111");
    Map<String, String> config2 = Map.of("token", "token-two-2222");

    apiConnectionService.create(
        new CreateApiConnectionRequest(
            "Conn One", null, "API_KEY", config1, "https://one.example.com", null),
        testUserId);
    apiConnectionService.create(
        new CreateApiConnectionRequest(
            "Conn Two", null, "BEARER", config2, "https://two.example.com", null),
        testUserId);

    List<ApiConnectionResponse> all = apiConnectionService.getAll();

    long ownedByTestUser = all.stream().filter(r -> r.createdBy().equals(testUserId)).count();
    assertThat(ownedByTestUser).isGreaterThanOrEqualTo(2);
  }

  /** 같은 접두어로 n 건을 만든다 — 공유 테스트 DB 의 다른 행과 섞이지 않도록 검색어를 고유하게 쓰는 용도(WD-1557). */
  private void createNamed(String prefix, int count) {
    for (int i = 0; i < count; i++) {
      apiConnectionService.create(
          validReq("https://paging.example.com", prefix + String.format("%02d", i)), testUserId);
    }
  }

  @Test
  void getPage_returnsTotalsAndSlice() {
    String prefix = "pg" + System.nanoTime() + "-";
    createNamed(prefix, 25);

    PageResponse<ApiConnectionResponse> first = apiConnectionService.getPage(0, 20, prefix);
    PageResponse<ApiConnectionResponse> second = apiConnectionService.getPage(1, 20, prefix);

    assertThat(first.content()).hasSize(20);
    assertThat(first.page()).isEqualTo(0);
    assertThat(first.size()).isEqualTo(20);
    assertThat(first.totalElements()).isEqualTo(25);
    assertThat(first.totalPages()).isEqualTo(2);
    assertThat(second.content()).hasSize(5);
    assertThat(second.page()).isEqualTo(1);
    // 쪽 사이에 겹치는 행이 없어야 한다.
    assertThat(second.content())
        .extracting(ApiConnectionResponse::id)
        .doesNotContainAnyElementsOf(
            first.content().stream().map(ApiConnectionResponse::id).toList());
  }

  @Test
  void getPage_search_filtersByName() {
    String token = "wx" + System.nanoTime();
    apiConnectionService.create(validReq("https://a.example.com", "기상청 " + token), testUserId);
    apiConnectionService.create(validReq("https://b.example.com", "다른 연결 " + token), testUserId);

    PageResponse<ApiConnectionResponse> result =
        apiConnectionService.getPage(0, 20, "기상청 " + token);

    assertThat(result.totalElements()).isEqualTo(1);
    assertThat(result.content())
        .extracting(ApiConnectionResponse::name)
        .containsExactly("기상청 " + token);
  }

  @Test
  void getPage_search_paddedSearchTrimsLikeUnpadded() {
    String token = "tr" + System.nanoTime();
    apiConnectionService.create(validReq("https://a.example.com", "기상청 " + token), testUserId);

    PageResponse<ApiConnectionResponse> plain = apiConnectionService.getPage(0, 20, "기상청 " + token);
    PageResponse<ApiConnectionResponse> padded =
        apiConnectionService.getPage(0, 20, "  기상청 " + token + "  ");

    assertThat(plain.totalElements()).isEqualTo(1);
    assertThat(padded.totalElements()).isEqualTo(plain.totalElements());
    assertThat(padded.content())
        .extracting(ApiConnectionResponse::id)
        .containsExactlyElementsOf(
            plain.content().stream().map(ApiConnectionResponse::id).toList());
  }

  // ── Phase 9 신규 테스트 ─────────────────────────────────────────────────────

  @Test
  void create_withBaseUrl_normalizesTrailingSlash() {
    // baseUrl 끝 슬래시는 저장 전 제거되어야 한다
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "Trailing Slash Test",
            null,
            "API_KEY",
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
            "https://api.example.com/",
            "/health");

    ApiConnectionResponse resp = apiConnectionService.create(req, testUserId);

    assertThat(resp.baseUrl()).isEqualTo("https://api.example.com");
    assertThat(resp.healthCheckPath()).isEqualTo("/health");
  }

  @Test
  void create_invalidBaseUrlScheme_throwsException() {
    // ftp:// 스킴은 허용하지 않는다
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "FTP Test",
            null,
            "API_KEY",
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
            "ftp://bad.com",
            null);

    assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
        .isInstanceOf(ApiConnectionException.class);
  }

  @Test
  void create_invalidBaseUrlScheme_carriesBaseUrlField() {
    // Base URL 거절은 화면이 칸 밑에 보일 수 있도록 field=baseUrl 을 싣는다(WD-1249)
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "FTP Field",
            null,
            "API_KEY",
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
            "ftp://x",
            null);

    assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
        .isInstanceOfSatisfying(
            ApiConnectionException.class,
            e -> assertThat(e.getField()).isEqualTo(ApiConnectionException.FIELD_BASE_URL));
  }

  @Test
  void create_loopbackBaseUrl_carriesBaseUrlFieldAndSameMessage() {
    // 내부망 거절도 field=baseUrl, 문구는 그대로(WD-1249) — SSRF 서비스는 mock 이라 실제 문구로 거절하게 한다
    doThrow(new SsrfException("내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.1"))
        .when(ssrfProtectionService)
        .validateUrl("http://127.0.0.1:6030");
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "Loopback Field",
            null,
            "API_KEY",
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
            "http://127.0.0.1:6030",
            null);

    assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
        .isInstanceOfSatisfying(
            ApiConnectionException.class,
            e -> {
              assertThat(e.getField()).isEqualTo("baseUrl");
              assertThat(e.getMessage()).contains("내부망 주소는 호출할 수 없습니다(루프백)");
            });
  }

  /**
   * 8진 표기 주소만 mock 이 아닌 실제 검사를 타게 한다(WD-1309). 문구를 mock 에 심으면 서비스 배관만 확인되므로, 실제
   * SsrfProtectionService 의 거부 판정과 문구가 저장·수정·테스트 경로까지 전달되는지를 함께 고정한다.
   */
  private void rejectOctalLoopback() {
    doCallRealMethod()
        .when(ssrfProtectionService)
        .validateUrl(org.mockito.ArgumentMatchers.startsWith("http://0177.0.0.1"));
  }

  /**
   * 실제 SSRF 검사의 비표준 IPv4 거부 문구가 ApiConnectionException 으로 전달됐는지 본다(WD-1309). 저장·수정 경로는 baseUrl 필드
   * 오류로 와야 하므로 {@code baseUrlField} 로 필드까지 확인한다.
   */
  private void assertNonCanonicalIpv4Rejected(
      org.assertj.core.api.ThrowableAssert.ThrowingCallable call, boolean baseUrlField) {
    assertThatThrownBy(call)
        .isInstanceOfSatisfying(
            ApiConnectionException.class,
            e -> {
              if (baseUrlField) {
                assertThat(e.getField()).isEqualTo(ApiConnectionException.FIELD_BASE_URL);
              }
              assertThat(e.getMessage()).contains("IP 주소는 203.0.113.10 처럼");
            });
  }

  /** 이 테스트 사용자가 만든 연결 행 수 — 거절된 생성이 행을 남기지 않았는지 본다(RLS 때문에 테넌트 트랜잭션 안에서 센다). */
  private int storedRowCount() {
    return tx.execute(s -> dsl.fetchCount(API_CONNECTION, AC_CREATED_BY.eq(testUserId)));
  }

  @Test
  void create_octalLoopbackBaseUrl_rejected() {
    // 0177.0.0.1 은 127.0.0.1 의 8진 표기다 — 저장 시 주소 검사가 막아 400(field=baseUrl)이고 행은 남지 않는다(WD-1309)
    rejectOctalLoopback();
    CreateApiConnectionRequest req = validReq("http://0177.0.0.1/", "Octal Loopback");

    assertNonCanonicalIpv4Rejected(() -> apiConnectionService.create(req, testUserId), true);
    assertThat(storedRowCount()).isZero();
  }

  @Test
  void update_octalLoopbackBaseUrl_rejected() {
    // 정상 주소로 만든 연결의 주소를 8진 표기 루프백으로 바꾸려 하면 거절되고 저장된 주소는 그대로다(WD-1309)
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://ok.example.com", "Octal Update"), testUserId);
    rejectOctalLoopback();
    UpdateApiConnectionRequest req =
        new UpdateApiConnectionRequest(null, null, null, null, "http://0177.0.0.1/", null);

    assertNonCanonicalIpv4Rejected(
        () -> apiConnectionService.update(created.id(), req, testUserId), true);
    assertThat(storedBaseUrl(created.id())).isEqualTo("https://ok.example.com");
  }

  @Test
  void testConnection_octalLoopbackUrl_rejected() {
    // 저장 전 테스트도 같은 주소 검사로 막혀 거절된다(WD-1309) — 저장 전 테스트는 행을 만들지 않으므로 행 수는 보지 않는다.
    rejectOctalLoopback();
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "Octal Test",
            null,
            "API_KEY",
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
            "http://0177.0.0.1:6010",
            "/api/v1/auth/me");

    assertNonCanonicalIpv4Rejected(() -> apiConnectionService.testConnectionPayload(req), false);
  }

  @Test
  void create_userInfoBaseUrlWithoutBasic_carriesBaseUrlField() {
    // 주소 안 사용자 정보 규칙 거절도 Base URL 칸을 지목한다(WD-1249 리뷰 후속) — BASIC 이 아닌(API_KEY) 인증인데 user:pw@ 가 든 주소
    CreateApiConnectionRequest req = validReq("https://user:pw@api.example.com", "UserInfo Field");

    assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
        .isInstanceOfSatisfying(
            ApiConnectionException.class,
            e -> {
              assertThat(e.getField()).isEqualTo(ApiConnectionException.FIELD_BASE_URL);
              assertThat(e.getMessage())
                  .isEqualTo(ApiConnectionService.USERINFO_NEEDS_BASIC_MESSAGE);
            });
  }

  @Test
  void findSelectable_returnsSlim_withoutAuthConfig() {
    // slim DTO에는 authConfig 필드가 없어야 한다 (컴파일 레벨 보장)
    // (#647) 이름 중복 검증이 추가되어 서로 다른 이름을 지정해야 한다.
    apiConnectionService.create(validReq("https://a.example.com", "Slim Test A"), testUserId);
    apiConnectionService.create(validReq("https://b.example.com", "Slim Test B"), testUserId);

    List<ApiConnectionSelectableResponse> list = apiConnectionService.findSelectable();

    long ownedByTestUser =
        list.stream()
            .filter(
                r ->
                    "https://a.example.com".equals(r.baseUrl())
                        || "https://b.example.com".equals(r.baseUrl()))
            .count();
    assertThat(ownedByTestUser).isGreaterThanOrEqualTo(2);

    // id, name, authType, baseUrl 필드만 존재 — authConfig 없음 (컴파일 타임 보장)
    ApiConnectionSelectableResponse first =
        list.stream()
            .filter(r -> "https://a.example.com".equals(r.baseUrl()))
            .findFirst()
            .orElseThrow();
    assertThat(first.id()).isNotNull();
    assertThat(first.name()).isEqualTo("Slim Test A");
    assertThat(first.authType()).isEqualTo("API_KEY");
    assertThat(first.baseUrl()).isEqualTo("https://a.example.com");
  }

  // ── #605: getReferences (삭제 전 참조 파이프라인 확인) ─────────────────────────

  private static final Table<?> PIPELINE = table(name("pipeline"));
  private static final Table<?> PIPELINE_STEP = table(name("pipeline_step"));

  /**
   * 테스트용 파이프라인 + API_CALL 스텝(주어진 apiConnectionId 참조)을 직접 INSERT 한다. 실제 서비스 경로(PipelineService)를 거치지
   * 않고 최소 컬럼만 채워, getReferences가 보는 FK 관계(pipeline_step.api_connection_id)만 재현한다.
   */
  private Long createPipelineWithApiCallStep(String pipelineName, Long apiConnectionId) {
    // pipeline/pipeline_step 모두 RLS(V96) 대상 — GUC는 트랜잭션 시작 시점에만 주입되므로
    // 별도 트랜잭션 경계(tx.executeWithoutResult) 안에서 INSERT 해야 한다.
    return tx.execute(
        s ->
            dsl.insertInto(PIPELINE)
                .set(field(name("pipeline", "name"), String.class), pipelineName)
                .set(field(name("pipeline", "created_by"), Long.class), testUserId)
                .returning(field(name("pipeline", "id"), Long.class))
                .fetchOne(
                    r -> {
                      Long pipelineId = r.get(field(name("pipeline", "id"), Long.class));
                      dsl.insertInto(PIPELINE_STEP)
                          .set(field(name("pipeline_step", "pipeline_id"), Long.class), pipelineId)
                          .set(field(name("pipeline_step", "name"), String.class), "call-step")
                          .set(
                              field(name("pipeline_step", "script_type"), String.class), "API_CALL")
                          .set(field(name("pipeline_step", "step_order"), Integer.class), 1)
                          .set(
                              field(name("pipeline_step", "api_connection_id"), Long.class),
                              apiConnectionId)
                          .execute();
                      return pipelineId;
                    }));
  }

  private void deletePipeline(Long pipelineId) {
    tx.executeWithoutResult(
        s -> {
          dsl.deleteFrom(PIPELINE_STEP)
              .where(field(name("pipeline_step", "pipeline_id"), Long.class).eq(pipelineId))
              .execute();
          dsl.deleteFrom(PIPELINE)
              .where(field(name("pipeline", "id"), Long.class).eq(pipelineId))
              .execute();
        });
  }

  @Test
  void getReferences_noReferences_returnsEmpty() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://noref.example.com"), testUserId);

    ApiConnectionReferencesResponse refs = apiConnectionService.getReferences(created.id());

    assertThat(refs.apiConnectionId()).isEqualTo(created.id());
    assertThat(refs.pipelines()).isEmpty();
    assertThat(refs.totalCount()).isZero();
  }

  @Test
  void getReferences_withReferencingPipeline_returnsPipeline() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://ref.example.com"), testUserId);
    String pipelineName = "inspector-fk-test-" + System.nanoTime();
    Long pipelineId = createPipelineWithApiCallStep(pipelineName, created.id());

    try {
      ApiConnectionReferencesResponse refs = apiConnectionService.getReferences(created.id());

      assertThat(refs.totalCount()).isEqualTo(1);
      assertThat(refs.pipelines()).hasSize(1);
      assertThat(refs.pipelines().get(0).id()).isEqualTo(pipelineId);
      // 리포지토리가 돌려주는 참조 파이프라인 행(ReferencingPipeline, WD-485)의 이름도 그대로 옮겨진다
      assertThat(refs.pipelines().get(0).name()).isEqualTo(pipelineName);
    } finally {
      deletePipeline(pipelineId);
    }
  }

  @Test
  void getReferences_nonExistentConnection_throwsException() {
    assertThatThrownBy(() -> apiConnectionService.getReferences(-1L))
        .isInstanceOf(ApiConnectionNotFoundException.class)
        .hasMessage("API 연결을 찾을 수 없습니다: -1");
  }

  // ── #647: 이름 중복 검증 ─────────────────────────────────────────────────────

  /** 동일 테넌트 내 같은 이름으로 두 번째 연결을 생성하면 409에 대응하는 예외로 거부되어야 한다. */
  @Test
  void create_duplicateName_throwsApiConnectionNameAlreadyExistsException() {
    String dupName = "Duplicate Name Test " + System.nanoTime();
    apiConnectionService.create(validReq("https://dup-a.example.com", dupName), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    validReq("https://dup-b.example.com", dupName), testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class)
        .hasMessageContaining(dupName);
  }

  /** 서로 다른 이름이면 baseUrl이 같아도 정상 생성되어야 한다 (이름만 검사 대상). */
  @Test
  void create_differentNames_sameBaseUrl_succeeds() {
    String baseUrl = "https://same-base.example.com";
    ApiConnectionResponse first =
        apiConnectionService.create(validReq(baseUrl, "Name A " + System.nanoTime()), testUserId);
    ApiConnectionResponse second =
        apiConnectionService.create(validReq(baseUrl, "Name B " + System.nanoTime()), testUserId);

    assertThat(first.id()).isNotEqualTo(second.id());
  }

  /** update()로 이름을 다른 기존 연결과 같은 이름으로 바꾸려 하면 거부되어야 한다. */
  @Test
  void update_toExistingName_throwsApiConnectionNameAlreadyExistsException() {
    String nameA = "Update Dup A " + System.nanoTime();
    String nameB = "Update Dup B " + System.nanoTime();
    apiConnectionService.create(validReq("https://update-dup-a.example.com", nameA), testUserId);
    ApiConnectionResponse connB =
        apiConnectionService.create(
            validReq("https://update-dup-b.example.com", nameB), testUserId);

    UpdateApiConnectionRequest updateReq =
        new UpdateApiConnectionRequest(nameA, null, null, null, null, null);

    assertThatThrownBy(() -> apiConnectionService.update(connB.id(), updateReq, testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class)
        .hasMessageContaining(nameA);
  }

  /** update()로 이름을 바꾸지 않고 다른 필드만 수정하면 자기 자신과의 "중복" 오탐 없이 성공해야 한다. */
  @Test
  void update_sameNameUnchanged_doesNotThrow() {
    String name = "Update Self " + System.nanoTime();
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://update-self.example.com", name), testUserId);

    UpdateApiConnectionRequest updateReq =
        new UpdateApiConnectionRequest(name, "새 설명", null, null, null, null);
    ApiConnectionResponse updated =
        apiConnectionService.update(created.id(), updateReq, testUserId);

    assertThat(updated.name()).isEqualTo(name);
    assertThat(updated.description()).isEqualTo("새 설명");
  }

  // ── WD-179: 가린 인증정보(****…)를 수정·생성 요청에 그대로 실어 보낸 경우 ─────────────────────────

  /**
   * 조회 결과의 maskedAuthConfig 를 그대로 수정 요청에 실어 보내면 저장된 토큰이 바뀌지 않아야 한다(WD-179). 예전에는 {@code ****3456} 이
   * 그대로 암호화 저장돼 이후 호출이 모두 인증 실패했다.
   */
  @Test
  void update_echoedMaskedAuthConfig_keepsStoredSecret() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "Masked Echo " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "real-bearer-token-3456"),
                "https://masked-echo.example.com",
                null),
            testUserId);
    Map<String, String> masked = apiConnectionService.getById(created.id()).maskedAuthConfig();
    assertThat(masked.get("token")).isEqualTo("****3456");

    ApiConnectionResponse updated =
        apiConnectionService.update(
            created.id(),
            new UpdateApiConnectionRequest(null, null, "BEARER", masked, null, null),
            testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()).get("token"))
        .isEqualTo("real-bearer-token-3456");
    assertThat(updated.maskedAuthConfig().get("token")).isEqualTo("****3456");
  }

  /** 저장값의 가린 형태와 다른 가린 값(****0000)은 400(IllegalArgumentException)으로 거절되고 저장값은 그대로여야 한다. */
  @Test
  void update_foreignMaskedValue_rejectedAndStoredSecretUnchanged() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "Masked Foreign " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "real-bearer-token-3456"),
                "https://masked-foreign.example.com",
                null),
            testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null, null, null, Map.of("token", "****0000"), null, null),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("authConfig.token")
        .hasMessageContaining("가려진 값")
        // 거절 문구에 저장된 원문(이나 그 끝 4자)이 실리면 안 된다
        .satisfies(
            e ->
                assertThat(e.getMessage())
                    .doesNotContain("real-bearer-token")
                    .doesNotContain("3456"));

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()).get("token"))
        .isEqualTo("real-bearer-token-3456");
  }

  /** 가린 apiKey 는 그대로 둔 채 비밀이 아닌 필드(paramName)와 이름만 바꾸면 — 비밀은 유지되고 다른 필드는 반영돼야 한다. */
  @Test
  void update_maskedSecretWithOtherFieldChanges_keepsSecretAndAppliesOthers() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "Masked Query " + System.nanoTime(),
                null,
                "API_KEY",
                Map.of("placement", "query", "paramName", "serviceKey", "apiKey", "query-key-9876"),
                "https://masked-query.example.com",
                null),
            testUserId);
    Map<String, String> edited =
        new java.util.HashMap<>(apiConnectionService.getById(created.id()).maskedAuthConfig());
    edited.put("paramName", "authKey");
    String newName = "Masked Query Renamed " + System.nanoTime();

    ApiConnectionResponse updated =
        apiConnectionService.update(
            created.id(),
            new UpdateApiConnectionRequest(newName, null, null, edited, null, null),
            testUserId);

    Map<String, String> decrypted = apiConnectionService.getDecryptedAuthConfig(created.id());
    assertThat(decrypted.get("apiKey")).isEqualTo("query-key-9876");
    assertThat(decrypted.get("paramName")).isEqualTo("authKey");
    assertThat(decrypted.get("placement")).isEqualTo("query");
    assertThat(updated.name()).isEqualTo(newName);
  }

  /**
   * authType 이 바뀌면 같은 이름의 필드라도 저장값을 쓰지 않는다 — 끝 4자가 맞는 가린 값이라도 거절된다. 가린 값은 새 방식의 비밀로 쓸 수 없으므로 일반 가린
   * 값 문구보다 WD-180 문구(새 방식의 인증 정보를 입력하라)가 먼저다(WD-623).
   */
  @Test
  void update_maskedValueWithChangedAuthType_rejected() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "Masked AuthType " + System.nanoTime(),
                null,
                "API_KEY",
                Map.of("headerName", "X-Key", "apiKey", "token-like-key-1111", "token", "t-1111"),
                "https://masked-authtype.example.com",
                null),
            testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null, null, "BEARER", Map.of("token", "****1111"), null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("인증 방식을 BEARER(으)로 바꾸려면 새 방식의 인증 정보(authConfig.token)를 함께 입력하세요");

    assertThat(apiConnectionService.getById(created.id()).authType()).isEqualTo("API_KEY");
  }

  /** 새 실제 값을 보내면 정상 교체된다(회귀) — 가린 값 처리가 일반 교체를 막지 않는다. */
  @Test
  void update_newRealSecret_replacesStoredSecret() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "Masked Replace " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "old-bearer-token-3456"),
                "https://masked-replace.example.com",
                null),
            testUserId);

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null, null, "BEARER", Map.of("token", "new-bearer-token-7777"), null, null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()).get("token"))
        .isEqualTo("new-bearer-token-7777");
  }

  /** 생성은 저장값이 없으니 가린 값을 유지할 것도 없다 — 400(IllegalArgumentException)으로 거절되고 행이 생기지 않아야 한다. */
  @Test
  void create_maskedSecret_rejected() {
    String name = "Masked Create " + System.nanoTime();
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    new CreateApiConnectionRequest(
                        name,
                        null,
                        "API_KEY",
                        Map.of("headerName", "X-Key", "apiKey", "****1234"),
                        "https://masked-create.example.com",
                        null),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("authConfig.apiKey")
        .hasMessageContaining("가려진 값");

    assertThat(apiConnectionService.getAll()).noneMatch(c -> name.equals(c.name()));
  }

  /** 저장 전 테스트도 가린 값을 인증 값으로 보내지 않는다 — 외부 호출 전에 400 으로 거절된다. */
  @Test
  void testConnectionPayload_maskedSecret_rejected() {
    assertThatThrownBy(
            () ->
                apiConnectionService.testConnectionPayload(
                    new CreateApiConnectionRequest(
                        "Masked Test",
                        null,
                        "BEARER",
                        Map.of("token", "****1234"),
                        "https://masked-test.example.com",
                        null)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("authConfig.token");
  }

  // ── WD-180: 인증 방식 변경 검증 ─────────────────────────────────────────────

  /** 저장된 인증 방식·비밀이 그대로인지 확인한다 — 거절된 수정이 아무것도 바꾸지 않았음을 DB 에서 다시 읽어 증명한다. */
  private void assertAuthUnchanged(Long id, String authType, String secretKey, String secret) {
    assertThat(apiConnectionService.getById(id).authType()).isEqualTo(authType);
    assertThat(apiConnectionService.getDecryptedAuthConfig(id).get(secretKey)).isEqualTo(secret);
  }

  /**
   * authConfig 없이 authType 만 BEARER 로 바꾸면 400 으로 거절된다. 예전에는 검증 없이 저장돼 토큰 없는 BEARER 가 되었고 인증 헤더 없이
   * 호출되면서도 오류가 없었다.
   */
  @Test
  void update_authTypeOnlyToBearer_withoutAuthConfig_rejectedAndUnchanged() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd180-only.example.com"), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(null, null, "BEARER", null, null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("인증 방식을 BEARER(으)로 바꾸려면 새 방식의 인증 정보(authConfig.token)를 함께 입력하세요");

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
  }

  /**
   * 방식을 바꾸면서 새 방식의 비밀 필드가 없는 authConfig({@code {}}·옛 방식 필드만)도 같은 이유로 거절한다 — null 만 막으면 신고된 「인증 헤더
   * 없이 호출」이 그대로 재현된다.
   */
  @Test
  void update_authTypeChangedWithoutNewSecretField_rejectedAndUnchanged() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd180-empty.example.com"), testUserId);

    for (Map<String, String> config :
        List.of(Map.<String, String>of(), Map.of("apiKey", "new-key"), Map.of("token", "  "))) {
      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      created.id(),
                      new UpdateApiConnectionRequest(null, null, "BEARER", config, null, null),
                      testUserId))
          .as("authConfig=%s", config)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessageContaining("authConfig.token");
    }

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
  }

  /**
   * 지원 목록 밖의 authType 은 authConfig 가 없어도 수정에서 400 한국어로 거절된다. 예전에는 OAUTH2 가 200 으로 저장됐고 FOO 는 DB
   * CHECK 제약에 걸려 409 일반 문구가 됐다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"OAUTH2", "FOO"})
  void update_unsupportedAuthType_rejectedInKoreanAndUnchanged(String authType) {
    ApiConnectionResponse created =
        apiConnectionService.create(
            validReq("https://wd180-upd-" + authType.toLowerCase() + ".example.com"), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(null, null, authType, null, null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("지원하지 않는 인증 방식입니다: " + authType + " (사용 가능: API_KEY, BEARER, BASIC)");

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
  }

  /** 생성도 지원 목록 밖의 authType 을 400 한국어로 거절하고 행을 만들지 않는다. */
  @ParameterizedTest
  @ValueSource(strings = {"OAUTH2", "FOO"})
  void create_unsupportedAuthType_rejectedInKorean(String authType) {
    String name = "WD180 create " + authType + " " + System.nanoTime();
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    new CreateApiConnectionRequest(
                        name,
                        null,
                        authType,
                        Map.of("token", "tok"),
                        "https://wd180-create.example.com",
                        null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("지원하지 않는 인증 방식입니다: " + authType + " (사용 가능: API_KEY, BEARER, BASIC)");

    assertThat(apiConnectionService.getAll()).noneMatch(c -> name.equals(c.name()));
  }

  /** 새 방식에 맞는 authConfig 를 함께 보내면 방식이 정상으로 바뀐다(회귀) — 옛 방식의 비밀은 남지 않는다. */
  @Test
  void update_authTypeChangedWithMatchingAuthConfig_succeeds() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd180-ok.example.com"), testUserId);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            created.id(),
            new UpdateApiConnectionRequest(
                null, null, "BEARER", Map.of("token", "wd180-new-token"), null, null),
            testUserId);

    assertThat(updated.authType()).isEqualTo("BEARER");
    Map<String, String> decrypted = apiConnectionService.getDecryptedAuthConfig(created.id());
    assertThat(decrypted.get("token")).isEqualTo("wd180-new-token");
    assertThat(decrypted).doesNotContainKey("apiKey");
  }

  /** authType 이 그대로이고 authConfig 가 없으면 저장된 비밀을 유지한다(현행 유지 회귀). */
  @Test
  void update_sameAuthTypeWithoutAuthConfig_keepsStoredSecret() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd180-same.example.com"), testUserId);
    String newName = "WD180 renamed " + System.nanoTime();

    ApiConnectionResponse updated =
        apiConnectionService.update(
            created.id(),
            new UpdateApiConnectionRequest(newName, null, "API_KEY", null, null, null),
            testUserId);

    assertThat(updated.name()).isEqualTo(newName);
    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
  }

  // ── WD-623: 비밀 필드가 비면(정규화 뒤 포함) 수정·생성·저장 전 테스트 모두 400 ──────────────────────

  /** BEARER 연결을 하나 만든다 — 저장 토큰은 {@code wd623-stored-token}. */
  private Long createBearer(String label) {
    return apiConnectionService
        .create(
            new CreateApiConnectionRequest(
                "WD623 " + label + " " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "wd623-stored-token"),
                "https://wd623.example.com",
                null),
            testUserId)
        .id();
  }

  /**
   * 인증 방식을 그대로 둔 수정에서 authConfig 의 토큰이 비거나({@code {}}·빈 문자열) 접두어만 있으면(「Bearer 」) 400 으로 거절하고 저장된
   * 토큰을 그대로 둔다. 예전에는 방식이 바뀔 때만 비밀 필드를 봐서 200 으로 저장된 토큰을 빈 값(또는 「Bearer」)으로 덮었다.
   */
  @Test
  void update_sameAuthTypeWithBlankToken_rejectedAndStoredTokenUnchanged() {
    Long id = createBearer("blank-token");

    for (Map<String, String> config :
        List.of(
            Map.<String, String>of(),
            Map.of("token", ""),
            Map.of("token", "   "),
            Map.of("token", "Bearer   "),
            Map.of("token", "bearer"))) {
      for (String authType : Arrays.asList("BEARER", null)) {
        assertThatThrownBy(
                () ->
                    apiConnectionService.update(
                        id,
                        new UpdateApiConnectionRequest(null, null, authType, config, null, null),
                        testUserId))
            .as("authType=%s authConfig=%s", authType, config)
            .isExactlyInstanceOf(ApiConnectionException.class)
            .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");
      }
    }

    assertAuthUnchanged(id, "BEARER", "token", "wd623-stored-token");
  }

  /** API_KEY 방식 그대로 키 값을 공백·빈 값으로 보내도 400 이고 저장된 키는 그대로다. */
  @Test
  void update_sameAuthTypeWithBlankApiKey_rejectedAndStoredKeyUnchanged() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd623-key.example.com"), testUserId);

    for (Map<String, String> config :
        List.of(
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "  "),
            Map.of("placement", "header", "headerName", "X-Key"))) {
      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      created.id(),
                      new UpdateApiConnectionRequest(null, null, "API_KEY", config, null, null),
                      testUserId))
          .as("authConfig=%s", config)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");
    }

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
  }

  /** 비밀 유지 경로는 막히지 않는다(회귀) — authConfig 미전송·가린 값 그대로는 유지, 새 토큰은 교체(접두어는 뗀다). */
  @Test
  void update_secretPreservingPaths_stillAllowed() {
    Long id = createBearer("preserve");
    Map<String, String> masked = apiConnectionService.getById(id).maskedAuthConfig();

    apiConnectionService.update(
        id,
        new UpdateApiConnectionRequest(
            "WD623 renamed " + System.nanoTime(), null, null, null, null, null),
        testUserId);
    assertAuthUnchanged(id, "BEARER", "token", "wd623-stored-token");

    apiConnectionService.update(
        id, new UpdateApiConnectionRequest(null, null, "BEARER", masked, null, null), testUserId);
    assertAuthUnchanged(id, "BEARER", "token", "wd623-stored-token");

    apiConnectionService.update(
        id,
        new UpdateApiConnectionRequest(
            null, null, null, Map.of("token", "Bearer wd623-new-token"), null, null),
        testUserId);
    assertAuthUnchanged(id, "BEARER", "token", "wd623-new-token");
  }

  /** 인증 방식을 바꾸면서 새 방식 토큰이 접두어뿐이면 정규화 뒤 빈 값이라 WD-180 문구로 거절한다(예전에는 「Bearer」 로 저장됐다). */
  @Test
  void update_authTypeChangedWithPrefixOnlyToken_rejectedWithWd180Message() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd623-change.example.com"), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null, null, "BEARER", Map.of("token", "Bearer   "), null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("인증 방식을 BEARER(으)로 바꾸려면 새 방식의 인증 정보(authConfig.token)를 함께 입력하세요");

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
  }

  /** 생성도 정규화 뒤 값으로 본다 — 접두어만 있는 토큰은 400 이고 행이 생기지 않는다(WD-588 검사의 구멍). */
  @ParameterizedTest
  @ValueSource(strings = {"Bearer   ", "bearer", "BEARER"})
  void create_prefixOnlyToken_rejected(String token) {
    CreateApiConnectionRequest req = createRequest("BEARER", Map.of("token", token));

    assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");

    assertThat(apiConnectionService.getAll()).noneMatch(c -> req.name().equals(c.name()));
  }

  /** 접두어 + 토큰은 접두어만 떼고, 「bearer」 로 시작하는 단어 토큰은 그대로 저장한다(회귀). */
  @Test
  void create_bearerPrefixStrippedButBearerLikeWordKept() {
    ApiConnectionResponse prefixed =
        apiConnectionService.create(
            createRequest("BEARER", Map.of("token", "Bearer abc")), testUserId);
    ApiConnectionResponse word =
        apiConnectionService.create(
            createRequest("BEARER", Map.of("token", "bearerXYZ")), testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(prefixed.id()))
        .containsEntry("token", "abc");
    assertThat(apiConnectionService.getDecryptedAuthConfig(word.id()))
        .containsEntry("token", "bearerXYZ");
  }

  /**
   * 저장 전 테스트도 비밀 필드가 비면 대상 서버를 부르지 않고 400 으로 안내한다. 예전에는 빈 인증으로 호출해 대상 서버의 401/403 만 보였다. 주소
   * 검사(SSRF) 보다 앞에서 거절되므로 그 검사도 불리지 않는다 — 호출 전 단계라는 증거.
   */
  @Test
  void testConnectionPayload_blankSecret_rejectedWithoutCall() {
    List<Map<String, String>> configs = new ArrayList<>();
    configs.add(null);
    configs.add(Map.of());
    configs.add(Map.of("token", ""));
    configs.add(Map.of("token", "Bearer   "));

    for (Map<String, String> config : configs) {
      assertThatThrownBy(
              () ->
                  apiConnectionService.testConnectionPayload(
                      new CreateApiConnectionRequest(
                          "WD623 test",
                          null,
                          "BEARER",
                          config,
                          "https://wd623-test.example.com",
                          null)))
          .as("authConfig=%s", config)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");
    }
    assertThatThrownBy(
            () ->
                apiConnectionService.testConnectionPayload(
                    new CreateApiConnectionRequest(
                        "WD623 test key",
                        null,
                        "API_KEY",
                        Map.of("placement", "query", "paramName", "serviceKey"),
                        "https://wd623-test.example.com",
                        null)))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");

    verify(ssrfProtectionService, never()).validateUrl(anyString());
  }

  // ── WD-623 코드리뷰: 오류 우선순위·저장된 빈 비밀·입력 검증 순서 ──────────────────────

  /**
   * 서비스 검사를 거치지 않고 저장소에 바로 저장한다 — 옛 저장분·읽을 수 없는 저장값을 흉내 내는 helper 들이 함께 쓴다. 이름은 접두어 뒤에 시각을 붙여 테스트끼리
   * 겹치지 않게 한다.
   *
   * @param encryptedConfig 저장할 authConfig 암호문(그대로 저장한다)
   */
  private Long saveRaw(String namePrefix, String authType, String encryptedConfig, String baseUrl) {
    return tx.execute(
        s ->
            apiConnectionRepository.save(
                namePrefix + System.nanoTime(),
                null,
                authType,
                encryptedConfig,
                testUserId,
                baseUrl,
                null));
  }

  /** 검사 없이(예전 버전에서) 저장된 연결을 흉내 낸다 — 서비스 검사를 거치지 않고 암호화한 authConfig 를 바로 저장한다. */
  private Long saveLegacy(String authType, Map<String, String> authConfig) throws Exception {
    String encrypted = encryptionService.encrypt(objectMapper.writeValueAsString(authConfig));
    return saveRaw("WD623 legacy ", authType, encrypted, "https://wd623-legacy.example.com");
  }

  /**
   * WD-647 — 복호화 authConfig 의 authType 은 연결의 auth_type 컬럼이 이긴다. 예전에는 putIfAbsent 라 JSON 안의 다른
   * authType 키가 남아, 빈 비밀 검사(컬럼 기준)와 실제 호출(JSON 기준)이 다른 방식으로 판정했다.
   */
  @Test
  void getDecryptedAuthConfig_columnAuthTypeOverridesJsonAuthType() throws Exception {
    Long id = saveLegacy("BEARER", Map.of("authType", "API_KEY", "token", "t647"));

    assertThat(apiConnectionService.getDecryptedAuthConfig(id))
        .containsEntry("authType", "BEARER")
        .containsEntry("token", "t647");
  }

  /** 비밀이 빠졌으면 헤더 이름·파라미터 이름 등 다른 필드 오류보다 「… 입력하세요」 가 먼저다 — 생성·수정·저장 전 테스트 모두. */
  @Test
  void missingSecret_takesPrecedenceOverOtherFieldErrors() {
    Map<String, String> badHeaderNoKey = Map.of("placement", "header", "headerName", "X API Key");
    Map<String, String> blankParamNoKey = Map.of("placement", "query", "paramName", "");

    for (Map<String, String> config : List.of(badHeaderNoKey, blankParamNoKey)) {
      assertThatThrownBy(
              () -> apiConnectionService.create(createRequest("API_KEY", config), testUserId))
          .as("create %s", config)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");
      assertThatThrownBy(
              () -> apiConnectionService.testConnectionPayload(createRequest("API_KEY", config)))
          .as("test %s", config)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");
    }

    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd623-prec.example.com"), testUserId);
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(null, null, null, badHeaderNoKey, null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("API 키를 입력하세요 (authConfig.apiKey)");
    // 방식 변경이면 WD-180 문구가 헤더 이름 오류보다 먼저다
    Long bearerId = createBearer("prec-change");
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    bearerId,
                    new UpdateApiConnectionRequest(
                        null, null, "API_KEY", badHeaderNoKey, null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("인증 방식을 API_KEY(으)로 바꾸려면 새 방식의 인증 정보(authConfig.apiKey)를 함께 입력하세요");
    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "secret");
    assertAuthUnchanged(bearerId, "BEARER", "token", "wd623-stored-token");
  }

  /**
   * 빈 비밀로 저장된 옛 연결은 연결 테스트(·주기 점검)에서 대상 서버를 부르지 않고 무엇을 채워야 하는지 보인다. 예전에는 빈 인증으로 호출해 대상의 401/403 만
   * 보였다. 주소 검사(SSRF)도 불리지 않는다 — 호출 전 단계라는 증거.
   */
  @Test
  void testConnection_storedEmptySecret_reportsMissingSecretWithoutCall() throws Exception {
    Long bearerId = saveLegacy("BEARER", Map.of("token", ""));
    Long prefixOnlyId = saveLegacy("BEARER", Map.of("token", "Bearer"));
    Long keyId = saveLegacy("API_KEY", Map.of("placement", "header", "headerName", "X-Key"));

    var bearer = apiConnectionService.testConnection(bearerId);
    var prefixOnly = apiConnectionService.testConnection(prefixOnlyId);
    var key = apiConnectionService.testConnection(keyId);

    assertThat(bearer.ok()).isFalse();
    assertThat(bearer.errorMessage()).isEqualTo("Bearer 토큰을 입력하세요 (authConfig.token)");
    assertThat(prefixOnly.errorMessage()).isEqualTo("Bearer 토큰을 입력하세요 (authConfig.token)");
    assertThat(key.ok()).isFalse();
    assertThat(key.errorMessage()).isEqualTo("API 키를 입력하세요 (authConfig.apiKey)");
    // 결과는 상태(DOWN)·사유로 저장된다 — 목록 화면이 같은 사유를 보인다
    assertThat(apiConnectionService.getById(bearerId).lastStatus()).isEqualTo("DOWN");
    verify(ssrfProtectionService, never()).validateUrl(anyString());
  }

  /**
   * 빈 비밀로 저장된 옛 연결을 같은 방식으로 수정하면서 조회한 가린 값({@code ****})을 그대로 보내면, 일반 문구 대신 저장된 비밀이 비었다고 짚어 400 이다.
   */
  @Test
  void update_maskedEchoOfEmptyStoredSecret_rejectedWithSpecificMessage() throws Exception {
    Long bearerId = saveLegacy("BEARER", Map.of("token", ""));
    Map<String, String> masked = apiConnectionService.getById(bearerId).maskedAuthConfig();
    assertThat(masked).containsEntry("token", "****");

    for (String authType : Arrays.asList("BEARER", null)) {
      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      bearerId,
                      new UpdateApiConnectionRequest(null, null, authType, masked, null, null),
                      testUserId))
          .as("authType=%s", authType)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage("저장된 Bearer 토큰이 비어 있습니다 — 새 토큰을 입력하세요 (authConfig.token)");
    }

    Long keyId =
        saveLegacy("API_KEY", Map.of("placement", "header", "headerName", "X-Key", "apiKey", ""));
    Map<String, String> maskedKey = apiConnectionService.getById(keyId).maskedAuthConfig();
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    keyId,
                    new UpdateApiConnectionRequest(null, null, null, maskedKey, null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("저장된 API 키가 비어 있습니다 — 새 키를 입력하세요 (authConfig.apiKey)");

    // 새 토큰을 넣으면 고쳐진다(회귀)
    apiConnectionService.update(
        bearerId,
        new UpdateApiConnectionRequest(null, null, null, Map.of("token", "fresh"), null, null),
        testUserId);
    assertAuthUnchanged(bearerId, "BEARER", "token", "fresh");
  }

  /** 입력 자체가 틀린 요청(기준 URL 형식)은 이름 중복(409)보다 먼저 400 이다 — 생성·수정. */
  @Test
  void invalidBaseUrl_takesPrecedenceOverDuplicateName() {
    String taken = "WD623 taken " + System.nanoTime();
    apiConnectionService.create(validReq("https://wd623-dup.example.com", taken), testUserId);
    ApiConnectionResponse other =
        apiConnectionService.create(
            validReq("https://wd623-dup2.example.com", taken + " other"), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.create(validReq("ftp://wd623.example.com", taken), testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("Base URL은 http 또는 https 스킴이어야 합니다");
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    other.id(),
                    new UpdateApiConnectionRequest(
                        taken, null, null, null, "ftp://wd623.example.com", null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("Base URL은 http 또는 https 스킴이어야 합니다");
  }

  // ── 생성·수정·삭제 감사 로그(WD-181) ───────────────────────────────────────────

  /** 이 연결의 api_connection 감사 행(id 순). audit_log 는 RLS 대상이라 테넌트 트랜잭션 안에서 읽는다(서비스 호출은 이미 커밋됨). */
  private List<Record> connectionAudits(String action, Long connectionId) {
    return tx.execute(
        s ->
            dsl.fetch(
                "select user_id, username, tenant_id, description, result, metadata::text as"
                    + " metadata from audit_log where resource = 'api_connection' and action_type ="
                    + " ? and resource_id = ? order by id",
                action,
                String.valueOf(connectionId)));
  }

  /** 이 연결의 모든 감사 행 본문(description + metadata)을 한 문자열로 — 비밀이 어디에도 없는지 한 번에 본다. */
  private String allAuditText(Long connectionId) {
    return tx.execute(
        s ->
            String.join(
                "\n",
                dsl.fetch(
                        "select coalesce(description, '') || ' ' || coalesce(metadata::text, '')"
                            + " || ' ' || coalesce(error_message, '') as t from audit_log"
                            + " where resource = 'api_connection' and resource_id = ?",
                        String.valueOf(connectionId))
                    .getValues("t", String.class)));
  }

  /** 행위자·테넌트·결과 공통 단언 — 행위자는 서비스에 넘긴 사용자, 테넌트는 호출 시점 워크스페이스(기본 테스트 테넌트)다. */
  private void assertAuditActor(Record row) {
    String username =
        dsl.select(U_USERNAME).from(USER_TABLE).where(U_ID.eq(testUserId)).fetchOne(U_USERNAME);
    assertThat(row.get("user_id", Long.class)).isEqualTo(testUserId);
    assertThat(row.get("username", String.class)).isEqualTo(username);
    assertThat(row.get("tenant_id", Long.class)).isEqualTo(DEFAULT_TEST_TENANT_ID);
    assertThat(row.get("result", String.class)).isEqualTo("SUCCESS");
  }

  private JsonNode auditMetadata(Record row) throws Exception {
    return objectMapper.readTree(row.get("metadata", String.class));
  }

  private static List<String> jsonTexts(JsonNode array) {
    List<String> out = new ArrayList<>();
    array.forEach(n -> out.add(n.asText()));
    return out;
  }

  /** 생성 감사 — 이름·인증 방식·기준 URL(쿼리 제거)만 남고 비밀은 어디에도 없다. */
  @Test
  void create_writesCreateAudit_withoutSecrets() throws Exception {
    String secret = "wd181-create-secret-key-4821";
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD181 Create",
                null,
                "API_KEY",
                Map.of("placement", "header", "headerName", "X-Key", "apiKey", secret),
                "https://wd181-create.example.com/v1?apikey=wd181-url-secret",
                null),
            testUserId);

    List<Record> rows = connectionAudits("CREATE", created.id());
    assertThat(rows).hasSize(1);
    assertAuditActor(rows.get(0));
    assertThat(rows.get(0).get("description", String.class)).isEqualTo("API 연결 생성: WD181 Create");
    JsonNode meta = auditMetadata(rows.get(0));
    assertThat(meta.get("name").asText()).isEqualTo("WD181 Create");
    assertThat(meta.get("authType").asText()).isEqualTo("API_KEY");
    assertThat(meta.get("baseUrl").asText()).isEqualTo("https://wd181-create.example.com/v1");

    String text = allAuditText(created.id());
    assertThat(text)
        .doesNotContain(secret)
        .doesNotContain("wd181-url-secret")
        .doesNotContain("****");
  }

  /** WD-1014: 아랍 글자 경로 baseUrl 의 생성 감사는 저장된 값 그대로(%XX 표시 인코딩 없이) 남는다. */
  @Test
  void create_audit_nonAsciiPathBaseUrl_keptAsEntered() throws Exception {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD1014 Create",
                null,
                "BEARER",
                Map.of("token", "wd1014-create-token"),
                "https://wd1014-create.example.com/بيانات",
                null),
            testUserId);

    List<Record> rows = connectionAudits("CREATE", created.id());
    assertThat(rows).hasSize(1);
    String audited = auditMetadata(rows.get(0)).get("baseUrl").asText();
    assertThat(audited).isEqualTo(created.baseUrl()).doesNotContain("%D8");
  }

  /** WD-1014: 아랍 글자 경로로 바꾼 수정 감사도 after 는 저장 값 그대로, before 는 옛 값. */
  @Test
  void update_audit_nonAsciiPathBaseUrl_keptAsEntered() throws Exception {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD1014 Update",
                null,
                "BEARER",
                Map.of("token", "wd1014-update-token"),
                "https://wd1014-update.example.com/v1",
                null),
            testUserId);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            created.id(),
            new UpdateApiConnectionRequest(
                null, null, null, null, "https://wd1014-update.example.com/بيانات", null),
            testUserId);

    List<Record> rows = connectionAudits("UPDATE", created.id());
    assertThat(rows).hasSize(1);
    JsonNode meta = auditMetadata(rows.get(0));
    assertThat(meta.get("after").get("baseUrl").asText())
        .isEqualTo(updated.baseUrl())
        .doesNotContain("%D8");
    assertThat(meta.get("before").get("baseUrl").asText())
        .isEqualTo("https://wd1014-update.example.com/v1");
  }

  /** 인증 정보를 바꾼 수정 — 바뀐 항목·credentialsChanged=true 가 남고, 옛 비밀·새 비밀은 남지 않는다. */
  @Test
  void update_credentialsChanged_writesUpdateAuditWithFlagTrue() throws Exception {
    String oldSecret = "wd181-old-bearer-token-1357";
    String newSecret = "wd181-new-bearer-token-2468";
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD181 Cred",
                null,
                "BEARER",
                Map.of("token", oldSecret),
                "https://wd181-cred.example.com",
                null),
            testUserId);

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            "WD181 Cred Renamed",
            null,
            null,
            Map.of("token", newSecret),
            "https://wd181-cred-new.example.com",
            null),
        testUserId);

    List<Record> rows = connectionAudits("UPDATE", created.id());
    assertThat(rows).hasSize(1);
    assertAuditActor(rows.get(0));
    assertThat(rows.get(0).get("description", String.class))
        .isEqualTo("API 연결 수정: WD181 Cred Renamed (바뀐 항목: 이름·기준 URL·인증 정보)");
    JsonNode meta = auditMetadata(rows.get(0));
    assertThat(jsonTexts(meta.get("changedFields")))
        .containsExactly("name", "baseUrl", "authConfig");
    assertThat(meta.get("credentialsChanged").asBoolean()).isTrue();
    assertThat(meta.get("before").get("name").asText()).isEqualTo("WD181 Cred");
    assertThat(meta.get("after").get("name").asText()).isEqualTo("WD181 Cred Renamed");
    assertThat(meta.get("after").get("baseUrl").asText())
        .isEqualTo("https://wd181-cred-new.example.com");

    String text = allAuditText(created.id());
    assertThat(text).doesNotContain(oldSecret).doesNotContain(newSecret).doesNotContain("****");
  }

  /**
   * 조회한 가린 값(****…)을 그대로 되돌려 보낸 수정(WD-179 — 비밀 유지)은 인증 정보 변경이 아니다. credentialsChanged=false 이고, 입력에
   * 실제로 있던 가린 값·저장 비밀·헬스체크 경로 쿼리의 값은 감사 어디에도 없다.
   */
  @Test
  void update_maskedSecretResent_writesUpdateAuditWithFlagFalse() throws Exception {
    String secret = "wd181-keep-secret-key-9753";
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD181 Keep",
                null,
                "API_KEY",
                Map.of("placement", "header", "headerName", "X-Key", "apiKey", secret),
                "https://wd181-keep.example.com",
                null),
            testUserId);
    Map<String, String> masked = apiConnectionService.getById(created.id()).maskedAuthConfig();
    assertThat(masked.get("apiKey")).as("입력에 가린 값이 실제로 실린다").startsWith("****");

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            "WD181 Keep Renamed",
            null,
            "API_KEY",
            masked,
            null,
            "/status?apikey=wd181-path-secret"),
        testUserId);

    // 비밀은 그대로 유지됐다(WD-179) — 그래서 「인증 정보 변경」이 아니다.
    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()).get("apiKey"))
        .isEqualTo(secret);
    List<Record> rows = connectionAudits("UPDATE", created.id());
    assertThat(rows).hasSize(1);
    assertAuditActor(rows.get(0));
    assertThat(rows.get(0).get("description", String.class))
        .isEqualTo("API 연결 수정: WD181 Keep Renamed (바뀐 항목: 이름·헬스체크 경로)");
    JsonNode meta = auditMetadata(rows.get(0));
    assertThat(jsonTexts(meta.get("changedFields"))).containsExactly("name", "healthCheckPath");
    assertThat(meta.get("credentialsChanged").asBoolean()).isFalse();
    assertThat(meta.get("after").get("healthCheckPath").asText()).isEqualTo("/status");

    String text = allAuditText(created.id());
    assertThat(text)
        .doesNotContain(secret)
        .doesNotContain(masked.get("apiKey"))
        .doesNotContain("****")
        .doesNotContain("wd181-path-secret");
  }

  /** 바뀐 것이 없는 저장(같은 값 재전송)은 감사를 남기지 않는다 — ROLE_UPDATE 와 같은 규칙. */
  @Test
  void update_noActualChange_writesNoUpdateAudit() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            validReq("https://wd181-same.example.com", "WD181 Same"), testUserId);
    Map<String, String> masked = apiConnectionService.getById(created.id()).maskedAuthConfig();

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            "WD181 Same", null, "API_KEY", masked, "https://wd181-same.example.com", null),
        testUserId);

    assertThat(connectionAudits("UPDATE", created.id())).isEmpty();
  }

  /** 삭제 감사 — 지우기 전에 담아 둔 이름·인증 방식이 남는다. */
  @Test
  void delete_writesDeleteAudit() throws Exception {
    String secret = "wd181-delete-secret-key-8642";
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD181 Delete",
                null,
                "BEARER",
                Map.of("token", secret),
                "https://wd181-delete.example.com",
                null),
            testUserId);

    apiConnectionService.delete(created.id(), testUserId);

    List<Record> rows = connectionAudits("DELETE", created.id());
    assertThat(rows).hasSize(1);
    assertAuditActor(rows.get(0));
    assertThat(rows.get(0).get("description", String.class)).isEqualTo("API 연결 삭제: WD181 Delete");
    JsonNode meta = auditMetadata(rows.get(0));
    assertThat(meta.get("name").asText()).isEqualTo("WD181 Delete");
    assertThat(meta.get("authType").asText()).isEqualTo("BEARER");
    assertThat(allAuditText(created.id())).doesNotContain(secret).doesNotContain("****");
  }

  // ── WD-392: 인증 필드 검사 ──────────────────────────────────────────────

  @Autowired private EncryptionService encryptionService;

  private CreateApiConnectionRequest apiKeyReq(String name, Map<String, String> authConfig) {
    return new CreateApiConnectionRequest(
        name, null, "API_KEY", authConfig, "https://api.example.com", null);
  }

  /** 헤더 이름으로 쓸 수 없는 값(띄어쓰기·콜론·빈 값·예약 헤더)은 저장하지 않고 한국어 사유로 400 이다. */
  @ParameterizedTest
  @ValueSource(strings = {"X API Key", "X-Key:evil", " ", "Host", "content-length"})
  void create_invalidHeaderName_isRejected(String headerName) {
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    apiKeyReq(
                        "WD392 " + headerName.hashCode(),
                        Map.of("placement", "header", "headerName", headerName, "apiKey", "abc")),
                    testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessageContaining("헤더 이름");
  }

  /** 키 값에 줄바꿈이 있거나 쿼리 파라미터 이름이 비면 거부한다 — 문구에 키 원문은 싣지 않는다. */
  @Test
  void create_lineBreakInKeyOrBlankParamName_isRejected() {
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    apiKeyReq(
                        "WD392 newline",
                        Map.of(
                            "placement",
                            "header",
                            "headerName",
                            "X-API-Key",
                            "apiKey",
                            "abc\r\nX-Evil: 1")),
                    testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessageContaining("줄바꿈")
        .hasMessageNotContaining("abc");
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    apiKeyReq(
                        "WD392 query",
                        Map.of("placement", "query", "paramName", "", "apiKey", "abc")),
                    testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessageContaining("쿼리 파라미터 이름");
  }

  /** 정상 헤더 이름은 그대로 저장되고, Bearer 토큰 앞에 붙여 넣은 「Bearer 」 는 떼어 저장한다. */
  @Test
  void create_validHeaderAndBearerPrefix_areSavedNormalized() {
    ApiConnectionResponse key =
        apiConnectionService.create(
            apiKeyReq(
                "WD392 ok",
                Map.of("placement", "header", "headerName", "X-API-Key", "apiKey", "abc")),
            testUserId);
    assertThat(apiConnectionService.getDecryptedAuthConfig(key.id()))
        .containsEntry("headerName", "X-API-Key");

    ApiConnectionResponse bearer =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD392 bearer",
                null,
                "BEARER",
                Map.of("token", "Bearer abc123"),
                "https://api.example.com",
                null),
            testUserId);
    assertThat(apiConnectionService.getDecryptedAuthConfig(bearer.id()))
        .containsEntry("token", "abc123");
  }

  /** 검사 전에 저장된 잘못된 헤더 이름으로 테스트하면 호출하지 않고 「연결하지 못했습니다」 대신 실제 원인을 보인다. */
  @Test
  void testConnection_storedInvalidHeaderName_reportsRealCause() throws Exception {
    String encrypted =
        encryptionService.encrypt(
            objectMapper.writeValueAsString(
                Map.of("placement", "header", "headerName", "X API Key", "apiKey", "abc")));
    Long id =
        tx.execute(
            s ->
                apiConnectionRepository.save(
                    "WD392 legacy",
                    null,
                    "API_KEY",
                    encrypted,
                    testUserId,
                    "https://api.example.com",
                    null));

    var result = apiConnectionService.testConnection(id);

    assertThat(result.ok()).isFalse();
    assertThat(result.errorMessage()).startsWith("헤더 이름이 올바르지 않습니다").doesNotContain("연결하지 못했습니다");
  }

  // ── WD-639: 가린 값 판정 한 규칙(「Bearer 」·앞뒤 공백)·credentialsChanged·검사 순서 ──────────────────────

  /**
   * 조회한 가린 값에 「Bearer 」 접두어나 앞뒤 공백이 붙어 되돌아와도 가린 값으로 알아보고 저장 원문을 유지한다. 예전에는 원값 그대로 가린 값 판정을 해 놓치고,
   * 뒤이은 정리(「Bearer 」 떼기·strip)가 {@code ****oken} 을 만들어 실제 토큰을 가린 문자열로 덮었다(main 에도 있던 경로).
   */
  @Test
  void update_bearerPrefixedOrPaddedMaskedEcho_keepsStoredToken() {
    Long id = createBearer("wd639-echo");
    String masked = apiConnectionService.getById(id).maskedAuthConfig().get("token");
    assertThat(masked).isEqualTo("****oken");

    for (String authType : Arrays.asList("BEARER", null)) {
      for (String echo :
          List.of(
              "Bearer " + masked,
              "  bearer   " + masked + "  ",
              "Bearer Bearer " + masked,
              " " + masked)) {
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(null, null, authType, Map.of("token", echo), null, null),
            testUserId);
        assertThat(apiConnectionService.getDecryptedAuthConfig(id).get("token"))
            .as("authType=%s echo=%s", authType, echo)
            .isEqualTo("wd623-stored-token");
      }
    }
    // 비밀이 그대로이므로 「인증 정보 변경」 감사도 없다
    assertThat(connectionAudits("UPDATE", id)).isEmpty();
  }

  /** 「Bearer 」 가 붙었어도 저장값의 가린 형태와 다른 가린 값은 일반 가린 값처럼 거절하고 저장 토큰은 그대로다. */
  @Test
  void update_bearerPrefixedMaskedValueNotMatchingStored_rejected() {
    Long id = createBearer("wd639-mismatch");

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(
                        null, null, null, Map.of("token", "Bearer ****zzzz"), null, null),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("authConfig.token");

    assertAuthUnchanged(id, "BEARER", "token", "wd623-stored-token");
  }

  /** API_KEY 도 앞뒤 공백이 붙은 가린 값을 알아보고 저장 키를 유지한다 — 예전에는 앞 공백이면 「 ****cret」 이 키로 저장됐다(뒤 공백은 400). */
  @Test
  void update_apiKeyPaddedMaskedEcho_keepsStoredKey() {
    ApiConnectionResponse created =
        apiConnectionService.create(validReq("https://wd639-key.example.com"), testUserId);
    String masked = apiConnectionService.getById(created.id()).maskedAuthConfig().get("apiKey");

    for (String echo : List.of(" " + masked, masked + " ", "\t" + masked + " ")) {
      apiConnectionService.update(
          created.id(),
          new UpdateApiConnectionRequest(
              null,
              null,
              "API_KEY",
              Map.of("placement", "header", "headerName", "X-Key", "apiKey", echo),
              null,
              null),
          testUserId);
      assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()).get("apiKey"))
          .as("echo=[%s]", echo)
          .isEqualTo("secret");
    }
  }

  /**
   * 인증 방식을 바꾸며 앞 공백 붙은 가린 값을 보내면 새 방식의 비밀이 없는 것으로 보고 WD-180 문구로 거절한다(예전에는 「 ****abcd」 가 키로 저장됐다).
   */
  @Test
  void update_authTypeChangedWithPaddedMaskedApiKey_rejectedWithWd180Message() {
    Long id = createBearer("wd639-change");

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(
                        null,
                        null,
                        "API_KEY",
                        Map.of("placement", "header", "headerName", "X-Key", "apiKey", " ****abcd"),
                        null,
                        null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("인증 방식을 API_KEY(으)로 바꾸려면 새 방식의 인증 정보(authConfig.apiKey)를 함께 입력하세요");

    assertAuthUnchanged(id, "BEARER", "token", "wd623-stored-token");
  }

  /** 생성·저장 전 테스트에도 같은 판정이다 — 「Bearer ****…」·「 ****…」 는 유지할 저장값이 없으니 거절하고 대상 서버를 부르지 않는다. */
  @Test
  void createAndTestPayload_prefixedOrPaddedMaskedValue_rejected() {
    List<Map.Entry<String, Map<String, String>>> cases =
        List.of(
            Map.entry("BEARER", Map.of("token", "Bearer ****abcd")),
            Map.entry("BEARER", Map.of("token", " ****abcd")),
            Map.entry(
                "API_KEY",
                Map.of("placement", "header", "headerName", "X-Key", "apiKey", " ****abcd")));

    for (Map.Entry<String, Map<String, String>> c : cases) {
      String field = "BEARER".equals(c.getKey()) ? "authConfig.token" : "authConfig.apiKey";
      CreateApiConnectionRequest req = createRequest(c.getKey(), c.getValue());
      assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
          .as("create %s", c)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining(field);
      assertThat(apiConnectionService.getAll()).noneMatch(r -> req.name().equals(r.name()));
      assertThatThrownBy(() -> apiConnectionService.testConnectionPayload(req))
          .as("test %s", c)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining(field);
    }
    verify(ssrfProtectionService, never()).validateUrl(anyString());
  }

  /**
   * 화면은 저장할 때 placement·headerName 기본값과 authType 을 authConfig 에 함께 싣는다. 그 기본값 없이 저장된 연결(AI 챗·API 로
   * 만든 연결)에 가린 값을 그대로 되돌려 보내면 뜻이 같으므로 「인증 정보 변경」이 아니다 — 예전에는 키 구성이 달라 credentialsChanged=true 감사가
   * 남았다.
   */
  @Test
  void update_maskedEchoWithExplicitDefaults_isNotCredentialsChange() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            createRequest("API_KEY", Map.of("apiKey", "wd639-key-1234")), testUserId);
    String maskedKey = apiConnectionService.getById(created.id()).maskedAuthConfig().get("apiKey");

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null,
            null,
            "API_KEY",
            Map.of(
                "authType",
                "API_KEY",
                "placement",
                "header",
                "headerName",
                "X-API-Key",
                "apiKey",
                maskedKey),
            null,
            null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()).get("apiKey"))
        .isEqualTo("wd639-key-1234");
    assertThat(connectionAudits("UPDATE", created.id())).isEmpty();
  }

  /**
   * 정리 규칙(「Bearer 」 떼기) 전에 저장된 옛 토큰({@code Bearer wd639-legacy-token})에 가린 값을 그대로 되돌려 보내면, 저장값은 정리된
   * 형태로 다시 쓰이지만 사용자가 비밀을 바꾼 것은 아니다 — 양쪽을 같은 정리를 거쳐 비교하므로 credentialsChanged 감사가 남지 않는다.
   */
  @Test
  void update_maskedEchoOfLegacyUnnormalizedToken_isNotCredentialsChange() throws Exception {
    Long id = saveLegacy("BEARER", Map.of("token", "Bearer wd639-legacy-token"));
    Map<String, String> masked = apiConnectionService.getById(id).maskedAuthConfig();

    apiConnectionService.update(
        id, new UpdateApiConnectionRequest(null, null, "BEARER", masked, null, null), testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(id).get("token"))
        .isEqualTo("wd639-legacy-token");
    assertThat(connectionAudits("UPDATE", id)).isEmpty();
  }

  /**
   * 정리 규칙(WD-1970) 전에 앞뒤 공백째 저장된 API 키에 가린 값을 그대로 되돌려 보내면, 저장값은 공백을 뗀 키로 다시 쓰이지만 보내는 키는 같으므로 「인증 정보
   * 변경」이 아니다.
   */
  @Test
  void update_maskedEchoOfLegacyPaddedApiKey_isNotCredentialsChange() throws Exception {
    Long id = saveLegacy("API_KEY", Map.of("headerName", "X-Key", "apiKey", " wd1970-legacy-key "));
    Map<String, String> masked = apiConnectionService.getById(id).maskedAuthConfig();

    apiConnectionService.update(
        id, new UpdateApiConnectionRequest(null, null, "API_KEY", masked, null, null), testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(id).get("apiKey"))
        .isEqualTo("wd1970-legacy-key");
    assertThat(connectionAudits("UPDATE", id)).isEmpty();
  }

  /** 실제로 새 토큰을 넣으면 여전히 「인증 정보 변경」이다(회귀) — 비교 정리가 진짜 변경을 가리지 않는다. */
  @Test
  void update_realTokenChange_stillCredentialsChange() throws Exception {
    Long id = createBearer("wd639-real-change");

    apiConnectionService.update(
        id,
        new UpdateApiConnectionRequest(
            null, null, null, Map.of("token", "Bearer wd639-brand-new"), null, null),
        testUserId);

    List<Record> rows = connectionAudits("UPDATE", id);
    assertThat(rows).hasSize(1);
    assertThat(auditMetadata(rows.get(0)).get("credentialsChanged").asBoolean()).isTrue();
  }

  /**
   * 입력 검증(빈 비밀·가린 값, 400)은 이름 중복(409)보다 먼저다 — 생성·수정 모두. WD-623 이 순서를 이미 맞췄는지 확인하는 회귀 TC(기준 URL 은 기존
   * TC 가 본다).
   */
  @Test
  void invalidAuthConfig_takesPrecedenceOverDuplicateName() {
    String taken = "WD639 taken " + System.nanoTime();
    apiConnectionService.create(validReq("https://wd639-dup.example.com", taken), testUserId);
    Long other = createBearer("wd639-dup-other");

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    new CreateApiConnectionRequest(
                        taken,
                        null,
                        "BEARER",
                        Map.of("token", "Bearer "),
                        "https://wd639-dup.example.com",
                        null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    other,
                    new UpdateApiConnectionRequest(
                        taken, null, null, Map.of("token", " "), null, null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("Bearer 토큰을 입력하세요 (authConfig.token)");
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    other,
                    new UpdateApiConnectionRequest(
                        taken, null, null, Map.of("token", "****zzzz"), null, null),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("authConfig.token");
    assertAuthUnchanged(other, "BEARER", "token", "wd623-stored-token");
  }

  // ── WD-681: BASIC 인증 + baseUrl 사용자 정보 이관·가림 ───────────────────────────

  /** BASIC 요청을 만든다. */
  private CreateApiConnectionRequest basicReq(
      String name, String baseUrl, Map<String, String> authConfig) {
    return new CreateApiConnectionRequest(name, null, "BASIC", authConfig, baseUrl, null);
  }

  /** 서비스 검사를 거치지 않고 사용자 정보가 든 baseUrl 로 저장된 옛 연결을 흉내 낸다(WD-681 이전 저장분). */
  private Long saveLegacyWithBaseUrl(
      String authType, Map<String, String> authConfig, String baseUrl) throws Exception {
    String encrypted = encryptionService.encrypt(objectMapper.writeValueAsString(authConfig));
    return saveRaw("WD681 legacy ", authType, encrypted, baseUrl);
  }

  /** DB 에 저장된 base_url 원문을 읽는다(응답은 가리므로 저장값은 직접 본다). */
  private String storedBaseUrl(Long id) {
    return tx.execute(
        s ->
            dsl.select(field(name("api_connection", "base_url"), String.class))
                .from(API_CONNECTION)
                .where(field(name("api_connection", "id"), Long.class).eq(id))
                .fetchOne(0, String.class));
  }

  /** BASIC 은 아이디·비밀번호를 받아 저장하고, 비밀번호만 가려 응답한다. 가린 비밀번호를 그대로 보내 수정하면 저장값이 유지된다. */
  @Test
  void basic_createAndUpdateWithMaskedPassword_keepsStoredPassword() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            basicReq(
                "WD681 basic",
                "https://wd681-basic.example.com",
                Map.of("username", "alice", "password", "s3cretPass")),
            testUserId);

    assertThat(created.authType()).isEqualTo("BASIC");
    assertThat(created.maskedAuthConfig())
        .containsEntry("username", "alice")
        // 비밀번호는 끝 글자 없이 고정 가림(****)이다(WD-681 리뷰) — API 키처럼 끝 4자를 보이지 않는다.
        .containsEntry("password", "****");
    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("username", "alice")
        .containsEntry("password", "s3cretPass");

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null, "desc", "BASIC", Map.of("username", "alice2", "password", "****"), null, null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("username", "alice2")
        .containsEntry("password", "s3cretPass");
  }

  /** BASIC + baseUrl 사용자 정보: 디코딩한 아이디·비밀번호를 인증 설정으로 옮겨 암호화하고 baseUrl 에서는 뗀다. */
  @Test
  void basic_createWithUserInfo_movesCredentialsAndStripsBaseUrl() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            basicReq("WD681 move", "https://al%20ice:p%40ss+1@wd681-move.example.com/v1/", null),
            testUserId);

    assertThat(created.baseUrl()).isEqualTo("https://wd681-move.example.com/v1");
    assertThat(storedBaseUrl(created.id())).isEqualTo("https://wd681-move.example.com/v1");
    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("username", "al ice")
        .containsEntry("password", "p@ss+1");
    assertThat(created.maskedAuthConfig()).containsEntry("password", "****");
  }

  /** 인증 설정과 사용자 정보가 같으면 그대로, 다르면 400(어느 쪽이 맞는지 고를 수 없다). */
  @Test
  void basic_userInfoConflictsWithConfig_rejected_sameValueAccepted() {
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    basicReq(
                        "WD681 conflict",
                        "https://alice:one@wd681-conflict.example.com",
                        Map.of("username", "alice", "password", "two")),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("사용자 정보가 Base URL과 인증 설정에 다르게 들어 있습니다 — 한 곳에만 넣으세요");
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    basicReq(
                        "WD681 conflict2",
                        "https://bob:one@wd681-conflict.example.com",
                        Map.of("username", "alice", "password", "one")),
                    testUserId))
        .hasMessage("사용자 정보가 Base URL과 인증 설정에 다르게 들어 있습니다 — 한 곳에만 넣으세요");

    ApiConnectionResponse same =
        apiConnectionService.create(
            basicReq(
                "WD681 same",
                "https://alice:one@wd681-same.example.com",
                Map.of("username", "alice", "password", "one")),
            testUserId);
    assertThat(same.baseUrl()).isEqualTo("https://wd681-same.example.com");
  }

  /** 가린 비밀번호(****)가 든 baseUrl 은 BASIC 으로 옮기지 않고 400 — 가린 값이 실제 비밀번호로 저장되면 안 된다. */
  @Test
  void basic_maskedPasswordInBaseUrl_rejected() {
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    basicReq("WD681 masked", "https://alice:****@wd681-masked.example.com", null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessageStartingWith("Base URL의 비밀번호에 가려진 값(****)은 쓸 수 없습니다");
  }

  /** API_KEY·BEARER 인데 새 사용자 정보가 들어오면 400 — 생성·수정·저장 전 테스트 모두. */
  @Test
  void apiKeyOrBearer_withNewUserInfo_rejected() {
    String msg = "Base URL에 사용자 정보(아이디:비밀번호@)를 넣으려면 인증 방식을 BASIC 으로 고르세요";
    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    validReq("https://u:p@wd681-apikey.example.com", "WD681 apikey"), testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage(msg);
    assertThatThrownBy(
            () ->
                apiConnectionService.testConnectionPayload(
                    new CreateApiConnectionRequest(
                        "x",
                        null,
                        "BEARER",
                        Map.of("token", "tok"),
                        "https://u:p@wd681-bearer.example.com",
                        null)))
        .hasMessage(msg);

    ApiConnectionResponse created =
        apiConnectionService.create(
            validReq("https://wd681-upd.example.com", "WD681 upd"), testUserId);
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null, null, null, null, "https://u:p@wd681-upd.example.com", null),
                    testUserId))
        .hasMessage(msg);
    assertThat(storedBaseUrl(created.id())).isEqualTo("https://wd681-upd.example.com");
  }

  /**
   * 옛 연결(API_KEY + 사용자 정보)은 이관하지 않고 응답에서만 가린다 — 목록·상세·선택 목록 모두. 가린 baseUrl 을 그대로 되돌려 보내며 다른 칸만 고치면
   * 저장된 원래 값이 유지된다.
   */
  @Test
  void legacyUserInfo_maskedInResponses_andMaskedEchoKeepsStoredValue() throws Exception {
    String raw = "https://svc:LegacyPw1@wd681-legacy.example.com/api";
    Long id =
        saveLegacyWithBaseUrl("API_KEY", Map.of("headerName", "X-Key", "apiKey", "k-123"), raw);
    String masked = "https://svc:****@wd681-legacy.example.com/api";

    assertThat(apiConnectionService.getById(id).baseUrl()).isEqualTo(masked);
    assertThat(apiConnectionService.getAll())
        .filteredOn(c -> c.id().equals(id))
        .singleElement()
        .extracting(ApiConnectionResponse::baseUrl)
        .isEqualTo(masked);
    assertThat(apiConnectionService.findSelectable())
        .filteredOn(c -> c.id().equals(id))
        .singleElement()
        .extracting(ApiConnectionSelectableResponse::baseUrl)
        .isEqualTo(masked);
    // 호출용 조회만 원문이다(실행·미리보기·연결 테스트가 원래대로 부른다)
    assertThat(apiConnectionService.getByIdForCall(id).baseUrl()).isEqualTo(raw);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(
                "WD681 renamed " + System.nanoTime(), null, null, null, masked + "/", null),
            testUserId);
    assertThat(updated.baseUrl()).isEqualTo(masked);
    assertThat(storedBaseUrl(id)).isEqualTo(raw);
    assertThat(apiConnectionService.getDecryptedAuthConfig(id)).containsEntry("apiKey", "k-123");
  }

  /**
   * 가린 baseUrl 의 호스트·포트·스킴·아이디를 바꾸면 저장된 비밀번호를 붙이지 않고 400(WD-681 리뷰) — 다른 주소로 저장된 비밀이 가지 않게, 「사용자
   * 정보를 지우거나 BASIC 을 고르라」고 안내한다. BASIC 으로 바꾸는 수정도 같다.
   */
  @Test
  void legacyUserInfo_maskedEchoWithChangedOrigin_rejectedWithOtherAddressMessage()
      throws Exception {
    String raw = "https://svc:LegacyPw2@wd681-host.example.com/api";
    Long id = saveLegacyWithBaseUrl("BEARER", Map.of("token", "tok-1"), raw);

    for (String changed :
        List.of(
            "https://svc:****@evil.example.com/api",
            "https://svc:****@wd681-host.example.com:8443/api",
            "http://svc:****@wd681-host.example.com/api",
            "https://other:****@wd681-host.example.com/api")) {
      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      id,
                      new UpdateApiConnectionRequest(null, null, null, null, changed, null),
                      testUserId))
          .as(changed)
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(ApiConnectionService.USERINFO_MASKED_OTHER_ADDRESS_MESSAGE)
          // Base URL 칸을 지목한다(WD-1249 리뷰 후속)
          .extracting(e -> ((ApiConnectionException) e).getField())
          .isEqualTo(ApiConnectionException.FIELD_BASE_URL);
    }
    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(
                        null,
                        null,
                        "BASIC",
                        Map.of("username", "svc"),
                        "https://svc:****@evil.example.com/api",
                        null),
                    testUserId))
        .hasMessage(ApiConnectionService.USERINFO_MASKED_OTHER_ADDRESS_MESSAGE);
    assertThat(storedBaseUrl(id)).isEqualTo(raw);
  }

  /**
   * 옛 연결(API_KEY·BEARER + 사용자 정보)의 가린 baseUrl 에서 경로·쿼리만 고치면 같은 주소(스킴·호스트·포트)·같은 아이디라 저장된 비밀번호를 새
   * URL 에 되살려 저장한다(WD-681 리뷰) — 예전에는 「BASIC 을 고르라」 400 이었다.
   */
  @Test
  void legacyUserInfo_maskedEchoWithChangedPathOrQuery_restoresStoredPassword() throws Exception {
    String raw = "https://svc:Legacy%40Pw5@wd681-path.example.com/api";
    Long id = saveLegacyWithBaseUrl("BEARER", Map.of("token", "tok-5"), raw);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(
                null, null, null, null, "https://svc:****@WD681-PATH.example.com/v2?x=1", null),
            testUserId);

    assertThat(storedBaseUrl(id))
        .isEqualTo("https://svc:Legacy%40Pw5@WD681-PATH.example.com/v2?x=1");
    assertThat(updated.baseUrl()).isEqualTo("https://svc:****@WD681-PATH.example.com/v2?x=1");
    assertThat(apiConnectionService.getDecryptedAuthConfig(id)).containsEntry("token", "tok-5");
  }

  /**
   * BASIC 연결을 authConfig 없이 baseUrl 에 새 사용자 정보만 넣어 고치면 그 사용자 정보가 저장된 아이디·비밀번호를 바꾼다(WD-681 리뷰) —
   * 예전에는 저장된 값과 합치며 값이 다르면 늘 「충돌」 400 이었다.
   */
  @Test
  void basic_updateWithNewUserInfoAndNoAuthConfig_replacesStoredCredentials() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            basicReq(
                "WD681 replace " + System.nanoTime(),
                "https://wd681-replace.example.com",
                Map.of("username", "alice", "password", "oldPass1")),
            testUserId);

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null, null, null, null, "https://bob:newPass2@wd681-replace.example.com", null),
        testUserId);

    assertThat(storedBaseUrl(created.id())).isEqualTo("https://wd681-replace.example.com");
    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("username", "bob")
        .containsEntry("password", "newPass2");
  }

  /** 같은 요청이 authConfig 아이디·비밀번호와 다른 baseUrl 사용자 정보를 함께 실으면 400(WD-681 리뷰) — 어느 쪽이 맞는지 고를 수 없다. */
  @Test
  void basic_updateWithAuthConfigAndDifferentUserInfo_conflicts() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            basicReq(
                "WD681 upd conflict " + System.nanoTime(),
                "https://wd681-updconflict.example.com",
                Map.of("username", "alice", "password", "oldPass1")),
            testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null,
                        null,
                        null,
                        Map.of("username", "alice", "password", "typedPass"),
                        "https://alice:otherPass@wd681-updconflict.example.com",
                        null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage(ApiConnectionService.USERINFO_CONFLICT_MESSAGE)
        // Base URL 칸을 지목한다(WD-1249 리뷰 후속)
        .extracting(e -> ((ApiConnectionException) e).getField())
        .isEqualTo(ApiConnectionException.FIELD_BASE_URL);
    // 가린 비밀번호(****)를 그대로 되돌려 보낸 것은 새로 입력한 값이 아니다 — baseUrl 의 비밀번호가 바꾼다.
    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null,
            null,
            null,
            Map.of("username", "alice", "password", "****"),
            "https://alice:newPass3@wd681-updconflict.example.com",
            null),
        testUserId);
    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("username", "alice")
        .containsEntry("password", "newPass3");
  }

  /**
   * 옛 연결을 BASIC 으로 바꾸며 아이디·비밀번호를 입력하면, 저장소에서 되살린 사용자 정보(입력한 값이 아니다)와 충돌로 보지 않고 입력한 값을 쓴다(WD-681
   * 리뷰). baseUrl 의 옛 사용자 정보는 떼기만 한다 — 가린 baseUrl 을 그대로 보내든 baseUrl 을 보내지 않든 같다.
   */
  @Test
  void legacyUserInfo_switchToBasicWithTypedCredentials_typedWinAndLegacyStripped()
      throws Exception {
    Long echoed =
        saveLegacyWithBaseUrl(
            "API_KEY", Map.of("apiKey", "k-6"), "https://svc:LegacyPw6@wd681-typed.example.com/a");
    apiConnectionService.update(
        echoed,
        new UpdateApiConnectionRequest(
            null,
            null,
            "BASIC",
            Map.of("username", "newUser", "password", "newPass6"),
            "https://svc:****@wd681-typed.example.com/a",
            null),
        testUserId);
    assertThat(storedBaseUrl(echoed)).isEqualTo("https://wd681-typed.example.com/a");
    assertThat(apiConnectionService.getDecryptedAuthConfig(echoed))
        .containsEntry("username", "newUser")
        .containsEntry("password", "newPass6");

    Long omitted =
        saveLegacyWithBaseUrl(
            "BEARER", Map.of("token", "t-7"), "https://svc:LegacyPw7@wd681-typed2.example.com");
    apiConnectionService.update(
        omitted,
        new UpdateApiConnectionRequest(
            null, null, "BASIC", Map.of("username", "svc", "password", "newPass7"), null, null),
        testUserId);
    assertThat(storedBaseUrl(omitted)).isEqualTo("https://wd681-typed2.example.com");
    assertThat(apiConnectionService.getDecryptedAuthConfig(omitted))
        .containsEntry("username", "svc")
        .containsEntry("password", "newPass7");
  }

  /** 옛 연결을 BASIC 으로 바꾸며 가린 baseUrl 을 그대로 보내면 그때 저장된 사용자 정보가 인증 설정으로 옮겨지고 baseUrl 에서 빠진다. */
  @Test
  void legacyUserInfo_switchToBasic_movesStoredCredentials() throws Exception {
    String raw = "https://svc:Legacy%40Pw3@wd681-switch.example.com/api";
    Long id = saveLegacyWithBaseUrl("API_KEY", Map.of("apiKey", "k-1"), raw);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(
                null,
                null,
                "BASIC",
                Map.of("username", "", "password", ""),
                "https://svc:****@wd681-switch.example.com/api",
                null),
            testUserId);

    assertThat(updated.authType()).isEqualTo("BASIC");
    assertThat(updated.baseUrl()).isEqualTo("https://wd681-switch.example.com/api");
    assertThat(storedBaseUrl(id)).isEqualTo("https://wd681-switch.example.com/api");
    assertThat(apiConnectionService.getDecryptedAuthConfig(id))
        .containsEntry("username", "svc")
        .containsEntry("password", "Legacy@Pw3")
        .doesNotContainKey("apiKey");
  }

  /** baseUrl 을 보내지 않고 BASIC 으로만 바꿔도 저장된 사용자 정보를 옮긴다 — BASIC 연결의 baseUrl 에는 사용자 정보를 남기지 않는다. */
  @Test
  void legacyUserInfo_switchToBasicWithoutBaseUrl_movesStoredCredentials() throws Exception {
    Long id =
        saveLegacyWithBaseUrl(
            "BEARER", Map.of("token", "t"), "https://svc:Pw4@wd681-switch2.example.com");

    apiConnectionService.update(
        id, new UpdateApiConnectionRequest(null, null, "BASIC", null, null, null), testUserId);

    assertThat(storedBaseUrl(id)).isEqualTo("https://wd681-switch2.example.com");
    assertThat(apiConnectionService.getDecryptedAuthConfig(id))
        .containsEntry("username", "svc")
        .containsEntry("password", "Pw4");
  }

  // ── WD-753: 추가 인증 헤더 — 방식 변경 시 가린 값·변경 감지·응답 가림, 상태 점검 경로 비우기 ──────────────────────

  /** API_KEY 연결 + 추가 헤더 X-Id(keyid-4567). 상태 점검 경로를 받아 경로 비우기 TC 도 같이 쓴다. */
  private ApiConnectionResponse createApiKeyWithExtraHeader(String label, String healthCheckPath) {
    return apiConnectionService.create(
        new CreateApiConnectionRequest(
            "WD753 " + label + " " + System.nanoTime(),
            null,
            "API_KEY",
            Map.of(
                "placement",
                "header",
                "headerName",
                "X-Key",
                "apiKey",
                "wd753-apikey-1111",
                "extraHeader:X-Id",
                "keyid-4567"),
            "https://wd753.example.com",
            healthCheckPath),
        testUserId);
  }

  /** 방식을 바꾸는 수정에서도 추가 헤더의 가린 값(조회 결과 그대로)은 저장 원문으로 되돌린다 — 추가 헤더는 인증 방식과 상관없이 붙는 헤더다. */
  @Test
  void update_authTypeChange_keepsMaskedExtraHeaderFromStored() {
    ApiConnectionResponse created = createApiKeyWithExtraHeader("type-change", null);

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null,
            null,
            "BEARER",
            Map.of("token", "newtoken-1", "extraHeader:X-Id", "****4567"),
            null,
            null),
        testUserId);

    Map<String, String> decrypted = apiConnectionService.getDecryptedAuthConfig(created.id());
    assertThat(decrypted)
        .containsEntry("authType", "BEARER")
        .containsEntry("token", "newtoken-1")
        .containsEntry("extraHeader:X-Id", "keyid-4567");
  }

  /** 방식을 바꾸는 수정에서 메인 비밀의 가린 값은 지금처럼 거절한다 — 추가 헤더 되돌리기가 메인 비밀까지 넓어지지 않는다. */
  @Test
  void update_authTypeChange_maskedMainSecret_stillRejected() {
    ApiConnectionResponse created = createApiKeyWithExtraHeader("type-change-masked", null);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null,
                        null,
                        "BEARER",
                        Map.of("token", "****1111", "extraHeader:X-Id", "****4567"),
                        null,
                        null),
                    testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("인증 방식을 BEARER(으)로 바꾸려면 새 방식의 인증 정보(authConfig.token)를 함께 입력하세요");

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "wd753-apikey-1111");
  }

  /** 방식을 바꾸는 수정에서 저장값과 끝 4자가 다른 추가 헤더 가린 값은 거절한다 — 필드 이름만 싣고 값은 싣지 않는다. */
  @Test
  void update_authTypeChange_foreignMaskedExtraHeader_rejected() {
    ApiConnectionResponse created = createApiKeyWithExtraHeader("type-change-foreign", null);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    created.id(),
                    new UpdateApiConnectionRequest(
                        null,
                        null,
                        "BEARER",
                        Map.of("token", "newtoken-1", "extraHeader:X-Id", "****9999"),
                        null,
                        null),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageStartingWith("authConfig.extraHeader:X-Id 에 가려진 값(****…)은 저장할 수 없습니다")
        .hasMessageNotContaining("keyid-4567");

    assertAuthUnchanged(created.id(), "API_KEY", "apiKey", "wd753-apikey-1111");
  }

  /** 같은 방식에서 추가 헤더 값만 바꾸면 인증 정보 변경이다 — 감사에는 true 만 남고 새 값·옛 값은 어디에도 없다. */
  @Test
  void update_extraHeaderChanged_marksCredentialsChanged() throws Exception {
    ApiConnectionResponse created = createApiKeyWithExtraHeader("extra-change", null);

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null,
            null,
            null,
            Map.of(
                "placement",
                "header",
                "headerName",
                "X-Key",
                "apiKey",
                "****1111",
                "extraHeader:X-Id",
                "keyid-new-8642"),
            null,
            null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("apiKey", "wd753-apikey-1111")
        .containsEntry("extraHeader:X-Id", "keyid-new-8642");
    List<Record> rows = connectionAudits("UPDATE", created.id());
    assertThat(rows).hasSize(1);
    JsonNode meta = auditMetadata(rows.get(0));
    assertThat(meta.get("credentialsChanged").asBoolean()).isTrue();
    assertThat(jsonTexts(meta.get("changedFields"))).containsExactly("authConfig");
    assertThat(allAuditText(created.id()))
        .doesNotContain("keyid-new-8642")
        .doesNotContain("keyid-4567")
        .doesNotContain("8642")
        .doesNotContain("X-Id");
  }

  /** 조회 응답의 추가 헤더 값은 API 키 규칙(****+끝 4자)으로 가린다 — 연결 조회·AI 챗이 같은 응답을 쓴다. */
  @Test
  void getById_masksExtraHeaderValue() {
    ApiConnectionResponse created = createApiKeyWithExtraHeader("get-mask", null);

    ApiConnectionResponse fetched = apiConnectionService.getById(created.id());

    assertThat(fetched.maskedAuthConfig()).containsEntry("extraHeader:X-Id", "****4567");
    assertThat(fetched.maskedAuthConfig().values()).doesNotContain("keyid-4567");
  }

  /**
   * 상태 점검 경로를 비우면 마지막 점검 결과(상태·시각·지연·오류)도 지운다 — 점검하지 않는 연결에 옛 「이상」이 계속 남지 않게. 경로를 다른 값으로 바꾸거나 요청에
   * 경로가 없으면(미변경) 결과를 그대로 둔다.
   */
  @Test
  void update_clearHealthCheckPath_resetsLastStatus() {
    ApiConnectionResponse cleared = createApiKeyWithExtraHeader("hc-clear", "/health");
    ApiConnectionResponse repathed = createApiKeyWithExtraHeader("hc-repath", "/health");
    ApiConnectionResponse untouched = createApiKeyWithExtraHeader("hc-untouched", "/health");
    for (Long id : List.of(cleared.id(), repathed.id(), untouched.id())) {
      tx.executeWithoutResult(
          s -> apiConnectionRepository.updateHealthStatus(id, "DOWN", 12L, "HTTP 401"));
    }

    apiConnectionService.update(
        cleared.id(), new UpdateApiConnectionRequest(null, null, null, null, null, ""), testUserId);
    apiConnectionService.update(
        repathed.id(),
        new UpdateApiConnectionRequest(null, null, null, null, null, "/ping"),
        testUserId);
    apiConnectionService.update(
        untouched.id(),
        new UpdateApiConnectionRequest(
            "WD753 renamed " + System.nanoTime(), null, null, null, null, null),
        testUserId);

    ApiConnectionResponse afterClear = apiConnectionService.getById(cleared.id());
    assertThat(afterClear.healthCheckPath()).isNull();
    assertThat(afterClear.lastStatus()).isNull();
    assertThat(afterClear.lastCheckedAt()).isNull();
    assertThat(afterClear.lastLatencyMs()).isNull();
    assertThat(afterClear.lastErrorMessage()).isNull();

    for (Long id : List.of(repathed.id(), untouched.id())) {
      ApiConnectionResponse kept = apiConnectionService.getById(id);
      assertThat(kept.lastStatus()).isEqualTo("DOWN");
      assertThat(kept.lastCheckedAt()).isNotNull();
      assertThat(kept.lastLatencyMs()).isEqualTo(12L);
      assertThat(kept.lastErrorMessage()).isEqualTo("HTTP 401");
    }
  }

  /** 저장 전 테스트도 저장과 같은 규칙이다 — BEARER 연결의 추가 헤더가 인증 헤더(Authorization)와 이름이 같으면 대상을 부르지 않고 400. */
  @Test
  void testConnectionPayload_rejectsExtraHeaderSameAsMain() {
    assertThatThrownBy(
            () ->
                apiConnectionService.testConnectionPayload(
                    new CreateApiConnectionRequest(
                        "WD753 payload",
                        null,
                        "BEARER",
                        Map.of("token", "tok-753", "extraHeader:Authorization", "dup-secret-753"),
                        "https://wd753-payload.example.com",
                        "/health")))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("추가 헤더 Authorization 은(는) 인증 헤더와 이름이 같습니다 — 인증 칸에 이미 있는 헤더입니다")
        .hasMessageNotContaining("dup-secret-753");
    verify(ssrfProtectionService, never()).validateUrl(anyString());
  }

  /**
   * AI 챗·API 로 이름 앞에 공백을 넣어 만든 추가 헤더(WD-753 리뷰) — 저장은 정리한 키(extraHeader:X-Id)로 한다. 화면이 정리한 키로 가린 값을
   * 되돌려 보내는 수정은 성공하고 저장값을 유지한다.
   */
  @Test
  void update_extraHeaderCreatedWithSpacedName_maskedEchoWithStrippedKey_keepsValue() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD753 spaced " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "tok-spaced-1", "extraHeader: X-Id", "keyid-4567"),
                "https://wd753.example.com",
                null),
            testUserId);
    assertThat(created.maskedAuthConfig())
        .containsEntry("extraHeader:X-Id", "****4567")
        .doesNotContainKey("extraHeader: X-Id");

    apiConnectionService.update(
        created.id(),
        new UpdateApiConnectionRequest(
            null,
            null,
            null,
            Map.of("token", "****ed-1", "extraHeader:X-Id", "****4567"),
            null,
            null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("extraHeader:X-Id", "keyid-4567")
        .containsEntry("token", "tok-spaced-1")
        .doesNotContainKey("extraHeader: X-Id");
  }

  /**
   * 정리 규칙 전에 「extraHeader: X-Id」 로 저장된 연결(WD-753 리뷰) — 화면이 정리한 키로 가린 값을 되돌려 보내도 저장값을 같은 정리 키로 찾아
   * 유지하고, 정리한 키로 다시 저장한다. 키 모양만 바뀌었으므로 감사의 인증 정보 변경은 false 다.
   */
  @Test
  void update_legacySpacedExtraHeaderKey_maskedEchoWithStrippedKey_keepsValue() throws Exception {
    Long id =
        saveLegacy("BEARER", Map.of("token", "tok-legacy-1", "extraHeader: X-Id", "keyid-4567"));

    apiConnectionService.update(
        id,
        new UpdateApiConnectionRequest(
            null,
            null,
            null,
            Map.of("token", "****cy-1", "extraHeader:X-Id", "****4567"),
            null,
            null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(id))
        .containsEntry("extraHeader:X-Id", "keyid-4567")
        .containsEntry("token", "tok-legacy-1")
        .doesNotContainKey("extraHeader: X-Id");
    // 키 모양만 바뀌어 인증 정보 변경이 아니다 — 바뀐 칸이 없으면 감사 기록 자체를 남기지 않는다(auditUpdate).
    assertThat(connectionAudits("UPDATE", id)).isEmpty();
  }

  // ── WD-772: 추가 인증 헤더 값 앞뒤 공백·접두어 대소문자·방식 변경 복호화 ──────────────────────────────

  /** 추가 헤더 값의 앞뒤 공백은 잘라 저장한다(WD-772) — 가운데 공백은 값의 일부라 그대로다. 공백만이면 거절한다. */
  @Test
  void create_extraHeaderValueWithSurroundingSpaces_storedStripped() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD772 strip " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "tok-772-1", "extraHeader:X-Id", "  keyid 4567\t "),
                "https://wd772.example.com",
                null),
            testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("extraHeader:X-Id", "keyid 4567");
    assertThat(created.maskedAuthConfig()).containsEntry("extraHeader:X-Id", "****4567");

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    new CreateApiConnectionRequest(
                        "WD772 blank " + System.nanoTime(),
                        null,
                        "BEARER",
                        Map.of("token", "tok-772-1", "extraHeader:X-Id", " \t "),
                        "https://wd772.example.com",
                        null),
                    testUserId))
        .isInstanceOf(ApiConnectionException.class)
        .hasMessage("추가 헤더 X-Id 값을 입력하세요");
  }

  /** 대소문자가 다른 접두어(「ExtraHeader:」)는 정식 「extraHeader:」 키로 저장하고 조회에서 가린다(WD-772) — 예전에는 평문으로 돌아갔다. */
  @Test
  void create_mixedCaseExtraHeaderPrefix_storedCanonicalAndMasked() {
    ApiConnectionResponse created =
        apiConnectionService.create(
            new CreateApiConnectionRequest(
                "WD772 prefix " + System.nanoTime(),
                null,
                "BEARER",
                Map.of("token", "tok-772-1", "ExtraHeader:X-Id", "keyid-4567"),
                "https://wd772.example.com",
                null),
            testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(created.id()))
        .containsEntry("extraHeader:X-Id", "keyid-4567")
        .doesNotContainKey("ExtraHeader:X-Id");
    assertThat(apiConnectionService.getById(created.id()).maskedAuthConfig())
        .containsEntry("extraHeader:X-Id", "****4567")
        .doesNotContainValue("keyid-4567");
  }

  /** 정리 규칙 전에 「ExtraHeader:X-Id」 로 저장된 연결도 조회에서 값을 가린다(WD-772) — 이름에 key·token 이 없어도 비밀이다. */
  @Test
  void getById_legacyMixedCaseExtraHeaderKey_masked() throws Exception {
    Long id =
        saveLegacy("BEARER", Map.of("token", "tok-legacy-1", "ExtraHeader:X-Id", "keyid-4567"));

    assertThat(apiConnectionService.getById(id).maskedAuthConfig())
        .containsEntry("ExtraHeader:X-Id", "****4567")
        .doesNotContainValue("keyid-4567");
  }

  /**
   * 정리 규칙 전에 「ExtraHeader:X-Id」 로 저장된 연결에 화면이 정식 키로 가린 값을 되돌려 보내면 저장값을 찾아 유지하고, 정식 키로 다시
   * 저장한다(WD-772).
   */
  @Test
  void update_legacyMixedCasePrefix_maskedEchoWithCanonicalKey_keepsValue() throws Exception {
    Long id =
        saveLegacy("BEARER", Map.of("token", "tok-legacy-1", "ExtraHeader:X-Id", "keyid-4567"));

    apiConnectionService.update(
        id,
        new UpdateApiConnectionRequest(
            null,
            null,
            null,
            Map.of("token", "****cy-1", "extraHeader:X-Id", "****4567"),
            null,
            null),
        testUserId);

    assertThat(apiConnectionService.getDecryptedAuthConfig(id))
        .containsEntry("extraHeader:X-Id", "keyid-4567")
        .doesNotContainKey("ExtraHeader:X-Id");
  }

  /** 복호화할 수 없는 저장값(키 변경 — GCM 태그 불일치)·읽을 수 없는 저장값(깨진 JSON)을 가진 연결을 만든다(WD-772). */
  private Long saveUnreadable(String authType, String encryptedConfig) {
    return saveRaw(
        "WD772 unreadable ", authType, encryptedConfig, "https://wd772-unreadable.example.com");
  }

  /** 복호화 실패(키가 바뀐 암호문·암호문 형식 깨짐)와 JSON 깨짐 세 경우의 저장 암호문. */
  private List<String> unreadableCiphertexts() {
    return List.of(
        // 형식은 맞지만(iv:암호문) 이 키로 만든 것이 아니라 GCM 태그 검사에서 실패한다.
        "AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        // 「iv:암호문」 형식이 아니다(EncryptionService 가 IllegalArgumentException 을 던진다 — 리뷰 반영 WD-772).
        "not-a-ciphertext",
        // 복호화는 되지만 JSON 이 아니다.
        encryptionService.encrypt("not-json{"));
  }

  /**
   * 저장값을 읽을 수 없는 연결도 인증 방식을 바꾸며 새 비밀을 넣어 고칠 수 있다(WD-772) — 가린 추가 헤더가 없으면 되돌릴 저장값이 필요 없으므로 저장값을 읽지
   * 않는다. 예전에는 늘 복호화해 500 으로 막혀 고칠 길이 없었다.
   */
  @Test
  void update_authTypeChange_unreadableStored_withoutMaskedExtraHeader_succeeds() {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id = saveUnreadable("API_KEY", ciphertext);

      apiConnectionService.update(
          id,
          new UpdateApiConnectionRequest(
              null,
              null,
              "BEARER",
              Map.of("token", "newtoken-772", "extraHeader:X-Id", "keyid-new-8642"),
              null,
              null),
          testUserId);

      assertThat(apiConnectionService.getDecryptedAuthConfig(id))
          .containsEntry("authType", "BEARER")
          .containsEntry("token", "newtoken-772")
          .containsEntry("extraHeader:X-Id", "keyid-new-8642");
    }
  }

  /**
   * 저장값을 읽을 수 없는데 가린 추가 헤더 값을 되돌려 보내면 되돌릴 원문이 없어 400 으로 거절한다(WD-772) — 조용히 버리고 성공하지 않으며, 저장된 연결은
   * 그대로다. 문구는 필드 이름과 다시 입력하라는 안내만 싣는다.
   */
  @Test
  void update_authTypeChange_unreadableStored_withMaskedExtraHeader_rejected() {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id = saveUnreadable("API_KEY", ciphertext);

      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      id,
                      new UpdateApiConnectionRequest(
                          null,
                          null,
                          "BEARER",
                          Map.of("token", "newtoken-772", "ExtraHeader:X-Id", "****4567"),
                          null,
                          null),
                      testUserId))
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(
              "저장된 인증 정보를 읽을 수 없어 가려진 값(****…)을 되돌릴 수 없습니다 — authConfig.ExtraHeader:X-Id 에"
                  + " 실제 값을 다시 입력하세요");

      ApiConnectionRepository.ApiConnectionRow row =
          apiConnectionRepository.findById(id).orElseThrow();
      assertThat(row.authType()).isEqualTo("API_KEY");
      assertThat(row.authConfig()).isEqualTo(ciphertext);
    }
  }

  // ── WD-772 리뷰 반영: 같은 방식 수정도 가린 값이 있을 때만 저장값을 복호화 ──────────────────────────────

  /**
   * 저장 암호문 형식이 깨진 연결의 복호화 실패는 저장 데이터 손상(서버 쪽 문제)이라 {@link CryptoException} 으로 나간다(WD-772 리뷰) — 예전에는
   * {@link IllegalArgumentException} 이 그대로 나가 입력 오류(400)처럼 보였고, 수정 경로가 이를 잡으려고 넓은 예외까지 잡아야 했다.
   */
  @Test
  void getDecryptedAuthConfig_malformedCiphertext_throwsCryptoException() {
    Long id = saveUnreadable("BEARER", "not-a-ciphertext");

    assertThatThrownBy(() -> apiConnectionService.getDecryptedAuthConfig(id))
        .isExactlyInstanceOf(CryptoException.class)
        .hasMessageNotContaining("not-a-ciphertext");
  }

  /**
   * 같은 방식 수정도 가린 값이 없으면 저장값을 복호화하지 않아도 된다(WD-772 리뷰) — 저장값을 읽을 수 없는 연결에 모든 비밀을 새로 넣으면 고쳐진다. 예전에는 늘
   * 복호화해 500 으로 막혔다. 옛 값을 읽을 수 없어 변경 비교는 할 수 없으므로 감사에는 「인증 정보 바뀜」(credentialsChanged=true)으로 남긴다.
   */
  @Test
  void update_sameAuthType_unreadableStored_withoutMaskedValue_succeeds() throws Exception {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id = saveUnreadable("BEARER", ciphertext);

      apiConnectionService.update(
          id,
          new UpdateApiConnectionRequest(
              null,
              null,
              null,
              Map.of("token", "newtoken-772", "extraHeader:X-Id", "keyid-new-8642"),
              null,
              null),
          testUserId);

      assertThat(apiConnectionService.getDecryptedAuthConfig(id))
          .containsEntry("authType", "BEARER")
          .containsEntry("token", "newtoken-772")
          .containsEntry("extraHeader:X-Id", "keyid-new-8642");
      List<Record> rows = connectionAudits("UPDATE", id);
      assertThat(rows).hasSize(1);
      JsonNode meta = auditMetadata(rows.get(0));
      assertThat(meta.get("credentialsChanged").asBoolean()).isTrue();
      assertThat(jsonTexts(meta.get("changedFields"))).containsExactly("authConfig");
    }
  }

  /**
   * 같은 방식 수정에 가린 값(메인 비밀·추가 헤더)을 되돌려 보냈는데 저장값을 읽을 수 없으면 되돌릴 원문이 없어 400 으로 거절한다(WD-772 리뷰) — 방식 변경
   * 경로와 같은 안내다. 저장된 연결은 그대로다.
   */
  @Test
  void update_sameAuthType_unreadableStored_withMaskedValue_rejected() {
    List<Map.Entry<Map<String, String>, String>> requests =
        List.of(
            Map.entry(Map.of("token", "****1234", "extraHeader:X-Id", "keyid-new-8642"), "token"),
            Map.entry(
                Map.of("token", "newtoken-772", "ExtraHeader:X-Id", "****4567"),
                "ExtraHeader:X-Id"));
    for (String ciphertext : unreadableCiphertexts()) {
      for (Map.Entry<Map<String, String>, String> request : requests) {
        Long id = saveUnreadable("BEARER", ciphertext);

        assertThatThrownBy(
                () ->
                    apiConnectionService.update(
                        id,
                        new UpdateApiConnectionRequest(
                            null, null, null, request.getKey(), null, null),
                        testUserId))
            .isExactlyInstanceOf(ApiConnectionException.class)
            .hasMessage(
                "저장된 인증 정보를 읽을 수 없어 가려진 값(****…)을 되돌릴 수 없습니다 — authConfig."
                    + request.getValue()
                    + " 에 실제 값을 다시 입력하세요");

        ApiConnectionRepository.ApiConnectionRow row =
            apiConnectionRepository.findById(id).orElseThrow();
        assertThat(row.authType()).isEqualTo("BEARER");
        assertThat(row.authConfig()).isEqualTo(ciphertext);
      }
    }
  }

  // ── WD-780: 가린 키 모두 나열·BASIC 기준 URL 사용자 정보 경로의 읽을 수 없는 저장값 400 ──────────────────

  /**
   * 저장값을 읽을 수 없는데 가린 값을 여러 칸에 되돌려 보내면, 400 이 가린 칸을 모두 알린다(WD-780) — 예전에는 키 정렬 첫 칸만 알려, 셋을 다 고치려면 세
   * 번 보내야 했다(AI 도구가 조회 결과를 그대로 되돌려 보내는 경우). 문구에는 칸 이름만 싣고 가린 값은 싣지 않는다. 저장된 연결은 그대로다.
   */
  @Test
  void update_sameAuthType_unreadableStored_multipleMaskedKeys_listsAllKeys() {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id = saveUnreadable("BEARER", ciphertext);

      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      id,
                      new UpdateApiConnectionRequest(
                          null,
                          null,
                          null,
                          Map.of(
                              "token", "****abcd",
                              "extraHeader:X-Id", "****1234",
                              "extraHeader:X-Tenant", "****5678"),
                          null,
                          null),
                      testUserId))
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(
              "저장된 인증 정보를 읽을 수 없어 가려진 값(****…)을 되돌릴 수 없습니다 — authConfig.extraHeader:X-Id,"
                  + " authConfig.extraHeader:X-Tenant, authConfig.token 에 실제 값을 다시 입력하세요")
          .hasMessageNotContaining("abcd")
          .hasMessageNotContaining("1234")
          .hasMessageNotContaining("5678");

      ApiConnectionRepository.ApiConnectionRow row =
          apiConnectionRepository.findById(id).orElseThrow();
      assertThat(row.authType()).isEqualTo("BEARER");
      assertThat(row.authConfig()).isEqualTo(ciphertext);
    }
  }

  /**
   * 인증 방식을 바꾸는 수정도 같은 도우미로 가린 칸을 모두 알린다(WD-780) — 가린 추가 헤더가 둘이면 둘 다, 방식 변경이라 어차피 쓸 수 없는 가린 메인 비밀도
   * 함께 알려 한 번에 고치게 한다.
   */
  @Test
  void update_authTypeChange_unreadableStored_multipleMaskedKeys_listsAllKeys() {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id = saveUnreadable("API_KEY", ciphertext);

      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      id,
                      new UpdateApiConnectionRequest(
                          null,
                          null,
                          "BEARER",
                          Map.of(
                              "token", "newtoken-780",
                              "extraHeader:X-A", "****1111",
                              "extraHeader:X-B", "****2222"),
                          null,
                          null),
                      testUserId))
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(
              "저장된 인증 정보를 읽을 수 없어 가려진 값(****…)을 되돌릴 수 없습니다 — authConfig.extraHeader:X-A,"
                  + " authConfig.extraHeader:X-B 에 실제 값을 다시 입력하세요");

      ApiConnectionRepository.ApiConnectionRow row =
          apiConnectionRepository.findById(id).orElseThrow();
      assertThat(row.authType()).isEqualTo("API_KEY");
      assertThat(row.authConfig()).isEqualTo(ciphertext);
    }
  }

  /**
   * authConfig 없이 BASIC 연결의 baseUrl 에 사용자 정보만 넣는 수정은 저장된 나머지 설정을 이어 써야 해서 저장값이 꼭 필요하다. 읽을 수 없으면
   * 예전에는 {@code CryptoException}(500)이었다 — 이제 다른 수정 경로처럼 400 으로 authConfig 를 함께 보내라고 안내한다(WD-780).
   * 저장된 연결은 그대로고, 문구에 입력한 비밀번호는 싣지 않는다.
   */
  @Test
  void update_basicBaseUrlUserInfoOnly_unreadableStored_rejectedWith400() {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id = saveUnreadable("BASIC", ciphertext);

      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      id,
                      new UpdateApiConnectionRequest(
                          null,
                          null,
                          null,
                          null,
                          "https://svc:NewPw780@wd772-unreadable.example.com",
                          null),
                      testUserId))
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(BASIC_USERINFO_UNREADABLE_MESSAGE)
          .hasMessageNotContaining("NewPw780");

      ApiConnectionRepository.ApiConnectionRow row =
          apiConnectionRepository.findById(id).orElseThrow();
      assertThat(row.authType()).isEqualTo("BASIC");
      assertThat(row.authConfig()).isEqualTo(ciphertext);
      assertThat(storedBaseUrl(id)).isEqualTo("https://wd772-unreadable.example.com");
    }
  }

  /**
   * 저장된 baseUrl 에 옛 사용자 정보가 남은 BASIC 연결은 baseUrl 을 보내지 않는 수정(이름만 바꾸기)도 그 사용자 정보를 인증 설정으로 옮기려고 저장값을
   * 읽는다. 읽을 수 없으면 500 이 아니라 같은 400 안내다(WD-780).
   */
  @Test
  void update_basicStoredBaseUrlUserInfo_unreadableStored_rejectedWith400() {
    for (String ciphertext : unreadableCiphertexts()) {
      Long id =
          saveRaw(
              "WD780 basic legacy ",
              "BASIC",
              ciphertext,
              "https://svc:LegacyPw780@wd780-basic.example.com");

      assertThatThrownBy(
              () ->
                  apiConnectionService.update(
                      id,
                      new UpdateApiConnectionRequest(
                          "WD780 renamed " + System.nanoTime(), null, null, null, null, null),
                      testUserId))
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(BASIC_USERINFO_UNREADABLE_MESSAGE)
          .hasMessageNotContaining("LegacyPw780");

      assertThat(apiConnectionRepository.findById(id).orElseThrow().authConfig())
          .isEqualTo(ciphertext);
    }
  }

  /** BASIC 기준 URL 사용자 정보 경로에서 저장값을 읽을 수 없을 때의 안내(WD-780). */
  private static final String BASIC_USERINFO_UNREADABLE_MESSAGE =
      "저장된 인증 정보를 읽을 수 없어 Base URL의 아이디·비밀번호(새로 입력했거나 이 연결의 Base URL에 남아 있던 것)를 인증 정보로 옮길 수"
          + " 없습니다 — 이 연결을 수정하려면 authConfig 에 username·password(추가 헤더가 있으면 함께)를 모두 다시 입력하세요";

  // ── WD-1085: 앞뒤 유니코드 공백을 걷어낸 뒤 중복 검사·저장 ─────────────────────────────────

  /** 앞뒤 공백을 붙여도 같은 이름이면 만들기가 거절된다 — 정확 일치 비교를 비켜 가던 것(WD-1085). */
  @Test
  void create_paddedDuplicateName_throws() {
    String base = "WD1085 매출 API " + System.nanoTime();
    apiConnectionService.create(validReq("https://wd1085-a.example.com", base), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    validReq("https://wd1085-b.example.com", "  " + base + "  "), testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  /** NBSP·전각 공백으로 감싼 이름은 걷어낸 값으로 저장된다. */
  @Test
  void create_storesStrippedName() {
    String base = "WD1085 새 API " + System.nanoTime();
    ApiConnectionResponse created =
        apiConnectionService.create(
            validReq("https://wd1085-c.example.com", " " + base + "\u3000"), testUserId);
    assertThat(created.name()).isEqualTo(base);
  }

  /** 다른 연결의 이름에 공백만 덧대 바꾸면 중복으로 거절된다. */
  @Test
  void update_toPaddedExistingName_throws() {
    String nameA = "WD1085 UpA " + System.nanoTime();
    apiConnectionService.create(validReq("https://wd1085-d.example.com", nameA), testUserId);
    ApiConnectionResponse connB =
        apiConnectionService.create(
            validReq("https://wd1085-e.example.com", "WD1085 UpB " + System.nanoTime()),
            testUserId);

    UpdateApiConnectionRequest req =
        new UpdateApiConnectionRequest("  " + nameA + "  ", null, null, null, null, null);
    assertThatThrownBy(() -> apiConnectionService.update(connB.id(), req, testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  /** 자기 이름에 공백만 덧댄 수정은 성공하고 걷어낸 이름으로 저장된다(자기 자신은 중복이 아니다). */
  @Test
  void update_selfNameWithPadding_succeedsAndStrips() {
    String name = "WD1085 Self " + System.nanoTime();
    ApiConnectionResponse a =
        apiConnectionService.create(validReq("https://wd1085-f.example.com", name), testUserId);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            a.id(),
            new UpdateApiConnectionRequest("  " + name + "  ", null, null, null, null, null),
            testUserId);
    assertThat(updated.name()).isEqualTo(name);
  }

  /** 이름을 보내지 않은(null) 수정은 이름을 바꾸지 않는다 — 다듬기가 「변경 없음」을 깨지 않는다. */
  @Test
  void update_nullName_keepsName() {
    String name = "WD1085 Keep " + System.nanoTime();
    ApiConnectionResponse a =
        apiConnectionService.create(validReq("https://wd1085-g.example.com", name), testUserId);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            a.id(),
            new UpdateApiConnectionRequest(null, "설명만", null, null, null, null),
            testUserId);
    assertThat(updated.name()).isEqualTo(name);
  }

  // ── WD-1107: 이름 중복 판정은 대소문자·앞뒤 공백을 무시하고, 개명일 때만 검사한다 ──────────────

  /** 저장소로 직접 저장해(서비스 검사 우회) 옛 행을 흉내 낸다. */
  private Long saveRaw(String name) {
    return tx.execute(
        s ->
            apiConnectionRepository.save(
                name,
                null,
                "API_KEY",
                encryptionService.encrypt(
                    "{\"placement\":\"header\",\"headerName\":\"X-Key\",\"apiKey\":\"secret\"}"),
                testUserId,
                "https://api.example.com",
                null));
  }

  @Test
  void create_rejectsNameDifferingOnlyByCase() {
    String base = "Sales" + System.nanoTime();
    apiConnectionService.create(validReq("https://wd1107-a.example.com", base), testUserId);
    String lower = base.toLowerCase();

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    validReq("https://wd1107-a.example.com", lower), testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class)
        .hasMessage("이미 사용 중인 이름입니다: " + lower);
  }

  @Test
  void create_rejectsNameMatchingLegacyPaddedRow() {
    String base = "Sales" + System.nanoTime();
    saveRaw(base + " ");

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    validReq("https://wd1107-b.example.com", base), testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  @Test
  void update_descriptionOnly_onLegacyCaseDuplicate_allowed() {
    String base = "Sales" + System.nanoTime();
    saveRaw(base);
    String lower = base.toLowerCase();
    Long id = saveRaw(lower);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(lower, "새 설명", null, null, null, null), testUserId);

    assertThat(updated.description()).isEqualTo("새 설명");
  }

  @Test
  void update_renameToOtherRowsNameDifferingByCase_rejected() {
    String base = "Sales" + System.nanoTime();
    apiConnectionService.create(validReq("https://wd1107-c.example.com", base), testUserId);
    ApiConnectionResponse other =
        apiConnectionService.create(
            validReq("https://wd1107-c.example.com", "Other" + System.nanoTime()), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    other.id(),
                    new UpdateApiConnectionRequest(
                        base.toUpperCase(), null, null, null, null, null),
                    testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  @Test
  void update_changeOwnNameCaseOnly_allowed() {
    String base = "Sales" + System.nanoTime();
    ApiConnectionResponse a =
        apiConnectionService.create(validReq("https://wd1107-d.example.com", base), testUserId);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            a.id(),
            new UpdateApiConnectionRequest(base.toUpperCase(), null, null, null, null, null),
            testUserId);

    assertThat(updated.name()).isEqualTo(base.toUpperCase());
  }

  // ── WD-1107 코드 리뷰: 옛 공백 행은 설명만 고쳐도 저장된 이름 그대로 두고, 실제 개명만 검사한다 ──

  @Test
  void update_descriptionOnly_onLegacyPaddedRow_besideExactName_keepsStoredName() {
    String base = "Sales" + System.nanoTime();
    saveRaw(base);
    Long id = saveRaw(base + " ");

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(base, "새 설명", null, null, null, null), testUserId);

    assertThat(updated.description()).isEqualTo("새 설명");
    assertThat(updated.name()).isEqualTo(base + " ");
  }

  @Test
  void update_descriptionOnly_onLegacyNbspRow_besideExactName_allowed() {
    String base = "A" + System.nanoTime();
    saveRaw(base);
    Long id = saveRaw(base + "\u00a0");

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(base, "새 설명", null, null, null, null), testUserId);

    assertThat(updated.description()).isEqualTo("새 설명");
    assertThat(updated.name()).isEqualTo(base + "\u00a0");
  }

  /** 옛 공백 행을 다른 행의 이름(대소문자만 다름)으로 바꾸는 요청은 보이는 변화(대소문자)이므로 DB 중복 규칙으로 판정해 409 다(WD-1145). */
  @Test
  void update_renameLegacyPaddedRowToOtherRowsCase_rejected() {
    String base = "SALES" + System.nanoTime();
    saveRaw(base);
    Long id = saveRaw(base.toLowerCase() + " ");

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(base, null, null, null, null, null),
                    testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class)
        .hasMessage("이미 사용 중인 이름입니다: " + base);
  }

  /** 옛 공백 행을 다른 행의 이름(글자가 다름)으로 바꾸는 진짜 개명은 겹치면 409 다 — 앞뒤 공백만 다른 갈래로 새지 않는지 지킨다(WD-1145). */
  @Test
  void update_renameLegacyPaddedRowToOtherRowsName_rejected() {
    String base = "SALES" + System.nanoTime();
    saveRaw(base);
    Long id = saveRaw("Other" + System.nanoTime() + " ");

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(base, null, null, null, null, null),
                    testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class)
        .hasMessage("이미 사용 중인 이름입니다: " + base);
  }

  // ── WD-1129: 공백만 다른 개명은 겹침이 없으면 다듬은 이름 저장, 감사 이전 이름은 잠금 아래 값 ──

  @Test
  void update_trimOnlyRename_noOtherRow_storesTrimmedName() {
    String base = "Sales" + System.nanoTime();
    Long id = saveRaw(base + " ");

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(base, null, null, null, null, null), testUserId);

    assertThat(updated.name()).isEqualTo(base);
  }

  /** 앞뒤가 탭·NBSP 인 옛 행도 앞뒤 공백만 다른 요청으로 보고, 겹침이 없으면 다듬은 이름으로 저장한다(WD-1145). */
  @Test
  void update_trimOnlyRename_unicodeEdgeSpace_noOtherRow_storesTrimmedName() {
    String base = "Sales" + System.nanoTime();
    Long id = saveRaw("\t" + base + "\u00a0");

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(base, "설명", null, null, null, null), testUserId);

    assertThat(updated.name()).isEqualTo(base);
  }

  @Test
  void update_trimOnlyRename_caseVariantRowExists_keepsStoredName() {
    String base = "Sales" + System.nanoTime();
    Long id = saveRaw(base + " ");
    saveRaw(base.toLowerCase());

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(base, null, null, null, null, null), testUserId);

    assertThat(updated.name()).isEqualTo(base + " ");
  }

  /** 안쪽 공백 종류만 다른 이름(NBSP vs 공백)도 생성 시 중복(409)이다(WD-1129). */
  @Test
  void create_innerSpaceVariantOfExistingName_rejected() {
    String base = "a" + System.nanoTime();
    apiConnectionService.create(validReq("https://inner-a.example.com", base + " b"), testUserId);

    assertThatThrownBy(
            () ->
                apiConnectionService.create(
                    validReq("https://inner-b.example.com", base + "\u00A0b"), testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  /** 탭·NBSP 로 감싼 옛 행이 같은 이름의 다른 행 옆에 있어도 이름 없는 수정은 이름을 그대로 둔다(WD-1129). */
  @Test
  void update_descriptionOnly_nameNull_paddedLegacyRow_keepsStoredName() {
    String base = "Sales" + System.nanoTime();
    String padded = "\t" + base + "\u00A0";
    saveRaw(base);
    Long id = saveRaw(padded);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(null, "새 설명", null, null, null, null), testUserId);

    assertThat(updated.name()).isEqualTo(padded);
    assertThat(updated.description()).isEqualTo("새 설명");
  }

  /**
   * 이름에 저장된 패딩 이름을 그대로 보내면(글자 그대로 같음, 같은 이름 행이 옆에 있어도) 바로 유지한다 — 잠금·검사 없이 저장 이름 그대로(WD-1129,
   * WD-1145).
   */
  @Test
  void update_descriptionOnly_nameEqualsStoredPadded_keepsStoredName() {
    String base = "Sales" + System.nanoTime();
    String padded = "\t" + base + "\u00A0";
    saveRaw(base);
    Long id = saveRaw(padded);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(padded, "새 설명", null, null, null, null), testUserId);

    assertThat(updated.name()).isEqualTo(padded);
  }

  // ── WD-1145: 저장 이름 그대로 보낸 저장은 이름을 다듬지 않고, 앞뒤 공백만 다른 요청은 유지, 보이는 변화는 DB 중복 규칙으로 판정 ──

  /** 옆 행이 없어도 저장된 패딩 이름을 그대로 보내면 이름이 다듬어지지 않고, 감사 changedFields 에도 name 이 없다(WD-1145). */
  @Test
  void update_descriptionOnly_nameEqualsStoredPadded_noOtherRow_keepsStoredName() throws Exception {
    String base = "Legacy" + System.nanoTime();
    String padded = "\t" + base + " ";
    Long id = saveRaw(padded);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id, new UpdateApiConnectionRequest(padded, "새 설명", null, null, null, null), testUserId);

    assertThat(updated.name()).isEqualTo(padded);
    assertThat(updated.description()).isEqualTo("새 설명");
    List<Record> rows = connectionAudits("UPDATE", id);
    assertThat(rows).isNotEmpty();
    JsonNode meta = auditMetadata(rows.get(rows.size() - 1));
    assertThat(jsonTexts(meta.get("changedFields"))).doesNotContain("name");
  }

  /** 대소문자가 바뀐 보이는 변화라도 겹치는 행이 없으면 요청 이름으로 저장한다(WD-1145). */
  @Test
  void update_caseChange_noOtherRow_storesRequested() {
    String base = "Sales" + System.nanoTime();
    Long id = saveRaw(base + " ");

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(base.toLowerCase(), null, null, null, null, null),
            testUserId);

    assertThat(updated.name()).isEqualTo(base.toLowerCase());
  }

  /** 대소문자가 바뀐 보이는 변화가 다른 행과 겹치면 조용히 무시하지 않고 409 를 낸다(WD-1145). */
  @Test
  void update_caseChange_overlapsOtherRow_rejected() {
    String base = "Sales" + System.nanoTime();
    Long id = saveRaw(base + " ");
    saveRaw(base.toUpperCase());

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(
                        base.toLowerCase(), null, null, null, null, null),
                    testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  /** 안쪽 공백 종류만 바뀐 보이는 변화(ASCII 공백 → 전각 공백)가 다른 행과 겹치면 409 를 낸다(WD-1145). */
  @Test
  void update_innerSpaceOnly_overlapsOtherRow_rejected() {
    String suffix = String.valueOf(System.nanoTime());
    Long id = saveRaw("Inner Space " + suffix);
    saveRaw("inner\u3000space " + suffix);

    assertThatThrownBy(
            () ->
                apiConnectionService.update(
                    id,
                    new UpdateApiConnectionRequest(
                        "Inner\u3000Space " + suffix, null, null, null, null, null),
                    testUserId))
        .isInstanceOf(ApiConnectionNameAlreadyExistsException.class);
  }

  /** 안쪽 공백만 바뀌고 겹치는 행이 없으면 요청 이름으로 저장한다(WD-1145). */
  @Test
  void update_innerSpaceOnly_noOtherRow_storesRequested() {
    String suffix = String.valueOf(System.nanoTime());
    Long id = saveRaw("Inner Space " + suffix);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(
                "Inner\u3000Space " + suffix, null, null, null, null, null),
            testUserId);

    assertThat(updated.name()).isEqualTo("Inner\u3000Space " + suffix);
  }

  // ── WD-1999: Base URL 쿼리 비밀 값 가리기·되살리기 ─────────────────────────────

  private static final String WD1999_RAW =
      "https://wd1999-read.example.com/api?access_token=wd1999-secret&format=json";

  private static final String WD1999_MASKED =
      "https://wd1999-read.example.com/api?access_token=****&format=json";

  /** 쿼리 토큰이 든 연결을 정상 생성 경로로 만든다(WD-1999). */
  private Long createWithQueryToken() {
    return apiConnectionService
        .create(validReq(WD1999_RAW, "WD1999 " + System.nanoTime()), testUserId)
        .id();
  }

  /** baseUrl 만 바꾸는 수정 요청(WD-1999). */
  private ApiConnectionResponse updateBaseUrl(Long id, String baseUrl) {
    return apiConnectionService.update(
        id, new UpdateApiConnectionRequest(null, null, null, null, baseUrl, null), testUserId);
  }

  /** 목록·상세·선택 목록은 토큰을 가리고, 호출용 조회만 원문이다(WD-1999). */
  @Test
  void queryToken_maskedInListDetailSelectable_rawForCall() {
    Long id = createWithQueryToken();

    assertThat(apiConnectionService.getById(id).baseUrl()).isEqualTo(WD1999_MASKED);
    assertThat(apiConnectionService.getAll())
        .filteredOn(c -> c.id().equals(id))
        .singleElement()
        .extracting(ApiConnectionResponse::baseUrl)
        .isEqualTo(WD1999_MASKED);
    assertThat(apiConnectionService.findSelectable())
        .filteredOn(c -> c.id().equals(id))
        .singleElement()
        .extracting(ApiConnectionSelectableResponse::baseUrl)
        .isEqualTo(WD1999_MASKED);
    assertThat(apiConnectionService.getByIdForCall(id).baseUrl()).isEqualTo(WD1999_RAW);
  }

  /** 가린 baseUrl 을 그대로 되돌려 보낸 수정은 저장된 토큰을 지키고, 감사에도 baseUrl 변경이 없다(WD-1999). */
  @Test
  void update_maskedQueryEcho_keepsStoredToken() throws Exception {
    Long id = createWithQueryToken();

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(
                null, "desc", null, null, apiConnectionService.getById(id).baseUrl(), null),
            testUserId);

    assertThat(updated.baseUrl()).isEqualTo(WD1999_MASKED);
    assertThat(storedBaseUrl(id)).isEqualTo(WD1999_RAW);
    List<Record> rows = connectionAudits("UPDATE", id);
    assertThat(rows).hasSize(1);
    assertThat(jsonTexts(auditMetadata(rows.get(0)).get("changedFields")))
        .containsExactly("description");
    assertThat(allAuditText(id)).doesNotContain("wd1999-secret");
  }

  /** 토큰은 가린 채 경로만 바꾸면 새 경로에 저장된 토큰이 붙는다(WD-1999). */
  @Test
  void update_maskedQueryWithNewPath_keepsStoredToken() {
    Long id = createWithQueryToken();

    updateBaseUrl(id, WD1999_MASKED.replace("/api?", "/v2?"));

    assertThat(storedBaseUrl(id)).isEqualTo(WD1999_RAW.replace("/api?", "/v2?"));
  }

  /** 가린 값을 둔 채 호스트나 이름을 바꾸면 저장된 토큰을 옮기지 않고 400(WD-1999). */
  @Test
  void update_maskedQueryOtherAddressOrName_rejected() {
    Long id = createWithQueryToken();

    for (String changed :
        List.of(
            WD1999_MASKED.replace("wd1999-read", "wd1999-other"),
            WD1999_MASKED.replace("access_token", "api_key"))) {
      assertThatThrownBy(() -> updateBaseUrl(id, changed))
          .isExactlyInstanceOf(ApiConnectionException.class)
          .hasMessage(ApiConnectionService.QUERY_MASKED_NOT_RESTORABLE_MESSAGE)
          .extracting("field")
          .isEqualTo("baseUrl");
    }
    assertThat(storedBaseUrl(id)).isEqualTo(WD1999_RAW);
  }

  /** 새 토큰을 입력하면 저장값이 바뀐다(WD-1999). */
  @Test
  void update_newQueryToken_replacesStored() {
    Long id = createWithQueryToken();
    String replaced = WD1999_RAW.replace("wd1999-secret", "new-one");

    updateBaseUrl(id, replaced);

    assertThat(storedBaseUrl(id)).isEqualTo(replaced);
  }

  /** 옛 연결의 가린 비밀번호와 가린 쿼리 토큰이 한 URL 에 있어도 둘 다 되살린다(WD-1999). */
  @Test
  void update_legacyUserInfoAndQueryToken_bothRestored() throws Exception {
    String raw = "https://svc:LegacyPw9@wd1999-legacy.example.com/api?token=wd1999-legacy-token";
    Long id =
        saveLegacyWithBaseUrl("API_KEY", Map.of("headerName", "X-Key", "apiKey", "k-123"), raw);
    String masked = "https://svc:****@wd1999-legacy.example.com/api?token=****";
    assertThat(apiConnectionService.getById(id).baseUrl()).isEqualTo(masked);

    updateBaseUrl(id, masked);

    assertThat(storedBaseUrl(id)).isEqualTo(raw);
  }

  /** 생성·저장 전 테스트는 되살릴 저장값이 없으니 가린 값을 거절한다(WD-1999). */
  @Test
  void createAndDryRun_maskedQuery_rejected() {
    CreateApiConnectionRequest req = validReq(WD1999_MASKED, "WD1999 masked");

    assertThatThrownBy(() -> apiConnectionService.create(req, testUserId))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage(ApiConnectionService.QUERY_MASKED_VALUE_MESSAGE);
    assertThatThrownBy(() -> apiConnectionService.testConnectionPayload(req))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage(ApiConnectionService.QUERY_MASKED_VALUE_MESSAGE);
  }

  // ── WD-1999 리뷰 후속: 헬스체크 경로의 쿼리 비밀·서버 로그 ───────────────────────

  private static final String WD1999_HEALTH_RAW = "/health?access_token=wd1999-health&full=1";

  private static final String WD1999_HEALTH_MASKED = "/health?access_token=****&full=1";

  /** Base URL 쿼리와 헬스체크 경로 쿼리에 모두 토큰이 든 연결을 만든다. */
  private Long createWithHealthToken() {
    return apiConnectionService
        .create(
            new CreateApiConnectionRequest(
                "WD1999 health " + System.nanoTime(),
                null,
                "API_KEY",
                Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
                WD1999_RAW,
                WD1999_HEALTH_RAW),
            testUserId)
        .id();
  }

  /** baseUrl(null 이면 그대로)과 헬스체크 경로를 바꾸는 수정 요청. */
  private ApiConnectionResponse updateHealthPath(Long id, String baseUrl, String path) {
    return apiConnectionService.update(
        id, new UpdateApiConnectionRequest(null, null, null, null, baseUrl, path), testUserId);
  }

  /** 헬스체크 경로의 토큰도 상세·목록에서 가리고, 호출용 조회만 원문이다. */
  @Test
  void healthPathToken_maskedInDetailAndList_rawForCall() {
    Long id = createWithHealthToken();

    assertThat(apiConnectionService.getById(id).healthCheckPath()).isEqualTo(WD1999_HEALTH_MASKED);
    assertThat(apiConnectionService.getAll())
        .filteredOn(c -> c.id().equals(id))
        .singleElement()
        .extracting(ApiConnectionResponse::healthCheckPath)
        .isEqualTo(WD1999_HEALTH_MASKED);
    assertThat(apiConnectionService.getByIdForCall(id).healthCheckPath())
        .isEqualTo(WD1999_HEALTH_RAW);
  }

  /** 가린 경로를 그대로 보내면 저장된 토큰을 지키고(감사에도 변경 없음), 경로만 고치면 새 경로에 토큰이 붙는다. */
  @Test
  void update_maskedHealthPath_keepsStoredToken() throws Exception {
    Long id = createWithHealthToken();

    apiConnectionService.update(
        id,
        new UpdateApiConnectionRequest(
            null, "desc", null, null, WD1999_MASKED, WD1999_HEALTH_MASKED),
        testUserId);

    assertThat(apiConnectionService.getByIdForCall(id).healthCheckPath())
        .isEqualTo(WD1999_HEALTH_RAW);
    List<Record> rows = connectionAudits("UPDATE", id);
    assertThat(rows).hasSize(1);
    assertThat(jsonTexts(auditMetadata(rows.get(0)).get("changedFields")))
        .containsExactly("description");

    updateHealthPath(id, null, WD1999_HEALTH_MASKED.replace("/health", "/ping"));

    assertThat(apiConnectionService.getByIdForCall(id).healthCheckPath())
        .isEqualTo(WD1999_HEALTH_RAW.replace("/health", "/ping"));
  }

  /** 이름이 다르거나 Base URL 의 주소를 바꾼 수정은 저장된 토큰을 새 서버로 옮기지 않고 헬스체크 경로 칸 400 이다. */
  @Test
  void update_maskedHealthPath_otherNameOrAddress_rejected() {
    Long id = createWithHealthToken();

    assertHealthPathRejected(
        () -> updateHealthPath(id, null, "/health?api_key=****"),
        ApiConnectionService.HEALTH_PATH_MASKED_NOT_RESTORABLE_MESSAGE);
    assertHealthPathRejected(
        () -> updateHealthPath(id, "https://wd1999-other.example.com/api", WD1999_HEALTH_MASKED),
        ApiConnectionService.HEALTH_PATH_MASKED_NOT_RESTORABLE_MESSAGE);

    ApiConnectionResponse stored = apiConnectionService.getByIdForCall(id);
    assertThat(stored.baseUrl()).isEqualTo(WD1999_RAW);
    assertThat(stored.healthCheckPath()).isEqualTo(WD1999_HEALTH_RAW);
  }

  /** 되살린 경로가 열 길이(500자)를 넘으면 DB 오류가 아니라 헬스체크 경로 칸 400 이다. */
  @Test
  void update_maskedHealthPath_restoredTooLong_rejected() {
    Long id = createWithHealthToken();
    String longPath = "/" + "a".repeat(475) + "?access_token=****";

    assertHealthPathRejected(
        () -> updateHealthPath(id, null, longPath), "헬스체크 경로는 가려진 값을 포함해 500자 이하로 입력하세요");
  }

  /** 경로를 보내지 않고 주소만 바꾼 수정도 저장된 경로의 토큰을 새 서버로 보내지 않게 거절하고, 경로를 비우면 저장된다. */
  @Test
  void update_addressChangedWithoutHealthPath_rejectedWhenPathHasSecret() {
    Long id = createWithHealthToken();
    String other = "https://wd1999-other.example.com/api";

    assertHealthPathRejected(
        () -> updateHealthPath(id, other, null),
        ApiConnectionService.HEALTH_PATH_SECRET_ADDRESS_CHANGED_MESSAGE);
    // 같은 주소에서 경로만 바꾼 Base URL 은 막지 않는다
    updateHealthPath(id, WD1999_MASKED.replace("/api", "/v2"), null);
    assertThat(apiConnectionService.getByIdForCall(id).healthCheckPath())
        .isEqualTo(WD1999_HEALTH_RAW);

    updateHealthPath(id, other, "");
    assertThat(apiConnectionService.getByIdForCall(id).healthCheckPath()).isNull();
  }

  /** 되살린 Base URL 이 열 길이(500자)를 넘으면 DB 오류가 아니라 Base URL 칸 400 이다. */
  @Test
  void update_maskedBaseUrl_restoredTooLong_rejected() throws Exception {
    String host = "https://wd1999-long.example.com/";
    Long id =
        saveLegacyWithBaseUrl(
            "API_KEY",
            Map.of("headerName", "X-Key", "apiKey", "k-1"),
            host + "?token=" + "t".repeat(200));

    assertThatThrownBy(() -> updateHealthPath(id, host + "a".repeat(400) + "?token=****", null))
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage("Base URL은 가려진 값을 포함해 500자 이하로 입력하세요")
        .extracting("field")
        .isEqualTo("baseUrl");
  }

  /** 헬스체크 경로 오류(400)는 이름 중복(409)보다 먼저 알린다. */
  @Test
  void update_maskedHealthPathError_beforeDuplicateName() {
    Long id = createWithHealthToken();
    String taken = apiConnectionService.getById(createWithHealthToken()).name();

    assertHealthPathRejected(
        () ->
            apiConnectionService.update(
                id,
                new UpdateApiConnectionRequest(
                    taken, null, null, null, null, "/health?api_key=****"),
                testUserId),
        ApiConnectionService.HEALTH_PATH_MASKED_NOT_RESTORABLE_MESSAGE);
  }

  /** 생성·저장 전 테스트는 헬스체크 경로의 가린 값도 거절한다. */
  @Test
  void createAndDryRun_maskedHealthPath_rejected() {
    CreateApiConnectionRequest req =
        new CreateApiConnectionRequest(
            "WD1999 masked health",
            null,
            "API_KEY",
            Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"),
            "https://wd1999-read.example.com/api",
            WD1999_HEALTH_MASKED);

    assertHealthPathRejected(
        () -> apiConnectionService.create(req, testUserId),
        ApiConnectionService.HEALTH_PATH_MASKED_VALUE_MESSAGE);
    assertHealthPathRejected(
        () -> apiConnectionService.testConnectionPayload(req),
        ApiConnectionService.HEALTH_PATH_MASKED_VALUE_MESSAGE);
  }

  /** 헬스체크 경로 칸을 지목한 거절인지 본다. */
  private static void assertHealthPathRejected(
      org.assertj.core.api.ThrowableAssert.ThrowingCallable call, String message) {
    assertThatThrownBy(call)
        .isExactlyInstanceOf(ApiConnectionException.class)
        .hasMessage(message)
        .extracting("field")
        .isEqualTo("healthCheckPath");
  }

  /** 저장된 Base URL 에 **** 가 글자로 든 연결도 받은 주소를 그대로 보내면 설명만 고칠 수 있다. */
  @Test
  void update_storedLiteralMask_descriptionOnly_succeeds() throws Exception {
    String literal = "https://wd1999-literal.example.com/api?token=****";
    Long id =
        saveLegacyWithBaseUrl("API_KEY", Map.of("headerName", "X-Key", "apiKey", "k-1"), literal);

    ApiConnectionResponse updated =
        apiConnectionService.update(
            id,
            new UpdateApiConnectionRequest(null, "새 설명", null, null, literal, null),
            testUserId);

    assertThat(updated.description()).isEqualTo("새 설명");
    assertThat(storedBaseUrl(id)).isEqualTo(literal);
  }

  /** 수정 로그에는 되살린 토큰이 남지 않는다 — 두 주소는 이번 수정에 들었는지만 적는다. */
  @Test
  void update_doesNotLogQueryTokens() {
    Long id = createWithHealthToken();
    ch.qos.logback.classic.Logger logger =
        (ch.qos.logback.classic.Logger)
            org.slf4j.LoggerFactory.getLogger(
                com.smartfirehub.apiconnection.repository.jooq.JooqApiConnectionRepository.class);
    ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
        new ch.qos.logback.core.read.ListAppender<>();
    appender.start();
    logger.addAppender(appender);
    try {
      updateHealthPath(id, WD1999_MASKED, WD1999_HEALTH_MASKED);
    } finally {
      logger.detachAppender(appender);
    }

    assertThat(appender.list)
        .extracting(ch.qos.logback.classic.spi.ILoggingEvent::getFormattedMessage)
        .anyMatch(m -> m.contains("hasBaseUrl=true hasHealthCheckPath=true"))
        .noneMatch(m -> m.contains("wd1999-secret") || m.contains("wd1999-health"));
  }
}
