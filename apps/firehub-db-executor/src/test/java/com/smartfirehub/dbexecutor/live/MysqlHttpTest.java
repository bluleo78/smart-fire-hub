package com.smartfirehub.dbexecutor.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dbexecutor.config.DbExecutorProperties;
import com.smartfirehub.dbexecutor.store.StoreDescriptor;
import com.smartfirehub.dbexecutor.store.StoreDescriptorClient;
import com.smartfirehub.dbexecutor.store.StoreUnavailableException;
import com.smartfirehub.dbexecutor.store.TenantPools;
import com.smartfirehub.dbexecutor.support.MysqlLiveAccount;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * MySQL 컨테이너 HTTP 끝-끝 시험(WD-1515 Task 4) — {@link TiberoLiveHttpTest} 를 본떠 실제 Tomcat 에 {@code
 * java.net.http.HttpClient} 로 {@code /execute/sql}·{@code /execute/probe} 를 보낸다. 인증 필터·JSON
 * 직렬화·MySQL 관문·값 읽기를 한 번에 확인한다.
 *
 * <p>Docker 가 없으면 {@link MysqlLiveAccount#open()} 이 시험을 건너뛴다(스프링 컨텍스트는 접속 없이 뜬다). 시험 JVM 의 기본 시간대는
 * Asia/Seoul 로 둔다 — 날짜·시각이 JVM 시간대에 밀리지 않는지 보려는 것이고, 끝나면 되돌린다.
 */
@SpringBootTest(
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = {"app.internal-token=mysql-http-token", "app.load-token=mysql-load-token"})
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class MysqlHttpTest {

  private static final String TOKEN = "mysql-http-token";

  /** 적재 전용 토큰 — /execute/sql·/execute/probe 는 401 이어야 한다. */
  private static final String LOAD_TOKEN = "mysql-load-token";

  /** 테스트 더블이 돌려줄 기술자(BeforeAll 에서 계정을 만든 뒤 채운다). */
  private static volatile StoreDescriptor liveDescriptor;

  /** api 호출 대신 {@link #liveDescriptor} 를 돌려주는 기술자 클라이언트로 바꾼다(그 외 전부 실제 빈). */
  @TestConfiguration
  static class Doubles {
    @Bean
    @Primary
    StoreDescriptorClient descriptorDouble() {
      return new StoreDescriptorClient(
          new DbExecutorProperties(
              TOKEN,
              "load-tok",
              null,
              "http://127.0.0.1:9",
              60,
              new DbExecutorProperties.Pool(8, 4, 2),
              false),
          new ObjectMapper()) {
        @Override
        public StoreDescriptor get(long id, Duration budget) {
          StoreDescriptor d = liveDescriptor;
          if (d == null || id != d.tenantId()) {
            throw new StoreUnavailableException("404");
          }
          return d;
        }
      };
    }
  }

  @LocalServerPort private int serverPort;

  @Autowired private ObjectMapper json;

  @Autowired
  @Qualifier("tenantPools")
  private TenantPools pools;

  private final HttpClient http = HttpClient.newHttpClient();

  private TimeZone originalZone;
  private MysqlLiveAccount account;
  private long tenantId;
  private String schema;

  @BeforeAll
  void setUp() throws Exception {
    // 풀이 만드는 첫 커넥션보다 먼저 — 드라이버는 연결 때 JVM 기본 시간대를 읽는다.
    originalZone = TimeZone.getDefault();
    TimeZone.setDefault(TimeZone.getTimeZone("Asia/Seoul"));
    account = MysqlLiveAccount.open();
    // 앱의 테넌트 풀이 계정으로 세션을 잡고 있으면 정리가 거절될 수 있어 먼저 닫는다.
    account.closeBeforeDrop(pools::closeAll);
    tenantId = account.tenantId();
    schema = account.schema();

    account.dba(
        // 재귀 CTE 의 기본 깊이 상한(1000)을 넘는 2000 행을 만들므로 이 DBA 세션에서만 올린다.
        "SET SESSION cte_max_recursion_depth = 5000",
        "CREATE TABLE `" + schema + "`.orders (id BIGINT PRIMARY KEY, name VARCHAR(100))",
        "INSERT INTO `" + schema + "`.orders VALUES (0, 'old')",
        // 큰 교차 조인의 재료 — 2000 행.
        "CREATE TABLE `" + schema + "`.nums (n INT PRIMARY KEY)",
        "INSERT INTO `"
            + schema
            + "`.nums SELECT seq FROM (WITH RECURSIVE s(seq) AS (SELECT 1 UNION ALL SELECT seq + 1"
            + " FROM s WHERE seq < 2000) SELECT seq FROM s) t",
        "CREATE TABLE `"
            + schema
            + "`.kinds (id BIGINT PRIMARY KEY, amount DECIMAL(18,6), flag TINYINT(1), txt TEXT,"
            + " d DATE, dt DATETIME(6), ts TIMESTAMP NULL, n INT)",
        "INSERT INTO `"
            + schema
            + "`.kinds VALUES (1, 10.5, 1, 'hello', '2026-03-01', '2026-03-01 09:30:15.123456',"
            + " '2026-03-01 09:30:15', 7)",
        "INSERT INTO `" + schema + "`.kinds VALUES (2, NULL, NULL, NULL, NULL, NULL, NULL, NULL)");

    liveDescriptor = account.descriptor();
  }

  @AfterAll
  void tearDown() throws Exception {
    liveDescriptor = null;
    try {
      if (account != null) {
        account.close();
      }
    } finally {
      if (originalZone != null) {
        TimeZone.setDefault(originalZone);
      }
    }
  }

  // ------------------------------------------------------------------ /execute/sql

  /** owner 계정으로 INSERT 를 커밋하고 같은 풀에서 SELECT 로 다시 읽는다. */
  @Test
  void sql_삽입후_조회() throws Exception {
    JsonNode ins =
        post(
                "/execute/sql",
                sqlBody("INSERT INTO orders (id, name) VALUES (1, 'a'), (2, 'b')", null),
                TOKEN)
            .json;
    assertThat(ins.get("success").asBoolean()).as(ins.toString()).isTrue();
    assertThat(ins.get("row_count").asInt()).isEqualTo(2);
    assertThat(ins.get("rows").isNull()).isTrue();

    JsonNode sel =
        post(
                "/execute/sql",
                sqlBody("SELECT id, name FROM orders WHERE id > 0 ORDER BY id", null),
                TOKEN)
            .json;
    assertThat(sel.get("success").asBoolean()).as(sel.toString()).isTrue();
    assertThat(sel.get("row_count").asInt()).isEqualTo(2);
    assertThat(texts(sel.get("columns"))).containsExactly("id", "name");
    assertThat(sel.get("rows").get(0).get("id").asLong()).isEqualTo(1L);
    assertThat(sel.get("rows").get(1).get("name").asText()).isEqualTo("b");
    // 응답이 곧 커밋 결과다 — 별도 DBA 연결에서도 보인다.
    assertThat(count("orders WHERE id > 0")).isEqualTo(2);
  }

  /** 마감(timeout_seconds=1)을 넘기면 실행이 취소되고 그 트랜잭션의 쓰기는 남지 않는다. */
  @Test
  void sql_마감초과_롤백() throws Exception {
    int before = count("orders");
    // 2000^3 행 INSERT … SELECT — 1초 안에 끝날 수 없다. SLEEP 은 관문이 거부하므로 쓰지 않는다.
    String heavy =
        "INSERT INTO orders (id, name) SELECT a.n * 100000000 + b.n * 10000 + c.n, 'x'"
            + " FROM nums a, nums b, nums c";
    JsonNode r =
        post(
                "/execute/sql",
                json.writeValueAsString(
                    Map.of("tenantId", tenantId, "query", heavy, "timeout_seconds", 1)),
                TOKEN)
            .json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isFalse();
    assertThat(r.get("error").asText()).isEqualTo("실행 시간이 1초를 넘어 취소했습니다.");
    // 취소된 문장의 행이 하나도 남지 않았다(롤백).
    assertThat(count("orders")).isEqualTo(before);
  }

  /** DDL·위험 함수·다중 문장은 Tibero 거부와 같은 모양(HTTP 200, success=false, db_error 없음)으로 실행 전에 거부된다. */
  @Test
  void sql_DDL_위험함수_다중문장_거부() throws Exception {
    for (String sql :
        List.of(
            "CREATE TABLE injected (a INT)",
            "SELECT SLEEP(1)",
            "SELECT 1; SELECT 2",
            "DROP TABLE orders")) {
      Reply reply = post("/execute/sql", sqlBody(sql, null), TOKEN);
      JsonNode r = reply.json;
      assertThat(reply.status).as(sql).isEqualTo(200);
      assertThat(r.get("success").asBoolean()).as(sql + " -> " + r).isFalse();
      assertThat(r.get("db_error").isNull()).as(sql).isTrue();
      assertThat(r.get("execution_log").asText()).as(sql).isEqualTo("실행 전 검증에서 거부되어 실행하지 않았습니다.");
      assertThat(r.get("error").asText()).as(sql).isNotBlank().doesNotContain("Tibero");
      assertThat(fieldSet(r)).as(sql).isEqualTo(SQL_KEYS);
    }
    // 거부된 DDL 이 실제로 실행되지 않았다.
    assertThat(tableExists("injected")).isFalse();
    assertThat(tableExists("orders")).isTrue();
  }

  /** MySQL 은 선행 문장을 하나라도 받으면 실행 전 거부한다 — 본문도 실행되지 않아 출력은 그대로다. */
  @Test
  void sql_사전문장_거부_변경없음() throws Exception {
    int before = count("orders");
    JsonNode r =
        post(
                "/execute/sql",
                sqlBody(
                    "INSERT INTO orders (id, name) VALUES (777, 'pre')",
                    List.of("DELETE FROM `" + schema + "`.`orders`")),
                TOKEN)
            .json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isFalse();
    assertThat(r.get("error").asText()).isEqualTo("이 저장소에서는 사전 문장을 실행할 수 없습니다.");
    assertThat(r.get("error").asText()).doesNotContain("Tibero");
    assertThat(r.get("execution_log").asText()).isEqualTo("실행 전 검증에서 거부되어 실행하지 않았습니다.");
    assertThat(r.get("db_error").isNull()).isTrue();
    assertThat(count("orders")).isEqualTo(before);
    assertThat(count("orders WHERE id = 777")).isZero();
  }

  /** 대문자 별칭을 소문자로 바꾸지 않는다(Tibero 는 대문자 접힘 규칙으로 소문자화하지만 MySQL 은 쓴 그대로). */
  @Test
  void sql_대문자별칭_그대로() throws Exception {
    JsonNode r = post("/execute/sql", sqlBody("SELECT 1 AS ABC", null), TOKEN).json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isTrue();
    assertThat(texts(r.get("columns"))).containsExactly("ABC");
    assertThat(r.get("rows").get(0).get("ABC").asInt()).isEqualTo(1);
  }

  /** DATE·DATETIME·TIMESTAMP 가 JVM 기본 시간대(Asia/Seoul)에 밀리지 않고 넣은 그대로 ISO 문자열로 온다. */
  @Test
  void sql_날짜시각_왕복() throws Exception {
    assertThat(TimeZone.getDefault().getID()).isEqualTo("Asia/Seoul");
    JsonNode r =
        post("/execute/sql", sqlBody("SELECT d, dt, ts FROM kinds WHERE id = 1", null), TOKEN).json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isTrue();
    JsonNode row = r.get("rows").get(0);
    assertThat(row.get("d").asText()).isEqualTo("2026-03-01");
    assertThat(row.get("dt").asText()).isEqualTo("2026-03-01T09:30:15.123456");
    assertThat(row.get("ts").asText()).isEqualTo("2026-03-01T09:30:15");

    // NULL 은 그대로 NULL.
    JsonNode nulls =
        post("/execute/sql", sqlBody("SELECT d, dt, ts FROM kinds WHERE id = 2", null), TOKEN).json;
    JsonNode nullRow = nulls.get("rows").get(0);
    assertThat(nullRow.get("d").isNull()).isTrue();
    assertThat(nullRow.get("dt").isNull()).isTrue();
    assertThat(nullRow.get("ts").isNull()).isTrue();
  }

  /** 불리언·정수·DECIMAL·TEXT 값 읽기(api MysqlValues 와 같은 자바 타입). */
  @Test
  void sql_값종류_읽기() throws Exception {
    JsonNode r =
        post(
                "/execute/sql",
                sqlBody("SELECT id, amount, flag, txt, n FROM kinds ORDER BY id", null),
                TOKEN)
            .json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isTrue();
    JsonNode one = r.get("rows").get(0);
    assertThat(one.get("id").asLong()).isEqualTo(1L);
    assertThat(one.get("amount").decimalValue()).isEqualByComparingTo("10.5");
    assertThat(one.get("flag").isBoolean()).isTrue();
    assertThat(one.get("flag").asBoolean()).isTrue();
    assertThat(one.get("txt").asText()).isEqualTo("hello");
    assertThat(one.get("n").asInt()).isEqualTo(7);
    JsonNode two = r.get("rows").get(1);
    assertThat(two.get("amount").isNull()).isTrue();
    assertThat(two.get("flag").isNull()).isTrue();
    assertThat(two.get("txt").isNull()).isTrue();
  }

  // ------------------------------------------------------------------ /execute/probe

  /** 열 이름(쓴 그대로)·jdbc_type·type_name·precision·scale. DECIMAL(18,6) 열 포함. */
  @Test
  void probe_열정보() throws Exception {
    JsonNode r =
        post(
                "/execute/probe",
                json.writeValueAsString(
                    Map.of(
                        "tenantId",
                        tenantId,
                        "query",
                        "SELECT id, amount, flag, txt AS Body, d, dt FROM kinds")),
                TOKEN)
            .json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isTrue();
    JsonNode cols = r.get("columns");
    assertThat(texts(cols, "name")).containsExactly("id", "amount", "flag", "Body", "d", "dt");

    JsonNode amount = cols.get(1);
    assertThat(amount.get("type_name").asText()).isEqualTo("DECIMAL");
    assertThat(amount.get("jdbc_type").asInt()).isEqualTo(java.sql.Types.DECIMAL);
    assertThat(amount.get("precision").asInt()).isEqualTo(18);
    assertThat(amount.get("scale").asInt()).isEqualTo(6);

    JsonNode id = cols.get(0);
    assertThat(id.get("type_name").asText()).isEqualTo("BIGINT");
    assertThat(id.get("jdbc_type").asInt()).isEqualTo(java.sql.Types.BIGINT);
    assertThat(cols.get(4).get("type_name").asText()).isEqualTo("DATE");
    assertThat(cols.get(5).get("type_name").asText()).isEqualTo("DATETIME");
    assertThat(cols.get(5).get("jdbc_type").asInt()).isEqualTo(java.sql.Types.TIMESTAMP);
  }

  /** probe 도 SELECT·WITH 만 받는다 — 거부 문구에 저장소 이름이 새지 않는다. */
  @Test
  void probe_SELECT가_아니면_거부() throws Exception {
    JsonNode r =
        post(
                "/execute/probe",
                json.writeValueAsString(
                    Map.of("tenantId", tenantId, "query", "DELETE FROM orders")),
                TOKEN)
            .json;
    assertThat(r.get("success").asBoolean()).isFalse();
    assertThat(r.get("error").asText()).isEqualTo("컬럼 탐지는 SELECT·WITH 문만 할 수 있습니다.");
    assertThat(count("orders")).isGreaterThan(0);
  }

  // ------------------------------------------------------------------ 계약·인증

  @Test
  void http_응답키_api레코드와같다() throws Exception {
    JsonNode sql = post("/execute/sql", sqlBody("SELECT 1 AS a, 'x' AS b", null), TOKEN).json;
    assertThat(fieldSet(sql)).isEqualTo(SQL_KEYS);

    JsonNode probe =
        post(
                "/execute/probe",
                json.writeValueAsString(
                    Map.of("tenantId", tenantId, "query", "SELECT 1 AS a, 'x' AS b")),
                TOKEN)
            .json;
    assertThat(probe.get("success").asBoolean()).as(probe.toString()).isTrue();
    assertThat(fieldSet(probe)).isEqualTo(Set.of("success", "columns", "error", "db_error"));
    assertThat(probe.get("columns")).isNotEmpty();
    for (JsonNode c : probe.get("columns")) {
      assertThat(fieldSet(c))
          .isEqualTo(Set.of("name", "jdbc_type", "type_name", "precision", "scale"));
    }

    // 실패 응답(db_error 채움)도 같은 키 집합 + db_error 하위 키.
    JsonNode bad = post("/execute/sql", sqlBody("SELECT * FROM no_such_table_x", null), TOKEN).json;
    assertThat(bad.get("success").asBoolean()).isFalse();
    assertThat(fieldSet(bad)).isEqualTo(SQL_KEYS);
    assertThat(fieldSet(bad.get("db_error"))).isEqualTo(Set.of("code", "sql_state", "message"));
    assertThat(bad.get("db_error").get("code").asInt()).isEqualTo(1146);
  }

  @Test
  void http_토큰없음_401() throws Exception {
    assertThat(post("/execute/sql", sqlBody("SELECT 1", null), null).status).isEqualTo(401);
    assertThat(post("/execute/probe", probeBody(), "wrong").status).isEqualTo(401);
    assertThat(post("/execute/sql", sqlBody("SELECT 1", null), LOAD_TOKEN).status).isEqualTo(401);
    assertThat(post("/execute/probe", probeBody(), LOAD_TOKEN).status).isEqualTo(401);
  }

  // ------------------------------------------------------------------ 도우미

  /**
   * /execute/sql 응답의 키 집합 — 실제 응답 레코드({@code SqlExecuteResponse})와 같다(취소 표시 {@code cancelled} 포함).
   */
  private static final Set<String> SQL_KEYS =
      Set.of(
          "success",
          "rows",
          "columns",
          "row_count",
          "execution_log",
          "error",
          "db_error",
          "cancelled");

  private String sqlBody(String query, List<String> preStatements) throws Exception {
    if (preStatements == null) {
      return json.writeValueAsString(Map.of("tenantId", tenantId, "query", query));
    }
    return json.writeValueAsString(
        Map.of("tenantId", tenantId, "query", query, "preStatements", preStatements));
  }

  private String probeBody() throws Exception {
    return json.writeValueAsString(Map.of("tenantId", tenantId, "query", "SELECT 1 AS a"));
  }

  private record Reply(int status, JsonNode json) {}

  private Reply post(String path, String body, String token) throws Exception {
    HttpRequest.Builder b =
        HttpRequest.newBuilder(URI.create("http://localhost:" + serverPort + path))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body));
    if (token != null) {
      b.header("Authorization", "Internal " + token);
    }
    HttpResponse<String> res = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
    JsonNode node = res.body() == null || res.body().isBlank() ? null : tryParse(res.body());
    return new Reply(res.statusCode(), node);
  }

  private JsonNode tryParse(String body) {
    try {
      return json.readTree(body);
    } catch (Exception e) {
      return null;
    }
  }

  private static Set<String> fieldSet(JsonNode n) {
    Set<String> out = new HashSet<>();
    n.propertyNames().forEach(out::add);
    return out;
  }

  private static List<String> texts(JsonNode array) {
    List<String> out = new ArrayList<>();
    array.forEach(n -> out.add(n.asText()));
    return out;
  }

  private static List<String> texts(JsonNode array, String field) {
    List<String> out = new ArrayList<>();
    array.forEach(n -> out.add(n.get(field).asText()));
    return out;
  }

  /** DBA 연결로 {@code SELECT COUNT(*) FROM <schema>.<from>} 를 센다(앱 풀과 별개 — 커밋된 값만 보인다). */
  private int count(String from) throws Exception {
    try (Connection c = com.smartfirehub.dbexecutor.support.MysqlTestContainer.openDba();
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM `" + schema + "`." + from)) {
      rs.next();
      return rs.getInt(1);
    }
  }

  private boolean tableExists(String table) throws Exception {
    try (Connection c = com.smartfirehub.dbexecutor.support.MysqlTestContainer.openDba();
        Statement st = c.createStatement();
        ResultSet rs =
            st.executeQuery(
                "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '"
                    + schema
                    + "' AND table_name = '"
                    + table
                    + "'")) {
      rs.next();
      return rs.getInt(1) > 0;
    }
  }
}
