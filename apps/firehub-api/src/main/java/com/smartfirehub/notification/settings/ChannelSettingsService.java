package com.smartfirehub.notification.settings;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.security.MemberEligibility;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.DeliveryContext;
import com.smartfirehub.notification.DeliveryResult;
import com.smartfirehub.notification.Payload;
import com.smartfirehub.notification.TransientFailureReason;
import com.smartfirehub.notification.auth.SlackLinkService;
import com.smartfirehub.notification.channels.KakaoChannel;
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
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사용자 채널 설정 조회·변경 서비스.
 *
 * <p>채널별 preference(opt-out) 및 binding(외부 OAuth 연동 상태)을 통합하여 프론트엔드 /settings/channels 페이지에 필요한 데이터를
 * 제공한다.
 */
@Service
public class ChannelSettingsService {

  private static final Logger log = LoggerFactory.getLogger(ChannelSettingsService.class);

  /** Kakao OAuth URL 반환 엔드포인트 — 인증 후 실제 Kakao 인증 URL을 JSON으로 반환 */
  private static final String KAKAO_OAUTH_AUTH_URL = "/api/v1/oauth/kakao/auth-url";

  /** Slack OAuth URL 반환 엔드포인트 — 인증 후 실제 Slack 인증 URL을 JSON으로 반환 */
  private static final String SLACK_OAUTH_AUTH_URL = "/api/v1/oauth/slack/auth-url";

  /** 소속이 정지·제거된 사용자의 설정 변경·테스트 발송을 거절하는 403 의 안내 문구(WD-2031). */
  private static final String NOT_ACTIVE_MEMBER_MESSAGE =
      "이 워크스페이스를 이용할 수 없는 상태라 이 작업을 할 수 없습니다. 워크스페이스 관리자나 운영자에게 문의하세요.";

  private final UserChannelBindingRepository bindingRepo;
  private final UserChannelPreferenceRepository preferenceRepo;
  private final UserRepository userRepository;
  private final ChannelRegistry channelRegistry;
  private final SlackWorkspaceRepository slackWorkspaceRepo;
  // 보내 놓고 아직 확인하지 않은 Slack 코드를 설정 화면에 알린다(WD-2017).
  private final SlackLinkCodeRepository slackLinkCodeRepo;
  // 채널 사용 켜기/끄기 감사(WD-465).
  private final AuditLogService auditLogService;
  // 두 쓰기 API 는 권한 표시가 없어 소속을 여기서 직접 본다(WD-2031).
  private final MemberEligibility memberEligibility;
  // Slack 연결 해제는 코드 확인과 잠금 순서를 함께 지켜야 해 그쪽에 맡긴다(WD-2017).
  private final SlackLinkService slackLinkService;

  /** 화이트라벨링용 브랜드명. 채널 테스트 알림 페이로드 제목에 사용한다. 배포처별 APP_BRANDING_NAME으로 주입. */
  @Value("${app.branding.name:Smart Fire Hub}")
  private String brandName;

  public ChannelSettingsService(
      UserChannelBindingRepository bindingRepo,
      UserChannelPreferenceRepository preferenceRepo,
      UserRepository userRepository,
      ChannelRegistry channelRegistry,
      SlackWorkspaceRepository slackWorkspaceRepo,
      SlackLinkCodeRepository slackLinkCodeRepo,
      AuditLogService auditLogService,
      MemberEligibility memberEligibility,
      SlackLinkService slackLinkService) {
    this.bindingRepo = bindingRepo;
    this.preferenceRepo = preferenceRepo;
    this.userRepository = userRepository;
    this.channelRegistry = channelRegistry;
    this.slackWorkspaceRepo = slackWorkspaceRepo;
    this.slackLinkCodeRepo = slackLinkCodeRepo;
    this.auditLogService = auditLogService;
    this.memberEligibility = memberEligibility;
    this.slackLinkService = slackLinkService;
  }

