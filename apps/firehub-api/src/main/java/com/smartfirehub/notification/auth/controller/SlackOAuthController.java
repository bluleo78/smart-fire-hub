package com.smartfirehub.notification.auth.controller;

import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.OAuthStateService;
import com.smartfirehub.notification.auth.SlackLinkService;
import com.smartfirehub.notification.auth.SlackOAuthService;
import com.smartfirehub.notification.repository.OAuthStateRepository.ConsumedState;
import java.util.Map;
import java.util.Optional;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Slack Workspace OAuth 설치 및 사용자 연결 컨트롤러.
 *
 * <p>/start — 관리자 전용. state 발급 후 Slack 인증 페이지로 리다이렉트. /callback — public (state가 CSRF 방어). 설치 완료 후
 * 닫기 HTML 반환. /link-user·/link-user/confirm — 인증 필요. 확인 코드를 DM 으로 받아 자신의 Slack 회원 ID 를
 * 연결한다(WD-2017).
 */
@RestController
@RequestMapping("/api/v1/oauth/slack")
public class SlackOAuthController {

  /** 슬랙 워크스페이스 설치에 필요한 권한 — 인증 URL 발급과 공개 콜백이 함께 쓴다(WD-2015). */
  static final String INSTALL_PERMISSION = "notification:admin";

  private final SlackOAuthService slackOAuthService;
  private final OAuthStateService oAuthStateService;

  private final SlackLinkService slackLinkService;

  public SlackOAuthController(
      SlackOAuthService slackOAuthService,
      OAuthStateService oAuthStateService,
      SlackLinkService slackLinkService) {
    this.slackLinkService = slackLinkService;
    this.slackOAuthService = slackOAuthService;
    this.oAuthStateService = oAuthStateService;
  }

  /**
   * Slack OAuth 인증 URL 반환 — 관리자 전용.
   *
   * <p>팝업은 Bearer 헤더를 전달할 수 없으므로, 프론트엔드가 이 엔드포인트를 먼저 호출하여 실제 Slack 인증 URL을 받은 뒤 해당 URL을 팝업으로 직접 연다.
   * client_id가 미설정된 경우 빈 OAuth URL이 생성되어 반드시 실패하므로, 400을 반환하여 사전에 차단한다.
   *
   * <p>워크스페이스에 Slack 봇을 설치하는 일이라 {@code notification:admin}(V151, WD-433)이 있어야 한다.
   *
   * @param authentication Spring Security 인증 객체 (principal = userId Long)
   * @return {"url": "https://slack.com/oauth/v2/authorize?..."} 또는 400 (자격증명 미설정)
   */
  @GetMapping("/auth-url")
  @RequirePermission(INSTALL_PERMISSION)
  public ResponseEntity<Map<String, String>> authUrl(Authentication authentication) {
    // OAuth 자격증명 미설정 시 빈 client_id로 OAuth 흐름이 시작되는 것을 사전 차단
    if (!slackOAuthService.isConfigured()) {
      return ResponseEntity.badRequest()
          .body(Map.of("message", "Slack OAuth 설정이 완료되지 않았습니다. 관리자에게 문의하세요."));
    }
    Long userId = (Long) authentication.getPrincipal();
    String state = oAuthStateService.issue(userId, ChannelType.SLACK);
    String authorizeUrl = slackOAuthService.authorizeUrl(state);
    return ResponseEntity.ok(Map.of("url", authorizeUrl));
  }

