package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.ontology.dto.CreateOntologyRequest;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.element.OntologyElementService;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateRelationRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.PatchOntologyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateRelationRequest;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import java.util.List;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 보이는 글자가 없는 지식 모델 이름의 서비스 경로 시험(WD-2069) — 만들기·바꾸기·추가는 빈 값으로 거절하고, 규칙 전에 저장된 옛 이름은 그대로 두는 저장과 보관
 * 복귀를 막지 않는다.
 */
class OntologyInvisibleNameTest extends IntegrationTestBase {

  /** 폭 없는 공백 — isBlank() 는 글자로 보지만 화면에는 아무것도 보이지 않는다. */
  private static final String ZWSP = "\u200B";

  @Autowired private OntologyService service;
  @Autowired private OntologyElementService elementService;
  @Autowired private OntologyRepository repository;
  @Autowired private DSLContext dsl;
  @Autowired private TransactionTemplate tx;

  private Long createdId;

  // entity_type/relation 은 ON DELETE CASCADE 로 함께 사라진다.
  @AfterEach
  void cleanup() {
    OntologyTestSupport.deleteRowAsDefaultTenant(tx, dsl, createdId);
    createdId = null;
  }

  @Test
  void 보이지_않는_이름으로는_만들_수_없다_WD_2069() {
    assertRejected(
        () -> service.createOntology(request(ZWSP, "사람", "이름", "소유")), "domain은 비어 있을 수 없습니다.");
    assertRejected(
        () -> service.createOntology(request("WD-2069 만들기 타입", ZWSP, "이름", "소유")),
        "엔티티 타입명은 비어 있을 수 없습니다.");
    assertRejected(
        () -> service.createOntology(request("WD-2069 만들기 속성", "사람", ZWSP, "소유")),
        "속성명은 비어 있을 수 없습니다: 사람");
    assertRejected(
        () -> service.createOntology(request("WD-2069 만들기 관계", "사람", "이름", ZWSP)),
        "관계명은 비어 있을 수 없습니다: 사람 → 사람");
  }

  @Test
  void 보이지_않는_속성_둘은_중복이_아니라_빈_값으로_거절한다_WD_2069() {
    var property = new OntologyResponse.Property(ZWSP, "", "text", null);
    var type = new OntologyResponse.EntityType("사람", "", "", "exact", List.of(property, property));
    assertRejected(
        () ->
            service.createOntology(
                new CreateOntologyRequest("WD-2069 속성 둘", List.of(type), List.of(), "active")),
        "속성명은 비어 있을 수 없습니다: 사람");
  }

  @Test
  void 보이지_않는_이름으로는_바꾸거나_추가할_수_없다_WD_2069() {
    createdId = service.createOntology(request("WD-2069 편집", "사람", "이름", "소유"));
    long id = createdId;
    OntologyResponse before = find(id);
    var type = before.entities().get(0);
    long typeId = type.id();
    long propertyId = type.properties().get(0).id();
    long relationId = before.relations().get(0).id();

    String typeMessage = "엔티티 타입명은 비어 있을 수 없습니다.";
    String propertyMessage = "속성명은 비어 있을 수 없습니다: 사람";
    String relationMessage = "관계명은 비어 있을 수 없습니다: 사람 → 사람";

    assertRejected(
        () -> elementService.patchDomain(id, new PatchOntologyRequest(ZWSP)),
        "domain은 비어 있을 수 없습니다.");
    assertRejected(
        () -> elementService.addEntityType(id, new CreateEntityTypeRequest(ZWSP, "", "", "exact")),
        typeMessage);
    assertRejected(
        () ->
            elementService.updateEntityType(
                id, typeId, new UpdateEntityTypeRequest(ZWSP, null, null, null)),
        typeMessage);
    assertRejected(
        () ->
            elementService.addProperty(
                id, typeId, new CreatePropertyRequest(ZWSP, "", "text", null)),
        propertyMessage);
    assertRejected(
        () ->
            elementService.updateProperty(
                id, typeId, propertyId, new UpdatePropertyRequest(ZWSP, null, null, null)),
        propertyMessage);
    assertRejected(
        () -> elementService.addRelation(id, new CreateRelationRequest(typeId, ZWSP, typeId, "")),
        relationMessage);
    assertRejected(
        () -> elementService.updateRelation(id, relationId, new UpdateRelationRequest(ZWSP, null)),
        relationMessage);

    assertThat(find(id)).isEqualTo(before);
  }

