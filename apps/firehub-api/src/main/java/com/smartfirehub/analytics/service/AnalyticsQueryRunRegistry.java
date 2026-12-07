package com.smartfirehub.analytics.service;

import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.postgresql.PGConnection;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * 저장 쿼리 실행 등록부(WD-1245) — 진행 중인 저장 쿼리 실행을 (사용자, 실행 키)로 등록해 두고, 취소 요청이 오면 그 실행이 쥔 PG 커넥션에 {@code
 * cancelQuery()} 를 보낸다.
 *
 * <p><b>왜 필요한가.</b> 차트 빌더가 브라우저에서 실행을 버려도 서버는 SQL 을 최대 30초 계속 돌리며 사용자당 동시 실행 허가({@link
 * AnalyticsQueryConcurrencyGate})를 쥔다. 서버가 실행을 찾아 끊을 수 있어야 허가가 바로 돌아온다. 이 클래스는 JVM 안의 등록부만 맡는다 — 실행
 * 경로 연결과 취소 엔드포인트는 별도.
 *
 * <p><b>사용자 격리.</b> 키에 사용자 id 를 포함해, 다른 사용자가 같은 실행 키로 취소해도 효과가 없다.
 *
 * <p><b>묘비(tombstone).</b> 취소 요청이 실행 시작보다 먼저 도착할 수 있다(요청 순서 역전). 핸들이 없으면 짧은 시간 동안 묘비를 남겨, 뒤늦게 열린
 * 실행이 곧바로 취소 상태가 되게 한다. 묘비는 한 번 쓰이면 지우고 TTL 이 지나면 만료한다.
 */
@Component
public class AnalyticsQueryRunRegistry {

  private static final Logger log = LoggerFactory.getLogger(AnalyticsQueryRunRegistry.class);

  /** 취소로 끝난 실행의 오류 응답 문구 — 57014(쿼리 취소) 오류를 사용자에게 보일 때 시간 초과 안내 대신 쓴다. */
  public static final String CANCELLED_MESSAGE = "실행이 취소되었습니다.";

  /** 취소 요청이 실행 종료를 기다리는 기본 최대 시간. */
  private static final Duration DEFAULT_WAIT_TIMEOUT = Duration.ofSeconds(5);

  /** 실행보다 먼저 온 취소를 기억하는 기본 시간. */
  private static final Duration DEFAULT_TOMBSTONE_TTL = Duration.ofSeconds(60);

  /** 등록부 키 — 사용자와 실행 키의 쌍. */
  private record Key(long userId, UUID runKey) {}

  /** 현재 스레드의 실행 핸들 — 같은 스레드에서 실행 경로 깊은 곳이 취소 여부를 볼 수 있게 한다. */
  private final ThreadLocal<Handle> current = new ThreadLocal<>();

  private final ConcurrentHashMap<Key, Handle> handles = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<Key, Instant> tombstones = new ConcurrentHashMap<>();

  /**
   * 묘비 수 상한 — 없는 키로 취소를 거듭 보내 맵을 키우는 것을 막는다. 넘치면 새 묘비를 남기지 않는다(그 취소는 시작 전 실행에 닿지 않을 뿐 다른 실행에는 영향이
   * 없다). 사용자별 상한을 먼저 둬 한 사용자가 전체 상한을 채워 다른 사용자의 시작 전 취소를 막지 못하게 한다(WD-1245 리뷰 후속).
   */
  private static final int MAX_TOMBSTONES = 10_000;

  /**
   * 사용자 한 명이 남길 수 있는 묘비 수. 이미 끝난 실행의 취소도 묘비를 남기므로(60초) 화면을 빠르게 오가도 닿지 않게 넉넉히 둔다 — 1분에 1000번 실행을 버리는
   * 것은 정상 사용이 아니다.
   */
  private static final int MAX_TOMBSTONES_PER_USER = 1_000;

