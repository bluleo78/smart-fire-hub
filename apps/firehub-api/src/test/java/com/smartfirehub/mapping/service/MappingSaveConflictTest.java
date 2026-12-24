package com.smartfirehub.mapping.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.SaveMappingRequest;
import com.smartfirehub.ontology.binding.BindOntologyRequest;
import com.smartfirehub.ontology.binding.DatasetOntologyService;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TestUsers;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * WD-1887 — 매핑을 읽은 뒤 다른 곳에서 바뀌었으면 저장을 409(EDIT_CONFLICT)로 거절한다. 실제 DB 로 버전(updated_at)과 데이터셋 행 잠금을
 * 함께 본다. PausedTransactionRace 가 트랜잭션을 직접 세우므로 {@code @Transactional} 테스트가 아니다.
 */
class MappingSaveConflictTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetOntologyService datasetOntologyService;
  @Autowired private OntologyService ontologyService;
  @Autowired private MappingService mappingService;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  private Long userId;
  private Long ontologyId;
  private long datasetId;
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1887save", DEFAULT_TEST_TENANT_ID);
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1887 저장 충돌", "active");
    // 서로 다른 spec 두 벌을 만들 수 있게 필드 두 개짜리 테이블 데이터셋을 쓴다.
    long unique = System.nanoTime();
    datasetId =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "wd1887-" + unique,
                    "wd1887_" + unique,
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
    datasetIds.add(datasetId);
    datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyId), userId);
  }

  @AfterEach
  void cleanup() {
    datasetIds.forEach(datasetService::deleteDataset);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  private static MappingSpec spec(String nameColumn) {
    return new MappingSpec(
        List.of(new MappingSpec.EntityMapping("Alpha", nameColumn, List.of())), List.of());
  }

  /** 편집 기준을 실은 저장 요청. */
  private static SaveMappingRequest request(
      MappingSpec spec, LocalDateTime expectedUpdatedAt, Boolean expectedAbsent) {
    return new SaveMappingRequest(
        spec.entities(), spec.relations(), expectedUpdatedAt, expectedAbsent);
  }

  private MappingResponse save(SaveMappingRequest request) {
    return mappingService.save(datasetId, request, userId);
  }

  private MappingResponse stored() {
    return mappingService.get(datasetId).orElseThrow();
  }

  @Test
  void 읽은_버전으로_저장하면_성공하고_응답_버전으로_또_저장할_수_있다() {
    save(SaveMappingRequest.of(spec("name")));

    MappingResponse saved = save(request(spec("memo"), stored().updatedAt(), null));

    assertThat(saved.updatedAt()).isNotNull().isEqualTo(stored().updatedAt());
    MappingResponse again = save(request(spec("name"), saved.updatedAt(), null));
    assertThat(again.updatedAt()).isAfter(saved.updatedAt());
    assertThat(stored().spec()).isEqualTo(spec("name"));
  }

  @Test
  void 옛_버전으로_저장하면_거절되고_저장된_값은_그대로다() {
    MappingResponse old = save(SaveMappingRequest.of(spec("name")));
    MappingResponse latest = save(SaveMappingRequest.of(spec("memo")));

    assertThatThrownBy(() -> save(request(spec("name"), old.updatedAt(), null)))
        .isInstanceOf(EditConflictException.class)
        .hasMessage("이 매핑은 편집을 시작한 뒤 다른 곳에서 변경되어 저장하지 않았습니다. 최신 매핑을 확인한 뒤 다시 저장하세요.");

    assertThat(stored()).isEqualTo(latest);
  }

  @Test
  void 다른_곳에서_활성화만_해도_거절되고_활성_상태가_남는다() {
    MappingResponse draft = save(SaveMappingRequest.of(spec("name")));
    mappingService.activate(datasetId, null, userId);

    assertThatThrownBy(() -> save(request(spec("memo"), draft.updatedAt(), null)))
        .isInstanceOf(EditConflictException.class);

    assertThat(stored().status()).isEqualTo("active");
    assertThat(stored().spec()).isEqualTo(spec("name"));
  }

  @Test
  void 없음으로_읽었는데_매핑이_생겼으면_거절되고_여전히_없으면_저장된다() {
    assertThat(save(request(spec("name"), null, true)).status()).isEqualTo("draft");

    assertThatThrownBy(() -> save(request(spec("memo"), null, true)))
        .isInstanceOf(EditConflictException.class);
    assertThat(stored().spec()).isEqualTo(spec("name"));
  }

  @Test
  void 기준_버전이_있는데_매핑_행이_없으면_거절된다() {
    assertThatThrownBy(() -> save(request(spec("name"), LocalDateTime.of(2026, 1, 1, 0, 0), null)))
        .isInstanceOf(EditConflictException.class);
    assertThat(mappingService.get(datasetId)).isEmpty();
  }

  @Test
  void 기준을_보내지_않으면_있는_매핑을_덮어쓴다() {
    save(SaveMappingRequest.of(spec("name")));

    save(SaveMappingRequest.of(spec("memo")));

    assertThat(stored().spec()).isEqualTo(spec("memo"));
  }

  // 낡은 화면의 저장이 검증 오류(400)로 가려지면 사용자가 다른 곳의 변경을 모른 채 고쳐 다시 저장한다 — 충돌 비교가 검증보다 앞이다.
  @Test
  void 옛_버전이면_spec_이_잘못돼도_충돌로_답한다() {
    MappingResponse old = save(SaveMappingRequest.of(spec("name")));
    save(SaveMappingRequest.of(spec("memo")));
    MappingSpec unknownType =
        new MappingSpec(
            List.of(new MappingSpec.EntityMapping("NoSuch", "name", List.of())), List.of());

    assertThatThrownBy(() -> save(request(unknownType, old.updatedAt(), null)))
        .isInstanceOf(EditConflictException.class);
  }

  @Test
  void 동시에_한_첫_저장_둘_중_하나만_성공한다() throws Exception {
    PausedTransactionRace.Outcome<MappingResponse> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> save(request(spec("name"), null, true)),
            () -> save(request(spec("memo"), null, true)));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(EditConflictException.class);
    assertThat(stored().spec()).isEqualTo(spec("name"));
  }

  @Test
  void 같은_기준으로_동시에_저장하면_하나만_성공한다() throws Exception {
    LocalDateTime base = save(SaveMappingRequest.of(spec("name"))).updatedAt();

    PausedTransactionRace.Outcome<MappingResponse> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> save(request(spec("memo"), base, null)),
            () -> save(request(spec("name"), base, null)));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(EditConflictException.class);
    assertThat(stored().spec()).isEqualTo(spec("memo"));
  }

  // 활성화가 잠금 전에 읽은 옛 spec 에 새 updatedAt 을 붙여 답하면, 그 값을 기준으로 한 다음 저장이 남의 변경을 조용히 덮는다.
  @Test
  void 저장을_기다린_활성화는_새_spec_과_그_버전을_답한다() throws Exception {
    save(SaveMappingRequest.of(spec("name")));

    PausedTransactionRace.Outcome<MappingResponse> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> save(SaveMappingRequest.of(spec("memo"))),
            () -> mappingService.activate(datasetId, null, userId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isNull();
    assertThat(out.secondResult().spec()).isEqualTo(spec("memo"));
    assertThat(out.secondResult().status()).isEqualTo("active");
    assertThat(out.secondResult().updatedAt()).isEqualTo(stored().updatedAt());
  }

  @Test
  void 읽은_버전으로_활성화하면_성공한다() {
    MappingResponse draft = save(SaveMappingRequest.of(spec("name")));

    MappingResponse activated = mappingService.activate(datasetId, draft.updatedAt(), userId);

    assertThat(activated.status()).isEqualTo("active");
    assertThat(activated).isEqualTo(stored());
  }

  @Test
  void 옛_버전으로_활성화하면_거절되고_초안으로_남는다() {
    MappingResponse old = save(SaveMappingRequest.of(spec("name")));
    MappingResponse latest = save(SaveMappingRequest.of(spec("memo")));

    assertThatThrownBy(() -> mappingService.activate(datasetId, old.updatedAt(), userId))
        .isInstanceOf(EditConflictException.class)
        .hasMessage("이 매핑은 화면에 불러온 뒤 다른 곳에서 변경되어 활성화하지 않았습니다. 최신 매핑을 확인한 뒤 다시 활성화하세요.");

    assertThat(stored()).isEqualTo(latest);
  }

  // 보던 매핑이 재연결로 지워진 것도 바뀐 것이다 — 「활성화할 매핑이 없습니다」 400 이면 화면이 다시 읽지 않는다.
  @Test
  void 보던_매핑이_사라졌으면_활성화는_충돌로_답한다() {
    assertThatThrownBy(
            () -> mappingService.activate(datasetId, LocalDateTime.of(2026, 1, 1, 0, 0), userId))
        .isInstanceOf(EditConflictException.class);
  }

  // 잠금 앞의 비교는 통과했어도 기다리는 사이 저장됐으면 잠금 뒤의 비교가 막는다.
  @Test
  void 저장을_기다린_활성화는_기준이_낡았으면_거절된다() throws Exception {
    LocalDateTime base = save(SaveMappingRequest.of(spec("name"))).updatedAt();

    PausedTransactionRace.Outcome<MappingResponse> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> save(SaveMappingRequest.of(spec("memo"))),
            () -> mappingService.activate(datasetId, base, userId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(EditConflictException.class);
    assertThat(stored().status()).isEqualTo("draft");
    assertThat(stored().spec()).isEqualTo(spec("memo"));
  }

  // 재연결은 이전 모델 기준 매핑을 지운다 — 잠금 전의 존재 확인만 믿으면 사라진 매핑을 활성화하려 든다.
  @Test
  void 재연결을_기다린_활성화는_400_이다() throws Exception {
    save(SaveMappingRequest.of(spec("name")));
    Long otherOntologyId =
        OntologyTestSupport.createWithStatus(ontologyService, "WD-1887 재연결 대상", "active");
    try {
      PausedTransactionRace.Outcome<MappingResponse> out =
          PausedTransactionRace.run(
              fixtureTransactionTemplate,
              DEFAULT_TEST_TENANT_ID,
              () ->
                  datasetOntologyService.bind(
                      datasetId, BindOntologyRequest.of(otherOntologyId), userId),
              () -> mappingService.activate(datasetId, null, userId));

      assertThat(out.secondBlocked()).isTrue();
      assertThat(out.secondError())
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("활성화할 매핑이 없습니다: " + datasetId);
      assertThat(mappingService.get(datasetId)).isEmpty();
    } finally {
      // 연결을 되돌려야 이 온톨로지 행을 지울 수 있다.
      datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyId), userId);
      OntologyTestSupport.deleteRowAsDefaultTenant(
          fixtureTransactionTemplate, dsl, otherOntologyId);
    }
  }
}
