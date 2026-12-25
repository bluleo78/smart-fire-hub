package com.smartfirehub.dataimport.service;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import java.util.List;

/**
 * 임포트 오류가 컬럼을 가리킬 때 쓰는 라벨 규칙(WD-1983). 사용자는 내부 컬럼명이 아니라 자기가 정한 표시명으로 컬럼을 알기 때문에 요약 문구와 오류 표가 같은 라벨을
 * 쓴다. 규칙이 화면과 갈라지지 않게 서버 이 한 곳에만 둔다.
 */
final class ImportColumnLabels {

  private ImportColumnLabels() {}

  /**
   * 컬럼의 라벨 — 표시명(없으면 내부명). 다른 컬럼의 라벨과 겹치면 어느 컬럼인지 알 수 있게 「표시명 (내부명)」을 붙인다. 오류가 났을 때만 부른다.
   *
   * @param columns 같은 데이터셋의 전체 컬럼(겹침 판정 대상)
   */
  static String labelOf(DatasetColumnResponse column, List<DatasetColumnResponse> columns) {
    String label = plainLabel(column);
    // 라벨이 이미 내부명이면 덧붙여도 「n (n)」이 될 뿐이라 그대로 둔다
    if (label.equals(column.columnName())) {
      return label;
    }
    boolean ambiguous =
        columns.stream()
            .anyMatch(
                other ->
                    !other.columnName().equals(column.columnName())
                        && plainLabel(other).equals(label));
    return ambiguous ? label + " (" + column.columnName() + ")" : label;
  }

  /** 겹침을 따지기 전의 라벨 — 표시명이 비었거나 공백뿐이면 내부명. */
  private static String plainLabel(DatasetColumnResponse column) {
    String displayName = column.displayName();
    return displayName == null || displayName.isBlank() ? column.columnName() : displayName.strip();
  }
}
