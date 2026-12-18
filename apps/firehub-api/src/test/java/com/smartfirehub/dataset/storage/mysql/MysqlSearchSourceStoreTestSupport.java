package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import java.time.Duration;

/**
 * 다른 패키지의 통합 시험이 안전 여유를 줄인 {@link MysqlSearchSourceStore} 를 만들 수 있게 하는 시험 전용 통로 — 생성자가 패키지 전용이라 이 패키지에 둔다. 「여유보다
 * 오래 열린 묶인 트랜잭션」을 35분 기다리지 않고 만들 때 쓴다.
 */
public final class MysqlSearchSourceStoreTestSupport {

  private MysqlSearchSourceStoreTestSupport() {}

  /** 책갈피 안전 여유를 {@code margin} 으로 둔 행 검색 원본 읽기 인스턴스. */
  public static MysqlSearchSourceStore withSafetyMargin(
      ExternalStoreConnections connections, Duration margin) {
    return new MysqlSearchSourceStore(connections, margin);
  }
}
