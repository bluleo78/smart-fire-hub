package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.exception.DatasetInUseException;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.pipeline.service.TempDatasetService;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * WD-1819 — 데이터셋을 지우면 그 데이터셋의 AI 검수 <b>대기</b> 항목도 같은 트랜잭션에서 지워진다. graph_review_item 은 dataset_id 를
 * FK 없이 저장해 예전에는 고아로 남았다. 승인·거부 기록과 다른 데이터셋의 항목은 남는다. 커밋·롤백을 관측해야 하므로 {@code @Transactional} 테스트가
 * 아니다.
 */
class DatasetDeleteCleansPendingReviewItemsTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private TempDatasetService tempDatasetService;
  @Autowired private PipelineService pipelineService;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  private Long userId;
  private Long pipelineId;
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1819del", DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(userId, null, List.of()));
  }

  @AfterEach
  void cleanup() {
    if (pipelineId != null) pipelineService.deletePipeline(pipelineId, userId);
    // 검수 항목을 먼저 지운다 — decided_by FK 가 사용자 삭제를 막는다.
    inTenantFixture(
        () -> {
          for (Long id : datasetIds) {
            dsl.execute("DELETE FROM graph_review_item WHERE dataset_id = ?", id);
          }
        });
    for (Long id : datasetIds) {
      if (inTenantFixture(() -> dsl.fetch("SELECT 1 FROM dataset WHERE id = ?", id).isNotEmpty())) {
        datasetService.deleteDataset(id);
      }
    }
    SecurityContextHolder.clearContext();
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  /** 대기 2 · 승인 1 · 거부 1 건을 가진 테이블 없는 데이터셋. */
  private long newDataset(String suffix) {
    long id =
        DatasetLinkTestSupport.createDocumentDataset(
            datasetService, "wd1819 " + suffix, "wd1819_" + suffix, userId);
    datasetIds.add(id);
    seedItems(id);
    return id;
  }

  private void seedItems(long datasetId) {
    insertItem(datasetId, "p1", "pending");
    insertItem(datasetId, "p2", "pending");
    insertItem(datasetId, "a1", "approved");
    insertItem(datasetId, "r1", "rejected");
  }

  private void insertItem(long datasetId, String key, String status) {
    inTenantFixture(
        () -> {
          dsl.execute(
              "INSERT INTO graph_review_item (item_type, status, dataset_id, signal_type, payload,"
                  + " dedupe_key, decided_by) VALUES ('synonym_merge', ?, ?, 'similarity',"
                  + " '{}'::jsonb, ?, ?)",
              status,
              datasetId,
              "wd1819|" + key,
              "pending".equals(status) ? null : userId);
        });
  }

  private int items(long datasetId, String status) {
    return inTenantFixture(
        () ->
            dsl.fetchOne(
                    "SELECT count(*) FROM graph_review_item WHERE dataset_id = ? AND status = ?",
                    datasetId,
                    status)
                .get(0, Integer.class));
  }

  private void assertOnlyPendingRemoved(long datasetId) {
    assertThat(items(datasetId, "pending")).isZero();
    assertThat(items(datasetId, "approved")).isEqualTo(1);
    assertThat(items(datasetId, "rejected")).isEqualTo(1);
  }

  @Test
  void deleteDataset_removesPendingItems_keepsDecidedAndOtherDatasets() {
    long target = newDataset("a");
    long other = newDataset("b");

    datasetService.deleteDataset(target);

    assertOnlyPendingRemoved(target);
    assertThat(items(other, "pending")).isEqualTo(2);
  }

  /** 파이프라인 출력으로 쓰여 삭제가 거절되는 테이블 데이터셋(대기 2건 포함). */
  private long newPipelineOutputDataset() {
    long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "wd1819 output",
                    "wd1819_output",
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)),
                    null),
                userId)
            .id();
    datasetIds.add(id);
    seedItems(id);
    pipelineId =
        pipelineService
            .createPipeline(
                new CreatePipelineRequest(
                    "wd1819 pipeline",
                    "output ref",
                    List.of(
                        new PipelineStepRequest(
                            "step1", "write", "SQL", "SELECT 1", id, List.of(), null))),
                userId)
            .id();
    return id;
  }

  @Test
  void deleteDataset_rejectedAsPipelineOutput_keepsPendingItems() {
    long id = newPipelineOutputDataset();

    assertThatThrownBy(() -> datasetService.deleteDataset(id))
        .isInstanceOf(DatasetInUseException.class);

    assertThat(items(id, "pending")).isEqualTo(2);
  }

  @Test
  void deleteDataset_rolledBackAfterwards_keepsPendingItems() {
    long id = newDataset("rollback");

    // 삭제 본문이 끝난 뒤 바깥 트랜잭션이 롤백되면 대기 항목도 함께 되돌아와야 한다.
    fixtureTransactionTemplate.executeWithoutResult(
        status -> {
          datasetService.deleteDataset(id);
          status.setRollbackOnly();
        });

    assertThat(items(id, "pending")).isEqualTo(2);
  }

  @Test
  void deleteTempDatasets_rejectedByOnePipelineOutput_keepsAllPendingItems() {
    long free = newDataset("free");
    long output = newPipelineOutputDataset();

    // 하나라도 거절되면 일괄 삭제 전체가 되돌아가므로, 거절 사유가 없는 데이터셋의 대기 항목도 남아야 한다.
    assertThatThrownBy(
            () ->
                fixtureTransactionTemplate.executeWithoutResult(
                    status -> tempDatasetService.deleteTempDatasets(List.of(free, output))))
        .isInstanceOf(DatasetInUseException.class);

    assertThat(items(free, "pending")).isEqualTo(2);
    assertThat(items(output, "pending")).isEqualTo(2);
  }

  @Test
  void deleteTempDatasets_removesPendingItems() {
    long first = newDataset("t1");
    long second = newDataset("t2");

    // 일괄 삭제는 행 잠금이 커밋까지 유지돼야 해서 바깥 트랜잭션이 필요하다(호출자 PipelineService 와 같다).
    fixtureTransactionTemplate.executeWithoutResult(
        status -> tempDatasetService.deleteTempDatasets(List.of(first, second)));

    assertOnlyPendingRemoved(first);
    assertOnlyPendingRemoved(second);
  }
}
