package com.smartfirehub.notification.auth;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.platformdb.PlatformDbErrors;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.auth.exception.SlackWorkspaceInstallDeniedException;
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackTeamOwnedByAnotherTenantException;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Instant;
import java.util.Set;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.reactive.function.client.WebClientException;
import tools.jackson.databind.JsonNode;

/**
 * Slack Workspace OAuth 설치 및 사용자 매핑 서비스.
 *
 * <p>관리자가 Slack 앱을 워크스페이스에 1회 설치하면 봇 토큰을 slack_workspace 테이블에 저장한다. 이후 각 사용자가 자신의 Slack user ID를 수동
 * 입력하면 봇이 DM ping을 전송하여 연동을 확인한다.
 *
 * <p>봇 토큰은 AES-256-GCM으로 암호화하여 저장한다 (EncryptionService).
 *
 * <p>설정값은 환경변수로 주입받는다 (application.yml notification.slack.* 블록).
 */
@Service
public class SlackOAuthService {

  private static final Logger log = LoggerFactory.getLogger(SlackOAuthService.class);

  /** 봇 토큰이 더는 유효하지 않다는 Slack 오류 코드 — 끊김으로 표시한다(WD-2035). 채널 서비스 slack.ts 와 같은 목록이다. */
  private static final Set<String> TOKEN_REVOKED_ERRORS =
      Set.of("token_revoked", "account_inactive", "invalid_auth", "token_expired", "not_authed");

  /** 입력한 회원 ID 가 틀렸거나 쓸 수 없다는 Slack 오류 코드 — 이때만 회원 ID 를 확인하라고 안내한다. */
  private static final Set<String> MEMBER_ID_ERRORS =
      Set.of(
          "user_not_found",
          "users_not_found",
          "user_not_visible",
          "user_disabled",
          "cannot_dm_bot",
          "channel_not_found");

  /** 회원 ID 가 문제일 때의 안내. */
  private static final String CHECK_MEMBER_ID_MESSAGE =
      "Slack 연동 확인 메시지를 보내지 못했습니다. Slack 회원 ID를 확인해 주세요.";

  /** 설치된 앱의 권한이 모자랄 때의 안내 — 사용자가 고칠 수 없어 관리자에게 넘긴다. */
  private static final String MISSING_SCOPE_MESSAGE =
      "Slack 앱의 권한이 부족해 연동 확인 메시지를 보내지 못했습니다. 관리자에게 문의해 주세요.";

  /** 호출 한도·Slack 내부 오류 등 그 밖의 실패 안내 — 회원 ID 를 고쳐도 풀리지 않으므로 ID 를 말하지 않는다. */
  private static final String RETRY_LATER_MESSAGE = "Slack 연동 확인 메시지를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.";

  private final SlackApiClient slackApiClient;
  private final SlackWorkspaceRepository slackWorkspaceRepo;
  private final UserChannelBindingRepository userChannelBindingRepo;
  private final EncryptionService encryption;

  /** DB 오류 판정 창구 — RLS 거부(행 보안)를 벤더 중립으로 알아본다(WD-486). */
  private final PlatformDbErrors platformDbErrors;

  private final PlatformLocks locks;

  /** 연결 저장과 옛 연결 해제를 함께 커밋한다 — Slack 호출은 이 트랜잭션 밖에서 끝낸다. */
  private final TransactionTemplate transaction;

  /** Slack 앱 Client ID */
  @Value("${notification.slack.client_id:}")
  private String clientId;

  /** Slack 앱 Client Secret */
  @Value("${notification.slack.client_secret:}")
  private String clientSecret;

  /** Slack 개발자 콘솔에 등록된 redirect_uri */
  @Value("${notification.slack.redirect_uri:}")
  private String redirectUri;

  /** 요청할 OAuth 권한 범위 (쉼표 구분) */
  @Value(
      "${notification.slack.scopes:chat:write,im:write,im:history,users:read,reactions:write,app_mentions:read}")
  private String scopes;

  /** 화이트라벨링용 브랜드명. 연동 확인 DM 메시지에 사용한다. 배포처별 APP_BRANDING_NAME으로 주입. */
  @Value("${app.branding.name:Smart Fire Hub}")
  private String brandName;

