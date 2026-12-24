package com.smartfirehub.ontology.binding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.SaveMappingRequest;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * WD-1329 — 데이터셋 삭제와 겹친 온톨로지 연결(bind)이 고아 dataset_ontology 행을 만들지 않는다. 삭제가 커밋되기 전에 bind 가 데이터셋 행
 * 잠금에서 대기하다 깨어나면 잡히는 행이 0건이다 — 이때 진행하면 FK 없는 연결 표에 고아 행이 생기므로 404 로 끝나야 한다. PausedTransactionRace 가
 * 트랜잭션을 직접 세우므로 {@code @Transactional} 테스트가 아니다.
 */
class BindDuringDatasetDeleteTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetOntologyService datasetOntologyService;
  @Autowired private OntologyService ontologyService;
  @Autowired private MappingService mappingService;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  private Long userId;
  private Long ontologyId;
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1329bind", DEFAULT_TEST_TENANT_ID);
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1329 연결 경합", "active");
  }

  @AfterEach
  void cleanup() {
    inTenantFixture(() -> DatasetLinkTestSupport.deleteDatasetRows(dsl, datasetIds));
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  private long newDataset(String suffix) {
    long id =
        DatasetLinkTestSupport.createDocumentDataset(
            datasetService, "wd1329 " + suffix, "wd1329b_" + suffix, userId);
    datasetIds.add(id);
    return id;
  }

  private int rows(String tableName, long datasetId) {
    return inTenantFixture(() -> DatasetLinkTestSupport.countByDataset(dsl, tableName, datasetId));
  }

  private static SaveMappingRequest emptyMapping() {
    return SaveMappingRequest.of(new MappingSpec(List.of(), List.of()));
  }

  @Test
  void bind_afterConcurrentDatasetDelete_isNotFound_andLeavesNoOrphan() throws Exception {
    long id = newDataset("race");

    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> datasetService.deleteDataset(id),
            () -> datasetOntologyService.bind(id, BindOntologyRequest.of(ontologyId), userId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(DatasetNotFoundException.class);
    assertThat(rows("dataset_ontology", id)).isZero();
  }

  @Test
  void bind_missingDataset_isNotFound() {
    assertThatThrownBy(
            () -> datasetOntologyService.bind(-1L, BindOntologyRequest.of(ontologyId), userId))
        .isInstanceOf(DatasetNotFoundException.class);
    assertThat(rows("dataset_ontology", -1L)).isZero();
  }

  // 없는 데이터셋 + 없는 온톨로지 — 데이터셋 존재 확인이 온톨로지 검사보다 먼저라 400 이 아니라 404 다.
  @Test
  void bind_missingDatasetAndMissingOntology_isNotFound() {
    assertThatThrownBy(
            () -> datasetOntologyService.bind(-1L, BindOntologyRequest.of(999_999_999L), userId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // 매핑 저장이 데이터셋 잠금에서 대기하다 삭제 커밋 뒤 0행을 받으면 「바인딩되지 않음」 400 이 아니라 404 로 끝나고 매핑 행이 남지 않는다.
  @Test
  void saveMapping_afterConcurrentDatasetDelete_isNotFound_andLeavesNoMapping() throws Exception {
    long id = newDataset("maprace");
    datasetOntologyService.bind(id, BindOntologyRequest.of(ontologyId), userId);

    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> datasetService.deleteDataset(id),
            () -> mappingService.save(id, emptyMapping(), userId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(DatasetNotFoundException.class);
    assertThat(rows("dataset_mapping", id)).isZero();
  }

  // 삭제가 이미 커밋된 뒤 시작한 매핑 저장은 연결 행도 없어 「바인딩되지 않음」 400 이 되기 쉽다 — 데이터셋 존재를 먼저 봐서 404 로 끝나야 한다.
  @Test
  void saveMapping_afterDatasetDeleteCommitted_isNotFound() {
    long id = newDataset("mapafter");
    datasetOntologyService.bind(id, BindOntologyRequest.of(ontologyId), userId);
    datasetService.deleteDataset(id);

    assertThatThrownBy(() -> mappingService.save(id, emptyMapping(), userId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // 활성화도 같다 — 매핑 행이 이미 지워졌어도 「활성화할 매핑이 없습니다」 400 이 아니라 404 다.
  @Test
  void activateMapping_afterDatasetDeleteCommitted_isNotFound() {
    long id = newDataset("actafter");
    datasetOntologyService.bind(id, BindOntologyRequest.of(ontologyId), userId);
    mappingService.save(id, emptyMapping(), userId);
    datasetService.deleteDataset(id);

    assertThatThrownBy(() -> mappingService.activate(id, null, userId))
        .isInstanceOf(DatasetNotFoundException.class);
  }
}
