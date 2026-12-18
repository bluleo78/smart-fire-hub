package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.storage.tibero.TiberoDialect;
import com.smartfirehub.pipeline.service.executor.ExecutorClient.DbError;
import com.smartfirehub.pipeline.service.executor.ExecutorClient.PgError;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;

/**
 * {@link PipelineSqlErrorMessages} 단위 테스트(WD-111) — SQLState 분류 안내, 원문 조립(주 메시지·DETAIL·HINT 만),
 * jOOQ 래핑 예외에서 내부 SQL 제거, 실행기 오류 문자열의 위치 표시 줄 제거. 실제 파이프라인 실행으로 저장되는 문구는 {@code
 * PipelineStepErrorMessageIntegrationTest} 가 검증한다.
 */
class PipelineSqlErrorMessagesTest {

  /** 서버가 보내는 구조화 오류 — 필드 코드 S·C(SQLState)·M(메시지)·D(세부)·P(위치), NUL 구분. */
  private static PSQLException pgError(String state, String message, String detail) {
    String raw =
        "SERROR\0C"
            + state
            + "\0M"
            + message
            + "\0"
            + (detail != null ? "D" + detail + "\0" : "")
            + "P15\0";
    return new PSQLException(new ServerErrorMessage(raw));
  }

  private static PgError pg(String state) {
    return new PgError(state, "msg", null, null, null);
  }

