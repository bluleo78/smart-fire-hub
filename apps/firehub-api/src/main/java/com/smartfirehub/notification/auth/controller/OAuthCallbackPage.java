package com.smartfirehub.notification.auth.controller;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.OAuthStateService;
import com.smartfirehub.notification.auth.OAuthStateService.ConnectionDenial;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.auth.exception.SlackWorkspaceInstallDeniedException;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.util.HtmlUtils;

/**
 * OAuth 콜백 팝업에 돌려줄 HTML 페이지 (WD-405).
 *
 * <p>콜백은 제공자(슬랙·카카오)가 팝업을 우리 주소로 되돌려 보낸 곳이라, JSON 이 아니라 사람이 읽을 페이지를 보여 주고 창을 닫아야 한다. 예전에는 동의를
 * 「취소」하면(code 없이 {@code error=access_denied}) 필수 파라미터 누락으로 500 JSON 원문이 팝업에 그대로 남았다.
 *
 * <p>결과는 {@code BroadcastChannel("firehub-oauth")} 로 원래 화면(OAuthConnectButton)에 알린다. 팝업은 opener 를
 * 끊고 열리므로({@code window.opener} 없음) postMessage 대신 같은 출처의 BroadcastChannel 을 쓴다 — 콜백 주소({@code
 * /api/v1/oauth/...})는 웹과 같은 출처로 배포된다. 실어 보내는 값은 채널·결과 상수뿐이고, 제공자가 붙인 오류 문자열은 화면 문구에만 HTML 이스케이프해
 * 넣는다.
 */
final class OAuthCallbackPage {

  /** 원래 화면이 듣는 BroadcastChannel 이름 — 웹 OAuthConnectButton 의 OAUTH_RESULT_CHANNEL 과 같은 값. */
  static final String BROADCAST_CHANNEL = "firehub-oauth";

  private static final Logger log = LoggerFactory.getLogger(OAuthCallbackPage.class);

  private static final MediaType HTML = new MediaType(MediaType.TEXT_HTML, StandardCharsets.UTF_8);

  private OAuthCallbackPage() {}

  /** 연결 성공 — 원래 화면에 connected 를 알리고 창을 닫는다. */
  private static ResponseEntity<String> connected(ChannelType channel, String message) {
    return ResponseEntity.ok().contentType(HTML).body(page(channel, message, "connected", true));
  }

