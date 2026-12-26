package com.smartfirehub.global.util;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;

/**
 * 데이터셋 TIMESTAMP(시간대 없음) 컬럼의 저장 기준 시간대(WD-2066) — 시간대가 붙은 시각은 Asia/Seoul 벽시계로 바꿔 시간대 없이 저장한다. 수집한
 * 시각이 데이터 탭·SQL 에서 원본과 같은 때로 읽히게 하려는 것이며, JVM·DB 세션 시간대에 기대지 않는다. 적재 경로와 행 검색 필터가 모두 여기를 쓴다.
 */
public final class StorageTimeZone {

  /** 저장 기준 시간대. 고정 +09:00 이 아니라 IANA 규칙(1908년 전 지방 평균시·1987~88년 서머타임 포함)을 따른다. */
  public static final ZoneId ZONE = ZoneId.of("Asia/Seoul");

  private StorageTimeZone() {}

  /** 같은 순간의 저장 벽시계 시각. 연도 범위는 확인하지 않는다(호출자 몫). */
  public static LocalDateTime toStored(ZonedDateTime value) {
    return value.withZoneSameInstant(ZONE).toLocalDateTime();
  }

  /** 같은 순간의 저장 벽시계 시각. 연도 범위는 확인하지 않는다(호출자 몫). */
  public static LocalDateTime toStored(OffsetDateTime value) {
    return value.atZoneSameInstant(ZONE).toLocalDateTime();
  }
}
