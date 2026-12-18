package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * MySQL 어휘 벡터를 실제 MySQL 8.4 컨테이너에 대어 본다(WD-1513) — 판정(렉서·가드·검증기)이 자른 리터럴·주석 경계가 고정 {@code sql_mode}
 * 세션의 MySQL 해석과 같은지가 검토 초점이다.
 *
 * <ul>
 *   <li>accept 벡터: 검증기 통과 → RO 질의 연결({@code withReadOnlyQuery})에서 실행 성공 → {@code values} 가 있으면 첫 행이
 *       정확히 그 값(열 수 포함). 예: {@code SELECT 'a\'b' AS x} 는 1행 1열 {@code a'b}.
 *   <li>reject 벡터: 검증기가 {@link UnsafeSqlException} 으로 거부.
 * </ul>
 *
 * <p>Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlSqlLexerVectorsIntegrationTest extends MysqlTenantIntegrationTestBase {

  @BeforeAll
  void createVectorTables() {
    env.dba("CREATE TABLE " + env.qualified("t") + " (id BIGINT, name VARCHAR(100))");
    env.dba("CREATE TABLE " + env.qualified("Mixed_T") + " (id BIGINT)");
  }

  @AfterAll
  void dropVectorTables() {
    if (env != null) {
      env.dba("DROP TABLE IF EXISTS " + env.qualified("t"));
      env.dba("DROP TABLE IF EXISTS " + env.qualified("Mixed_T"));
    }
  }

  /**
   * 검증기의 허용 database 이름 규칙이 프로비저닝된 실제 database 이름과 같다(PipelineDataSchema.queryValidator 가 쓰는 값).
   */
  @Test
  void tenantDatabaseNameMatchesProvisionedSchema() {
    assertThat(MysqlNames.tenantDatabase(env.tenantId)).isEqualTo(env.schema);
  }

  @Test
  void vectors_judgementMatchesMysqlInterpretation() {
    SqlValidator validator = SqlValidator.forMysqlSchema(MysqlNames.tenantDatabase(env.tenantId));
    int executed = 0;
    for (JsonNode v : MysqlSqlGuardTest.vectors()) {
      String sql = MysqlSqlGuardTest.sql(v, env.schema);
      String note = v.get("note").asText() + " / " + sql;
      if (!v.get("expect").asText().equals("accept")) {
        assertThatThrownBy(() -> validator.validate(sql))
            .as(note)
            .isInstanceOf(UnsafeSqlException.class);
        continue;
      }
      validator.validate(sql);
      // 서비스와 같게 끝 세미콜론 하나를 떼고 보낸다.
      List<String> row = firstRow(MysqlSqlLexer.stripTrailingSemicolon(sql));
      if (v.has("values")) {
        List<String> expected = new ArrayList<>();
        v.get("values").forEach(e -> expected.add(e.asText()));
        assertThat(row).as(note).containsExactlyElementsOf(expected);
      }
      executed++;
    }
    assertThat(executed).isGreaterThanOrEqualTo(10);
  }

  /** 거부 벡터 중 판정기·MySQL 해석이 갈리는 대표 사례 — MySQL 이 실제로 판정과 다르게 읽음을 확인해 거부 이유를 고정한다. */
  @Test
  void rejectedNotations_reallyMeanSomethingElseInMysql() {
    // 큰따옴표는 이 세션에서 문자열이다(식별자 아님).
    assertThat(firstRow("SELECT \"t\" AS x")).containsExactly("t");
    // -- 뒤 공백이 없으면 주석이 아니라 빼기 두 개: 1--1 = 2.
    assertThat(firstRow("SELECT 1--1 AS x")).containsExactly("2");
    // 실행 주석은 MySQL 이 실행한다 — 판정기는 주석으로 버린다.
    assertThat(firstRow("SELECT 1 /*! + 1 */ AS x")).containsExactly("2");
    // 백틱 두 개는 한 식별자 안의 백틱이다(판정기는 식별자 둘로 자른다).
    assertThat(firstRow("SELECT 1 AS `a``b`")).containsExactly("1");
    // // 는 MySQL 에서 주석이 아니다 — 4 / (주석) 2 = 2.
    assertThat(firstRow("SELECT 4 //* c */ 2 AS x")).containsExactly("2.0000");
  }

  /** RO 질의 연결에서 문장을 실행해 첫 행의 모든 열을 문자열로 읽는다(행이 없으면 빈 목록). */
  private List<String> firstRow(String sql) {
    return connections.withReadOnlyQuery(
        env.tenantId,
        c -> {
          try (Statement st = c.createStatement();
              ResultSet rs = st.executeQuery(sql)) {
            List<String> out = new ArrayList<>();
            if (rs.next()) {
              ResultSetMetaData md = rs.getMetaData();
              for (int i = 1; i <= md.getColumnCount(); i++) {
                out.add(rs.getString(i));
              }
            }
            return out;
          }
        });
  }
}
