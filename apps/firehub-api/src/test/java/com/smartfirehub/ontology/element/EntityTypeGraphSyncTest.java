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
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.platformdb.OutboxWakeupChannel;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.MappingSpec.EntityMapping;
import com.smartfirehub.mapping.dto.MappingSpec.PropertyMapping;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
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

// WD-1670: 엔티티 타입 삭제·이름 바꾸기는 그래프(ai-agent·Neo4j)를 직접 부르지 않고, 같은 PG 트랜잭션에서 그래프 반영 작업 행
// (graph_sync_job)만 적는다 — 커밋되면 워커를 깨우고(afterCommit), 롤백되면 행도 신호도 없다.
class EntityTypeGraphSyncTest extends OntologyElementTestSupport {

  // 감사 기록 검증은 기반(IntegrationTestBase)의 auditLogServiceSpy 로 한다 — 같은 타입을 다시 목으로 두면 spy 가드가 막는다.
  @Autowired private ObjectMapper objectMapper;

  // 워커 깨우기 신호 — 실제 구현에 위임하는 spy 라 NOTIFY 는 그대로 나가고, 호출 여부만 센다.
  @MockitoSpyBean private OutboxWakeupChannel wakeupChannel;

  // 매핑 시나리오용 — 만든 사용자·데이터셋을 정리 때 지우려고 들고 있는다.
  private Long userId;
  private Long mappedDatasetId;

  @BeforeEach
  void authenticate() {
    // 감사 기록은 인증된 사용자(테스트가 만든 사용자)가 있어야 남는다. 작업 행의 요청자 id 도 여기서 읽는다.
    userId = TenantRlsTestSupport.insertUser(dsl, "wd1670-audit");
    SecurityContextHolder.getContext()
        .setAuthentication(
            new UsernamePasswordAuthenticationToken(userId, null, java.util.List.of()));
  }

  @AfterEach
  void clearAuth() {
    SecurityContextHolder.clearContext();
    // 매핑 행은 온톨로지 FK CASCADE 로 지워지지만 데이터셋 행은 남으므로 직접 지운다.
    // (작업 행은 ontology_id FK CASCADE 로 픽스처 온톨로지와 함께 지워진다.)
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

  // 이 온톨로지의 작업 행 전부(생성 순). 검증용 조회라 픽스처 구간에서 읽는다 — 프로덕션 호출은 이 밖에서 한다.
  private List<Map<String, Object>> jobRows() {
    return inTenantFixture(
        () ->
            dsl.fetch(
                    "select entity_type_id, status, generation, attempt_count, requested_by_user_id"
                        + " from graph_sync_job where ontology_id = ? order by id",
                    ontologyId)
                .intoMaps());
  }

  @Test
  void 이름을_바꾸면_같은_트랜잭션에_작업_행이_생긴다() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Detector", null, null, null));

    assertThat(typeExists("Detector")).isTrue();
    List<Map<String, Object>> rows = jobRows();
    assertThat(rows).hasSize(1);
    Map<String, Object> row = rows.get(0);
    assertThat(((Number) row.get("entity_type_id")).longValue()).isEqualTo(id);
    assertThat(row.get("status")).isEqualTo("PENDING");
    assertThat(((Number) row.get("generation")).longValue()).isEqualTo(1L);
    assertThat(((Number) row.get("attempt_count")).intValue()).isZero();
    assertThat(((Number) row.get("requested_by_user_id")).longValue()).isEqualTo(userId);
    // 커밋된 뒤 워커를 한 번 깨운다.
    verify(wakeupChannel, times(1)).publish();
  }

  @Test
  void 타입을_지우면_작업_행이_생기고_deletedNodeCount_는_null() {
    long id = typeId("Sensor");

    var result = elementService.deleteEntityType(ontologyId, id);

    assertThat(result.deletedNodeCount()).isNull();
    assertThat(result.deletedRelationIds()).hasSize(1);
    assertThat(typeExists("Sensor")).isFalse();
    List<Map<String, Object>> rows = jobRows();
    assertThat(rows).hasSize(1);
    assertThat(((Number) rows.get(0).get("entity_type_id")).longValue()).isEqualTo(id);
    assertThat(rows.get(0).get("status")).isEqualTo("PENDING");
    verify(wakeupChannel, times(1)).publish();
  }

