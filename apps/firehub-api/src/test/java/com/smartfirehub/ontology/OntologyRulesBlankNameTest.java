package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 지식 모델 이름 빈 값 규칙 시험(WD-2069) — 보이는 글자가 하나도 없는 새 이름(폭 없는 문자·NBSP·전각 공백·한글 채움 문자)은 빈 값으로 거절하고, 저장된 옛
 * 이름을 다시 보는 경로(checkNewName=false)는 전처럼 isBlank() 기준으로만 본다. 순수 정적 규칙이라 스프링 컨텍스트 없이 시험한다.
 */
class OntologyRulesBlankNameTest {

  private static final String DOMAIN_MESSAGE = "domain은 비어 있을 수 없습니다.";
  private static final String TYPE_MESSAGE = "엔티티 타입명은 비어 있을 수 없습니다.";
  private static final String PROPERTY_MESSAGE = "속성명은 비어 있을 수 없습니다: 사람";
  private static final String RELATION_MESSAGE = "관계명은 비어 있을 수 없습니다: 사람 → 건물";

  /** 새 이름에 보이는 글자가 없으면 네 검증 모두 지금의 빈 값 문구로 거절한다(WD-2069). */
  @ParameterizedTest
  @ValueSource(strings = {"\u200B", "\u200B\u200B", "\u00A0", "\u3000\uFEFF", "\u3164"})
  void invisibleNewName_isRejected_WD_2069(String name) {
    assertRejected(name, true);
  }

  /** 저장된 옛 이름을 다시 볼 때(false)는 isBlank() 가 아닌 폭 없는 문자를 막지 않는다(WD-2069). */
  @Test
  void invisibleStoredName_passesRecheck_WD_2069() {
    assertAccepted("\u200B", false);
  }

  /** 옛 기준으로도 빈 값(null·빈 문자열·공백)은 false 여도 거절한다(WD-2069). */
  @ParameterizedTest
  @NullSource
  @ValueSource(strings = {"", "  "})
  void blankName_isRejectedEvenOnRecheck_WD_2069(String name) {
    assertRejected(name, false);
  }

  /** 보이는 글자에 폭 없는 문자가 섞인 이름(이모지 ZWJ 조합 포함)은 그대로 통과한다(WD-2069). */
  @ParameterizedTest
  @ValueSource(strings = {"차트\u200B", "\uD83D\uDC68\u200D\uD83D\uDCBB"})
  void visibleNameWithInvisibleChars_passes_WD_2069(String name) {
    assertAccepted(name, true);
  }

  // 네 검증(도메인·타입·속성·관계)이 각자의 문구로 거절하는지 본다.
  private static void assertRejected(String name, boolean checkNewName) {
    assertThatThrownBy(() -> OntologyRules.requireDomain(name, checkNewName))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(DOMAIN_MESSAGE);
    assertThatThrownBy(() -> OntologyRules.validateEntityTypeName(name, checkNewName))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(TYPE_MESSAGE);
    assertThatThrownBy(() -> OntologyRules.validatePropertyName(name, "사람", checkNewName))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(PROPERTY_MESSAGE);
    assertThatThrownBy(() -> OntologyRules.validateRelationName(name, "사람", "건물", checkNewName))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(RELATION_MESSAGE);
  }

  // 네 검증이 모두 통과하는지 본다.
  private static void assertAccepted(String name, boolean checkNewName) {
    assertThatCode(() -> OntologyRules.requireDomain(name, checkNewName))
        .doesNotThrowAnyException();
    assertThatCode(() -> OntologyRules.validateEntityTypeName(name, checkNewName))
        .doesNotThrowAnyException();
    assertThatCode(() -> OntologyRules.validatePropertyName(name, "사람", checkNewName))
        .doesNotThrowAnyException();
    assertThatCode(() -> OntologyRules.validateRelationName(name, "사람", "건물", checkNewName))
        .doesNotThrowAnyException();
  }
}
