package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dbexecutor.store.StoreBackend.ScriptError;
import com.smartfirehub.dbexecutor.web.dto.DbError;
import org.junit.jupiter.api.Test;

/**
 * MySQL 파이프라인 SQL(/execute/sql) 오류 문구 — 권한 거부 원문의 소유 계정·루틴 이름이 사용자 화면으로 새지 않는지 고정한다(WD-1516 코드 리뷰
 * 후속). api 는 이 문구를 접두만 붙여 그대로 보인다.
 */
class MysqlSqlStepErrorTest {

  private static final String RAW_ROUTINE =
      "execute command denied to user 'GENIA_T5'@'%' for routine 'other.fn'";
  private static final String RAW_TABLE =
      "SELECT command denied to user 'GENIA_T5'@'%' for table 'secret'";

  /** 함수 실행 권한 없음(1370)은 고정 문구로 바뀌고 코드·상태는 유지된다. */
  @Test
  void routineDenied_isNeutral() {
    ScriptError e =
        MysqlBackend.INSTANCE.sqlStepError(
            new DbError(1370, "42000", RAW_ROUTINE), RAW_ROUTINE, false);
    assertThat(e.message()).isEqualTo(MysqlBackend.FUNCTION_DENIED).doesNotContain("GENIA_T5");
    assertThat(e.dbError().code()).isEqualTo(1370);
    assertThat(e.dbError().sqlState()).isEqualTo("42000");
    assertThat(e.dbError().message()).doesNotContain("GENIA_T5");
  }

  /** 테이블(1142)·열(1143) 권한 없음은 같은 중립 문구이고 계정·테이블 이름을 싣지 않는다. */
  @Test
  void tableAndColumnDenied_areNeutral() {
    for (int code : new int[] {1142, 1143}) {
      ScriptError e =
          MysqlBackend.INSTANCE.sqlStepError(
              new DbError(code, "42000", RAW_TABLE), RAW_TABLE, false);
      assertThat(e.message()).isEqualTo(MysqlBackend.ACCESS_DENIED);
      assertThat(e.message()).doesNotContain("GENIA_T5").doesNotContain("secret");
      assertThat(e.dbError().code()).isEqualTo(code);
      assertThat(e.dbError().message()).doesNotContain("GENIA_T5");
    }
  }

  /** 그 밖의 오류(예: 문법 1064)는 원문 그대로다 — 사용자가 SQL 을 고칠 단서다. */
  @Test
  void otherErrors_keepRawMessage() {
    String raw = "You have an error in your SQL syntax near 'FORM'";
    ScriptError e = MysqlBackend.INSTANCE.sqlStepError(new DbError(1064, "42000", raw), raw, false);
    assertThat(e.message()).isEqualTo(raw);
  }

  /**
   * REPLACE 비우기 선행문을 실은 요청(clearsOutput=true)의 잠금 오류(1205·1213)는 「같은 출력에 다른 실행」 안내이고, 코드·SQLState 는
   * 유지되며 드라이버 원문은 싣지 않는다.
   */
  @Test
  void lockError_withClearStatement_isOutputBusy() {
    for (int code : new int[] {1205, 1213}) {
      String raw = "Lock wait timeout exceeded; try restarting transaction";
      ScriptError e =
          MysqlBackend.INSTANCE.sqlStepError(new DbError(code, "HY000", raw), raw, true);
      assertThat(e.message()).isEqualTo(MysqlBackend.OUTPUT_BUSY);
      assertThat(e.dbError().code()).isEqualTo(code);
      assertThat(e.dbError().sqlState()).isEqualTo("HY000");
      assertThat(e.dbError().message()).isEqualTo(MysqlBackend.OUTPUT_BUSY);
    }
  }

  /**
   * 선행문이 없는 요청(사용자 DML·APPEND·MERGE)의 잠금 오류는 출력 탓이라 단정하지 않는 중립 문구다 — 코드·SQLState 는 유지되고 원문도 계정 이름도
   * 싣지 않는다.
   */
  @Test
  void lockError_withoutClearStatement_isNeutral() {
    for (int code : new int[] {1205, 1213}) {
      String raw = "Deadlock found when trying to get lock on 'GENIA_T5'@'%'";
      ScriptError e =
          MysqlBackend.INSTANCE.sqlStepError(new DbError(code, "40001", raw), raw, false);
      assertThat(e.message()).isEqualTo(MysqlBackend.LOCK_CONFLICT);
      assertThat(e.message()).isNotEqualTo(MysqlBackend.OUTPUT_BUSY).doesNotContain("GENIA_T5");
      assertThat(e.dbError().code()).isEqualTo(code);
      assertThat(e.dbError().sqlState()).isEqualTo("40001");
      assertThat(e.dbError().message()).isEqualTo(MysqlBackend.LOCK_CONFLICT);
    }
  }

  /** MERGE 원본 키 중복 검사의 오류(1292, 표식 포함)는 가로채지 않고 원문 그대로 api 로 보낸다 — api 가 코드와 표식으로 알아본다. */
  @Test
  void mergeDuplicateKeyError_passesThroughRaw() {
    String raw = "Incorrect datetime value: 'FIREHUB_MERGE_DUPLICATE_KEY'";
    ScriptError e = MysqlBackend.INSTANCE.sqlStepError(new DbError(1292, "22007", raw), raw, false);
    assertThat(e.message()).isEqualTo(raw);
    assertThat(e.dbError().code()).isEqualTo(1292);
  }
}
