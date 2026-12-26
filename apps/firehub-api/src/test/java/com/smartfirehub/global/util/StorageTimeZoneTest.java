package com.smartfirehub.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.TimeZone;
import org.junit.jupiter.api.Test;

/** 저장 시간대(Asia/Seoul) 변환(WD-2066) — JVM 기본 시간대와 무관해야 한다. */
class StorageTimeZoneTest {

  @Test
  void zone_isAsiaSeoul() {
    assertThat(StorageTimeZone.ZONE).isEqualTo(ZoneId.of("Asia/Seoul"));
  }

  @Test
  void toStored_convertsToSeoulWallClock_regardlessOfJvmZone() {
    TimeZone original = TimeZone.getDefault();
    try {
      TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"));
      assertThat(StorageTimeZone.toStored(OffsetDateTime.parse("2026-12-25T15:30:00Z")))
          .isEqualTo(LocalDateTime.of(2026, 12, 26, 0, 30));
      assertThat(StorageTimeZone.toStored(ZonedDateTime.parse("2026-12-26T09:00:00+09:00")))
          .isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
      // 1908년 전 서울 지방 평균시(+08:27:52)와 1988년 서머타임(+10:00)은 IANA 규칙을 따른다.
      assertThat(StorageTimeZone.toStored(OffsetDateTime.parse("0001-01-01T00:00:00Z")))
          .isEqualTo(LocalDateTime.of(1, 1, 1, 8, 27, 52));
      assertThat(StorageTimeZone.toStored(OffsetDateTime.parse("1988-07-01T00:00:00Z")))
          .isEqualTo(LocalDateTime.of(1988, 7, 1, 10, 0));
    } finally {
      TimeZone.setDefault(original);
    }
  }
}
