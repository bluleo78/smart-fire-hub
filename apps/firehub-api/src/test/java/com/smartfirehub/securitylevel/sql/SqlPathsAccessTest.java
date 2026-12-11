package com.smartfirehub.securitylevel.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 스펙 §4.2 3행: 애드혹·데이터셋 /query·저장 쿼리 실행은 실행자 기준 판정, 스키마 조회는 visible 데이터셋만.
 *
 * <p>모든 거부 단언 옆에 "자격 있는 사용자는 같은 경로에서 행을 받는다"는 양성 대조를 둔다 — 관문이 빠지면 거부 단언이 깨지고, 경로 자체가 고장 나면 양성 대조가
 * 깨져 공허한 통과를 막는다.
 */
@AutoConfigureMockMvc
class SqlPathsAccessTest extends IntegrationTestBase {

  /**
   * 민감 테이블의 값 — 응답 어디에 나와도 누출이다(WD-689). 숫자 표식(예전 4242)은 거부 응답의 timestamp 나노초·id 에도 우연히 나와 테스트가 간헐
   * 실패했다 — 숫자·시각·id 에 나올 수 없는 문자열로 둔다.
   */
  private static final String SEC_VALUE = "SECRET_WD689";

  /** 공개 테이블의 값(양성 대조). */
  private static final String PUB_VALUE = "pub_wd689";

  @Autowired private MockMvc mockMvc;

  /** 판정의 DB 조회(findFactsByTableNames)를 특정 테이블에서만 실패시키는 스파이 — 실제 호출은 그대로 위임한다. */
  @MockitoSpyBean private DatasetAccessRepository accessRepositorySpy;

  @Autowired private DSLContext dsl;

  /** 물리 테이블을 만들고 지우는 데이터 저장소 — 질의는 여기서 돈다. 분리 모드에서는 플랫폼 DB 와 다른 서버다(WD-705). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private final List<Long> datasets = new ArrayList<>();
  private String schema;
  private long owner;
  private long pubId;
  private long secId;
  private String pubTable;
  private String secTable;
  private Long savedQueryId;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    owner = fx.createUser("sp_owner");
    users.add(owner);
    schema = DataSchema.current();
    String m = "sp" + System.nanoTime();
    pubTable = m + "_pub";
    secTable = m + "_sec";
    // 실행 결과까지 확인하므로 물리 테이블도 만든다. 민감 테이블의 값 SEC_VALUE 가 응답에 나오면 누출이다.
    dataDsl.execute("CREATE TABLE " + schema + "." + pubTable + " (v text)");
    dataDsl.execute("INSERT INTO " + schema + "." + pubTable + " VALUES ('" + PUB_VALUE + "')");
    dataDsl.execute("CREATE TABLE " + schema + "." + secTable + " (v text)");
    dataDsl.execute("INSERT INTO " + schema + "." + secTable + " VALUES ('" + SEC_VALUE + "')");
    pubId = fx.createDatasetRow(pubTable, fx.levelId("공개"), owner);
    datasets.add(pubId);
    secId = fx.createDatasetRow(secTable, fx.levelId("민감"), owner);
    datasets.add(secId);
    savedQueryId =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                dsl.fetchOne(
                        "insert into saved_query (name, sql_text, is_shared, created_by)"
                            + " values (?, ?, true, ?) returning id",
                        m,
                        "SELECT v FROM " + secTable,
                        owner)
                    .get(0, Long.class));
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> dsl.execute("delete from saved_query where id = ?", savedQueryId));
    datasets.forEach(fx::deleteDatasetRow);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
    dataDsl.execute("DROP TABLE IF EXISTS " + schema + "." + pubTable);
    dataDsl.execute("DROP TABLE IF EXISTS " + schema + "." + secTable);
  }

  /** 지정 등급 자격(역할 하나)만 가진 사용자의 Bearer 토큰. */
  private String tokenAt(String level) {
    long uid = fx.createUser("sp_u");
    users.add(uid);
    fx.removeUserRole(uid);
    long rid =
        fx.createRole(
            "sp_r_" + System.nanoTime(),
            fx.levelId(level),
            "dataset:read",
            "data:read",
            "data:import",
            "analytics:read",
            "analytics:write");
    roles.add(rid);
    fx.assignRole(uid, rid);
    return "Bearer " + jwt.generateAccessToken(uid, "sp" + uid, DEFAULT_TEST_TENANT_ID);
  }

