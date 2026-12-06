package com.smartfirehub.dashboard.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

import com.smartfirehub.dashboard.dto.ActivityFeedResponse;
import com.smartfirehub.dashboard.dto.ActivityFeedResponse.ActivityItem;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository;
import com.smartfirehub.dashboard.repository.DashboardStatsRepository.AuditActivityRow;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * 활동 피드 서비스 시험(WD-1184) — 리포지토리가 이름 없는 데이터셋 행을 돌려줘도(삭제된 데이터셋 등) 서비스가 내부 id 표기("dataset #53") 제목으로
 * 노출하지 않고 그 행을 건너뛰는지 고정한다. 실제 리포지토리는 이제 그런 행을 거르므로 리포지토리만 목으로 바꿔 서비스 방어선을 시험한다.
 */
class DashboardActivityFeedNullNameTest extends IntegrationTestBase {

  @Autowired DashboardService dashboardService;

  @MockitoBean DashboardStatsRepository dashboardStatsRepository;

  /** 이름 null 행은 id 폴백 제목 없이 빠지고, 이름 있는 행만 건수·목록에 남으며 이동 id 는 조인된 데이터셋 id 다. */
  @Test
  void getActivityFeed_nullDatasetName_skipsItemWithoutIdFallbackTitle() {
    // 권한이 없는 조회자라 파이프라인 질의는 일어나지 않는다
    Clearance viewer = Clearance.none(1L, DEFAULT_TEST_TENANT_ID);
    LocalDateTime t = LocalDateTime.of(2026, 12, 6, 10, 0);
    when(dashboardStatsRepository.findDatasetAuditActivities(any()))
        .thenReturn(
            List.of(
                new AuditActivityRow(1L, "CREATE", "dataset", "53", "SUCCESS", t, null, null, null),
                new AuditActivityRow(2L, "IMPORT", "dataset", "7", "SUCCESS", t, "", "판매", 7L)));

    ActivityFeedResponse res = dashboardService.getActivityFeed(null, null, 0, 20, viewer);

    assertThat(res.items()).extracting(ActivityItem::title).containsExactly("데이터셋 '판매' 임포트 완료");
    assertThat(res.items()).extracting(ActivityItem::entityId).containsExactly(7L);
    assertThat(res.totalCount()).isEqualTo(1);
  }
}
