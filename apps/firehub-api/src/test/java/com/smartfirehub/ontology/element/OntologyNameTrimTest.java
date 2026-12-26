package com.smartfirehub.ontology.element;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.ontology.dto.CreateOntologyRequest;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateRelationRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.PatchOntologyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateRelationRequest;
import com.smartfirehub.ontology.repository.OntologyElementRepository;
import com.smartfirehub.support.OntologyTestSupport;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

// WD-2070: 도메인·타입·속성·관계 이름의 앞뒤 공백(탭·NBSP·전각 공백 포함)을 서버가 걷은 뒤 검증·중복 판정·저장하는지 본다.
// 다듬기 전에 저장된 옛 이름(공백 포함)은 글자까지 같게 다시 보내면 이름을 바꾸지 않아야 한다.
class OntologyNameTrimTest extends OntologyElementTestSupport {

  @Autowired private OntologyElementRepository elementRepository;

  // 픽스처 밖에서 추가로 만든 온톨로지 — 다른 테스트의 테이블 전체 스캔을 오염시키지 않게 지운다.
  private final List<Long> extraOntologyIds = new ArrayList<>();

  @AfterEach
  void deleteExtraOntologies() {
    extraOntologyIds.forEach(id -> OntologyTestSupport.deleteRowAsDefaultTenant(tx, dsl, id));
    extraOntologyIds.clear();
  }

  // ── 만들기 ─────────────────────────────────────────────────────────────

  @Test
  void 만들기는_도메인_타입_속성_관계_이름을_다듬어_저장한다_WD_2070() {
    String domain = "다듬기-" + System.nanoTime();
    long id =
        create(
            "\u3000" + domain + "\t",
            List.of(type(" Alpha ", "\tp\u00A0"), type("Beta\u00A0")),
            List.of(new OntologyResponse.Triple(" Alpha", "\u3000HAS ", "Beta ", "설명")));

    var saved = ontologyRepository.findById(id);
    assertThat(saved.domain()).isEqualTo(domain);
    assertThat(saved.entities())
        .extracting(OntologyResponse.EntityType::type)
        .containsExactlyInAnyOrder("Alpha", "Beta");
    assertThat(saved.entities())
        .flatExtracting(OntologyResponse.EntityType::properties)
        .extracting(OntologyResponse.Property::name)
        .containsExactly("p");
    assertThat(saved.relations())
        .extracting(OntologyResponse.Triple::relation)
        .containsExactly("HAS");
  }

