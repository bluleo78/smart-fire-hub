package com.smartfirehub.mapping.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.SaveMappingRequest;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

// 매핑 엔드포인트 — 서비스는 @MockitoBean, 인증은 Bearer valid-token + jwt/permission 목.
class MappingControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;

  @Autowired private MappingService mappingService;
  @Autowired private PermissionService permissionService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;

  private static final String BODY =
      "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[]}],\"relations\":[]}";

  private static final LocalDateTime UPDATED_AT = LocalDateTime.parse("2026-12-24T01:02:03.123456");

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
  }

  private static MappingResponse resp(String status) {
    return new MappingResponse(
        700L,
        1L,
        new MappingSpec(
            List.of(new MappingSpec.EntityMapping("Incident", "id", List.of())), List.of()),
        status,
        UPDATED_AT);
  }

  @Test
  void GET_매핑_있으면_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(mappingService.get(700L)).thenReturn(Optional.of(resp("draft")));
    mockMvc
        .perform(get("/api/v1/datasets/700/mapping").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("draft"))
        .andExpect(jsonPath("$.spec.entities[0].entityType").value("Incident"))
        // WD-1887: 편집 기준으로 되돌려 보낼 버전 — 마이크로초까지 그대로 나간다.
        .andExpect(jsonPath("$.updatedAt").value("2026-12-24T01:02:03.123456"));
  }

  @Test
  void GET_매핑_없으면_404() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(mappingService.get(700L)).thenReturn(Optional.empty());
    mockMvc
        .perform(get("/api/v1/datasets/700/mapping").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound());
  }

  @Test
  void PUT_저장은_dataset_write로_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.save(eq(700L), any(), eq(1L))).thenReturn(resp("draft"));
    mockMvc
        .perform(
            put("/api/v1/datasets/700/mapping")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(BODY))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("draft"));
  }

  // WD-1887: 편집 기준 두 필드가 서비스까지 전달된다.
  @Test
  void PUT_본문의_편집_기준이_서비스에_전달된다() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.save(eq(700L), any(), eq(1L))).thenReturn(resp("draft"));
    mockMvc
        .perform(
            put("/api/v1/datasets/700/mapping")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"entities\":[],\"relations\":[],"
                        + "\"expectedUpdatedAt\":\"2026-12-24T01:02:03.123456\",\"expectedAbsent\":false}"))
        .andExpect(status().isOk());

    verify(mappingService)
        .save(700L, new SaveMappingRequest(List.of(), List.of(), UPDATED_AT, false), 1L);
  }

  // WD-1887: 기준을 보내지 않는 옛 본문도 그대로 받는다(기준 null).
  @Test
  void PUT_편집_기준이_없는_본문도_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.save(eq(700L), any(), eq(1L))).thenReturn(resp("draft"));
    mockMvc
        .perform(
            put("/api/v1/datasets/700/mapping")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"entities\":[],\"relations\":[]}"))
        .andExpect(status().isOk());

    verify(mappingService).save(700L, new SaveMappingRequest(List.of(), List.of(), null, null), 1L);
  }

  // WD-1887: 편집 충돌은 409 EDIT_CONFLICT.
  @Test
  void PUT_편집_충돌은_409_EDIT_CONFLICT() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.save(anyLong(), any(), anyLong()))
        .thenThrow(new EditConflictException("충돌"));
    mockMvc
        .perform(
            put("/api/v1/datasets/700/mapping")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(BODY))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("EDIT_CONFLICT"));
  }

  @Test
  void PUT_저장은_dataset_write_없으면_403() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    mockMvc
        .perform(
            put("/api/v1/datasets/700/mapping")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(BODY))
        .andExpect(status().isForbidden());
  }

  @Test
  void POST_activate는_dataset_write로_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.activate(700L, null, 1L)).thenReturn(resp("active"));
    mockMvc
        .perform(
            post("/api/v1/datasets/700/mapping/activate")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("active"));
  }

  // WD-1887: 본문의 expectedUpdatedAt 이 서비스까지 그대로(마이크로초) 간다.
  @Test
  void POST_activate_기준_버전을_서비스에_넘긴다() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.activate(700L, UPDATED_AT, 1L)).thenReturn(resp("active"));
    mockMvc
        .perform(
            post("/api/v1/datasets/700/mapping/activate")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"expectedUpdatedAt\":\"2026-12-24T01:02:03.123456\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("active"));
  }

  @Test
  void PUT_잘못된_매핑은_400() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:write"));
    when(mappingService.save(anyLong(), any(), anyLong()))
        .thenThrow(new IllegalArgumentException("지식 모델에 없는 엔티티 타입: NoSuch"));
    mockMvc
        .perform(
            put("/api/v1/datasets/700/mapping")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(BODY))
        .andExpect(status().isBadRequest());
  }
}
