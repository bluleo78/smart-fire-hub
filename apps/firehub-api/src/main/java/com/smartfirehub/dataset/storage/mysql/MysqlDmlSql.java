package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.storage.DataTableNames;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * MySQL DML·조회 SQL 빌더(순수 함수, WD-1512). 연결·바인딩은 {@link MysqlDataRowStore} 가 맡고 여기서는 문자열만 만든다. Tibero
 * 의 {@code TiberoDmlSql} 에 해당한다.
 *
 * <p>모든 이름은 {@link DataTableNames} 로 형식을 검증한 뒤 {@link MysqlNames} 의 백틱으로 인용해 SQL 주입을 막는다(스키마는 호출자가
 * 준 값 그대로 인용). 값은 항상 {@code ?} 바인드이며, 바인드 순서는 각 메서드 Javadoc 에 적는다. 시스템 컬럼 규칙: {@code id} 는 {@code
 * AUTO_INCREMENT}, {@code _updated_at} 은 쓰기마다 {@code CURRENT_TIMESTAMP(6)}, {@code created_at} 은 컬럼
 * 기본값에 맡긴다.
 */
final class MysqlDmlSql {

  private MysqlDmlSql() {}

  // ---------- 이름·검색 헬퍼 ----------

  /** 메타데이터 테이블 이름을 검증하고 {@code `SCHEMA`.`table`} 로 한정한다. */
  static String tbl(String schema, String table) {
    DataTableNames.validate(table);
    return MysqlNames.qualified(schema, table);
  }

  /** 메타데이터 컬럼 이름을 검증하고 {@code `col`} 로 인용한다. */
  static String col(String name) {
    DataTableNames.validate(name);
    return MysqlNames.quote(name);
  }

  /** 컬럼 목록을 {@code `a`, `b`} 로 잇는다. */
  static String cols(List<String> names) {
    List<String> out = new ArrayList<>();
    for (String n : names) {
      out.add(col(n));
    }
    return String.join(", ", out);
  }

  /** 자리표시자 목록 {@code "?, ?, ..."}({@code n} 개) — INSERT VALUES·IN 목록이 같은 모양을 쓴다. */
  static String placeholders(int n) {
    return String.join(", ", Collections.nCopies(n, "?"));
  }

  /**
   * 검색 패턴: 사용자 입력의 {@code \}·{@code %}·{@code _} 를 {@code \} 로 이스케이프해 와일드카드로 새지 않게 하고 앞뒤에 {@code %}
   * 를 붙인다. {@link #searchClause} 의 {@code ESCAPE '\\'} 와 짝이다.
   */
  static String searchPattern(String input) {
    return "%" + DataTableNames.escapeLike(input) + "%";
  }

  /**
   * 컬럼 하나를 검색용 문자열로 바꾸는 식. 불리언(TINYINT(1))은 PG {@code CAST(c AS TEXT)} 처럼 {@code true}/{@code
   * false} 로 검색되도록 {@code CASE} 로, 나머지는 {@code CAST(c AS CHAR)}(날짜·숫자 포함 — 서버가 세션 설정과 무관한 고정 모양으로
   * 바꾼다). 문자 집합을 {@code utf8mb4} 로 못박아 뒤따르는 {@code COLLATE} 가 연결 문자 집합에 흔들리지 않게 한다.
   *
   * @param logicalType 카탈로그의 논리 타입({@link MysqlCatalog.ColumnInfo#logicalType}). 모르면 null
   */
  private static String searchText(String column, String logicalType) {
    String quoted = col(column);
    if ("BOOLEAN".equalsIgnoreCase(logicalType)) {
      return "CAST(CASE WHEN "
          + quoted
          + " THEN 'true' WHEN NOT "
          + quoted
          + " THEN 'false' END AS CHAR CHARACTER SET utf8mb4)";
    }
    return "CAST(" + quoted + " AS CHAR CHARACTER SET utf8mb4)";
  }

