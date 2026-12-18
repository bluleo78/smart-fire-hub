package com.smartfirehub.dbexecutor.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dbexecutor.config.DbExecutorProperties;
import com.smartfirehub.dbexecutor.store.StoreDescriptor;
import com.smartfirehub.dbexecutor.store.StoreDescriptorClient;
import com.smartfirehub.dbexecutor.store.StoreUnavailableException;
import com.smartfirehub.dbexecutor.support.MysqlLiveAccount;
import com.smartfirehub.dbexecutor.support.MysqlTestContainer;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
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
 * MySQL 컨테이너 HTTP 끝-끝 시험(WD-1515 Task 6) — {@code /execute/query} 의 분석 조회(RO 계정)와 슬롯 NDJSON 스트림,
 * 스크립트 토큰 세대 확인, 드라이버 상태를 실제 Tomcat 에 {@code java.net.http.HttpClient} 로 확인한다. {@link
 * MysqlHttpTest} 를 본떴다.
 *
 * <p>Docker 가 없으면 {@link MysqlLiveAccount#open()} 이 시험을 건너뛴다. 시험 JVM 의 기본 시간대는 Asia/Seoul 로 둔다 —
 * 날짜가 JVM 시간대에 밀리지 않는지 보려는 것이고, 끝나면 되돌린다.
 */
@SpringBootTest(
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = {
      "app.internal-token=mysql-query-token",
      "app.load-token=mysql-query-load-token",
      "app.script-token-key=mysql-query-script-key-0123456789abcdef"
    })
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class MysqlQueryHttpTest {

  private static final String TOKEN = "mysql-query-token";
  private static final String SCRIPT_KEY = "mysql-query-script-key-0123456789abcdef";

  /** 스트림 시험 테이블의 행 수 — 가져오기 크기(1000)를 넘겨 커서가 여러 번 돈다. */
  private static final int BIG_ROWS = 1050;

  /** 권한 준 슬롯(1), 권한이 전혀 없는 슬롯(2), 비밀번호가 틀린 슬롯(3). */
  private static final int SLOT_GRANTED = 1;

  private static final int SLOT_NO_GRANT = 2;
  private static final int SLOT_BAD_PASSWORD = 3;

  /** 한 열({@code id})에만 SELECT 권한이 있는 슬롯(1143 시험). */
  private static final int SLOT_COLUMN_GRANT = 4;

  /** 표 권한은 있으나 저장 함수 EXECUTE 권한이 없는 슬롯(1370 시험). */
  private static final int SLOT_NO_EXECUTE = 5;

  /** 가짜 기술자 클라이언트가 서빙하는 스크립트 토큰 세대. */
  private static final long SERVED_EPOCH = 3L;

  /** 테스트 더블이 돌려줄 기술자(BeforeAll 에서 계정을 만든 뒤 채운다). */
  private static volatile StoreDescriptor liveDescriptor;

  /** 가짜 클라이언트의 {@code invalidate} 호출 횟수 — 실행기가 기술자 캐시를 버린 횟수다. */
  private static final AtomicInteger INVALIDATIONS = new AtomicInteger();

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
              SCRIPT_KEY,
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

        @Override
        public long getScriptTokenEpoch(long tenantId, Duration budget) {
          return SERVED_EPOCH;
        }

        @Override
        public void invalidate(long tenantId) {
          INVALIDATIONS.incrementAndGet();
        }
      };
    }
  }

  @LocalServerPort private int serverPort;

  @Autowired private ObjectMapper json;

  @Autowired
  @Qualifier("readOnlyPools")
  private com.smartfirehub.dbexecutor.store.TenantPools roPools;

  @Autowired
  @Qualifier("slotPools")
  private com.smartfirehub.dbexecutor.store.TenantPools slotPools;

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
    // 앱의 풀이 계정으로 세션을 잡고 있으면 정리가 거절될 수 있어 먼저 닫는다.
    account.closeBeforeDrop(roPools::closeAll);
    account.closeBeforeDrop(slotPools::closeAll);
    tenantId = account.tenantId();
    schema = account.schema();

    account.dba(
        // 재귀 CTE 의 기본 깊이 상한(1000)을 넘는 행을 만들므로 이 DBA 세션에서만 올린다.
        "SET SESSION cte_max_recursion_depth = 5000",
        "CREATE TABLE `" + schema + "`.items (id BIGINT PRIMARY KEY, name VARCHAR(50), d DATE)",
        "INSERT INTO `"
            + schema
            + "`.items SELECT seq, CONCAT('n', seq), '2026-03-01' FROM (WITH RECURSIVE s(seq) AS"
            + " (SELECT 1 UNION ALL SELECT seq + 1 FROM s WHERE seq < 10) SELECT seq FROM s) t",
        "CREATE TABLE `" + schema + "`.big (id BIGINT PRIMARY KEY, name VARCHAR(50))",
        "INSERT INTO `"
            + schema
            + "`.big SELECT seq, CONCAT('n', seq) FROM (WITH RECURSIVE s(seq) AS (SELECT 1 UNION"
            + " ALL SELECT seq + 1 FROM s WHERE seq < "
            + BIG_ROWS
            + ") SELECT seq FROM s) t",
        // 슬롯이 읽지 못할 테이블 — 이 테이블에는 어떤 슬롯에도 권한을 주지 않는다.
        "CREATE TABLE `" + schema + "`.secret (v INT)",
        "INSERT INTO `" + schema + "`.secret VALUES (1)");

    // 슬롯 1 은 big 만 읽을 수 있고, 슬롯 2 는 계정만 있고 권한이 전혀 없으며, 슬롯 3 은 비밀번호를 틀리게 서빙한다.
    account.createSlot(SLOT_GRANTED);
    account.grantSlot(SLOT_GRANTED, "big");
    account.createSlot(SLOT_NO_GRANT);
    account.createSlot(SLOT_BAD_PASSWORD);
    account.grantSlot(SLOT_BAD_PASSWORD, "big");
    // 열 단위 권한 — id 만 읽을 수 있고 hidden_col 은 읽을 수 없다(조회 시 1143).
    account.dba(
        "CREATE TABLE `" + schema + "`.colgrant (id BIGINT PRIMARY KEY, hidden_col INT)",
        "INSERT INTO `" + schema + "`.colgrant VALUES (1, 7)");
    account.createSlot(SLOT_COLUMN_GRANT);
    account.dba(
        "GRANT SELECT (id) ON `"
            + schema
            + "`.colgrant TO '"
            + schema
            + "_S"
            + SLOT_COLUMN_GRANT
            + "'@'%'");
    // 저장 함수 — 슬롯에 EXECUTE 를 주지 않으면 호출 시 1370 이다.
    account.dba("CREATE FUNCTION `" + schema + "`.fn_hidden() RETURNS INT DETERMINISTIC RETURN 1");
    account.createSlot(SLOT_NO_EXECUTE);
    account.grantSlot(SLOT_NO_EXECUTE, "big");

    StoreDescriptor full = account.descriptorWithSlots();
    List<StoreDescriptor.SlotAccount> slots = new ArrayList<>();
    for (StoreDescriptor.SlotAccount s : full.slots()) {
      slots.add(
          s.slot() == SLOT_BAD_PASSWORD
              ? new StoreDescriptor.SlotAccount(s.slot(), s.username(), "wrong-password")
              : s);
    }
    liveDescriptor =
        new StoreDescriptor(
            full.tenantId(),
            full.backend(),
            full.host(),
            full.port(),
            full.database(),
            full.schema(),
            full.owner(),
            full.ro(),
            slots,
            full.scriptTokenEpoch());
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

  // ------------------------------------------------------------------ 분석 조회(RO)

  /** max_rows 2 면 2행·잘림, 10 이면 10행·잘리지 않음(정확히 상한과 같은 결과는 잘린 것이 아니다). */
  @Test
  void query_RO조회_잘림() throws Exception {
    JsonNode cut = query("SELECT id, name FROM items ORDER BY id", 2).json;
    assertThat(cut.get("success").asBoolean()).as(cut.toString()).isTrue();
    assertThat(cut.get("row_count").asInt()).isEqualTo(2);
    assertThat(cut.get("truncated").asBoolean()).isTrue();
    assertThat(cut.get("rows")).hasSize(2);
    assertThat(texts(cut.get("columns"))).containsExactly("id", "name");

    JsonNode all = query("SELECT id, name FROM items ORDER BY id", 10).json;
    assertThat(all.get("success").asBoolean()).as(all.toString()).isTrue();
    assertThat(all.get("row_count").asInt()).isEqualTo(10);
    assertThat(all.get("truncated").asBoolean()).isFalse();
    assertThat(all.get("rows").get(9).get("id").asLong()).isEqualTo(10L);
  }

  /** (a) MySQL 읽기 규칙: 대문자 별칭은 그대로, DATE 는 JVM 시간대(Asia/Seoul)에 밀리지 않고 날짜 문자열로 온다. */
  @Test
  void query_MySQL값읽기_별칭그대로_날짜안밀림() throws Exception {
    assertThat(TimeZone.getDefault().getID()).isEqualTo("Asia/Seoul");
    JsonNode r = query("SELECT id AS ID, d AS Day FROM items WHERE id = 1", 5).json;
    assertThat(r.get("success").asBoolean()).as(r.toString()).isTrue();
    assertThat(texts(r.get("columns"))).containsExactly("ID", "Day");
    assertThat(r.get("rows").get(0).get("Day").asText()).isEqualTo("2026-03-01");
  }

  /** RO 계정은 쓸 수 없다 — DB 가 거부하고(1142), 실행기도 조회 전용 문구로 먼저 거부한다. */
  @Test
  void query_RO쓰기불가() throws Exception {
    // 1) RO 계정 커넥션으로 직접 INSERT → DB 가 권한 부족으로 거부한다.
    StoreDescriptor d = liveDescriptor;
    try (Connection ro =
            DriverManager.getConnection(
                "jdbc:mysql://"
                    + MysqlTestContainer.host()
                    + ":"
                    + MysqlTestContainer.port()
                    + "/"
                    + schema
                    + "?sslMode=PREFERRED",
                d.ro().username(),
                d.ro().password());
        Statement st = ro.createStatement()) {
      SQLException e =
          org.junit.jupiter.api.Assertions.assertThrows(
              SQLException.class,
              () -> st.executeUpdate("INSERT INTO items (id, name) VALUES (99, 'x')"));
      assertThat(e.getErrorCode()).isEqualTo(1142);
    }
    assertThat(scalar("SELECT COUNT(*) FROM `" + schema + "`.items WHERE id = 99")).isEqualTo("0");

    // 2) /execute/query 에 INSERT → 조회 전용 문구로 거부(커넥션을 빌리기 전에), 문구에 Tibero 가 없다.
    JsonNode r = query("INSERT INTO items (id, name) VALUES (99, 'x')", 10).json;
    assertThat(r.get("success").asBoolean()).isFalse();
    assertThat(r.get("error").asText()).isNotBlank().doesNotContain("Tibero");
    assertThat(scalar("SELECT COUNT(*) FROM `" + schema + "`.items WHERE id = 99")).isEqualTo("0");
  }

  /** FOR UPDATE·FOR SHARE·LOCK IN SHARE MODE 는 거부한다(행 잠금을 쥐지 못하게). */
  @Test
  void query_FOR_UPDATE_거부() throws Exception {
    for (String sql :
        List.of(
            "SELECT * FROM items FOR UPDATE",
            "SELECT * FROM items FOR SHARE",
            "SELECT * FROM items LOCK IN SHARE MODE")) {
      JsonNode r = query(sql, 10).json;
      assertThat(r.get("success").asBoolean()).as(sql).isFalse();
      assertThat(r.get("error").asText()).as(sql).isNotBlank().doesNotContain("Tibero");
    }
  }

  /**
   * 읽기 계정이 표 단위 권한만 가져도 {@code performance_schema} 의 변수·상태 표는 읽힌다 — 관문의 {@code @@} 금지를 우회하므로 실행기가
   * 한정자를 직접 거부한다. 거부는 다른 관문 거부처럼 HTTP 200 + success=false 다.
   */
  @Test
  void ro_시스템스키마_한정자_거부() throws Exception {
    for (String sql :
        List.of(
            "SELECT * FROM performance_schema.global_variables",
            "SELECT * FROM `performance_schema`.global_status",
            "SELECT * FROM information_schema.tables",
            "SELECT * FROM mysql.user")) {
      Reply r = query(sql, 10);
      assertThat(r.status).as(sql).isEqualTo(200);
      assertThat(r.json.get("success").asBoolean()).as(sql).isFalse();
      assertThat(r.json.get("error").asText()).as(sql).isNotBlank().doesNotContain("Tibero");
    }
    // 대조: 자기 스키마 한정자와 한정 없는 이름은 그대로 읽힌다.
    Reply own = query("SELECT COUNT(*) AS c FROM `" + schema + "`.items", 10);
    assertThat(own.json.get("success").asBoolean()).as(own.body).isTrue();
  }

  /** 슬롯 스트림도 같은 거부 — 첫 줄이자 마지막 줄이 {@code success=false}(데이터 줄 없음)다. */
  @Test
  void slot_시스템스키마_한정자_거부() throws Exception {
    List<JsonNode> lines =
        stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT * FROM performance_schema.global_variables");

    assertThat(lines).hasSize(1);
    assertThat(lines.get(0).get("success").asBoolean()).isFalse();
    assertThat(lines.get(0).get("error").asText()).isNotBlank().doesNotContain("Tibero");
    assertThat(lines.get(0).has("row")).isFalse();
  }

  // ------------------------------------------------------------------ 슬롯 스트림

  /** 권한 준 테이블은 스키마 없는 이름으로 1050행 전부 NDJSON 으로 흐른다(columns → row × N → 성공 줄). */
  @Test
  void slot_스트림_권한준테이블_통과() throws Exception {
    List<JsonNode> lines =
        stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT id, name FROM big ORDER BY id");

    assertThat(lines).hasSize(1 + BIG_ROWS + 1);
    assertThat(lines.get(0).toString()).isEqualTo("{\"columns\":[\"id\",\"name\"]}");
    assertThat(lines.get(1).get("row").get("id").asLong()).isEqualTo(1L);
    assertThat(lines.get(BIG_ROWS).get("row").get("id").asLong()).isEqualTo(BIG_ROWS);
    assertThat(lines.get(BIG_ROWS).get("row").get("name").asText()).isEqualTo("n" + BIG_ROWS);
    JsonNode last = lines.get(lines.size() - 1);
    assertThat(last.get("success").asBoolean()).as(last.toString()).isTrue();
    assertThat(last.get("row_count").asInt()).isEqualTo(BIG_ROWS);

    // (a) 슬롯 스트림도 MySQL 읽기 — 별칭을 쓴 그대로.
    List<JsonNode> aliased =
        stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT id AS ID FROM big WHERE id = 1");
    assertThat(aliased.get(0).toString()).isEqualTo("{\"columns\":[\"ID\"]}");
    assertThat(aliased.get(1).get("row").get("ID").asLong()).isEqualTo(1L);
  }

  /**
   * 권한 없는 테이블과 없는 테이블은 <b>같은 문구·같은 db_error</b> 로 거부된다 — 권한이 있는지·표가 있는지가 드러나지 않는다. 문구에 「Tibero」가 없고
   * 드라이버 원문 (「doesn't exist」·「denied」)도 없다.
   */
  @Test
  void slot_권한없는테이블_거부문구() throws Exception {
    List<JsonNode> denied = stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT v FROM secret");
    List<JsonNode> missing = stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT v FROM no_such_table_x");

    assertThat(denied).hasSize(1);
    assertThat(missing).hasSize(1);
    JsonNode d = denied.get(0);
    JsonNode m = missing.get(0);
    assertThat(d.get("success").asBoolean()).isFalse();
    assertThat(m.get("success").asBoolean()).isFalse();
    assertThat(d.get("error").asText()).isEqualTo(m.get("error").asText());
    assertThat(d.get("db_error")).isEqualTo(m.get("db_error"));
    assertThat(d.get("error").asText())
        .contains("테이블이 없거나 읽을 수 없습니다")
        .doesNotContain("Tibero")
        .doesNotContain("denied")
        .doesNotContain("doesn't exist")
        .doesNotContain("secret")
        .doesNotContain("no_such_table_x");
    assertThat(d.get("db_error").get("message").asText())
        .doesNotContain("denied")
        .doesNotContain("doesn't exist");
  }

  /**
   * 열 권한이 없어 나는 1143 도 1142(표 권한 없음)·1146(표 없음)과 <b>같은 문구·같은 db_error</b> 다 — 열 이름·표 존재가 드러나지 않고
   * 드라이버 원문 (「SELECT command denied … column」)도 없다.
   */
  @Test
  void slot_1143_and_1142_sameNeutralMessage_noRawText() throws Exception {
    List<JsonNode> column =
        stream(TOKEN_INTERNAL, SLOT_COLUMN_GRANT, "SELECT hidden_col FROM colgrant");
    List<JsonNode> table = stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT v FROM secret");
    List<JsonNode> missing = stream(TOKEN_INTERNAL, SLOT_GRANTED, "SELECT v FROM no_such_table_x");
    // 대조: 권한 있는 열은 읽힌다(권한 부여가 제대로 됐다는 증거).
    List<JsonNode> readable = stream(TOKEN_INTERNAL, SLOT_COLUMN_GRANT, "SELECT id FROM colgrant");
    assertThat(readable.get(readable.size() - 1).get("success").asBoolean())
        .as(readable.toString())
        .isTrue();

    assertThat(column).hasSize(1);
    JsonNode c = column.get(0);
    assertThat(c.get("success").asBoolean()).as(c.toString()).isFalse();
    assertThat(c.get("error").asText()).isEqualTo(table.get(0).get("error").asText());
    assertThat(c.get("error").asText()).isEqualTo(missing.get(0).get("error").asText());
    assertThat(c.get("db_error")).isEqualTo(table.get(0).get("db_error"));
    assertThat(c.get("db_error")).isEqualTo(missing.get(0).get("db_error"));
    assertThat(c.toString())
        .contains("테이블이 없거나 읽을 수 없습니다")
        .doesNotContain("hidden_col")
        .doesNotContain("colgrant")
        .doesNotContain("denied")
        .doesNotContain("column");
  }

  /** 저장 함수 EXECUTE 권한이 없는 1370 은 함수 이름·계정 이름·원문 없이 중립 문구로 바뀐다. */
  @Test
  void slot_1370_functionMessage_noRoutineOrAccountName() throws Exception {
    List<JsonNode> lines = stream(TOKEN_INTERNAL, SLOT_NO_EXECUTE, "SELECT fn_hidden() AS v");

    assertThat(lines).hasSize(1);
    JsonNode last = lines.get(0);
    assertThat(last.get("success").asBoolean()).as(last.toString()).isFalse();
    assertThat(last.get("error").asText()).isEqualTo("SQL 에서 쓴 함수를 실행할 수 없습니다");
    assertThat(last.get("db_error").get("code").asInt()).isEqualTo(1370);
    assertThat(last.toString())
        .doesNotContain("fn_hidden")
        .doesNotContain("_S" + SLOT_NO_EXECUTE)
        .doesNotContain(schema)
        .doesNotContain("denied")
        .doesNotContain("routine");
  }

  /**
   * 권한이 전혀 없는 슬롯은 연결 단계에서 1044 로 실패한다 — 접근 거부 문구로 답하고 기술자 캐시를 버리지 않는다. 대조로 비밀번호가 틀린 슬롯(1045 — 진짜
   * 로그인 실패)은 캐시를 버린다.
   */
  @Test
  void slot_권한전혀없음_1044_기술자캐시유지() throws Exception {
    int before = INVALIDATIONS.get();
    List<JsonNode> lines = stream(TOKEN_INTERNAL, SLOT_NO_GRANT, "SELECT id FROM big");

    assertThat(lines).hasSize(1);
    JsonNode last = lines.get(0);
    assertThat(last.get("success").asBoolean()).isFalse();
    assertThat(last.get("error").asText()).startsWith("접근이 거부되었습니다").doesNotContain("Tibero");
    assertThat(last.get("db_error").get("code").asInt()).isEqualTo(1044);
    // 기술자 캐시를 버리지 않았다(버렸다면 다음 요청마다 api 를 다시 호출한다).
    assertThat(INVALIDATIONS.get()).as("1044 는 로그인 실패가 아니다").isEqualTo(before);

    // 대조: 비밀번호가 틀리면 로그인 실패 — 고정 문구로 답하고 기술자를 버린다(이 시험이 위 단언을 의미 있게 만든다).
    List<JsonNode> login = stream(TOKEN_INTERNAL, SLOT_BAD_PASSWORD, "SELECT id FROM big");
    assertThat(login.get(0).get("error").asText()).isEqualTo("테넌트 저장소에 연결하지 못했습니다.");
    assertThat(INVALIDATIONS.get()).isEqualTo(before + 1);
  }

  /** 스크립트 토큰: 세대가 서빙 세대보다 낮으면 401, 같으면 스트림이 흐른다(Tibero 시험과 같은 방식). */
  @Test
  void slot_스크립트토큰_세대불일치_거부() throws Exception {
    long exp = System.currentTimeMillis() / 1000 + 600;
    String stale = scriptToken(tenantId, SLOT_GRANTED, SERVED_EPOCH - 1, exp);
    Reply rejected = postQuery(streamBody(SLOT_GRANTED, "SELECT id FROM big"), "Script " + stale);
    assertThat(rejected.status).isEqualTo(401);

    String current = scriptToken(tenantId, SLOT_GRANTED, SERVED_EPOCH, exp);
    Reply ok =
        postQuery(
            streamBody(SLOT_GRANTED, "SELECT id FROM big WHERE id <= 2"), "Script " + current);
    assertThat(ok.status).isEqualTo(200);
    List<String> raw = ok.body.lines().toList();
    assertThat(raw).hasSize(1 + 2 + 1);
    assertThat(json.readTree(raw.get(raw.size() - 1)).get("success").asBoolean()).isTrue();

    // 토큰의 슬롯과 본문의 슬롯이 다르면 거부.
    Reply otherSlot =
        postQuery(streamBody(SLOT_NO_GRANT, "SELECT id FROM big"), "Script " + current);
    assertThat(otherSlot.status).isEqualTo(401);
  }

  // ------------------------------------------------------------------ 상태

  /** MySQL 드라이버 지표가 UP 으로 보인다(Tibero 지표는 그대로 따로 있다). */
  @Test
  void health_mysql드라이버_UP() throws Exception {
    HttpResponse<String> res =
        http.send(
            HttpRequest.newBuilder(
                    URI.create("http://localhost:" + serverPort + "/actuator/health"))
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofString());
    JsonNode body = json.readTree(res.body());
    assertThat(body.at("/components/mysqlDriver/status").asText()).as(res.body()).isEqualTo("UP");
    assertThat(body.at("/components/tiberoDriver").isMissingNode()).as(res.body()).isFalse();
  }

  // ------------------------------------------------------------------ 도우미

  /** 내부 토큰으로 슬롯 스트림을 부른다는 표시(스크립트 토큰은 따로 만든다). */
  private static final String TOKEN_INTERNAL = "Internal " + TOKEN;

  private static String scriptToken(long tenant, int slot, long epoch, long exp) throws Exception {
    String msg = "v1." + tenant + "." + slot + "." + epoch + "." + exp;
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(SCRIPT_KEY.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    return msg
        + "."
        + Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(mac.doFinal(msg.getBytes(StandardCharsets.UTF_8)));
  }

  private record Reply(int status, String body, JsonNode json) {}

  private String streamBody(int slot, String sql) throws Exception {
    return json.writeValueAsString(
        Map.of(
            "tenantId",
            tenantId,
            "query",
            sql,
            "readSlot",
            slot,
            "stream",
            true,
            "read_only",
            true));
  }

  /** 분석 조회(JSON 응답). */
  private Reply query(String sql, int maxRows) throws Exception {
    return postQuery(
        json.writeValueAsString(
            Map.of("tenantId", tenantId, "query", sql, "max_rows", maxRows, "read_only", true)),
        TOKEN_INTERNAL);
  }

  /** 슬롯 스트림 요청 하나를 보내고 NDJSON 줄을 파싱해 돌려준다. */
  private List<JsonNode> stream(String authorization, int slot, String sql) throws Exception {
    Reply reply = postQuery(streamBody(slot, sql), authorization);
    assertThat(reply.status).isEqualTo(200);
    List<JsonNode> lines = new ArrayList<>();
    for (String l : reply.body.split("\n")) {
      lines.add(json.readTree(l));
    }
    return lines;
  }

  private Reply postQuery(String body, String authorization) throws Exception {
    HttpRequest.Builder b =
        HttpRequest.newBuilder(URI.create("http://localhost:" + serverPort + "/execute/query"))
            .header("Content-Type", "application/json")
            .header("Authorization", authorization)
            .POST(HttpRequest.BodyPublishers.ofString(body));
    HttpResponse<String> res = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
    JsonNode node = null;
    try {
      node = res.body() == null || res.body().isBlank() ? null : json.readTree(res.body());
    } catch (Exception e) {
      // NDJSON 본문은 한 덩어리 JSON 이 아니다 — body 문자열로 읽는다.
    }
    return new Reply(res.statusCode(), res.body(), node);
  }

  private static List<String> texts(JsonNode array) {
    List<String> out = new ArrayList<>();
    array.forEach(n -> out.add(n.asText()));
    return out;
  }

  /** DBA 연결로 단일 값을 읽는다(앱 풀과 별개). */
  private String scalar(String sql) throws Exception {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement();
        java.sql.ResultSet rs = st.executeQuery(sql)) {
      rs.next();
      return rs.getString(1);
    }
  }
}
