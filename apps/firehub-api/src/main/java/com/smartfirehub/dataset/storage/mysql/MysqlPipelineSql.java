package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * MySQL 테넌트 파이프라인 SQL 스텝의 적재 문장 생성기(순수 함수, WD-1516). {@code TiberoPipelineSql} 의 MySQL 판이다.
 *
 * <p>package-private {@link MysqlDmlSql} 을 파이프라인 쪽(러너·실행기)이 쓰도록 공개하는 얇은 껍데기다. db-executor 는 문장을 실행만
 * 하므로 api 가 여기서 만든다. MySQL 데이터 테이블은 {@code id}·{@code created_at}·{@code _updated_at} 에 컬럼 기본값이
 * 있어(Tibero 와 달리 시퀀스·트리거가 필요 없다) 삽입 문장은 사용자 컬럼만 적는다.
 *
 * <p>인자의 {@code schema} 는 그대로 인용하는 MySQL database({@code GENIA_T<id>}, 대문자), {@code table}·컬럼은
 * 메타데이터 이름(소문자)이다. 사용자 SQL 결과 컬럼({@code sourcePhysical})은 탐지된 이름 그대로 인용만 한다.
 */
public final class MysqlPipelineSql {

  /**
   * 같은 출력에 다른 실행이 쓰는 중일 때(잠금 대기 초과 1205·교착 1213)의 안내 문구. db-executor 의 {@code
   * MysqlBackend.OUTPUT_BUSY} 와 글자까지 같아야 한다 — 어느 경로(db-executor 의 SQL 스텝, api 의 옮기기)로 부딪쳐도 사용자는 같은
   * 안내를 본다.
   */
  public static final String OUTPUT_BUSY = "같은 출력에 다른 실행이 쓰는 중입니다 — 잠시 뒤 다시 실행하세요";

  /** 교착(Deadlock found when trying to get lock) 코드 — 한쪽 트랜잭션이 통째로 롤백된다. */
  private static final int DEADLOCK = 1213;

  private MysqlPipelineSql() {}

  /**
   * 출력 테이블 전체 삭제(REPLACE 의 선행 문장). db-executor 선행문 검증 정규식({@code ^DELETE FROM `S`.`t`$})과 글자 그대로
   * 같아야 하므로 세미콜론·공백을 붙이지 않는다. {@code TRUNCATE} 는 DDL 이라 암묵 커밋되어 롤백이 안 되므로 쓰지 않는다.
   */
  public static String deleteAll(String schema, String table) {
    return MysqlDmlSql.deleteAll(schema, table);
  }

  /**
   * 스테이징 → 출력 테이블 옮기기 본문({@link MysqlDmlSql#moveFromStaging}). {@code _seq} 순서를 지킨다.
   *
   * @param staging 스테이징 이름({@code stg_<24hex>}, 소문자)
   */
  public static String moveFromStaging(
      String schema, String table, String staging, List<String> columns) {
    return MysqlDmlSql.moveFromStaging(schema, table, staging, columns);
  }

  /**
   * 사용자 SELECT 를 파생 테이블로 감싸 대상 컬럼만 INSERT 한다(추가·덮어쓰기 적재). 파생 테이블 별칭은 필수다(오류 1248). 사용자 SQL 은 끝
   * 세미콜론만 걷고 앞뒤에 개행을 둔다 — 끝이 {@code --} 주석이어도 닫는 괄호가 다음 줄이라 주석에 먹히지 않는다. {@code id}·{@code
   * created_at}·{@code _updated_at} 은 컬럼 기본값이 채운다.
   *
   * @param columns 대상 컬럼(메타데이터 이름)
   * @param sourcePhysical 같은 위치의 사용자 SELECT 결과 열 이름 — 인용만 해서 쓴다
   */
  public static String insertSelect(
      String schema,
      String table,
      List<String> columns,
      List<String> sourcePhysical,
      String userSql) {
    if (columns.size() != sourcePhysical.size()) {
      throw new IllegalArgumentException("대상 컬럼과 원본 열의 개수가 다릅니다");
    }
    List<String> select = new ArrayList<>();
    for (String source : sourcePhysical) {
      select.add("src." + MysqlNames.quote(source));
    }
    return "INSERT INTO "
        + MysqlDmlSql.tbl(schema, table)
        + " ("
        + MysqlDmlSql.cols(columns)
        + ") SELECT "
        + String.join(", ", select)
        + " FROM (\n"
        + MysqlSqlLexer.stripTrailingSemicolon(userSql)
        + "\n) AS src";
  }

  /**
   * 사용자 SELECT 를 소스로 {@code INSERT … SELECT … ON DUPLICATE KEY UPDATE} 한다. 충돌 키는 출력 PK 유일 색인({@code
   * ux_<table>_pk}, 긴 문자열 PK 는 {@code SHA2} 함수 키)이라 호출자는 PK 가 있는 출력만 보낸다. 갱신 절은 PK 가 아닌 컬럼을 파생 테이블
   * 별칭 {@code src} 의 값으로 바꾸고 {@code _updated_at} 을 지금 시각으로 옮긴다 — {@code INSERT … SELECT} 에는 행
   * 별칭({@code AS new})을 쓸 수 없고 {@code VALUES(col)} 은 폐기 예정이라서다(바깥 SELECT 에 {@code GROUP BY} 가 없어
   * {@code src} 컬럼을 참조할 수 있다). 모든 컬럼이 키여도 {@code _updated_at} 이 갱신 절에 있어 절이 비지 않는다.
   *
   * @param pkColumns 키 컬럼(모두 {@code columns} 에 있어야 한다)
   * @throws IllegalArgumentException 키 컬럼이 SELECT 결과 컬럼에 없을 때
   */
  public static String mergeSelect(
      String schema, String table, List<String> columns, List<String> pkColumns, String userSql) {
    for (String pk : pkColumns) {
      if (!columns.contains(pk)) {
        throw new IllegalArgumentException("MERGE 키 컬럼이 SELECT 결과에 없습니다: " + pk);
      }
    }
    Set<String> pkSet = Set.copyOf(pkColumns);
    List<String> sets = new ArrayList<>();
    for (String c : columns) {
      if (!pkSet.contains(c)) {
        sets.add(MysqlDmlSql.col(c) + " = src." + MysqlDmlSql.col(c));
      }
    }
    sets.add("`_updated_at` = CURRENT_TIMESTAMP(6)");
    return insertSelect(schema, table, columns, columns, userSql)
        + " ON DUPLICATE KEY UPDATE "
        + String.join(", ", sets);
  }

  /** 잠금 대기 초과(1205)·교착(1213)인가 — 예외 체인을 본다. */
  public static boolean isOutputBusy(Throwable error) {
    return MysqlErrors.hasCode(error, MysqlErrors.LOCK_WAIT_TIMEOUT)
        || MysqlErrors.hasCode(error, DEADLOCK);
  }

  /**
   * 잠금 오류면 {@link #OUTPUT_BUSY} 안내의 {@link ScriptExecutionException} 을, 아니면 null 을 돌려준다. 옮기기 호출부가
   * 던지기 전에 쓴다 — 롤백이라 출력은 그대로이고 사용자는 잠시 뒤 다시 실행하면 된다.
   */
  public static ScriptExecutionException busyOrNull(Throwable error) {
    return isOutputBusy(error) ? new ScriptExecutionException(OUTPUT_BUSY, error) : null;
  }
}