  public SlackOAuthService(
      SlackApiClient slackApiClient,
      SlackWorkspaceRepository slackWorkspaceRepo,
      UserChannelBindingRepository userChannelBindingRepo,
      EncryptionService encryption,
      PlatformDbErrors platformDbErrors,
      PlatformLocks locks,
      PlatformTransactionManager transactionManager) {
    this.slackApiClient = slackApiClient;
    this.slackWorkspaceRepo = slackWorkspaceRepo;
    this.userChannelBindingRepo = userChannelBindingRepo;
    this.encryption = encryption;
    this.platformDbErrors = platformDbErrors;
    this.locks = locks;
    this.transaction = new TransactionTemplate(transactionManager);
  }

  /**
   * Slack OAuth 자격증명(client_id) 설정 여부 확인.
   *
   * <p>application.yml의 notification.slack.client_id가 비어있으면 false를 반환한다. 미설정 상태에서 OAuth 흐름을 시작하면
   * client_id가 빈 URL이 생성되어 반드시 실패하므로, 컨트롤러에서 사전에 차단한다.
   *
   * @return client_id가 설정된 경우 true
   */
  public boolean isConfigured() {
    return clientId != null && !clientId.isBlank();
  }

  /**
   * Slack OAuth 인증 URL 생성.
   *
   * <p>관리자가 새 창으로 열어 Slack 앱 설치를 진행한다. scope에는 봇 운영에 필요한 권한이 모두 포함된다.
   *
   * @param state CSRF 방어용 state (OAuthStateService.issue()로 발급)
   * @return Slack OAuth 앱 설치 페이지 URL
   */
  public String authorizeUrl(String state) {
    return "https://slack.com/oauth/v2/authorize"
        + "?client_id="
        + clientId
        + "&scope="
        + scopes
        + "&state="
        + state
        + "&redirect_uri="
        + redirectUri;
  }

  /**
   * OAuth 콜백의 code를 봇 토큰으로 교환하고 워크스페이스를 저장.
   *
   * <p>교환이 실패하면 아무것도 저장하지 않는다. 봇 토큰은 AES-256-GCM으로 암호화하여 DB에 upsert한다. 이미 설치된 워크스페이스라면 ON CONFLICT로
   * 갱신(재설치)한다.
   *
   * @param code Slack OAuth 콜백의 authorization_code
   * @param installedByUserId 설치를 완료한 관리자 사용자 ID
   * @return 설치 결과 (팀 ID, 팀 이름, 워크스페이스 DB ID)
   * @throws OAuthTokenExchangeException 호출 실패·ok=false·access_token 없음·팀 ID 없음(WD-2016)
   */
  public SlackWorkspaceInstalled completeAuthorization(String code, long installedByUserId) {
    // 교환 호출만 감싼다 — 뒤의 암호화·저장 실패는 우리 쪽 결함이라 500 으로 남아야 한다.
    JsonNode resp;
    try {
      resp = slackApiClient.oauthV2Access(code, clientId, clientSecret, redirectUri);
    } catch (RuntimeException e) {
      throw OAuthTokenExchangeException.fromCallFailure(e);
    }

    // 본문 없는 응답 — 토큰이 없는 것과 같다
    if (resp == null) {
      throw new OAuthTokenExchangeException("no_access_token");
    }
    // Slack API는 HTTP 200 + ok=false로 실패를 전달한다
    if (!resp.path("ok").asBoolean(false)) {
      throw new OAuthTokenExchangeException(resp.path("error").asString("unknown"));
    }

    String teamId = resp.path("team").path("id").asString("");
    String teamName = resp.path("team").path("name").asString("");
    String botUserId = resp.path("bot_user_id").asString("");
    String accessToken = resp.path("access_token").asString("");
    // 빈 토큰을 저장하면 설치된 것처럼 보이므로 거절한다
    if (accessToken.isBlank()) {
      throw new OAuthTokenExchangeException("no_access_token");
    }
    // 팀 ID 가 없으면 어느 워크스페이스의 설치인지 알 수 없다 — 빈 team_id 로 「연결됨」이 되지 않게 거절한다
    if (teamId.isBlank()) {
      throw new OAuthTokenExchangeException("no_team_id");
    }

    // 봇 토큰을 AES-256-GCM으로 암호화하여 저장
    String botTokenEnc = encryption.encrypt(accessToken);

    long workspaceId = upsertOrDeny(teamId, teamName, botUserId, botTokenEnc, installedByUserId);

    return new SlackWorkspaceInstalled(teamId, teamName, workspaceId);
  }