  @Test
  void 만들기는_공백만_다른_살아있는_도메인을_중복으로_거절한다_WD_2070() {
    String domain = "중복-" + System.nanoTime();
    create(domain, List.of(), List.of());

    assertThatThrownBy(() -> create(" " + domain + "\u00A0", List.of(), List.of()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("이미 같은 도메인의 지식 모델이 있습니다: " + domain);
  }

  @Test
  void 만들기_요청_안의_공백만_다른_속성과_관계는_중복이다_WD_2070() {
    assertThatThrownBy(
            () ->
                create(
                    "속성중복-" + System.nanoTime(), List.of(type("Alpha", "p", "p\u00A0")), List.of()))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("중복된 속성명(Alpha): p");

    assertThatThrownBy(
            () ->
                create(
                    "관계중복-" + System.nanoTime(),
                    List.of(type("Alpha")),
                    List.of(
                        new OntologyResponse.Triple("Alpha", "HAS", "Alpha", "d"),
                        new OntologyResponse.Triple("Alpha", "\u3000HAS", "Alpha", "d"))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("중복된 관계: Alpha|HAS|Alpha");
  }

  // ── 도메인 바꾸기 ──────────────────────────────────────────────────────

  @Test
  void 도메인_바꾸기는_다듬어_저장하고_공백만_다른_중복과_빈_값을_거절한다_WD_2070() {
    String renamed = "새 이름-" + System.nanoTime();
    patchDomain(" " + renamed + "\u3000");
    assertThat(domain()).isEqualTo(renamed);

    String other = "남의 이름-" + System.nanoTime();
    create(other, List.of(), List.of());
    assertThatThrownBy(() -> patchDomain("\u00A0" + other + " "))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("이미 같은 도메인의 지식 모델이 있습니다: " + other);
    assertThatThrownBy(() -> patchDomain("\u00A0"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("domain은 비어 있을 수 없습니다.");
    assertThat(domain()).isEqualTo(renamed);
  }

  // ── 타입·속성·관계 추가/바꾸기 ────────────────────────────────────────

  @Test
  void 타입_추가와_바꾸기는_NBSP와_전각_공백도_걷는다_WD_2070() {
    var added =
        elementService
            .addEntityType(
                ontologyId, new CreateEntityTypeRequest("\u00A0Pump\u3000", "d", "n", "embedding"))
            .entityType();
    assertThat(added.type()).isEqualTo("Pump");

    var renamed =
        elementService
            .updateEntityType(
                ontologyId,
                added.id(),
                new UpdateEntityTypeRequest("\u3000Valve\u00A0", null, null, null))
            .entityType();
    assertThat(renamed.type()).isEqualTo("Valve");
  }

  @Test
  void 속성_추가와_바꾸기는_다듬어_저장하고_중복과_빈_값을_거절한다_WD_2070() {
    long sensor = typeId("Sensor");
    var added = addProperty(sensor, "\tp\u00A0");
    assertThat(added.name()).isEqualTo("p");
    var other = addProperty(sensor, "q");

    var renamed = updateProperty(sensor, other.id(), "\u3000r ", null);
    assertThat(renamed.name()).isEqualTo("r");

    assertThatThrownBy(() -> addProperty(sensor, " p ")).hasMessage("중복된 속성명(Sensor): p");
    assertThatThrownBy(() -> updateProperty(sensor, other.id(), "p\u00A0", null))
        .hasMessage("중복된 속성명(Sensor): p");
    for (String blank : List.of(" ", "\u00A0")) {
      assertThatThrownBy(() -> addProperty(sensor, blank))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("속성명은 비어 있을 수 없습니다: Sensor");
      assertThatThrownBy(() -> updateProperty(sensor, other.id(), blank, null))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("속성명은 비어 있을 수 없습니다: Sensor");
    }
  }

  @Test
  void 관계_추가와_바꾸기는_다듬어_저장하고_중복과_빈_값을_거절한다_WD_2070() {
    var added = addRelation("\u3000HAS ");
    assertThat(added.relation()).isEqualTo("HAS");
    var other = addRelation("OWNS");

    var renamed = updateRelation(other.id(), "\u00A0USES\t", null);
    assertThat(renamed.relation()).isEqualTo("USES");

    assertThatThrownBy(() -> addRelation(" HAS ")).hasMessage("중복된 관계: Sensor|HAS|Building");
    assertThatThrownBy(() -> updateRelation(other.id(), "HAS\u00A0", null))
        .hasMessage("중복된 관계: Sensor|HAS|Building");
    for (String blank : List.of(" ", "\u00A0")) {
      assertThatThrownBy(() -> addRelation(blank))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("관계명은 비어 있을 수 없습니다: Sensor → Building");
      assertThatThrownBy(() -> updateRelation(other.id(), blank, null))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("관계명은 비어 있을 수 없습니다: Sensor → Building");
    }
  }

  @Test
  void 앞뒤_공백을_걷어_100자_이하면_길이_상한을_통과한다_WD_2070() {
    String name = "가".repeat(100);

    assertThat(addProperty(typeId("Sensor"), " " + name + " ").name()).isEqualTo(name);
  }

  // ── 다듬기 전에 저장된 옛 이름 ─────────────────────────────────────────

  @Test
  void 옛_타입_이름을_그대로_보내면_이름은_두고_설명만_고친다_WD_2070() {
    elementService.addEntityType(
        ontologyId, new CreateEntityTypeRequest("Pump", "d", "n", "embedding"));
    long legacy =
        inTenantFixture(
            () ->
                elementRepository.insertEntityType(
                    ontologyId, new CreateEntityTypeRequest(" Pump ", "d", "n", "embedding")));

    var updated =
        elementService
            .updateEntityType(
                ontologyId, legacy, new UpdateEntityTypeRequest(" Pump ", "새 설명", null, null))
            .entityType();

    assertThat(updated.type()).isEqualTo(" Pump ");
    assertThat(updated.description()).isEqualTo("새 설명");
  }

  @Test
  void 옛_속성_이름은_그대로_보내면_두고_새_이름으로는_바꿀_수_있다_WD_2070() {
    long sensor = typeId("Sensor");
    addProperty(sensor, "p");
    long legacy =
        inTenantFixture(
            () ->
                elementRepository.insertProperty(
                    sensor, new CreatePropertyRequest(" p ", "d", "text", null)));

    var kept = updateProperty(sensor, legacy, " p ", "새 설명");
    assertThat(kept.name()).isEqualTo(" p ");
    assertThat(kept.description()).isEqualTo("새 설명");

    assertThat(updateProperty(sensor, legacy, "p2", null).name()).isEqualTo("p2");
  }

  @Test
  void 옛_관계_이름은_그대로_보내면_두고_새_이름으로는_바꿀_수_있다_WD_2070() {
    addRelation("HAS");
    long legacy =
        inTenantFixture(
            () ->
                elementRepository.insertRelation(
                    ontologyId,
                    new CreateRelationRequest(typeId("Sensor"), " HAS ", typeId("Building"), "d")));

    var kept = updateRelation(legacy, " HAS ", "새 설명");
    assertThat(kept.relation()).isEqualTo(" HAS ");
    assertThat(kept.description()).isEqualTo("새 설명");

    assertThat(updateRelation(legacy, "HAD", null).relation()).isEqualTo("HAD");
  }

  @Test
  void 옛_도메인은_그대로_보내면_두고_새_이름으로는_바꿀_수_있다_WD_2070() {
    String twin = "옛 도메인-" + System.nanoTime();
    create(twin, List.of(), List.of());
    String legacy = " " + twin + " ";
    inTenantFixture(() -> elementRepository.updateDomain(ontologyId, legacy));

    patchDomain(legacy);
    assertThat(domain()).isEqualTo(legacy);

    patchDomain(twin + "-새");
    assertThat(domain()).isEqualTo(twin + "-새");
  }

  // 화면은 기준값(expected)으로 저장된 이름을 그대로 보낸다 — 공백이 든 옛 값이 편집 충돌로 오판되면 안 된다.
  @Test
  void 옛_이름을_기준값과_함께_그대로_보내면_충돌_없이_설명을_고친다_WD_2070() {
    long sensor = typeId("Sensor");
    long legacy =
        inTenantFixture(
            () ->
                elementRepository.insertProperty(
                    sensor, new CreatePropertyRequest(" p ", "d", "text", null)));

    var kept =
        elementService
            .updateProperty(
                ontologyId,
                sensor,
                legacy,
                new UpdatePropertyRequest(
                    " p ",
                    "새 설명",
                    null,
                    null,
                    new UpdatePropertyRequest.Expected(" p ", "d", null, null)))
            .property();

    assertThat(kept.name()).isEqualTo(" p ");
    assertThat(kept.description()).isEqualTo("새 설명");

    String legacyDomain = " 옛 기준값-" + System.nanoTime() + " ";
    inTenantFixture(() -> elementRepository.updateDomain(ontologyId, legacyDomain));

    elementService.patchDomain(
        ontologyId,
        new PatchOntologyRequest(legacyDomain, new PatchOntologyRequest.Expected(legacyDomain)));

    assertThat(domain()).isEqualTo(legacyDomain);
  }

  // ── 픽스처 ─────────────────────────────────────────────────────────────

  private long create(
      String domain,
      List<OntologyResponse.EntityType> types,
      List<OntologyResponse.Triple> relations) {
    long id =
        ontologyService.createOntology(
            new CreateOntologyRequest(domain, types, relations, "draft"));
    extraOntologyIds.add(id);
    return id;
  }

  private static OntologyResponse.EntityType type(String name, String... propertyNames) {
    var properties =
        List.of(propertyNames).stream()
            .map(p -> new OntologyResponse.Property(p, "d", "text", null))
            .toList();
    return new OntologyResponse.EntityType(name, "d", "n", "exact", properties);
  }

  private String domain() {
    return ontologyRepository.findById(ontologyId).domain();
  }

  private void patchDomain(String domain) {
    elementService.patchDomain(ontologyId, new PatchOntologyRequest(domain));
  }

  private OntologyResponse.Property addProperty(long entityTypeId, String name) {
    return elementService
        .addProperty(ontologyId, entityTypeId, new CreatePropertyRequest(name, "d", "text", null))
        .property();
  }

  private OntologyResponse.Property updateProperty(
      long entityTypeId, long propertyId, String name, String description) {
    return elementService
        .updateProperty(
            ontologyId,
            entityTypeId,
            propertyId,
            new UpdatePropertyRequest(name, description, null, null))
        .property();
  }

  private OntologyResponse.Triple addRelation(String relation) {
    return elementService
        .addRelation(
            ontologyId,
            new CreateRelationRequest(typeId("Sensor"), relation, typeId("Building"), "d"))
        .relation();
  }

  private OntologyResponse.Triple updateRelation(
      long relationId, String relation, String description) {
    return elementService
        .updateRelation(ontologyId, relationId, new UpdateRelationRequest(relation, description))
        .relation();
  }
}
