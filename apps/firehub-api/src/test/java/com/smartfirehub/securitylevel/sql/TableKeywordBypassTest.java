package com.smartfirehub.securitylevel.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WD-1615 끝-끝 회귀: PG 의 {@code (TABLE t)} 로 데이터셋 등급 관문을 우회하는 길이 막혀 있다.
 *
 * <p>JSqlParser 는 {@code SELECT * FROM (TABLE hidden) x} 를 이름이 {@code table} 인 테이블 하나로 읽어
 * {@code hidden} 을 참조 목록에 넣지 못하지만, PG 는 {@code SELECT * FROM hidden} 으로 실행한다. 그래서 이름이
 * {@code table} 인 공개 데이터셋(사용자가 열람 가능)이 있으면 판정이 "공개 테이블 하나만 읽는다"로 통과해, 공개 자격
 * 사용자가 등급 밖 데이터셋 행을 받을 수 있었다. 이 테스트는 그 우회가 데이터셋 {@code /query} 와 분석 쿼리 실행 두
 * 경로에서 모두 행 없이 거부되고, 따옴표로 인용한 {@code "table"} 은 여전히 정상 테이블로 읽힘을 고정한다.
 *
 * <p>모든 거부 단언 옆에 "인용한 {@code "table"} 은 같은 사용자·같은 경로에서 행을 받는다"는 양성 대조를 둔다 — 경로
 * 자체가 고장 나면 양성 대조가 깨져 공허한 통과를 막는다.
 */
@AutoConfigureMockMvc
class TableKeywordBypassTest extends IntegrationTestBase {

  /** 등급 밖 테이블의 값 — 응답 어디에 나와도 누출이다. 숫자·시각·id 에 나올 수 없는 문자열로 둔다. */
  private static final String HIDDEN_VALUE = "SECRET_WD1615";

  /** 이름이 {@code table} 인 공개 테이블의 값(양성 대조). */
  private static final String TABLE_VALUE = "table_value_wd1615";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;

