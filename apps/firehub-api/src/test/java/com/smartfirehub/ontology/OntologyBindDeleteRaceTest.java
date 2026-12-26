package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.ontology.binding.BindOntologyRequest;
import com.smartfirehub.ontology.binding.DatasetOntologyService;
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
 * WD-1419 — 데이터셋 바인딩(bind)이 온톨로지 은퇴(changeStatus archived)·삭제(deleteOntology)와 겹쳐도 직렬화된다.
 *
 * <p>bind 가 온톨로지 행을 FOR SHARE 로 잡고 deleteOntology 가 NO KEY UPDATE 로 잡기 전에는, 상태 판정 뒤 은퇴가 끼어들면 은퇴한
 * 온톨로지에 묶이거나, 삭제가 끼어들면 영어 FK 위반이 새거나, 참조 수를 센 뒤 끼어든 바인딩을 DELETE 의 CASCADE 가 조용히 지웠다.
 * PausedTransactionRace 가 트랜잭션을 직접 세우므로 {@code @Transactional} 테스트가 아니다.
 */
class OntologyBindDeleteRaceTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetOntologyService datasetOntologyService;
  @Autowired private OntologyService ontologyService;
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
            dsl, fixtureTransactionTemplate, encoder, "wd1419race", DEFAULT_TEST_TENANT_ID);
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1419 경합", "active");
    datasetId =
        DatasetLinkTestSupport.createDocumentDataset(
            datasetService, "wd1419 race", "wd1419_race", userId);
    datasetIds.add(datasetId);
  }

  @AfterEach
  void cleanup() {
    // 데이터셋·연결·매핑 행을 지운 뒤 온톨로지를 지운다. 삭제 테스트에서는 온톨로지가 이미 없으므로 0행 삭제를 허용한다.
    inTenantFixture(() -> DatasetLinkTestSupport.deleteDatasetRows(dsl, datasetIds));
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  private int bindingRows() {
    return inTenantFixture(
        () -> DatasetLinkTestSupport.countByDataset(dsl, "dataset_ontology", datasetId));
  }

  private String statusOrNull() {
    return inTenantFixture(
        () ->
            dsl.select(field(name("status"), String.class))
                .from(table(name("ontology")))
                .where(field(name("id"), Long.class).eq(ontologyId))
                .fetchOne(0, String.class));
  }

  // 은퇴가 커밋 전에 멈춘 사이 시작한 bind 는 은퇴 행 잠금에서 기다리다 깨어나 「은퇴한」 400 으로 끝나고 바인딩이 남지 않는다.
  @Test
  void bind_whileRetireInFlight_isRejected_andNotBound() throws Exception {
    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> ontologyService.changeStatus(ontologyId, "archived"),
            () ->
                datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyId), userId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError())
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageStartingWith("은퇴한 지식 모델에는 데이터셋을 연결할 수 없습니다");
    assertThat(bindingRows()).isZero();
    assertThat(statusOrNull()).as("은퇴가 커밋됐다").isEqualTo("archived");
  }

  // 바인딩이 커밋 전에 멈춘 사이 시작한 은퇴는 기다렸다가 적용된다 — 묶인 뒤 은퇴한 순차 실행 결과와 같다(회귀 가드).
  @Test
  void retire_whileBindInFlight_waits_thenBothApplied() throws Exception {
    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyId), userId),
            () -> {
              ontologyService.changeStatus(ontologyId, "archived");
              return null;
            });

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isNull();
    assertThat(statusOrNull()).isEqualTo("archived");
    assertThat(bindingRows()).isEqualTo(1);
  }

  // 삭제가 커밋 전에 멈춘 사이 시작한 bind 는 깨어나 영어 FK 위반이 아니라 「존재하지 않는」 400 으로 끝난다.
  @Test
  void bind_whileDeleteInFlight_isRejected_asNotFound() throws Exception {
    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> ontologyService.deleteOntology(ontologyId),
            () ->
                datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyId), userId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError())
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageStartingWith("존재하지 않는 지식 모델입니다");
    assertThat(bindingRows()).isZero();
    assertThat(statusOrNull()).as("삭제가 커밋돼 온톨로지가 사라졌다").isNull();
  }

  // 바인딩이 커밋 전에 멈춘 사이 시작한 삭제는 깨어나 참조 수를 다시 세어 거부된다 — 바인딩을 CASCADE 로 지우지 않는다.
  @Test
  void delete_whileBindInFlight_isRejected_andBindingKept() throws Exception {
    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                datasetOntologyService.bind(datasetId, BindOntologyRequest.of(ontologyId), userId),
            () -> {
              ontologyService.deleteOntology(ontologyId);
              return null;
            });

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError())
        .isInstanceOf(IllegalStateException.class)
        .hasMessageStartingWith("1개 데이터셋이 사용 중입니다");
    assertThat(statusOrNull()).isEqualTo("active");
    assertThat(bindingRows()).isEqualTo(1);
  }
}
