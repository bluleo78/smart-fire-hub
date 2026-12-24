package com.smartfirehub.ontology.tablesync.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.global.security.InternalCallHeaders;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.jooq.Record;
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

/** 표 그래프 반영의 상태 조회·다시 시도·임대 API(WD-1833) — 권한·열람·테넌트·AI 정책을 HTTP 로 고정한다. */
@AutoConfigureMockMvc
class TableGraphSyncControllerTest extends IntegrationTestBase {

  /** application-test.yml 의 agent.internal-token. */
  private static final String INTERNAL_TOKEN = "test-internal-token";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private final List<Long> datasets = new ArrayList<>();
  private final List<Long> ontologies = new ArrayList<>();
  private long writer;
  private long reader;
  private long ontologyId;
  private long otherTenant;
  private long otherDataset;
  private long otherOntology;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    // 쓰기 사용자는 '민감' 까지 본다 — '기밀' 데이터셋은 숨김이다.
    writer = user("gs_writer", "민감", "dataset:read", "dataset:write");
    reader = user("gs_reader", "민감", "dataset:read");
    ontologyId = ontology(DEFAULT_TEST_TENANT_ID);

    otherTenant = TenantRlsTestSupport.createActiveTenant(dsl, "graph-sync-api");
    otherOntology = ontology(otherTenant);
    otherDataset =
        in(
            otherTenant,
            () ->
                (Long)
                    dsl.fetchValue(
                        "insert into dataset (name, table_name, storage_type, origin_type,"
                            + " created_by) values (?, ?, 'TABLE', 'SOURCE', ?) returning id",
                        "gs_other" + System.nanoTime(),
                        "gs_other" + System.nanoTime(),
                        writer));
    mapping(otherTenant, otherDataset, otherOntology, "active");
    syncRow(otherTenant, otherDataset);
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasets.forEach(fx::deleteDatasetRow);
    ontologies.forEach(
        id ->
            in(DEFAULT_TEST_TENANT_ID, () -> dsl.execute("delete from ontology where id = ?", id)));
    in(
        otherTenant,
        () -> {
          TenantRlsTestSupport.deleteOntologyGraphCascade(dsl, otherTenant);
          return dsl.execute("delete from dataset where tenant_id = ?", otherTenant);
        });
    TenantRlsTestSupport.deleteTenants(dsl, otherTenant);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  // ── 상태 조회 ──

  @Test
  void list_상태_네_갈래를_파생해_돌려준다() throws Exception {
    long pending = mapped("공개", "active");
    long running = mapped("공개", "active");
    long failed = mapped("공개", "active");
    long done = mapped("공개", "active");
    for (long id : List.of(pending, running, failed, done)) syncRow(DEFAULT_TEST_TENANT_ID, id);
    update(running, "status = 'RUNNING', heartbeat_at = now(), progress_rows = 7, row_count = 20");
    update(failed, "last_error = '반영 실패', attempt_count = 2");
    update(done, "status = 'DONE', last_synced_at = now()");

    Map<Long, JsonNode> rows = list(writer, ontologyId);

    assertThat(rows.keySet()).containsExactly(pending, running, failed, done);
    assertThat(rows.get(pending).get("state").asText()).isEqualTo("SYNCING");
    assertThat(rows.get(running).get("state").asText()).isEqualTo("SYNCING");
    assertThat(rows.get(running).get("progressRows").asLong()).isEqualTo(7);
    assertThat(rows.get(running).get("rowCount").asLong()).isEqualTo(20);
    assertThat(rows.get(failed).get("state").asText()).isEqualTo("FAILED");
    assertThat(rows.get(failed).get("lastError").asText()).isEqualTo("반영 실패");
    assertThat(rows.get(failed).get("attemptCount").asInt()).isEqualTo(2);
    assertThat(rows.get(done).get("state").asText()).isEqualTo("SYNCED");
    assertThat(rows.get(done).get("lastSyncedAt").isNull()).isFalse();
    assertThat(rows.get(done).get("datasetName").asText()).startsWith("sf_gs_");
    assertThat(rows.get(done).get("nextAttemptAt").isNull()).isFalse();
    assertThat(rows.get(done).get("canRetry").asBoolean()).isTrue();
  }

