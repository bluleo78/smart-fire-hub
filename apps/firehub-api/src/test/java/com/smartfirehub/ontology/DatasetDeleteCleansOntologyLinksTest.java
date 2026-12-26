package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.ontology.dto.OntologySummary;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.pipeline.service.TempDatasetService;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.TestUsers;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * WD-1329 — 데이터셋을 지우면 그 데이터셋의 온톨로지 연결(dataset_ontology)·매핑(dataset_mapping) 행도 같은 트랜잭션에서 지워져, 온톨로지
 * 사용 개수(datasetCount)가 줄고 온톨로지를 지울 수 있게 된다. 두 표는 dataset_id 에 FK 가 없어 지우지 않으면 영영 남는다.
 */
class DatasetDeleteCleansOntologyLinksTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private TempDatasetService tempDatasetService;
  @Autowired private OntologyService ontologyService;
  @Autowired private OntologyRepository ontologyRepository;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  @Autowired private TableGraphSyncRepository syncRepository;
  @Autowired private GraphOntologySourceRepository sourceRepository;

  private Long userId;
  private Long ontologyId;
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1329user", DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(userId, null, List.of()));
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1329 삭제 정리", "active");
  }

  @AfterEach
  void cleanup() {
    SecurityContextHolder.clearContext();
    inTenantFixture(() -> DatasetLinkTestSupport.deleteDatasetRows(dsl, datasetIds));
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  // 테이블 없는 DOCUMENT 데이터셋 — 동적 테이블 없이 삭제 경로만 태운다.
  private long newDataset(String suffix) {
    long id =
        DatasetLinkTestSupport.createDocumentDataset(
            datasetService, "wd1329 " + suffix, "wd1329_" + suffix, userId);
    datasetIds.add(id);
    return id;
  }

  private long newTableDataset(String suffix) {
    long id =
        DatasetLinkTestSupport.createTableDataset(datasetService, "wd2041_" + suffix, userId);
    datasetIds.add(id);
    return id;
  }

  private void recordSource(long datasetId) {
    inTenantFixture(() -> sourceRepository.record(ontologyId, datasetId));
  }

  /** 출처 행의 정리 예정 시각 — 행이 없으면 실패하고, 예정이 없으면 null. */
  private Instant cleanupDueAt(long datasetId) {
    return inTenantFixture(
        () -> {
          var record =
              dsl.fetchSingle(
                  "select cleanup_due_at from graph_ontology_source where dataset_id = ?",
                  datasetId);
          OffsetDateTime due = record.get(0, OffsetDateTime.class);
          return due == null ? null : due.toInstant();
        });
  }

  // 연결(dataset_ontology) 행을 직접 심는다 — FK 없는 표라 픽스처로 충분하다.
  private void bind(long datasetId) {
    inTenantFixture(
        () ->
            dsl.insertInto(table(name("dataset_ontology")))
                .set(field(name("dataset_id"), Long.class), datasetId)
                .set(field(name("ontology_id"), Long.class), ontologyId)
                .execute());
  }

  private void saveMapping(long datasetId) {
    inTenantFixture(
        () ->
            dsl.insertInto(table(name("dataset_mapping")))
                .set(field(name("dataset_id"), Long.class), datasetId)
                .set(field(name("ontology_id"), Long.class), ontologyId)
                .set(
                    field(name("spec"), JSONB.class),
                    JSONB.valueOf("{\"entities\":[],\"relations\":[]}"))
                .execute());
  }

  private int rows(String tableName, long datasetId) {
    return inTenantFixture(() -> DatasetLinkTestSupport.countByDataset(dsl, tableName, datasetId));
  }

  private int datasetCount() {
    return ontologyRepository.findAllSummaries(null).stream()
        .filter(s -> s.id().equals(ontologyId))
        .findFirst()
        .map(OntologySummary::datasetCount)
        .orElseThrow();
  }

  @Test
  void deleteDataset_removesBindingAndMapping_andOntologyBecomesDeletable() {
    long id = newDataset("a");
    bind(id);
    saveMapping(id);
    assertThat(datasetCount()).isEqualTo(1);

    datasetService.deleteDataset(id);

    assertThat(rows("dataset_ontology", id)).isZero();
    assertThat(rows("dataset_mapping", id)).isZero();
    assertThat(datasetCount()).isZero();
    // 사용 중(409 성격의 IllegalStateException)이 아니므로 삭제가 성공한다.
    ontologyService.deleteOntology(ontologyId);
    ontologyId = null;
  }

  @Test
  void deleteDataset_keepsOtherDatasetsLinks() {
    long first = newDataset("b1");
    long second = newDataset("b2");
    bind(first);
    bind(second);
    saveMapping(second);
    assertThat(datasetCount()).isEqualTo(2);

    datasetService.deleteDataset(first);

    assertThat(datasetCount()).isEqualTo(1);
    assertThat(rows("dataset_ontology", second)).isEqualTo(1);
    assertThat(rows("dataset_mapping", second)).isEqualTo(1);
  }

  @Test
  void deleteDataset_withoutBinding_succeeds() {
    long id = newDataset("c");

    datasetService.deleteDataset(id);

    assertThat(rows("dataset_ontology", id)).isZero();
    assertThat(rows("dataset_mapping", id)).isZero();
  }

  @Test
  void 표_데이터셋을_지우면_출처에_정리_예정이_적힌다() {
    long id = newTableDataset("e");
    recordSource(id);

    datasetService.deleteDataset(id);

    assertThat(cleanupDueAt(id)).isBeforeOrEqualTo(Instant.now());
  }

  @Test
  void 반영이_도는_중이면_예정이_임대_시간_뒤다() {
    long id = newTableDataset("f");
    recordSource(id);
    inTenantFixture(
        () -> syncRepository.claimDataset(id, Instant.now(), Instant.now().minusSeconds(180)));
    Instant before = Instant.now();

    datasetService.deleteDataset(id);

    assertThat(cleanupDueAt(id)).isAfter(before.plusSeconds(170));
  }

  @Test
  void 문서_데이터셋은_예정이_적히지_않는다() {
    long id = newDataset("g");
    recordSource(id);

    datasetService.deleteDataset(id);

    assertThat(cleanupDueAt(id)).isNull();
  }

  @Test
  void 삭제가_롤백되면_예정도_없다() {
    long id = newTableDataset("h");
    recordSource(id);

    fixtureTransactionTemplate.executeWithoutResult(
        status -> {
          datasetService.deleteDataset(id);
          status.setRollbackOnly();
        });

    assertThat(cleanupDueAt(id)).isNull();
    datasetService.deleteDataset(id);
  }

  @Test
  void deleteTempDatasets_removesBinding() {
    long first = newDataset("d1");
    long second = newDataset("d2");
    bind(first);
    saveMapping(first);
    bind(second);

    // 일괄 삭제는 행 잠금이 커밋까지 유지돼야 해서 바깥 트랜잭션이 필요하다(호출자 PipelineService 와 같다).
    fixtureTransactionTemplate.executeWithoutResult(
        status -> tempDatasetService.deleteTempDatasets(List.of(first, second)));

    assertThat(rows("dataset_ontology", first)).isZero();
    assertThat(rows("dataset_mapping", first)).isZero();
    assertThat(rows("dataset_ontology", second)).isZero();
    assertThat(datasetCount()).isZero();
  }
}
