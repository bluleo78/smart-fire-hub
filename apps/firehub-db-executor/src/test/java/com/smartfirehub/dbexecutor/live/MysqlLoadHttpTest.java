package com.smartfirehub.dbexecutor.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dbexecutor.config.DbExecutorProperties;
import com.smartfirehub.dbexecutor.store.StoreDescriptor;
import com.smartfirehub.dbexecutor.store.StoreDescriptorClient;
import com.smartfirehub.dbexecutor.store.StoreUnavailableException;
import com.smartfirehub.dbexecutor.store.TenantPools;
import com.smartfirehub.dbexecutor.support.MysqlLiveAccount;
import com.smartfirehub.dbexecutor.support.MysqlTestContainer;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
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
 * MySQL 컨테이너 적재 끝-끝 시험(WD-1515 Task 5) — {@link TiberoLiveLoadTest} 를 본떠 실제 Tomcat 에 {@code
 * /execute/load} 를 보낸다. 스테이징 테이블은 api {@code MysqlDmlSql} 의 DDL 모양({@code _seq BIGINT NOT NULL
 * AUTO_INCREMENT PRIMARY KEY})으로 먼저 만든다. Docker 가 없으면 {@link MysqlLiveAccount#open()} 이 시험을 건너뛴다.
 *
 * <p>시험 JVM 의 기본 시간대는 Asia/Seoul 로 둔다 — 날짜·시각이 JVM 시간대에 밀리지 않는지 보려는 것이고, 끝나면 되돌린다.
 */
@SpringBootTest(
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = {"app.internal-token=mysql-load-int-token", "app.load-token=mysql-load-token"})
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class MysqlLoadHttpTest {

  private static final String INTERNAL_TOKEN = "mysql-load-int-token";
  private static final String LOAD_TOKEN = "mysql-load-token";

  /** api {@code MysqlDmlSql.stagingTableName()} 모양(소문자 16진 24자)의 임의 스테이징 이름. */
  private static final String STG = "stg_0123456789abcdef01234567";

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
              INTERNAL_TOKEN,
              LOAD_TOKEN,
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
    account.closeBeforeDrop(pools::closeAll);
    tenantId = account.tenantId();
    schema = account.schema();
    account.dba("CREATE TABLE `" + schema + "`.orders (id_key BIGINT PRIMARY KEY)");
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

  /** 매 시험마다 api 스테이징 DDL 모양의 테이블을 새로 만든다(AUTO_INCREMENT 도 1 부터 다시). */
  @BeforeEach
  void recreateStaging() throws Exception {
    account.dba(
        "DROP TABLE IF EXISTS `" + schema + "`.`" + STG + "`",
        "CREATE TABLE `"
            + schema
            + "`.`"
            + STG
            + "` (`id_key` BIGINT, `amount` DECIMAL(18,6), `name` VARCHAR(20), `flag` TINYINT(1),"
            + " `d` DATE, `ts` DATETIME(6), `_seq` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY)");
  }

  private static Map<String, String> types() {
    Map<String, String> types = new LinkedHashMap<>();
    types.put("id_key", "INTEGER");
    types.put("amount", "DECIMAL");
    types.put("name", "TEXT");
    types.put("flag", "BOOLEAN");
    types.put("d", "DATE");
    types.put("ts", "TIMESTAMP");
    return types;
  }

  private static Map<String, Object> row(int i, String name) {
    Map<String, Object> row = new LinkedHashMap<>();
    row.put("id_key", i);
    row.put("amount", "12.5");
    row.put("name", name);
    row.put("flag", i % 2 == 0);
    row.put("d", "2024-03-05");
    // +09:00 은 UTC 로 환산돼 01:02:03 으로 저장된다(JVM 이 Asia/Seoul 이어도 밀리지 않는다).
    row.put("ts", "2024-03-05T10:02:03+09:00");
    return row;
  }

  private Reply load(String table, List<Map<String, Object>> rows) throws Exception {
    return load(table, rows, types(), INTERNAL_TOKEN);
  }

  private Reply load(
      String table, List<Map<String, Object>> rows, Map<String, String> types, String token)
      throws Exception {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("tenantId", tenantId);
    body.put("table", table);
    body.put("rows", rows);
    body.put("column_type_map", types);
    HttpRequest req =
        HttpRequest.newBuilder(URI.create("http://localhost:" + serverPort + "/execute/load"))
            .header("Content-Type", "application/json")
            .header("Authorization", "Internal " + token)
            .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
            .build();
    HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
    return new Reply(res.statusCode(), json.readTree(res.body()));
  }

  private record Reply(int status, JsonNode json) {}

  /** DBA 연결(앱 풀과 별개 — 커밋된 값만 보인다)로 쿼리를 돌려 각 행의 문자열 칸을 모은다. */
  private List<List<String>> query(String sql) throws Exception {
    List<List<String>> out = new ArrayList<>();
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery(sql)) {
      int n = rs.getMetaData().getColumnCount();
      while (rs.next()) {
        List<String> row = new ArrayList<>();
        for (int i = 1; i <= n; i++) {
          row.add(rs.getString(i));
        }
        out.add(row);
      }
    }
    return out;
  }

  private long count(String table) throws Exception {
    return Long.parseLong(
        query("SELECT COUNT(*) FROM `" + schema + "`.`" + table + "`").get(0).get(0));
  }

  @Test
  void load_1200행_3배치() throws Exception {
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 1200; i++) {
      rows.add(row(i, "n" + i));
    }

    Reply r = load(STG, rows);

    assertThat(r.status).isEqualTo(200);
    assertThat(r.json.get("success").asBoolean()).as(r.json.toString()).isTrue();
    assertThat(r.json.get("rows_loaded").asInt()).isEqualTo(1200);
    assertThat(count(STG)).isEqualTo(1200);
    List<String> got =
        query(
                "SELECT amount, name, flag, DATE_FORMAT(d, '%Y-%m-%d'),"
                    + " DATE_FORMAT(ts, '%Y-%m-%d %H:%i:%s'), _seq FROM `"
                    + schema
                    + "`.`"
                    + STG
                    + "` WHERE id_key = 2")
            .get(0);
    assertThat(got.get(0)).isEqualTo("12.500000");
    assertThat(got.get(1)).isEqualTo("n2");
    assertThat(got.get(2)).isEqualTo("1");
    assertThat(got.get(3)).isEqualTo("2024-03-05");
    assertThat(got.get(4)).isEqualTo("2024-03-05 01:02:03");
    // _seq 는 AUTO_INCREMENT — 배치가 입력 순서대로 들어가므로 id_key=2 는 세 번째 행이다.
    assertThat(got.get(5)).isEqualTo("3");
  }

  /**
   * OWNER 풀은 {@code rewriteBatchedStatements=true} 라 드라이버가 배치를 다중 행 INSERT 로 다시 쓴다(WD-1516) — 그래도 센
   * 행 수는 보낸 수 그대로이고 {@code _seq} 오름차순이 보낸 순서와 같다. 한 배치라도 실패하면 0행이다.
   */
  @Test
  void owner_rewriteBatched_1200rows_3batches_countAndSeqOrder() throws Exception {
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 1200; i++) {
      rows.add(row(i, "n" + i));
    }

    Reply r = load(STG, rows);

    assertThat(r.json.get("success").asBoolean()).as(r.json.toString()).isTrue();
    assertThat(r.json.get("rows_loaded").asInt()).isEqualTo(1200);
    List<List<String>> got =
        query("SELECT id_key, _seq FROM `" + schema + "`.`" + STG + "` ORDER BY _seq");
    assertThat(got).hasSize(1200);
    for (int i = 0; i < 1200; i++) {
      assertThat(got.get(i).get(0)).as("보낸 순서 " + i).isEqualTo(String.valueOf(i));
      assertThat(got.get(i).get(1)).isEqualTo(String.valueOf(i + 1));
    }

    // 실패 쪽 — 마지막 배치(1000번째 이후)의 한 행이 열 길이를 넘으면 앞 두 배치까지 모두 되돌아간다.
    recreateStaging();
    List<Map<String, Object>> bad = new ArrayList<>();
    for (int i = 0; i < 1200; i++) {
      bad.add(row(i, i == 1100 ? "x".repeat(50) : "n" + i));
    }
    Reply f = load(STG, bad);
    assertThat(f.json.get("success").asBoolean()).isFalse();
    assertThat(f.json.get("rows_loaded").asInt()).isZero();
    assertThat(count(STG)).isZero();
  }

  /** 같은 스테이징에 두 번 적재해도 AUTO_INCREMENT 가 이어져 입력 순서가 유지된다. */
  @Test
  void load_두번_적재_seq이어짐() throws Exception {
    assertThat(load(STG, List.of(row(0, "a"), row(1, "b"))).json.get("success").asBoolean())
        .isTrue();
    assertThat(load(STG, List.of(row(2, "c"))).json.get("success").asBoolean()).isTrue();

    List<List<String>> got =
        query("SELECT id_key, _seq FROM `" + schema + "`.`" + STG + "` ORDER BY _seq");
    assertThat(got).hasSize(3);
    for (int i = 0; i < 3; i++) {
      assertThat(got.get(i).get(0)).isEqualTo(String.valueOf(i));
      assertThat(got.get(i).get(1)).isEqualTo(String.valueOf(i + 1));
    }
  }

  @Test
  void load_NULL_날짜_불리언() throws Exception {
    Map<String, Object> nulls = new LinkedHashMap<>();
    nulls.put("id_key", 1);
    nulls.put("name", null);
    nulls.put("flag", null);
    nulls.put("d", null);
    nulls.put("ts", null);
    Map<String, Object> bools = new LinkedHashMap<>();
    bools.put("id_key", 2);
    bools.put("flag", true);
    bools.put("d", "2024-12-31");
    bools.put("ts", "2024-12-31T23:59:59");
    Map<String, Object> bools2 = new LinkedHashMap<>();
    bools2.put("id_key", 3);
    bools2.put("flag", false);
    bools2.put("d", "2024-01-01");
    bools2.put("ts", "2024-01-01T00:00:00");

    Reply r = load(STG, List.of(nulls, bools, bools2));

    assertThat(r.json.get("success").asBoolean()).as(r.json.toString()).isTrue();
    List<List<String>> got =
        query("SELECT name, flag, d, ts FROM `" + schema + "`.`" + STG + "` ORDER BY id_key");
    assertThat(got.get(0)).containsExactly(null, null, null, null);
    // 날짜·시각은 JVM(Asia/Seoul) 시간대로 밀리지 않고 쓴 그대로 저장된다.
    assertThat(got.get(1).get(1)).isEqualTo("1");
    assertThat(got.get(1).get(2)).isEqualTo("2024-12-31");
    assertThat(got.get(1).get(3)).startsWith("2024-12-31 23:59:59");
    assertThat(got.get(2).get(1)).isEqualTo("0");
    assertThat(got.get(2).get(2)).isEqualTo("2024-01-01");
    assertThat(got.get(2).get(3)).startsWith("2024-01-01 00:00:00");
  }

  @Test
  void load_두번째배치실패_전체롤백() throws Exception {
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 700; i++) {
      // 600번째 행(두 번째 배치)의 이름이 VARCHAR(20) 을 넘는다 — 엄격 모드라 오류다.
      rows.add(row(i, i == 600 ? "x".repeat(50) : "n" + i));
    }

    Reply r = load(STG, rows);

    assertThat(r.status).isEqualTo(200);
    assertThat(r.json.get("success").asBoolean()).isFalse();
    assertThat(r.json.get("rows_loaded").asInt()).isZero();
    assertThat(r.json.get("db_error").get("message").asText()).isNotBlank();
    assertThat(r.json.toString()).doesNotContain("Tibero");
    // 한 트랜잭션이라 첫 배치(500행)도 남지 않는다.
    assertThat(count(STG)).isZero();
  }

  /** Tibero 거부와 같은 모양(HTTP 200, success=false, 같은 문구, db_error 없음)이다. */
  @Test
  void load_스테이징아닌테이블_거부() throws Exception {
    // 대문자 STG_…·길이가 다른 stg_…·따옴표가 섞인 이름은 모두 거부된다.
    List<String> bad =
        List.of(
            "orders",
            STG.toUpperCase(),
            "stg_0123456789abcdef0123456",
            "`" + STG + "`",
            schema + "." + STG);
    for (String table : bad) {
      Reply r = load(table, List.of(row(1, "a")));

      assertThat(r.status).as(table).isEqualTo(200);
      assertThat(r.json.get("success").asBoolean()).as(table).isFalse();
      assertThat(r.json.get("error").asText()).as(table).isEqualTo("적재할 수 없는 테이블입니다.");
      assertThat(r.json.get("db_error").isNull()).as(table).isTrue();
    }
    assertThat(count("orders")).isZero();
  }

  @Test
  void load_컬럼이름_백틱주입_거부() throws Exception {
    Map<String, Object> row = new LinkedHashMap<>();
    row.put("id_key`) VALUES (1); DROP TABLE orders; --", 1);

    Reply r = load(STG, List.of(row));

    assertThat(r.json.get("success").asBoolean()).isFalse();
    assertThat(r.json.get("error").asText()).isEqualTo("컬럼 이름이 올바르지 않습니다.");
    assertThat(count(STG)).isZero();
  }

  /** 31자(Tibero 한계 30자 초과)·64자 컬럼은 MySQL 에서는 허용 범위다. 65자는 거부된다. */
  @Test
  void load_컬럼이름_64자까지() throws Exception {
    String col64 = "c" + "a".repeat(63);
    account.dba("ALTER TABLE `" + schema + "`.`" + STG + "` ADD COLUMN `" + col64 + "` INT");
    Map<String, Object> ok = new LinkedHashMap<>();
    ok.put(col64, 5);
    assertThat(load(STG, List.of(ok)).json.get("success").asBoolean()).isTrue();

    Map<String, Object> tooLong = new LinkedHashMap<>();
    tooLong.put(col64 + "a", 5);
    Reply r = load(STG, List.of(tooLong));
    assertThat(r.json.get("success").asBoolean()).isFalse();
    assertThat(r.json.get("error").asText()).isEqualTo("컬럼 이름이 올바르지 않습니다.");
  }

  /** 적재 토큰으로도 /execute/load 는 열린다. */
  @Test
  void load_적재토큰_수용() throws Exception {
    Reply r = load(STG, List.of(row(1, "a")), types(), LOAD_TOKEN);

    assertThat(r.status).isEqualTo(200);
    assertThat(r.json.get("success").asBoolean()).as(r.json.toString()).isTrue();
  }

  /**
   * Python 실행기 원격 적재가 실제로 보내는 본문 — 공유 사례 {@code python-remote-load-wire.json} 의 {@code wire} 와
   * {@code wireColumnTypes} 를 그대로 적재한다(Tibero 시험과 같은 방식).
   */
  @Test
  @SuppressWarnings("unchecked")
  void load_python원격적재_와이어() throws Exception {
    Map<String, Object> fixture =
        new ObjectMapper()
            .readValue(
                Path.of("../firehub-api/src/test/resources/fixtures/python-remote-load-wire.json")
                    .toFile(),
                Map.class);
    List<Map<String, Object>> rows = (List<Map<String, Object>>) fixture.get("wire");
    Map<String, String> wireTypes = (Map<String, String>) fixture.get("wireColumnTypes");

    Reply r = load(STG, rows, wireTypes, LOAD_TOKEN);

    assertThat(r.json.get("success").asBoolean()).as(r.json.toString()).isTrue();
    assertThat(r.json.get("rows_loaded").asInt()).isEqualTo(3);
    List<List<String>> got =
        query(
            "SELECT id_key, amount, name, flag, DATE_FORMAT(d, '%Y-%m-%d'),"
                + " DATE_FORMAT(ts, '%Y-%m-%d %H:%i:%s') FROM `"
                + schema
                + "`.`"
                + STG
                + "` ORDER BY _seq");
    assertThat(got.get(0))
        .containsExactly("7", "12.500000", "alpha", "1", "2024-03-05", "2024-03-05 01:02:03");
    // 둘째 행: 빈 값은 None → NULL. MySQL 은 빈 문자열 TEXT 를 NULL 로 바꾸지 않고 그대로 둔다.
    assertThat(got.get(1)).containsExactly("2", null, "", "0", null, null);
    // 셋째 행: null·NaN 은 전부 NULL.
    assertThat(got.get(2)).containsExactly(null, null, null, null, null, null);
  }
}
