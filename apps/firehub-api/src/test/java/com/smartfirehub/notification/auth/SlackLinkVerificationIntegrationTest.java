package com.smartfirehub.notification.auth;

import static com.smartfirehub.jooq.Tables.SLACK_LINK_CODE;
import static com.smartfirehub.jooq.Tables.SLACK_LINK_SEND;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.controller.SlackOAuthController;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.settings.ChannelSettingsService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.invocation.InvocationOnMock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Slack 연결 본인 확인(WD-2017) 통합 테스트. 실제 DB(트랜잭션·잠금·유일 색인) 위에서 코드 발송·확인을 시험하고 Slack HTTP 만 대체한다. 발송
 * 횟수·동시성은 커밋이 있어야 보이므로 클래스에 {@code @Transactional} 을 붙이지 않는다.
 */
class SlackLinkVerificationIntegrationTest extends IntegrationTestBase {

  private static final String SLACK_A = "U0AAAAAAA1";
  private static final String SLACK_B = "U0BBBBBBB2";
  private static final Pattern CODE = Pattern.compile("코드: (\\d{6}) ");

  @MockitoBean private SlackApiClient slack;
  @MockitoSpyBean private SlackLinkCodeRepository codeRepoSpy;
  @MockitoSpyBean private UserChannelBindingRepository bindingRepoSpy;

  @Autowired private SlackLinkService service;
  @Autowired private SlackOAuthController controller;
  @Autowired private ChannelSettingsService settings;
  @Autowired private SlackWorkspaceRepository workspaceRepo;
  @Autowired private EncryptionService encryption;
  @Autowired private ObjectMapper mapper;
  @Autowired private DSLContext dsl;

  /** Slack ID → 마지막으로 받은 DM 본문. */
  private final Map<String, String> inbox = new ConcurrentHashMap<>();

  /** 실제로 DM 을 보낸 횟수. */
  private final AtomicInteger sentCount = new AtomicInteger();

  private final List<Long> users = new ArrayList<>();
  private long tenantId;
  private long workspaceId;
  private long alice;
  private long bob;