  /** 직접 경로 cancelQuery 를 다시 쏘는 최대 횟수 — 문장 시작 전 수 ms 창만 메우면 되고, 매번 PG 에 새 연결을 여므로 오래 두드리지 않는다. */
  private static final int LOCAL_FIRE_MAX = 4;

  /** 원격 취소 호출이 잇달아 실패하면 그만두는 횟수 — 실행기 장애 중에 호출을 쌓아 부추기지 않는다. */
  private static final int REMOTE_ERROR_MAX = 3;

  /** 만료 묘비 정리 간격 — 매 호출마다 전체를 훑지 않고 이 간격에 한 번만 정리한다. */
  private static final Duration PURGE_INTERVAL = Duration.ofSeconds(1);

  /** 묘비 맵·사용자별 수·마지막 정리 시각을 함께 바꾸는 잠금 — 수가 맵과 어긋나지 않게 한다. */
  private final Object tombstoneLock = new Object();

  private final Map<Long, Integer> tombstoneCounts = new HashMap<>();
  private Instant lastPurge = Instant.EPOCH;

  private final Duration waitTimeout;
  private final Duration tombstoneTtl;
  private final Clock clock;

  public AnalyticsQueryRunRegistry() {
    this(DEFAULT_WAIT_TIMEOUT, DEFAULT_TOMBSTONE_TTL, Clock.systemUTC());
  }

  /** 테스트용 — 대기 시간·묘비 TTL·시계를 주입한다. */
  AnalyticsQueryRunRegistry(Duration waitTimeout, Duration tombstoneTtl, Clock clock) {
    this.waitTimeout = waitTimeout;
    this.tombstoneTtl = tombstoneTtl;
    this.clock = clock;
  }

  /** 실행 구간. 닫으면 등록 해제·스레드 로컬 비움·종료 신호를 보낸다. 예외를 던지지 않는다. */
  public interface Scope extends AutoCloseable {
    @Override
    void close();
  }

  /**
   * 실행을 끊는 동작 — 직접 경로는 PG 커넥션의 {@code cancelQuery()}, 실행기 경로는 실행기 취소 호출이다. 등록부는 어떤 경로인지 몰라도 되도록 이
   * 함수로 일반화한다.
   *
   * @return 취소 신호가 실제로 실행에 닿았으면 true, 아직 대상을 못 찾았으면 false(실행기가 태그를 세션에 걸기 전의 창 — 등록부가 다시 시도한다)
   */
  @FunctionalInterface
  public interface Canceller {
    boolean cancel() throws Exception;
  }

  /**
   * 취소 신호를 다시 쏘는 최대 시간 — 실행 문장 제한(30초)보다 조금 길게 둔다. 취소 요청의 응답 대기(최대 5초)와 따로, 뒤에서 이 시간까지 다시 쏜다 — 테넌트
   * 슬롯을 기다리다 늦게 시작한 실행기 실행도 시작하자마자 멈추게 하려는 것이다(WD-1245 리뷰 후속).
   */
  private static final Duration FIRE_MAX = Duration.ofSeconds(40);

  /** 취소를 못 맞췄을 때 다시 시도하는 간격 — 실행기가 태그를 걸기 전 창을 메우되 실행기를 두드리는 빈도를 낮게 유지한다. */
  private static final Duration RETRY_INTERVAL = Duration.ofMillis(250);

  /** 다시 쏘는 간격의 상한 — 간격을 두 배씩 늘리다 여기서 멈춘다. */
  private static final Duration RETRY_INTERVAL_MAX = Duration.ofSeconds(1);

