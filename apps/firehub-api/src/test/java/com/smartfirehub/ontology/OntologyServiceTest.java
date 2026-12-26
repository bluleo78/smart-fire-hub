package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.security.InternalCallHeaders;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.ontology.dto.GraphAccessResponse;
import com.smartfirehub.ontology.dto.GraphResponse;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.exception.OntologyNotFoundException;
import com.smartfirehub.ontology.graphread.GraphReadGate;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.ai.AiHostingResolver;
import com.smartfirehub.user.repository.UserRepository;
import java.util.List;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import org.junit.jupiter.api.*;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.reactive.function.client.WebClientException;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.json.JsonMapper;

// OntologyService 단위 테스트 — MockWebServer로 ai-agent를 흉내내어 getGraph 프록시가
// camelCase 필드를 정확히 역직렬화하고 실패 응답(502)을 예외로 전파하는지 검증한다.
// getOntology 는 DB 읽기로 전환되어 OntologyRepositoryTest 가 커버한다(여기선 리포지토리 mock).
// Spring 컨텍스트 없이 서비스 객체를 직접 생성하는 순수 단위 테스트.
class OntologyServiceTest {
  private MockWebServer server;
  private OntologyService service;
  private OntologyRepository repository;
  private GraphReadGate gate;

  // getGraph 테스트들이 공유하는 "내 테넌트 소유" 온톨로지 id.
  private static final long OWNED_ONTOLOGY_ID = 7L;
  private static final long REQUEST_USER_ID = 11L;
  private static final long REQUEST_TENANT_ID = 3L;
  // WD-869 — 사용자에게 가는 502 문구에 ai-agent 내부 주소(호스트·포트·경로)가 실리면 인프라 구성이 노출된다.
  // 서비스 상수를 참조하지 않고 문구를 따로 적어, 문구가 바뀌면 시험이 알린다.
  private static final String GRAPH_READ_FAILED_MESSAGE = "지식그래프 조회에 실패했습니다. 잠시 후 다시 시도해 주세요.";

  @BeforeEach
  void setUp() throws Exception {
    // getGraph 는 대행 주체(요청 사용자·테넌트)를 헤더로 싣는다 — ai-agent 가 온톨로지 소유권을
    // 스스로 되확인하기 위해서다. 컨텍스트가 비면 원격 호출 전에 실패하므로 여기서 세워 둔다.
    SecurityContextHolder.getContext()
        .setAuthentication(
            new UsernamePasswordAuthenticationToken(REQUEST_USER_ID, null, List.of()));
    TenantContext.set(REQUEST_TENANT_ID);
    server = new MockWebServer();
    server.start();
    repository = mock(OntologyRepository.class);
    // 기본값은 "존재함" — 소유권 거부를 검증하는 테스트만 자기 id로 false를 덮어쓴다
    // (Mockito 는 나중에 지정한 구체 스텁이 이긴다).
    when(repository.existsById(anyLong())).thenReturn(true);
    gate = mock(GraphReadGate.class);
    // 기본값은 "읽기 가능" — 제한을 검증하는 테스트만 덮어쓴다.
    when(gate.canRead(anyLong())).thenReturn(true);
    service =
        new OntologyService(
            server.url("/").toString(),
            "test-token",
            repository,
            mock(AuditLogService.class),
            mock(UserRepository.class),
            gate,
            JsonMapper.builderWithJackson2Defaults().build(),
            // WD-31⑤ 출처 판정 협력자 — 이 단위 테스트는 출처 없는 요청만 보내므로 목으로 둔다(판정은 OntologySourceDatasetsTest).
            mock(ClearanceResolver.class),
            mock(DatasetAccessGuard.class),
            mock(AiHostingResolver.class),
            mock(GraphOntologySourceRepository.class));
  }

  @AfterEach
  void tearDown() throws Exception {
    SecurityContextHolder.clearContext();
    TenantContext.clear();
    server.shutdown();
  }

  /**
   * ai-agent 는 이 헤더로 대행 주체를 확정하고, 그 주체를 대행해 RLS 걸린 ontology 테이블을 되읽어 소유권을 **한 번 더** 확인한다. 헤더가 빠지면
   * ai-agent 가 400 으로 거부하는데, 그 실패는 여기가 아니라 원격 로그에만 남아 원인 파악이 어렵다 — 계약을 이 테스트로 못박는다.
   */
  @Test
  void getGraph_는_대행_주체_헤더를_싣는다() throws Exception {
    server.enqueue(
        new MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody("{\"nodes\":[],\"edges\":[]}"));

    service.getGraph(OWNED_ONTOLOGY_ID);

    RecordedRequest req = server.takeRequest();
    assertThat(req.getHeader(InternalCallHeaders.ON_BEHALF_OF))
        .isEqualTo(String.valueOf(REQUEST_USER_ID));
    assertThat(req.getHeader(InternalCallHeaders.ON_BEHALF_OF_TENANT))
        .isEqualTo(String.valueOf(REQUEST_TENANT_ID));
  }

