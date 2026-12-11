package com.smartfirehub.apiconnection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.smartfirehub.apiconnection.dto.UpdateApiConnectionRequest;
import com.smartfirehub.apiconnection.repository.ApiConnectionRepository;
import com.smartfirehub.apiconnection.service.ApiConnectionService;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.service.executor.SsrfProtectionService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * API 연결 수정의 편집 충돌(낙관적 잠금) — WD-1446.
 *
 * <p>결함: {@code PUT /api/v1/api-connections/{id}} 에 기준 버전 비교가 없어, 두 관리자가 같은 연결을 열어 각자 저장하면 나중 저장이
 * 먼저 저장을 조용히 덮었다. 이제 {@code expectedUpdatedAt} 이 현재 {@code updatedAt} 과 다르면 409 EDIT_CONFLICT 로
 * 거부한다.
 *
 * <p>HTTP 왕복(MockMvc)으로 하는 이유는 응답 {@code updatedAt} 문자열을 그대로 되돌려 보냈을 때 같다고 판정되는지(직렬화 정밀도)가 핵심이기
 * 때문이다. 동시 저장은 서비스를 두 스레드에서 직접 부른다. 클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 요청이 각자 커밋되어야 다음 요청이 바뀐
 * 버전을 본다.
 */
@AutoConfigureMockMvc
class ApiConnectionEditConflictTest extends IntegrationTestBase {

  /** 동시 저장 반복 횟수 — 행 잠금이 없으면 이 안에서 둘 다 통과하는 회차가 나온다. */
  private static final int ROUNDS = 5;

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private ApiConnectionService apiConnectionService;
  @Autowired private ApiConnectionRepository apiConnectionRepository;

  /** 외부 도메인 DNS 해석이 안 되므로 SSRF 검증을 끈다(다른 API 연결 시험과 같은 설정). */
  @MockitoBean private SsrfProtectionService ssrfProtectionService;

  private SecurityFixture fx;
  private long admin;
  private Long connId;
  private String connName;