  /**
   * upsert 를 수행하되, RLS 거부({@code 42501})와 「재시도 뒤에도 남은 team_id 중복」만 전용 예외로 바꾼다.
   *
   * <p>후자는 Tibero 경로다 — MERGE 가 다른 테넌트 행을 못 보고 INSERT 하다 유일 키에 걸린다. DB 종류를 묻지 않고 Spring 의 벤더 중립
   * {@code DuplicateKeyException} 만 본다(리포지토리 계약: 같은 테넌트 경합은 리포지토리가 한 번 재시도해 흡수하고, 그래도 남으면 던진다).
   *
   * <p>다른 테넌트가 이미 설치한 팀을 (재)설치하면 전역 유니크 {@code team_id} 때문에 남의 행으로 DO UPDATE 가 내려가고 정책에 막힌다 —
   * {@link SlackWorkspaceInstallDeniedException} 의 설명 참조. fail-closed 라 보안상 안전하지만 500 으로 새어 나가면
   * 운영자가 버그로 오인하므로 여기서 4xx 로 분류한다.
   *
   * <p><b>예외 클래스가 아니라 SQLState 로 판정하는 이유.</b> 실측하면 Spring 은 이 실패를 {@code
   * BadSqlGrammarException}(클래스 코드 42 → 문법 오류로 뭉뚱그림)으로 감싼다. {@code
   * PermissionDeniedDataAccessException} 을 기대하는 코드는 영원히 발화하지 않는다. 반대로 클래스로 넓게 잡으면 진짜 문법 오류·권한
   * 미부여(GRANT 누락)까지 4xx 로 묻힌다 — 그건 500 으로 터져야 하는 배선 결함이다. 그래서 근본 원인 {@code SQLException} 의 {@code
   * 42501} 만 본다.
   *
   * <p><b>⚠ 이 변환이 옳기 위한 전제 — 새 호출부를 붙이기 전에 반드시 확인하라.</b> SQLState 만으로는 "권한 거부"와 "배선 결함"이 구별되지 않는다.
   * 실측: 테넌트 컨텍스트 없이(GUC 미설정) 같은 테이블에 쓰면 <b>똑같이 {@code 42501}</b> 이 난다({@code app_tenant} 롤로 재현. RLS
   * {@code WITH CHECK} 가 {@code tenant_id} NOT NULL 보다 먼저 걸린다. 메시지의 {@code (USING expression)} 접미사
   * 유무만 다르다).
   *
   * <p>따라서 여기서 42501 을 4xx 로 바꿔도 되는 이유는 SQLState 자체가 아니라 <b>호출자가 테넌트 컨텍스트를 세워 두었다는 사실</b> 뿐이다 — 그
   * 상태에서 나는 42501 은 "남의 테넌트 행과 충돌" 밖에 없다. 현재 유일한 호출부인 {@code SlackOAuthController.callback} 이 그 전제를
   * 만족한다: state 가 실어 온 테넌트로 {@code TenantContext.runScopedGet(long, …)} 을 감싸고, 복원에 실패하면 upsert 에
   * 도달하기 전에 400 으로 fail-closed 한다. <b>컨텍스트를 세우지 않는 호출부가 붙으면 배선 결함이 조용히 409 로 묻힌다</b> — 그건 500 으로
   * 시끄럽게 터져야 한다. 그래서 {@link #toInstallDenied} 가 테넌트 컨텍스트 부재를 직접 확인해, 없으면 변환하지 않고 원래 예외(500)를 올린다.
   */
  private long upsertOrDeny(
      String teamId,
      String teamName,
      String botUserId,
      String botTokenEnc,
      long installedByUserId) {
    try {
      return slackWorkspaceRepo.upsertFromOAuth(
          teamId, teamName, botUserId, botTokenEnc, installedByUserId);
    } catch (SlackTeamOwnedByAnotherTenantException ex) {
      // Tibero: 재시도 뒤에도 남은 team_id 키 중복(리포지토리가 판정). PG 의 RLS 거부와 같은 예외·응답으로 맞춘다(WD-730).
      throw toInstallDenied(ex, teamId);
    } catch (DataAccessException ex) {
      Throwable root = ex.getMostSpecificCause();
      if (platformDbErrors.isRowSecurityDenied(root)) {
        throw toInstallDenied(ex, teamId);
      }
      // 그 외 DB 오류는 손대지 않는다 — 500 으로 시끄럽게 터지는 것이 맞다.
      throw ex;
    }
  }