  /**
   * 현재 사용자의 모든 채널 설정 조회.
   *
   * <p>ChannelType.values() 순서대로 4개 row를 반환한다. binding이 없어도 row는 항상 포함된다.
   *
   * @param userId 조회할 사용자 ID
   * @return 채널별 설정 목록 (CHAT, EMAIL, KAKAO, SLACK 순서)
   */
  public List<ChannelSettingResponse> getSettings(long userId) {
    // 사용자 이메일 — EMAIL 채널 connected 여부와 displayAddress에 사용
    String email = userRepository.findById(userId).map(u -> u.email()).orElse(null);

    return Arrays.stream(ChannelType.values())
        .map(channelType -> buildResponse(userId, channelType, email))
        .toList();
  }

  /**
   * 채널별 ChannelSettingResponse 생성.
   *
   * <p>CHAT/EMAIL은 binding 개념이 없으므로 connected 판단 방식이 다르다.
   */
  private ChannelSettingResponse buildResponse(long userId, ChannelType channelType, String email) {
    return switch (channelType) {
      case CHAT ->
          new ChannelSettingResponse(
              "CHAT",
              true, // CHAT은 opt-out 불가 — 항상 활성
              true, // 항상 연결됨 (웹 인박스)
              false,
              "웹 인박스",
              null, // OAuth 불필요
              null, // workspaceId 미사용
              null // slackLink 는 SLACK 전용
              );

      case EMAIL ->
          new ChannelSettingResponse(
              "EMAIL",
              preferenceRepo.isEnabled(userId, ChannelType.EMAIL),
              email != null && !email.isBlank(), // 이메일이 등록되어 있으면 connected
              false,
              email, // null이어도 프론트엔드가 처리
              null, // OAuth 불필요
              null, // workspaceId 미사용
              null // slackLink 는 SLACK 전용
              );

      case KAKAO -> {
        Optional<UserChannelBinding> binding = bindingRepo.findActive(userId, ChannelType.KAKAO);
        boolean connected = binding.isPresent();
        // 갱신에 실패해 만료된 연결만 「다시 연결 필요」다. 스스로 해제한(REVOKED) 연결은 그냥 미연결이다(WD-2024).
        boolean needsReauth =
            !connected && hasBindingWithStatus(userId, ChannelType.KAKAO, "TOKEN_EXPIRED");
        String displayAddress =
            binding
                .map(UserChannelBinding::displayAddress)
                .filter(s -> s != null && !s.isBlank())
                .orElse("카카오톡");
        yield new ChannelSettingResponse(
            "KAKAO",
            preferenceRepo.isEnabled(userId, ChannelType.KAKAO),
            connected,
            needsReauth,
            displayAddress,
            KAKAO_OAUTH_AUTH_URL,
            null, // KAKAO는 workspace 개념 없음
            null // slackLink 는 SLACK 전용
            );
      }

      case SLACK -> buildSlackResponse(userId);
    };
  }

