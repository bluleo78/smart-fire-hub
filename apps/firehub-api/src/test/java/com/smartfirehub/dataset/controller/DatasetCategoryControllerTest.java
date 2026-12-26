package com.smartfirehub.dataset.controller;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.smartfirehub.dataset.dto.CategoryRequest;
import com.smartfirehub.dataset.dto.CategoryResponse;
import com.smartfirehub.dataset.exception.DuplicateDatasetNameException;
import com.smartfirehub.dataset.service.DatasetCategoryService;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/** DatasetCategoryController WebMvcTest — 카테고리 CRUD 엔드포인트 검증 */
@SuppressWarnings("null")
class DatasetCategoryControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @Autowired private DatasetCategoryService categoryService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;
  @Autowired private PermissionService permissionService;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("test-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("dataset:read", "dataset:write", "dataset:delete"));
  }

  private CategoryResponse sampleCategory() {
    return new CategoryResponse(1L, "공간데이터", "공간 관련 데이터셋");
  }

  /** GET /dataset-categories — 인증 성공 시 카테고리 목록 반환 */
  @Test
  void getAllCategories_withPermission_returnsOk() throws Exception {
    when(categoryService.getAllCategories()).thenReturn(List.of(sampleCategory()));

    mockMvc
        .perform(get("/api/v1/dataset-categories").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(1))
        .andExpect(jsonPath("$[0].name").value("공간데이터"));
  }

  /** GET /dataset-categories — 인증 없으면 401 */
  @Test
  void getAllCategories_withoutAuth_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/dataset-categories")).andExpect(status().isUnauthorized());
  }

  /** POST /dataset-categories — 카테고리 생성 성공 시 201 반환 */
  @Test
  void createCategory_withPermission_returnsCreated() throws Exception {
    CategoryRequest request = new CategoryRequest("공간데이터", "공간 관련 데이터셋");
    when(categoryService.createCategory(anyString(), anyString(), any()))
        .thenReturn(sampleCategory());

    mockMvc
        .perform(
            post("/api/v1/dataset-categories")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(1));
  }

  /** PUT /dataset-categories/{id} — 카테고리 수정 성공 시 204 반환 */
  @Test
  void updateCategory_withPermission_returnsNoContent() throws Exception {
    CategoryRequest request = new CategoryRequest("수정된이름", "수정 설명");

    mockMvc
        .perform(
            put("/api/v1/dataset-categories/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent());
  }

  /** DELETE /dataset-categories/{id} — 카테고리 삭제 성공 시 204 반환 */
  @Test
  void deleteCategory_withPermission_returnsNoContent() throws Exception {
    mockMvc
        .perform(
            delete("/api/v1/dataset-categories/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());
  }

  /** POST /dataset-categories — 이름 중복이면 409 와 한국어 문구(영어 원문·받은 이름 없음)를 그대로 내보낸다(WD-241). */
  @Test
  void createCategory_duplicateName_returnsConflictWithKoreanMessage() throws Exception {
    when(categoryService.createCategory(anyString(), anyString(), any()))
        .thenThrow(DuplicateDatasetNameException.categoryName());

    mockMvc
        .perform(
            post("/api/v1/dataset-categories")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(new CategoryRequest(" 행정 ", "설명"))))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이미 사용 중인 카테고리 이름입니다."));
  }

  /** PUT /dataset-categories/{id} — 제어 문자가 든 이름은 400 과 한국어 사유를 내보낸다(WD-241). */
  @Test
  void updateCategory_controlCharacterName_returnsBadRequest() throws Exception {
    String message = "카테고리 이름에 줄바꿈·탭 같은 제어 문자를 쓸 수 없습니다.";
    doThrow(new IllegalArgumentException(message))
        .when(categoryService)
        .updateCategory(eq(1L), anyString(), anyString(), any(), any());

    mockMvc
        .perform(
            put("/api/v1/dataset-categories/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(new CategoryRequest("행\n정", "설명"))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  /** WD-2067: 보이는 글자가 없는 이름(폭 없는 공백·NBSP)은 생성·수정 모두 「필수」 문구로 400 이고 서비스까지 가지 않는다. */
  @Test
  void createAndUpdateCategory_invisibleName_returnsBadRequest() throws Exception {
    // 서비스 목은 테스트 사이에 공유되므로 앞 테스트의 호출 기록을 지운다
    clearInvocations(categoryService);
    for (String name : new String[] {"\u200B", "\u00A0"}) {
      String body = objectMapper.writeValueAsString(new CategoryRequest(name, "설명"));
      for (var request :
          List.of(post("/api/v1/dataset-categories"), put("/api/v1/dataset-categories/1"))) {
        mockMvc
            .perform(
                request
                    .header("Authorization", "Bearer test-token")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.errors.name").value("카테고리 이름은 필수입니다."));
      }
    }
    verifyNoInteractions(categoryService);
  }
}
