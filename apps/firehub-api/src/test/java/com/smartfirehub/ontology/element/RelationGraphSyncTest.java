package com.smartfirehub.ontology.element;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.platformdb.OutboxWakeupChannel;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.MappingSpec.EntityMapping;
import com.smartfirehub.mapping.dto.MappingSpec.PropertyMapping;
import com.smartfirehub.mapping.dto.MappingSpec.RelationMapping;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateRelationRequest;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Map;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.ObjectMapper;

// WD-1673: 관계 수정(이름 변경)·삭제도 그래프를 직접 부르지 않고, 같은 PG 트랜잭션에서 kind=RELATION 작업 행만 적는다.
// 행에는 편집 시점의 옛 이름·끝점 타입 id 를 함께 적는다 — 관계가 이미 사라져도 ai-agent 가 옛 간선을 찾아야 하기 때문이다.
class RelationGraphSyncTest extends OntologyElementTestSupport {

  @Autowired private ObjectMapper objectMapper;

  // 워커 깨우기 신호 — 실제 구현에 위임하는 spy 라 호출 여부만 센다.
  @MockitoSpyBean private OutboxWakeupChannel wakeupChannel;

  private Long userId;
  private Long mappedDatasetId;

  @BeforeEach
  void authenticate() {
    userId = TenantRlsTestSupport.insertUser(dsl, "wd1673-rel");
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

  // 픽스처의 Sensor -[INSTALLED_IN]-> Building 관계 id.
  private long seededRelationId() {
    return ontologyRepository.findById(ontologyId).relations().stream()
        .filter(r -> r.relation().equals("INSTALLED_IN"))
        .findFirst()
        .orElseThrow()
        .id();
  }

  private List<Map<String, Object>> relationJobs() {
    return inTenantFixture(
        () ->
            dsl.fetch(
                    "select kind, target_id, old_name, subject_type_id, object_type_id, status,"
                        + " generation from graph_sync_job where ontology_id = ? and kind ="
                        + " 'RELATION' order by id",
                    ontologyId)
                .intoMaps());
  }

  private void assertRow(Map<String, Object> row, long relId, String oldName, long generation) {
    assertThat(((Number) row.get("target_id")).longValue()).isEqualTo(relId);
    assertThat(row.get("old_name")).isEqualTo(oldName);
    assertThat(((Number) row.get("subject_type_id")).longValue()).isEqualTo(typeId("Sensor"));
    assertThat(((Number) row.get("object_type_id")).longValue()).isEqualTo(typeId("Building"));
    assertThat(row.get("status")).isEqualTo("PENDING");
    assertThat(((Number) row.get("generation")).longValue()).isEqualTo(generation);
  }

  @Test
  void 관계삭제_RELATION작업행이적힌다() {
    long relId = seededRelationId();

    elementService.deleteRelation(ontologyId, relId);

    List<Map<String, Object>> rows = relationJobs();
    assertThat(rows).hasSize(1);
    assertRow(rows.get(0), relId, "INSTALLED_IN", 1L);
    verify(wakeupChannel, times(1)).publish();
  }

  @Test
  void 관계이름변경_작업행이적힌다() {
    long relId = seededRelationId();

    elementService.updateRelation(ontologyId, relId, new UpdateRelationRequest("MOUNTED_IN", null));

    List<Map<String, Object>> rows = relationJobs();
    assertThat(rows).hasSize(1);
    assertRow(rows.get(0), relId, "INSTALLED_IN", 1L);
    verify(wakeupChannel, times(1)).publish();
  }

  @Test
  void 관계설명만변경_작업행없다() {
    long relId = seededRelationId();

    elementService.updateRelation(ontologyId, relId, new UpdateRelationRequest(null, "새 설명"));
    elementService.updateRelation(
        ontologyId, relId, new UpdateRelationRequest("INSTALLED_IN", "같은 이름"));

    assertThat(relationJobs()).isEmpty();
    verify(wakeupChannel, never()).publish();
  }

  @Test
  void 관계삭제가거절되면_작업행없다() throws Exception {
    // 매핑이 이 관계를 쓰면 409 — 트랜잭션이 롤백돼 행도 신호도 없다.
    MappingSpec spec =
        new MappingSpec(
            List.of(
                new EntityMapping("Sensor", "sensor_id", List.<PropertyMapping>of()),
                new EntityMapping("Building", "building_id", List.<PropertyMapping>of())),
            List.of(new RelationMapping(0, "INSTALLED_IN", 1)));
    String specJson = objectMapper.writeValueAsString(spec);
    mappedDatasetId =
        inTenantFixture(
            () -> {
              long dsId =
                  dsl.insertInto(table(name("dataset")))
                      .set(field(name("name"), String.class), "wd1673-" + System.nanoTime())
                      .set(field(name("table_name"), String.class), "wd1673_" + System.nanoTime())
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
    long relId = seededRelationId();

    assertThatThrownBy(() -> elementService.deleteRelation(ontologyId, relId))
        .isInstanceOfSatisfying(
            CodedApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT));

    assertThat(relationJobs()).isEmpty();
    verify(wakeupChannel, never()).publish();
  }

  @Test
  void 관계를두번이름변경해도_옛이름은처음이름() {
    long relId = seededRelationId();

    elementService.updateRelation(ontologyId, relId, new UpdateRelationRequest("MOUNTED_IN", null));
    elementService.updateRelation(ontologyId, relId, new UpdateRelationRequest("PLACED_IN", null));

    List<Map<String, Object>> rows = relationJobs();
    assertThat(rows).hasSize(1);
    assertRow(rows.get(0), relId, "INSTALLED_IN", 2L);
  }

  @Test
  void 엔티티타입작업과_관계작업은_공존한다() {
    long relId = seededRelationId();

    elementService.updateEntityType(
        ontologyId, typeId("Sensor"), new UpdateEntityTypeRequest("Detector", null, null, null));
    elementService.updateRelation(ontologyId, relId, new UpdateRelationRequest("MOUNTED_IN", null));

    List<Map<String, Object>> all =
        inTenantFixture(
            () ->
                dsl.fetch(
                        "select kind from graph_sync_job where ontology_id = ? order by id",
                        ontologyId)
                    .intoMaps());
    assertThat(all).extracting(m -> m.get("kind")).containsExactly("ENTITY_TYPE", "RELATION");
  }
}
