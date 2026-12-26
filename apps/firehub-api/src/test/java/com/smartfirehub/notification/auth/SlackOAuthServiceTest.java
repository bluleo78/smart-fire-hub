package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentCaptor.forClass;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.SlackOAuthService.SlackWorkspaceInstalled;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository.SlackWorkspace;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.net.ConnectException;
import java.net.URI;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * SlackOAuthService 단위 테스트.
 *
 * <p>SlackApiClient·SlackWorkspaceRepository·UserChannelBindingRepository·EncryptionService를
 * Mockito로 모킹하여 외부 호출 없이 비즈니스 로직만 검증한다. EncryptionService는 package-private 생성자 제약으로 @Mock을 사용하고,
 * encrypt()가 "enc:{input}" 형태로 stub된다.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class SlackOAuthServiceTest {

  @Mock private SlackApiClient slackApiClient;
  @Mock private SlackWorkspaceRepository slackWorkspaceRepo;
  @Mock private UserChannelBindingRepository userChannelBindingRepo;

  /** EncryptionService는 생성자가 package-private이므로 Mock으로 stub */
  @Mock private EncryptionService encryption;

  @Mock private PlatformLocks locks;

  /** 저장 묶음의 커밋·롤백은 SlackWorkspaceRevokedFlowTest 가 실제 DB 로 본다. */
  @Mock private PlatformTransactionManager transactionManager;

  @InjectMocks private SlackOAuthService slackOAuthService;

  private static final ObjectMapper MAPPER = JsonMapper.builderWithJackson2Defaults().build();

  private static final String RETRY_LATER = "Slack 연동 확인 메시지를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.";

  private static final String TEST_CLIENT_ID = "test-slack-client-id";
  private static final String TEST_CLIENT_SECRET = "test-slack-secret";
  private static final String TEST_REDIRECT_URI =
      "https://app.example.com/api/v1/oauth/slack/callback";
  private static final String TEST_SCOPES =
      "chat:write,im:write,im:history,users:read,reactions:write,app_mentions:read";

  @BeforeEach
  void setUp() {
    // encrypt()가 호출되면 "enc:{원문}" 형태로 반환 — 암호화 여부(원문과 다름) 검증 가능
    when(encryption.encrypt(anyString())).thenAnswer(inv -> "enc:" + inv.getArgument(0));
    // decrypt()는 "enc:" prefix를 제거하여 원문 복원
    when(encryption.decrypt(anyString()))
        .thenAnswer(
            inv -> {
              String val = inv.getArgument(0);
              return val.startsWith("enc:") ? val.substring(4) : val;
            });

    // @Value 필드를 직접 주입 (Spring 컨텍스트 없이 단위 테스트)
    ReflectionTestUtils.setField(slackOAuthService, "clientId", TEST_CLIENT_ID);
    ReflectionTestUtils.setField(slackOAuthService, "clientSecret", TEST_CLIENT_SECRET);
    ReflectionTestUtils.setField(slackOAuthService, "redirectUri", TEST_REDIRECT_URI);
    ReflectionTestUtils.setField(slackOAuthService, "scopes", TEST_SCOPES);
    // @Value 브랜드명 — Mockito 단위 테스트는 Spring 주입이 없으므로 기본 브랜드명을 직접 설정
    ReflectionTestUtils.setField(slackOAuthService, "brandName", "Smart Fire Hub");
  }

  // =========================================================================
  // completeAuthorization — 성공 케이스
  // =========================================================================

  /** 정상: code → 봇 토큰 교환 성공 시 upsertFromOAuth 호출, bot_token이 암호화되어 전달되어야 한다. */
  @Test
  void completeAuthorization_success_upsertsWorkspaceWithEncryptedBotToken() {
    // given
    long installedByUserId = 99L;
    String code = "slack-auth-code";
    String rawBotToken = "xoxb-raw-bot-token";
    String teamId = "T01234567";
    String teamName = "Test Workspace";
    String botUserId = "U99999";
    long expectedWorkspaceId = 42L;

    ObjectNode oauthResp = MAPPER.createObjectNode();
    oauthResp.put("ok", true);
    oauthResp.put("access_token", rawBotToken);
    oauthResp.put("bot_user_id", botUserId);
    ObjectNode team = oauthResp.putObject("team");
    team.put("id", teamId);
    team.put("name", teamName);

    when(slackApiClient.oauthV2Access(
            eq(code), eq(TEST_CLIENT_ID), eq(TEST_CLIENT_SECRET), eq(TEST_REDIRECT_URI)))
        .thenReturn(oauthResp);
    when(slackWorkspaceRepo.upsertFromOAuth(
            eq(teamId), eq(teamName), eq(botUserId), anyString(), eq(installedByUserId)))
        .thenReturn(expectedWorkspaceId);

    // when
    SlackWorkspaceInstalled result =
        slackOAuthService.completeAuthorization(code, installedByUserId);

    // then: 워크스페이스 정보가 올바르게 반환되어야 한다
    assertThat(result.teamId()).isEqualTo(teamId);
    assertThat(result.teamName()).isEqualTo(teamName);
    assertThat(result.workspaceId()).isEqualTo(expectedWorkspaceId);

    // upsertFromOAuth 호출 시 bot_token이 암호화된 값으로 전달되어야 한다
    ArgumentCaptor<String> tokenCaptor = ArgumentCaptor.forClass(String.class);
    verify(slackWorkspaceRepo)
        .upsertFromOAuth(
            eq(teamId), eq(teamName), eq(botUserId), tokenCaptor.capture(), eq(installedByUserId));

    String capturedTokenEnc = tokenCaptor.getValue();
    assertThat(capturedTokenEnc).isNotEqualTo(rawBotToken); // 원문이 아니어야 함
    assertThat(capturedTokenEnc).contains(":"); // enc:{원문} 형태
  }

  // =========================================================================
  // completeAuthorization — 실패 케이스
  // =========================================================================

  /** ok=false 응답은 교환 실패 예외 — 사유는 Slack 의 error 코드이고 저장하지 않는다(WD-2016). */
  @Test
  void completeAuthorization_oauthFailureThrows() {
    ObjectNode oauthResp = MAPPER.createObjectNode();
    oauthResp.put("ok", false);
    oauthResp.put("error", "invalid_code");
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(oauthResp);

    assertExchangeFailure("invalid_code");
  }

  /** 제공자의 HTTP 오류는 상태 코드를 사유로 남긴다. */
  @Test
  void completeAuthorization_httpError_throwsExchangeFailure() {
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenThrow(WebClientResponseException.create(503, "Service Unavailable", null, null, null));

    assertExchangeFailure("http_503");
  }

  /** 제공자에 닿지 못하면 가장 안쪽 원인의 클래스 이름이 사유다. */
  @Test
  void completeAuthorization_connectionFailure_throwsExchangeFailure() {
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenThrow(
            new WebClientRequestException(
                new ConnectException("refused"),
                HttpMethod.POST,
                URI.create("https://slack.com/api/oauth.v2.access"),
                HttpHeaders.EMPTY));

    assertExchangeFailure("ConnectException");
  }

  /** 본문이 빈 200 응답 — 토큰이 없으므로 교환 실패다. */
  @Test
  void completeAuthorization_emptyBody_throwsExchangeFailure() {
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(null);

    assertExchangeFailure("no_access_token");
  }

  /** ok=true 여도 access_token 이 없으면 빈 토큰을 저장하지 않는다. */
  @Test
  void completeAuthorization_okWithoutToken_throwsExchangeFailure() {
    ObjectNode oauthResp = MAPPER.createObjectNode();
    oauthResp.put("ok", true);
    oauthResp.putObject("team").put("id", "T1");
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(oauthResp);

    assertExchangeFailure("no_access_token");
  }

  /** ok=true 여도 팀 ID 가 없거나 비면 빈 team_id 로 저장하지 않는다 — 어느 워크스페이스인지 모르는 설치다. */
  @Test
  void completeAuthorization_okWithoutTeamId_throwsExchangeFailure() {
    ObjectNode withoutTeam = MAPPER.createObjectNode();
    withoutTeam.put("ok", true);
    withoutTeam.put("access_token", "xoxb-token");
    ObjectNode blankTeamId = withoutTeam.deepCopy();
    blankTeamId.putObject("team").put("id", " ");
    // 조직 단위 설치는 team 이 null 로 온다
    ObjectNode nullTeam = withoutTeam.deepCopy();
    nullTeam.putNull("team");
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(withoutTeam, blankTeamId, nullTeam);

    assertExchangeFailure("no_team_id");
    assertExchangeFailure("no_team_id");
    assertExchangeFailure("no_team_id");
  }

  /** 교환 뒤의 암호화 실패는 우리 쪽 결함이라 교환 실패로 감싸지 않는다 — 콜백이 500 으로 남긴다. */
  @Test
  void completeAuthorization_encryptFailure_isNotExchangeFailure() {
    ObjectNode oauthResp = MAPPER.createObjectNode();
    oauthResp.put("ok", true);
    oauthResp.put("access_token", "xoxb-token");
    oauthResp.putObject("team").put("id", "T1");
    when(slackApiClient.oauthV2Access(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(oauthResp);
    var failure = new IllegalStateException("key missing");
    when(encryption.encrypt(anyString())).thenThrow(failure);

    assertThatThrownBy(() -> slackOAuthService.completeAuthorization("code", 1L)).isSameAs(failure);
  }

  /** 교환 실패 예외의 사유를 확인하고, 워크스페이스가 저장되지 않았는지 본다. */
  private void assertExchangeFailure(String reason) {
    assertThatThrownBy(() -> slackOAuthService.completeAuthorization("code", 1L))
        .isInstanceOfSatisfying(
            OAuthTokenExchangeException.class, e -> assertThat(e.getReason()).isEqualTo(reason));
    verifyNoInteractions(slackWorkspaceRepo);
  }

  // =========================================================================
  // linkUser — 성공 케이스
  // =========================================================================

  /**
   * 정상: linkUser 호출 시 usersInfo + openConversation + chatPostMessage 순으로 호출되고, UserChannelBinding이
   * SLACK 타입으로 upsert 되어야 한다.
   */
  @Test
  void linkUser_success_sendsDMAndCreatesBinding() {
    // given
    long userId = 7L;
    long workspaceId = 42L;
    String slackUserId = "U01234ABC";
    String rawBotToken = "xoxb-real-token";
    String encBotToken = "enc:" + rawBotToken;
    String dmChannelId = "D09876XYZ";
    String displayName = "홍길동";

    // 워크스페이스 조회 stub
    SlackWorkspace workspace =
        new SlackWorkspace(
            workspaceId, "T01234567", "Test WS", "U99999", encBotToken, "", null, null, 1L);
    when(slackWorkspaceRepo.findActiveById(workspaceId)).thenReturn(Optional.of(workspace));

    // users.info 응답 stub
    ObjectNode userInfoResp = MAPPER.createObjectNode();
    ObjectNode user = userInfoResp.putObject("user");
    ObjectNode profile = user.putObject("profile");
    profile.put("display_name", displayName);
    when(slackApiClient.usersInfo(eq(rawBotToken), eq(slackUserId))).thenReturn(userInfoResp);

    // conversations.open 응답 stub
    ObjectNode convResp = MAPPER.createObjectNode();
    convResp.put("ok", true);
    ObjectNode channel = convResp.putObject("channel");
    channel.put("id", dmChannelId);
    when(slackApiClient.openConversation(eq(rawBotToken), eq(slackUserId))).thenReturn(convResp);

    // chatPostMessage 응답 stub
    ObjectNode msgResp = MAPPER.createObjectNode();
    msgResp.put("ok", true);
    when(slackApiClient.chatPostMessage(anyString(), anyString(), isNull(), anyString()))
        .thenReturn(msgResp);

    // when
    slackOAuthService.linkUser(userId, workspaceId, slackUserId);

    // then: chatPostMessage가 DM 채널에 호출되었는지 확인
    verify(slackApiClient)
        .chatPostMessage(
            eq(rawBotToken), eq(dmChannelId), isNull(), eq("Smart Fire Hub 채널 연동이 확인되었습니다."));

    // then: UserChannelBinding이 SLACK 타입으로 upsert 되어야 한다
    ArgumentCaptor<UserChannelBinding> captor = forClass(UserChannelBinding.class);
    verify(userChannelBindingRepo).upsert(captor.capture());

    UserChannelBinding saved = captor.getValue();
    assertThat(saved.userId()).isEqualTo(userId);
    assertThat(saved.channelType()).isEqualTo(ChannelType.SLACK);
    assertThat(saved.workspaceId()).isEqualTo(workspaceId);
    assertThat(saved.externalUserId()).isEqualTo(slackUserId);
    assertThat(saved.displayAddress()).isEqualTo("@" + displayName);
    assertThat(saved.status()).isEqualTo("ACTIVE");
    assertThat(saved.lastVerifiedAt()).isNotNull();

    // WD-2035: 사용자별 잠금을 잡고 저장한 뒤에 다른 워크스페이스의 옛 연결을 해제한다
    InOrder order = inOrder(locks, userChannelBindingRepo);
    order.verify(locks).xactLock("slack-link:" + userId);
    order.verify(userChannelBindingRepo).upsert(saved);
    order
        .verify(userChannelBindingRepo)
        .revokeOtherWorkspaces(userId, ChannelType.SLACK, workspaceId);
  }

  /** WD-2035: 끊긴 워크스페이스로는 연동할 수 없고 Slack 을 호출하지 않는다. */
  @Test
  void linkUser_revokedWorkspace_throwsWithoutCallingSlack() {
    when(slackWorkspaceRepo.findActiveById(42L)).thenReturn(Optional.empty());

    assertThatThrownBy(() -> slackOAuthService.linkUser(7L, 42L, "U01234ABC"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(SlackChannel.WORKSPACE_REVOKED_MESSAGE);

    verifyNoInteractions(slackApiClient, userChannelBindingRepo);
  }

  /** WD-2035: 회원 ID 오류면 저장도 옛 연결 해제도 하지 않고, 워크스페이스를 끊지 않으며 ID 를 확인하라고 안내한다. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "user_not_found",
        "users_not_found",
        "user_not_visible",
        "user_disabled",
        "cannot_dm_bot",
        "channel_not_found"
      })
  void linkUser_memberIdError_savesNothing(String error) {
    stubActiveWorkspace();
    when(slackApiClient.openConversation(anyString(), anyString())).thenReturn(slackFailure(error));

    assertLinkRejected("Slack 연동 확인 메시지를 보내지 못했습니다. Slack 회원 ID를 확인해 주세요.");

    verify(slackWorkspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  /** 권한 부족은 사용자가 고칠 수 없으므로 관리자에게 문의하라고 안내한다. */
  @Test
  void linkUser_missingScope_asksAdmin() {
    stubActiveWorkspace();
    when(slackApiClient.openConversation(anyString(), anyString()))
        .thenReturn(slackFailure("missing_scope"));

    assertLinkRejected("Slack 앱의 권한이 부족해 연동 확인 메시지를 보내지 못했습니다. 관리자에게 문의해 주세요.");
  }

  /** 일시 오류와 모르는 오류는 맞는 ID 를 다시 넣게 하지 않고 다시 시도하라고 안내한다. */
  @ParameterizedTest
  @ValueSource(strings = {"ratelimited", "internal_error", "unknown_code"})
  void linkUser_otherError_asksRetryLater(String error) {
    stubActiveWorkspace();
    when(slackApiClient.openConversation(anyString(), anyString())).thenReturn(slackFailure(error));

    assertLinkRejected(RETRY_LATER);

    verify(slackWorkspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  /** 호출 한도 초과는 ok=false 가 아니라 HTTP 429 예외로 온다 — 500 이 아니라 다시 시도 안내가 된다. */
  @Test
  void linkUser_rateLimited_asksRetryLater() {
    stubActiveWorkspace();
    when(slackApiClient.usersInfo(anyString(), anyString()))
        .thenThrow(WebClientResponseException.create(429, "Too Many Requests", null, null, null));

    assertLinkRejected(RETRY_LATER);
  }

  /** 연결 실패도 예외로 온다 — 채널 열기 단계에서 나도 다시 시도 안내가 된다. */
  @Test
  void linkUser_connectFailure_asksRetryLater() {
    stubActiveWorkspace();
    when(slackApiClient.openConversation(anyString(), anyString()))
        .thenThrow(
            new WebClientRequestException(
                new ConnectException("refused"),
                HttpMethod.POST,
                URI.create("https://slack.com/api/conversations.open"),
                HttpHeaders.EMPTY));
    assertLinkRejected(RETRY_LATER);
  }

  /**
   * WD-2035: 토큰이 더는 유효하지 않다는 응답이면 워크스페이스를 끊김으로 표시하고 재연결 안내를 던진다. 코드 목록은 채널 서비스 slack.ts 의
   * SLACK_AUTH_ERRORS 와 같아야 한다.
   */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "token_revoked",
        "account_inactive",
        "invalid_auth",
        "token_expired",
        "not_authed"
      })
  void linkUser_tokenRejected_marksWorkspaceAndSavesNothing(String error) {
    stubActiveWorkspace();
    when(slackApiClient.openConversation(anyString(), anyString())).thenReturn(slackFailure(error));

    assertLinkRejected(SlackChannel.WORKSPACE_REVOKED_MESSAGE);

    verify(slackWorkspaceRepo).markRevokedIfTokenUnchanged(42L, "enc:xoxb-real-token");
  }

  /** WD-2035: 확인 DM 발송이 ok=false 면 채널이 열렸어도 저장하지 않는다. */
  @Test
  void linkUser_postMessageFails_savesNothing() {
    stubActiveWorkspace();
    ObjectNode convResp = MAPPER.createObjectNode();
    convResp.put("ok", true);
    convResp.putObject("channel").put("id", "D1");
    when(slackApiClient.openConversation(anyString(), anyString())).thenReturn(convResp);
    when(slackApiClient.chatPostMessage(anyString(), anyString(), isNull(), anyString()))
        .thenReturn(slackFailure("channel_not_found"));

    assertLinkRejected("Slack 연동 확인 메시지를 보내지 못했습니다. Slack 회원 ID를 확인해 주세요.");
  }

  /** 활성 워크스페이스(42)와 표시 이름 조회를 준비한다. */
  private void stubActiveWorkspace() {
    when(slackWorkspaceRepo.findActiveById(42L))
        .thenReturn(
            Optional.of(
                new SlackWorkspace(
                    42L, "T1", "WS", "B1", "enc:xoxb-real-token", "", null, null, 1L)));
    when(slackApiClient.usersInfo(anyString(), anyString())).thenReturn(MAPPER.createObjectNode());
  }

  /** Slack 의 실패 응답 — HTTP 200 + ok=false. */
  private static ObjectNode slackFailure(String error) {
    ObjectNode resp = MAPPER.createObjectNode();
    resp.put("ok", false);
    resp.put("error", error);
    return resp;
  }

  /** 연동이 안내 문구로 거절되고 연결 저장소에 손대지 않았는지 본다. */
  private void assertLinkRejected(String message) {
    assertThatThrownBy(() -> slackOAuthService.linkUser(7L, 42L, "U01234ABC"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(message);
    verifyNoInteractions(userChannelBindingRepo);
  }

  // =========================================================================
  // authorizeUrl — URL 구성 검증
  // =========================================================================

  /** authorizeUrl이 client_id, scope, state, redirect_uri를 모두 포함해야 한다. */
  @Test
  void authorizeUrl_containsRequiredParams() {
    String state = "test-state-value";

    String url = slackOAuthService.authorizeUrl(state);

    assertThat(url).startsWith("https://slack.com/oauth/v2/authorize");
    assertThat(url).contains("client_id=" + TEST_CLIENT_ID);
    assertThat(url).contains("scope=" + TEST_SCOPES);
    assertThat(url).contains("state=" + state);
    assertThat(url).contains("redirect_uri=" + TEST_REDIRECT_URI);
  }

  // =========================================================================
  // isConfigured — 자격증명 설정 여부 검증
  // =========================================================================

  /** client_id가 설정된 경우 isConfigured()는 true를 반환해야 한다. */
  @Test
  void isConfigured_returnsTrue_whenClientIdIsSet() {
    // given: setUp()에서 clientId = TEST_CLIENT_ID 주입됨

    assertThat(slackOAuthService.isConfigured()).isTrue();
  }

  /** client_id가 빈 문자열인 경우 isConfigured()는 false를 반환해야 한다. */
  @Test
  void isConfigured_returnsFalse_whenClientIdIsBlank() {
    // given: @Value 기본값("")으로 주입되는 미설정 케이스
    ReflectionTestUtils.setField(slackOAuthService, "clientId", "");

    assertThat(slackOAuthService.isConfigured()).isFalse();
  }

  /** client_id가 null인 경우 isConfigured()는 false를 반환해야 한다. */
  @Test
  void isConfigured_returnsFalse_whenClientIdIsNull() {
    // given: 예외적으로 null이 주입된 경우 (방어 코드 검증)
    ReflectionTestUtils.setField(slackOAuthService, "clientId", null);

    assertThat(slackOAuthService.isConfigured()).isFalse();
  }
}
