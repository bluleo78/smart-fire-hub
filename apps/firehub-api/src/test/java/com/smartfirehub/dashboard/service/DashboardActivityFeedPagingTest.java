package com.smartfirehub.dashboard.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.when;

import com.smartfirehub.dashboard.dto.ActivityFeedResponse;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository.AuditActivityRow;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 활동 피드 페이지 자르기 시험(WD-1939) — page * size 가 int 범위를 넘는 큰 page 값도 500 이나 엉뚱한 페이지가 아니라 빈 목록이 되어야 한다.
 * 리포지토리만 목으로 바꿔 서비스의 자르기를 시험한다.
 */
class DashboardActivityFeedPagingTest extends IntegrationTestBase {

  @Autowired DashboardService dashboardService;

  @MockitoBean DashboardStatsRepository dashboardStatsRepository;

  private static final LocalDateTime T = LocalDateTime.of(2026, 12, 25, 10, 0);

  /** 감사 행을 모두 볼 수 있는 조회자 — 가시성은 리포지토리 목이 대신하므로 값만 채운다. */
  private Clearance viewer() {
    return new Clearance(1L, DEFAULT_TEST_TENANT_ID, 0, Set.of(), false, Set.of("pipeline:read"));
  }

  /** 감사 행 5건 — id 가 클수록 오래된 것. */
  @BeforeEach
  void stubFiveItems() {
    List<AuditActivityRow> rows = new ArrayList<>();
    for (long id = 1; id <= 5; id++) {
      rows.add(
          new AuditActivityRow(
              id,
              "CREATE",
              "dataset",
              String.valueOf(id),
              "SUCCESS",
              T.minusMinutes(id),
              "",
              "ds" + id,
              id));
    }
    when(dashboardStatsRepository.findDatasetAuditActivities(any(), anyBoolean(), any()))
        .thenReturn(rows);
    when(dashboardStatsRepository.findRecentExecutionsForFeed(any())).thenReturn(List.of());
  }

  /** 필터 없이 한 페이지를 읽는다 — 시험마다 page·size 만 다르게 주려고 묶었다. */
  private ActivityFeedResponse feed(int page, int size) {
    return dashboardService.getActivityFeed(null, null, page, size, viewer());
  }

  /** 범위 밖 page 는 빈 목록이고, 총건수·지문은 첫 페이지 응답과 같다. */
  @ParameterizedTest
  @CsvSource({"30000000,100", "2147483647,100", "1073741824,4", "21474836,100"})
  void outOfRangePage_returnsEmpty(int page, int size) {
    ActivityFeedResponse first = feed(0, 100);

    ActivityFeedResponse response = feed(page, size);

    assertThat(response.items()).isEmpty();
    assertThat(response.hasMore()).isFalse();
    assertThat(response.totalCount()).isEqualTo(first.totalCount()).isEqualTo(5);
    assertThat(response.listVersion()).isEqualTo(first.listVersion());
  }

  /** 첫 페이지는 size 만큼, 마지막 페이지는 남은 건수만 준다. */
  @Test
  void firstAndLastPage_sliceWithinRange() {
    ActivityFeedResponse first = feed(0, 2);
    ActivityFeedResponse last = feed(2, 2);

    assertThat(first.items()).hasSize(2);
    assertThat(first.hasMore()).isTrue();
    assertThat(last.items()).hasSize(1);
    assertThat(last.hasMore()).isFalse();
  }
}
