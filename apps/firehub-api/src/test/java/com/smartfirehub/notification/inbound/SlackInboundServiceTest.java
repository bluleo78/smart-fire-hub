package com.smartfirehub.notification.inbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.ai.dto.AiSessionResponse;
import com.smartfirehub.ai.repository.AiSessionRepository;
import com.smartfirehub.ai.service.AiAgentBatchClient;
import com.smartfirehub.ai.service.AiAgentBatchClient.AgentChatException;
import com.smartfirehub.ai.service.AiAgentBatchClient.ChatReply;
import com.smartfirehub.ai.service.AiChatRequestBuilder;
import com.smartfirehub.ai.service.AiChatRequestBuilder.Prepared;
import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.global.security.MemberEligibility.MemberState;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository.SlackWorkspace;
import com.smartfirehub.notification.repository.SlackWorkspaceTenantResolver;
import com.smartfirehub.notification.repository.SlackWorkspaceTenantResolver.SlackWorkspaceRef;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.dao.DuplicateKeyException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * SlackInboundService 단위 테스트.
 *
 * <p>외부 의존성(SlackApiClient, AiAgentBatchClient 등)은 모두 Mockito mock으로 교체하여 서비스 로직만 검증한다. @Async는
 * 테스트에서 동기 실행되므로 별도 설정 불필요.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class SlackInboundServiceTest {

  @Mock private UserChannelBindingRepository bindingRepo;
  @Mock private SlackWorkspaceRepository workspaceRepo;
  @Mock private SlackWorkspaceTenantResolver tenantResolver;
  @Mock private AiSessionRepository aiSessionRepo;
  @Mock private AiAgentBatchClient aiAgentClient;
  @Mock private AiChatRequestBuilder chatRequestBuilder;
  @Mock private SlackApiClient slackApiClient;
  @Mock private SlackChannel slackChannel;
  @Mock private EncryptionService encryption;
  @Mock private SlackInboundMetrics metrics;
  @Mock private MemberEligibility memberEligibility;

  @InjectMocks private SlackInboundService service;

  private static final String TEAM_ID = "T123";
  private static final String CHANNEL = "C123";
  private static final String SLACK_USER = "U123";
  private static final String TS = "123.456";
  private static final String THREAD_TS = "123.456";
  private static final long USER_ID = 42L;

  /** 같은 Slack ID 를 나중에 연결한 다른 허브 계정(WD-2010). */
  private static final long OTHER_USER_ID = 43L;

  private static final String AGENT_SESSION_ID = "agent-session-abc";
  private static final String BOT_TOKEN = "xoxb-test-token";
  private static final String BOT_TOKEN_ENC = "enc::" + BOT_TOKEN;
  private static final long TENANT_ID = 7L;

  /** 새 스레드(빈 sessionId)용 요청 바디 — 내용은 AiChatRequestBuilder 테스트 몫이라 표식만 둔다. */
  private static final Map<String, Object> NEW_BODY = Map.of("marker", "new");

  /** 기존 세션 이어쓰기용 요청 바디. */
  private static final Map<String, Object> RESUME_BODY = Map.of("marker", "resume");

  private static final String DEACTIVATED_NOTICE = "계정이 비활성화되어 AI 대화를 할 수 없습니다. 운영자에게 문의하세요.";

  private static final String NOT_MEMBER_NOTICE =
      "이 워크스페이스를 이용할 수 없는 상태라 AI 대화를 할 수 없습니다. 워크스페이스 관리자에게 문의하세요.";

  /** 기본 stub 세팅 — 각 테스트에서 필요에 따라 override. */
  @BeforeEach
  void setUp() {
    // 테넌트 해석 stub — permitAll 웹훅에는 컨텍스트가 없으므로 이것이 모든 처리의 전제다.
    when(tenantResolver.resolveByTeamId(TEAM_ID))
        .thenReturn(Optional.of(new SlackWorkspaceRef(1L, TENANT_ID)));

    // 기본: 연결된 사용자는 계정 활성 + 활성 멤버(WD-2010)
    when(memberEligibility.memberState(USER_ID, TENANT_ID)).thenReturn(MemberState.ACTIVE);
    // 기본: 웹 채팅과 같은 AI 권한이 있다
    when(memberEligibility.hasPermission(anyLong(), eq("ai:write"))).thenReturn(true);

    // 워크스페이스 stub
    when(workspaceRepo.findByTeamId(TEAM_ID))
        .thenReturn(
            Optional.of(
                new SlackWorkspace(
                    1L, TEAM_ID, "TestWS", "B001", BOT_TOKEN_ENC, null, null, null, null)));
    when(encryption.decrypt(BOT_TOKEN_ENC)).thenReturn(BOT_TOKEN);

    // 사용자 binding stub
    when(bindingRepo.findAllByExternalId(TEAM_ID, SLACK_USER))
        .thenReturn(List.of(bindingOf(10L, USER_ID)));

    // AI 세션 — 기본: 없음 (새로 생성)
    when(aiSessionRepo.findBySlackContext(TEAM_ID, CHANNEL, THREAD_TS))
        .thenReturn(Optional.empty());
    // 새 스레드는 빈 sessionId 로, 기존 스레드는 그 세션 ID 로 바디를 만든다.
    when(chatRequestBuilder.prepare(TENANT_ID, USER_ID, "", "hi", true))
        .thenReturn(new Prepared(NEW_BODY, null));
    when(chatRequestBuilder.prepare(TENANT_ID, USER_ID, AGENT_SESSION_ID, "hi", true))
        .thenReturn(new Prepared(RESUME_BODY, null));
    when(aiAgentClient.chat(NEW_BODY)).thenReturn(new ChatReply(AGENT_SESSION_ID, "AI 응답 텍스트"));
    when(aiAgentClient.chat(RESUME_BODY)).thenReturn(new ChatReply(AGENT_SESSION_ID, "AI 응답 텍스트"));
  }

  /** SLACK_USER 를 이 허브 사용자에게 이어 둔 연결. */
  private static UserChannelBinding bindingOf(long id, long userId) {
    return new UserChannelBinding(
        id,
        userId,
        ChannelType.SLACK,
        1L,
        SLACK_USER,
        "U123@TestWS",
        null,
        null,
        null,
        "ACTIVE",
        null,
        Instant.now(),
        Instant.now());
  }

  /** 이벤트 JSON 생성 헬퍼. */
  private ObjectNode makeEvent(String text) {
    ObjectMapper om = JsonMapper.builderWithJackson2Defaults().build();
    ObjectNode node = om.createObjectNode();
    node.put("type", "message");
    node.put("channel", CHANNEL);
    node.put("user", SLACK_USER);
    node.put("text", text);
    node.put("ts", TS);
    return node;
  }

  @Test
  @DisplayName("정상 흐름 — 새 스레드는 빈 세션으로 부르고 발급된 세션을 기록한 뒤 replyTo")
  void dispatch_successfulFlow_createsSessionAndReplies() {
    // given
    when(aiSessionRepo.createSlackSession(
            anyLong(), anyString(), anyString(), anyString(), anyString(), anyString()))
        .thenReturn(99L);

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: ai-agent 가 발급한 세션 ID 를 스레드에 기록
    verify(aiSessionRepo)
        .createSlackSession(
            eq(USER_ID),
            eq(AGENT_SESSION_ID),
            eq(TEAM_ID),
            eq(CHANNEL),
            eq(THREAD_TS),
            anyString());

    // AI 호출 확인 — 새 스레드는 빈 sessionId 로 만든 바디
    verify(aiAgentClient).chat(NEW_BODY);

    // replyTo 호출 확인 (workspaceId=1, channel, threadTs, aiResponse)
    verify(slackChannel).replyTo(1L, CHANNEL, THREAD_TS, "AI 응답 텍스트");
  }

  @Test
  @DisplayName("미연동 사용자 — ephemeral 안내 메시지 전송, chat/replyTo 미호출")
  void dispatch_unmappedUser_sendsEphemeralAndReturns() {
    // given: binding 없음
    when(bindingRepo.findAllByExternalId(TEAM_ID, SLACK_USER)).thenReturn(List.of());

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: ephemeral 전송
    verify(slackApiClient).postEphemeral(eq(BOT_TOKEN), eq(CHANNEL), eq(SLACK_USER), anyString());
    // AI 호출 없음
    verify(aiAgentClient, never()).chat(any());
    // replyTo 없음
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("AI chat 예외 — warning reaction + ephemeral 전송")
  void dispatch_aiChatFailure_sendsWarningReaction() {
    // given: AI 호출 예외
    when(aiAgentClient.chat(NEW_BODY)).thenThrow(new RuntimeException("ai-agent timeout"));

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: warning reaction 추가
    verify(slackApiClient).reactionsAdd(BOT_TOKEN, CHANNEL, TS, "warning");
    // 연결 실패 등은 내부 정보라 원문 대신 일반 문구로 안내한다
    verify(slackApiClient)
        .postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, "AI 응답 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.");
    // 실패한 턴의 세션은 기록하지 않는다
    verify(aiSessionRepo, never())
        .createSlackSession(
            anyLong(), anyString(), anyString(), anyString(), anyString(), anyString());
    // replyTo 없음
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("ai-agent error 이벤트 — 그 사용자용 문구를 그대로 본인에게 안내")
  void dispatch_agentErrorEvent_postsAgentMessage() {
    when(aiAgentClient.chat(NEW_BODY))
        .thenThrow(new AgentChatException("AI 인증에 실패했습니다. 설정 › AI 에이전트에서 확인하세요."));

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient).reactionsAdd(BOT_TOKEN, CHANNEL, TS, "warning");
    verify(slackApiClient)
        .postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, "AI 인증에 실패했습니다. 설정 › AI 에이전트에서 확인하세요.");
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("다른 사용자가 시작한 스레드 — 그 세션을 이어 쓰지 않고 거절한다")
  void dispatch_threadOwnedByAnotherUser_refusesWithoutCallingAgent() {
    // 스레드 세션의 주인은 다른 사용자(99)다
    AiSessionResponse othersSession =
        new AiSessionResponse(
            5L,
            99L,
            AGENT_SESSION_ID,
            null,
            null,
            "Slack 대화",
            LocalDateTime.now(),
            LocalDateTime.now(),
            "SLACK",
            TEAM_ID,
            CHANNEL,
            THREAD_TS);
    when(aiSessionRepo.findBySlackContext(TEAM_ID, CHANNEL, THREAD_TS))
        .thenReturn(Optional.of(othersSession));

    service.dispatch(TEAM_ID, makeEvent("hi"));

    // 원래 사용자의 대화 이력이 담긴 세션으로 ai-agent 를 부르지 않는다
    verify(aiAgentClient, never()).chat(any());
    verify(slackApiClient).postEphemeral(eq(BOT_TOKEN), eq(CHANNEL), eq(SLACK_USER), anyString());
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("S3 — Slack 답변은 발송되므로 공유 목적(share)으로 요청을 만들고 웹 채팅용(목적 없음) 바디는 쓰지 않는다")
  void dispatch_buildsRequestWithSharePurpose() {
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // 스펙 §4.3 "Slack 발송 = SHARE" — 목적 없는 4인자 경로(웹 채팅)로 만들면 share_policy 판정이 빠진다.
    verify(chatRequestBuilder).prepare(TENANT_ID, USER_ID, "", "hi", true);
    verify(chatRequestBuilder, never()).prepare(anyLong(), any(), anyString(), anyString());
    verify(chatRequestBuilder, never())
        .prepare(anyLong(), any(), anyString(), anyString(), eq(false));
    verify(aiAgentClient).chat(NEW_BODY);
  }

  @Test
  @DisplayName("AI 자격증명 미설정 — ai-agent 를 부르지 않고 안내 문구를 본인에게만 보인다")
  void dispatch_credentialIncomplete_postsProblemWithoutCallingAgent() {
    String problem = "AI API 키 또는 OAuth 토큰이 설정되지 않았습니다.";
    when(chatRequestBuilder.prepare(TENANT_ID, USER_ID, "", "hi", true))
        .thenReturn(new Prepared(null, problem));

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient).postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, problem);
    verify(aiAgentClient, never()).chat(any());
    verify(aiSessionRepo, never())
        .createSlackSession(
            anyLong(), anyString(), anyString(), anyString(), anyString(), anyString());
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("같은 새 스레드 동시 메시지 — 세션 기록 충돌이 나도 답은 보낸다")
  void dispatch_duplicateSlackSession_stillReplies() {
    when(aiSessionRepo.createSlackSession(
            anyLong(), anyString(), anyString(), anyString(), anyString(), anyString()))
        .thenThrow(new DuplicateKeyException("uk_ai_session_slack_thread"));

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackChannel).replyTo(1L, CHANNEL, THREAD_TS, "AI 응답 텍스트");
  }

  @Test
  @DisplayName("기존 세션 재사용 — 세션 기록 없이 기존 agentSessionId 로 chat")
  void dispatch_existingSessionReused() {
    // given: 이미 존재하는 세션
    AiSessionResponse existingSession =
        new AiSessionResponse(
            5L,
            USER_ID,
            AGENT_SESSION_ID,
            null,
            null,
            "Slack 대화",
            LocalDateTime.now(),
            LocalDateTime.now(),
            "SLACK",
            TEAM_ID,
            CHANNEL,
            THREAD_TS);
    when(aiSessionRepo.findBySlackContext(TEAM_ID, CHANNEL, THREAD_TS))
        .thenReturn(Optional.of(existingSession));

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: 새 세션 기록 없음
    verify(aiSessionRepo, never())
        .createSlackSession(
            anyLong(), anyString(), anyString(), anyString(), anyString(), anyString());

    // 기존 sessionId로 만든 바디로 chat 호출
    verify(aiAgentClient).chat(RESUME_BODY);
    verify(slackChannel).replyTo(1L, CHANNEL, THREAD_TS, "AI 응답 텍스트");
  }

  @Test
  @DisplayName("알 수 없는 워크스페이스 — 아무 외부 호출 없이 반환")
  void dispatch_unknownWorkspace_logsAndReturns() {
    // given: 워크스페이스 없음
    when(workspaceRepo.findByTeamId(TEAM_ID)).thenReturn(Optional.empty());

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: Slack API 호출 없음
    verify(slackApiClient, never())
        .reactionsAdd(anyString(), anyString(), anyString(), anyString());
    verify(slackApiClient, never())
        .postEphemeral(anyString(), anyString(), anyString(), anyString());
    verify(aiAgentClient, never()).chat(any());
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("테넌트 해석 실패 — 이벤트를 조용히 버리고 DB 조회조차 하지 않는다")
  void dispatch_tenantResolutionFails_dropsEventBeforeAnyQuery() {
    // given: 해석기가 0행 (미등록 팀이거나 revoke 된 워크스페이스)
    when(tenantResolver.resolveByTeamId(TEAM_ID)).thenReturn(Optional.empty());

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: 워크스페이스 조회 자체가 일어나지 않아야 한다. 이 순서가 핵심이다 —
    // 해석 전에 조회하면 RLS 아래 조용한 0행이 되어 "unknown workspace" 로 오진된다.
    verify(workspaceRepo, never()).findByTeamId(anyString());
    // 외부로 어떤 반응도 내보내지 않는다 — 응답이 갈리면 team_id 존재 여부가 누출된다.
    verify(slackApiClient, never())
        .reactionsAdd(anyString(), anyString(), anyString(), anyString());
    verify(slackApiClient, never())
        .postEphemeral(anyString(), anyString(), anyString(), anyString());
    verify(slackChannel, never()).replyTo(anyLong(), anyString(), anyString(), anyString());
  }

  @Test
  @DisplayName("본 처리는 해석된 테넌트 컨텍스트 안에서 돈다 — 진입 전 컨텍스트는 복원된다")
  void dispatch_runsBodyInsideResolvedTenantScope() {
    // given: 컨텍스트가 없는 상태를 재현한다(permitAll 웹훅에는 JWT 가 없다).
    TenantContext.clear();
    // 본 처리 중에 실제로 보이는 테넌트 값을 리포지토리 호출 시점에 포착한다.
    // 단순히 "예외가 안 났다" 로는 판별력이 없다 — 값 자체를 봐야 한다.
    AtomicReference<Long> seenInWorkspaceLookup = new AtomicReference<>();
    AtomicReference<Long> seenInSessionCreate = new AtomicReference<>();
    when(workspaceRepo.findByTeamId(TEAM_ID))
        .thenAnswer(
            inv -> {
              seenInWorkspaceLookup.set(TenantContext.get());
              return Optional.of(
                  new SlackWorkspace(
                      1L, TEAM_ID, "TestWS", "B001", BOT_TOKEN_ENC, null, null, null, null));
            });
    when(aiSessionRepo.createSlackSession(
            anyLong(), anyString(), anyString(), anyString(), anyString(), anyString()))
        .thenAnswer(
            inv -> {
              seenInSessionCreate.set(TenantContext.get());
              return 99L;
            });

    // when
    service.dispatch(TEAM_ID, makeEvent("hi"));

    // then: RLS 대상 조회·삽입이 모두 해석된 테넌트 안에서 일어났다.
    assertThat(seenInWorkspaceLookup.get()).isEqualTo(TENANT_ID);
    assertThat(seenInSessionCreate.get()).isEqualTo(TENANT_ID);
    // 그리고 진입 전 상태(컨텍스트 없음)로 복원됐다 — 스레드 풀 재사용 시 남의 테넌트를
    // 물려주지 않기 위한 조건이다.
    assertThat(TenantContext.get()).isNull();
  }

  /**
   * 가드 회귀 보호 — 컨텍스트 없이 본 처리에 진입하면 예외.
   *
   * <p><b>이 단언이 없으면 가드에 판별력이 0이다.</b> {@code dispatch} 를 통해 부르는 테스트는 전부 {@code runScoped} 가 컨텍스트를
   * 세워 주므로 가드를 지워도 초록이다(리뷰 실측). 가드의 존재 이유는 "{@code dispatch} 의 해석·runScoped 배선이 깨졌을 때의 기계적 방어" 이므로,
   * 가장 필요한 시점에 보호가 없으면 안 된다. 그래서 {@code process} 를 직접 부른다.
   */
  @Test
  @DisplayName("가드 — 테넌트 스코프 없이 process 에 진입하면 예외를 던진다")
  void process_withoutTenantScope_throws() {
    TenantContext.clear();

    assertThatThrownBy(() -> service.process(TEAM_ID, makeEvent("hi")))
        .isInstanceOf(IllegalStateException.class)
        // 메시지가 이 지점을 가리켜야 한다 — 발화한 날 운영자가 JobRunr 를 뒤지면 안 된다.
        .hasMessageContaining("Slack inbound")
        .hasMessageContaining(TEAM_ID);

    // 가드가 막았으므로 RLS 대상 조회는 한 번도 일어나지 않아야 한다.
    verify(workspaceRepo, never()).findByTeamId(anyString());
  }

  @Test
  @DisplayName("비활성 계정 — 본인에게만 안내하고 AI 를 부르지 않는다 (WD-2010)")
  void dispatch_deactivatedAccount_postsNoticeWithoutCallingAgent() {
    when(memberEligibility.memberState(USER_ID, TENANT_ID))
        .thenReturn(MemberState.ACCOUNT_DEACTIVATED);

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient).postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, DEACTIVATED_NOTICE);
    verifyNoInteractions(aiSessionRepo, chatRequestBuilder, aiAgentClient, slackChannel);
  }

  @Test
  @DisplayName("활성 멤버가 아님 — 본인에게만 안내하고 AI 를 부르지 않는다 (WD-2010)")
  void dispatch_notActiveMember_postsNoticeWithoutCallingAgent() {
    when(memberEligibility.memberState(USER_ID, TENANT_ID))
        .thenReturn(MemberState.NOT_ACTIVE_MEMBER);

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient).postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, NOT_MEMBER_NOTICE);
    verifyNoInteractions(aiSessionRepo, chatRequestBuilder, aiAgentClient, slackChannel);
  }

  /** 웹 채팅은 ai:write 를 요구한다 — Slack 으로 돌아가면 안 된다. */
  @Test
  @DisplayName("AI 권한이 없는 활성 멤버 — 본인에게만 안내하고 AI 를 부르지 않는다 (WD-2010)")
  void dispatch_withoutAiPermission_postsNoticeWithoutCallingAgent() {
    when(memberEligibility.hasPermission(USER_ID, "ai:write")).thenReturn(false);

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient)
        .postEphemeral(
            BOT_TOKEN, CHANNEL, SLACK_USER, "AI 대화를 할 권한이 없습니다. 워크스페이스 관리자에게 권한을 요청하세요.");
    verifyNoInteractions(aiSessionRepo, chatRequestBuilder, aiAgentClient, slackChannel);
  }

  /** 막힌 사용자가 자기가 시작한 스레드에 다시 써도 앞 세션을 이어 쓰면 안 된다. */
  @Test
  @DisplayName("비활성 계정의 자기 스레드 — 앞 세션을 이어 쓰지 않는다 (WD-2010)")
  void dispatch_deactivatedAccountInOwnThread_doesNotResumeSession() {
    AiSessionResponse ownSession =
        new AiSessionResponse(
            5L,
            USER_ID,
            AGENT_SESSION_ID,
            null,
            null,
            "Slack 대화",
            LocalDateTime.now(),
            LocalDateTime.now(),
            "SLACK",
            TEAM_ID,
            CHANNEL,
            THREAD_TS);
    when(aiSessionRepo.findBySlackContext(TEAM_ID, CHANNEL, THREAD_TS))
        .thenReturn(Optional.of(ownSession));
    when(memberEligibility.memberState(USER_ID, TENANT_ID))
        .thenReturn(MemberState.ACCOUNT_DEACTIVATED);

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient).postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, DEACTIVATED_NOTICE);
    verify(aiAgentClient, never()).chat(any());
    verifyNoInteractions(aiSessionRepo, chatRequestBuilder, slackChannel);
  }

  /** 옛 계정이 비활성화되고 새 계정으로 같은 Slack 을 연결한 사람 — 옛 연결 때문에 막히면 안 된다. */
  @Test
  @DisplayName("같은 Slack ID 의 옛 계정이 비활성 — 쓸 수 있는 새 계정으로 답한다 (WD-2010)")
  void dispatch_sameSlackId_usesFirstActiveAccount() {
    linkTwoAccounts(MemberState.ACCOUNT_DEACTIVATED, MemberState.ACTIVE);
    when(chatRequestBuilder.prepare(TENANT_ID, OTHER_USER_ID, "", "hi", true))
        .thenReturn(new Prepared(NEW_BODY, null));

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(chatRequestBuilder).prepare(TENANT_ID, OTHER_USER_ID, "", "hi", true);
    verify(aiAgentClient).chat(NEW_BODY);
    verify(slackApiClient, never())
        .postEphemeral(anyString(), anyString(), anyString(), anyString());
  }

  /** 연결할 때 Slack ID 의 주인인지 확인하지 않으므로, 나중에 같은 ID 를 적은 사람이 대화를 가져가면 안 된다. */
  @Test
  @DisplayName("같은 Slack ID 의 두 계정이 모두 활성 — 먼저 연결한 계정을 지킨다 (WD-2010)")
  void dispatch_sameSlackId_keepsFirstLinkedAccount() {
    linkTwoAccounts(MemberState.ACTIVE, MemberState.ACTIVE);

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(chatRequestBuilder).prepare(TENANT_ID, USER_ID, "", "hi", true);
    verify(chatRequestBuilder, never())
        .prepare(anyLong(), eq(OTHER_USER_ID), anyString(), anyString(), anyBoolean());
  }

  @Test
  @DisplayName("같은 Slack ID 의 두 계정을 모두 쓸 수 없음 — 먼저 연결한 계정의 까닭을 안내한다 (WD-2010)")
  void dispatch_sameSlackId_noneActive_postsFirstReason() {
    linkTwoAccounts(MemberState.ACCOUNT_DEACTIVATED, MemberState.NOT_ACTIVE_MEMBER);

    service.dispatch(TEAM_ID, makeEvent("hi"));

    verify(slackApiClient).postEphemeral(BOT_TOKEN, CHANNEL, SLACK_USER, DEACTIVATED_NOTICE);
    verifyNoInteractions(aiSessionRepo, chatRequestBuilder, aiAgentClient, slackChannel);
  }

  /** USER_ID 가 먼저, OTHER_USER_ID 가 나중에 같은 Slack ID 를 연결한 상황. */
  private void linkTwoAccounts(MemberState first, MemberState later) {
    when(bindingRepo.findAllByExternalId(TEAM_ID, SLACK_USER))
        .thenReturn(List.of(bindingOf(10L, USER_ID), bindingOf(11L, OTHER_USER_ID)));
    when(memberEligibility.memberState(USER_ID, TENANT_ID)).thenReturn(first);
    when(memberEligibility.memberState(OTHER_USER_ID, TENANT_ID)).thenReturn(later);
  }

  /** 판정을 못 하면 통과시키지 않는다(fail-closed). */
  @Test
  @DisplayName("상태 조회 실패 — AI 를 부르지 않고 예외도 밖으로 내지 않는다 (WD-2010)")
  void dispatch_stateLookupFails_doesNotCallAgent() {
    when(memberEligibility.memberState(USER_ID, TENANT_ID))
        .thenThrow(new RuntimeException("db down"));

    assertThatCode(() -> service.dispatch(TEAM_ID, makeEvent("hi"))).doesNotThrowAnyException();

    verify(aiAgentClient, never()).chat(any());
  }
}