  @Test
  void list_열람_불가_다른_온톨로지_초안_매핑은_빠진다() throws Exception {
    long visible = mapped("공개", "active");
    long hidden = mapped("기밀", "active");
    long draft = mapped("공개", "draft");
    long elsewhere = dataset("공개");
    mapping(DEFAULT_TEST_TENANT_ID, elsewhere, ontology(DEFAULT_TEST_TENANT_ID), "active");
    for (long id : List.of(visible, hidden, draft, elsewhere)) {
      syncRow(DEFAULT_TEST_TENANT_ID, id);
    }

    MockHttpServletResponse res = send(as(writer, get(listUrl(ontologyId))));

    assertThat(res.getStatus()).isEqualTo(200);
    JsonNode body = om.readTree(res.getContentAsString());
    assertThat(body.size()).isEqualTo(1);
    assertThat(body.get(0).get("datasetId").asLong()).isEqualTo(visible);
  }

  @Test
  void list_쓰기_권한이_없으면_canRetry_false_읽기_권한이_없으면_403() throws Exception {
    long ds = mapped("공개", "active");
    syncRow(DEFAULT_TEST_TENANT_ID, ds);
    assertThat(list(reader, ontologyId).get(ds).get("canRetry").asBoolean()).isFalse();

    long nobody = user("gs_none", "민감");
    assertThat(send(as(nobody, get(listUrl(ontologyId)))).getStatus()).isEqualTo(403);
  }

  @Test
  void list_없거나_다른_테넌트의_온톨로지는_404() throws Exception {
    assertThat(send(as(writer, get(listUrl(otherOntology)))).getStatus()).isEqualTo(404);
    assertThat(send(as(writer, get(listUrl(9_000_000_111L)))).getStatus()).isEqualTo(404);
  }

  // ── 다시 시도 ──

  @Test
  void retry_실패_상태를_SYNCING_으로_되돌린다() throws Exception {
    long ds = mapped("공개", "active");
    syncRow(DEFAULT_TEST_TENANT_ID, ds);
    update(
        ds, "last_error = '반영 실패', attempt_count = 3, next_attempt_at = now() + interval '1 hour'");

    MockHttpServletResponse res = send(as(writer, post(retryUrl(ds))));

    assertThat(res.getStatus()).isEqualTo(200);
    JsonNode body = om.readTree(res.getContentAsString());
    assertThat(body.get("datasetId").asLong()).isEqualTo(ds);
    assertThat(body.get("state").asText()).isEqualTo("SYNCING");
    assertThat(body.get("lastError").isNull()).isTrue();
    assertThat(body.get("attemptCount").asInt()).isZero();
    assertThat(body.get("canRetry").asBoolean()).isTrue();
    assertThat(next(ds)).isBefore(Instant.now().plusSeconds(5));
  }

  @Test
  void 쓰기_권한이_없으면_retry_lease_heartbeat_finish_는_403() throws Exception {
    long ds = mapped("공개", "active");
    for (MockHttpServletRequestBuilder request : writeRequests(ds, "t")) {
      assertThat(send(as(reader, request)).getStatus()).isEqualTo(403);
    }
  }

  @Test
  void 활성_매핑이_없으면_retry_와_lease_는_404() throws Exception {
    long draft = mapped("공개", "draft");
    for (String url : List.of(retryUrl(draft), leaseUrl(draft))) {
      MockHttpServletResponse res = send(as(writer, post(url)));
      assertThat(res.getStatus()).isEqualTo(404);
      assertThat(om.readTree(res.getContentAsString()).get("code").asText())
          .isEqualTo("GRAPH_SYNC_NO_ACTIVE_MAPPING");
    }
  }

  @Test
  void 숨김_데이터셋과_다른_테넌트_데이터셋은_없는_데이터셋과_같은_404() throws Exception {
    long hidden = mapped("기밀", "active");
    syncRow(DEFAULT_TEST_TENANT_ID, hidden);
    for (long ds : List.of(hidden, otherDataset)) {
      for (MockHttpServletRequestBuilder request : writeRequests(ds, "t")) {
        MockHttpServletResponse res = send(as(writer, request));
        assertThat(res.getStatus()).isEqualTo(404);
        assertThat(om.readTree(res.getContentAsString()).get("message").asText())
            .isEqualTo(DatasetNotFoundException.MESSAGE);
      }
    }
    // 다른 테넌트의 작업 행은 그대로다.
    assertThat(
            in(
                    otherTenant,
                    () ->
                        dsl.fetchOne(
                            "select status from table_graph_sync where dataset_id = ?",
                            otherDataset))
                .get(0, String.class))
        .isEqualTo("PENDING");
  }

