package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.ontology.dto.OntologySummary;
import com.smartfirehub.ontology.exception.OntologyNotFoundException;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

// 삭제 규칙 검증 — 거부 사유는 "참조 중"뿐이고(#678 이후 id 무관하게 균일), 상태는 사유가 아니다.
class OntologyDeleteTest extends IntegrationTestBase {

  @Autowired private OntologyService service;
  @Autowired private OntologyRepository repository;
  @Autowired private DSLContext dsl;

  private Long createdId;
  private Long boundDatasetId;

  // V101 이후 dataset_ontology/dataset_mapping 의 tenant_id 는 NOT NULL 이고 DEFAULT 가
  // GUC app.tenant_id 에서 채워진다. GUC 는 트랜잭션 시작에서만 주입되므로 raw dsl 픽스처는
  // 반드시 트랜잭션 안에서 돌려야 한다(클래스 레벨 @Transactional 은 금지 — 배선 결함을 가린다).
  @Autowired private TransactionTemplate tx;

  @AfterEach
  void cleanup() {
    if (boundDatasetId != null) {
      final Long bound = boundDatasetId;
      TenantRlsTestSupport.runInTenantTransaction(
          tx,
          DEFAULT_TEST_TENANT_ID,
          () ->
              dsl.deleteFrom(table(name("dataset_ontology")))
                  .where(field(name("dataset_id"), Long.class).eq(bound))
                  .execute());
      boundDatasetId = null;
    }
    OntologyTestSupport.deleteRowAsDefaultTenant(tx, dsl, createdId);
    createdId = null;
  }

  private long given(String domain, String status) {
    createdId = OntologyTestSupport.createWithStatus(service, domain, status);
    return createdId;
  }

  // dataset_ontology는 FK 없이 dataset_id를 저장하므로(감사 테이블 패턴) 임의 id로 바인딩해도 된다.
  private void bindTo(long ontologyId, long datasetId) {
    boundDatasetId = datasetId;
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.insertInto(table(name("dataset_ontology")))
                .set(field(name("dataset_id"), Long.class), datasetId)
                .set(field(name("ontology_id"), Long.class), ontologyId)
                .execute());
  }

  @Test
  void 참조가_없으면_draft를_삭제할_수_있다() {
    long id = given("삭제 테스트 draft", "draft");
    service.deleteOntology(id);
    assertThatThrownBy(() -> repository.findStatusById(id))
        .isInstanceOf(OntologyNotFoundException.class);
    createdId = null; // 이미 삭제됨
  }

  @Test
  void 참조가_없으면_active도_삭제할_수_있다() {
    // 상태는 삭제 거부 사유가 아니다 — 잘못 활성화한 온톨로지를 회수할 수 있어야 한다.
    long id = given("삭제 테스트 active", "active");
    service.deleteOntology(id);
    assertThatThrownBy(() -> repository.findStatusById(id))
        .isInstanceOf(OntologyNotFoundException.class);
    createdId = null;
  }

  @Test
  void 바인딩된_데이터셋이_있으면_삭제할_수_없다() {
    long id = given("삭제 테스트 참조중", "active");
    bindTo(id, 999_001L);

    assertThatThrownBy(() -> service.deleteOntology(id))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("사용 중");

    // 회귀 가드 — datasetCount가 실제로 조인되어 1로 집계되는지 확인한다(0으로 항상 통과하는 결함 방지).
    List<OntologySummary> summaries = repository.findAllSummaries(null);
    OntologySummary summary =
        summaries.stream().filter(s -> s.id() == id).findFirst().orElseThrow();
    assertThat(summary.datasetCount()).isEqualTo(1);
  }

  // 코드리뷰 결함 #2: 바인딩(dataset_ontology)과 매핑(dataset_mapping)이 같은 데이터셋을 가리키면
  // countReferences가 이를 distinct하게 세야 한다. MappingService.save는 항상 바인딩을 먼저 만들므로
  // 매핑이 있는 데이터셋은 바인딩도 함께 있다 — 합산하면 데이터셋 1개가 "2개"로 잘못 집계된다.
  @Test
  void 바인딩과_매핑이_모두_있는_데이터셋은_1개로_집계된다() {
    long id = given("삭제 테스트 바인딩+매핑", "active");
    long datasetId = 999_002L;
    bindTo(id, datasetId);
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.insertInto(table(name("dataset_mapping")))
                .set(field(name("dataset_id"), Long.class), datasetId)
                .set(field(name("ontology_id"), Long.class), id)
                .set(
                    field(name("spec"), org.jooq.JSONB.class),
                    org.jooq.JSONB.valueOf("{\"entities\":[],\"relations\":[]}"))
                .execute());

    try {
      assertThatThrownBy(() -> service.deleteOntology(id))
          .isInstanceOf(IllegalStateException.class)
          .hasMessageContaining("1개 데이터셋이 사용 중입니다");
    } finally {
      TenantRlsTestSupport.runInTenantTransaction(
          tx,
          DEFAULT_TEST_TENANT_ID,
          () ->
              dsl.deleteFrom(table(name("dataset_mapping")))
                  .where(field(name("dataset_id"), Long.class).eq(datasetId))
                  .execute());
    }
  }

  // (#678) "기본 온톨로지"(id=1) 특별 취급 삭제 가드는 제거됐다 — 삭제 거부는 이제 id와 무관하게
  // 오직 countReferences(참조 중) 하나만 사유다. 그 규칙은 id=1을 건드리지 않고 fixture 온톨로지로
  // 검증하는 바인딩된_데이터셋이_있으면_삭제할_수_없다()가 이미 커버하므로 여기서 중복 테스트를 두지
  // 않는다(id=1 자체를 삭제/복구하면 공유 테스트 DB의 시드 온톨로지를 오염시키는 위험만 남는다).

  @Test
  void 삭제하면_엔티티_타입도_함께_사라진다() {
    long id = given("삭제 테스트 CASCADE", "draft");
    service.deleteOntology(id);

    int remaining =
        dsl.fetchCount(
            table(name("ontology_entity_type")), field(name("ontology_id"), Long.class).eq(id));
    assertThat(remaining).isZero();
    createdId = null;
  }
}