  /** 요청 컨텍스트 밖(스케줄러 등)에서는 원격을 부르지 않고 즉시 실패한다 — 사유가 api 쪽에 남는다. */
  @Test
  void getGraph_는_대행_주체가_없으면_ai_agent_를_호출하지_않는다() {
    SecurityContextHolder.clearContext();
    TenantContext.clear();

    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOf(ExternalServiceException.class)
        .hasMessageNotContaining(GRAPH_READ_FAILED_MESSAGE);

    assertThat(server.getRequestCount()).isZero();
  }

  // getGraph()의 다중 단어 camelCase 필드(sourceChunkCount, subjectKey, objectKey)가
  // Jackson 역직렬화 시 이름 불일치 없이 정확히 매핑되는지 검증한다.
  // schemaVersion(5-4)은 두 노드로 있음/없음(레거시) 두 경로를 모두 확인한다.
  @Test
  void getGraph_는_노드와_엣지의_camelCase_필드를_정확히_역직렬화한다() {

    server.enqueue(
        new MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody(
                "{\"nodes\":[{\"key\":\"n1\",\"type\":\"Incident\",\"name\":\"화재\",\"sourceChunkCount\":3,\"schemaVersion\":2},"
                    + "{\"key\":\"n2\",\"type\":\"Cause\",\"name\":\"누전\",\"sourceChunkCount\":1}],"
                    + "\"edges\":[{\"subjectKey\":\"n1\",\"type\":\"CAUSED_BY\",\"objectKey\":\"n2\"}]}"));
    GraphResponse res = service.getGraph(OWNED_ONTOLOGY_ID);
    assertThat(res.nodes().get(0).sourceChunkCount()).isEqualTo(3);
    assertThat(res.nodes().get(0).key()).isEqualTo("n1");
    assertThat(res.nodes().get(0).type()).isEqualTo("Incident");
    assertThat(res.nodes().get(0).name()).isEqualTo("화재");
    assertThat(res.nodes().get(0).schemaVersion()).isEqualTo(2);
    assertThat(res.nodes().get(1).schemaVersion()).isNull(); // schemaVersion 미포함 응답 → 레거시 노드
    assertThat(res.edges().get(0).subjectKey()).isEqualTo("n1");
    assertThat(res.edges().get(0).type()).isEqualTo("CAUSED_BY");
    assertThat(res.edges().get(0).objectKey()).isEqualTo("n2");
  }

  // WD-382: 표 투영 노드의 출처 데이터셋 id·사용자 속성을 ai-agent 응답 그대로 전달한다. 문서 노드처럼 없으면 null 이고,
  // 화면으로 내보낼 때도 그 필드를 빼 응답을 키우지 않는다.
  @Test
  void getGraph_는_표_투영_노드의_출처_데이터셋과_속성을_전달한다() throws Exception {
    server.enqueue(
        new MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody(
                "{\"nodes\":[{\"key\":\"t1\",\"type\":\"Incident\",\"name\":\"표 화재\",\"sourceChunkCount\":0,"
                    + "\"sourceDatasetIds\":[999,7],\"properties\":{\"피해액\":9077284,\"원인\":\"누전\"}},"
                    + "{\"key\":\"d1\",\"type\":\"Incident\",\"name\":\"문서 화재\",\"sourceChunkCount\":2}],"
                    + "\"edges\":[]}"));
    GraphResponse res = service.getGraph(OWNED_ONTOLOGY_ID);
    assertThat(res.nodes().get(0).sourceDatasetIds()).containsExactly(999L, 7L);
    assertThat(res.nodes().get(0).properties())
        .containsEntry("피해액", 9077284)
        .containsEntry("원인", "누전");
    assertThat(res.nodes().get(1).sourceDatasetIds()).isNull();
    assertThat(res.nodes().get(1).properties()).isNull();
    // 화면 응답 직렬화: 값이 없는 노드는 두 필드를 싣지 않는다
    String json =
        tools.jackson.databind.json.JsonMapper.builderWithJackson2Defaults()
            .build()
            .writeValueAsString(res.nodes().get(1));
    assertThat(json).doesNotContain("sourceDatasetIds").doesNotContain("properties");
  }

  // WD-1668: 같은 key 로 합쳐진 엔티티의 다른 표기(aliases)를 ai-agent 응답 그대로 전달한다. 없으면 null 이고 직렬화에서도 키를 뺀다.
  @Test
  void getGraph_는_노드의_aliases_를_전달한다() throws Exception {
    server.enqueue(
        new MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody(
                "{\"nodes\":[{\"key\":\"7:a\",\"type\":\"Cause\",\"name\":\"A\",\"sourceChunkCount\":0,"
                    + "\"aliases\":[\"a\"]},"
                    + "{\"key\":\"7:b\",\"type\":\"Cause\",\"name\":\"B\",\"sourceChunkCount\":0}],"
                    + "\"edges\":[]}"));
    GraphResponse res = service.getGraph(OWNED_ONTOLOGY_ID);
    assertThat(res.nodes().get(0).aliases()).isEqualTo(java.util.List.of("a"));
    assertThat(res.nodes().get(1).aliases()).isNull();
    var mapper = tools.jackson.databind.json.JsonMapper.builderWithJackson2Defaults().build();
    assertThat(mapper.writeValueAsString(res.nodes().get(0))).contains("\"aliases\":[\"a\"]");
    assertThat(mapper.writeValueAsString(res.nodes().get(1))).doesNotContain("aliases");
  }

