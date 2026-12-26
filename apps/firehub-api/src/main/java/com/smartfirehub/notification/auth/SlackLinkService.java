package com.smartfirehub.notification.auth;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.channels.SlackChannel;
import com.smartfirehub.notification.channels.slack.SlackApiClient;
import com.smartfirehub.notification.repository.SlackLinkCode;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository.SlackWorkspace;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Slack 연결 본인 확인(WD-2017). 사용자가 적은 Slack 회원 ID 로 6자리 코드를 DM 으로 보내고, 그 코드를 넣어야만 연결을 저장한다 — 남의 ID 를
 * 적어 그 사람의 알림·대화를 가로채지 못하게 한다.
 *
 * <p>클래스에 {@code @Transactional} 을 붙이지 않는다. Slack HTTP 호출은 DB 트랜잭션(잠금·커넥션) 밖에서 해야 하므로 DB 작업만 {@link
 * TransactionTemplate} 으로 감싼다. 코드 원문·봇 토큰·DM 본문은 로그와 DB 에 남기지 않는다.
 */
@Service
public class SlackLinkService {

  private static final Logger log = LoggerFactory.getLogger(SlackLinkService.class);

  /** Slack 회원 ID 형식. 외부 호출 전에 걸러 임의 문자열이 Slack 요청 본문에 들어가지 않게 한다. */
  private static final Pattern MEMBER_ID = Pattern.compile("[UW][A-Z0-9]{8,12}");

  private static final Pattern CODE_FORMAT = Pattern.compile("[0-9]{6}");

  private static final Duration CODE_TTL = Duration.ofMinutes(10);

  /** 발송 상한 — {@link #SEND_WINDOW} 동안 요청한 사람 기준, 받는 Slack ID 기준 각각 이 횟수까지. */
  private static final int SEND_LIMIT = 5;

  private static final Duration SEND_WINDOW = Duration.ofHours(1);

  /** 이보다 오래된 발송 기록은 상한 계산에 쓰이지 않아 지운다. */
  private static final Duration SEND_RETENTION = Duration.ofDays(1);

  /** 회원 ID 가 잘못됐음을 뜻하는 Slack error 코드. */
  private static final Set<String> MEMBER_ERRORS =
      Set.of(
          "user_not_found",
          "user_not_visible",
          "users_not_found",
          "user_disabled",
          "cannot_dm_bot");

  /** 워크스페이스 설치(토큰·권한·정책)가 잘못됐음을 뜻하는 Slack error 코드. */
  private static final Set<String> WORKSPACE_ERRORS =
      Set.of(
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
          "restricted_action");

  /**
   * 봇 토큰이 더는 유효하지 않다는 Slack 오류 코드 — 워크스페이스를 끊김으로 표시한다(WD-2035). 채널 서비스 slack.ts 와 같은 목록이고, 권한·정책
   * 문제(missing_scope 등)는 토큰이 살아 있어 넣지 않는다.
   */
  private static final Set<String> TOKEN_REVOKED_ERRORS =
      Set.of("token_revoked", "account_inactive", "invalid_auth", "token_expired", "not_authed");

  /** 사용자가 해제할 수 있는 연결 상태 — 이미 해제됐거나 만료된 행은 건드리지 않는다. */
  private static final Set<String> DISCONNECTABLE_STATUSES = Set.of("ACTIVE", "UNVERIFIED");

  private static final SecureRandom RNG = new SecureRandom();

  private final SlackApiClient slack;
  private final SlackWorkspaceRepository workspaceRepo;
  private final SlackLinkCodeRepository codeRepo;
  private final UserChannelBindingRepository bindingRepo;
  private final EncryptionService encryption;
  private final PasswordEncoder passwordEncoder;
  private final UserRepository userRepository;
  private final PlatformLocks locks;
  private final TransactionTemplate transaction;
  private final ObjectMapper objectMapper;

