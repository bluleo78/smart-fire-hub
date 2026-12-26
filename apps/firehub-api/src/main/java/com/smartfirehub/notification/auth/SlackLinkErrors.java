package com.smartfirehub.notification.auth;

import com.smartfirehub.global.exception.CodedApiException;
import org.springframework.http.HttpStatus;

/** Slack 연결 확인(WD-2017)의 거절·실패 예외 모음. 웹이 안내 문구를 그대로 보여 주고 코드로 화면을 가르므로 상태·코드·문구를 한곳에 고정한다. */
final class SlackLinkErrors {

  private SlackLinkErrors() {}

  /** 코드가 틀렸고 아직 시도할 수 있다. */
  static CodedApiException codeMismatch(int remaining) {
    return new CodedApiException(
        HttpStatus.BAD_REQUEST,
        "SLACK_LINK_CODE_MISMATCH",
        "코드가 맞지 않습니다. (남은 횟수 " + remaining + "번)");
  }

  /** 만료·횟수 초과·이미 씀·옛 코드·Slack ID 다름 — 어느 까닭인지 가리지 않고 다시 받게 한다. */
  static CodedApiException codeUnusable() {
    return new CodedApiException(
        HttpStatus.CONFLICT, "SLACK_LINK_CODE_UNUSABLE", "코드를 더 쓸 수 없습니다. 코드를 다시 받아 주세요.");
  }

  /** 없는 회원 ID·봇·비활성 회원·형식 틀림. */
  static CodedApiException memberNotFound() {
    return new CodedApiException(
        HttpStatus.BAD_REQUEST, "SLACK_MEMBER_NOT_FOUND", "Slack 회원을 찾을 수 없습니다. 회원 ID 를 확인해 주세요.");
  }

  /** 봇 토큰·권한·워크스페이스 문제 — 사용자가 고칠 수 없어 관리자를 안내한다. */
  static CodedApiException workspaceUnavailable() {
    return new CodedApiException(
        HttpStatus.CONFLICT,
        "SLACK_WORKSPACE_UNAVAILABLE",
        "Slack 워크스페이스 연결에 문제가 있습니다. 관리자에게 문의하세요.");
  }

  /** Slack 의 일시 실패. */
  static CodedApiException sendFailed() {
    return new CodedApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        "SLACK_LINK_SEND_FAILED",
        "코드를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }

  /** 보내는 횟수 초과. */
  static CodedApiException rateLimited(long minutes) {
    return new CodedApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        "SLACK_LINK_RATE_LIMITED",
        "요청이 많아 잠시 보낼 수 없습니다. " + minutes + "분 뒤 다시 시도해 주세요.");
  }
}