  /** 취소 신호를 한 번 쏜 결과 — 뒤에서 다시 쏠지 정하는 데 쓴다. */
  private enum Fired {
    /** 묶인 것이 없다(풀림) — 그만 쏜다. */
    UNBOUND,
    /** 원격 취소가 실행을 맞췄다 — 그만 쏜다. */
    HIT,
    /** 원격 취소가 아직 대상을 못 찾았다(태그를 걸기 전·문장 시작 전) — 다시 쏜다. */
    MISS,
    /** 원격 취소 호출이 실패했다(시간 초과·일시 I/O) — 몇 번까지만 다시 쏜다. */
    ERROR,
    /** 로컬 cancelQuery 를 보냈다(맞았는지 모름) — 몇 번까지만 다시 쏜다. */
    LOCAL_SENT
  }

  /** 한 실행의 상태 — 취소 함수·취소 표시는 {@code synchronized} 로 보호하고, 종료는 래치로 알린다. */
  private static final class Handle {
    private Canceller canceller;

    /**
     * 묶인 취소 함수가 로컬(같은 JVM 의 커넥션 {@code cancelQuery}, 빠름)이면 true. 로컬은 핸들 잠금 안에서 부르고(그래야 {@code
     * unbind} 뒤에는 절대 안 불린다 — 풀로 반납된 커넥션을 취소할 수 없다), 원격(실행기 HTTP, 호출마다 최대 2초)은 잠금 밖에서 부른다(그러지 않으면
     * {@code unbindCurrent} 가 그 시간만큼 막힌다). 원격이 풀린 뒤 한 번 늦게 불려도 안전하다 — 실행기 쪽 태그는 트랜잭션이 끝나면 사라져 아무것도
     * 맞추지 않는다.
     */
    private boolean local;

    private boolean cancelled;
    private final CountDownLatch done = new CountDownLatch(1);

    /** 취소 표시를 한다. 이번 호출이 처음 표시한 것이면 true — 이미 취소된 핸들에는 취소 함수를 또 부르지 않기 위해 호출자가 이 값을 본다. */
    synchronized boolean markCancelled() {
      if (cancelled) {
        return false;
      }
      cancelled = true;
      return true;
    }

    synchronized boolean isCancelled() {
      return cancelled;
    }

    /**
     * 묶인 취소 함수를 한 번 부른다. 로컬은 잠금 안에서(풀린 뒤에는 절대 안 불리게), 원격은 잠금 밖에서 부른다. 로컬 {@code cancelQuery} 는 문장이
     * 시작되기 전(유휴 세션)에 닿으면 버려지는데 그걸 알 수 없으므로 맞췄는지 모름({@link Fired#LOCAL_SENT})으로 돌려준다.
     *
     * @param logErrorTrace 원격 호출 예외의 스택을 남길지 — 잇단 실패마다 같은 스택을 쌓지 않으려고 첫 실패에만 남긴다
     */
    Fired fireOnce(boolean logErrorTrace) {
      Canceller remote;
      synchronized (this) {
        if (canceller == null) {
          return Fired.UNBOUND;
        }
        if (local) {
          runLocked(canceller);
          return Fired.LOCAL_SENT;
        }
        remote = canceller;
      }
      try {
        return remote.cancel() ? Fired.HIT : Fired.MISS;
      } catch (Exception e) {
        if (logErrorTrace) {
          log.warn("저장 쿼리 실행 취소 호출 실패 — 다시 시도한다", e);
        } else {
          log.warn("저장 쿼리 실행 취소 호출 다시 실패: {}", e.toString());
        }
        return Fired.ERROR;
      }
    }

    /**
     * 취소 함수를 묶기만 한다. 이미 취소된 실행이어도 여기서 부르지 않는다 — 묶는 시점의 연결은 아직 사용자 SQL 을 돌리지 않는 유휴 상태라 취소 신호가 의미가
     * 없고(ROLLBACK TO SAVEPOINT 에 맞을 위험만 있다), 호출자가 묶은 직후 {@code isCurrentCancelled()} 로 확인해 SQL 을
     * 돌리지 않고 끝낸다.
     */
    synchronized void bind(Canceller c, boolean isLocal) {
      canceller = c;
      local = isLocal;
    }

