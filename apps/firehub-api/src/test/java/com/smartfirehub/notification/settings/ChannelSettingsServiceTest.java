package com.smartfirehub.notification.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.notification.Channel;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.auth.SlackLinkService;
import com.smartfirehub.notification.repository.SlackLinkCode;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.repository.UserChannelPreferenceRepository;
import com.smartfirehub.notification.service.ChannelRegistry;
import com.smartfirehub.notification.settings.dto.ChannelSettingResponse;
import com.smartfirehub.notification.settings.dto.ChannelTestResult;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;

/**
 * ChannelSettingsService 단위 검증 — testChannel()(이슈 #538)과 getSettings() 의 재연결 판정(WD-2024).
 *
 * <p>사용자가 명시적으로 비활성화한 채널은 프론트 disabled 우회(직접 API 호출) 시에도 실제 테스트 발송이 되지 않아야 한다.
 */
@ExtendWith(MockitoExtension.class)
class ChannelSettingsServiceTest {

  @Mock private UserChannelBindingRepository bindingRepo;
  @Mock private UserChannelPreferenceRepository preferenceRepo;
  @Mock private UserRepository userRepository;
  @Mock private ChannelRegistry channelRegistry;
  @Mock private SlackWorkspaceRepository slackWorkspaceRepo;
  @Mock private SlackLinkCodeRepository slackLinkCodeRepo;
  @Mock private AuditLogService auditLogService;
  @Mock private Channel emailChannel;
  // 소속 확인은 ChannelSettingsMemberGuardTest 가 실제 빈으로 본다 — 여기서는 통과시킨다(WD-2031).
  @Mock private MemberEligibility memberEligibility;
  @Mock private SlackLinkService slackLinkService;

  private ChannelSettingsService service;

  private static final long USER_ID = 42L;

  @BeforeEach
  void setUp() {
    service =
        new ChannelSettingsService(
            bindingRepo,
            preferenceRepo,
            userRepository,
            channelRegistry,
            slackWorkspaceRepo,
            slackLinkCodeRepo,
            auditLogService,
            memberEligibility,
            slackLinkService);
  }

