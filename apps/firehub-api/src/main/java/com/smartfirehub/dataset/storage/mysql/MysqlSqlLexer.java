package com.smartfirehub.dataset.storage.mysql;

import java.util.Locale;

/**
 * MySQL SQL 어휘 분석기 — 따옴표·주석을 인식해 "코드 영역"만 골라 보는 순수 정적 도구(WD-1513).
 *
 * <p>전제하는 세션 모드: 실행 연결({@code ExternalStoreConnections.withReadOnlyQuery})이 {@code sql_mode} 를
 * {@code STRICT_ALL_TABLES,ONLY_FULL_GROUP_BY,NO_ENGINE_SUBSTITUTION} 으로 고정한다 — {@code ANSI_QUOTES}
 * 가 없어 큰따옴표는 문자열이고, {@code NO_BACKSLASH_ESCAPES} 가 없어 작은따옴표 문자열 안의 백슬래시가 다음 한 글자를 이스케이프한다. 판정이 실행과
 * 같은 뜻이 되려면 이 분석기가 그 모드의 규칙과 글자 단위로 같아야 한다.
 *
 * <p>인식 규칙(MySQL {@code sql_lex.cc} 기준):
 *
 * <ul>
 *   <li>작은따옴표·큰따옴표 문자열 — {@code \x}(백슬래시가 다음 글자 하나를 먹음)와 같은 따옴표 두 개({@code ''})가 이스케이프다.
 *   <li>백틱 식별자 — 백틱 두 개가 이스케이프, 백슬래시는 특별하지 않다.
 *   <li>블록 주석 {@code /* *}{@code /} — 중첩 없음, 처음 만나는 {@code *}{@code /} 에서 닫힌다.
 *   <li>{@code #} 줄 주석, {@code --} 뒤에 공백·제어 문자가 오는 줄 주석 — 둘 다 {@code \n} 직전까지.
 * </ul>
 *
 * <p>정규식 대신 문자 단위 상태 기계 한 번 훑기로 처리한다(따옴표 안의 {@code ;} 오판 방지). 거부 판정(어느 표기를 막을지)은 {@link
 * MysqlSqlGuard} 가 한다 — 이 클래스는 경계만 정확히 자른다.
 */
public final class MysqlSqlLexer {

  /** 문자 분류: 코드. */
  static final byte CODE = 0;

  /** 문자 분류: 주석(구분자 포함). */
  static final byte COMMENT = 1;

  /** 문자 분류: 작은따옴표 문자열 리터럴(따옴표 포함). */
  static final byte STRING = 2;

  /** 문자 분류: 큰따옴표 문자열 리터럴(따옴표 포함) — 이 세션 모드에서는 문자열이다. 가드가 통째로 거부한다. */
  static final byte DQ_STRING = 3;

  /** 문자 분류: 백틱 인용 식별자(백틱 포함). */
  static final byte BACKTICK = 4;

  private MysqlSqlLexer() {}

  /**
   * 따옴표 없는 식별자를 이루는 문자인지 — MySQL 은 ASCII 글자·숫자·{@code _}·{@code $} 와 U+0080 이상 모든 문자를 식별자 문자로 본다.
   * Tibero 와 달리 {@code #} 은 식별자 문자가 아니다(MySQL 에서 줄 주석 시작이다).
   */
  public static boolean isIdentChar(char c) {
    return (c >= 'A' && c <= 'Z')
        || (c >= 'a' && c <= 'z')
        || (c >= '0' && c <= '9')
        || c == '_'
        || c == '$'
        || c >= 128;
  }

  /** 따옴표·주석 밖 끝의 {@code ;} 하나와 그 앞뒤 공백을 제거한다. 끝이 코드 {@code ;} 가 아니면 원문 그대로. */
  public static String stripTrailingSemicolon(String sql) {
    byte[] kinds = classify(sql);
    int end = sql.length();
    while (end > 0 && Character.isWhitespace(sql.charAt(end - 1)) && kinds[end - 1] == CODE) {
      end--;
    }
    if (end == 0 || sql.charAt(end - 1) != ';' || kinds[end - 1] != CODE) {
      return sql;
    }
    end--;
    while (end > 0 && Character.isWhitespace(sql.charAt(end - 1)) && kinds[end - 1] == CODE) {
      end--;
    }
    return sql.substring(0, end);
  }

  /** 따옴표·주석 밖의 {@code ;} 개수. */
  public static int countTopLevelSemicolons(String sql) {
    byte[] kinds = classify(sql);
    int count = 0;
    for (int i = 0; i < sql.length(); i++) {
      if (kinds[i] == CODE && sql.charAt(i) == ';') {
        count++;
      }
    }
    return count;
  }

