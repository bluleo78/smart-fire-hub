package com.smartfirehub.ontology.binding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.SaveMappingRequest;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.ontology.dto.BindOntologyResponse;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TestUsers;
import java.time.LocalDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import tools.jackson.databind.ObjectMapper;

/**
 * WD-1919 — 「변경」 창이 알린 연결·매핑과 서버의 것이 다르면 연결 변경을 409(EDIT_CONFLICT)로 거절해 매핑을 남긴다. 실제 DB 로 잠금까지 보므로
 * {@code @Transactional} 테스트가 아니다.
 */
class BindOntologyConflictTest extends IntegrationTestBase {

  private static final String CONFLICT_MESSAGE =
      "지식 모델 연결이나 매핑이 화면에 불러온 뒤 다른 곳에서 변경되어 지식 모델을 변경하지 않았습니다. 최신 연결과 매핑을 확인한 뒤 다시 변경하세요.";

  private static final String ALREADY_BOUND_MESSAGE =
      "화면을 불러온 뒤 다른 곳에서 이 데이터셋에 지식 모델을 먼저 연결해 연결하지 않았습니다. 지금 연결된 지식 모델과 매핑을 확인하세요.";

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetOntologyService datasetOntologyService;
  @Autowired private OntologyService ontologyService;
  @Autowired private MappingService mappingService;
  @Autowired private MappingRepository mappingRepository;
  @Autowired private DatasetOntologyRepository datasetOntologyRepository;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  private Long userId;
  private Long ontologyA;
  private Long ontologyB;
  private long datasetId;

