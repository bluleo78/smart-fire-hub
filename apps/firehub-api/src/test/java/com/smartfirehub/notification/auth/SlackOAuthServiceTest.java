package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.notification.auth.SlackOAuthService.SlackWorkspaceInstalled;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import java.net.ConnectException;
import java.net.URI;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * SlackOAuthService 단위 테스트.
 *
 * <p>SlackApiClient·SlackWorkspaceRepository·EncryptionService를 Mockito로 모킹하여 외부 호출 없이 비즈니스 로직만
 * 검증한다. EncryptionService는 package-private 생성자 제약으로 @Mock을 사용하고, encrypt()가 "enc:{input}" 형태로
 * stub된다.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class SlackOAuthServiceTest {

  @Mock private SlackApiClient slackApiClient;
  @Mock private SlackWorkspaceRepository slackWorkspaceRepo;

  /** EncryptionService는 생성자가 package-private이므로 Mock으로 stub */
  @Mock private EncryptionService encryption;

  @InjectMocks private SlackOAuthService slackOAuthService;

  private static final ObjectMapper MAPPER = JsonMapper.builderWithJackson2Defaults().build();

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