  /**
   * 설치 거절 예외로 바꾸되, 테넌트 컨텍스트가 없으면 원래 예외를 그대로 돌려줘 500 으로 시끄럽게 터지게 한다 — 컨텍스트 없는 호출의 실패는 「다른 테넌트 소유」가
   * 아니라 배선 결함일 수 있다(위 upsertOrDeny 설명).
   */
  private RuntimeException toInstallDenied(RuntimeException cause, String teamId) {
    if (TenantContext.get() == null) {
      return cause;
    }
    return new SlackWorkspaceInstallDeniedException(teamId, cause);
  }

  /**
   * 사용자의 Slack user ID를 매핑하고 DM ping을 전송하여 연동 확인.
   *
   * <p>워크스페이스 봇 토큰을 복호화하여 Slack API를 호출한다. - users.info로 display name을 조회한다. - conversations.open으로
   * DM 채널 ID를 획득한다. - chat.postMessage로 연동 확인 DM을 발송한다. 최종적으로 user_channel_binding 테이블에 upsert하고,
   * 다른 워크스페이스의 옛 연결은 같은 트랜잭션에서 해제한다(WD-2035).
   *
   * @param userId Smart Fire Hub 사용자 ID
   * @param workspaceId 연결할 slack_workspace.id
   * @param slackUserId 사용자가 입력한 Slack user ID (예: U0123456)
   * @throws IllegalArgumentException 워크스페이스가 없거나 끊김(Slack 이 봇 토큰을 거부한 경우 포함), 또는 DM 채널 열기·확인 메시지
   *     발송이 실패(ok=false·HTTP 오류·연결 실패)
   */
  public void linkUser(long userId, long workspaceId, String slackUserId) {
    // 워크스페이스 조회 및 봇 토큰 복호화
    SlackWorkspaceRepository.SlackWorkspace workspace =
        slackWorkspaceRepo
            .findActiveById(workspaceId)
            .orElseThrow(
                () -> new IllegalArgumentException(SlackChannel.WORKSPACE_REVOKED_MESSAGE));
    String botToken = encryption.decrypt(workspace.botTokenEnc());

    // users.info로 display name 조회
    JsonNode userInfo = callSlack(() -> slackApiClient.usersInfo(botToken, slackUserId), workspace);
    String displayName = extractDisplayName(userInfo);

    // conversations.open으로 DM 채널 ID 획득
    JsonNode convResp =
        callSlack(() -> slackApiClient.openConversation(botToken, slackUserId), workspace);
    requireOk(convResp, workspace);
    String dmChannelId = convResp.path("channel").path("id").asString("");

    // 연동 확인 DM 발송 — blocks 없이 텍스트만
    JsonNode postResp =
        callSlack(
            () ->
                slackApiClient.chatPostMessage(
                    botToken, dmChannelId, null, brandName + " 채널 연동이 확인되었습니다."),
            workspace);
    requireOk(postResp, workspace);

    Instant now = Instant.now();
    UserChannelBinding binding =
        new UserChannelBinding(
            null,
            userId,
            ChannelType.SLACK,
            workspaceId,
            slackUserId,
            "@" + displayName,
            null, // Slack은 access_token 없이 워크스페이스 봇 토큰만 사용
            null,
            null,
            "ACTIVE",
            now, // last_verified_at: DM 발송 시각으로 초기화
            now,
            now);
    // 다른 워크스페이스의 옛 ACTIVE 연결이 남으면 발송·설정 조회에서 그것이 뽑힐 수 있다(WD-2035).
    // 저장만 커밋되고 해제가 실패하면 ACTIVE 가 둘이 되므로 한 트랜잭션으로 묶는다.
    transaction.executeWithoutResult(
        status -> {
          // 같은 사용자가 서로 다른 워크스페이스로 동시에 연동하면 상대의 커밋 전 행을 못 봐 둘 다 ACTIVE 로 남는다 — 차례로 저장한다
          locks.xactLock("slack-link:" + userId);
          userChannelBindingRepo.upsert(binding);
          userChannelBindingRepo.revokeOtherWorkspaces(userId, ChannelType.SLACK, workspaceId);
        });
  }

