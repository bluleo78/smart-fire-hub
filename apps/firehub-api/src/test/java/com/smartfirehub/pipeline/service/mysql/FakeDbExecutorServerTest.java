package com.smartfirehub.pipeline.service.mysql;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * 가짜 db-executor 의 잠금 오류 판정표 시험(WD-1622 리뷰 후속) — 가짜가 진짜 db-executor({@code SqlRunner}·{@code
 * MysqlBackend})보다 넓게 OUTPUT_BUSY 로 답하면 api 쪽 회귀를 숨기므로, 진짜 판정표와 같은지 줄마다 확인한다.
 */
class FakeDbExecutorServerTest {

  private static final List<String> CLEAR_OUT = List.of("DELETE FROM `t_1`.`out_t`");

  /** 출력 테이블에 쓰는 본문 — REPLACE 본문 모양. */
  private static final String WRITES_OUTPUT = "INSERT INTO `t_1`.`out_t` SELECT * FROM `t_1`.`src`";

  @Test
  void preStatementLockErrors_areOutputBusy() {
    // 선행(출력 비우기) 단계의 잠금 오류는 코드와 본문에 상관없이 출력 탓이다.
    assertThat(FakeDbExecutorServer.outputLock(true, 1205, "SELECT 1", CLEAR_OUT)).isTrue();
    assertThat(FakeDbExecutorServer.outputLock(true, 1213, "SELECT 1", CLEAR_OUT)).isTrue();
  }

  @Test
  void bodyLockWaitTimeout_isNeutral_evenWhenBodyWritesOutput() {
    // 본문의 1205 는 대개 원본 표 잠금이라 출력 탓으로 단정하지 않는다.
    assertThat(FakeDbExecutorServer.outputLock(false, 1205, WRITES_OUTPUT, CLEAR_OUT)).isFalse();
  }

  @Test
  void bodyDeadlock_isOutputBusyOnlyWhenBodyReferencesOutput() {
    String otherTable = "INSERT INTO `t_1`.`out_t2` SELECT * FROM `t_1`.`src`";
    assertThat(FakeDbExecutorServer.outputLock(false, 1213, WRITES_OUTPUT, CLEAR_OUT)).isTrue();
    // 이름이 앞부분만 겹치는 다른 표(out_t2)는 출력이 아니다.
    assertThat(FakeDbExecutorServer.outputLock(false, 1213, otherTable, CLEAR_OUT)).isFalse();
  }

  @Test
  void requestWithoutPreStatements_isNeutral() {
    // 선행문이 없는 사용자 DML·APPEND·MERGE 는 비우는 출력이 없으므로 늘 중립 문구다.
    assertThat(FakeDbExecutorServer.outputLock(false, 1213, WRITES_OUTPUT, List.of())).isFalse();
    assertThat(FakeDbExecutorServer.outputLock(false, 1205, WRITES_OUTPUT, List.of())).isFalse();
  }
}