  @BeforeEach
  void createFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "slack-link");
    alice = newMember("linkalice");
    bob = newMember("linkbob");
    TenantContext.set(tenantId);
    workspaceId =
        workspaceRepo.upsertFromOAuth(
            "T" + UUID.randomUUID().toString().substring(0, 10),
            "ws",
            "UBOT",
            encryption.encrypt("xoxb-test"),
            alice);
    stubSlack();
  }

  @AfterEach
  void cleanupFixtures() {
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId));
    users.forEach(id -> TenantRlsTestSupport.deleteMembership(dsl, id));
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    users.forEach(id -> TenantRlsTestSupport.deleteUser(dsl, id));
  }

  private long newMember(String prefix) {
    long id = TenantRlsTestSupport.insertUser(dsl, prefix);
    TenantRlsTestSupport.insertActiveMembership(dsl, id, tenantId);
    users.add(id);
    return id;
  }

  /** 세 Slack 호출이 모두 성공하는 기본 상태. */
  private void stubSlack() {
    when(slack.usersInfo(anyString(), anyString()))
        .thenAnswer(
            inv -> {
              String id = inv.getArgument(1);
              return json(
                  "{\"ok\":true,\"user\":{\"id\":\""
                      + id
                      + "\",\"profile\":{\"display_name\":\"gildong\"}}}");
            });
    when(slack.openConversation(anyString(), anyString(), any()))
        .thenAnswer(
            inv -> json("{\"ok\":true,\"channel\":{\"id\":\"D-" + inv.getArgument(1) + "\"}}"));
    when(slack.chatPostMessage(anyString(), anyString(), anyString(), anyString(), any()))
        .thenAnswer(
            inv -> {
              String channel = inv.getArgument(1);
              inbox.put(channel.substring(2), inv.getArgument(3));
              sentCount.incrementAndGet();
              return json("{\"ok\":true}");
            });
  }

  private JsonNode json(String body) {
    return mapper.readTree(body);
  }

  private SlackLinkService.SentCode request(long userId, String slackUserId) {
    return TenantContext.runScopedGet(
        tenantId, () -> service.requestCode(userId, workspaceId, slackUserId));
  }

  private void confirm(long userId, String slackUserId, String code) {
    TenantContext.runScoped(
        tenantId, () -> service.confirmCode(userId, workspaceId, slackUserId, code));
  }

  /** 코드를 요청하고 DM 에서 뽑아 돌려준다. */
  private String requestAndRead(long userId, String slackUserId) {
    request(userId, slackUserId);
    Matcher m = CODE.matcher(inbox.get(slackUserId));
    assertThat(m.find()).isTrue();
    return m.group(1);
  }

  private void link(long userId, String slackUserId) {
    confirm(userId, slackUserId, requestAndRead(userId, slackUserId));
  }

  private static String wrong(String code) {
    return code.equals("000000") ? "000001" : "000000";
  }

  private java.util.Optional<UserChannelBinding> active(long userId) {
    return TenantContext.runScopedGet(
        tenantId, () -> bindingRepoSpy.findActive(userId, ChannelType.SLACK));
  }

  private String storedHash(long userId) {
    return inTenantFixture(
        tenantId,
        () ->
            dsl.select(SLACK_LINK_CODE.CODE_HASH)
                .from(SLACK_LINK_CODE)
                .where(SLACK_LINK_CODE.USER_ID.eq(userId))
                .fetchOne(SLACK_LINK_CODE.CODE_HASH));
  }

  private Integer failedAttempts(long userId) {
    return inTenantFixture(
        tenantId,
        () ->
            dsl.select(SLACK_LINK_CODE.FAILED_ATTEMPTS)
                .from(SLACK_LINK_CODE)
                .where(SLACK_LINK_CODE.USER_ID.eq(userId))
                .fetchOne(SLACK_LINK_CODE.FAILED_ATTEMPTS));
  }

  private int sendRows() {
    return inTenantFixture(tenantId, () -> dsl.fetchCount(SLACK_LINK_SEND));
  }

  private void assertCoded(ThrowingCallable call, HttpStatus status, String code) {
    assertThatThrownBy(call)
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.status()).isEqualTo(status);
              assertThat(e.code()).isEqualTo(code);
            });
  }

  private void assertUnusable(ThrowingCallable call) {
    assertCoded(call, HttpStatus.CONFLICT, "SLACK_LINK_CODE_UNUSABLE");
  }

  /** 모든 작업을 같은 순간에 시작시키고, 작업마다 던진 예외(성공이면 null)를 모은다. */
  private List<Throwable> concurrently(List<Runnable> tasks) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(tasks.size());
    CyclicBarrier barrier = new CyclicBarrier(tasks.size());
    try {
      List<Future<Throwable>> futures = new ArrayList<>();
      for (Runnable task : tasks) {
        futures.add(
            pool.submit(
                () -> {
                  barrier.await();
                  try {
                    task.run();
                    return null;
                  } catch (Throwable t) {
                    return t;
                  }
                }));
      }
      List<Throwable> results = new ArrayList<>();
      for (Future<Throwable> future : futures) {
        results.add(future.get(60, TimeUnit.SECONDS));
      }
      return results;
    } finally {
      pool.shutdownNow();
    }
  }

  private static List<Runnable> repeat(int n, Supplier<Runnable> task) {
    List<Runnable> tasks = new ArrayList<>();
    for (int i = 0; i < n; i++) {
      tasks.add(task.get());
    }
    return tasks;
  }

  /** 실제 메서드를 부른 뒤 잠깐 멈춘다 — 동시 트랜잭션이 확실히 겹치게 해 경합을 우연에 맡기지 않는다. */
  private static Object delayAfter(InvocationOnMock inv) throws Throwable {
    Object result = inv.callRealMethod();
    Thread.sleep(300);
    return result;
  }

  @Test
  void request_sendsCodeAndDoesNotLink() {
    SlackLinkService.SentCode sent = request(alice, SLACK_A);

    assertThat(sent.slackUserId()).isEqualTo(SLACK_A);
    assertThat(sent.expiresAt())
        .isBetween(
            java.time.Instant.now().plusSeconds(540), java.time.Instant.now().plusSeconds(600));
    Matcher m = CODE.matcher(inbox.get(SLACK_A));
    assertThat(m.find()).isTrue();
    String code = m.group(1);
    String name =
        dsl.fetchOne("select name from \"user\" where id = ?", alice).get(0, String.class);
    assertThat(inbox.get(SLACK_A))
        .isEqualTo(
            "Smart Fire Hub 연동 확인 코드: "
                + code
                + " (10분 동안 유효). "
                + name
                + " 님의 요청입니다. 직접 요청하지 않았다면 코드를 알려 주지 말고 무시하세요.");
    assertThat(active(alice)).isEmpty();
    assertThat(storedHash(alice)).isNotBlank().doesNotContain(code);
  }

  @Test
  void confirm_linksAndSecondUseIsRejected() {
    String code = requestAndRead(alice, SLACK_A);

    confirm(alice, SLACK_A, code);

    UserChannelBinding binding = active(alice).orElseThrow();
    assertThat(binding.externalUserId()).isEqualTo(SLACK_A);
    assertThat(binding.workspaceId()).isEqualTo(workspaceId);
    assertThat(binding.displayAddress()).isEqualTo("@gildong");
    assertThat(binding.lastVerifiedAt()).isNotNull();
    assertUnusable(() -> confirm(alice, SLACK_A, code));
  }

  @Test
  void wrongCode_reportsRemainingAndFifthDiscards() {
    String code = requestAndRead(alice, SLACK_A);

    for (int remaining = 4; remaining >= 1; remaining--) {
      int expected = remaining;
      // 6자리 숫자가 아닌 입력도 한 번의 틀린 시도다.
      String input = remaining == 2 ? "abc" : wrong(code);
      assertThatThrownBy(() -> confirm(alice, SLACK_A, input))
          .isInstanceOf(CodedApiException.class)
          .hasMessage("코드가 맞지 않습니다. (남은 횟수 " + expected + "번)");
    }
    assertUnusable(() -> confirm(alice, SLACK_A, wrong(code)));
    assertUnusable(() -> confirm(alice, SLACK_A, code));
    assertThat(active(alice)).isEmpty();
  }

  @Test
  void expiredCode_isRejected() {
    String code = requestAndRead(alice, SLACK_A);
    inTenantFixture(
        tenantId,
        () ->
            dsl.update(SLACK_LINK_CODE)
                .set(SLACK_LINK_CODE.EXPIRES_AT, OffsetDateTime.now().minusSeconds(1))
                .execute());

    assertUnusable(() -> confirm(alice, SLACK_A, code));
    assertThat(active(alice)).isEmpty();
  }

  @Test
  void resend_invalidatesPreviousCode() {
    String first = requestAndRead(alice, SLACK_A);
    String second = requestAndRead(alice, SLACK_A);
    // 두 코드가 우연히 같으면 다시 받는다
    while (second.equals(first)) {
      second = requestAndRead(alice, SLACK_A);
    }

    assertCoded(
        () -> confirm(alice, SLACK_A, first), HttpStatus.BAD_REQUEST, "SLACK_LINK_CODE_MISMATCH");
    confirm(alice, SLACK_A, second);
    assertThat(active(alice)).isPresent();
  }

  @Test
  void otherUsersCode_isRejected() {
    String code = requestAndRead(alice, SLACK_A);

    assertUnusable(() -> confirm(bob, SLACK_A, code));
    assertThat(active(bob)).isEmpty();
  }

  @Test
  void codeForOtherSlackId_isRejected() {
    String code = requestAndRead(alice, SLACK_A);

    assertUnusable(() -> confirm(alice, SLACK_B, code));
    assertThat(active(alice)).isEmpty();
  }

  /** 설치가 끊긴 워크스페이스의 코드는 맞아도 연결하지 않는다 — 시도 횟수와 기존 연결도 그대로다. */
  @Test
  void confirm_revokedWorkspaceIsRejectedWithoutConsumingAttempt() {
    link(bob, SLACK_A);
    String code = requestAndRead(alice, SLACK_A);
    inTenantFixture(
        tenantId,
        () -> workspaceRepo.revoke(workspaceRepo.findActiveById(workspaceId).orElseThrow().teamId()));

    assertCoded(
        () -> confirm(alice, SLACK_A, code), HttpStatus.CONFLICT, "SLACK_WORKSPACE_UNAVAILABLE");

    assertThat(failedAttempts(alice)).isZero();
    assertThat(active(alice)).isEmpty();
    assertThat(active(bob)).isPresent();
  }

  @Test
  void requestForNewId_keepsOldLinkUntilConfirmed() {
    link(alice, SLACK_A);

    String code = requestAndRead(alice, SLACK_B);

    assertThat(active(alice).orElseThrow().externalUserId()).isEqualTo(SLACK_A);
    confirm(alice, SLACK_B, code);
    assertThat(active(alice).orElseThrow().externalUserId()).isEqualTo(SLACK_B);
  }

  /** Slack 의 어느 단계가 실패해도 기존 연결·코드는 그대로이고 보낸 기록만 남는다. */
  @ParameterizedTest
  @CsvSource({
    "usersInfo, user_not_found, SLACK_MEMBER_NOT_FOUND",
    "usersInfo, , SLACK_LINK_SEND_FAILED",
    "openConversation, missing_scope, SLACK_WORKSPACE_UNAVAILABLE",
    "openConversation, , SLACK_LINK_SEND_FAILED",
    "chatPostMessage, ratelimited, SLACK_LINK_SEND_FAILED",
    "chatPostMessage, , SLACK_LINK_SEND_FAILED"
  })
  void slackFailure_savesNothing(String step, String error, String expectedCode) {
    link(alice, SLACK_A);
    request(alice, SLACK_A);
    String hash = storedHash(alice);
    inTenantFixture(tenantId, () -> dsl.deleteFrom(SLACK_LINK_SEND).execute());
    // error 가 없으면 호출 자체가 예외, 있으면 ok:false 응답
    org.mockito.stubbing.Answer<Object> failure =
        inv -> {
          if (error == null) {
            throw new IllegalStateException("boom");
          }
          return json("{\"ok\":false,\"error\":\"" + error + "\"}");
        };
    switch (step) {
      case "usersInfo" -> doAnswer(failure).when(slack).usersInfo(anyString(), anyString());
      case "openConversation" ->
          doAnswer(failure).when(slack).openConversation(anyString(), anyString(), any());
      default ->
          doAnswer(failure)
              .when(slack)
              .chatPostMessage(anyString(), anyString(), anyString(), anyString(), any());
    }

    assertThatThrownBy(() -> request(alice, SLACK_B))
        .isInstanceOfSatisfying(
            CodedApiException.class, e -> assertThat(e.code()).isEqualTo(expectedCode));

    assertThat(active(alice).orElseThrow().externalUserId()).isEqualTo(SLACK_A);
    assertThat(storedHash(alice)).isEqualTo(hash);
    assertThat(sendRows()).isEqualTo(1);
  }

  private void assertLimited(ThrowingCallable call) {
    assertThatThrownBy(call)
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
              assertThat(e.code()).isEqualTo("SLACK_LINK_RATE_LIMITED");
              assertThat(e).hasMessage("요청이 많아 잠시 보낼 수 없습니다. 60분 뒤 다시 시도해 주세요.");
            });
  }

  @Test
  void sixthRequest_isLimitedPerRequester_evenWhenIdChanges() {
    for (int i = 0; i < 5; i++) {
      request(alice, "U0CCCCCCC" + i);
    }

    assertLimited(() -> request(alice, SLACK_A));
    assertThat(sentCount.get()).isEqualTo(5);
    assertThat(sendRows()).isEqualTo(5);
  }

  @Test
  void sixthRequest_isLimitedPerRecipient_acrossUsers() {
    for (int i = 0; i < 5; i++) {
      request(newMember("linkmany"), SLACK_A);
    }

    TenantContext.set(tenantId);
    assertLimited(() -> request(alice, SLACK_A));
    assertThat(sentCount.get()).isEqualTo(5);
  }

  @Test
  void concurrentRequests_doNotExceedLimit() throws Exception {
    // 횟수를 읽은 뒤 멈춘다 — 줄 세우는 잠금이 없으면 모두 0 을 읽고 8번 다 보낸다.
    doAnswer(SlackLinkVerificationIntegrationTest::delayAfter)
        .when(codeRepoSpy)
        .recentSendsByRequester(anyLong(), any(), org.mockito.ArgumentMatchers.anyInt());

    List<Throwable> results = concurrently(repeat(8, () -> () -> request(alice, SLACK_A)));

    assertThat(results.stream().filter(t -> t == null)).hasSize(5);
    assertThat(results.stream().filter(t -> t != null))
        .allSatisfy(
            t -> assertThat(((CodedApiException) t).code()).isEqualTo("SLACK_LINK_RATE_LIMITED"));
    assertThat(sentCount.get()).isEqualTo(5);
  }

  @Test
  void confirmFromOtherAccount_movesLink() {
    link(alice, SLACK_A);

    link(bob, SLACK_A);

    assertThat(active(alice)).isEmpty();
    assertThat(active(bob).orElseThrow().externalUserId()).isEqualTo(SLACK_A);
  }

  @Test
  void concurrentConfirm_leavesOneActive() throws Exception {
    String aliceCode = requestAndRead(alice, SLACK_A);
    String bobCode = requestAndRead(bob, SLACK_A);
    // 둘 다 「남의 연결 해제」를 마친 뒤에야 저장하게 해, 한쪽이 유일 색인에 걸려 다시 시도하게 만든다.
    doAnswer(SlackLinkVerificationIntegrationTest::delayAfter)
        .when(bindingRepoSpy)
        .revokeOthersByExternalId(anyLong(), anyString(), anyLong());

    List<Throwable> results =
        concurrently(
            List.of(
                () -> confirm(alice, SLACK_A, aliceCode), () -> confirm(bob, SLACK_A, bobCode)));

    assertThat(results).containsOnlyNulls();
    assertThat(List.of(active(alice).isPresent(), active(bob).isPresent()))
        .containsExactlyInAnyOrder(true, false);
  }

  @Test
  void concurrentConfirm_sameCodeSucceedsOnce() throws Exception {
    String code = requestAndRead(alice, SLACK_A);

    List<Throwable> results = concurrently(repeat(4, () -> () -> confirm(alice, SLACK_A, code)));

    assertThat(results.stream().filter(t -> t == null)).hasSize(1);
    assertThat(results.stream().filter(t -> t != null))
        .allSatisfy(
            t -> assertThat(((CodedApiException) t).code()).isEqualTo("SLACK_LINK_CODE_UNUSABLE"));
  }

  @Test
  void concurrentWrongCodes_neverPassFiveAttempts() throws Exception {
    String code = requestAndRead(alice, SLACK_A);

    List<Throwable> results =
        concurrently(repeat(8, () -> () -> confirm(alice, SLACK_A, wrong(code))));

    assertThat(results)
        .extracting(t -> ((CodedApiException) t).code())
        .filteredOn("SLACK_LINK_CODE_MISMATCH"::equals)
        .hasSize(4);
    assertThat(failedAttempts(alice)).isEqualTo(5);
  }

  @Test
  void swappedIdsConcurrentConfirm_completes() throws Exception {
    link(alice, SLACK_A);
    link(bob, SLACK_B);
    String aliceCode = requestAndRead(alice, SLACK_B);
    String bobCode = requestAndRead(bob, SLACK_A);
    // 서로의 행을 잠근 채 자기 행을 저장하게 해 교착을 만든다 — 진 쪽이 새 트랜잭션으로 다시 해야 한다.
    doAnswer(SlackLinkVerificationIntegrationTest::delayAfter)
        .when(bindingRepoSpy)
        .revokeOthersByExternalId(anyLong(), anyString(), anyLong());

    List<Throwable> results =
        concurrently(
            List.of(
                () -> confirm(alice, SLACK_B, aliceCode), () -> confirm(bob, SLACK_A, bobCode)));

    assertThat(results).containsOnlyNulls();
    assertThat(active(alice).orElseThrow().externalUserId()).isEqualTo(SLACK_B);
    assertThat(active(bob).orElseThrow().externalUserId()).isEqualTo(SLACK_A);
  }

  /** 다시 하기 전의 시도는 되돌려진다 — 마지막 한 번 남은 코드도 재시도로 성공해야 한다. */
  @Test
  void retryAfterConflict_countsAttemptOnce() {
    String code = requestAndRead(alice, SLACK_A);
    inTenantFixture(
        tenantId,
        () -> dsl.update(SLACK_LINK_CODE).set(SLACK_LINK_CODE.FAILED_ATTEMPTS, 4).execute());
    AtomicInteger upserts = new AtomicInteger();
    doAnswer(
            inv -> {
              if (upserts.incrementAndGet() == 1) {
                throw new DuplicateKeyException("conflict");
              }
              return inv.callRealMethod();
            })
        .when(bindingRepoSpy)
        .upsert(any());

    confirm(alice, SLACK_A, code);

    assertThat(upserts.get()).isEqualTo(2);
    assertThat(active(alice)).isPresent();
  }

  /** 다시 하기는 한 번뿐이고, 끝내 실패하면 코드·시도 횟수가 그대로다. */
  @Test
  void repeatedConflict_retriesOnlyOnceAndKeepsCode() {
    String code = requestAndRead(alice, SLACK_A);
    doThrow(new DuplicateKeyException("conflict")).when(bindingRepoSpy).upsert(any());

    assertThatThrownBy(() -> confirm(alice, SLACK_A, code))
        .isInstanceOf(DuplicateKeyException.class);

    org.mockito.Mockito.verify(bindingRepoSpy, org.mockito.Mockito.times(2)).upsert(any());
    assertThat(failedAttempts(alice)).isZero();
    assertThat(active(alice)).isEmpty();
  }

  @Test
  void suspendedMember_gets403OnBoth() {
    String code = requestAndRead(alice, SLACK_A);
    dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", alice);
    org.mockito.Mockito.clearInvocations(slack);
    var auth = new UsernamePasswordAuthenticationToken(alice, null);

    ThrowingCallable requestCall =
        () ->
            controller.linkUser(
                new SlackOAuthController.LinkUserRequest(workspaceId, SLACK_A), auth);
    ThrowingCallable confirmCall =
        () ->
            controller.confirmLinkUser(
                new SlackOAuthController.ConfirmLinkRequest(workspaceId, SLACK_A, code), auth);

    assertCoded(requestCall, HttpStatus.FORBIDDEN, MemberEligibility.NOT_ACTIVE_MEMBER);
    assertCoded(confirmCall, HttpStatus.FORBIDDEN, MemberEligibility.NOT_ACTIVE_MEMBER);
    verifyNoInteractions(slack);
    assertThat(sendRows()).isEqualTo(1);
    assertThat(failedAttempts(alice)).isZero();
    assertThat(active(alice)).isEmpty();
  }

  /** 연결을 해제하면 보내 둔 코드도 못 쓴다 — 해제한 뒤 옛 코드로 다시 연결되지 않는다. */
  @Test
  void disconnect_discardsPendingCode() {
    link(alice, SLACK_A);
    String code = requestAndRead(alice, SLACK_B);

    TenantContext.runScoped(tenantId, () -> settings.disconnectBinding(alice, ChannelType.SLACK));

    assertThat(active(alice)).isEmpty();
    assertUnusable(() -> confirm(alice, SLACK_B, code));
    assertThat(active(alice)).isEmpty();
  }
}