  /** 화이트라벨링용 브랜드명 — 확인 DM 문구에 쓴다. */
  @Value("${app.branding.name:Smart Fire Hub}")
  private String brandName;

  public SlackLinkService(
      SlackApiClient slack,
      SlackWorkspaceRepository workspaceRepo,
      SlackLinkCodeRepository codeRepo,
      UserChannelBindingRepository bindingRepo,
      EncryptionService encryption,
      PasswordEncoder passwordEncoder,
      UserRepository userRepository,
      PlatformLocks locks,
      PlatformTransactionManager transactionManager,
      ObjectMapper objectMapper) {
    this.objectMapper = objectMapper;
    this.slack = slack;
    this.workspaceRepo = workspaceRepo;
    this.codeRepo = codeRepo;
    this.bindingRepo = bindingRepo;
    this.encryption = encryption;
    this.passwordEncoder = passwordEncoder;
    this.userRepository = userRepository;
    this.locks = locks;
    this.transaction = new TransactionTemplate(transactionManager);
  }

  /**
   * 확인 코드를 그 Slack 계정의 DM 으로 보낸다. 연결은 바꾸지 않는다.
   *
   * <p>발송 횟수는 Slack 을 부르기 전에 세고 기록한다 — 실패한 시도도 세어야 없는 ID 를 두드려 보는 일이 제한된다. 코드는 DM 이 나간 뒤에만 저장해,
   * 보내기에 실패하면 앞서 받은 코드가 그대로 남는다.
   *
   * @param userId 연결을 요청한 허브 사용자
   * @param workspaceId slack_workspace.id
   * @param slackUserId 사용자가 입력한 Slack 회원 ID (앞뒤 공백·소문자 허용)
   * @return 코드를 받은 회원 ID 와 만료 시각
   * @throws CodedApiException 회원 없음·워크스페이스 문제·발송 실패·횟수 초과
   */
  public SentCode requestCode(long userId, long workspaceId, String slackUserId) {
    String memberId = normalize(slackUserId);
    if (!MEMBER_ID.matcher(memberId).matches()) {
      throw SlackLinkErrors.memberNotFound();
    }
    SlackWorkspace workspace = activeWorkspace(workspaceId);
    reserveSend(userId, workspaceId, memberId);

    String botToken = decryptBotToken(workspace);
    String displayName = verifyMember(workspace, botToken, memberId);
    String dmChannelId =
        call(
                workspace,
                "conversations.open",
                () -> slack.openConversation(botToken, memberId, SlackApiClient.LINK_TIMEOUT))
            .path("channel")
            .path("id")
            .asString("");
    if (dmChannelId.isBlank()) {
      log.warn("Slack 연결 코드 발송 실패: step=conversations.open error=no_channel_id");
      throw SlackLinkErrors.sendFailed();
    }

    String code = String.format(Locale.ROOT, "%06d", RNG.nextInt(1_000_000));
    String text = codeMessage(userId, code);
    String blocks = verbatimBlocks(text);
    call(
        workspace,
        "chat.postMessage",
        () ->
            slack.chatPostMessage(
                botToken, dmChannelId, blocks, text, SlackApiClient.LINK_TIMEOUT));

    Instant expiresAt = Instant.now().plus(CODE_TTL);
    codeRepo.save(
        new SlackLinkCode(
            null,
            userId,
            workspaceId,
            memberId,
            "@" + displayName,
            passwordEncoder.encode(code),
            expiresAt,
            0));
    return new SentCode(memberId, expiresAt);
  }

