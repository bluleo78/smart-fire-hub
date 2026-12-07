package com.smartfirehub.analytics.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.smartfirehub.analytics.dto.*;
import com.smartfirehub.analytics.service.AnalyticsQueryExecutionService;
import com.smartfirehub.analytics.service.AnalyticsQueryRunRegistry;
import com.smartfirehub.analytics.service.QueryResultExportService;
import com.smartfirehub.analytics.service.SavedQueryService;
import com.smartfirehub.global.config.SecurityConfig;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.security.JwtAuthenticationFilter;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.validation.DescriptionLimits;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/** SavedQueryController WebMvc 슬라이스 테스트 — 인증/권한 체계 및 HTTP 응답 코드 검증. */
@SuppressWarnings("null")
@WebMvcTest(SavedQueryController.class)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class})
class SavedQueryControllerTest {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @MockitoBean private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @MockitoBean private SavedQueryService savedQueryService;
  @MockitoBean private AnalyticsQueryExecutionService executionService;
  // 보안 등급(S2): 애드혹 실행은 관문(GuardedSqlExecutor)을 실행자 자격(ClearanceResolver.current())으로 부른다. 판정 자체는
  // GuardedSqlExecutorTest 가 실제 DB 로 검증하고, 여기서는 컨트롤러 배선(관문 호출·readOnly 강제)만 본다.
  @MockitoBean private GuardedSqlExecutor guardedSqlExecutor;
  @MockitoBean private ClearanceResolver clearanceResolver;
  @MockitoBean private JwtTokenProvider jwtTokenProvider;
  @MockitoBean private JwtProperties jwtProperties;
  @MockitoBean private PermissionService permissionService;
  // 쿼리 결과 내보내기(V136): 실행 기록 부착(attachRun)·내보내기 재판정은 서비스가 맡는다(실제 동작은 QueryResultExportTest).
  @MockitoBean private QueryResultExportService queryResultExportService;
  @MockitoBean private AiCallContext aiCallContext;
  // 저장 쿼리 실행 취소(WD-1245): 실행 키 헤더가 있으면 등록부 구간으로 실행을 감싸고, 취소 엔드포인트는 등록부에 취소를 위임한다.
  @MockitoBean private AnalyticsQueryRunRegistry runRegistry;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("test-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("analytics:read", "analytics:write"));
  }

  /** 저장 쿼리 단건 응답 샘플 생성 헬퍼. */
  private SavedQueryResponse sampleQuery() {
    return new SavedQueryResponse(
        1L,
        "테스트 쿼리",
        "설명",
        "SELECT 1",
        null,
        null,
        "reports",
        false,
        "홍길동",
        1L,
        LocalDateTime.now(),
        LocalDateTime.now(),
        0L);
  }

  /** 저장 쿼리 목록 항목 샘플 생성 헬퍼. */
  private SavedQueryListResponse sampleListItem() {
    return new SavedQueryListResponse(
        1L,
        "테스트 쿼리",
        "설명",
        "reports",
        null,
        null,
        false,
        "홍길동",
        1L,
        LocalDateTime.now(),
        LocalDateTime.now(),
        0L);
  }

  /** 쿼리 실행 응답 샘플 생성 헬퍼. */
  private AnalyticsQueryResponse sampleQueryResult() {
    return new AnalyticsQueryResponse(
        "SELECT", List.of("col1"), List.of(Map.of("col1", "value")), 0, 10L, 1, false, null);
  }

  // ── GET /api/v1/analytics/queries ──────────────────────────────────────────

  @Test
  void listQueries_withPermission_returnsPage() throws Exception {
    PageResponse<SavedQueryListResponse> page =
        new PageResponse<>(List.of(sampleListItem()), 0, 20, 1L, 1);
    when(savedQueryService.list(any(), any(), any(), any(), anyLong(), anyInt(), anyInt()))
        .thenReturn(page);

    mockMvc
        .perform(get("/api/v1/analytics/queries").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].id").value(1))
        .andExpect(jsonPath("$.totalElements").value(1));
  }