  /**
   * 검색 컬럼들을 OR 로 묶은 {@code WHERE} 절. 컬럼마다 바인드 하나. 컬럼이 없으면 빈 문자열.
   *
   * <p>대소문자는 무시하되 악센트는 구분한다(PG {@code ILIKE} 와 같다: {@code café} 검색은 {@code cafe} 를 찾지 않는다) — 컬럼이
   * {@code utf8mb4_bin} 이라 그대로는 대소문자를 구분하므로 비교 쪽에 {@code utf8mb4_0900_as_ci}(악센트 구분·대소문자 무시)를 건다.
   * 명시 {@code COLLATE} 가 우선이라 {@code ?} 쪽 연결 정렬 규칙과 섞여도 안전하다. {@code ESCAPE '\\'} 의 SQL 문자열 {@code
   * '\\'} 은 역슬래시 한 글자다(MySQL 문자열 리터럴의 이스케이프).
   *
   * @param types {컬럼명(소문자) → 논리 타입}. 비어 있으면 모든 컬럼이 {@code CAST(c AS CHAR)}
   */
  static String searchClause(List<String> searchColumns, Map<String, String> types) {
    if (searchColumns.isEmpty()) {
      return "";
    }
    List<String> parts = new ArrayList<>();
    for (String c : searchColumns) {
      parts.add(searchText(c, types.get(c)) + " COLLATE utf8mb4_0900_as_ci LIKE ? ESCAPE '\\\\'");
    }
    return " WHERE (" + String.join(" OR ", parts) + ")";
  }

  /**
   * 정렬 절. 정렬 컬럼은 이름 형식만 검증하고(없는 컬럼이면 DB 가 오류를 낸다) 방향은 대소문자 무시 {@code desc} 만 내림차순으로 받는다 — 방향이
   * 화이트리스트라 SQL 에 임의 문자열이 들어가지 않는다. PG·Tibero 와 같이 NULL 은 방향과 무관하게 맨 뒤다(MySQL 은 NULL 이 오름차순에서 맨 앞이라
   * {@code (col IS NULL)} 을 앞세운다). 정렬 컬럼이 {@code id} 가 아니면 {@code id} 를 보조 정렬로 붙여 같은 값이 많아도 페이지 사이에
   * 행이 빠지거나 겹치지 않게 한다(정렬이 비결정적이면 {@code LIMIT/OFFSET} 이 어긋난다). 정렬 컬럼이 없으면 id 순.
   */
  private static String orderBy(String sortBy, String sortDir) {
    if (sortBy == null) {
      return "`id`";
    }
    String dir = "desc".equalsIgnoreCase(sortDir) ? "DESC" : "ASC";
    if ("id".equals(sortBy)) {
      return "`id` " + dir;
    }
    String quoted = col(sortBy);
    return "(" + quoted + " IS NULL), " + quoted + " " + dir + ", `id`";
  }

  // ---------- 조회 ----------

  /**
   * 검색·정렬·페이징 조회. 바인드 순서: 검색 패턴(검색 컬럼 수만큼), limit(size), offset. 컬럼 목록이 비면 {@code *}.
   *
   * @param types {컬럼명(소문자) → 논리 타입}. 검색이 없으면 {@code Map.of()}
   */
  static String select(
      String schema,
      String table,
      List<String> columns,
      List<String> searchColumns,
      String sortBy,
      String sortDir,
      Map<String, String> types) {
    String outer = columns.isEmpty() ? "*" : "`id`, " + cols(columns);
    return "SELECT "
        + outer
        + " FROM "
        + tbl(schema, table)
        + searchClause(searchColumns, types)
        + " ORDER BY "
        + orderBy(sortBy, sortDir)
        + " LIMIT ? OFFSET ?";
  }

  /** id 키셋 조회(WD-1833). 바인드 순서: {@code id > afterId}, limit(size). 컬럼 목록이 비면 id 만. */
  static String selectAfter(String schema, String table, List<String> columns) {
    String list = columns.isEmpty() ? "`id`" : "`id`, " + cols(columns);
    return "SELECT "
        + list
        + " FROM "
        + tbl(schema, table)
        + " WHERE `id` > ? ORDER BY `id` LIMIT ?";
  }

  /**
   * 검색 조건에 맞는 행 수. 바인드: 검색 패턴.
   *
   * @param types {컬럼명(소문자) → 논리 타입}. 검색이 없으면 {@code Map.of()}
   */
  static String count(
      String schema, String table, List<String> searchColumns, Map<String, String> types) {
    return "SELECT COUNT(*) FROM " + tbl(schema, table) + searchClause(searchColumns, types);
  }

