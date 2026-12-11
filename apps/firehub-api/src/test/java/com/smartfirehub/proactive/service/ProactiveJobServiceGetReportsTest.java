package com.smartfirehub.proactive.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.proactive.dto.ReportListItemResponse;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** getReports 의 등급 가림(WD-198·WD-1442) — 열 수 없는 행은 요약을 비우고 AI 제목을 작업 이름으로 바꾼다. */
class ProactiveJobServiceGetReportsTest {

  private ProactiveJobExecutionRepository executionRepository;
  private ClearanceResolver clearanceResolver;
  private ProactiveJobService service;

  @BeforeEach
  void setUp() {
    executionRepository = mock(ProactiveJobExecutionRepository.class);
    clearanceResolver = mock(ClearanceResolver.class);
    when(clearanceResolver.resolve(anyLong()))
        .thenReturn(new Clearance(1L, 1L, 1, Set.of(), false, Set.of()));
    // getReports 가 쓰는 협력자만 채운다(나머지는 null — asyncRunner 는 생성자가 호출하므로 mock)
    service =
        new ProactiveJobService(
            null,
            executionRepository,
            null,
            null,
            null,
            null,
            mock(ProactiveJobAsyncRunner.class),
            null,
            null,
            null,
            null,
            clearanceResolver,
            null,
            null,
            null);
  }

  private static SecurityLevelSummary level(int rank) {
    return new SecurityLevelSummary(1L, "L" + rank, rank, false, "ALLOW", "ALLOW", "ALLOW", false);
  }

  private static ReportListItemResponse row(String jobName, SecurityLevelSummary level) {
    return new ReportListItemResponse(
        10L, 20L, jobName, "Asia/Seoul", "AI 가 쓴 민감 제목", "민감 요약", LocalDateTime.now(), level);
  }

  private List<ReportListItemResponse> reports(ReportListItemResponse... rows) {
    when(executionRepository.findReportsByUserId(anyLong(), anyInt(), anyInt()))
        .thenReturn(List.of(rows));
    return service.getReports(1L, 20, 0);
  }

  @Test
  void blockedRow_titleBecomesJobName_summaryCleared() {
    ReportListItemResponse r = reports(row("주간 감사", level(5))).get(0);

    assertThat(r.title()).isEqualTo("주간 감사");
    assertThat(r.summary()).isNull();
    assertThat(r.securityLevel()).isNotNull();
  }

  @Test
  void blockedRow_nullJobName_usesFixedTitle() {
    ReportListItemResponse r = reports(row(null, level(5))).get(0);

    assertThat(r.title()).isEqualTo("AI 리포트");
    assertThat(r.summary()).isNull();
  }

  @Test
  void openRows_keepTitleAndSummary() {
    List<ReportListItemResponse> out = reports(row("작업", level(1)), row("작업", null));

    assertThat(out)
        .allSatisfy(
            r -> {
              assertThat(r.title()).isEqualTo("AI 가 쓴 민감 제목");
              assertThat(r.summary()).isEqualTo("민감 요약");
            });
  }
}