  /**
   * linkUser 의 Slack 호출을 감싸 HTTP 오류·연결 실패를 다시 시도 안내로 바꾼다. Slack 의 호출 한도 초과는 ok=false 가 아니라 HTTP 429
   * 로 오므로, 감싸지 않으면 500 이 된다.
   */
  private JsonNode callSlack(
      Supplier<JsonNode> call, SlackWorkspaceRepository.SlackWorkspace workspace) {
    try {
      return call.get();
    } catch (WebClientException e) {
      // 예외 메시지에 요청 주소(회원 ID)가 실릴 수 있어 짧은 사유만 남긴다
      log.warn(
          "Slack 연동 확인 호출 실패: workspaceId={}, error={}",
          workspace.id(),
          OAuthTokenExchangeException.reasonOf(e));
      throw new IllegalArgumentException(RETRY_LATER_MESSAGE);
    }
  }

  /**
   * linkUser 의 Slack 호출이 성공했는지 확인한다. Slack 은 실패도 HTTP 200 + ok=false 로 돌려주므로, 검사하지 않으면 실패한 연동이
   * ACTIVE 로 저장되고 잘 되던 다른 워크스페이스 연결까지 해제된다(WD-2035).
   *
   * <p>토큰이 거부된 오류면 워크스페이스를 끊김으로 표시한다(그 사이 재설치로 토큰이 바뀌었으면 표시하지 않는다). 그 밖은 사용자가 할 일이 다르므로 회원 ID 오류·권한
   * 부족·일시 오류로 갈라 안내한다.
   *
   * @throws IllegalArgumentException ok 가 true 가 아님
   */
  private void requireOk(JsonNode resp, SlackWorkspaceRepository.SlackWorkspace workspace) {
    if (resp != null && resp.path("ok").asBoolean(false)) {
      return;
    }
    // 본문 없는 응답도 성공을 확인할 수 없으니 실패로 본다
    String error = resp == null ? "no_response" : resp.path("error").asString("unknown");
    log.warn("Slack 연동 확인 실패: workspaceId={}, error={}", workspace.id(), error);
    if (TOKEN_REVOKED_ERRORS.contains(error)) {
      SlackChannel.markRevoked(slackWorkspaceRepo, workspace);
      throw new IllegalArgumentException(SlackChannel.WORKSPACE_REVOKED_MESSAGE);
    }
    if (MEMBER_ID_ERRORS.contains(error)) {
      throw new IllegalArgumentException(CHECK_MEMBER_ID_MESSAGE);
    }
    throw new IllegalArgumentException(
        "missing_scope".equals(error) ? MISSING_SCOPE_MESSAGE : RETRY_LATER_MESSAGE);
  }

  /**
   * users.info 응답에서 display name 추출.
   *
   * <p>display_name이 비어 있으면 real_name으로 fallback한다.
   *
   * @param userInfo Slack users.info 응답
   * @return 표시 이름 (빈 문자열일 수 있음)
   */
  private String extractDisplayName(JsonNode userInfo) {
    String displayName = userInfo.path("user").path("profile").path("display_name").asString("");
    if (displayName.isBlank()) {
      // display_name이 없는 경우 real_name으로 fallback
      displayName = userInfo.path("user").path("real_name").asString("");
    }
    return displayName;
  }

  /**
   * Slack 워크스페이스 설치 완료 결과.
   *
   * @param teamId Slack 팀(워크스페이스) ID
   * @param teamName 팀 이름
   * @param workspaceId DB에 저장된 slack_workspace.id
   */
  public record SlackWorkspaceInstalled(String teamId, String teamName, long workspaceId) {}
}