  /**
   * Slack OAuth 콜백 처리 — public.
   *
   * <p>state 소비로 CSRF 검증 후 oauth.v2.access를 호출하여 봇 토큰을 저장한다. 완료 후 창을 닫는 HTML 페이지를 반환한다.
   *
   * <p><b>테넌트 복원 지점이다.</b> 이 경로는 permitAll 이라 Bearer 헤더가 없고 따라서 {@code TenantContext} 도 없는데, {@code
   * slack_workspace} 는 쓰기 대상(RLS + tenant_id NOT NULL)이다. 그래서 state 가 발급 시점의 테넌트를 함께 실어 오고(V106
   * [R7]) 여기서 되찾아 {@link TenantContext#runScopedGet} 으로 컨텍스트를 세운다. 되찾지 못하면 <b>fail-closed</b> —
   * {@code consume} 이 empty 를 돌려주고 아래 400 분기로 빠진다. 사용자에게는 일반적인 오류만 보이고 구체 사유는 리포지토리 로그에 남는다.
   *
   * @param code Slack에서 전달한 authorization_code (동의를 취소하면 없다)
   * @param state CSRF 방어용 state (OAuthStateService.issue로 발급)
   * @param error 제공자가 돌려보낸 오류 코드 (예: 동의 취소 access_denied) — 있으면 code 대신 온다
   * @return 200 HTML (결과 알림·창 닫기 스크립트 포함) 또는 400 (유효하지 않은 state, code·state 누락), 403 (연결 시작 뒤 계정
   *     비활성·워크스페이스 이용 불가·설치 권한 없음), 409 (토큰 교환 실패·설치 거절), 500 (그 밖의 처리 실패)
   */
  @GetMapping("/callback")
  public ResponseEntity<String> callback(
      @RequestParam(value = "code", required = false) String code,
      @RequestParam(value = "state", required = false) String state,
      @RequestParam(value = "error", required = false) String error) {
    // 동의 화면에서 「취소」하면 제공자는 code 없이 error(access_denied)와 state 만 붙여 돌려보낸다(WD-405).
    // 예전에는 code 가 필수라 500 JSON 이 팝업에 남았다. 안내 페이지로 바꾸고, 쓰기는 하지 않는다.
    if (error != null) {
      return OAuthCallbackPage.providerError(oAuthStateService, ChannelType.SLACK, state, error);
    }
    if (code == null || state == null) {
      return OAuthCallbackPage.badRequest(
          ChannelType.SLACK, "연결 요청이 올바르지 않습니다. 원래 화면에서 다시 시도해 주세요.");
    }
    // state 소비 — 단일 사용(single-use), 만료 검사 포함
    Optional<ConsumedState> consumed = oAuthStateService.consume(state);
    if (consumed.isEmpty()) {
      return OAuthCallbackPage.badRequest(
          ChannelType.SLACK, "연결 요청이 만료됐거나 올바르지 않습니다. 원래 화면에서 다시 시도해 주세요.");
    }
    if (consumed.get().channelType() != ChannelType.SLACK) {
      return OAuthCallbackPage.badRequest(
          ChannelType.SLACK, "다른 채널의 연결 요청입니다. 원래 화면에서 다시 시도해 주세요.");
    }

    long installedByUserId = consumed.get().userId();
    // 인증 필터를 거치지 않는 경로라 테넌트 컨텍스트가 없다. state 가 실어 온 테넌트(V106 [R7])로
    // 컨텍스트를 세운 뒤, slack_workspace upsert 를 포함한 나머지 전부를 그 안에서 수행한다.
    // 컨트롤러 경계에서 세우는 것이 중요하다 — TenantAwareTransactionManager.doBegin 은 트랜잭션이
    // 열리는 순간 GUC 를 심으므로, @Transactional 리포지토리 안쪽에서 세우면 이미 늦다.
    return TenantContext.runScopedGet(
        consumed.get().tenantId(),
        // 성공·거절·실패 모두 안내 페이지로 끝내고 원래 화면에 알린다(WD-2016).
        () ->
            OAuthCallbackPage.complete(
                ChannelType.SLACK,
                "슬랙 워크스페이스 설치 완료. 창을 닫아주세요.",
                // 공개 경로라 인터셉터의 확인을 받지 않는다. 연결을 시작한 뒤 소속·권한을 잃었으면 토큰 교환 전에
                // 거절한다(WD-2015).
                () -> oAuthStateService.findConnectionDenial(consumed.get(), INSTALL_PERMISSION),
                () -> slackOAuthService.completeAuthorization(code, installedByUserId)));
  }

  /**
   * Slack 연결 1단계 — 입력한 회원 ID 의 DM 으로 확인 코드를 보낸다. 연결은 아직 저장하지 않는다(WD-2017).
   *
   * @param request workspaceId + slackUserId
   * @param authentication Spring Security 인증 객체
   * @return 200 {slackUserId, expiresAt}, 400·409·429·503 (안내 문구·코드), 403 (계정 비활성·워크스페이스 이용 불가)
   */
  @PostMapping("/link-user")
  public ResponseEntity<SlackLinkService.SentCode> linkUser(
      @RequestBody LinkUserRequest request, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    // 본인 계정 연동이라 요구 권한이 없어, 소속이 정지·제거된 사용자의 남은 토큰도 여기까지 온다.
    // 코드를 보내거나 연동을 저장하기 전에 소속을 본다(WD-2015 리뷰 후속).
    oAuthStateService.requireActiveMember(userId);
    return ResponseEntity.ok(
        slackLinkService.requestCode(userId, request.workspaceId(), request.slackUserId()));
  }

  /**
   * Slack 연결 2단계 — DM 으로 받은 코드가 맞으면 연결을 저장한다(WD-2017).
   *
   * @return 204 No Content, 400·409 (코드 틀림·사용 불가), 403 (계정 비활성·워크스페이스 이용 불가)
   */
  @PostMapping("/link-user/confirm")
  public ResponseEntity<Void> confirmLinkUser(
      @RequestBody ConfirmLinkRequest request, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    oAuthStateService.requireActiveMember(userId);
    slackLinkService.confirmCode(
        userId, request.workspaceId(), request.slackUserId(), request.code());
    return ResponseEntity.noContent().build();
  }

  /**
   * 코드 발송 요청 바디.
   *
   * @param workspaceId 연결할 slack_workspace.id (DB PK)
   * @param slackUserId 사용자가 입력한 Slack user ID (예: U0123456789)
   */
  public record LinkUserRequest(long workspaceId, String slackUserId) {}

  /**
   * 코드 확인 요청 바디.
   *
   * @param workspaceId 연결할 slack_workspace.id (DB PK)
   * @param slackUserId 코드를 받은 Slack user ID
   * @param code DM 으로 받은 6자리 코드
   */
  public record ConfirmLinkRequest(long workspaceId, String slackUserId, String code) {}
}
