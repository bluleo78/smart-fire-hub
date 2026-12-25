package com.smartfirehub.dashboard.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.when;

import com.smartfirehub.dashboard.dto.ActivityFeedResponse;
import com.smartfirehub.dashboard.dto.ActivityFeedResponse.ActivityItem;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository.AuditActivityRow;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository.ExecutionRow;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository.FeedOutcome;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository.LatestSuccess;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 활동 피드 listVersion 시험(WD-1391) — 자르기 전 전체 목록의 지문이 페이지와 무관하게 같고, 목록 내용(구성·순서·해소 여부·필터)이 바뀌면 달라지는지
 * 고정한다. 리포지토리만 목으로 바꿔 서비스의 조립·정렬·지문 계산을 시험한다.
 */
class DashboardActivityFeedListVersionTest extends IntegrationTestBase {

  @Autowired DashboardService dashboardService;

  @MockitoBean DashboardStatsRepository dashboardStatsRepository;

  private static final LocalDateTime T = LocalDateTime.of(2026, 12, 6, 10, 0);

  /** 파이프라인 질의가 일어나도록 pipeline:read 를 가진 조회자. */
  private Clearance viewer() {
    return new Clearance(1L, DEFAULT_TEST_TENANT_ID, 0, Set.of(), false, Set.of("pipeline:read"));
  }

  /** 감사 행 — id 가 클수록 오래된 것(시각 내림차순 계약). */
  private AuditActivityRow audit(long id, LocalDateTime t) {
    return new AuditActivityRow(
        id, "CREATE", "dataset", String.valueOf(id), "SUCCESS", t, "", "ds" + id, id);
  }

  private ExecutionRow exec(long id, long pipelineId, String status, LocalDateTime t) {
    return new ExecutionRow(id, pipelineId, "p", status, t, t, t);
  }

  private List<AuditActivityRow> audits(long from, long to) {
    List<AuditActivityRow> rows = new ArrayList<>();
    for (long id = from; id <= to; id++) {
      rows.add(audit(id, T.minusMinutes(id)));
    }
    return rows;
  }

  private ActivityItem item(String eventType, long id, boolean resolved) {
    return new ActivityItem(id, eventType, "t", "d", "INFO", "DATASET", id, T, resolved);
  }

  /** 같은 데이터면 어느 페이지로 조회해도 지문이 같고 16자 소문자 hex 다. */
  @Test
  void sameData_samePagesSameVersion() {
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(audits(1, 25));
    when(dashboardStatsRepository.findRecentExecutionsForFeed(any())).thenReturn(List.of());

    String v0 = dashboardService.getActivityFeed(null, null, 0, 20, viewer()).listVersion();
    String v1 = dashboardService.getActivityFeed(null, null, 1, 20, viewer()).listVersion();
    String v0Again = dashboardService.getActivityFeed(null, null, 0, 20, viewer()).listVersion();

    assertThat(v0).matches("[0-9a-f]{16}");
    assertThat(v1).isEqualTo(v0);
    assertThat(v0Again).isEqualTo(v0);
  }

  /** 첫 페이지 안에서 앞에 추가·삭제가 있어도 총건수가 같지만 지문은 달라진다. */
  @Test
  void prependAndDeleteWithinFirstPage_sameTotal_versionDiffers() {
    when(dashboardStatsRepository.findRecentExecutionsForFeed(any())).thenReturn(List.of());
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(audits(1, 25));
    ActivityFeedResponse first = dashboardService.getActivityFeed(null, null, 0, 20, viewer());

    List<AuditActivityRow> second = new ArrayList<>();
    second.add(audit(100, T.plusMinutes(1)));
    for (AuditActivityRow r : audits(1, 25)) {
      if (r.id() != 5L) {
        second.add(r);
      }
    }
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(second);
    ActivityFeedResponse next = dashboardService.getActivityFeed(null, null, 1, 20, viewer());

    assertThat(first.totalCount()).isEqualTo(25);
    assertThat(next.totalCount()).isEqualTo(25);
    assertThat(next.listVersion()).isNotEqualTo(first.listVersion());
  }

