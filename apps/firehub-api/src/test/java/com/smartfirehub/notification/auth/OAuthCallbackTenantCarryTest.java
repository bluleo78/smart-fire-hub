package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.auth.controller.KakaoOAuthController;
import com.smartfirehub.notification.auth.controller.SlackOAuthController;
import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import com.smartfirehub.notification.repository.OAuthStateRepository.ConsumedState;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.ResponseEntity;

/**
 * permitAll OAuth 콜백 2종이 <b>테넌트를 실제로 운반·복원하는가</b>를 검증한다(P2-f Task 5).
 *
 * <p>RLS 정책은 아직 꺼져 있으므로(Task 6) 격리로는 아무것도 증명되지 않는다. 그래서 여기서는 <b>값 자체</b>를 단언한다 — 콜백 안에서 보이는 {@link
 * TenantContext} 값과, 그 안에서 삽입된 행의 {@code tenant_id} 다.
 *
 * <p><b>판별력의 핵심은 컨텍스트를 비우는 것이다.</b> {@code IntegrationTestBase} 가 기본 테넌트(1)를 세워 두므로, 그대로 콜백을 부르면
 * 배선이 하나도 없어도 삽입이 성공한다. 실제 콜백은 Bearer 헤더 없이 도착하므로 그 조건을 재현해야 한다 — 검증 대상 호출 직전에 {@code
 * TenantContext.clear()} 를 부르고, 테스트 트랜잭션으로 감싸지 않는다.
 *
 * <p>외부 OAuth 서비스 호출(Slack {@code oauth.v2.access}, Kakao 토큰 교환)만 mock 으로 대체하고 <b>테넌시 경로는 전부
 * 실제</b>다 — 두 mock 모두 진짜 리포지토리로 upsert 를 수행해, 콜백이 연 컨텍스트 아래에서 GUC 파생 DEFAULT 가 찍히는지까지 본다.
 *
 * <p><b>왜 {@code @MockitoBean} 이 아니라 컨트롤러를 손으로 조립하는가.</b> {@code @MockitoBean} 은 이 클래스만의 Spring
 * 컨텍스트 변종을 만든다 — 컨텍스트 캐시를 한 칸 더 쓰고, 이 클래스만 자기 컨텍스트를 새로 띄운다. 컨트롤러는 생성자 주입만 하는 평범한 클래스라 직접 조립해도 검증
 * 대상(콜백 안의 {@code runScopedGet})은 그대로이고, {@code OAuthStateService}·리포지토리는 실제 빈을 주입하므로 GUC 경로도 전부
 * 실제다. 공유 컨텍스트를 재사용하게 되어 클래스 실행이 0.74s → 0.18s 로 줄었다.
 *
 * <p>대신 이 조립은 <b>AOP 를 거치지 않는다</b>. 지금 두 컨트롤러 모두 프록시가 필요한 애노테이션이 없어 무해하지만, 컨트롤러에
 * {@code @Transactional} 같은 것이 붙는 날에는 이 테스트가 그것을 보지 못한다.
 */
class OAuthCallbackTenantCarryTest extends IntegrationTestBase {

  @Autowired private OAuthStateService stateService;
  @Autowired private SlackWorkspaceRepository workspaceRepo;
  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private DSLContext dsl;

  /** 외부 HTTP 교환만 대체한다. 테넌시 배선은 대체하지 않는다. */
  private SlackOAuthService slackOAuthService;

  private KakaoOAuthService kakaoOAuthService;

  private SlackOAuthController slackController;
  private KakaoOAuthController kakaoController;

  private long tenantId;
  private Long userId;
  private String teamId;

