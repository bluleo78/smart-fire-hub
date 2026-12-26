package com.smartfirehub.notification.inbound;

import static com.smartfirehub.jooq.Tables.PERMISSION;
import static com.smartfirehub.jooq.Tables.ROLE;
import static com.smartfirehub.jooq.Tables.ROLE_PERMISSION;
import static com.smartfirehub.jooq.Tables.USER_ROLE;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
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
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceTenantResolver;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Instant;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WD-2010: 비활성 계정·정지된 멤버의 Slack 메시지가 AI 호출까지 가지 않는지 실제 DB 로 확인한다.
 *
 * <p>테넌트 해석·연결 조회·자격 판정은 실제 빈이고 외부 호출만 mock 이다. 서비스를 손으로 조립하는 까닭은 {@code
 * OAuthCallbackTenantCarryTest} 와 같다 — 컨텍스트 변종을 만들지 않고, {@code @Async} 프록시 없이 같은 스레드에서 끝까지 돌린다.
 */
class SlackInboundInactiveUserIntegrationTest extends IntegrationTestBase {

  private static final String SLACK_USER = "U-WD2010";
  private static final String CHANNEL = "C-WD2010";

  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private SlackWorkspaceRepository workspaceRepo;
  @Autowired private SlackWorkspaceTenantResolver tenantResolver;
  @Autowired private AiSessionRepository aiSessionRepo;
  @Autowired private MemberEligibility memberEligibility;
  @Autowired private UserRepository userRepository;
  @Autowired private MembershipRepository membershipRepository;
  @Autowired private DSLContext dsl;

  private AiAgentBatchClient aiAgentClient;
  private SlackApiClient slackApiClient;
  private AiChatRequestBuilder chatRequestBuilder;
  private SlackInboundService service;

  private long tenantId;
  private Long userId;
  private Long secondUserId;
  private long workspaceId;
  private String teamId;

  /** 활성 사용자가 Slack 을 연결해 둔 워크스페이스를 만든다. */
  @BeforeEach
  void createFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "slack-inactive");
    userId = TenantRlsTestSupport.insertUser(dsl, "slackinactive");
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    grantAiWrite(userId);
    teamId = "T-WD2010-" + TenantRlsTestSupport.nextTenantId();
    TenantContext.set(tenantId);
    workspaceId = workspaceRepo.upsertFromOAuth(teamId, "차단 테스트", "B-WD2010", "enc-bot", userId);
    link(userId);

    aiAgentClient = mock(AiAgentBatchClient.class);
    slackApiClient = mock(SlackApiClient.class);
    chatRequestBuilder = mock(AiChatRequestBuilder.class);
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

  /** AI 권한(ai:write)만 가진 역할을 만들어 준다 — 웹 채팅과 같은 권한이 있어야 Slack 에서도 답한다. */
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

  /** 사용자에게 같은 Slack ID 를 연결한다. */
  private void link(long linkedUserId) {
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            linkedUserId,
            ChannelType.SLACK,
            workspaceId,
            SLACK_USER,
            SLACK_USER,
            null,
            null,
            null,
            "ACTIVE",
            null,
            Instant.now(),
            Instant.now()));
  }

  @AfterEach
  void cleanupFixtures() {
    inTenantFixture(
        tenantId,
        () -> {
          TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId);
          TenantRlsTestSupport.deleteRbacCascade(dsl, tenantId);
        });
    TenantRlsTestSupport.deleteMembership(dsl, userId);
    TenantRlsTestSupport.deleteMembership(dsl, secondUserId);
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
    TenantRlsTestSupport.deleteUser(dsl, secondUserId);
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

  @Test
  void deactivatedThenReactivated_blocksOnlyWhileInactive() {
    send();
    verify(aiAgentClient, times(1)).chat(any());

    userRepository.setActive(userId, false);
    send();
    verify(slackApiClient)
        .postEphemeral(
            "xoxb-test", CHANNEL, SLACK_USER, "계정이 비활성화되어 AI 대화를 할 수 없습니다. 운영자에게 문의하세요.");
    verify(aiAgentClient, times(1)).chat(any());

    // 다시 활성화하면 연결을 새로 하지 않아도 답이 온다
    userRepository.setActive(userId, true);
    send();
    verify(aiAgentClient, times(2)).chat(any());
  }

  @Test
  void suspendedMembership_isBlocked() {
    membershipRepository.updateStatus(userId, tenantId, "SUSPENDED");

    send();

    verify(slackApiClient)
        .postEphemeral(
            "xoxb-test",
            CHANNEL,
            SLACK_USER,
            "이 워크스페이스를 이용할 수 없는 상태라 AI 대화를 할 수 없습니다. 워크스페이스 관리자에게 문의하세요.");
    verify(aiAgentClient, never()).chat(any());
  }

  /** 역할을 회수하면 웹 채팅처럼 Slack 에서도 막힌다. */
  @Test
  void revokedAiPermission_isBlocked() {
    inTenantFixture(
        tenantId, () -> dsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(userId)).execute());

    send();

    verify(slackApiClient)
        .postEphemeral(
            "xoxb-test", CHANNEL, SLACK_USER, "AI 대화를 할 권한이 없습니다. 워크스페이스 관리자에게 권한을 요청하세요.");
    verify(aiAgentClient, never()).chat(any());
  }

  /** 옛 계정을 비활성화하고 새 계정이 같은 Slack ID 를 가져가면(옛 연결 해제, WD-2017) 새 계정으로 답해야 한다. */
  @Test
  void sameSlackIdOnDeactivatedAndActiveAccount_usesActiveAccount() {
    userRepository.setActive(userId, false);
    secondUserId = TenantRlsTestSupport.insertUser(dsl, "slacksecond");
    TenantRlsTestSupport.insertActiveMembership(dsl, secondUserId, tenantId);
    grantAiWrite(secondUserId);
    TenantContext.set(tenantId);
    bindingRepo.revokeOthersByExternalId(workspaceId, SLACK_USER, secondUserId);
    link(secondUserId);

    send();

    verify(aiAgentClient, times(1)).chat(any());
    verify(chatRequestBuilder).prepare(eq(tenantId), eq(secondUserId), any(), eq("hi"), eq(true));
    verify(slackApiClient, never())
        .postEphemeral(anyString(), anyString(), anyString(), anyString());
  }
}