  // K8s 회귀(운영에서 "그래프를 불러오지 못했습니다"): 실제 적재된 지식그래프 응답은 1.5MB 수준인데 WebClient 기본
  // maxInMemorySize는 256KB라 그 한도를 넘는 순간 DataBufferLimitException으로 터졌다.
  // 로컬(그래프가 작음)에서는 재현되지 않아 운영에서만 "그래프를 불러오지 못했습니다"가 났다.
  // 256KB를 확실히 넘는 응답도 정상 역직렬화되는지 검증한다.
  @Test
  void getGraph_는_256KB를_넘는_대용량_응답도_역직렬화한다() {

    StringBuilder nodes = new StringBuilder("{\"nodes\":[");
    // 이름만 한글 160자(UTF-8 480B)라 노드 1개당 약 570B × 2000개 ≈ 1.1MB — 기본 한도(262144B)를
    // 운영 그래프(약 1.5MB)와 비슷한 배율로 초과시킨다.
    for (int i = 0; i < 2000; i++) {
      if (i > 0) nodes.append(',');
      nodes
          .append("{\"key\":\"n")
          .append(i)
          .append("\",\"type\":\"Incident\",\"name\":\"")
          .append("화재사고상세명칭".repeat(20))
          .append(i)
          .append("\",\"sourceChunkCount\":1,\"schemaVersion\":1}");
    }
    nodes.append("],\"edges\":[]}");
    String body = nodes.toString();
    assertThat(body.getBytes(java.nio.charset.StandardCharsets.UTF_8).length).isGreaterThan(262144);

    server.enqueue(new MockResponse().setHeader("Content-Type", "application/json").setBody(body));

    GraphResponse res = service.getGraph(OWNED_ONTOLOGY_ID);

    assertThat(res.nodes()).hasSize(2000);
  }

  @Test
  void getGraph_는_ai_agent_502를_예외로_전파한다() {

    server.enqueue(
        new MockResponse().setResponseCode(502).setBody("{\"error\":\"graph read failed\"}"));
    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOf(ExternalServiceException.class);
  }

  // 문구가 사내 문구와 정확히 같고 내부 주소 조각이 없으며 원인 예외는 보존되는지 확인한다.
  // MockWebServer 호스트는 localhost 라 "127.0.0.1" 단언은 헛것이다 — 실제 호스트명과 ":포트" 로 확인한다.
  private void assertInternalAddressHidden(
      Throwable thrown, Class<? extends Throwable> causeType, String host, int port) {
    assertThat(thrown).isInstanceOf(ExternalServiceException.class);
    assertThat(thrown.getMessage())
        .isEqualTo(GRAPH_READ_FAILED_MESSAGE)
        .doesNotContain(host)
        .doesNotContain(":" + port)
        .doesNotContain("/agent/graph")
        .doesNotContain("Bad Gateway");
    assertThat(thrown.getCause()).isInstanceOf(causeType);
  }

  @Test
  void getGraph_의_ai_agent_502_응답_문구에_내부_주소가_없다() {
    server.enqueue(
        new MockResponse().setResponseCode(502).setBody("{\"error\":\"graph read failed\"}"));

    Throwable thrown = catchThrowable(() -> service.getGraph(OWNED_ONTOLOGY_ID));

    assertInternalAddressHidden(
        thrown, WebClientResponseException.class, server.getHostName(), server.getPort());
  }

  @Test
  void getGraph_의_ai_agent_연결_실패_문구에_내부_주소가_없다() throws Exception {
    // shutdown 뒤에는 포트를 못 읽을 수 있어 먼저 잡아 둔다.
    String host = server.getHostName();
    int port = server.getPort();
    server.shutdown();

    Throwable thrown = catchThrowable(() -> service.getGraph(OWNED_ONTOLOGY_ID));

    assertInternalAddressHidden(thrown, WebClientException.class, host, port);
  }

  // WD-869 — 200 이지만 본문이 깨진 JSON 이면 역직렬화 실패(CodecException 계열)다. WebClientException 만
  // 잡으면 500 으로 새므로 사내 문구 502 여야 한다.
  @Test
  void getGraph_의_깨진_JSON_응답도_사내_문구_502_로_보낸다() {
    server.enqueue(
        new MockResponse()
            .setResponseCode(200)
            .setHeader("Content-Type", "application/json")
            .setBody("{\"nodes\":"));

    Throwable thrown = catchThrowable(() -> service.getGraph(OWNED_ONTOLOGY_ID));

    assertInternalAddressHidden(
        thrown, RuntimeException.class, server.getHostName(), server.getPort());
  }

