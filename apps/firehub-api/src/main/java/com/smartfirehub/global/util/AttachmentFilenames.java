package com.smartfirehub.global.util;

import java.util.regex.Pattern;

/**
 * 메일 첨부 파일 이름 정리 — 리포트 제목처럼 사용자가 정한 문자열을 첨부 파일 이름({@code <이름>.pdf})으로 바꾼다.
 *
 * <p>왜 정리하는가: 제목에는 {@code /}·{@code :}·줄바꿈 같은 문자가 그대로 들어올 수 있는데, 메일 클라이언트는 이런 문자에서 이름을 자르거나 첨부 자체를
 * 거부한다. 방향 제어 문자(U+202E 등)는 확장자를 속이는 데 쓰이므로 함께 걷어낸다. 웹 내려받기 응답의 이름은 {@link ContentDispositions} 가
 * 따로 정리하므로 여기서는 메일 첨부 이름만 다룬다.
 */
public final class AttachmentFilenames {

  /** 확장자를 뺀 이름의 최대 길이(코드포인트 기준) — 긴 제목이 메일 클라이언트의 이름 길이 한도를 넘지 않게 한다. */
  private static final int MAX_NAME_CODE_POINTS = 100;

  /**
   * 제어 문자·줄바꿈(\p{Cc}), 서식·방향 제어 문자(\p{Cf}), 모든 유니코드 공백·구분 문자(\p{Z} — 일반 공백, NBSP U+00A0, 전각 공백
   * U+3000, 줄·문단 구분 U+2028/U+2029 포함)의 연속을 공백 한 칸으로 바꾼다 — 단어가 붙어 버리지 않게 하고, 공백뿐인 제목이 비어 있는 것으로 보여
   * 대체 이름으로 넘어가게 한다. Java 의 {@code \s} 는 ASCII 공백만 잡아 쓰지 않는다.
   */
  private static final Pattern CONTROL_FORMAT_SPACE_RUN =
      Pattern.compile("[\\p{Cc}\\p{Cf}\\p{Z}]+");

  /** 파일 이름으로 쓸 수 없거나 메일 클라이언트가 자르는 문자 — {@code _} 로 바꾼다. */
  private static final Pattern FORBIDDEN = Pattern.compile("[\\\\/:*?\"<>|]");

  /** 앞뒤의 공백·점 — 숨김 파일처럼 보이거나 끝점이 잘리는 이름을 막는다. 공백은 위에서 한 칸 ASCII 공백으로 모였다. */
  private static final Pattern EDGE_SPACE_DOT = Pattern.compile("^[ .]+|[ .]+$");

  private AttachmentFilenames() {}

  /**
   * PDF 첨부 파일 이름을 만든다. 제목을 정리한 결과가 비면 대체 이름을, 그것도 비면 {@code report} 를 쓰므로 null·빈 입력에도 예외 없이 항상 유효한
   * 이름이 나온다.
   *
   * @param title 리포트 제목 등 이름의 1순위 원본(null 가능)
   * @param fallbackName 제목이 쓸 수 없을 때의 대체 원본(null 가능)
   * @return 정리된 {@code <이름>.pdf}
   */
  public static String pdf(String title, String fallbackName) {
    String name = clean(title);
    if (name.isEmpty()) {
      name = clean(fallbackName);
    }
    if (name.isEmpty()) {
      name = "report";
    }
    return name + ".pdf";
  }

  /** 문자열 하나를 파일 이름으로 정리한다 — 결과가 빈 문자열일 수 있다(호출부가 대체 이름으로 넘어간다). */
  private static String clean(String raw) {
    if (raw == null) {
      return "";
    }
    String s = CONTROL_FORMAT_SPACE_RUN.matcher(raw).replaceAll(" ");
    s = FORBIDDEN.matcher(s).replaceAll("_");
    s = EDGE_SPACE_DOT.matcher(s).replaceAll("");
    if (s.codePointCount(0, s.length()) > MAX_NAME_CODE_POINTS) {
      // char 단위로 자르면 서로게이트 쌍(이모지)이 깨지므로 코드포인트 경계로 자른다.
      s = s.substring(0, s.offsetByCodePoints(0, MAX_NAME_CODE_POINTS));
      // 자른 끝이 공백·점이면 다시 정리한다.
      s = EDGE_SPACE_DOT.matcher(s).replaceAll("");
    }
    return s;
  }
}
