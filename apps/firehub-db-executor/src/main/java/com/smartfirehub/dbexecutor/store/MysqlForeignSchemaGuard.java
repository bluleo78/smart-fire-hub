package com.smartfirehub.dbexecutor.store;

import com.smartfirehub.dbexecutor.sql.MysqlSqlGuard;
import com.smartfirehub.dbexecutor.sql.MysqlSqlLexer;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * MySQL 의 「시스템 스키마·남의 테넌트 스키마 한정자」 거부.
 *
 * <p>왜 필요한가: 읽기·슬롯 계정이 표 단위 {@code GRANT SELECT} 만 가져도 {@code
 * performance_schema.global_variables}·{@code global_status}·{@code session_variables} 는 읽힌다(서버
 * 호스트명·데이터 디렉터리·버전 노출). 관문({@link MysqlSqlGuard})은 {@code @@} 시스템 변수를 막지만 이 표들은 그 금지를 우회한다. api 의
 * {@code SqlValidator} 는 api 를 거치는 SQL 만 막으므로, 파이썬 슬롯 경로처럼 실행기로 바로 오는 SQL 의 울타리는 여기뿐이다(Tibero 가
 * {@code SYS.} 한정자를 막는 것과 같은 역할).
 *
 * <p>방식: 문자열·주석을 가린 SQL 에서 「식별자 바로 뒤에 {@code .} 이 오는」 한정자를 모두 찾아 금지 집합과 대소문자 구분 없이 대조한다. 식별자는 평이한
 * 이름과 백틱 이름({@code `performance_schema` . `x`}, 백틱 안의 {@code ``} 는 백틱 하나)을 모두 본다. 금지 집합은 {@code
 * information_schema}·{@code performance_schema}·{@code mysql}·{@code sys} 와, 자기 스키마가 아닌 {@code
 * GENIA_T<숫자>} 꼴 이름이다. 한정 없는 이름은 접속 database(자기 스키마)로 풀리므로 막지 않는다.
 */
final class MysqlForeignSchemaGuard {

  /** 항상 금지인 시스템 스키마(소문자). */
  private static final Set<String> SYSTEM_SCHEMAS =
      Set.of("information_schema", "performance_schema", "mysql", "sys");

  /** 테넌트 스키마 이름 꼴(대소문자 무시) — 자기 스키마가 아니면 남의 것이다. */
  private static final Pattern TENANT_SCHEMA =
      Pattern.compile("GENIA_T[0-9]+", Pattern.CASE_INSENSITIVE);

  static final String REJECTED = "시스템 스키마나 다른 스키마는 참조할 수 없습니다. 이 워크스페이스 스키마의 테이블만 사용하세요.";

  private MysqlForeignSchemaGuard() {}

  /**
   * 금지된 한정자가 있으면 거부한다.
   *
   * @param sql 원문 SQL(관문을 이미 통과해 따옴표·주석이 닫혀 있다고 본다)
   * @param schema 이 테넌트의 스키마 이름(자기 스키마 한정자는 허용)
   * @throws MysqlSqlGuard.Rejected 금지된 한정자가 있을 때 — 실행 경로가 다른 관문 거부와 같은 응답으로 옮긴다
   */
  static void require(String sql, String schema) {
    String masked;
    try {
      masked = MysqlSqlLexer.maskLiteralsAndComments(sql);
    } catch (IllegalArgumentException e) {
      // 닫히지 않은 따옴표·주석 — 관문이 먼저 거부하므로 정상 경로에서는 오지 않는다. 직접 불려도 통과시키지 않는다.
      throw new MysqlSqlGuard.Rejected(REJECTED);
    }
    int n = masked.length();
    int i = 0;
    while (i < n) {
      char c = masked.charAt(i);
      String name;
      if (c == '`') {
        // 백틱 이름: 닫는 백틱까지(``는 이름 속 백틱 하나).
        StringBuilder sb = new StringBuilder();
        i++;
        while (i < n) {
          char d = masked.charAt(i);
          if (d == '`') {
            if (i + 1 < n && masked.charAt(i + 1) == '`') {
              sb.append('`');
              i += 2;
              continue;
            }
            break;
          }
          sb.append(d);
          i++;
        }
        i++; // 닫는 백틱
        name = sb.toString();
      } else if (MysqlSqlLexer.isIdentChar(c)) {
        int start = i;
        while (i < n && MysqlSqlLexer.isIdentChar(masked.charAt(i))) {
          i++;
        }
        name = masked.substring(start, i);
      } else {
        i++;
        continue;
      }
      // 이름 바로 뒤(공백 허용)에 점이 오면 한정자다.
      int j = i;
      while (j < n && Character.isWhitespace(masked.charAt(j))) {
        j++;
      }
      if (j < n && masked.charAt(j) == '.' && forbidden(name, schema)) {
        throw new MysqlSqlGuard.Rejected(REJECTED);
      }
    }
  }

  /** 금지 한정자인가 — 시스템 스키마이거나, 자기 스키마가 아닌 테넌트 스키마 꼴 이름. */
  private static boolean forbidden(String name, String schema) {
    if (SYSTEM_SCHEMAS.contains(name.toLowerCase(Locale.ROOT))) {
      return true;
    }
    return TENANT_SCHEMA.matcher(name).matches() && !name.equalsIgnoreCase(schema);
  }
}