  /** 단건 조회(PG 와 같이 {@code created_at} 포함). 바인드: id. */
  static String getRow(String schema, String table, List<String> columns) {
    String list = columns.isEmpty() ? "" : cols(columns) + ", ";
    return "SELECT `id`, " + list + "`created_at` FROM " + tbl(schema, table) + " WHERE `id` = ?";
  }

  /**
   * 유일성 판정용 집계 한 번: 컬럼 1 = 전체 행 수, 컬럼 2 = PK 조합의 고유 값 수(같으면 유일). PG 의 {@code COUNT(DISTINCT (a,
   * b))} 와 같은 NULL 의미를 따른다: 단일 컬럼은 NULL 을 세지 않고({@code COUNT(DISTINCT a)} — NULL 이 있으면 유일하지 않음),
   * 복합은 NULL 이 섞인 조합도 하나의 값으로 센다 — MySQL 의 {@code COUNT(DISTINCT a, b)} 는 NULL 이 하나라도 낀 행을 빼므로 쓰지
   * 않고 {@code GROUP BY} 묶음 수를 센다 ({@code GROUP BY} 는 NULL 을 한 묶음으로 본다). 빈 테이블은 {@code SUM} 이 NULL
   * 이라 {@code COALESCE} 로 0.
   */
  static String uniqueness(String schema, String table, List<String> pkColumns) {
    if (pkColumns.size() == 1) {
      return "SELECT COUNT(*), COUNT(DISTINCT " + cols(pkColumns) + ") FROM " + tbl(schema, table);
    }
    return "SELECT COALESCE(SUM(cnt__), 0), COUNT(*) FROM (SELECT COUNT(*) AS cnt__ FROM "
        + tbl(schema, table)
        + " GROUP BY "
        + cols(pkColumns)
        + ") g__";
  }

  /** NULL 존재 확인: 첫 NULL 행에서 멈추도록 {@code LIMIT 1}. 행이 한 건이라도 나오면 NULL 이 있다. */
  static String hasNulls(String schema, String table, String column) {
    return "SELECT 1 FROM " + tbl(schema, table) + " WHERE " + col(column) + " IS NULL LIMIT 1";
  }

  /** 중복 PK 조합과 개수. 바인드: limit. 결과 키는 {@code <pk…>, duplicate_count}(PG 와 같다). */
  static String duplicates(String schema, String table, List<String> pkColumns) {
    String pk = cols(pkColumns);
    return "SELECT "
        + pk
        + ", COUNT(*) AS duplicate_count FROM "
        + tbl(schema, table)
        + " GROUP BY "
        + pk
        + " HAVING COUNT(*) > 1 LIMIT ?";
  }

  // ---------- 쓰기 ----------

  /**
   * 단건 INSERT({@code id} 는 {@code AUTO_INCREMENT}). 배치는 JDBC addBatch 로 같은 문장을 반복하고, 단건은 {@code
   * RETURN_GENERATED_KEYS} 로 id 를 받는다. 바인드: [importId], 컬럼들.
   *
   * @param withImportId true 면 {@code import_id} 를 첫 바인드로 채운다
   */
  static String insert(String schema, String table, List<String> columns, boolean withImportId) {
    List<String> names = new ArrayList<>();
    List<String> values = new ArrayList<>();
    if (withImportId) {
      names.add("`import_id`");
      values.add("?");
    }
    for (String c : columns) {
      names.add(col(c));
      values.add("?");
    }
    names.add("`_updated_at`");
    values.add("CURRENT_TIMESTAMP(6)");
    return "INSERT INTO "
        + tbl(schema, table)
        + " ("
        + String.join(", ", names)
        + ") VALUES ("
        + String.join(", ", values)
        + ")";
  }

  /** id 로 수정. 바인드: 컬럼들, id. */
  static String update(String schema, String table, List<String> columns) {
    List<String> sets = new ArrayList<>();
    for (String c : columns) {
      sets.add(col(c) + " = ?");
    }
    sets.add("`_updated_at` = CURRENT_TIMESTAMP(6)");
    return "UPDATE " + tbl(schema, table) + " SET " + String.join(", ", sets) + " WHERE `id` = ?";
  }

