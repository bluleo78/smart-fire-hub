package com.smartfirehub.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantScopedRunner;
import com.smartfirehub.notification.AuthStrategy;
import com.smartfirehub.notification.Channel;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryContext;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.NotificationRequest;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.PermanentFailureReason;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.notification.channels.ChatChannel;
import com.smartfirehub.notification.repository.NotificationOutboxRepository;
import com.smartfirehub.notification.repository.NotificationOutboxRepository.NotificationOutboxRow;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PostgresTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.ObjectMapper;

/**
 * 외부 채널이 끝내 실패하면 앱 알림(CHAT)으로 대신 보내는지 워커부터 알림함까지 통과해 검증한다(WD-2030).
 *
 * <p>외부 채널만 테스트가 결과를 정하는 가짜로 바꾸고 나머지(리포지토리·서비스·{@link ChatChannel})는 진짜다. 워커는 손으로 조립한다 — 채널 빈을 바꾸면
 * 스프링 컨텍스트가 하나 더 뜬다.
 */
@TestPropertySource(
    // NotificationDispatchWorkerIntegrationTest 와 글자까지 같아야 컨텍스트를 함께 쓴다(이유는 그쪽 주석).
    properties = {
      "notification.outbox.enabled=true",
      // 세 스케줄러의 기동 1회 실행 지연(notification.scheduler.initial_delay_ms)은
      // application-test.yml 로 옮겼다 — 스위트 전체에 같은 값이 필요하고, 이 노브의 실소비자가
      // 테스트뿐이라 프로덕션 프로퍼티로 남길 이유가 없었다.
      "notification.worker.poll_interval_ms=3600000",
      "notification.worker.listen_notify=false",
      "notification.worker.zombie_age_minutes=0",
      "notification.retention.sent_days=3650",
      "notification.retention.permanent_failure_days=3650",
      // 주기 자체도 스위트 길이보다 길게 잡아 두 번째 실행이 아예 오지 않게 한다.
      "notification.metrics.refresh_interval_ms=3600000"
    })
class OutboxFinalFailureFallbackIntegrationTest extends IntegrationTestBase {

  private static final String EVENT = "TEST_FALLBACK";
  private static final String CLAIM = "test-claim";

  @Autowired private NotificationOutboxRepository repo;
  @Autowired private NotificationDispatcher dispatcher;
  @Autowired private OutboxFailureService failureService;
  @Autowired private IdempotencyKeyGenerator keyGen;
  @Autowired private TenantScopedRunner tenantRunner;
  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private BackoffPolicy backoff;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private ChatChannel chatChannel;
  @Autowired private DSLContext dsl;

  private final FakeChannel kakao = new FakeChannel(ChannelType.KAKAO);
  private final FakeChannel email = new FakeChannel(ChannelType.EMAIL);
  private final OutboxNotifier notifier = mock(OutboxNotifier.class);
  private final List<Long> userIds = new ArrayList<>();

  private long tenantId;
  private long userId;
  private long sourceId;
  private NotificationDispatchWorker worker;

