package com.smartfirehub.ontology.element;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.PatchOntologyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateRelationRequest;
import com.smartfirehub.support.ConcurrentCalls;
import com.smartfirehub.support.OntologyTestSupport;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;

// WD-1671 — 타입·속성·관계 수정에 칸 단위 기준값(expected)을 실어 같은 칸 동시 편집을 409 EDIT_CONFLICT 로 막는다.
// 요청한 칸 ∩ expected 가 있는 칸만 지금 값과 비교하고, 기준값이 없으면 예전처럼 저장한다(하위 호환).
class ElementEditConflictTest extends OntologyElementTestSupport {

  private OntologyResponse.EntityType sensor() {
    return ontologyRepository.findById(ontologyId).entities().stream()
        .filter(e -> e.type().equals("Sensor"))
        .findFirst()
        .orElseThrow();
  }

  private String sensorDescription() {
    return sensor().description();
  }

  @Test
  void 타입_설명의_기준값이_지금_값과_다르면_409이고_값은_그대로다() {
    long id = typeId("Sensor");

    assertThatThrownBy(
            () ->
                elementService.updateEntityType(
                    ontologyId,
                    id,
                    new UpdateEntityTypeRequest(
                        null,
                        "내 설명",
                        null,
                        null,
                        new UpdateEntityTypeRequest.Expected(null, "낡은 설명", null, null))))
        .isInstanceOf(EditConflictException.class)
        .hasMessage("다른 사용자가 이 엔티티 타입을(를) 먼저 수정했습니다. 다시 불러온 뒤 저장하세요.");
    assertThat(sensorDescription()).isEqualTo("센서");
  }

  @Test
  void 기준값이_지금_값과_같으면_저장된다() {
    elementService.updateEntityType(
        ontologyId,
        typeId("Sensor"),
        new UpdateEntityTypeRequest(
            null,
            "내 설명",
            null,
            null,
            new UpdateEntityTypeRequest.Expected(null, "센서", null, null)));

    assertThat(sensorDescription()).isEqualTo("내 설명");
  }

  // 요청하지 않은 칸의 기준값은 낡아도 비교하지 않는다 — 서로 다른 칸을 고친 두 저장은 충돌이 아니다.
  @Test
  void 요청하지_않은_칸의_낡은_기준값은_충돌이_아니다() {
    elementService.updateEntityType(
        ontologyId,
        typeId("Sensor"),
        new UpdateEntityTypeRequest(
            null,
            "내 설명",
            null,
            null,
            new UpdateEntityTypeRequest.Expected(null, null, "낡은 표기", null)));

    assertThat(sensorDescription()).isEqualTo("내 설명");
  }

  // null 과 "" 는 같은 「없음」이다 — 현재 unit 이 null 이고 기준값이 "" 여도 충돌이 아니다.
  @Test
  void 속성_단위는_null과_빈_문자열을_같게_본다() {
    long sensorId = typeId("Sensor");
    long propertyId =
        elementService
            .addProperty(
                ontologyId, sensorId, new CreatePropertyRequest("model", "모델", "text", null))
            .property()
            .id();

    elementService.updateProperty(
        ontologyId,
        sensorId,
        propertyId,
        new UpdatePropertyRequest(
            null, null, null, "m", new UpdatePropertyRequest.Expected(null, null, null, "")));

    assertThat(sensor().properties())
        .filteredOn(p -> p.name().equals("model"))
        .extracting(OntologyResponse.Property::unit)
        .containsExactly("m");
  }

  @Test
  void 속성_설명의_기준값이_다르면_409이다() {
    long sensorId = typeId("Sensor");
    long propertyId =
        elementService
            .addProperty(
                ontologyId, sensorId, new CreatePropertyRequest("model", "모델", "text", null))
            .property()
            .id();

    assertThatThrownBy(
            () ->
                elementService.updateProperty(
                    ontologyId,
                    sensorId,
                    propertyId,
                    new UpdatePropertyRequest(
                        null,
                        "내 설명",
                        null,
                        null,
                        new UpdatePropertyRequest.Expected(null, "낡은 설명", null, null))))
        .isInstanceOf(EditConflictException.class)
        .hasMessage("다른 사용자가 이 속성을(를) 먼저 수정했습니다. 다시 불러온 뒤 저장하세요.");
    // 409 면 저장되지 않아 DB 의 속성 설명은 그대로다.
    assertThat(sensor().properties())
        .filteredOn(p -> p.name().equals("model"))
        .extracting(OntologyResponse.Property::description)
        .containsExactly("모델");
  }

  @Test
  void 관계_설명의_기준값이_다르면_409이다() {
    long relationId = ontologyRepository.findById(ontologyId).relations().get(0).id();

    assertThatThrownBy(
            () ->
                elementService.updateRelation(
                    ontologyId,
                    relationId,
                    new UpdateRelationRequest(
                        null, "내 설명", new UpdateRelationRequest.Expected(null, "낡은 설명"))))
        .isInstanceOf(EditConflictException.class)
        .hasMessage("다른 사용자가 이 관계을(를) 먼저 수정했습니다. 다시 불러온 뒤 저장하세요.");
    assertThat(ontologyRepository.findById(ontologyId).relations().get(0).description())
        .isEqualTo("설치 위치");
  }