  /**
   * state 를 확인한 뒤의 처리(자격 확인 → 토큰 교환·저장)를 실행하고 결과를 안내 페이지로 끝낸다(WD-2016).
   *
   * <p>예외를 전역 처리기로 넘기면 팝업에 JSON 원문이 남고 원래 화면은 결과를 못 받아 60초를 기다린다. 그래서 여기서 HTML 로 바꾸고 failed 를 알린다.
   * 문구는 상수뿐이다 — 제공자 오류 코드·예외 메시지·팀 ID 는 로그에만(또는 아예 안) 남긴다.
   *
   * <p><b>설치 거절 문구가 일반적이어야 하는 까닭 — 지우지 말 것.</b> "이미 다른 테넌트가 이 Slack 팀을 설치했다"고 알려 주면, 아무나 팀 ID 만 넣어
   * 보고 <b>다른 테넌트의 설치 여부를 조회하는 오라클</b>이 된다(팀 ID 는 워크스페이스 관리자면 누구나 안다). 그래서 응답에는 원인·team_id·상대 테넌트를
   * 일절 싣지 않고 진단 정보는 WARN 로그에만 남긴다(#313 과 같은 원칙). "메시지가 불친절하다"며 구체화하지 않는다.
   *
   * <p>{@code 42501} 전반이 아니라 <b>OAuth 설치 경로에서 변환된 전용 예외</b>만 409 로 받는다. RLS 거부를 통째로 4xx 로 바꾸면 배선
   * 결함까지 조용히 묻히므로, 그 밖의 예외는 500 과 ERROR 로그로 시끄럽게 남긴다.
   *
   * @param connectedMessage 성공 페이지 문구
   * @param denialCheck 연결할 자격 확인 — 거절 까닭이 있으면 토큰을 교환하지 않는다
   * @param authorization 토큰 교환과 저장
   * @return 200(성공), 403(자격 없음), 409(교환 실패·설치 거절), 500(그 밖의 실패)
   */
  static ResponseEntity<String> complete(
      ChannelType channel,
      String connectedMessage,
      Supplier<Optional<ConnectionDenial>> denialCheck,
      Runnable authorization) {
    try {
      // 자격 확인도 DB 를 읽으므로 여기서 실행한다 — 밖에 두면 그 오류만 JSON 으로 팝업에 남는다.
      Optional<ConnectionDenial> denial = denialCheck.get();
      if (denial.isPresent()) {
        return denied(channel, denial.get());
      }
      authorization.run();
    } catch (OAuthTokenExchangeException e) {
      // reason 은 짧은 코드뿐이다. 원인 예외에는 제공자 응답이 섞일 수 있어 스택을 남기지 않는다.
      log.warn("OAuth token exchange failed: channel={} reason={}", channel, e.getReason());
      return failed(HttpStatus.CONFLICT, channel, incompleteMessage(channel));
    } catch (SlackWorkspaceInstallDeniedException e) {
      logInstallDenied(e);
      return failed(HttpStatus.CONFLICT, channel, "Slack 워크스페이스를 설치할 수 없습니다. 이 창은 닫아도 됩니다.");
    } catch (RuntimeException e) {
      log.error("OAuth callback failed: channel={}", channel, e);
      return failed(HttpStatus.INTERNAL_SERVER_ERROR, channel, incompleteMessage(channel));
    }
    return connected(channel, connectedMessage);
  }

  /** 다시 시도하라는 일반 실패 문구. */
  private static String incompleteMessage(ChannelType channel) {
    return displayName(channel)
        + " 연결을 완료하지 못했습니다. 이 창을 닫고 원래 화면에서 다시 시도해 주세요. 계속 실패하면 관리자에게 문의하세요.";
  }

  /** 실패 안내 — 원래 화면에 failed 를 알리고, 사용자가 문구를 읽도록 창은 닫지 않는다. */
  private static ResponseEntity<String> failed(
      HttpStatus status, ChannelType channel, String message) {
    return ResponseEntity.status(status)
        .contentType(HTML)
        .body(page(channel, message, "failed", false));
  }

  /** 설치 거절 진단 로그 — 운영자가 원인을 짚도록 team_id·원인을 남긴다. correlationId 는 MDC 로만 나른다. */
  private static void logInstallDenied(SlackWorkspaceInstallDeniedException e) {
    try (var ignored = MDC.putCloseable("correlationId", "slack-install-denied-" + e.getTeamId())) {
      log.warn(
          "Slack workspace install denied (team owned by another tenant; cause={}): teamId={}",
          e.getCause() == null ? "none" : e.getCause().getClass().getSimpleName(),
          e.getTeamId(),
          e);
    }
  }

