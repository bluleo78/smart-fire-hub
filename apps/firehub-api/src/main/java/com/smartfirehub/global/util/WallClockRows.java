package com.smartfirehub.global.util;

import java.sql.Timestamp;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * AI 가 읽는 행의 시각 값을 저장된 벽시계 그대로(데이터 탭과 같은 모양) 내보낸다(WD-2066). JDBC 가 돌려준 {@code Timestamp} 를 그대로 JSON
 * 으로 쓰면 {@code +00:00} 오프셋이 붙어, 한국 시간으로 저장한 값을 AI 가 UTC 시각으로 잘못 읽는다.
 */
public final class WallClockRows {

  private WallClockRows() {}

  /**
   * {@code Timestamp} 값만 {@code LocalDateTime} 으로 바꾼 새 행을 돌려준다. 나머지 값(null·OffsetDateTime·숫자)은
   * 그대로다. 입력은 바꾸지 않는다 — 원래 값으로 캐시 해시를 만드는 호출부가 있다.
   */
  public static Map<String, Object> toWallClock(Map<String, Object> row) {
    Map<String, Object> result = new LinkedHashMap<>(row);
    result.replaceAll((k, v) -> v instanceof Timestamp ts ? ts.toLocalDateTime() : v);
    return result;
  }
}