  // ── 임대 ──

  @Test
  void lease_도는_중이면_409_심장박동_만료_뒤에는_다시_얻는다() throws Exception {
    long ds = mapped("공개", "active");
    String first = lease(ds);

    MockHttpServletResponse second = send(as(writer, post(leaseUrl(ds))));
    assertThat(second.getStatus()).isEqualTo(409);
    assertThat(om.readTree(second.getContentAsString()).get("code").asText())
        .isEqualTo("GRAPH_SYNC_RUNNING");

    update(ds, "heartbeat_at = now() - interval '4 minutes'");
    assertThat(lease(ds)).isNotEqualTo(first);
  }

  @Test
  void lease_응답은_token_과_연결됐던_온톨로지_id_를_담는다() throws Exception {
    long ds = mapped("공개", "active");
    long previous = ontology(DEFAULT_TEST_TENANT_ID);
    for (long id : List.of(ontologyId, previous)) {
      in(
          DEFAULT_TEST_TENANT_ID,
          () ->
              dsl.execute(
                  "insert into graph_ontology_source (ontology_id, dataset_id) values (?, ?)",
                  id,
                  ds));
    }

    MockHttpServletResponse res = send(as(writer, post(leaseUrl(ds))));

    assertThat(res.getStatus()).isEqualTo(200);
    JsonNode body = om.readTree(res.getContentAsString());
    assertThat(body.get("token").asText()).isNotBlank();
    assertThat(body.get("graphOntologyIds").size()).isEqualTo(2);
    assertThat(body.get("graphOntologyIds").get(0).asLong()).isEqualTo(ontologyId);
    assertThat(body.get("graphOntologyIds").get(1).asLong()).isEqualTo(previous);
  }

  @Test
  void heartbeat_는_204_로_진행_행_수를_적고_잃은_token_은_409() throws Exception {
    long ds = mapped("공개", "active");
    String token = lease(ds);
    update(ds, "heartbeat_at = now() - interval '1 minute'");

    assertThat(send(as(writer, heartbeat(ds, token, 400))).getStatus()).isEqualTo(204);
    assertThat(row(ds).get("progress_rows", Long.class)).isEqualTo(400);
    // 심장박동 시각 갱신이 임대를 살린다 — 1분 전으로 돌려 둔 값이 지금이 돼야 한다.
    assertNearFromNow(
        row(ds).get("heartbeat_at", java.time.OffsetDateTime.class).toInstant(), Duration.ZERO);

    MockHttpServletResponse lost = send(as(writer, heartbeat(ds, "lost-token", 500)));
    assertThat(lost.getStatus()).isEqualTo(409);
    assertThat(om.readTree(lost.getContentAsString()).get("code").asText())
        .isEqualTo("GRAPH_SYNC_LEASE_LOST");
    assertThat(row(ds).get("progress_rows", Long.class)).isEqualTo(400);
  }

  @Test
  void finish_SUCCESS_는_SYNCED() throws Exception {
    long ds = mapped("공개", "active");
    String token = lease(ds);

    assertThat(send(as(writer, finish(ds, token, "SUCCESS", null))).getStatus()).isEqualTo(204);

    assertThat(list(writer, ontologyId).get(ds).get("state").asText()).isEqualTo("SYNCED");
  }

  @Test
  void finish_RETRY_는_30초_뒤_다시() throws Exception {
    long ds = mapped("공개", "active");
    String token = lease(ds);

    assertThat(send(as(writer, finish(ds, token, "RETRY", null))).getStatus()).isEqualTo(204);

    assertThat(row(ds).get("status", String.class)).isEqualTo("PENDING");
    assertThat(row(ds).get("last_error", String.class)).isNull();
    assertNearFromNow(next(ds), Duration.ofSeconds(30));
  }

