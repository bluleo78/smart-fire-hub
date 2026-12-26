package com.smartfirehub.notification.inbound;

import static com.smartfirehub.jooq.Tables.PERMISSION;
import static com.smartfirehub.jooq.Tables.ROLE;
import static com.smartfirehub.jooq.Tables.ROLE_PERMISSION;
import static com.smartfirehub.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.ai.repository.AiSessionRepository;
import com.smartfirehub.ai.service.AiAgentBatchClient;
import com.smartfirehub.ai.service.AiAgentBatchClient.ChatReply;
import com.smartfirehub.ai.service.AiChatRequestBuilder;
import com.smartfirehub.ai.service.AiChatRequestBuilder.Prepared;
import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.notification.auth.SlackLinkService;
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackLinkCode;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceTenantResolver;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.service.ResolvedRouting;
import com.smartfirehub.notification.service.RoutingResolver;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WD-2017: 본인 확인 전(UNVERIFIED) Slack 연결은 알림도 AI 대화도 받지 않고, 코드를 확인하면 둘 다 돌아오는지 실제 DB 로 확인한다.
 *
 * <p>연결 조회·라우팅·코드 확인은 실제 빈이고 외부 호출만 mock 이다. 서비스를 손으로 조립하는 까닭은 {@code
 * SlackInboundInactiveUserIntegrationTest} 와 같다 — {@code @Async} 프록시 없이 같은 스레드에서 끝까지 돌린다.
 */
class SlackUnverifiedBindingIntegrationTest extends IntegrationTestBase {

  private static final String SLACK_USER = "U0WD2017AA";
  private static final String CHANNEL = "C-WD2017";

  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private SlackWorkspaceRepository workspaceRepo;
  @Autowired private SlackWorkspaceTenantResolver tenantResolver;
  @Autowired private AiSessionRepository aiSessionRepo;
  @Autowired private MemberEligibility memberEligibility;
  @Autowired private RoutingResolver routingResolver;
  @Autowired private SlackLinkService slackLinkService;
  @Autowired private SlackLinkCodeRepository codeRepo;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private DSLContext dsl;

  private AiAgentBatchClient aiAgentClient;
  private SlackApiClient slackApiClient;
  private SlackInboundService service;

  private long tenantId;
  private Long userId;
  private long workspaceId;
  private String teamId;

