package com.smartfirehub.notification.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.notification.auth.SlackLinkService;
import com.smartfirehub.notification.channels.ChannelHttpClient;
import com.smartfirehub.notification.channels.ChannelHttpException;
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.channels.slack.SlackBlockKitRenderer;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.repository.UserChannelPreferenceRepository;
import com.smartfirehub.notification.service.ChannelRegistry;
import com.smartfirehub.notification.service.RoutingResolver;
import com.smartfirehub.notification.settings.dto.ChannelSettingResponse;
import com.smartfirehub.notification.settings.dto.ChannelTestResult;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WD-2035: Slack 봇 토큰이 폐기되면 연동한 모두에게 「재인증 필요」가 보이고 재설치로 복구되는 흐름을 실제 DB 로 확인한다.
 *
 * <p>저장소·암호화·자격 판정은 실제 빈이고 외부 호출(채널 서비스·Slack API)만 mock 이다. 서비스를 손으로 조립하는 까닭은 {@code
 * SlackInboundInactiveUserIntegrationTest} 와 같다 — 컨텍스트 변종을 만들지 않는다.
 */
class SlackWorkspaceRevokedFlowTest extends IntegrationTestBase {

  private static final String OLD_TOKEN = "xoxb-old";
  private static final String NEW_TOKEN = "xoxb-new";

  /** 새 워크스페이스에서 연동할 Slack 회원 ID. */
  private static final String NEW_SLACK_ID = "U0WD2035NEW";

  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private UserChannelPreferenceRepository preferenceRepo;
  @Autowired private SlackWorkspaceRepository workspaceRepo;
  @Autowired private UserRepository userRepository;
  @Autowired private AuditLogService auditLogService;
  @Autowired private MemberEligibility memberEligibility;
  @Autowired private EncryptionService encryption;
  @Autowired private SlackBlockKitRenderer renderer;
  @Autowired private SlackLinkCodeRepository linkCodeRepo;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformLocks locks;
  @Autowired private PlatformTransactionManager transactionManager;
  @Autowired private DSLContext dsl;

  private ChannelHttpClient channelHttpClient;
  private SlackChannel slackChannel;
  private ChannelSettingsService settings;
  private SlackApiClient slackApiClient;
  private SlackLinkService linkService;
  private RoutingResolver routingResolver;

  private final List<Long> userIds = new ArrayList<>();
  private long tenantId;
  private long userA;
  private long userB;
  private long userC;
  private long userD;
  private long workspaceId;
  private String teamId;

