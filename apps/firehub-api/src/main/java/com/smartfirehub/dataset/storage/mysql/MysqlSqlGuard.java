package com.smartfirehub.dataset.storage.mysql;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * MySQL 테넌트로 보낼 사용자 SQL 의 문장 가드(WD-1513) — 허용 문장만 통과시키는 fail-closed 검사.
 *
 * <p>두 겹이다.
 *
 * <ol>
 *   <li>{@link #requireLexicallyUnambiguous} — 판정기(JSqlParser)와 MySQL 이 주석·문자열 경계를 다르게 자를 수 있는 표기를
 *       원문에서 거부한다. 그 틈에 넣은 테이블 참조는 판정기에겐 주석·리터럴이고 MySQL 에겐 실제 참조라, 판정한 문자열과 실행하는 문자열의 뜻이 갈린다.
 *       검증기({@code SqlValidator})는 파싱 전에 이 검사만 따로 돌린다(참조 테이블 추출 경로도 같은 규칙을 지나게).
 *   <li>{@link #requireAllowedStatement} — 위 검사 + 단일 문장·첫 키워드·위험 함수·잠금/파일 출력 구절·사용자/시스템 변수.
 * </ol>
 *
 * <p>실행 계정(RO)은 테넌트 database 의 SELECT 권한만 갖지만, {@code SLEEP}·{@code GET_LOCK} 같은 함수는 권한 없이도 커넥션을
 * 붙잡거나 세션 정보를 드러내므로 이름으로 막는다.
 */
public final class MysqlSqlGuard {

  /** 허용 첫 키워드 — 쓰기(INSERT/UPDATE/DELETE)는 검증기의 문장 종류 판정이 따로 막는다. */
  private static final Set<String> ALLOWED_FIRST =
      Set.of("SELECT", "WITH", "INSERT", "UPDATE", "DELETE");

  /**
   * 위험 함수 이름 — 호출 형태({@code 이름(} — 사이 공백·주석 허용)로 쓰이면 거부한다. 잠금·대기(커넥션 점유), 파일 읽기, 세션·서버 정보 노출 함수다.
   *
   * <p>맨 단어(뒤에 괄호 없음)는 거부하지 않는다 — {@code USER}·{@code VERSION}·{@code SCHEMA}·{@code DATABASE} 는 흔한
   * 컬럼 이름이고, MySQL 에서 괄호 없는 이 단어들은 함수 호출이 아니라 식별자다. 괄호 없이도 호출되는 이름({@code CURRENT_USER}·{@code
   * SESSION_USER}·{@code SYSTEM_USER})은 {@link #DANGEROUS_BARE_WORDS} 가 호출 형태와 무관하게 먼저 막으므로 여기에 두지 않는다.
   */
  private static final Set<String> DANGEROUS_CALLS =
      Set.of(
          "SLEEP",
          "BENCHMARK",
          "GET_LOCK",
          "RELEASE_LOCK",
          "IS_FREE_LOCK",
          "IS_USED_LOCK",
          "LOAD_FILE",
          "USER",
          "DATABASE",
          "SCHEMA",
          "VERSION",
          "CONNECTION_ID",
          "LAST_INSERT_ID",
          "UUID_SHORT",
          "MASTER_POS_WAIT",
          "SOURCE_POS_WAIT");

  /**
   * 괄호 없이 써도 함수로 해석될 수 있는 위험 이름 — 단어 그 자체로 거부한다({@code SELECT CURRENT_USER} 는 MySQL 에서 함수 호출이다).
   */
  private static final Set<String> DANGEROUS_BARE_WORDS =
      Set.of("CURRENT_USER", "SESSION_USER", "SYSTEM_USER");

  /** 거부하는 단어 연쇄 — 파일 출력·행 잠금 구절. 단어 사이 공백·주석은 상관없다. */
  private static final List<List<String>> DANGEROUS_PHRASES =
      List.of(
          List.of("INTO", "OUTFILE"),
          List.of("INTO", "DUMPFILE"),
          List.of("FOR", "UPDATE"),
          List.of("FOR", "SHARE"),
          List.of("LOCK", "IN", "SHARE", "MODE"));

  /** 작은따옴표 문자열 안의 백슬래시 거부 안내(WD-1513). */
  public static final String BACKSLASH_IN_STRING_MESSAGE =
      "MySQL SQL 문자열 안에서는 백슬래시(\\)를 쓸 수 없습니다. 작은따옴표는 '' 로 두 번 쓰세요.";

  /** 닫히지 않은 따옴표·백틱·주석 거부 안내. */
  public static final String UNTERMINATED_MESSAGE = "SQL 의 따옴표·백틱 또는 주석이 닫히지 않았습니다.";

  private MysqlSqlGuard() {}

  /** 가드 위반 — 메시지는 사용자에게 그대로 보여 주는 한국어 안내다. */
  public static final class Rejected extends RuntimeException {
    public Rejected(String message) {
      super(message);
    }
  }

  /**
   * 단일 문장·허용 첫 키워드·위험 이름·잠금/파일 구절·변수 부재를 검사한다. 어휘 모호성 검사({@link #requireLexicallyUnambiguous})를 먼저
   * 돈다.
   *
   * @throws Rejected 위반 시
   */
  public static void requireAllowedStatement(String sql) {
    requireLexicallyUnambiguous(sql);
    String body = MysqlSqlLexer.stripTrailingSemicolon(sql);
    if (MysqlSqlLexer.countTopLevelSemicolons(body) > 0) {
      throw new Rejected("MySQL 실행 SQL 은 한 문장만 허용됩니다.");
    }
    String first = MysqlSqlLexer.firstKeyword(body);
    if (!ALLOWED_FIRST.contains(first)) {
      throw new Rejected("MySQL 실행 SQL 은 SELECT·WITH·INSERT·UPDATE·DELETE 로 시작해야 합니다.");
    }
    String masked = MysqlSqlLexer.maskLiteralsAndComments(body);
    rejectVariables(MysqlSqlLexer.classify(body), body);
    // 백틱은 공백으로 바꿔 이름만 남긴다 — `SLEEP`(1)·`FOR` `UPDATE` 처럼 백틱으로 감싼 이름도 같은 단어로 본다(더 많이 거부하는 쪽).
    String words = masked.replace('`', ' ');
    rejectDangerousNames(words);
    rejectDangerousPhrases(words);
  }

  /**
   * 판정기(JSqlParser)와 MySQL 이 주석·문자열·식별자 경계를 다르게 자를 수 있는 표기를 거부한다(fail-closed). 모두 정당한 분석 SQL 에서는 쓸
   * 일이 없거나 다른 표기로 바꿔 쓸 수 있는 것들이다.
   *
   * <ul>
   *   <li>닫히지 않은 따옴표·백틱·주석 — 어디까지가 코드인지 알 수 없다.
   *   <li>{@code #} 주석 — 판정기는 주석으로 읽지 않는다.
   *   <li>{@code /*!}·{@code /*+} 주석 — MySQL 은 안의 SQL 을 실행(버전 주석)하거나 힌트로 읽는다. 판정기에겐 주석이다.
   *   <li>공백(스페이스·탭·줄바꿈)이 뒤따르지 않는 {@code --} — 판정기는 늘 주석으로, MySQL 은 빼기 두 개 또는 (제어 문자 뒤) 주석으로 읽는다.
   *   <li>홀로 쓰인 {@code \r} — 판정기는 {@code --} 주석을 {@code \r} 에서 끝내고 MySQL 은 {@code \n} 에서 끝낸다.
   *   <li>큰따옴표 — 이 세션 모드에서 MySQL 은 문자열로, 판정기는 식별자로 읽는다. 문자열은 작은따옴표, 식별자는 백틱으로 쓴다.
   *   <li>백틱 식별자 안의 백틱 두 개 — 판정기는 식별자 두 개로 자른다.
   *   <li>작은따옴표 문자열 안의 백슬래시 — MySQL 은 이스케이프로, PG 어휘기(정규화·판정기)는 리터럴 글자로 읽어 문자열 경계가 갈린다. 따옴표는
   *       {@code ''} 로 쓴다.
   *   <li>코드 영역의 {@code ::}(PG 식 형변환 — 판정기는 캐스트로 읽지만 MySQL 은 구문 오류, WD-1516), {@code //}(판정기만 줄
   *       주석으로 읽음), {@code $$}(판정기만 문자열로 읽음), 백슬래시, N·X·B 가 아닌 접두 문자열({@code E'..'}·{@code
   *       _utf8mb4'..'} 등), 비ASCII 공백류 문자(MySQL 은 식별자 문자로 읽음).
   * </ul>
   *
   * @throws Rejected 위 표기가 있을 때(한국어 안내)
   */
  public static void requireLexicallyUnambiguous(String sql) {
    byte[] kinds;
    try {
      kinds = MysqlSqlLexer.classify(sql);
    } catch (IllegalArgumentException e) {
      throw new Rejected(UNTERMINATED_MESSAGE);
    }
    int n = sql.length();
    // 홀로 쓰인 \r 은 어느 영역에 있든 거부한다 — 특히 -- 주석 안에서 판정기만 주석을 끝낸다.
    for (int r = 0; r < n; r++) {
      if (sql.charAt(r) == '\r' && (r + 1 >= n || sql.charAt(r + 1) != '\n')) {
        throw new Rejected("MySQL SQL 에서 줄바꿈은 \\n 또는 \\r\\n 만 허용됩니다.");
      }
    }
    int i = 0;
    while (i < n) {
      char c = sql.charAt(i);
      byte k = kinds[i];
      if (k == MysqlSqlLexer.COMMENT) {
        // 주석 하나씩 본다 — 분류 구간으로 자르면 붙은 주석(/* a *//*! b */)의 둘째 표기를 놓친다
        rejectCommentForm(sql, i);
        i = commentEnd(sql, i);
        continue;
      }
      if (k == MysqlSqlLexer.DQ_STRING) {
        throw new Rejected("MySQL SQL 에서 큰따옴표는 허용되지 않습니다. 문자열은 작은따옴표('..'), 식별자는 백틱(`..`)으로 감싸세요.");
      }
      if (k == MysqlSqlLexer.STRING) {
        int end = runEnd(kinds, i);
        // 작은따옴표 문자열 안의 백슬래시는 전부 거부한다(fail-closed). MySQL 은 백슬래시를 이스케이프로 읽지만 정규화(NormalizedSql.of)가
        // 쓰는 PG 어휘기는 리터럴 글자로 읽어, 'O\'Brien' 의 경계를 다르게 자르거나 문자열 안의 -- 를 주석으로 지운다.
        // 백슬래시를 아예 막으면 MySQL 어휘기·PG 정규화·MySQL 실행이 통과한 모든 텍스트에서 같은 경계를 본다.
        // 구간 [i, end) 만 본다(Java 21 의 범위 indexOf — 부분 문자열을 만들지 않는다).
        if (sql.indexOf('\\', i, end) >= 0) {
          throw new Rejected(BACKSLASH_IN_STRING_MESSAGE);
        }
        rejectUnknownStringPrefix(sql, i);
        rejectSeparatedCharsetIntroducer(sql, kinds, i);
        i = end;
        continue;
      }
      if (k == MysqlSqlLexer.BACKTICK) {
        int end = runEnd(kinds, i);
        // 여는·닫는 백틱을 뺀 안쪽 [i + 1, end - 1) 에 백틱이 있는지 본다.
        if (sql.indexOf('`', i + 1, end - 1) >= 0) {
          throw new Rejected("MySQL SQL 에서 백틱 식별자 안의 백틱(``)은 허용되지 않습니다.");
        }
        i = end;
        continue;
      }
      // 여기부터 코드 영역
      char next = i + 1 < n ? sql.charAt(i + 1) : '\0';
      if (c == '-' && next == '-') {
        // 주석이 아닌 -- (제어 문자도 공백도 아닌 글자가 뒤따름) — 판정기는 주석으로 읽는다
        throw new Rejected("MySQL SQL 에서 -- 주석은 뒤에 공백을 두어야 합니다(예: -- 설명). 빼기 두 번은 - -1 처럼 띄워 쓰세요.");
      }
      if (c == '/' && next == '/') {
        throw new Rejected("MySQL SQL 에서 '//' 는 허용되지 않습니다. 주석은 -- 또는 /* */ 를 쓰세요.");
      }
      if (c == '$' && next == '$') {
        throw new Rejected("MySQL SQL 에서 '$$' 는 허용되지 않습니다.");
      }
      if (c == ':' && next == ':') {
        // PostgreSQL 식 형변환 — MySQL 은 구문 오류(1064)로 거부하지만 판정기(JSqlParser)는 캐스트로 읽어 통과시킨다. 실행 전에
        // 판정 단계에서 같은 규칙으로 막고(AI 지침도 CAST 를 가르친다), 대안을 안내한다.
        throw new Rejected("MySQL SQL 에서 '::' 형변환은 허용되지 않습니다. CAST(x AS 형) 를 쓰세요.");
      }
      if (c == '\\') {
        throw new Rejected("MySQL SQL 에서 문자열 밖의 백슬래시(\\)는 허용되지 않습니다.");
      }
      if (c >= 128
          && (Character.isWhitespace(c)
              || Character.isSpaceChar(c)
              || Character.getType(c) == Character.FORMAT)) {
        throw new Rejected("MySQL SQL 에 보이지 않는 특수 공백 문자가 있습니다. 일반 공백으로 바꿔 주세요.");
      }
      i++;
    }
    rejectTableValueStatements(sql, kinds);
  }

  /**
   * 따옴표 없는 {@code TABLE} 단어와 {@code VALUES ROW} 구절을 거부한다(WD-1513 리뷰 Critical 1).
   *
   * <p>MySQL 8 은 {@code TABLE t} 를 {@code SELECT * FROM t} 와 같은 문장으로, {@code VALUES ROW(..)} 를 행 생성
   * 문장으로 실행하고 둘 다 파생 테이블·CTE 안에도 쓸 수 있다({@code SELECT * FROM (TABLE hidden) x}). 판정기(JSqlParser)는 이
   * 꼴을 {@code table} 이라는 이름의 테이블 + 별칭 {@code hidden} 으로 읽어, {@code table} 이름의 볼 수 있는 데이터셋이 있으면 등급 밖
   * 테이블을 허용해 버린다. 어휘 검사에 두어 판정 전 원문 검사·판정·실행 검증이 모두 같은 규칙으로 거부한다(fail-closed).
   *
   * <ul>
   *   <li>{@code TABLE}: 코드 영역의 독립 단어면 위치와 무관하게 거부한다 — MySQL 예약어라 정당한 조회 SQL 에서는 백틱 없이 쓸 일이 없다. 백틱
   *       이름({@code `table`})·문자열·주석 안, 다른 단어의 일부({@code JSON_TABLE}·{@code tables})는 그대로 둔다.
   *   <li>{@code VALUES}: 뒤(공백·주석 건너뜀)에 {@code ROW} 가 올 때만 거부한다 — {@code INSERT .. VALUES (..)} 는
   *       정당한 쓰임이라 막지 않는다. 행 생성 문장은 MySQL 문법상 {@code ROW(..)} 가 필수라 이 구절로 모두 잡힌다({@code INSERT ..
   *       VALUES ROW(..)} 도 함께 거부된다 — 괄호 꼴로 쓰면 된다).
   * </ul>
   *
   * @param kinds {@link MysqlSqlLexer#classify} 결과 — 코드 영역의 단어만 본다
   */
  private static void rejectTableValueStatements(String sql, byte[] kinds) {
    int n = sql.length();
    String previous = null;
    int i = 0;
    while (i < n) {
      if (kinds[i] != MysqlSqlLexer.CODE || !MysqlSqlLexer.isIdentChar(sql.charAt(i))) {
        // 공백·주석은 단어 사이를 끊지 않는다(VALUES /* c */ ROW 도 한 구절). 그 밖의 글자(구두점·문자열·백틱)는 끊는다.
        boolean gap =
            kinds[i] == MysqlSqlLexer.COMMENT
                || (kinds[i] == MysqlSqlLexer.CODE && Character.isWhitespace(sql.charAt(i)));
        if (!gap) {
          previous = null;
        }
        i++;
        continue;
      }
      int s = i;
      while (i < n && kinds[i] == MysqlSqlLexer.CODE && MysqlSqlLexer.isIdentChar(sql.charAt(i))) {
        i++;
      }
      String word = sql.substring(s, i).toUpperCase(Locale.ROOT);
      if (word.equals("TABLE")) {
        throw new Rejected(
            "MySQL SQL 에서 TABLE 문은 허용되지 않습니다. SELECT * FROM 으로 쓰고, 이름이 table 이면 백틱(`table`)으로"
                + " 감싸세요.");
      }
      if (word.equals("ROW") && "VALUES".equals(previous)) {
        throw new Rejected("MySQL SQL 에서 VALUES ROW(..) 문은 허용되지 않습니다. SELECT 로 값을 만드세요.");
      }
      previous = word;
    }
  }

  /** from 에서 시작하는 주석 하나의 끝(다음 위치) — 블록 주석은 첫 {@code *}{@code /} 뒤, 줄 주석은 {@code \n} 직전. */
  private static int commentEnd(String sql, int from) {
    if (sql.charAt(from) == '/') {
      return sql.indexOf("*/", from + 2) + 2; // 분류가 이미 닫힘을 확인했다
    }
    int j = from;
    while (j < sql.length() && sql.charAt(j) != '\n') {
      j++;
    }
    return j;
  }

  /** from 부터 같은 분류가 이어지는 구간의 끝(다음 위치). */
  private static int runEnd(byte[] kinds, int from) {
    int j = from;
    while (j < kinds.length && kinds[j] == kinds[from]) {
      j++;
    }
    return j;
  }

  /**
   * from 에서 시작하는 주석의 표기를 검사한다. 허용: {@code /* *}{@code /}(실행·힌트 주석 제외), 스페이스·탭·{@code \n} 이 뒤따르는
   * {@code --}.
   */
  private static void rejectCommentForm(String sql, int from) {
    char c = sql.charAt(from);
    if (c == '#') {
      throw new Rejected("MySQL SQL 에서 # 주석은 허용되지 않습니다. 주석은 -- 또는 /* */ 를 쓰세요.");
    }
    if (c == '/') {
      char third = from + 2 < sql.length() ? sql.charAt(from + 2) : '\0';
      if (third == '!' || third == '+') {
        throw new Rejected("MySQL SQL 에서 /*! */·/*+ */ 주석(실행·힌트 주석)은 허용되지 않습니다.");
      }
      return;
    }
    // -- 주석: 스페이스·탭·\n 만 허용(입력 끝·그 밖의 제어 문자는 판정기와 MySQL 의 해석이 갈릴 수 있어 거부)
    char third = from + 2 < sql.length() ? sql.charAt(from + 2) : '\0';
    if (third != ' ' && third != '\t' && third != '\n') {
      throw new Rejected("MySQL SQL 에서 -- 주석은 뒤에 공백을 두어야 합니다(예: -- 설명). 빼기 두 번은 - -1 처럼 띄워 쓰세요.");
    }
  }

  /**
   * 문자열 앞에 공백·주석을 사이에 두고 {@code _문자셋} 단어가 오면 거부한다({@code _binary 'x'}, {@code _utf8mb4 /* c
   * *}{@code / 'x'}). MySQL 은 이 형태도 문자셋 소개자로 읽어 하나의 문자열 값이 되지만, 판정기는 {@code _binary} 를 컬럼으로, 문자열을
   * 별칭으로 읽어 뜻이 갈린다. 붙은 형태({@code _utf8mb4'x'})는 {@link #rejectUnknownStringPrefix} 가 막는다. {@code _}
   * 로 시작하는 컬럼 뒤에 문자열 별칭을 바로 쓰는 드문 형태까지 거부한다(fail-closed — {@code AS} 를 쓰면 된다).
   *
   * @param kinds {@link MysqlSqlLexer#classify} 결과 — 주석 구간을 건너뛰는 데 쓴다
   */
  private static void rejectSeparatedCharsetIntroducer(String sql, byte[] kinds, int quotePos) {
    int k = quotePos;
    // 공백(코드 영역)과 주석을 거꾸로 건너뛴다
    while (k > 0
        && (kinds[k - 1] == MysqlSqlLexer.COMMENT
            || (kinds[k - 1] == MysqlSqlLexer.CODE && Character.isWhitespace(sql.charAt(k - 1))))) {
      k--;
    }
    if (k == quotePos || k == 0 || kinds[k - 1] != MysqlSqlLexer.CODE) {
      return; // 사이에 아무것도 없으면(붙은 형태) 다른 검사가 본다
    }
    int s = k;
    while (s > 0
        && kinds[s - 1] == MysqlSqlLexer.CODE
        && MysqlSqlLexer.isIdentChar(sql.charAt(s - 1))) {
      s--;
    }
    if (s < k && sql.charAt(s) == '_') {
      throw new Rejected(
          "MySQL SQL 에서 문자셋 접두어("
              + sql.substring(s, k)
              + ") 뒤 문자열 표기는 허용되지 않습니다. 일반 '..' 또는 CONVERT(.. USING ..) 를 쓰세요.");
    }
  }

  /**
   * 작은따옴표 문자열 바로 앞에 붙은 단어가 {@code N}·{@code X}·{@code B} 가 아니면 거부한다 — 셋은 판정기와 MySQL 이 같은 접두 문자열로
   * 읽는다. 판정기는 {@code E'..'}·{@code U'..'}·{@code R'..'}·{@code Q'..'} 를 접두 문자열로 읽지만 MySQL 은 식별자 +
   * 문자열로 읽고, 반대로 MySQL 문자셋 소개자 {@code _utf8mb4'..'} 는 판정기가 컬럼 + 별칭으로 읽어 뜻이 갈린다.
   */
  private static void rejectUnknownStringPrefix(String sql, int quotePos) {
    int s = quotePos;
    while (s > 0 && MysqlSqlLexer.isIdentChar(sql.charAt(s - 1))) {
      s--;
    }
    if (s == quotePos) {
      return;
    }
    String word = sql.substring(s, quotePos).toUpperCase(Locale.ROOT);
    if (word.equals("N") || word.equals("X") || word.equals("B")) {
      return;
    }
    throw new Rejected("MySQL SQL 에서 " + word + "'..' 문자열 표기는 허용되지 않습니다. 일반 '..' 를 쓰세요.");
  }

  /**
   * 코드 영역의 {@code @}(사용자 변수 {@code @x}, 시스템 변수 {@code @@x}) 를 거부한다. 백틱 식별자 안의 {@code @} 는 이름일 뿐이라
   * 본다.
   */
  private static void rejectVariables(byte[] kinds, String sql) {
    for (int i = 0; i < sql.length(); i++) {
      if (kinds[i] != MysqlSqlLexer.CODE || sql.charAt(i) != '@') {
        continue;
      }
      if (i + 1 < sql.length() && sql.charAt(i + 1) == '@') {
        throw new Rejected("MySQL SQL 에서 시스템 변수(@@)는 허용되지 않습니다.");
      }
      throw new Rejected("MySQL SQL 에서 사용자 변수(@)는 허용되지 않습니다.");
    }
  }

  /** 단어 단위로 위험 함수 호출과 맨 단어 위험 이름을 찾는다. words 는 리터럴·주석이 공백, 백틱이 공백인 본문이다. */
  private static void rejectDangerousNames(String words) {
    int n = words.length();
    int i = 0;
    while (i < n) {
      if (!MysqlSqlLexer.isIdentChar(words.charAt(i))) {
        i++;
        continue;
      }
      int s = i;
      while (i < n && MysqlSqlLexer.isIdentChar(words.charAt(i))) {
        i++;
      }
      String word = words.substring(s, i).toUpperCase(Locale.ROOT);
      if (DANGEROUS_BARE_WORDS.contains(word)) {
        throw rejectedName(word);
      }
      if (DANGEROUS_CALLS.contains(word)) {
        int k = i;
        while (k < n && Character.isWhitespace(words.charAt(k))) {
          k++;
        }
        if (k < n && words.charAt(k) == '(') {
          throw rejectedName(word);
        }
      }
    }
  }

  /** 단어 열에서 위험 구절(INTO OUTFILE·FOR UPDATE 등)을 찾는다 — 단어 사이 공백·주석(마스킹 후 공백)은 무시한다. */
  private static void rejectDangerousPhrases(String words) {
    List<String> tokens = new ArrayList<>();
    int n = words.length();
    int i = 0;
    while (i < n) {
      char c = words.charAt(i);
      if (Character.isWhitespace(c)) {
        i++;
        continue;
      }
      int s = i;
      if (MysqlSqlLexer.isIdentChar(c)) {
        while (i < n && MysqlSqlLexer.isIdentChar(words.charAt(i))) {
          i++;
        }
      } else {
        i++; // 구두점은 한 글자 토큰 — 구절을 끊는다
      }
      tokens.add(words.substring(s, i).toUpperCase(Locale.ROOT));
    }
    for (int t = 0; t < tokens.size(); t++) {
      for (List<String> phrase : DANGEROUS_PHRASES) {
        if (t + phrase.size() <= tokens.size()
            && tokens.subList(t, t + phrase.size()).equals(phrase)) {
          throw new Rejected("MySQL 실행 SQL 에서 " + String.join(" ", phrase) + " 구절은 허용되지 않습니다.");
        }
      }
    }
  }

  private static Rejected rejectedName(String name) {
    return new Rejected("MySQL 에서 허용하지 않는 함수(" + name + ")가 포함되어 있습니다.");
  }
}
