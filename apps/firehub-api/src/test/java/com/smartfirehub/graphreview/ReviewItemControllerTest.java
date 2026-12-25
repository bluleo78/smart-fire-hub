package com.smartfirehub.graphreview;

import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.graphreview.dto.CurrentProperty;
import com.smartfirehub.graphreview.dto.ReviewItemResponse;
import com.smartfirehub.graphreview.exception.ReviewPropertyChangedException;
import com.smartfirehub.graphreview.service.ReviewItemService;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

class ReviewItemControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @Autowired private ReviewItemService service;
  @Autowired private PermissionService permissionService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("dataset:read", "dataset:write"));
  }

  private static ReviewItemResponse resp(String status) {
    return resp(status, null);
  }

  private static ReviewItemResponse resp(String status, String mergedIntoName) {
    return new ReviewItemResponse(
        1L,
        "property_normalization",
        status,
        12L,
        null,
        "normalization_failure",
        null,
        "reason",
        tools.jackson.databind.node.NullNode.getInstance(),
        1L,
        null,
        null,
        mergedIntoName,
        null,
        null);
  }

  @Test
  void lookup_returnsStatus() throws Exception {
    when(service.lookupSynonym("Cause", "a", "b")).thenReturn("none");
    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items/synonym/lookup")
                .param("entityType", "Cause")
                .param("nameA", "a")
                .param("nameB", "b")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("none"));
  }

  @Test
  void approve_property_passesCorrectedValue() throws Exception {
    when(service.approve(eq(1L), eq("30000000"), isNull(), eq(1L))).thenReturn(resp("approved"));
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 1L)
                .contentType("application/json")
                .content("{\"correctedValue\":\"30000000\"}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("approved"));
    verify(service).approve(1L, "30000000", null, 1L);
  }

  /** 본 속성 정의(shownProperty)가 서비스까지 그대로 전달된다(WD-1927). */
  @Test
  void approve_property_passesShownProperty() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 1L)
                .contentType("application/json")
                .content(
                    "{\"correctedValue\":\"3000\",\"shownProperty\":"
                        + "{\"name\":\"손해액\",\"dataType\":\"number\",\"unit\":\"원\"}}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());
    verify(service).approve(1L, "3000", new CurrentProperty("손해액", "number", "원"), 1L);
  }

  /** 승인 응답에 합쳐진 기존 노드 이름이 실리고(WD-1668), 합쳐지지 않았으면 키 자체가 없다. */
  @Test
  void approve_serializesMergedIntoNameOnlyWhenPresent() throws Exception {
    when(service.approve(
            eq(1L), org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any(), eq(1L)))
        .thenReturn(resp("approved", "동시적재A"));
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 1L)
                .contentType("application/json")
                .content("{}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.mergedIntoName").value("동시적재A"));

    when(service.approve(
            eq(2L), org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any(), eq(1L)))
        .thenReturn(resp("approved", null));
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 2L)
                .contentType("application/json")
                .content("{}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.mergedIntoName").doesNotExist());
  }

  @Test
  void approve_mutationFails_returns502() throws Exception {
    doThrow(new ExternalServiceException("fail"))
        .when(service)
        .approve(
            anyLong(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            anyLong());
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 1L)
                .contentType("application/json")
                .content("{}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadGateway());
  }

  /**
   * 대상 노드 부재로 그래프에 아무 것도 반영되지 않은 승인은 409 + 구체적 사유로 나가야 한다 (#310). 사유가 응답 body의 message로 살아 나오지 않으면
   * 검수 UI가 일반 폴백 문구만 띄워 원인을 알 수 없다.
   */
  @Test
  void approve_graphTargetMissing_returns409WithReason() throws Exception {
    String reason = "주어/목적어 엔티티가 그래프에 없어 관계를 적재할 수 없습니다.";
    doThrow(new IllegalStateException(reason))
        .when(service)
        .approve(
            anyLong(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            anyLong());
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 1L)
                .contentType("application/json")
                .content("{}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value(reason))
        .andExpect(jsonPath("$.code").doesNotExist());
  }

  // 정의 변경 409 는 AI 승인 도구가 가려낼 코드를 함께 싣는다(WD-1935).
  @Test
  void approve_propertyChanged_returns409WithCode() throws Exception {
    String message = "확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「손해액」(숫자, 단위 원)입니다. 정정값을 다시 확인해 주세요.";
    doThrow(new ReviewPropertyChangedException(message))
        .when(service)
        .approve(
            anyLong(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            anyLong());
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/approve", 1L)
                .contentType("application/json")
                .content("{}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value(message))
        .andExpect(jsonPath("$.code").value("REVIEW_PROPERTY_CHANGED"));
  }

  @Test
  void reject_returnsRejected() throws Exception {
    when(service.reject(1L, 1L)).thenReturn(resp("rejected"));
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/{id}/reject", 1L)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("rejected"));
  }

  @Test
  void list_withoutReadPermission_forbidden() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of());
    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items")
                .param("status", "pending")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  // ── status 필터(#318) — 예전에는 파라미터를 받고도 버려 항상 pending을 돌려줬다.
  @Test
  void list_passesStatusFilterToService() throws Exception {
    when(service.list("approved", "synonym_merge", null, null, false, null, null))
        .thenReturn(List.of(resp("approved")));

    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items")
                .param("status", "approved")
                .param("itemType", "synonym_merge")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].status").value("approved"));

    verify(service).list("approved", "synonym_merge", null, null, false, null, null);
  }

  @Test
  void list_withoutStatus_defaultsToPendingAtServiceLayer() throws Exception {
    when(service.list(null, null, null, null, false, null, null))
        .thenReturn(List.of(resp("pending")));

    mockMvc
        .perform(get("/api/v1/graphrag/review-items").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].status").value("pending"));

    verify(service).list(null, null, null, null, false, null, null);
  }

  @Test
  void list_invalidStatus_badRequest() throws Exception {
    when(service.list(eq("bogus"), eq(null), eq(null), eq(null), eq(false), eq(null), eq(null)))
        .thenThrow(
            new IllegalArgumentException(
                "지원하지 않는 status 값입니다: bogus (허용: pending, approved, rejected)"));

    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items")
                .param("status", "bogus")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadRequest())
        .andExpect(
            jsonPath("$.message").value(org.hamcrest.Matchers.containsString("지원하지 않는 status")));
  }

  // ── WD-1695 — checkTargets=true 가 서비스로 전달된다.
  @Test
  void list_passesCheckTargetsToService() throws Exception {
    when(service.list(null, null, null, null, true, null, null))
        .thenReturn(List.of(resp("pending")));

    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items")
                .param("checkTargets", "true")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(service).list(null, null, null, null, true, null, null);
  }

  // ── page/size(opt-in, #422) — 웹 인박스 무한스크롤이 넘기는 파라미터가 서비스로 그대로 전달되는지.
  @Test
  void list_passesPageAndSizeToService() throws Exception {
    when(service.list(null, null, 1, 20, false, null, null)).thenReturn(List.of(resp("pending")));

    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items")
                .param("page", "1")
                .param("size", "20")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].status").value("pending"));

    verify(service).list(null, null, 1, 20, false, null, null);
  }

  // ── WD-1721: 키셋 커서가 마이크로초까지 잘리지 않고 서비스로 전달된다.
  @Test
  void list_passesCursorToService() throws Exception {
    var createdAt = java.time.LocalDateTime.of(2026, 1, 1, 10, 0, 0, 123_456_000);
    when(service.list(null, null, null, 50, false, createdAt, 7L))
        .thenReturn(List.of(resp("pending")));

    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items")
                .param("size", "50")
                .param("afterCreatedAt", "2026-01-01T10:00:00.123456")
                .param("afterId", "7")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].status").value("pending"));

    verify(service).list(null, null, null, 50, false, createdAt, 7L);
  }

  // ── WD-1643: 속성 검수 등록 body 의 entityName(선택)을 서비스로 전달한다.
  @Test
  void recordProperty_passesEntityNameToService() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/property/pending")
                .contentType("application/json")
                .content(
                    "{\"datasetId\":12,\"chunkId\":5,\"entityKey\":\"3:화재\",\"entityType\":\"Fire\","
                        + "\"propertyName\":\"피해액\",\"dataType\":\"number\",\"rawText\":\"약 3천만\","
                        + "\"entityName\":\"Fire Station A\"}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(service)
        .recordPendingProperty(
            12L, 5L, "3:화재", "Fire", "피해액", "number", "약 3천만", "Fire Station A", null, null);
  }

  @Test
  void recordProperty_withoutEntityName_passesNull() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/property/pending")
                .contentType("application/json")
                .content(
                    "{\"datasetId\":12,\"chunkId\":5,\"entityKey\":\"3:화재\",\"entityType\":\"Fire\","
                        + "\"propertyName\":\"피해액\",\"dataType\":\"number\",\"rawText\":\"약 3천만\"}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(service)
        .recordPendingProperty(12L, 5L, "3:화재", "Fire", "피해액", "number", "약 3천만", null, null, null);
  }

  // ── WD-1900: 속성 검수 등록 body 의 unit(선택)을 서비스로 전달한다(없으면 null — 위 테스트).
  @Test
  void recordProperty_passesUnitToService() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/property/pending")
                .contentType("application/json")
                .content(
                    "{\"datasetId\":12,\"chunkId\":5,\"entityKey\":\"3:화재\",\"entityType\":\"Fire\","
                        + "\"propertyName\":\"피해액\",\"dataType\":\"number\",\"rawText\":\"약 3천만\","
                        + "\"unit\":\"만원\"}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(service)
        .recordPendingProperty(12L, 5L, "3:화재", "Fire", "피해액", "number", "약 3천만", null, "만원", null);
  }

  // ── WD-1920: 속성 검수 등록 body 의 propertyId(선택)를 서비스로 전달한다(없으면 null — 위 테스트).
  @Test
  void recordProperty_passesPropertyIdToService() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/graphrag/review-items/property/pending")
                .contentType("application/json")
                .content(
                    "{\"datasetId\":12,\"chunkId\":5,\"entityKey\":\"3:화재\",\"entityType\":\"Fire\","
                        + "\"propertyName\":\"피해액\",\"dataType\":\"number\",\"rawText\":\"약 3천만\","
                        + "\"propertyId\":8}")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(service)
        .recordPendingProperty(12L, 5L, "3:화재", "Fire", "피해액", "number", "약 3천만", null, null, 8L);
  }

  @Test
  void evidence_returnsChunks() throws Exception {
    when(service.evidence(1L))
        .thenReturn(
            List.of(new com.smartfirehub.graphreview.dto.EvidenceChunk(5L, "약 3천만원의 재산피해")));
    mockMvc
        .perform(
            get("/api/v1/graphrag/review-items/{id}/evidence", 1L)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].chunkId").value(5))
        .andExpect(jsonPath("$[0].content").value("약 3천만원의 재산피해"));
  }
}
