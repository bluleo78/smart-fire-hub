package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.graphreview.service.GraphMutationClient;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WD-1764: 문서를 다시 적재한 뒤 부르는 정리 API — 근거가 모두 사라진 대기 항목만 지우고, 적재하는 동안 문서가 바뀌었거나 처리되지 않은 문서가 있으면 아무것도
 * 지우지 않는지 실제 DB·RLS 와 HTTP 경로로 확인한다.
 */
@AutoConfigureMockMvc
class ReviewItemLostEvidenceCleanupTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/graphrag/review-items";
  private static final String CLEANUP = BASE + "/cleanup-lost-evidence";
  private static final String CHANGED = "적재하는 동안 문서가 바뀌었습니다";
  private static final String NOT_COMPLETED = "처리 중이거나 처리에 실패한 문서가 있습니다";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;

  @MockitoBean private GraphMutationClient mutationClient;

  private SecurityFixture fx;
  private String marker;
  private long user;
  private long role;
  private long dataset;
  private final List<Long> datasets = new ArrayList<>();
  private final List<Long> extraUsers = new ArrayList<>();
  private final List<Long> extraRoles = new ArrayList<>();

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    marker = "rilc" + System.nanoTime();
    user = fx.createUser("rilc");
    fx.removeUserRole(user);
    role = fx.createRole("rilc_r_" + marker, fx.levelId("공개"), "dataset:read", "dataset:write");
    fx.assignRole(user, role);
    datasets.clear();
    extraUsers.clear();
    extraRoles.clear();
    dataset = createDataset("", "공개");
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    // decided_by FK 가 사용자 삭제를 막지 않도록 항목을 먼저 지운다.
    for (long id : datasets) {
      inTenantFixture(() -> dsl.execute("delete from graph_review_item where dataset_id = ?", id));
      fx.deleteDatasetRow(id);
    }
    fx.deleteUser(user);
    extraUsers.forEach(fx::deleteUser);
    fx.deleteRole(role);
    extraRoles.forEach(fx::deleteRole);
  }

  @Test
  @DisplayName("근거가 모두 사라진 그 데이터셋의 대기 항목만 지운다")
  void removesOnlyLostPendingItemsOfThatDataset() throws Exception {
    long gone = insertDocument(dataset);
    long kept = insertDocument(dataset);
    long alive = insertChunk(dataset, kept, 0);
    long lost = register(dataset, "사라짐", insertChunk(dataset, gone, 0));
    long approved = register(dataset, "승인", insertChunk(dataset, gone, 1));
    long rejected = register(dataset, "거부", insertChunk(dataset, gone, 2));
    long noEvidence = register(dataset, "근거없음");
    long partly = register(dataset, "일부", insertChunk(dataset, gone, 3), alive);
    long replaced = register(dataset, "재등록", insertChunk(dataset, gone, 4));
    long other = createDataset("_other", "공개");
    long otherGone = insertDocument(other);
    long otherLost = register(other, "남의것", insertChunk(other, otherGone, 0));
    decide(approved, "approved");
    decide(rejected, "rejected");
    deleteDocument(gone);
    deleteDocument(otherGone);
    // 같은 키를 새 근거로 다시 등록하면 새 항목으로 바뀐다(WD-1759) — 살아 있는 근거라 지우지 않는다.
    long renewed = register(dataset, "재등록", alive);

    JsonNode body = cleanup(dataset, List.of(alive));

    assertThat(body.path("removed").asInt()).isEqualTo(1);
    assertThat(body.path("skippedReason").isNull()).isTrue();
    assertThat(itemIds(dataset))
        .containsExactlyInAnyOrder(approved, rejected, noEvidence, partly, renewed)
        .doesNotContain(lost, replaced);
    assertThat(itemIds(other)).containsExactly(otherLost);
    verifyNoInteractions(mutationClient);
  }

  @Test
  @DisplayName("정리된 항목은 결정이 남지 않고 같은 키로 다시 등록할 수 있다")
  void removedItemCanBeRegisteredAgain() throws Exception {
    long gone = insertDocument(dataset);
    long id = register(dataset, "누전", insertChunk(dataset, gone, 0));
    deleteDocument(gone);

    assertThat(cleanup(dataset, List.of()).path("removed").asInt()).isEqualTo(1);
    assertThat(lookupEntity("누전")).isEqualTo("none");

    long alive = insertChunk(dataset, insertDocument(dataset), 0);
    long again = register(dataset, "누전", alive);
    assertThat(again).isNotEqualTo(id);
    assertThat(lookupEntity("누전")).isEqualTo("pending");
  }

  @Test
  @DisplayName("문서를 모두 지운 데이터셋은 빈 청크 목록으로 정리한다")
  void emptyDataset_withEmptyChunkIds_isCleaned() throws Exception {
    long gone = insertDocument(dataset);
    register(dataset, "사라짐", insertChunk(dataset, gone, 0));
    deleteDocument(gone);

    JsonNode body = cleanup(dataset, List.of());

    assertThat(body.path("removed").asInt()).isEqualTo(1);
    assertThat(itemIds(dataset)).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(strings = {"fewer", "more", "different"})
  @DisplayName("보낸 청크가 지금 청크와 다르면 아무것도 지우지 않는다")
  void skipsWhenChunksChanged(String kind) throws Exception {
    long gone = insertDocument(dataset);
    long kept = insertDocument(dataset);
    long first = insertChunk(dataset, kept, 0);
    long second = insertChunk(dataset, kept, 1);
    long lost = register(dataset, "사라짐", insertChunk(dataset, gone, 0));
    deleteDocument(gone);
    List<Long> sent =
        switch (kind) {
          case "fewer" -> List.of(first);
          case "more" -> List.of(first, second, second + 1000);
          default -> List.of(first, second + 1000);
        };

    JsonNode body = cleanup(dataset, sent);

    assertThat(body.path("removed").asInt()).isZero();
    assertThat(body.path("skippedReason").asString()).isEqualTo(CHANGED);
    assertThat(itemIds(dataset)).containsExactly(lost);
  }

  @ParameterizedTest
  @ValueSource(strings = {"PENDING", "PARSING", "EMBEDDING", "FAILED"})
  @DisplayName("처리가 끝나지 않았거나 실패한 문서가 있으면 아무것도 지우지 않는다")
  void skipsWhenDocumentNotCompleted(String status) throws Exception {
    long gone = insertDocument(dataset);
    long lost = register(dataset, "사라짐", insertChunk(dataset, gone, 0));
    deleteDocument(gone);
    insertDocument(dataset, status);

    JsonNode body = cleanup(dataset, List.of());

    assertThat(body.path("removed").asInt()).isZero();
    assertThat(body.path("skippedReason").asString()).isEqualTo(NOT_COMPLETED);
    assertThat(itemIds(dataset)).containsExactly(lost);
  }

  @Test
  @DisplayName("볼 수 없는 데이터셋의 정리 요청은 없는 데이터셋과 같은 404 다")
  void hiddenDataset_is404() throws Exception {
    long hidden = createDataset("_hidden", "민감");

    Response response = send(token(user), body(hidden, List.of()));
    Response missing = send(token(user), body(Long.MAX_VALUE, List.of()));

    assertThat(response.status()).isEqualTo(404);
    assertThat(missing.status()).isEqualTo(404);
    // 라우트가 없어서 난 404 가 아니라 데이터셋 조회 거부인지 본다.
    String message = response.body().path("message").asString();
    assertThat(message)
        .startsWith("데이터셋을 찾을 수 없습니다")
        .isEqualTo(missing.body().path("message").asString());
  }

  @Test
  @DisplayName("datasetId 나 chunkIds 가 없으면 400 이다")
  void missingDatasetIdOrChunkIds_is400() throws Exception {
    ObjectNode noDataset = om.createObjectNode();
    noDataset.putArray("chunkIds");
    ObjectNode noChunks = om.createObjectNode().put("datasetId", dataset);

    assertThat(send(token(user), noDataset).status()).isEqualTo(400);
    assertThat(send(token(user), noChunks).status()).isEqualTo(400);
  }

  @Test
  @DisplayName("쓰기 권한이 없으면 403 이다")
  void withoutWritePermission_is403() throws Exception {
    long reader = fx.createUser("rilc_ro");
    extraUsers.add(reader);
    fx.removeUserRole(reader);
    long readRole = fx.createRole("rilc_ro_" + marker, fx.levelId("공개"), "dataset:read");
    extraRoles.add(readRole);
    fx.assignRole(reader, readRole);

    assertThat(send(token(reader), body(dataset, List.of())).status()).isEqualTo(403);
  }

  @Test
  @DisplayName("승인이 행을 잠그고 있는 항목은 커밋 뒤에도 지우지 않는다")
  void concurrentApproval_isNotDeleted() throws Exception {
    long gone = insertDocument(dataset);
    long id = register(dataset, "사라짐", insertChunk(dataset, gone, 0));
    deleteDocument(gone);
    CountDownLatch locked = new CountDownLatch(1);
    // 승인 흉내 — 행을 잠그고 approved 로 바꾼 뒤 커밋하기 전까지 머문다.
    CompletableFuture<Void> approval =
        CompletableFuture.runAsync(
            () ->
                inTenantFixture(
                    () -> {
                      dsl.execute("select id from graph_review_item where id = ? for update", id);
                      dsl.execute(
                          "update graph_review_item set status = 'approved' where id = ?", id);
                      locked.countDown();
                      sleep(1000);
                    }));
    assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();

    JsonNode body = cleanup(dataset, List.of());
    approval.get(15, TimeUnit.SECONDS);

    assertThat(body.path("removed").asInt()).isZero();
    assertThat(statusOf(id)).isEqualTo("approved");
  }

  private static void sleep(long ms) {
    try {
      Thread.sleep(ms);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  /** 응답의 상태 코드와 본문. */
  private record Response(int status, JsonNode body) {}

  private ObjectNode body(long datasetId, List<Long> chunkIds) {
    ObjectNode body = om.createObjectNode().put("datasetId", datasetId);
    var arr = body.putArray("chunkIds");
    chunkIds.forEach(arr::add);
    return body;
  }

  private Response send(String token, ObjectNode body) throws Exception {
    var response =
        mockMvc
            .perform(
                post(CLEANUP)
                    .header("Authorization", token)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body.toString()))
            .andReturn()
            .getResponse();
    return new Response(response.getStatus(), om.readTree(response.getContentAsString()));
  }

  /** 정리를 부르고 200 응답 본문을 돌려준다. */
  private JsonNode cleanup(long datasetId, List<Long> chunkIds) throws Exception {
    Response response = send(token(user), body(datasetId, chunkIds));
    assertThat(response.status()).isEqualTo(200);
    return response.body();
  }

  private String token(long userId) {
    return "Bearer " + jwt.generateAccessToken(userId, marker, DEFAULT_TEST_TENANT_ID);
  }

  private long createDataset(String suffix, String level) {
    long id = fx.createDatasetRow(marker + suffix, fx.levelId(level), user);
    datasets.add(id);
    return id;
  }

  /** 엔티티 대기 항목을 등록 API 로 만들고 id 를 돌려준다. 청크를 안 주면 근거 없이 등록한다. */
  private long register(long datasetId, String name, long... chunkIds) throws Exception {
    ObjectNode body = om.createObjectNode().put("datasetId", datasetId);
    body.put("entityType", "Alpha").put("name", name);
    if (chunkIds.length > 0) {
      var arr = body.putArray("sourceChunkIds");
      for (long c : chunkIds) arr.add(c);
    }
    var response =
        mockMvc
            .perform(
                post(BASE + "/entity/pending")
                    .header("Authorization", token(user))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body.toString()))
            .andReturn()
            .getResponse();
    assertThat(response.getStatus()).isEqualTo(200);
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "select max(id) from graph_review_item where dataset_id = ?", datasetId))
                .longValue());
  }

  private String lookupEntity(String name) throws Exception {
    var response =
        mockMvc
            .perform(
                get(BASE + "/entity/lookup")
                    .param("entityType", "Alpha")
                    .param("name", name)
                    .header("Authorization", token(user)))
            .andReturn()
            .getResponse();
    assertThat(response.getStatus()).isEqualTo(200);
    return om.readTree(response.getContentAsString()).path("status").asString();
  }

  private void decide(long id, String status) {
    inTenantFixture(
        () -> dsl.execute("update graph_review_item set status = ? where id = ?", status, id));
  }

  private List<Long> itemIds(long datasetId) {
    return inTenantFixture(
        () ->
            dsl.fetch("select id from graph_review_item where dataset_id = ?", datasetId)
                .getValues(0, Long.class));
  }

  private String statusOf(long id) {
    return inTenantFixture(
        () -> dsl.fetchValue("select status from graph_review_item where id = ?", id).toString());
  }

  private long insertDocument(long datasetId) {
    return insertDocument(datasetId, "COMPLETED");
  }

  private long insertDocument(long datasetId, String status) {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "insert into document_file (dataset_id, original_name, mime_type,"
                            + " file_size, storage_path, uploaded_by, status) values (?, 'f.txt',"
                            + " 'text/plain', 1, 'p', ?, ?) returning id",
                        datasetId,
                        user,
                        status))
                .longValue());
  }

  private long insertChunk(long datasetId, long fileId, int index) {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "insert into document_chunk (document_file_id, dataset_id, chunk_index,"
                            + " content) values (?, ?, ?, '원문') returning id",
                        fileId,
                        datasetId,
                        index))
                .longValue());
  }

  private void deleteDocument(long fileId) {
    inTenantFixture(() -> dsl.execute("delete from document_file where id = ?", fileId));
  }
}
