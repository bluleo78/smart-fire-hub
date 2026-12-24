package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** 예약 속성명 시험 — 노드 정체성·표기 필드와 겹치는 이름은 편집 시점에 거절한다. 순수 정적 규칙이라 스프링 컨텍스트 없이 시험한다. */
class OntologyRulesReservedNameTest {

  /** 예약 집합 전체를 고정한다 — ai-agent·web 과 수동 동기화하므로 늘거나 줄면 여기서 드러나야 한다(WD-1879). */
  @Test
  void reservedPropertyNames_areExactlyTheNodeFields() {
    assertThat(OntologyRules.RESERVED_PROPERTY_NAMES)
        .containsExactlyInAnyOrder(
            "key",
            "type",
            "name",
            "sourceChunkIds",
            "sourceDatasetIds",
            "schemaVersion",
            "ontologyId",
            "aliases",
            "correctedProperties",
            "mergeRevision",
            "propertySources",
            "correctedPropertyIds");
  }

  /** aliases 는 ai-agent 가 같은 key 엔티티의 다른 표기를 담는 노드 필드라 사용자 속성이 덮어쓰면 안 된다(WD-1668). */
  @Test
  void aliases_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("aliases", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }

  /** sourceDatasetIds 는 표 투영이 출처 데이터셋을 담는 필드라, 사용자 속성으로 만들면 적재 때 조용히 버려진다(WD-1879). */
  @Test
  void sourceDatasetIds_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("sourceDatasetIds", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }

  /** ontologyId 는 ai-agent 가 스탬프하는 구버전 판정 필드라 사용자 속성이 덮어쓰면 안 된다(#678). */
  @Test
  void ontologyId_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("ontologyId", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }

  /** correctedProperties 는 ai-agent 가 검수로 정정한 속성 이름을 담는 노드 필드라 사용자 속성이 덮어쓰면 안 된다(WD-1832). */
  @Test
  void correctedProperties_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("correctedProperties", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }

  /** propertySources 는 ai-agent 가 속성값의 출처를 담는 노드 필드라 사용자 속성이 덮어쓰면 안 된다(WD-1864). */
  @Test
  void propertySources_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("propertySources", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }

  /** correctedPropertyIds 는 ai-agent 가 정정한 속성의 id 를 담는 노드 필드라 사용자 속성이 덮어쓰면 안 된다(WD-1912). */
  @Test
  void correctedPropertyIds_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("correctedPropertyIds", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }

  /** mergeRevision 은 ai-agent 가 병합할 때마다 바꾸는 노드 표시라 사용자 속성이 덮어쓰면 안 된다(WD-1832). */
  @Test
  void mergeRevision_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("mergeRevision", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }
}