  /** id 목록 삭제. 바인드: id n 개. */
  static String deleteByIds(String schema, String table, int n) {
    return "DELETE FROM " + tbl(schema, table) + " WHERE `id` IN (" + placeholders(n) + ")";
  }

  /** 전체 삭제(TRUNCATE 는 DDL 이라 암묵 커밋 — 교체 실패 시 기존 행이 사라지므로 쓰지 않는다). */
  static String deleteAll(String schema, String table) {
    return "DELETE FROM " + tbl(schema, table);
  }

  /**
   * 스테이징 → 출력 테이블 옮기기(WD-1516). 사용자 컬럼만 {@code _seq} 순서로 복사하고 {@code _updated_at} 은 지금 시각으로 채운다 —
   * {@code id}·{@code created_at} 은 컬럼 기본값이 채운다. 스테이징을 {@code ORDER BY _seq} 로 읽어 {@code id} 가 입력
   * 순서대로 매겨지게 한다. 같은 트랜잭션 안의 {@link #deleteAll} 뒤에 실행하면 REPLACE, 단독이면 APPEND 다. 바인드 없음.
   */
  static String moveFromStaging(String schema, String table, String staging, List<String> columns) {
    return "INSERT INTO "
        + tbl(schema, table)
        + " ("
        + cols(columns)
        + ", `_updated_at`) SELECT "
        + cols(columns)
        + ", CURRENT_TIMESTAMP(6) FROM "
        + tbl(schema, staging)
        + " ORDER BY `_seq`";
  }

  // ---------- upsert ----------

  /**
   * PK 기준 upsert. 행 별칭({@code AS new})으로 갱신 값을 참조한다 — {@code VALUES(col)} 은 8.0.20 부터 폐기 예정이다. PK
   * 컬럼은 충돌 키라 갱신하지 않고, {@code _updated_at} 은 충돌해 갱신될 때도 움직인다(모든 컬럼이 키여도 갱신 절이 비지 않는다). 영향 행 수로
   * 삽입/갱신을 세지 않는다 — 호출자가 먼저 기존 키를 세어 둔다. 바인드: [importId], 컬럼들.
   *
   * @param withImportId true 면 {@code import_id} 를 첫 바인드로 채우고 갱신 때도 새 값으로 바꾼다
   */
  static String upsert(
      String schema,
      String table,
      List<String> columns,
      List<String> pkColumns,
      boolean withImportId) {
    List<String> sets = nonPkAssignments(columns, pkColumns, "new.");
    if (withImportId) {
      sets.add("`import_id` = new.`import_id`");
    }
    sets.add("`_updated_at` = new.`_updated_at`");
    return insert(schema, table, columns, withImportId)
        + " AS new ON DUPLICATE KEY UPDATE "
        + String.join(", ", sets);
  }

  /**
   * 키 컬럼 하나의 같음 조건. 해시 키({@code SHA2(col,256)} 함수 키)로 색인된 컬럼은 {@code SHA2(l.c,256) = SHA2(r.c,256)}
   * 를 앞세워 함수 키 색인을 쓸 수 있게 하고, 정확한 값 비교({@code l.c = r.c})를 함께 건다 — 그냥 {@code l.c = r.c} 로는 이 색인을 타지
   * 못해 대상을 훑는다. 접두 {@code l}·{@code r} 은 {@code "t."} 처럼 점까지 붙이거나 빈 문자열.
   */
  private static String keyEq(String l, String r, String column, boolean hashed) {
    String c = col(column);
    String exact = l + c + " = " + r + c;
    return hashed ? "SHA2(" + l + c + ", 256) = SHA2(" + r + c + ", 256) AND " + exact : exact;
  }

