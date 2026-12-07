package com.smartfirehub.analytics.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.sql.Connection;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.postgresql.core.BaseConnection;

/** 저장 쿼리 실행 등록부(WD-1245) 단위 테스트 — 스프링 없이 순수 JVM 동작만 검증한다. */
class AnalyticsQueryRunRegistryTest {

  /** 시계를 테스트가 움직일 수 있게 하는 가변 Clock. */
  static class MutableClock extends Clock {
    volatile Instant now = Instant.parse("2026-01-01T00:00:00Z");

    @Override
    public java.time.ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(java.time.ZoneId zone) {
      return this;
    }

    @Override
    public Instant instant() {
      return now;
    }
  }

  private static Connection mockConn(BaseConnection pg) throws Exception {
    Connection c = mock(Connection.class);
    when(c.unwrap(any())).thenReturn(pg);
    return c;
  }

  @Test
  void cancel_cancelsBoundConnectionAndWaitsForClose() throws Exception {
    var registry = new AnalyticsQueryRunRegistry();
    BaseConnection pg = mock(BaseConnection.class);
    Connection c = mockConn(pg);
    UUID key = UUID.randomUUID();
    CountDownLatch bound = new CountDownLatch(1);
    CountDownLatch allowClose = new CountDownLatch(1);
    Thread runner =
        new Thread(
            () -> {
              try (var scope = registry.open(1L, key)) {
                registry.bindCurrent(c);
                bound.countDown();
                allowClose.await();
                registry.unbindCurrent();
              } catch (InterruptedException ignored) {
              }
            });
    runner.start();
    assertThat(bound.await(5, TimeUnit.SECONDS)).isTrue();

    AtomicBoolean cancelReturned = new AtomicBoolean();
    Thread canceller =
        new Thread(
            () -> {
              registry.cancel(1L, key);
              cancelReturned.set(true);
            });
    canceller.start();
    Thread.sleep(300);
    verify(pg, times(1)).cancelQuery();
    assertThat(cancelReturned.get()).as("close 전에는 반환하지 않는다").isFalse();

    allowClose.countDown();
    canceller.join(5000);
    assertThat(cancelReturned.get()).isTrue();
    runner.join(5000);
  }

