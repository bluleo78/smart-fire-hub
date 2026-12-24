package com.smartfirehub.mapping.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.SaveMappingRequest;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.repository.StoredMapping;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

// 매핑 conformance 검증 + save/get/activate 단위 테스트(리포지토리 mock).
class MappingServiceTest {

  private MappingRepository mappingRepository;
  private DatasetOntologyRepository bindingRepository;
  private OntologyRepository ontologyRepository;
  private DatasetColumnRepository columnRepository;
  private DatasetRepository datasetRepository;
  private MappingService service;

  private static final long DS = 5001L;
  private static final Instant SAVED_AT = Instant.parse("2026-12-24T01:02:03.123456Z");

  @BeforeEach
  void setUp() {
    mappingRepository = mock(MappingRepository.class);
    bindingRepository = mock(DatasetOntologyRepository.class);
    ontologyRepository = mock(OntologyRepository.class);
    columnRepository = mock(DatasetColumnRepository.class);
    datasetRepository = mock(DatasetRepository.class);
    service =
        new MappingService(
            mappingRepository,
            bindingRepository,
            ontologyRepository,
            columnRepository,
            datasetRepository,
            JsonMapper.builderWithJackson2Defaults().build(),
            org.mockito.Mockito.mock(
                com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester.class));

    // 기본 fixture: DS는 온톨로지 1에 바인딩, 온톨로지는 Incident/Building + OCCURRED_AT.
    // 속성은 dataType 축(number/date/text/미지정)별로 하나씩 두어 타입 conformance 검증을 커버한다.
    when(bindingRepository.findOntologyIdByDataset(DS)).thenReturn(Optional.of(1L));
    // WD-1329: 기본 fixture 의 데이터셋은 존재한다 — 잠금이 행을 잡는다(false 면 404).
    when(datasetRepository.lockForMappingWrite(DS)).thenReturn(true);
    // WD-1329: 잠그지 않는 존재 확인(findById)도 데이터셋이 있다고 답한다.
    when(datasetRepository.findById(DS)).thenReturn(Optional.of(mock(DatasetResponse.class)));
    // WD-1887: 저장은 쓴 뒤 다시 읽어 답한다 — upsert 한 값이 그대로 조회되게 한다.
    doAnswer(
            call -> {
              when(mappingRepository.findByDataset(DS))
                  .thenReturn(
                      Optional.of(
                          new StoredMapping(
                              call.getArgument(1),
                              call.getArgument(2),
                              call.getArgument(3),
                              SAVED_AT)));
              return null;
            })
        .when(mappingRepository)
        .upsert(eq(DS), anyLong(), anyString(), anyString(), any());
    // activate()가 상태 가드에서 조회하는 값 — 기본 fixture는 운영 중(active)으로 둔다.
    when(ontologyRepository.findStatusById(1L)).thenReturn("active");
    when(ontologyRepository.findById(1L))
        .thenReturn(
            new OntologyResponse(
                "화재조사",
                1,
                List.of(
                    new OntologyResponse.EntityType(
                        "Incident",
                        "사건",
                        "명명",
                        "exact",
                        List.of(
                            new OntologyResponse.Property("피해액", "d", "number", "원"),
                            new OntologyResponse.Property("발생일시", "d", "date", null),
                            new OntologyResponse.Property("비고", "d", "text", null),
                            new OntologyResponse.Property("미지정", "d", null, null)),
                        10L),
                    new OntologyResponse.EntityType(
                        "Building", "건물", "명명", "embedding", List.of(), 11L)),
                List.of(new OntologyResponse.Triple("Incident", "OCCURRED_AT", "Building", "d"))));
    // 컬럼도 타입 축별로: 문자열(id/bld/email), 숫자(loss), 날짜(at), 미지 타입(weird).
    when(columnRepository.findByDatasetId(DS))
        .thenReturn(
            List.of(
                col("id", "TEXT"),
                col("bld", "TEXT"),
                col("loss", "DECIMAL"),
                col("at", "TIMESTAMP"),
                col("email", "VARCHAR"),
                col("weird", "MONEY")));
  }

