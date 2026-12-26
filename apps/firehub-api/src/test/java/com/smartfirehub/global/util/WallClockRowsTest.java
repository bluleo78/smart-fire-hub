package com.smartfirehub.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** AI 가 읽는 행 값의 벽시계 변환(WD-2066) 계약. */
class WallClockRowsTest {

  @Test
  void convertsOnlyTimestampValues_keepingOrderAndInput() {
    Timestamp ts = Timestamp.valueOf("2026-12-26 09:00:00");
    OffsetDateTime offset = OffsetDateTime.parse("2026-12-26T00:00:00Z");
    Map<String, Object> row = new LinkedHashMap<>();
    row.put("z_at", ts);
    row.put("a_null", null);
    row.put("offset_at", offset);
    row.put("count", 3L);

    Map<String, Object> result = WallClockRows.toWallClock(row);

    assertThat(result).isNotSameAs(row);
    assertThat(result.keySet())
        .containsExactlyElementsOf(List.of("z_at", "a_null", "offset_at", "count"));
    assertThat(result.get("z_at")).isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
    assertThat(result.get("a_null")).isNull();
    assertThat(result.get("offset_at")).isSameAs(offset);
    assertThat(result.get("count")).isEqualTo(3L);
    // 입력은 바꾸지 않는다 — 캐시 해시가 원래 값으로 만들어져야 한다.
    assertThat(row.get("z_at")).isSameAs(ts);
  }
}
