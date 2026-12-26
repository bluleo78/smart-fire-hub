package com.smartfirehub.dataset.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.support.IntegrationTestBase;
import java.sql.Timestamp;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 데이터셋 행 응답에서 시간대 없는 TIMESTAMP 는 저장한 벽시계 그대로(오프셋 없이) 나가는지 검증한다(WD-2056). {@code +00:00} 이 붙으면 KST
 * 브라우저가 9시간 뒤로 보여 주고, 그대로 저장하면 값이 밀린다.
 */
class DatasetRowTimestampSerializationTest extends IntegrationTestBase {

  @Autowired private JsonMapper objectMapper;

  /** 목록 응답과 단건(행 추가) 응답 DTO 둘 다로 직렬화해 행 값 JSON 을 돌려준다. */
  private List<JsonNode> serializeRow(Map<String, Object> row) throws Exception {
    DataQueryResponse list = new DataQueryResponse(List.of(), List.of(row), 0, 1, 1, 1); // 행 목록 응답
    RowDataResponse single = new RowDataResponse(1L, row, null);
    return List.of(
        objectMapper.readTree(objectMapper.writeValueAsString(list)).get("rows").get(0),
        objectMapper.readTree(objectMapper.writeValueAsString(single)).get("data"));
  }

  @Test
  void timestampWithoutTimeZone_hasNoOffset_offsetDateTimeKeepsIt() throws Exception {
    Map<String, Object> row = new LinkedHashMap<>();
    row.put("micros", Timestamp.valueOf("2026-12-26 09:00:00.123456"));
    row.put("whole", Timestamp.valueOf("2026-12-26 09:00:00"));
    row.put("arr", List.of(Timestamp.valueOf("2026-12-26 09:00:00")));
    row.put("tz", OffsetDateTime.parse("2026-12-26T09:00:00Z"));
    row.put("raw", "10000-01-01 00:00:00");
    row.put("nul", null);

    for (JsonNode v : serializeRow(row)) {
      assertThat(v.get("micros").asText()).isEqualTo("2026-12-26T09:00:00.123456");
      assertThat(v.get("whole").asText()).isEqualTo("2026-12-26T09:00:00");
      assertThat(v.get("arr").get(0).asText()).isEqualTo("2026-12-26T09:00:00");
      // 시점 값은 오프셋 표시를 유지해야 한다(_updated_at 같은 timestamptz)
      assertThat(v.get("tz").asText()).matches(".*(Z|\\+00:00)$");
      // 범위 밖 값(PG 원문 문자열)은 그대로
      assertThat(v.get("raw").asText()).isEqualTo("10000-01-01 00:00:00");
      assertThat(v.get("nul").isNull()).isTrue();
    }
  }
}
