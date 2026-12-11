package com.smartfirehub.proactive.util;

import java.util.HashMap;
import java.util.Map;

/**
 * 열 수 없는 리포트(등급 BLOCKED·UNKNOWN)를 채널·화면에 내보낼 때 쓰는 가림 값 모음(WD-1442).
 *
 * <p>왜 필요한가: AI 가 만든 제목에는 리포트 내용이 담길 수 있어, 보는 사람이 등급 때문에 열 수 없으면 제목도 새면 안 된다. 사람이 정한 작업 이름으로 대신한다.
 */
public final class ProactiveReportMasking {

  /** 작업 이름조차 없을 때의 마지막 대체 제목. */
  public static final String FALLBACK_TITLE = "AI 리포트";

  private ProactiveReportMasking() {}

  /** 가린 제목 — 작업 이름이 있으면 그대로, null·공백이면 {@link #FALLBACK_TITLE}. */
  public static String fallbackTitle(String jobName) {
    return jobName == null || jobName.isBlank() ? FALLBACK_TITLE : jobName;
  }

  /**
   * 열 수 없는 메시지의 content 를 가린 새 Map 으로 만든다(입력은 바꾸지 않는다).
   *
   * <p>본문 조각(summary·sections·rawText)을 지우고, AI 가 만든 title 은 작업 이름({@link #fallbackTitle})으로 덮는다 —
   * title 키가 없던 content 에도 넣어, 화면이 content.title 을 읽어도 AI 제목이 새지 않게 한다. content 가 null 이면 빈 Map 에서
   * 시작한다.
   */
  public static Map<String, Object> maskBlockedContent(
      Map<String, Object> content, String jobName) {
    Map<String, Object> masked = content == null ? new HashMap<>() : new HashMap<>(content);
    masked.remove("summary");
    masked.remove("sections");
    masked.remove("rawText");
    masked.put("title", fallbackTitle(jobName));
    return masked;
  }
}
