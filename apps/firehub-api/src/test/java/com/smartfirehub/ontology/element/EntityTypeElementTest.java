package com.smartfirehub.ontology.element;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.PatchOntologyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

// 요소 단위 엔티티 타입 CRUD — 전체 스키마를 왕복시키지 않고 타입 하나만 고치는 경로.
// 픽스처(자기 온톨로지 생성)는 OntologyElementTestSupport가 소유한다 — Task 4·5의 테스트도 같은 걸 쓴다.
// 컨트롤러 계층 테스트(POST_entity_types...)를 위해 @AutoConfigureMockMvc를 추가하고, 실제 DB 권한
// 시딩 대신 OntologyControllerTest와 동일하게 JwtTokenProvider/PermissionService를 목으로 대체한다
// (풀 컨텍스트 통합 테스트라 실빈이 기본이므로, 이 두 빈만 @MockitoBean으로 오버라이드한다).
@AutoConfigureMockMvc
class EntityTypeElementTest extends OntologyElementTestSupport {

  @Autowired private MockMvc mockMvc;

  @MockitoBean private JwtTokenProvider jwtTokenProvider;
  @MockitoBean private PermissionService permissionService;

  @BeforeEach
  void setUpAuth() {
    // tenantId 를 반드시 채운다. null 이면 JwtAuthenticationFilter 가 TenantContext.set(null) 로
    // IntegrationTestBase 가 세워 둔 테넌트를 지워 버리고, V101 의 tenant_id NOT NULL 위반이
    // DataIntegrityViolationException → 409 로 새어나간다(테넌트 미선택 토큰을 흉내 내는 목이었다).
    // 이 테스트가 검증하려는 것은 테넌트 미선택이 아니라 요소 CRUD 이므로 선택된 토큰을 흉내 낸다.
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(
            Optional.of(
                new JwtTokenProvider.AccessTokenPrincipal(1L, DEFAULT_TEST_TENANT_ID, false)));
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("ontology:write"));
  }

  @Test
  void 도메인을_패치하면_새_schemaVersion과_변경된_도메인을_반환한다() {
    int before = ontologyRepository.currentSchemaVersion(ontologyId);

    var result = elementService.patchDomain(ontologyId, new PatchOntologyRequest("새 도메인"));

    assertThat(result.schemaVersion()).isEqualTo(before + 1);
    assertThat(ontologyRepository.findById(ontologyId).domain()).isEqualTo("새 도메인");
  }

  // WD-1495: 도메인 이름 바꾸기도 101자는 거부하고 저장된 값은 그대로 둔다.
  @Test
  void 도메인을_101자로_패치하면_거부되고_저장된_도메인은_그대로다() {
    String before = ontologyRepository.findById(ontologyId).domain();

    assertThatThrownBy(
            () -> elementService.patchDomain(ontologyId, new PatchOntologyRequest("가".repeat(101))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("도메인 이름은 100자 이하여야 합니다: 「" + "가".repeat(20) + "…」");
    assertThat(ontologyRepository.findById(ontologyId).domain()).isEqualTo(before);
  }

  // WD-1495: 상한 전에 100자 넘게 저장된 도메인을 같은 값으로 다시 보내는 것(자동 저장 재제출)은 막지 않는다 — 이름을 바꿀 때만 줄이게 한다.
  @Test
  void 상한_전에_저장된_긴_도메인을_그대로_재제출하면_성공한다() {
    String legacy = "긴".repeat(120);
    // 테넌트 RLS 가 행을 가리므로 기본 테넌트 트랜잭션 안에서 바꾼다(그렇지 않으면 0행 갱신으로 조용히 건너뛴다).
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.update(table(name("ontology")))
                .set(field(name("domain"), String.class), legacy)
                .where(field(name("id"), Long.class).eq(ontologyId))
                .execute());

    var result = elementService.patchDomain(ontologyId, new PatchOntologyRequest(legacy));

    assertThat(result.schemaVersion()).isPositive();
    assertThat(ontologyRepository.findById(ontologyId).domain()).isEqualTo(legacy);
    assertThatThrownBy(
            () -> elementService.patchDomain(ontologyId, new PatchOntologyRequest("긴".repeat(121))))
        .isInstanceOf(IllegalArgumentException.class);
  }

  // 새 값이 현재 도메인과 같은 재제출(no-op)은 existsLiveDomain이 자기 자신과 충돌시키지 않도록
  // 예외 처리돼야 한다 — 안 그러면 화면을 그대로 다시 저장하기만 해도 409가 난다.
  @Test
  void 자기_자신의_현재_도메인으로_패치하면_성공한다() {
    String currentDomain = ontologyRepository.findById(ontologyId).domain();

    var result = elementService.patchDomain(ontologyId, new PatchOntologyRequest(currentDomain));

    assertThat(result.schemaVersion()).isEqualTo(2); // draft 생성(1) 다음 첫 편집
  }

  // OntologyService.createOntology와 동일한 사전 검사가 요소 단위 PATCH 경로에도 있어야
  // V79 부분 유니크 인덱스 위반이 영문 "Data integrity violation" 409로 새어나가지 않는다.
  @Test
  void 다른_살아있는_온톨로지와_같은_도메인으로_패치하면_기존_문구와_동일하게_거부된다() {
    long otherId =
        OntologyTestSupport.createWithStatus(
            ontologyService, "충돌도메인-" + System.nanoTime(), "active");
    try {
      String otherDomain = ontologyRepository.findById(otherId).domain();

      assertThatThrownBy(
              () -> elementService.patchDomain(ontologyId, new PatchOntologyRequest(otherDomain)))
          .isInstanceOf(IllegalStateException.class)
          .hasMessage("이미 같은 도메인의 지식 모델이 있습니다: " + otherDomain);
    } finally {
      OntologyTestSupport.deleteRowAsDefaultTenant(tx, dsl, otherId);
    }
  }

  @Test
  void 타입을_추가하면_새_id와_증가된_schemaVersion을_반환한다() {
    int before = ontologyRepository.currentSchemaVersion(ontologyId);

    var result =
        elementService.addEntityType(
            ontologyId, new CreateEntityTypeRequest("Gateway", "게이트웨이", "표기 그대로", "exact"));

    assertThat(result.entityType().id()).isNotNull();
    assertThat(result.entityType().type()).isEqualTo("Gateway");
    assertThat(result.schemaVersion()).isEqualTo(before + 1);
    assertThat(ontologyRepository.findById(ontologyId).entities())
        .extracting(OntologyResponse.EntityType::type)
        .containsExactly("Sensor", "Building", "Gateway"); // sort_order = max+1로 뒤에 붙는다
  }

  // WD-1679: API 직접 호출은 화면 폼과 달리 trim 되지 않아 공백만 다른 동일 타입이 생겼다.
  @Test
  void 타입생성_앞뒤공백은_trim돼_저장된다() {
    var result =
        elementService.addEntityType(
            ontologyId, new CreateEntityTypeRequest("  SpacedType \t", "설명", "x", "exact"));

    assertThat(result.entityType().type()).isEqualTo("SpacedType");
    assertThat(ontologyRepository.findById(ontologyId).entities())
        .extracting(OntologyResponse.EntityType::type)
        .contains("SpacedType");
  }

  @Test
  void 공백만다른_같은이름_두번째생성은_중복으로_거절된다() {
    assertThatThrownBy(
            () ->
                elementService.addEntityType(
                    ontologyId, new CreateEntityTypeRequest(" Sensor ", "중복", "x", "exact")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("중복된 엔티티 타입명: Sensor");
  }

  @Test
  void 공백만인_타입명은_비어있을수없다_400() {
    assertThatThrownBy(
            () ->
                elementService.addEntityType(
                    ontologyId, new CreateEntityTypeRequest("   ", "설명", "x", "exact")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("엔티티 타입명은 비어 있을 수 없습니다.");
  }

  @Test
  void 타입이름바꾸기_앞뒤공백은_trim된다() {
    long sensorId = typeId("Sensor");

    var result =
        elementService.updateEntityType(
            ontologyId, sensorId, new UpdateEntityTypeRequest("  Detector  ", null, null, null));

    assertThat(result.entityType().type()).isEqualTo("Detector");
  }

  @Test
  void 공백포함_옛타입을_공백없는이름으로_바꿀수있다() {
    long sensorId = typeId("Sensor");
    // 옛 데이터(trim 도입 전)를 흉내 내려 DB 를 직접 고친다.
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.update(table(name("ontology_entity_type")))
                .set(field(name("type"), String.class), "  A  ")
                .where(field(name("id"), Long.class).eq(sensorId))
                .execute());

    var result =
        elementService.updateEntityType(
            ontologyId, sensorId, new UpdateEntityTypeRequest("A", null, null, null));

    assertThat(result.entityType().type()).isEqualTo("A");
  }

  @Test
  void 중복된_타입명_추가는_기존_문구와_동일한_400으로_거부된다() {
    assertThatThrownBy(
            () ->
                elementService.addEntityType(
                    ontologyId, new CreateEntityTypeRequest("Sensor", "중복", "x", "exact")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("중복된 엔티티 타입명: Sensor");
  }

  // (Task 7 리뷰 I-1) naming은 NOT NULL 컬럼(#305) — null이 그대로 INSERT되면 제약 위반 500이 새어나간다.
  // OntologyRules.validateEntityTypeCommon이 요소 경로(addEntityType)에서도 이 규칙을 실제로 막는지 고정한다.
  @Test
  void null_naming을_가진_타입_추가는_거부된다() {
    assertThatThrownBy(
            () ->
                elementService.addEntityType(
                    ontologyId, new CreateEntityTypeRequest("Gateway", "x", null, "exact")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("엔티티 명명 규칙(naming)은 null일 수 없습니다");
  }

  // (Task 7 리뷰 I-2) 컬럼 제약은 NOT NULL일 뿐 NOT BLANK가 아니다 — 빈 문자열 description/naming은
  // 허용해야 기존에 그렇게 저장된 데이터가 요소 경로로도 정상 왕복(재조회→재저장)된다. 후일 blank까지
  // 막는 강화가 들어오면 이 테스트가 먼저 깨져 "의도된 변경"인지 확인하게 만드는 캐너리다.
  @Test
  void 빈_문자열_description과_naming은_허용된다() {
    var result =
        elementService.addEntityType(
            ontologyId, new CreateEntityTypeRequest("Gateway", "", "", "exact"));

    assertThat(result.entityType().description()).isEmpty();
    assertThat(result.entityType().naming()).isEmpty();
  }

  // WD-1187: 이름 길이 상한 100자(String.length()) — 경계 100은 통과, 101은 이름을 되풀이하지 않는 문구로 거부.
  @Test
  void createEntityType_name100_ok() {
    String name = "가".repeat(100);
    var result =
        elementService.addEntityType(
            ontologyId, new CreateEntityTypeRequest(name, "d", "n", "exact"));
    assertThat(result.entityType().type()).isEqualTo(name);
  }

  @Test
  void createEntityType_name101_rejected() {
    assertThatThrownBy(
            () ->
                elementService.addEntityType(
                    ontologyId, new CreateEntityTypeRequest("가".repeat(101), "d", "n", "exact")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageStartingWith("타입 이름은 100자 이하여야 합니다: ")
        .hasMessageEndingWith("…」");
  }

  @Test
  void renameEntityType_name101_rejected() {
    long sensorId = typeId("Sensor");
    assertThatThrownBy(
            () ->
                elementService.updateEntityType(
                    ontologyId,
                    sensorId,
                    new UpdateEntityTypeRequest("가".repeat(101), null, null, null)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageStartingWith("타입 이름은 100자 이하여야 합니다: ")
        .hasMessageEndingWith("…」");
  }

  // WD-1187 리뷰 후속: 상한 전에 저장된 101자 이름을 그대로 다시 보내며 설명만 고치는 저장은 막히지 않는다 —
  // 길이 상한은 이름이 실제로 바뀔 때만 본다. 상한을 우회해 긴 이름을 넣으려고 DB 를 직접 고친다.
  @Test
  void updateEntityType_unchangedStoredLongName_allowed() {
    long sensorId = typeId("Sensor");
    String longName = "가".repeat(101);
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.update(table(name("ontology_entity_type")))
                .set(field(name("type"), String.class), longName)
                .where(field(name("id"), Long.class).eq(sensorId))
                .execute());

    var result =
        elementService.updateEntityType(
            ontologyId, sensorId, new UpdateEntityTypeRequest(longName, "새 설명", null, null));

    assertThat(result.entityType().type()).isEqualTo(longName);
    assertThat(result.entityType().description()).isEqualTo("새 설명");
  }

  @Test
  void 리네임은_관계를_건드리지_않고_id를_보존한다() {
    long sensorId = typeId("Sensor");

    var result =
        elementService.updateEntityType(
            ontologyId, sensorId, new UpdateEntityTypeRequest("Detector", null, null, null));

    assertThat(result.entityType().id()).isEqualTo(sensorId);
    OntologyResponse after = ontologyRepository.findById(ontologyId);
    assertThat(after.entities())
        .extracting(OntologyResponse.EntityType::type)
        .containsExactly("Detector", "Building");
    // 관계는 FK로 매달려 있으므로 이름만 따라 바뀐다 — 별도 갱신이 없어야 한다.
    assertThat(after.relations())
        .singleElement()
        .satisfies(
            t -> {
              assertThat(t.subject()).isEqualTo("Detector");
              assertThat(t.relation()).isEqualTo("INSTALLED_IN");
              assertThat(t.object()).isEqualTo("Building");
            });
  }

  @Test
  void 타입을_삭제하면_참조_관계도_함께_사라지고_그_id가_응답에_담긴다() {
    long relationId = ontologyRepository.findById(ontologyId).relations().get(0).id();

    var result = elementService.deleteEntityType(ontologyId, typeId("Sensor"));

    assertThat(result.deletedRelationIds()).containsExactly(relationId);
    OntologyResponse after = ontologyRepository.findById(ontologyId);
    assertThat(after.entities())
        .extracting(OntologyResponse.EntityType::type)
        .containsExactly("Building");
    assertThat(after.relations()).isEmpty();
  }

  @Test
  void active_온톨로지의_마지막_타입은_삭제할_수_없다() {
    // draft로 만든 뒤 타입 1개만 남기고 활성화한다 — active의 완전성 게이트를 재현하기 위함.
    elementService.deleteEntityType(ontologyId, typeId("Sensor"));
    ontologyService.changeStatus(ontologyId, "active");

    assertThatThrownBy(() -> elementService.deleteEntityType(ontologyId, typeId("Building")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("엔티티 타입은 최소 1개 이상이어야 합니다.");
  }

  @Test
  void archived_온톨로지는_요소_편집이_거부된다() {
    ontologyService.changeStatus(ontologyId, "active");
    ontologyService.changeStatus(ontologyId, "archived");

    assertThatThrownBy(
            () ->
                elementService.addEntityType(
                    ontologyId, new CreateEntityTypeRequest("Gateway", "x", "y", "exact")))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("은퇴한 지식 모델은 편집할 수 없습니다. 먼저 복귀시키세요.");
  }

  // 라우팅·권한·직렬화가 실제로 붙어 있는지 한 번은 컨트롤러를 통해 확인한다.
  @Test
  void POST_entity_types는_생성된_타입과_새_버전을_JSON으로_반환한다() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/ontology/{id}/entity-types", ontologyId)
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """
                {"type":"Gateway","description":"게이트웨이","naming":"표기 그대로","resolution":"exact"}
                """))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.entityType.type").value("Gateway"))
        .andExpect(jsonPath("$.entityType.id").isNumber())
        .andExpect(jsonPath("$.schemaVersion").isNumber());
  }
}
