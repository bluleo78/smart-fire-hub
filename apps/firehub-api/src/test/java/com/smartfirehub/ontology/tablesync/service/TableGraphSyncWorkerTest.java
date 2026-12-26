package com.smartfirehub.ontology.tablesync.service;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.delete;
import static com.github.tomakehurst.wiremock.client.WireMock.deleteRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.matchingJsonPath;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.postRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.urlEqualTo;
import static com.github.tomakehurst.wiremock.client.WireMock.urlMatching;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;
import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.client.ResponseDefinitionBuilder;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import com.github.tomakehurst.wiremock.stubbing.Scenario;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DataQueryResponse;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.UpdateColumnRequest;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.global.util.AppJsonWebClients;
import com.smartfirehub.graphingest.dto.GraphIngestResponse;
import com.smartfirehub.graphingest.service.GraphIngestService;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.ontology.tablesync.TableGraphSyncJob;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.TableGraphSyncState;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncWorker.Lane;
import com.smartfirehub.support.DataStoreTestConnections;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TestUsers;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.AdditionalAnswers;
import org.mockito.ArgumentMatchers;
import org.mockito.Mockito;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import tools.jackson.databind.JsonNode;

/** 표 그래프 반영 워커(WD-1833) — 실제 DB 로 돌리고 ai-agent 는 WireMock 이 흉내 낸다. */
class TableGraphSyncWorkerTest extends IntegrationTestBase {

  private static final String BASE = "/agent/graph/table-projections";
  private static final String NEXT = BASE + "/r1/next";

  private static final WireMockServer agent =
      new WireMockServer(WireMockConfiguration.wireMockConfig().dynamicPort());

  @Autowired private TableGraphSyncRepository repository;
  @Autowired private TableGraphSyncRequester requester;
  @Autowired private TableGraphSyncSource source;
  @Autowired private TableGraphSyncPolicyGate realGate;
  @Autowired private TableGraphSyncWorker contextWorker;
  @Autowired private TenantScopedRunner tenantRunner;
  @Autowired private GraphIngestService ingestService;
  @Autowired private DatasetService datasetService;
  @Autowired private DataTableRowService rowService;
  @Autowired private MappingRepository mappingRepository;
  @Autowired private OntologyService ontologyService;
  @Autowired private DSLContext dsl;
  @Autowired @DataStoreDb private DSLContext dataDsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private Environment env;

  private Long userId;
  private Long ontologyId;
  private final List<Long> datasetIds = new ArrayList<>();
  private final Map<Long, String> tables = new java.util.HashMap<>();
  private TableGraphSyncPolicyGate gate;
  private TableGraphSyncProcessor processor;

  @BeforeAll
  static void startAgent() {
    agent.start();
  }

  @AfterAll
  static void stopAgent() {
    agent.stop();
  }

  @BeforeEach
  void setUp() {
    agent.resetAll();
    agent.stubFor(delete(urlMatching(BASE + "/.*")).willReturn(aResponse().withStatus(204)));
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1833wk", DEFAULT_TEST_TENANT_ID);
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1833 워커", "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.clearContext();
    gate = Mockito.mock(TableGraphSyncPolicyGate.class);
    Mockito.when(gate.allowed(Mockito.anyLong())).thenReturn(true);
    processor = processor(10_000, Duration.ofMinutes(5), Clock.systemUTC());
  }

  @AfterEach
  void cleanup() {
    Thread.interrupted();
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasetIds.forEach(datasetService::deleteDataset);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  // ---- 행 읽기·답 ----

  @Test
  void 행을_쪽_단위로_순서대로_보내고_확인_읽기는_처음부터_다시_읽는다() {
    long id = dataset(rows(201));
    script(needRows(0), needRows(1), needRows(0), done("SUCCESS", null));

    run(id);

    List<JsonNode> answers = answers();
    assertThat(answers).hasSize(3);
    assertThat(answers.get(0).get("rows")).hasSize(200);
    assertThat(answers.get(0).get("hasMore").asBoolean()).isTrue();
    assertThat(answers.get(1).get("page").asInt()).isEqualTo(1);
    assertThat(answers.get(1).get("rows")).hasSize(1);
    assertThat(answers.get(1).get("hasMore").asBoolean()).isFalse();
    assertThat(answers.get(2).get("rows")).isEqualTo(answers.get(0).get("rows"));
    assertThat(ids(answers.get(0))).isSorted();
    assertThat(ids(answers.get(1)).get(0)).isGreaterThan(ids(answers.get(0)).get(199));

    JsonNode start = body(agent.findAll(postRequestedFor(urlEqualTo(BASE))).get(0));
    assertThat(start.get("datasetId").asLong()).isEqualTo(id);
    assertThat(start.get("ontology").get("id").asLong()).isEqualTo(ontologyId);
    assertThat(start.get("ontology").get("domain").asString()).isEqualTo("WD-1833 워커");
    assertThat(start.get("mapping").get("status").asString()).isEqualTo("active");
    assertThat(start.get("mapping").get("ontologyId").asLong()).isEqualTo(ontologyId);
    agent.verify(
        postRequestedFor(urlEqualTo(BASE))
            .withHeader(
                "Authorization",
                com.github.tomakehurst.wiremock.client.WireMock.matching("Internal .+"))
            .withHeader(
                "X-On-Behalf-Of-Tenant",
                com.github.tomakehurst.wiremock.client.WireMock.equalTo(
                    String.valueOf(DEFAULT_TEST_TENANT_ID))));
    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.SYNCED);
    assertThat(row(id).rowCount()).isEqualTo(201);
  }

