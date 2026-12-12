package com.smartfirehub.proactive.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.repository.ProactiveJobExecutionRepository;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.dto.SecurityLevelSummary;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/**
 * WD-1423: 발송 직전 리포트 열람 판정 — 주인의 현재 등급(rank)이 리포트 등급보다 낮으면 BLOCKED, 등급이 없으면 VISIBLE, 판정 불가(실행
 * 없음·예외)는 UNKNOWN(fail-closed)이다.
 */
class ReportDeliveryAccessResolverTest {

  private static final long EXEC_ID = 10L;
  private static final long OWNER_ID = 7L;

  private final ProactiveJobExecutionRepository executionRepository =
      mock(ProactiveJobExecutionRepository.class);
  private final ClearanceResolver clearanceResolver = mock(ClearanceResolver.class);
  private final ReportDeliveryAccessResolver resolver =
      new ReportDeliveryAccessResolver(executionRepository, clearanceResolver);

  /** 리포트 등급(rank)만 채운 실행 응답. level 이 null 이면 등급 없는 리포트. */
  private static ProactiveJobExecutionResponse execution(Integer levelRank) {
    SecurityLevelSummary level =
        levelRank == null
            ? null
            : new SecurityLevelSummary(
                1L, "L" + levelRank, levelRank, false, null, null, null, false);
    return new ProactiveJobExecutionResponse(
        EXEC_ID, 1L, "COMPLETED", null, null, null, null, null, null, level);
  }

  private static Clearance clearance(int rank) {
    return Clearance.none(OWNER_ID, 1L).withRank(rank);
  }

