package com.smartfirehub.notification.channels;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.notification.AuthStrategy;
import com.smartfirehub.notification.BoundChannel;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryContext;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.PermanentFailureReason;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.channels.slack.SlackBlockKitRenderer;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Slack 채널 구현 — BoundChannel SPI.
 *
 * <p>firehub-channel 서비스에 메시지 발송을 위임한다 (ChannelHttpClient 경유). 발송 흐름: 1. UserChannelBinding 조회
 * (workspaceId + externalUserId 필수) 2. SlackWorkspace에서 봇 토큰 복호화 3. Block Kit JSON + fallback 텍스트
 * 렌더링 4. channelHttpClient.send("SLACK", recipient, message) 위임
 *
 * <p>Slack 이 봇 토큰을 거부하면(401 auth_error) 워크스페이스를 끊김으로 표시해, 연동한 모두에게 재인증 필요가 보이게 한다(WD-2035).
 *
 * <p>봇 토큰은 워크스페이스 레벨 → 개별 사용자 refresh 불가 (refreshIfNeeded는 StillValid 반환).
 */
@Component
public class SlackChannel implements BoundChannel {

  private static final Logger log = LoggerFactory.getLogger(SlackChannel.class);

  /** 워크스페이스 연결이 끊겼을 때의 안내 — 발송 실패 상세로 화면에 그대로 보인다. */
  public static final String WORKSPACE_REVOKED_MESSAGE = "Slack 워크스페이스 연결이 끊겼습니다. 관리자가 재연결해야 합니다.";

  /** 저장된 봇 토큰을 복호화하지 못할 때의 안내. */
  private static final String WORKSPACE_UNREADABLE_MESSAGE =
      "저장된 Slack 연결 정보를 읽을 수 없습니다. 관리자가 재연결해야 합니다.";

  /** 사용자 연동이 없거나 불완전할 때의 안내. */
  private static final String LINK_REQUIRED_MESSAGE = "Slack 회원 연동이 필요합니다. 연결을 해제한 뒤 다시 연동해 주세요.";

  private final ChannelHttpClient channelHttpClient;
  private final SlackBlockKitRenderer renderer;
  private final UserChannelBindingRepository bindingRepo;
  private final SlackWorkspaceRepository workspaceRepo;
  private final EncryptionService encryptionService;

  public SlackChannel(
      ChannelHttpClient channelHttpClient,
      SlackBlockKitRenderer renderer,
      UserChannelBindingRepository bindingRepo,
      SlackWorkspaceRepository workspaceRepo,
      EncryptionService encryptionService) {
    this.channelHttpClient = channelHttpClient;
    this.renderer = renderer;
    this.bindingRepo = bindingRepo;
    this.workspaceRepo = workspaceRepo;
    this.encryptionService = encryptionService;
  }

  @Override
  public ChannelType type() {
    return ChannelType.SLACK;
  }

  @Override
  public AuthStrategy authStrategy() {
    return AuthStrategy.BOT_TOKEN;
  }

  @Override
  public boolean requiresBinding() {
    return true;
  }

  /**
   * Slack DM 발송.
   *
   * <p>처리 순서: 1. 활성 binding 조회 → 없으면 BINDING_REQUIRED PermanentFailure 2. binding의
   * workspaceId/externalUserId null 체크 → 없으면 BINDING_REQUIRED PermanentFailure 3. 활성 SlackWorkspace
   * 조회 → 없으면(끊김) TOKEN_EXPIRED PermanentFailure 4. 봇 토큰 복호화 → 실패하면 UNRECOVERABLE PermanentFailure
   * (끊김 표시는 하지 않음) 5. Block Kit 렌더링 6. channelHttpClient.send("SLACK", recipient, message) 위임 7.
   * 401 auth_error → 끊김 표시 후 TOKEN_EXPIRED, 그 밖의 예외(내부 401 포함) → TransientFailure
   */
  @Override
  public DeliveryResult deliver(DeliveryContext ctx) {
    long userId = ctx.recipientUserId();

    // 1. 활성 binding 조회
    var bindingOpt = bindingRepo.findActive(userId, ChannelType.SLACK);
    if (bindingOpt.isEmpty()) {
      log.info("SlackChannel: binding 없음 (userId={}, outboxId={})", userId, ctx.outboxId());
      return new DeliveryResult.PermanentFailure(
          PermanentFailureReason.BINDING_REQUIRED, LINK_REQUIRED_MESSAGE);
    }

    UserChannelBinding binding = bindingOpt.get();

    // 2. workspaceId + externalUserId 필수 체크
    if (binding.workspaceId() == null || binding.externalUserId() == null) {
      log.warn(
          "SlackChannel: binding 필드 누락 (userId={}, workspaceId={}, externalUserId={})",
          userId,
          binding.workspaceId(),
          binding.externalUserId());
      return new DeliveryResult.PermanentFailure(
          PermanentFailureReason.BINDING_REQUIRED, LINK_REQUIRED_MESSAGE);
    }

    // 3. SlackWorkspace 조회 (봇 토큰 원본)
    var workspaceOpt = workspaceRepo.findActiveById(binding.workspaceId());
    if (workspaceOpt.isEmpty()) {
      log.warn(
          "SlackChannel: 끊긴 workspace (userId={}, workspaceId={})", userId, binding.workspaceId());
      return new DeliveryResult.PermanentFailure(
          PermanentFailureReason.TOKEN_EXPIRED, WORKSPACE_REVOKED_MESSAGE);
    }

    var workspace = workspaceOpt.get();

    // 4. 봇 토큰 복호화
    String botToken;
    try {
      botToken = encryptionService.decrypt(workspace.botTokenEnc());
    } catch (Exception e) {
      log.warn(
          "SlackChannel: 봇 토큰 복호화 실패 (userId={}, workspaceId={})",
          userId,
          binding.workspaceId(),
          e);
      return new DeliveryResult.PermanentFailure(
          PermanentFailureReason.UNRECOVERABLE, WORKSPACE_UNREADABLE_MESSAGE);
    }

    // 5. Block Kit 렌더링
    String blocksJson = renderer.renderBlocksJson(ctx.payload());
    String fallbackText = renderer.renderFallbackText(ctx.payload());

    // 6. firehub-channel 서비스에 발송 위임
    // externalUserId를 slackChannelId로 사용 (DM 채널 오픈은 firehub-channel에서 처리)
    Map<String, Object> recipient =
        Map.of("slackBotToken", botToken, "slackChannelId", binding.externalUserId());
    Map<String, Object> message =
        Map.of(
            "blocks", blocksJson,
            "text", fallbackText);

    try {
      channelHttpClient.send("SLACK", recipient, message, null);
      log.info("SlackChannel: 발송 성공 (userId={}, outboxId={})", userId, ctx.outboxId());
      return new DeliveryResult.Sent("slack-" + ctx.outboxId());
    } catch (ChannelHttpException e) {
      if (e.isProviderAuthError()) {
        log.warn("SlackChannel: 봇 토큰 거부 401 (userId={}, outboxId={})", userId, ctx.outboxId());
        markRevoked(workspaceRepo, workspace);
        return new DeliveryResult.PermanentFailure(
            PermanentFailureReason.TOKEN_EXPIRED, WORKSPACE_REVOKED_MESSAGE);
      }
      log.warn(
          "SlackChannel: 발송 오류 {} (userId={}, outboxId={})",
          e.getStatusCode(),
          userId,
          ctx.outboxId());
      return new DeliveryResult.TransientFailure(
          TransientFailureReason.CHANNEL_HTTP_PREFIX + e.getStatusCode(), e);
    } catch (Exception e) {
      // 원본 예외(클래스명 등)는 서버 로그에만 남기고, 사용자에게는 노출하지 않는다.
      log.warn("SlackChannel: 네트워크 오류 (userId={}, outboxId={})", userId, ctx.outboxId(), e);
      return new DeliveryResult.TransientFailure(TransientFailureReason.NETWORK_ERROR, e);
    }
  }