  /**
   * 코드를 확인하고 맞으면 연결을 저장한다. 같은 Slack ID 를 가진 다른 사용자의 연결은 해제한다 — 지금 그 계정을 쓰는 사람이 확인됐기 때문이다.
   *
   * <p>동시에 확인한 상대와 유일 색인 충돌·교착이 나면 트랜잭션이 통째로 되돌려지므로(PostgreSQL 은 그 트랜잭션을 더 쓸 수 없다) 새 트랜잭션으로 한 번만 다시
   * 한다. 되돌린 시도는 횟수에 남지 않는다.
   *
   * @throws CodedApiException 워크스페이스 문제·코드 틀림(남은 횟수 안내)·코드를 더 쓸 수 없음
   */
  public void confirmCode(long userId, long workspaceId, String slackUserId, String code) {
    String memberId = normalize(slackUserId);
    String input = code == null ? "" : code.strip();
    // 끊긴 설치의 코드로는 연결하지 않는다 — 시도를 차감하기 전에 거절해 코드·기존 연결을 그대로 둔다.
    activeWorkspace(workspaceId);
    Supplier<CodedApiException> attempt =
        () -> transaction.execute(status -> tryConfirm(userId, workspaceId, memberId, input));

    CodedApiException rejection;
    try {
      rejection = attempt.get();
    } catch (DuplicateKeyException | ConcurrencyFailureException e) {
      rejection = attempt.get();
    }
    // 거절 예외는 트랜잭션 밖에서 던진다 — 안에서 던지면 차감한 시도 횟수까지 되돌려져 무한히 맞혀 볼 수 있다.
    if (rejection != null) {
      throw rejection;
    }
  }

  /**
   * 이 사용자의 Slack 연결을 모두 해제한다. 본인 확인 전(UNVERIFIED) 연결도 해제하고, 보내 둔 확인 코드도 지워 해제한 뒤 옛 코드로 다시 연결되지 않게
   * 한다. 해제할 것이 없으면 아무 일도 하지 않는다.
   */
  public void disconnect(long userId) {
    transaction.executeWithoutResult(
        status -> {
          // 코드 → 잠금 → 연결 순서는 tryConfirm 과 같다 — 다르면 동시에 도는 확인과 서로 기다려 교착한다.
          codeRepo.deleteByUser(userId);
          locks.xactLock(userLockKey(userId));
          // 끊긴 옛 워크스페이스의 ACTIVE 와 새 워크스페이스의 확인 전 연결이 함께 있을 수 있다.
          bindingRepo.findByUser(userId).stream()
              .filter(b -> b.channelType() == ChannelType.SLACK)
              .filter(b -> DISCONNECTABLE_STATUSES.contains(b.status()))
              .forEach(b -> bindingRepo.revoke(userId, ChannelType.SLACK, b.workspaceId()));
        });
  }

  /** 한 사용자의 Slack 연결을 바꾸는 일(확인·해제)을 차례로 세우는 잠금 이름. */
  private static String userLockKey(long userId) {
    return "slack-link:" + userId;
  }

