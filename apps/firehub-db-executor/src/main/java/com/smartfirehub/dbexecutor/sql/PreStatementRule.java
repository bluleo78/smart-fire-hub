package com.smartfirehub.dbexecutor.sql;

import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 선행 문장 규칙(스펙 §4.3-1·3). api 가 REPLACE 적재 때 보내는 {@code DELETE FROM "<스키마>"."<테이블>"} 한 형태만, 그 스키마가
 * 요청 테넌트의 스키마일 때만 받는다. MySQL 은 {@link #mysqlDeleteAll} — 백틱 인용 {@code DELETE FROM `<스키마>`.`<테이블>`}
 * 한 형태만 받고 잠금 문장은 없다(WD-1516).
 *
 * <p>Tibero 는 통과하면 같은 테이블의 {@code LOCK TABLE … IN EXCLUSIVE MODE} 를 돌려준다. 실행기는 DELETE 직전에 이 잠금을 별도
 * 문장으로 걸어, 같은 출력에 대한 REPLACE 두 개가 겹쳐도 뒤 실행의 DELETE 가 앞 실행의 커밋 결과를 보게 한다(Python executor 의 {@code
 * pg_advisory_xact_lock} 역할 — 트랜잭션에 묶여 COMMIT·ROLLBACK 때 풀린다).
 */
public final class PreStatementRule {

  /** 거부 문구(사용자에게 그대로 보인다). */
  public static final String REJECTED = "허용되지 않은 선행 문장입니다.";

  /**
   * 테넌트 스키마 이름의 문자 집합(대문자, 예: {@code GENIA_T5}) — 그룹 없는 정규식 조각. 적재 대상 규칙({@link LoadTableRule})도 같은
   * 조각을 써서 두 규칙의 스키마 허용 범위가 갈리지 않게 한다. 그룹을 넣으면 {@link #DELETE_ALL} 의 그룹 번호가 밀리므로 넣지 않는다.
   */
  static final String SCHEMA_CHARS = "[A-Z0-9_]+";

  /**
   * api {@code TiberoPipelineSql.deleteAll} 결과와 정확히 같은 모양. {@code matches()} 로 전체 일치를 요구하므로 뒤에 붙은
   * {@code WHERE}·세미콜론·개행·두 번째 문장은 모두 거부된다.
   */
  private static final Pattern DELETE_ALL =
      Pattern.compile("^DELETE FROM \"(" + SCHEMA_CHARS + ")\"\\.\"([A-Z0-9_$#]+)\"$");

  /**
   * api {@code MysqlPipelineSql.deleteAll} 결과와 정확히 같은 모양 — 백틱으로 인용한 자기 스키마의 앱 테이블 이름({@code
   * [a-z][a-z0-9_]*}) 하나. {@code matches()} 로 전체 일치를 요구하므로 {@code WHERE}·세미콜론·개행·두 번째 문장·대문자 테이블은
   * 모두 거부된다.
   */
  private static final Pattern MYSQL_DELETE_ALL =
      Pattern.compile("^DELETE FROM `(" + SCHEMA_CHARS + ")`\\.`([a-z][a-z0-9_]*)`$");

  private PreStatementRule() {}

  /**
   * 선행 DELETE 를 검증하고 그 테이블의 배타 잠금 문장을 돌려준다.
   *
   * @param deleteStmt api 가 보낸 선행 문장
   * @param tenantSchema 기술자의 스키마(대문자, 예: {@code GENIA_T5})
   * @throws TiberoSqlGuard.Rejected 모양이 다르거나 다른 스키마일 때
   */
  public static String lockFor(String deleteStmt, String tenantSchema) {
    if (deleteStmt == null || tenantSchema == null) {
      throw new TiberoSqlGuard.Rejected(REJECTED);
    }
    Matcher m = DELETE_ALL.matcher(deleteStmt);
    if (!m.matches() || !m.group(1).equals(tenantSchema)) {
      throw new TiberoSqlGuard.Rejected(REJECTED);
    }
    // 검증한 그룹으로 다시 조립한다(입력 문자열을 잠금 문장에 그대로 잇지 않는다).
    return "LOCK TABLE \"" + m.group(1) + "\".\"" + m.group(2) + "\" IN EXCLUSIVE MODE";
  }

  /**
   * MySQL 선행 DELETE 를 검증한다. 모양이 맞으면 아무것도 돌려주지 않는다 — MySQL 의 {@code LOCK TABLES} 는 열린 트랜잭션을 암묵 커밋하므로
   * Tibero 식 잠금 문장을 낼 수 없고, 같은 출력에 대한 동시 실행은 DELETE 자체의 InnoDB 행·gap 잠금이 막는다(스펙 §5.5). 그래서 검증만 하고,
   * 실행기는 검증을 통과한 이 문장을 그대로 실행한다.
   *
   * @param pre api 가 보낸 선행 문장
   * @param tenantSchema 기술자의 스키마(대문자, 예: {@code GENIA_T5})
   * @throws TiberoSqlGuard.Rejected 모양이 다르거나 다른 스키마일 때
   */
  public static void mysqlDeleteAll(String pre, String tenantSchema) {
    if (pre == null || tenantSchema == null) {
      throw new TiberoSqlGuard.Rejected(REJECTED);
    }
    Matcher m = MYSQL_DELETE_ALL.matcher(pre);
    if (!m.matches() || !m.group(1).equals(tenantSchema)) {
      throw new TiberoSqlGuard.Rejected(REJECTED);
    }
  }

  /**
   * MySQL 선행 DELETE 가 비우는 출력 테이블 이름을 꺼낸다 — {@link #mysqlDeleteAll} 과 같은 모양·같은 스키마일 때만 값을 주고, 그 밖에는
   * 예외 없이 빈 값을 준다(거부 판정은 {@link #mysqlDeleteAll} 의 몫이고, 이 메서드는 오류 문구를 고르는 보조 판단에만 쓴다).
   *
   * @param pre api 가 보낸 선행 문장
   * @param tenantSchema 기술자의 스키마(대문자, 예: {@code GENIA_T5})
   * @return 비우는 테이블 이름(소문자), 받는 모양이 아니면 빈 값
   */
  public static Optional<String> mysqlDeleteAllTable(String pre, String tenantSchema) {
    if (pre == null || tenantSchema == null) {
      return Optional.empty();
    }
    Matcher m = MYSQL_DELETE_ALL.matcher(pre);
    if (!m.matches() || !m.group(1).equals(tenantSchema)) {
      return Optional.empty();
    }
    return Optional.of(m.group(2));
  }
}