  /**
   * SLACK 채널 설정(WD-2035). 연결한 워크스페이스가 끊겼으면, 다른 활성 워크스페이스가 없을 때는 연결을 남긴 채 「재인증 필요」로(관리자가 재연결하면 그대로
   * 복구된다), 있을 때는 미연결로 보여 새 워크스페이스로 다시 연동하게 한다.
   */
  private ChannelSettingResponse buildSlackResponse(long userId) {
    Optional<UserChannelBinding> binding = bindingRepo.findActive(userId, ChannelType.SLACK);
    boolean workspaceRevoked =
        binding
            .map(UserChannelBinding::workspaceId)
            .map(id -> slackWorkspaceRepo.findActiveById(id).isEmpty())
            .orElse(false);
    // 연결이 없거나 끊긴 연결일 때만 지금 활성인 워크스페이스를 찾는다.
    Long otherWorkspaceId =
        binding.isEmpty() || workspaceRevoked
            ? slackWorkspaceRepo.findFirstActive().map(w -> w.id()).orElse(null)
            : null;
    // 옛 워크스페이스의 연결은 새 워크스페이스에서 쓸 수 없으므로 없는 것으로 본다.
    boolean replaced = workspaceRevoked && otherWorkspaceId != null;
    Optional<UserChannelBinding> usable = replaced ? Optional.empty() : binding;

    // 쓸 수 있는 연결이 없을 때만 상태별 연결을 본다 — 재인증 배지와 본인 확인 상태가 한 번 읽은 목록을 함께 쓴다.
    List<UserChannelBinding> mine = usable.isPresent() ? List.of() : bindingRepo.findByUser(userId);
    boolean needsReauth =
        binding.isEmpty()
            ? bindingsWithStatus(mine, ChannelType.SLACK, "TOKEN_EXPIRED", "REVOKED")
                .findAny()
                .isPresent()
            : workspaceRevoked && !replaced;
    // workspaceId 는 프론트엔드가 사용자 ID 매핑(link-user) 입력을 보여줄지 정하는 값 — 쓸 수 있는 연결이 있으면 그 워크스페이스,
    // 없으면 지금 활성인 워크스페이스다.
    Long workspaceId = usable.map(UserChannelBinding::workspaceId).orElse(otherWorkspaceId);
    // 본인 확인 전(UNVERIFIED) 연결은 지금 워크스페이스 것만 본다(WD-2017). 재인증 배지(needsReauth)와는 다른 상태다.
    Optional<UserChannelBinding> unverified =
        bindingsWithStatus(mine, ChannelType.SLACK, "UNVERIFIED")
            .filter(b -> workspaceId != null && workspaceId.equals(b.workspaceId()))
            .findFirst();
    // 연결돼 있거나 워크스페이스가 없으면 연동 칸이 볼 상태가 없다.
    ChannelSettingResponse.SlackLinkState slackLink =
        usable.isPresent() || workspaceId == null
            ? null
            : slackLinkState(userId, workspaceId, unverified);
    // 확인 전 연결도 누구 계정인지 알아볼 수 있게 저장된 이름을 보인다.
    String displayAddress =
        usable
            .or(() -> unverified)
            .map(UserChannelBinding::displayAddress)
            .filter(s -> s != null && !s.isBlank())
            .orElse("Slack");
    return new ChannelSettingResponse(
        "SLACK",
        preferenceRepo.isEnabled(userId, ChannelType.SLACK),
        usable.isPresent(),
        needsReauth,
        displayAddress,
        SLACK_OAUTH_AUTH_URL,
        workspaceId,
        slackLink);
  }

  /** 미연결 Slack 의 확인 상태 — 확인 전 연결의 ID 와 아직 쓸 수 있는 코드를 담는다(WD-2017). */
  private ChannelSettingResponse.SlackLinkState slackLinkState(
      long userId, long workspaceId, Optional<UserChannelBinding> unverified) {
    var pendingCode =
        slackLinkCodeRepo
            .findUsable(userId, workspaceId, Instant.now())
            .map(
                code ->
                    new ChannelSettingResponse.SlackLinkState.PendingCode(
                        code.externalUserId(), code.expiresAt()))
            .orElse(null);
    return new ChannelSettingResponse.SlackLinkState(
        unverified.isPresent(),
        unverified.map(UserChannelBinding::externalUserId).orElse(null),
        pendingCode);
  }

  /** 사용자에게 해당 채널의 binding 중 주어진 상태의 것이 있는지 — 재인증 유도 배지(needsReauth) 판정에 쓴다. */
  private boolean hasBindingWithStatus(long userId, ChannelType channelType, String... statuses) {
    return bindingsWithStatus(bindingRepo.findByUser(userId), channelType, statuses)
        .findAny()
        .isPresent();
  }

  /** 이미 읽은 연결 목록에서 그 채널의 주어진 상태인 것만 고른다. */
  private static Stream<UserChannelBinding> bindingsWithStatus(
      List<UserChannelBinding> bindings, ChannelType channelType, String... statuses) {
    List<String> wanted = List.of(statuses);
    return bindings.stream()
        .filter(b -> b.channelType() == channelType && wanted.contains(b.status()));
  }