  @BeforeEach
  void createScratchFixtures() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "oauth-carry");
    userId = TenantRlsTestSupport.insertUser(dsl, "oauthcarry");
    teamId = "T-CARRY-" + TenantRlsTestSupport.nextTenantId();
    // 콜백이 연결 시점의 소속·권한을 다시 보므로(WD-2015), 성공 시험의 사용자는 ACTIVE 멤버이자 슬랙 설치 권한자여야 한다.
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, tenantId);
    inTenantFixture(
        tenantId, () -> TenantRlsTestSupport.grantPermission(dsl, userId, "notification:admin"));
    TenantContext.set(tenantId);

    // 컨트롤러를 손으로 조립한다(위 클래스 javadoc 참조). state 서비스는 실제 빈이다.
    slackOAuthService = mock(SlackOAuthService.class);
    kakaoOAuthService = mock(KakaoOAuthService.class);
    slackController =
        new SlackOAuthController(slackOAuthService, stateService, mock(SlackLinkService.class));
    kakaoController = new KakaoOAuthController(kakaoOAuthService, stateService);
  }

  @AfterEach
  void cleanupScratchFixtures() {
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.deleteChannelCascade(dsl, tenantId));
    // oauth_state 는 이 안의 deleteTenants 가 이 테넌트 범위로 좁혀 함께 지운다.
    TenantRlsTestSupport.deleteProvisionedTenantCascade(dsl, fixtureTransactionTemplate, tenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** 인증된 {@code /auth-url} 경로를 흉내 내 state 를 발급한다 — 이때의 테넌트가 운반될 값이다. */
  private String issueStateAs(ChannelType channelType) {
    return TenantContext.runScopedGet(tenantId, () -> stateService.issue(userId, channelType));
  }

  @Test
  void slackCallback_restoresTenantFromStateAndStampsInsertedRow() {
    String state = issueStateAs(ChannelType.SLACK);

    // 콜백 안에서 실제로 보이는 테넌트를 포착하면서, 진짜 리포지토리로 워크스페이스를 심는다.
    AtomicReference<Long> seenTenant = new AtomicReference<>();
    when(slackOAuthService.completeAuthorization(anyString(), anyLong()))
        .thenAnswer(
            inv -> {
              seenTenant.set(TenantContext.get());
              workspaceRepo.upsertFromOAuth(teamId, "운반 테스트", "B-CARRY", "enc-bot", userId);
              return null;
            });

    // permitAll 콜백의 실제 조건: 컨텍스트 없음.
    TenantContext.clear();
    var response = slackController.callback("auth-code", state, null);

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(seenTenant.get()).as("콜백은 state 가 실어 온 테넌트로 스코프를 열어야 한다").isEqualTo(tenantId);
    assertThat(TenantContext.get()).as("콜백이 끝나면 진입 전 상태로 복원돼야 한다").isNull();

    Long stamped =
        inTenantFixture(
            tenantId,
            () ->
                (Long)
                    dsl.fetchValue(
                        "select tenant_id from slack_workspace where team_id = ?", teamId));
    assertThat(stamped).as("콜백이 삽입한 워크스페이스에 그 테넌트가 찍혀야 한다").isEqualTo(tenantId);
  }

  @Test
  void kakaoCallback_restoresTenantFromStateAndStampsInsertedRow() {
    String state = issueStateAs(ChannelType.KAKAO);

    // Slack 쪽과 같은 강도로 본다 — Kakao 는 대안 식별자가 없어 이 운반이 유일한 해법이므로
    // 컨텍스트 값만 보고 넘어가면 정작 가장 취약한 경로의 쓰기가 검증되지 않는다.
    AtomicReference<Long> seenTenant = new AtomicReference<>();
    org.mockito.Mockito.doAnswer(
            inv -> {
              seenTenant.set(TenantContext.get());
              bindingRepo.upsert(
                  new UserChannelBinding(
                      null,
                      userId,
                      ChannelType.KAKAO,
                      null,
                      "kakao-" + userId,
                      "운반 테스트",
                      "enc-access",
                      "enc-refresh",
                      null,
                      "ACTIVE",
                      null,
                      java.time.Instant.now(),
                      java.time.Instant.now()));
              return null;
            })
        .when(kakaoOAuthService)
        .completeAuthorization(anyLong(), anyString());

    TenantContext.clear();
    var response = kakaoController.callback("auth-code", state, null);

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(seenTenant.get()).isEqualTo(tenantId);
    assertThat(TenantContext.get()).isNull();

    Long stamped =
        inTenantFixture(
            tenantId,
            () ->
                (Long)
                    dsl.fetchValue(
                        "select tenant_id from user_channel_binding where user_id = ?", userId));
    assertThat(stamped).as("콜백이 삽입한 바인딩에 그 테넌트가 찍혀야 한다").isEqualTo(tenantId);
  }

  /**
   * fail-closed — state 를 되찾지 못하면 400 이고 <b>쓰기가 일어나지 않는다.</b>
   *
   * <p>조용히 기본 테넌트(1)로 떨어지지 않는지를 본다. 이 경로가 열려 있으면 남의 테넌트에 워크스페이스 가 심어진다.
   */
  @Test
  void slackCallback_unknownState_failsClosedWithoutWriting() {
    TenantContext.clear();

    var response = slackController.callback("auth-code", "존재하지-않는-state", null);

    assertThat(response.getStatusCode().value()).isEqualTo(400);
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
  }

  /**
   * state 를 받은 뒤 운영자가 비활성화한 계정의 콜백은 403 안내로 끝나고 연결을 저장하지 않는다(WD-2000 리뷰 후속) — 카카오·슬랙 모두. 쓴 state 는
   * 소비돼 재활성화 뒤에도 다시 쓸 수 없다.
   */
  @Test
  void callback_accountDeactivatedAfterIssue_rejectsWithoutWriting() {
    String kakaoState = issueStateAs(ChannelType.KAKAO);
    String slackState = issueStateAs(ChannelType.SLACK);
    dsl.execute("update \"user\" set is_active = false where id = ?", userId);

    TenantContext.clear();
    var kakao = kakaoController.callback("auth-code", kakaoState, null);
    var slack = slackController.callback("auth-code", slackState, null);

    for (var response : java.util.List.of(kakao, slack)) {
      assertThat(response.getStatusCode().value()).isEqualTo(403);
      assertThat(response.getBody())
          .contains("계정이 비활성화되어 연결할 수 없습니다")
          .contains("result:'failed'")
          .doesNotContain("window.close()");
    }
    verify(kakaoOAuthService, never()).completeAuthorization(anyLong(), anyString());
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
    assertThat(stateService.consume(kakaoState)).isEmpty();
    assertThat(stateService.consume(slackState)).isEmpty();
  }

  /** 연결을 시작한 뒤 멤버십이 정지된 사용자의 콜백은 토큰 교환 전에 403 안내로 끝난다(WD-2015) — 카카오·슬랙 모두. 판정 뒤 컨텍스트는 남지 않는다. */
  @Test
  void callback_membershipSuspendedAfterIssue_rejectsWithoutWriting() {
    String kakaoState = issueStateAs(ChannelType.KAKAO);
    String slackState = issueStateAs(ChannelType.SLACK);
    dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", userId);

    TenantContext.clear();
    var kakao = kakaoController.callback("auth-code", kakaoState, null);
    var slack = slackController.callback("auth-code", slackState, null);

    for (var response : java.util.List.of(kakao, slack)) {
      assertThat(response.getStatusCode().value()).isEqualTo(403);
      assertThat(response.getBody())
          .contains("이 워크스페이스를 이용할 수 없는 상태라 연결할 수 없습니다")
          .contains("result:'failed'")
          .doesNotContain("window.close()");
    }
    assertThat(TenantContext.get()).isNull();
    verify(kakaoOAuthService, never()).completeAuthorization(anyLong(), anyString());
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
    assertThat(stateService.consume(kakaoState)).isEmpty();
    assertThat(stateService.consume(slackState)).isEmpty();
  }

  /** 연결을 시작한 뒤 관리 역할을 잃으면 슬랙 워크스페이스 설치는 거절된다(WD-2015). */
  @Test
  void slackCallback_adminRoleRevokedAfterIssue_rejectsWithoutWriting() {
    String state = issueStateAs(ChannelType.SLACK);
    revokeRoles();

    TenantContext.clear();
    var response = slackController.callback("auth-code", state, null);

    assertThat(response.getStatusCode().value()).isEqualTo(403);
    assertThat(response.getBody())
        .contains("이 연결을 할 권한이 없습니다")
        .contains("result:'failed'")
        .doesNotContain("window.close()");
    assertThat(TenantContext.get()).isNull();
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
    assertThat(stateService.consume(state)).isEmpty();
  }

  /** 카카오 연결은 본인 계정 연동이라 관리 권한이 없는 일반 멤버도 성공해야 한다(WD-2015). */
  @Test
  void kakaoCallback_memberWithoutAdminPermission_connects() {
    String state = issueStateAs(ChannelType.KAKAO);
    revokeRoles();

    TenantContext.clear();
    var response = kakaoController.callback("auth-code", state, null);

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(response.getBody()).contains("channel:'KAKAO',result:'connected'");
    verify(kakaoOAuthService).completeAuthorization(userId, "auth-code");
  }

  /** 이 워크스페이스에서 사용자에게 준 역할을 모두 거둔다. */
  private void revokeRoles() {
    inTenantFixture(tenantId, () -> TenantRlsTestSupport.revokeRoles(dsl, userId));
  }

  /** 채널 타입이 어긋난 state 도 같은 fail-closed 경로다 — 소비는 되지만 진행하지 않는다. */
  @Test
  void slackCallback_wrongChannelTypeState_failsClosedWithoutWriting() {
    String kakaoState = issueStateAs(ChannelType.KAKAO);

    TenantContext.clear();
    var response = slackController.callback("auth-code", kakaoState, null);

    assertThat(response.getStatusCode().value()).isEqualTo(400);
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
  }

  /**
   * 동의 화면에서 「취소」하면 제공자는 code 없이 error=access_denied 와 state 만 붙여 돌려보낸다(WD-405). 500 JSON 대신 안내 HTML
   * 로 원래 화면에 cancelled 를 알리고 창을 닫으며, state 는 소비돼 다시 쓸 수 없고 아무것도 쓰지 않는다.
   */
  @Test
  void slackCallback_userCancelled_rendersCancelPageAndConsumesState() {
    String state = issueStateAs(ChannelType.SLACK);

    TenantContext.clear();
    var response = slackController.callback(null, state, "access_denied");

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(response.getHeaders().getContentType().toString()).startsWith("text/html");
    assertThat(response.getBody())
        .contains("슬랙 연결을 취소했습니다.")
        .contains("new BroadcastChannel('firehub-oauth')")
        .contains("channel:'SLACK',result:'cancelled'")
        .contains("window.close()");
    assertThat(stateService.consume(state)).as("취소에 쓰인 state 는 다시 쓸 수 없다").isEmpty();
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
  }

  @Test
  void kakaoCallback_userCancelled_rendersCancelPage() {
    String state = issueStateAs(ChannelType.KAKAO);

    TenantContext.clear();
    var response = kakaoController.callback(null, state, "access_denied");

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(response.getBody())
        .contains("카카오 연결을 취소했습니다.")
        .contains("channel:'KAKAO',result:'cancelled'");
    verify(kakaoOAuthService, never()).completeAuthorization(anyLong(), anyString());
  }

  /** 취소가 아닌 제공자 오류는 failed 로 알리고, 제공자가 붙인 문자열은 화면에 이스케이프해 넣는다. */
  @Test
  void slackCallback_providerError_escapesReasonAndReportsFailed() {
    String state = issueStateAs(ChannelType.SLACK);

    TenantContext.clear();
    var response = slackController.callback(null, state, "<script>alert(1)</script>");

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(response.getBody())
        .contains("result:'failed'")
        .contains("&lt;script&gt;alert(1)&lt;/script&gt;")
        .doesNotContain("<script>alert(1)");
  }

  /**
   * 콜백은 공개 경로라 아무 페이지나 {@code ?error=access_denied} 로 열 수 있다. 우리가 발급한 이 채널의 state 가 아니면 원래 화면에 결과를
   * 알리지 않는다 — 다른 사이트가 진행 중인 연결을 「취소됨」으로 꾸며 감시를 끊지 못하게.
   */
  @Test
  void slackCallback_errorWithoutOwnState_doesNotBroadcast() {
    String kakaoState = issueStateAs(ChannelType.KAKAO);

    TenantContext.clear();
    var noState = slackController.callback(null, null, "access_denied");
    var unknown = slackController.callback(null, "존재하지-않는-state", "access_denied");
    var otherChannel = slackController.callback(null, kakaoState, "access_denied");

    for (var response : java.util.List.of(noState, unknown, otherChannel)) {
      assertThat(response.getStatusCode().value()).isEqualTo(200);
      assertThat(response.getBody())
          .contains("슬랙 연결을 취소했습니다.")
          .contains("window.close()")
          .doesNotContain("BroadcastChannel");
    }
  }

  /** state 가 유효하지 않으면 글자 대신 다시 시도하라는 안내 페이지(400)를 보이고, 알리지도 닫지도 않는다. */
  @Test
  void slackCallback_unknownState_rendersRetryPage() {
    TenantContext.clear();
    var response = slackController.callback("auth-code", "존재하지-않는-state", null);

    assertThat(response.getStatusCode().value()).isEqualTo(400);
    assertThat(response.getHeaders().getContentType().toString()).startsWith("text/html");
    assertThat(response.getBody())
        .contains("다시 시도해 주세요")
        .doesNotContain("BroadcastChannel")
        .doesNotContain("window.close()");
  }

  /** error 도 code 도 없으면 400 — 예전처럼 필수 파라미터 누락으로 500 이 나지 않는다. */
  @Test
  void slackCallback_missingCodeWithoutError_returns400() {
    String state = issueStateAs(ChannelType.SLACK);

    TenantContext.clear();
    var response = slackController.callback(null, state, null);

    assertThat(response.getStatusCode().value()).isEqualTo(400);
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
  }

  /** 성공 페이지도 원래 화면에 connected 를 알린다 — 화면이 팝업 닫힘을 기다리지 않고 바로 갱신·안내한다. */
  @Test
  void kakaoCallback_success_reportsConnected() {
    String state = issueStateAs(ChannelType.KAKAO);

    TenantContext.clear();
    var response = kakaoController.callback("auth-code", state, null);

    assertThat(response.getStatusCode().value()).isEqualTo(200);
    assertThat(response.getBody()).contains("channel:'KAKAO',result:'connected'");
  }

  /**
   * 토큰 교환이 실패하면 JSON 원문 대신 409 안내 페이지를 보이고 원래 화면에 failed 를 알린다(WD-2016) — 슬랙·카카오 모두. state 는 이미 소비돼
   * 새로고침하면 400 안내만 보이고 다시 알리지 않는다.
   */
  @Test
  void callback_tokenExchangeFailed_rendersFailurePageAndReportsFailed() {
    var failure = new OAuthTokenExchangeException("invalid_client_secret");
    when(slackOAuthService.completeAuthorization(anyString(), anyLong())).thenThrow(failure);
    doThrow(failure).when(kakaoOAuthService).completeAuthorization(anyLong(), anyString());
    String slackState = issueStateAs(ChannelType.SLACK);
    String kakaoState = issueStateAs(ChannelType.KAKAO);

    TenantContext.clear();
    var slack = slackController.callback("auth-code", slackState, null);
    var kakao = kakaoController.callback("auth-code", kakaoState, null);

    assertFailurePage(slack, 409, "슬랙", "SLACK", "invalid_client_secret");
    assertFailurePage(kakao, 409, "카카오", "KAKAO", "invalid_client_secret");
    assertThat(TenantContext.get()).isNull();

    for (var replay :
        List.of(
            slackController.callback("auth-code", slackState, null),
            kakaoController.callback("auth-code", kakaoState, null))) {
      assertThat(replay.getStatusCode().value()).isEqualTo(400);
      assertThat(replay.getBody()).doesNotContain("BroadcastChannel");
    }
  }

  /** 저장 단계의 예상 못 한 오류도 안내 페이지로 끝내되 500 이다. 예외 메시지는 화면에 싣지 않는다(WD-2016). */
  @Test
  void callback_unexpectedFailure_rendersFailurePageWith500() {
    var failure = new RuntimeException("db detail");
    when(slackOAuthService.completeAuthorization(anyString(), anyLong())).thenThrow(failure);
    doThrow(failure).when(kakaoOAuthService).completeAuthorization(anyLong(), anyString());
    String slackState = issueStateAs(ChannelType.SLACK);
    String kakaoState = issueStateAs(ChannelType.KAKAO);

    TenantContext.clear();
    var slack = slackController.callback("auth-code", slackState, null);
    var kakao = kakaoController.callback("auth-code", kakaoState, null);

    assertFailurePage(slack, 500, "슬랙", "SLACK", "db detail");
    assertFailurePage(kakao, 500, "카카오", "KAKAO", "db detail");
    assertThat(TenantContext.get()).isNull();
  }

  /** 소속·권한을 확인하다 난 오류도 JSON 이 아니라 안내 페이지로 끝나고, 토큰은 교환하지 않는다(WD-2016 리뷰 후속). */
  @Test
  void callback_denialCheckFailure_rendersFailurePageWith500() {
    var failingState = mock(OAuthStateService.class);
    when(failingState.consume("slack-state"))
        .thenReturn(Optional.of(new ConsumedState(userId, ChannelType.SLACK, tenantId)));
    when(failingState.consume("kakao-state"))
        .thenReturn(Optional.of(new ConsumedState(userId, ChannelType.KAKAO, tenantId)));
    when(failingState.findConnectionDenial(any(), any()))
        .thenThrow(new DataAccessResourceFailureException("db detail"));

    TenantContext.clear();
    var slack =
        new SlackOAuthController(slackOAuthService, failingState, mock(SlackLinkService.class))
            .callback("auth-code", "slack-state", null);
    var kakao =
        new KakaoOAuthController(kakaoOAuthService, failingState)
            .callback("auth-code", "kakao-state", null);

    assertFailurePage(slack, 500, "슬랙", "SLACK", "db detail");
    assertFailurePage(kakao, 500, "카카오", "KAKAO", "db detail");
    assertThat(TenantContext.get()).isNull();
    verify(slackOAuthService, never()).completeAuthorization(anyString(), anyLong());
    verify(kakaoOAuthService, never()).completeAuthorization(anyLong(), anyString());
  }

  /** 실패 안내 페이지의 공통 형태 — HTML, 일반 문구, failed 알림, 창은 닫지 않고 내부 사유(hidden)는 없다. */
  private static void assertFailurePage(
      ResponseEntity<String> response, int status, String name, String channel, String hidden) {
    assertThat(response.getStatusCode().value()).isEqualTo(status);
    assertThat(response.getHeaders().getContentType().toString()).startsWith("text/html");
    assertThat(response.getBody())
        .contains(name + " 연결을 완료하지 못했습니다. 이 창을 닫고 원래 화면에서 다시 시도해 주세요. 계속 실패하면 관리자에게 문의하세요.")
        .contains("channel:'" + channel + "',result:'failed'")
        .doesNotContain("window.close()")
        .doesNotContain(hidden);
  }

  /**
   * 운반 자체의 단위 검증 — 컨텍스트 없이 {@code consume} 해도 발급 시점의 테넌트가 돌아온다.
   *
   * <p>이것이 성립하는 이유는 {@code oauth_state} 에 RLS 정책이 <b>없기</b> 때문이다(V106 [R7]). 누군가 "일관성" 을 이유로 이 테이블에
   * 정책을 걸면 이 테스트가 먼저 깨진다.
   */
  @Test
  void consume_returnsIssuingTenant_withoutAnyContext() {
    String state = issueStateAs(ChannelType.SLACK);

    TenantContext.clear();
    var consumed = stateService.consume(state);

    assertThat(consumed).isPresent();
    assertThat(consumed.get().tenantId()).isEqualTo(tenantId);
    assertThat(consumed.get().userId()).isEqualTo(userId);
    // single-use — 두 번째 소비는 empty(콜백 재생 방어).
    assertThat(stateService.consume(state)).isEmpty();
  }
}
