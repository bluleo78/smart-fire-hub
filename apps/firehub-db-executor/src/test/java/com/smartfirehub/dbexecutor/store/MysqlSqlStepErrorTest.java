package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dbexecutor.store.StoreBackend.ScriptError;
import com.smartfirehub.dbexecutor.web.dto.DbError;
import java.util.List;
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
   * REPLACE 비우기 선행문을 실은 요청(outputLock=true)의 잠금 오류(1205·1213)는 「같은 출력에 다른 실행」 안내이고, 코드·SQLState 는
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

  /**
   * 읽기 경로(scriptError)의 잠금 오류(1205·1213)는 출력 비우기가 없으므로 항상 중립 문구이고 코드는 유지된다 — 선행문 단계 판정(outputLock)을
   * 바꿔도 이 경로는 OUTPUT_BUSY 로 가지 않는다는 회귀 방지 시험이다.
   */
  @Test
  void scriptError_lockErrors_areNeutralLockConflict() {
    for (int code : new int[] {1205, 1213}) {
      String raw = "Lock wait timeout exceeded; try restarting transaction";
      ScriptError e =
          MysqlBackend.INSTANCE.scriptError(new DbError(code, "HY000", raw), raw, "own");
      assertThat(e.message()).isEqualTo(MysqlBackend.LOCK_CONFLICT);
      assertThat(e.dbError().code()).isEqualTo(code);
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

  /**
   * 본문 단계의 잠금 오류 중 출력 탓일 수 있는 것은 교착(1213)뿐이다 — 선행 DELETE 가 출력 전체를 잡은 뒤라 본문이 출력 때문에 막히는 경우는 빈 출력끼리
   * 겹친 교착이고, 본문 1205 는 원본 표 등 다른 표·메타데이터 잠금 때문이다(WD-1622).
   */
  @Test
  void bodyLockMayBeOutput_onlyDeadlock() {
    assertThat(MysqlBackend.INSTANCE.bodyLockMayBeOutput(new DbError(1213, "40001", "x"))).isTrue();
    assertThat(MysqlBackend.INSTANCE.bodyLockMayBeOutput(new DbError(1205, "HY000", "x")))
        .isFalse();
    assertThat(MysqlBackend.INSTANCE.bodyLockMayBeOutput(new DbError(1064, "42000", "x")))
        .isFalse();
  }

  private static final String SCHEMA = "GENIA_T5";
  private static final List<String> PRE = List.of("DELETE FROM `GENIA_T5`.`out_t`");

  /** 본문이 출력 표 이름을 식별자로 쓰면(백틱·대소문자 무관) 출력을 다루는 본문이다. */
  @Test
  void bodyReferencesOutput_identifier_isTrue() {
    assertThat(
            MysqlBackend.INSTANCE.bodyReferencesOutput(
                "INSERT INTO `out_t` SELECT * FROM src",
                List.of("DELETE FROM `GENIA_T5`.`out_t`"),
                SCHEMA))
        .isTrue();
    assertThat(
            MysqlBackend.INSTANCE.bodyReferencesOutput(
                "insert into GENIA_T5.OUT_T select 1", PRE, SCHEMA))
        .isTrue();
  }

  /** 이름이 문자열 리터럴·주석에만 있으면 출력을 다루는 본문이 아니다. */
  @Test
  void bodyReferencesOutput_onlyInLiteralOrComment_isFalse() {
    assertThat(
            MysqlBackend.INSTANCE.bodyReferencesOutput(
                "UPDATE other SET tag = 'out_t'", PRE, SCHEMA))
        .isFalse();
    assertThat(
            MysqlBackend.INSTANCE.bodyReferencesOutput(
                "UPDATE other SET a = 1 -- out_t", PRE, SCHEMA))
        .isFalse();
  }

  /** 이름이 앞부분만 겹치는 다른 표(out_t2)·선행문이 없는 요청은 출력을 다루지 않는다. */
  @Test
  void bodyReferencesOutput_prefixOverlapOrNoPre_isFalse() {
    assertThat(
            MysqlBackend.INSTANCE.bodyReferencesOutput("INSERT INTO out_t2 SELECT 1", PRE, SCHEMA))
        .isFalse();
    assertThat(
            MysqlBackend.INSTANCE.bodyReferencesOutput(
                "INSERT INTO out_t SELECT 1", List.of(), SCHEMA))
        .isFalse();
  }

  /** 닫히지 않은 따옴표 등 어휘 분석이 실패하면 예전처럼 출력을 다루는 것으로 본다. */
  @Test
  void bodyReferencesOutput_lexerFailure_isConservativeTrue() {
    assertThat(MysqlBackend.INSTANCE.bodyReferencesOutput("SELECT 'abc", PRE, SCHEMA)).isTrue();
  }
}