  private MvcResult postJson(String url, String token, String body) throws Exception {
    return mockMvc
        .perform(
            post(url)
                .header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andReturn();
  }

  private static String sqlBody(String sql) {
    return "{\"sql\":\"" + sql + "\",\"maxRows\":10}";
  }

  private JsonNode json(MvcResult r) throws Exception {
    return om.readTree(r.getResponse().getContentAsString());
  }

  private void assertDenied(MvcResult r, String code) throws Exception {
    assertThat(r.getResponse().getStatus()).isEqualTo(403);
    assertThat(json(r).get("code").asText()).isEqualTo(code);
    // 거부 응답 본문 어디에도 민감 값이 실리면 안 된다.
    assertThat(r.getResponse().getContentAsString()).doesNotContain(SEC_VALUE);
  }

  private void assertRows(MvcResult r, String expectedValue) throws Exception {
    assertThat(r.getResponse().getStatus()).isEqualTo(200);
    JsonNode rows = json(r).get("rows");
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("v").asText()).isEqualTo(expectedValue);
  }

  @Test
  void datasetQuery_judgesReferencedTables_notThePathDataset() throws Exception {
    String path = "/api/v1/datasets/" + pubId + "/query";
    // 공개 자격: 경로 데이터셋(공개)은 보이지만 SQL 이 참조하는 민감 테이블은 거부.
    String low = tokenAt("공개");
    assertDenied(
        postJson(path, low, sqlBody("SELECT v FROM " + secTable)), "DATASET_SQL_ACCESS_DENIED");
    // 양성 대조 1: 같은 사용자가 공개 테이블은 읽는다.
    assertRows(postJson(path, low, sqlBody("SELECT v FROM " + pubTable)), PUB_VALUE);
    // 양성 대조 2: 민감 자격은 같은 SQL(민감 테이블)로 값을 받는다 — 거부가 경로 고장이 아님을 증명.
    assertRows(postJson(path, tokenAt("민감"), sqlBody("SELECT v FROM " + secTable)), SEC_VALUE);
  }

  @Test
  void datasetQuery_writeDowngrade_isRejected() throws Exception {
    String path = "/api/v1/datasets/" + pubId + "/query";
    // 민감 자격이 민감 테이블을 읽어 공개 테이블에 쓰기 = 등급 하향 → 거부.
    String high = tokenAt("민감");
    assertDenied(
        postJson(path, high, sqlBody("INSERT INTO " + pubTable + " (v) SELECT v FROM " + secTable)),
        "SQL_WRITE_DOWNGRADE");
    // 거부 후 공개 테이블에 민감 값이 복사되지 않았다(부작용 없음).
    assertThat(
            dataDsl.fetchValue(
                "SELECT count(*) FROM "
                    + schema
                    + "."
                    + pubTable
                    + " WHERE v = '"
                    + SEC_VALUE
                    + "'"))
        .isEqualTo(0L);
    // 양성 대조: 하향이 아닌 쓰기(공개 소스 → 공개 대상)는 허용된다.
    MvcResult ok =
        postJson(path, high, sqlBody("INSERT INTO " + pubTable + " (v) SELECT v FROM " + pubTable));
    assertThat(ok.getResponse().getStatus()).isEqualTo(200);
    assertThat(dataDsl.fetchValue("SELECT count(*) FROM " + schema + "." + pubTable)).isEqualTo(2L);
  }