  /**
   * 채널 알림 수신 여부 변경.
   *
   * <p>값이 실제로 바뀐 경우에만 감사 1행(STATUS_CHANGE)을 같은 트랜잭션에서 남긴다(WD-465) — 이미 같은 상태로 바꾸는 요청은 아무것도 바꾸지 않았고,
   * 거부된 요청(CHAT 400)은 쓰기 전에 끊긴다.
   *
   * @param userId 대상 사용자 ID
   * @param channelType 변경할 채널
   * @param enabled 활성화 여부
   * @throws IllegalArgumentException CHAT 채널은 변경 불가
   * @throws com.smartfirehub.global.exception.CodedApiException 이 워크스페이스의 ACTIVE 멤버가 아니면 403
   */
  @Transactional
  public void updatePreference(long userId, ChannelType channelType, boolean enabled) {
    // 소속 확인이 가장 먼저다 — 정지·제거된 사용자에게는 채널별 안내도 주지 않는다(WD-2031).
    memberEligibility.requireActiveMember(userId, NOT_ACTIVE_MEMBER_MESSAGE);

    // CHAT은 안전망 채널 — DB CHECK 제약으로도 막히지만 명시적 400 반환
    if (channelType == ChannelType.CHAT) {
      throw new IllegalArgumentException("CHAT 채널은 항상 활성 상태이며 변경할 수 없습니다.");
    }
    boolean before = preferenceRepo.isEnabled(userId, channelType);
    preferenceRepo.setEnabled(userId, channelType, enabled);
    if (before != enabled) {
      auditPreferenceChange(userId, channelType, enabled);
    }
  }

  /**
   * 알림 채널 사용 켜기/끄기 감사 — 「알림 채널 사용 끄기: 이메일」. resource 는 테이블 이름 {@code user_channel_preference}
   * (AnalyticsAssetKind.table()·proactive_job 과 같은 관례), resourceId 는 채널 이름(EMAIL/KAKAO/SLACK — 대상
   * 사용자는 감사 행의 user_id 와 같다). 켜기/끄기는 다른 도메인의 토글과 같은 STATUS_CHANGE 로 남긴다. 테넌트는 요청의 현재 테넌트(GUC 기본값)다.
   */
  private void auditPreferenceChange(long userId, ChannelType channelType, boolean enabled) {
    String actorName =
        userRepository.findById(userId).map(UserResponse::username).orElse("unknown");
    String label = channelLabel(channelType);
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("name", label);
    metadata.put("channel", channelType.name());
    metadata.put("changedFields", List.of("enabled"));
    metadata.put("enabled", enabled);
    auditLogService.log(
        userId,
        actorName,
        "STATUS_CHANGE",
        "user_channel_preference",
        channelType.name(),
        (enabled ? "알림 채널 사용 켜기: " : "알림 채널 사용 끄기: ") + label,
        null,
        null,
        "SUCCESS",
        null,
        metadata);
  }

  /** 감사 설명용 채널 이름. */
  private static String channelLabel(ChannelType channelType) {
    return switch (channelType) {
      case CHAT -> "웹 알림";
      case EMAIL -> "이메일";
      case KAKAO -> "카카오톡";
      case SLACK -> "슬랙";
    };
  }

