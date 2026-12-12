package com.smartfirehub.global.util;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.Test;

/** 메일 첨부 파일 이름 정리 규칙 시험 — 순수 단위 시험(Spring 없음). */
class AttachmentFilenamesTest {

  @Test
  void 금지_문자와_줄바꿈을_정리한다() {
    assertEquals("매출_비용 분석_ 1월 요약.pdf", AttachmentFilenames.pdf("매출/비용 분석: 1월\n요약", "작업"));
    assertEquals("a_b_c_d_e_f_g_h.pdf", AttachmentFilenames.pdf("a\\b\"c<d>e|f*g?h", "x"));
  }

  @Test
  void 연속_공백과_앞뒤_공백을_줄인다() {
    assertEquals("월간 리포트.pdf", AttachmentFilenames.pdf("  월간   리포트  ", "x"));
  }

  @Test
  void 정리하면_빈_제목은_대체_이름으로_떨어진다() {
    assertEquals("일일 점검.pdf", AttachmentFilenames.pdf("...", "일일 점검"));
    assertEquals("___.pdf", AttachmentFilenames.pdf("///", "x"));
    assertEquals("a_b.pdf", AttachmentFilenames.pdf(" \n ", "a/b"));
  }

  @Test
  void null_이나_빈_입력도_report_로_떨어진다() {
    assertEquals("report.pdf", AttachmentFilenames.pdf(null, null));
    assertEquals("report.pdf", AttachmentFilenames.pdf("", "..."));
  }

  @Test
  void 긴_이름은_확장자_제외_100_코드포인트로_자른다() {
    String result = AttachmentFilenames.pdf("가".repeat(150), "x");
    String name = result.substring(0, result.length() - ".pdf".length());
    assertEquals(100, name.codePointCount(0, name.length()));
  }

  @Test
  void 이모지는_서로게이트_쌍이_깨지지_않게_자른다() {
    String result = AttachmentFilenames.pdf("😀".repeat(150), "x");
    String name = result.substring(0, result.length() - ".pdf".length());
    assertEquals(100, name.codePointCount(0, name.length()));
    assertFalse(Character.isHighSurrogate(name.charAt(name.length() - 1)));
  }

  @Test
  void 방향_제어_문자는_공백으로_바꾼다() {
    assertEquals("보고서 fdp.exe.pdf", AttachmentFilenames.pdf("보고서\u202Efdp.exe", "x"));
  }

  @Test
  void 유니코드_공백뿐인_제목은_비어_있는_것으로_보고_앞뒤_유니코드_공백은_걷어낸다() {
    assertEquals("일일 점검.pdf", AttachmentFilenames.pdf("\u3000", "일일 점검"));
    assertEquals("일일 점검.pdf", AttachmentFilenames.pdf("\u00A0\u2003", "일일 점검"));
    assertEquals("월간 보고.pdf", AttachmentFilenames.pdf("\u3000월간\u00A0\u00A0보고\u3000", "x"));
  }

  @Test
  void 줄_문단_구분_문자도_공백으로_바꾼다() {
    assertEquals("a b c.pdf", AttachmentFilenames.pdf("a\u2028b\u2029c", "x"));
  }
}
