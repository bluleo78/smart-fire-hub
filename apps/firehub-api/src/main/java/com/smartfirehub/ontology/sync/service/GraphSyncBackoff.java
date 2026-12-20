package com.smartfirehub.ontology.sync.service;

import java.time.Duration;

/**
 * 그래프 반영 작업 실패 뒤 다음 시도까지의 물러남 표(WD-1670) — {@code min(600, 30·2^(n-1))} 초.
 *
 * <p><b>왜 별도 클래스인가.</b> 워커의 시각 계산과 테스트가 같은 식을 쓰게 하려는 것이다. 알림 아웃박스의 {@code BackoffPolicy} 와 달리 상한
 * 횟수가 없다 — 이 작업은 포기하지 않고 영구히 재시도하고(시도 10 초과는 로그·지표로 알린다), 물러남만 10분에서 멈춘다.
 */
public final class GraphSyncBackoff {

  /** 물러남 상한(초) — 10분. */
  private static final long MAX_SECONDS = 600;

  /** 첫 실패 뒤 물러남(초). */
  private static final long BASE_SECONDS = 30;

  private GraphSyncBackoff() {}

  /**
   * 실패 {@code attempt} 번째 뒤 기다릴 시간. 1→30초, 2→60초, 3→120초 … 6 이상은 600초 고정.
   *
   * @param attempt 이번 실패까지 포함한 연속 실패 횟수(1 이상)
   */
  public static Duration delayFor(int attempt) {
    if (attempt < 1) {
      throw new IllegalArgumentException("attempt 는 1 이상이어야 한다: " + attempt);
    }
    // 시프트 폭을 5 로 막는다 — 30·2^5=960>600 이라 6번째부터 어차피 상한이고, 큰 시도 횟수에서 시프트가 넘치지 않게 한다.
    return Duration.ofSeconds(Math.min(MAX_SECONDS, BASE_SECONDS << Math.min(attempt - 1, 5)));
  }
}
