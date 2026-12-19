package com.smartfirehub.ontology.element;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.MappingSpec.EntityMapping;
import com.smartfirehub.mapping.dto.MappingSpec.PropertyMapping;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import tools.jackson.databind.ObjectMapper;

// WD-1646: 엔티티 타입 삭제·이름 바꾸기가 ai-agent(Neo4j 노드)를 부르는지, 실패 시 PG 가 그대로인지 검증한다.
class EntityTypeGraphSyncTest extends OntologyElementTestSupport {

  // 감사 기록 검증은 기반(IntegrationTestBase)의 auditLogServiceSpy 로 한다 — 같은 타입을 다시 목으로 두면 spy 가드가 막는다.
  @Autowired private ObjectMapper objectMapper;

  // 매핑 시나리오용 — 만든 사용자·데이터셋을 정리 때 지우려고 들고 있는다.
  private Long userId;
  private Long mappedDatasetId;

  @BeforeEach
  void authenticate() {
    // 감사 기록은 인증된 사용자(테스트가 만든 사용자)가 있어야 남는다.
    userId = TenantRlsTestSupport.insertUser(dsl, "wd1646-audit");
    SecurityContextHolder.getContext()
        .setAuthentication(
            new UsernamePasswordAuthenticationToken(userId, null, java.util.List.of()));
  }

  @AfterEach
  void clearAuth() {
    SecurityContextHolder.clearContext();
    // 매핑 행은 온톨로지 FK CASCADE 로 지워지지만 데이터셋 행은 남으므로 직접 지운다.
    if (mappedDatasetId != null) {
      Long id = mappedDatasetId;
      mappedDatasetId = null;
      inTenantFixture(
          () -> {
            dsl.deleteFrom(table(name("dataset_mapping")))
                .where(field(name("dataset_id"), Long.class).eq(id))
                .execute();
            dsl.deleteFrom(table(name("dataset")))
                .where(field(name("id"), Long.class).eq(id))
                .execute();
          });
    }
  }

  private boolean typeExists(String type) {
    return ontologyRepository.findById(ontologyId).entities().stream()
        .anyMatch(e -> e.type().equals(type));
  }

  @Test
  void 삭제하면_그래프_노드를_한_번_지우고_건수를_응답과_감사에_싣는다() {
    long id = typeId("Sensor");
    when(graphMutationClient.deleteEntityTypeNodes(ontologyId, id)).thenReturn(3);

    var result = elementService.deleteEntityType(ontologyId, id);

    assertThat(result.deletedNodeCount()).isEqualTo(3);
    verify(graphMutationClient).deleteEntityTypeNodes(ontologyId, id);
    verify(auditLogServiceSpy)
        .log(
            any(),
            anyString(),
            eq("ONTOLOGY_TYPE_DELETE"),
            eq("ontology"),
            anyString(),
            contains("엔티티 타입 삭제 — Sensor (참조 관계 1건 함께 삭제, 그래프 노드 3건 함께 삭제)"),
            any(),
            any(),
            anyString(),
            any(),
            any());
    assertThat(typeExists("Sensor")).isFalse();
  }

  @Test
  void 적재_노드가_없으면_0건으로_성공한다() {
    var result = elementService.deleteEntityType(ontologyId, typeId("Sensor"));
    assertThat(result.deletedNodeCount()).isZero();
  }

  @Test
  void 삭제_중_ai_agent가_실패하면_예외가_전파되고_타입은_그대로다() {
    long id = typeId("Sensor");
    when(graphMutationClient.deleteEntityTypeNodes(anyLong(), anyLong()))
        .thenThrow(new ExternalServiceException("실패"));

    assertThatThrownBy(() -> elementService.deleteEntityType(ontologyId, id))
        .isInstanceOf(ExternalServiceException.class);

    assertThat(typeExists("Sensor")).isTrue();
  }

  @Test
  void 최소_1개_검사에_걸리면_클라이언트를_부르지_않는다() {
    elementService.deleteEntityType(ontologyId, typeId("Sensor"));
    ontologyService.changeStatus(ontologyId, "active");
    org.mockito.Mockito.clearInvocations(graphMutationClient);

    assertThatThrownBy(() -> elementService.deleteEntityType(ontologyId, typeId("Building")))
        .isInstanceOf(IllegalArgumentException.class);

    verify(graphMutationClient, never()).deleteEntityTypeNodes(anyLong(), anyLong());
  }