  // 온톨로지 A 에 연결된 데이터셋과, 바꿔 연결할 활성 온톨로지 B 를 만든다.
  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1919bind", DEFAULT_TEST_TENANT_ID);
    ontologyA = OntologyTestSupport.createWithStatus(ontologyService, "WD-1919 이전 연결", "active");
    ontologyB = OntologyTestSupport.createWithStatus(ontologyService, "WD-1919 새 연결", "active");
    long unique = System.nanoTime();
    datasetId =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "wd1919-" + unique,
                    "wd1919_" + unique,
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        new DatasetColumnRequest("name", "이름", "TEXT", null, true, false, null),
                        new DatasetColumnRequest("memo", "메모", "TEXT", null, true, false, null)),
                    null),
                userId)
            .id();
    datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyA), userId);
  }

  @AfterEach
  void cleanup() {
    datasetService.deleteDataset(datasetId);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyA);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyB);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  private static MappingSpec spec(String nameColumn) {
    return new MappingSpec(
        List.of(new MappingSpec.EntityMapping("Alpha", nameColumn, List.of())), List.of());
  }

  private MappingResponse save(String nameColumn) {
    return mappingService.save(datasetId, SaveMappingRequest.of(spec(nameColumn)), userId);
  }

  private MappingResponse stored() {
    return mappingService.get(datasetId).orElseThrow();
  }

  private Long boundOntology() {
    return datasetOntologyService.get(datasetId).ontologyId();
  }

  private BindOntologyResponse bind(BindOntologyRequest request) {
    return datasetOntologyService.bind(datasetId, request, userId);
  }

  /** B 로 바꾸면서 화면이 보던 연결(A)과 매핑 버전(또는 「없음」)을 싣는 요청. */
  private BindOntologyRequest toB(LocalDateTime expectedMappingUpdatedAt, Boolean expectedAbsent) {
    return new BindOntologyRequest(
        ontologyB, ontologyA, null, expectedMappingUpdatedAt, expectedAbsent);
  }

  /** 「연결 없음」을 보인 첫 연결 카드의 요청. */
  private static BindOntologyRequest firstBindTo(Long ontologyId) {
    return new BindOntologyRequest(ontologyId, null, true, null, null);
  }

  private void assertRejected(BindOntologyRequest request) {
    assertThatThrownBy(() -> bind(request))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(CONFLICT_MESSAGE);
  }

  @Test
  void 알린_매핑과_연결이_그대로면_변경되고_매핑이_지워진다() {
    MappingResponse seen = save("name");

    BindOntologyResponse response = bind(toB(seen.updatedAt(), null));

    assertThat(response.mappingRemoved()).isTrue();
    assertThat(boundOntology()).isEqualTo(ontologyB);
    assertThat(mappingService.get(datasetId)).isEmpty();
  }

  @Test
  void 매핑이_다시_저장됐으면_거절되고_매핑이_남는다() {
    MappingResponse seen = save("name");
    MappingResponse latest = save("memo");

    assertRejected(toB(seen.updatedAt(), null));

    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored()).isEqualTo(latest);
  }

  @Test
  void 없음으로_알렸는데_매핑이_생겼으면_거절된다() {
    MappingResponse latest = save("name");

    assertRejected(toB(null, true));

    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored()).isEqualTo(latest);
  }

  @Test
  void 매핑이_없음_그대로면_변경된다() {
    BindOntologyResponse response = bind(toB(null, true));

    assertThat(response.mappingRemoved()).isFalse();
    assertThat(boundOntology()).isEqualTo(ontologyB);
  }

  @Test
  void 알린_매핑이_사라졌으면_거절된다() {
    assertRejected(toB(LocalDateTime.of(2026, 1, 1, 0, 0), null));

    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(mappingService.get(datasetId)).isEmpty();
  }

  @Test
  void 연결이_이미_바뀌었으면_거절된다() {
    bind(BindOntologyRequest.of(ontologyB));
    MappingResponse latest = save("name");

    assertRejected(toB(null, null));

    assertThat(boundOntology()).isEqualTo(ontologyB);
    assertThat(stored()).isEqualTo(latest);
  }

  // 첫 연결 카드는 「연결 없음」을 보고 보낸다 — 그사이 다른 사람이 연결하고 저장한 매핑을 덮으면 안 된다.
  @Test
  void 연결_없음으로_보였는데_연결이_생겼으면_거절되고_매핑이_남는다() {
    MappingResponse latest = save("name");

    assertThatThrownBy(() -> bind(firstBindTo(ontologyB)))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(ALREADY_BOUND_MESSAGE);

    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored()).isEqualTo(latest);
  }

  // 응답을 잃고 다시 누르거나 둘이 같은 온톨로지를 고른 때 — 지울 것이 없으니 실패로 알리지 않는다.
  @Test
  void 연결_없음으로_보였어도_같은_온톨로지가_연결됐으면_성공하고_매핑이_남는다() {
    MappingResponse latest = save("name");

    BindOntologyResponse response = bind(firstBindTo(ontologyA));

    assertThat(response.mappingRemoved()).isFalse();
    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored()).isEqualTo(latest);
  }

  @Test
  void 연결_없음_그대로면_첫_연결된다() {
    inTenantFixture(() -> datasetOntologyRepository.deleteByDataset(datasetId));

    BindOntologyResponse response = bind(firstBindTo(ontologyB));

    assertThat(response.previousOntologyId()).isNull();
    assertThat(response.mappingRemoved()).isFalse();
    assertThat(boundOntology()).isEqualTo(ontologyB);
  }

  @Test
  void 기준이_없으면_비교하지_않는다() {
    save("name");
    save("memo");

    BindOntologyResponse response = bind(BindOntologyRequest.of(ontologyB));

    assertThat(response.mappingRemoved()).isTrue();
    assertThat(boundOntology()).isEqualTo(ontologyB);
  }

  // 낡은 화면의 요청이 400 으로 가려지면 창이 최신 상태를 다시 읽지 않는다 — 충돌 비교가 온톨로지 검사보다 앞이다.
  @Test
  void 낡은_기준이면_온톨로지가_잘못돼도_충돌로_답한다() {
    MappingResponse latest = save("name");

    assertRejected(new BindOntologyRequest(999_999_999L, ontologyA, null, null, true));

    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored()).isEqualTo(latest);
  }

  @Test
  void 매핑_저장을_기다린_변경은_거절된다() throws Exception {
    MappingResponse seen = save("name");

    PausedTransactionRace.Outcome<BindOntologyResponse> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> save("memo"),
            () -> bind(toB(seen.updatedAt(), null)));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(EditConflictException.class);
    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored().spec()).isEqualTo(spec("memo"));
  }

  // 지식 모델의 이름 변경 연쇄는 데이터셋 행을 잠그지 않고 매핑 행만 고친다 — 매핑 행까지 잠가야 비교와 삭제 사이에 끼지 않는다.
  @Test
  void 이름_변경_연쇄를_기다린_변경은_거절된다() throws Exception {
    MappingResponse seen = save("name");
    String renamed = objectMapper.writeValueAsString(spec("memo"));

    PausedTransactionRace.Outcome<BindOntologyResponse> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> mappingRepository.updateSpec(datasetId, renamed),
            () -> bind(toB(seen.updatedAt(), null)));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(EditConflictException.class);
    assertThat(boundOntology()).isEqualTo(ontologyA);
    assertThat(stored().spec()).isEqualTo(spec("memo"));
  }
}