  /** 채널이 비활성화(enabled=false)면 binding/이메일 조회 이전에 즉시 실패 응답을 반환해야 한다. */
  @Test
  void testChannel_disabledChannel_returnsFailureWithoutDelivering() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.SLACK)).thenReturn(false);

    ChannelTestResult result = service.testChannel(USER_ID, ChannelType.SLACK);

    assertThat(result.success()).isFalse();
    assertThat(result.message()).contains("비활성화");
    // 비활성 상태면 binding 조회조차 하지 않고 즉시 반환해야 한다 (실제 발송 경로 진입 차단)
    verify(bindingRepo, never()).findActive(eq(USER_ID), any());
  }

  /** EMAIL 채널이 비활성화된 경우에도 동일하게 차단된다. */
  @Test
  void testChannel_disabledEmailChannel_returnsFailureWithoutSendingMail() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(false);

    ChannelTestResult result = service.testChannel(USER_ID, ChannelType.EMAIL);

    assertThat(result.success()).isFalse();
    assertThat(result.message()).contains("비활성화");
    verify(userRepository, never()).findById(any());
    verify(channelRegistry, never()).get(any());
  }

  /** 채널이 활성화된 정상 케이스는 기존과 동일하게 발송이 진행되어야 한다 (회귀 방지). */
  @Test
  void testChannel_enabledEmailChannel_proceedsToDelivery() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(true);
    when(userRepository.findById(USER_ID))
        .thenReturn(
            Optional.of(
                new UserResponse(USER_ID, "user1", "user@example.com", "User", true, null)));
    lenient().when(channelRegistry.get(ChannelType.EMAIL)).thenReturn(emailChannel);
    when(emailChannel.deliver(any())).thenReturn(new DeliveryResult.Sent("msg-1"));

    ChannelTestResult result = service.testChannel(USER_ID, ChannelType.EMAIL);

    assertThat(result.success()).isTrue();
  }

  /**
   * TransientFailure(네트워크 오류) 시 토스트 메시지에 원본 예외 클래스명이 아닌 사용자 친화적인 한국어 문구가 담겨야 한다 (#666). 채널 구현체가
   * reason에 {@code NETWORK_ERROR} 같은 안정적인 코드를 담아도, 이를 그대로 노출하면 사용자가 이해할 수 없으므로 서비스 레이어에서 매핑이 이루어져야
   * 한다.
   */
  @Test
  void testChannel_transientFailure_returnsUserFriendlyMessageNotRawReasonCode() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(true);
    when(userRepository.findById(USER_ID))
        .thenReturn(
            Optional.of(
                new UserResponse(USER_ID, "user1", "user@example.com", "User", true, null)));
    lenient().when(channelRegistry.get(ChannelType.EMAIL)).thenReturn(emailChannel);
    when(emailChannel.deliver(any()))
        .thenReturn(
            new DeliveryResult.TransientFailure(
                com.smartfirehub.notification.TransientFailureReason.NETWORK_ERROR,
                new RuntimeException("Connection refused")));

    ChannelTestResult result = service.testChannel(USER_ID, ChannelType.EMAIL);

    assertThat(result.success()).isFalse();
    assertThat(result.message())
        .doesNotContain("NETWORK_ERROR")
        .doesNotContain("Exception")
        .contains("연결할 수 없습니다");
  }

  /**
   * 영구 실패(SMTP 미설정 등)는 채널이 준 사유만 돌려준다 (WD-304). 웹 토스트가 「테스트 발송 실패: 」를 붙이므로 서버가 「발송 실패: 」를 또 붙이면
   * 「테스트 발송 실패: 발송 실패: …」로 같은 말이 두 번 나왔다. 일시 실패도 같은 이유로 머리말 없이 안내 문구만 준다.
   */
  @Test
  void testChannel_failures_returnReasonWithoutDuplicatedFailurePrefix() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(true);
    when(userRepository.findById(USER_ID))
        .thenReturn(
            Optional.of(
                new UserResponse(USER_ID, "user1", "user@example.com", "User", true, null)));
    lenient().when(channelRegistry.get(ChannelType.EMAIL)).thenReturn(emailChannel);
    String smtpReason = "SMTP 서버가 설정되지 않았습니다 — 관리 › 설정 › 이메일 탭에서 등록하세요";
    when(emailChannel.deliver(any()))
        .thenReturn(
            new DeliveryResult.PermanentFailure(
                com.smartfirehub.notification.PermanentFailureReason.UNRECOVERABLE, smtpReason))
        .thenReturn(
            new DeliveryResult.TransientFailure(
                com.smartfirehub.notification.TransientFailureReason.NETWORK_ERROR,
                new RuntimeException("Connection refused")));

    ChannelTestResult permanent = service.testChannel(USER_ID, ChannelType.EMAIL);
    assertThat(permanent.success()).isFalse();
    assertThat(permanent.message()).isEqualTo(smtpReason);

    ChannelTestResult transientResult = service.testChannel(USER_ID, ChannelType.EMAIL);
    assertThat(transientResult.success()).isFalse();
    assertThat(transientResult.message())
        .doesNotContain("발송 실패")
        .isEqualTo("채널 서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.");
  }

  /** 토큰 갱신 실패는 채널 서버 장애와 다른 문장으로, 사유마다 할 일을 알려 준다(WD-2024). */
  @Test
  void testChannel_tokenRefreshFailures_haveTheirOwnMessages() {
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(true);
    when(userRepository.findById(USER_ID))
        .thenReturn(
            Optional.of(
                new UserResponse(USER_ID, "user1", "user@example.com", "User", true, null)));
    lenient().when(channelRegistry.get(ChannelType.EMAIL)).thenReturn(emailChannel);
    var cause = new RuntimeException("cause");
    when(emailChannel.deliver(any()))
        .thenReturn(
            new DeliveryResult.TransientFailure(TransientFailureReason.TOKEN_REFRESH_FAILED, cause))
        .thenReturn(
            new DeliveryResult.TransientFailure(
                TransientFailureReason.TOKEN_REFRESH_REJECTED, cause))
        .thenReturn(
            new DeliveryResult.TransientFailure(TransientFailureReason.TOKEN_UNREADABLE, cause));

    assertThat(service.testChannel(USER_ID, ChannelType.EMAIL).message())
        .isEqualTo("카카오 연결을 갱신하지 못했습니다. 잠시 후 다시 시도해주세요.");
    assertThat(service.testChannel(USER_ID, ChannelType.EMAIL).message()).contains("카카오 앱 설정");
    assertThat(service.testChannel(USER_ID, ChannelType.EMAIL).message()).contains("「연결 해제」");
  }

  /** KAKAO 의 해당 상태 행만 있는(ACTIVE 없음) 사용자의 설정 응답. */
  private ChannelSettingResponse settingWithOnly(ChannelType type, String status) {
    Instant now = Instant.now();
    when(userRepository.findById(USER_ID)).thenReturn(Optional.empty());
    lenient().when(slackWorkspaceRepo.findFirstActive()).thenReturn(Optional.empty());
    when(bindingRepo.findActive(eq(USER_ID), any())).thenReturn(Optional.empty());
    when(bindingRepo.findByUser(USER_ID))
        .thenReturn(
            List.of(
                new UserChannelBinding(
                    1L, USER_ID, type, null, null, null, "a", "r", now, status, null, now, now)));
    return service.getSettings(USER_ID).stream()
        .filter(r -> r.channel().equals(type.name()))
        .findFirst()
        .orElseThrow();
  }

  /** 발송 중 예외의 원문은 결과에 담지 않고, 채널·사용자와 함께 로그로 남긴다(WD-2031). */
  @Test
  void testChannel_deliverThrows_hidesMessageAndLogs() {
    RuntimeException failure = new IllegalStateException("Decryption failed");
    when(preferenceRepo.isEnabled(USER_ID, ChannelType.EMAIL)).thenReturn(true);
    when(userRepository.findById(USER_ID))
        .thenReturn(Optional.of(new UserResponse(USER_ID, "u", "u@example.com", "u", true, null)));
    when(channelRegistry.get(ChannelType.EMAIL)).thenReturn(emailChannel);
    when(emailChannel.deliver(any())).thenThrow(failure);
    Logger logger = (Logger) LoggerFactory.getLogger(ChannelSettingsService.class);
    ListAppender<ILoggingEvent> appender = new ListAppender<>();
    appender.start();
    logger.addAppender(appender);

    ChannelTestResult result;
    try {
      result = service.testChannel(USER_ID, ChannelType.EMAIL);
    } finally {
      logger.detachAppender(appender);
    }

    assertThat(result.success()).isFalse();
    assertThat(result.message()).isEqualTo("예기치 않은 오류가 발생했습니다. 잠시 후 다시 시도하고, 계속되면 관리자에게 문의하세요.");
    assertThat(appender.list)
        .singleElement()
        .satisfies(
            event -> {
              assertThat(event.getLevel()).isEqualTo(Level.ERROR);
              assertThat(event.getFormattedMessage())
                  .contains("userId=" + USER_ID, "channel=EMAIL");
              assertThat(event.getThrowableProxy().getMessage()).isEqualTo("Decryption failed");
            });
  }

  /** 워크스페이스 7 에 ACTIVE 로 연결한 사용자의 Slack 설정 응답. 활성 여부와 다른 활성 워크스페이스는 인자로 정한다. */
  private ChannelSettingResponse slackSettingWithBinding(
      boolean workspaceActive, Long otherActiveWorkspaceId) {
    Instant now = Instant.now();
    when(userRepository.findById(USER_ID)).thenReturn(Optional.empty());
    when(bindingRepo.findActive(eq(USER_ID), any())).thenReturn(Optional.empty());
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(
            Optional.of(
                new UserChannelBinding(
                    1L,
                    USER_ID,
                    ChannelType.SLACK,
                    7L,
                    "U1",
                    "@kim",
                    null,
                    null,
                    null,
                    "ACTIVE",
                    now,
                    now,
                    now)));
    lenient()
        .when(slackWorkspaceRepo.findActiveById(7L))
        .thenReturn(workspaceActive ? Optional.of(workspace(7L)) : Optional.empty());
    lenient()
        .when(slackWorkspaceRepo.findFirstActive())
        .thenReturn(Optional.ofNullable(otherActiveWorkspaceId).map(this::workspace));
    return service.getSettings(USER_ID).stream()
        .filter(r -> r.channel().equals("SLACK"))
        .findFirst()
        .orElseThrow();
  }

  private SlackWorkspaceRepository.SlackWorkspace workspace(long id) {
    return new SlackWorkspaceRepository.SlackWorkspace(
        id, "T" + id, "ws", "B1", "enc", null, null, null, 1L);
  }

  /** WD-2035: 워크스페이스가 활성이면 연결됨이다. */
  @Test
  void getSettings_slackWorkspaceActive_connected() {
    var slack = slackSettingWithBinding(true, 7L);

    assertThat(slack.connected()).isTrue();
    assertThat(slack.needsReauth()).isFalse();
    assertThat(slack.workspaceId()).isEqualTo(7L);
  }

  /** WD-2035: 끊겼고 다른 활성 워크스페이스가 없으면 연결은 남긴 채 「재인증 필요」다. */
  @Test
  void getSettings_slackWorkspaceRevoked_needsReauth() {
    var slack = slackSettingWithBinding(false, null);

    assertThat(slack.connected()).isTrue();
    assertThat(slack.needsReauth()).isTrue();
    assertThat(slack.workspaceId()).isEqualTo(7L);
  }

  /** WD-2035: 끊겼는데 다른 워크스페이스가 활성이면 미연결로 보이고 새 워크스페이스로 다시 연동하게 한다. */
  @Test
  void getSettings_slackWorkspaceReplaced_requiresRelink() {
    var slack = slackSettingWithBinding(false, 9L);

    assertThat(slack.connected()).isFalse();
    assertThat(slack.needsReauth()).isFalse();
    assertThat(slack.workspaceId()).isEqualTo(9L);
    assertThat(slack.displayAddress()).isEqualTo("Slack");
  }

  /** 만료된 카카오 연결은 「다시 연결 필요」다(WD-2024). */
  @Test
  void getSettings_kakaoTokenExpired_needsReauth() {
    var kakao = settingWithOnly(ChannelType.KAKAO, "TOKEN_EXPIRED");

    assertThat(kakao.connected()).isFalse();
    assertThat(kakao.needsReauth()).isTrue();
  }

  /** 스스로 해제한 카카오 연결은 그냥 미연결이다. */
  @Test
  void getSettings_kakaoRevoked_isJustNotConnected() {
    var kakao = settingWithOnly(ChannelType.KAKAO, "REVOKED");

    assertThat(kakao.connected()).isFalse();
    assertThat(kakao.needsReauth()).isFalse();
  }

  /** Slack 표시는 바꾸지 않는다. */
  @Test
  void getSettings_slackRevoked_stillNeedsReauth() {
    assertThat(settingWithOnly(ChannelType.SLACK, "REVOKED").needsReauth()).isTrue();
  }

  private static final long WORKSPACE_ID = 5L;

  /** 활성 워크스페이스가 있고 이 사용자의 binding 이 주어진 행뿐인 상태를 만든다(WD-2017). */
  private void givenSlack(UserChannelBinding... bindings) {
    when(userRepository.findById(USER_ID)).thenReturn(Optional.empty());
    // 연결된 경우에는 binding 의 워크스페이스를 써서 조회하지 않는다
    lenient()
        .when(slackWorkspaceRepo.findFirstActive())
        .thenReturn(
            Optional.of(
                new SlackWorkspaceRepository.SlackWorkspace(
                    WORKSPACE_ID, "T1", "ws", "B1", "enc", null, null, null, null)));
    when(bindingRepo.findActive(eq(USER_ID), any())).thenReturn(Optional.empty());
    when(bindingRepo.findByUser(USER_ID)).thenReturn(List.of(bindings));
  }

  private static UserChannelBinding slackBinding(long workspaceId, String status) {
    Instant now = Instant.now();
    return new UserChannelBinding(
        1L,
        USER_ID,
        ChannelType.SLACK,
        workspaceId,
        "U0WD2017AA",
        "@minji",
        null,
        null,
        null,
        status,
        null,
        now,
        now);
  }

  private ChannelSettingResponse setting(ChannelType type) {
    return service.getSettings(USER_ID).stream()
        .filter(r -> r.channel().equals(type.name()))
        .findFirst()
        .orElseThrow();
  }

  /** 본인 확인 전 연결은 「확인 필요」로 알리고 저장된 ID 를 되돌려 준다 — 재인증 배지와는 다르다(WD-2017). */
  @Test
  void slackUnverified_exposesNeedsVerificationAndSavedId() {
    givenSlack(slackBinding(WORKSPACE_ID, "UNVERIFIED"));

    var slack = setting(ChannelType.SLACK);

    assertThat(slack.connected()).isFalse();
    assertThat(slack.needsReauth()).isFalse();
    assertThat(slack.displayAddress()).isEqualTo("@minji");
    assertThat(slack.slackLink())
        .isEqualTo(new ChannelSettingResponse.SlackLinkState(true, "U0WD2017AA", null));
  }

  /** 코드를 받고 아직 넣지 않았으면 화면이 코드 입력 단계를 이어 갈 수 있게 ID 와 만료 시각을 준다. */
  @Test
  void slackPendingCode_exposesIdAndExpiry() {
    givenSlack();
    Instant expiresAt = Instant.now().plusSeconds(600);
    when(slackLinkCodeRepo.findUsable(eq(USER_ID), eq(WORKSPACE_ID), any()))
        .thenReturn(
            Optional.of(
                new SlackLinkCode(
                    1L, USER_ID, WORKSPACE_ID, "U0WD2017BB", "@minji", "hash", expiresAt, 0)));

    var link = setting(ChannelType.SLACK).slackLink();

    assertThat(link.needsVerification()).isFalse();
    assertThat(link.slackUserId()).isNull();
    assertThat(link.pendingCode())
        .isEqualTo(new ChannelSettingResponse.SlackLinkState.PendingCode("U0WD2017BB", expiresAt));
  }

  @Test
  void slackConnected_slackLinkIsNull() {
    givenSlack();
    when(bindingRepo.findActive(USER_ID, ChannelType.SLACK))
        .thenReturn(Optional.of(slackBinding(WORKSPACE_ID, "ACTIVE")));
    // 연결한 워크스페이스가 살아 있어야 「연결됨」이다(WD-2035)
    when(slackWorkspaceRepo.findActiveById(WORKSPACE_ID))
        .thenReturn(Optional.of(workspace(WORKSPACE_ID)));

    var slack = setting(ChannelType.SLACK);

    assertThat(slack.connected()).isTrue();
    assertThat(slack.slackLink()).isNull();
  }

  /** 다른 채널은 확인 대기 상태가 있어도 slackLink 를 싣지 않는다. */
  @Test
  void otherChannels_slackLinkIsNull() {
    givenSlack(slackBinding(WORKSPACE_ID, "UNVERIFIED"));

    assertThat(service.getSettings(USER_ID))
        .filteredOn(r -> !r.channel().equals("SLACK"))
        .hasSize(3)
        .allSatisfy(r -> assertThat(r.slackLink()).isNull());
  }

  /** 다른(옛) 워크스페이스의 확인 전 연결로 지금 워크스페이스의 입력란을 채우지 않는다. */
  @Test
  void unverifiedInOtherWorkspace_isNotPrefilled() {
    givenSlack(slackBinding(WORKSPACE_ID + 1, "UNVERIFIED"));

    var slack = setting(ChannelType.SLACK);

    assertThat(slack.displayAddress()).isEqualTo("Slack");
    assertThat(slack.slackLink())
        .isEqualTo(new ChannelSettingResponse.SlackLinkState(false, null, null));
  }
}
