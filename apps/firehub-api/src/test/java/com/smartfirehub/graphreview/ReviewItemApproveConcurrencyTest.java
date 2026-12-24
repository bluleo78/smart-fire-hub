package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * 승인이 겹칠 때의 DB 연결 사용(WD-1888)과 승인·거부 순서(WD-428)를 실제 DB·HTTP 경로로 확인한다. 그래프(ai-agent)만 목으로 둔다. 시험 풀은
 * 연결 2개다.
 */
@AutoConfigureMockMvc
class ReviewItemApproveConcurrencyTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/graphrag/review-items";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;

  @MockitoBean private GraphMutationClient mutationClient;

  private final ExecutorService requests = Executors.newCachedThreadPool();
  // ai-agent 가 api 를 되부르는 스레드 — 승인 스레드의 트랜잭션 밖이라 풀에서 새 연결을 받는다.
  private final ExecutorService callbacks = Executors.newCachedThreadPool();

  private SecurityFixture fx;
  private String marker;
  private long user;
  private long role;
  private long dataset;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    marker = "riac" + System.nanoTime();
    user = fx.createUser("riac");
    fx.removeUserRole(user);
    role = fx.createRole("riac_r_" + marker, fx.levelId("공개"), "dataset:read", "dataset:write");
    fx.assignRole(user, role);
    dataset = fx.createDatasetRow(marker, fx.levelId("공개"), user);
  }

  @AfterEach
  void tearDown() throws Exception {
    requests.shutdownNow();
    callbacks.shutdownNow();
    requests.awaitTermination(40, TimeUnit.SECONDS);
    callbacks.awaitTermination(40, TimeUnit.SECONDS);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    // decided_by FK 가 사용자 삭제를 막지 않도록 항목을 먼저 지운다.
    inTenantFixture(
        () -> dsl.execute("delete from graph_review_item where dataset_id = ?", dataset));
    fx.deleteDatasetRow(dataset);
    fx.deleteUser(user);
    fx.deleteRole(role);
  }

  @Test
  @DisplayName("병합 승인 30건을 동시에 보내도 DB 연결이 모자라 실패하지 않는다 (WD-1888)")
  void manyConcurrentApprovals_doNotExhaustConnections() throws Exception {
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < 30; i++) ids.add(registerSynonym(i));
    CountDownLatch merging = new CountDownLatch(1);
    doAnswer(
            inv -> {
              merging.countDown();
              CompletableFuture.supplyAsync(
                      () -> inTenantFixture(() -> dsl.fetchValue("select 1")), callbacks)
                  .join();
              // 승인이 겹쳐 있는 동안 아래 조회를 보낼 수 있게 조금 붙든다.
              Thread.sleep(50);
              return null;
            })
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());

    CountDownLatch start = new CountDownLatch(1);
    List<Future<Integer>> approvals = new ArrayList<>();
    for (long id : ids) {
      approvals.add(
          requests.submit(
              () -> {
                start.await();
                return status(post(BASE + "/" + id + "/approve"));
              }));
    }
    start.countDown();

    assertThat(merging.await(10, TimeUnit.SECONDS)).isTrue();
    assertThat(requests.submit(() -> status(get(BASE))).get(5, TimeUnit.SECONDS)).isEqualTo(200);
    for (Future<Integer> approval : approvals) {
      assertThat(approval.get(90, TimeUnit.SECONDS)).isEqualTo(200);
    }
    assertThat(ids).allSatisfy(id -> assertThat(statusOf(id)).isEqualTo("approved"));
  }

  @Test
  @DisplayName("승인이 도는 중에 같은 항목을 여럿이 거부하면 기다리지 않고 모두 409 이고, 다른 요청도 막히지 않는다 (WD-428·WD-1888)")
  void rejectsDuringApproval_areRefusedAtOnce() throws Exception {
    long id = registerSynonym(0);
    CountDownLatch merging = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    holdMerge(merging, release);

    Future<Integer> approve = requests.submit(() -> status(post(BASE + "/" + id + "/approve")));
    assertThat(merging.await(10, TimeUnit.SECONDS)).isTrue();
    try {
      // 거부가 행 잠금에서 기다리면 시험 풀의 남은 연결 하나를 쥐어, 뒤 거부와 목록 조회까지 답이 없다.
      List<Future<Integer>> rejects = new ArrayList<>();
      for (int i = 0; i < 5; i++) {
        rejects.add(requests.submit(() -> status(post(BASE + "/" + id + "/reject"))));
      }
      for (Future<Integer> reject : rejects) {
        assertThat(reject.get(5, TimeUnit.SECONDS)).isEqualTo(409);
      }
      assertThat(requests.submit(() -> status(get(BASE))).get(5, TimeUnit.SECONDS)).isEqualTo(200);
      assertThat(statusOf(id)).isEqualTo("pending");
    } finally {
      release.countDown();
    }

    assertThat(approve.get(10, TimeUnit.SECONDS)).isEqualTo(200);
    assertThat(statusOf(id)).isEqualTo("approved");
  }

  @Test
  @DisplayName("자리가 없어도 이미 처리된 항목과 없는 항목의 승인은 기다리지 않고 409·404 다 (WD-1888)")
  void approvalThatCannotSucceed_doesNotWaitForPermit() throws Exception {
    long busy = registerSynonym(0);
    long decided = registerSynonym(1);
    assertThat(status(post(BASE + "/" + decided + "/reject"))).isEqualTo(200);
    CountDownLatch merging = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    holdMerge(merging, release);
    // 시험 설정의 상한은 1 이라 이 승인 하나로 자리가 찬다.
    Future<Integer> approve = requests.submit(() -> status(post(BASE + "/" + busy + "/approve")));
    assertThat(merging.await(10, TimeUnit.SECONDS)).isTrue();

    try {
      assertThat(
              requests
                  .submit(() -> status(post(BASE + "/" + decided + "/approve")))
                  .get(5, TimeUnit.SECONDS))
          .isEqualTo(409);
      assertThat(
              requests
                  .submit(() -> status(post(BASE + "/" + Long.MAX_VALUE + "/approve")))
                  .get(5, TimeUnit.SECONDS))
          .isEqualTo(404);
    } finally {
      release.countDown();
    }
    assertThat(approve.get(10, TimeUnit.SECONDS)).isEqualTo(200);
  }

  /** 그래프 병합이 시작되면 merging 을 내리고, release 가 내려갈 때까지 끝나지 않게 한다. */
  private void holdMerge(CountDownLatch merging, CountDownLatch release) {
    doAnswer(
            inv -> {
              merging.countDown();
              release.await(20, TimeUnit.SECONDS);
              return null;
            })
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());
  }

  /** 동의어 대기 항목을 등록 API 로 만들고 id 를 돌려준다. */
  private long registerSynonym(int n) throws Exception {
    String body =
        "{\"datasetId\":%d,\"entityType\":\"Alpha\",\"nameA\":\"가%d\",\"nameB\":\"나%d\",\"similarity\":0.7,\"rationale\":\"같음\"}"
            .formatted(dataset, n, n);
    assertThat(
            status(
                post(BASE + "/synonym/pending")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body)))
        .isEqualTo(200);
    return inTenantFixture(
        () ->
            ((Number)
                    dsl.fetchValue(
                        "select max(id) from graph_review_item where dataset_id = ?", dataset))
                .longValue());
  }

  /** 사용자 토큰을 달아 요청을 보내고 HTTP 상태만 돌려준다. */
  private int status(MockHttpServletRequestBuilder request) throws Exception {
    String token = "Bearer " + jwt.generateAccessToken(user, marker, DEFAULT_TEST_TENANT_ID);
    return mockMvc
        .perform(request.header("Authorization", token))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  private String statusOf(long id) {
    return inTenantFixture(
        () -> dsl.fetchValue("select status from graph_review_item where id = ?", id).toString());
  }
}