  /** 물리 테이블을 만들고 지우는 데이터 저장소 — 질의는 여기서 돈다. */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private final List<Long> datasets = new ArrayList<>();
  private String schema;
  private String hiddenTable;
  private long tableDatasetId;
  private String lowToken;
  private String highToken;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    long owner = fx.createUser("tk_owner");
    users.add(owner);
    schema = DataSchema.current();
    hiddenTable = "tk" + System.nanoTime() + "_hidden";
    // 이전 실행이 중간에 죽어 남긴 찌꺼기가 있어도 시작이 깨지지 않게 한다.
    dataDsl.execute("DROP TABLE IF EXISTS " + schema + ".\"table\"");
    dataDsl.execute("CREATE TABLE " + schema + ".\"table\" (v text)");
    dataDsl.execute("INSERT INTO " + schema + ".\"table\" VALUES ('" + TABLE_VALUE + "')");
    dataDsl.execute("CREATE TABLE " + schema + "." + hiddenTable + " (v text)");
    dataDsl.execute(
        "INSERT INTO " + schema + "." + hiddenTable + " VALUES ('" + HIDDEN_VALUE + "')");
    // 이름이 table 인 공개 데이터셋 — 공격이 성립하려면 판정이 "table" 을 열람 가능한 데이터셋으로 매핑해야 한다.
    tableDatasetId = fx.createDatasetRow("table", fx.levelId("공개"), owner);
    datasets.add(tableDatasetId);
    datasets.add(fx.createDatasetRow(hiddenTable, fx.levelId("민감"), owner));
    lowToken = tokenAt("공개");
    highToken = tokenAt("민감");
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasets.forEach(fx::deleteDatasetRow);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
    dataDsl.execute("DROP TABLE IF EXISTS " + schema + ".\"table\"");
    dataDsl.execute("DROP TABLE IF EXISTS " + schema + "." + hiddenTable);
  }

  /** 지정 등급 자격(역할 하나)만 가진 사용자의 Bearer 토큰. */
  private String tokenAt(String level) {
    long uid = fx.createUser("tk_u");
    users.add(uid);
    fx.removeUserRole(uid);
    long rid =
        fx.createRole(
            "tk_r_" + System.nanoTime(),
            fx.levelId(level),
            "dataset:read",
            "data:read",
            "data:import",
            "analytics:read",
            "analytics:write");
    roles.add(rid);
    fx.assignRole(uid, rid);
    return "Bearer " + jwt.generateAccessToken(uid, "tk" + uid, DEFAULT_TEST_TENANT_ID);
  }

  /** SQL 에 큰따옴표가 들어가므로 본문은 직렬화기로 만든다. */
  private MvcResult postSql(String url, String token, String sql) throws Exception {
    String body = om.writeValueAsString(Map.of("sql", sql, "maxRows", 10));
    MvcResult r =
        mockMvc
            .perform(
                post(url)
                    .header("Authorization", token)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body))
            .andReturn();
    r.getResponse().setCharacterEncoding("UTF-8");
    return r;
  }

  private JsonNode json(MvcResult r) throws Exception {
    return om.readTree(r.getResponse().getContentAsString());
  }

  private String datasetQueryUrl() {
    return "/api/v1/datasets/" + tableDatasetId + "/query";
  }

  /** (a) 우회 SQL 변형 — 스키마 한정·미한정, 대소문자 섞기, 줄바꿈·주석으로 낱말을 떼어 놓은 꼴. */
  private List<String> bypassSqls() {
    return List.of(
        "SELECT * FROM (TABLE " + hiddenTable + ") x",
        "SELECT * FROM (TABLE " + schema + "." + hiddenTable + ") x",
        "SELECT * FROM (table " + hiddenTable + ") x",
        "SELECT * FROM (TaBlE\n" + hiddenTable + ") x",
        "SELECT * FROM (/* c */TABLE " + hiddenTable + ") x");
  }

  /**
   * (a) 데이터셋 {@code /query} 경로 — 400 이고 응답 어디에도 등급 밖 값이 없다. 같은 사용자의 {@code "table"} 조회는 행을 받는다.
   */
  @Test
  void datasetQuery_rejectsTableKeywordBypass_withoutRows() throws Exception {
    for (String sql : bypassSqls()) {
      MvcResult r = postSql(datasetQueryUrl(), lowToken, sql);
      assertThat(r.getResponse().getStatus()).as(sql).isEqualTo(400);
      String body = r.getResponse().getContentAsString();
      assertThat(body).as(sql).contains("TABLE 문은 실행할 수 없습니다").doesNotContain(HIDDEN_VALUE);
      // 민감 자격이어도 같은 구문은 거부된다 — 등급이 아니라 구문 자체를 막는다.
      assertThat(postSql(datasetQueryUrl(), highToken, sql).getResponse().getStatus())
          .as(sql)
          .isEqualTo(400);
    }
    // 양성 대조: 같은 사용자·같은 경로에서 인용한 "table" 은 행을 받는다(경로 고장이 아님을 증명).
    MvcResult ok = postSql(datasetQueryUrl(), lowToken, "SELECT * FROM " + schema + ".\"table\"");
    assertThat(ok.getResponse().getStatus()).isEqualTo(200);
    assertThat(json(ok).get("rows").get(0).get("v").asText()).isEqualTo(TABLE_VALUE);
  }

  /**
   * (a) 분석 쿼리 판정 경로 — 분석 쿼리는 구문 거부를 200 + error 로 돌려주는 기존 계약을 따른다(데이터셋 /query 는 400). 행은 비고 error 가
   * 있으며 등급 밖 값은 응답 어디에도 없다.
   */
  @Test
  void analyticsExecute_rejectsTableKeywordBypass_withoutRows() throws Exception {
    String url = "/api/v1/analytics/queries/execute";
    for (String sql : bypassSqls()) {
      MvcResult r = postSql(url, lowToken, sql);
      assertThat(r.getResponse().getContentAsString()).as(sql).doesNotContain(HIDDEN_VALUE);
      assertThat(r.getResponse().getStatus()).as(sql).isEqualTo(200);
      JsonNode res = json(r);
      assertThat(res.get("error").isNull()).as(sql).isFalse();
      assertThat(res.get("error").asText()).as(sql).contains("TABLE 문은 실행할 수 없습니다");
      assertThat(res.get("rows")).as(sql).isEmpty();
    }
    // 양성 대조: 같은 사용자·같은 경로에서 인용한 "table" 은 행을 받는다.
    MvcResult ok = postSql(url, lowToken, "SELECT * FROM " + schema + ".\"table\"");
    assertThat(ok.getResponse().getStatus()).isEqualTo(200);
    assertThat(json(ok).get("error").isNull()).isTrue();
    assertThat(json(ok).get("rows").get(0).get("v").asText()).isEqualTo(TABLE_VALUE);
  }

  /** (b) 인용한 {@code "table"} 은 정상 식별자 — 스키마 한정·미한정·FROM 이외 위치 모두 관문을 통과하고 행을 받는다. */
  @Test
  void quotedTableIdentifier_passesGate_onBothPaths() throws Exception {
    List<String> sqls =
        List.of(
            "SELECT * FROM " + schema + ".\"table\"",
            "SELECT t.v FROM " + schema + ".\"table\" t WHERE t.v = '" + TABLE_VALUE + "'");
    for (String sql : sqls) {
      MvcResult q = postSql(datasetQueryUrl(), lowToken, sql);
      assertThat(q.getResponse().getStatus()).as(sql).isEqualTo(200);
      assertThat(json(q).get("rows").get(0).get("v").asText()).as(sql).isEqualTo(TABLE_VALUE);
      MvcResult a = postSql("/api/v1/analytics/queries/execute", lowToken, sql);
      assertThat(a.getResponse().getStatus()).as(sql).isEqualTo(200);
      assertThat(json(a).get("error").isNull()).as(sql).isTrue();
      assertThat(json(a).get("rows").get(0).get("v").asText()).as(sql).isEqualTo(TABLE_VALUE);
    }
  }
}