  /**
   * 제공자가 {@code error} 로 돌려보낸 경우(code 없음) — 사용자가 동의를 취소(access_denied)했으면 cancelled, 그 밖의 사유면
   * failed.
   *
   * <p>state 를 소비해 다시 쓰이지 않게 하고, <b>이 채널로 발급한 유효한 state 일 때만</b> 원래 화면에 결과를 알린다. 콜백은 공개 경로라 아무 페이지나
   * state 없이 {@code ?error=...} 로 열 수 있는데, 그때도 알리면 다른 사이트가 진행 중인 연결을 「취소됨」으로 꾸며 원래 화면의 감시를 끊을 수 있다.
   * 알리지 않을 때도 안내 문구는 보이고 창은 닫힌다.
   *
   * @param error 제공자가 붙인 오류 코드(신뢰하지 않는 입력 — 화면에는 이스케이프해 넣는다)
   */
  static ResponseEntity<String> providerError(
      OAuthStateService stateService, ChannelType channel, String state, String error) {
    boolean ownState =
        state != null
            && stateService.consume(state).map(c -> c.channelType() == channel).orElse(false);
    String name = displayName(channel);
    boolean cancelled = "access_denied".equals(error);
    String message =
        cancelled
            ? name + " 연결을 취소했습니다. 이 창은 닫아도 됩니다."
            : name + " 연결을 완료하지 못했습니다(사유: " + HtmlUtils.htmlEscape(error) + "). 다시 시도해 주세요.";
    String result = ownState ? (cancelled ? "cancelled" : "failed") : null;
    return ResponseEntity.ok().contentType(HTML).body(page(channel, message, result, true));
  }

  /**
   * code·state 가 없거나 state 가 유효하지 않은 요청 — 400 과 함께 다시 시도하라는 안내 페이지(예전에는 글자만 남았다).
   *
   * <p>누구의 연결 시도인지 확인할 수 없으므로 원래 화면에 알리지 않고, 사용자가 읽도록 창도 닫지 않는다.
   */
  static ResponseEntity<String> badRequest(ChannelType channel, String message) {
    return ResponseEntity.badRequest().contentType(HTML).body(page(channel, message, null, false));
  }

  /**
   * 연결을 시작한 뒤 계정·소속·권한을 잃은 사용자의 콜백 — 403. state 로 누구의 연결인지 확인됐으므로 원래 화면에 failed 를 알려 기다림을 끝내고, 까닭을
   * 읽을 수 있게 창은 닫지 않는다(WD-2000 리뷰 후속, WD-2015).
   *
   * @param denial 거절 까닭 — 까닭마다 안내 문구가 다르다
   */
  private static ResponseEntity<String> denied(ChannelType channel, ConnectionDenial denial) {
    String message =
        switch (denial) {
          case ACCOUNT_DEACTIVATED -> "계정이 비활성화되어 연결할 수 없습니다. 운영자에게 문의하세요. 이 창은 닫아도 됩니다.";
          case NOT_ACTIVE_MEMBER -> OAuthStateService.NOT_ACTIVE_MEMBER_MESSAGE + " 이 창은 닫아도 됩니다.";
          case NO_PERMISSION -> "이 연결을 할 권한이 없습니다. 워크스페이스 관리자에게 권한을 요청하세요. 이 창은 닫아도 됩니다.";
        };
    return failed(HttpStatus.FORBIDDEN, channel, message);
  }

  /** 화면 문구용 채널 이름. */
  private static String displayName(ChannelType channel) {
    return switch (channel) {
      case SLACK -> "슬랙";
      case KAKAO -> "카카오";
      default -> channel.name();
    };
  }

  /**
   * 결과 알림·창 닫기 페이지를 만든다. message 는 이미 안전한 문구(상수 또는 이스케이프한 값)여야 한다.
   *
   * <p>result 가 null 이면 원래 화면에 알리지 않는다. 사용자가 문구를 읽어야 하면 closeWindow 를 false 로 준다. BroadcastChannel
   * 이 없는 브라우저에서도 창은 닫히도록 알림을 try 로 감싼다.
   */
  private static String page(
      ChannelType channel, String message, String result, boolean closeWindow) {
    String notify =
        result == null
            ? ""
            : "try{var c=new BroadcastChannel('"
                + BROADCAST_CHANNEL
                + "');c.postMessage({channel:'"
                + channel.name()
                + "',result:'"
                + result
                + "'});c.close();}catch(e){}";
    return "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><title>"
        + displayName(channel)
        + " 연결</title></head><body><p>"
        + message
        + "</p><script>"
        + notify
        + (closeWindow ? "window.close();" : "")
        + "</script></body></html>";
  }
}
