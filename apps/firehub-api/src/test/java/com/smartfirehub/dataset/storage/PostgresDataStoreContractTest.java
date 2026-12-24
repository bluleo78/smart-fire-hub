package com.smartfirehub.dataset.storage;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.PostgresDataRowStore;
import com.smartfirehub.dataset.service.PostgresDataTableStore;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** PostgreSQL 구현에 대한 저장소 백엔드 계약 테스트(WD-72). 현행 PG 동작이 계약의 기준이다. */
class PostgresDataStoreContractTest extends DataStoreContractTest {

  @Autowired private PostgresDataTableStore tableStore;
  @Autowired private PostgresDataRowStore rowStore;

  @Override
  protected DataTableStore tableStore() {
    return tableStore;
  }

  @Override
  protected DataRowStore rowStore() {
    return rowStore;
  }

  /** PG 식별자 규칙([a-z][a-z0-9_]*)에 맞는 고유 이름. */
  @Override
  protected String newTableName() {
    return "contract_" + System.nanoTime();
  }

  /** 키셋 읽기(WD-1833)도 GEOMETRY 를 queryData 처럼 GeoJSON 문자열로, 시각을 같은 타입으로 돌려준다. */
  @Test
  void 키셋_읽기의_GEOMETRY_와_시각은_queryData_와_같다() {
    String table = newTableName();
    tableStore.createTable(
        table,
        List.of(
            new DatasetColumnRequest("geo", "Geo", "GEOMETRY", null, true, false, null),
            new DatasetColumnRequest("seen", "Seen", "TIMESTAMP", null, true, false, null)));
    try {
      Map<String, String> types = Map.of("geo", "GEOMETRY", "seen", "TIMESTAMP");
      Map<String, Object> empty = new HashMap<>();
      empty.put("geo", null);
      empty.put("seen", null);
      rowStore.insertBatch(
          table,
          List.of("geo", "seen"),
          List.of(
              Map.of(
                  "geo",
                  "{\"type\":\"Point\",\"coordinates\":[127.0,37.5]}",
                  "seen",
                  "2026-01-02T03:04:05"),
              empty),
          types);

      List<Map<String, Object>> actual =
          rowStore.queryRowsAfter(table, List.of("geo", "seen"), types, 0, 10);

      assertThat(actual)
          .containsExactlyElementsOf(
              rowStore.queryData(table, List.of("geo", "seen"), null, 0, 10, null, "ASC", types));
      assertThat((String) actual.get(0).get("geo")).contains("\"Point\"");
      assertThat(actual.get(1).get("geo")).isNull();
    } finally {
      tableStore.dropTable(table);
    }
  }

  /**
   * 변경 카운터(WD-399)는 PG 만 준다 — 빈 테이블은 0, 없는 테이블은 빠지고 예외가 나지 않는다. 행이 있는 테이블의 값은 통계가 비동기로 갱신돼 여기서 단언하지
   * 않는다(폴러의 판정 규칙은 TriggerEventServiceChangeCounterTest 가 본다).
   */
  @Test
  void 변경_카운터는_없는_테이블을_뺀다() {
    String empty = createEmptyContractTable();
    String missing = newTableName();

    Map<String, DataRowStore.ChangeCounter> counters =
        rowStore.changeCounters(List.of(empty, missing));
    assertThat(counters).containsOnlyKeys(empty);
    assertThat(counters.get(empty).counter()).isZero();
    assertThat(counters.get(empty).relationId()).isPositive();
    assertThat(rowStore.changeCounters(List.of())).isEmpty();
  }
}