  /**
   * 채널 외부 binding 해제.
   *
   * <p>CHAT·EMAIL은 binding 개념이 없으므로 해제 불가. KAKAO/SLACK binding을 REVOKED로 변경한다. SLACK 은 본인 확인
   * 전(UNVERIFIED) 연결도 해제한다 — Slack 을 더 쓰지 않을 사람이 「본인 확인 필요」 안내를 없앨 길이다(WD-2017). 보내 둔 확인
   * 코드도 지워 해제한 뒤 옛 코드로 다시 연결되지 않게 한다.
   *
   * @param userId 대상 사용자 ID
   * @param channelType 해제할 채널
   * @throws IllegalArgumentException CHAT 또는 EMAIL은 disconnect 불가
   */
  public void disconnectBinding(long userId, ChannelType channelType) {
    if (channelType == ChannelType.CHAT || channelType == ChannelType.EMAIL) {
      throw new IllegalArgumentException(channelType.name() + " 채널은 연결 해제를 지원하지 않습니다.");
    }

    if (channelType == ChannelType.KAKAO) {
      // KAKAO는 workspace 개념 없음 — workspaceId=null
      bindingRepo.revoke(userId, ChannelType.KAKAO, null);
    } else if (channelType == ChannelType.SLACK) {
      slackLinkService.disconnect(userId);
    }
  }

  /**
   * 채널 테스트 발송 — 사용자가 /settings/channels 페이지에서 "테스트 발송" 버튼을 눌렀을 때 호출.
   *
   * <p>outbox 큐를 거치지 않고 ChannelRegistry에서 해당 채널을 직접 lookup하여 {@code Channel.deliver()}로 동기 발송한다.
   * 결과는 success/message 형태로 즉시 반환되어 토스트로 표시된다.
   *
   * <ul>
   *   <li>CHAT: 항상 활성 — 별도 테스트 불필요. IllegalArgumentException으로 거부 (400).
   *   <li>SLACK/KAKAO: 활성 binding이 없으면 success=false 반환 (사용자에게 "연동이 필요합니다" 안내).
   *   <li>EMAIL: 사용자 계정 이메일로 실제 테스트 메일 1통 발송.
   * </ul>
   *
   * @param userId 테스트 발송을 요청한 사용자 ID
   * @param channelType 테스트 대상 채널
   * @return 발송 결과 (성공/실패 + 사유 메시지)
   * @throws IllegalArgumentException CHAT 채널은 테스트 발송 불가
   * @throws com.smartfirehub.global.exception.CodedApiException 이 워크스페이스의 ACTIVE 멤버가 아니면 403
   */
  public ChannelTestResult testChannel(long userId, ChannelType channelType) {
    // 소속 확인이 CHAT 400·채널 꺼짐 안내보다 먼저다(WD-2031).
    memberEligibility.requireActiveMember(userId, NOT_ACTIVE_MEMBER_MESSAGE);

    if (channelType == ChannelType.CHAT) {
      throw new IllegalArgumentException("CHAT 채널은 항상 활성 상태이며 테스트 발송이 필요하지 않습니다.");
    }

    // 채널 비활성화 가드 (#538) — 프론트가 disabled 처리해도 API를 직접 호출하면 우회 가능하므로
    // 서버에서도 사용자가 명시적으로 끈 채널로는 테스트 발송이 되지 않도록 재검증한다.
    if (!preferenceRepo.isEnabled(userId, channelType)) {
      return new ChannelTestResult(false, "채널이 비활성화되어 있습니다. 먼저 활성화하세요.");
    }

    // OAuth 채널은 binding 미연결 시 즉시 실패 응답 (Channel.deliver()까지 가지 않고 사용자에게 명확한 안내)
    Optional<UserChannelBinding> binding = bindingRepo.findActive(userId, channelType);
    if (channelType == ChannelType.KAKAO || channelType == ChannelType.SLACK) {
      if (binding.isEmpty()) {
        return new ChannelTestResult(false, "채널 연동이 필요합니다. 먼저 '연동하기' 버튼으로 계정을 연결하세요.");
      }
    }

    // 테스트 페이로드 — 사용자에게 발송됨이 명확하게 보이도록 시간 정보 포함
    String now =
        java.time.LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"));
    Payload testPayload =
        new Payload(
            Payload.PayloadType.STANDARD,
            "🔔 " + brandName + " 테스트 알림",
            "이 메시지는 채널 연결 상태를 확인하기 위한 테스트 발송입니다. (" + now + ")",
            List.of(),
            List.of(),
            List.of(),
            Map.of("test", true),
            Map.of());

    // 수신 주소 결정 — EMAIL은 계정 이메일, 그 외는 binding이 처리
    String recipientAddress = null;
    if (channelType == ChannelType.EMAIL) {
      recipientAddress = userRepository.findById(userId).map(u -> u.email()).orElse(null);
      if (recipientAddress == null || recipientAddress.isBlank()) {
        return new ChannelTestResult(false, "수신 이메일 주소를 확인할 수 없습니다.");
      }
    }

    DeliveryContext ctx =
        new DeliveryContext(
            // outboxId — 테스트 발송은 outbox에 행을 만들지 않으므로 음수 sentinel 사용 (로그 추적용)
            -System.currentTimeMillis(),
            UUID.randomUUID(),
            userId,
            recipientAddress,
            binding,
            testPayload);

    DeliveryResult result;
    try {
      result = channelRegistry.get(channelType).deliver(ctx);
    } catch (RuntimeException e) {
      // 예외 원문은 내부 정보를 담을 수 있어 화면에 내보내지 않고 로그에만 남긴다(WD-2031).
      log.error("채널 테스트 발송 중 예외 (userId={}, channel={})", userId, channelType, e);
      return new ChannelTestResult(false, "예기치 않은 오류가 발생했습니다. 잠시 후 다시 시도하고, 계속되면 관리자에게 문의하세요.");
    }

    // 실패 사유만 돌려준다(WD-304) — 웹 토스트가 「테스트 발송 실패: 」를 앞에 붙이므로 여기서도 「발송 실패: 」를 붙이면 같은 말이 두 번 나온다.
    return switch (result) {
      case DeliveryResult.Sent ignored -> new ChannelTestResult(true, "테스트 메시지가 발송되었습니다.");
      case DeliveryResult.TransientFailure tf ->
          new ChannelTestResult(false, friendlyTransientFailureReason(tf.reason()));
      case DeliveryResult.PermanentFailure pf -> new ChannelTestResult(false, pf.details());
    };
  }

