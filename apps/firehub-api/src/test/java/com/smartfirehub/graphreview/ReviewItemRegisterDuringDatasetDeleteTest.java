package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.graphreview.service.ReviewItemService;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TestUsers;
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
 * WD-1819 — 데이터셋 삭제와 겹친 검수 항목 등록이 고아 행을 만들지 않는다. 삭제가 커밋되기 전의 등록은 데이터셋이 아직 보여 권한 확인을 지나므로, 데이터셋 행
 * 잠금에서 기다렸다가 잠글 행이 없으면 404 로 끝나야 한다. PausedTransactionRace 가 트랜잭션을 직접 세우므로 {@code @Transactional}
 * 테스트가 아니다.
 */
class ReviewItemRegisterDuringDatasetDeleteTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private ReviewItemService reviewItemService;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  private Long userId;
  private Long datasetId;

  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1819race", DEFAULT_TEST_TENANT_ID);
    datasetId =
        DatasetLinkTestSupport.createDocumentDataset(
            datasetService, "wd1819 race", "wd1819_race", userId);
  }

  @AfterEach
  void cleanup() {
    inTenantFixture(
        () -> {
          dsl.execute("DELETE FROM graph_review_item WHERE dataset_id = ?", datasetId);
          DatasetLinkTestSupport.deleteDatasetRows(dsl, List.of(datasetId));
        });
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  @Test
  void register_afterConcurrentDatasetDelete_isNotFound_andLeavesNoOrphan() throws Exception {
    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> datasetService.deleteDataset(datasetId),
            () -> {
              // 등록의 권한 확인은 요청자를 본다 — 두 번째 스레드에도 같은 사용자를 세운다.
              SecurityContextHolder.getContext()
                  .setAuthentication(
                      new UsernamePasswordAuthenticationToken(userId, null, List.of()));
              try {
                reviewItemService.recordPendingSynonym(
                    "Cause", "누전", "합선", 0.7, "동의어", datasetId, null);
                return null;
              } finally {
                SecurityContextHolder.clearContext();
              }
            });

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError()).isInstanceOf(DatasetNotFoundException.class);
    assertThat(
            inTenantFixture(
                () -> DatasetLinkTestSupport.countByDataset(dsl, "graph_review_item", datasetId)))
        .isZero();
  }
}
