package com.smartfirehub.dbexecutor.store;

import java.util.Map;

/** 기술자의 {@code backend} 문자열로 {@link StoreBackend} 를 고른다. 허용 목록은 TIBERO·MYSQL 뿐이다. */
public final class StoreBackends {

  /** 허용 목록 — 키는 각 백엔드의 {@link StoreBackend#name()} 이라 이름 리터럴이 한 곳에만 있다. */
  private static final Map<String, StoreBackend> BACKENDS =
      Map.of(
          TiberoBackend.INSTANCE.name(), TiberoBackend.INSTANCE,
          MysqlBackend.INSTANCE.name(), MysqlBackend.INSTANCE);

  private StoreBackends() {}

  /**
   * @throws IllegalArgumentException 허용 목록 밖(PostgreSQL·null·대소문자가 다른 값 포함) — 모르는 백엔드를 한쪽 경로로 조용히
   *     넘기지 않는다
   */
  public static StoreBackend of(String backend) {
    // Map.of 는 null 키 조회에 NPE 를 던지므로 null 은 허용 목록 밖으로 먼저 거른다.
    StoreBackend found = backend == null ? null : BACKENDS.get(backend);
    if (found == null) {
      throw new IllegalArgumentException("지원하지 않는 저장소 백엔드입니다.");
    }
    return found;
  }

  /** 기술자 {@code backend} 가 허용 목록에 있는지(풀 생성 전 거절 판정용). */
  public static boolean supported(String backend) {
    return backend != null && BACKENDS.containsKey(backend);
  }
}
