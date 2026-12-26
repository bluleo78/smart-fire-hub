package com.smartfirehub.dbexecutor.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** WD-2066: TIMESTAMP 저장값은 Asia/Seoul 벽시계다 — 기대값은 api JsonResponseParserTest 와 같다. */
class LoadValuesStorageTimeTest {

  @ParameterizedTest
  @CsvSource({
    "2026-12-26T09:00:00+09:00, 2026-12-26T09:00:00",
    "2026-12-26T00:00:00Z, 2026-12-26T09:00:00",
    "2026-12-26T09:00:00, 2026-12-26T09:00:00",
    "2026-12-25T15:30:00Z, 2026-12-26T00:30:00",
    "0001-01-01T00:00:00Z, 0001-01-01T08:27:52",
    "0001-01-01T00:00:00+08:00, 0001-01-01T00:27:52",
    "9999-12-31T23:59:59+09:00, 9999-12-31T23:59:59",
    "1988-07-01T00:00:00Z, 1988-07-01T10:00:00",
  })
  void timestamp_storedAsSeoulWallClock(String raw, String expected) {
    assertThat(LoadValues.coerce(raw, "TIMESTAMP")).isEqualTo(LocalDateTime.parse(expected));
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"9999-12-31T23:59:59Z", "0001-01-01T00:00:00+09:00", "0000-01-01T00:00:00"})
  void timestamp_outOfYearRangeInSeoul_fails(String raw) {
    assertThatThrownBy(() -> LoadValues.coerce(raw, "TIMESTAMP"))
        .isInstanceOf(LoadValues.InvalidValue.class);
  }
}
