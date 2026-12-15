package com.smartfirehub.apiconnection.controller;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.smartfirehub.apiconnection.dto.ApiConnectionResponse;
import com.smartfirehub.apiconnection.dto.ApiConnectionSelectableResponse;
import com.smartfirehub.apiconnection.dto.CreateApiConnectionRequest;
import com.smartfirehub.apiconnection.dto.TestConnectionResponse;
import com.smartfirehub.apiconnection.dto.UpdateApiConnectionRequest;
import com.smartfirehub.apiconnection.exception.ApiConnectionException;
import com.smartfirehub.apiconnection.exception.ApiConnectionNameAlreadyExistsException;
import com.smartfirehub.apiconnection.exception.ApiConnectionNotFoundException;
import com.smartfirehub.apiconnection.service.ApiConnectionService;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.validation.DescriptionLimits;
import com.smartfirehub.global.validation.SearchQueryLimits;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

@SuppressWarnings("null")
class ApiConnectionControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;

  @Autowired private ObjectMapper objectMapper;

  @Autowired private ApiConnectionService apiConnectionService;

  @Autowired private JwtTokenProvider jwtTokenProvider;

  @Autowired private JwtProperties jwtProperties;

  @Autowired private PermissionService permissionService;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("test-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("apiconnection:read", "apiconnection:write", "apiconnection:delete"));
  }

  private ApiConnectionResponse sampleConnection() {
    return new ApiConnectionResponse(
        1L,
        "GitHub API",
        "GitHub REST API connection",
        "BEARER",
        Map.of("token", "***"),
        "https://api.github.com",
        null,
        null,
        null,
        null,
        null,
        1L,
        LocalDateTime.now(),
        LocalDateTime.now());
  }

  @Test
  void getAll_withPermission_returnsPage() throws Exception {
    // 인자 없이 부르면 page 0, size 20, 검색 없음으로 서비스를 부른다(WD-1557).
    when(apiConnectionService.getPage(0, 20, null))
        .thenReturn(new PageResponse<>(List.of(sampleConnection()), 0, 20, 21, 2));

    mockMvc
        .perform(get("/api/v1/api-connections").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content.length()").value(1))
        .andExpect(jsonPath("$.content[0].id").value(1))
        .andExpect(jsonPath("$.content[0].name").value("GitHub API"))
        .andExpect(jsonPath("$.content[0].authType").value("BEARER"))
        .andExpect(jsonPath("$.page").value(0))
        .andExpect(jsonPath("$.size").value(20))
        .andExpect(jsonPath("$.totalElements").value(21))
        .andExpect(jsonPath("$.totalPages").value(2));
  }

  @Test
  void list_sizeOver100_isClampedTo100() throws Exception {
    when(apiConnectionService.getPage(0, 100, null))
        .thenReturn(new PageResponse<>(List.of(), 0, 100, 0, 0));

    mockMvc
        .perform(
            get("/api/v1/api-connections")
                .param("size", "500")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk());

    verify(apiConnectionService).getPage(0, 100, null);
  }

  @Test
  void list_negativePage_returns400() throws Exception {
    mockMvc
        .perform(
            get("/api/v1/api-connections")
                .param("page", "-1")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest());

    verify(apiConnectionService, never()).getPage(anyInt(), anyInt(), any());
  }

  @Test
  void list_zeroSize_returns400() throws Exception {
    mockMvc
        .perform(
            get("/api/v1/api-connections")
                .param("size", "0")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest());

    verify(apiConnectionService, never()).getPage(anyInt(), anyInt(), any());
  }

  @Test
  void list_passesSearch() throws Exception {
    when(apiConnectionService.getPage(0, 20, "기상청"))
        .thenReturn(new PageResponse<>(List.of(sampleConnection()), 0, 20, 1, 1));

    mockMvc
        .perform(
            get("/api/v1/api-connections")
                .param("search", "기상청")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.totalElements").value(1));

    verify(apiConnectionService).getPage(0, 20, "기상청");
  }

  @Test
  void list_searchTooLong_returns400() throws Exception {
    String tooLong = "가".repeat(SearchQueryLimits.MAX_QUERY_LENGTH + 1);

    mockMvc
        .perform(
            get("/api/v1/api-connections")
                .param("search", tooLong)
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest());

    verify(apiConnectionService, never()).getPage(anyInt(), anyInt(), any());
  }

  @Test
  void create_withPermission_returnsCreated() throws Exception {
    CreateApiConnectionRequest request =
        new CreateApiConnectionRequest(
            "GitHub API",
            "GitHub REST API connection",
            "BEARER",
            Map.of("token", "ghp_secret123"),
            "https://api.github.com",
            null);

    when(apiConnectionService.create(any(CreateApiConnectionRequest.class), anyLong()))
        .thenReturn(sampleConnection());

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(1))
        .andExpect(jsonPath("$.name").value("GitHub API"));
  }

  /**
   * 가린 인증정보(****…) 거절(WD-179)은 서비스가 IllegalArgumentException 으로 던지고 HTTP 400 으로 나가야 한다. WD-179 당시에는
   * 이 패키지의 ApiConnectionException 이 404 로 매핑돼 있어 예외 종류를 바꾸면 400 이 404 로 뒤바뀌었다(WD-180 에서 「없음」만 404 로
   * 분리됨) — 400 이 유지되는지 지킨다.
   */
  @Test
  void update_maskedSecretRejected_returnsBadRequest() throws Exception {
    String message = "authConfig.token 에 가려진 값(****…)은 저장할 수 없습니다.";
    when(apiConnectionService.update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong()))
        .thenThrow(new IllegalArgumentException(message));

    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdateApiConnectionRequest(
                            null, null, null, Map.of("token", "****0000"), null, null))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  /** HTTP 경로에서 공백 감싼 이름이 400 이 아니라 서비스까지 가서 중복이면 409 (WD-1085, 다듬기 자체는 서비스 시험이 덮는다). */
  @Test
  void update_paddedName_reachesServiceAndDuplicateReturns409() throws Exception {
    when(apiConnectionService.update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong()))
        .thenThrow(new ApiConnectionNameAlreadyExistsException("매출 API"));

    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"  매출 API  \"}"))
        .andExpect(status().isConflict());

    verify(apiConnectionService)
        .update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong());
  }

  /** 없는(또는 다른 워크스페이스의) 연결 조회는 404 · 한국어 문구다(WD-180). 예전에는 「ApiConnection not found: N」 영어 원문이었다. */
  @Test
  void getById_notFound_returns404InKorean() throws Exception {
    when(apiConnectionService.getById(999L)).thenThrow(new ApiConnectionNotFoundException(999L));

    mockMvc
        .perform(get("/api/v1/api-connections/999").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("API 연결을 찾을 수 없습니다: 999"));
  }

  /**
   * 수정의 입력 오류(지원하지 않는 인증 방식 등)는 404 가 아니라 400 이다(WD-180). 예전에는 ApiConnectionException 전체가 404 로 매핑돼
   * 「찾을 수 없음」처럼 나갔다.
   */
  @Test
  void update_unsupportedAuthType_returns400() throws Exception {
    String message = "지원하지 않는 인증 방식입니다: OAUTH2 (사용 가능: API_KEY, BEARER)";
    when(apiConnectionService.update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong()))
        .thenThrow(new ApiConnectionException(message));

    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdateApiConnectionRequest(null, null, "OAUTH2", null, null, null))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  /** 저장 전 테스트의 내부 주소 거절도 입력 오류라 400 이다(WD-180). */
  @Test
  void testPayload_internalAddressRejected_returns400() throws Exception {
    String message = "내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.1";
    when(apiConnectionService.testConnectionPayload(any(CreateApiConnectionRequest.class)))
        .thenThrow(new ApiConnectionException(message));

    mockMvc
        .perform(
            post("/api/v1/api-connections/test")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateApiConnectionRequest(
                            "Loopback",
                            null,
                            "BEARER",
                            Map.of("token", "tok"),
                            "http://127.0.0.1:6030",
                            null))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  /**
   * Base URL 거절(칸 있는 예외)은 400 본문에 errors.baseUrl 을 같은 문구로 싣는다(WD-1249) — 화면이 토스트만이 아니라 Base URL 칸
   * 밑에도 같은 문구를 보인다. code 는 싣지 않는다.
   */
  @Test
  void createRejectedBaseUrlCarriesFieldError() throws Exception {
    String message = "호스트 이름을 찾을 수 없습니다: api.example.com";
    when(apiConnectionService.create(any(CreateApiConnectionRequest.class), anyLong()))
        .thenThrow(new ApiConnectionException(message, ApiConnectionException.FIELD_BASE_URL));

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateApiConnectionRequest(
                            "Bad Host",
                            null,
                            "BEARER",
                            Map.of("token", "tok"),
                            "https://api.example.com",
                            null))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message))
        .andExpect(jsonPath("$.errors.baseUrl").value(message))
        .andExpect(jsonPath("$.code").doesNotExist());
  }

  /** 칸 없는 예외(1인자)는 예전 응답 모양 그대로 errors 가 없다(WD-1249). */
  @Test
  void rejectedWithoutFieldHasNoErrors() throws Exception {
    String message = "지원하지 않는 인증 방식입니다: OAUTH2 (사용 가능: API_KEY, BEARER)";
    when(apiConnectionService.create(any(CreateApiConnectionRequest.class), anyLong()))
        .thenThrow(new ApiConnectionException(message));

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateApiConnectionRequest(
                            "No Field",
                            null,
                            "OAUTH2",
                            Map.of("token", "tok"),
                            "https://api.example.com",
                            null))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message))
        .andExpect(jsonPath("$.errors").doesNotExist());
  }

  /** 수정은 로그인한 사용자를 감사 행위자로 서비스에 넘긴다(WD-181). */
  @Test
  void update_passesCallerAsAuditActor() throws Exception {
    when(apiConnectionService.update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong()))
        .thenReturn(sampleConnection());

    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdateApiConnectionRequest("Renamed", null, null, null, null, null))))
        .andExpect(status().isOk());

    verify(apiConnectionService).update(eq(1L), any(UpdateApiConnectionRequest.class), eq(1L));
  }

  /** WD-1080: 수정으로 이름을 빈 문자열·공백(전각·NBSP 포함)만으로 바꿀 수 없다 — 400, 서비스 미호출. */
  @ParameterizedTest
  @ValueSource(strings = {"", "   ", " \n\t", "　　", " "})
  void update_blankName_returns400(String name) throws Exception {
    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("name", name))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));

    verify(apiConnectionService, never()).update(anyLong(), any(), anyLong());
  }

  /** WD-1080: 이름 생략(변경 없음)과 앞뒤 공백이 있는 정상 이름은 통과한다. */
  @Test
  void update_nameOmitted_or_padded_passes() throws Exception {
    when(apiConnectionService.update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong()))
        .thenReturn(sampleConnection());

    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"description\":\"설명\"}"))
        .andExpect(status().isOk());

    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"  매출 API  \"}"))
        .andExpect(status().isOk());

    verify(apiConnectionService, times(2))
        .update(eq(1L), any(UpdateApiConnectionRequest.class), eq(1L));
  }

  @Test
  void delete_withPermission_returnsNoContent() throws Exception {
    mockMvc
        .perform(delete("/api/v1/api-connections/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());

    verify(apiConnectionService).delete(1L, 1L);
  }

  @Test
  void getAll_withoutAuth_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/api-connections")).andExpect(status().isUnauthorized());
  }

  /** GET /{id}/references — 삭제 전 참조 파이프라인 확인용 신규 엔드포인트(#605). */
  @Test
  void getReferences_withPermission_returnsPipelines() throws Exception {
    when(apiConnectionService.getReferences(1L))
        .thenReturn(
            new com.smartfirehub.apiconnection.dto.ApiConnectionReferencesResponse(
                1L,
                List.of(
                    new com.smartfirehub.apiconnection.dto.ApiConnectionReferencesResponse
                        .ReferenceItem(56L, "inspector-fk-test")),
                1));

    mockMvc
        .perform(
            get("/api/v1/api-connections/1/references")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.apiConnectionId").value(1))
        .andExpect(jsonPath("$.totalCount").value(1))
        .andExpect(jsonPath("$.pipelines[0].id").value(56))
        .andExpect(jsonPath("$.pipelines[0].name").value("inspector-fk-test"));
  }

  @Test
  void getReferences_withoutAuth_returnsUnauthorized() throws Exception {
    mockMvc
        .perform(get("/api/v1/api-connections/1/references"))
        .andExpect(status().isUnauthorized());
  }

  // ── 신규 엔드포인트 테스트 ──────────────────────────────────────────────────────

  /**
   * GET /selectable — 인증만 있으면 관리자가 아니어도 접근 가능해야 한다. PermissionInterceptor는 @RequirePermission
   * 어노테이션이 없으면 통과시킨다.
   */
  @Test
  void getSelectable_authenticated_returnsOk() throws Exception {
    when(apiConnectionService.findSelectable())
        .thenReturn(
            List.of(
                new ApiConnectionSelectableResponse(
                    1L, "GitHub API", "BEARER", "https://api.github.com")));

    mockMvc
        .perform(
            get("/api/v1/api-connections/selectable").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(1))
        .andExpect(jsonPath("$[0].name").value("GitHub API"));
  }

  /** GET /selectable — 인증 없이 접근 시 401 Unauthorized. */
  @Test
  void getSelectable_noAuth_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/api-connections/selectable")).andExpect(status().isUnauthorized());
  }

  /**
   * POST /{id}/test — apiconnection:write 권한 보유 시 정상 응답. PermissionInterceptor가
   * permissionService.getUserPermissions()로 검증한다. 누른 사용자(토큰 주체 1L)를 상태 전환 감사의 행위자로 넘긴다(WD-189).
   */
  @Test
  void postTest_withPermission_returnsResult() throws Exception {
    when(apiConnectionService.testConnection(1L, 1L))
        .thenReturn(
            new TestConnectionResponse(
                true,
                200,
                42L,
                null,
                "https://api.example.com",
                "{}",
                java.util.Map.of(),
                "application/json"));

    mockMvc
        .perform(
            post("/api/v1/api-connections/1/test").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.ok").value(true))
        .andExpect(jsonPath("$.status").value(200));

    // 시스템 경로(행위자 없음)가 아니라 요청 사용자로 불려야 한다.
    verify(apiConnectionService).testConnection(1L, 1L);
  }

  /** POST /test — payload 기반 dry-run 연결 테스트. /{id}/test 라우팅에 가로채이지 않고 정상 호출되어야 한다. (#113) */
  @Test
  void postTestPayload_withPermission_returnsResult() throws Exception {
    CreateApiConnectionRequest request =
        new CreateApiConnectionRequest(
            "Query Param Test",
            null,
            "API_KEY",
            Map.of("placement", "query", "paramName", "serviceKey", "apiKey", "test-key"),
            "https://apis.example.com/service",
            null);

    when(apiConnectionService.testConnectionPayload(any(CreateApiConnectionRequest.class)))
        .thenReturn(
            new TestConnectionResponse(
                true,
                200,
                42L,
                null,
                "https://apis.example.com/service?serviceKey=test-key",
                "{}",
                java.util.Map.of(),
                "application/json"));

    mockMvc
        .perform(
            post("/api/v1/api-connections/test")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.ok").value(true))
        .andExpect(jsonPath("$.status").value(200));

    verify(apiConnectionService).testConnectionPayload(any(CreateApiConnectionRequest.class));
  }

  /**
   * POST /test 는 /{id:\\d+}/test 에 라우팅되지 않아야 한다. "test" 를 Long 으로 변환 시도하면 500이 아닌
   * testConnectionPayload 로 정상 처리되어야 한다. (#113 regression 재확인)
   */
  @Test
  void postTestPayload_routingDoesNotConflictWithIdTest() throws Exception {
    // POST /test 경로가 /{id}/test 에 가로채이지 않음을 verify 로 확인
    // — testConnectionPayload 가 호출되고 testConnection(Long) 은 호출되지 않아야 한다
    CreateApiConnectionRequest request =
        new CreateApiConnectionRequest(
            "Routing Check",
            null,
            "BEARER",
            Map.of("token", "tok"),
            "https://routing.example.com",
            null);

    when(apiConnectionService.testConnectionPayload(any(CreateApiConnectionRequest.class)))
        .thenReturn(
            new TestConnectionResponse(
                false,
                401,
                100L,
                "HTTP 401",
                "https://routing.example.com",
                null,
                java.util.Map.of(),
                null));

    mockMvc
        .perform(
            post("/api/v1/api-connections/test")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk()); // 500 이 아닌 200(서비스 레벨 실패)

    // testConnection(Long) 이 아닌 testConnectionPayload 가 호출되어야 한다
    verify(apiConnectionService).testConnectionPayload(any(CreateApiConnectionRequest.class));
    org.mockito.Mockito.verify(apiConnectionService, org.mockito.Mockito.never())
        .testConnection(org.mockito.ArgumentMatchers.anyLong());
  }

  // ── WD-175: 인증정보 원문 HTTP 노출 경로 제거 ─────────────────────────────────────

  /** 테스트가 심어 두는 원문 토큰. 응답 본문 어디에도 이 문자열이 나오면 안 된다. */
  private static final String PLAINTEXT_SECRET = "ghp_wd175_plaintext_secret";

  /**
   * {@code GET /{id}/decrypted} 를 호출하고 "원문이 나가지 않는다"를 단언한다.
   *
   * <p>서비스 목이 원문을 돌려주도록 심어 둔다 — 그래야 엔드포인트가 되살아나면 상태(200)·본문(원문)·호출 검증이 모두 실패한다. 스텁이 없으면 목이 빈 Map 을
   * 돌려줘 본문 단언이 공허해진다. 삭제 후 이 경로는 어떤 매핑에도 걸리지 않아 404 다(실측).
   */
  private void assertDecryptedEndpointRemoved() throws Exception {
    when(apiConnectionService.getDecryptedAuthConfig(1L))
        .thenReturn(Map.of("authType", "BEARER", "token", PLAINTEXT_SECRET));

    String body =
        mockMvc
            .perform(
                get("/api/v1/api-connections/1/decrypted")
                    .header("Authorization", "Bearer test-token"))
            .andExpect(status().isNotFound())
            .andReturn()
            .getResponse()
            .getContentAsString();

    org.assertj.core.api.Assertions.assertThat(body).doesNotContain(PLAINTEXT_SECRET);
    org.mockito.Mockito.verify(apiConnectionService, org.mockito.Mockito.never())
        .getDecryptedAuthConfig(anyLong());
  }

  /**
   * WD-175: 일반 사용자(USER 역할 — {@code apiconnection:read} 만 보유)가 {@code /decrypted} 로 토큰·API 키 원문을 받던
   * 결함. 엔드포인트를 지웠으므로 404 이고 본문에 원문이 없다.
   */
  @Test
  void getDecrypted_endpointRemoved_userWithReadOnly_returnsNotFoundWithoutSecret()
      throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("apiconnection:read"));

    assertDecryptedEndpointRemoved();
  }

  /** WD-175: 쓰기·삭제 권한까지 가진 관리자(ADMIN)에게도 원문을 HTTP 로 내보내는 경로는 없다. */
  @Test
  void getDecrypted_endpointRemoved_adminWithAllPermissions_returnsNotFoundWithoutSecret()
      throws Exception {
    // setUp 이 read·write·delete 를 모두 심어 둔다.
    assertDecryptedEndpointRemoved();
  }

  /** POST /refresh-all — apiconnection:write 권한 보유 시 jobId 반환. */
  @Test
  void postRefreshAll_withPermission_returnsJobId() throws Exception {
    String jobId = java.util.UUID.randomUUID().toString();
    when(apiConnectionService.refreshAllAsync(any())).thenReturn(jobId);

    mockMvc
        .perform(
            post("/api/v1/api-connections/refresh-all")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.jobId").value(jobId.toString()));
  }

  // ── WD-520: API 연결 설명 길이 상한 ──────────────────────────────────────────

  /** 설명 상한 초과 400 응답의 한국어 사유. */
  private static final String API_CONNECTION_DESCRIPTION_TOO_LONG =
      "API 연결 설명은 최대 2,000자까지 입력할 수 있습니다.";

  /** 설명만 바꿔 끼운 생성 요청 — 나머지는 유효한 값이다. */
  private static CreateApiConnectionRequest createRequestWithDescription(String description) {
    return new CreateApiConnectionRequest(
        "GitHub API", description, "BEARER", Map.of("token", "t"), "https://api.github.com", null);
  }

  /** WD-1114: 이름이 빈 값("")·공백뿐이어도 TextRules 문구 하나로 거절한다(@NotBlank 기본 문구가 아님). */
  @ParameterizedTest
  @ValueSource(strings = {"", "   "})
  void create_emptyName_returnsKoreanMessage(String name) throws Exception {
    CreateApiConnectionRequest request =
        new CreateApiConnectionRequest(
            name, null, "BEARER", Map.of("token", "t"), "https://api.github.com", null);

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));

    verify(apiConnectionService, never()).create(any(), anyLong());
  }

  /** NBSP 계열만인 이름의 만들기는 400 — 다듬으면 빈 이름이 되므로 서비스까지 가지 않는다(WD-1085). */
  @ParameterizedTest
  @ValueSource(strings = {"\u00A0", "\u2007", "\u202F", "\u3000\u00A0", "\u200B", "\u2060\uFEFF"})
  void create_blankUnicodeName_returns400(String name) throws Exception {
    CreateApiConnectionRequest request =
        new CreateApiConnectionRequest(
            name, null, "BEARER", Map.of("token", "t"), "https://api.github.com", null);

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));

    verify(apiConnectionService, never()).create(any(), anyLong());
  }

  /** WD-520: 생성 — 설명이 정확히 2,000자면 201, 2,001자면 400 + 한국어 사유로 서비스까지 가지 않는다. */
  @Test
  void create_descriptionLimit_atLimitCreated_overLimit400() throws Exception {
    when(apiConnectionService.create(any(CreateApiConnectionRequest.class), anyLong()))
        .thenReturn(sampleConnection());

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        createRequestWithDescription(
                            "가".repeat(DescriptionLimits.MAX_LENGTH + 1)))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value(API_CONNECTION_DESCRIPTION_TOO_LONG));
    verify(apiConnectionService, never()).create(any(), anyLong());

    mockMvc
        .perform(
            post("/api/v1/api-connections")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        createRequestWithDescription("가".repeat(DescriptionLimits.MAX_LENGTH)))))
        .andExpect(status().isCreated());
  }

  /** WD-520: 수정 — 2,001자는 400, 2,000자와 생략(null, 변경 없음)은 200. */
  @Test
  void update_descriptionLimit_atLimitOk_overLimit400_nullOk() throws Exception {
    when(apiConnectionService.update(anyLong(), any(UpdateApiConnectionRequest.class), anyLong()))
        .thenReturn(sampleConnection());

    UpdateApiConnectionRequest over =
        new UpdateApiConnectionRequest(
            null, "가".repeat(DescriptionLimits.MAX_LENGTH + 1), null, null, null, null);
    mockMvc
        .perform(
            put("/api/v1/api-connections/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value(API_CONNECTION_DESCRIPTION_TOO_LONG));
    verify(apiConnectionService, never()).update(anyLong(), any(), anyLong());

    for (String description : new String[] {"가".repeat(DescriptionLimits.MAX_LENGTH), null}) {
      UpdateApiConnectionRequest ok =
          new UpdateApiConnectionRequest(null, description, null, null, null, null);
      mockMvc
          .perform(
              put("/api/v1/api-connections/1")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(ok)))
          .andExpect(status().isOk());
    }
  }

  /** WD-1125: 이름·설명·주소·헬스체크 경로에 NUL(U+0000)이 섞이면 칸 이름이 붙은 400 이고 서비스까지 가지 않는다. */
  @Test
  void create_nulInTextFields_returns400WithFieldErrors() throws Exception {
    String nul = TextRules.NUL_MESSAGE;
    String ok = "https://a.com/";
    Object[][] cases = {
      {"연결\u0000", null, ok, null, "name"},
      {"연결", "설명\u0000", ok, null, "description"},
      {"연결", null, "https://a.com/\u0000", null, "baseUrl"},
      {"연결", null, ok, "/h\u0000", "healthCheckPath"},
    };
    for (Object[] c : cases) {
      CreateApiConnectionRequest request =
          new CreateApiConnectionRequest(
              (String) c[0], (String) c[1], "NONE", null, (String) c[2], (String) c[3]);
      mockMvc
          .perform(
              post("/api/v1/api-connections")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(request)))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors." + c[4]).value(nul));
    }
    verify(apiConnectionService, never()).create(any(), anyLong());
  }

  /** WD-1125: 수정도 같다 — NUL 이 든 칸만 오류, 나머지 칸은 null(변경 없음). */
  @Test
  void update_nulInTextFields_returns400WithFieldErrors() throws Exception {
    String nul = TextRules.NUL_MESSAGE;
    UpdateApiConnectionRequest[] requests = {
      new UpdateApiConnectionRequest("연결\u0000", null, null, null, null, null),
      new UpdateApiConnectionRequest(null, "설명\u0000", null, null, null, null),
      new UpdateApiConnectionRequest(null, null, null, null, "https://a.com/\u0000", null),
      new UpdateApiConnectionRequest(null, null, null, null, null, "/h\u0000"),
    };
    String[] fields = {"name", "description", "baseUrl", "healthCheckPath"};
    for (int i = 0; i < requests.length; i++) {
      mockMvc
          .perform(
              put("/api/v1/api-connections/1")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(requests[i])))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors." + fields[i]).value(nul));
    }
    verify(apiConnectionService, never()).update(anyLong(), any(), anyLong());
  }
}