  /**
   * 코드리뷰 CR1 — 쓰기 CTE(WITH x AS (INSERT/DELETE ... RETURNING ...))는 쓰기 대상 수집이 최상위 문장만 보므로, 실행까지 가면
   * 하향 쓰기·숨김 테이블 삭제가 된다. 지금은 파서(JSqlParser 5.0)가 이 구문을 거부해 판정 전에 막힌다 — 이 테스트는 그 fail-closed 가 HTTP
   * 경로(데이터셋 /query 400, 애널리틱스 200+error)에서 부작용 없이 유지되는지 실제 테이블 내용으로 고정한다.
   */
  @Test
  void writableCte_isRejectedWithoutSideEffects_onAdhocPaths() throws Exception {
    String high = tokenAt("민감");
    String low = tokenAt("공개");
    String downgrade =
        "WITH x AS (INSERT INTO "
            + pubTable
            + " (v) SELECT v FROM "
            + secTable
            + " RETURNING 1)"
            + " SELECT 1";
    String shadowDelete =
        "WITH "
            + secTable
            + " AS (SELECT 1), d AS (DELETE FROM "
            + secTable
            + " RETURNING 1)"
            + " SELECT * FROM d";
    String query = "/api/v1/datasets/" + pubId + "/query";
    assertThat(postJson(query, high, sqlBody(downgrade)).getResponse().getStatus()).isEqualTo(400);
    assertThat(postJson(query, low, sqlBody(shadowDelete)).getResponse().getStatus())
        .isEqualTo(400);
    String analytics = "/api/v1/analytics/queries/execute";
    for (var c : List.of(List.of(high, downgrade), List.of(low, shadowDelete))) {
      MvcResult r =
          postJson(
              analytics,
              c.get(0),
              "{\"sql\":\"" + c.get(1) + "\",\"maxRows\":10,\"readOnly\":false}");
      assertThat(r.getResponse().getStatus()).isEqualTo(200);
      assertThat(json(r).get("error").isNull()).isFalse();
    }
    // 부작용 없음: 공개 테이블에 민감 값이 복사되지 않았고, 민감 테이블 행이 지워지지 않았다.
    assertThat(
            dataDsl.fetchValue(
                "SELECT count(*) FROM "
                    + schema
                    + "."
                    + pubTable
                    + " WHERE v = '"
                    + SEC_VALUE
                    + "'"))
        .isEqualTo(0L);
    assertThat(dataDsl.fetchValue("SELECT count(*) FROM " + schema + "." + secTable)).isEqualTo(1L);
  }

  @Test
  void adhocAnalytics_isJudgedForExecutor() throws Exception {
    String url = "/api/v1/analytics/queries/execute";
    String low = tokenAt("공개");
    assertDenied(
        postJson(url, low, sqlBody("SELECT v FROM " + secTable)), "DATASET_SQL_ACCESS_DENIED");
    assertRows(postJson(url, low, sqlBody("SELECT v FROM " + pubTable)), PUB_VALUE);
    assertRows(postJson(url, tokenAt("민감"), sqlBody("SELECT v FROM " + secTable)), SEC_VALUE);
  }

  @Test
  void sharedSavedQuery_isJudgedForExecutor_notOwner() throws Exception {
    String url = "/api/v1/analytics/queries/" + savedQueryId + "/execute";
    assertDenied(postJson(url, tokenAt("공개"), "{\"maxRows\":10}"), "DATASET_SQL_ACCESS_DENIED");
    assertRows(postJson(url, tokenAt("민감"), "{\"maxRows\":10}"), SEC_VALUE);
  }

