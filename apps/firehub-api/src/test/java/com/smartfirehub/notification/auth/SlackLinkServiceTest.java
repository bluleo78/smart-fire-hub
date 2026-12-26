package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackLinkCode;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository.SlackWorkspace;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** {@link SlackLinkService} 단위 테스트 — 입력 정규화, DM 문구, Slack 응답 분류를 저장소 없이 본다(WD-2017). */
class SlackLinkServiceTest {

  private static final String SLACK_ID = "U0123456789";

  private final SlackApiClient slack = mock(SlackApiClient.class);
  private final SlackWorkspaceRepository workspaceRepo = mock(SlackWorkspaceRepository.class);
  private final SlackLinkCodeRepository codeRepo = mock(SlackLinkCodeRepository.class);
  private final UserChannelBindingRepository bindingRepo = mock(UserChannelBindingRepository.class);
  private final PlatformLocks locks = mock(PlatformLocks.class);
  private final EncryptionService encryption = mock(EncryptionService.class);
  private final UserRepository userRepo = mock(UserRepository.class);
  private final PasswordEncoder encoder = mock(PasswordEncoder.class);
  private SlackLinkService service;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    service =
        new SlackLinkService(
            slack,
            workspaceRepo,
            codeRepo,
            bindingRepo,
            encryption,
            encoder,
            userRepo,
            locks,
            mock(PlatformTransactionManager.class),
            JsonMapper.builderWithJackson2Defaults().build());
    ReflectionTestUtils.setField(service, "brandName", "Smart Fire Hub");
    SlackWorkspace workspace =
        new SlackWorkspace(42L, "T1", "ws", "UBOT", "enc", "", null, null, 1L);
    when(workspaceRepo.findActiveById(42L)).thenReturn(Optional.of(workspace));
    when(encryption.decrypt("enc")).thenReturn("xoxb");
    when(encoder.encode(anyString())).thenReturn("hash");
    userNamed("홍길동");
    when(slack.usersInfo(anyString(), anyString()))
        .thenReturn(json("{'ok':true,'user':{'id':'" + SLACK_ID + "','real_name':'Gil'}}"));
    when(slack.openConversation(anyString(), anyString(), any()))
        .thenReturn(json("{'ok':true,'channel':{'id':'D1'}}"));
    when(slack.chatPostMessage(anyString(), anyString(), anyString(), anyString(), any()))
        .thenReturn(json("{'ok':true}"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private void userNamed(String name) {
    when(userRepo.findById(7L))
        .thenReturn(
            Optional.of(new UserResponse(7L, "gildong", null, name, true, LocalDateTime.now())));
  }

  private static JsonNode json(String body) {
    return JsonMapper.builderWithJackson2Defaults().build().readTree(body.replace('\'', '"'));
  }

  private void assertCoded(String slackUserId, HttpStatus status, String code) {
    assertThatThrownBy(() -> service.requestCode(7L, 42L, slackUserId))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.status()).isEqualTo(status);
              assertThat(e.code()).isEqualTo(code);
            });
  }

  private String sentText() {
    ArgumentCaptor<String> text = ArgumentCaptor.forClass(String.class);
    verify(slack).chatPostMessage(anyString(), anyString(), anyString(), text.capture(), any());
    return text.getValue();
  }

  /** 실제로 보낸 Block Kit JSON 을 파싱해 돌려준다. */
  private JsonNode sentBlocks() {
    ArgumentCaptor<String> blocks = ArgumentCaptor.forClass(String.class);
    verify(slack).chatPostMessage(anyString(), anyString(), blocks.capture(), anyString(), any());
    return JsonMapper.builderWithJackson2Defaults().build().readTree(blocks.getValue());
  }

  /** verbatim section 하나에 대체 텍스트와 같은 전문이 실렸는지 본다. */
  private void assertVerbatimSection() {
    JsonNode blocks = sentBlocks();
    assertThat(blocks.size()).isEqualTo(1);
    JsonNode section = blocks.path(0);
    assertThat(section.path("type").asString("")).isEqualTo("section");
    assertThat(section.path("text").path("type").asString("")).isEqualTo("mrkdwn");
    assertThat(section.path("text").path("verbatim").asBoolean(false)).isTrue();
    assertThat(section.path("text").path("text").asString("")).isEqualTo(sentText());
  }

  /** 맨 URL·도메인은 이스케이프로 막을 수 없어 Slack 자동 링크를 끄는 verbatim 으로 보낸다. 따옴표·역슬래시 이름도 JSON 이 깨지지 않는다. */
  @ParameterizedTest
  @ValueSource(strings = {"https://evil.example/login", "evil.com", "따\"옴\\표\"}]"})
  void requesterName_isSentInVerbatimSection(String name) {
    userNamed(name);

    service.requestCode(7L, 42L, SLACK_ID);

    assertVerbatimSection();
    assertThat(sentText()).contains(name + " 님의 요청입니다.");
  }

  /** 방향 뒤집기(U+202E)·폭 없는 공백 같은 서식 문자는 지운다. */
  @Test
  void formatCharactersInName_areRemoved() {
    userNamed("홍\u202E길\u200B동\uFEFF");

    service.requestCode(7L, 42L, SLACK_ID);

    assertThat(sentText()).contains(" 홍길동 님의 요청입니다.");
  }

  /** 서식 문자를 지우고 남는 것이 없으면 로그인 이름을 쓴다. */
  @Test
  void nameOfFormatCharactersOnly_fallsBackToUsername() {
    userNamed("\u200B\u202E");

    service.requestCode(7L, 42L, SLACK_ID);

    assertThat(sentText()).contains("gildong 님의 요청입니다.");
  }

  @ParameterizedTest
  @NullSource
  @ValueSource(
      strings = {"", "  ", "U1,U2", "U0123456789\"", "C0123456789", "U123", "U01234567890123"})
  void malformedSlackId_neverCallsSlack(String id) {
    assertCoded(id, HttpStatus.BAD_REQUEST, "SLACK_MEMBER_NOT_FOUND");
    verifyNoInteractions(slack, codeRepo);
  }

  @Test
  void lowercaseAndSpaces_areNormalized() {
    assertThat(service.requestCode(7L, 42L, "  u0123456789 ").slackUserId()).isEqualTo(SLACK_ID);
    verify(slack).usersInfo("xoxb", SLACK_ID);
  }

  @Test
  void displayNameWithSlackMarkup_isEscaped() {
    userNamed("<https://evil|여기>\n\r\n둘째 & 줄");

    service.requestCode(7L, 42L, SLACK_ID);

    assertThat(sentText())
        .contains("&lt;https://evil|여기&gt; 둘째 &amp; 줄 님의 요청입니다.")
        .doesNotContain("\n", "\r", "<", ">");
  }

  @Test
  void blankName_fallsBackToUsername() {
    userNamed("  ");

    service.requestCode(7L, 42L, SLACK_ID);

    assertThat(sentText()).contains("gildong 님의 요청입니다.");
  }

  @Test
  void rateLimitMinutes_roundUp() {
    Instant now = Instant.parse("2026-12-26T10:00:00Z");
    // 다섯 번째로 최근 발송이 30분 1초 뒤에 1시간을 벗어난다 → 31분
    assertThat(SlackLinkService.waitMinutes(sends(now.minusSeconds(1799), 5), now)).isEqualTo(31);
    assertThat(SlackLinkService.waitMinutes(sends(now.minusSeconds(1800), 5), now)).isEqualTo(30);
    assertThat(SlackLinkService.waitMinutes(sends(now.minusMillis(3_599_999), 5), now))
        .isEqualTo(1);
    assertThat(SlackLinkService.waitMinutes(sends(now, 4), now)).isZero();
  }

  private static List<Instant> sends(Instant at, int count) {
    return Collections.nCopies(count, at);
  }

  @Test
  void bothLimitsExceeded_reportsLongerWait() {
    when(codeRepo.recentSendsByRequester(
            org.mockito.ArgumentMatchers.anyLong(), any(), org.mockito.ArgumentMatchers.anyInt()))
        .thenReturn(sends(Instant.now().minusSeconds(3000), 5));
    when(codeRepo.recentSendsByRecipient(
            org.mockito.ArgumentMatchers.anyLong(),
            anyString(),
            any(),
            org.mockito.ArgumentMatchers.anyInt()))
        .thenReturn(sends(Instant.now().minusSeconds(600), 5));

    assertThatThrownBy(() -> service.requestCode(7L, 42L, SLACK_ID))
        .hasMessage("요청이 많아 잠시 보낼 수 없습니다. 50분 뒤 다시 시도해 주세요.");
    verifyNoInteractions(slack);
  }

  /** 없거나 끊긴 워크스페이스 — findActiveById 는 둘 다 빈 값을 준다. */
  @Test
  void inactiveWorkspace_isUnavailable() {
    when(workspaceRepo.findActiveById(42L)).thenReturn(Optional.empty());

    assertCoded(SLACK_ID, HttpStatus.CONFLICT, "SLACK_WORKSPACE_UNAVAILABLE");
    verifyNoInteractions(slack, codeRepo);
  }

  /** 봇 토큰이 거부되면 워크스페이스를 끊김으로 표시한다(WD-2035). */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "token_revoked",
        "account_inactive",
        "invalid_auth",
        "token_expired",
        "not_authed"
      })
  void rejectedToken_marksWorkspaceRevoked(String error) {
    usersInfoAnswers("{'ok':false,'error':'" + error + "'}");

    assertCoded(SLACK_ID, HttpStatus.CONFLICT, "SLACK_WORKSPACE_UNAVAILABLE");
    verify(workspaceRepo).markRevokedIfTokenUnchanged(42L, "enc");
  }

  /** 사용자별 잠금을 잡고 저장한 뒤에 다른 워크스페이스의 옛 연결을 해제한다(WD-2035). */
  @Test
  void confirmCode_locksUserBeforeSaving() {
    when(codeRepo.claimAttempt(eq(7L), eq(42L), eq(SLACK_ID), any()))
        .thenReturn(
            Optional.of(
                new SlackLinkCode(1L, 7L, 42L, SLACK_ID, "@Gil", "hash", Instant.now(), 1)));
    when(encoder.matches("123456", "hash")).thenReturn(true);

    service.confirmCode(7L, 42L, SLACK_ID, "123456");

    InOrder order = inOrder(locks, bindingRepo);
    order.verify(locks).xactLock("slack-link:7");
    order.verify(bindingRepo).upsert(any());
    order.verify(bindingRepo).revokeOtherWorkspaces(7L, ChannelType.SLACK, 42L);
  }

  /** 권한·정책 문제는 토큰이 살아 있어 끊김으로 표시하지 않는다. */
  @Test
  void scopeError_doesNotMarkWorkspaceRevoked() {
    usersInfoAnswers("{'ok':false,'error':'missing_scope'}");

    assertCoded(SLACK_ID, HttpStatus.CONFLICT, "SLACK_WORKSPACE_UNAVAILABLE");
    verify(workspaceRepo, never()).markRevokedIfTokenUnchanged(anyLong(), anyString());
  }

  @Test
  void undecryptableBotToken_isUnavailable() {
    when(encryption.decrypt("enc")).thenThrow(new IllegalStateException("bad key"));

    assertCoded(SLACK_ID, HttpStatus.CONFLICT, "SLACK_WORKSPACE_UNAVAILABLE");
    verifyNoInteractions(slack);
  }

  private void usersInfoAnswers(String body) {
    when(slack.usersInfo(anyString(), anyString())).thenReturn(body == null ? null : json(body));
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "user_not_found",
        "user_not_visible",
        "users_not_found",
        "user_disabled",
        "cannot_dm_bot"
      })
  void memberErrors_areMemberNotFound(String error) {
    usersInfoAnswers("{'ok':false,'error':'" + error + "'}");

    assertCoded(SLACK_ID, HttpStatus.BAD_REQUEST, "SLACK_MEMBER_NOT_FOUND");
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "{'ok':true,'user':{'id':'U9999999999'}}",
        "{'ok':true,'user':{'id':'U0123456789','deleted':true}}",
        "{'ok':true,'user':{'id':'U0123456789','is_bot':true}}"
      })
  void unusableMember_isMemberNotFound(String body) {
    usersInfoAnswers(body);

    assertCoded(SLACK_ID, HttpStatus.BAD_REQUEST, "SLACK_MEMBER_NOT_FOUND");
    verify(slack, never()).openConversation(anyString(), anyString(), any());
  }

  @Test
  void slackbot_isMemberNotFound() {
    usersInfoAnswers("{'ok':true,'user':{'id':'USLACKBOT'}}");

    assertCoded("USLACKBOT", HttpStatus.BAD_REQUEST, "SLACK_MEMBER_NOT_FOUND");
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "invalid_auth",
        "not_authed",
        "account_inactive",
        "token_revoked",
        "token_expired",
        "missing_scope",
        "no_permission",
        "not_allowed_token_type",
        "access_denied",
        "org_login_required",
        "ekm_access_denied",
        "team_access_not_granted",
        "messages_tab_disabled",
        "restricted_action"
      })
  void workspaceErrors_areWorkspaceUnavailable(String error) {
    usersInfoAnswers("{'ok':false,'error':'" + error + "'}");

    assertCoded(SLACK_ID, HttpStatus.CONFLICT, "SLACK_WORKSPACE_UNAVAILABLE");
  }

  @ParameterizedTest
  @NullSource
  @ValueSource(strings = {"{'ok':false,'error':'ratelimited'}", "{'ok':false}", "{}"})
  void otherFailures_areSendFailed(String body) {
    usersInfoAnswers(body);

    assertCoded(SLACK_ID, HttpStatus.SERVICE_UNAVAILABLE, "SLACK_LINK_SEND_FAILED");
    verify(codeRepo, never()).save(any());
  }

  @Test
  void missingDmChannel_isSendFailedWithoutPosting() {
    when(slack.openConversation(anyString(), anyString(), any())).thenReturn(json("{'ok':true}"));

    assertCoded(SLACK_ID, HttpStatus.SERVICE_UNAVAILABLE, "SLACK_LINK_SEND_FAILED");
    verify(slack, never())
        .chatPostMessage(anyString(), anyString(), anyString(), anyString(), any());
  }

  /** 옛 워크스페이스의 연결과 본인 확인 전 연결을 함께 해제한다. 순서는 코드 확인과 같아야 교착하지 않는다. */
  @Test
  void disconnect_dropsCodesThenRevokesActiveAndUnverified() {
    when(bindingRepo.findByUser(7L))
        .thenReturn(
            List.of(
                binding(ChannelType.SLACK, 42L, "UNVERIFIED"),
                binding(ChannelType.SLACK, 43L, "ACTIVE"),
                binding(ChannelType.SLACK, 44L, "REVOKED"),
                binding(ChannelType.KAKAO, null, "ACTIVE")));

    service.disconnect(7L);

    InOrder order = inOrder(codeRepo, locks, bindingRepo);
    order.verify(codeRepo).deleteByUser(7L);
    order.verify(locks).xactLock("slack-link:7");
    order.verify(bindingRepo).findByUser(7L);
    order.verify(bindingRepo).revoke(7L, ChannelType.SLACK, 42L);
    order.verify(bindingRepo).revoke(7L, ChannelType.SLACK, 43L);
    order.verifyNoMoreInteractions();
  }

  private static UserChannelBinding binding(ChannelType type, Long workspaceId, String status) {
    return new UserChannelBinding(
        1L, 7L, type, workspaceId, SLACK_ID, null, null, null, null, status, null, null, null);
  }
}