  @Test
  void finish_FAILED_는_오류를_남기고_시도_횟수만큼_물러난다() throws Exception {
    long ds = mapped("공개", "active");
    syncRow(DEFAULT_TEST_TENANT_ID, ds);
    update(ds, "attempt_count = 1");
    String token = lease(ds);

    assertThat(send(as(writer, finish(ds, token, "FAILED", "가".repeat(3000)))).getStatus())
        .isEqualTo(204);

    assertThat(row(ds).get("attempt_count", Integer.class)).isEqualTo(2);
    assertThat(row(ds).get("last_error", String.class).length()).isBetween(1, 1000);
    assertNearFromNow(next(ds), Duration.ofSeconds(60));
    assertThat(list(writer, ontologyId).get(ds).get("state").asText()).isEqualTo("FAILED");
  }

  @Test
  void finish_FAILED_에_문구가_없으면_기본_한국어_문구() throws Exception {
    long ds = mapped("공개", "active");
    String token = lease(ds);

    assertThat(send(as(writer, finish(ds, token, "FAILED", " "))).getStatus()).isEqualTo(204);

    assertThat(row(ds).get("last_error", String.class)).contains("채팅에서 실행한 그래프 반영이 실패");
  }

  @Test
  void finish_잃은_token_은_204_이고_아무것도_쓰지_않는다() throws Exception {
    long ds = mapped("공개", "active");
    lease(ds);

    for (String outcome : List.of("SUCCESS", "RETRY", "FAILED")) {
      assertThat(send(as(writer, finish(ds, "lost-token", outcome, "x"))).getStatus())
          .isEqualTo(204);
    }

    assertThat(row(ds).get("status", String.class)).isEqualTo("RUNNING");
    assertThat(row(ds).get("last_error", String.class)).isNull();
    assertThat(row(ds).get("attempt_count", Integer.class)).isZero();
  }

  @Test
  void finish_모르는_outcome_은_400() throws Exception {
    long ds = mapped("공개", "active");
    String token = lease(ds);

    assertThat(send(as(writer, finish(ds, token, "DONE", null))).getStatus()).isEqualTo(400);
    assertThat(row(ds).get("status", String.class)).isEqualTo("RUNNING");
  }

  // ── AI 문맥 ──

  @Test
  void AI_share_문맥에서_정책이_막는_데이터셋의_임대는_403_POLICY_BLOCKED() throws Exception {
    long sensitive = mapped("민감", "active");

    MockHttpServletResponse res = send(asAi(writer, post(leaseUrl(sensitive))));

    assertThat(res.getStatus()).isEqualTo(403);
    assertThat(om.readTree(res.getContentAsString()).get("code").asText())
        .isEqualTo("POLICY_BLOCKED");
    assertThat(row(sensitive)).isNull();
    // 대조 — 같은 사용자의 웹 요청은 얻는다.
    assertThat(send(as(writer, post(leaseUrl(sensitive)))).getStatus()).isEqualTo(200);
  }

  @Test
  void AI_share_문맥에서_허용_데이터셋의_임대는_200() throws Exception {
    long ds = mapped("공개", "active");
    assertThat(send(asAi(writer, post(leaseUrl(ds)))).getStatus()).isEqualTo(200);
  }

  // ── 픽스처 ──

  private long user(String prefix, String level, String... permissions) {
    long id = fx.createUser(prefix);
    users.add(id);
    fx.removeUserRole(id);
    long role = fx.createRole(prefix + System.nanoTime(), fx.levelId(level), permissions);
    roles.add(role);
    fx.assignRole(id, role);
    return id;
  }

  private <T> T in(long tenantId, Supplier<T> work) {
    return TenantRlsTestSupport.runInTenantTransaction(fixtureTransactionTemplate, tenantId, work);
  }

  private long ontology(long tenantId) {
    long id =
        in(
            tenantId,
            () ->
                (Long)
                    dsl.fetchValue(
                        "insert into ontology (domain, status) values (?, 'active') returning id",
                        "gs-" + System.nanoTime()));
    if (tenantId == DEFAULT_TEST_TENANT_ID) ontologies.add(id);
    return id;
  }

  private long dataset(String level) {
    long id = fx.createDatasetRow("gs_" + System.nanoTime(), fx.levelId(level), writer);
    datasets.add(id);
    return id;
  }

  private long mapped(String level, String status) {
    long id = dataset(level);
    mapping(DEFAULT_TEST_TENANT_ID, id, ontologyId, status);
    return id;
  }

  private void mapping(long tenantId, long datasetId, long forOntology, String status) {
    in(
        tenantId,
        () ->
            dsl.execute(
                "insert into dataset_mapping (dataset_id, ontology_id, spec, status)"
                    + " values (?, ?, '{}'::jsonb, ?)",
                datasetId,
                forOntology,
                status));
  }

