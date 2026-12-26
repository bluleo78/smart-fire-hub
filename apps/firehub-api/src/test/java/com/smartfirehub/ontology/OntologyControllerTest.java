package com.smartfirehub.ontology;

import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.dto.OntologySummary;
import com.smartfirehub.ontology.exception.OntologyNotFoundException;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import com.smartfirehub.user.repository.UserRepository;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

// OntologyController 엔드포인트 테스트 — GraphIngestControllerTest 패턴을 따라
// @WebMvcTest + 인증/권한 mock으로 @RequirePermission 게이팅을 검증한다.
// (Task 7) 전체 스키마 교체 PUT(/ontology, /ontology/{id})은 요소 단위 편집 API로 대체되어 삭제됐다 —
// 그 경로가 검증하던 검증 실패(400) 매핑은 element 패키지의 요소 단위 테스트(EntityTypeElementTest 등)가
// 이어받는다. (Task 7 리뷰 I-4 정정) 버전 충돌(409)은 이어받은 것이 아니라 개념 자체가 사라졌다 — 요소
// 단위 편집은 요소 하나만 바꾸므로 낙관적 잠금이 필요 없고(OntologyElementService 클래스 주석 참조),
// 어떤 요소 요청 DTO에도 baseVersion 필드가 없다.
class OntologyControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @Autowired private OntologyRepository ontologyRepository;
  @Autowired private AuditLogService auditLogService;
  @Autowired private UserRepository userRepository;
  @Autowired private PermissionService permissionService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;
  // OntologyService 생성자 주입용(WD-28) — 판정은 GraphReadGateTest 가 실제 DB 로 검증한다.
  @Autowired private com.smartfirehub.ontology.graphread.GraphReadGate graphReadGate;
  // OntologyService 생성자 주입용(WD-31⑤ 출처 판정·기록) — 판정은 OntologySourceDatasetsTest 가 실제 DB 로 검증한다.
  @Autowired private com.smartfirehub.securitylevel.access.ClearanceResolver clearanceResolver;
  @Autowired private com.smartfirehub.securitylevel.ai.AiHostingResolver aiHostingResolver;

  @Autowired
  private com.smartfirehub.ontology.repository.GraphOntologySourceRepository sourceRepository;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
  }

  // 목록 라우트 — dataset:read 권한으로 200, 리포지토리 findAllSummaries("active") 스텁.
  // (status 쿼리 파라미터 도입으로 무필터 기본값이 active-only가 됨 — 무인자 findAllSummaries()가 아니다.)
  @Test
  void 온톨로지_목록_라우트가_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.findAllSummaries("active"))
        .thenReturn(
            List.of(
                new OntologySummary(
                    1L, "화재조사 보고서", 1, "active", 0, 0, java.time.OffsetDateTime.now())));

    mockMvc
        .perform(get("/api/v1/ontologies").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(1));
  }

  // 무필터 기본값은 active만 — 바인딩 후보 목록이 draft·archived를 집어가지 않게 한다.
  @Test
  void listOntologies_는_기본적으로_active만_조회한다() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.findAllSummaries("active")).thenReturn(List.of());

    mockMvc
        .perform(get("/api/v1/ontologies").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(ontologyRepository).findAllSummaries("active");
  }

  // 관리 다이얼로그는 status=all로 전체를 본다.
  @Test
  void listOntologies_는_status_all이면_필터_없이_조회한다() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.findAllSummaries((String) null)).thenReturn(List.of());

    mockMvc
        .perform(
            get("/api/v1/ontologies")
                .param("status", "all")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(ontologyRepository).findAllSummaries((String) null);
  }

  // 알 수 없는 상태 문자열은 400 — 오타가 조용히 빈 목록으로 새어나가지 않게 한다.
  @Test
  void listOntologies_는_알_수_없는_status를_거부한다() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));

    mockMvc
        .perform(
            get("/api/v1/ontologies")
                .param("status", "retired")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadRequest());
  }

  // id 스코프 단건 조회 — findById(2) 스텁.
  @Test
  void id_스코프_단건조회_라우트가_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.findById(2L))
        .thenReturn(new OntologyResponse("판매", 1, List.of(), List.of()));

    mockMvc
        .perform(get("/api/v1/ontology/2").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.domain").value("판매"));
  }

  // WD-1565: 없는(또는 RLS 로 안 보이는) 온톨로지는 400 이 아니라 404 + 고정 문구다.
  @Test
  void 없는_온톨로지_단건조회는_404() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.findById(999L)).thenThrow(new OntologyNotFoundException(999L));

    mockMvc
        .perform(get("/api/v1/ontology/999").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("존재하지 않는 지식 모델입니다: 999"));
  }

  @Test
  void 없는_온톨로지_그래프는_404() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.existsById(999L)).thenReturn(false);

    mockMvc
        .perform(get("/api/v1/ontology/999/graph").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("존재하지 않는 지식 모델입니다: 999"));
  }

  @Test
  void 없는_온톨로지_그래프_읽기_판정은_404() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.existsById(999L)).thenReturn(false);

    mockMvc
        .perform(
            get("/api/v1/ontology/999/graph-access").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("존재하지 않는 지식 모델입니다: 999"));
  }

  // 삭제된 온톨로지의 상태 전이 — lockAndFindStatus 가 던지는 예외가 404 로 번역된다.
  @Test
  void 없는_온톨로지_상태전이는_404() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("ontology:write"));
    when(ontologyRepository.lockAndFindStatus(999L)).thenThrow(new OntologyNotFoundException(999L));

    mockMvc
        .perform(
            patch("/api/v1/ontology/999/status")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"archived\"}"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("존재하지 않는 지식 모델입니다: 999"));
  }

  // 생성 라우트 — ontology:write 권한 없으면 403(게이팅 검증).
  @Test
  void 생성_라우트는_ontology_write_없으면_403() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));

    mockMvc
        .perform(
            post("/api/v1/ontologies")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
                            "판매",
                            List.of(
                                new OntologyResponse.EntityType(
                                    "Customer", "고객", "표기 그대로", "exact", List.of())),
                            List.of()))))
        .andExpect(status().isForbidden());
  }

  // 생성 라우트 — 권한 보유 시 201과 발급 id를 반환한다.
  @Test
  void 생성_라우트는_유효하면_201과_id를_반환한다() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("ontology:write"));
    when(ontologyRepository.createOntology(org.mockito.ArgumentMatchers.any())).thenReturn(7L);

    mockMvc
        .perform(
            post("/api/v1/ontologies")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
                            "판매",
                            List.of(
                                new OntologyResponse.EntityType(
                                    "Customer", "고객", "표기 그대로", "exact", List.of())),
                            List.of()))))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$").value(7));
  }

  @Test
  void 그래프_읽기_판정_라우트는_dataset_read_로_200() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.existsById(5L)).thenReturn(true);
    when(graphReadGate.canRead(5L)).thenReturn(false);

    mockMvc
        .perform(
            get("/api/v1/ontology/5/graph-access").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.graphReadable").value(false));
  }

  @Test
  void 그래프_라우트는_읽기_제한이면_403_GRAPH_READ_RESTRICTED() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("dataset:read"));
    when(ontologyRepository.existsById(5L)).thenReturn(true);
    when(graphReadGate.canRead(5L)).thenReturn(false);

    mockMvc
        .perform(get("/api/v1/ontology/5/graph").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("GRAPH_READ_RESTRICTED"));
  }
}
