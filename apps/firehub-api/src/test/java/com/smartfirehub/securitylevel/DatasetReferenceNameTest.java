package com.smartfirehub.securitylevel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Task 3 B1·B2·C1·C2·D1·F1: 다른 엔티티가 참조하는 데이터셋의 <b>이름</b>은 조회자가 볼 수 없으면 null(id 는 유지)이고, 참조를 새로 지정하는
 * 저장 경로는 "숨김"과 "없음"을 같은 응답으로 거부한다(이름·존재 확인 경로 차단). 이미 저장돼 있던 숨김 참조를 그대로 되돌려 보내는 재저장은 막지 않는다 (왕복 보존
 * — 웹 편집기는 받은 id 를 PUT 으로 그대로 돌려보낸다).
 *
 * <p>low = 공개 자격(숨김 데이터셋을 못 봄), high = 민감 자격(봄). 모든 "못 봄" 단언에는 high 의 양성 대조를 둔다.
 */
@AutoConfigureMockMvc
class DatasetReferenceNameTest extends IntegrationTestBase {

  private static final long MISSING_ID = 987_654_321L;

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;
  @Autowired private TenantSettingsRepository tenantSettings;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private final List<Long> datasets = new ArrayList<>();
  private final List<Long> pipelines = new ArrayList<>();
  private final List<Long> connections = new ArrayList<>();
  private final List<Long> ontologies = new ArrayList<>();
  private String m;
  private long creator;
  private long hiddenId;
  private long hidden2Id;
  private long visibleId;
  private long low;
  private long high;
  private String lowToken;
  private String highToken;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    m = "rn" + System.nanoTime();
    creator = fx.createUser("rn_creator");
    users.add(creator);
    hiddenId = dataset(m + "_hidden", "민감");
    hidden2Id = dataset(m + "_hidden2", "민감");
    visibleId = dataset(m + "_visible", "공개");
    low = userAt("공개");
    high = userAt("민감");
    lowToken = token(low);
    highToken = token(high);
  }

  private long dataset(String table, String level) {
    long id = fx.createDatasetRow(table, fx.levelId(level), creator);
    datasets.add(id);
    return id;
  }

  private long userAt(String level) {
    long uid = fx.createUser("rn_u");
    users.add(uid);
    fx.removeUserRole(uid);
    long rid =
        fx.createRole(
            "rn_r_" + System.nanoTime(),
            fx.levelId(level),
            "dataset:read",
            "pipeline:read",
            "pipeline:write",
            "pipeline:delete",
            "trigger:read",
            "trigger:write",
            "analytics:read",
            "analytics:write");
    roles.add(rid);
    fx.assignRole(uid, rid);
    return uid;
  }

  private String token(long uid) {
    return "Bearer " + jwt.generateAccessToken(uid, "rn" + uid, DEFAULT_TEST_TENANT_ID);
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> {
          for (long p : pipelines) {
            dsl.execute("delete from pipeline_trigger where pipeline_id = ?", p);
          }
          for (long u : users) {
            dsl.execute("delete from saved_query where created_by = ?", u);
          }
          for (long d : datasets) {
            dsl.execute("delete from dataset_graph_ingest where dataset_id = ?", d);
            dsl.execute("delete from dataset_ontology where dataset_id = ?", d);
          }
          for (long o : ontologies) {
            dsl.execute("delete from ontology where id = ?", o);
          }
        });
    for (long p : pipelines) {
      TenantRlsTestSupport.runInTenantTransaction(
          fixtureTransactionTemplate,
          DEFAULT_TEST_TENANT_ID,
          () -> {
            dsl.execute(
                "delete from pipeline_step_input where step_id in (select id from pipeline_step"
                    + " where pipeline_id = ?)",
                p);
            dsl.execute("delete from pipeline_step where pipeline_id = ?", p);
            dsl.execute("delete from pipeline where id = ?", p);
          });
    }
    // WD-1467: 파이프라인(참조)을 지운 뒤 픽스처로 넣은 API 연결 행을 지운다.
    for (long c : connections) {
      TenantRlsTestSupport.runInTenantTransaction(
          fixtureTransactionTemplate,
          DEFAULT_TEST_TENANT_ID,
          () -> dsl.execute("delete from api_connection where id = ?", c));
    }
    datasets.forEach(fx::deleteDatasetRow);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  // ---------------------------------------------------------------- HTTP helpers

  private MockHttpServletResponse send(MockHttpServletRequestBuilder req, String token, Object body)
      throws Exception {
    req.header("Authorization", token);
    if (body != null) {
      req.contentType(MediaType.APPLICATION_JSON).content(om.writeValueAsString(body));
    }
    MockHttpServletResponse r = mockMvc.perform(req).andReturn().getResponse();
    r.setCharacterEncoding("UTF-8");
    return r;
  }

  private JsonNode json(MockHttpServletResponse r) throws Exception {
    return om.readTree(r.getContentAsString());
  }

  /** 상태·본문 바이트 동일(존재 은닉) 비교 — timestamp 같은 가변 필드는 제외한다. */
  private void assertSameRejection(MockHttpServletResponse a, MockHttpServletResponse b)
      throws Exception {
    assertSameRejection(a, b, hidden2Id);
  }

  /** {@code b} 가 숨김 id {@code hiddenInB} 로 거부된 응답일 때, 없는 id 로 거부된 {@code a} 와 상태·본문이 같다. */
  private void assertSameRejection(
      MockHttpServletResponse a, MockHttpServletResponse b, long hiddenInB) throws Exception {
    assertThat(a.getStatus()).isEqualTo(b.getStatus());
    JsonNode ja = json(a);
    JsonNode jb = json(b);
    ((tools.jackson.databind.node.ObjectNode) ja).remove("timestamp");
    ((tools.jackson.databind.node.ObjectNode) jb).remove("timestamp");
    assertThat(maskId(ja.toString(), MISSING_ID)).isEqualTo(maskId(jb.toString(), hiddenInB));
  }

  /**
   * 본문에서 id 숫자만 {@code <id>} 로 바꾼다. 앞뒤가 숫자가 아닌 곳만 바꿔, id 가 40 처럼 상태 코드 404 의 일부와 겹쳐도 상태 코드를 건드리지
   * 않는다.
   */
  private static String maskId(String body, long id) {
    return body.replaceAll("(?<![0-9])" + id + "(?![0-9])", "<id>");
  }

  // ---------------------------------------------------------------- pipeline (B1·B2)

  private static Map<String, Object> sqlStep(String name, Long outputDatasetId) {
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", name);
    s.put("scriptType", "SQL");
    // 스텝 참조 더미는 저장 시 판정에서 빠진다 — 이 TC 의 관심사는 출력 id 판정뿐이다.
    s.put("scriptContent", "SELECT * FROM {{#1}}");
    s.put("outputDatasetId", outputDatasetId);
    s.put("loadStrategy", "REPLACE");
    return s;
  }

  private Map<String, Object> pipelineBody(String desc, List<Map<String, Object>> steps) {
    Map<String, Object> b = new LinkedHashMap<>();
    b.put("name", "RN " + m + " " + desc); // 생성 경로 이름 중복(409)과 섞이지 않게 저장마다 다른 이름
    b.put("description", desc);
    b.put("steps", steps);
    return b;
  }

  private long createPipelineAsHigh(Long outputDatasetId) throws Exception {
    MockHttpServletResponse r =
        send(
            post("/api/v1/pipelines"),
            highToken,
            pipelineBody("v1", List.of(sqlStep("s1", outputDatasetId))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(201);
    long id = json(r).get("id").asLong();
    pipelines.add(id);
    return id;
  }

  private JsonNode step(long pipelineId, String token) throws Exception {
    return json(send(get("/api/v1/pipelines/" + pipelineId), token, null)).get("steps").get(0);
  }

  @Test
  void pipelineDetail_hidesOutputNameOnly_idKept() throws Exception {
    long p = createPipelineAsHigh(hiddenId);
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("outputDatasetId").asLong()).isEqualTo(hiddenId);
    assertThat(lowStep.get("outputDatasetName").isNull()).isTrue();
    // 양성 대조: 볼 수 있는 사용자에게는 이름이 보인다.
    assertThat(step(p, highToken).get("outputDatasetName").asText())
        .isEqualTo("sf_" + m + "_hidden");
  }

  /** 스크립트 원문·출력을 지정한 SQL 스텝 한 개짜리 파이프라인을 높은 등급으로 만든다. */
  private long createScriptPipelineAsHigh(Map<String, Object> step) throws Exception {
    MockHttpServletResponse r =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(step)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(201);
    long id = json(r).get("id").asLong();
    pipelines.add(id);
    return id;
  }

  @Test
  void pipelineDetail_lowClearance_masksScriptOfHiddenOutputStep() throws Exception {
    long p = createPipelineAsHigh(hiddenId);
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("scriptContent").isNull()).isTrue();
    assertThat(lowStep.get("scriptMasked").asBoolean()).isTrue();
    assertThat(lowStep.get("warnings").isArray()).isTrue();
    assertThat(lowStep.get("warnings")).isEmpty();
    // id 는 왕복 저장을 위해 그대로 남는다.
    assertThat(lowStep.get("outputDatasetId").asLong()).isEqualTo(hiddenId);
    // 양성 대조: 높은 등급에는 원문이 그대로 보인다.
    JsonNode highStep = step(p, highToken);
    assertThat(highStep.get("scriptContent").asText()).isEqualTo("SELECT * FROM {{#1}}");
    assertThat(highStep.get("scriptMasked").asBoolean()).isFalse();
  }

  @Test
  void pipelineDetail_lowClearance_masksScriptReadingHiddenDataset() throws Exception {
    String hiddenTable = "sf_" + m + "_hidden";
    Map<String, Object> s = sqlStep("reads-hidden", visibleId);
    s.put("scriptContent", "SELECT * FROM " + DataSchema.qualify(m + "_hidden"));
    long p = createScriptPipelineAsHigh(s);
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("outputDatasetId").asLong()).isEqualTo(visibleId);
    assertThat(lowStep.get("scriptContent").isNull()).isTrue();
    assertThat(lowStep.get("scriptMasked").asBoolean()).isTrue();
    assertThat(lowStep.toString()).doesNotContain(m + "_hidden").doesNotContain(hiddenTable);
  }

  @Test
  void pipelineDetail_highClearance_scriptVisible() throws Exception {
    Map<String, Object> s = sqlStep("reads-hidden", visibleId);
    s.put("scriptContent", "SELECT * FROM " + DataSchema.qualify(m + "_hidden"));
    long p = createScriptPipelineAsHigh(s);
    JsonNode highStep = step(p, highToken);
    assertThat(highStep.get("scriptContent").asText()).contains(m + "_hidden");
    assertThat(highStep.get("scriptMasked").asBoolean()).isFalse();
  }

  @Test
  void pipelineDetail_undeterminedStep_notMasked() throws Exception {
    // 데이터셋·SQL 이 없는 PYTHON 스텝은 가릴 단서가 없으므로 낮은 등급에도 원문이 보인다.
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", "py");
    s.put("scriptType", "PYTHON");
    s.put("scriptContent", "print('hello')");
    s.put("loadStrategy", "REPLACE");
    long p = createScriptPipelineAsHigh(s);
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("scriptContent").asText()).isEqualTo("print('hello')");
    assertThat(lowStep.get("scriptMasked").asBoolean()).isFalse();
  }

  @Test
  void pipelineDetail_aiContext_undeterminedStepNotMasked() throws Exception {
    // AI 대행 요청도 사람 규칙으로 판정한다 — 데이터셋 없는 PYTHON 스텝(판정 근거 없음)의 원문이 가려지면 AI 의 편집이 깨진다.
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", "py");
    s.put("scriptType", "PYTHON");
    s.put("scriptContent", "print('hello')");
    s.put("loadStrategy", "REPLACE");
    long p = createScriptPipelineAsHigh(s);
    MockHttpServletRequestBuilder req =
        get("/api/v1/pipelines/" + p).requestAttr(AiCallContext.AI_CALL_ATTR, Boolean.TRUE);
    JsonNode aiStep = json(send(req, lowToken, null)).get("steps").get(0);
    assertThat(aiStep.get("scriptContent").asText()).isEqualTo("print('hello')");
    assertThat(aiStep.get("scriptMasked").asBoolean()).isFalse();
  }

  /** 상세의 첫 스텝을 편집기가 하는 그대로(scriptContent=null, id·출력 유지) 되돌려 보내는 스텝 본문을 만든다. */
  private Map<String, Object> maskedStepResent(long pipelineId, String newScript) throws Exception {
    JsonNode got = step(pipelineId, lowToken);
    Map<String, Object> s = sqlStep(got.get("name").asText(), got.get("outputDatasetId").asLong());
    s.put("id", got.get("id").asLong());
    s.put("scriptContent", newScript);
    return s;
  }

  @Test
  void update_maskedStepUnchanged_keepsStoredScript() throws Exception {
    long p = createPipelineAsHigh(hiddenId);
    String before = step(p, highToken).get("scriptContent").asText();

    // 낮은 등급 편집자가 가려진 상세를 받아 설명만 바꾸고 스텝은 scriptContent=null 로 그대로 되돌려 보낸다.
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2 by low", List.of(maskedStepResent(p, null))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);

    // 높은 등급으로 다시 읽으면 원문이 처음과 같다.
    JsonNode after = step(p, highToken);
    assertThat(after.get("scriptContent").asText()).isEqualTo(before);
    assertThat(after.get("scriptMasked").asBoolean()).isFalse();
  }

  @Test
  void update_maskedStepWithNewSql_stillCheckedBySaveGate() throws Exception {
    // 가려진 스텝에 숨긴 테이블을 읽는 새 SQL 을 직접 써 보낸다 — 복원 대상이 아니므로 기존 저장 게이트가 거부해야 한다.
    // 테이블명은 요청 전에 만든다 — MockMvc 요청이 끝나면 스레드의 테넌트 컨텍스트가 비워져 qualify 가 실패한다.
    String newSql = "SELECT * FROM " + DataSchema.qualify(m + "_hidden2");
    long p = createPipelineAsHigh(hiddenId);
    String before = step(p, highToken).get("scriptContent").asText();

    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(maskedStepResent(p, newSql))));
    // 저장 게이트의 거부는 403 이다(PipelineSqlAccessTest 의 SQL 스텝 거부와 같다) — 다른 검증의 4xx 와 섞이지 않게 고정한다.
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
    assertThat(step(p, highToken).get("scriptContent").asText()).isEqualTo(before);
  }

  @Test
  void update_maskedStepWithChangedScriptType_notRestored() throws Exception {
    long p = createPipelineAsHigh(hiddenId);
    String before = step(p, highToken).get("scriptContent").asText();

    // 가려진 스텝의 유형을 PYTHON 으로 바꾸고 scriptContent=null 로 보낸다 — 되채우면 SQL 원문이 SQL 저장 게이트를 우회하므로
    // 되채우지 않고 기존 빈 스크립트 검사가 400 으로 거부해야 한다.
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("scriptType", "PYTHON");
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);

    JsonNode after = step(p, highToken);
    assertThat(after.get("scriptType").asText()).isEqualTo("SQL");
    assertThat(after.get("scriptContent").asText()).isEqualTo(before);
  }

  @Test
  void update_maskedStepRestoredButInvalid_rejectedWithoutScriptFragment() throws Exception {
    // WD-1306 리뷰 후속: 되채운 저장 원문이 지금 SQL 검증을 통과하지 못하면(규칙이 바뀐 뒤 남은 원문 등) 검증 문구에 원문 조각이
    // 실려 원문을 볼 수 없는 편집자에게 드러났다 — 원문 없는 문구로 거부해야 한다.
    long p = createPipelineAsHigh(hiddenId);
    // 다른 스키마를 읽는 SQL — 검증 문구가 그 테이블 이름을 그대로 싣는다(원문이 새는 경우).
    String invalid = "SELECT * FROM secret_marker_schema.secret_marker_tbl";
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set script_content = ? where pipeline_id = ?", invalid, p));

    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(maskedStepResent(p, null))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains("원문을 볼 수 없는 스텝의 스크립트가 지금 저장 규칙을 통과하지 못합니다")
        .doesNotContain("secret_marker");
    // 판정할 수 없는 원문은 높은 등급 상세에서도 가려지므로 저장값은 DB 에서 직접 본다.
    assertThat(storedScript(p)).isEqualTo(invalid);
  }

  @Test
  void update_maskedPythonStepRestoredButBlocked_rejectedWithoutReason() throws Exception {
    // WD-1306 리뷰 후속: PYTHON 도 같다 — 되채운 저장 원문이 차단 규칙에 걸리면 차단 사유(원문 속 코드 종류)를 싣지 않고 거부한다.
    // PYTHON 은 숨긴 출력을 저장 게이트가 따로 막으므로(403), 출력은 보이고 입력이 숨겨져 가려진 스텝으로 만든다.
    Map<String, Object> created = sqlStep("s1", visibleId);
    created.put("inputDatasetIds", List.of(hiddenId));
    MockHttpServletResponse c =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(created)));
    assertThat(c.getStatus()).as(c.getContentAsString()).isEqualTo(201);
    long p = json(c).get("id").asLong();
    pipelines.add(p);
    String blocked = "import subprocess\nsubprocess.run(['ls'])";
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set script_type = 'PYTHON', script_content = ?"
                    + " where pipeline_id = ?",
                blocked,
                p));

    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("scriptType", "PYTHON");
    s.put("inputDatasetIds", List.of(hiddenId));
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains("원문을 볼 수 없는 스텝의 스크립트가 지금 저장 규칙을 통과하지 못합니다")
        .doesNotContain("허용되지 않은 코드")
        .doesNotContain("subprocess");
    assertThat(storedScript(p)).isEqualTo(blocked);
  }

  /** 파이프라인 첫 스텝의 저장 원문을 DB 에서 직접 읽는다 — 상세 응답은 조회자 기준으로 가려질 수 있다. */
  private String storedScript(long pipelineId) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        (Supplier<String>)
            () ->
                dsl.fetchValue(
                        "select script_content from pipeline_step where pipeline_id = ? order by step_order"
                            + " limit 1",
                        pipelineId)
                    .toString());
  }

  /** 높은 등급으로 3스텝(S0·S1 공개 출력, S2 숨김 출력이며 {{#2}} 를 읽음) 파이프라인을 만든다. */
  private long createThreeStepPipelineAsHigh() throws Exception {
    long visible2 = dataset(m + "_visible2", "공개");
    Map<String, Object> s0 = sqlStep("s0", visible2);
    s0.put("scriptContent", "SELECT 1 AS x");
    Map<String, Object> s1 = sqlStep("s1", visibleId);
    s1.put("scriptContent", "SELECT 1 AS x");
    Map<String, Object> s2 = sqlStep("s2", hiddenId);
    s2.put("scriptContent", "SELECT * FROM {{#2}}");
    MockHttpServletResponse r =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(s0, s1, s2)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(201);
    long id = json(r).get("id").asLong();
    pipelines.add(id);
    return id;
  }

  /** 낮은 등급 시점의 상세 스텝(index)을 편집기가 하는 그대로 되돌려 보내는 본문으로 만든다(가린 스텝은 scriptContent=null). */
  private Map<String, Object> resentStep(long pipelineId, int index) throws Exception {
    JsonNode got =
        json(send(get("/api/v1/pipelines/" + pipelineId), lowToken, null)).get("steps").get(index);
    Map<String, Object> s = sqlStep(got.get("name").asText(), got.get("outputDatasetId").asLong());
    s.put("id", got.get("id").asLong());
    s.put(
        "scriptContent",
        got.get("scriptContent").isNull() ? null : got.get("scriptContent").asText());
    return s;
  }

  @Test
  void update_maskedStepRestored_renumbersStepReferencesAfterEarlierStepDeleted() throws Exception {
    long p = createThreeStepPipelineAsHigh();
    // 낮은 등급 편집자가 앞 스텝(s0)을 지운다 — 가린 s2 의 저장 원문 {{#2}}(s1) 는 새 순서에서 {{#1}} 이어야 한다.
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(resentStep(p, 1), resentStep(p, 2))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    JsonNode s2 = json(send(get("/api/v1/pipelines/" + p), highToken, null)).get("steps").get(1);
    assertThat(s2.get("name").asText()).isEqualTo("s2");
    assertThat(s2.get("scriptContent").asText()).isEqualTo("SELECT * FROM {{#1}}");
  }

  @Test
  void update_maskedStepReferencedStepDeleted_rejectedAndStoredScriptKept() throws Exception {
    long p = createThreeStepPipelineAsHigh();
    // 가린 s2 가 읽는 s1 을 지우면 400 — 저장 원문은 그대로여야 한다.
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(resentStep(p, 0), resentStep(p, 2))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("가려진 스텝이 참조하는 스텝은 삭제할 수 없습니다");
    JsonNode s2 = json(send(get("/api/v1/pipelines/" + p), highToken, null)).get("steps").get(2);
    assertThat(s2.get("scriptContent").asText()).isEqualTo("SELECT * FROM {{#2}}");
  }

  @Test
  void update_maskedStepOutputChangedToVisible_rejectedAndStoredKept() throws Exception {
    // 리뷰 ①: 가린 스텝의 원문을 비운 채 출력을 보이는 데이터셋으로 바꿔 저장하면, 되채운 원문이 새 출력과 함께 저장돼 다음 조회에서
    // 드러난다 — 저장 뒤에도 가려지지 않게 되면 거부해야 한다.
    long p = createPipelineAsHigh(hiddenId);
    String before = step(p, highToken).get("scriptContent").asText();
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("outputDatasetId", visibleId);
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("바꿀 수 없습니다");
    JsonNode after = step(p, highToken);
    assertThat(after.get("outputDatasetId").asLong()).isEqualTo(hiddenId);
    assertThat(after.get("scriptContent").asText()).isEqualTo(before);
    // 낮은 등급에는 여전히 가려진다.
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
  }

  @Test
  void update_maskedStepHiddenInputRemoved_rejectedAndStoredKept() throws Exception {
    // 리뷰 ①: 숨긴 명시 입력 때문에 가린 스텝에서 그 입력을 빼고 원문 없이 저장해도 거부해야 한다.
    Map<String, Object> s = sqlStep("reads-input", visibleId);
    s.put("scriptContent", "SELECT 1 AS x");
    s.put("inputDatasetIds", List.of(hiddenId));
    long p = createScriptPipelineAsHigh(s);
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();

    // maskedStepResent 는 입력을 싣지 않는다 — 숨긴 입력을 뺀 저장이다.
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(maskedStepResent(p, null))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    // 출력이 자동 생성 TEMP 여도(지금 숨김 등급이라 재판정을 통과해도) 입력 변경 자체를 막는 검사가 거부한다.
    assertThat(r.getContentAsString()).contains("바꿀 수 없습니다");
    JsonNode after = step(p, highToken);
    assertThat(after.get("inputDatasetIds").get(0).asLong()).isEqualTo(hiddenId);
    assertThat(after.get("scriptContent").asText()).isEqualTo("SELECT 1 AS x");
  }

  @Test
  void update_stepReferencedByMaskedStepOutputChanged_rejected() throws Exception {
    // 리뷰 ①: 가린 s2 가 {{#2}} 로 읽는 s1 의 출력을 바꾸면 s2 의 판정 근거가 바뀌므로 거부한다(s1 자신은 볼 수 있는 스텝이어도).
    long p = createThreeStepPipelineAsHigh();
    Map<String, Object> s1 = resentStep(p, 1);
    s1.put("outputDatasetId", hiddenId);
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(resentStep(p, 0), s1, resentStep(p, 2))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("바꿀 수 없습니다").contains("s2");
  }

  @Test
  void update_maskedStepWithOtherStepsMatchedByName_renumbersWithoutRejecting() throws Exception {
    // 리뷰 ②: AI 도구는 가린 스텝에만 id 를 요구하므로 다른 스텝은 이름만으로 온다 — 저장의 짝짓기(id 먼저, 없으면 이름)와 같게 위치를
    // 매겨야 아무 스텝도 지우지 않은 저장이 "참조하는 스텝 삭제"로 거부되지 않는다.
    long p = createThreeStepPipelineAsHigh();
    Map<String, Object> s0 = resentStep(p, 0);
    s0.remove("id");
    Map<String, Object> s1 = resentStep(p, 1);
    s1.remove("id");
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(s0, s1, resentStep(p, 2))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    JsonNode s2 = json(send(get("/api/v1/pipelines/" + p), highToken, null)).get("steps").get(2);
    assertThat(s2.get("scriptContent").asText()).isEqualTo("SELECT * FROM {{#2}}");
  }

  @Test
  void update_visibleStepBlankSql_stillRejected() throws Exception {
    long p = createPipelineAsHigh(visibleId);
    // 볼 수 있는 스텝은 가려지지 않으므로 빈 SQL 은 복원 없이 지금처럼 400 이다.
    Map<String, Object> blank = sqlStep("s1", visibleId);
    blank.put("id", step(p, lowToken).get("id").asLong());
    blank.put("scriptContent", null);
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(blank)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("SQL 스크립트가 비어 있습니다.");
  }

  @Test
  void pipelineSave_newHiddenOutput_rejectedSameAsMissing_butResentExistingPasses()
      throws Exception {
    long p = createPipelineAsHigh(hiddenId);

    // 왕복 보존: low 가 받은 그대로(숨김 출력 id) 다른 필드만 바꿔 저장 → 통과, 참조 유지.
    MockHttpServletResponse resave =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2 by low", List.of(sqlStep("s1-renamed", hiddenId))));
    assertThat(resave.getStatus()).as(resave.getContentAsString()).isEqualTo(200);
    assertThat(step(p, highToken).get("outputDatasetId").asLong()).isEqualTo(hiddenId);

    // 새로 지정하는 숨김 출력과 없는 출력은 같은 거부.
    MockHttpServletResponse hidden =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v3", List.of(sqlStep("s1", hidden2Id))));
    MockHttpServletResponse missing =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v3", List.of(sqlStep("s1", MISSING_ID))));
    assertThat(hidden.getStatus()).isEqualTo(403);
    assertThat(json(hidden).get("code").asText()).isEqualTo("DATASET_SQL_ACCESS_DENIED");
    assertSameRejection(missing, hidden);
    // 거부된 저장은 참조를 바꾸지 않는다.
    assertThat(step(p, highToken).get("outputDatasetId").asLong()).isEqualTo(hiddenId);

    // 생성 경로도 같다 — 그리고 양성 대조: 볼 수 있는 출력·자격 있는 편집자는 통과.
    MockHttpServletResponse createHidden =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("c", List.of(sqlStep("s1", hidden2Id))));
    assertThat(createHidden.getStatus()).isEqualTo(403);
    MockHttpServletResponse highNew =
        send(
            put("/api/v1/pipelines/" + p),
            highToken,
            pipelineBody("v4", List.of(sqlStep("s1", hidden2Id))));
    assertThat(highNew.getStatus()).as(highNew.getContentAsString()).isEqualTo(200);
  }

  private static Map<String, Object> sqlStepWithInputs(String name, List<Long> inputs) {
    Map<String, Object> s = sqlStep(name, null);
    s.put("inputDatasetIds", inputs);
    return s;
  }

  /**
   * 리뷰 M1: 다른 파이프라인의 러너 TEMP 라도 숨김이면 새 출력 지정은 없는 id 와 같은 거부다. 예전에는 TEMP 면 판정 없이 통과(204)해 TEMP 한정 존재
   * 오라클이 남았다.
   */
  @Test
  void pipelineSave_hiddenTempOfOtherPipelineAsNewOutput_sameAsMissing() throws Exception {
    long hiddenTemp = dataset(m + "_tmp", "민감");
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> dsl.execute("update dataset set origin_type = 'TEMP' where id = ?", hiddenTemp));
    MockHttpServletResponse temp =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("t1", List.of(sqlStep("s1", hiddenTemp))));
    MockHttpServletResponse missing =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("t2", List.of(sqlStep("s1", MISSING_ID))));
    assertThat(temp.getStatus()).as(temp.getContentAsString()).isEqualTo(403);
    assertSameRejection(missing, temp, hiddenTemp);
  }

  /** 같은 규칙을 PYTHON 스텝(CR2 출력 판정 경로)에도 — 다른 파이프라인의 숨김 TEMP 를 새 출력으로 지정하면 없는 id 와 같은 거부. */
  @Test
  void pythonStep_hiddenTempOfOtherPipelineAsOutput_sameAsMissing() throws Exception {
    long hiddenTemp = dataset(m + "_tmp_py", "민감");
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> dsl.execute("update dataset set origin_type = 'TEMP' where id = ?", hiddenTemp));
    MockHttpServletResponse temp =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("py1", List.of(pythonStep(hiddenTemp))));
    MockHttpServletResponse missing =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("py2", List.of(pythonStep(MISSING_ID))));
    assertThat(temp.getStatus()).as(temp.getContentAsString()).isEqualTo(403);
    assertSameRejection(missing, temp, hiddenTemp);
  }

  private static Map<String, Object> pythonStep(Long outputDatasetId) {
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", "py");
    s.put("scriptType", "PYTHON");
    s.put("scriptContent", "print(1)");
    s.put("outputDatasetId", outputDatasetId);
    s.put("loadStrategy", "REPLACE");
    return s;
  }

  /**
   * WD-21: SQL·PYTHON·API_CALL 입력 id 도 새로 추가한 것만 판정한다 — 숨김·없음 같은 403(예전: 없음은 FK 오류, 숨김은 저장 성공), 기존
   * 입력 재전송은 통과.
   */
  @Test
  void pipelineSave_newHiddenInput_rejectedSameAsMissing_butResentExistingPasses()
      throws Exception {
    MockHttpServletResponse created =
        send(
            post("/api/v1/pipelines"),
            highToken,
            pipelineBody("in1", List.of(sqlStepWithInputs("s1", List.of(hiddenId, visibleId)))));
    assertThat(created.getStatus()).as(created.getContentAsString()).isEqualTo(201);
    long p = json(created).get("id").asLong();
    pipelines.add(p);

    MockHttpServletResponse resend =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("in2", List.of(sqlStepWithInputs("s1", List.of(hiddenId, visibleId)))));
    assertThat(resend.getStatus()).as(resend.getContentAsString()).isEqualTo(200);
    assertThat(step(p, highToken).get("inputDatasetIds").toString())
        .contains(String.valueOf(hiddenId));

    MockHttpServletResponse hidden =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("in3", List.of(sqlStepWithInputs("s1", List.of(hiddenId, hidden2Id)))));
    MockHttpServletResponse missing =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("in3", List.of(sqlStepWithInputs("s1", List.of(hiddenId, MISSING_ID)))));
    assertThat(hidden.getStatus()).isEqualTo(403);
    assertThat(json(hidden).get("code").asText()).isEqualTo("DATASET_SQL_ACCESS_DENIED");
    assertSameRejection(missing, hidden);
    // 양성 대조: 볼 수 있는 새 입력은 통과
    long visible2 = dataset(m + "_visible2", "공개");
    MockHttpServletResponse addVisible =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody(
                "in4", List.of(sqlStepWithInputs("s1", List.of(hiddenId, visibleId, visible2)))));
    assertThat(addVisible.getStatus()).as(addVisible.getContentAsString()).isEqualTo(200);
  }

  /**
   * WD-21 생성 경로(POST): 신규 파이프라인은 "기존 입력"이 없으므로 모든 입력 id 가 새로 지정한 것이다 — 숨김 입력과 없는 입력은 같은 403(존재
   * 은닉)이고, 거부된 생성은 파이프라인을 남기지 않는다. 양성 대조로 볼 수 있는 입력만이면 생성된다.
   */
  @Test
  void pipelineCreate_hiddenInput_rejectedSameAsMissing() throws Exception {
    MockHttpServletResponse hidden =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("cin", List.of(sqlStepWithInputs("s1", List.of(visibleId, hidden2Id)))));
    MockHttpServletResponse missing =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("cin", List.of(sqlStepWithInputs("s1", List.of(visibleId, MISSING_ID)))));
    assertThat(hidden.getStatus()).as(hidden.getContentAsString()).isEqualTo(403);
    assertThat(json(hidden).get("code").asText()).isEqualTo("DATASET_SQL_ACCESS_DENIED");
    assertSameRejection(missing, hidden);
    // 거부된 생성은 파이프라인 행을 남기지 않는다(같은 이름으로 조회해 0건).
    long leftover =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                dsl.fetchOne("select count(*) from pipeline where name = ?", "RN " + m + " cin")
                    .get(0, Long.class));
    assertThat(leftover).isZero();

    MockHttpServletResponse ok =
        send(
            post("/api/v1/pipelines"),
            lowToken,
            pipelineBody("cin-ok", List.of(sqlStepWithInputs("s1", List.of(visibleId)))));
    assertThat(ok.getStatus()).as(ok.getContentAsString()).isEqualTo(201);
    pipelines.add(json(ok).get("id").asLong());
  }

  // ---------------------------------------------------------------- saved query (C1·C2)

  private Map<String, Object> queryBody(String name, Long datasetId, Boolean shared) {
    Map<String, Object> b = new LinkedHashMap<>();
    b.put("name", name);
    b.put("sqlText", "SELECT 1");
    b.put("datasetId", datasetId);
    if (shared != null) {
      b.put("isShared", shared);
    }
    return b;
  }

  /** 소유자가 자격을 잃은 상태를 흉내 낸다 — 숨김 데이터셋을 연결한 low 소유 쿼리를 직접 심는다. */
  private long seedQuery(long owner, long datasetId) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.fetchOne(
                    "insert into saved_query (name, sql_text, dataset_id, is_shared, created_by)"
                        + " values (?, 'SELECT 1', ?, true, ?) returning id",
                    m + "_q",
                    datasetId,
                    owner)
                .get(0, Long.class));
  }

  private JsonNode listItem(String token, long queryId) throws Exception {
    JsonNode content =
        json(send(get("/api/v1/analytics/queries?search=" + m + "&size=50"), token, null))
            .get("content");
    for (JsonNode n : content) {
      if (n.get("id").asLong() == queryId) {
        return n;
      }
    }
    throw new AssertionError("query " + queryId + " not in list: " + content);
  }

  @Test
  void savedQuery_listDetailClone_hideDatasetNameOnly() throws Exception {
    long q = seedQuery(high, hiddenId); // 공유 쿼리
    JsonNode lowItem = listItem(lowToken, q);
    assertThat(lowItem.get("datasetId").asLong()).isEqualTo(hiddenId);
    assertThat(lowItem.get("datasetName").isNull()).isTrue();
    assertThat(listItem(highToken, q).get("datasetName").asText()).isEqualTo("sf_" + m + "_hidden");

    JsonNode lowDetail = json(send(get("/api/v1/analytics/queries/" + q), lowToken, null));
    assertThat(lowDetail.get("datasetId").asLong()).isEqualTo(hiddenId);
    assertThat(lowDetail.get("datasetName").isNull()).isTrue();
    assertThat(
            json(send(get("/api/v1/analytics/queries/" + q), highToken, null))
                .get("datasetName")
                .asText())
        .isEqualTo("sf_" + m + "_hidden");

    JsonNode lowClone =
        json(send(post("/api/v1/analytics/queries/" + q + "/clone"), lowToken, null));
    assertThat(lowClone.get("datasetName").isNull()).isTrue();
  }

  @Test
  void savedQuery_createOrChangeToHidden_sameAsMissing_resendExistingPasses() throws Exception {
    MockHttpServletResponse hidden =
        send(post("/api/v1/analytics/queries"), lowToken, queryBody(m + "_c1", hidden2Id, false));
    MockHttpServletResponse missing =
        send(post("/api/v1/analytics/queries"), lowToken, queryBody(m + "_c2", MISSING_ID, false));
    assertThat(hidden.getStatus()).isEqualTo(404);
    assertSameRejection(missing, hidden);
    // 양성 대조: 볼 수 있는 데이터셋 연결은 생성된다.
    assertThat(
            send(
                    post("/api/v1/analytics/queries"),
                    lowToken,
                    queryBody(m + "_c3", visibleId, false))
                .getStatus())
        .isEqualTo(201);

    // 자격을 잃은 소유자의 재저장 — 같은 datasetId 를 되돌려 보내면 통과, 다른 숨김 id 로 바꾸면 404.
    long q = seedQuery(low, hiddenId);
    MockHttpServletResponse resend =
        send(put("/api/v1/analytics/queries/" + q), lowToken, queryBody(m + "_q2", hiddenId, null));
    assertThat(resend.getStatus()).as(resend.getContentAsString()).isEqualTo(200);
    assertThat(json(resend).get("datasetId").asLong()).isEqualTo(hiddenId);
    MockHttpServletResponse change =
        send(
            put("/api/v1/analytics/queries/" + q), lowToken, queryBody(m + "_q3", hidden2Id, null));
    assertThat(change.getStatus()).isEqualTo(404);
  }

  // ---------------------------------------------------------------- trigger (D1)

  private Map<String, Object> triggerConfig(List<Long> ids, int polling) {
    Map<String, Object> c = new LinkedHashMap<>();
    c.put("datasetIds", ids);
    c.put("pollingIntervalSeconds", polling);
    c.put("debounceSeconds", 0);
    return c;
  }

  private MockHttpServletResponse createTrigger(long p, String token, List<Long> ids)
      throws Exception {
    Map<String, Object> b = new LinkedHashMap<>();
    b.put("name", "rn trigger " + System.nanoTime());
    b.put("triggerType", "DATASET_CHANGE");
    b.put("config", triggerConfig(ids, 60));
    return send(post("/api/v1/pipelines/" + p + "/triggers"), token, b);
  }

  @Test
  void datasetChangeTrigger_newHiddenWatch_rejectedSameAsMissing_resendExistingPasses()
      throws Exception {
    long p = createPipelineAsHigh(null);

    MockHttpServletResponse hidden = createTrigger(p, lowToken, List.of(hidden2Id));
    MockHttpServletResponse missing = createTrigger(p, lowToken, List.of(MISSING_ID));
    assertThat(hidden.getStatus()).isEqualTo(403);
    assertThat(json(hidden).get("code").asText()).isEqualTo("DATASET_SQL_ACCESS_DENIED");
    assertSameRejection(missing, hidden);
    assertThat(createTrigger(p, lowToken, List.of(visibleId)).getStatus()).isEqualTo(201);

    // high 가 숨김 데이터셋 감시 트리거를 만들고, low 가 같은 감시 목록으로 주기만 바꿔 저장 → 통과. 숨김 id 를 추가하면 거부.
    MockHttpServletResponse created = createTrigger(p, highToken, List.of(hiddenId));
    assertThat(created.getStatus()).as(created.getContentAsString()).isEqualTo(201);
    long t = json(created).get("id").asLong();
    Map<String, Object> resend = new LinkedHashMap<>();
    resend.put("name", "rn trigger resend");
    resend.put("config", triggerConfig(List.of(hiddenId), 120));
    MockHttpServletResponse ok =
        send(put("/api/v1/pipelines/" + p + "/triggers/" + t), lowToken, resend);
    assertThat(ok.getStatus()).as(ok.getContentAsString()).isEqualTo(204);
    Map<String, Object> grow = new LinkedHashMap<>();
    grow.put("name", "rn trigger grow");
    grow.put("config", triggerConfig(List.of(hiddenId, hidden2Id), 120));
    assertThat(send(put("/api/v1/pipelines/" + p + "/triggers/" + t), lowToken, grow).getStatus())
        .isEqualTo(403);
  }

  // ---------------------------------------------------------------- graph ingest stale (F1)

  @Test
  void graphIngestStale_excludesHiddenDatasetIds() throws Exception {
    long ontologyId =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                dsl.insertInto(table(name("ontology")))
                    .set(field(name("domain"), String.class), "RN_STALE_" + m)
                    .set(field(name("schema_version"), Integer.class), 3)
                    .returning(field(name("id"), Long.class))
                    .fetchOne()
                    .get(field(name("id"), Long.class)));
    ontologies.add(ontologyId);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> {
          for (long d : List.of(hiddenId, visibleId)) {
            dsl.execute(
                "insert into dataset_ontology (dataset_id, ontology_id) values (?, ?)",
                d,
                ontologyId);
            dsl.execute(
                "insert into dataset_graph_ingest (dataset_id, schema_version_at_ingest,"
                    + " chunk_count, node_count, edge_count, extraction_failures, status)"
                    + " values (?, 1, 1, 1, 1, 0, 'SUCCESS')",
                d);
          }
        });

    List<Long> lowIds = staleIds(lowToken);
    List<Long> highIds = staleIds(highToken);
    assertThat(lowIds).contains(visibleId).doesNotContain(hiddenId);
    assertThat(highIds).contains(hiddenId, visibleId);
  }

  private List<Long> staleIds(String token) throws Exception {
    List<Long> out = new ArrayList<>();
    json(send(get("/api/v1/graph-ingests/stale"), token, null))
        .forEach(n -> out.add(n.get("datasetId").asLong()));
    return out;
  }

  // ---------------------------------------------------------------- WD-1313 설정(aiConfig·apiConfig)
  // 가림

  /** API_CALL 스텝 본문 — URL·직접 입력 인증을 가진 apiConfig. */
  private static Map<String, Object> apiCallStep(
      String name, Long outputDatasetId, List<Long> inputs, String url) {
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", name);
    s.put("scriptType", "API_CALL");
    s.put("outputDatasetId", outputDatasetId);
    if (inputs != null) {
      s.put("inputDatasetIds", inputs);
    }
    s.put("loadStrategy", "REPLACE");
    Map<String, Object> cfg = new LinkedHashMap<>();
    cfg.put("url", url);
    cfg.put("method", "GET");
    // fieldMappings 는 출력 데이터셋 컬럼 검증에 걸리므로(테스트 데이터셋은 컬럼이 없다) 싣지 않는다.
    cfg.put("inlineAuth", Map.of("type", "BEARER", "token", "secret-token"));
    s.put("apiConfig", cfg);
    return s;
  }

  /**
   * 설정을 볼 수 있는 등급이 가린 API_CALL 스텝(출력 visibleId, 입력 hiddenId)을 받은 그대로(apiConfig 포함) 되돌려 저장한 응답 — 가린
   * 등급과 문구를 대조하는 테스트가 함께 쓴다(WD-1445).
   */
  private MockHttpServletResponse putApiStepResentAsHigh(long pipelineId) throws Exception {
    return putApiStepResentAsHigh(pipelineId, config -> {});
  }

  /** 위와 같되 보내기 전에 apiConfig 를 고치는 변형을 받는다 — 되보내기가 아니라 값을 바꿔 보내는 대조용(WD-1454). */
  private MockHttpServletResponse putApiStepResentAsHigh(
      long pipelineId, java.util.function.Consumer<Map<String, Object>> tweakConfig)
      throws Exception {
    return putApiStepResentAsHigh(pipelineId, "REPLACE", tweakConfig);
  }

  /** 위와 같되 적재 방식도 정해 보낸다 — 보이는 스텝의 레거시 적재 방식 대조용(WD-1458). */
  private MockHttpServletResponse putApiStepResentAsHigh(
      long pipelineId,
      String loadStrategy,
      java.util.function.Consumer<Map<String, Object>> tweakConfig)
      throws Exception {
    JsonNode high = step(pipelineId, highToken);
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("id", high.get("id").asLong());
    s.put("name", high.get("name").asText());
    s.put("scriptType", "API_CALL");
    s.put("outputDatasetId", visibleId);
    s.put("inputDatasetIds", List.of(hiddenId));
    s.put("loadStrategy", loadStrategy);
    @SuppressWarnings("unchecked")
    Map<String, Object> config =
        new com.fasterxml.jackson.databind.ObjectMapper()
            .readValue(high.get("apiConfig").toString(), Map.class);
    tweakConfig.accept(config);
    s.put("apiConfig", config);
    return send(put("/api/v1/pipelines/" + pipelineId), highToken, pipelineBody("v2", List.of(s)));
  }

  /** 가린 API_CALL 스텝을 편집기가 하는 그대로(apiConfig=null, id·출력·입력 유지) 되돌려 보내는 스텝 본문. */
  private Map<String, Object> maskedApiStepResent(long pipelineId, List<Long> inputs)
      throws Exception {
    JsonNode got = step(pipelineId, lowToken);
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("id", got.get("id").asLong());
    s.put("name", got.get("name").asText());
    s.put("scriptType", "API_CALL");
    s.put("outputDatasetId", got.get("outputDatasetId").asLong());
    if (inputs != null) {
      s.put("inputDatasetIds", inputs);
    }
    s.put("loadStrategy", "REPLACE");
    s.put("apiConfig", null);
    return s;
  }

  @Test
  void pipelineDetail_lowClearance_masksApiCallConfigOfHiddenInputStep() throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("scriptMasked").asBoolean()).isTrue();
    assertThat(lowStep.get("apiConfig").isNull()).isTrue();
    assertThat(lowStep.get("outputDatasetId").asLong()).isEqualTo(visibleId);
    assertThat(lowStep.get("inputDatasetIds").get(0).asLong()).isEqualTo(hiddenId);
    // 양성 대조: 높은 등급에는 설정이 그대로 보인다.
    JsonNode highStep = step(p, highToken);
    assertThat(highStep.get("scriptMasked").asBoolean()).isFalse();
    assertThat(highStep.get("apiConfig").get("url").asText()).isEqualTo("https://example.com/data");
  }

  @Test
  void pipelineDetail_lowClearance_masksAiClassifyConfigOfHiddenOutputStep() throws Exception {
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", "ai");
    s.put("scriptType", "AI_CLASSIFY");
    s.put("outputDatasetId", hiddenId);
    s.put("inputDatasetIds", List.of(visibleId));
    s.put("loadStrategy", "REPLACE");
    s.put(
        "aiConfig",
        Map.of(
            "prompt", "분류해줘", "outputColumns", List.of(Map.of("name", "label", "type", "TEXT"))));
    long p = createScriptPipelineAsHigh(s);
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("scriptMasked").asBoolean()).isTrue();
    assertThat(lowStep.get("aiConfig").isNull()).isTrue();
    assertThat(lowStep.get("outputDatasetId").asLong()).isEqualTo(hiddenId);
    // 양성 대조
    JsonNode highStep = step(p, highToken);
    assertThat(highStep.get("scriptMasked").asBoolean()).isFalse();
    assertThat(highStep.get("aiConfig").get("prompt").asText()).isEqualTo("분류해줘");
  }

  @Test
  void pipelineDetail_apiCallWithoutDatasets_notMasked() throws Exception {
    long p = createScriptPipelineAsHigh(apiCallStep("api", null, null, "https://example.com/data"));
    JsonNode lowStep = step(p, lowToken);
    assertThat(lowStep.get("scriptMasked").asBoolean()).isFalse();
    assertThat(lowStep.get("apiConfig").get("url").asText()).isEqualTo("https://example.com/data");
  }

  @Test
  void update_maskedApiCallStepUnchanged_keepsStoredConfig() throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    String before = step(p, highToken).get("apiConfig").toString();

    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2 by low", List.of(maskedApiStepResent(p, List.of(hiddenId)))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);

    JsonNode after = step(p, highToken);
    assertThat(after.get("apiConfig").toString()).isEqualTo(before);
    assertThat(after.get("scriptMasked").asBoolean()).isFalse();
  }

  @Test
  void update_maskedApiCallStepWithNewConfig_notRestored() throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    Map<String, Object> s = maskedApiStepResent(p, List.of(hiddenId));
    s.put(
        "apiConfig", apiCallStep("api", null, null, "https://example.com/other").get("apiConfig"));

    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
    // 되채우지 않는다 — 출력이 보이고 API_CALL 입력은 저장 게이트 대상이 아니라 200 으로 저장되며 보낸 url 이 그대로 남는다.
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    String url = step(p, highToken).get("apiConfig").get("url").asText();
    assertThat(url).isEqualTo("https://example.com/other");
  }

  @Test
  void update_maskedApiCallStepInputChanged_rejected() throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));

    // 숨긴 입력을 뺀 채 apiConfig 를 비워 보낸다.
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(maskedApiStepResent(p, null))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("원문을 볼 수 없는 스텝의 출력·입력 데이터셋");
    JsonNode after = step(p, highToken);
    assertThat(after.get("apiConfig").get("url").asText()).isEqualTo("https://example.com/data");
    assertThat(after.get("inputDatasetIds").get(0).asLong()).isEqualTo(hiddenId);
  }

  @Test
  void update_maskedApiCallStepConnectionChanged_rejected() throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));

    // 가린 스텝을 apiConfig 비운 채 다른 API 연결로 바꿔 보낸다 — 되채운 숨은 설정이 그 연결의 baseUrl 로 나가는 경로를 막는다.
    Map<String, Object> s = maskedApiStepResent(p, List.of(hiddenId));
    s.put("apiConnectionId", 987654321L);
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("API 호출 스텝의 API 연결은 바꿀 수 없습니다");
    JsonNode after = step(p, highToken);
    assertThat(after.get("apiConfig").get("url").asText()).isEqualTo("https://example.com/data");
    assertThat(after.get("apiConfig").get("inlineAuth").get("token").asText())
        .isEqualTo("secret-token");
    assertThat(after.get("apiConnectionId").isNull()).isTrue();
  }

  // ---------------------------------------------------------------- WD-1318 바뀌지 않은 AI_CLASSIFY 스텝

  /** AI_CLASSIFY 스텝 본문 — inputColumns 는 싣지 않는다(테스트 데이터셋은 컬럼이 없어 컬럼 존재 검사에 걸린다). */
  private static Map<String, Object> aiClassifyStep(
      String name, Long outputDatasetId, List<Long> inputs, String prompt) {
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("name", name);
    s.put("scriptType", "AI_CLASSIFY");
    s.put("outputDatasetId", outputDatasetId);
    if (inputs != null) {
      s.put("inputDatasetIds", inputs);
    }
    s.put("loadStrategy", "REPLACE");
    s.put("aiConfig", aiConfig(prompt));
    return s;
  }

  /** AI_CLASSIFY aiConfig 본문 — 출력 컬럼은 label(TEXT) 하나. */
  private static Map<String, Object> aiConfig(String prompt) {
    return Map.of(
        "prompt", prompt, "outputColumns", List.of(Map.of("name", "label", "type", "TEXT")));
  }

  /**
   * 낮은 등급이 받은 AI_CLASSIFY 스텝을 편집기가 하는 그대로(id·이름·출력 유지, aiConfig=null — 가린 스텝이면 서버가 되채운다) 되돌려 보내는 스텝
   * 본문. 경계 테스트는 여기서 바꿀 필드만 덮어쓴다.
   */
  private Map<String, Object> maskedAiStepResent(long pipelineId, List<Long> inputs)
      throws Exception {
    JsonNode got = step(pipelineId, lowToken);
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("id", got.get("id").asLong());
    s.put("name", got.get("name").asText());
    s.put("scriptType", "AI_CLASSIFY");
    s.put("outputDatasetId", got.get("outputDatasetId").asLong());
    if (inputs != null) {
      s.put("inputDatasetIds", inputs);
    }
    s.put("loadStrategy", "REPLACE");
    s.put("aiConfig", null);
    return s;
  }

  /** 낮은 등급이 가린 AI_CLASSIFY 스텝(숨은 입력)을 그대로 두고 다른 스텝만 고쳐 저장해도 입력 게이트에 막히지 않는다. */
  @Test
  void update_maskedAiClassifyHiddenInputStepUnchanged_otherStepEdited_savesAndKeepsConfig()
      throws Exception {
    withSelfHostedAiPolicy(this::unchangedMaskedAiStepSaves);
  }

  /** 던질 수 있는 테스트 본문(WD-1318 경계 테스트 공용). */
  @FunctionalInterface
  private interface ThrowingBody {
    void run() throws Exception;
  }

  /**
   * 민감 입력을 가진 AI_CLASSIFY 를 만들 수 있도록 분류 공급자를 자체 호스팅으로 선언하고 본문을 돌린 뒤, CHAT·CLASSIFY 슬롯을 시작 때 값 그대로
   * 되돌린다(AI 정책 — 테스트가 테넌트 설정을 남기지 않게).
   */
  private void withSelfHostedAiPolicy(ThrowingBody body) throws Exception {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    String chatKey = AiCredentialSlot.CHAT.key();
    String classifyKey = AiCredentialSlot.CLASSIFY.key();
    Optional<String> prevChat = tenantSettings.findValue(chatKey);
    Optional<String> prevClassify = tenantSettings.findValue(classifyKey);
    tenantSettings.delete(classifyKey);
    tenantSettings.upsert(
        chatKey,
        "{\"v\":1,\"agentType\":\"opencode\",\"payload\":{\"providerId\":\"corp\","
            + "\"baseURL\":\"http://10.0.0.5/v1\",\"hosting\":\"SELF_HOSTED\"},\"secret\":{}}",
        null);
    try {
      body.run();
    } finally {
      TenantContext.set(DEFAULT_TEST_TENANT_ID); // MockMvc 요청이 컨텍스트를 비웠을 수 있다
      tenantSettings.delete(chatKey);
      tenantSettings.delete(classifyKey);
      if (prevChat.isPresent()) {
        tenantSettings.upsert(chatKey, prevChat.get(), null);
      }
      if (prevClassify.isPresent()) {
        tenantSettings.upsert(classifyKey, prevClassify.get(), null);
      }
    }
  }

  private void unchangedMaskedAiStepSaves() throws Exception {
    long p = createHiddenAiPipelineAsHigh();

    // 전제: 낮은 등급에는 ① 이 가려져 있다.
    JsonNode lowDetail = json(send(get("/api/v1/pipelines/" + p), lowToken, null));
    JsonNode lowStep = lowDetail.get("steps").get(0);
    assertThat(lowStep.get("scriptMasked").asBoolean()).isTrue();
    assertThat(lowStep.get("aiConfig").isNull()).isTrue();
    JsonNode low2 = lowDetail.get("steps").get(1);
    assertThat(low2.get("scriptMasked").asBoolean()).isFalse();

    // ② 만 고친다(URL 변경) — ① 은 가린 채 그대로 되돌려 보낸다.
    Map<String, Object> second = apiCallStep("api2", null, null, "https://example.com/y");
    second.put("id", low2.get("id").asLong());
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2 by low", List.of(maskedAiStepResent(p, List.of(hiddenId)), second)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);

    JsonNode after = json(send(get("/api/v1/pipelines/" + p), highToken, null)).get("steps");
    assertThat(after.get(0).get("aiConfig").get("prompt").asText()).isEqualTo("분류해줘");
    assertThat(after.get(0).get("inputDatasetIds").get(0).asLong()).isEqualTo(hiddenId);
    assertThat(after.get(1).get("apiConfig").get("url").asText())
        .isEqualTo("https://example.com/y");
  }

  /** 높은 등급이 hidden 입력 AI_CLASSIFY(①)+API_CALL(②) 파이프라인을 만들고 id 를 돌려준다. */
  private long createHiddenAiPipelineAsHigh() throws Exception {
    MockHttpServletResponse c =
        send(
            post("/api/v1/pipelines"),
            highToken,
            pipelineBody(
                "v1",
                List.of(
                    aiClassifyStep("ai", visibleId, List.of(hiddenId), "분류해줘"),
                    apiCallStep("api2", null, null, "https://example.com/x"))));
    assertThat(c.getStatus()).as(c.getContentAsString()).isEqualTo(201);
    long p = json(c).get("id").asLong();
    pipelines.add(p);
    return p;
  }

  /** 가린 스텝이라도 aiConfig 를 바꿔 보내면 바뀐 스텝이라 입력 게이트에 여전히 막힌다. */
  @Test
  void update_hiddenInputAiClassifyStepWithChangedPrompt_stillRejected() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("aiConfig", aiConfig("다른 프롬프트"));
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
          assertThat(step(p, highToken).get("aiConfig").get("prompt").asText()).isEqualTo("분류해줘");
        });
  }

  /**
   * 가린 스텝에 편집자가 짐작한 aiConfig 를 직접 보내면 되채운 스텝이 아니라 예외를 받지 않는다 — 짐작이 저장본과 맞아도 403 이라, 맞으면 200·틀리면 403
   * 으로 숨은 aiConfig 를 맞혀 보는 오라클이 되지 않는다(WD-1318 리뷰 ①). 출력까지 바꿔도 물론 403 이다(최종 리뷰 I-1).
   */
  @Test
  void update_hiddenInputAiClassifyStepGuessedConfigResent_stillRejected() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          // 만들 때와 같은(짐작이 맞은) aiConfig 전체 — null 이 아니라 되채움 경로를 타지 않는다.
          s.put("aiConfig", aiConfig("분류해줘"));
          MockHttpServletResponse same =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(same.getStatus()).as(same.getContentAsString()).isEqualTo(403);

          long otherVisible = dataset(m + "_visible_out2", "공개");
          s.put("outputDatasetId", otherVisible);
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v3", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
          assertThat(step(p, highToken).get("outputDatasetId").asLong()).isEqualTo(visibleId);
        });
  }

  /** 가린 스텝을 aiConfig 없이 되돌려 보내도 적재 방식을 바꾸면 바뀐 스텝이라 입력 게이트에 막힌다(WD-1318 리뷰 ②). */
  @Test
  void update_maskedAiClassifyStepLoadStrategyChanged_stillRejected() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("loadStrategy", "APPEND");
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
          assertThat(step(p, highToken).get("loadStrategy").asText()).isEqualTo("REPLACE");
        });
  }

  /**
   * 저장본의 적재 방식이 해석 불가 레거시 값이면 실행기는 그것을 추가(APPEND)로 돌린다 — REPLACE 로 보내면 교체로 바뀌므로 바뀐 스텝이라 막혀야 한다
   * (WD-1318 리뷰 후속, WD-1450 에서 「해석 불가 = 실행기 해석(APPEND)」 로 판정 기준을 바꿨다).
   */
  @Test
  void update_maskedAiClassifyStepLegacyLoadStrategyResentAsReplace_stillRejected()
      throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "LEGACY");
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("loadStrategy", "REPLACE");
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
          assertThat(step(p, highToken).get("loadStrategy").asText()).isEqualTo("LEGACY");
        });
  }

  /**
   * 저장값이 해석 불가(upsert)인 가린 AI 스텝을 받은 그대로 되돌려 보내면 실행 동작(APPEND)이 같아 저장된다 — 값은 APPEND 로 정규화(WD-1450).
   */
  @Test
  void update_maskedAiClassifyStepLegacyLoadStrategyResentAsIs_saves() throws Exception {
    assertMaskedLegacyRoundTripSaves("upsert");
  }

  /** 저장값이 해석 불가(upsert)인 가린 AI 스텝을 화면이 보여 주는 실행기 해석값(APPEND)으로 보내도 저장된다(WD-1450). */
  @Test
  void update_maskedAiClassifyStepLegacyLoadStrategyResentAsAppend_saves() throws Exception {
    assertMaskedLegacyRoundTripSaves("APPEND");
  }

  /** 저장값 upsert 인 가린 AI 스텝을 requested 로 보낸 저장이 200 이고 저장값이 APPEND 가 되는지 확인한다(WD-1450). */
  private void assertMaskedLegacyRoundTripSaves(String requested) throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("loadStrategy", requested);
          JsonNode low2 = stepAt(p, lowToken, 1);
          Map<String, Object> second = apiCallStep("api2", null, null, "https://example.com/y");
          second.put("id", low2.get("id").asLong());
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s, second)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
          assertThat(step(p, highToken).get("loadStrategy").asText()).isEqualTo("APPEND");
        });
  }

  /** 저장값 upsert 인 가린 AI 스텝을 두 번 연속 저장해도 두 번 다 200 이다 — 정규화된 APPEND 가 다음 저장에도 같다(WD-1450 최종 리뷰). */
  @Test
  void update_maskedAiClassifyStepLegacyLoadStrategySavedTwice_bothSave() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
          String requested = "upsert";
          for (int round = 0; round < 2; round++) {
            Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
            s.put("loadStrategy", requested);
            JsonNode low2 = stepAt(p, lowToken, 1);
            Map<String, Object> second = apiCallStep("api2", null, null, "https://example.com/y");
            second.put("id", low2.get("id").asLong());
            MockHttpServletResponse r =
                send(
                    put("/api/v1/pipelines/" + p),
                    lowToken,
                    pipelineBody("v2", List.of(s, second)));
            assertThat(r.getStatus()).as("round " + round + ": " + r.getContentAsString()).isEqualTo(200);
            // 첫 저장 뒤 저장값은 APPEND 로 정규화돼 있어 화면이 보여 주는 값(APPEND)을 보내는 두 번째 저장도 통과해야 한다.
            requested = "APPEND";
          }
          assertThat(step(p, highToken).get("loadStrategy").asText()).isEqualTo("APPEND");
        });
  }

  /** 저장값 upsert 인 가린 AI 스텝에 저장값과 다른 해석 불가 오타를 보내면 400 「알 수 없는 로드 전략」이다(WD-1450 최종 리뷰). */
  @Test
  void update_maskedAiClassifyStepLegacyLoadStrategyTypo_rejectedAsUnknown() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("loadStrategy", "upsrt");
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
          assertThat(r.getContentAsString()).contains("알 수 없는 로드 전략");
          assertThat(step(p, highToken).get("loadStrategy").asText()).isEqualTo("upsert");
        });
  }

  /**
   * 저장본이 MERGE 면 비SQL 스텝이라 러너가 실행을 거부해 돌지 않는다 — APPEND 로 보내면 숨은 입력을 읽게 되므로 바뀐 스텝이라 막혀야 한다(WD-1318
   * 리뷰 후속).
   */
  @Test
  void update_maskedAiClassifyStepStoredMergeResentAsAppend_stillRejected() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "MERGE");
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("loadStrategy", "APPEND");
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
          assertThat(step(p, highToken).get("loadStrategy").asText()).isEqualTo("MERGE");
        });
  }

  /** 저장본이 소문자 레거시 "append" 면 APPEND 와 같은 값이다(대소문자 무시) — APPEND 로 되돌려 보낸 가린 스텝은 「바뀌지 않음」이라 저장된다. */
  @Test
  void update_maskedAiClassifyStepStoredLowercaseAppendResentAsAppend_saves() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "append");
          Map<String, Object> s = maskedAiStepResent(p, List.of(hiddenId));
          s.put("loadStrategy", "APPEND");
          JsonNode low2 = stepAt(p, lowToken, 1);
          Map<String, Object> second = apiCallStep("api2", null, null, "https://example.com/y");
          second.put("id", low2.get("id").asLong());
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s, second)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
          assertThat(step(p, highToken).get("aiConfig").get("prompt").asText()).isEqualTo("분류해줘");
        });
  }

  /** 기존 스텝의 저장된 적재 방식을 DB 에서 바로 바꾼다 — API 로는 만들 수 없는 레거시 값을 재현한다. */
  private void setStoredLoadStrategy(long stepId, String loadStrategy) {
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set load_strategy = ? where id = ?", loadStrategy, stepId));
  }

  /**
   * 출력이 그 스텝 자신의 러너 TEMP 로 고정된 가린 스텝을 낮은 등급 편집자가 웹처럼 해석된 출력 id 그대로 되돌려 보내도 「바뀌지 않음」이다 — 요청 출력이 null
   * 로 정규화돼도 저장본의 outputAutoGenerated 가 true 라 같은 출력으로 본다(WD-222).
   */
  @Test
  void update_maskedAiClassifyStepOutputPinnedToOwnTemp_resentWithTempId_saves() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          long stepId = step(p, highToken).get("id").asLong();
          TenantRlsTestSupport.runInTenantTransaction(
              fixtureTransactionTemplate,
              DEFAULT_TEST_TENANT_ID,
              () ->
                  dsl.execute(
                      "update dataset set origin_type = 'TEMP', source_pipeline_step_id = ?"
                          + " where id = ?",
                      stepId,
                      visibleId));
          assertThat(step(p, highToken).get("outputAutoGenerated").asBoolean()).isTrue();
          JsonNode low2 = stepAt(p, lowToken, 1);
          Map<String, Object> second = apiCallStep("api2", null, null, "https://example.com/y");
          second.put("id", low2.get("id").asLong());
          MockHttpServletResponse r =
              send(
                  put("/api/v1/pipelines/" + p),
                  lowToken,
                  pipelineBody(
                      "v2 by low", List.of(maskedAiStepResent(p, List.of(hiddenId)), second)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
          assertThat(step(p, highToken).get("aiConfig").get("prompt").asText()).isEqualTo("분류해줘");
        });
  }

  /** 가려지지 않은 스텝에 숨은 입력을 더해 보내면 입력 집합이 바뀐 스텝이라 막힌다. */
  @Test
  void update_aiClassifyStepHiddenInputAdded_stillRejected() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          MockHttpServletResponse c =
              send(
                  post("/api/v1/pipelines"),
                  highToken,
                  pipelineBody(
                      "v1", List.of(aiClassifyStep("ai", visibleId, List.of(visibleId), "분류해줘"))));
          assertThat(c.getStatus()).as(c.getContentAsString()).isEqualTo(201);
          long p = json(c).get("id").asLong();
          pipelines.add(p);

          // 가려지지 않은 스텝이라 aiConfig 를 받은 그대로 다시 보낸다.
          Map<String, Object> s = maskedAiStepResent(p, List.of(visibleId, hiddenId));
          s.put("aiConfig", aiConfig("분류해줘"));
          MockHttpServletResponse r =
              send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(s)));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
          JsonNode after = step(p, highToken).get("inputDatasetIds");
          assertThat(after).hasSize(1);
          assertThat(after.get(0).asLong()).isEqualTo(visibleId);
        });
  }

  /** id 없는 새 AI_CLASSIFY 스텝이 숨은 입력을 쓰면(① 은 가린 채 그대로) 새 스텝이라 막힌다. */
  @Test
  void update_newAiClassifyStepWithHiddenInput_stillRejected() throws Exception {
    withSelfHostedAiPolicy(
        () -> {
          long p = createHiddenAiPipelineAsHigh();
          JsonNode low2 = json(send(get("/api/v1/pipelines/" + p), lowToken, null)).get("steps");
          Map<String, Object> second = apiCallStep("api2", null, null, "https://example.com/x");
          second.put("id", low2.get(1).get("id").asLong());
          MockHttpServletResponse r =
              send(
                  put("/api/v1/pipelines/" + p),
                  lowToken,
                  pipelineBody(
                      "v2",
                      List.of(
                          maskedAiStepResent(p, List.of(hiddenId)),
                          second,
                          aiClassifyStep("ai-new", null, List.of(hiddenId), "분류해줘"))));
          assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
        });
  }

  // ---------------------------------------------------------------- WD-1313 리뷰 후속: 명시 입력 없는
  // AI_CLASSIFY

  /**
   * 숨긴 출력을 내는 SQL 스텝 src 와, 명시 입력 없이 src 에 의존하는 AI_CLASSIFY 스텝 ai(보이는 출력) — 러너는 ai 의 입력을 src 의 출력으로
   * 푼다.
   */
  private long createDependentAiPipelineAsHigh() throws Exception {
    Map<String, Object> src = sqlStep("src", hiddenId);
    Map<String, Object> ai = new LinkedHashMap<>();
    ai.put("name", "ai");
    ai.put("scriptType", "AI_CLASSIFY");
    ai.put("outputDatasetId", visibleId);
    ai.put("dependsOnStepNames", List.of("src"));
    ai.put("loadStrategy", "REPLACE");
    ai.put(
        "aiConfig",
        Map.of(
            "prompt",
            "숨은 분류 기준",
            "outputColumns",
            List.of(Map.of("name", "label", "type", "TEXT"))));
    MockHttpServletResponse r =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(src, ai)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(201);
    long id = json(r).get("id").asLong();
    pipelines.add(id);
    return id;
  }

  private JsonNode stepAt(long pipelineId, String token, int index) throws Exception {
    return json(send(get("/api/v1/pipelines/" + pipelineId), token, null)).get("steps").get(index);
  }

  /** 낮은 등급 편집기가 하듯 두 가린 스텝을 비운 채 되돌려 보내는 본문 — ai 의 의존은 {@code aiDepends} 로 정한다. */
  private List<Map<String, Object>> maskedDependentStepsResent(long p, List<String> aiDepends)
      throws Exception {
    JsonNode src = stepAt(p, lowToken, 0);
    JsonNode ai = stepAt(p, lowToken, 1);
    Map<String, Object> s1 = new LinkedHashMap<>();
    s1.put("id", src.get("id").asLong());
    s1.put("name", "src");
    s1.put("scriptType", "SQL");
    s1.put("scriptContent", null);
    s1.put("outputDatasetId", hiddenId);
    s1.put("loadStrategy", "REPLACE");
    Map<String, Object> s2 = new LinkedHashMap<>();
    s2.put("id", ai.get("id").asLong());
    s2.put("name", "ai");
    s2.put("scriptType", "AI_CLASSIFY");
    s2.put("outputDatasetId", visibleId);
    s2.put("dependsOnStepNames", aiDepends);
    s2.put("loadStrategy", "REPLACE");
    s2.put("aiConfig", null);
    return List.of(s1, s2);
  }

  @Test
  void pipelineDetail_lowClearance_masksAiClassifyReadingHiddenDependencyOutput() throws Exception {
    long p = createDependentAiPipelineAsHigh();
    JsonNode lowAi = stepAt(p, lowToken, 1);
    assertThat(lowAi.get("scriptMasked").asBoolean()).isTrue();
    assertThat(lowAi.get("aiConfig").isNull()).isTrue();
    assertThat(lowAi.toString()).doesNotContain("숨은 분류 기준");
    // 양성 대조: 높은 등급에는 설정이 보인다.
    JsonNode highAi = stepAt(p, highToken, 1);
    assertThat(highAi.get("scriptMasked").asBoolean()).isFalse();
    assertThat(highAi.get("aiConfig").get("prompt").asText()).isEqualTo("숨은 분류 기준");
  }

  @Test
  void update_maskedDependentAiClassifyUnchanged_keepsStoredConfig() throws Exception {
    long p = createDependentAiPipelineAsHigh();
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", maskedDependentStepsResent(p, List.of("src"))));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(stepAt(p, highToken, 1).get("aiConfig").get("prompt").asText())
        .isEqualTo("숨은 분류 기준");
  }

  @Test
  void update_maskedDependentAiClassifyDependencyChanged_rejected() throws Exception {
    long p = createDependentAiPipelineAsHigh();
    // 의존을 끊어(다른 데이터로 돌리려는 첫걸음) 가린 프롬프트를 되채우게 하는 저장 — 판정 근거가 바뀌었으니 거부한다.
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", maskedDependentStepsResent(p, List.of())));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("AI 분류 스텝의 의존 스텝과 그 출력은 바꿀 수 없습니다");
    JsonNode after = stepAt(p, highToken, 1);
    assertThat(after.get("dependsOnStepNames").get(0).asText()).isEqualTo("src");
    assertThat(after.get("aiConfig").get("prompt").asText()).isEqualTo("숨은 분류 기준");
  }

  /**
   * 의존 이름을 다른 스텝에 옮겨 붙이는 저장도 거부한다(WD-1313 리뷰 후속) — 러너는 의존을 이름으로 풀므로, 숨긴 출력의 src 를 x 로 바꾸고 보이는 출력의
   * other 에 src 이름을 주면 ai 의 의존 이름 집합은 그대로여도 숨은 프롬프트가 other 의 데이터에 돈다.
   */
  @Test
  void update_maskedDependentAiClassifyDependencyNameSwapped_rejected() throws Exception {
    Map<String, Object> other = sqlStep("other", visibleId);
    Map<String, Object> src = sqlStep("src", hiddenId);
    Map<String, Object> ai = new LinkedHashMap<>();
    ai.put("name", "ai");
    ai.put("scriptType", "AI_CLASSIFY");
    ai.put("outputDatasetId", hidden2Id);
    ai.put("dependsOnStepNames", List.of("src"));
    ai.put("loadStrategy", "REPLACE");
    ai.put(
        "aiConfig",
        Map.of(
            "prompt",
            "숨은 분류 기준",
            "outputColumns",
            List.of(Map.of("name", "label", "type", "TEXT"))));
    MockHttpServletResponse created =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(src, other, ai)));
    assertThat(created.getStatus()).as(created.getContentAsString()).isEqualTo(201);
    long p = json(created).get("id").asLong();
    pipelines.add(p);

    JsonNode lowSteps = json(send(get("/api/v1/pipelines/" + p), lowToken, null)).get("steps");
    List<Map<String, Object>> resent = new java.util.ArrayList<>();
    for (JsonNode st : lowSteps) {
      Map<String, Object> m2 = new LinkedHashMap<>();
      m2.put("id", st.get("id").asLong());
      String name = st.get("name").asText();
      // 이름 맞바꾸기: src → x, other → src.
      m2.put("name", "src".equals(name) ? "x" : "other".equals(name) ? "src" : name);
      m2.put("scriptType", st.get("scriptType").asText());
      m2.put("outputDatasetId", st.get("outputDatasetId").asLong());
      m2.put("loadStrategy", "REPLACE");
      if ("ai".equals(name)) {
        m2.put("dependsOnStepNames", List.of("src"));
        m2.put("aiConfig", null);
      } else {
        m2.put(
            "scriptContent",
            st.get("scriptContent").isNull() ? null : st.get("scriptContent").asText());
      }
      resent.add(m2);
    }
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", resent));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("AI 분류 스텝의 의존 스텝과 그 출력은 바꿀 수 없습니다");
  }

  @Test
  void update_maskedDependentAiClassifyDependencyRenamedAndReplacedByNewStep_rejected()
      throws Exception {
    // 의존 src 의 출력이 「자동 생성」(이 스텝의 러너 TEMP)이면 출력을 비워 보내도 같은 출력으로 본다 — 그래서 출력 비교만으로는 못 막는다.
    // 숨김 데이터셋을 src 의 러너 TEMP 로 만들어(source_pipeline_step_id) 실행 뒤 상태를 재현한다.
    long p = createAutoOutputDependentAiPipelineAsHigh();
    JsonNode src = stepAt(p, lowToken, 0);
    JsonNode ai = stepAt(p, lowToken, 1);
    // 원래 의존 src 는 id 그대로 이름만 x 로 바꾸고, id 없는 새 SQL 스텝(출력 자동 생성)에 src 이름을 붙인다(PR #1652 리뷰) —
    // 새 스텝은 id 로 이미 짝지어진 저장 src 와 짝지어지지 않아 다른 스텝이다. 거부하지 않으면 숨은 프롬프트가 새 스텝 데이터에 돈다.
    Map<String, Object> renamed = new LinkedHashMap<>();
    renamed.put("id", src.get("id").asLong());
    renamed.put("name", "x");
    renamed.put("scriptType", "SQL");
    renamed.put(
        "scriptContent",
        src.get("scriptContent").isNull() ? null : src.get("scriptContent").asText());
    renamed.put("outputDatasetId", null);
    renamed.put("loadStrategy", "REPLACE");
    Map<String, Object> impostor = sqlStep("src", null);
    Map<String, Object> aiResent = new LinkedHashMap<>();
    aiResent.put("id", ai.get("id").asLong());
    aiResent.put("name", "ai");
    aiResent.put("scriptType", "AI_CLASSIFY");
    aiResent.put("outputDatasetId", visibleId);
    aiResent.put("dependsOnStepNames", List.of("src"));
    aiResent.put("loadStrategy", "REPLACE");
    aiResent.put("aiConfig", null);
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(renamed, impostor, aiResent)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("AI 분류 스텝의 의존 스텝과 그 출력은 바꿀 수 없습니다");
    JsonNode after = stepAt(p, highToken, 1);
    assertThat(after.get("dependsOnStepNames").get(0).asText()).isEqualTo("src");
    assertThat(after.get("aiConfig").get("prompt").asText()).isEqualTo("숨은 분류 기준");
  }

  /**
   * 의존 src 의 출력이 「자동 생성」(src 의 러너 TEMP = 숨김 데이터셋)인 src → ai(AI_CLASSIFY) 파이프라인 — 실행 뒤 상태를 재현한다. 자동
   * 생성 출력은 출력을 비워 보내도 같은 출력으로 보므로, 출력 비교만으로는 의존 스텝의 바뀜을 못 막는 경우를 시험한다.
   */
  private long createAutoOutputDependentAiPipelineAsHigh() throws Exception {
    long p = createDependentAiPipelineAsHigh();
    long srcId = stepAt(p, highToken, 0).get("id").asLong();
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update dataset set source_pipeline_step_id = ? where id = ?", srcId, hiddenId));
    assertThat(stepAt(p, highToken, 0).get("outputAutoGenerated").asBoolean()).isTrue();
    assertThat(stepAt(p, lowToken, 1).get("scriptMasked").asBoolean()).isTrue();
    return p;
  }

  @Test
  void update_maskedDependentAiClassifyDependencyScriptChanged_rejected() throws Exception {
    long p = createAutoOutputDependentAiPipelineAsHigh();
    JsonNode src = stepAt(p, lowToken, 0);
    JsonNode ai = stepAt(p, lowToken, 1);
    // 같은 id·이름·자동 생성 출력(비워 보냄)인 채 src 의 스크립트만 바꾼다 — 출력 데이터가 바뀌어 숨은 프롬프트가 다른 데이터에 돈다.
    Map<String, Object> srcResent = sqlStep("src", null);
    srcResent.put("id", src.get("id").asLong());
    srcResent.put("scriptContent", "SELECT 'attacker' AS code");
    Map<String, Object> aiResent = new LinkedHashMap<>();
    aiResent.put("id", ai.get("id").asLong());
    aiResent.put("name", "ai");
    aiResent.put("scriptType", "AI_CLASSIFY");
    aiResent.put("outputDatasetId", visibleId);
    aiResent.put("dependsOnStepNames", List.of("src"));
    aiResent.put("loadStrategy", "REPLACE");
    aiResent.put("aiConfig", null);
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(srcResent, aiResent)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("AI 분류 스텝의 의존 스텝과 그 출력은 바꿀 수 없습니다");
    assertThat(stepAt(p, highToken, 0).get("scriptContent").asText())
        .isEqualTo("SELECT * FROM {{#1}}");
  }

  /**
   * base → src({{#1}} 로 base 를 읽음, 출력 자동 생성) → ai(AI_CLASSIFY, 출력 숨김이라 가림, src 에 의존) — 의존 스텝 src 는
   * 낮은 등급도 볼 수 있다. 앞에 스텝을 끼울 때 원문의 {{#N}} 재번호가 의존 비교에 맞게 다뤄지는지 본다.
   */
  private long createVisibleDependencyMaskedAiPipelineAsHigh() throws Exception {
    Map<String, Object> base = sqlStep("base", visibleId);
    Map<String, Object> src = sqlStep("src", null);
    Map<String, Object> ai = new LinkedHashMap<>();
    ai.put("name", "ai");
    ai.put("scriptType", "AI_CLASSIFY");
    ai.put("outputDatasetId", hidden2Id);
    ai.put("dependsOnStepNames", List.of("src"));
    ai.put("loadStrategy", "REPLACE");
    ai.put(
        "aiConfig",
        Map.of(
            "prompt",
            "숨은 분류 기준",
            "outputColumns",
            List.of(Map.of("name", "label", "type", "TEXT"))));
    MockHttpServletResponse r =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(base, src, ai)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(201);
    long id = json(r).get("id").asLong();
    pipelines.add(id);
    assertThat(stepAt(id, lowToken, 1).get("scriptMasked").asBoolean()).isFalse();
    assertThat(stepAt(id, lowToken, 2).get("scriptMasked").asBoolean()).isTrue();
    return id;
  }

  /** 맨 앞에 새 스텝 pre 를 끼우고 base·src 원문을 {@code srcScript} 로, ai 는 가린 채 되돌려 보내는 저장. */
  private MockHttpServletResponse insertStepBeforeDependency(long p, String srcScript)
      throws Exception {
    JsonNode base = stepAt(p, lowToken, 0);
    JsonNode src = stepAt(p, lowToken, 1);
    JsonNode ai = stepAt(p, lowToken, 2);
    Map<String, Object> pre = sqlStep("pre", null);
    pre.put("scriptContent", "SELECT 'pre' AS code");
    Map<String, Object> baseResent = sqlStep("base", visibleId);
    baseResent.put("id", base.get("id").asLong());
    baseResent.put("scriptContent", "SELECT * FROM {{#2}}"); // 웹 편집기처럼 새 위치로 다시 매김
    Map<String, Object> srcResent = sqlStep("src", null);
    srcResent.put("id", src.get("id").asLong());
    srcResent.put("scriptContent", srcScript);
    Map<String, Object> aiResent = new LinkedHashMap<>();
    aiResent.put("id", ai.get("id").asLong());
    aiResent.put("name", "ai");
    aiResent.put("scriptType", "AI_CLASSIFY");
    aiResent.put("outputDatasetId", hidden2Id);
    aiResent.put("dependsOnStepNames", List.of("src"));
    aiResent.put("loadStrategy", "REPLACE");
    aiResent.put("aiConfig", null);
    return send(
        put("/api/v1/pipelines/" + p),
        lowToken,
        pipelineBody("v2", List.of(pre, baseResent, srcResent, aiResent)));
  }

  @Test
  void update_stepInsertedBeforeDependencyWithRenumberedScript_keepsMaskedAiConfig()
      throws Exception {
    long p = createVisibleDependencyMaskedAiPipelineAsHigh();
    // 정상 편집: 끼운 스텝 때문에 src 가 읽던 base 가 2번이 되어 웹이 {{#1}} → {{#2}} 로 다시 매긴다 — 같은 데이터를 읽으므로 막지 않는다.
    MockHttpServletResponse r = insertStepBeforeDependency(p, "SELECT * FROM {{#2}}");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(stepAt(p, highToken, 3).get("aiConfig").get("prompt").asText())
        .isEqualTo("숨은 분류 기준");
  }

  @Test
  void update_stepInsertedBeforeDependencyWithStaleReference_rejected() throws Exception {
    long p = createVisibleDependencyMaskedAiPipelineAsHigh();
    // 옛 번호 {{#1}} 을 그대로 두면 src 가 끼운 pre 의 데이터를 읽게 된다 — 숨은 프롬프트가 다른 데이터에 돌므로 거부(PR #1652 리뷰).
    MockHttpServletResponse r = insertStepBeforeDependency(p, "SELECT * FROM {{#1}}");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("AI 분류 스텝의 의존 스텝과 그 출력은 바꿀 수 없습니다");
  }

  @Test
  void update_maskedDependencyResentWithBlankScript_keepsStoredConfig() throws Exception {
    long p = createAutoOutputDependentAiPipelineAsHigh();
    JsonNode src = stepAt(p, lowToken, 0);
    JsonNode ai = stepAt(p, lowToken, 1);
    // 가린 의존 src 를 빈 문자열로 되돌려 보내도(되채움 후보와 같은 기준) 되돌려 보내기로 본다.
    Map<String, Object> srcResent = sqlStep("src", null);
    srcResent.put("id", src.get("id").asLong());
    srcResent.put("scriptContent", "");
    srcResent.put("outputDatasetId", hiddenId);
    Map<String, Object> aiResent = new LinkedHashMap<>();
    aiResent.put("id", ai.get("id").asLong());
    aiResent.put("name", "ai");
    aiResent.put("scriptType", "AI_CLASSIFY");
    aiResent.put("outputDatasetId", visibleId);
    aiResent.put("dependsOnStepNames", List.of("src"));
    aiResent.put("loadStrategy", "REPLACE");
    aiResent.put("aiConfig", null);
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(srcResent, aiResent)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(stepAt(p, highToken, 0).get("scriptContent").asText())
        .isEqualTo("SELECT * FROM {{#1}}");
    assertThat(stepAt(p, highToken, 1).get("aiConfig").get("prompt").asText())
        .isEqualTo("숨은 분류 기준");
  }

  // ---------------------------------------------------------------- WD-1316: 가린 스텝의 로드 전략

  private static final String INCREMENTAL_SQL =
      "SELECT * FROM {{#1}} WHERE updated_at > {{last_run_at}}";
  private static final String LOAD_STRATEGY_CHANGE_CLAUSE = "원문을 볼 수 없는 스텝의 로드 전략은 바꿀 수 없습니다";
  private static final String MASKED_INVALID_CLAUSE = "원문을 볼 수 없는 스텝의 스크립트가 지금 저장 규칙을 통과하지 못합니다";

  /** 숨긴 출력에 증분 SQL(APPEND)을 가진 가린 스텝 파이프라인을 높은 등급으로 만든다 — 낮은 등급에는 원문이 가려진다. */
  private long createIncrementalAppendPipelineAsHigh() throws Exception {
    Map<String, Object> s = sqlStep("s1", hiddenId);
    s.put("scriptContent", INCREMENTAL_SQL);
    s.put("loadStrategy", "APPEND");
    return createScriptPipelineAsHigh(s);
  }

  /** 파이프라인 첫 스텝의 저장 로드 전략을 DB 에서 직접 읽는다. */
  private String storedLoadStrategy(long pipelineId) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        (Supplier<String>)
            () ->
                dsl.fetchValue(
                        "select load_strategy from pipeline_step where pipeline_id = ? order by"
                            + " step_order limit 1",
                        pipelineId)
                    .toString());
  }

  private MockHttpServletResponse putAsLow(long p, Map<String, Object> step) throws Exception {
    return send(put("/api/v1/pipelines/" + p), lowToken, pipelineBody("v2", List.of(step)));
  }

  @Test
  void update_maskedStepLoadStrategyChangedToReplace_rejectedWithoutIncrementalClue()
      throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("loadStrategy", "REPLACE");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains(LOAD_STRATEGY_CHANGE_CLAUSE)
        .doesNotContain("last_run_at")
        .doesNotContain("REPLACE 와 함께");
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
    assertThat(storedScript(p)).isEqualTo(INCREMENTAL_SQL);
  }

  @Test
  void update_maskedStepLoadStrategyChangedToMerge_rejectedWithoutPkClue() throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("loadStrategy", "MERGE");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains(LOAD_STRATEGY_CHANGE_CLAUSE)
        .doesNotContain("PK")
        .doesNotContain("SELECT 스텝에만");
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_maskedStepLoadStrategyUnchanged_saves() throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("loadStrategy", "APPEND");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
    assertThat(storedScript(p)).isEqualTo(INCREMENTAL_SQL);
  }

  @Test
  void update_maskedStepLoadStrategyOmittedButStoredAppend_rejected() throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    s.remove("loadStrategy");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("받은 loadStrategy 를 그대로 보내세요");
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_maskedStepStoredLowercaseAppendResentAsIs_saves() throws Exception {
    // WD-1316 리뷰: 화면은 선택을 잠그고 받은 값(레거시 소문자 append)을 그대로 돌려보낸다 — 그래도 저장돼야 한다.
    long p = createIncrementalAppendPipelineAsHigh();
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "append");
    s.put("loadStrategy", "append");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_maskedStepStoredLowercaseAppendResentAsAppend_saves() throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "append");
    s.put("loadStrategy", "APPEND");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_maskedStepStoredUnparseableLegacyStrategyResentAsIs_savesAsReplace()
      throws Exception {
    // WD-1316 리뷰 후속: 저장값이 세 전략 어느 것도 아닌 레거시 문자열(upsert)이어도, 받은 그대로 돌려보낸 저장은 막히지 않는다 —
    // 러너와 같게 REPLACE 로 보고 정규화해 저장한다.
    long p = createPipelineAsHigh(hiddenId);
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", "upsert");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("REPLACE");
  }

  @Test
  void update_maskedStepStoredUnparseableLegacyStrategyResentAsReplace_saves() throws Exception {
    // 화면은 해석 불가 저장값을 러너처럼 REPLACE 로 보여 REPLACE 로 보낸다 — 실제 동작이 같으므로 바꾸기로 보지 않는다.
    long p = createPipelineAsHigh(hiddenId);
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", "REPLACE");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("REPLACE");
  }

  @Test
  void update_maskedStepStoredUnparseableLegacyStrategyChanged_stillRejected() throws Exception {
    // 실제 동작이 달라지는 값(APPEND)으로 바꿔 보내면 해석 불가 레거시여도 바꾸기 거부 문구로 막힌다.
    long p = createPipelineAsHigh(hiddenId);
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", "APPEND");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("받은 loadStrategy 를 그대로 보내세요");
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
  }

  @Test
  void update_visibleStepUnparseableLegacyStrategy_stillRejected() throws Exception {
    // 원문을 볼 수 있는 편집자는 선택을 바꿀 수 있으므로 해석 불가 값은 그대로 거부한다(완화는 되채운 가린 스텝만).
    long p = createPipelineAsHigh(hiddenId);
    JsonNode high = step(p, highToken);
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("scriptContent", high.get("scriptContent").asText());
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", "upsert");
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), highToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("알 수 없는 로드 전략입니다");
  }

  @Test
  void update_maskedStepTypoStrategyNotStoredValue_rejectedAsUnknown() throws Exception {
    // WD-1316 리뷰 후속: 완화는 저장된 레거시 값을 그대로 돌려보낸 왕복만이다. 저장값(REPLACE)과 다른 해석 불가 문자열(오타)은
    // 러너 해석이 같아도 받지 않고 보통 스텝처럼 거부한다 — 오타가 REPLACE 로 조용히 저장되지 않게.
    long p = createPipelineAsHigh(hiddenId);
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("loadStrategy", "APPNED");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("알 수 없는 로드 전략입니다");
    assertThat(storedLoadStrategy(p)).isEqualTo("REPLACE");
  }

  @Test
  void update_maskedPythonStepStoredUnparseableLegacyStrategyResentAsIs_savesAsAppend()
      throws Exception {
    // WD-1316 리뷰 후속: 운영 PYTHON 러너는 원문이 REPLACE 일 때만 맞바꾸므로 해석 불가 값(upsert)은 추가로 돈다. 받은 그대로 돌려보낸
    // 저장은 그 동작과 같은 APPEND 로 정규화한다(REPLACE 로 저장하면 다음 실행부터 쌓인 출력이 지워진다).
    long p = createMaskedPythonPipelineAsHigh();
    Map<String, Object> s = maskedPythonStepResent(p);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", "upsert");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_maskedPythonStepStoredUnparseableLegacyStrategyChangedToReplace_stillRejected()
      throws Exception {
    // 같은 PYTHON 스텝을 REPLACE 로 보내면 실제 동작(추가 → 교체)이 바뀌므로 바꾸기 거부 문구로 막힌다.
    long p = createMaskedPythonPipelineAsHigh();
    Map<String, Object> s = maskedPythonStepResent(p);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", "REPLACE");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("받은 loadStrategy 를 그대로 보내세요");
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
  }

  /**
   * 가린 PYTHON 스텝 파이프라인을 높은 등급으로 만든다 — 숨긴 출력은 PYTHON 저장 게이트가 따로 막으므로(403) 출력은 보이고 입력이 숨겨진 스텝으로 만든 뒤
   * DB 에서 유형·원문을 PYTHON 으로 바꾼다(update_maskedPythonStepRestoredButBlocked_rejectedWithoutReason 과 같은
   * 방식).
   */
  private long createMaskedPythonPipelineAsHigh() throws Exception {
    Map<String, Object> created = sqlStep("s1", visibleId);
    created.put("inputDatasetIds", List.of(hiddenId));
    MockHttpServletResponse c =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(created)));
    assertThat(c.getStatus()).as(c.getContentAsString()).isEqualTo(201);
    long p = json(c).get("id").asLong();
    pipelines.add(p);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set script_type = 'PYTHON', script_content = ?"
                    + " where pipeline_id = ?",
                "print('[]')",
                p));
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    return p;
  }

  /** 낮은 등급이 받은 가린 PYTHON 스텝을 원문 없이 그대로 되돌려 보낼 요청. */
  private Map<String, Object> maskedPythonStepResent(long p) throws Exception {
    Map<String, Object> s = maskedStepResent(p, null);
    s.put("scriptType", "PYTHON");
    s.put("inputDatasetIds", List.of(hiddenId));
    return s;
  }

  /** 가린 API_CALL 파이프라인(저장 로드 전략 REPLACE)을 높은 등급으로 만든다. */
  private long createMaskedApiCallPipelineAsHigh() throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    return p;
  }

  @Test
  void update_maskedApiCallStepLowercaseResendOfStoredValue_storesStoredValueNotNewLowercase()
      throws Exception {
    // WD-1316 리뷰: 저장값(REPLACE)과 대소문자만 다른 새 값 "replace" 는 받아도 비표준 값으로 저장하지 않는다(WD-1327 정규화 저장).
    long p = createMaskedApiCallPipelineAsHigh();
    Map<String, Object> s = maskedApiStepResent(p, List.of(hiddenId));
    s.put("loadStrategy", "replace");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("REPLACE");
  }

  @Test
  void update_maskedApiCallStepLowercaseDifferentFromStored_savedAsStandardName() throws Exception {
    // 가린 API_CALL 스텝의 로드 전략은 변경 검사 대상이 아니다(단서가 없다). 소문자 값은 일반 스텝과 같이 대소문자 무시로
    // 해석해(WD-1327) 표준 이름으로 저장한다 — 비표준 값이 새로 저장되지 않는다(WD-1316 리뷰, 손 머지에서 WD-1327 규칙에 맞춤).
    long p = createMaskedApiCallPipelineAsHigh();
    Map<String, Object> s = maskedApiStepResent(p, List.of(hiddenId));
    s.put("loadStrategy", "append");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_maskedApiCallStepLegacyLowercaseStoredRoundTrip_normalizesToStandardName()
      throws Exception {
    // 레거시 소문자 저장값을 그대로 왕복하는 저장은 계속 통과하고, 값은 표준 이름으로 바로잡힌다(WD-1327 정규화 저장).
    long p = createMaskedApiCallPipelineAsHigh();
    setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "append");
    Map<String, Object> s = maskedApiStepResent(p, List.of(hiddenId));
    s.put("loadStrategy", "append");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_highClearanceChangesLoadStrategyOfSameStep_saves() throws Exception {
    // 양성 대조: 원문을 볼 수 있는 등급은 로드 전략을 바꿀 수 있다.
    long p = createPipelineAsHigh(hiddenId);
    JsonNode got = step(p, highToken);
    assertThat(got.get("scriptMasked").asBoolean()).isFalse();
    Map<String, Object> s = sqlStep(got.get("name").asText(), hiddenId);
    s.put("id", got.get("id").asLong());
    s.put("scriptContent", got.get("scriptContent").asText());
    s.put("loadStrategy", "APPEND");
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), highToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_highClearanceIncrementalToReplace_stillGetsDetailedMessage() throws Exception {
    // 대조: 문구 치환은 원문을 못 보는 편집자에게만 걸린다.
    long p = createIncrementalAppendPipelineAsHigh();
    JsonNode got = step(p, highToken);
    Map<String, Object> s = sqlStep(got.get("name").asText(), hiddenId);
    s.put("id", got.get("id").asLong());
    s.put("scriptContent", got.get("scriptContent").asText());
    s.put("loadStrategy", "REPLACE");
    MockHttpServletResponse r =
        send(put("/api/v1/pipelines/" + p), highToken, pipelineBody("v2", List.of(s)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("{{last_run_at}} 은 REPLACE 와 함께 쓸 수 없습니다");
  }

  /** 증분 가린 스텝의 저장 로드 전략을 레거시 값으로 바꿔 두고 주어진 값으로 되돌려 보낸다(WD-1450). */
  private MockHttpServletResponse resendMaskedIncrementalStoredUpsertAs(long p, String requested)
      throws Exception {
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "upsert");
    s.put("loadStrategy", requested);
    return putAsLow(p, s);
  }

  @Test
  void update_maskedIncrementalStepStoredUpsertResentAsIs_saves() throws Exception {
    // WD-1450: 저장값 upsert 는 러너가 REPLACE 로 해석한다 — 받은 그대로 돌려보낸 저장이 증분+REPLACE 검사에 막히면 안 된다.
    long p = createIncrementalAppendPipelineAsHigh();
    MockHttpServletResponse r = resendMaskedIncrementalStoredUpsertAs(p, "upsert");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    // 저장값은 정규화하지 않고 레거시 문자열 그대로 둔다 — 정규화하면 다음 저장부터 다시 막힌다(WD-1450).
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
    assertThat(storedScript(p)).isEqualTo(INCREMENTAL_SQL);
  }

  /** 같은 편집자가 두 번 연속 저장해도 두 번 다 200 이고 저장값이 레거시 문자열 그대로다(WD-1450 최종 리뷰). */
  @Test
  void update_maskedIncrementalStepStoredUpsertSavedTwice_bothSaveAndKeepStoredValue()
      throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    MockHttpServletResponse first = resendMaskedIncrementalStoredUpsertAs(p, "upsert");
    assertThat(first.getStatus()).as(first.getContentAsString()).isEqualTo(200);
    Map<String, Object> again = maskedStepResent(p, null);
    again.put("loadStrategy", "upsert");
    MockHttpServletResponse second = putAsLow(p, again);
    assertThat(second.getStatus()).as(second.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
    assertThat(storedScript(p)).isEqualTo(INCREMENTAL_SQL);
  }

  /**
   * 원문을 가린 증분 SQL 스텝의 저장값 upsert 를 화면이 보여 주는 실행기 해석값 REPLACE 로 보내도 저장되는지 본다(WD-1450).
   *
   * <p>실행기는 해석 불가 SQL 값을 REPLACE 로 돌리므로 실행 동작이 바뀌지 않는 저장이다. 저장값은 정규화하지 않고 upsert 로
   * 남아야 한다 — REPLACE 로 바꿔 두면 다음 저장이 증분+REPLACE 검사에 막힌다.
   */
  @Test
  void update_maskedIncrementalStepStoredUpsertResentAsReplace_saves() throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    MockHttpServletResponse r = resendMaskedIncrementalStoredUpsertAs(p, "REPLACE");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    // WD-1450: 저장값 upsert 는 실행기 해석(REPLACE)이 같아 그대로 둔다 — REPLACE 로 바꿔 저장하면 다음 저장이 막힌다.
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
  }

  /**
   * 원문을 가린 증분 SQL 스텝의 저장값 upsert 를 APPEND 로 바꿔 보내면 지금처럼 거부되는지 본다(WD-1450).
   *
   * <p>실행기 해석(REPLACE)과 다른 값이라 실행 동작이 바뀌는 저장이므로 「원문을 볼 수 없는 스텝의 로드 전략은 바꿀 수 없습니다」로
   * 막혀야 하고, 거부 문구에 증분 단서({@code last_run_at})가 없어 가린 원문의 성격을 드러내지 않아야 한다.
   */
  @Test
  void update_maskedIncrementalStepStoredUpsertChangedToAppend_rejectedWithoutIncrementalClue()
      throws Exception {
    long p = createIncrementalAppendPipelineAsHigh();
    MockHttpServletResponse r = resendMaskedIncrementalStoredUpsertAs(p, "APPEND");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains(LOAD_STRATEGY_CHANGE_CLAUSE)
        .doesNotContain("last_run_at");
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
  }

  @Test
  void update_maskedStepStoredReplaceWithIncremental_unchangedResend_rejectedWithoutClue()
      throws Exception {
    long p = createPipelineAsHigh(hiddenId);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set script_content = ?, load_strategy = 'REPLACE'"
                    + " where pipeline_id = ?",
                INCREMENTAL_SQL,
                p));
    MockHttpServletResponse r = putAsLow(p, maskedStepResent(p, null));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains(MASKED_INVALID_CLAUSE)
        .doesNotContain("last_run_at");
  }

  @Test
  void
      update_maskedApiCallStepStoredMappingToMissingColumn_unchangedResend_rejectedWithoutColumnClue()
          throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set api_config = api_config ||"
                    + " '{\"fieldMappings\":[{\"sourceField\":\"a\",\"targetColumn\":\"secret_marker_col\"}]}'::jsonb"
                    + " where pipeline_id = ?",
                p));
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    MockHttpServletResponse r = putAsLow(p, maskedApiStepResent(p, List.of(hiddenId)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains(MASKED_INVALID_CLAUSE)
        .doesNotContain("secret_marker_col");

    // 대조: 설정을 볼 수 있는 등급이 그대로 보내면 컬럼 이름이 담긴 상세 문구를 받는다.
    MockHttpServletResponse hr = putApiStepResentAsHigh(p);
    assertThat(hr.getStatus()).as(hr.getContentAsString()).isEqualTo(400);
    assertThat(hr.getContentAsString()).contains("출력 데이터셋에 없는 컬럼입니다: secret_marker_col");
  }

  @Test
  void update_maskedApiCallStepStoredDuplicateMapping_unchangedResend_rejectedWithoutColumnClue()
      throws Exception {
    // WD-1316 최종 리뷰: 이미 잘못(대상 컬럼 중복) 저장된 가린 API_CALL 설정을 그대로 보내도 중복 컬럼 이름이 문구에 실리지 않는다.
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set api_config = api_config ||"
                    + " '{\"fieldMappings\":[{\"sourceField\":\"a\",\"targetColumn\":\"secret_dup_col\"},"
                    + "{\"sourceField\":\"b\",\"targetColumn\":\"secret_dup_col\"}]}'::jsonb"
                    + " where pipeline_id = ?",
                p));
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    MockHttpServletResponse r = putAsLow(p, maskedApiStepResent(p, List.of(hiddenId)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString())
        .contains(MASKED_INVALID_CLAUSE)
        .doesNotContain("secret_dup_col");
  }

  @Test
  void update_maskedApiCallStepStoredInvalidPageSize_unchangedResend_succeedsWithoutConfigClue()
      throws Exception {
    // WD-1445 → WD-1454: 이미 잘못(pageSize 0) 저장된 가린 API_CALL 설정을 그대로 보내는 저장은 재저장 예외로 통과한다 — 막으면 가린
    // 등급이 설명만 고쳐도 저장할 수 없다. 통과해도 응답에 원문 단서(페이지 크기 안내 문구)가 실리지 않는다.
    long p =
        createMaskedApiPipelineWithStoredConfig(
            "{\"pagination\":{\"type\":\"OFFSET\",\"pageSize\":0}}");
    MockHttpServletResponse r = putAsLow(p, maskedApiStepResent(p, List.of(hiddenId)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(r.getContentAsString()).doesNotContain("페이지 크기");
  }

  @Test
  void
      update_maskedApiCallStepStoredOutOfRangeResponseLimit_unchangedResend_rejectedWithoutConfigClue()
          throws Exception {
    // WD-1445: 실행도 안 되는 값(0 — 101~2047 은 옛 실행 가능 값이라 재저장 예외로 통과)으로 저장된 가린 API_CALL 설정을 그대로 보내도 응답
    // 크기 한도 안내 문구가 실리지 않는다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"maxResponseSizeMb\":0}");
    MockHttpServletResponse r = putAsLow(p, maskedApiStepResent(p, List.of(hiddenId)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains(MASKED_INVALID_CLAUSE).doesNotContain("응답 크기 한도");
  }

  @Test
  void update_maskedApiCallStepDirectPagination_sameOrDifferentFromStored_sameResponse()
      throws Exception {
    // WD-1454 리뷰 ①: 가린 스텝에 편집자가 apiConfig 를 직접 보내면(되채움 아님) 저장본과 같아도 재저장 예외를 주지 않는다 — 같으면 200·
    // 다르면 400 으로 갈리면 숨은 pagination 을 맞혀 보는 오라클이 된다. 같은 값·다른 값 모두 같은 400 이다.
    long p =
        createMaskedApiPipelineWithStoredConfig(
            "{\"pagination\":{\"type\":\"OFFSET\",\"pageSize\":0}}");
    JsonNode stored = step(p, highToken).get("apiConfig");
    MockHttpServletResponse same = putMaskedApiWithDirectConfig(p, stored, 0);
    MockHttpServletResponse different = putMaskedApiWithDirectConfig(p, stored, -5);
    assertThat(same.getStatus()).as(same.getContentAsString()).isEqualTo(400);
    assertThat(different.getStatus()).as(different.getContentAsString()).isEqualTo(400);
    assertThat(same.getContentAsString()).contains("페이지 크기는 1~10000 사이의 정수여야 합니다");
    assertThat(different.getContentAsString()).contains("페이지 크기는 1~10000 사이의 정수여야 합니다");
  }

  /** 낮은 등급이 가린 API_CALL 스텝에 저장 설정을 직접 실어(pageSize 만 바꿔) 보내는 저장(WD-1454). */
  private MockHttpServletResponse putMaskedApiWithDirectConfig(
      long pipelineId, JsonNode storedConfig, int pageSize) throws Exception {
    Map<String, Object> s = maskedApiStepResent(pipelineId, List.of(hiddenId));
    @SuppressWarnings("unchecked")
    Map<String, Object> config =
        new com.fasterxml.jackson.databind.ObjectMapper()
            .readValue(storedConfig.toString(), Map.class);
    @SuppressWarnings("unchecked")
    Map<String, Object> pagination = (Map<String, Object>) config.get("pagination");
    pagination.put("pageSize", pageSize);
    s.put("apiConfig", config);
    return putAsLow(pipelineId, s);
  }

  @Test
  void update_maskedApiCallStepDirectMaxResponseSize_sameOrDifferentFromStored_sameResponse()
      throws Exception {
    // WD-1456: 가린 스텝에 편집자가 apiConfig 를 직접 보내면(되채움 아님) 저장본과 같은 응답 크기 한도여도 재저장 예외를 주지 않는다 —
    // 같으면 200·다르면 400 으로 갈리면 숨은 한도 값을 맞혀 보는 오라클이 된다. 저장본 500(옛 실행 가능 값)과 같은 값·다른 값 모두 같은 400 이다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"maxResponseSizeMb\":500}");
    JsonNode stored = step(p, highToken).get("apiConfig");
    MockHttpServletResponse same =
        putMaskedApiWithDirectConfigValue(p, stored, "maxResponseSizeMb", 500);
    MockHttpServletResponse different =
        putMaskedApiWithDirectConfigValue(p, stored, "maxResponseSizeMb", 600);
    assertThat(same.getStatus()).as(same.getContentAsString()).isEqualTo(400);
    assertThat(different.getStatus()).as(different.getContentAsString()).isEqualTo(400);
    // 응답 본문은 timestamp 가 달라 통째로 비교할 수 없다 — 안내 문구(message)가 같은지 본다.
    assertThat(json(same).get("message").asText())
        .isEqualTo(json(different).get("message").asText())
        .contains("응답 크기 한도는 1~100MB 사이의 정수여야 합니다");
  }

  /**
   * 낮은 등급이 가린 API_CALL 스텝에 저장 설정을 직접 실어(최상위 키 하나만 바꿔) 보내는 저장(WD-1456) — 응답 크기 한도·HTTP 메서드처럼 되채움이 아닌
   * 직접 전송을 같은 모양으로 만든다.
   */
  private MockHttpServletResponse putMaskedApiWithDirectConfigValue(
      long pipelineId, JsonNode storedConfig, String key, Object value) throws Exception {
    Map<String, Object> s = maskedApiStepResent(pipelineId, List.of(hiddenId));
    @SuppressWarnings("unchecked")
    Map<String, Object> config = om.readValue(storedConfig.toString(), Map.class);
    config.put(key, value);
    s.put("apiConfig", config);
    return putAsLow(pipelineId, s);
  }

  @Test
  void update_maskedApiCallStepDirectHttpMethod_sameOrDifferentFromStored_sameResponse()
      throws Exception {
    // WD-1456: 가린 스텝에 편집자가 apiConfig 를 직접 보내면(되채움 아님) 저장본과 같은 HTTP 메서드여도 재저장 예외를 주지 않는다 —
    // 같으면 200·다르면 400 으로 갈리면 숨은 메서드를 맞혀 보는 오라클이 된다. 저장본 PROPFIND 와 같은 값·다른 값(MKCOL) 모두 400 이다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"method\":\"PROPFIND\"}");
    JsonNode stored = step(p, highToken).get("apiConfig");
    MockHttpServletResponse same =
        putMaskedApiWithDirectConfigValue(p, stored, "method", "PROPFIND");
    MockHttpServletResponse different =
        putMaskedApiWithDirectConfigValue(p, stored, "method", "MKCOL");
    assertThat(same.getStatus()).as(same.getContentAsString()).isEqualTo(400);
    assertThat(different.getStatus()).as(different.getContentAsString()).isEqualTo(400);
    // 안내 문구는 보낸 메서드 이름을 되비추므로(보낸 쪽이 아는 값) 그 이름만 같은 자리표시자로 바꿔 두 문구가 같은지 본다.
    String sameMessage = json(same).get("message").asText();
    String differentMessage = json(different).get("message").asText();
    assertThat(sameMessage).contains("지원하지 않는 HTTP 메서드입니다: PROPFIND");
    assertThat(differentMessage).contains("지원하지 않는 HTTP 메서드입니다: MKCOL");
    assertThat(sameMessage.replace("PROPFIND", "<m>"))
        .isEqualTo(differentMessage.replace("MKCOL", "<m>"));
  }

  @Test
  void update_visibleApiCallStepSameMaxResponseSize_highUser_resaveStillPasses() throws Exception {
    // WD-1456 대조: 설정을 볼 수 있는 등급이 저장본(옛 실행 가능 값 500MB)을 받은 그대로 되보내면 재저장 예외로 통과한다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"maxResponseSizeMb\":500}");
    MockHttpServletResponse hr = putApiStepResentAsHigh(p);
    assertThat(hr.getStatus()).as(hr.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_maskedApiCallStepStoredMaxResponseSize_unchangedResend_succeeds() throws Exception {
    // WD-1456: 되채운 경로(apiConfig=null 로 되보내 서버가 저장본을 채움)는 저장본 500MB 가 그대로여도 재저장 예외로 통과한다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"maxResponseSizeMb\":500}");
    MockHttpServletResponse r = putAsLow(p, maskedApiStepResent(p, List.of(hiddenId)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_visibleApiCallStepSameHttpMethod_highUser_resaveStillPasses() throws Exception {
    // WD-1456 대조: 설정을 볼 수 있는 등급이 저장본(PROPFIND)을 받은 그대로 되보내면 재저장 예외로 통과한다 — 막으면 설명만 고쳐도 저장할 수 없다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"method\":\"PROPFIND\"}");
    MockHttpServletResponse hr = putApiStepResentAsHigh(p);
    assertThat(hr.getStatus()).as(hr.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_maskedApiCallStepStoredHttpMethod_unchangedResend_succeedsWithoutMethodClue()
      throws Exception {
    // WD-1456: 되채운 경로(apiConfig=null 로 되보내 서버가 저장본을 채움)는 저장본 PROPFIND 가 그대로여도 재저장 예외로 통과하고,
    // 응답에 숨은 메서드 이름이 실리지 않는다.
    long p = createMaskedApiPipelineWithStoredConfig("{\"method\":\"PROPFIND\"}");
    MockHttpServletResponse r = putAsLow(p, maskedApiStepResent(p, List.of(hiddenId)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(r.getContentAsString()).doesNotContain("PROPFIND");
  }

  @Test
  @SuppressWarnings("unchecked")
  void update_visibleApiCallStepInvalidPageSize_highUser_keepsDetailedMessage() throws Exception {
    // WD-1445 대조(WD-1454 로 되보내기는 통과하므로 값을 다른 범위 밖 값으로 바꿔 보낸다): 설정을 볼 수 있는 등급이 바뀐 범위 밖 값을 보내면
    // 상세 문구를 받는다.
    long p =
        createMaskedApiPipelineWithStoredConfig(
            "{\"pagination\":{\"type\":\"OFFSET\",\"pageSize\":0}}");
    MockHttpServletResponse hr =
        putApiStepResentAsHigh(
            p, config -> ((Map<String, Object>) config.get("pagination")).put("pageSize", -5));
    assertThat(hr.getStatus()).as(hr.getContentAsString()).isEqualTo(400);
    assertThat(hr.getContentAsString()).contains("페이지 크기는 1~10000 사이의 정수여야 합니다");
  }

  /**
   * WD-1467: 연결을 쓰면서 저장 설정({@code storedConfig})이 비었거나 차 있는 API_CALL 파이프라인(출력 visibleId, 입력 hiddenId)을 만든다.
   * {@code withScript} 가 true 면 script_content 를 채워 낮은 등급 조회에서 가려지게 하고(가린 스텝 — 설정이 {} 여도 원문이 있어 가려진다),
   * false 이고 설정이 {}(또는 낡은 inlineAuth 뿐)이면 가릴 내용이 없는 스텝이 되어 낮은 등급에게도 그대로 보인다(설정이 차 있으면 여전히
   * 가려진다). API 연결 행은 이 클래스에 연결 픽스처가 없어 DB 로 직접 넣는다.
   */
  private long createConnectionApiPipeline(String storedConfig, boolean withScript)
      throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    String connName = "conn_" + m + "_" + System.nanoTime();
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> {
          long connId =
              dsl.fetchOne(
                      "insert into api_connection (name, auth_type, auth_config, base_url,"
                          + " created_by, tenant_id) values (?, 'BEARER', 'x',"
                          + " 'https://example.com', ?, ?) returning id",
                      connName,
                      creator,
                      DEFAULT_TEST_TENANT_ID)
                  .get(0, Long.class);
          connections.add(connId);
          // 한 시험이 파이프라인을 둘 만들 수 있어 이름 중복(409)을 피하도록 이름에 연결 번호를 붙인다.
          dsl.execute("update pipeline set name = name || ? where id = ?", " c" + connId, p);
          dsl.execute(
              "update pipeline_step set api_connection_id = ?, api_config = ?::jsonb,"
                  + " script_content = ? where pipeline_id = ?",
              connId,
              storedConfig,
              withScript ? "-- 숨은 메모" : null,
              p);
        });
    return p;
  }

  /** WD-1467: 위 픽스처가 만든 연결 번호(스텝에 저장된 값). */
  private long storedConnectionId(long p) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.fetchOne("select api_connection_id from pipeline_step where pipeline_id = ?", p)
                .get(0, Long.class));
  }

  /**
   * WD-1467: {@code token} 등급이 조회에서 받은 스텝(id·이름·출력·입력)에 연결 번호와 {@code config} 를 실어 보낸 저장. config 가 null 이면
   * 편집기의 되채움 경로, {@code withId} 가 false 면 id 를 빼고 이름만 보내는(되채움을 거치지 않는) 경로다.
   */
  private MockHttpServletResponse putConnectionStep(
      long p, String token, boolean withId, Map<String, Object> config) throws Exception {
    JsonNode got = step(p, token);
    Map<String, Object> s = new LinkedHashMap<>();
    if (withId) {
      s.put("id", got.get("id").asLong());
    }
    s.put("name", got.get("name").asText());
    s.put("scriptType", "API_CALL");
    s.put("outputDatasetId", visibleId);
    s.put("inputDatasetIds", List.of(hiddenId));
    s.put("loadStrategy", "REPLACE");
    s.put("apiConnectionId", storedConnectionId(p));
    s.put("apiConfig", config);
    return send(put("/api/v1/pipelines/" + p), token, pipelineBody("v2", List.of(s)));
  }

  @Test
  void update_maskedEmptyConnectionStep_directEmptyConfig_sameResponseAsFilled() throws Exception {
    // WD-1467: 가린 스텝에 연결과 되채움을 거치지 않는 빈 설정을 직접 보내면 저장본이 비었든 차 있든 같은 400 이다 — 빈 설정 재저장
    // 예외가 직접 전송에도 열려 있으면 200/400 차이로 숨은 설정이 비었는지 드러난다.
    long empty = createConnectionApiPipeline("{}", true);
    long filled =
        createConnectionApiPipeline(
            "{\"url\":\"https://example.com/x\",\"method\":\"GET\"}", false);
    assertThat(step(empty, lowToken).get("scriptMasked").asBoolean()).isTrue();
    assertThat(step(filled, lowToken).get("scriptMasked").asBoolean()).isTrue();
    Map<String, Object> inline = Map.of("inlineAuth", Map.of("type", "BEARER", "token", "x"));
    for (boolean withId : new boolean[] {true, false}) {
      MockHttpServletResponse a = putConnectionStep(empty, lowToken, withId, inline);
      MockHttpServletResponse b = putConnectionStep(filled, lowToken, withId, inline);
      assertThat(a.getStatus()).as(a.getContentAsString()).isEqualTo(400);
      assertThat(b.getStatus()).as(b.getContentAsString()).isEqualTo(400);
      assertThat(json(a).get("message").asText())
          .isEqualTo(json(b).get("message").asText())
          .contains("API 호출 설정(apiConfig)이 필요합니다");
    }
  }

  @Test
  void update_maskedEmptyConnectionStep_restoredResend_succeeds() throws Exception {
    // WD-1467: 되채움 경로(낮은 등급이 id 로 apiConfig=null 을 되보냄)는 저장본이 빈 설정이어도 재저장 예외로 통과한다.
    long p = createConnectionApiPipeline("{}", true);
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    MockHttpServletResponse r = putConnectionStep(p, lowToken, true, null);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_emptyConnectionStep_highUser_unchangedResend_succeeds() throws Exception {
    // WD-1467 대조: 설정을 볼 수 있는 등급이 빈 설정을 받은 그대로 되보내면 통과한다 — 막으면 설명만 고쳐도 저장할 수 없다.
    long p = createConnectionApiPipeline("{}", true);
    assertThat(step(p, highToken).get("scriptMasked").asBoolean()).isFalse();
    MockHttpServletResponse r = putConnectionStep(p, highToken, true, Map.of());
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_unmaskedEmptyConnectionStep_lowUser_unchangedResend_succeeds() throws Exception {
    // WD-1467 회귀 방지: 가릴 내용이 없어 낮은 등급에게도 그대로 보이는 빈 설정 스텝은 받은 그대로 되보내면 통과한다.
    long p = createConnectionApiPipeline("{}", false);
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isFalse();
    MockHttpServletResponse r = putConnectionStep(p, lowToken, true, Map.of());
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  @Test
  void update_unmaskedInlineAuthOnlyConnectionStep_lowUser_nameOnlyResend_succeeds()
      throws Exception {
    // WD-1467 리뷰(/code-review): 예전 버전이 연결 스텝에 inlineAuth 만 남긴 행은 조회가 낡은 inlineAuth 를 빼고 판정해 낮은 등급에게도
    // {} 로 그대로 보인다. 그 값을 이름만으로(AI 도구 경로 — 되채움 없음) 되보낸 저장은 예전처럼 통과해야 한다 — 저장 판정이 원본(inlineAuth
    // 있음)으로 가림을 보면 400 이 되는 회귀.
    long p =
        createConnectionApiPipeline(
            "{\"inlineAuth\":{\"type\":\"BEARER\",\"token\":\"old\"}}", false);
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isFalse();
    MockHttpServletResponse r = putConnectionStep(p, lowToken, false, Map.of());
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  /** WD-1445: 가린 API_CALL 스텝 파이프라인을 만들고 저장본 api_config 에 잘못된 조각을 jsonb 로 더한다. */
  private long createMaskedApiPipelineWithStoredConfig(String configJson) throws Exception {
    long p =
        createScriptPipelineAsHigh(
            apiCallStep("api", visibleId, List.of(hiddenId), "https://example.com/data"));
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set api_config = api_config || ?::jsonb"
                    + " where pipeline_id = ?",
                configJson,
                p));
    assertThat(step(p, lowToken).get("scriptMasked").asBoolean()).isTrue();
    return p;
  }

  /**
   * WD-1458: 저장값이 해석 불가(upsert)인 가린 API_CALL 스텝을 받은 그대로 되돌려 보내면
   * SQL·PYTHON(WD-1316)·AI_CLASSIFY(WD-1450)처럼 저장된다 — 실행기 해석(APPEND)과 같은 동작이라 바뀐 스텝이 아니고, 막으면 원문을 못
   * 보는 편집자는 이 파이프라인을 영영 저장할 수 없다.
   */
  @Test
  void update_maskedApiCallStepLegacyLoadStrategyResentAsIs_saves() throws Exception {
    assertMaskedApiLegacyRoundTripSaves("upsert");
  }

  /** WD-1458: 저장값이 해석 불가(upsert)인 가린 API_CALL 스텝을 화면이 보여 주는 실행기 해석값(APPEND)으로 보내도 저장된다. */
  @Test
  void update_maskedApiCallStepLegacyLoadStrategyResentAsAppend_saves() throws Exception {
    assertMaskedApiLegacyRoundTripSaves("APPEND");
  }

  /** 저장값 upsert 인 가린 API_CALL 스텝을 requested 로 보낸 저장이 200 이고 저장값이 APPEND 로 정규화되는지 확인한다(WD-1458). */
  private void assertMaskedApiLegacyRoundTripSaves(String requested) throws Exception {
    long p = createMaskedApiCallPipelineAsHigh();
    setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
    MockHttpServletResponse r = resendMaskedApiAs(p, requested);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  /** 가린 API_CALL 스텝을 편집기가 하는 그대로 되돌려 보내되 로드 전략만 requested 로 보낸다(WD-1458). */
  private MockHttpServletResponse resendMaskedApiAs(long p, String requested) throws Exception {
    Map<String, Object> s = maskedApiStepResent(p, List.of(hiddenId));
    s.put("loadStrategy", requested);
    return putAsLow(p, s);
  }

  /** WD-1458: 저장값 upsert 인 가린 API_CALL 스텝에 저장값과 다른 해석 불가 오타를 보내면 400 「알 수 없는 로드 전략」이고 저장값은 그대로다. */
  @Test
  void update_maskedApiCallStepLegacyLoadStrategyTypo_rejectedAsUnknown() throws Exception {
    long p = createMaskedApiCallPipelineAsHigh();
    setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
    MockHttpServletResponse r = resendMaskedApiAs(p, "upsrt");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("알 수 없는 로드 전략");
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
  }

  /** WD-1458: 저장값 upsert 인 가린 API_CALL 스텝을 두 번 연속 저장해도 두 번 다 200 이다 — 정규화된 APPEND 가 다음 저장에도 같다. */
  @Test
  void update_maskedApiCallStepLegacyLoadStrategySavedTwice_bothSave() throws Exception {
    long p = createMaskedApiCallPipelineAsHigh();
    setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
    String requested = "upsert";
    for (int round = 0; round < 2; round++) {
      MockHttpServletResponse r = resendMaskedApiAs(p, requested);
      assertThat(r.getStatus()).as("round " + round + ": " + r.getContentAsString()).isEqualTo(200);
      // 첫 저장 뒤 저장값은 APPEND 로 정규화돼 있어 화면이 보여 주는 값(APPEND)을 보내는 두 번째 저장도 통과해야 한다.
      // 정규화가 빠지면(원문 upsert 가 남으면) 둘째 저장은 APPEND 가 왕복으로 보여 우연히 통과하므로, 첫 저장 직후 값도 본다.
      assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
      requested = "APPEND";
    }
  }

  /**
   * WD-1458 대조: 설정을 볼 수 있는 등급(되채움 경로가 아님)이 보이는 API_CALL 스텝의 저장값 upsert 를 그대로 보내면 기존처럼 400 「알 수 없는
   * 로드 전략입니다」다. 레거시 왕복 허용은 서버가 숨은 스텝을 되채운 경우에만 적용되므로 보이는 스텝으로 번지면 안 된다(원문을 보는 편집자는 선택을 바꿀 수 있다).
   */
  @Test
  void update_visibleApiCallStepLegacyLoadStrategy_highUser_unchangedBehavior() throws Exception {
    long p = createMaskedApiCallPipelineAsHigh();
    setStoredLoadStrategy(step(p, highToken).get("id").asLong(), "upsert");
    MockHttpServletResponse r = putApiStepResentAsHigh(p, "upsert", config -> {});
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains("알 수 없는 로드 전략입니다");
    assertThat(storedLoadStrategy(p)).isEqualTo("upsert");
    // 같은 본문이라도 로드 전략만 해석 가능한 값으로 바꾸면 저장된다 — 위 400 이 다른 사유가 아니라 로드 전략 때문임을 확인한다.
    MockHttpServletResponse ok = putApiStepResentAsHigh(p, "APPEND", config -> {});
    assertThat(ok.getStatus()).as(ok.getContentAsString()).isEqualTo(200);
    assertThat(storedLoadStrategy(p)).isEqualTo("APPEND");
  }

  @Test
  void update_maskedStepStoredMergeOutputWithoutPk_unchangedResend_rejectedWithoutPkClue()
      throws Exception {
    long p = createPipelineAsHigh(hiddenId);
    Map<String, Object> s = maskedStepResent(p, null);
    setStoredLoadStrategy(((Number) s.get("id")).longValue(), "MERGE");
    s.put("loadStrategy", "MERGE");
    MockHttpServletResponse r = putAsLow(p, s);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(400);
    assertThat(r.getContentAsString()).contains(MASKED_INVALID_CLAUSE).doesNotContain("PK");
  }

  // ---------------------------------------------------------------- WD-1493 재저장 예외 판정의 스텝 목록

  /** 저장 때 {@code {{#N}}} 을 읽는 스텝에 심는 옛 API 설정(범위 밖 pageSize 0) — 재저장 예외 판정(mayResave)을 부르는 값이다. */
  private static Map<String, Object> strayApiConfig() {
    Map<String, Object> cfg = new LinkedHashMap<>();
    cfg.put("url", "https://example.com/data");
    cfg.put("method", "GET");
    Map<String, Object> pagination = new LinkedHashMap<>();
    pagination.put("type", "OFFSET");
    pagination.put("pageSize", 0);
    cfg.put("pagination", pagination);
    return cfg;
  }

  /**
   * 저장 순서 [s1(SQL, {{#2}} 를 읽는다·공개 출력), s2(SQL, 숨김 출력)] 파이프라인을 높은 등급으로 만들고 s1 에 옛 API 설정을 DB 로 심는다
   * — 앞서 유형을 바꾸며 설정이 남은 스텝을 만든다(API 로는 SQL 스텝에 설정을 실어도 저장 검증을 지나므로 같은 상태다).
   */
  private long createSqlPipelineWithStaleApiConfigAsHigh() throws Exception {
    Map<String, Object> s1 = sqlStep("s1", visibleId);
    s1.put("scriptContent", "SELECT * FROM {{#2}}");
    Map<String, Object> s2 = sqlStep("s2", hiddenId);
    s2.put("scriptContent", "SELECT 1 AS x");
    MockHttpServletResponse r =
        send(post("/api/v1/pipelines"), highToken, pipelineBody("v1", List.of(s1, s2)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(201);
    long id = json(r).get("id").asLong();
    pipelines.add(id);
    String stale = om.writeValueAsString(strayApiConfig());
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute(
                "update pipeline_step set api_config = ?::jsonb where pipeline_id = ? and name = 's1'",
                stale,
                id));
    return id;
  }

  /** s1 을 API_CALL 로 바꿔 옛 API 설정을 그대로(pageSize 0) 되보내는 요청 스텝 — 같은 id 로 짝지어진다. */
  private Map<String, Object> staleApiStepResent(long pipelineId) throws Exception {
    Map<String, Object> s = new LinkedHashMap<>();
    s.put("id", stepAt(pipelineId, highToken, 0).get("id").asLong());
    s.put("name", "s1");
    s.put("scriptType", "API_CALL");
    s.put("outputDatasetId", visibleId);
    s.put("loadStrategy", "REPLACE");
    s.put("apiConfig", strayApiConfig());
    return s;
  }

  /**
   * 스텝 순서를 바꾸고 새 스텝을 끼워 저장해도 500 이 나지 않는다(WD-1493) — 요청 순서 짝 목록은 [s1, null, s2] 인데 재저장 예외 판정이 그
   * 목록으로 {@code {{#2}}} 를 읽으면 null 원소에서 NullPointerException 이 났다. 판정은 저장 순서 목록으로 하므로 {@code
   * {{#2}}} 는 s2(높은 등급이 볼 수 있는 출력)다.
   */
  @Test
  void update_resaveWithNewStepInserted_judgesMaskByStoredOrder_noServerError() throws Exception {
    long p = createSqlPipelineWithStaleApiConfigAsHigh();
    long extraOut = dataset(m + "_extra", "공개");
    Map<String, Object> inserted = sqlStep("inserted", extraOut);
    inserted.put("scriptContent", "SELECT 1 AS x");
    Map<String, Object> s2 = sqlStep("s2", hiddenId);
    s2.put("id", stepAt(p, highToken, 1).get("id").asLong());
    s2.put("scriptContent", "SELECT 1 AS x");
    MockHttpServletResponse r =
        send(
            put("/api/v1/pipelines/" + p),
            highToken,
            pipelineBody("v2", List.of(staleApiStepResent(p), inserted, s2)));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
  }

  /**
   * 스텝 순서를 바꿔 저장해도 가림 판정이 조회와 같다(WD-1493) — 낮은 등급에는 s1 이 {@code {{#2}}} 가 읽는 숨김 출력 때문에 가려진다. 순서를
   * [s2, s1] 로 바꿔 보내면 요청 순서 목록의 둘째 자리가 s1 자신(공개 출력)이라, 판정이 「볼 수 있다」로 뒤집혀 숨은 옛 설정(pageSize 0)을 그대로
   * 보낸 저장이 재저장 예외로 통과했다 — 가린 스텝의 설정이 저장본과 같으면 200·다르면 400 으로 갈리는 오라클이다. 저장 순서 목록으로 판정하면 둘 다 400 이다.
   */
  @Test
  void update_reorderedMaskedStep_resaveJudgmentSameAsView_noOracle() throws Exception {
    long p = createSqlPipelineWithStaleApiConfigAsHigh();
    // 조회 시점의 판정: 낮은 등급에는 s1 이 가려져 있다({{#2}} 가 숨김 출력을 읽는다).
    assertThat(stepAt(p, lowToken, 0).get("scriptMasked").asBoolean()).isTrue();
    JsonNode lowS2 = stepAt(p, lowToken, 1);
    Map<String, Object> s2 = sqlStep("s2", hiddenId);
    s2.put("id", lowS2.get("id").asLong());
    s2.put("scriptContent", null);
    MockHttpServletResponse same =
        send(
            put("/api/v1/pipelines/" + p),
            lowToken,
            pipelineBody("v2", List.of(s2, staleApiStepResent(p))));
    assertThat(same.getStatus()).as(same.getContentAsString()).isEqualTo(400);
    assertThat(same.getContentAsString()).contains("페이지 크기는 1~10000 사이의 정수여야 합니다");
  }
}