  /**
   * 청크 안의 PK 들이 대상에 이미 있는지 알아내는 조회: PK 컬럼만 고른다. 단일 키는 {@code IN}, 복합 키는 OR-of-AND({@code (a = ? AND
   * b = ?) OR …}). 해시 키 컬럼은 {@code SHA2(col,256)} 로 비교해 함수 키 색인을 탄다({@code SHA2(?,256)}) — 호출자가 읽은
   * 값과 정확히 같은지는 자바에서 한 번 더 본다. 바인드: 행마다 PK 값(PK 컬럼 순서).
   *
   * @param hashedPk 대상의 PK 유일 색인이 해시 함수 키로 거는 컬럼
   */
  static String existingKeys(
      String schema, String table, List<String> pkColumns, int rowCount, Set<String> hashedPk) {
    String where;
    if (pkColumns.size() == 1) {
      String c = col(pkColumns.get(0));
      boolean hashed = hashedPk.contains(pkColumns.get(0));
      where =
          hashed
              ? "SHA2(" + c + ", 256) IN (" + hashedPlaceholders(rowCount) + ")"
              : c + " IN (" + placeholders(rowCount) + ")";
    } else {
      List<String> eq = new ArrayList<>();
      for (String pk : pkColumns) {
        eq.add(
            hashedPk.contains(pk) ? "SHA2(" + col(pk) + ", 256) = SHA2(?, 256)" : col(pk) + " = ?");
      }
      String one = "(" + String.join(" AND ", eq) + ")";
      where = String.join(" OR ", Collections.nCopies(rowCount, one));
    }
    return "SELECT " + cols(pkColumns) + " FROM " + tbl(schema, table) + " WHERE " + where;
  }

  /** {@code SHA2(?, 256), …} 자리표시자 목록({@code n} 개). */
  private static String hashedPlaceholders(int n) {
    return String.join(", ", Collections.nCopies(n, "SHA2(?, 256)"));
  }

  // ---------- 스테이징 ----------

  /**
   * 스테이징 테이블 DDL: 대상의 물리 타입 컬럼(모두 NULL 허용) + 입력 순번 {@code _seq BIGINT AUTO_INCREMENT PRIMARY KEY}.
   * 대상의 PK 색인은 두지 않는다 — 같은 PK 가 여러 번 들어와도 되고, 중복 정리는 반영 SQL 이 한다. 문자열 정렬 규칙은 대상과 같은 {@code
   * utf8mb4_0900_bin}.
   *
   * @param columnDdls {@code columns} 와 같은 순서의 물리 타입(예: {@code VARCHAR(20)})
   */
  static String createStaging(
      String schema, String staging, List<String> columns, List<String> columnDdls) {
    List<String> defs = new ArrayList<>();
    for (int i = 0; i < columns.size(); i++) {
      defs.add(col(columns.get(i)) + " " + columnDdls.get(i) + " NULL");
    }
    defs.add("`_seq` BIGINT NOT NULL AUTO_INCREMENT");
    defs.add("PRIMARY KEY (`_seq`)");
    return "CREATE TABLE "
        + tbl(schema, staging)
        + " ("
        + String.join(", ", defs)
        + ") DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin";
  }

  /** 스테이징 INSERT — 사용자 컬럼만(시스템 컬럼은 스테이징에 없다, {@code _seq} 는 자동). 바인드: 컬럼들. */
  static String insertStaging(String schema, String staging, List<String> columns) {
    return "INSERT INTO "
        + tbl(schema, staging)
        + " ("
        + cols(columns)
        + ") VALUES ("
        + placeholders(columns.size())
        + ")";
  }

  /** 스테이징 삭제 — 이미 없으면 무시({@code IF EXISTS}). */
  static String dropStaging(String schema, String staging) {
    return "DROP TABLE IF EXISTS " + tbl(schema, staging);
  }

  /**
   * 고아 스테이징 후보 조회. 바인드: 스키마, 최소 나이(초). 이름이 {@code stg_} 로 시작하고 {@code _seq} 컬럼이 있으며(사용자 컬럼은 영문자로
   * 시작해 {@code _seq} 일 수 없다) 만든 지 나이를 넘은 테이블 이름. 모양 확인({@link MysqlNames#isStagingName})은 호출자가 한 번
   * 더 한다. {@code CREATE_TIME} 은 마이크로초까지 있을 수 있어 {@code NOW(6)} 와 비교하고, 나이 0 이면 방금 만든 것도 걸리도록 {@code
   * <=} 다.
   */
  static String staleStagingQuery() {
    return "SELECT t.TABLE_NAME FROM information_schema.TABLES t"
        + " WHERE t.TABLE_SCHEMA = ? AND LEFT(t.TABLE_NAME, 4) = 'stg_'"
        + " AND t.CREATE_TIME <= NOW(6) - INTERVAL ? SECOND"
        + " AND EXISTS (SELECT 1 FROM information_schema.COLUMNS c"
        + " WHERE c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME"
        + " AND c.COLUMN_NAME = '_seq')"
        + " ORDER BY t.TABLE_NAME";
  }

