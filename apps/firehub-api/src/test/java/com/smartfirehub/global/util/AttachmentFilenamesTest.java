package com.smartfirehub.global.util;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import java.nio.charset.StandardCharsets;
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
  void 긴_한글_이름은_확장자_제외_UTF8_200바이트_안으로_자른다() {
    String result = AttachmentFilenames.pdf("가".repeat(150), "x");
    String name = result.substring(0, result.length() - ".pdf".length());
    // 한글은 3바이트 — 200바이트 안에서 코드포인트 경계로 자르면 66자(198바이트)다
    assertEquals(66, name.codePointCount(0, name.length()));
    assertEquals(198, name.getBytes(StandardCharsets.UTF_8).length);
  }

  @Test
  void 이모지는_서로게이트_쌍이_깨지지_않게_바이트_한도로_자른다() {
    String result = AttachmentFilenames.pdf("😀".repeat(150), "x");
    String name = result.substring(0, result.length() - ".pdf".length());
    // 이모지는 4바이트 — 정확히 50자(200바이트)
    assertEquals(50, name.codePointCount(0, name.length()));
    assertEquals(200, name.getBytes(StandardCharsets.UTF_8).length);
    assertFalse(Character.isHighSurrogate(name.charAt(name.length() - 1)));
  }

  @Test
  void ASCII_이름은_200자까지_그대로_두고_넘으면_자른다() {
    assertEquals("a".repeat(200) + ".pdf", AttachmentFilenames.pdf("a".repeat(200), "x"));
    assertEquals("a".repeat(200) + ".pdf", AttachmentFilenames.pdf("a".repeat(300), "x"));
  }

  @Test
  void 바이트_한도_끝이_공백이면_다시_걷어낸다() {
    // 앞 199바이트 + 공백(200번째) + 뒤 글자 — 자른 끝 공백이 남지 않아야 한다
    String result = AttachmentFilenames.pdf("a".repeat(199) + " bcd", "x");
    assertEquals("a".repeat(199) + ".pdf", result);
  }

  @Test
  void Windows_예약_이름은_앞에_밑줄을_붙여_피한다() {
    assertEquals("_CON.pdf", AttachmentFilenames.pdf("CON", "x"));
    assertEquals("_nul.pdf", AttachmentFilenames.pdf("nul", "x"));
    assertEquals("_COM1.pdf", AttachmentFilenames.pdf("COM1", "x"));
    assertEquals("_lpt9.pdf", AttachmentFilenames.pdf("lpt9", "x"));
    // 첫 점 앞이 예약 이름이면 확장자가 붙어도 장치로 보인다
    assertEquals("_AUX.보고서.pdf", AttachmentFilenames.pdf("AUX.보고서", "x"));
    // 정리하면서 끝 공백이 걷힌 뒤에도 판정한다
    assertEquals("_PRN.pdf", AttachmentFilenames.pdf("PRN  ", "x"));
  }

  @Test
  void 예약_이름이_아닌_비슷한_이름은_그대로_둔다() {
    assertEquals("CONSOLE.pdf", AttachmentFilenames.pdf("CONSOLE", "x"));
    assertEquals("COM10.pdf", AttachmentFilenames.pdf("COM10", "x"));
    assertEquals("COM0.pdf", AttachmentFilenames.pdf("COM0", "x"));
    assertEquals("my CON.pdf", AttachmentFilenames.pdf("my CON", "x"));
  }

  @Test
  void 제목이_예약_이름이어도_대체_이름도_같은_규칙으로_정리한다() {
    assertEquals("_NUL.pdf", AttachmentFilenames.pdf("...", "NUL"));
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