  @Test
  void 시작_요청에_연결됐던_온톨로지_id_를_싣는다() {
    long id = dataset(rows(1));
    long before = ontologyId;
    long after = OntologyTestSupport.createWithStatus(ontologyService, "WD-1880 워커", "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.clearContext();
    ontologyId = after;
    try {
      mapping(id, "memo"); // 다른 온톨로지로 바꾼다
      script(done("SUCCESS", null));

      run(id);

      JsonNode sent =
          body(agent.findAll(postRequestedFor(urlEqualTo(BASE))).get(0)).get("graphOntologyIds");
      assertThat(sent).hasSize(2);
      assertThat(sent.get(0).asLong()).isEqualTo(before);
      assertThat(sent.get(1).asLong()).isEqualTo(after);
    } finally {
      datasetIds.forEach(datasetService::deleteDataset);
      datasetIds.clear();
      OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, after);
      ontologyId = before;
    }
  }

  @Test
  void 큰_정수와_소수는_데이터_탭_응답과_같은_모양이다() {
    long id =
        dataset(
            List.of(
                Map.of(
                    "name",
                    "a",
                    "big",
                    9007199254740993L,
                    "price",
                    new BigDecimal("123456789012.123456"))));
    script(needRows(0), done("SUCCESS", null));

    run(id);

    var queried =
        rowService.queryData(
            tables.get(id),
            List.of("name", "big", "price", "memo"),
            null,
            0,
            10,
            null,
            "ASC",
            Map.of("name", "TEXT", "big", "INTEGER", "price", "DECIMAL", "memo", "TEXT"));
    // 응답과 같이 JSON 문자열로 쓴 뒤 읽는다.
    var mapper = AppJsonWebClients.sharedMapper();
    JsonNode expected =
        mapper
            .readTree(
                mapper.writeValueAsString(new DataQueryResponse(List.of(), queried, 0, 10, 1, 1)))
            .get("rows")
            .get(0);
    JsonNode sent = answers().get(0).get("rows").get(0);
    for (String column : List.of("id", "name", "big", "price", "memo")) {
      assertThat(sent.get(column)).isEqualTo(expected.get(column));
    }
    assertThat(sent.get("big").isString()).isTrue();
    assertThat(sent.get("big").asString()).isEqualTo("9007199254740993");
    assertThat(sent.get("price").asString()).isEqualTo("123456789012.123456");
  }

  @Test
  void 본문이_16MB를_넘는_쪽은_나눠_보낸다() {
    String big = "x".repeat(100_000);
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 200; i++) rows.add(Map.of("name", "n" + i, "memo", big));
    long id = dataset(rows);
    script(needRows(0), needRows(1), done("SUCCESS", null));

    run(id);

