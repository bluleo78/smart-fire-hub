package com.smartfirehub.proactive.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.proactive.service.ProactiveReportExportPolicy.BlockReason;
import com.smartfirehub.proactive.service.ProactiveReportExportPolicy.Kind;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessPolicy;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** ProactiveReportExportPolicy 단위 테스트(WD-1421) — 등급·정책·자격 조합별 차단 사유를 검증한다. */
@ExtendWith(MockitoExtension.class)
class ProactiveReportExportPolicyTest {

  private static final long OWNER = 7L;

  @Mock private ClearanceResolver clearanceResolver;
  @InjectMocks private ProactiveReportExportPolicy policy;

  private static SecurityLevelSummary level(String name, int rank, String exportPolicy) {
    return new SecurityLevelSummary(1L, name, rank, false, exportPolicy, "ALLOW", "ALLOW", false);
  }

  private static Clearance clearance(int rank, Set<String> permissions) {
    return new Clearance(OWNER, 1L, rank, Set.of(), false, permissions);
  }

  @Test
  void nullLevel_allows() {
    assertThat(policy.findBlockReason(null, OWNER)).isEmpty();
    verify(clearanceResolver, never()).resolve(anyLong());
  }

  @Test
  void allowPolicy_withRank_allows() {
    when(clearanceResolver.resolve(OWNER)).thenReturn(clearance(3, Set.of()));
    assertThat(policy.findBlockReason(level("일반", 3, "ALLOW"), OWNER)).isEmpty();
  }

  @Test
  void denyPolicy_blocks_evenForAdmin() {
    when(clearanceResolver.resolve(OWNER))
        .thenReturn(clearance(4, Set.of("data:export_restricted")));
    assertThat(policy.findBlockReason(level("기밀", 4, "DENY"), OWNER))
        .contains(new BlockReason(Kind.POLICY, "'기밀' 등급 데이터는 내보낼 수 없습니다."));
  }

  @Test
  void permissionPolicy_withoutPermission_blocks() {
    when(clearanceResolver.resolve(OWNER)).thenReturn(clearance(3, Set.of()));
    assertThat(policy.findBlockReason(level("민감", 3, "PERMISSION"), OWNER))
        .contains(new BlockReason(Kind.POLICY, "'민감' 등급 데이터를 내보내려면 제한 데이터 내보내기 권한이 필요합니다."));
  }

  @Test
  void permissionPolicy_withExportRestricted_allows() {
    when(clearanceResolver.resolve(OWNER))
        .thenReturn(clearance(3, Set.of(DatasetAccessPolicy.EXPORT_RESTRICTED_PERMISSION)));
    assertThat(policy.findBlockReason(level("민감", 3, "PERMISSION"), OWNER)).isEmpty();
  }

  @Test
  void rankBelowLevel_blocks_withViewMessage() {
    when(clearanceResolver.resolve(OWNER)).thenReturn(clearance(2, Set.of()));
    assertThat(policy.findBlockReason(level("민감", 3, "ALLOW"), OWNER))
        .contains(new BlockReason(Kind.LEVEL, ProactiveJobService.REPORT_LEVEL_BLOCKED_MESSAGE));
  }
}