  @Test
  void getGraph_의_코드_없는_403_문구에_내부_주소가_없다() {
    server.enqueue(new MockResponse().setResponseCode(403).setBody("{\"error\":\"forbidden\"}"));

    Throwable thrown = catchThrowable(() -> service.getGraph(OWNED_ONTOLOGY_ID));

    assertInternalAddressHidden(
        thrown, WebClientResponseException.class, server.getHostName(), server.getPort());
  }

  // 이 경로의 테넌트 경계 회귀 가드. Neo4j 에는 RLS 도 tenant_id 도 없어서, 남의 온톨로지 id 로
  // 그래프를 읽을 수 있으면 그대로 크로스테넌트 열람이 된다. RLS 가 걸린 ontology 테이블에서
  // 보이지 않는 id(= 다른 테넌트 것이거나 없는 것)는 ai-agent 를 호출하기도 전에 막혀야 한다 —
  // 호출한 뒤 걸러내면 이미 남의 데이터를 읽은 뒤다.
  @Test
  void getGraph_는_내_테넌트에_없는_온톨로지_id면_ai_agent_를_호출하지_않고_거부한다() {
    when(repository.existsById(999L)).thenReturn(false); // RLS 로 안 보임 == 없음

    assertThatThrownBy(() -> service.getGraph(999L))
        .isInstanceOf(OntologyNotFoundException.class)
        .hasMessage("존재하지 않는 지식 모델입니다: 999");

    assertThat(server.getRequestCount()).isZero();
  }

  // 위 거부 테스트만 있으면 "항상 거부"로 구현해도 통과한다 — 정상 경로에서 id 가 실제로 하위
  // 호출까지 전달되는지(쿼리 파라미터)를 함께 못박아야 스코프가 비어 있지 않음이 증명된다.
  @Test
  void getGraph_는_ontologyId_를_ai_agent_쿼리파라미터로_전달한다() throws Exception {

    server.enqueue(
        new MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody("{\"nodes\":[],\"edges\":[]}"));

    service.getGraph(42L);

    var recorded = server.takeRequest();
    assertThat(recorded.getPath()).isEqualTo("/agent/graph?ontologyId=42");
  }

