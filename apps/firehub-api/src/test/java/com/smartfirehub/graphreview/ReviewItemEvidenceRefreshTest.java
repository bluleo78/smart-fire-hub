package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WD-1759: 문서를 바꿔 다시 적재하면 청크 id 가 새로 매겨진다. 근거를 잃은 대기 항목이 같은 키의 재등록으로 새 근거를 되찾는지, 실제 DB·RLS 와 HTTP
 * 등록 경로(바깥 트랜잭션 없음)로 확인한다.
 */
@AutoConfigureMockMvc
class ReviewItemEvidenceRefreshTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/graphrag/review-items";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;

  private SecurityFixture fx;
  private String marker;
  private long user;
  private long role;
  private long dataset;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    marker = "rier" + System.nanoTime();
    user = fx.createUser("rier");
    fx.removeUserRole(user);
    role = fx.createRole("rier_r_" + marker, fx.levelId("공개"), "dataset:read", "dataset:write");
    fx.assignRole(user, role);
    dataset = fx.createDatasetRow(marker, fx.levelId("공개"), user);
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    // decided_by FK 가 사용자 삭제를 막지 않도록 항목을 먼저 지운다.
    inTenantFixture(
        () -> dsl.execute("delete from graph_review_item where dedupe_key like ?", marker + "%"));
    fx.deleteDatasetRow(dataset);
    fx.deleteUser(user);
    fx.deleteRole(role);
  }

  @Test
  void reRegisterAfterDocumentReplaced_showsNewEvidence() throws Exception {
    long oldFile = insertDocument();
    register(insertChunk(oldFile, 0, "옛 원문"), "수천만원대");
    long id = itemId();
    assertThat(evidence(id)).extracting(n -> n.path("content").asString()).containsExactly("옛 원문");

    inTenantFixture(() -> dsl.execute("delete from document_file where id = ?", oldFile));
    assertThat(evidence(id)).isEmpty();
    long newChunk = insertChunk(insertDocument(), 0, "새 원문");
    register(newChunk, "약 3천만원");

    assertThat(itemCount()).isEqualTo(1);
    long newId = itemId();
    assertThat(evidence(newId))
        .extracting(n -> n.path("content").asString())
        .containsExactly("새 원문");
    assertThat(payload(newId).path("rawText").asString()).isEqualTo("약 3천만원");
    // 옛 화면에 떠 있던 항목을 승인하면 보지 않은 새 내용이 반영되지 않고 404 다.
    assertThat(newId).isNotEqualTo(id);
    assertThat(decide(id, "approve")).isEqualTo(404);
  }

  @Test
  void reRegisterAfterOneOfTwoDocumentsReplaced_showsCurrentEvidence() throws Exception {
    long fileA = insertDocument();
    long chunkB = insertChunk(insertDocument(), 0, "B 원문");
    registerSynonym(insertChunk(fileA, 0, "A 옛 원문"), chunkB);

    inTenantFixture(() -> dsl.execute("delete from document_file where id = ?", fileA));
    registerSynonym(insertChunk(insertDocument(), 0, "A 새 원문"), chunkB);

    assertThat(itemCount()).isEqualTo(1);
    assertThat(evidence(itemId()))
        .extracting(n -> n.path("content").asString())
        .containsExactlyInAnyOrder("A 새 원문", "B 원문");
  }

  @Test
  void samePropertyFromSecondChunk_keepsFirstValueAndEvidence() throws Exception {
    long file = insertDocument();
    long first = insertChunk(file, 0, "첫 원문");
    long second = insertChunk(file, 1, "둘째 원문");

    register(first, "수천만원대");
    register(second, "약 3천만원");

    long id = itemId();
    assertThat(payload(id).path("rawText").asString()).isEqualTo("수천만원대");
    assertThat(evidence(id)).extracting(n -> n.path("content").asString()).containsExactly("첫 원문");
  }

  @Test
  void reRegisterRejectedItem_staysRejected() throws Exception {
    long oldFile = insertDocument();
    register(insertChunk(oldFile, 0, "옛 원문"), "수천만원대");
    long id = itemId();
    assertThat(decide(id, "reject")).isEqualTo(200);
    JsonNode before = payload(id);

    inTenantFixture(() -> dsl.execute("delete from document_file where id = ?", oldFile));
    register(insertChunk(insertDocument(), 0, "새 원문"), "약 3천만원");

    assertThat(itemCount()).isEqualTo(1);
    assertThat(
            inTenantFixture(
                () ->
                    dsl.fetchValue("select status from graph_review_item where id = ?", id)
                        .toString()))
        .isEqualTo("rejected");
    assertThat(payload(id)).isEqualTo(before);
  }

  private long insertDocument() {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "insert into document_file (dataset_id, original_name, mime_type,"
                            + " file_size, storage_path, uploaded_by) values (?, 'f.txt',"
                            + " 'text/plain', 1, 'p', ?) returning id",
                        dataset,
                        user))
                .longValue());
  }

  private long insertChunk(long fileId, int index, String content) {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "insert into document_chunk (document_file_id, dataset_id, chunk_index,"
                            + " content) values (?, ?, ?, ?) returning id",
                        fileId,
                        dataset,
                        index,
                        content))
                .longValue());
  }

  private String token() {
    return "Bearer " + jwt.generateAccessToken(user, marker, DEFAULT_TEST_TENANT_ID);
  }

  /** 같은 키(entityKey=marker)의 속성 정규화 항목을 등록한다. */
  private void register(long chunkId, String rawText) throws Exception {
    String body =
        om.createObjectNode()
            .put("datasetId", dataset)
            .put("chunkId", chunkId)
            .put("entityKey", marker)
            .put("entityType", "T")
            .put("propertyName", "amount")
            .put("dataType", "number")
            .put("rawText", rawText)
            .toString();
    postPending("property", body);
  }

  /** 청크 둘에서 나온 동의어 항목을 등록한다 — 키 앞부분(entityType)을 marker 로 둬 정리 대상이 되게 한다. */
  private void registerSynonym(long chunkA, long chunkB) throws Exception {
    var body =
        om.createObjectNode()
            .put("datasetId", dataset)
            .put("entityType", marker)
            .put("nameA", "가")
            .put("nameB", "나")
            .put("similarity", 0.7)
            .put("rationale", "같음");
    body.putArray("sourceChunkIds").add(chunkA).add(chunkB);
    postPending("synonym", body.toString());
  }

  /** 승인·거부 요청의 응답 상태 코드. */
  private int decide(long id, String action) throws Exception {
    return mockMvc
        .perform(
            post(BASE + "/" + id + "/" + action)
                .header("Authorization", token())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  private void postPending(String type, String body) throws Exception {
    var response =
        mockMvc
            .perform(
                post(BASE + "/" + type + "/pending")
                    .header("Authorization", token())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body))
            .andReturn()
            .getResponse();
    assertThat(response.getStatus()).isEqualTo(200);
  }

  private Iterable<JsonNode> evidence(long id) throws Exception {
    var response =
        mockMvc
            .perform(get(BASE + "/" + id + "/evidence").header("Authorization", token()))
            .andReturn()
            .getResponse();
    assertThat(response.getStatus()).isEqualTo(200);
    return om.readTree(response.getContentAsString()).values();
  }

  private long itemId() {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "select id from graph_review_item where dataset_id = ?", dataset))
                .longValue());
  }

  private long itemCount() {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "select count(*) from graph_review_item where dataset_id = ?", dataset))
                .longValue());
  }

  private JsonNode payload(long id) {
    return om.readTree(
        inTenantFixture(
            () ->
                dsl.fetchValue("select payload from graph_review_item where id = ?", id)
                    .toString()));
  }
}