  @Test
  void schemaListing_showsOnlyVisibleDatasetTables() throws Exception {
    // 가시성과 무관하게 data 스키마에 존재하는 비데이터셋 테이블(스테이징) — 항상 숨겨져야 한다.
    String staging = "stg_import_sp" + System.nanoTime();
    dataDsl.execute("CREATE TABLE " + schema + "." + staging + " (v int)");
    try {
      List<String> low = schemaTables("/api/v1/analytics/queries/schema", tokenAt("공개"));
      assertThat(low).contains(pubTable).doesNotContain(secTable, staging);
      // 양성 대조: 민감 자격은 민감 데이터셋 테이블도 본다(필터가 전부 지우는 고장이 아님).
      List<String> high = schemaTables("/api/v1/analytics/queries/schema", tokenAt("민감"));
      assertThat(high).contains(pubTable, secTable).doesNotContain(staging);
      // datasetIds 로 숨김 데이터셋을 직접 지목해도 노출되지 않는다(양성 대조: 민감 자격은 받는다).
      String byId = "/api/v1/analytics/queries/schema?datasetIds=" + secId;
      assertThat(schemaTables(byId, tokenAt("공개"))).isEmpty();
      assertThat(schemaTables(byId, tokenAt("민감"))).containsExactly(secTable);
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + schema + "." + staging);
    }
  }

  private List<String> schemaTables(String url, String token) throws Exception {
    MvcResult r = mockMvc.perform(get(url).header("Authorization", token)).andReturn();
    assertThat(r.getResponse().getStatus()).isEqualTo(200);
    List<String> tables = new ArrayList<>();
    json(r).get("tables").forEach(t -> tables.add(t.get("tableName").asText()));
    return tables;
  }

  @Test
  void parseError_inAnalytics_keepsLegacy200ErrorContract() throws Exception {
    MvcResult r = postJson("/api/v1/analytics/queries/execute", tokenAt("공개"), sqlBody("SELEC 1"));
    assertThat(r.getResponse().getStatus()).isEqualTo(200);
    assertThat(json(r).get("error").isNull()).isFalse();
  }

  /** 쿼리 이력 조회 응답. */
  private JsonNode queryHistory(String token) throws Exception {
    MvcResult r =
        mockMvc
            .perform(
                get("/api/v1/datasets/" + pubId + "/queries?page=0&size=50")
                    .header("Authorization", token))
            .andReturn();
    assertThat(r.getResponse().getStatus()).isEqualTo(200);
    return json(r);
  }

  /** 지정 토큰으로 해당 표를 조회하는 /query 를 실행해 이력 행을 만든다(200 확인). */
  private void runQuery(String token, String table) throws Exception {
    MvcResult r =
        postJson("/api/v1/datasets/" + pubId + "/query", token, sqlBody("SELECT v FROM " + table));
    assertThat(r.getResponse().getStatus()).isEqualTo(200);
  }

  /** WD-1409: 이력은 보는 사람이 실행할 수 없는 SQL 의 텍스트·오류를 가린다. */
  @Test
  void queryHistory_hidesSqlOfRowsTheViewerCannotQuery() throws Exception {
    String high = tokenAt("민감");
    runQuery(high, secTable);
    runQuery(high, pubTable);

    MvcResult lowRes =
        mockMvc
            .perform(
                get("/api/v1/datasets/" + pubId + "/queries?page=0&size=50")
                    .header("Authorization", tokenAt("공개")))
            .andReturn();
    assertThat(lowRes.getResponse().getStatus()).isEqualTo(200);
    assertThat(lowRes.getResponse().getContentAsString()).doesNotContain(secTable);
    JsonNode content = json(lowRes).get("content");
    assertThat(content).hasSize(2);
    int hidden = 0;
    int visible = 0;
    for (JsonNode row : content) {
      if (row.get("sqlHidden").asBoolean()) {
        hidden++;
        assertThat(row.get("sql").isNull()).isTrue();
        assertThat(row.get("error").isNull()).isTrue();
        // 리뷰 후속: 가린 행은 처리 행 수·소요 시간도 지운다(가린 데이터셋의 실행 규모 노출 방지)
        assertThat(row.get("affectedRows").asInt()).isZero();
        assertThat(row.get("executionTimeMs").asLong()).isZero();
      } else {
        visible++;
        assertThat(row.get("sql").asText()).contains(pubTable);
      }
    }
    assertThat(hidden).isEqualTo(1);
    assertThat(visible).isEqualTo(1);

    // 양성 대조: 민감 자격은 두 행 모두 SQL 이 보인다.
    JsonNode highContent = queryHistory(high).get("content");
    assertThat(highContent).hasSize(2);
    boolean sawSec = false;
    for (JsonNode row : highContent) {
      assertThat(row.get("sqlHidden").asBoolean()).isFalse();
      sawSec |= row.get("sql").asText().contains(secTable);
    }
    assertThat(sawSec).isTrue();
  }

  /** WD-1409: 이력 가림 판정은 거부 감사를 남기지 않는다(과거 행을 훑는 조회이므로). */
  @Test
  void queryHistory_doesNotRecordDenialAudit() throws Exception {
    String high = tokenAt("민감");
    runQuery(high, secTable);
    runQuery(high, pubTable);
    String low = tokenAt("공개");

    awaitSecurityAudit();
    long before = denialAuditRows();
    JsonNode content = queryHistory(low).get("content");
    assertThat(content).hasSize(2);
    awaitSecurityAudit();
    assertThat(denialAuditRows()).isEqualTo(before);
  }

  private long denialAuditRows() {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.fetchOne(
                    "select count(*) from audit_log where action_type = 'DATASET_ACCESS_DENIED'")
                .get(0, Long.class));
  }

  /** WD-1409: 실행은 막히는 쓰기 하향 DML 이라도 두 데이터셋을 모두 볼 수 있는 사용자에게는 이력 SQL 이 보인다. */
  @Test
  void queryHistory_writeDowngradeDml_visibleToViewerWhoCanViewBothTables() throws Exception {
    String downgrade = "INSERT INTO " + pubTable + " (v) SELECT v FROM " + secTable;
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "insert into query_history (dataset_id, user_id, sql_text, query_type, affected_rows,"
                    + " execution_time_ms, success, error_message) values (?, ?, ?, 'INSERT', 0, 1,"
                    + " true, null)",
                pubId,
                owner,
                downgrade));
    JsonNode content = queryHistory(tokenAt("민감")).get("content");
    assertThat(content).hasSize(1);
    assertThat(content.get(0).get("sqlHidden").asBoolean()).isFalse();
    assertThat(content.get(0).get("sql").asText()).contains(secTable);
    // 양성 대조: 민감 테이블을 못 보는 공개 자격에는 가려진다.
    assertThat(queryHistory(tokenAt("공개")).get("content").get(0).get("sqlHidden").asBoolean())
        .isTrue();
  }

  /** WD-1409: 한 행의 판정 DB 조회가 실패해도 목록 전체가 500 이 되지 않고 그 행만 가려진다(읽기 트랜잭션 rollback-only 방지). */
  @Test
  void queryHistory_factsLookupFails_hidesOnlyThatRow() throws Exception {
    for (String table : List.of(secTable, pubTable)) {
      TenantRlsTestSupport.runInTenantTransaction(
          fixtureTransactionTemplate,
          DEFAULT_TEST_TENANT_ID,
          () ->
              dsl.execute(
                  "insert into query_history (dataset_id, user_id, sql_text, query_type,"
                      + " affected_rows, execution_time_ms, success, error_message) values (?, ?,"
                      + " ?, 'SELECT', 0, 1, true, null)",
                  pubId,
                  owner,
                  "SELECT v FROM " + table));
    }
    org.mockito.Mockito.doAnswer(
            inv -> {
              Collection<?> names = inv.getArgument(0);
              if (names.contains(secTable)) {
                throw new DataAccessResourceFailureException("boom");
              }
              return inv.callRealMethod();
            })
        .when(accessRepositorySpy)
        .findFactsByTableNames(
            org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());

    JsonNode content = queryHistory(tokenAt("민감")).get("content");
    assertThat(content).hasSize(2);
    int hidden = 0;
    for (JsonNode row : content) {
      if (row.get("sqlHidden").asBoolean()) {
        hidden++;
        assertThat(row.get("sql").isNull()).isTrue();
      } else {
        assertThat(row.get("sql").asText()).contains(pubTable);
      }
    }
    assertThat(hidden).isEqualTo(1);
  }

  /** WD-1409: 판정이 안 되는(파싱 불가) 이력 행은 실패가 아니라 가림으로 처리한다. */
  @Test
  void queryHistory_unparseableRow_isHiddenNotFailing() throws Exception {
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "insert into query_history (dataset_id, user_id, sql_text, query_type, affected_rows,"
                    + " execution_time_ms, success, error_message) values (?, ?, ?, 'SELECT', 0, 1,"
                    + " false, 'boom')",
                pubId,
                owner,
                "SELEC broken"));
    JsonNode content = queryHistory(tokenAt("공개")).get("content");
    assertThat(content).hasSize(1);
    assertThat(content.get(0).get("sqlHidden").asBoolean()).isTrue();
    assertThat(content.get(0).get("sql").isNull()).isTrue();
    // 가린 행은 error_message('boom')에 SQL 조각이 섞여 샐 수 있어 오류문도 함께 지워져야 한다
    assertThat(content.get(0).get("error").isNull()).isTrue();
  }
}
