package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * MySQL 테넌트 파이프라인 SQL 벡터 시험(WD-1516 Task 1) — 공유 픽스처({@code mysql-pipeline-sql-vectors.json}) 한 파일을
 * api 검증기와 ai-agent 지침 시험({@code mysql-sql-guide.test.ts})이 함께 읽는다.
 *
 * <p>왜 한 파일인가: AI 지침이 가르치는 예시(accept)가 실제 파이프라인 검증기에서 거부되면 모델이 시킨 대로 쓴 SQL 이 저장에서 막힌다. 반대로 지침이 금지한
 * 표기(reject)가 검증기를 통과하면 판정과 실행이 어긋난다. 그래서 두 쪽이 같은 벡터로 맞물린다.
 *
 * <p>테넌트 database 는 {@code GENIA_T5} 로 고정한다. {@code snippet} 은 {@code source=mysql-sql-guide} 인
 * accept 벡터가 지침 문자열에서 그대로 가져온 부분({@code sql} 은 그 부분을 담은 완결 SELECT)이다 — 지침 예시는 문장 조각이라 검증기에 그대로 넣을 수
 * 없기 때문이다.
 */
class SqlValidatorMysqlPipelineVectorsTest {

  private static final long TENANT_ID = 5L;

  private final DataStoreResolver resolver = mock(DataStoreResolver.class);
  private final PipelineDataSchema schema =
      new PipelineDataSchema(resolver, new SqlValidator("data", true));

  @BeforeEach
  void mysqlTenant() {
    TenantContext.set(TENANT_ID);
    when(resolver.currentBackend()).thenReturn(DataStoreBackend.MYSQL);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  static Stream<Arguments> vectors() {
    List<JsonNode> nodes = new ArrayList<>();
    try (InputStream in =
        SqlValidatorMysqlPipelineVectorsTest.class.getResourceAsStream(
            "/fixtures/mysql-pipeline-sql-vectors.json")) {
      JsonMapper.builderWithJackson2Defaults().build().readTree(in).forEach(nodes::add);
    } catch (IOException e) {
      throw new IllegalStateException("MySQL 파이프라인 SQL 벡터 픽스처를 읽지 못했다", e);
    }
    return nodes.stream()
        .map(
            n ->
                Arguments.of(
                    n.get("sql").asText(),
                    n.get("expect").asText(),
                    n.get("source").asText(),
                    n.has("snippet") ? n.get("snippet").asText() : null));
  }

  @Test
  void fixtureHasEnoughVectorsOfBothKinds() {
    long accept = vectors().filter(a -> "accept".equals(a.get()[1])).count();
    long reject = vectors().filter(a -> "reject".equals(a.get()[1])).count();
    assertThat(accept).isGreaterThanOrEqualTo(10);
    assertThat(reject).isGreaterThanOrEqualTo(5);
  }

  @ParameterizedTest(name = "{1} [{2}] {0}")
  @MethodSource("vectors")
  void vector(String sql, String expect, String source, String snippet) {
    SqlValidator validator = schema.validator();
    if ("accept".equals(expect)) {
      // snippet 이 있으면 sql 이 그 조각을 그대로 담는다(ai-agent 시험은 snippet 이 지침에 그대로 있는지 본다).
      if (snippet != null) {
        assertThat(sql).contains(snippet);
      }
      validator.validate(sql);
    } else {
      assertThatThrownBy(() -> validator.validate(sql))
          .as(sql)
          .isInstanceOf(UnsafeSqlException.class);
    }
  }
}
