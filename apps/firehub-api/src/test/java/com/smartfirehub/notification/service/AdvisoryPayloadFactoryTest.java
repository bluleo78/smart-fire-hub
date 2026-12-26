package com.smartfirehub.notification.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Payload;
import java.util.EnumMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** 채널 안내 문구 검증 — 내부 사유 코드가 사용자에게 그대로 보이지 않고 한국어 사유·할 일로 바뀌는지 본다(WD-2030). */
class AdvisoryPayloadFactoryTest {

  /** 안내 본문의 요약만 꺼내며, 사유 코드 노출 검사를 모든 시험에 함께 건다. */
  private static String summaryOf(Map<ChannelType, String> reasons) {
    String summary = AdvisoryPayloadFactory.build(reasons).summary();
    // 사유 코드(BINDING_MISSING 등)는 어느 결과에도 남지 않아야 한다
    assertThat(summary).doesNotContain("_");
    return summary;
  }

  /** 채널이 하나면 그 채널의 조사로 첫 문장을 만든다. */
  @Test
  void singleKakao() {
    assertThat(summaryOf(Map.of(ChannelType.KAKAO, "BINDING_MISSING")))
        .isEqualTo("카카오톡으로 보내지 못해 앱 알림으로 보냈습니다.\n\n카카오톡: 연결 없음 — 설정 > 알림 채널에서 연결");
  }

  /** 입력 순서·enum 순서와 무관하게 카카오톡 → 슬랙 → 이메일 순이고, 조사는 마지막 채널을 따른다. */
  @Test
  void multiInFixedOrder() {
    assertThat(
            summaryOf(Map.of(ChannelType.EMAIL, "OPTED_OUT", ChannelType.KAKAO, "TOKEN_EXPIRED")))
        .isEqualTo(
            "카카오톡·이메일로 보내지 못해 앱 알림으로 보냈습니다."
                + "\n\n카카오톡: 연결 만료 — 설정 > 알림 채널에서 다시 연결"
                + "\n\n이메일: 수신 꺼짐 — 설정 > 알림 채널에서 수신 켜기");
  }

  /** 모르는 사유 코드는 일반 발송 실패로 안내한다. */
  @Test
  void unknownCode() {
    assertThat(summaryOf(Map.of(ChannelType.SLACK, "RATE_LIMIT_EXHAUSTED")))
        .isEqualTo("슬랙으로 보내지 못해 앱 알림으로 보냈습니다.\n\n슬랙: 발송 실패 — 계속되면 관리자에게 문의");
  }

  /**
   * WD-2035: Slack 워크스페이스가 끊겼으면 일반 발송 실패가 아니라 관리자에게 재연결을 요청하라고 안내한다 — 끊김을 처음 발견한 발송
   * 실패(TOKEN_EXPIRED)도 같다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"WORKSPACE_REVOKED", "TOKEN_EXPIRED"})
  void slackWorkspaceRevoked(String code) {
    assertThat(summaryOf(Map.of(ChannelType.SLACK, code)))
        .isEqualTo("슬랙으로 보내지 못해 앱 알림으로 보냈습니다.\n\n슬랙: 워크스페이스 연결 끊김 — 관리자에게 재연결 요청");
  }

  /** 나머지 코드와 사유 없음(null) — 사유가 null 이어도 채널 줄은 빠지지 않는다. */
  @ParameterizedTest
  @CsvSource(
      value = {
        "BINDING_REQUIRED|연결 없음 — 설정 > 알림 채널에서 연결",
        "RECIPIENT_INVALID|받는 주소 확인 필요 — 관리자에게 문의",
        "UNRECOVERABLE|발송 실패 — 계속되면 관리자에게 문의",
        "NULL|발송 실패 — 계속되면 관리자에게 문의"
      },
      delimiter = '|',
      nullValues = "NULL")
  void otherCodes(String code, String expected) {
    Map<ChannelType, String> reasons = new EnumMap<>(ChannelType.class);
    reasons.put(ChannelType.EMAIL, code);

    assertThat(summaryOf(reasons)).isEqualTo("이메일로 보내지 못해 앱 알림으로 보냈습니다.\n\n이메일: " + expected);
  }

  /** 제목·안내 구역·설정 링크는 그대로다. */
  @Test
  void titleSectionAndLinkKept() {
    Payload payload = AdvisoryPayloadFactory.build(Map.of(ChannelType.KAKAO, "OPTED_OUT"));

    assertThat(payload.title()).isEqualTo("🔔 알림 채널 안내");
    assertThat(payload.sections())
        .containsExactly(new Payload.Section("연동/설정 변경", "채널 연동 또는 수신 설정을 변경하려면 설정 페이지에서 진행하세요."));
    assertThat(payload.links()).containsExactly(new Payload.Link("설정 페이지", "/settings/channels"));
  }
}