  /** a·b·c 는 Slack 을 연동해 두었고 d 는 연동했다가 스스로 해제했다. */
  @BeforeEach
  void createFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "slack-revoked");
    userA = createMember();
    userB = createMember();
    userC = createMember();
    userD = createMember();
    teamId = "T-WD2035-" + TenantRlsTestSupport.nextTenantId();
    TenantContext.set(tenantId);
    workspaceId = install(teamId, OLD_TOKEN);
    for (long userId : userIds) {
      link(userId);
    }

    channelHttpClient = mock(ChannelHttpClient.class);
    slackChannel =
        new SlackChannel(channelHttpClient, renderer, bindingRepo, workspaceRepo, encryption);

    slackApiClient = mock(SlackApiClient.class);
    ObjectNode response = JsonMapper.builderWithJackson2Defaults().build().createObjectNode();
    response.put("ok", true);
    response.putObject("channel").put("id", "D-WD2035");
    response.putObject("user").put("id", NEW_SLACK_ID);
    when(slackApiClient.usersInfo(anyString(), anyString())).thenReturn(response);
    when(slackApiClient.openConversation(anyString(), anyString(), any())).thenReturn(response);
    when(slackApiClient.chatPostMessage(anyString(), anyString(), any(), anyString(), any()))
        .thenReturn(response);
    linkService = newLinkService(bindingRepo);
    settings =
        new ChannelSettingsService(
            bindingRepo,
            preferenceRepo,
            userRepository,
            new ChannelRegistry(List.of(slackChannel)),
            workspaceRepo,
            linkCodeRepo,
            auditLogService,
            memberEligibility,
            linkService);
    ReflectionTestUtils.setField(settings, "brandName", "Smart Fire Hub");

    routingResolver = new RoutingResolver(preferenceRepo, bindingRepo, workspaceRepo);
    settings.disconnectBinding(userD, ChannelType.SLACK);
  }

  @AfterEach
  void cleanupFixtures() {
    TenantContext.clear();
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId));
    userIds.forEach(id -> TenantRlsTestSupport.deleteMembership(dsl, id));
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    userIds.forEach(id -> TenantRlsTestSupport.deleteUser(dsl, id));
  }

  /** 한 사람의 발송 실패로 모두에게 「재인증 필요」가 보이고, 같은 팀 재설치로 모두 복구된다. */
  @Test
  void oneFailure_marksEveryLinkedUser_andReinstallRestoresAll() {
    rejectToken();

    ChannelTestResult failed = settings.testChannel(userA, ChannelType.SLACK);

    assertThat(failed.success()).isFalse();
    assertThat(failed.message()).isEqualTo(SlackChannel.WORKSPACE_REVOKED_MESSAGE);
    for (long userId : List.of(userA, userB, userC)) {
      assertThat(slackSetting(userId).connected()).isTrue();
      assertThat(slackSetting(userId).needsReauth()).isTrue();
    }
    assertThat(slackSetting(userD).connected()).isFalse();

    assertThat(install(teamId, NEW_TOKEN)).isEqualTo(workspaceId);
    acceptToken();

    for (long userId : List.of(userA, userB, userC)) {
      assertThat(slackSetting(userId).connected()).isTrue();
      assertThat(slackSetting(userId).needsReauth()).isFalse();
    }
    assertThat(settings.testChannel(userB, ChannelType.SLACK).success()).isTrue();
  }

  /** 발송 중에 재설치가 끝났으면 옛 토큰의 뒤늦은 실패가 새 연결을 끊지 않는다. */
  @Test
  void lateFailureOfOldToken_doesNotRevokeReinstalledWorkspace() {
    doAnswer(
            invocation -> {
              install(teamId, NEW_TOKEN);
              throw new ChannelHttpException("auth_error", 401);
            })
        .when(channelHttpClient)
        .send(eq("SLACK"), any(), any(), any());

    // 발송이 실제로 시도되고 실패해야 아래 단언이 뜻을 가진다(보내지 않아 안 끊긴 헛통과 방지)
    assertThat(settings.testChannel(userA, ChannelType.SLACK).success()).isFalse();
    verify(channelHttpClient).send(eq("SLACK"), any(), any(), any());

    assertThat(slackSetting(userA).needsReauth()).isFalse();
  }

  /** 끊긴 뒤에는 Slack 만 고른 사용자는 앱 알림으로, 다른 채널도 고른 사용자는 그 채널로만 간다. */
  @Test
  void revoked_routesSlackOnlyUserToChat() {
    rejectToken();
    settings.testChannel(userA, ChannelType.SLACK);

    assertThat(
            routingResolver
                .resolve(new Recipient(userB, null, EnumSet.of(ChannelType.SLACK)))
                .resolvedChannels())
        .containsExactly(ChannelType.CHAT);
    assertThat(
            routingResolver
                .resolve(
                    new Recipient(userB, null, EnumSet.of(ChannelType.SLACK, ChannelType.EMAIL)))
                .resolvedChannels())
        .containsExactly(ChannelType.EMAIL);
  }

  /** 끊긴 상태에서 스스로 해제하면 미연결이 된다. */
  @Test
  void disconnectWhileRevoked_becomesUnlinked() {
    rejectToken();
    settings.testChannel(userA, ChannelType.SLACK);

    settings.disconnectBinding(userA, ChannelType.SLACK);

    assertThat(slackSetting(userA).connected()).isFalse();
    assertThat(bindingRepo.findActive(userA, ChannelType.SLACK)).isEmpty();
  }

  /** 다른 워크스페이스를 설치하면 다시 연동해야 하고, 연동한 뒤에는 새 워크스페이스로 보낸다. */
  @Test
  void differentWorkspace_requiresRelink_andSendsToNewOne() {
    rejectToken();
    settings.testChannel(userA, ChannelType.SLACK);
    long newWorkspaceId = install(teamId + "-NEW", NEW_TOKEN);
    acceptToken();

    ChannelSettingResponse before = slackSetting(userA);
    assertThat(before.connected()).isFalse();
    assertThat(before.needsReauth()).isFalse();
    assertThat(before.workspaceId()).isEqualTo(newWorkspaceId);

    linkService.requestCode(userA, newWorkspaceId, NEW_SLACK_ID);
    linkService.confirmCode(userA, newWorkspaceId, NEW_SLACK_ID, sentCode());

    assertThat(bindingRepo.findByUser(userA))
        .filteredOn(b -> b.workspaceId() == workspaceId)
        .extracting(UserChannelBinding::status)
        .containsExactly("REVOKED");
    assertThat(slackSetting(userA).connected()).isTrue();
    assertThat(settings.testChannel(userA, ChannelType.SLACK).success()).isTrue();
    assertThat(lastSentRecipient()).containsEntry("slackBotToken", NEW_TOKEN);
  }

  /** 옛 연결 해제가 실패하면 새 연결도 저장되지 않는다 — ACTIVE 연결이 둘 남아 옛 워크스페이스로 발송되지 않게. */
  @Test
  void relinkFailure_keepsOldBindingOnly() {
    long newWorkspaceId = install(teamId + "-NEW", NEW_TOKEN);
    UserChannelBindingRepository failingRepo =
        mock(UserChannelBindingRepository.class, delegatesTo(bindingRepo));
    doThrow(new IllegalStateException("revoke failed"))
        .when(failingRepo)
        .revokeOtherWorkspaces(userA, ChannelType.SLACK, newWorkspaceId);
    linkService.requestCode(userA, newWorkspaceId, NEW_SLACK_ID);
    String code = sentCode();

    assertThatThrownBy(
            () ->
                newLinkService(failingRepo).confirmCode(userA, newWorkspaceId, NEW_SLACK_ID, code))
        .hasMessage("revoke failed");

    // 저장이 실제로 시도된 뒤 되돌려졌어야 한다(저장 전에 실패한 헛통과 방지)
    verify(failingRepo).upsert(any());
    assertThat(bindingRepo.findByUser(userA))
        .extracting(UserChannelBinding::workspaceId, UserChannelBinding::status)
        .containsExactly(tuple(workspaceId, "ACTIVE"));
  }

  /** AI 답장 경로에서 토큰이 거부돼도 워크스페이스가 끊김으로 표시된다. */
  @Test
  void replyFailure_marksWorkspaceRevoked() {
    rejectToken();

    assertThatThrownBy(() -> slackChannel.replyTo(workspaceId, "C1", "1.0", "답"))
        .isInstanceOf(ChannelHttpException.class);

    assertThat(slackSetting(userB).needsReauth()).isTrue();
  }

  /** 연결 저장소만 바꿔 끼울 수 있게 연동 서비스를 조립한다 — 나머지는 실제 빈과 Slack mock 이다. */
  private SlackLinkService newLinkService(UserChannelBindingRepository bindings) {
    SlackLinkService service =
        new SlackLinkService(
            slackApiClient,
            workspaceRepo,
            linkCodeRepo,
            bindings,
            encryption,
            passwordEncoder,
            userRepository,
            locks,
            transactionManager,
            JsonMapper.builderWithJackson2Defaults().build());
    ReflectionTestUtils.setField(service, "brandName", "Smart Fire Hub");
    return service;
  }

  /** 테넌트의 ACTIVE 멤버를 만든다. */
  private long createMember() {
    long userId = TenantRlsTestSupport.insertUser(dsl, "slackrevoked");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    userIds.add(userId);
    return userId;
  }

  /** OAuth 설치와 같은 저장 — 같은 팀이면 토큰을 갈고 끊김을 푼다. */
  private long install(String team, String botToken) {
    return workspaceRepo.upsertFromOAuth(
        team, "끊김 테스트", "B-WD2035", encryption.encrypt(botToken), userA);
  }

  /** 지금 워크스페이스에 사용자를 연동한다. */
  private void link(long userId) {
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            userId,
            ChannelType.SLACK,
            workspaceId,
            "U" + userId,
            "@u" + userId,
            null,
            null,
            null,
            "ACTIVE",
            null,
            Instant.now(),
            Instant.now()));
  }

  /** 채널 서비스가 Slack 인증 오류(401 auth_error)를 돌려주게 한다. */
  private void rejectToken() {
    doThrow(new ChannelHttpException("auth_error", 401))
        .when(channelHttpClient)
        .send(eq("SLACK"), any(), any(), any());
  }

  /** 채널 서비스 발송이 다시 성공하게 한다. */
  private void acceptToken() {
    doNothing().when(channelHttpClient).send(eq("SLACK"), any(), any(), any());
  }

  /** 연동 DM 으로 보낸 6자리 확인 코드(WD-2017). */
  private String sentCode() {
    ArgumentCaptor<String> text = ArgumentCaptor.forClass(String.class);
    verify(slackApiClient).chatPostMessage(anyString(), anyString(), any(), text.capture(), any());
    Matcher matcher = Pattern.compile("코드: (\\d{6}) ").matcher(text.getValue());
    assertThat(matcher.find()).isTrue();
    return matcher.group(1);
  }

  /** 마지막 발송에 실린 수신자 정보. */
  @SuppressWarnings("unchecked")
  private Map<String, Object> lastSentRecipient() {
    ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
    verify(channelHttpClient, org.mockito.Mockito.atLeastOnce())
        .send(eq("SLACK"), captor.capture(), any(), any());
    return captor.getValue();
  }

  private ChannelSettingResponse slackSetting(long userId) {
    return settings.getSettings(userId).stream()
        .filter(r -> r.channel().equals("SLACK"))
        .findFirst()
        .orElseThrow();
  }
}