  @BeforeEach
  void setUp() throws Exception {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, passwordEncoder);
    admin = fx.createUser("wd1446-conn-");
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, admin, DEFAULT_TEST_TENANT_ID, "ADMIN");
    connName = "WD1446_" + System.nanoTime();
    connId = createConnection(connName);
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.cleanupAll(
        () ->
            inTenantFixture(
                DEFAULT_TEST_TENANT_ID,
                () -> {
                  dsl.execute("delete from api_connection where created_by = ?", admin);
                  dsl.execute("delete from audit_log where user_id = ?", admin);
                }),
        () -> fx.deleteUser(admin));
  }

  /** 응답 updatedAt 을 그대로 보내면 200 이고, 저장 응답의 새 updatedAt 으로 이어 저장해도 통과한다(자기 저장과 충돌하지 않는다). */
  @Test
  void saveWithCurrentVersion_succeeds_andResponseVersionChainsNextSave() throws Exception {
    String v1 = detail().get("updatedAt").asText();
    assertThat(v1).as("상세에 편집 기준 버전이 실린다").isNotBlank().isNotEqualTo("null");

    MvcResult first = save(Map.of("healthCheckPath", "/a"), v1);
    assertThat(first.getResponse().getStatus()).as(body(first)).isEqualTo(200);
    String v2 = objectMapper.readTree(body(first)).get("updatedAt").asText();
    assertThat(v2).as("저장하면 수정 시각이 바뀐다").isNotEqualTo(v1);

    MvcResult second = save(Map.of("healthCheckPath", "/b"), v2);
    assertThat(second.getResponse().getStatus()).as(body(second)).isEqualTo(200);
    assertThat(detail().get("healthCheckPath").asText()).isEqualTo("/b");
  }

  /** 결함 재현: 같은 기준으로 두 번째 저장을 하면 409 EDIT_CONFLICT 이고 먼저 저장한 값이 남는다. */
  @Test
  void saveWithStaleVersion_rejected409_andEarlierSaveKept() throws Exception {
    String v1 = detail().get("updatedAt").asText();

    MvcResult a = save(Map.of("healthCheckPath", "/a"), v1);
    assertThat(a.getResponse().getStatus()).as(body(a)).isEqualTo(200);

    MvcResult b = save(Map.of("healthCheckPath", "/b"), v1);
    assertThat(b.getResponse().getStatus()).as(body(b)).isEqualTo(409);
    JsonNode res = objectMapper.readTree(body(b));
    assertThat(res.get("code").asText()).isEqualTo(EditConflictException.CODE);
    assertThat(res.get("message").asText())
        .isEqualTo(ApiConnectionService.EDIT_CONFLICT_MESSAGE)
        .contains("다른 곳에서 변경되었습니다");

    assertThat(detail().get("healthCheckPath").asText()).as("먼저 저장한 값이 남는다").isEqualTo("/a");
  }

  /** 기준 버전 없이 보내면(ai-agent MCP 도구, 「내 변경으로 덮어쓰기」) 비교하지 않고 저장된다. */
  @Test
  void saveWithoutVersion_skipsCheck_andOverwrites() throws Exception {
    String v1 = detail().get("updatedAt").asText();
    assertThat(save(Map.of("healthCheckPath", "/a"), v1).getResponse().getStatus()).isEqualTo(200);

    MvcResult overwrite = save(Map.of("healthCheckPath", "/overwritten"), null);
    assertThat(overwrite.getResponse().getStatus()).as(body(overwrite)).isEqualTo(200);
    assertThat(detail().get("healthCheckPath").asText()).isEqualTo("/overwritten");
  }

  /** 없는 연결은 기준 버전이 있어도 409 가 아니라 404 다. */
  @Test
  void missingConnectionWithVersion_gets404() throws Exception {
    MvcResult res =
        mockMvc
            .perform(
                put("/api/v1/api-connections/999999999")
                    .header("Authorization", token())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        objectMapper.writeValueAsString(
                            Map.of(
                                "healthCheckPath",
                                "/a",
                                "expectedUpdatedAt",
                                "2020-01-01T00:00:00"))))
            .andReturn();
    assertThat(res.getResponse().getStatus()).as(body(res)).isEqualTo(404);
  }

  /** 오래된 기준 + 이름 중복이 함께면 이름 중복 오류가 아니라 편집 충돌(409 EDIT_CONFLICT)이 먼저 나온다. */
  @Test
  void staleVersion_withDuplicateName_returnsEditConflictFirst() throws Exception {
    String otherName = "WD1446_OTHER_" + System.nanoTime();
    createConnection(otherName);
    String v1 = detail().get("updatedAt").asText();
    assertThat(save(Map.of("healthCheckPath", "/a"), v1).getResponse().getStatus()).isEqualTo(200);

    MvcResult res = save(Map.of("name", otherName), v1);
    assertThat(res.getResponse().getStatus()).as(body(res)).isEqualTo(409);
    assertThat(objectMapper.readTree(body(res)).get("code").asText())
        .isEqualTo(EditConflictException.CODE);
  }

  /** 같은 기준으로 동시에 들어온 저장 둘 중 하나만 성공한다(행 잠금) — 다른 하나는 편집 충돌로 거부된다. */
  @Test
  void concurrentSavesWithSameVersion_onlyOneSucceeds() throws Exception {
    for (int i = 0; i < ROUNDS; i++) {
      LocalDateTime base =
          inTenantFixture(() -> apiConnectionRepository.findById(connId).get().updatedAt());
      String left = "/left" + i;
      String right = "/right" + i;

      List<Object> outcomes = runTogether(() -> update(left, base), () -> update(right, base));

      long succeeded = outcomes.stream().filter(o -> "ok".equals(o)).count();
      long conflicted = outcomes.stream().filter(o -> o instanceof EditConflictException).count();
      assertThat(succeeded).as("회차 %d 결과 %s", i, outcomes).isEqualTo(1);
      assertThat(conflicted).as("회차 %d 결과 %s", i, outcomes).isEqualTo(1);
      String winner = "ok".equals(outcomes.get(0)) ? left : right;
      assertThat(
              inTenantFixture(
                  () -> apiConnectionRepository.findById(connId).get().healthCheckPath()))
          .isEqualTo(winner);
    }
  }

  /** 상태 점검(health) 갱신·초기화는 수정 시각을 바꾸지 않는다 — 바꾸면 점검 직후 저장이 거짓 충돌이 된다. */
  @Test
  void healthStatusUpdate_doesNotBumpUpdatedAt() throws Exception {
    LocalDateTime before =
        inTenantFixture(() -> apiConnectionRepository.findById(connId).get().updatedAt());

    inTenantFixture(() -> apiConnectionRepository.updateHealthStatus(connId, "UP", 12L, null));
    LocalDateTime afterUpdate =
        inTenantFixture(() -> apiConnectionRepository.findById(connId).get().updatedAt());
    assertThat(afterUpdate).isEqualTo(before);

    inTenantFixture(() -> apiConnectionRepository.clearHealthStatus(connId));
    LocalDateTime afterClear =
        inTenantFixture(() -> apiConnectionRepository.findById(connId).get().updatedAt());
    assertThat(afterClear).isEqualTo(before);
  }

  // ── 헬퍼 ──────────────────────────────────────────────────────────────────

  /** 서비스를 직접 불러 healthCheckPath 만 바꾼다(동시성 시험용). */
  private void update(String healthCheckPath, LocalDateTime expected) {
    apiConnectionService.update(
        connId,
        new UpdateApiConnectionRequest(null, null, null, null, null, healthCheckPath, expected),
        admin);
  }

  /** 두 작업을 같은 순간에 출발시키고 각 결과를 돌려준다 — 성공이면 "ok", 실패면 그 예외. */
  private List<Object> runTogether(Runnable left, Runnable right) throws Exception {
    CyclicBarrier start = new CyclicBarrier(2);
    List<CompletableFuture<Object>> futures = new ArrayList<>();
    for (Runnable task : List.of(left, right)) {
      futures.add(
          CompletableFuture.supplyAsync(
              () -> {
                try {
                  start.await(10, TimeUnit.SECONDS);
                  inTenantFixture(task);
                  return "ok";
                } catch (Exception e) {
                  return e;
                }
              }));
    }
    List<Object> outcomes = new ArrayList<>();
    for (CompletableFuture<Object> f : futures) {
      outcomes.add(f.get(60, TimeUnit.SECONDS));
    }
    return outcomes;
  }

  /** 연결 생성(POST) 후 id 를 돌려준다. */
  private Long createConnection(String name) throws Exception {
    Map<String, Object> req = new LinkedHashMap<>();
    req.put("name", name);
    req.put("authType", "API_KEY");
    req.put("authConfig", Map.of("placement", "header", "headerName", "X-Key", "apiKey", "secret"));
    req.put("baseUrl", "https://api.example.com");
    MvcResult created =
        mockMvc
            .perform(
                post("/api/v1/api-connections")
                    .header("Authorization", token())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(objectMapper.writeValueAsString(req)))
            .andReturn();
    assertThat(created.getResponse().getStatus()).as(body(created)).isEqualTo(201);
    return objectMapper.readTree(body(created)).get("id").asLong();
  }

  /** 수정 요청 — expectedUpdatedAt 은 응답에서 받은 문자열을 그대로 싣는다(null 이면 키를 뺀다). */
  private MvcResult save(Map<String, Object> fields, String expectedUpdatedAt) throws Exception {
    Map<String, Object> body = new LinkedHashMap<>(fields);
    if (expectedUpdatedAt != null) {
      body.put("expectedUpdatedAt", expectedUpdatedAt);
    }
    return mockMvc
        .perform(
            put("/api/v1/api-connections/" + connId)
                .header("Authorization", token())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)))
        .andReturn();
  }

  /** 연결 상세(GET) — 웹이 편집 기준으로 쓰는 updatedAt 이 여기 실린다. */
  private JsonNode detail() throws Exception {
    MvcResult result =
        mockMvc
            .perform(get("/api/v1/api-connections/" + connId).header("Authorization", token()))
            .andReturn();
    assertThat(result.getResponse().getStatus()).as(body(result)).isEqualTo(200);
    return objectMapper.readTree(body(result));
  }

  private static String body(MvcResult result) throws Exception {
    return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
  }

  private String token() {
    return "Bearer " + jwt.generateAccessToken(admin, "u" + admin, DEFAULT_TEST_TENANT_ID);
  }
}
