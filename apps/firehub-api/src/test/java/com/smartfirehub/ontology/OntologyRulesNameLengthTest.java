package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/**
 * 지식 모델 이름 길이 상한 규칙 시험(WD-1187) — 길이는 받은 값 그대로 센다(웹·ai-agent 가 trim 한 값을 보내므로 같은 값을 센다). 오류 문구는
 * 위치(소속 타입·관계 끝점)와 이름 앞 20자만 담아, 저장된 문서 전체를 다시 검사하는 상태 변경에서도 무엇을 줄일지 알게 한다. 순수 정적 규칙이라 스프링 컨텍스트 없이
 * 시험한다.
 */
class OntologyRulesNameLengthTest {

  private static final String PAD = "  ";

  /** 100자는 통과하고, 앞뒤 공백을 붙여 100자를 넘긴 값은 거부한다(원값 길이 — 클라이언트는 trim 한 값을 보낸다). */
  @Test
  void names_rawLength_isCounted() {
    String name100 = "가".repeat(100);
    assertThatCode(() -> OntologyRules.validateEntityTypeName(name100)).doesNotThrowAnyException();
    assertThatCode(() -> OntologyRules.validatePropertyName(name100, "사람"))
        .doesNotThrowAnyException();
    assertThatCode(() -> OntologyRules.validateRelationName(name100, "사람", "건물"))
        .doesNotThrowAnyException();
    assertThatThrownBy(() -> OntologyRules.validateEntityTypeName(PAD + name100 + PAD))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 도메인명도 100자는 통과하고 101자는 거부한다(WD-1495) — 문구는 타입 이름과 같은 형태이고 checkLength=false 면 길이를 보지 않는다. */
  @Test
  void domain_rawLength_isCounted() {
    String domain100 = "가".repeat(100);
    assertThatCode(() -> OntologyRules.validateDomainLength(domain100, true))
        .doesNotThrowAnyException();
    assertThatThrownBy(() -> OntologyRules.validateDomainLength("가".repeat(101), true))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("도메인 이름은 100자 이하여야 합니다: 「" + "가".repeat(20) + "…」");
    assertThatThrownBy(() -> OntologyRules.validateDomainLength(PAD + domain100 + PAD, true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatCode(() -> OntologyRules.validateDomainLength("가".repeat(101), false))
        .doesNotThrowAnyException();
  }

  /** 문구의 이름 앞부분은 코드 포인트로 잘라 이모지 서로게이트 쌍을 가르지 않는다. */
  @Test
  void hint_doesNotSplitSurrogatePair() {
    String name = "가".repeat(19) + "😀" + "x".repeat(90);
    assertThatThrownBy(() -> OntologyRules.validateEntityTypeName(name))
        .hasMessage("타입 이름은 100자 이하여야 합니다: 「" + "가".repeat(19) + "😀…」");
  }

  /** 짧은 소속 타입 이름은 자르지 않고, 긴 소속 타입 이름은 앞 20자 + 「…」로 담는다. */
  @Test
  void propertyMessage_abbreviatesLongTypeName() {
    String longType = "타".repeat(30);
    assertThatThrownBy(() -> OntologyRules.validatePropertyName("a".repeat(101), longType))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("속성 이름은 100자 이하여야 합니다: " + "타".repeat(20) + "… 타입의 「" + "a".repeat(20) + "…」");
  }

  /** 관계 문구는 주어 → 목적어 와 관계 이름 앞부분을 담는다. */
  @Test
  void relationMessage_containsEndpoints() {
    assertThatThrownBy(() -> OntologyRules.validateRelationName("r".repeat(101), "사람", "건물"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("관계 이름은 100자 이하여야 합니다: 사람 → 건물 관계의 「" + "r".repeat(20) + "…」");
  }
}
