package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.graphreview.service.GraphMutationClient;
import com.smartfirehub.ontology.dto.CreateOntologyRequest;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.SecurityFixture;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WD-1764: 문서를 지우면 근거 청크가 사라진다. 근거가 모두 사라진 대기 항목이 목록에서 사유로 표시되고 승인이 409 로 막히는지, 실제 DB·RLS 와 HTTP
 * 경로로 확인한다. 그래프(ai-agent)만 목으로 둔다.
 */
@AutoConfigureMockMvc
class ReviewItemLostEvidenceTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/graphrag/review-items";
  private static final String LOST = "원문이 바뀌어 근거가 없습니다";
  private static final String LOST_APPROVE = "원문이 바뀌어 근거가 없습니다. 문서를 다시 적재하면 정리됩니다.";
  private static final String LOST_ENTITY = "대기 중인 엔티티 「누전」의 원문이 바뀌었습니다. 문서를 다시 적재하세요";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;
  @Autowired private OntologyService ontologyService;

  @MockitoBean private GraphMutationClient mutationClient;

  private SecurityFixture fx;
  private String marker;
  private long user;
  private long role;
  private long dataset;
  private long ontology;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    marker = "rile" + System.nanoTime();
    user = fx.createUser("rile");
    fx.removeUserRole(user);
    role = fx.createRole("rile_r_" + marker, fx.levelId("공개"), "dataset:read", "dataset:write");
    fx.assignRole(user, role);
    dataset = fx.createDatasetRow(marker, fx.levelId("공개"), user);
    // 타입 Alpha(속성 amount)와 관계 NEAR 를 가진 온톨로지에 연결한다 — 정의 삭제 사유가 끼어들지 않게.
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(user, null, List.of()));
    ontology =
        ontologyService.createOntology(
            new CreateOntologyRequest(
                marker,
                List.of(
                    new OntologyResponse.EntityType(
                        "Alpha",
                        "가",
                        "표기 그대로",
                        "exact",
                        List.of(new OntologyResponse.Property("amount", "금액", "number", null)))),
                List.of(new OntologyResponse.Triple("Alpha", "NEAR", "Alpha", "근처")),
                "active"));
    SecurityContextHolder.clearContext();
    inTenantFixture(
        () ->
            dsl.execute(
                "insert into dataset_ontology (dataset_id, ontology_id) values (?, ?)",
                dataset,
                ontology));
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    // decided_by FK 가 사용자 삭제를 막지 않도록 항목을 먼저 지운다.
    inTenantFixture(
        () -> {
          dsl.execute("delete from graph_review_item where dataset_id = ?", dataset);
          dsl.execute("delete from dataset_ontology where dataset_id = ?", dataset);
        });
    fx.deleteDatasetRow(dataset);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontology);
    fx.deleteUser(user);
    fx.deleteRole(role);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "synonym_merge",
        "property_normalization",
        "entity_extraction",
        "relation_extraction"
      })
  @DisplayName("근거가 모두 사라진 항목은 목록 사유가 붙고 그래프 확인 요청에 싣지 않는다")
  void list_marksItemWhoseEvidenceIsAllGone(String type) throws Exception {
    long file = insertDocument();
    register(type, "잃음", insertChunk(file, 0));
    long lost = latestId();
    register("property_normalization", "남음", insertChunk(insertDocument(), 0));
    long alive = latestId();
    deleteDocument(file);

    Map<Long, String> reasons = reasons();

    assertThat(reasons.get(lost)).isEqualTo(LOST);
    assertThat(reasons.get(alive)).isNull();
    ArgumentCaptor<List<GraphMutationClient.TargetCheckRequest>> asked = captor();
    verify(mutationClient).checkTargets(asked.capture());
    assertThat(asked.getValue())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly(String.valueOf(alive));
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "synonym_merge",
        "property_normalization",
        "entity_extraction",
        "relation_extraction"
      })
  @DisplayName("근거가 모두 사라진 항목의 승인은 409 이고 pending 으로 남으며 그래프를 바꾸지 않는다")
  void approve_isRejectedWith409AndStaysPending(String type) throws Exception {
    long file = insertDocument();
    register(type, "잃음", insertChunk(file, 0));
    long id = latestId();
    deleteDocument(file);

    // 속성 항목도 정정값 없이 보낸다 — 정정값 누락(400)보다 근거 문구(409)가 먼저다.
    var response = decide(id, "approve");

    assertThat(response.status()).isEqualTo(409);
    assertThat(response.body().path("message").asString()).isEqualTo(LOST_APPROVE);
    assertThat(statusOf(id)).isEqualTo("pending");
    verifyNoInteractions(mutationClient);
  }

  @Test
  @DisplayName("근거가 사라진 항목도 거부할 수 있다")
  void reject_stillWorks() throws Exception {
    long file = insertDocument();
    register("entity_extraction", "잃음", insertChunk(file, 0));
    long id = latestId();
    deleteDocument(file);

    assertThat(decide(id, "reject").status()).isEqualTo(200);
    assertThat(statusOf(id)).isEqualTo("rejected");
  }

  @Test
  @DisplayName("근거가 일부만 사라졌거나 처음부터 없던 항목은 표시하지 않고 승인한다")
  void partlyLostEvidence_andNoEvidence_areNotBlocked() throws Exception {
    long file = insertDocument();
    register("synonym_merge", "일부", insertChunk(file, 0), insertChunk(insertDocument(), 0));
    long partly = latestId();
    register("entity_extraction", "없음");
    long none = latestId();
    deleteDocument(file);

    Map<Long, String> reasons = reasons();

    assertThat(reasons.get(partly)).isNull();
    assertThat(reasons.get(none)).isNull();
    assertThat(decide(partly, "approve").status()).isEqualTo(200);
    assertThat(decide(none, "approve").status()).isEqualTo(200);
  }

  @Test
  @DisplayName("근거가 사라진 엔티티에 딸린 항목은 목록과 승인 모두 「먼저 승인」·거부 대신 다시 적재를 안내한다")
  void lostEntity_dependentItemIsToldToReingest() throws Exception {
    String key = alphaTypeId() + ":누전";
    long file = insertDocument();
    register("entity_extraction", "누전", insertChunk(file, 0));
    ObjectNode property =
        om.createObjectNode()
            .put("datasetId", dataset)
            .put("chunkId", insertChunk(insertDocument(), 0))
            .put("entityKey", key)
            .put("entityType", "Alpha")
            .put("propertyName", "amount")
            .put("dataType", "number")
            .put("rawText", "수천");
    postPending("property", property);
    long id = latestId();
    deleteDocument(file);
    when(mutationClient.checkTargets(any()))
        .thenReturn(
            List.of(
                new GraphMutationClient.TargetCheckResult(
                    String.valueOf(id), List.of(key), List.of(), List.of(), null)));

    assertThat(reasons().get(id)).isEqualTo(LOST_ENTITY);

    // 그래프에 노드가 없어 승인이 실패해도 같은 사유이고, 거부를 권하지 않는다.
    doThrow(new GraphMutationClient.GraphTargetMissingException("key=" + key))
        .when(mutationClient)
        .setProperty(any(), any(), any(), any(), any());
    Decided approved = decide(id, "approve", "{\"correctedValue\":\"5000\"}");
    assertThat(approved.status()).isEqualTo(409);
    assertThat(approved.body().path("message").asString()).isEqualTo(LOST_ENTITY + ".");
    assertThat(statusOf(id)).isEqualTo("pending");
  }

  @Test
  @DisplayName("한쪽 끝만 근거가 사라졌으면 다시 적재가 먼저고, 대기 엔티티도 없는 끝이 있으면 그 노드가 없다고 알린다")
  void relationEnds_reasonPriority() throws Exception {
    long typeId = alphaTypeId();
    long file = insertDocument();
    register("entity_extraction", "누전", insertChunk(file, 0));
    register("entity_extraction", "합선", insertChunk(insertDocument(), 0));
    long lostAndWaiting = relation(typeId, "누전", "합선");
    long lostAndGone = relation(typeId, "누전", "방화");
    deleteDocument(file);
    when(mutationClient.checkTargets(any()))
        .thenReturn(
            List.of(
                missingKeys(lostAndWaiting, typeId + ":누전", typeId + ":합선"),
                missingKeys(lostAndGone, typeId + ":누전", typeId + ":방화")));

    Map<Long, String> reasons = reasons();

    assertThat(reasons.get(lostAndWaiting)).isEqualTo(LOST_ENTITY);
    assertThat(reasons.get(lostAndGone)).isEqualTo("그래프에 「방화」 노드가 없습니다");
  }

  /** 온톨로지의 하나뿐인 타입 Alpha 의 id — 그래프 키의 앞부분. */
  private long alphaTypeId() {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "select id from ontology_entity_type where ontology_id = ?", ontology))
                .longValue());
  }

  /** 근거가 남아 있는 관계 항목을 만든다. */
  private long relation(long typeId, String subject, String object) throws Exception {
    ObjectNode body = om.createObjectNode().put("datasetId", dataset);
    body.putArray("sourceChunkIds").add(insertChunk(insertDocument(), 0));
    body.put("subjectKey", typeId + ":" + subject).put("objectKey", typeId + ":" + object);
    body.put("subjectName", subject).put("objectName", object).put("relType", "NEAR");
    postPending("relation", body);
    return latestId();
  }

  private static GraphMutationClient.TargetCheckResult missingKeys(long id, String... keys) {
    return new GraphMutationClient.TargetCheckResult(
        String.valueOf(id), List.of(keys), List.of(), List.of(), null);
  }

  @Test
  @DisplayName("온톨로지에 연결되지 않은 데이터셋은 근거 사유보다 미연결 사유가 먼저다")
  void unboundDataset_reasonComesFirst() throws Exception {
    long file = insertDocument();
    register("entity_extraction", "잃음", insertChunk(file, 0));
    long id = latestId();
    deleteDocument(file);
    inTenantFixture(
        () -> dsl.execute("delete from dataset_ontology where dataset_id = ?", dataset));

    String reason = reasons().get(id);
    assertThat(reason)
        .endsWith("은(는) 지식 모델에 연결되어 있지 않습니다. 데이터셋 상세 화면의 「지식 모델 연결」에서 먼저 지식 모델을 연결하세요.");
    // 연결이 없으면 다시 적재할 수도 없으므로 승인도 같은 안내를 한다.
    Decided approved = decide(id, "approve");
    assertThat(approved.status()).isEqualTo(409);
    assertThat(approved.body().path("message").asString()).isEqualTo(reason);
  }

  @Test
  @DisplayName("목록 판정 상한(500건) 밖의 항목은 사유가 없어도 승인은 409 다")
  void approve_isBlockedBeyondListLimit() throws Exception {
    long file = insertDocument();
    register("entity_extraction", "잃음", insertChunk(file, 0));
    long id = latestId();
    // 대기 목록은 오래된 항목이 앞이다 — 더 오래된 500건을 넣어 대상 항목을 판정 상한 밖으로 민다.
    inTenantFixture(
        () ->
            dsl.execute(
                "insert into graph_review_item (item_type, status, dedupe_key, dataset_id,"
                    + " signal_type, reason, payload, created_at) select item_type, status,"
                    + " dedupe_key || '-' || n, dataset_id, signal_type, reason, '{}'::jsonb,"
                    + " created_at - interval '1 day' from graph_review_item,"
                    + " generate_series(1, 500) n where id = ?",
                id));
    deleteDocument(file);

    assertThat(reasons()).hasSize(501).containsEntry(id, null);
    var response = decide(id, "approve");
    assertThat(response.status()).isEqualTo(409);
    assertThat(response.body().path("message").asString()).isEqualTo(LOST_APPROVE);
    verify(mutationClient, never()).addEntity(any(), any(), any(), any(), any(), any(), any());
  }

  @SuppressWarnings("unchecked")
  private static ArgumentCaptor<List<GraphMutationClient.TargetCheckRequest>> captor() {
    return ArgumentCaptor.forClass(List.class);
  }

  /** 대기 목록을 처리 불가 판정과 함께 읽어 (항목 id → 사유) 로 돌려준다. 사유가 없으면 값이 null. */
  private Map<Long, String> reasons() throws Exception {
    var response =
        mockMvc
            .perform(get(BASE + "?checkTargets=true").header("Authorization", token()))
            .andReturn()
            .getResponse();
    assertThat(response.getStatus()).isEqualTo(200);
    Map<Long, String> out = new HashMap<>();
    for (JsonNode item : om.readTree(response.getContentAsString()).values()) {
      // 다른 테스트가 남긴 항목은 보지 않는다.
      if (item.path("datasetId").asLong(0L) != dataset) continue;
      JsonNode reason = item.path("blockedReason");
      out.put(item.path("id").asLong(0L), reason.isString() ? reason.asString() : null);
    }
    return out;
  }

  /** 타입별 대기 항목을 등록 API 로 만든다. 속성 항목은 청크가 하나라 첫 id 만 쓰고, 청크를 안 주면 근거 없이 등록한다. */
  private void register(String type, String name, long... chunkIds) throws Exception {
    ObjectNode body = om.createObjectNode().put("datasetId", dataset);
    if (!"property_normalization".equals(type) && chunkIds.length > 0) {
      var arr = body.putArray("sourceChunkIds");
      for (long c : chunkIds) arr.add(c);
    }
    switch (type) {
      case "synonym_merge" -> {
        body.put("entityType", "Alpha").put("nameA", name + "가").put("nameB", name + "나");
        postPending("synonym", body.put("similarity", 0.7).put("rationale", "같음"));
      }
      case "property_normalization" -> {
        if (chunkIds.length > 0) body.put("chunkId", chunkIds[0]);
        // 속성 항목은 키의 타입 id 와 속성 이름이 지식 모델에 있어야 처리할 수 있다(WD-1920).
        body.put("entityKey", alphaTypeId() + ":" + name)
            .put("entityType", "Alpha")
            .put("propertyName", "amount");
        postPending("property", body.put("dataType", "number").put("rawText", "수천"));
      }
      case "entity_extraction" ->
          postPending("entity", body.put("entityType", "Alpha").put("name", name));
      default -> {
        body.put("subjectKey", "1:" + name).put("relType", "NEAR").put("objectKey", "1:상대");
        postPending("relation", body.put("subjectName", name).put("objectName", "상대"));
      }
    }
  }

  private void postPending(String path, ObjectNode body) throws Exception {
    var response =
        mockMvc
            .perform(
                post(BASE + "/" + path + "/pending")
                    .header("Authorization", token())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body.toString()))
            .andReturn()
            .getResponse();
    assertThat(response.getStatus()).isEqualTo(200);
  }

  /** 승인·거부 응답의 상태 코드와 본문. */
  private record Decided(int status, JsonNode body) {}

  private Decided decide(long id, String action) throws Exception {
    return decide(id, action, "{}");
  }

  private Decided decide(long id, String action, String body) throws Exception {
    var response =
        mockMvc
            .perform(
                post(BASE + "/" + id + "/" + action)
                    .header("Authorization", token())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body))
            .andReturn()
            .getResponse();
    return new Decided(response.getStatus(), om.readTree(response.getContentAsString()));
  }

  private String token() {
    return "Bearer " + jwt.generateAccessToken(user, marker, DEFAULT_TEST_TENANT_ID);
  }

  private long latestId() {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "select max(id) from graph_review_item where dataset_id = ?", dataset))
                .longValue());
  }

  private String statusOf(long id) {
    return inTenantFixture(
        () -> dsl.fetchValue("select status from graph_review_item where id = ?", id).toString());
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

  private long insertChunk(long fileId, int index) {
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "insert into document_chunk (document_file_id, dataset_id, chunk_index,"
                            + " content) values (?, ?, ?, '원문') returning id",
                        fileId,
                        dataset,
                        index))
                .longValue());
  }

  private void deleteDocument(long fileId) {
    inTenantFixture(() -> dsl.execute("delete from document_file where id = ?", fileId));
  }
}