  /**
   * 인바운드 대응용 — thread_ts로 같은 스레드에 텍스트 응답 전송.
   *
   * <p>firehub-channel 서비스에 SLACK send 요청을 위임한다. threadTs를 포함하여 스레드 내 회신으로 처리된다. 봇 토큰이 거부되면 끊김으로
   * 표시한 뒤 원래 예외를 그대로 던진다.
   *
   * @param workspaceId Slack 워크스페이스 PK (slack_workspace.id)
   * @param channel 대상 채널 ID (사용자가 보낸 채널)
   * @param threadTs 원본 메시지 ts (스레드 루트 타임스탬프)
   * @param text 전송할 텍스트 (AI 응답)
   */
  public void replyTo(long workspaceId, String channel, String threadTs, String text) {
    var workspace =
        workspaceRepo
            .findActiveById(workspaceId)
            .orElseThrow(() -> new IllegalStateException("workspace not found: " + workspaceId));
    String botToken = encryptionService.decrypt(workspace.botTokenEnc());

    Map<String, Object> recipient =
        Map.of(
            "slackBotToken", botToken,
            "slackChannelId", channel);
    Map<String, Object> message = Map.of("text", text);

    try {
      channelHttpClient.send("SLACK", recipient, message, threadTs);
    } catch (ChannelHttpException e) {
      if (e.isProviderAuthError()) {
        markRevoked(workspaceRepo, workspace);
      }
      throw e;
    }
  }

  /**
   * 토큰이 거부된 워크스페이스를 끊김으로 표시한다. 발송에 쓴 토큰이 그대로일 때만 바뀐다(재설치 직후 보호). 표시는 부가 작업이라 실패해도 원래의 발송 결과·예외를 바꾸지
   * 않도록 로그만 남긴다. 회원 연동({@code SlackOAuthService})도 같은 규칙으로 쓴다.
   */
  public static void markRevoked(
      SlackWorkspaceRepository workspaceRepo, SlackWorkspaceRepository.SlackWorkspace workspace) {
    try {
      if (workspaceRepo.markRevokedIfTokenUnchanged(workspace.id(), workspace.botTokenEnc())) {
        log.warn("SlackChannel: workspace 끊김 표시 (workspaceId={})", workspace.id());
      }
    } catch (Exception e) {
      // 예외 메시지에 SQL 바인딩 값(봇 토큰 암호문)이 실릴 수 있어 예외 클래스명만 남긴다.
      log.warn(
          "SlackChannel: workspace 끊김 표시 실패 (workspaceId={}, error={})",
          workspace.id(),
          e.getClass().getSimpleName());
    }
  }

  /**
   * Slack 봇 토큰은 워크스페이스 레벨이므로 개별 사용자 refresh 불가.
   *
   * <p>토큰 갱신이 필요하면 워크스페이스 관리자가 OAuth 재설치 필요. 여기서는 항상 StillValid를 반환하여 refresh 로직을 건너뛴다.
   *
   * @param binding 사용자 채널 binding (무시됨)
   * @return 항상 StillValid
   */
  @Override
  public RefreshResult refreshIfNeeded(UserChannelBinding binding) {
    // 봇 토큰은 사용자 레벨이 아닌 워크스페이스 레벨 — 개별 사용자 refresh 지원 안 함
    return new RefreshResult.StillValid();
  }
}