    synchronized void unbind() {
      canceller = null;
    }

    /** 호출자는 이 객체의 모니터를 쥐고 있어야 한다. 취소 실패는 실행을 막지 않고 경고만 남긴다. */
    private void runLocked(Canceller c) {
      try {
        c.cancel();
      } catch (Exception e) {
        log.warn("저장 쿼리 실행 취소 실패", e);
      }
    }
  }

  /**
   * 실행을 등록하고 현재 스레드에 핸들을 둔다. 같은 키의 묘비가 살아 있으면 열자마자 취소된 핸들이 된다.
   *
   * @return 닫으면 등록 해제하는 구간 — try-with-resources 로 쓴다
   */
  public Scope open(long userId, UUID runKey) {
    Key key = new Key(userId, runKey);
    purgeExpiredTombstones();
    Handle handle = new Handle();
    handles.put(key, handle);
    current.set(handle);
    // 묘비는 한 번만 쓴다 — remove 가 원자적이라 만료 전 것만 취소로 반영한다.
    Instant expiry = removeTombstone(key);
    if (expiry != null && expiry.isAfter(clock.instant())) {
      // 묻어 둔 취소 — 표시만 한다. 묶을 때도 쏘지 않으며, 호출자가 묶은 직후 isCurrentCancelled 로 확인해 SQL 을 돌리지 않는다.
      handle.markCancelled();
    }
    return () -> {
      handles.remove(key, handle);
      current.remove();
      handle.done.countDown();
    };
  }

  /** 현재 스레드 실행이 취소됐으면 true. 핸들이 없으면 false. */
  public boolean isCurrentCancelled() {
    Handle h = current.get();
    return h != null && h.isCancelled();
  }

  /** 현재 스레드에 실행 핸들이 있으면 true — 실행 범위 안인지(취소 가능한 실행인지) 판단하는 데 쓴다. */
  public boolean hasCurrent() {
    return current.get() != null;
  }

  /**
   * 현재 실행에 취소 함수(원격 — 실행기 호출 등 느릴 수 있는 동작)를 묶는다. 핸들이 없으면 아무것도 안 한다. 이미 취소된 실행이어도 부르지 않는다 — 호출자가 묶은
   * 직후 {@link #isCurrentCancelled()} 를 확인해 실행을 중단해야 한다. 이 함수가 {@code false}(대상 못 찾음)를 돌려주는 동안 취소
   * 요청이 띄운 뒤쪽 반복({@link #startFiring})이 다시 부른다.
   */
  public void bindCurrent(Canceller c) {
    Handle h = current.get();
    if (h != null) {
      h.bind(c, false);
    }
  }

  /**
   * 현재 실행에 PG 커넥션을 묶는다 — 취소 함수는 그 커넥션의 {@code cancelQuery()} 다. 이미 취소됐으면 쏘지 않고 기록만 한다(호출자가 묶은 직후
   * isCurrentCancelled 로 멈춘다). 핸들이 없으면 아무것도 안 한다.
   */
  public void bindCurrent(Connection c) {
    Handle h = current.get();
    if (h == null) {
      return;
    }
    // 트랜잭션 인지 프록시 핸들은 호출 범위(dsl.connection 콜백)를 벗어나면 닫히므로, 바인딩 시점에 진짜 PG 커넥션으로 풀어 둔다.
    // 풀로 반납되기 전에 unbind 되므로 이 참조가 다른 요청의 커넥션을 가리키는 일은 없다.
    PGConnection pg;
    try {
      pg = c.unwrap(PGConnection.class);
    } catch (SQLException | RuntimeException e) {
      log.warn("저장 쿼리 실행 커넥션 바인딩 실패 — 취소가 닿지 않을 수 있다", e);
      h.unbind();
      return;
    }
    // 로컬 취소 — 핸들 잠금 안에서 부른다. 반환값은 쓰지 않는다 — 맞았는지 알 수 없어 등록부가 몇 번 더 쏜다(Handle.fireOnce).
    h.bind(
        () -> {
          pg.cancelQuery();
          return true;
        },
        true);
  }

