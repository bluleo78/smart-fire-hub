package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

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
    String select =
        sourcePhysical.stream()
            .map(s -> "src." + MysqlNames.quote(s))
            .collect(Collectors.joining(", "));
    return "INSERT INTO "
        + MysqlDmlSql.tbl(schema, table)
        + " ("
        + MysqlDmlSql.cols(columns)
        + ") SELECT "
        + select
        + " FROM "
        + wrapUserSql(userSql, "src");
  }

  /**
   * 사용자 SQL 을 별칭 붙은 파생 테이블 {@code (\n<SQL>\n) AS <alias>} 로 감싼다. 끝 세미콜론만 걷고 앞뒤에 개행을 두어, 끝이 {@code
   * --} 주석이어도 닫는 괄호가 다음 줄이라 주석에 먹히지 않는다.
   */
  private static String wrapUserSql(String userSql, String alias) {
    return "(\n" + MysqlSqlLexer.stripTrailingSemicolon(userSql) + "\n) AS " + alias;
  }

  /**
   * MERGE 원본에 같은 키가 둘 이상일 때 서버가 던지게 하는 오류의 표식 — {@code CAST('표식' AS DATETIME(6))} 의 오류 1292
   * 원문(「Incorrect datetime value: '표식'」)에 실려 돌아온다. 호출부({@code MySqlStepDialect})가 코드 1292 와 이 표식을
   * 함께 보고 한국어 안내로 바꾼다.
   */
  public static final String MERGE_DUPLICATE_KEY_MARKER = "FIREHUB_MERGE_DUPLICATE_KEY";

  /** {@link #MERGE_DUPLICATE_KEY_MARKER} 를 싣고 오는 오류 코드(ER_TRUNCATED_WRONG_VALUE). */
  private static final int MERGE_DUPLICATE_KEY_ERROR_CODE = 1292;

  /** 원본의 키별 행 번호를 싣는 파생 열 이름 — 사용자 SELECT 결과 열과 겹치지 않을 만큼 길고 특이하게 잡는다. */
  static final String MERGE_DUP_ROW_NUMBER = "__firehub_dup_rn";

  /** 문자셋·콜레이션 이름으로 쓸 수 있는 글자 — 카탈로그 값이라도 SQL 에 붙이기 전에 한 번 더 거른다. */
  private static final Pattern CHARSET_NAME = Pattern.compile("[a-z0-9_]+");

  /**
   * 정수 출력 열을 가리키는 {@link MergeKeyRule#castType()} 표식(WD-1631). 실제 {@code CAST(x AS INTEGER)} 가
   * 아니다(MySQL 에 없는 형) — {@link #partitionExpression} 이 열 저장 반올림을 따르는 식({@link
   * #integerRoundExpression})으로 풀어 쓴다. {@code MysqlCatalog#castTypeFor} 가 정수 열에 이 값을 내고, CAST
   * 화이트리스트보다 먼저 가른다.
   */
  public static final String INTEGER_ROUND_CAST = "INTEGER";

  /** CAST 대상으로 SQL 에 붙일 수 있는 모양(화이트리스트) — 카탈로그 값이라도 붙이기 전에 한 번 더 거른다(WD-1623). */
  private static final Pattern CAST_TYPE =
      Pattern.compile(
          "DATE|DOUBLE|FLOAT|DECIMAL\\(\\d{1,2},\\d{1,2}\\)|DATETIME\\(\\d\\)|TIME\\(\\d\\)");

  /**
   * MERGE 원본 키 한 열의 중복 비교 규칙 — 출력 PK 유일 색인이 그 열을 어떻게 비교하는지를 담는다.
   *
   * @param column 키 열 이름
   * @param hashed 유일 색인이 {@code SHA2(col,256)} 함수 키로 거는 열인가(긴 문자열 키)
   * @param charset 출력 열의 문자셋(문자열이 아닌 열은 null)
   * @param collation 출력 열의 콜레이션(문자열이 아닌 열은 null)
   * @param castType 문자열이 아닌 키를 묶을 때 CAST 할 출력 열 형(예: {@link #INTEGER_ROUND_CAST}, {@code
   *     DECIMAL(18,6)}). 없으면 null — 원본이 '1'·'01' 처럼 달라도 출력 열 형으로는 같은 값이 되는 경우를 잡는다(WD-1623). {@link
   *     #INTEGER_ROUND_CAST} 는 정수 열 표식으로, 열 저장과 같은 반올림({@link #integerRoundExpression})으로 묶어
   *     '1.5'·'2' 처럼 반올림 뒤 겹치는 원본도 잡는다(WD-1631)
   */
  public record MergeKeyRule(
      String column, boolean hashed, String charset, String collation, String castType) {

    /** 해시·문자열 규칙도 CAST 대상도 없는 열(YEAR·BIT 등 플랫폼이 만들지 않는 형) — 값 그대로 비교한다. */
    public static MergeKeyRule plain(String column) {
      return new MergeKeyRule(column, false, null, null, null);
    }

    /** 문자열이 아닌 키 — 출력 열 형({@code castType})으로 CAST 해 비교한다. */
    public static MergeKeyRule cast(String column, String castType) {
      return new MergeKeyRule(column, false, null, null, castType);
    }
  }

  /**
   * 키 열 하나의 {@code PARTITION BY} 식 — 출력 유일 색인과 같은 비교가 되게 만든다. 해시 키는 색인이 비교하는 {@code SHA2} 값을 쓰고,
   * 문자열 키는 출력 열의 문자셋·콜레이션으로 바꿔 비교한다(원본 결과의 콜레이션이 아니라). 문자열이 아닌 키는 출력 열 형으로 CAST 해 출력 색인과 같은 값으로
   * 묶는다(WD-1623). 문자셋·콜레이션·CAST 대상이 없거나 모양이 이상하면 값 그대로 쓴다.
   */
  static String partitionExpression(MergeKeyRule key) {
    String col = "u." + MysqlDmlSql.col(key.column());
    boolean safeCharset = key.charset() != null && CHARSET_NAME.matcher(key.charset()).matches();
    if (key.hashed()) {
      // 색인은 출력 열에 저장된(열 문자셋) 값의 바이트를 해시한다 — 원본 결과의 문자셋이 달라도 같은 바이트로 해시하도록 열 문자셋으로 바꾼 뒤 해시한다.
      return safeCharset
          ? "SHA2(CONVERT(" + col + " USING " + key.charset() + "),256)"
          : "SHA2(" + col + ",256)";
    }
    if (safeCharset && key.collation() != null && CHARSET_NAME.matcher(key.collation()).matches()) {
      return "CONVERT(" + col + " USING " + key.charset() + ") COLLATE " + key.collation();
    }
    // 정수 열 표식은 CAST 형이 아니라 열 저장 반올림을 따르는 식으로 푼다(WD-1631).
    if (INTEGER_ROUND_CAST.equals(key.castType())) {
      return integerRoundExpression(col);
    }
    // 화이트리스트 모양의 CAST 대상만 SQL 에 붙인다 — 아니면 열 그대로.
    if (key.castType() != null && CAST_TYPE.matcher(key.castType()).matches()) {
      return "CAST(" + col + " AS " + key.castType() + ")";
    }
    return col;
  }

  /**
   * 정수 출력 열이 원본 값을 저장하는 반올림과 같게 만든 {@code PARTITION BY} 식(WD-1631). 정수 열은 DOUBLE·FLOAT 원본(JSON 의 실수
   * 값 포함)을 짝수 반올림(2.5e0 → 2)하고, 그 밖의 원본(문자열·DECIMAL·정수·BLOB)은 반올림(2.5 → 3)해 저장하므로(MySQL 8.4 실측) 식
   * 하나로는 둘을 못 맞춘다. {@code ROUND(x)} 는 DOUBLE 에서 열 저장과 같고, 그 밖은 {@code ROUND(CAST(x AS
   * DECIMAL(65,30)))} 가 같다.
   *
   * <p>원본이 실수인지는 {@code JSON_TYPE(JSON_EXTRACT(JSON_ARRAY(x), '$[0]'))} 가 {@code 'DOUBLE'} 인지로 가른다.
   * {@code JSON_ARRAY} 는 값을 원본 형 그대로 싸서 DOUBLE·FLOAT 은 {@code DOUBLE}, 문자열은 {@code STRING}, DECIMAL
   * 은 {@code DECIMAL}, 이진 문자열은 {@code BLOB} 으로 낸다. {@code COERCIBILITY} 로는 가를 수 없었다 — JSON 열은 실수
   * 값이어도 문자열과 같은 2 라 반올림이 어긋났다(리뷰 지적·실측). NULL 은 두 갈래 모두 NULL 이다. 두 갈래를 모두 {@code DECIMAL(65,0)} 으로
   * 맞춰 CASE 결과가 DOUBLE 로 떨어져 큰 정수의 정밀도를 잃는 것을 막는다.
   *
   * <p>알려진 한계: 소수 30자리를 넘는 문자열은 {@code DECIMAL(65,30)} 에서 한 번, {@code ROUND} 에서 또 한 번 반올림해(두 번 반올림)
   * 열 저장(첫 버린 자리만 본다)과 다를 수 있다 — 비현실적인 입력이라 받아들인다.
   */
  private static String integerRoundExpression(String col) {
    return ("CASE WHEN JSON_TYPE(JSON_EXTRACT(JSON_ARRAY(%1$s), '$[0]')) = 'DOUBLE'"
            + " THEN CAST(ROUND(%1$s) AS DECIMAL(65,0))"
            + " ELSE CAST(ROUND(CAST(%1$s AS DECIMAL(65,30))) AS DECIMAL(65,0)) END")
        .formatted(col);
  }

  /**
   * 사용자 SELECT 를 소스로 {@code INSERT … SELECT … ON DUPLICATE KEY UPDATE} 한다. 충돌 키는 출력 PK 유일 색인({@code
   * ux_<table>_pk}, 긴 문자열 PK 는 {@code SHA2} 함수 키)이라 호출자는 PK 가 있는 출력만 보낸다. 갱신 절은 PK 가 아닌 컬럼을 파생 테이블
   * 별칭 {@code src} 의 값으로 바꾸고 {@code _updated_at} 을 새 행의 값으로 옮긴다 — {@code INSERT … SELECT} 에는 행
   * 별칭({@code AS new})을 쓸 수 없고 {@code VALUES(col)} 은 폐기 예정이라서다(바깥 SELECT 에 {@code GROUP BY} 가 없어
   * {@code src} 컬럼을 참조할 수 있다).
   *
   * <p><b>원본 키 중복은 실패시킨다</b>(PG 의 「MERGE 가 같은 행을 두 번 건드리면 오류」와 같은 뜻). {@code ON DUPLICATE KEY
   * UPDATE} 만 쓰면 같은 키가 여럿일 때 마지막 행이 조용히 이긴다. 그래서 사용자 SQL 을 안쪽 파생 테이블 {@code u} 로 감싸고 그 위에 {@code
   * ROW_NUMBER() OVER (PARTITION BY <키 컬럼>)} 을 {@code __firehub_dup_rn} 으로 붙인다(바깥 파생 테이블이 {@code
   * src}). 같은 키의 둘째 이후 행은 번호가 1 보다 크므로, 삽입할 {@code _updated_at} 값을 {@code IF(src.__firehub_dup_rn >
   * 1, CAST('표식' AS DATETIME(6)), CURRENT_TIMESTAMP(6))} 로 둔다. 표식은 {@code DATETIME} 으로 바꿀 수 없어, 엄격
   * 모드에서 오류 {@value #MERGE_DUPLICATE_KEY_ERROR_CODE} 로 문장이 실패한다. 엄격 모드는 소유 세션 초기화가 늘 {@code
   * STRICT_ALL_TABLES} 를 덧붙여 보장한다({@code MysqlBackendDialect} 의 세션 초기화, db-executor {@code
   * MysqlBackend}). 같은 식을 갱신 절에도 두어, 이미 출력에 있는 키와 충돌하는 중복 행도 같은 오류가 난다. 한 문장이라 InnoDB 가 문장째 롤백해 출력은
   * 그대로다.
   *
   * <p>이 검사는 <b>원본 안</b>의 중복만 본다 — 출력 행의 {@code _updated_at} 은 읽지 않으므로, 대상 행의 시각이 문장 시각과 우연히 같아도
   * (시계가 거칠거나 {@code SET timestamp} 로 고정돼도) 오탐이 없다. 모든 참조는 파생 테이블({@code u}·{@code src})로 한정해 사용자
   * SELECT 가 {@code _updated_at} 같은 이름의 열을 내놓아도 모호하지 않다. 사용자 SQL 은 한 번만 실행되므로 사전 검사와 본 실행 사이에 결과가
   * 달라지는 틈도 없다. 모든 컬럼이 키여도 {@code _updated_at} 이 갱신 절에 있어 절이 비지 않는다.
   *
   * <p>{@code PARTITION BY} 는 키 열마다 출력 유일 색인과 같은 비교(해시 키는 {@code SHA2} 값 전체, 문자열 키는 출력 열 콜레이션)로 묶고
   * 문자열이 아닌 키는 출력 열 형으로 CAST 한다({@link #partitionExpression}) — {@code max_sort_length}·원본 결과 콜레이션에
   * 기대지 않아, 출력 색인이 서로 다른 키로 보는 값을 중복으로 잘못 실패시키지 않는다.
   *
   * @param keys 키 열별 비교 규칙(모두 {@code columns} 에 있어야 한다) — 출력 카탈로그에서 {@code
   *     MysqlDataRowStore#mergeKeyRules} 로 얻는다
   * @throws IllegalArgumentException 키 컬럼이 SELECT 결과 컬럼에 없을 때
   */
  public static String mergeSelect(
      String schema, String table, List<String> columns, List<MergeKeyRule> keys, String userSql) {
    List<String> pkColumns = keys.stream().map(MergeKeyRule::column).toList();
    for (String pk : pkColumns) {
      if (!columns.contains(pk)) {
        throw new IllegalArgumentException("MERGE 키 컬럼이 SELECT 결과에 없습니다: " + pk);
      }
    }
    Set<String> pkSet = Set.copyOf(pkColumns);
    String rn = "src." + MysqlNames.quote(MERGE_DUP_ROW_NUMBER);
    // 둘째 이후 같은 키 행이면 DATETIME 으로 못 바꾸는 표식을 넣어 엄격 모드에서 실패시킨다.
    String updatedAt =
        "IF("
            + rn
            + " > 1, CAST('"
            + MERGE_DUPLICATE_KEY_MARKER
            + "' AS DATETIME(6)), CURRENT_TIMESTAMP(6))";
    String insertColumns =
        Stream.concat(columns.stream().map(MysqlDmlSql::col), Stream.of("`_updated_at`"))
            .collect(Collectors.joining(", "));
    String select =
        Stream.concat(columns.stream().map(c -> "src." + MysqlDmlSql.col(c)), Stream.of(updatedAt))
            .collect(Collectors.joining(", "));
    String partition =
        keys.stream().map(MysqlPipelineSql::partitionExpression).collect(Collectors.joining(", "));
    String sets =
        Stream.concat(
                columns.stream()
                    .filter(c -> !pkSet.contains(c))
                    .map(c -> MysqlDmlSql.col(c) + " = src." + MysqlDmlSql.col(c)),
                Stream.of("`_updated_at` = " + updatedAt))
            .collect(Collectors.joining(", "));
    return "INSERT INTO "
        + MysqlDmlSql.tbl(schema, table)
        + " ("
        + insertColumns
        + ") SELECT "
        + select
        + " FROM (SELECT u.*, ROW_NUMBER() OVER (PARTITION BY "
        + partition
        + ") AS "
        + MysqlNames.quote(MERGE_DUP_ROW_NUMBER)
        + " FROM "
        + wrapUserSql(userSql, "u")
        + ") AS src ON DUPLICATE KEY UPDATE "
        + sets;
  }

  /**
   * 키 CAST 가 낸 1366 의 모양 — 열 이름이 빈 「Incorrect DECIMAL value … for column '' at row -1」(INSERT 자신의
   * 오류는 키 열 이름을 싣는다).
   */
  private static final Pattern CAST_DECIMAL_ERROR =
      Pattern.compile("Incorrect DECIMAL value: .* for column '' at row -?\\d+");

  /**
   * 키 CAST 가 낸 범위 오류(1264)의 모양 — 열 이름 자리에 {@code (null)}(DECIMAL(p,s) 키) 또는 정수 키 식의 {@code
   * CAST(u.`<키>` AS DECIMAL(65,30))}(WD-1631 의 {@link #integerRoundExpression}, MySQL 8.4 실측)이 온다.
   * 둘째 모양은 어느 키인지를 싣는다(group 1).
   */
  private static final Pattern CAST_RANGE_ERROR =
      Pattern.compile(
          "Out of range value for column '(?:\\(null\\)|CAST\\(u\\.`([a-z][a-z0-9_]*)` AS DECIMAL\\(65,30\\)\\))'");

  /** 날짜·시각 키 CAST 가 낸 1292 의 모양 — 값만 있고 「for column」 이 없다. */
  private static final Pattern CAST_TEMPORAL_ERROR =
      Pattern.compile("Incorrect (datetime|date|time) value: '[^']*'\\s*$");

  /**
   * MERGE 실패가 원본 키 중복 검사의 CAST({@link #partitionExpression})에서 난 값 변환 오류일 수 있는가 — 그렇다면 그 오류를 냈을 수
   * 있는 형의 키들을 돌려준다(아니면 빈 목록, WD-1623 리뷰 후속). CAST 는 INSERT 보다 먼저 모든 원본 행을 읽어, 키 열 형으로 바꿀 수 없는
   * 값('abc'·범위 밖)이면 열 이름 없는 오류(「Incorrect DECIMAL value: '0' for column '' at row -1」 등)로 실패한다 —
   * 예전처럼 키 열을 짚는 1366·1264 가 나오지 않아 사용자가 어느 열이 문제인지 알 수 없다.
   *
   * <p>오류 모양과 키 형만 보므로, 사용자 SQL 이 키가 아닌 열에 쓴 같은 형의 CAST 오류와 가를 수 없다 — 호출자는 「키일 수 있다」는 의심 문구로 안내한다.
   * 범위 오류가 정수 키 식을 이름으로 실으면 그 키 하나만 돌려준다. 문자열 키뿐인 MERGE 의 변환 오류는 고르지 않는다.
   *
   * @param keys MERGE 키 규칙({@link #mergeSelect} 에 쓴 것)
   * @param error 실행기 {@code db_error}(없으면 null)
   */
  public static List<MergeKeyRule> keysWithCastError(
      List<MergeKeyRule> keys, ExecutorClient.DbError error) {
    if (keys == null || error == null || error.message() == null) {
      return List.of();
    }
    String message = error.message();
    Matcher range = CAST_RANGE_ERROR.matcher(message);
    boolean numeric =
        (error.code() == 1366 && CAST_DECIMAL_ERROR.matcher(message).find())
            || (error.code() == 1264 && range.find());
    // 정수 키 식의 범위 오류는 키 이름을 싣는다 — 그 키만 고른다
    String namedKey = numeric && error.code() == 1264 ? range.group(1) : null;
    boolean temporal =
        error.code() == MERGE_DUPLICATE_KEY_ERROR_CODE
            && !message.contains(MERGE_DUPLICATE_KEY_MARKER)
            && CAST_TEMPORAL_ERROR.matcher(message).find();
    return keys.stream()
        .filter(k -> !k.hashed() && k.charset() == null && k.castType() != null)
        .filter(k -> namedKey == null || namedKey.equals(k.column()))
        .filter(k -> numeric && isNumericCast(k.castType()) || temporal && isTemporal(k.castType()))
        .toList();
  }

  /** 정수·DECIMAL 키 CAST 대상인가 — 「Incorrect DECIMAL value」·범위 오류를 낼 수 있는 키. */
  private static boolean isNumericCast(String castType) {
    return castType.equals(INTEGER_ROUND_CAST) || castType.startsWith("DECIMAL");
  }

  /** 날짜·시각 CAST 대상인가. */
  private static boolean isTemporal(String castType) {
    return castType.equals("DATE")
        || castType.startsWith("DATETIME")
        || castType.startsWith("TIME");
  }

  /** 사용자에게 보일 키 형 이름 — CAST 대상을 정수·숫자·날짜 같은 말로 바꾼다. */
  public static String keyTypeLabel(String castType) {
    if (castType == null) {
      return "값";
    }
    if (castType.equals(INTEGER_ROUND_CAST)) {
      return "정수";
    }
    if (castType.startsWith("DECIMAL")) {
      return "숫자";
    }
    if (castType.equals("DATE")) {
      return "날짜";
    }
    if (castType.startsWith("DATETIME")) {
      return "날짜·시각";
    }
    if (castType.startsWith("TIME")) {
      return "시각";
    }
    return "실수";
  }

  /**
   * 실행기 오류가 {@link #mergeSelect} 의 원본 키 중복 검사가 낸 것인가 — 코드({@value
   * #MERGE_DUPLICATE_KEY_ERROR_CODE})와 표식을 <b>둘 다</b> 본다(사용자 SQL 이 낸 다른 1292 를 가로채지 않게).
   *
   * @param code 실행기 {@code db_error.code}
   * @param message 실행기 {@code db_error.message}(없으면 null)
   */
  public static boolean isMergeDuplicateKey(int code, String message) {
    return code == MERGE_DUPLICATE_KEY_ERROR_CODE
        && message != null
        && message.contains(MERGE_DUPLICATE_KEY_MARKER);
  }

  /**
   * 실행기 오류 객체로 {@link #isMergeDuplicateKey(int, String)} 를 판정한다 — 오류가 없으면(null) false.
   *
   * @param error 실행기 응답의 {@code db_error}(없으면 null)
   */
  public static boolean isMergeDuplicateKey(ExecutorClient.DbError error) {
    return error != null && isMergeDuplicateKey(error.code(), error.message());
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