  // 생성 검증(#305): 생성 경로도 동일한 validateCore를 타므로 null description을 400으로 거부한다.
  @Test
  void createOntology_는_null_엔티티_description을_거부한다() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "판매",
            List.of(new OntologyResponse.EntityType("Customer", null, "n", "exact", List.of())),
            List.of());
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("엔티티 설명(description)은 null일 수 없습니다");
    verify(repository, never()).createOntology(any());
  }

  // (Task 7 리뷰 C-1) validateCore의 검사 순서 회귀 가드 — 관계명은 유효하지만 description이 null이고
  // subject가 존재하지 않는 타입을 참조하는 경우, subject 참조 무결성 에러가 description 에러보다 먼저
  // 떠야 원본 순서(관계명 blank → subject 존재 → object 존재 → description null)와 같다. 이 순서는
  // validateCore 안에 있고 createOntology/changeStatus가 여전히 그 메서드를 부르므로, PUT이 사라져도
  // 가드는 createOntology 경로로 계속 지켜야 한다(원래 updateOntology_는_관계명이_유효해도_description보다
  // _subject_참조를_먼저_검사한다가 지키던 것).
  @Test
  void createOntology_는_관계명이_유효해도_description보다_subject_참조를_먼저_검사한다() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "d",
            List.of(new OntologyResponse.EntityType("Incident", "a", "n", "exact", List.of())),
            List.of(new OntologyResponse.Triple("Ghost", "OCCURRED_AT", "Incident", null)));
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("관계가 존재하지 않는 엔티티 타입을 참조합니다(subject)");
    verify(repository, never()).createOntology(any());
  }

  // WD-1187: 문서 단위 저장 경로(validateCore — 문서 PUT 은 없어졌고 createOntology·상태 변경이 같은 검증을 탄다)도
  // 101자 타입·속성·관계 이름을 거부하고, 문구에 위치(소속 타입·관계 끝점)와 이름 앞 20자만 담는다.
  @Test
  void createOntology_entityTypeName101_rejected() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "d",
            List.of(new OntologyResponse.EntityType("가".repeat(101), "a", "n", "exact", List.of())),
            List.of());
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("타입 이름은 100자 이하여야 합니다: 「" + "가".repeat(20) + "…」");
    verify(repository, never()).createOntology(any());
  }

  @Test
  void createOntology_propertyName101_rejected() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "d",
            List.of(
                new OntologyResponse.EntityType(
                    "사람",
                    "a",
                    "n",
                    "exact",
                    List.of(new OntologyResponse.Property("가".repeat(101), "p", "text", null)))),
            List.of());
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("속성 이름은 100자 이하여야 합니다: 사람 타입의 「" + "가".repeat(20) + "…」");
    verify(repository, never()).createOntology(any());
  }

  @Test
  void createOntology_relationName101_rejected() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "d",
            List.of(
                new OntologyResponse.EntityType("사람", "a", "n", "exact", List.of()),
                new OntologyResponse.EntityType("건물", "a", "n", "exact", List.of())),
            List.of(new OntologyResponse.Triple("사람", "가".repeat(101), "건물", "r")));
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("관계 이름은 100자 이하여야 합니다: 사람 → 건물 관계의 「" + "가".repeat(20) + "…」");
    verify(repository, never()).createOntology(any());
  }

  // WD-1495: 도메인명도 101자는 생성에서 거부한다 — 형제 이름(타입·속성·관계)과 같은 상한.
  @Test
  void createOntology_domain101_rejected() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "가".repeat(101),
            List.of(new OntologyResponse.EntityType("사람", "a", "n", "exact", List.of())),
            List.of());
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("도메인 이름은 100자 이하여야 합니다: 「" + "가".repeat(20) + "…」");
    verify(repository, never()).createOntology(any());
  }

  // WD-1495: 상한 전에 100자 넘게 저장된 도메인이 있어도 보관 온톨로지 복귀는 막히지 않는다(WD-1187 과 같은 방식).
  @Test
  void changeStatus_archivedWithStoredLongDomain_canBeRestored() {
    String longDomain = "도".repeat(101);
    when(repository.lockAndFindStatus(7L)).thenReturn("archived");
    when(repository.findById(7L))
        .thenReturn(
            new OntologyResponse(
                longDomain,
                1,
                List.of(new OntologyResponse.EntityType("사람", "a", "n", "exact", List.of())),
                List.of()));
    when(repository.existsLiveDomain(longDomain)).thenReturn(false);

    service.changeStatus(7L, "active");

    verify(repository).updateStatus(7L, "active");
  }

  // WD-1187 리뷰 후속: 상한 전에 100자 넘게 저장된 이름이 있어도 보관 온톨로지 복귀는 막히지 않는다 —
  // 보관 중에는 편집이 막혀 이름을 줄일 수 없기 때문이다.
  private OntologyResponse storedWithLongNames() {
    String longType = "타".repeat(101);
    return new OntologyResponse(
        "d",
        1,
        List.of(
            new OntologyResponse.EntityType(
                longType,
                "a",
                "n",
                "exact",
                List.of(new OntologyResponse.Property("속".repeat(101), "p", "text", null))),
            new OntologyResponse.EntityType("건물", "a", "n", "exact", List.of())),
        List.of(new OntologyResponse.Triple(longType, "관".repeat(101), "건물", "r")));
  }

  @Test
  void changeStatus_archivedWithStoredLongNames_canBeRestored() {
    when(repository.lockAndFindStatus(7L)).thenReturn("archived");
    when(repository.findById(7L)).thenReturn(storedWithLongNames());
    when(repository.existsLiveDomain("d")).thenReturn(false);

    service.changeStatus(7L, "active");

    verify(repository).updateStatus(7L, "active");
  }

  /** 예약어가 되기 전에 저장된 속성명(sourceDatasetIds)을 가진 스키마. */
  private OntologyResponse storedWithReservedPropertyName() {
    return new OntologyResponse(
        "d",
        1,
        List.of(
            new OntologyResponse.EntityType(
                "사람",
                "a",
                "n",
                "exact",
                List.of(new OntologyResponse.Property("sourceDatasetIds", "p", "text", null)))),
        List.of());
  }

  // WD-1879: 보관 중에는 속성명을 고칠 수 없으므로, 예약 전에 저장된 속성명이 복귀를 막지 않는다.
  @Test
  void changeStatus_archivedWithStoredReservedPropertyName_canBeRestored() {
    when(repository.lockAndFindStatus(7L)).thenReturn("archived");
    when(repository.findById(7L)).thenReturn(storedWithReservedPropertyName());
    when(repository.existsLiveDomain("d")).thenReturn(false);

    service.changeStatus(7L, "active");

    verify(repository).updateStatus(7L, "active");
  }

  // WD-1879: 초안 활성화는 편집으로 이름을 고칠 수 있으므로 예약 속성명을 그대로 거절한다.
  @Test
  void changeStatus_draftWithStoredReservedPropertyName_isRejected() {
    when(repository.lockAndFindStatus(7L)).thenReturn("draft");
    when(repository.findById(7L)).thenReturn(storedWithReservedPropertyName());
    assertThatThrownBy(() -> service.changeStatus(7L, "active"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
    verify(repository, never()).updateStatus(7L, "active");
  }

  // WD-1879: 복귀 예외는 복귀에만 — 생성은 같은 속성명을 계속 거절한다.
  @Test
  void createOntology_withReservedPropertyName_isRejected() {
    var stored = storedWithReservedPropertyName();
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            stored.domain(), stored.entities(), stored.relations());
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
    verify(repository, never()).createOntology(any());
  }

  /** 복귀 테스트용 — 활성화 게이트를 통과하는 최소 스키마(엔티티 타입 1개). */
  private OntologyResponse minimalComplete() {
    return new OntologyResponse(
        "d",
        1,
        List.of(new OntologyResponse.EntityType("사람", "a", "n", "exact", List.of())),
        List.of());
  }

  // WD-1419 리뷰 후속: 복귀 중 도메인 부분 유니크 인덱스 위반(DuplicateKeyException)만 기존 선점 문구로 번역한다.
  @Test
  void changeStatus_restoreDuplicateKey_isTranslatedToDomainConflict() {
    when(repository.lockAndFindStatus(7L)).thenReturn("archived");
    when(repository.findById(7L)).thenReturn(minimalComplete());
    when(repository.existsLiveDomain("d")).thenReturn(false);
    doThrow(new DuplicateKeyException("dup")).when(repository).updateStatus(7L, "active");

    assertThatThrownBy(() -> service.changeStatus(7L, "active"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageStartingWith("같은 도메인의 지식 모델이 이미 있어 복귀시킬 수 없습니다")
        .hasMessageContaining("d");
  }

  // 유니크가 아닌 다른 무결성 위반(FK·체크·NOT NULL)은 도메인 충돌이 아니므로 번역하지 않고 그대로 던진다 — 원인이 가려지지 않게.
  @Test
  void changeStatus_restoreOtherIntegrityViolation_isRethrownUntranslated() {
    when(repository.lockAndFindStatus(7L)).thenReturn("archived");
    when(repository.findById(7L)).thenReturn(minimalComplete());
    when(repository.existsLiveDomain("d")).thenReturn(false);
    DataIntegrityViolationException fk = new DataIntegrityViolationException("fk violation");
    doThrow(fk).when(repository).updateStatus(7L, "active");

    assertThatThrownBy(() -> service.changeStatus(7L, "active")).isSameAs(fk);
  }

  // 복귀가 아닌 전이(draft→active)의 유니크 위반은 「복귀시킬 수 없다」 문구로 번역하지 않는다.
  @Test
  void changeStatus_nonRestoreDuplicateKey_isRethrownUntranslated() {
    when(repository.lockAndFindStatus(8L)).thenReturn("draft");
    when(repository.findById(8L)).thenReturn(minimalComplete());
    DuplicateKeyException dup = new DuplicateKeyException("dup");
    doThrow(dup).when(repository).updateStatus(8L, "active");

    assertThatThrownBy(() -> service.changeStatus(8L, "active")).isSameAs(dup);
  }

  // 초안은 편집으로 이름을 줄일 수 있으므로 활성화 게이트는 상한을 그대로 본다.
  @Test
  void changeStatus_draftWithStoredLongNames_isRejected() {
    when(repository.lockAndFindStatus(8L)).thenReturn("draft");
    when(repository.findById(8L)).thenReturn(storedWithLongNames());

    assertThatThrownBy(() -> service.changeStatus(8L, "active"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageStartingWith("타입 이름은 100자 이하여야 합니다: ");
    verify(repository, never()).updateStatus(anyLong(), any());
  }

  // 유효 생성 페이로드 헬퍼.
  private com.smartfirehub.ontology.dto.CreateOntologyRequest validCreate() {
    return new com.smartfirehub.ontology.dto.CreateOntologyRequest(
        "판매",
        List.of(new OntologyResponse.EntityType("Customer", "고객", "표기 그대로", "exact", List.of())),
        List.of());
  }

  // 검증 통과 시 리포지토리에 위임하고 발급 id를 그대로 반환한다.
  @Test
  void createOntology_는_검증후_리포지토리에_위임한다() {
    when(repository.createOntology(any())).thenReturn(5L);
    long id = service.createOntology(validCreate());
    assertThat(id).isEqualTo(5L);
    verify(repository).createOntology(any());
  }

  // 코드리뷰 결함 #1: 사전 검사가 리포지토리 existsLiveDomain을 거쳐 IllegalStateException(→409)으로
  // 막는지 확인한다. 사전 검사 없이 INSERT까지 가면 DB 제약 위반이 영문 문구로 새어나간다.
  @Test
  void createOntology_는_도메인_중복이면_409를_던지고_INSERT를_시도하지_않는다() {
    when(repository.existsLiveDomain("판매")).thenReturn(true);
    assertThatThrownBy(() -> service.createOntology(validCreate()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("이미 같은 도메인의 지식 모델이 있습니다");
    verify(repository, never()).createOntology(any());
  }

  // 도메인 공백은 IllegalArgumentException(→400)이며 리포지토리를 호출하지 않는다.
  @Test
  void createOntology_도메인_공백이면_거부하고_리포지토리_미호출() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "  ",
            List.of(new OntologyResponse.EntityType("A", "a", "n", "exact", List.of())),
            List.of());
    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class);
    verify(repository, never()).createOntology(any());
  }

  // draft로 생성할 때는 엔티티가 0개여도 통과해야 한다 — UI가 "도메인명만 받아 빈 껍데기를 만들고
  // 편집기로 채우는" 흐름을 쓰기 때문. 완전성은 활성화 시점에 검사한다.
  @Test
  void createOntology_는_draft면_엔티티_0개를_허용한다() {
    when(repository.createOntology(any())).thenReturn(42L);
    var empty =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "빈 초안 도메인", List.of(), List.of(), "draft");

    long id = service.createOntology(empty);

    assertThat(id).isEqualTo(42L);
    verify(repository).createOntology(any());
  }

  // active로 생성할 때는 기존 규칙 그대로 — 엔티티 최소 1개.
  @Test
  void createOntology_는_active면_엔티티_0개를_거부한다() {
    var empty =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "빈 활성 도메인", List.of(), List.of(), "active");

    assertThatThrownBy(() -> service.createOntology(empty))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("엔티티 타입은 최소 1개");
    verify(repository, never()).createOntology(any());
  }

  // 형식 검증은 draft에도 적용된다 — 잘못된 resolution은 초안이라도 저장하면 안 된다.
  @Test
  void createOntology_는_draft여도_잘못된_resolution을_거부한다() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "잘못된 초안 도메인",
            List.of(new OntologyResponse.EntityType("Incident", "설명", "명명", "invalid", List.of())),
            List.of(),
            "draft");

    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("resolution");
    verify(repository, never()).createOntology(any());
  }

  // WD-132: resolution 이 빠진(null) 엔티티 타입도 잘못된 값과 같은 400 안내로 거부해야 한다 — 예전에는
  // 불변 리스트 contains(null) 의 NPE 로 500 「예기치 않은 오류」가 났다.
  @Test
  void createOntology_는_resolution이_빠진_엔티티_타입을_400_안내로_거부한다() {
    var missing =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "resolution 누락 도메인",
            List.of(new OntologyResponse.EntityType("Building", "건물", "명명", null, List.of())),
            List.of(),
            "draft");

    assertThatThrownBy(() -> service.createOntology(missing))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("resolution은 embedding 또는 exact여야 합니다: Building");
    verify(repository, never()).createOntology(any());
  }

  // archived 상태로는 생성할 수 없다 — 은퇴는 운영을 마친 것에 대한 조치이지 생성 시점의 선택이 아니다.
  @Test
  void createOntology_는_archived_생성을_거부한다() {
    var archived =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "은퇴 생성 시도 도메인",
            List.of(new OntologyResponse.EntityType("Incident", "설명", "명명", "exact", List.of())),
            List.of(),
            "archived");

    assertThatThrownBy(() -> service.createOntology(archived))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("archived");
    verify(repository, never()).createOntology(any());
  }

  // 관계 참조 무결성은 형식 검증이라 draft에도 적용된다 — draft라고 존재하지 않는 엔티티 타입을
  // 참조하는 관계까지 허용하면 안 된다(직전 태스크의 회귀 가드).
  @Test
  void createOntology_는_draft여도_존재하지_않는_타입을_참조하는_관계를_거부한다() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "존재하지 않는 타입 참조 draft 도메인",
            List.of(new OntologyResponse.EntityType("Incident", "설명", "명명", "exact", List.of())),
            List.of(new OntologyResponse.Triple("Incident", "OCCURRED_AT", "Building", "설명")),
            "draft");

    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class);
    verify(repository, never()).createOntology(any());
  }

  // draft/active/archived 외의 임의 문자열(오타 등)이 그대로 통과하면 "active".equals(status)가 false가
  // 되어 완전성 게이트를 조용히 건너뛰고 DB CHECK 제약에서 500으로 터진다 — 생성 경로도 400으로 막는다.
  @Test
  void createOntology_는_알수없는_status를_거부한다() {
    var bad =
        new com.smartfirehub.ontology.dto.CreateOntologyRequest(
            "오타 status 도메인",
            List.of(new OntologyResponse.EntityType("Incident", "설명", "명명", "exact", List.of())),
            List.of(),
            "acitve");

    assertThatThrownBy(() -> service.createOntology(bad))
        .isInstanceOf(IllegalArgumentException.class);
    verify(repository, never()).createOntology(any());
  }

  // getById는 리포지토리 findById에 위임한다.
  @Test
  void getById_는_findById에_위임한다() {
    var expected = new OntologyResponse("판매", 1, List.of(), List.of());
    when(repository.findById(2L)).thenReturn(expected);
    assertThat(service.getById(2L)).isEqualTo(expected);
  }

  // Task 1: id=1이어도 참조 없으면 삭제 가능해야 한다.
  @Test
  void deleteOntology_id1도_참조없으면_삭제된다() {
    // id=1이라도 countReferences가 0이면 더 이상 특별 취급하지 않는다.
    // WD-1419: 삭제는 행 잠금(lockAndFindStatus)으로 시작해 참조 수 확인과 삭제를 같은 잠금 아래 둔다.
    when(repository.lockAndFindStatus(1L)).thenReturn("active");
    when(repository.countReferences(1L)).thenReturn(0);

    service.deleteOntology(1L);

    verify(repository).lockAndFindStatus(1L);
    verify(repository).deleteOntology(1L);
  }

  // Task 1: id=1이어도 참조 없으면 상태 전이 가능해야 한다.
  @Test
  void changeStatus_id1도_참조없으면_archived로_전이된다() {
    when(repository.lockAndFindStatus(1L)).thenReturn("active");

    service.changeStatus(1L, "archived");

    verify(repository).updateStatus(1L, "archived");
  }

  // WD-28: 읽기 제한이면 ai-agent 를 부르지 않고 403 코드로 막는다 — 부른 뒤 거르면 이미 읽은 것이다.
  @Test
  void getGraph_는_읽기_제한이면_ai_agent_를_호출하지_않고_403_코드로_막는다() {
    when(gate.canRead(OWNED_ONTOLOGY_ID)).thenReturn(false);

    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.code()).isEqualTo("GRAPH_READ_RESTRICTED");
              assertThat(e.getMessage()).isEqualTo("이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.");
            });
    assertThat(server.getRequestCount()).isZero();
  }

  // Review Focus 3: 경합으로 ai-agent 가 제한을 돌려주면 502 가 아니라 같은 403 코드다.
  @Test
  void getGraph_는_ai_agent_403_제한을_403_코드로_바꾼다() {
    server.enqueue(
        new MockResponse()
            .setResponseCode(403)
            .setHeader("Content-Type", "application/json")
            .setBody("{\"code\":\"GRAPH_READ_RESTRICTED\",\"error\":\"graph read restricted\"}"));

    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOfSatisfying(
            CodedApiException.class, e -> assertThat(e.code()).isEqualTo("GRAPH_READ_RESTRICTED"));
  }

  // 코드 없는 403 은 제한이 아니다 — 장애(502)로 남겨 원인 추적이 되게 한다.
  @Test
  void getGraph_는_코드_없는_ai_agent_403_은_외부_장애로_둔다() {
    server.enqueue(new MockResponse().setResponseCode(403).setBody("{\"error\":\"forbidden\"}"));

    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOf(ExternalServiceException.class);
  }

  // 본문에 제한 코드 문자열이 섞여 있어도 code 필드 값이 아니면 제한이 아니다 — 부분일치 오인 방지.
  @Test
  void getGraph_는_본문에_제한_단어만_섞인_다른_ai_agent_403_은_외부_장애로_둔다() {
    server.enqueue(
        new MockResponse()
            .setResponseCode(403)
            .setHeader("Content-Type", "application/json")
            .setBody("{\"code\":\"FORBIDDEN\",\"error\":\"not GRAPH_READ_RESTRICTED\"}"));

    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOf(ExternalServiceException.class)
        .isNotInstanceOf(CodedApiException.class);
  }

  // ai-agent 가 판정 조회 자체에 실패하면(502 GRAPH_READ_CHECK_FAILED) "권한 없음"이 아니라 일시 장애다 —
  // 403 제한으로 바꾸면 web 이 재시도 없는 자물쇠 안내를 띄워 사용자가 권한 문제로 오해한다. 일반 502 로 둔다.
  @Test
  void getGraph_는_ai_agent_판정_조회_실패_502_를_403_이_아닌_외부_장애로_둔다() {
    server.enqueue(
        new MockResponse()
            .setResponseCode(502)
            .setHeader("Content-Type", "application/json")
            .setBody(
                "{\"code\":\"GRAPH_READ_CHECK_FAILED\",\"error\":\"graph read check failed\"}"));

    assertThatThrownBy(() -> service.getGraph(OWNED_ONTOLOGY_ID))
        .isInstanceOf(ExternalServiceException.class)
        .isNotInstanceOf(CodedApiException.class);
  }

  // Review Focus 4: 없는 온톨로지는 출처도 없어 게이트가 true 를 준다 — 존재 확인이 먼저여야 한다.
  @Test
  void getGraphAccess_는_내_테넌트에_없는_온톨로지면_404_이고_판정하지_않는다() {
    when(repository.existsById(999L)).thenReturn(false);

    assertThatThrownBy(() -> service.getGraphAccess(999L))
        .isInstanceOf(OntologyNotFoundException.class);
    verify(gate, never()).canRead(999L);
  }

  @Test
  void getGraphAccess_는_게이트_판정을_그대로_돌려준다() {
    when(gate.canRead(OWNED_ONTOLOGY_ID)).thenReturn(false);
    assertThat(service.getGraphAccess(OWNED_ONTOLOGY_ID)).isEqualTo(new GraphAccessResponse(false));
    when(gate.canRead(OWNED_ONTOLOGY_ID)).thenReturn(true);
    assertThat(service.getGraphAccess(OWNED_ONTOLOGY_ID)).isEqualTo(new GraphAccessResponse(true));
  }
}