    List<JsonNode> answers = answers();
    assertThat(answers.get(0).get("rows")).hasSize(100);
    assertThat(answers.get(0).get("hasMore").asBoolean()).isTrue();
    assertThat(answers.get(1).get("rows")).hasSize(100);
    assertThat(answers.get(1).get("hasMore").asBoolean()).isFalse();
    assertThat(ids(answers.get(1)).get(0)).isGreaterThan(ids(answers.get(0)).get(99));
  }

  @Test
  void 매핑과_온톨로지_요청에_답하고_없어진_매핑은_null_을_명시한다() {
    long id = dataset(rows(1));
    script(need("mapping"), need("ontology"), working(), done("SUCCESS", null));

    run(id);

    List<JsonNode> bodies = nextBodies();
    JsonNode start = body(agent.findAll(postRequestedFor(urlEqualTo(BASE))).get(0));
    assertThat(bodies.get(0).get("answer").get("mapping")).isEqualTo(start.get("mapping"));
    assertThat(bodies.get(1).get("answer").get("ontology")).isEqualTo(start.get("ontology"));
    assertThat(bodies.get(2).has("answer")).isFalse();

    agent.resetRequests();
    agent.resetScenarios();
    script(need("mapping"), done("RETRY", "반영하는 동안 매핑이 바뀌었습니다."));
    Mockito.doAnswer(
            call -> {
              inTenantFixture(
                  () -> dsl.execute("delete from dataset_mapping where dataset_id = ?", id));
              return true;
            })
        .when(gate)
        .allowed(id);

    run(id);

    JsonNode answer = nextBodies().get(0).get("answer");
    assertThat(answer.has("mapping")).isTrue();
    assertThat(answer.get("mapping").isNull()).isTrue();
  }

  // ---- 할 일 없음·권한·정책 ----

  @Test
  void 사용자_없는_등록도_비활성_사용자의_등록도_처리한다() {
    long userless = dataset(rows(1));
    long deactivated = dataset(rows(1));
    repository.request(deactivated, userId, Instant.now());
    inTenantFixture(
        () -> dsl.execute("update \"user\" set is_active = false where id = ?", userId));
    script(done("SUCCESS", null));

    run(userless);
    agent.resetScenarios();
    run(deactivated);

    assertThat(row(userless).state()).isEqualTo(TableGraphSyncState.SYNCED);
    assertThat(row(deactivated).state()).isEqualTo(TableGraphSyncState.SYNCED);
  }

  @Test
  void 등록한_사용자의_열람_등급을_낮춰도_처리한다() {
    long id = dataset(rows(1));
    repository.request(id, userId, Instant.now());
    SecurityFixture fixture = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    // 데이터셋(기본 「내부」)보다 낮은 「공개」 자격만 남긴다.
    long lowRole = fixture.createRole("wd1833low" + System.nanoTime(), fixture.levelId("공개"));
    try {
      fixture.removeUserRole(userId);
      fixture.assignRole(userId, lowRole);
      int userRank =
          inTenantFixture(
              () ->
                  (Integer)
                      dsl.fetchValue(
                          "select max(l.rank) from user_role ur join role r on r.id = ur.role_id"
                              + " join security_level l on l.id = r.max_security_level_id"
                              + " where ur.user_id = ?",
                          userId));
      int datasetRank =
          inTenantFixture(
              () ->
                  (Integer)
                      dsl.fetchValue(
                          "select l.rank from dataset d join security_level l"
                              + " on l.id = d.security_level_id where d.id = ?",
                          id));
      assertThat(userRank).isLessThan(datasetRank);
      processor = processor(realGate, 10_000, Duration.ofMinutes(5), Clock.systemUTC());
      script(needRows(0), done("SUCCESS", null));

      run(id);

      assertThat(answers().get(0).get("rows")).hasSize(1);
      assertThat(row(id).state()).isEqualTo(TableGraphSyncState.SYNCED);
    } finally {
      fixture.deleteRole(lowRole);
    }
  }

  // ---- 실패 로그 ----

  @Test
  void ai_agent_400_은_상태_코드_단계_필드_경로_스택만_남기고_값은_남기지_않는다() {
    long id = dataset(List.of(Map.of("name", "SECRET-ROW-VALUE")));
    script(needRows(0));
    agent.stubFor(
        post(urlEqualTo(NEXT))
            .willReturn(
                json("{\"error\":\"SECRET-ERROR\",\"details\":\"✖ Invalid input: SECRET-ROW-VALUE"
                        + "\\n  → at answer.rows[0].name\"}")
                    .withStatus(400)));

    String logged = logsOf(() -> run(id));

    assertThat(logged)
        .contains("호출=next", "상태=400", "answer.rows[0].name")
        .contains("WebClientResponseException", "at " + TableProjectionClient.class.getName())
        .doesNotContain("SECRET");
    assertThat(row(id).lastError()).isEqualTo(TableGraphSyncProcessor.AGENT_FAILED);
  }

  @Test
  void 예상_못_한_실패는_원인_사슬과_스택을_남기고_메시지는_뺀다() {
    long id = dataset(rows(1));
    Mockito.when(gate.allowed(id))
        .thenThrow(
            new IllegalStateException("SECRET-OUTER", new NullPointerException("SECRET-CAUSE")));

    String logged = logsOf(() -> run(id));

    assertThat(logged)
        .contains("호출=-", "java.lang.IllegalStateException", "java.lang.NullPointerException")
        .contains("at " + TableGraphSyncProcessor.class.getName())
        .doesNotContain("SECRET");
  }

  @Test
  void 매핑이_초안이면_호출_없이_DONE() {
    long id = dataset(rows(1));
    inTenantFixture(
        () -> dsl.execute("update dataset_mapping set status = 'draft' where dataset_id = ?", id));

    run(id);

    assertThat(agent.getAllServeEvents()).isEmpty();
    assertThat(status(id)).isEqualTo("DONE");
    assertThat(row(id).lastSyncedAt()).isNull();
    assertThat(ingestService.history(id)).isEmpty();
  }

  @Test
  void 할_일이_없어_닫으면_앞서_반영한_시각을_바꾸지_않는다() {
    long id = dataset(rows(1));
    Instant synced = Instant.now().minusSeconds(3_600);
    repository.complete(id, claim(id).claimToken(), synced);
    inTenantFixture(
        () -> dsl.execute("update dataset_mapping set status = 'draft' where dataset_id = ?", id));

    run(id);

    assertThat(status(id)).isEqualTo("DONE");
    assertThat(Duration.between(row(id).lastSyncedAt(), synced).abs())
        .isLessThan(Duration.ofSeconds(1));
  }

  @Test
  void 매핑이_쓰는_필드가_없으면_호출_없이_까닭을_남긴다() {
    long id = dataset(rows(1));
    mapping(id, "gone");

    run(id);

    assertThat(agent.getAllServeEvents()).isEmpty();
    assertThat(row(id).lastError()).isEqualTo("매핑이 쓰는 필드가 데이터셋에 없습니다: gone");
    assertThat(ingestService.history(id))
        .extracting(GraphIngestResponse::status)
        .containsExactly("FAILED");
  }

  @Test
  void 필드_없음이_아닌_IllegalState_는_고정_문구를_남기고_원인을_로그에_남긴다() {
    long id = dataset(rows(1));
    // 읽을 수 없는 매핑 문서 — 매핑 저장소가 IllegalStateException 을 던진다.
    inTenantFixture(
        () ->
            dsl.execute(
                "update dataset_mapping set spec = '{\"entities\":5}'::jsonb where dataset_id = ?",
                id));

    String logged = logsOf(() -> run(id));

    assertThat(row(id).lastError()).isEqualTo("표 데이터를 그래프에 반영하지 못했습니다.");
    assertThat(logged).contains("java.lang.IllegalStateException");
    assertThat(agent.getAllServeEvents()).isEmpty();
  }

  @Test
  void 정책이_불허면_호출_없이_실패_문구와_FAILED_이력을_남긴다() {
    long id = dataset(rows(1));
    Mockito.when(gate.allowed(id)).thenReturn(false);

    run(id);

    assertThat(agent.getAllServeEvents()).isEmpty();
    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.FAILED);
    assertThat(row(id).lastError()).isEqualTo("데이터셋 보안 등급이 AI 사용이나 공유를 막아 반영하지 못했습니다");
    assertThat(ingestService.history(id))
        .extracting(GraphIngestResponse::status, GraphIngestResponse::chunkCount)
        .containsExactly(org.assertj.core.api.Assertions.tuple("FAILED", 0));
  }

  @Test
  void 도중에_불허로_바뀌면_다음_쪽을_보내지_않고_DELETE() {
    long id = dataset(rows(201));
    Mockito.when(gate.allowed(id)).thenReturn(true, true, false);
    script(needRows(0), needRows(1), done("SUCCESS", null));

    run(id);

    assertThat(answers()).hasSize(1);
    agent.verify(1, deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(row(id).lastError()).isEqualTo(TableGraphSyncProcessor.POLICY_DENIED);
  }

  @Test
  void 실제_정책_게이트로도_기본_등급_표는_반영한다() {
    long id = dataset(rows(1));
    processor = processor(realGate, 10_000, Duration.ofMinutes(5), Clock.systemUTC());
    script(needRows(0), done("SUCCESS", null));

    run(id);

    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.SYNCED);
  }

  // ---- 결과 ----

  @Test
  void SUCCESS_는_DONE_과_SUCCESS_이력() {
    long id = dataset(rows(1));
    script(done("SUCCESS", null));

    run(id);

    assertThat(status(id)).isEqualTo("DONE");
    assertThat(ingestService.history(id))
        .singleElement()
        .satisfies(
            h -> {
              assertThat(h.status()).isEqualTo("SUCCESS");
              assertThat(h.chunkCount()).isEqualTo(3);
              assertThat(h.nodeCount()).isEqualTo(2);
              assertThat(h.edgeCount()).isEqualTo(1);
            });
    agent.verify(0, deleteRequestedFor(urlMatching(BASE + "/.*")));
  }

  @Test
  void RETRY_는_오류_없이_30초_뒤_PENDING_과_PARTIAL_이력() {
    long id = dataset(rows(1));
    script(done("RETRY", "반영하는 동안 표가 바뀌었습니다."));

    run(id);

    assertThat(status(id)).isEqualTo("PENDING");
    assertThat(row(id).lastError()).isNull();
    assertThat(row(id).nextAttemptAt()).isAfter(Instant.now().plusSeconds(20));
    assertThat(ingestService.history(id))
        .extracting(GraphIngestResponse::status)
        .containsExactly("PARTIAL");
  }

  @Test
  void FAILED_와_failed_는_까닭을_남기고_첫_실패만_FAILED_이력에_남긴다() {
    long outcome = dataset(rows(1));
    long failed = dataset(rows(1));

    script(done("FAILED", "원본에서 사라진 노드·관계를 정리하지 못했습니다."));
    run(outcome);
    agent.resetScenarios();
    script(
        "{\"progress\":0,\"rowsDone\":5,\"state\":\"failed\",\"message\":\"그래프 저장소 오류로 반영하지 못했습니다.\"}");
    run(failed);

    assertThat(row(outcome).lastError()).isEqualTo("원본에서 사라진 노드·관계를 정리하지 못했습니다.");
    assertThat(row(failed).lastError()).isEqualTo("그래프 저장소 오류로 반영하지 못했습니다.");
    assertThat(row(failed).attemptCount()).isEqualTo(1);
    // done 의 FAILED 는 요약의 노드·간선 수를, 요약 없는 failed 는 0 을 남긴다. 행 수는 마지막 응답의 rowsDone 이다.
    assertThat(ingestService.history(outcome))
        .singleElement()
        .satisfies(
            h -> {
              assertThat(h.status()).isEqualTo("FAILED");
              assertThat(h.nodeCount()).isEqualTo(2);
              assertThat(h.edgeCount()).isEqualTo(1);
            });
    assertThat(ingestService.history(failed))
        .singleElement()
        .satisfies(
            h -> {
              assertThat(h.status()).isEqualTo("FAILED");
              assertThat(h.chunkCount()).isEqualTo(5);
              assertThat(h.nodeCount()).isZero();
              assertThat(h.edgeCount()).isZero();
            });

    // 재시도의 실패는 이력에 쌓지 않는다.
    run(failed);
    assertThat(row(failed).attemptCount()).isEqualTo(2);
    assertThat(ingestService.history(failed)).hasSize(1);
  }

  @Test
  void 실행을_잃은_404_는_실패로_남기고_답을_다시_보내지_않는다() {
    long id = dataset(rows(1));
    script(needRows(0));
    agent.stubFor(post(urlEqualTo(NEXT)).willReturn(aResponse().withStatus(404)));

    run(id);

    agent.verify(1, postRequestedFor(urlEqualTo(NEXT)));
    assertThat(row(id).lastError()).isEqualTo(TableGraphSyncProcessor.RUN_LOST);
  }

  @Test
  void 호출이_실패하면_DELETE_하고_내부_주소_없는_문구를_남긴다() {
    long id = dataset(rows(1));
    script(working());
    agent.stubFor(post(urlEqualTo(NEXT)).willReturn(aResponse().withStatus(500)));

    run(id);

    agent.verify(1, deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(row(id).lastError()).isEqualTo(TableGraphSyncProcessor.AGENT_FAILED);
  }

  @Test
  void 도는_중_다시_시도를_누르면_실패해도_30초_뒤_다시_돈다() {
    long id = dataset(rows(1));
    repository.request(id, null, Instant.now());
    inTenantFixture(
        () ->
            dsl.execute(
                "update table_graph_sync set attempt_count = 5, last_error = '실패'"
                    + " where dataset_id = ?",
                id));
    Mockito.doAnswer(
            call -> {
              requester.requestNow(id, null);
              return true;
            })
        .when(gate)
        .allowed(id);
    script(done("FAILED", "정리 실패"));

    run(id);

    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.FAILED);
    assertThat(row(id).attemptCount()).isEqualTo(1);
    assertThat(row(id).nextAttemptAt())
        .isBetween(Instant.now().plusSeconds(20), Instant.now().plusSeconds(31));
  }

  // ---- 도는 중 표 구조 변경 ----

  @Test
  void 행을_읽는_사이_매핑이_쓰는_필드_이름이_바뀌면_실패가_아니라_다시_돈다() {
    // 이름 변경은 빈 표에서만 된다.
    long id = dataset(List.of());
    long memo =
        inTenantFixture(
            () ->
                (Long)
                    dsl.fetchValue(
                        "select id from dataset_column where dataset_id = ? and column_name ="
                            + " 'memo'",
                        id));
    beforeRowRead(
        id,
        () ->
            datasetService.updateColumn(
                id, memo, new UpdateColumnRequest("memo2", null, null, null, null, null, null)));
    script(needRows(0), done("SUCCESS", null));

    run(id);

    agent.verify(1, deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(status(id)).isEqualTo("PENDING");
    assertThat(row(id).lastError()).isNull();
    assertThat(row(id).attemptCount()).isZero();
    assertThat(row(id).nextAttemptAt())
        .isBetween(Instant.now().plusSeconds(20), Instant.now().plusSeconds(31));
  }

  @Test
  void 매핑과_필드가_그대로인데_행을_못_읽으면_실패다() {
    long id = dataset(rows(1));
    // 메타는 그대로 두고 물리 열만 바꾼다.
    beforeRowRead(
        id,
        () ->
            dataDsl.execute(
                "alter table "
                    + DataSchema.qualify(tables.get(id))
                    + " rename column memo to memo_x"));
    script(needRows(0), done("SUCCESS", null));

    run(id);

    agent.verify(1, deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.FAILED);
    assertThat(row(id).attemptCount()).isEqualTo(1);
  }

  @Test
  void 바뀌었는지_다시_읽지도_못하면_실패다() {
    long id = dataset(rows(1));
    TableGraphSyncSource broken =
        Mockito.mock(TableGraphSyncSource.class, AdditionalAnswers.delegatesTo(source));
    Mockito.doThrow(new IllegalStateException("읽기 실패"))
        .when(broken)
        .rowsAfter(ArgumentMatchers.any(), ArgumentMatchers.anyLong(), ArgumentMatchers.anyInt());
    Mockito.doThrow(new IllegalStateException("재조회 실패"))
        .when(broken)
        .changedSince(ArgumentMatchers.any());
    script(needRows(0), done("SUCCESS", null));

    new TableGraphSyncProcessor(
            repository,
            broken,
            gate,
            new TableProjectionClient("http://localhost:" + agent.port(), "test-internal-token"),
            ingestService,
            10_000,
            Duration.ofMinutes(5),
            Duration.ofSeconds(60),
            Clock.systemUTC())
        .process(claim(id), DEFAULT_TEST_TENANT_ID, Lane.ANY);

    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.FAILED);
    assertThat(row(id).attemptCount()).isEqualTo(1);
  }

  /** 행을 읽기 직전(둘째 정책 확인)에 한 번 끼어든다. */
  private void beforeRowRead(long datasetId, Runnable change) {
    AtomicInteger calls = new AtomicInteger();
    Mockito.doAnswer(
            call -> {
              if (calls.incrementAndGet() == 2) change.run();
              return true;
            })
        .when(gate)
        .allowed(datasetId);
  }

  // ---- 임대·진행·종료 ----

  @Test
  void 도중_등록이_있으면_끝나고_PENDING() {
    long id = dataset(rows(1));
    Mockito.doAnswer(
            call -> {
              repository.request(id, null, Instant.now());
              return true;
            })
        .when(gate)
        .allowed(id);
    script(done("SUCCESS", null));

    run(id);

    assertThat(status(id)).isEqualTo("PENDING");
    assertThat(row(id).lastSyncedAt()).isNotNull();
  }

  @Test
  void 진행이_5분_없으면_DELETE_하고_실패() {
    long id = dataset(rows(1));
    processor = processor(10_000, Duration.ofMinutes(5), new SteppingClock(Duration.ofMinutes(1)));
    script(working());
    agent.stubFor(
        post(urlEqualTo(NEXT)).willReturn(json("{" + counts() + "\"state\":\"working\"}")));

    run(id);

    agent.verify(1, deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(row(id).lastError()).isEqualTo(TableGraphSyncProcessor.STALLED);
    // 1분씩 가는 시계라 5분 한도면 몇 번 만에 끊는다.
    assertThat(agent.findAll(postRequestedFor(urlEqualTo(NEXT)))).hasSizeBetween(1, 6);
  }

  @Test
  void 진행이_늘면_5분이_지나도_끊지_않는다() {
    long id = dataset(rows(1));
    processor = processor(10_000, Duration.ofMinutes(5), new SteppingClock(Duration.ofMinutes(1)));
    List<String> replies = new ArrayList<>();
    for (int i = 1; i <= 8; i++) replies.add(reply(i, "\"state\":\"working\""));
    replies.add(done("SUCCESS", null));
    script(replies.toArray(String[]::new));

    run(id);

    assertThat(status(id)).isEqualTo("DONE");
  }

  @Test
  void 임대를_잃으면_멈추고_DELETE_만_하고_아무것도_기록하지_않는다() {
    long id = dataset(rows(1));
    TableGraphSyncJob job = claim(id);
    AtomicInteger calls = new AtomicInteger();
    Mockito.doAnswer(
            call -> {
              if (calls.incrementAndGet() == 2) {
                repository.release(id, job.claimToken(), Instant.now());
              }
              return true;
            })
        .when(gate)
        .allowed(id);
    script(needRows(0), done("SUCCESS", null));

    processor.process(job, DEFAULT_TEST_TENANT_ID, Lane.ANY);

    agent.verify(1, deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(status(id)).isEqualTo("PENDING");
    assertThat(row(id).lastError()).isNull();
    assertThat(row(id).attemptCount()).isZero();
    assertThat(row(id).lastSyncedAt()).isNull();
    assertThat(ingestService.history(id)).isEmpty();
  }

  @Test
  void 종료하면_줄_스레드가_끝나고_도는_실행은_DELETE_뒤_내려놓는다() {
    long id = dataset(rows(1));
    repository.request(id, null, Instant.now().minusSeconds(3600));
    script(working());
    agent.stubFor(
        post(urlEqualTo(NEXT))
            .willReturn(json("{" + counts() + "\"state\":\"working\"}").withFixedDelay(5_000)));
    TableGraphSyncWorker worker = worker(10_000, true);

    worker.start();
    try {
      await()
          .atMost(Duration.ofSeconds(10))
          .until(() -> !agent.findAll(postRequestedFor(urlEqualTo(NEXT))).isEmpty());
    } finally {
      worker.stop();
    }

    assertThat(worker.isRunning()).isFalse();
    assertThat(Thread.getAllStackTraces().keySet())
        .noneMatch(t -> t.getName().startsWith("table-graph-sync-") && t.isAlive());
    agent.verify(deleteRequestedFor(urlEqualTo(BASE + "/r1")));
    assertThat(status(id)).isEqualTo("PENDING");
    assertThat(row(id).lastError()).isNull();
  }

  @Test
  void 시험_프로필은_줄_스레드를_띄우지_않는다() {
    assertThat(contextWorker.isRunning()).isFalse();
  }

  // ---- 줄 ----

  @Test
  void SMALL_줄은_큰_표를_내려놓고_다시_집지_않는다() {
    long big = dataset(rows(3));
    repository.request(big, null, Instant.now().minusSeconds(60));
    processor = processor(2, Duration.ofMinutes(5), Clock.systemUTC());
    TableGraphSyncWorker worker = worker(2, false);

    drain(worker, Lane.SMALL);

    assertThat(agent.getAllServeEvents()).isEmpty();
    assertThat(status(big)).isEqualTo("PENDING");
    assertThat(row(big).rowCount()).isEqualTo(3);
    assertThat(row(big).attemptCount()).isZero();
    assertThat(repository.claimDue(Instant.now(), 2L)).isEmpty();
  }

  @Test
  void 행_수를_시간_안에_못_세면_SMALL_줄은_하한값을_적고_내려놓는다() {
    long id = dataset(rows(1));
    processor = quickCountProcessor(2);
    Runnable unlock = lockTable(id);
    try {
      processor.process(claim(id), DEFAULT_TEST_TENANT_ID, Lane.SMALL);
    } finally {
      unlock.run();
    }

    assertThat(agent.getAllServeEvents()).isEmpty();
    assertThat(status(id)).isEqualTo("PENDING");
    assertThat(row(id).lastError()).isNull();
    assertThat(row(id).rowCount()).isEqualTo(3);
  }

  @Test
  void 행_수를_시간_안에_못_세면_ANY_줄은_반영하고_읽은_행_수로_고친다() {
    long id = dataset(rows(1));
    processor = quickCountProcessor(10_000);
    Runnable unlock = lockTable(id);
    // 세기 뒤의 정책 확인에서 잠금을 풀고 그때 적힌 행 수를 본다.
    List<Long> counted = new ArrayList<>();
    Mockito.doAnswer(
            call -> {
              counted.add(row(id).rowCount());
              unlock.run();
              return true;
            })
        .when(gate)
        .allowed(id);
    script(done("SUCCESS", null));

    run(id);

    assertThat(counted).containsExactly(10_001L);
    assertThat(status(id)).isEqualTo("DONE");
    assertThat(row(id).rowCount()).isEqualTo(3);
  }

  @Test
  void ANY_줄은_큰_표로_이미_적혀_있으면_다시_세지_않고_읽은_행_수를_적는다() {
    long id = dataset(rows(3));
    TableGraphSyncSource counting =
        Mockito.mock(TableGraphSyncSource.class, AdditionalAnswers.delegatesTo(source));
    TableGraphSyncJob claimed = claim(id);
    var known =
        new TableGraphSyncJob(
            claimed.id(), claimed.datasetId(), claimed.claimToken(), claimed.attemptCount(), 999L);
    script(done("SUCCESS", null));

    new TableGraphSyncProcessor(
            repository,
            counting,
            gate,
            new TableProjectionClient("http://localhost:" + agent.port(), "test-internal-token"),
            ingestService,
            2,
            Duration.ofMinutes(5),
            Duration.ofSeconds(60),
            Clock.systemUTC())
        .process(known, DEFAULT_TEST_TENANT_ID, Lane.ANY);

    Mockito.verify(counting, Mockito.never())
        .countRows(ArgumentMatchers.any(), ArgumentMatchers.any());
    assertThat(status(id)).isEqualTo("DONE");
    assertThat(row(id).rowCount()).isEqualTo(3);
  }

  @Test
  void 시간_초과가_아닌_세기_실패는_실패로_남긴다() {
    long id = dataset(rows(1));
    String table = tables.get(id);
    String qualified = DataSchema.qualify(table);
    String renamed = DataSchema.qualify(table + "_x");
    dataDsl.execute("ALTER TABLE " + qualified + " RENAME TO " + table + "_x");
    try {
      run(id);
    } finally {
      dataDsl.execute("ALTER TABLE " + renamed + " RENAME TO " + table);
    }

    assertThat(row(id).state()).isEqualTo(TableGraphSyncState.FAILED);
    assertThat(row(id).rowCount()).isNull();
  }

  @Test
  void ANY_줄이_막힌_동안_SMALL_줄이_작은_표를_처리한다() throws InterruptedException {
    long big = dataset(rows(3));
    long small = dataset(rows(1));
    processor = processor(2, Duration.ofMinutes(5), Clock.systemUTC());
    TableGraphSyncWorker worker = worker(2, false);
    agent.stubFor(
        post(urlEqualTo(BASE))
            .withRequestBody(matchingJsonPath("$[?(@.datasetId == " + big + ")]"))
            .willReturn(json("{\"runId\":\"big\",\"reply\":" + working() + "}")));
    agent.stubFor(
        post(urlEqualTo(BASE))
            .withRequestBody(matchingJsonPath("$[?(@.datasetId == " + small + ")]"))
            .willReturn(json("{\"runId\":\"small\",\"reply\":" + done("SUCCESS", null) + "}")));
    agent.stubFor(
        post(urlEqualTo(BASE + "/big/next"))
            .willReturn(json(done("SUCCESS", null)).withFixedDelay(1_000)));
    TableGraphSyncJob bigJob = claim(big);
    Thread any = new Thread(() -> processor.process(bigJob, DEFAULT_TEST_TENANT_ID, Lane.ANY));
    any.start();
    repository.request(small, null, Instant.now().minusSeconds(60));

    drain(worker, Lane.SMALL);

    assertThat(status(small)).isEqualTo("DONE");
    assertThat(status(big)).isEqualTo("RUNNING");
    any.join(10_000);
    assertThat(status(big)).isEqualTo("DONE");
  }

  @Test
  void 끊긴_임대는_회수해서_다시_처리한다() {
    long id = dataset(rows(1));
    Instant old = Instant.now().minusSeconds(600);
    repository.claimDataset(id, old, old).orElseThrow();
    script(done("SUCCESS", null));

    drain(worker(10_000, false), Lane.ANY);

    assertThat(status(id)).isEqualTo("DONE");
  }

  @Test
  void 반영하는_동안_종료가_시작되면_SMALL_줄은_정리를_집지_않는다() {
    TableGraphSyncProcessor stopping = Mockito.mock(TableGraphSyncProcessor.class);
    // 테넌트에 들어설 때는 아니고, 반영을 마친 뒤에는 종료 중이다.
    Mockito.when(stopping.isStopping()).thenReturn(false, true);
    DeletedDatasetGraphCleaner cleaner = Mockito.mock(DeletedDatasetGraphCleaner.class);
    TableGraphSyncWorker worker =
        new TableGraphSyncWorker(
            Mockito.mock(TableGraphSyncRepository.class),
            stopping,
            cleaner,
            tenantRunner,
            true,
            50,
            10_000,
            180);

    worker.runLaneOnce(Lane.SMALL);

    Mockito.verify(stopping, Mockito.atLeast(2)).isStopping();
    Mockito.verify(cleaner, Mockito.never()).cleanOne(Mockito.anyLong());
  }

  // ---- 도우미 ----

  /** 처리기가 남긴 로그(문구와 예외 스택)를 모은다. */
  private static String logsOf(Runnable action) {
    Logger logger = (Logger) LoggerFactory.getLogger(TableGraphSyncProcessor.class);
    ListAppender<ILoggingEvent> appender = new ListAppender<>();
    appender.start();
    logger.addAppender(appender);
    try {
      action.run();
    } finally {
      logger.detachAppender(appender);
    }
    StringBuilder out = new StringBuilder();
    for (ILoggingEvent event : appender.list) {
      out.append(event.getFormattedMessage()).append('\n');
      if (event.getThrowableProxy() != null) {
        out.append(ThrowableProxyUtil.asString(event.getThrowableProxy()));
      }
    }
    return out.toString();
  }

  private TableGraphSyncProcessor processor(long threshold, Duration stall, Clock clock) {
    return processor(gate, threshold, stall, clock);
  }

  private TableGraphSyncProcessor processor(
      TableGraphSyncPolicyGate policy, long threshold, Duration stall, Clock clock) {
    return new TableGraphSyncProcessor(
        repository,
        source,
        policy,
        new TableProjectionClient("http://localhost:" + agent.port(), "test-internal-token"),
        ingestService,
        threshold,
        stall,
        Duration.ofSeconds(60),
        clock);
  }

  /** 행 수 세기 제한이 1초인 처리기. */
  private TableGraphSyncProcessor quickCountProcessor(long threshold) {
    return new TableGraphSyncProcessor(
        repository,
        source,
        gate,
        new TableProjectionClient("http://localhost:" + agent.port(), "test-internal-token"),
        ingestService,
        threshold,
        Duration.ofMinutes(5),
        Duration.ofSeconds(1),
        Clock.systemUTC());
  }

  /** 풀 밖 연결이 표를 배타 잠금한다 — 돌려준 함수를 부르면 풀린다(세기가 잠금을 기다리다 제한에 걸린다). */
  private Runnable lockTable(long datasetId) {
    try {
      Connection holder = DataStoreTestConnections.openRuntime(env);
      try (Statement lock = holder.createStatement()) {
        lock.execute(
            "LOCK TABLE "
                + DataSchema.qualify(tables.get(datasetId))
                + " IN ACCESS EXCLUSIVE MODE");
      }
      return () -> {
        try (holder) {
          holder.rollback();
        } catch (SQLException e) {
          throw new IllegalStateException(e);
        }
      };
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  private TableGraphSyncWorker worker(long threshold, boolean enabled) {
    return new TableGraphSyncWorker(
        repository,
        processor,
        // 정리는 DeletedDatasetGraphCleanerTest 가 본다 — 남은 정리 예정이 「처리한 것 없음」 단언을 흔들지 않게 가짜를 준다.
        Mockito.mock(DeletedDatasetGraphCleaner.class),
        tenantRunner,
        enabled,
        50,
        threshold,
        180);
  }

  /** 다른 시험이 남긴 작업이 있어도 이 시험의 것까지 돌도록 일감이 없을 때까지 돌린다. */
  private void drain(TableGraphSyncWorker worker, Lane lane) {
    for (int i = 0; i < 20 && worker.runLaneOnce(lane); i++) {}
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  private TableGraphSyncJob claim(long datasetId) {
    Instant now = Instant.now();
    return repository.claimDataset(datasetId, now, now.minusSeconds(180)).orElseThrow();
  }

  private void run(long datasetId) {
    processor.process(claim(datasetId), DEFAULT_TEST_TENANT_ID, Lane.ANY);
  }

  private static List<Map<String, Object>> rows(int count) {
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < count; i++) rows.add(Map.of("name", "n" + i));
    return rows;
  }

  /** 활성 매핑(name·big·price·memo)이 있는 표 데이터셋을 만들고 행을 넣는다. */
  private long dataset(List<Map<String, Object>> rows) {
    String table = "tgwk_" + System.nanoTime();
    long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    table,
                    table,
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        column("name", "TEXT"),
                        column("big", "INTEGER"),
                        column("price", "DECIMAL"),
                        column("memo", "TEXT")),
                    null),
                userId)
            .id();
    datasetIds.add(id);
    tables.put(id, table);
    List<Map<String, Object>> filled = new ArrayList<>();
    for (Map<String, Object> row : rows) {
      Map<String, Object> full = new java.util.HashMap<>();
      full.put("name", null);
      full.put("big", null);
      full.put("price", null);
      full.put("memo", null);
      full.putAll(row);
      filled.add(full);
    }
    rowService.insertBatch(
        table,
        List.of("name", "big", "price", "memo"),
        filled,
        Map.of("big", "INTEGER", "price", "DECIMAL"));
    mapping(id, "memo");
    return id;
  }

  private static DatasetColumnRequest column(String name, String type) {
    return new DatasetColumnRequest(name, name, type, null, true, false, null);
  }

  private void mapping(long datasetId, String lastColumn) {
    mappingRepository.upsert(
        datasetId,
        ontologyId,
        "{\"entities\":[{\"entityType\":\"Item\",\"nameColumn\":\"name\",\"properties\":["
            + "{\"column\":\"big\",\"propertyName\":\"big\"},"
            + "{\"column\":\"price\",\"propertyName\":\"price\"},"
            + "{\"column\":\""
            + lastColumn
            + "\",\"propertyName\":\"memo\"}]}],\"relations\":[]}",
        "active",
        userId);
  }

  private TableGraphSyncRow row(long datasetId) {
    return repository.findByDataset(datasetId).orElseThrow();
  }

  private String status(long datasetId) {
    return inTenantFixture(
        () ->
            (String)
                dsl.fetchValue(
                    "select status from table_graph_sync where dataset_id = ?", datasetId));
  }

  private static String counts() {
    return "\"progress\":0,\"rowsDone\":0,";
  }

  private static String reply(String rest) {
    return reply(0, rest);
  }

  private static String reply(int progress, String rest) {
    return "{\"progress\":" + progress + ",\"rowsDone\":0," + rest + "}";
  }

  private static String needRows(int page) {
    return reply("\"state\":\"need\",\"need\":\"rows\",\"page\":" + page);
  }

  private static String need(String what) {
    return reply("\"state\":\"need\",\"need\":\"" + what + "\"");
  }

  private static String working() {
    return reply("\"state\":\"working\"");
  }

  private static String done(String outcome, String reason) {
    return reply(
        "\"state\":\"done\",\"outcome\":\""
            + outcome
            + "\","
            + (reason == null ? "" : "\"reason\":\"" + reason + "\",")
            + "\"summary\":{\"datasetId\":1,\"rowCount\":3,\"nodeCount\":2,\"edgeCount\":1,"
            + "\"pageCount\":1,\"cleanup\":{}}");
  }

  private static ResponseDefinitionBuilder json(String body) {
    return aResponse().withHeader("Content-Type", "application/json").withBody(body);
  }

  /** 시작 호출이 첫 답을, 이어지는 next 호출이 차례로 나머지를 돌려준다. */
  private void script(String... replies) {
    agent.stubFor(
        post(urlEqualTo(BASE)).willReturn(json("{\"runId\":\"r1\",\"reply\":" + replies[0] + "}")));
    for (int i = 1; i < replies.length; i++) {
      agent.stubFor(
          post(urlEqualTo(NEXT))
              .inScenario("run")
              .whenScenarioStateIs(i == 1 ? Scenario.STARTED : "s" + i)
              .willReturn(json(replies[i]))
              .willSetStateTo("s" + (i + 1)));
    }
  }

  private static JsonNode body(com.github.tomakehurst.wiremock.verification.LoggedRequest request) {
    return AppJsonWebClients.sharedMapper().readTree(request.getBodyAsString());
  }

  private List<JsonNode> nextBodies() {
    return agent.findAll(postRequestedFor(urlEqualTo(NEXT))).stream()
        .map(TableGraphSyncWorkerTest::body)
        .toList();
  }

  /** next 로 보낸 답들. */
  private List<JsonNode> answers() {
    return nextBodies().stream().map(b -> b.get("answer")).toList();
  }

  private static List<Long> ids(JsonNode answer) {
    List<Long> ids = new ArrayList<>();
    answer.get("rows").forEach(r -> ids.add(r.get("id").asLong()));
    return ids;
  }

  /** 읽을 때마다 일정하게 앞으로 가는 시계 — 멈춤 판정을 실제로 기다리지 않고 본다. */
  private static final class SteppingClock extends Clock {
    private final Duration step;
    private Instant now = Instant.now();

    SteppingClock(Duration step) {
      this.step = step;
    }

    @Override
    public Instant instant() {
      now = now.plus(step);
      return now;
    }

    @Override
    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(ZoneId zone) {
      return this;
    }
  }
}