  @Test
  void resolve_levelNull_visible() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(null)));

    assertThat(resolver.resolve(EXEC_ID, OWNER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  @Test
  void resolve_ownerRankBelowLevel_blocked() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(3)));
    when(clearanceResolver.resolve(OWNER_ID)).thenReturn(clearance(2));

    assertThat(resolver.resolve(EXEC_ID, OWNER_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  @Test
  void resolve_ownerRankAtOrAbove_visible() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(3)));
    when(clearanceResolver.resolve(OWNER_ID)).thenReturn(clearance(3));

    assertThat(resolver.resolve(EXEC_ID, OWNER_ID)).isEqualTo(ReportDeliveryAccess.VISIBLE);
  }

  @Test
  void resolve_ownerNoRank_blocked() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(1)));
    when(clearanceResolver.resolve(OWNER_ID)).thenReturn(Clearance.none(OWNER_ID, 1L));

    assertThat(resolver.resolve(EXEC_ID, OWNER_ID)).isEqualTo(ReportDeliveryAccess.BLOCKED);
  }

  @Test
  void resolve_executionMissing_unknown() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.empty());

    assertThat(resolver.resolve(EXEC_ID, OWNER_ID)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  @Test
  void resolve_clearanceThrows_unknown() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(3)));
    when(clearanceResolver.resolve(anyLong())).thenThrow(new IllegalStateException("boom"));

    assertThat(resolver.resolve(EXEC_ID, OWNER_ID)).isEqualTo(ReportDeliveryAccess.UNKNOWN);
  }

  // ---- WD-1459: 수신자별 판정 ----

  private static Clearance clearanceOf(long userId, int rank) {
    return Clearance.none(userId, 1L).withRank(rank);
  }

  @Test
  void resolveRecipients_rankBelowBlockedAtOrAboveVisible_readsExecutionOnce() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(3)));
    when(clearanceResolver.resolve(8L)).thenReturn(clearanceOf(8L, 2));
    when(clearanceResolver.resolve(9L)).thenReturn(clearanceOf(9L, 3));

    Map<Long, ReportDeliveryAccess> result = resolver.resolveRecipients(EXEC_ID, List.of(8L, 9L));

    assertThat(result)
        .containsOnlyKeys(8L, 9L)
        .containsEntry(8L, ReportDeliveryAccess.BLOCKED)
        .containsEntry(9L, ReportDeliveryAccess.VISIBLE);
    verify(executionRepository, times(1)).findById(EXEC_ID);
  }

  @Test
  void resolveRecipients_executionMissing_allUnknown() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.empty());

    Map<Long, ReportDeliveryAccess> result = resolver.resolveRecipients(EXEC_ID, List.of(8L, 9L));

    assertThat(result)
        .containsOnlyKeys(8L, 9L)
        .containsEntry(8L, ReportDeliveryAccess.UNKNOWN)
        .containsEntry(9L, ReportDeliveryAccess.UNKNOWN);
  }

  @Test
  void resolveRecipients_levelNull_allVisible() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(null)));

    Map<Long, ReportDeliveryAccess> result = resolver.resolveRecipients(EXEC_ID, List.of(8L, 9L));

    assertThat(result)
        .containsOnlyKeys(8L, 9L)
        .containsEntry(8L, ReportDeliveryAccess.VISIBLE)
        .containsEntry(9L, ReportDeliveryAccess.VISIBLE);
  }

  @Test
  void resolveRecipients_oneUserThrows_onlyThatUserUnknown() {
    when(executionRepository.findById(EXEC_ID)).thenReturn(Optional.of(execution(3)));
    when(clearanceResolver.resolve(8L)).thenThrow(new IllegalStateException("boom"));
    when(clearanceResolver.resolve(9L)).thenReturn(clearanceOf(9L, 3));

    Map<Long, ReportDeliveryAccess> result = resolver.resolveRecipients(EXEC_ID, List.of(8L, 9L));

    assertThat(result)
        .containsEntry(8L, ReportDeliveryAccess.UNKNOWN)
        .containsEntry(9L, ReportDeliveryAccess.VISIBLE);
  }

  @Test
  void resolveRecipients_executionLookupThrows_allUnknown() {
    when(executionRepository.findById(EXEC_ID)).thenThrow(new IllegalStateException("db down"));

    Map<Long, ReportDeliveryAccess> result = resolver.resolveRecipients(EXEC_ID, List.of(8L, 9L));

    assertThat(result)
        .containsOnlyKeys(8L, 9L)
        .containsEntry(8L, ReportDeliveryAccess.UNKNOWN)
        .containsEntry(9L, ReportDeliveryAccess.UNKNOWN);
  }

  @Test
  void notices_matchSpecVerbatim() {
    // 메일 안내는 이번 메일에서 실제로 뺀 것(omitted)만 적는다 — 요약만 빠지면 빈 문자열, 아니면 뺀 전문의 이름(WD-1449).
    String blockedTail = "을 메일에 싣지 않았습니다 — 작업 소유자의 현재 보안 등급으로 열 수 없는 리포트입니다.";
    assertThat(ReportDeliveryAccess.BLOCKED.emailNotice(""))
        .isEqualTo("보안 등급 정책에 따라 리포트 요약" + blockedTail);
    assertThat(ReportDeliveryAccess.BLOCKED.emailNotice("PDF 첨부"))
        .isEqualTo("보안 등급 정책에 따라 리포트 요약과 전문(PDF 첨부)" + blockedTail);
    assertThat(ReportDeliveryAccess.BLOCKED.emailNotice("본문 상세"))
        .isEqualTo("보안 등급 정책에 따라 리포트 요약과 전문(본문 상세)" + blockedTail);
    assertThat(ReportDeliveryAccess.BLOCKED.emailNotice("PDF 첨부·본문 상세"))
        .isEqualTo("보안 등급 정책에 따라 리포트 요약과 전문(PDF 첨부·본문 상세)" + blockedTail);
    String unknownHead = "리포트 보안 등급을 확인하지 못해 ";
    String unknownTail = "을 메일에 싣지 않았습니다.";
    assertThat(ReportDeliveryAccess.UNKNOWN.emailNotice(""))
        .isEqualTo(unknownHead + "리포트 요약" + unknownTail);
    assertThat(ReportDeliveryAccess.UNKNOWN.emailNotice("PDF 첨부"))
        .isEqualTo(unknownHead + "리포트 요약과 전문(PDF 첨부)" + unknownTail);
    assertThat(ReportDeliveryAccess.UNKNOWN.emailNotice("본문 상세"))
        .isEqualTo(unknownHead + "리포트 요약과 전문(본문 상세)" + unknownTail);
    assertThat(ReportDeliveryAccess.UNKNOWN.emailNotice("PDF 첨부·본문 상세"))
        .isEqualTo(unknownHead + "리포트 요약과 전문(PDF 첨부·본문 상세)" + unknownTail);
    assertThat(ReportDeliveryAccess.BLOCKED.shortNotice())
        .isEqualTo("보안 등급 정책에 따라 리포트 요약을 싣지 않았습니다.");
    assertThat(ReportDeliveryAccess.UNKNOWN.shortNotice())
        .isEqualTo("리포트 보안 등급을 확인하지 못해 리포트 요약을 싣지 않았습니다.");
    assertThat(ReportDeliveryAccess.VISIBLE.emailNotice("")).isNull();
    assertThat(ReportDeliveryAccess.VISIBLE.emailNotice("PDF 첨부")).isNull();
    assertThat(ReportDeliveryAccess.VISIBLE.shortNotice()).isNull();
    assertThat(ReportDeliveryAccess.VISIBLE.visible()).isTrue();
    assertThat(ReportDeliveryAccess.BLOCKED.visible()).isFalse();
    assertThat(ReportDeliveryAccess.UNKNOWN.visible()).isFalse();
  }
}
