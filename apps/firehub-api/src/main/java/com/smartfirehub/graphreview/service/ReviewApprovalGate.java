package com.smartfirehub.graphreview.service;

import com.smartfirehub.global.exception.CodedApiException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 검수 승인 동시 실행 상한(WD-1888).
 *
 * <p>승인은 행 잠금 트랜잭션으로 DB 연결을 쥔 채 ai-agent 를 부르고, ai-agent 는 api 를 되부르며 연결을 하나 더 쓴다. 승인이 겹쳐 풀(기본 10)을
 * 다 쥐면 되부르기가 연결을 못 받아 전부 시간 초과로 실패하고 다른 화면도 멈춘다. 그래서 승인 수를 풀보다 작게 묶는다.
 *
 * <p>허가는 반드시 트랜잭션 밖에서 기다린다 — 기다리는 동안에는 연결을 쥐지 않는다. 자리가 없으면 wait-ms 까지 차례를 기다리고, 대기 줄이 가득 찼거나 시간이
 * 넘으면 429 {@code REVIEW_APPROVAL_BUSY}.
 */
@Component
public class ReviewApprovalGate {

  private static final String BUSY_CODE = "REVIEW_APPROVAL_BUSY";
  private static final String BUSY_MESSAGE = "처리 중인 승인이 많습니다 — 잠시 후 다시 승인해 주세요.";

  /** 동시 승인 허가(공정 — 먼저 기다린 승인부터). 상한이 0 이하면 null(끔). */
  private final Semaphore permits;

  /** 자리를 기다리는 최대 시간(ms). */
  private final long waitMs;

  /** 동시에 기다릴 수 있는 요청 수 — 요청 스레드가 무한히 쌓이지 않게. */
  private final int maxWaiters;

  private final AtomicInteger waiting = new AtomicInteger();

  public ReviewApprovalGate(
      @Value("${app.graph-review.approval-concurrency.max-total:3}") int maxTotal,
      @Value("${app.graph-review.approval-concurrency.wait-ms:60000}") long waitMs,
      @Value("${app.graph-review.approval-concurrency.max-waiters:100}") int maxWaiters) {
    this.permits = maxTotal > 0 ? new Semaphore(maxTotal, true) : null;
    this.waitMs = Math.max(0, waitMs);
    this.maxWaiters = maxWaiters;
  }

  /**
   * 허가를 얻어 {@code work} 를 돌리고, 어떻게 끝나든 반납한다. 트랜잭션을 열기 전에 불러야 한다.
   *
   * @param beforeWait 자리가 없어 기다려야 할 때만 먼저 부른다 — 어차피 실패할 요청이 줄을 서지 않게 예외로 끝낸다
   * @throws CodedApiException 429 — 대기 줄이 가득 참·시간 초과·대기 중 인터럽트(인터럽트 표시는 남긴다)
   */
  public <T> T run(Runnable beforeWait, Supplier<T> work) {
    if (permits == null) return work.get();
    acquire(beforeWait);
    try {
      return work.get();
    } finally {
      permits.release();
    }
  }

  private void acquire(Runnable beforeWait) {
    try {
      // 시간 0 의 tryAcquire 는 공정성을 지킨다 — 기다리는 승인이 있으면 새치기하지 않는다.
      if (permits.tryAcquire(0, TimeUnit.MILLISECONDS)) return;
      beforeWait.run();
      try {
        if (waiting.incrementAndGet() > maxWaiters
            || !permits.tryAcquire(waitMs, TimeUnit.MILLISECONDS)) {
          throw busy();
        }
      } finally {
        waiting.decrementAndGet();
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw busy();
    }
  }

  private static CodedApiException busy() {
    return new CodedApiException(HttpStatus.TOO_MANY_REQUESTS, BUSY_CODE, BUSY_MESSAGE);
  }
}
