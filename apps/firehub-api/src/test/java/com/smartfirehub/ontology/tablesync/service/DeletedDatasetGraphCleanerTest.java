package com.smartfirehub.ontology.tablesync.service;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.equalTo;
import static com.github.tomakehurst.wiremock.client.WireMock.matching;
import static com.github.tomakehurst.wiremock.client.WireMock.matchingJsonPath;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.postRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.urlEqualTo;
import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.global.util.AppJsonWebClients;
import com.smartfirehub.ontology.binding.BindOntologyRequest;
import com.smartfirehub.ontology.binding.DatasetOntologyService;
import com.smartfirehub.ontology.graphread.GraphReadGate;
import com.smartfirehub.ontology.repository.GraphCleanupTarget;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncWorker.Lane;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TestUsers;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/** 삭제한 표 데이터셋의 그래프 정리(WD-2041) — 실제 DB 로 돌리고 ai-agent 는 WireMock 이 흉내 낸다. */
class DeletedDatasetGraphCleanerTest extends IntegrationTestBase {

  private static final String PATH = "/agent/graph/dataset-cleanups";

  private static final WireMockServer agent =
      new WireMockServer(WireMockConfiguration.wireMockConfig().dynamicPort());

  @Autowired private GraphOntologySourceRepository sources;
  @Autowired private TenantScopedRunner tenantRunner;
  @Autowired private DatasetService datasetService;
  @Autowired private DatasetOntologyService bindingService;
  @Autowired private OntologyService ontologyService;
  @Autowired private GraphReadGate gate;
  @Autowired private ClearanceResolver clearanceResolver;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private PlatformTransactionManager transactionManager;