  /** 흔한 SQLState 마다 고칠 방법을 담은 안내가 고정 문구로 나온다(분류가 깨지면 일반 안내로 떨어져 실패한다). */
  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      value = {
        "23505|같은 키 값이 이미 있습니다",
        "23505|로드 전략(REPLACE·APPEND·MERGE)과 기본 키 설정을 확인하세요",
        "23502|비워 둘 수 없는데 빈 값(NULL)이 들어갔습니다",
        "23503|연결(참조)된 항목이 없거나",
        "23514|제약 조건(CHECK)",
        "21000|키별로 한 행만 나오도록",
        "42703|SQL 에 없는 컬럼 이름이 있습니다",
        "42P01|SQL 에서 참조한 테이블이 없습니다",
        "42601|SQL 문법 오류가 있습니다",
        "42883|없는 함수이거나",
        "42804|CAST(값 AS 타입)",
        "42702|테이블 별칭을 붙여",
        "42501|SQL 문제가 아니라 권한 설정 문제",
        "57014|실행 시간 제한을 넘거나",
        "40P01|다른 작업과 충돌해",
        "22012|0 으로 나누는 계산",
        "22P02|컬럼 타입에 맞지 않는 형식의 값이 있습니다. SQL 결과 값이",
        "22001|글자 수 제한",
        "22003|숫자 범위를 넘는 값",
        "XX000|데이터베이스가 SQL 실행을 거부했습니다"
      })
  void guide_classifiesCommonSqlStates(String state, String expected) {
    assertThat(PipelineSqlErrorMessages.guide(pg(state))).contains(expected);
  }

  /** 권한 오류 안내는 SQL 을 고치라고 하지 않는다(#682 — 올바른 스키마 한정자를 떼는 사고). */
  /** 연결 풀에서 연결을 얻지 못한 실패(Hikari 대기 시간 초과 — jOOQ 가 감싸 던진다)는 내부 풀 이름·영어 원문 대신 한국어 안내만 남긴다(WD-439). */
  @Test
  void connectionUnavailable_showsKoreanGuideWithoutPoolName() {
    Exception hikari =
        new org.jooq.exception.DataAccessException(
            "Error getting connection from data source HikariDataSource (pipeline-tenant-1-pool)",
            new java.sql.SQLTransientConnectionException(
                "pipeline-tenant-1-pool - Connection is not available, request timed out after"
                    + " 30012ms (total=2, active=2, idle=0, waiting=1)"));

    String message =
        PipelineSqlErrorMessages.describe(PipelineSqlErrorMessages.EXECUTION_PREFIX, hikari);

    assertThat(message)
        .isEqualTo("SQL 실행 실패: 동시에 실행 중인 파이프라인이 많아 데이터베이스 연결을 얻지 못했습니다. 잠시 뒤 다시 실행하세요")
        .doesNotContain("pipeline-tenant")
        .doesNotContain("Connection is not available");
  }

  /** 같은 예외형이라도 DB 에 닿지 못한 실패(원인 예외가 붙음)는 동시 실행 탓으로 바꾸지 않고 원문을 남긴다. */
  @Test
  void connectionRefused_keepsRawCause() {
    Exception refused =
        new java.sql.SQLTransientConnectionException(
            "pipeline-tenant-1-pool - Connection is not available, request timed out after 30000ms",
            new java.net.ConnectException("Connection refused"));

    assertThat(
            PipelineSqlErrorMessages.describe(PipelineSqlErrorMessages.EXECUTION_PREFIX, refused))
        .doesNotContain("동시에 실행 중인")
        .contains("Connection refused");
  }

  @Test
  void permissionDenied_doesNotTellUserToFixSql() {
    assertThat(PipelineSqlErrorMessages.guide(pg("42501"))).doesNotContain("SQL 을 고쳐");
  }

  /** NOT NULL 위반은 서버가 알려 준 컬럼명을 안내에 쓴다. */
  @Test
  void notNull_namesColumnWhenKnown() {
    assertThat(
            PipelineSqlErrorMessages.guide(
                new PgError("23502", "null value in column", null, null, "amount")))
        .startsWith("'amount' 컬럼은 비워 둘 수 없는데");
  }

  /** 22xxx 사유 문장은 데이터셋 쓰기와 같은 번역기(DataExceptionTranslator)에서 온다 — 길이 상한·컬럼명까지 같다. */
  @Test
  void dataError_reusesDatasetTranslatorSentence() {
    assertThat(
            PipelineSqlErrorMessages.guide(
                new PgError(
                    "22001", "value too long for type character varying(10)", null, null, "code")))
        .startsWith("'code' 컬럼에 글자 수 제한(최대 10자)을 넘는 값이 있습니다. ");
  }

  /**
   * jOOQ 래핑 예외(메시지에 실행 SQL 전체가 메아리)에서 서버 구조화 오류만 꺼내 "접두: 안내\n원인: 원문" 을 만든다 — 내부 INSERT 문·Position 은
   * 없다.
   */
  @Test
  void describe_fromJooqWrappedException_dropsInternalSqlAndPosition() {
    Exception wrapped =
        new org.jooq.exception.DataAccessException(
            "SQL [INSERT INTO data.\"out_orders\" (\"k\") SELECT k FROM data.\"src\"]; ERROR: duplicate"
                + " key value violates unique constraint \"ux_out_orders_pk\"",
            pgError(
                "23505",
                "duplicate key value violates unique constraint \"ux_out_orders_pk\"",
                "Key (k)=(1) already exists."));

    String msg =
        PipelineSqlErrorMessages.describe(PipelineSqlErrorMessages.EXECUTION_PREFIX, wrapped);

    assertThat(msg)
        .startsWith("SQL 실행 실패: 같은 키 값이 이미 있습니다.")
        .endsWith(
            "\n원인: ERROR: duplicate key value violates unique constraint \"ux_out_orders_pk\"\n"
                + "DETAIL: Key (k)=(1) already exists.")
        .doesNotContain("INSERT INTO")
        .doesNotContain("SQL [")
        .doesNotContain("Position");
  }

  /** 서버 구조화 오류가 없으면(연결 실패 등) 근본 원인 메시지만 — 바깥 jOOQ 메시지의 SQL 은 싣지 않는다. */
  @Test
  void describe_withoutServerError_usesRootCauseMessage() {
    Exception wrapped =
        new org.jooq.exception.DataAccessException(
            "SQL [SELECT * FROM (SELECT 1) AS _probe LIMIT 0]; connection refused",
            new RuntimeException("connection refused"));

    assertThat(PipelineSqlErrorMessages.describe(PipelineSqlErrorMessages.PROBE_PREFIX, wrapped))
        .isEqualTo("SQL 컬럼 타입 분석 실패: connection refused");
  }

  /** 원문에는 HINT 도 싣는다(고칠 방법의 단서). */
  @Test
  void rawText_includesDetailAndHintOnly() {
    assertThat(
            PipelineSqlErrorMessages.rawText(
                new PgError(
                    "42883", "function foo(integer) does not exist", null, "No function.", null)))
        .isEqualTo("ERROR: function foo(integer) does not exist\nHINT: No function.");
  }

  /** 실행기 구조화 오류가 있으면 예외 경로와 같은 문구다. */
  @Test
  void describeExecutorError_withStructuredError_matchesExceptionPath() {
    PgError pg = new PgError("42703", "column \"nope\" does not exist", null, null, null);
    assertThat(
            PipelineSqlErrorMessages.describeExecutorError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX,
                pg,
                "column \"nope\" does not exist\nLINE 1: INSERT"))
        .isEqualTo(
            "SQL 실행 실패: SQL 에 없는 컬럼 이름이 있습니다. 컬럼 이름 철자와 참조한 테이블에 그 컬럼이 있는지 확인하세요.\n"
                + "원인: ERROR: column \"nope\" does not exist");
  }

  /**
   * WD-261 §5.3 — PG SQL 단계 시간 초과의 화면 문구에 실행기의 「N초」 한국어 문구가 나온다.
   *
   * <p>재현(수정 전): 실행기가 시간 초과 때 {@code error}="실행 시간이 50초를 넘어 취소했습니다." 와 함께 {@code pg_error}(57014)를
   * 보내 이 메서드가 {@code pg_error} 를 골랐고, 화면에는 일반 안내 + 영어 원문만 남아 「50초」가 사라졌다. 수정: 실행기가 시간 초과를
   * db-executor 와 같은 모양(구조화 오류 없음 — {@code pg_error}·{@code db_error} null)으로 보낸다. 구조화 오류가 없다는 응답의
   * 모양이 「실행기 문구가 곧 사용자 문구」라는 신호다(Tibero {@link PipelineSqlErrorMessages#describeTiberoError} 와 같은
   * 규칙) — 문구 모양은 보지 않는다.
   *
   * <p>이 테스트는 api 쪽 계약만 고정한다(구조화 오류가 없으면 실행기 문구가 그대로 나온다). 실행기가 실제로 {@code pg_error} 를 null 로 보내는지의
   * 회귀 방어는 executor(Python) 테스트가 맡는다.
   */
  @Test
  void describeExecutorError_pgTimeout_showsExecutorKoreanSeconds() {
    assertThat(
            PipelineSqlErrorMessages.describeExecutorError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX, null, "실행 시간이 50초를 넘어 취소했습니다."))
        .isEqualTo("SQL 실행 실패: 실행 시간이 50초를 넘어 취소했습니다.");
  }

  /** 선행 문장(출력 비우기) 시간 초과 문구도 같은 신호(구조화 오류 없음)로 화면까지 그대로 간다(WD-261·WD-262). */
  @Test
  void describeExecutorError_pgPreStatementTimeout_showsExecutorKoreanText() {
    assertThat(
            PipelineSqlErrorMessages.describeExecutorError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX,
                null,
                "기존 출력 정리(선행 문장)가 1800초 안에 끝나지 않아 취소했습니다."))
        .isEqualTo("SQL 실행 실패: 기존 출력 정리(선행 문장)가 1800초 안에 끝나지 않아 취소했습니다.");
  }

  /** PG 시간 초과 화면 문구가 Tibero(db-executor) 같은 상황의 문구와 같다 — 두 실행기가 같은 응답 값을 보내므로 같은 문장이 된다. */
  @Test
  void describeExecutorError_timeout_sameAsTiberoTimeout() {
    for (String executorText :
        List.of("실행 시간이 50초를 넘어 취소했습니다.", "기존 출력 정리(선행 문장)가 1800초 안에 끝나지 않아 취소했습니다.")) {
      assertThat(
              PipelineSqlErrorMessages.describeExecutorError(
                  PipelineSqlErrorMessages.EXECUTION_PREFIX, null, executorText))
          .isEqualTo(
              PipelineSqlErrorMessages.describeTiberoError(
                  PipelineSqlErrorMessages.EXECUTION_PREFIX, null, executorText));
    }
  }

  /**
   * 구조화 오류(57014)가 있으면 — 실행기가 관리자 취소처럼 제한보다 일찍 끝난 취소로 판정해 원문과 함께 보낸 경우 — 지금처럼 「시간 제한을 넘거나 취소되어」 안내
   * + 원문이다. 「N초」 문구로 바꾸지 않는다(관리자 취소가 시간 초과로 보이면 안 된다, 스펙 §2).
   */
  @Test
  void describeExecutorError_pgCancelWithStructuredError_keepsGenericGuide() {
    PgError pg = new PgError("57014", "canceling statement due to user request", null, null, null);
    assertThat(
            PipelineSqlErrorMessages.describeExecutorError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX,
                pg,
                "canceling statement due to user request"))
        .isEqualTo(
            "SQL 실행 실패: 실행 시간 제한을 넘거나 취소되어 SQL 실행이 중단되었습니다. 조건을 좁히거나 처리량을 줄여 다시 실행하세요.\n"
                + "원인: ERROR: canceling statement due to user request");
  }

  /** 구조화 오류가 없으면 오류 문자열을 쓰되 위치 표시 줄과 캐럿 줄만 걷어낸다(DETAIL 은 남긴다). */
  @Test
  void describeExecutorError_withoutStructuredError_stripsPositionLines() {
    String error =
        "duplicate key value violates unique constraint \"ux\"\n"
            + "DETAIL:  Key (k)=(1) already exists.\n"
            + "LINE 1: INSERT INTO \"data\".\"out\" (\"k\") SELECT 1\n"
            + "        ^\n";
    assertThat(
            PipelineSqlErrorMessages.describeExecutorError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX, null, error))
        .isEqualTo(
            "SQL 실행 실패: duplicate key value violates unique constraint \"ux\"\n"
                + "DETAIL:  Key (k)=(1) already exists.");
  }

  /**
   * MERGE 키 중복(21000 + "cannot affect row a second time")은 구조화 오류의 SQLState·주 메시지로 판정해 PK 를 짚는다.
   */
  @Test
  void mergeError_structuredDuplicateKey_namesPkColumns() {
    PgError pg =
        new PgError(
            "21000",
            "ON CONFLICT DO UPDATE command cannot affect row a second time",
            null,
            null,
            null);
    assertThat(PipelineSqlErrorMessages.describeMergeError(pg, null, List.of("code")))
        .isEqualTo("SQL 결과에 같은 키(code)가 두 번 이상 나옵니다. 키별로 한 행만 나오도록 SQL을 수정하세요.");
  }

  /**
   * 같은 21000 이라도 스칼라 하위 쿼리가 여러 행을 낸 오류는 MERGE 키 안내가 아니다 — SQLState 만으로 판정하면 오역된다. 일반 안내(guide)로
   * 넘긴다.
   */
  @Test
  void mergeError_sameSqlStateOtherCause_isNotTranslated() {
    PgError pg =
        new PgError(
            "21000",
            "more than one row returned by a subquery used as an expression",
            null,
            null,
            null);
    assertThat(
            PipelineSqlErrorMessages.describeMergeError(
                pg, "cannot affect row a second time", List.of("code")))
        .isNull();
  }

  /** PK 유니크 인덱스 무효(42P10 + ON CONFLICT 문구)는 PK 재지정 안내. */
  @Test
  void mergeError_structuredNoUniqueConstraint_asksToReassignPk() {
    PgError pg =
        new PgError(
            "42P10",
            "there is no unique or exclusion constraint matching the ON CONFLICT specification",
            null,
            null,
            null);
    assertThat(PipelineSqlErrorMessages.describeMergeError(pg, null, List.of("a", "b")))
        .isEqualTo("출력 데이터셋의 PK(a, b) 유니크 인덱스가 유효하지 않습니다. 데이터셋 설정에서 PK 를 다시 지정한 뒤 다시 실행하세요.");
  }

  /** 구조화 오류가 없으면(구버전 실행기·PG 오류를 감싸지 않은 예외) 오류 문자열 부분 일치로 폴백한다. */
  @Test
  void mergeError_withoutStructuredError_fallsBackToMessageMatch() {
    assertThat(
            PipelineSqlErrorMessages.describeMergeError(
                null,
                "ERROR: ON CONFLICT DO UPDATE command cannot affect row a second time",
                List.of("k")))
        .startsWith("SQL 결과에 같은 키(k)");
    assertThat(PipelineSqlErrorMessages.describeMergeError(null, "ERROR: boom", List.of("k")))
        .isNull();
  }

  // ── Tibero(db-executor db_error) 분기(WD-77, 스펙 §5.3) ─────────────────────────────────────

  /** Tibero 코드(음수 자체 코드·Oracle 호환 양수 코드)마다 PG 판과 같은 뜻의 안내가 나온다. */
  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      value = {
        "-10007|같은 키 값이 이미 있습니다",
        "1|같은 키 값이 이미 있습니다",
        "-4008|같은 키 값이 이미 있습니다",
        "-10021|키별로 한 행만 나오도록",
        "30926|키별로 한 행만 나오도록",
        "-10005|비워 둘 수 없는데 빈 값(NULL)이 들어갔습니다",
        "1400|비워 둘 수 없는데 빈 값(NULL)이 들어갔습니다",
        "-11048|글자 수 제한",
        "12899|글자 수 제한",
        "-8033|SQL 에서 참조한 테이블이 없습니다",
        "942|SQL 에서 참조한 테이블이 없습니다",
        "-12040|실행 시간 제한을 넘거나 취소되어",
        // 데이터 오류(WD-261, 실서버 측정 2026-10-27) — PG 22003·22P02·22007·22008 과 같은 문구
        "-5111|숫자 범위를 넘는 값이 있습니다",
        "-5074|컬럼 타입에 맞지 않는 형식의 값이 있습니다",
        "-5113|올바르지 않거나 허용 범위를 벗어난 날짜·시간 값이 있습니다",
        "-5114|올바르지 않거나 허용 범위를 벗어난 날짜·시간 값이 있습니다",
        "-99999|데이터베이스가 SQL 실행을 거부했습니다"
      })
  void tiberoError_classifiesKnownCodesLikePg(int code, String expected) {
    String msg =
        PipelineSqlErrorMessages.describeTiberoError(
            PipelineSqlErrorMessages.EXECUTION_PREFIX,
            new DbError(code, "JDBC" + code + ":raw"),
            "JDBC" + code + ":raw");
    assertThat(msg).startsWith("SQL 실행 실패: ").contains(expected);
    // 원문은 실행기가 준 저장소 메시지 그대로 — 구분 줄 뒤에 둔다(PG 판과 같은 모양).
    assertThat(msg).endsWith("\n원인: JDBC" + code + ":raw");
  }

  /** 측정한 Tibero 데이터 오류 코드는 PG SQLState 와 같은 안내 문장·상태값으로 옮겨진다(WD-261). */
  @ParameterizedTest
  @CsvSource({"-5111,22003", "-5074,22P02", "-5113,22007", "-5114,22008"})
  void tiberoError_dataErrorCodes_mapToPgSqlStateAndSameGuide(int code, String sqlState) {
    assertThat(TiberoDialect.sqlState(code)).isEqualTo(sqlState);
    assertThat(
            PipelineSqlErrorMessages.describeTiberoError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX,
                new DbError(code, "JDBC" + code + ":raw"),
                null))
        .isEqualTo(
            "SQL 실행 실패: "
                + PipelineSqlErrorMessages.guide(pg(sqlState))
                + "\n원인: JDBC"
                + code
                + ":raw");
  }

  /** 측정하지 않은 Oracle 양수 코드(ORA-01722·01438·01861 등)는 데이터 오류로 추측하지 않는다. */
  @ParameterizedTest
  @CsvSource({"1722", "1438", "1861", "1830", "1843"})
  void tiberoError_unmeasuredOracleDataCodes_stayGeneric(int code) {
    assertThat(TiberoDialect.sqlState(code)).isEqualTo("XX000");
  }

  /** PG 판과 같은 안내 문장을 그대로 쓴다 — 두 판의 문구가 갈라지지 않게. */
  @Test
  void tiberoError_guideIsSameSentenceAsPg() {
    assertThat(
            PipelineSqlErrorMessages.describeTiberoError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX,
                new DbError(-10007, "JDBC-10007:UNIQUE constraint violation"),
                null))
        .isEqualTo(
            "SQL 실행 실패: "
                + PipelineSqlErrorMessages.guide(pg("23505"))
                + "\n원인: JDBC-10007:UNIQUE constraint violation");
  }

  /**
   * 오류 위치는 사용자 SQL 기준 줄 번호로 고친다. 실행기가 사용자 SQL 을 감싼 첫 줄(프로브 {@code SELECT * FROM (}·적재 {@code INSERT
   * … FROM (}·{@code MERGE … USING (}) 다음 줄부터 싣기 때문에 Tibero 가 알려 주는 줄은 하나 크다(실서버 측정 2026-10-23). 소스
   * 이름 자리의 {@code of null} 도 걷어낸다.
   */
  @Test
  void tiberoError_positionLineIsRelativeToUserSql() {
    String raw =
        "JDBC-8026:Invalid identifier.\nat line 3, column 21 of null:\nSELECT region, SUM(x)\n"
            + "                   ^";
    assertThat(
            PipelineSqlErrorMessages.describeTiberoError(
                PipelineSqlErrorMessages.PROBE_PREFIX, new DbError(-8026, raw), raw))
        .endsWith(
            "\n원인: JDBC-8026:Invalid identifier.\nat line 2, column 21:\nSELECT region, SUM(x)\n"
                + "                   ^");
  }

  /** 감싼 첫 줄에서 난 오류(사용자 SQL 밖)는 사용자 기준 줄이 없으므로 위치 줄만 걷어낸다 — 0번째 줄을 보이지 않는다. */
  @Test
  void tiberoError_positionOnWrapperLine_isDropped() {
    String raw = "JDBC-8006:Missing FROM keyword.\nat line 1, column 9 of null:";
    assertThat(
            PipelineSqlErrorMessages.describeTiberoError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX, new DbError(-8006, raw), raw))
        .endsWith("\n원인: JDBC-8006:Missing FROM keyword.");
  }

  /** db_error 가 없으면(검증 거부·연결 실패처럼 DB 오류가 아니면) 실행기 문구를 그대로 쓴다 — 안내를 추측해 붙이지 않는다. */
  @Test
  void tiberoError_withoutDbError_usesExecutorMessage() {
    assertThat(
            PipelineSqlErrorMessages.describeTiberoError(
                PipelineSqlErrorMessages.PROBE_PREFIX, null, "테넌트 저장소에 연결하지 못했습니다."))
        .isEqualTo("SQL 컬럼 타입 분석 실패: 테넌트 저장소에 연결하지 못했습니다.");
  }

  /** MERGE 원본 키 중복(실서버 측정 -10021·-4008, Oracle 30926)은 PG 의 21000 과 같은 문구로 출력 PK 를 짚는다. */
  @ParameterizedTest
  @CsvSource({
    "-10021,JDBC-10021:Inconsistent set of rows in source tables.",
    "-4008,JDBC-4008:Duplicate unique key found during multi insert.",
    "30926,ORA-30926: unable to get a stable set of rows in the source tables"
  })
  void tiberoMergeError_sourceDuplicate_sameMessageAsPg(int code, String message) {
    String pgMessage =
        PipelineSqlErrorMessages.describeMergeError(
            new PgError("21000", MergeSqlBuilder.DUPLICATE_KEY_PG_MESSAGE, null, null, null),
            null,
            List.of("a", "b"));
    assertThat(
            PipelineSqlErrorMessages.describeTiberoMergeError(
                new DbError(code, message), message, List.of("a", "b")))
        .isNotNull()
        .isEqualTo(pgMessage);
  }

  /** 구조화 코드가 없으면 메시지 표기(JDBC-10021:)로 폴백하고, MERGE 문맥이 아닌 오류는 null(호출부가 일반 문구를 쓴다). */
  @Test
  void tiberoMergeError_fallbackAndNonMergeCodes() {
    assertThat(
            PipelineSqlErrorMessages.describeTiberoMergeError(
                null, "JDBC-10021:Inconsistent set of rows in source tables.", List.of("k")))
        .startsWith("SQL 결과에 같은 키(k)");
    assertThat(
            PipelineSqlErrorMessages.describeTiberoMergeError(
                new DbError(-10007, "JDBC-10007:UNIQUE constraint violation"), null, List.of("k")))
        .isNull();
    assertThat(PipelineSqlErrorMessages.describeTiberoMergeError(null, "boom", List.of("k")))
        .isNull();
  }

  /** Tibero 테이블 없음 안내(WD-76 분석 조회용) — 파이프라인 42P01 문장과 같고, 다른 코드는 null. */
  @Test
  void tiberoMissingTableGuide_onlyForTableNotFoundCodes() {
    String expected = "SQL 에서 참조한 테이블이 없습니다. 테이블 이름과 스키마 한정자를 확인하세요.";
    assertThat(PipelineSqlErrorMessages.tiberoMissingTableGuide(-8033)).isEqualTo(expected);
    assertThat(PipelineSqlErrorMessages.tiberoMissingTableGuide(942)).isEqualTo(expected);
    assertThat(PipelineSqlErrorMessages.tiberoMissingTableGuide(-8026)).isNull();
    assertThat(PipelineSqlErrorMessages.tiberoMissingTableGuide(-8034)).isNull();
  }

  /** MySQL 은 db-executor 가 이미 중립 문구로 바꾼 error 를 그대로 접두 뒤에 붙인다(WD-1516) — Tibero 번역 규칙을 거치지 않는다. */
  @Test
  void describeMysqlError_keepsExecutorErrorAsIs_prefixOnly() {
    DbError err = new DbError(1213, "Deadlock found when trying to get lock");

    assertThat(
            PipelineSqlErrorMessages.describeMysqlError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX,
                err,
                "같은 출력에 다른 실행이 쓰는 중입니다 — 잠시 뒤 다시 실행하세요"))
        .isEqualTo("SQL 실행 실패: 같은 출력에 다른 실행이 쓰는 중입니다 — 잠시 뒤 다시 실행하세요");
    // db_error 가 없어도(검증 거부·연결 실패) 같은 모양이다.
    assertThat(
            PipelineSqlErrorMessages.describeMysqlError(
                PipelineSqlErrorMessages.PROBE_PREFIX, null, "연결 실패"))
        .isEqualTo(PipelineSqlErrorMessages.PROBE_PREFIX + ": 연결 실패");
    // error 가 비면 db_error 메시지로 폴백하고, 둘 다 없으면 접두만 남는다(null 이 문구에 섞이지 않는다).
    assertThat(
            PipelineSqlErrorMessages.describeMysqlError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX, new DbError(1, "원문"), " "))
        .isEqualTo("SQL 실행 실패: 원문");
    assertThat(
            PipelineSqlErrorMessages.describeMysqlError(
                PipelineSqlErrorMessages.EXECUTION_PREFIX, null, null))
        .isEqualTo("SQL 실행 실패: ");
  }
}