  @Test
  void 매핑이_쓰는_타입은_409로_막히고_그래프_노드를_지우지_않는다() throws Exception {
    // 데이터셋·매핑 행을 직접 넣는다 — 여기서 보는 것은 "매핑이 쓰면 삭제 전에 막혀 그래프를 건드리지 않는다"뿐이다.
    MappingSpec spec =
        new MappingSpec(
            List.of(new EntityMapping("Sensor", "sensor_id", List.<PropertyMapping>of())),
            List.of());
    String specJson = objectMapper.writeValueAsString(spec);
    mappedDatasetId =
        inTenantFixture(
            () -> {
              long dsId =
                  dsl.insertInto(table(name("dataset")))
                      .set(field(name("name"), String.class), "wd1646-" + System.nanoTime())
                      .set(field(name("table_name"), String.class), "wd1646_" + System.nanoTime())
                      .set(field(name("storage_type"), String.class), "TABLE")
                      .set(field(name("origin_type"), String.class), "SOURCE")
                      .set(field(name("created_by"), Long.class), userId)
                      .returning(field(name("id"), Long.class))
                      .fetchOne()
                      .get(field(name("id"), Long.class));
              dsl.insertInto(table(name("dataset_mapping")))
                  .set(field(name("dataset_id"), Long.class), dsId)
                  .set(field(name("ontology_id"), Long.class), ontologyId)
                  .set(field(name("spec"), JSONB.class), JSONB.valueOf(specJson))
                  .set(field(name("status"), String.class), "draft")
                  .execute();
              return dsId;
            });

    assertThatThrownBy(() -> elementService.deleteEntityType(ontologyId, typeId("Sensor")))
        .isInstanceOfSatisfying(
            CodedApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT));

    verify(graphMutationClient, never()).deleteEntityTypeNodes(anyLong(), anyLong());
    assertThat(typeExists("Sensor")).isTrue();
  }

  @Test
  void 이름을_바꾸면_그래프_노드_type을_한_번_맞춘다() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Detector", null, null, null));

    // 정방향은 무조건 쓰기(expectedType null) — 예전에 어긋난 노드도 함께 맞춘다(리뷰 후속).
    verify(graphMutationClient).renameEntityTypeNodes(ontologyId, id, null, "Detector");
  }

  @Test
  void 설명만_바꾸거나_같은_이름을_다시_보내면_호출하지_않는다() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest(null, "새 설명", null, null));
    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Sensor", null, null, null));

    verify(graphMutationClient, never())
        .renameEntityTypeNodes(anyLong(), anyLong(), any(), anyString());
  }

  // 원격 이름 바꾸기가 Neo4j 에 적용된 뒤 응답만 실패했을 수도 있으므로, 롤백되면 노드 type 을 옛 이름으로 되돌리는 보상을 한 번
  // 더 부른다(PG 와 그래프가 어긋난 채 남지 않게).
  @Test
  void 이름_바꾸기_중_ai_agent가_실패하면_이름은_그대로고_그래프를_옛_이름으로_되돌린다() {
    long id = typeId("Sensor");
    when(graphMutationClient.renameEntityTypeNodes(anyLong(), anyLong(), isNull(), eq("Detector")))
        .thenThrow(new ExternalServiceException("실패"));

    assertThatThrownBy(
            () ->
                elementService.updateEntityType(
                    ontologyId, id, new UpdateEntityTypeRequest("Detector", null, null, null)))
        .isInstanceOf(ExternalServiceException.class);

    assertThat(typeExists("Sensor")).isTrue();
    assertThat(typeExists("Detector")).isFalse();
    // 보상은 조건부 — 노드가 아직 이번 새 이름(Detector)일 때만 옛 이름(Sensor)으로 되돌린다.
    verify(graphMutationClient).renameEntityTypeNodes(ontologyId, id, "Detector", "Sensor");
  }

  // 이름 바꾸기가 성공해 커밋되면 보상은 돌지 않는다.
  @Test
  void 이름_바꾸기가_커밋되면_되돌리기를_부르지_않는다() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Detector", null, null, null));

    verify(graphMutationClient, never())
        .renameEntityTypeNodes(ontologyId, id, "Detector", "Sensor");
  }
}