  // 기준값을 보내지 않는 호출자(AI 도구·덮어쓰기 재전송)는 예전처럼 저장된다.
  @Test
  void 기준값이_없는_요청은_예전처럼_저장된다() {
    elementService.updateEntityType(
        ontologyId, typeId("Sensor"), new UpdateEntityTypeRequest(null, "덮어쓴 설명", null, null));

    assertThat(sensorDescription()).isEqualTo("덮어쓴 설명");
  }

  // 같은 칸을 같은 기준값으로 동시에 저장하면 행 잠금 덕에 하나만 성공하고 나머지는 409 다.
  @Test
  void 같은_칸_동시_저장은_하나만_성공한다() throws Exception {
    long id = typeId("Sensor");

    Set<String> sent = ConcurrentHashMap.newKeySet();
    List<Throwable> results =
        ConcurrentCalls.run(
            2,
            DEFAULT_TEST_TENANT_ID,
            () -> {
              String mine = "동시 " + Thread.currentThread().getId();
              sent.add(mine);
              elementService.updateEntityType(
                  ontologyId,
                  id,
                  new UpdateEntityTypeRequest(
                      null,
                      mine,
                      null,
                      null,
                      new UpdateEntityTypeRequest.Expected(null, "센서", null, null)));
            });

    assertThat(results.stream().filter(Objects::isNull).count()).isEqualTo(1);
    assertThat(results.stream().filter(Objects::nonNull).toList())
        .hasSize(1)
        .allSatisfy(e -> assertThat(e).isInstanceOf(EditConflictException.class));
    // DB 에는 이긴 쪽이 보낸 값이 남는다(진 쪽 값도, 원래 값도 아니다).
    assertThat(sent).hasSize(2).contains(sensorDescription());
  }

  private String currentDomain() {
    return ontologyRepository.findById(ontologyId).domain();
  }

  // WD-1716 — 도메인 PATCH 도 기준값이 지금 값과 다르면 409 이고 도메인은 그대로다.
  @Test
  void 도메인_기준값이_지금_값과_다르면_409이고_값은_그대로다() {
    String before = currentDomain();

    assertThatThrownBy(
            () ->
                elementService.patchDomain(
                    ontologyId,
                    new PatchOntologyRequest("A값", new PatchOntologyRequest.Expected("낡은 도메인"))))
        .isInstanceOf(EditConflictException.class)
        .hasMessage("다른 사용자가 이 도메인을(를) 먼저 수정했습니다. 다시 불러온 뒤 저장하세요.");
    assertThat(currentDomain()).isEqualTo(before);
  }

  @Test
  void 도메인_기준값이_지금_값과_같으면_저장된다() {
    elementService.patchDomain(
        ontologyId,
        new PatchOntologyRequest("A값", new PatchOntologyRequest.Expected(currentDomain())));

    assertThat(currentDomain()).isEqualTo("A값");
  }

  // 기준값이 없는 요청(AI·덮어쓰기 재전송)은 예전처럼 저장된다(하위 호환).
  @Test
  void 도메인_기준값이_없으면_예전처럼_저장된다() {
    elementService.patchDomain(ontologyId, new PatchOntologyRequest("B값"));

    assertThat(currentDomain()).isEqualTo("B값");
  }

  // 기준값이 지금 값과 같아 충돌이 아니면, 새 값이 다른 온톨로지의 도메인과 겹치는 것은 기존 중복 검사(IllegalStateException)가 막는다.
  @Test
  void 도메인_기준값이_같아도_다른_온톨로지_도메인과_겹치면_충돌이_아니라_중복으로_거부된다() {
    long otherId =
        OntologyTestSupport.createWithStatus(
            ontologyService, "충돌도메인-" + System.nanoTime(), "active");
    try {
      String otherDomain = ontologyRepository.findById(otherId).domain();
      String before = currentDomain();

      assertThatThrownBy(
              () ->
                  elementService.patchDomain(
                      ontologyId,
                      new PatchOntologyRequest(
                          otherDomain, new PatchOntologyRequest.Expected(before))))
          .isInstanceOf(IllegalStateException.class)
          .isNotInstanceOf(EditConflictException.class);
      assertThat(currentDomain()).isEqualTo(before);
    } finally {
      OntologyTestSupport.deleteRowAsDefaultTenant(tx, dsl, otherId);
    }
  }

  // 같은 기준값으로 두 세션이 동시에 저장하면 행 잠금 덕에 하나만 성공한다.
  @Test
  void 도메인_같은_기준값_동시_저장은_하나만_성공한다() throws Exception {
    String base = currentDomain();
    Set<String> sent = ConcurrentHashMap.newKeySet();
    List<Throwable> results =
        ConcurrentCalls.run(
            2,
            DEFAULT_TEST_TENANT_ID,
            () -> {
              String mine = "동시도메인" + Thread.currentThread().getId();
              sent.add(mine);
              elementService.patchDomain(
                  ontologyId,
                  new PatchOntologyRequest(mine, new PatchOntologyRequest.Expected(base)));
            });

    assertThat(results.stream().filter(Objects::isNull).count()).isEqualTo(1);
    assertThat(results.stream().filter(Objects::nonNull).toList())
        .hasSize(1)
        .allSatisfy(e -> assertThat(e).isInstanceOf(EditConflictException.class));
    assertThat(sent).hasSize(2).contains(currentDomain());
  }
}