  /**
   * PK 별 마지막 입력 행({@code _seq} 최대)을 가려내는 정리 소스(파생 테이블 {@code s}, 호출자가 {@code WHERE s.rn__ = 1} 을
   * 건다). 문자열 PK 는 {@code SHA2(col,256)} 로 묶는다 — 윈도 {@code PARTITION BY} 는 정렬을 쓰므로 {@code
   * max_sort_length}(기본 1024바이트) 뒤만 다른 긴 값이 같은 묶음이 되어 행이 조용히 사라지는 것을 막으려는 것이다(PK 유일 색인이 긴 문자열에 해시
   * 키를 쓰는 것과 같은 이유). NULL 은 한 묶음으로 본다.
   *
   * @param extraSelect 안쪽 SELECT 에 더할 식(예: {@code ? AS import_id__}), 없으면 빈 문자열
   * @param hashedPk 해시로 묶을 PK 컬럼(문자열 타입)
   */
  private static String dedupedSource(
      String schema,
      String staging,
      List<String> columns,
      List<String> pkColumns,
      String extraSelect,
      Set<String> hashedPk) {
    // PK 가 NULL 인 행이 없다고 본다(NULL 은 PARTITION BY 에서 한 묶음이 돼 마지막 행만 남는다). MySQL 데이터 테이블의 PK 컬럼은 항상
    // NOT NULL 이다 —
    // 데이터셋 생성·컬럼 변경이 NULL 허용 PK 를 거부하고(DatasetService) DDL 도 NOT NULL 로 건다. 가져오기도 UPSERT 는 스테이징 전에
    // NULL PK 를 거부하고(DataImportService pkNullFound), REPLACE 는 NULL PK 행이 승격 INSERT 의 NOT NULL
    // 위반(409)으로 어차피
    // 실패한다. 그래서 직접 upsert(UpsertKeys.dedupeLastWins 가 NULL 키 행을 서로 다른 행으로 둔다)와 갈리는 경로가 없다.
    List<String> parts = new ArrayList<>();
    for (String pk : pkColumns) {
      parts.add(hashedPk.contains(pk) ? "SHA2(" + col(pk) + ", 256)" : col(pk));
    }
    return "(SELECT "
        + cols(columns)
        + ", "
        + extraSelect
        + "ROW_NUMBER() OVER (PARTITION BY "
        + String.join(", ", parts)
        + " ORDER BY `_seq` DESC) AS rn__, `_seq` FROM "
        + tbl(schema, staging)
        + ") s";
  }

  /** 정리 소스의 컬럼 목록 {@code s.`a`, s.`b`}. */
  private static String sCols(List<String> columns) {
    List<String> out = new ArrayList<>();
    for (String c : columns) {
      out.add("s." + col(c));
    }
    return String.join(", ", out);
  }

  /**
   * 반영 전 한 번의 집계: 컬럼 1 = 정리 소스 행 수(전체), 컬럼 2 = 그 중 대상에 이미 있는 키 수. inserted = 1 − 2, updated = 2 이므로
   * 영향 행 수에 기대지 않는다. 행마다 상관 {@code EXISTS} 로 대상을 찾는다 — 실제 MySQL 8.4 의 {@code EXPLAIN} 으로 비교했을 때
   * {@code LEFT JOIN}· 세미조인 형태는 옵티마이저가 해시 조인(대상 전체 스캔)을 골라 PK 유일 색인을 타지 못했고(함수 키 색인은 조인 조건으로는 쓰이지
   * 않는다), 이 상관 형태만 {@code Single-row index lookup on t using ux_<table>_pk} 로 행마다 색인을 탔다. 해시 키 컬럼은
   * {@code SHA2(t.c,256) = SHA2(s.c,256)} 를 앞세워 함수 키 색인을 쓰게 하고 정확한 값 비교를 함께 건다. PK 가 NULL 이면 {@code
   * =} 가 맞지 않아 새 행으로 센다(유일 색인이 NULL 을 서로 다르게 본다). SUM 은 0행이면 NULL 이라 {@code COALESCE} 로 0. 바인드 없음.
   *
   * @param hashedPartition 정리 소스에서 {@code SHA2} 로 묶을 PK 컬럼(스테이징의 문자열 컬럼)
   * @param hashedIndex 대상의 PK 유일 색인이 해시 함수 키로 거는 컬럼
   */
  static String promoteUpsertCount(
      String schema,
      String table,
      String staging,
      List<String> columns,
      List<String> pkColumns,
      Set<String> hashedPartition,
      Set<String> hashedIndex) {
    List<String> on = new ArrayList<>();
    for (String pk : pkColumns) {
      on.add(keyEq("t.", "s.", pk, hashedIndex.contains(pk)));
    }
    return "SELECT COUNT(*), COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM "
        + tbl(schema, table)
        + " t WHERE "
        + String.join(" AND ", on)
        + ") THEN 1 ELSE 0 END), 0) FROM "
        + dedupedSource(schema, staging, columns, pkColumns, "", hashedPartition)
        + " WHERE s.rn__ = 1";
  }

