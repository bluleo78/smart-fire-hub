package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * MySQL DDL·통계 SQL 을 만드는 순수 빌더(WD-1511). Tibero 의 {@code TiberoDdlSql} 에 해당한다.
 *
 * <p>왜 따로 두는가: 실행(커넥션·보상·오류 번역)과 문자열 생성을 분리하면 실서버 없이 SQL 을 정확히 고정해 검증할 수 있다. 모든 식별자는 {@link
 * MysqlNames} 로 백틱 인용하며(백틱·NUL 이 있으면 {@link InvalidTableNameException}), 스키마(database)는 호출자가 준 값을
 * 그대로 인용한다. 반환값은 실행 순서대로의 SQL 이다.
 *
 * <p>색인 키 한도: 문자열 열이 {@link MysqlTypes#KEY_PREFIX_CHARS} 자를 넘길 수 있으면(TEXT·긴 VARCHAR) 필드 색인에는
 * 접두({@code col(768)})만, PK 유일 색인에는 해시 함수 키({@code (SHA2(col,256))})를 건다. PK 는 열 하나가 짧아도 키 전체가
 * 3072바이트를 넘으면 모든 문자열 열을 해시로 건다({@link #pkParts}). 접두 색인으로 유일성을 걸면 앞 768자만 같은 서로 다른 값이 막히기 때문에 PK 는
 * 해시를 쓴다.
 */
public final class MysqlDdlSql {

  /**
   * 테이블 옵션 — 문자 단위·대소문자 구분·끝 공백 구분(NO PAD, utf8mb4_0900_bin)으로 PG 와 같은 키 의미를 갖게 한다. PAD SPACE 인
   * utf8mb4_bin 은 'abc' 와 'abc ' 를 같은 키로 보지만 SHA2 해시 키는 구분해서 열 길이에 따라 충돌 여부가 달라졌다.
   */
  private static final String TABLE_OPTIONS = "DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin";

  /** 통계 쿼리의 실행 시간 상한(초) — 서버 측 힌트와 드라이버 쿼리 제한이 같은 값을 쓴다. */
  static final int STATS_TIMEOUT_SECONDS = 30;

  /** 통계 쿼리의 서버 측 실행 시간 상한 힌트 — 큰 테이블의 전체 스캔이 서버에 남지 않게 한다. {@code SELECT} 바로 뒤에 놓아야 먹는다. */
  private static final String STATS_TIMEOUT_HINT =
      "/*+ MAX_EXECUTION_TIME(" + STATS_TIMEOUT_SECONDS * 1000 + ") */";

  private MysqlDdlSql() {}

  /**
   * PK 유일 색인의 한 열.
   *
   * @param column 컬럼 이름
   * @param longString 이 키에서 SHA2 함수 키로 거는 열인지 — 키 전체 크기로 정한다({@link MysqlTypes#hashedKeyColumns})
   */
  public record PkPart(String column, boolean longString) {}

  /**
   * PK 키 열 목록에서 해시 여부를 키 전체 기준으로 정해 {@link PkPart} 목록을 만든다. PK 색인을 만드는 모든 호출자(생성·재생성·컬럼 타입 변경·복구)가
   * 이 한 곳을 써서 판정이 같게 한다.
   */
  public static List<PkPart> pkParts(List<MysqlTypes.KeyColumn> columns) {
    Set<String> hashed = MysqlTypes.hashedKeyColumns(columns);
    return columns.stream()
        .map(k -> new PkPart(k.name(), hashed.contains(k.name().toLowerCase(Locale.ROOT))))
        .toList();
  }

  /**
   * 테이블 생성 순서: {@code CREATE TABLE}(시스템 컬럼 + 사용자 컬럼) → 필드 색인 → PK 유일 색인(PK 열이 있으면) → {@code
   * _updated_at} 색인.
   *
   * @throws InvalidTableNameException 사용자 컬럼이 시스템 컬럼 이름이거나 식별자에 백틱·NUL 이 있을 때
   */
  public static List<String> createTable(
      String schema, String table, List<DatasetColumnRequest> columns) {
    for (DatasetColumnRequest c : columns) {
      // 시스템 컬럼(id·import_id·created_at·_updated_at)은 이 빌더가 넣거나 예약이므로 사용자 컬럼으로 오면 거부한다 — PG·Tibero 와
      // 같은 400.
      rejectSystemColumn(c.columnName());
    }
    String qt = MysqlNames.qualified(schema, table);
    List<String> out = new ArrayList<>();

    StringBuilder ddl = new StringBuilder("CREATE TABLE " + qt + " (");
    ddl.append("`id` BIGINT AUTO_INCREMENT PRIMARY KEY, `import_id` BIGINT");
    for (DatasetColumnRequest c : columns) {
      ddl.append(", ").append(columnDefinition(c));
    }
    // 트리거 없이 행이 바뀔 때마다 갱신 시각이 옮겨 가도록 열 속성(ON UPDATE)으로 둔다.
    // PG 와 같은 순서로 사용자 컬럼 뒤에 생성 시각, 그 뒤에 갱신 시각을 둔다.
    ddl.append(", `created_at` DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)");
    ddl.append(
        ", `_updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)"
            + " ON UPDATE CURRENT_TIMESTAMP(6)");
    ddl.append(") ").append(TABLE_OPTIONS);
    out.add(ddl.toString());

    for (DatasetColumnRequest c : columns) {
      if (c.isIndexed()) {
        out.add(createFieldIndex(schema, table, c.columnName(), c.dataType(), c.maxLength()));
      }
    }
    List<PkPart> pk =
        pkParts(
            columns.stream()
                .filter(DatasetColumnRequest::isPrimaryKey)
                .map(c -> new MysqlTypes.KeyColumn(c.columnName(), c.dataType(), c.maxLength()))
                .toList());
    if (!pk.isEmpty()) {
      out.add(createPkIndex(schema, table, pk));
    }
    out.add(
        "CREATE INDEX "
            + MysqlNames.quote(MysqlNames.updatedAtIndex(table))
            + " ON "
            + qt
            + " ("
            + MysqlNames.quote(ReservedColumnNames.UPDATED_AT_COLUMN)
            + ")");
    return out;
  }

  /**
   * 사용자 컬럼 이름이 시스템 예약 컬럼({@link ReservedColumnNames#MYSQL})이면 PG·Tibero 와 같은 형식의 400 으로 거부한다.
   * 목록·판정·문구는 다른 백엔드와 같은 단일 출처를 쓴다.
   *
   * @throws InvalidTableNameException 시스템 예약 컬럼 이름일 때
   */
  public static void rejectSystemColumn(String columnName) {
    if (ReservedColumnNames.contains(ReservedColumnNames.MYSQL, columnName)) {
      throw new InvalidTableNameException(
          ReservedColumnNames.message(columnName, ReservedColumnNames.MYSQL));
    }
  }

  /** 컬럼 추가 + (지정 시) 필드 색인. */
  public static List<String> addColumn(String schema, String table, DatasetColumnRequest column) {
    rejectSystemColumn(column.columnName());
    List<String> out = new ArrayList<>();
    out.add(
        "ALTER TABLE "
            + MysqlNames.qualified(schema, table)
            + " ADD COLUMN "
            + columnDefinition(column));
    if (column.isIndexed()) {
      out.add(
          createFieldIndex(
              schema, table, column.columnName(), column.dataType(), column.maxLength()));
    }
    return out;
  }

  /** 컬럼 삭제(그 컬럼만 걸린 색인은 MySQL 이 함께 정리한다). */
  public static String dropColumn(String schema, String table, String column) {
    return "ALTER TABLE "
        + MysqlNames.qualified(schema, table)
        + " DROP COLUMN "
        + MysqlNames.quote(column);
  }

  /** 컬럼 이름 변경({@code RENAME COLUMN}). 새 이름이 시스템 컬럼이면 거부한다. */
  public static String renameColumn(String schema, String table, String oldName, String newName) {
    rejectSystemColumn(newName);
    return "ALTER TABLE "
        + MysqlNames.qualified(schema, table)
        + " RENAME COLUMN "
        + MysqlNames.quote(oldName)
        + " TO "
        + MysqlNames.quote(newName);
  }

  /** 필드 색인 생성. 긴 문자열 열이면 접두 {@code (col(768))} 로 건다. */
  public static String createFieldIndex(
      String schema, String table, String column, String dataType, Integer maxLength) {
    String key = MysqlNames.quote(column);
    if (MysqlTypes.isLongString(dataType, maxLength)) {
      key += "(" + MysqlTypes.KEY_PREFIX_CHARS + ")";
    }
    return "CREATE INDEX "
        + MysqlNames.quote(MysqlNames.fieldIndex(table, column))
        + " ON "
        + MysqlNames.qualified(schema, table)
        + " ("
        + key
        + ")";
  }

  /** 색인 삭제. {@code indexName} 은 이미 파생된 색인 이름이다({@link MysqlNames#fieldIndex} 등). */
  public static String dropIndex(String schema, String table, String indexName) {
    return "DROP INDEX "
        + MysqlNames.quote(indexName)
        + " ON "
        + MysqlNames.qualified(schema, table);
  }

  /** 색인 이름 변경(컬럼 이름 변경에 맞춰 파생 이름을 옮길 때). 두 인자 모두 이미 파생된 색인 이름이다. */
  public static String renameIndex(String schema, String table, String oldName, String newName) {
    return "ALTER TABLE "
        + MysqlNames.qualified(schema, table)
        + " RENAME INDEX "
        + MysqlNames.quote(oldName)
        + " TO "
        + MysqlNames.quote(newName);
  }

  /**
   * PK 유일 색인 생성. 긴 문자열 열은 {@code (SHA2(col,256))} 함수 키 부분으로 걸어 접두 색인과 달리 값 전체에 대해 유일성을 보장한다(함수 키
   * 부분은 괄호가 한 겹 더 필요하다).
   *
   * @throws IllegalArgumentException 열이 하나도 없을 때
   */
  public static String createPkIndex(String schema, String table, List<PkPart> parts) {
    if (parts.isEmpty()) {
      throw new IllegalArgumentException("PK 컬럼이 없습니다");
    }
    List<String> keys = new ArrayList<>();
    for (PkPart p : parts) {
      String qc = MysqlNames.quote(p.column());
      keys.add(p.longString() ? "(SHA2(" + qc + ",256))" : qc);
    }
    return "CREATE UNIQUE INDEX "
        + MysqlNames.quote(MysqlNames.pkIndex(table))
        + " ON "
        + MysqlNames.qualified(schema, table)
        + " ("
        + String.join(", ", keys)
        + ")";
  }

  /** 테이블 삭제. 없으면 무시한다({@code IF EXISTS}). */
  public static String dropTable(String schema, String table) {
    return "DROP TABLE IF EXISTS " + MysqlNames.qualified(schema, table);
  }

  /** 원본과 같은 구조(컬럼·색인)의 빈 테이블을 만든다. 데이터는 {@link #copyRows} 로 옮긴다. */
  public static String createLike(String schema, String source, String target) {
    return "CREATE TABLE "
        + MysqlNames.qualified(schema, target)
        + " LIKE "
        + MysqlNames.qualified(schema, source);
  }

  /**
   * 원본의 사용자 컬럼 값과 {@code created_at} 을 대상으로 복사한다(PG 의 CTAS 가 사용자 컬럼 + {@code created_at} 을 고르는 것과
   * 같다). 복제본은 새 데이터셋이므로 {@code id} 는 {@code AUTO_INCREMENT} 로 1 부터 새로 매기고, {@code import_id} 는
   * NULL, {@code _updated_at} 은 기본값(복제 시각)으로 시작한다. 새 {@code id} 가 원본 순서를 따르도록 {@code ORDER BY id} 로
   * 옮긴다.
   */
  public static String copyRows(
      String schema, String source, String target, List<String> userColumns) {
    List<String> cols = new ArrayList<>();
    for (String c : userColumns) {
      cols.add(MysqlNames.quote(c));
    }
    cols.add("`created_at`");
    String list = String.join(", ", cols);
    return "INSERT INTO "
        + MysqlNames.qualified(schema, target)
        + " ("
        + list
        + ") SELECT "
        + list
        + " FROM "
        + MysqlNames.qualified(schema, source)
        + " ORDER BY `id`";
  }

  /**
   * 테이블 교체: 현재 테이블을 {@code old} 로, {@code temp} 를 현재 이름으로 한 문장에서 옮긴다. {@code RENAME TABLE} 은 원자적이라
   * 중간에 이름이 비는 순간이 없다.
   */
  public static String swap(String schema, String table, String temp, String old) {
    return "RENAME TABLE "
        + MysqlNames.qualified(schema, table)
        + " TO "
        + MysqlNames.qualified(schema, old)
        + ", "
        + MysqlNames.qualified(schema, temp)
        + " TO "
        + MysqlNames.qualified(schema, table);
  }

  /**
   * 컬럼 통계 집계 쿼리: 총건수·NULL 수·고유값 수·최소/최대. MIN/MAX 는 컬럼의 실제 타입 순서로 집계한 뒤 문자열로 바꾼다(문자열로 먼저 바꾸면 사전순이
   * 된다). 논리 타입이 숫자(INTEGER·DECIMAL)면 {@code AVG_VAL} 평균 열을 더한다(타입이 null 이면 평균 없음) — MySQL 의
   * 정수·DECIMAL 평균은 소수 4자리로 잘리므로 DOUBLE 로 바꿔 평균한다(PG 와 같은 정밀도). 결과 열 이름은 Tibero 와 같다.
   */
  public static String columnStats(String schema, String table, String column, String dataType) {
    String qc = MysqlNames.quote(column);
    return "SELECT "
        + STATS_TIMEOUT_HINT
        + " COUNT(*) AS TOTAL, COUNT(*) - COUNT("
        + qc
        + ") AS NULL_COUNT, COUNT(DISTINCT "
        + qc
        + ") AS DISTINCT_COUNT, CAST(MIN("
        + qc
        + ") AS CHAR) AS MIN_VAL, CAST(MAX("
        + qc
        + ") AS CHAR) AS MAX_VAL"
        + (isNumeric(dataType) ? ", AVG(CAST(" + qc + " AS DOUBLE)) AS AVG_VAL" : "")
        + " FROM "
        + MysqlNames.qualified(schema, table);
  }

  /**
   * 빈도 상위 {@code limit} 개 값. 동률은 값 순으로 결정적으로 자른다. 결과 열은 {@code VAL}(문자열)·{@code CNT}.
   *
   * @throws IllegalArgumentException limit 가 1 미만일 때
   */
  public static String topValues(String schema, String table, String column, int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit 는 1 이상이어야 합니다: " + limit);
    }
    String qc = MysqlNames.quote(column);
    return "SELECT "
        + STATS_TIMEOUT_HINT
        + " CAST("
        + qc
        + " AS CHAR) AS VAL, COUNT(*) AS CNT FROM "
        + MysqlNames.qualified(schema, table)
        + " WHERE "
        + qc
        + " IS NOT NULL GROUP BY "
        + qc
        + " ORDER BY COUNT(*) DESC, "
        + qc
        + " LIMIT "
        + limit;
  }

  /**
   * {@code MODIFY COLUMN} 한 문장 — 타입 변경과 NOT NULL 켜기/끄기가 함께 쓴다. 컬럼 정의를 통째로 바꾸므로 타입과 NULL 여부를 함께 적어야
   * 기존 제약이 유지된다. 기존 데이터 변환은 MySQL 의 암묵 변환에 맡긴다(변환 불가 값이 있으면 DB 가 거부한다).
   *
   * @param nullable 변경 후의 NULL 허용 여부(타입만 바꿀 때는 호출자가 카탈로그에서 읽어 넘긴다)
   */
  public static String modifyColumn(
      String schema,
      String table,
      String column,
      String dataType,
      Integer maxLength,
      boolean nullable) {
    return "ALTER TABLE "
        + MysqlNames.qualified(schema, table)
        + " MODIFY COLUMN "
        + MysqlNames.quote(column)
        + " "
        + MysqlTypes.columnDdl(dataType, maxLength)
        + (nullable ? " NULL" : " NOT NULL");
  }

  /** 사용자 컬럼 정의 조각: 이름 + 타입 [+ NOT NULL]. */
  private static String columnDefinition(DatasetColumnRequest c) {
    return MysqlNames.quote(c.columnName())
        + " "
        + MysqlTypes.columnDdl(c.dataType(), c.maxLength())
        + (c.isNullable() ? "" : " NOT NULL");
  }

  /** 평균을 내는 논리 타입(INTEGER·DECIMAL — PG·Tibero 와 같다)인지. */
  static boolean isNumeric(String dataType) {
    if (dataType == null) {
      return false;
    }
    String t = dataType.trim().toUpperCase(Locale.ROOT);
    return "INTEGER".equals(t) || "DECIMAL".equals(t);
  }
}
