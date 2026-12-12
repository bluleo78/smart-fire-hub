package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.util.ProactiveReportMasking;

/**
 * 발송 직전 리포트 열람 판정 결과(WD-1423) — 작업 소유자가 현재 보안 등급으로 이 리포트를 볼 수 있는지.
 *
 * <p>왜 필요한가: 리포트는 생성 시점이 아니라 발송 시점의 소유자 등급으로 다시 판정해야 한다. 등급이 낮아진 소유자의 메일·채팅에 AI 요약이 그대로 실리면 안 된다.
 * BLOCKED·UNKNOWN 은 요약(과 메일의 전문)을 싣지 않고 대신 안내 문구를 보낸다.
 */
public enum ReportDeliveryAccess {
  /** 열 수 있음 — 지금까지의 동작 그대로. */
  VISIBLE(null, null),
  /** 소유자 등급이 리포트 등급보다 낮음. */
  BLOCKED(
      "보안 등급 정책에 따라 %s을 메일에 싣지 않았습니다 — 작업 소유자의 현재 보안 등급으로 열 수 없는 리포트입니다.",
      "보안 등급 정책에 따라 리포트 요약을 싣지 않았습니다."),
  /** 판정하지 못함(실행 없음·예외) — fail-closed 로 BLOCKED 와 같이 숨긴다. */
  UNKNOWN(
      "리포트 보안 등급을 확인하지 못해 %s을 메일에 싣지 않았습니다.",
      "리포트 보안 등급을 확인하지 못해 리포트 요약을 싣지 않았습니다.");

  /** 메일 안내 문구 틀 — {@code %s} 자리에 「싣지 않은 것」이 들어간다. VISIBLE 은 안내가 없어 null. */
  private final String emailNoticeTemplate;

  private final String shortNotice;

  ReportDeliveryAccess(String emailNoticeTemplate, String shortNotice) {
    this.emailNoticeTemplate = emailNoticeTemplate;
    this.shortNotice = shortNotice;
  }

  /**
   * 메일용 안내 문구. VISIBLE 이면 null.
   *
   * <p>왜 인자를 받나: 메일마다 실제로 빠지는 것이 다르다 — 요약만 빠지는 메일(HTML 리포트 + 첨부 없음)에 받지도 않은 PDF 를 뺐다고 쓰면 거짓이다. 그래서
   * 요약 말고 이번 메일에서 뺀 전문의 이름({@code omitted})만 받아 「리포트 요약」 또는 「리포트 요약과 전문(뺀 것)」으로 적는다. 웹 확인 문장은 붙이지
   * 않는다.
   *
   * @param omitted 요약 말고 이번 메일에서 뺀 것(예: "PDF 첨부"). 요약만 빠지면 빈 문자열
   */
  public String emailNotice(String omitted) {
    if (visible()) {
      return null;
    }
    String omittedWhat =
        omitted == null || omitted.isEmpty() ? "리포트 요약" : "리포트 요약과 전문(" + omitted + ")";
    return emailNoticeTemplate.formatted(omittedWhat);
  }

  /** 채팅·알림 등 짧은 안내 문구. VISIBLE 이면 null. */
  public String shortNotice() {
    return shortNotice;
  }

  /**
   * 채널에 실을 요약 — 열 수 있으면 원래 요약, 아니면 짧은 안내 문구.
   *
   * <p>왜 여기 두나: 채널·아웃박스마다 「visible 이면 요약, 아니면 안내」를 따로 쓰면 새 채널이 이 분기를 빠뜨려 요약이 샐 수 있다.
   */
  public String summaryOr(String originalSummary) {
    return visible() ? originalSummary : shortNotice;
  }

  /**
   * 채널에 실을 제목 — 열 수 있으면 원래(AI) 제목, 아니면 작업 이름(없으면 "AI 리포트")(WD-1442).
   *
   * <p>왜 여기 두나: AI 제목에는 리포트 내용이 담길 수 있어 요약과 같이 가려야 한다. 채널마다 따로 분기하면 빠뜨려 샌다.
   */
  public String titleOr(String originalTitle, String jobName) {
    return visible() ? originalTitle : ProactiveReportMasking.fallbackTitle(jobName);
  }

  /**
   * 채널에 실을 리포트 제목 — AI 제목(비면 작업 이름)을 정하고 열람 판정으로 가린다(WD-1442).
   *
   * <p>왜 여기 두나: 채널마다 {@code result.effectiveTitle} 을 직접 부르면 새 채널이 가림을 빠뜨려 AI 제목이 샌다. 발송 경로는 이 한
   * 메서드만 부른다.
   */
  public String reportTitle(ProactiveResult result, String jobName) {
    return titleOr(result.effectiveTitle(jobName), jobName);
  }

  /**
   * 두 판정 중 더 엄격한 쪽(ordinal 이 큰 쪽).
   *
   * <p>엄격도 순서는 선언 순서 VISIBLE &lt; BLOCKED &lt; UNKNOWN 이다. {@code EmailDeliveryChannel} 이 {@code
   * EnumMap} 으로 묶음을 순회하는 순서도 이 선언 순서에 기대므로 enum 상수 순서를 바꾸지 않는다.
   */
  public ReportDeliveryAccess stricter(ReportDeliveryAccess other) {
    return ordinal() >= other.ordinal() ? this : other;
  }

  /** 요약·전문을 그대로 실어도 되는지. */
  public boolean visible() {
    return this == VISIBLE;
  }
}
