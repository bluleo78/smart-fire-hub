package com.smartfirehub.dbexecutor.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Path;
import java.util.Locale;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * api 에서 복사한 MySQL 가드가 api 와 같은 고정값 파일({@code mysql-sql-lexical-vectors.json})에 같은 결과를 내는지 대조한다.
 * api {@code MysqlSqlGuardTest.vectors_guardLayerRejectsOnlyGuardVectors} 와 같은 단언이다 — {@code
 * layer=guard} 이면서 {@code expect=reject} 인 벡터만 관문이 던지고, 나머지(accept, 그리고 JSqlParser 판정기 몫인 {@code
 * layer=validator})는 관문을 통과한다. 파일은 모듈 디렉터리 기준 상대 경로로 api 테스트 리소스를 직접 읽는다(사본을 두지 않는다).
 */
class MysqlSqlVectorsParityTest {

  private static final String DB = "GENIA_T5";

  private static final JsonNode FIXTURE = load();

  private static JsonNode load() {
    try {
      return new ObjectMapper()
          .readTree(
              Path.of("../firehub-api/src/test/resources/fixtures/mysql-sql-lexical-vectors.json")
                  .toFile());
    } catch (Exception e) {
      throw new IllegalStateException("MySQL 어휘 벡터 고정값을 읽지 못했다", e);
    }
  }

  /** 벡터 SQL 의 {@code {db}}·{@code {dbLower}} 자리표시를 테넌트 database 로 바꾼다(api 와 같은 규칙). */
  private static String sql(JsonNode v) {
    return v.get("sql")
        .asText()
        .replace("{dbLower}", DB.toLowerCase(Locale.ROOT))
        .replace("{db}", DB);
  }

  @Test
  void guardVectors_sameAsApi() {
    JsonNode vectors = FIXTURE.get("vectors");
    assertThat(vectors.size()).isGreaterThanOrEqualTo(40);
    int guardRejects = 0;
    for (JsonNode v : vectors) {
      String sql = sql(v);
      String note = v.get("note").asText() + " / " + sql;
      boolean guardReject =
          v.get("expect").asText().equals("reject") && v.get("layer").asText().equals("guard");
      if (guardReject) {
        guardRejects++;
        assertThatThrownBy(() -> MysqlSqlGuard.requireAllowedStatement(sql))
            .as(note)
            .isInstanceOf(MysqlSqlGuard.Rejected.class);
      } else {
        assertThatCode(() -> MysqlSqlGuard.requireAllowedStatement(sql))
            .as(note)
            .doesNotThrowAnyException();
      }
    }
    assertThat(guardRejects).as("guard 거부 벡터가 하나도 없으면 이 시험이 아무것도 보지 않는 것이다").isPositive();
  }
}
