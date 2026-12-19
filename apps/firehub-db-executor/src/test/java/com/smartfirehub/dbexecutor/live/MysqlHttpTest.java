package com.smartfirehub.dbexecutor.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dbexecutor.config.DbExecutorProperties;
import com.smartfirehub.dbexecutor.sql.PreStatementRule;
import com.smartfirehub.dbexecutor.store.MysqlBackend;
import com.smartfirehub.dbexecutor.store.PipelineStopClient;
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
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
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

    /**
     * 파이프라인 중지 확인 더블 — 실행 id 로 동작을 고른다(api 호출 없이). {@link #EXEC_CANCEL} 은 중지 요청이 있는 것으로, {@link
     * #EXEC_BARRIER} 는 두 요청이 모두 이 확인(= 선행 DELETE 직후, 본문 전)에 올 때까지 기다린 뒤 중지 아님으로 답한다 — 두 실행의 DELETE
     * 가 본문보다 먼저 모두 끝나는 겹침을 만들어 낸다.
     */
    @Bean
    @Primary
    PipelineStopClient stopDouble() {
      return new PipelineStopClient(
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
        public BooleanSupplier check(long tenantId, long executionId) {
          return () -> {
            if (executionId == EXEC_CANCEL) {
              return true;
            }
            if (executionId == EXEC_BARRIER) {
              try {
                barrier.await(20, TimeUnit.SECONDS);
              } catch (Exception e) {
                throw new IllegalStateException("겹침 장벽 실패", e);
              }
            }
            return false;
          };
        }
      };
    }
  }

  /** 중지 확인 더블의 실행 id. */
  private static final long EXEC_CANCEL = 4821L;

  private static final long EXEC_BARRIER = 4822L;

  /** 시험마다 새로 만든다(깨진 장벽이 다음 시험으로 넘어가지 않게). */
  private static volatile CyclicBarrier barrier = new CyclicBarrier(2);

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
        "INSERT INTO `" + schema + "`.kinds VALUES (2, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
        // TINYINT 폭별 probe 타입 확인용(WD-1516) — TINYINT(1) 과 TINYINT(4) 를 한 표에 둔다.
        "CREATE TABLE `"
            + schema
            + "`.tinies (id BIGINT PRIMARY KEY, flag1 TINYINT(1), small4 TINYINT(4))");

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

  // ------------------------------------------------------------------ REPLACE 선행 DELETE(WD-1516)

  /** 출력 테이블을 시험마다 새로 만든다 — {@code id} 는 직접 넣고 {@code tag} 로 어느 실행의 행인지 가른다. */
  private void freshOutput(String table, int rows) throws Exception {
    account.dba(
        "DROP TABLE IF EXISTS `" + schema + "`.`" + table + "`",
        "CREATE TABLE `" + schema + "`.`" + table + "` (id BIGINT PRIMARY KEY, tag VARCHAR(10))");
    for (int i = 1; i <= rows; i++) {
      account.dba(
          "INSERT INTO `" + schema + "`.`" + table + "` VALUES (" + (1000000 + i) + ", 'old')");
    }
  }

  private String deleteAll(String table) {
    return "DELETE FROM `" + schema + "`.`" + table + "`";
  }

  private String replaceBody(String table, String tag, int idOffset, int upTo) {
    return "INSERT INTO `"
        + schema
        + "`.`"
        + table
        + "` (id, tag) SELECT n + "
        + idOffset
        + ", '"
        + tag
        + "' FROM nums WHERE n <= "
        + upTo;
  }

  private String replaceBody(String table, String tag) {
    return replaceBody(table, tag, 0, 5);
  }

  private JsonNode replace(String table, String body, Long executionId) throws Exception {
    Map<String, Object> req = new java.util.LinkedHashMap<>();
    req.put("tenantId", tenantId);
    req.put("query", body);
    req.put("preStatements", List.of(deleteAll(table)));
    if (executionId != null) {
      req.put("executionId", executionId);
    }
    return post("/execute/sql", json.writeValueAsString(req), TOKEN).json;
  }

  /** DELETE 와 INSERT…SELECT 가 한 트랜잭션이다 — 성공하면 옛 행이 새 행으로 바뀌고, 본문이 실패하면 옛 행이 그대로다. */
  @Test
  void replace_deleteAndInsertSelect_oneTransaction() throws Exception {
    freshOutput("rep_one", 3);

    JsonNode ok = replace("rep_one", replaceBody("rep_one", "new"), null);
    assertThat(ok.get("success").asBoolean()).as(ok.toString()).isTrue();
    assertThat(count("rep_one")).isEqualTo(5);
    assertThat(count("rep_one WHERE tag = 'old'")).isZero();
    assertThat(ok.get("execution_log").asText()).contains("선행 문장 1").doesNotContain("잠그");

    // 본문 실패(없는 열) — DELETE 도 되돌아가 기존 행 수 그대로다.
    freshOutput("rep_one", 3);
    JsonNode bad =
        replace(
            "rep_one",
            "INSERT INTO `" + schema + "`.`rep_one` (id, no_such_col) SELECT n, 'x' FROM nums",
            null);
    assertThat(bad.get("success").asBoolean()).as(bad.toString()).isFalse();
    assertThat(count("rep_one")).isEqualTo(3);
    assertThat(count("rep_one WHERE tag = 'old'")).isEqualTo(3);
  }

  /**
   * 출력에 행이 있으면 두 REPLACE 가 직렬화된다 — 뒤 DELETE 가 앞 트랜잭션이 커밋할 때까지 기다렸다가 그 행을 지운다. 둘 다 성공하고 최종 행은 뒤 실행
   * 하나의 결과뿐이다(두 실행의 행이 섞이지 않는다).
   */
  @Test
  void replace_overlappingOnNonEmptyOutput_serializes() throws Exception {
    freshOutput("rep_ser", 2);
    // A 는 큰 INSERT…SELECT(느림), B 는 조금 늦게 시작하는 작은 것.
    String slow =
        "INSERT INTO `"
            + schema
            + "`.`rep_ser` (id, tag) SELECT a.n * 1000 + b.n, 'A' FROM nums a, nums b"
            + " WHERE b.n <= 300";
    CompletableFuture<JsonNode> a =
        CompletableFuture.supplyAsync(() -> unchecked(() -> replace("rep_ser", slow, null)));
    Thread.sleep(700);
    CompletableFuture<JsonNode> b =
        CompletableFuture.supplyAsync(
            () -> unchecked(() -> replace("rep_ser", replaceBody("rep_ser", "B"), null)));
    JsonNode ra = a.get(60, TimeUnit.SECONDS);
    JsonNode rb = b.get(60, TimeUnit.SECONDS);

    assertThat(ra.get("success").asBoolean()).as(ra.toString()).isTrue();
    assertThat(rb.get("success").asBoolean()).as(rb.toString()).isTrue();
    // B 가 A 의 커밋 뒤에 지우고 넣었다 — 최종은 B 의 5행뿐이다.
    assertThat(count("rep_ser")).isEqualTo(5);
    assertThat(count("rep_ser WHERE tag = 'B'")).isEqualTo(5);
  }

  /**
   * 출력이 비어 있으면 두 DELETE 가 gap 잠금만 잡아 둘 다 통과하고, 이어지는 두 INSERT 가 서로의 gap 에 막혀 교착(1213)이 난다. 한쪽만 롤백되어
   * {@link MysqlBackend#OUTPUT_BUSY} 로 실패하고 출력은 성공한 쪽 결과뿐이다. 두 실행의 DELETE 가 모두 끝난 뒤에야 본문이 시작되도록 중지
   * 확인 더블의 장벽을 쓴다.
   */
  @Test
  void replace_overlappingOnEmptyOutput_oneDeadlocks_outputIntact() throws Exception {
    freshOutput("rep_dead", 0);
    barrier = new CyclicBarrier(2);
    CompletableFuture<JsonNode> a =
        CompletableFuture.supplyAsync(
            () ->
                unchecked(
                    () -> replace("rep_dead", replaceBody("rep_dead", "A", 0, 3), EXEC_BARRIER)));
    CompletableFuture<JsonNode> b =
        CompletableFuture.supplyAsync(
            () ->
                unchecked(
                    () -> replace("rep_dead", replaceBody("rep_dead", "B", 100, 4), EXEC_BARRIER)));
    JsonNode ra = a.get(60, TimeUnit.SECONDS);
    JsonNode rb = b.get(60, TimeUnit.SECONDS);

    boolean aOk = ra.get("success").asBoolean();
    boolean bOk = rb.get("success").asBoolean();
    assertThat(aOk ^ bOk).as("정확히 한쪽만 성공: " + ra + " / " + rb).isTrue();
    JsonNode failed = aOk ? rb : ra;
    assertThat(failed.get("error").asText()).isEqualTo(MysqlBackend.OUTPUT_BUSY);
    assertThat(failed.get("db_error").get("code").asInt()).isEqualTo(1213);
    assertThat(failed.toString()).doesNotContain("Deadlock");
    // 출력은 성공한 쪽의 행뿐이다.
    assertThat(count("rep_dead")).isEqualTo(aOk ? 3 : 4);
    assertThat(count("rep_dead WHERE tag = '" + (aOk ? "A" : "B") + "'")).isEqualTo(aOk ? 3 : 4);
  }

  /**
   * REPLACE 선행문이 없는 요청(여기서는 사용자 UPDATE)이 다른 세션의 행 잠금에 막혀 잠금 대기 초과(1205)가 나면 「같은 출력에 다른 실행」 안내가 아니라
   * 중립 잠금 문구가 오고 코드는 유지된다. 서버 기본 대기(50초)를 기다리지 않도록 새 세션이 받을 전역 값을 2초로 줄였다가 되돌린다 — 풀을 닫아 새 연결이 그 값을
   * 받게 한다.
   */
  @Test
  void lockWait_withoutClearStatement_isNeutralNotOutputBusy() throws Exception {
    freshOutput("lock_plain", 1);

    JsonNode r =
        underHeldLock(
            "UPDATE " + qualified("lock_plain") + " SET tag = 'held' WHERE id = " + HELD_ID,
            () ->
                post(
                        "/execute/sql",
                        sqlBody("UPDATE lock_plain SET tag = 'x' WHERE id = " + HELD_ID, null),
                        TOKEN)
                    .json);

    assertLockFailure(r, MysqlBackend.LOCK_CONFLICT);
  }

  /**
   * REPLACE 선행문(출력 비우기)을 실은 요청이라도 잠금 대기 초과가 <b>본문</b>(다른 표 {@code lock_other} 의 행 잠금)에서 나면 「같은 출력에
   * 다른 실행」 안내가 아니라 중립 잠금 문구가 온다 — 본문의 잠금은 원본 표 때문일 수 있다(WD-1620). 선행 DELETE 는 잠기지 않은 별도 출력 표 {@code
   * lock_out} 에 걸리므로 통과하고, 실패하면 DELETE 도 되돌아가 출력 행 수가 그대로다.
   */
  @Test
  void lockWait_inBodyOfReplaceRequest_isNeutralNotOutputBusy() throws Exception {
    freshOutput("lock_out", 2);
    freshOutput("lock_other", 1);

    JsonNode r =
        underHeldLock(
            "UPDATE " + qualified("lock_other") + " SET tag = 'held' WHERE id = " + HELD_ID,
            () ->
                post(
                        "/execute/sql",
                        sqlBody(
                            "UPDATE lock_other SET tag = 'x' WHERE id = " + HELD_ID,
                            List.of(deleteAll("lock_out"))),
                        TOKEN)
                    .json);

    assertLockFailure(r, MysqlBackend.LOCK_CONFLICT);
    // 본문 실패로 같은 트랜잭션의 선행 DELETE 도 되돌아갔다.
    assertThat(count("lock_out")).isEqualTo(2);
  }

  /**
   * REPLACE 요청의 <b>본문</b>이 다른 세션이 행 잠금을 쥔 <b>원본 표</b>({@code rs_src})를 읽다가 잠금 대기 초과(1205)가 나면 「같은
   * 출력에 다른 실행」(OUTPUT_BUSY) 이 아니라 중립 잠금 문구(LOCK_CONFLICT)가 와야 한다 — 원본 표 잠금은 출력과 무관하다(WD-1622).
   * REPEATABLE READ 의 {@code INSERT … SELECT} 는 원본 행에 공유 잠금을 잡으므로 {@code FOR SHARE} 없이도 홀더의 {@code
   * FOR UPDATE} 에 막힌다. 선행 DELETE 는 잠기지 않은 출력 표 {@code rs_out} 에서 통과하고, 본문 실패로 함께 되돌아가 출력 행 수가 그대로다.
   */
  @Test
  void lockWait_onSourceTableInReplaceBody_isLockConflict() throws Exception {
    freshOutput("rs_out", 2);
    freshOutput("rs_src", 1);

    JsonNode r =
        underHeldLock(
            "SELECT * FROM " + qualified("rs_src") + " WHERE id = " + HELD_ID + " FOR UPDATE",
            () ->
                replace(
                    "rs_out",
                    "INSERT INTO "
                        + qualified("rs_out")
                        + " (id, tag) SELECT id, tag FROM "
                        + qualified("rs_src"),
                    null));

    assertLockFailure(r, MysqlBackend.LOCK_CONFLICT);
    // 본문 실패로 같은 트랜잭션의 선행 DELETE 도 되돌아갔다.
    assertThat(count("rs_out")).isEqualTo(2);
  }

  /**
   * REPLACE 선행 DELETE 가 <b>출력 표</b>의 행 잠금(다른 실행이 쥐고 있는 출력 행)에 막혀 잠금 대기 초과(1205)가 나면 「같은 출력에 다른 실행」
   * 안내(OUTPUT_BUSY)가 온다 — 선행문 단계의 잠금 오류는 출력 때문이라고 확정할 수 있다(WD-1622). 원문 "Lock wait timeout" 은 응답에
   * 새지 않고, 홀더가 롤백한 뒤 출력 행 수는 그대로다.
   */
  @Test
  void lockWait_onOutputRowsInPreDelete_isOutputBusy() throws Exception {
    freshOutput("rp_out", 2);

    JsonNode r =
        underHeldLock(
            "UPDATE " + qualified("rp_out") + " SET tag = 'held' WHERE id = " + HELD_ID,
            () -> replace("rp_out", replaceBody("rp_out", "new"), null));

    assertLockFailure(r, MysqlBackend.OUTPUT_BUSY);
    // 홀더가 롤백한 뒤에도 출력은 그대로다(선행 DELETE 가 되돌아갔다).
    assertThat(count("rp_out")).isEqualTo(2);
  }

  /** 잠금 시험에서 홀더가 쥐는 행 — {@link #freshOutput} 이 넣는 첫 행의 id. */
  private static final long HELD_ID = 1000001L;

  /** 이 시험 스키마의 백틱으로 감싼 표 이름. */
  private String qualified(String table) {
    return "`" + schema + "`.`" + table + "`";
  }

  /**
   * 다른 세션(홀더)이 {@code holderSql} 로 행 잠금을 쥔 채 {@code request} 를 보내고 응답을 돌려준다. 서버 기본 대기(50초)를 기다리지
   * 않도록 새 세션이 받을 전역 잠금 대기 한도를 2초로 줄였다가 되돌린다 — 풀을 닫아 새 연결이 그 값을 받게 한다. 돌려줄 때는 홀더가 롤백해 잠금이 풀려 있다.
   */
  private JsonNode underHeldLock(String holderSql, ThrowingSupplier<JsonNode> request)
      throws Exception {
    try (Connection holder = com.smartfirehub.dbexecutor.support.MysqlTestContainer.openDba();
        Statement st = holder.createStatement()) {
      account.dba("SET GLOBAL innodb_lock_wait_timeout = 2");
      pools.closeAll();
      try {
        holder.setAutoCommit(false);
        st.execute(holderSql);
        return request.get();
      } finally {
        holder.rollback();
        account.dba("SET GLOBAL innodb_lock_wait_timeout = 50");
        pools.closeAll();
      }
    }
  }

  /**
   * 잠금 대기 초과(1205)로 실패한 응답 — 사용자 문구·{@code db_error.message} 가 {@code expected} 이고 코드는 1205 그대로이며
   * 드라이버 원문은 새지 않는다.
   */
  private static void assertLockFailure(JsonNode r, String expected) {
    assertThat(r.get("success").asBoolean()).as(r.toString()).isFalse();
    assertThat(r.get("error").asText()).isEqualTo(expected);
    assertThat(r.get("db_error").get("code").asInt()).isEqualTo(1205);
    assertThat(r.get("db_error").get("message").asText()).isEqualTo(expected);
    assertThat(r.toString()).doesNotContain("Lock wait timeout");
  }

  /**
   * MERGE 원본 키 중복 검사(api {@code MysqlPipelineSql.mergeSelect} 와 같은 문장 모양 — 표식은 api 상수와 같은 글자) 가
   * db-executor 의 문장 관문(복사본 {@code MysqlSqlGuard})을 통과하고, 같은 키가 두 번 나오면 오류 1292 가 표식과 함께 원문 그대로
   * 돌아오며 출력은 그대로다. 키 중복이 없으면 같은 문장이 성공한다.
   */
  @Test
  void mergeDuplicateKeyCheck_passesGuard_failsOnDuplicateSource_outputUnchanged()
      throws Exception {
    account.dba(
        "DROP TABLE IF EXISTS `" + schema + "`.`merge_dup`",
        "CREATE TABLE `"
            + schema
            + "`.`merge_dup` (id BIGINT AUTO_INCREMENT PRIMARY KEY, k INT NOT NULL, v INT,"
            + " `_updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),"
            + " UNIQUE KEY ux_merge_dup_pk (k))",
        "INSERT INTO `" + schema + "`.`merge_dup` (k, v) VALUES (1, 10), (2, 20)");
    // _updated_at 자리의 원본 키 중복 검사 식 — SELECT 목록과 갱신 절이 같다.
    String dupCheck =
        "IF(src.`__firehub_dup_rn` > 1, CAST('FIREHUB_MERGE_DUPLICATE_KEY' AS DATETIME(6)),"
            + " CURRENT_TIMESTAMP(6))";
    String upsert =
        "INSERT INTO `"
            + schema
            + "`.`merge_dup` (`k`, `v`, `_updated_at`) SELECT src.`k`, src.`v`, "
            + dupCheck
            + " FROM (SELECT u.*, ROW_NUMBER() OVER (PARTITION BY u.`k`) AS `__firehub_dup_rn`"
            + " FROM (\n%s\n) AS u) AS src"
            + " ON DUPLICATE KEY UPDATE `v` = src.`v`,"
            + " `_updated_at` = "
            + dupCheck;

    // 기존 키(1)와 새 키(3)가 각각 두 번 — 어느 쪽이든 실패하고 아무 행도 바뀌지 않는다.
    for (String dupSource :
        List.of(
            "SELECT 1 AS k, 100 AS v UNION ALL SELECT 1, 101",
            "SELECT 3 AS k, 300 AS v UNION ALL SELECT 3, 301")) {
      JsonNode r = post("/execute/sql", sqlBody(upsert.formatted(dupSource), null), TOKEN).json;
      assertThat(r.get("success").asBoolean()).as(r.toString()).isFalse();
      assertThat(r.get("db_error").get("code").asInt()).isEqualTo(1292);
      assertThat(r.get("db_error").get("message").asText()).contains("FIREHUB_MERGE_DUPLICATE_KEY");
      assertThat(r.get("error").asText()).contains("FIREHUB_MERGE_DUPLICATE_KEY");
    }
    assertThat(count("merge_dup")).isEqualTo(2);
    assertThat(count("merge_dup WHERE (k = 1 AND v = 10) OR (k = 2 AND v = 20)")).isEqualTo(2);

    // 중복 없는 원본(기존 키 갱신 + 새 키 삽입)은 같은 문장으로 성공한다.
    JsonNode ok =
        post(
                "/execute/sql",
                sqlBody(upsert.formatted("SELECT 1 AS k, 100 AS v UNION ALL SELECT 3, 300"), null),
                TOKEN)
            .json;
    assertThat(ok.get("success").asBoolean()).as(ok.toString()).isTrue();
    assertThat(count("merge_dup")).isEqualTo(3);
    assertThat(count("merge_dup WHERE (k = 1 AND v = 100) OR (k = 3 AND v = 300)")).isEqualTo(2);
  }

  /** WD-482: DELETE 뒤 취소가 보이면 본문 없이 롤백한다 — DELETE 도 되돌아가 옛 행이 그대로다. */
  @Test
  void replace_cancelAfterDelete_rollsBack() throws Exception {
    freshOutput("rep_cancel", 3);

    JsonNode r = replace("rep_cancel", replaceBody("rep_cancel", "new"), EXEC_CANCEL);

    assertThat(r.get("success").asBoolean()).isFalse();
    assertThat(r.get("cancelled").asBoolean()).as(r.toString()).isTrue();
    assertThat(count("rep_cancel")).isEqualTo(3);
    assertThat(count("rep_cancel WHERE tag = 'old'")).isEqualTo(3);
  }

  /** 받는 모양 하나뿐 — 그 밖의 선행 문장(다른 스키마·WHERE·두 문장·Tibero 잠금)은 본문도 실행하지 않고 거부한다. */
  @Test
  void otherPreStatementShape_rejected() throws Exception {
    freshOutput("rep_rej", 3);
    for (String pre :
        List.of(
            "DELETE FROM `OTHER_SCHEMA`.`rep_rej`",
            deleteAll("rep_rej") + " WHERE id > 0",
            deleteAll("rep_rej") + "; DROP TABLE nums",
            "LOCK TABLE `" + schema + "`.`rep_rej` IN EXCLUSIVE MODE")) {
      JsonNode r =
          post("/execute/sql", sqlBody(replaceBody("rep_rej", "new"), List.of(pre)), TOKEN).json;
      assertThat(r.get("success").asBoolean()).as(pre).isFalse();
      assertThat(r.get("error").asText()).as(pre).isEqualTo(PreStatementRule.REJECTED);
      assertThat(r.get("db_error").isNull()).as(pre).isTrue();
      assertThat(r.get("execution_log").asText()).isEqualTo("실행 전 검증에서 거부되어 실행하지 않았습니다.");
      assertThat(count("rep_rej WHERE tag = 'old'")).as(pre).isEqualTo(3);
    }
    assertThat(tableExists("nums")).isTrue();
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

  /**
   * TINYINT 폭별 probe 타입(WD-1516) — api 의 {@code MysqlProbeTypes} 가 BOOLEAN 과 정수를 가르는 근거다.
   * Connector/J 의 {@code tinyInt1isBit} 기본값 때문에 {@code TINYINT(1)} 은 BIT(-7), {@code TINYINT(4)} 는
   * TINYINT(-6) 으로 알려진다는 전제를 실제 서버로 고정한다. 이 전제가 깨지면(드라이버 설정·버전 변경) 값 2·127 이 앱에서 true 로 읽히므로 이 시험이
   * 먼저 알린다.
   */
  @Test
  void probe_TINYINT_폭별_jdbc타입() throws Exception {
    JsonNode r =
        post(
                "/execute/probe",
                json.writeValueAsString(
                    Map.of("tenantId", tenantId, "query", "SELECT flag1, small4 FROM tinies")),
                TOKEN)
            .json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isTrue();
    JsonNode flag1 = r.get("columns").get(0);
    JsonNode small4 = r.get("columns").get(1);
    assertThat(flag1.get("jdbc_type").asInt()).as(flag1.toString()).isEqualTo(java.sql.Types.BIT);
    assertThat(small4.get("jdbc_type").asInt())
        .as(small4.toString())
        .isEqualTo(java.sql.Types.TINYINT);
    // 이름은 TINYINT(1)→BIT, TINYINT(4)→TINYINT 로 알려진다(api 는 TINYINT 일 때 jdbc_type 으로 가른다).
    assertThat(flag1.get("type_name").asText()).isEqualTo("BIT");
    assertThat(small4.get("type_name").asText()).isEqualTo("TINYINT");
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

  @FunctionalInterface
  private interface ThrowingSupplier<T> {
    T get() throws Exception;
  }

  /** 병렬 호출용 — 검사 예외를 풀어 던진다. */
  private static <T> T unchecked(ThrowingSupplier<T> s) {
    try {
      return s.get();
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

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
