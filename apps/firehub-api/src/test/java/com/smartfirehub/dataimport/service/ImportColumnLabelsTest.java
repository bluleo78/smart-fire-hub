package com.smartfirehub.dataimport.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 임포트 오류가 컬럼을 가리키는 라벨 규칙(WD-1983) — 사용자는 내부명이 아니라 자기가 정한 표시명으로 컬럼을 안다. */
class ImportColumnLabelsTest {

  /** 내부명과 표시명만 다른 컬럼. */
  private static DatasetColumnResponse col(String name, String displayName) {
    return new DatasetColumnResponse(
        1L, name, displayName, "TEXT", null, true, false, null, 0, false);
  }

  @Test
  void 표시명이_있으면_표시명을_쓴다() {
    DatasetColumnResponse n = col("n", "번호");

    assertThat(ImportColumnLabels.labelsOf(List.of(n))).containsEntry("n", "번호");
  }

  @Test
  void 표시명이_없거나_공백뿐이면_내부명을_쓴다() {
    for (String blank : new String[] {null, "", "  "}) {
      DatasetColumnResponse n = col("n", blank);

      assertThat(ImportColumnLabels.labelsOf(List.of(n))).containsEntry("n", "n");
    }
  }

  @Test
  void 표시명_앞뒤_공백은_뺀다() {
    DatasetColumnResponse n = col("n", " 번호 ");

    assertThat(ImportColumnLabels.labelsOf(List.of(n))).containsEntry("n", "번호");
  }

  @Test
  void 표시명이_같은_컬럼은_내부명을_함께_보인다() {
    DatasetColumnResponse n = col("n", "번호");
    DatasetColumnResponse n2 = col("n2", " 번호");
    List<DatasetColumnResponse> columns = List.of(n, n2);

    assertThat(ImportColumnLabels.labelsOf(columns)).containsEntry("n", "번호 (n)");
    assertThat(ImportColumnLabels.labelsOf(columns)).containsEntry("n2", "번호 (n2)");
  }

  @Test
  void 표시명이_다른_컬럼의_내부명과_같으면_표시명_쪽만_내부명을_함께_보인다() {
    DatasetColumnResponse n = col("n", null);
    DatasetColumnResponse x = col("x", "n");
    List<DatasetColumnResponse> columns = List.of(n, x);

    assertThat(ImportColumnLabels.labelsOf(columns)).containsEntry("n", "n");
    assertThat(ImportColumnLabels.labelsOf(columns)).containsEntry("x", "n (x)");
  }
}
