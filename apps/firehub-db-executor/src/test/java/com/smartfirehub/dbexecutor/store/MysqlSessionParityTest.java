package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * MySQL 세션 초기화 문자열은 api {@code MysqlBackendDialect} 의 상수와 글자까지 같아야 한다 — SQL 관문(렉서)이 고정된 {@code
 * sql_mode} 를 전제로 판정하므로 한쪽만 바뀌면 판정과 실행이 어긋난다. api 소스를 모듈 기준 상대 경로로 읽어 상수 선언(문자열 이어붙이기)을 계산해 대조한다
 * ({@code TiberoSqlLexerCopyParityTest} 와 같은 방식, 사본을 두지 않는다).
 */
class MysqlSessionParityTest {

  private static final Path API_DIALECT =
      Path.of(
          "../firehub-api/src/main/java/com/smartfirehub/dataset/storage/mysql/MysqlBackendDialect.java");

  /** 소스에서 {@code NAME = <식>;} 의 식을 뽑아 문자열 리터럴 이어붙이기와 다른 상수 참조를 풀어 값으로 만든다. */
  private static String constant(String source, String name) {
    Matcher decl =
        Pattern.compile("\\b" + name + "\\s*=\\s*((?:[^;\"]|\"(?:[^\"\\\\]|\\\\.)*\")*);")
            .matcher(source);
    assertThat(decl.find()).as("api 소스에 상수 " + name + " 선언이 있어야 한다").isTrue();
    String expr = decl.group(1);
    StringBuilder out = new StringBuilder();
    Matcher token = Pattern.compile("\"((?:[^\"\\\\]|\\\\.)*)\"|([A-Z][A-Z0-9_]*)").matcher(expr);
    while (token.find()) {
      if (token.group(1) != null) {
        out.append(token.group(1).replace("\\\"", "\"").replace("\\\\", "\\"));
      } else {
        out.append(constant(source, token.group(2)));
      }
    }
    return out.toString();
  }

  private static String apiSource() throws IOException {
    return Files.readString(API_DIALECT, StandardCharsets.UTF_8).replace("\r\n", "\n");
  }

  @Test
  void ownerSessionInitSqlMatchesApi() throws IOException {
    assertThat(MysqlBackend.OWNER_SESSION_INIT_SQL)
        .as("db-executor MySQL 소유 세션 초기화가 api 와 갈라졌다 — 두 곳을 같이 고친다")
        .isEqualTo(constant(apiSource(), "SESSION_INIT_SQL"));
  }

  @Test
  void readOnlySessionInitSqlMatchesApi() throws IOException {
    assertThat(MysqlBackend.READ_ONLY_SESSION_INIT_SQL)
        .as("db-executor MySQL RO 세션 초기화가 api 와 갈라졌다 — 두 곳을 같이 고친다")
        .isEqualTo(constant(apiSource(), "READ_ONLY_SESSION_INIT_SQL"));
  }

  @Test
  void readOnlySqlModeMatchesApi() throws IOException {
    assertThat(MysqlBackend.READ_ONLY_SQL_MODE)
        .isEqualTo(constant(apiSource(), "READ_ONLY_SQL_MODE"));
  }

  @Test
  void jdbcUrlOptionsMatchApi() throws IOException {
    String api = apiSource();
    assertThat(constant(api, "SECURITY_OPTIONS")).isEqualTo("sslMode=PREFERRED");
    assertThat(api).contains("CONNECT_TIMEOUT_MILLIS = 10_000");
  }
}