  private Long userId;
  private final List<Long> ontologyIds = new ArrayList<>();
  private final List<Long> datasetIds = new ArrayList<>();
  private DeletedDatasetGraphCleaner cleaner;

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
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd2041cl", DEFAULT_TEST_TENANT_ID);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.clearContext();
    // 다른 테스트가 지운 데이터셋의 정리 예정이 남아 있으면 그것을 먼저 집는다.
    inTenantFixture(
        () -> dsl.execute("delete from graph_ontology_source where cleanup_due_at is not null"));
    cleaner =
        new DeletedDatasetGraphCleaner(
            sources, new TableProjectionClient(agent.baseUrl(), "test-token"));
  }

  @AfterEach
  void cleanup() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasetIds.forEach(datasetService::deleteDataset);
    inTenantFixture(
        () -> dsl.execute("delete from graph_ontology_source where cleanup_due_at is not null"));
    ontologyIds.forEach(
        id -> OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, id));
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  @Test
  void clean_인_온톨로지의_출처만_지운다() {
    long first = ontology("WD-2041 정리 1");
    long second = ontology("WD-2041 정리 2");
    long id = dataset();
    record(first, id);
    record(second, id);
    delete(id);
    answer(result(first, true) + "," + result(second, false));

    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isTrue();

    assertThat(sources.findOntologyIds(id)).containsExactly(second);
    agent.verify(
        postRequestedFor(urlEqualTo(PATH))
            .withHeader("Authorization", matching("Internal .+"))
            .withHeader("X-On-Behalf-Of-Tenant", equalTo(String.valueOf(DEFAULT_TEST_TENANT_ID))));
    JsonNode body =
        AppJsonWebClients.sharedMapper()
            .readTree(agent.findAll(postRequestedFor(urlEqualTo(PATH))).get(0).getBodyAsString());
    assertThat(body.get("datasetId").asLong()).isEqualTo(id);
    assertThat(body.get("ontologyIds").size()).isEqualTo(2);
    assertThat(body.get("ontologyIds").get(0).asLong()).isEqualTo(first);
    assertThat(body.get("ontologyIds").get(1).asLong()).isEqualTo(second);
  }

  @Test
  void 함께_삭제한_다른_데이터셋을_알려_준다() {
    long ontology = ontology("WD-2041 함께 삭제");
    long first = dataset();
    long second = dataset();
    record(ontology, first);
    record(ontology, second);
    delete(first);
    delete(second);
    answer(result(ontology, true));

    cleaner.cleanOne(DEFAULT_TEST_TENANT_ID);

    JsonNode body =
        AppJsonWebClients.sharedMapper()
            .readTree(agent.findAll(postRequestedFor(urlEqualTo(PATH))).get(0).getBodyAsString());
    assertThat(body.get("datasetId").asLong()).isEqualTo(first);
    assertThat(body.get("deletedDatasetIds").size()).isEqualTo(1);
    assertThat(body.get("deletedDatasetIds").get(0).asLong()).isEqualTo(second);
  }

  @Test
  void 함께_쓰던_표를_나중에_지우면_먼저_지운_표의_정리도_기다리지_않고_다시_한다() {
    long ontology = ontology("WD-2041 시차 삭제");
    long first = dataset();
    long second = dataset();
    record(ontology, first);
    record(ontology, second);
    delete(first);
    answer(result(ontology, false));
    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isTrue();
    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isFalse(); // 물러나 있다

    delete(second);
    answer(result(ontology, true));

    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isTrue();
    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isTrue();
    assertThat(canRead(ontology)).isTrue();
  }

  @Test
  void 먼저_지운_표를_집는_중에_삭제해도_교착_없이_기다렸다가_바로_다시_하게_한다() throws Exception {
    long firstOntology = ontology("WD-2041 집는 중 1");
    long secondOntology = ontology("WD-2041 집는 중 2");
    long first = dataset();
    long second = dataset();
    record(firstOntology, first);
    record(secondOntology, first);
    record(secondOntology, second);
    delete(first);
    AtomicBoolean claimed = new AtomicBoolean();

    // 집은 채 커밋하지 않는다 — 그동안 삭제 쪽에는 first 의 옛 예정(이미 때가 된 것)이 보인다.
    var outcome =
        PausedTransactionRace.run(
            new TransactionTemplate(transactionManager),
            DEFAULT_TEST_TENANT_ID,
            () -> claimed.set(sources.claimDueCleanup(Instant.now()).isPresent()),
            () -> {
              datasetService.deleteDataset(second);
              return true;
            });

    assertThat(claimed).isTrue();
    assertThat(outcome.secondBlocked()).isTrue(); // 삭제가 first 의 행 잠금을 기다렸다
    assertThat(outcome.secondError()).isNull();
    datasetIds.remove(second);

    // 다시 잡혔으면 둘 다 바로 집힌다 — 아니면 first 는 1분 뒤에야 집힌다.
    List<Long> due = new ArrayList<>();
    for (int i = 0; i < 2; i++) {
      sources
          .claimDueCleanup(Instant.now().plusMillis(10))
          .ifPresent(target -> due.add(target.datasetId()));
    }
    assertThat(due).containsExactly(second, first);
  }

  @Test
  void 정리가_끝나면_일반_사용자에게_다시_열린다() {
    long ontology = ontology("WD-2041 열람");
    long id = dataset();
    record(ontology, id);
    assertThat(canRead(ontology)).isTrue();
    delete(id);
    assertThat(canRead(ontology)).isFalse();
    answer(result(ontology, true));

    cleaner.cleanOne(DEFAULT_TEST_TENANT_ID);

    assertThat(canRead(ontology)).isTrue();
  }

  @Test
  void ai_agent_가_500_이면_출처가_남고_미뤄진다() {
    long ontology = ontology("WD-2041 실패");
    long id = dataset();
    record(ontology, id);
    delete(id);
    agent.stubFor(post(urlEqualTo(PATH)).willReturn(aResponse().withStatus(500)));

    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isTrue();
    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isFalse();

    assertThat(sources.findOntologyIds(id)).containsExactly(ontology);
    assertThat(canRead(ontology)).isFalse();
    agent.verify(1, postRequestedFor(urlEqualTo(PATH)));
  }

  @Test
  void 연결만_한_데이터셋도_정리되면_출처가_지워진다() {
    long ontology = ontology("WD-2041 연결만");
    long id = dataset();
    bindingService.bind(id, new BindOntologyRequest(ontology, null, null, null, null), userId);
    assertThat(sources.findOntologyIds(id)).containsExactly(ontology);
    delete(id);
    answer(result(ontology, true));

    assertThat(cleaner.cleanOne(DEFAULT_TEST_TENANT_ID)).isTrue();

    assertThat(sources.findOntologyIds(id)).isEmpty();
    agent.verify(1, postRequestedFor(urlEqualTo(PATH)));
  }

  @Test
  void 확인되지_않은_온톨로지_id_만_경고로_남기고_응답_본문은_싣지_않는다() {
    long first = ontology("WD-2041 경고 1");
    long second = ontology("WD-2041 경고 2");
    long third = ontology("WD-2041 경고 3");
    long id = dataset();
    record(first, id);
    record(second, id);
    record(third, id);
    delete(id);
    // second 는 남았다고 답하고 third 는 결과에서 뺀다.
    answer(
        result(first, true)
            + ",{\"ontologyId\":"
            + second
            + ",\"clean\":false,\"detail\":\"SECRET-ROW-VALUE\"}");

    List<ILoggingEvent> logged = logsOf(() -> cleaner.cleanOne(DEFAULT_TEST_TENANT_ID));

    assertThat(logged).hasSize(1);
    assertThat(logged.get(0).getLevel()).isEqualTo(Level.WARN);
    assertThat(logged.get(0).getFormattedMessage())
        .isEqualTo(
            "삭제한 데이터셋의 그래프 정리 미완료: datasetId="
                + id
                + " ontologyIds=["
                + second
                + ", "
                + third
                + "]");
    assertThat(logged.get(0).getThrowableProxy()).isNull();
    assertThat(sources.findOntologyIds(id)).containsExactly(second, third);
  }

  @Test
  void 모두_확인되면_로그가_없고_요청하지_않은_id_는_지우지_않는다() {
    GraphOntologySourceRepository repository = Mockito.mock(GraphOntologySourceRepository.class);
    TableProjectionClient client = Mockito.mock(TableProjectionClient.class);
    GraphCleanupTarget target = new GraphCleanupTarget(5L, List.of(1L), List.of());
    Mockito.when(repository.claimDueCleanup(Mockito.any())).thenReturn(Optional.of(target));
    Mockito.when(client.cleanupDataset(DEFAULT_TEST_TENANT_ID, target))
        .thenReturn(
            List.of(
                new TableProjectionClient.CleanupResult(1L, true),
                new TableProjectionClient.CleanupResult(2L, true)));
    DeletedDatasetGraphCleaner mocked = new DeletedDatasetGraphCleaner(repository, client);

    List<ILoggingEvent> logged = logsOf(() -> mocked.cleanOne(DEFAULT_TEST_TENANT_ID));

    assertThat(logged).isEmpty();
    Mockito.verify(repository).removeCleaned(5L, 1L);
    Mockito.verify(repository, Mockito.never()).removeCleaned(5L, 2L);
  }

  /** 정리기가 남긴 로그를 모은다. */
  private static List<ILoggingEvent> logsOf(Runnable action) {
    Logger logger = (Logger) LoggerFactory.getLogger(DeletedDatasetGraphCleaner.class);
    ListAppender<ILoggingEvent> appender = new ListAppender<>();
    appender.start();
    logger.addAppender(appender);
    try {
      action.run();
    } finally {
      logger.detachAppender(appender);
    }
    return appender.list;
  }

  @Test
  void SMALL_줄만_정리를_집는다() {
    long ontology = ontology("WD-2041 줄");
    long id = dataset();
    record(ontology, id);
    delete(id);
    answer(result(ontology, true));
    // 반영 작업은 집지 않게 가짜 저장소를 준다 — 여기서는 정리만 본다.
    TableGraphSyncWorker worker =
        new TableGraphSyncWorker(
            Mockito.mock(TableGraphSyncRepository.class),
            Mockito.mock(TableGraphSyncProcessor.class),
            cleaner,
            tenantRunner,
            true,
            50,
            10_000,
            180);
    var forThisDataset =
        postRequestedFor(urlEqualTo(PATH))
            .withRequestBody(matchingJsonPath("$.datasetId", equalTo(String.valueOf(id))));

    assertThat(worker.runLaneOnce(Lane.ANY)).isFalse();
    agent.verify(0, forThisDataset);

    assertThat(worker.runLaneOnce(Lane.SMALL)).isTrue();
    agent.verify(1, forThisDataset);
  }

  private long ontology(String domain) {
    long id = OntologyTestSupport.createWithStatus(ontologyService, domain, "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    ontologyIds.add(id);
    return id;
  }

  private long dataset() {
    long id = DatasetLinkTestSupport.createTableDataset(datasetService, "wd2041cl", userId);
    datasetIds.add(id);
    return id;
  }

  private void record(long ontologyId, long datasetId) {
    sources.record(ontologyId, datasetId);
  }

  private void delete(long datasetId) {
    datasetService.deleteDataset(datasetId);
    datasetIds.remove(datasetId);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  private boolean canRead(long ontologyId) {
    return gate.canRead(clearanceResolver.resolve(userId), ontologyId);
  }

  private static String result(long ontologyId, boolean clean) {
    return "{\"ontologyId\":" + ontologyId + ",\"clean\":" + clean + "}";
  }

  private static void answer(String results) {
    agent.stubFor(
        post(urlEqualTo(PATH))
            .willReturn(
                aResponse()
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"results\":[" + results + "]}")));
  }
}