  /** 확인 한 번(트랜잭션 안). 거절이면 그 예외를 돌려주고, 연결을 저장했으면 null. */
  private CodedApiException tryConfirm(
      long userId, long workspaceId, String memberId, String code) {
    Instant now = Instant.now();
    // 비교보다 시도 차감이 먼저다 — 행이 잠겨 동시 시도가 줄을 서고 5번을 넘겨 비교하지 못한다.
    SlackLinkCode pending = codeRepo.claimAttempt(userId, workspaceId, memberId, now).orElse(null);
    if (pending == null) {
      return SlackLinkErrors.codeUnusable();
    }
    if (!CODE_FORMAT.matcher(code).matches()
        || !passwordEncoder.matches(code, pending.codeHash())) {
      int remaining = SlackLinkCode.MAX_ATTEMPTS - pending.failedAttempts();
      return remaining > 0
          ? SlackLinkErrors.codeMismatch(remaining)
          : SlackLinkErrors.codeUnusable();
    }
    // 같은 사용자가 서로 다른 워크스페이스로 동시에 연동하면 상대의 커밋 전 행을 못 봐 둘 다 ACTIVE 로 남는다 — 차례로 저장한다(WD-2035).
    locks.xactLock(userLockKey(userId));
    codeRepo.delete(pending.id());
    bindingRepo.revokeOthersByExternalId(workspaceId, memberId, userId);
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            userId,
            ChannelType.SLACK,
            workspaceId,
            memberId,
            pending.displayAddress(),
            null, // Slack 은 개인 토큰 없이 워크스페이스 봇 토큰만 쓴다
            null,
            null,
            "ACTIVE",
            now,
            now,
            now));
    // 다른 워크스페이스의 옛 ACTIVE 연결이 남으면 발송·설정 조회에서 그것이 뽑힐 수 있다(WD-2035).
    bindingRepo.revokeOtherWorkspaces(userId, ChannelType.SLACK, workspaceId);
    return null;
  }

  /** 앞뒤 공백 제거·대문자화 — Slack 회원 ID 는 대문자다. */
  private static String normalize(String slackUserId) {
    return slackUserId == null ? "" : slackUserId.strip().toUpperCase(Locale.ROOT);
  }

  /** 이 테넌트에 설치돼 있고 끊기지 않은 워크스페이스. */
  private SlackWorkspace activeWorkspace(long workspaceId) {
    return workspaceRepo
        .findActiveById(workspaceId)
        .orElseThrow(SlackLinkErrors::workspaceUnavailable);
  }

  /** 발송 상한을 확인하고 이번 발송을 기록한다. 세기와 기록 사이에 다른 요청이 끼지 않게 테넌트 잠금 아래에서 한다. */
  private void reserveSend(long userId, long workspaceId, String memberId) {
    long tenantId = TenantContext.require("Slack 연결 코드 발송");
    transaction.executeWithoutResult(
        status -> {
          codeRepo.lockSends(tenantId);
          // 잠금을 얻은 뒤의 시각을 쓴다.
          Instant now = Instant.now();
          Instant since = now.minus(SEND_WINDOW);
          long wait =
              Math.max(
                  waitMinutes(codeRepo.recentSendsByRequester(userId, since, SEND_LIMIT), now),
                  waitMinutes(
                      codeRepo.recentSendsByRecipient(workspaceId, memberId, since, SEND_LIMIT),
                      now));
          if (wait > 0) {
            throw SlackLinkErrors.rateLimited(wait);
          }
          codeRepo.recordSend(userId, workspaceId, memberId, now);
          codeRepo.deleteSendsBefore(now.minus(SEND_RETENTION));
        });
  }

  /**
   * 다시 보낼 수 있을 때까지의 분(올림, 최소 1). 상한에 못 미치면 0.
   *
   * @param recent 최근 발송 시각(최신순) — 상한 번째 것이 창을 벗어나야 한 번 더 보낼 수 있다
   */
  static long waitMinutes(List<Instant> recent, Instant now) {
    if (recent.size() < SEND_LIMIT) {
      return 0;
    }
    Duration left = Duration.between(now, recent.get(SEND_LIMIT - 1).plus(SEND_WINDOW));
    return Math.max(1, Math.ceilDiv(left.toMillis(), 60_000L));
  }

  /** 워크스페이스 봇 토큰을 복호화한다. 실패는 설치(암호화 키·저장값) 문제라 관리자 안내로 바꾸고 예외 내용은 남기지 않는다. */
  private String decryptBotToken(SlackWorkspace workspace) {
    try {
      return encryption.decrypt(workspace.botTokenEnc());
    } catch (RuntimeException e) {
      log.warn("Slack 연결 코드 발송 실패: step=decrypt error={}", e.getClass().getSimpleName());
      throw SlackLinkErrors.workspaceUnavailable();
    }
  }

  /** users.info 로 코드를 받을 수 있는 사람 계정인지 확인하고 표시 이름을 돌려준다. */
  private String verifyMember(SlackWorkspace workspace, String botToken, String memberId) {
    JsonNode user =
        call(workspace, "users.info", () -> slack.usersInfo(botToken, memberId)).path("user");
    if (!memberId.equals(user.path("id").asString(""))
        || user.path("deleted").asBoolean(false)
        || user.path("is_bot").asBoolean(false)
        || "USLACKBOT".equals(memberId)) {
      throw SlackLinkErrors.memberNotFound();
    }
    String name = user.path("profile").path("display_name").asString("");
    if (name.isBlank()) {
      name = user.path("real_name").asString("");
    }
    return name.isBlank() ? memberId : name;
  }

  /**
   * Slack 호출 하나를 하고 실패를 사용자 안내 예외로 분류한다. 로그에는 단계와 error 코드만 남긴다. 봇 토큰이 거부된 오류면 워크스페이스를 끊김으로
   * 표시한다(WD-2035 — 그 사이 재설치로 토큰이 바뀌었으면 표시하지 않는다).
   */
  private JsonNode call(SlackWorkspace workspace, String step, Supplier<JsonNode> request) {
    JsonNode response;
    try {
      response = request.get();
    } catch (RuntimeException e) {
      // 예외 메시지에는 요청 주소 등이 섞일 수 있어 클래스 이름만 남긴다.
      log.warn("Slack 연결 코드 발송 실패: step={} error={}", step, e.getClass().getSimpleName());
      throw SlackLinkErrors.sendFailed();
    }
    if (response != null && response.path("ok").asBoolean(false)) {
      return response;
    }
    String error = response == null ? "empty_body" : response.path("error").asString("unknown");
    log.warn("Slack 연결 코드 발송 실패: step={} error={}", step, error);
    if (MEMBER_ERRORS.contains(error)) {
      throw SlackLinkErrors.memberNotFound();
    }
    if (TOKEN_REVOKED_ERRORS.contains(error)) {
      SlackChannel.markRevoked(workspaceRepo, workspace);
    }
    if (WORKSPACE_ERRORS.contains(error)) {
      throw SlackLinkErrors.workspaceUnavailable();
    }
    throw SlackLinkErrors.sendFailed();
  }

  /** 확인 DM 본문. 요청자 이름을 함께 알려, 받은 사람이 자기 요청이 아님을 알아챌 수 있게 한다. */
  private String codeMessage(long userId, String code) {
    return brandName
        + " 연동 확인 코드: "
        + code
        + " (10분 동안 유효). "
        + requesterName(userId)
        + " 님의 요청입니다. 직접 요청하지 않았다면 코드를 알려 주지 말고 무시하세요.";
  }

  /**
   * DM 본문을 section 블록 하나로 만든다. {@code verbatim: true} 는 Slack 의 자동 링크를 꺼, 요청자 이름에 적힌 맨 URL·도메인이 링크가
   * 되지 않게 한다. 이름은 사용자가 정하는 값이라 문자열을 이어 붙이지 않고 직렬화한다.
   */
  private String verbatimBlocks(String text) {
    return objectMapper.writeValueAsString(
        List.of(
            Map.of(
                "type",
                "section",
                "text",
                Map.of("type", "mrkdwn", "text", text, "verbatim", true))));
  }

  /** 요청자 표시 이름. 이름은 사용자가 정하는 값이라 링크·새 줄을 만들지 못하게 무력화한다. */
  private String requesterName(long userId) {
    return userRepository
        .findById(userId)
        .map(
            (UserResponse user) -> {
              String name = sanitize(user.name());
              return name.isEmpty() ? sanitize(user.username()) : name;
            })
        .orElse("");
  }

  /** 서식 문자(방향 뒤집기·폭 없는 공백)를 지우고, 공백·제어 문자는 공백 하나로, Slack 제어 문자는 이스케이프한다. */
  private static String sanitize(String name) {
    if (name == null) {
      return "";
    }
    return name.replaceAll("\\p{Cf}+", "")
        .replaceAll("[\\s\\p{Cc}\\p{Zl}\\p{Zp}]+", " ")
        .strip()
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;");
  }

  /**
   * 코드 발송 결과.
   *
   * @param slackUserId 코드를 받은 Slack 회원 ID(정규화된 값)
   * @param expiresAt 코드 만료 시각
   */
  public record SentCode(String slackUserId, Instant expiresAt) {}
}
