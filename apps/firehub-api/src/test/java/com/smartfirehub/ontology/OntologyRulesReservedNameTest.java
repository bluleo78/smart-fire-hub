package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** 예약 속성명 시험 — 노드 정체성·표기 필드와 겹치는 이름은 편집 시점에 거절한다. 순수 정적 규칙이라 스프링 컨텍스트 없이 시험한다. */
class OntologyRulesReservedNameTest {

  /** aliases 는 ai-agent 가 같은 key 엔티티의 다른 표기를 담는 노드 필드라 사용자 속성이 덮어쓰면 안 된다(WD-1668). */
  @Test
  void aliases_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("aliases", "사람"))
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

  /** mergeRevision 은 ai-agent 가 병합할 때마다 바꾸는 노드 표시라 사용자 속성이 덮어쓰면 안 된다(WD-1832). */
  @Test
  void mergeRevision_isReservedPropertyName() {
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("mergeRevision", "사람"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("예약어");
  }
}