  private static DatasetColumnResponse col(String nm, String type) {
    return new DatasetColumnResponse(1L, nm, nm, type, null, true, false, null, 0, false);
  }

  // 단일 속성 매핑만 담은 최소 스펙(타입 검증 케이스용).
  private static MappingSpec specWithProperty(String column, String propertyName) {
    return new MappingSpec(
        List.of(
            new MappingSpec.EntityMapping(
                "Incident", "id", List.of(new MappingSpec.PropertyMapping(column, propertyName)))),
        List.of());
  }

  private static MappingSpec validSpec() {
    return new MappingSpec(
        List.of(
            new MappingSpec.EntityMapping(
                "Incident", "id", List.of(new MappingSpec.PropertyMapping("loss", "피해액"))),
            new MappingSpec.EntityMapping("Building", "bld", List.of())),
        List.of(new MappingSpec.RelationMapping(0, "OCCURRED_AT", 1)));
  }

  @Test
  void save_유효매핑은_draft로_저장하고_응답반환() {
    MappingResponse res = service.save(DS, SaveMappingRequest.of(validSpec()), 42L);
    assertThat(res.status()).isEqualTo("draft");
    assertThat(res.ontologyId()).isEqualTo(1L);
    verify(mappingRepository).upsert(eq(DS), eq(1L), anyString(), eq("draft"), eq(42L));
  }

  // WD-793 골든: 저장소로 넘어가는 spec JSON 원문(서비스가 직렬화한 문자열)을 글자 단위로 못 박는다. 저장소가 목이라 DB 가 정규화하지 않아 정확히
  // 비교된다.
  @Test
  void save_저장소로_넘기는_spec_JSON_원문이_고정이다() {
    service.save(DS, SaveMappingRequest.of(validSpec()), 42L);
    org.mockito.ArgumentCaptor<String> spec = org.mockito.ArgumentCaptor.forClass(String.class);
    verify(mappingRepository).upsert(eq(DS), eq(1L), spec.capture(), eq("draft"), eq(42L));
    assertThat(spec.getValue())
        .isEqualTo(
            "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[{\"column\":\"loss\",\"propertyName\":\"피해액\"}]},"
                + "{\"entityType\":\"Building\",\"nameColumn\":\"bld\",\"properties\":[]}],"
                + "\"relations\":[{\"subjectRef\":0,\"relation\":\"OCCURRED_AT\",\"objectRef\":1}]}");
  }

  // WD-129: 스키마를 읽기 전에 온톨로지 행을 공유 잠금해야 진행 중인 요소 이름 변경·삭제가 끝난 뒤의 스키마로 검증한다.
  // 순서가 뒤바뀌면(읽고 나서 잠금) 옛 스키마로 검증한 채 저장해 옛 이름이 남는다.
  @Test
  void save_스키마를_읽기_전에_온톨로지를_공유잠금한다() {
    service.save(DS, SaveMappingRequest.of(validSpec()), 42L);
    var order = inOrder(ontologyRepository);
    order.verify(ontologyRepository).lockForShare(1L);
    order.verify(ontologyRepository).findById(1L);
  }