  /** AI 를 쓸 수 있는 활성 사용자가, 마이그레이션 직후처럼 UNVERIFIED 인 Slack 연결을 가진 상태를 만든다. */
  @BeforeEach
  void createFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "slack-unverified");
    userId = TenantRlsTestSupport.insertUser(dsl, "slackunverified");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    grantAiWrite(userId);
    teamId = "T-WD2017-" + TenantRlsTestSupport.nextTenantId();
    TenantContext.set(tenantId);
    workspaceId = workspaceRepo.upsertFromOAuth(teamId, "확인 테스트", "B-WD2017", "enc-bot", userId);
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            userId,
            ChannelType.SLACK,
            workspaceId,
            SLACK_USER,
            "@minji",
            null,
            null,
            null,
            "UNVERIFIED",
            null,
            Instant.now(),
            Instant.now()));

    aiAgentClient = mock(AiAgentBatchClient.class);
    slackApiClient = mock(SlackApiClient.class);
    AiChatRequestBuilder chatRequestBuilder = mock(AiChatRequestBuilder.class);
    when(chatRequestBuilder.prepare(anyLong(), anyLong(), anyString(), anyString(), anyBoolean()))
        .thenReturn(new Prepared(Map.of(), null));
    // 빈 세션 ID — ai_session 행을 남기지 않아 뒷정리가 늘지 않는다
    when(aiAgentClient.chat(any())).thenReturn(new ChatReply("", "AI 응답"));
    EncryptionService encryption = mock(EncryptionService.class);
    when(encryption.decrypt("enc-bot")).thenReturn("xoxb-test");
    service =
        new SlackInboundService(
            bindingRepo,
            workspaceRepo,
            tenantResolver,
            aiSessionRepo,
            aiAgentClient,
            chatRequestBuilder,
            slackApiClient,
            mock(SlackChannel.class),
            encryption,
            mock(SlackInboundMetrics.class),
            memberEligibility);
  }

  /** AI 권한(ai:write)만 가진 역할을 만들어 준다 — 권한이 있어도 확인 전 연결은 AI 로 가지 않아야 한다. */
  private void grantAiWrite(long granteeId) {
    inTenantFixture(
        tenantId,
        () -> {
          long roleId =
              dsl.insertInto(ROLE)
                  .set(ROLE.NAME, "slack-ai-" + granteeId)
                  .set(ROLE.IS_SYSTEM, false)
                  .returning(ROLE.ID)
                  .fetchSingle(ROLE.ID);
          dsl.insertInto(ROLE_PERMISSION)
              .set(ROLE_PERMISSION.ROLE_ID, roleId)
              .set(
                  ROLE_PERMISSION.PERMISSION_ID,
                  dsl.select(PERMISSION.ID).from(PERMISSION).where(PERMISSION.CODE.eq("ai:write")))
              .execute();
          dsl.insertInto(USER_ROLE)
              .set(USER_ROLE.USER_ID, granteeId)
              .set(USER_ROLE.ROLE_ID, roleId)
              .execute();
        });
  }

  /** 코드·발송 기록은 slack_workspace 삭제를 따라 지워진다. */
  @AfterEach
  void cleanupFixtures() {
    inTenantFixture(
        tenantId,
        () -> {
          TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId);
          TenantRlsTestSupport.deleteRbacCascade(dsl, tenantId);
        });
    TenantRlsTestSupport.deleteMembership(dsl, userId);
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** 웹훅과 같은 조건(테넌트 컨텍스트 없음)으로 메시지 한 건을 보낸다. */
  private void send() {
    ObjectNode event = JsonMapper.builderWithJackson2Defaults().build().createObjectNode();
    event.put("type", "message");
    event.put("channel", CHANNEL);
    event.put("user", SLACK_USER);
    event.put("text", "hi");
    event.put("ts", "123.456");
    TenantContext.clear();
    service.dispatch(teamId, event);
  }

  /** 이 사용자에게 SLACK 알림을 요청했을 때의 라우팅 결과. */
  private ResolvedRouting routeSlack() {
    TenantContext.set(tenantId);
    return routingResolver.resolve(new Recipient(userId, null, Set.of(ChannelType.SLACK)));
  }

  @Test
  void unverifiedBinding_getsLinkGuideAndNoAi() {
    send();

    verify(slackApiClient)
        .postEphemeral(
            eq("xoxb-test"), eq(CHANNEL), eq(SLACK_USER), contains("웹에서 먼저 계정 연동을 진행해주세요"));
    verify(aiAgentClient, never()).chat(any());
  }

  @Test
  void unverifiedBinding_isNotRoutedForNotifications() {
    ResolvedRouting routing = routeSlack();

    assertThat(routing.resolvedChannels()).doesNotContain(ChannelType.SLACK);
    assertThat(routing.skippedReasons()).containsEntry(ChannelType.SLACK, "BINDING_MISSING");
  }

  /** 그 Slack 계정으로 온 코드를 넣으면 알림과 대화가 둘 다 돌아온다. */
  @Test
  void verifiedAgain_restoresBoth() {
    TenantContext.set(tenantId);
    codeRepo.save(
        new SlackLinkCode(
            null,
            userId,
            workspaceId,
            SLACK_USER,
            "@minji",
            passwordEncoder.encode("482913"),
            Instant.now().plusSeconds(600),
            0));
    slackLinkService.confirmCode(userId, workspaceId, SLACK_USER, "482913");

    assertThat(routeSlack().resolvedChannels()).containsExactly(ChannelType.SLACK);
    send();
    verify(aiAgentClient).chat(any());
    verify(slackApiClient, never())
        .postEphemeral(anyString(), anyString(), anyString(), anyString());
  }
}
