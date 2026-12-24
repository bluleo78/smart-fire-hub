package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.graphreview.service.ReviewApprovalGate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/** 검수 승인 동시 실행 게이트(WD-1888) 단위 확인. */
class ReviewApprovalGateTest {

  private static final Runnable NO_CHECK = () -> {};

  private final ExecutorService pool = Executors.newCachedThreadPool();
  private final CountDownLatch release = new CountDownLatch(1);

  @AfterEach
  void tearDown() {
    release.countDown();
    pool.shutdownNow();
  }

  @Test
  @DisplayName("동시에 도는 작업 수가 상한을 넘지 않는다 (WD-1888)")
  void limitsConcurrency() throws Exception {
    ReviewApprovalGate gate = new ReviewApprovalGate(2, 10_000, 100);
    AtomicInteger running = new AtomicInteger();
    AtomicInteger peak = new AtomicInteger();
    List<Future<?>> all = new ArrayList<>();
    for (int i = 0; i < 8; i++) {
      all.add(
          pool.submit(
              () ->
                  gate.run(
                      NO_CHECK,
                      () -> {
                        peak.accumulateAndGet(running.incrementAndGet(), Math::max);
                        sleep(30);
                        return running.decrementAndGet();
                      })));
    }
    for (Future<?> f : all) f.get(10, TimeUnit.SECONDS);
    assertThat(peak.get()).isEqualTo(2);
  }

  @Test
  @DisplayName("시간 안에 자리가 없으면 429 이고 작업을 부르지 않는다 (WD-1888)")
  void rejectsAfterWait() throws Exception {
    ReviewApprovalGate gate = new ReviewApprovalGate(1, 50, 100);
    occupy(gate);
    AtomicBoolean called = new AtomicBoolean();
    assertBusy(() -> gate.run(NO_CHECK, () -> called.getAndSet(true)));
    assertThat(called).isFalse();
  }

  @Test
  @DisplayName("대기 줄이 가득 차면 기다리지 않고 429 (WD-1888)")
  void rejectsWhenQueueFull() throws Exception {
    // 대기 상한 0 — 자리가 없으면 1분을 기다리지 않고 바로 거절해야 한다.
    ReviewApprovalGate gate = new ReviewApprovalGate(1, 60_000, 0);
    occupy(gate);
    Future<?> second = pool.submit(() -> assertBusy(() -> gate.run(NO_CHECK, () -> 1)));
    second.get(5, TimeUnit.SECONDS);
  }

  @Test
  @DisplayName("작업이 예외를 던져도 허가를 반납한다 (WD-1888)")
  void releasesOnException() {
    ReviewApprovalGate gate = new ReviewApprovalGate(1, 0, 0);
    assertThatThrownBy(
            () ->
                gate.run(
                    NO_CHECK,
                    () -> {
                      throw new IllegalStateException("실패");
                    }))
        .isInstanceOf(IllegalStateException.class);
    assertThat(gate.run(NO_CHECK, () -> "다음")).isEqualTo("다음");
  }

  @Test
  @DisplayName("기다리다 인터럽트되면 429 이고 인터럽트 표시가 남는다 (WD-1888)")
  void interruptedWhileWaiting() throws Exception {
    ReviewApprovalGate gate = new ReviewApprovalGate(1, 60_000, 100);
    occupy(gate);
    try {
      Thread.currentThread().interrupt();
      assertBusy(() -> gate.run(NO_CHECK, () -> 1));
      assertThat(Thread.currentThread().isInterrupted()).isTrue();
    } finally {
      // 다음 시험에 표시가 새지 않게 지운다.
      Thread.interrupted();
    }
  }

  @Test
  @DisplayName("상한이 0 이면 제한하지 않는다 (WD-1888)")
  void disabled() {
    ReviewApprovalGate gate = new ReviewApprovalGate(0, 0, 0);
    assertThat(gate.run(NO_CHECK, () -> gate.run(NO_CHECK, () -> "겹침"))).isEqualTo("겹침");
  }

  /** 시험이 끝날 때까지 허가 하나를 붙든다. */
  private void occupy(ReviewApprovalGate gate) throws InterruptedException {
    CountDownLatch inside = new CountDownLatch(1);
    pool.submit(
        () ->
            gate.run(
                NO_CHECK,
                () -> {
                  inside.countDown();
                  try {
                    return release.await(30, TimeUnit.SECONDS);
                  } catch (InterruptedException e) {
                    return false;
                  }
                }));
    assertThat(inside.await(5, TimeUnit.SECONDS)).isTrue();
  }

  private static void assertBusy(Runnable call) {
    assertThatThrownBy(call::run)
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
              assertThat(e.code()).isEqualTo("REVIEW_APPROVAL_BUSY");
              assertThat(e.getMessage()).isEqualTo("처리 중인 승인이 많습니다 — 잠시 후 다시 승인해 주세요.");
            });
  }

  private static void sleep(long ms) {
    try {
      Thread.sleep(ms);
    } catch (InterruptedException e) {
      throw new IllegalStateException(e);
    }
  }
}