  /** 건수·순서가 같아도 isResolved 만 바뀌면 지문이 달라진다. */
  @Test
  void onlyResolvedChanges_versionDiffers() {
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(List.of());
    // 「실패」 필터는 실패 행만 읽고, 해결 여부는 가장 늦은 성공 조회가 정한다
    when(dashboardStatsRepository.findRecentExecutionsForFeed(FeedOutcome.FAILED))
        .thenReturn(List.of(exec(10, 1, "FAILED", T)));
    when(dashboardStatsRepository.findLatestSuccesses(any())).thenReturn(Map.of());
    ActivityFeedResponse first =
        dashboardService.getActivityFeed(null, "CRITICAL", 0, 20, viewer());

    when(dashboardStatsRepository.findLatestSuccesses(any()))
        .thenReturn(Map.of(1L, new LatestSuccess(1L, 11L, T.plusMinutes(1))));
    ActivityFeedResponse next = dashboardService.getActivityFeed(null, "CRITICAL", 0, 20, viewer());

    assertThat(first.totalCount()).isEqualTo(1);
    assertThat(next.totalCount()).isEqualTo(1);
    assertThat(first.items().get(0).isResolved()).isFalse();
    assertThat(next.items().get(0).isResolved()).isTrue();
    assertThat(next.listVersion()).isNotEqualTo(first.listVersion());
  }

  /** 지문은 필터를 적용한 목록을 따른다. */
  @Test
  void filter_versionFollowsFilteredList() {
    List<ExecutionRow> execs =
        List.of(exec(2, 1, "COMPLETED", T), exec(1, 2, "COMPLETED", T.minusMinutes(1)));
    when(dashboardStatsRepository.findRecentExecutionsForFeed(any())).thenReturn(execs);
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(audits(1, 3));

    String pipelineFiltered =
        dashboardService.getActivityFeed("PIPELINE", null, 0, 20, viewer()).listVersion();
    String datasetFiltered =
        dashboardService.getActivityFeed("DATASET", null, 0, 20, viewer()).listVersion();
    String all = dashboardService.getActivityFeed(null, null, 0, 20, viewer()).listVersion();

    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(List.of());
    String executionsOnly =
        dashboardService.getActivityFeed(null, null, 0, 20, viewer()).listVersion();

    assertThat(pipelineFiltered).isEqualTo(executionsOnly);
    assertThat(datasetFiltered).isNotEqualTo(all);
  }

  /** 빈 목록은 빈 입력의 SHA-256 앞 16자로 고정되고 페이지와 무관하다. */
  @Test
  void emptyList_returnsDeterministicVersion() {
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(List.of());
    when(dashboardStatsRepository.findRecentExecutionsForFeed(any())).thenReturn(List.of());

    ActivityFeedResponse p0 = dashboardService.getActivityFeed(null, null, 0, 20, viewer());
    ActivityFeedResponse p3 = dashboardService.getActivityFeed(null, null, 3, 20, viewer());

    assertThat(p0.listVersion()).isEqualTo("e3b0c44298fc1c14");
    assertThat(p3.listVersion()).isEqualTo("e3b0c44298fc1c14");
    assertThat(p0.totalCount()).isZero();
  }

  /** 입력 형식은 「eventType|id|isResolved\n」 줄들의 SHA-256 앞 16자다. */
  @Test
  void computeListVersion_inputFormat() throws Exception {
    byte[] digest =
        MessageDigest.getInstance("SHA-256")
            .digest("DATASET_CREATED|7|true\n".getBytes(StandardCharsets.UTF_8));
    String expected = HexFormat.of().formatHex(digest).substring(0, 16);

    assertThat(DashboardService.computeListVersion(List.of(item("DATASET_CREATED", 7L, true))))
        .isEqualTo(expected);
    assertThat(DashboardService.computeListVersion(List.of(item("DATASET_CREATED", 7L, true))))
        .isNotEqualTo(
            DashboardService.computeListVersion(List.of(item("IMPORT_COMPLETED", 7L, true))));
  }
}