  /** 주석·공백·여는 괄호를 건너뛴 첫 단어(대문자). 단어가 없거나 단어가 아닌 문자가 오면 빈 문자열. */
  public static String firstKeyword(String sql) {
    byte[] kinds = classify(sql);
    int i = 0;
    while (i < sql.length()
        && (kinds[i] == COMMENT
            || (kinds[i] == CODE
                && (Character.isWhitespace(sql.charAt(i)) || sql.charAt(i) == '(')))) {
      i++;
    }
    int start = i;
    while (i < sql.length() && kinds[i] == CODE && isIdentChar(sql.charAt(i))) {
      i++;
    }
    return sql.substring(start, i).toUpperCase(Locale.ROOT);
  }

  /**
   * 문자열 리터럴(작은·큰따옴표)·주석을 같은 길이의 공백으로 바꾼다. 백틱 식별자는 유지한다 — 위험 이름이 {@code `SLEEP`(1)} 처럼 백틱 뒤에 숨는 것을
   * 가드가 잡게 하기 위해서다(Tibero 가 큰따옴표 식별자를 남기는 것과 같은 이유).
   *
   * @throws IllegalArgumentException 닫히지 않은 따옴표·백틱·주석
   */
  public static String maskLiteralsAndComments(String sql) {
    byte[] kinds = classify(sql);
    StringBuilder out = new StringBuilder(sql.length());
    for (int i = 0; i < sql.length(); i++) {
      byte k = kinds[i];
      out.append(k == COMMENT || k == STRING || k == DQ_STRING ? ' ' : sql.charAt(i));
    }
    return out.toString();
  }

  /**
   * 각 문자의 분류 배열을 만든다(가드가 표기별 거부 판정에 쓴다).
   *
   * @throws IllegalArgumentException 닫히지 않은 따옴표·백틱·주석
   */
  static byte[] classify(String sql) {
    int n = sql.length();
    byte[] kinds = new byte[n];
    int i = 0;
    while (i < n) {
      char c = sql.charAt(i);
      if (c == '#'
          || (c == '-' && i + 1 < n && sql.charAt(i + 1) == '-' && isDashCommentAt(sql, i))) {
        // 줄 주석: 줄바꿈(\n) 직전까지 — MySQL 은 \n 에서만 줄 주석을 끝낸다(\r 은 주석 안 글자). 줄바꿈 자체는 코드로 둔다.
        int j = i;
        while (j < n && sql.charAt(j) != '\n') {
          j++;
        }
        mark(kinds, i, j, COMMENT);
        i = j;
      } else if (c == '/' && i + 1 < n && sql.charAt(i + 1) == '*') {
        // 블록 주석: 중첩 없음 — 처음 만나는 */ 에서 닫힌다. "/*/" 는 닫는 표시가 아니므로 i+2 부터 찾는다.
        int close = sql.indexOf("*/", i + 2);
        if (close < 0) {
          throw new IllegalArgumentException("닫히지 않은 주석");
        }
        mark(kinds, i, close + 2, COMMENT);
        i = close + 2;
      } else if (c == '\'' || c == '"') {
        int j = stringEnd(sql, i, c);
        mark(kinds, i, j, c == '\'' ? STRING : DQ_STRING);
        i = j;
      } else if (c == '`') {
        int j = backtickEnd(sql, i);
        mark(kinds, i, j, BACKTICK);
        i = j;
      } else {
        i++;
      }
    }
    return kinds;
  }

  /**
   * i 의 {@code --} 가 MySQL 줄 주석 시작인지 — 두 번째 대시 뒤에 공백 또는 제어 문자(입력 끝 포함)가 와야 한다. 그렇지 않으면({@code
   * 1--1}) 빼기 두 개다.
   */
  static boolean isDashCommentAt(String sql, int i) {
    if (i + 2 >= sql.length()) {
      return true; // 입력 끝 — MySQL 은 끝(NUL)을 제어 문자로 보아 주석으로 읽는다
    }
    char next = sql.charAt(i + 2);
    return next == ' ' || Character.isISOControl(next);
  }

  /** quote 로 시작하는 문자열의 끝(다음 위치). 백슬래시는 다음 글자 하나를 먹고, 같은 따옴표 두 개는 이스케이프다. */
  private static int stringEnd(String sql, int start, char quote) {
    int n = sql.length();
    int j = start + 1;
    while (j < n) {
      char c = sql.charAt(j);
      if (c == '\\') {
        j += 2;
        continue;
      }
      if (c == quote) {
        if (j + 1 < n && sql.charAt(j + 1) == quote) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    throw new IllegalArgumentException("닫히지 않은 따옴표");
  }

  /** 백틱 식별자의 끝(다음 위치). 백틱 두 개는 이스케이프, 백슬래시는 특별하지 않다. */
  private static int backtickEnd(String sql, int start) {
    int n = sql.length();
    int j = start + 1;
    while (j < n) {
      if (sql.charAt(j) == '`') {
        if (j + 1 < n && sql.charAt(j + 1) == '`') {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    throw new IllegalArgumentException("닫히지 않은 백틱");
  }

  private static void mark(byte[] kinds, int from, int to, byte kind) {
    for (int k = from; k < to && k < kinds.length; k++) {
      kinds[k] = kind;
    }
  }
}