  @Test
  void 옛_빈_이름을_그대로_다시_보내는_저장과_보관_복귀는_막지_않는다_WD_2069() {
    createdId = seedLegacy(request(ZWSP, ZWSP, ZWSP, ZWSP), "active");
    long id = createdId;
    OntologyResponse legacy = find(id);
    long typeId = legacy.entities().get(0).id();

    assertThatCode(() -> elementService.patchDomain(id, new PatchOntologyRequest(ZWSP)))
        .doesNotThrowAnyException();
    assertThatCode(
            () ->
                elementService.updateEntityType(
                    id, typeId, new UpdateEntityTypeRequest(ZWSP, "새 설명", null, null)))
        .doesNotThrowAnyException();
    assertThat(find(id).entities().get(0).description()).isEqualTo("새 설명");

    // 속성·관계도 옛 이름을 그대로 다시 보내고 다른 칸만 바꾸는 수정은 저장된다.
    long propertyId = legacy.entities().get(0).properties().get(0).id();
    long relationId = legacy.relations().get(0).id();
    assertThatCode(
            () ->
                elementService.updateProperty(
                    id, typeId, propertyId, new UpdatePropertyRequest(ZWSP, "속성 새 설명", null, null)))
        .doesNotThrowAnyException();
    assertThatCode(
            () ->
                elementService.updateRelation(
                    id, relationId, new UpdateRelationRequest(ZWSP, "관계 새 설명")))
        .doesNotThrowAnyException();
    var property = find(id).entities().get(0).properties().get(0);
    assertThat(property.name()).isEqualTo(ZWSP);
    assertThat(property.description()).isEqualTo("속성 새 설명");
    var relation = find(id).relations().get(0);
    assertThat(relation.relation()).isEqualTo(ZWSP);
    assertThat(relation.description()).isEqualTo("관계 새 설명");

    service.changeStatus(id, "archived");
    service.changeStatus(id, "active");
    assertThat(find(id).domain()).isEqualTo(ZWSP);
    assertThat(inTenantFixture(() -> repository.findStatusById(id))).isEqualTo("active");
  }

  @Test
  void 옛_빈_이름을_가진_초안은_활성화할_수_없다_WD_2069() {
    // 이름 네 칸 중 한 칸만 보이지 않는 모델로 나눠 본다 — 모두 보이지 않으면 도메인에서 먼저 거절돼 나머지 판정이 가려진다.
    assertActivationRejected(request(ZWSP, "사람", "이름", "소유"), "domain은 비어 있을 수 없습니다.");
    assertActivationRejected(request("WD-2069 초안 타입", ZWSP, "이름", "소유"), "엔티티 타입명은 비어 있을 수 없습니다.");
    assertActivationRejected(request("WD-2069 초안 속성", "사람", ZWSP, "소유"), "속성명은 비어 있을 수 없습니다: 사람");
    assertActivationRejected(
        request("WD-2069 초안 관계", "사람", "이름", ZWSP), "관계명은 비어 있을 수 없습니다: 사람 → 사람");
  }

  // 초안을 옛 데이터로 심어 활성화가 그 문구로 거절되는지 보고, 다음 경우를 위해 바로 지운다.
  private void assertActivationRejected(CreateOntologyRequest seed, String message) {
    createdId = seedLegacy(seed, "draft");
    long id = createdId;
    assertRejected(() -> service.changeStatus(id, "active"), message);
    assertThat(inTenantFixture(() -> repository.findStatusById(id))).isEqualTo("draft");
    cleanup();
  }

  // 타입 하나·속성 하나·자기 자신 관계 하나짜리 생성 요청 — 시험마다 이름 한 칸만 바꿔 넣는다.
  private static CreateOntologyRequest request(
      String domain, String type, String property, String relation) {
    return new CreateOntologyRequest(
        domain,
        List.of(
            new OntologyResponse.EntityType(
                type,
                "",
                "",
                "exact",
                List.of(new OntologyResponse.Property(property, "", "text", null)))),
        List.of(new OntologyResponse.Triple(type, relation, type, "")),
        "active");
  }

  // 규칙이 생기기 전 데이터 재현 — 검증을 거치지 않는 저장소로 보이지 않는 이름을 가진 모델을 심는다.
  private long seedLegacy(CreateOntologyRequest seed, String status) {
    return inTenantFixture(
        () ->
            repository.createOntology(
                new CreateOntologyRequest(
                    seed.domain(), seed.entities(), seed.relations(), status)));
  }

  private OntologyResponse find(long id) {
    return inTenantFixture(() -> repository.findById(id));
  }

  private static void assertRejected(ThrowingCallable call, String message) {
    assertThatThrownBy(call).isInstanceOf(IllegalArgumentException.class).hasMessage(message);
  }
}