  /**
   * {@link DeliveryResult.TransientFailure#reason()} 코드를 사용자 토스트에 표시할 한국어 메시지로 변환한다.
   *
   * <p>채널 구현체(EmailChannel/KakaoChannel/SlackChannel)는 원본 예외 클래스명(예: {@code
   * WebClientRequestException})이 아닌 {@link com.smartfirehub.notification.TransientFailureReason}의
   * 안정적인 코드만 reason에 담으므로, 여기서 알 수 없는 값이 들어오는 경우는 코드 변경 누락 등 예외 상황이다 — 이 경우에도 원본 값을 그대로 노출하지 않고 일반
   * 메시지로 대체한다.
   */
  private String friendlyTransientFailureReason(String reason) {
    if (TransientFailureReason.NETWORK_ERROR.equals(reason)) {
      return "채널 서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.";
    }
    // 토큰 갱신 실패는 채널 서버와 무관하다 — 누가 무엇을 해야 하는지가 달라 문장을 따로 둔다(WD-2024).
    if (TransientFailureReason.TOKEN_REFRESH_FAILED.equals(reason)) {
      return "카카오 연결을 갱신하지 못했습니다. 잠시 후 다시 시도해주세요.";
    }
    if (TransientFailureReason.TOKEN_REFRESH_REJECTED.equals(reason)) {
      return "카카오 앱 설정 문제로 연결을 갱신하지 못했습니다. 관리자에게 카카오 앱 설정 확인을 요청해주세요.";
    }
    if (TransientFailureReason.TOKEN_UNREADABLE.equals(reason)) {
      return KakaoChannel.UNREADABLE_TOKEN_MESSAGE;
    }
    if (reason != null && reason.startsWith(TransientFailureReason.CHANNEL_HTTP_PREFIX)) {
      return "채널 서버에서 오류가 발생했습니다. 잠시 후 다시 시도해주세요.";
    }
    return "일시적인 오류가 발생했습니다. 잠시 후 다시 시도해주세요.";
  }
}