  @Test
  void cancel_returnsAfterTimeoutWhenRunNeverCloses() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(100), Duration.ofSeconds(60), Clock.systemUTC());
    UUID key = UUID.randomUUID();
    CountDownLatch opened = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    Thread runner =
        new Thread(
            () -> {
              try (var scope = registry.open(1L, key)) {
                opened.countDown();
                release.await();
              } catch (InterruptedException ignored) {
              }
            });
    runner.start();
    assertThat(opened.await(5, TimeUnit.SECONDS)).isTrue();

    long start = System.nanoTime();
    registry.cancel(1L, key);
    long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    assertThat(elapsedMs).isBetween(80L, 2000L);

    release.countDown();
    runner.join(5000);
  }

  @Test
  void cancelBeforeOpen_leavesTombstone_openIsCancelled() {
    MutableClock clock = new MutableClock();
    var registry =
        new AnalyticsQueryRunRegistry(Duration.ofMillis(100), Duration.ofSeconds(60), clock);
    UUID key = UUID.randomUUID();
    registry.cancel(1L, key);
    try (var scope = registry.open(1L, key)) {
      assertThat(registry.isCurrentCancelled()).isTrue();
    }

    // 묘비는 한 번 쓰이면 사라지거나 TTL 이 지나면 만료 — TTL 뒤에는 취소되지 않는다.
    registry.cancel(1L, key);
    clock.now = clock.now.plusSeconds(61);
    try (var scope = registry.open(1L, key)) {
      assertThat(registry.isCurrentCancelled()).isFalse();
    }
  }

  /** 없는 키 취소를 거듭해도 묘비는 상한(1만)까지만 쌓인다 — 넘친 뒤의 묘비는 남지 않아 그 키의 실행은 취소되지 않는다. */
  @Test
  void tombstones_areCappedAgainstUnknownKeyFlood() {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(100), Duration.ofSeconds(60), new MutableClock());
    for (int i = 0; i < 10_000; i++) {
      registry.cancel(1L, UUID.randomUUID());
    }
    UUID overflow = UUID.randomUUID();
    registry.cancel(1L, overflow);
    try (var scope = registry.open(1L, overflow)) {
      assertThat(registry.isCurrentCancelled()).isFalse();
    }
  }

  @Test
  void cancelAfterClose_doesNotTouchConnection() throws Exception {
    var registry = new AnalyticsQueryRunRegistry();
    BaseConnection pg = mock(BaseConnection.class);
    Connection c = mockConn(pg);
    UUID key = UUID.randomUUID();
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(c);
      registry.unbindCurrent();
    }
    registry.cancel(1L, key);
    verify(pg, never()).cancelQuery();
  }

  @Test
  void cancel_otherUser_noEffect() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(50), Duration.ofSeconds(60), Clock.systemUTC());
    BaseConnection pg = mock(BaseConnection.class);
    Connection c = mockConn(pg);
    UUID key = UUID.randomUUID();
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(c);
      registry.cancel(2L, key);
      assertThat(registry.isCurrentCancelled()).isFalse();
    }
    verify(pg, never()).cancelQuery();
  }

  @Test
  void bindAfterCancel_doesNotInvokeCanceller_butRunIsCancelled() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(50), Duration.ofSeconds(60), Clock.systemUTC());
    BaseConnection pg = mock(BaseConnection.class);
    Connection c = mockConn(pg);
    UUID key = UUID.randomUUID();
    try (var scope = registry.open(1L, key)) {
      Thread t = new Thread(() -> registry.cancel(1L, key));
      t.start();
      t.join(5000);
      assertThat(registry.isCurrentCancelled()).isTrue();
      registry.bindCurrent(c);
      // 묶는 시점의 연결은 유휴 상태라 취소 신호를 보내지 않는다 — 호출자가 isCurrentCancelled() 로 실행을 막는다.
      verify(pg, never()).cancelQuery();
      assertThat(registry.isCurrentCancelled()).isTrue();
    }
  }

  @Test
  void noScope_methodsAreNoOps() throws Exception {
    var registry = new AnalyticsQueryRunRegistry();
    Connection c = mock(Connection.class);
    registry.bindCurrent(c);
    registry.unbindCurrent();
    assertThat(registry.isCurrentCancelled()).isFalse();
  }

  /** 취소 함수를 묶으면 취소 요청이 그 함수를 부른다 — 직접 경로(커넥션)·실행기 경로(HTTP)를 같은 방식으로 다루기 위한 일반화(WD-1245). */
  @Test
  void bindCanceller_cancelInvokesIt() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(50), Duration.ofSeconds(60), Clock.systemUTC());
    UUID key = UUID.randomUUID();
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    when(canceller.cancel()).thenReturn(true);
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(canceller);
      registry.cancel(1L, key);
      verify(canceller, times(1)).cancel();
      assertThat(registry.isCurrentCancelled()).isTrue();
    }
  }

  /** 이미 취소된 핸들에 취소가 다시 와도 취소 함수를 또 부르지 않는다. */
  @Test
  void cancelTwice_invokesCancellerOnce() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(50), Duration.ofSeconds(60), Clock.systemUTC());
    UUID key = UUID.randomUUID();
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    when(canceller.cancel()).thenReturn(true);
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(canceller);
      registry.cancel(1L, key);
      registry.cancel(1L, key);
      verify(canceller, times(1)).cancel();
    }
  }

  /** 이미 취소된 실행에 원격 취소 함수를 묶어도 부르지 않는다(묶은 직후 호출자가 취소 여부를 확인한다). */
  @Test
  void bindCanceller_afterCancel_doesNotInvoke() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(50), Duration.ofSeconds(60), Clock.systemUTC());
    UUID key = UUID.randomUUID();
    registry.cancel(1L, key); // 묘비
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(canceller);
      verify(canceller, never()).cancel();
      assertThat(registry.isCurrentCancelled()).isTrue();
    }
  }

  /** 취소 함수가 던져도 등록부의 cancel 은 예외를 내지 않고 재시도하지 않는다. */
  @Test
  void cancel_swallowsCancellerFailure() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofMillis(50), Duration.ofSeconds(60), Clock.systemUTC());
    UUID key = UUID.randomUUID();
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    org.mockito.Mockito.doThrow(new RuntimeException("실행기 연결 실패")).when(canceller).cancel();
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(canceller);
      registry.cancel(1L, key);
      verify(canceller, times(1)).cancel();
    }
  }

  /** 남은 대기 예산이 원격 호출 최대 시간(2초)보다 작으면 새 호출을 시작하지 않아, 취소가 대기 한도(여기서는 3초)를 크게 넘기지 않고 돌아온다. */
  @Test
  void cancel_doesNotStartRemoteCallWhenBudgetBelowRemoteTimeout() throws Exception {
    var registry =
        new AnalyticsQueryRunRegistry(
            Duration.ofSeconds(3), Duration.ofSeconds(60), Clock.systemUTC());
    UUID key = UUID.randomUUID();
    java.util.List<Long> callStartsMs =
        java.util.Collections.synchronizedList(new java.util.ArrayList<>());
    long t0 = System.nanoTime();
    AnalyticsQueryRunRegistry.Canceller canceller =
        () -> {
          callStartsMs.add(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0));
          return false;
        };
    long elapsedMs;
    try (var scope = registry.open(1L, key)) {
      registry.bindCurrent(canceller);
      long start = System.nanoTime();
      registry.cancel(1L, key);
      elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    }
    // 대기 한도 3초 − 원격 호출 2초 = 1초 안에서만 호출이 시작된다.
    assertThat(callStartsMs).isNotEmpty();
    assertThat(callStartsMs.get(callStartsMs.size() - 1)).isLessThanOrEqualTo(1100L);
    assertThat(elapsedMs).isBetween(2800L, 3600L);
  }

  @Test
  void hasCurrent_trueOnlyInsideScope() {
    var registry = new AnalyticsQueryRunRegistry();
    assertThat(registry.hasCurrent()).isFalse();
    try (var scope = registry.open(1L, UUID.randomUUID())) {
      assertThat(registry.hasCurrent()).isTrue();
    }
    assertThat(registry.hasCurrent()).isFalse();
  }

  /** 취소 함수가 false(대상 못 찾음)를 돌려주는 동안 다시 시도하고, 맞추면(true) 멈춘다. */
  @Test
  void cancel_retriesUntilCancellerHits() throws Exception {
    var registry = new AnalyticsQueryRunRegistry();
    UUID key = UUID.randomUUID();
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    when(canceller.cancel()).thenReturn(false, false, true);
    CountDownLatch bound = new CountDownLatch(1);
    CountDownLatch allowClose = new CountDownLatch(1);
    Thread runner =
        new Thread(
            () -> {
              try (var scope = registry.open(1L, key)) {
                registry.bindCurrent(canceller);
                bound.countDown();
                allowClose.await();
              } catch (InterruptedException ignored) {
              }
            });
    runner.start();
    assertThat(bound.await(5, TimeUnit.SECONDS)).isTrue();

    Thread canceller2 = new Thread(() -> registry.cancel(1L, key));
    canceller2.start();
    // 250ms 간격 재시도 — 세 번째 호출에서 맞춘다.
    org.mockito.Mockito.verify(canceller, org.mockito.Mockito.timeout(3000).times(3)).cancel();
    Thread.sleep(600);
    verify(canceller, times(3)).cancel(); // 맞춘 뒤에는 더 부르지 않는다

    allowClose.countDown();
    canceller2.join(5000);
    runner.join(5000);
  }

  /** 계속 false 여도 실행이 풀리면(unbind) 재시도를 멈춘다. */
  @Test
  void cancel_stopsRetryingWhenUnbound() throws Exception {
    var registry = new AnalyticsQueryRunRegistry();
    UUID key = UUID.randomUUID();
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    when(canceller.cancel()).thenReturn(false);
    CountDownLatch bound = new CountDownLatch(1);
    CountDownLatch unbindNow = new CountDownLatch(1);
    CountDownLatch allowClose = new CountDownLatch(1);
    Thread runner =
        new Thread(
            () -> {
              try (var scope = registry.open(1L, key)) {
                registry.bindCurrent(canceller);
                bound.countDown();
                unbindNow.await();
                registry.unbindCurrent();
                allowClose.await();
              } catch (InterruptedException ignored) {
              }
            });
    runner.start();
    assertThat(bound.await(5, TimeUnit.SECONDS)).isTrue();

    Thread canceller2 = new Thread(() -> registry.cancel(1L, key));
    canceller2.start();
    org.mockito.Mockito.verify(canceller, org.mockito.Mockito.timeout(3000).atLeast(2)).cancel();
    unbindNow.countDown();
    Thread.sleep(400); // 풀린 뒤 진행 중이던 한 번이 끝날 시간
    int callsAfterUnbind = org.mockito.Mockito.mockingDetails(canceller).getInvocations().size();
    Thread.sleep(800);
    assertThat(org.mockito.Mockito.mockingDetails(canceller).getInvocations().size())
        .as("풀린 뒤에는 더 부르지 않는다")
        .isEqualTo(callsAfterUnbind);

    allowClose.countDown();
    canceller2.join(5000);
    runner.join(5000);
  }

  /** 실행이 끝나(close) 래치가 풀리면 재시도 대기 중이던 취소 요청이 바로 돌아온다. */
  @Test
  void cancel_stopsRetryingWhenRunCloses() throws Exception {
    var registry = new AnalyticsQueryRunRegistry();
    UUID key = UUID.randomUUID();
    AnalyticsQueryRunRegistry.Canceller canceller = mock(AnalyticsQueryRunRegistry.Canceller.class);
    when(canceller.cancel()).thenReturn(false);
    CountDownLatch bound = new CountDownLatch(1);
    CountDownLatch allowClose = new CountDownLatch(1);
    Thread runner =
        new Thread(
            () -> {
              try (var scope = registry.open(1L, key)) {
                registry.bindCurrent(canceller);
                bound.countDown();
                allowClose.await();
              } catch (InterruptedException ignored) {
              }
            });
    runner.start();
    assertThat(bound.await(5, TimeUnit.SECONDS)).isTrue();
    AtomicBoolean returned = new AtomicBoolean();
    Thread canceller2 =
        new Thread(
            () -> {
              registry.cancel(1L, key);
              returned.set(true);
            });
    canceller2.start();
    Thread.sleep(400);
    allowClose.countDown();
    canceller2.join(2000);
    assertThat(returned.get()).isTrue();
    runner.join(5000);
  }
}