  @BeforeEach
  void setUpFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "outbox-fallback");
    TenantContext.set(tenantId);
    userId = createUser();
    sourceId = System.nanoTime();
    worker = workerWith(bindingRepo);
  }

  @AfterEach
  void cleanupFixtures() {
    // 내가 만든 테넌트의 행만 지운다. 사용자는 proactive_message 가 참조하므로 마지막에 지운다.
    inTenantFixture(
        tenantId,
        () -> {
          TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId);
          TenantRlsTestSupport.deleteProactiveAiCascade(dsl, tenantId);
        });
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    userIds.forEach(id -> TenantRlsTestSupport.deleteUser(dsl, id));
  }

  /** 기준 1 — 카카오 연결 만료면 앱 알림 1건과 안내 1건이 가고, 다시 돌려도 늘지 않는다. */
  @Test
  void kakaoTokenExpired_fallsBackOnce() {
    UUID corr = UUID.randomUUID();
    NotificationOutboxRow row = insert(ChannelType.KAKAO, corr, payload("원래 제목", "원래 요약"));
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);

    runDue();

    assertThat(statusOf(row)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(1);
    verify(notifier, times(1)).notifyOutboxNew();

    runDue();
    List<String> inbox = inbox(userId);
    assertThat(inbox).hasSize(2);
    assertThat(inbox).anySatisfy(m -> assertThat(m).contains("원래 제목", "원래 요약"));
    assertThat(inbox)
        .anySatisfy(m -> assertThat(m).contains("알림 채널 안내", "카카오톡:", "연결 만료", "다시 연결"));

    runDue();
    assertThat(inbox(userId)).hasSize(2);
    assertFallbackCounts(1);
  }

  /** 기준 2 — SMTP 설정이 없어 메일이 실패해도 같은 2건. */
  @Test
  void emailSmtpMissing_fallsBack() {
    insert(ChannelType.EMAIL, UUID.randomUUID(), payload("메일 제목", "메일 요약"));
    email.result = permanent(PermanentFailureReason.UNRECOVERABLE);

    runDue();
    runDue();

    assertFallbackCounts(1);
    assertThat(inbox(userId)).hasSize(2).anySatisfy(m -> assertThat(m).contains("이메일:", "발송 실패"));
  }

  /** 기준 3 — 일시 실패는 재시도를 다 쓴 마지막에만 대신 보낸다. */
  @Test
  void transientExhaustion_onlyAtLast() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    kakao.result = new DeliveryResult.TransientFailure("timeout", null);

    for (int i = 0; i < 5; i++) {
      runDue();
    }
    assertThat(statusOf(row)).isEqualTo("PENDING");
    assertFallbackCounts(0);
    verify(notifier, never()).notifyOutboxNew();

    runDue();
    assertThat(statusOf(row)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(1);
    runDue();
    assertThat(inbox(userId)).hasSize(2);
  }

  /** 기준 3 — 배달 전에 예외가 나는 경로(워커의 바깥 catch)로 재시도를 다 써도 대신 보낸다. */
  @Test
  void exceptionPathExhaustion() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    sql("update notification_outbox set attempt_count = 5 where id = ?", row.id());
    UserChannelBindingRepository broken = mock(UserChannelBindingRepository.class);
    when(broken.findActive(userId, ChannelType.KAKAO))
        .thenThrow(new IllegalStateException("binding 조회 실패"));
    worker = workerWith(broken);

    runDue();
    assertThat(statusOf(row)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(1);
    verify(notifier, times(1)).notifyOutboxNew();
    runDue();
    assertThat(inbox(userId)).hasSize(2);
  }

  /** 기준 4 — 다른 채널이 먼저 성공했으면 대신 보내지 않는다. */
  @Test
  void otherChannelSent_noFallback_sentFirst() {
    UUID corr = UUID.randomUUID();
    NotificationOutboxRow k = insert(ChannelType.KAKAO, corr, payload("제목", "요약"));
    NotificationOutboxRow e = insert(ChannelType.EMAIL, corr, payload("제목", "요약"));
    email.result = permanent(PermanentFailureReason.UNRECOVERABLE);

    hold(e);
    runDue(k);
    runDue(e);

    assertThat(statusOf(k)).isEqualTo("SENT");
    assertThat(statusOf(e)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(0);
    verify(notifier, never()).notifyOutboxNew();
  }

  /** 기준 4 — 실패가 먼저고 성공이 나중이어도 대신 보내지 않는다. */
  @Test
  void otherChannelSent_noFallback_failureFirst() {
    UUID corr = UUID.randomUUID();
    NotificationOutboxRow k = insert(ChannelType.KAKAO, corr, payload("제목", "요약"));
    NotificationOutboxRow e = insert(ChannelType.EMAIL, corr, payload("제목", "요약"));
    email.result = permanent(PermanentFailureReason.UNRECOVERABLE);

    hold(k);
    runDue(e);
    runDue(k);

    assertThat(statusOf(k)).isEqualTo("SENT");
    assertThat(statusOf(e)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(0);
    assertThat(inbox(userId)).isEmpty();
  }

  /** 기준 5 — 재시도 중인 형제를 기다렸다가 둘 다 실패하면 한 번 보낸다. 본문은 이메일이 아닌 쪽. */
  @Test
  void waitsForRetryingSibling_thenBoth() {
    UUID corr = UUID.randomUUID();
    // EMAIL 을 먼저 넣어 id 가 작게 한다 — id 순만으로 고르면 메일 본문이 뽑힌다.
    NotificationOutboxRow e = insert(ChannelType.EMAIL, corr, payload("메일용 제목", "메일용 요약"));
    NotificationOutboxRow k = insert(ChannelType.KAKAO, corr, payload("카카오용 제목", "카카오용 요약"));
    kakao.result = permanent(PermanentFailureReason.BINDING_REQUIRED);
    email.result = new DeliveryResult.TransientFailure("timeout", null);

    hold(e);
    runDue(k);
    runDue(e);
    assertThat(statusOf(e)).isEqualTo("PENDING");
    assertFallbackCounts(0);

    email.result = permanent(PermanentFailureReason.RECIPIENT_INVALID);
    runDue(e);
    assertFallbackCounts(1);
    runDue();

    List<String> inbox = inbox(userId);
    assertThat(inbox).hasSize(2);
    assertThat(inbox).anySatisfy(m -> assertThat(m).contains("카카오용 제목", "카카오용 요약"));
    assertThat(inbox).anySatisfy(m -> assertThat(m).contains("카카오톡:", "이메일:"));
    assertThat(inbox).noneSatisfy(m -> assertThat(m).contains("메일용"));
  }

  /** 기준 6 — 앱 알림도 함께 요청했으면 더 보내지 않는다. */
  @Test
  void chatAlreadyRequested_noExtra() {
    UUID corr = UUID.randomUUID();
    insert(ChannelType.KAKAO, corr, payload("제목", "요약"));
    insert(ChannelType.CHAT, corr, payload("제목", "요약"));
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);

    runDue();
    runDue();

    assertThat(chatRows()).isEqualTo(1);
    assertThat(advisoryRows()).isZero();
    assertThat(inbox(userId)).hasSize(1);
  }

  /** 기준 7 — 같은 원천의 알림이 요청 두 개로 나뉘어 저장돼도 한 묶음으로 판정한다. */
  @Test
  void splitRequestsSameRun_groupedTogether() {
    // 카카오는 바인딩이 있어야 라우팅을 통과한다.
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            userId,
            ChannelType.KAKAO,
            null,
            "kakao-" + userId,
            null,
            "enc",
            "enc",
            null,
            "ACTIVE",
            null,
            Instant.now(),
            Instant.now()));
    // 메일 권한이 달라 EMAIL 만 떼어 낸 실제 모양(WD-1459) — 뒤 요청은 CHAT 폴백을 막는다.
    UUID kakaoCorr = enqueue(new Recipient(userId, null, EnumSet.of(ChannelType.KAKAO)));
    UUID emailCorr = enqueue(new Recipient(userId, null, EnumSet.of(ChannelType.EMAIL), true));
    // 라우팅이 CHAT 으로 폴백했다면 아래 판정이 엉뚱한 이유로 통과한다.
    assertThat(repo.findByCorrelation(kakaoCorr))
        .extracting(NotificationOutboxRow::channelType)
        .containsExactly(ChannelType.KAKAO);
    assertThat(repo.findByCorrelation(emailCorr))
        .extracting(NotificationOutboxRow::channelType)
        .containsExactly(ChannelType.EMAIL);
    assertFallbackCounts(0);

    NotificationOutboxRow k = repo.findByCorrelation(kakaoCorr).get(0);
    NotificationOutboxRow e = repo.findByCorrelation(emailCorr).get(0);
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);
    email.result = permanent(PermanentFailureReason.UNRECOVERABLE);

    hold(e);
    runDue(k);
    assertFallbackCounts(0);
    runDue(e);
    assertFallbackCounts(1);
  }

  /** 기준 8 — 두 채널이 동시에 최종 실패해도 앱 알림은 정확히 1건. */
  @Test
  void concurrentFailures_exactlyOne() throws Exception {
    UUID corr = UUID.randomUUID();
    NotificationOutboxRow k = insert(ChannelType.KAKAO, corr, payload("제목", "요약"));
    NotificationOutboxRow e = insert(ChannelType.EMAIL, corr, payload("제목", "요약"));
    claim(k);
    claim(e);

    var pool = Executors.newSingleThreadExecutor();
    var started = new CountDownLatch(1);
    var second = new AtomicReference<Future<Boolean>>();
    try {
      // 잠금을 쥔 채 커밋을 늦추려고 여기서만 서비스 호출을 바깥 트랜잭션에 넣는다.
      inTenantFixture(
          tenantId,
          () -> {
            assertThat(failureService.recordPermanentFailure(k, CLAIM, "TOKEN_EXPIRED", "boom"))
                .isFalse();
            second.set(
                pool.submit(
                    () ->
                        TenantContext.runScopedGet(
                            tenantId,
                            () -> {
                              started.countDown();
                              return failureService.recordPermanentFailure(
                                  e, CLAIM, "UNRECOVERABLE", "boom");
                            })));
            awaitLatch(started);
            assertThatThrownBy(() -> second.get().get(700, TimeUnit.MILLISECONDS))
                .as("앞 트랜잭션이 끝나기 전에는 두 번째 판정이 진행되면 안 된다")
                .isInstanceOf(TimeoutException.class);
          });

      assertThat(second.get().get(10, TimeUnit.SECONDS)).isTrue();
    } finally {
      pool.shutdownNow();
    }
    assertFallbackCounts(1);
  }

  /** 안내 행 추가가 실패하면 실패 표시와 앞서 넣은 앱 알림 행도 함께 되돌려진다 — 서비스 트랜잭션이 셋을 묶는다. */
  @Test
  void advisoryInsertFails_nothingRecorded() throws SQLException {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    // 공유 DB 라서 이름과 조건을 이 테넌트로 좁힌다.
    String name = "test_fail_advisory_" + tenantId;
    try {
      ownerSql(
          "create function "
              + name
              + "() returns trigger language plpgsql as $$ begin raise exception '"
              + name
              + "'; end $$");
      ownerSql(
          "create trigger "
              + name
              + " before insert on notification_outbox for each row when (new.tenant_id = "
              + tenantId
              + " and new.event_type = 'CHANNEL_ADVISORY') execute function "
              + name
              + "()");

      claim(row);
      // 바깥 트랜잭션 없이 부른다 — 감싸면 서비스에 트랜잭션이 없어도 통과한다.
      assertThatThrownBy(
              () -> failureService.recordPermanentFailure(row, CLAIM, "TOKEN_EXPIRED", "boom"))
          .hasStackTraceContaining(name);

      assertThat(statusOf(row)).isEqualTo("SENDING");
      assertFallbackCounts(0);
    } finally {
      ownerSql("drop trigger if exists " + name + " on notification_outbox");
      ownerSql("drop function if exists " + name + "()");
    }
  }

  /** 기준 9 — 외부 주소 수신자, 앱 알림 자체의 실패, 읽을 수 없는 본문은 기록만 한다. */
  @Test
  void externalAddress_chatItself_unreadablePayload_recordOnly() {
    NotificationOutboxRow external =
        insert(
            "EXT", null, "someone@example.com", ChannelType.EMAIL, UUID.randomUUID(), "{\"a\":1}");
    NotificationOutboxRow chat =
        insert("CHAT_ONLY", userId, null, ChannelType.CHAT, UUID.randomUUID(), payload("제목", "요약"));
    NotificationOutboxRow unreadable =
        insert(ChannelType.KAKAO, UUID.randomUUID(), "{\"type\":\"BOGUS\"}");

    claim(external);
    claim(chat);
    assertThat(failureService.recordPermanentFailure(external, CLAIM, "UNRECOVERABLE", "x"))
        .isFalse();
    assertThat(failureService.recordPermanentFailure(chat, CLAIM, "UNRECOVERABLE", "x")).isFalse();
    runDue(unreadable);

    for (NotificationOutboxRow row : List.of(external, chat, unreadable)) {
      assertThat(statusOf(row)).isEqualTo("PERMANENT_FAILURE");
    }
    assertThat(count("select count(*) from notification_outbox where tenant_id = ?", tenantId))
        .isEqualTo(3);
    // 본문 문제를 받는 주소 문제로 기록하지 않는다.
    assertThat(
            count(
                "select count(*) from notification_outbox where id = ?"
                    + " and permanent_failure_reason = 'UNRECOVERABLE'",
                unreadable.id()))
        .isEqualTo(1);
  }

  /** 마지막으로 실패한 행의 본문이 깨졌어도 먼저 실패한 형제의 본문으로 대신 보낸다. */
  @Test
  void unreadableLastRow_usesSiblingPayload() {
    UUID corr = UUID.randomUUID();
    NotificationOutboxRow k = insert(ChannelType.KAKAO, corr, payload("형제 제목", "형제 요약"));
    NotificationOutboxRow e = insert(ChannelType.EMAIL, corr, "{\"type\":\"BOGUS\"}");
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);

    hold(e);
    runDue(k);
    runDue(e);
    assertFallbackCounts(1);
    runDue();

    assertThat(inbox(userId))
        .hasSize(2)
        .anySatisfy(m -> assertThat(m).contains("형제 제목"))
        .anySatisfy(m -> assertThat(m).contains("이메일: 발송 실패"));
  }

  /** 기준 10 — 관리자가 실패 행을 되돌려 또 실패해도 앱 알림은 늘지 않는다. */
  @Test
  void requeuedRowFailsAgain_noExtra() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);
    runDue();
    runDue();

    assertThat(repo.requeueForRetry(row.id())).isEqualTo(1);
    runDue();

    assertThat(statusOf(row)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(1);
    assertThat(inbox(userId)).hasSize(2);
  }

  /** 늦게 끝난 워커의 실패 보고는 이미 보낸 행을 덮지 않고 앱 알림도 만들지 않는다. */
  @Test
  void alreadySentRow_notOverwritten() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    claim(row);
    repo.markSent(row.id(), "ext-1");

    assertThat(failureService.recordPermanentFailure(row, CLAIM, "TOKEN_EXPIRED", "늦은 실패"))
        .isFalse();

    assertThat(statusOf(row)).isEqualTo("SENT");
    assertFallbackCounts(0);
  }

  /** 보내는 동안 회수돼 다른 클레임이 잡은 행은, 늦게 실패해도 덮지 않고 앱 알림도 만들지 않는다. */
  @Test
  void reclaimedWhileSending_lateFailureIgnored() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    kakao.onDeliver = () -> claim(row);
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);

    runDue();

    assertThat(statusOf(row)).isEqualTo("SENDING");
    assertFallbackCounts(0);
    verify(notifier, never()).notifyOutboxNew();
  }

  /** 늘 lease 를 넘겨 결과를 기록하지 못하는 발송도, 회수 횟수가 차면 더 보내지 않고 앱 알림으로 대신한다. */
  @Test
  void repeatedReclaim_exhaustsAndFallsBack() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    List<Integer> sends = new ArrayList<>();
    kakao.onDeliver =
        () -> {
          sends.add(1);
          inTenantFixture(tenantId, () -> repo.reclaimZombies(Instant.now().plusSeconds(60)));
        };
    kakao.result = new DeliveryResult.TransientFailure("timeout", null);

    for (int i = 0; i < 7; i++) {
      runDue(row);
    }

    assertThat(sends).hasSize(6);
    assertThat(statusOf(row)).isEqualTo("PERMANENT_FAILURE");
    assertFallbackCounts(1);
  }

  /** 앞 행에 밀려 회수 횟수만 쌓인 앱 알림은 실패로 마감하지 않고 보낸다. */
  @Test
  void chatRowWithExhaustedCount_stillSent() {
    NotificationOutboxRow row = insert(ChannelType.CHAT, UUID.randomUUID(), payload("제목", "요약"));
    sql("update notification_outbox set attempt_count = 6 where id = ?", row.id());

    runDue();

    assertThat(statusOf(row)).isEqualTo("SENT");
    assertThat(inbox(userId)).hasSize(1);
  }

  /** 같은 워커라도 배치마다 클레임 값이 달라야, 회수 뒤 다시 잡은 배치와 늦은 배치가 구별된다. */
  @Test
  void claimValueDiffersPerBatch() {
    NotificationOutboxRow row = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    List<String> claims = new ArrayList<>();
    kakao.onDeliver = () -> claims.add(claimedByOf(row));
    kakao.result = new DeliveryResult.TransientFailure("timeout", null);

    runDue();
    runDue();

    assertThat(claims).hasSize(2).doesNotHaveDuplicates().doesNotContainNull();
  }

  /** 같은 원천이라도 수신자가 다르면 따로 판정한다. */
  @Test
  void otherRecipientSameRun_independent() {
    long otherUserId = createUser();
    NotificationOutboxRow mine = insert(ChannelType.KAKAO, UUID.randomUUID(), payload("제목", "요약"));
    NotificationOutboxRow theirs =
        insert(EVENT, otherUserId, null, ChannelType.EMAIL, UUID.randomUUID(), payload("제목", "요약"));
    kakao.result = permanent(PermanentFailureReason.TOKEN_EXPIRED);

    hold(theirs);
    runDue(mine);
    assertFallbackCounts(1);
    runDue();

    assertThat(inbox(userId)).hasSize(2);
    assertThat(inbox(otherUserId)).isEmpty();
  }

  // ── 픽스처 ─────────────────────────────────────────────────────────────

  /** 진짜 리포지토리·서비스를 쓰고 외부 채널만 가짜인 워커. */
  private NotificationDispatchWorker workerWith(UserChannelBindingRepository bindings) {
    return new NotificationDispatchWorker(
        repo,
        tenantRunner,
        bindings,
        new ChannelRegistry(List.of(kakao, email, chatChannel)),
        backoff,
        objectMapper,
        failureService,
        notifier,
        20,
        true);
  }

  private long createUser() {
    long id = TenantRlsTestSupport.insertUser(dsl, "outbox-fallback");
    userIds.add(id);
    return id;
  }

  private static DeliveryResult permanent(PermanentFailureReason reason) {
    return new DeliveryResult.PermanentFailure(reason, "test");
  }

  private String payload(String title, String summary) {
    return objectMapper.writeValueAsString(
        new Payload(
            Payload.PayloadType.STANDARD,
            title,
            summary,
            List.of(),
            List.of(),
            List.of(),
            Map.of(),
            Map.of()));
  }

  /** 운영과 같은 경로(라우팅 포함)로 요청 하나를 쌓고 상관 id 를 돌려준다. */
  private UUID enqueue(Recipient recipient) {
    UUID corr = UUID.randomUUID();
    dispatcher.enqueue(
        new NotificationRequest(
            EVENT,
            sourceId,
            userId,
            corr,
            objectMapper.readValue(payload("제목", "요약"), Payload.class),
            null,
            List.of(recipient)));
    return corr;
  }

  private NotificationOutboxRow insert(ChannelType channel, UUID corr, String payloadJson) {
    return insert(EVENT, userId, null, channel, corr, payloadJson);
  }

  /** PENDING 행 하나를 넣고 id 가 채워진 저장 행을 돌려준다. */
  private NotificationOutboxRow insert(
      String eventType,
      Long recipient,
      String address,
      ChannelType channel,
      UUID corr,
      String payloadJson) {
    String key = keyGen.generate(corr, channel, recipient, address);
    repo.insertIfAbsent(
        new NotificationOutboxRow(
            null,
            key,
            corr,
            eventType,
            sourceId,
            channel,
            recipient,
            address,
            null,
            null,
            payloadJson,
            "STANDARD",
            "PENDING",
            0,
            Instant.now()));
    return repo.findByCorrelation(corr).stream()
        .filter(r -> key.equals(r.idempotencyKey()))
        .findFirst()
        .orElseThrow();
  }

  /** 행을 {@link #CLAIM} 이 잡아 보내는 중인 상태로 만든다. */
  private void claim(NotificationOutboxRow row) {
    sql(
        "update notification_outbox set status = 'SENDING', claimed_by = ? where id = ?",
        CLAIM,
        row.id());
  }

  /** 워커가 이 행을 잡으며 적은 클레임 값. */
  private String claimedByOf(NotificationOutboxRow row) {
    return columnOf(row, "claimed_by");
  }

  /** 행이 이번 배치에 잡히지 않게 미룬다. */
  private void hold(NotificationOutboxRow row) {
    sql(
        "update notification_outbox set next_attempt_at = now() + interval '1 hour' where id = ?",
        row.id());
  }

  /** 미뤄 둔 행 하나를 당겨 워커를 돌린다. */
  private void runDue(NotificationOutboxRow row) {
    sql(
        "update notification_outbox set next_attempt_at = now() - interval '1 minute' where id = ?",
        row.id());
    runWorker();
  }

  /**
   * 대기 중인 행을 모두 당겨(새로 쌓인 대체 행 포함) 워커를 돌린다. 미뤄 둔 행도 당겨지므로, 한 행씩 순서를 정할 때는 {@link
   * #runDue(NotificationOutboxRow)} 를 쓴다.
   */
  private void runDue() {
    sql(
        "update notification_outbox set next_attempt_at = now() - interval '1 minute'"
            + " where tenant_id = ? and status = 'PENDING'",
        tenantId);
    runWorker();
  }

  /** 운영의 스케줄러 스레드처럼 컨텍스트 없이 부르고, 검증을 위해 되돌린다. */
  private void runWorker() {
    TenantContext.clear();
    worker.runOneBatchForTenant(tenantId);
    TenantContext.set(tenantId);
  }

  /** 앱 롤은 DDL 권한이 없어 스키마 소유자 연결로 실행한다(자동 커밋). */
  private static void ownerSql(String ddl) throws SQLException {
    try (Connection connection = PostgresTestContainer.platformOwnerDataSource().getConnection();
        Statement statement = connection.createStatement()) {
      statement.execute(ddl);
    }
  }

  private void sql(String statement, Object... args) {
    inTenantFixture(tenantId, () -> dsl.execute(statement, args));
  }

  // ── 검증 조회 ──────────────────────────────────────────────────────────

  private String statusOf(NotificationOutboxRow row) {
    return columnOf(row, "status");
  }

  private String columnOf(NotificationOutboxRow row, String column) {
    return inTenantFixture(
        tenantId,
        () ->
            (String)
                dsl.fetchValue(
                    "select " + column + " from notification_outbox where id = ?", row.id()));
  }

  private int count(String query, Object... args) {
    return inTenantFixture(tenantId, () -> ((Number) dsl.fetchValue(query, args)).intValue());
  }

  private int chatRows() {
    return count(
        "select count(*) from notification_outbox where tenant_id = ? and channel_type = 'CHAT'"
            + " and event_type <> 'CHANNEL_ADVISORY'",
        tenantId);
  }

  private int advisoryRows() {
    return count(
        "select count(*) from notification_outbox where tenant_id = ?"
            + " and event_type = 'CHANNEL_ADVISORY'",
        tenantId);
  }

  /** 앱 알림 본문 행과 안내 행은 늘 짝으로 생긴다. */
  private void assertFallbackCounts(int expected) {
    assertThat(chatRows()).as("앱 알림 본문 행").isEqualTo(expected);
    assertThat(advisoryRows()).as("안내 행").isEqualTo(expected);
  }

  /** 이 수신자의 알림함 메시지를 "제목 본문JSON" 문자열로 돌려준다. */
  private List<String> inbox(long recipient) {
    return inTenantFixture(
        tenantId,
        () ->
            dsl.fetch(
                    "select title || ' ' || content::text from proactive_message"
                        + " where user_id = ? order by id",
                    recipient)
                .into(String.class));
  }

  private static void awaitLatch(CountDownLatch latch) {
    try {
      assertThat(latch.await(10, TimeUnit.SECONDS)).isTrue();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  /** 테스트가 정한 결과를 돌려주는 외부 채널. */
  private static final class FakeChannel implements Channel {

    private final ChannelType type;
    private DeliveryResult result = new DeliveryResult.Sent("fake");
    private Runnable onDeliver = () -> {};

    private FakeChannel(ChannelType type) {
      this.type = type;
    }

    @Override
    public ChannelType type() {
      return type;
    }

    @Override
    public AuthStrategy authStrategy() {
      return AuthStrategy.NONE;
    }

    @Override
    public DeliveryResult deliver(DeliveryContext ctx) {
      onDeliver.run();
      return result;
    }
  }
}