  @Test
  void 설명만_바꾸거나_같은_이름이면_작업_행이_없다() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest(null, "새 설명", null, null));
    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Sensor", null, null, null));

    assertThat(jobRows()).isEmpty();
    verify(wakeupChannel, never()).publish();
  }

  @Test
  void 최소_1개_검사에_걸리면_작업_행이_없다() {
    // active 에서는 마지막 타입을 못 지운다 — draft 로 Sensor 를 먼저 지우고(작업 행 1건) active 로 올린 뒤 Building 삭제를 시도한다.
    long sensorId = typeId("Sensor");
    elementService.deleteEntityType(ontologyId, sensorId);
    ontologyService.changeStatus(ontologyId, "active");
    long buildingId = typeId("Building");
    org.mockito.Mockito.clearInvocations(wakeupChannel);

    assertThatThrownBy(() -> elementService.deleteEntityType(ontologyId, buildingId))
        .isInstanceOf(IllegalArgumentException.class);

    // 거절된 요청은 Building 의 행을 남기지 않고(Sensor 삭제의 행만 남는다), 신호도 보내지 않는다.
    assertThat(jobRows()).hasSize(1);
    assertThat(((Number) jobRows().get(0).get("entity_type_id")).longValue())
        .as("남은 행은 지운 Sensor 의 것이고 Building 의 것이 아니다")
        .isEqualTo(sensorId)
        .isNotEqualTo(buildingId);
    verify(wakeupChannel, never()).publish();
  }

  @Test
  void 매핑이_쓰는_타입_409_면_작업_행이_없다() throws Exception {
    // 데이터셋·매핑 행을 직접 넣는다 — 여기서 보는 것은 "매핑이 쓰면 삭제가 막히고 트랜잭션이 롤백돼 행도 신호도 없다"뿐이다.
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
                      .set(field(name("name"), String.class), "wd1670-" + System.nanoTime())
                      .set(field(name("table_name"), String.class), "wd1670_" + System.nanoTime())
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

    assertThat(typeExists("Sensor")).isTrue();
    assertThat(jobRows()).isEmpty();
    verify(wakeupChannel, never()).publish();
  }

  @Test
  void 이름을_연달아_바꾸면_행은_하나이고_세대가_오른다() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Detector", null, null, null));
    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Probe", null, null, null));

    List<Map<String, Object>> rows = jobRows();
    assertThat(rows).hasSize(1);
    assertThat(((Number) rows.get(0).get("generation")).longValue()).isEqualTo(2L);
    assertThat(rows.get(0).get("status")).isEqualTo("PENDING");
  }

  @Test
  void 바꾼_직후_지우면_행_하나가_대기로() {
    long id = typeId("Sensor");

    elementService.updateEntityType(
        ontologyId, id, new UpdateEntityTypeRequest("Detector", null, null, null));
    elementService.deleteEntityType(ontologyId, id);

    List<Map<String, Object>> rows = jobRows();
    assertThat(rows).hasSize(1);
    assertThat(((Number) rows.get(0).get("entity_type_id")).longValue()).isEqualTo(id);
    assertThat(rows.get(0).get("status")).isEqualTo("PENDING");
    assertThat(((Number) rows.get(0).get("generation")).longValue()).isEqualTo(2L);
  }

  @Test
  void 삭제_감사_문구() {
    elementService.deleteEntityType(ontologyId, typeId("Sensor"));

    verify(auditLogServiceSpy)
        .log(
            any(),
            anyString(),
            eq("ONTOLOGY_TYPE_DELETE"),
            eq("ontology"),
            anyString(),
            contains("엔티티 타입 삭제 — Sensor (참조 관계 1건 함께 삭제, 그래프 노드는 뒤에서 정리)"),
            any(),
            any(),
            anyString(),
            any(),
            any());
  }

  // 서비스가 그래프 클라이언트를 더는 부르지 않는다 — ai-agent 가 꺼져(클라이언트가 던져) 있어도 편집은 성공하고 작업 행만 남는다.
  @Test
  void ai_agent_가_꺼져도_편집은_성공한다() {
    doThrow(new ExternalServiceException("ai-agent 다운"))
        .when(graphMutationClient)
        .syncEntityTypeNodes(anyLong(), anyLong(), anyLong(), anyLong());

    elementService.updateEntityType(
        ontologyId, typeId("Sensor"), new UpdateEntityTypeRequest("Detector", null, null, null));
    elementService.deleteEntityType(ontologyId, typeId("Building"));

    assertThat(typeExists("Detector")).isTrue();
    assertThat(typeExists("Building")).isFalse();
    assertThat(jobRows()).hasSize(2);
    verifyNoInteractions(graphMutationClient);
  }

  // 요청 주체가 없으면(SecurityContext 비어 있음) 던지지 않고 null 로 적는다 — 워커가 그 행을 실패로 기록한다.
  @Test
  void 인증_주체가_없어도_작업_행은_요청자_null_로_적힌다() {
    SecurityContextHolder.clearContext();

    elementService.updateEntityType(
        ontologyId, typeId("Sensor"), new UpdateEntityTypeRequest("Detector", null, null, null));

    List<Map<String, Object>> rows = jobRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("requested_by_user_id")).isNull();
  }
}
