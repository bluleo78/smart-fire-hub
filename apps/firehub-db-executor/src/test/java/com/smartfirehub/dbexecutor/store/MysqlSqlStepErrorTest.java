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
        MysqlBackend.INSTANCE.sqlStepError(new DbError(1370, "42000", RAW_ROUTINE), RAW_ROUTINE);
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
          MysqlBackend.INSTANCE.sqlStepError(new DbError(code, "42000", RAW_TABLE), RAW_TABLE);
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
    ScriptError e = MysqlBackend.INSTANCE.sqlStepError(new DbError(1064, "42000", raw), raw);
    assertThat(e.message()).isEqualTo(raw);
  }
}