  private void syncRow(long tenantId, long datasetId) {
    in(
        tenantId,
        () ->
            dsl.execute(
                "insert into table_graph_sync (dataset_id, first_requested_at, next_attempt_at)"
                    + " values (?, now(), now())",
                datasetId));
  }

  /** 시험이 원하는 상태를 SQL 로 만든다. set 절은 시험 안의 고정 문자열이다. */
  private void update(long datasetId, String set) {
    in(
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.execute("update table_graph_sync set " + set + " where dataset_id = ?", datasetId));
  }

  private Record row(long datasetId) {
    return in(
        DEFAULT_TEST_TENANT_ID,
        () -> dsl.fetchOne("select * from table_graph_sync where dataset_id = ?", datasetId));
  }

  private Instant next(long datasetId) {
    return row(datasetId).get("next_attempt_at", java.time.OffsetDateTime.class).toInstant();
  }

  private static void assertNearFromNow(Instant actual, Duration expected) {
    assertThat(Duration.between(Instant.now().plus(expected), actual).abs())
        .isLessThan(Duration.ofSeconds(5));
  }

  private static String listUrl(long ontology) {
    return "/api/v1/ontology/" + ontology + "/graph-syncs";
  }

  private static String retryUrl(long ds) {
    return "/api/v1/datasets/" + ds + "/graph-sync/retry";
  }

  private static String leaseUrl(long ds) {
    return "/api/v1/datasets/" + ds + "/graph-sync/lease";
  }

  private MockHttpServletRequestBuilder heartbeat(long ds, String token, long rowsDone) {
    return post(leaseUrl(ds) + "/" + token + "/heartbeat")
        .contentType(MediaType.APPLICATION_JSON)
        .content("{\"rowsDone\":" + rowsDone + "}");
  }

  private MockHttpServletRequestBuilder finish(long ds, String token, String outcome, String error)
      throws Exception {
    Map<String, String> body = new LinkedHashMap<>();
    body.put("outcome", outcome);
    body.put("error", error);
    return post(leaseUrl(ds) + "/" + token + "/finish")
        .contentType(MediaType.APPLICATION_JSON)
        .content(om.writeValueAsString(body));
  }

  private List<MockHttpServletRequestBuilder> writeRequests(long ds, String token)
      throws Exception {
    return List.of(
        post(retryUrl(ds)),
        post(leaseUrl(ds)),
        heartbeat(ds, token, 1),
        finish(ds, token, "SUCCESS", null));
  }

  private MockHttpServletRequestBuilder as(long userId, MockHttpServletRequestBuilder request) {
    return request.header(
        "Authorization",
        "Bearer " + jwt.generateAccessToken(userId, "gs" + userId, DEFAULT_TEST_TENANT_ID));
  }

  /** ai-agent 의 공유 목적 대행 호출. */
  private MockHttpServletRequestBuilder asAi(long userId, MockHttpServletRequestBuilder request) {
    return request
        .header("Authorization", "Internal " + INTERNAL_TOKEN)
        .header(InternalCallHeaders.ON_BEHALF_OF, String.valueOf(userId))
        .header(InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(DEFAULT_TEST_TENANT_ID))
        .header(InternalCallHeaders.AI_PURPOSE, "share");
  }

  private MockHttpServletResponse send(MockHttpServletRequestBuilder request) throws Exception {
    return mockMvc.perform(request).andReturn().getResponse();
  }

  private String lease(long ds) throws Exception {
    MockHttpServletResponse res = send(as(writer, post(leaseUrl(ds))));
    assertThat(res.getStatus()).isEqualTo(200);
    return om.readTree(res.getContentAsString()).get("token").asText();
  }

  /** 목록을 datasetId → 항목(응답 순서 유지)으로 읽는다. */
  private Map<Long, JsonNode> list(long userId, long ontology) throws Exception {
    MockHttpServletResponse res = send(as(userId, get(listUrl(ontology))));
    assertThat(res.getStatus()).isEqualTo(200);
    Map<Long, JsonNode> rows = new LinkedHashMap<>();
    for (JsonNode n : om.readTree(res.getContentAsString())) {
      rows.put(n.get("datasetId").asLong(), n);
    }
    return rows;
  }
}