  /** WD-328: 「내 쿼리」 탭의 mineOnly=true 가 서비스까지 전달되고, sharedOnly 는 비어 있다. */
  @Test
  void listQueries_mineOnlyParam_passedToService() throws Exception {
    when(savedQueryService.list(any(), any(), any(), any(), anyLong(), anyInt(), anyInt()))
        .thenReturn(new PageResponse<>(List.of(), 0, 20, 0L, 0));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries")
                .param("mineOnly", "true")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk());

    verify(savedQueryService).list(isNull(), isNull(), isNull(), eq(true), eq(1L), eq(0), eq(20));
  }

  @Test
  void listQueries_withoutAuth_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/analytics/queries")).andExpect(status().isUnauthorized());
  }

  // ── POST /api/v1/analytics/queries ─────────────────────────────────────────

  @Test
  void createQuery_withPermission_returnsCreated() throws Exception {
    CreateSavedQueryRequest request =
        new CreateSavedQueryRequest("테스트 쿼리", "설명", "SELECT 1", null, "reports", false);
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());

    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(1))
        .andExpect(jsonPath("$.name").value("테스트 쿼리"));
  }

  /** WD-824: 같은 소유자의 중복 이름은 409 + code=DUPLICATE_NAME + 종류별 문구로 응답한다. */
  @Test
  void createQuery_duplicateName_returnsConflictWithCode() throws Exception {
    CreateSavedQueryRequest request =
        new CreateSavedQueryRequest("테스트 쿼리", "설명", "SELECT 1", null, "reports", false);
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenThrow(
            new com.smartfirehub.global.exception.DuplicateResourceNameException(
                com.smartfirehub.global.naming.ResourceKind.SAVED_QUERY));

    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("DUPLICATE_NAME"))
        .andExpect(jsonPath("$.message").value("이미 있는 쿼리 이름입니다. 다른 이름을 입력하세요."));
  }

  @Test
  void createQuery_withoutAuth_returnsUnauthorized() throws Exception {
    CreateSavedQueryRequest request =
        new CreateSavedQueryRequest("쿼리", null, "SELECT 1", null, null, false);

    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isUnauthorized());
  }

  // ── GET /api/v1/analytics/queries/schema ───────────────────────────────────

  @Test
  void getSchema_withPermission_returnsSchema() throws Exception {
    SchemaInfoResponse schema =
        new SchemaInfoResponse(
            List.of(new SchemaInfoResponse.TableInfo("my_table", "My Dataset", 1L, List.of())),
            "POSTGRESQL",
            "data_t1");
    // 스펙 D3: 컨트롤러는 가드의 가시성 값을 그대로 서비스에 넘긴다(PG 렌더 문자열이 아니다).
    Clearance viewer = Clearance.none(1L, 1L);
    DatasetVisibility visibility = new DatasetVisibility(viewer, null);
    when(clearanceResolver.current()).thenReturn(viewer);
    when(datasetAccessGuard.visibility(viewer)).thenReturn(visibility);
    // PR-1 Task 2: 컨트롤러가 datasetIds 파라미터를 받는 오버로드로 변경됨 → null 분기 stub.
    when(executionService.getSchemaInfo((List<Long>) isNull(), eq(visibility))).thenReturn(schema);

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/schema").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.tables[0].tableName").value("my_table"))
        .andExpect(jsonPath("$.dialect").value("POSTGRESQL"))
        .andExpect(jsonPath("$.schema").value("data_t1"));

    // 추가 — datasetIds 미지정 시 서비스의 List<Long> 오버로드에 null 위임 검증
    verify(executionService).getSchemaInfo((java.util.List<Long>) isNull(), eq(visibility));
  }

  // === GET /api/v1/analytics/queries/schema — datasetIds 필터 (PR-1 Task 2) ===

  /** 단일 datasetId — Spring 의 List<Long> 단일 값 바인딩 검증. */
  @Test
  void getSchema_singleDatasetId_passesListWithOneElement() throws Exception {
    when(executionService.getSchemaInfo(eq(List.of(11L)), any()))
        .thenReturn(new SchemaInfoResponse(List.of(), "POSTGRESQL", "data_t1"));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/schema?datasetIds=11")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk());

    verify(executionService).getSchemaInfo(eq(List.of(11L)), any());
  }

  /** 콤마 구분 다중 datasetIds — 순서 보존 검증. */
  @Test
  void getSchema_multipleDatasetIds_passesListInOrder() throws Exception {
    when(executionService.getSchemaInfo(eq(List.of(11L, 7L)), any()))
        .thenReturn(new SchemaInfoResponse(List.of(), "POSTGRESQL", "data_t1"));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/schema?datasetIds=11,7")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk());

    verify(executionService).getSchemaInfo(eq(List.of(11L, 7L)), any());
  }

  /**
   * GET /schema?datasetIds= (빈 문자열) — Spring 의 List<Long> 빈 값 바인딩 동작 fix.
   *
   * <p>PR-1 의 빈 배열 defensive 분기가 HTTP 경로에서 실제 트리거되는지 캡처 어서션으로 확인한다. Spring 6.x 의 {@code
   * ?datasetIds=} 처리 동작(빈 문자열 → null 또는 empty list)을 둘 다 허용해 버전 변동을 흡수한다. 즉, 빈 값은 결국 BC 분기(전체 반환)로
   * 들어가 Zod 가 차단하지 않은 HTTP 우회 경로를 검증한다.
   */
  @Test
  void getSchema_emptyDatasetIdsParam_behaviorDocumented() throws Exception {
    when(executionService.getSchemaInfo((List<Long>) any(), any()))
        .thenReturn(new SchemaInfoResponse(List.of(), "POSTGRESQL", "data_t1"));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/schema?datasetIds=")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk());

    // 실제 바인딩 결과 캡처 — Spring 버전·PG 버전 차이를 흡수하기 위해 null 또는 empty list 둘 다 허용.
    @SuppressWarnings("unchecked")
    org.mockito.ArgumentCaptor<List<Long>> captor = org.mockito.ArgumentCaptor.forClass(List.class);
    verify(executionService).getSchemaInfo(captor.capture(), any());
    List<Long> captured = captor.getValue();
    assertThat(captured == null || captured.isEmpty())
        .as("Spring @RequestParam List<Long> 빈 문자열 바인딩: null 또는 empty list")
        .isTrue();
  }

  // ── GET /api/v1/analytics/queries/folders ──────────────────────────────────

  @Test
  void getFolders_withPermission_returnsList() throws Exception {
    when(savedQueryService.getFolders(isNull(), isNull(), eq(1L)))
        .thenReturn(List.of("reports", "adhoc"));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/folders").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0]").value("reports"))
        .andExpect(jsonPath("$[1]").value("adhoc"));
  }

  /** WD-328: 폴더 목록도 탭 범위를 받는다 — 「내 쿼리」 탭의 mineOnly=true 가 서비스까지 전달된다. */
  @Test
  void getFolders_mineOnlyParam_passedToService() throws Exception {
    when(savedQueryService.getFolders(any(), any(), anyLong())).thenReturn(List.of("reports"));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/folders")
                .param("mineOnly", "true")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0]").value("reports"));

    verify(savedQueryService).getFolders(isNull(), eq(true), eq(1L));
  }

  // ── POST /api/v1/analytics/queries/execute ─────────────────────────────────

  @Test
  void executeAdHoc_withPermission_returnsResult() throws Exception {
    AnalyticsQueryRequest request = new AnalyticsQueryRequest("SELECT 1", 100, true);
    Clearance viewer = Clearance.none(1L, 1L);
    when(clearanceResolver.current()).thenReturn(viewer);
    // readOnly 는 웹 애드혹에서 항상 true 로 강제된다(#66) — 관문에 true 로 넘어가야만 스텁이 맞는다.
    AnalyticsQueryResponse executed = sampleQueryResult();
    when(guardedSqlExecutor.executeAnalytics(eq(viewer), eq("SELECT 1"), eq(100), eq(true)))
        .thenReturn(executed);
    UUID runId = UUID.fromString("11111111-2222-3333-4444-555555555555");
    // 실행 기록 규칙(SELECT·사용자·AI 제외)은 QueryResultExportService.attachRun 이 소유한다 — 여기서는 원문·행 상한을 넘기는 배선만
    // 본다.
    when(queryResultExportService.attachRun(viewer, "SELECT 1", 100, executed))
        .thenReturn(executed.withExportInfo(true, runId.toString()));

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/execute")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.queryType").value("SELECT"))
        .andExpect(jsonPath("$.columns[0]").value("col1"))
        // 성공한 SELECT 는 실행 기록 id 를 싣는다 — 쿼리 결과 내보내기의 근거(스펙 §4.4).
        .andExpect(jsonPath("$.runId").value(runId.toString()));
  }

  // ── GET /api/v1/analytics/queries/{id} ─────────────────────────────────────

  @Test
  void getQuery_withPermission_returnsQuery() throws Exception {
    when(savedQueryService.getById(1L, 1L)).thenReturn(sampleQuery());

    mockMvc
        .perform(get("/api/v1/analytics/queries/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(1))
        .andExpect(jsonPath("$.sqlText").value("SELECT 1"));
  }

  // ── PUT /api/v1/analytics/queries/{id} ─────────────────────────────────────

  @Test
  void updateQuery_withPermission_returnsUpdated() throws Exception {
    UpdateSavedQueryRequest request =
        new UpdateSavedQueryRequest("수정된 쿼리", null, "SELECT 2", null, null, null);
    when(savedQueryService.update(anyLong(), any(UpdateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());

    mockMvc
        .perform(
            put("/api/v1/analytics/queries/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(1));
  }

  /** 공백만 있는 SQL·이름으로 덮어쓰면 400 이고 서비스까지 가지 않는다 — 생략(null)은 변경 없음이라 허용된다. */
  @Test
  void updateQuery_blankSqlOrName_returnsBadRequest() throws Exception {
    for (UpdateSavedQueryRequest request :
        List.of(
            new UpdateSavedQueryRequest(null, null, "   ", null, null, null),
            new UpdateSavedQueryRequest(" \n", null, null, null, null, null),
            new UpdateSavedQueryRequest("\u3000", null, null, null, null, null))) {
      mockMvc
          .perform(
              put("/api/v1/analytics/queries/1")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(request)))
          .andExpect(status().isBadRequest());
    }
    verify(savedQueryService, never()).update(anyLong(), any(), anyLong());
  }

  // ── DELETE /api/v1/analytics/queries/{id} ──────────────────────────────────

  @Test
  void deleteQuery_withPermission_returnsNoContent() throws Exception {
    mockMvc
        .perform(delete("/api/v1/analytics/queries/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());

    verify(savedQueryService).delete(1L, 1L);
  }

  // ── POST /api/v1/analytics/queries/{id}/execute ────────────────────────────

  @Test
  void executeSavedQuery_withPermission_returnsResult() throws Exception {
    when(savedQueryService.executeById(anyLong(), anyInt(), anyBoolean(), anyLong()))
        .thenReturn(sampleQueryResult());

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/1/execute")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.totalRows").value(1));
  }

  /**
   * #178 보안 회귀 방지: analytics:read 권한만으로 호출되는 저장 쿼리 실행 엔드포인트는 클라이언트가 readOnly=false 를 보내도 무시하고 항상
   * readOnly=true 로 강제해야 한다.
   */
  @Test
  void executeSavedQuery_clientReadOnlyFalse_isForcedToTrue() throws Exception {
    when(savedQueryService.executeById(anyLong(), anyInt(), anyBoolean(), anyLong()))
        .thenReturn(sampleQueryResult());
    AnalyticsQueryRequest request = new AnalyticsQueryRequest(null, 100, false);

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/1/execute")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk());

    verify(savedQueryService).executeById(1L, 100, true, 1L);
  }

  // ── 저장 쿼리 실행 취소(WD-1245) ─────────────────────────────────────────

  @Test
  void executeSavedQuery_withRunKeyHeader_opensRegistryScope() throws Exception {
    UUID key = UUID.randomUUID();
    var scope = mock(AnalyticsQueryRunRegistry.Scope.class);
    when(runRegistry.open(1L, key)).thenReturn(scope);
    when(savedQueryService.executeById(anyLong(), anyInt(), anyBoolean(), anyLong()))
        .thenReturn(sampleQueryResult());

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/1/execute")
                .header("Authorization", "Bearer test-token")
                .header("X-Query-Run-Key", key.toString()))
        .andExpect(status().isOk());

    verify(runRegistry).open(1L, key);
    verify(scope).close();
  }

  @Test
  void executeSavedQuery_withoutRunKeyHeader_doesNotOpenScope() throws Exception {
    when(savedQueryService.executeById(anyLong(), anyInt(), anyBoolean(), anyLong()))
        .thenReturn(sampleQueryResult());

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/1/execute")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk());

    verify(runRegistry, never()).open(anyLong(), any());
  }

  @Test
  void executeSavedQuery_invalidRunKeyHeader_isIgnored() throws Exception {
    when(savedQueryService.executeById(anyLong(), anyInt(), anyBoolean(), anyLong()))
        .thenReturn(sampleQueryResult());

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/1/execute")
                .header("Authorization", "Bearer test-token")
                .header("X-Query-Run-Key", "not-a-uuid"))
        .andExpect(status().isOk());

    verify(runRegistry, never()).open(anyLong(), any());
  }

  @Test
  void cancelRun_returns204_andCallsRegistry() throws Exception {
    UUID key = UUID.randomUUID();

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/runs/" + key + "/cancel")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());

    verify(runRegistry).cancel(1L, key);
  }

  // ── POST /api/v1/analytics/queries/{id}/clone ──────────────────────────────

  @Test
  void cloneQuery_withPermission_returnsCreated() throws Exception {
    when(savedQueryService.clone(anyLong(), anyLong())).thenReturn(sampleQuery());

    mockMvc
        .perform(
            post("/api/v1/analytics/queries/1/clone").header("Authorization", "Bearer test-token"))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(1));
  }

  // ── GET /api/v1/analytics/queries/{id}/delete-impact (WD-86) ───────────────

  @Test
  void getDeleteImpact_withWritePermission_returnsImpact() throws Exception {
    when(savedQueryService.getDeleteImpact(7L, 1L))
        .thenReturn(
            new DeleteImpactResponse(
                List.of(new DeleteImpactResponse.ItemRef(10L, "지역별 매출")),
                1,
                3,
                List.of(new DeleteImpactResponse.ItemRef(20L, "영업 현황")),
                1));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/7/delete-impact")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.charts[0].name").value("지역별 매출"))
        .andExpect(jsonPath("$.hiddenChartCount").value(1))
        .andExpect(jsonPath("$.widgetCount").value(3))
        .andExpect(jsonPath("$.dashboards[0].name").value("영업 현황"))
        .andExpect(jsonPath("$.hiddenDashboardCount").value(1));
  }

  /** 삭제의 사전 조회라 삭제와 같은 analytics:write 를 요구한다 — 읽기 권한만으로는 남의 자산 개수를 엿볼 수 없다. */
  @Test
  void getDeleteImpact_readOnlyUser_returnsForbidden() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("analytics:read"));

    mockMvc
        .perform(
            get("/api/v1/analytics/queries/7/delete-impact")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isForbidden());
    verify(savedQueryService, never()).getDeleteImpact(anyLong(), anyLong());
  }

  // ── WD-425: SQL 길이 상한 ──────────────────────────────────────────────────

  /** 길이가 정확히 {@code length} 자인 SQL — "SELECT 1" 뒤를 공백으로 채운다. */
  private static String sqlOfLength(int length) {
    String head = "SELECT 1";
    return head + " ".repeat(length - head.length());
  }

  /** WD-425: SQL 이 정확히 100,000자면 생성된다. */
  @Test
  void createQuery_sqlAtLimit_returnsCreated() throws Exception {
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());
    CreateSavedQueryRequest request =
        new CreateSavedQueryRequest(
            "쿼리", null, sqlOfLength(CreateSavedQueryRequest.SQL_MAX_LENGTH), null, null, false);

    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isCreated());
  }

  /** WD-425: SQL 이 100,000자를 넘으면 400 + 한국어 사유, 서비스는 호출되지 않는다. */
  @Test
  void createQuery_sqlOverLimit_returns400() throws Exception {
    CreateSavedQueryRequest request =
        new CreateSavedQueryRequest(
            "쿼리", null, sqlOfLength(CreateSavedQueryRequest.SQL_MAX_LENGTH + 1), null, null, false);

    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.sqlText").value("SQL은 최대 100,000자까지 입력할 수 있습니다."));
    verify(savedQueryService, never()).create(any(), anyLong());
  }

  /** WD-425: 수정도 같은 상한 — 넘으면 400, 정확히 100,000자면 200. */
  @Test
  void updateQuery_sqlOverLimit_returns400_atLimit_returnsOk() throws Exception {
    when(savedQueryService.update(anyLong(), any(UpdateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());

    UpdateSavedQueryRequest over =
        new UpdateSavedQueryRequest(
            null, null, sqlOfLength(CreateSavedQueryRequest.SQL_MAX_LENGTH + 1), null, null, null);
    mockMvc
        .perform(
            put("/api/v1/analytics/queries/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.sqlText").value("SQL은 최대 100,000자까지 입력할 수 있습니다."));
    verify(savedQueryService, never()).update(anyLong(), any(), anyLong());

    UpdateSavedQueryRequest atLimit =
        new UpdateSavedQueryRequest(
            null, null, sqlOfLength(CreateSavedQueryRequest.SQL_MAX_LENGTH), null, null, null);
    mockMvc
        .perform(
            put("/api/v1/analytics/queries/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(atLimit)))
        .andExpect(status().isOk());
  }

  // ── WD-520: 쿼리 설명 길이 상한 ────────────────────────────────────────────

  /** WD-520: 설명이 정확히 2,000자면 생성되고, 2,001자면 400 + 한국어 사유로 서비스까지 가지 않는다. */
  @Test
  void createQuery_descriptionLimit_atLimitCreated_overLimit400() throws Exception {
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());

    CreateSavedQueryRequest over =
        new CreateSavedQueryRequest(
            "쿼리", "가".repeat(DescriptionLimits.MAX_LENGTH + 1), "SELECT 1", null, null, false);
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value("쿼리 설명은 최대 2,000자까지 입력할 수 있습니다."));
    verify(savedQueryService, never()).create(any(), anyLong());

    CreateSavedQueryRequest atLimit =
        new CreateSavedQueryRequest(
            "쿼리", "가".repeat(DescriptionLimits.MAX_LENGTH), "SELECT 1", null, null, false);
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(atLimit)))
        .andExpect(status().isCreated());
  }

  /** WD-520: 수정도 같은 상한 — 2,001자는 400, 2,000자와 생략(null, 변경 없음)은 200. */
  @Test
  void updateQuery_descriptionLimit_atLimitOk_overLimit400_nullOk() throws Exception {
    when(savedQueryService.update(anyLong(), any(UpdateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());

    UpdateSavedQueryRequest over =
        new UpdateSavedQueryRequest(
            null, "가".repeat(DescriptionLimits.MAX_LENGTH + 1), null, null, null, null);
    mockMvc
        .perform(
            put("/api/v1/analytics/queries/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value("쿼리 설명은 최대 2,000자까지 입력할 수 있습니다."));
    verify(savedQueryService, never()).update(anyLong(), any(), anyLong());

    for (String description : new String[] {"가".repeat(DescriptionLimits.MAX_LENGTH), null}) {
      UpdateSavedQueryRequest ok =
          new UpdateSavedQueryRequest(null, description, null, null, null, null);
      mockMvc
          .perform(
              put("/api/v1/analytics/queries/1")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(ok)))
          .andExpect(status().isOk());
    }
  }

  /**
   * WD-1081: 만들기도 빈 값·전각 공백·NBSP 만인 이름과 SQL 을 400 으로 거른다(서비스 미호출). 앞뒤 전각 공백이 낀 정상 이름은 201. 빈
   * 값·ASCII 공백·U+3000 은 {@code @NotBlank} 문구, NBSP 류는 {@code @Pattern} 문구로 400 문구가 갈린다.
   */
  @Test
  void createQuery_blankNameOrSql_returns400_paddedOk() throws Exception {
    for (String blank : new String[] {"\u00A0", "\u2007", "\u202F", "\u00A0\u3000"}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest(
                              blank, "설명", "SELECT 1", null, "reports", false))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));
    }
    for (String blank : new String[] {"\u00A0", "\u2007", "\u202F", "\u00A0\u3000"}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest("쿼리", "설명", blank, null, "reports", false))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.sqlText").value("SQL을 비울 수 없습니다."));
    }
    // WD-1081 반-목표: 빈 값·ASCII 공백·U+3000 은 @NotBlank(String.isBlank)가 잡아 기존 문구를 그대로 유지한다
    for (String blank : new String[] {"   ", "", "\u3000\u3000", " \u3000 "}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest(
                              blank, "설명", "SELECT 1", null, "reports", false))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));
    }
    // SQL 도 빈 값·ASCII 공백·U+3000 이 같은 TextRules 문구로 나온다(WD-1114)
    for (String blank : new String[] {"", "   ", "\u3000", " \u3000 "}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest("쿼리", "설명", blank, null, "reports", false))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.sqlText").value("SQL을 비울 수 없습니다."));
    }
    verify(savedQueryService, never()).create(any(), anyLong());

    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateSavedQueryRequest(
                            "\u3000쿼리\u3000", "설명", "SELECT 1", null, "reports", false))))
        .andExpect(status().isCreated());
  }

  /** WD-1086: 폭 없는 문자(Cf)만인 SQL 도 400 — @NotBlank(String.isBlank)가 Cf 는 글자로 본다. */
  @Test
  void createQuery_formatOnlySql_returns400() throws Exception {
    for (String blank : new String[] {"\u200B", "\uFEFF", "\u200B\u200B"}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest("쿼리", "설명", blank, null, "reports", false))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.sqlText").value("SQL을 비울 수 없습니다."));
    }
    verify(savedQueryService, never()).create(any(), anyLong());
  }

  /** WD-1105: 채움 문자·제어 문자만인 분석 실행 SQL 도 400 — 가드 실행기는 부르지 않는다. */
  @Test
  void executeAnalytics_invisibleOnlySql_returns400() throws Exception {
    for (String blank : new String[] {"\u3164", "\u0000"}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries/execute")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(new AnalyticsQueryRequest(blank, 100, true))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.sql").value("SQL을 비울 수 없습니다."));
    }
    verify(guardedSqlExecutor, never()).executeAnalytics(any(), any(), anyInt(), anyBoolean());
  }

  /**
   * WD-1086: 분석 실행·내보내기 확인 SQL 과 저장 쿼리 folder 는 @NotBlank 만 있어 공백만 값이 서비스(DB)까지 갔다. 공백만·NBSP·Cf 만이면
   * 400 필드 오류로 막히고 서비스는 부르지 않는다. folder 는 선택 필드라 null 은 그대로 201.
   */
  @Test
  void executeOrExportCheck_blankSql_orBlankFolder_returns400_nullFolderOk() throws Exception {
    for (String blank : new String[] {"   ", "\u00A0", "\u200B"}) {
      // WD-1114: @NotBlank 도 TextRules 문구라 공백·NBSP·Cf 어느 쪽이든 같은 문구다
      String sqlMessage = "SQL을 비울 수 없습니다.";
      mockMvc
          .perform(
              post("/api/v1/analytics/queries/execute")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(new AnalyticsQueryRequest(blank, 100, true))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.sql").value(sqlMessage));

      mockMvc
          .perform(
              post("/api/v1/analytics/queries/export-check")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(new ExportCheckRequest(blank))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.sql").value(sqlMessage));

      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest("쿼리", "설명", "SELECT 1", null, blank, false))))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.folder").value("폴더 이름을 비울 수 없습니다."));
    }
    verify(guardedSqlExecutor, never()).executeAnalytics(any(), any(), anyInt(), anyBoolean());
    verify(guardedSqlExecutor, never()).judgeAnalytics(any(), any());
    verify(savedQueryService, never()).create(any(), anyLong());

    // folder null 은 선택 필드 — 그대로 만든다(선택값을 못 보내면 기존 호출부가 깨진다)
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateSavedQueryRequest("쿼리", "설명", "SELECT 1", null, null, false))))
        .andExpect(status().isCreated());

    // 수정(WD-1081 처럼) — folder 만 공백이면 400, 생략(null)은 통과
    mockMvc
        .perform(
            put("/api/v1/analytics/queries/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdateSavedQueryRequest(null, null, null, null, "\u00A0", null))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.folder").value("폴더 이름을 비울 수 없습니다."));
  }

  /**
   * WD-1086(1 라운드): update 의 "" 는 「폴더 없음」 신호라 그대로 서비스까지 가야 한다 — null 은 "변경 없음"이라 "" 가 폴더를 비우는 유일한
   * 길이다(WD-197, web 의 폴더 없음 select 도 '' 를 보낸다). "" 와 실텍스트 folder 는 통과, 공백만·NBSP·Cf 만은 위 시험이 400 으로
   * 막는다.
   */
  @Test
  void folderEmptyString_clearFolderPath_accepted() throws Exception {
    // 생성: "" 와 앞뒤 공백이 낀 실텍스트 folder 는 그대로 201 — "" 는 저장 단계에서 null 로 비워진다
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());
    for (String folder : new String[] {"", " reports"}) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateSavedQueryRequest(
                              "쿼리", "설명", "SELECT 1", null, folder, false))))
          .andExpect(status().isCreated());
    }

    // 수정: "" 가 검증을 통과해 서비스에 실제로 도착해야 폴더를 비울 수 있다
    when(savedQueryService.update(anyLong(), any(UpdateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());
    mockMvc
        .perform(
            put("/api/v1/analytics/queries/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdateSavedQueryRequest(null, null, null, null, "", null))))
        .andExpect(status().isOk());
    org.mockito.ArgumentCaptor<UpdateSavedQueryRequest> captor =
        org.mockito.ArgumentCaptor.forClass(UpdateSavedQueryRequest.class);
    verify(savedQueryService).update(eq(1L), captor.capture(), eq(1L));
    assertThat(captor.getValue().folder()).isEmpty();
  }

  /**
   * WD-1125: 이름·폴더·SQL 에 NUL(U+0000)이 섞이면 400 필드 오류이고 서비스는 부르지 않는다. 칸이 둘 이상이면 각 칸 키가 모두 errors 에
   * 있다. 수정은 NUL 칸만 보내도(나머지 null) 그 칸이 걸린다.
   */
  @Test
  void savedQuery_nulInFields_returns400FieldErrors() throws Exception {
    String nul = TextRules.NUL_MESSAGE;
    // 이름·폴더 동시
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"name\":\"a\\u0000\",\"sqlText\":\"select 1\",\"folder\":\"f\\u0000\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value(nul))
        .andExpect(jsonPath("$.errors.folder").value(nul));
    // 칸마다 하나만 걸리는 경우
    String[][] createCases = {
      {"description", "{\"name\":\"쿼리\",\"description\":\"설\\u0000명\",\"sqlText\":\"select 1\"}"},
      {"sqlText", "{\"name\":\"쿼리\",\"sqlText\":\"select 1\\u0000\"}"},
    };
    for (String[] c : createCases) {
      mockMvc
          .perform(
              post("/api/v1/analytics/queries")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(c[1]))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors." + c[0]).value(nul));
    }
    verify(savedQueryService, never()).create(any(), anyLong());

    // 수정: 칸마다 하나만 보내도 그 칸 키로 걸린다
    String[][] updateCases = {
      {"name", "{\"name\":\"a\\u0000\"}"},
      {"description", "{\"description\":\"a\\u0000\"}"},
      {"sqlText", "{\"sqlText\":\"select 1\\u0000\"}"},
      {"folder", "{\"folder\":\"f\\u0000\"}"},
    };
    for (String[] c : updateCases) {
      mockMvc
          .perform(
              put("/api/v1/analytics/queries/1")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(c[1]))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors." + c[0]).value(nul));
    }
    verify(savedQueryService, never()).update(anyLong(), any(), anyLong());
  }

  /**
   * WD-1125: NUL 만인 이름은 HAS_TEXT 와 NO_NUL 을 둘 다 어긴다. ValidationErrorCollector 가 문구 순서로 하나를 고르므로, 어느
   * 문구가 이기는지 여기서 고정한다(NUL_MESSAGE).
   */
  @Test
  void savedQuery_nulOnlyName_returnsNulMessage() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"\\u0000\",\"sqlText\":\"select 1\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value(TextRules.NUL_MESSAGE));
    verify(savedQueryService, never()).create(any(), anyLong());
  }

  /** WD-1125 반-목표: 탭·CRLF 가 든 정상 SQL 은 NO_NUL 에 걸리지 않고 기존처럼 201 이다. */
  @Test
  void savedQuery_tabAndCrlfSql_stillCreated() throws Exception {
    when(savedQueryService.create(any(CreateSavedQueryRequest.class), anyLong()))
        .thenReturn(sampleQuery());
    mockMvc
        .perform(
            post("/api/v1/analytics/queries")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateSavedQueryRequest(
                            "쿼리", "설명", "select\t1\r\nfrom t", null, null, false))))
        .andExpect(status().isCreated());
  }
}