  @Test
  void activate_스키마를_읽기_전에_온톨로지를_공유잠금한다() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Building\",\"nameColumn\":\"bld\",\"properties\":[]}],\"relations\":[]}",
                    "draft",
                    SAVED_AT)));
    service.activate(DS, null, 42L);
    var order = inOrder(ontologyRepository);
    order.verify(ontologyRepository).lockForShare(1L);
    order.verify(ontologyRepository).findById(1L);
  }

  // WD-186: 필드 목록을 읽기 전에 데이터셋 행을 잠가야 진행 중인 필드 이름 변경·삭제가 끝난 뒤의 필드 목록으로 검증한다.
  // 잠금 순서는 온톨로지 행 → 데이터셋 행이다(필드 변경 경로와 같은 순서 — 뒤바뀌면 교착 위험).
  @Test
  void save_필드_목록을_읽기_전에_온톨로지_다음_데이터셋을_잠근다() {
    service.save(DS, SaveMappingRequest.of(validSpec()), 42L);
    var order = inOrder(ontologyRepository, datasetRepository, columnRepository);
    order.verify(ontologyRepository).lockForShare(1L);
    order.verify(datasetRepository).lockForMappingWrite(DS);
    order.verify(columnRepository).findByDatasetId(DS);
  }

  @Test
  void activate_필드_목록을_읽기_전에_데이터셋을_잠근다() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Building\",\"nameColumn\":\"bld\",\"properties\":[]}],\"relations\":[]}",
                    "draft",
                    SAVED_AT)));
    service.activate(DS, null, 42L);
    var order = inOrder(ontologyRepository, datasetRepository, columnRepository);
    order.verify(ontologyRepository).lockForShare(1L);
    order.verify(datasetRepository).lockForMappingWrite(DS);
    order.verify(columnRepository).findByDatasetId(DS);
  }

  // WD-1329: 잠금이 대기하는 사이 데이터셋이 삭제·커밋되면 잠금이 0행이다 — 「바인딩되지 않음」 400 이 아니라 404 로 끝난다.
  @Test
  void save_잠금_뒤_데이터셋이_없으면_404() {
    when(datasetRepository.lockForMappingWrite(DS)).thenReturn(false);
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(validSpec()), 42L))
        .isInstanceOf(com.smartfirehub.dataset.exception.DatasetNotFoundException.class);
    verify(mappingRepository, never())
        .upsert(anyLong(), anyLong(), anyString(), anyString(), any());
  }

  @Test
  void save_미바인딩_데이터셋은_400() {
    when(bindingRepository.findOntologyIdByDataset(DS)).thenReturn(Optional.empty());
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(validSpec()), 42L))
        .isInstanceOf(IllegalArgumentException.class);
    verify(mappingRepository, never())
        .upsert(anyLong(), anyLong(), anyString(), anyString(), any());
  }

  @Test
  void save_온톨로지에_없는_엔티티타입은_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(new MappingSpec.EntityMapping("NoSuch", "id", List.of())), List.of());
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void save_데이터셋에_없는_nameColumn은_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(new MappingSpec.EntityMapping("Incident", "nope", List.of())), List.of());
    // WD-186: 내부 키(nameColumn) 대신 사용자 말(필드)과 어느 매핑 항목인지를 싣는다.
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("데이터셋에 없는 필드입니다: nope (Incident 이름)");
  }

  @Test
  void activate_데이터셋에_없는_속성_필드는_400이고_문구에_필드와_매핑_속성이_실린다() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[{\"column\":\"memo\",\"propertyName\":\"비고\"}]}],\"relations\":[]}",
                    "active",
                    SAVED_AT)));
    assertThatThrownBy(() -> service.activate(DS, null, 42L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("데이터셋에 없는 필드입니다: memo (Incident.비고)");
    verify(mappingRepository, never()).updateStatus(anyLong(), anyString(), any());
  }

  @Test
  void save_엔티티타입에_없는_속성은_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(
                new MappingSpec.EntityMapping(
                    "Incident", "id", List.of(new MappingSpec.PropertyMapping("loss", "없는속성")))),
            List.of());
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class);
  }

  // --- 엔티티 타입 중복 매핑 conformance (#408) ---

  @Test
  void save_동일엔티티타입_중복매핑은_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(
                new MappingSpec.EntityMapping("Incident", "id", List.of()),
                new MappingSpec.EntityMapping(
                    "Incident", "bld", List.of())), // 같은 타입, 다른 nameColumn
            List.of());
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("Incident");
    verify(mappingRepository, never())
        .upsert(anyLong(), anyLong(), anyString(), anyString(), any());
  }

  @Test
  void activate_동일엔티티타입_중복매핑은_400이고_상태전환없음() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[]},"
                        + "{\"entityType\":\"Incident\",\"nameColumn\":\"bld\",\"properties\":[]}],\"relations\":[]}",
                    "draft",
                    SAVED_AT)));
    assertThatThrownBy(() -> service.activate(DS, null, 44L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("Incident");
    verify(mappingRepository, never()).updateStatus(anyLong(), anyString(), any());
  }

  // --- 속성 dataType conformance (#324) ---

  @Test
  void save_number속성에_문자열컬럼_연결시_400_메시지에_엔티티_속성_컬럼_명시() {
    assertThatThrownBy(
            () -> service.save(DS, SaveMappingRequest.of(specWithProperty("email", "피해액")), 42L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("Incident")
        .hasMessageContaining("피해액")
        .hasMessageContaining("number")
        .hasMessageContaining("email")
        .hasMessageContaining("VARCHAR");
    verify(mappingRepository, never())
        .upsert(anyLong(), anyLong(), anyString(), anyString(), any());
  }

  @Test
  void save_date속성에_숫자컬럼_연결시_400() {
    assertThatThrownBy(
            () -> service.save(DS, SaveMappingRequest.of(specWithProperty("loss", "발생일시")), 42L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("발생일시");
  }

  @Test
  void save_number속성에_숫자컬럼은_통과() {
    assertThat(
            service.save(DS, SaveMappingRequest.of(specWithProperty("loss", "피해액")), 42L).status())
        .isEqualTo("draft");
  }

  @Test
  void save_date속성에_TIMESTAMP컬럼은_통과() {
    assertThat(
            service.save(DS, SaveMappingRequest.of(specWithProperty("at", "발생일시")), 42L).status())
        .isEqualTo("draft");
  }

  @Test
  void save_text속성에는_숫자컬럼도_통과() {
    // text는 어떤 값이든 문자열화해 담을 수 있으므로 제한하지 않는다.
    assertThat(
            service.save(DS, SaveMappingRequest.of(specWithProperty("loss", "비고")), 42L).status())
        .isEqualTo("draft");
  }

  @Test
  void save_dataType_미지정속성은_타입검사_생략() {
    assertThat(
            service.save(DS, SaveMappingRequest.of(specWithProperty("email", "미지정")), 42L).status())
        .isEqualTo("draft");
  }

  @Test
  void save_미지_컬럼타입은_판정보류하고_통과() {
    // 알 수 없는 컬럼 타입까지 문자열로 단정하면 정상 매핑을 거부할 수 있어 과소차단을 택했다.
    assertThat(
            service.save(DS, SaveMappingRequest.of(specWithProperty("weird", "피해액")), 42L).status())
        .isEqualTo("draft");
  }

  @Test
  void activate_속성타입_위반이면_400이고_상태전환없음() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\","
                        + "\"properties\":[{\"column\":\"email\",\"propertyName\":\"피해액\"}]}],\"relations\":[]}",
                    "draft",
                    SAVED_AT)));
    assertThatThrownBy(() -> service.activate(DS, null, 44L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("피해액");
    verify(mappingRepository, never()).updateStatus(anyLong(), anyString(), any());
  }

  @Test
  void save_허용되지않은_트리플은_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(
                new MappingSpec.EntityMapping("Incident", "id", List.of()),
                new MappingSpec.EntityMapping("Building", "bld", List.of())),
            List.of(
                new MappingSpec.RelationMapping(
                    1, "OCCURRED_AT", 0))); // Building-OCCURRED_AT->Incident 없음
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class);
  }

  // --- 관계 트리플 완전 중복 conformance (#501) ---

  @Test
  void save_동일트리플_중복관계매핑은_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(
                new MappingSpec.EntityMapping("Incident", "id", List.of()),
                new MappingSpec.EntityMapping("Building", "bld", List.of())),
            List.of(
                new MappingSpec.RelationMapping(0, "OCCURRED_AT", 1),
                new MappingSpec.RelationMapping(0, "OCCURRED_AT", 1))); // 완전 동일 트리플 2회
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("Incident")
        .hasMessageContaining("OCCURRED_AT")
        .hasMessageContaining("Building");
    verify(mappingRepository, never())
        .upsert(anyLong(), anyLong(), anyString(), anyString(), any());
  }

  @Test
  void activate_동일트리플_중복관계매핑은_400이고_상태전환없음() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[]},"
                        + "{\"entityType\":\"Building\",\"nameColumn\":\"bld\",\"properties\":[]}],"
                        + "\"relations\":[{\"subjectRef\":0,\"relation\":\"OCCURRED_AT\",\"objectRef\":1},"
                        + "{\"subjectRef\":0,\"relation\":\"OCCURRED_AT\",\"objectRef\":1}]}",
                    "draft",
                    SAVED_AT)));
    assertThatThrownBy(() -> service.activate(DS, null, 44L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("OCCURRED_AT");
    verify(mappingRepository, never()).updateStatus(anyLong(), anyString(), any());
  }

  @Test
  void save_relation_ref_범위밖이면_400() {
    MappingSpec bad =
        new MappingSpec(
            List.of(new MappingSpec.EntityMapping("Incident", "id", List.of())),
            List.of(new MappingSpec.RelationMapping(0, "OCCURRED_AT", 5))); // objectRef 범위 초과
    assertThatThrownBy(() -> service.save(DS, SaveMappingRequest.of(bad), 42L))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void get_저장된_매핑을_역직렬화해_반환() {
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[]}],\"relations\":[]}",
                    "draft",
                    SAVED_AT)));
    Optional<MappingResponse> res = service.get(DS);
    assertThat(res).isPresent();
    assertThat(res.get().spec().entities()).hasSize(1);
    assertThat(res.get().spec().entities().get(0).entityType()).isEqualTo("Incident");
  }

  @Test
  void get_없으면_empty() {
    when(mappingRepository.findByDataset(DS)).thenReturn(Optional.empty());
    assertThat(service.get(DS)).isEmpty();
  }

  @Test
  void activate_재검증후_active로_전환() {
    String spec =
        "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[]}],\"relations\":[]}";
    Optional<StoredMapping> draft = Optional.of(new StoredMapping(1L, spec, "draft", SAVED_AT));
    // WD-1887: 존재 확인·잠금 뒤 읽기는 draft, 상태를 바꾼 뒤 읽기는 active.
    when(mappingRepository.findByDataset(DS))
        .thenReturn(draft, draft, Optional.of(new StoredMapping(1L, spec, "active", SAVED_AT)));
    MappingResponse res = service.activate(DS, null, 44L);
    assertThat(res.status()).isEqualTo("active");
    verify(mappingRepository).updateStatus(DS, "active", 44L);
  }

  @Test
  void activate_매핑없으면_400() {
    when(mappingRepository.findByDataset(DS)).thenReturn(Optional.empty());
    assertThatThrownBy(() -> service.activate(DS, null, 44L))
        .isInstanceOf(IllegalArgumentException.class);
    verify(mappingRepository, never()).updateStatus(anyLong(), anyString(), any());
  }

  @Test
  void activate_온톨로지가_운영중이_아니면_409() {
    // 바인딩 가드(DatasetOntologyService)와 짝을 이루는 매핑 활성화 가드 — 상태 충돌이므로 409.
    when(mappingRepository.findByDataset(DS))
        .thenReturn(
            Optional.of(
                new StoredMapping(
                    1L,
                    "{\"entities\":[{\"entityType\":\"Incident\",\"nameColumn\":\"id\",\"properties\":[]}],\"relations\":[]}",
                    "draft",
                    SAVED_AT)));
    when(ontologyRepository.findStatusById(1L)).thenReturn("archived");
    assertThatThrownBy(() -> service.activate(DS, null, 44L))
        .isInstanceOf(IllegalStateException.class);
    verify(mappingRepository, never()).updateStatus(anyLong(), anyString(), any());
  }
}