  /** 현재 실행에서 취소 함수를 푼다 — 풀로 끝난 실행을 뒤늦게 취소하지 않게 한다. */
  public void unbindCurrent() {
    Handle h = current.get();
    if (h != null) {
      h.unbind();
    }
  }

  /**
   * 실행을 취소한다. 핸들이 있으면 취소 표시 + 취소 함수 호출 후 종료 신호를 최대 대기 시간만큼 기다린다(허가가 돌아온 뒤 응답하도록). 없으면 아직 시작 전일 수 있어
   * 묘비를 남긴다.
   *
   * <p>취소 함수는 이 스레드에서 한 번 부르고, 못 맞추면 뒤에서 {@link #RETRY_INTERVAL} 부터 두 배씩(최대 {@link
   * #RETRY_INTERVAL_MAX}) 간격을 늘려 다시 부른다({@link #startFiring}) — 실행기가 세션에 태그를 걸기 전·문장이 시작되기 전에 온 취소를
   * 잃지 않으려는 것이다. 맞추거나, 풀리거나, 실행이 끝나거나, {@link #FIRE_MAX} 가 지나면 멈춘다. 이 메서드는 그와 따로 종료를 최대 대기 시간만큼만
   * 기다린다. 이미 취소된 핸들에 취소가 또 오면 다시 쏘지 않고 종료만 기다린다.
   */
  public void cancel(long userId, UUID runKey) {
    Key key = new Key(userId, runKey);
    purgeExpiredTombstones();
    Handle handle = handles.get(key);
    if (handle == null) {
      addTombstone(key);
      // 핸들 조회와 묘비 쓰기 사이에 open 이 끼면(핸들 등록 → 묘비 확인이 묘비 쓰기보다 먼저) 묘비를 못 보고 실행이 그대로 돈다 — 묘비를 쓴
      // 뒤 핸들을 다시 본다. open 은 핸들 등록 뒤 묘비를 보므로, 둘 중 하나는 반드시 상대를 본다.
      handle = handles.get(key);
      if (handle == null) {
        return;
      }
      removeTombstone(key);
    }
    if (handle.markCancelled()) {
      startFiring(handle);
    }
    try {
      handle.done.await(waitTimeout.toNanos(), TimeUnit.NANOSECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  /**
   * 취소 신호를 뒤에서 쏜다 — 맞추거나, 풀리거나, 실행이 끝나거나, {@link #FIRE_MAX} 가 지나면 멈춘다. 로컬은 {@link #LOCAL_FIRE_MAX}
   * 번, 원격 호출 실패는 잇달아 {@link #REMOTE_ERROR_MAX} 번까지만 쏜다. 취소 요청 스레드는 응답 대기(최대 {@link #waitTimeout})만
   * 하고 돌아가도, 늦게 시작한 실행은 이 반복이 멈춘다(WD-1245 리뷰 후속).
   *
   * <p>가상 스레드가 아니라 데몬 플랫폼 스레드다 — 로컬 cancelQuery 는 핸들 잠금({@code synchronized}) 안에서 소켓을 써, 가상 스레드면
   * 캐리어를 붙잡는다.
   */
  private void startFiring(Handle handle) {
    FirePolicy policy = new FirePolicy();
    // 첫 번째는 취소 요청 스레드에서 바로 쏜다 — 대부분 한 번에 맞으므로 그때는 스레드를 띄우지 않는다.
    if (!policy.shouldRetry(handle.fireOnce(true))) {
      return;
    }
    Thread.ofPlatform()
        .daemon()
        .name("saved-query-cancel")
        .start(
            () -> {
              long deadline = System.nanoTime() + FIRE_MAX.toNanos();
              long interval = RETRY_INTERVAL.toNanos();
              try {
                while (true) {
                  long remaining = deadline - System.nanoTime();
                  if (remaining <= 0
                      || handle.done.await(Math.min(interval, remaining), TimeUnit.NANOSECONDS)) {
                    return;
                  }
                  // 간격을 두 배씩 늘린다(최대 RETRY_INTERVAL_MAX) — 늦게 시작하는 실행은 드물어, 실행기를 고르게 두드리지 않는다.
                  interval = Math.min(interval * 2, RETRY_INTERVAL_MAX.toNanos());
                  if (!policy.shouldRetry(handle.fireOnce(policy.errors == 0))) {
                    return;
                  }
                }
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
            });
  }

  /**
   * 다시 쏠지 정하는 규칙 — 맞췄거나 풀렸으면 그만, 로컬은 {@link #LOCAL_FIRE_MAX} 번, 원격 실패는 잇달아 {@link
   * #REMOTE_ERROR_MAX} 번까지.
   */
  private static final class FirePolicy {
    private int localSent;
    private int errors;

    boolean shouldRetry(Fired fired) {
      return switch (fired) {
        case UNBOUND, HIT -> false;
        case LOCAL_SENT -> ++localSent < LOCAL_FIRE_MAX;
        case ERROR -> ++errors < REMOTE_ERROR_MAX;
        case MISS -> {
          errors = 0;
          yield true;
        }
      };
    }
  }

  /** 묘비를 남긴다 — 전체·사용자별 상한을 넘으면 남기지 않는다. */
  private void addTombstone(Key key) {
    synchronized (tombstoneLock) {
      boolean isNew = !tombstones.containsKey(key);
      int userCount = tombstoneCounts.getOrDefault(key.userId(), 0);
      if (isNew && (tombstones.size() >= MAX_TOMBSTONES || userCount >= MAX_TOMBSTONES_PER_USER)) {
        log.warn("저장 쿼리 실행 취소 묘비 상한에 닿아 남기지 않는다 — 사용자 {}", key.userId());
        return;
      }
      tombstones.put(key, clock.instant().plus(tombstoneTtl));
      if (isNew) {
        tombstoneCounts.put(key.userId(), userCount + 1);
      }
    }
  }

  /** 묘비를 꺼내 지운다(없으면 null) — 사용자별 수도 함께 줄인다. */
  private Instant removeTombstone(Key key) {
    // 묘비가 없으면(대부분의 open) 잠그지 않고 끝낸다 — 맵은 동시 읽기에 안전하다.
    if (!tombstones.containsKey(key)) {
      return null;
    }
    synchronized (tombstoneLock) {
      Instant expiry = tombstones.remove(key);
      if (expiry != null) {
        decrementCount(key.userId());
      }
      return expiry;
    }
  }

  /** 사용자별 묘비 수를 하나 줄이고, 0 이 되면 항목을 지운다 — 수 맵이 사용자마다 남아 자라지 않게. 호출자는 tombstoneLock 을 쥐고 있어야 한다. */
  private void decrementCount(long userId) {
    tombstoneCounts.computeIfPresent(userId, (u, n) -> n <= 1 ? null : n - 1);
  }

  /** 만료된 묘비를 지운다 — 맵이 무한히 자라지 않게 하되, 전체 순회는 {@link #PURGE_INTERVAL} 에 한 번만 한다. */
  private void purgeExpiredTombstones() {
    Instant now = clock.instant();
    synchronized (tombstoneLock) {
      if (tombstones.isEmpty() || now.isBefore(lastPurge.plus(PURGE_INTERVAL))) {
        return;
      }
      lastPurge = now;
      tombstones
          .entrySet()
          .removeIf(
              e -> {
                if (e.getValue().isAfter(now)) {
                  return false;
                }
                decrementCount(e.getKey().userId());
                return true;
              });
    }
  }
}