  /** PK 가 아닌 컬럼마다 {@code col = <별칭>col} 갱신 절(upsert·승격 upsert 공용). 뒤에 절을 더 붙이도록 가변 목록으로 돌려준다. */
  private static List<String> nonPkAssignments(
      List<String> columns, List<String> pkColumns, String alias) {
    Set<String> pkSet = Set.copyOf(pkColumns);
    List<String> sets = new ArrayList<>();
    for (String c : columns) {
      if (!pkSet.contains(c)) {
        sets.add(col(c) + " = " + alias + col(c));
      }
    }
    return sets;
  }

  /**
   * 정리 소스를 대상에 upsert 한다. 갱신 절은 행 별칭 대신 파생 테이블 별칭 {@code s} 를 참조한다({@code c = s.c}) — {@code INSERT
   * … SELECT} 에는 행 별칭을 쓸 수 없고 {@code VALUES(col)} 은 폐기 예정이라서다. 바인드: [importId](안쪽 SELECT 의 상수 컬럼
   * {@code import_id__}).
   */
  static String promoteUpsert(
      String schema,
      String table,
      String staging,
      List<String> columns,
      List<String> pkColumns,
      boolean withImportId,
      Set<String> hashedPk) {
    List<String> sets = nonPkAssignments(columns, pkColumns, "s.");
    if (withImportId) {
      sets.add("`import_id` = s.`import_id__`");
    }
    sets.add("`_updated_at` = CURRENT_TIMESTAMP(6)");
    return "INSERT INTO "
        + tbl(schema, table)
        + " ("
        + (withImportId ? "`import_id`, " : "")
        + cols(columns)
        + ", `_updated_at`) SELECT "
        + (withImportId ? "s.`import_id__`, " : "")
        + sCols(columns)
        + ", CURRENT_TIMESTAMP(6) FROM "
        + dedupedSource(
            schema, staging, columns, pkColumns, withImportId ? "? AS import_id__, " : "", hashedPk)
        + " WHERE s.rn__ = 1 ON DUPLICATE KEY UPDATE "
        + String.join(", ", sets);
  }

  /**
   * 대상을 비운 뒤 스테이징을 복사하는 INSERT … SELECT. PK 가 있으면 정리 소스(마지막 행 우선), 없으면 모든 행을 복사한다. 어느 쪽이든 {@code
   * _seq} 순으로 읽어 {@code id} 가 입력 순서대로 매겨지게 한다. 바인드 없음.
   */
  static String promoteReplace(
      String schema,
      String table,
      String staging,
      List<String> columns,
      List<String> pkColumns,
      Set<String> hashedPk) {
    String source =
        pkColumns.isEmpty()
            ? "(SELECT " + cols(columns) + ", `_seq` FROM " + tbl(schema, staging) + ") s"
            : dedupedSource(schema, staging, columns, pkColumns, "", hashedPk);
    return "INSERT INTO "
        + tbl(schema, table)
        + " ("
        + cols(columns)
        + ", `_updated_at`) SELECT "
        + sCols(columns)
        + ", CURRENT_TIMESTAMP(6) FROM "
        + source
        + (pkColumns.isEmpty() ? "" : " WHERE s.rn__ = 1")
        + " ORDER BY s.`_seq`";
  }
}
