package com.smartfirehub.notification.service;

import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.Recipient;
import com.smartfirehub.notification.repository.SlackWorkspaceRepository;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.notification.repository.UserChannelPreferenceRepository;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * 라우팅 매트릭스 (Spec 6장): - opt-out 채널 skip - binding 필요한데 없는 채널 skip - 모두 skip되면 CHAT 강제 (안전망) - CHAT은
 * DB CHECK로 항상 enabled
 *
 * <p>authStrategy는 {@link ChannelType} enum 자체에서 읽어 Channel Bean 유무와 무관하게 판단.
 *
 * <p>외부 수신자(userId 없음)는 선호·바인딩·CHAT 수신함이 없으므로 EMAIL 만 통과하고, 폴백·안내 없이 비어 있을 수 있다(WD-1461).
 */
@Component
public class RoutingResolver {

  private static final Logger log = LoggerFactory.getLogger(RoutingResolver.class);

  private final UserChannelPreferenceRepository preferenceRepo;
  private final UserChannelBindingRepository bindingRepo;
  // 연결한 Slack 워크스페이스가 끊겼는지 본다(WD-2035).
  private final SlackWorkspaceRepository workspaceRepo;

  public RoutingResolver(
      UserChannelPreferenceRepository preferenceRepo,
      UserChannelBindingRepository bindingRepo,
      SlackWorkspaceRepository workspaceRepo) {
    this.preferenceRepo = preferenceRepo;
    this.bindingRepo = bindingRepo;
    this.workspaceRepo = workspaceRepo;
  }

  /**
   * <b>테넌트 컨텍스트가 반드시 있어야 한다(P2-f).</b> 아래 {@code preferenceRepo.isEnabled} 는 행이 없으면 기본 {@code
   * true}, {@code bindingRepo.findActive} 는 0행이므로, 컨텍스트 없이 돌면 정책(V107) 이후 <b>모든 채널이 {@code
   * BINDING_MISSING} 으로 스킵되고 CHAT 폴백만 남는</b> 조용한 열화가 된다(에러도 로그도 없다).
   *
   * <p>확인 결과 이 경로는 배선이 불필요하다: 유일한 호출자 {@code NotificationDispatcher.enqueue} 의 유일한 호출자는 {@code
   * ProactiveJobAsyncRunner}({@code @Async("proactiveExecutor")}) 이고, 그 실행기는 {@code AsyncConfig} 에서
   * {@code TenantContextTaskDecorator} 를 달아 제출 스레드의 컨텍스트를 승계한다. 제출 스레드는 HTTP(JWT) 또는 P2-e 가 배선한
   * 스케줄러라 둘 다 컨텍스트를 갖는다. <b>컨텍스트 없는 새 호출자를 붙이면 이 계약이 깨진다.</b>
   */
  public ResolvedRouting resolve(Recipient recipient) {
    List<ChannelType> resolved = new ArrayList<>();
    Map<ChannelType, String> skipped = new EnumMap<>(ChannelType.class);

    // 외부 수신자(userId 없음): 사용자 선호·바인딩·CHAT 수신함이 없으므로 저장소를 조회하지 않는다.
    // (조회하면 Long → long 언박싱에서 NPE). 주소로 직접 보낼 수 있는 EMAIL 만 통과시키고
    // 나머지는 skip 한다. CHAT 폴백도 더하지 않는다 — 외부 주소에는 채팅 수신함이 없다.
    if (recipient.userId() == null) {
      for (ChannelType ch : recipient.requestedChannels()) {
        if (ch == ChannelType.EMAIL) {
          // 주소가 없으면 보낼 곳이 없다 — 행을 만들어 봐야 발송이 실패·재시도만 반복하고, 주소 없는 수신자끼리 같은 키로 뭉친다(리뷰)
          String addr = recipient.externalAddressIfAny();
          if (addr == null || addr.isBlank()) {
            skipped.put(ch, "EXTERNAL_ADDRESS_MISSING");
          } else {
            resolved.add(ch);
          }
        } else {
          skipped.put(ch, "EXTERNAL_ONLY_EMAIL");
        }
      }
      return new ResolvedRouting(resolved, skipped, false);
    }

    for (ChannelType ch : recipient.requestedChannels()) {
      // CHAT은 opt-out 불가 (DB CHECK로 보장되지만 방어적으로도 건너뛰지 않음)
      if (ch != ChannelType.CHAT && !preferenceRepo.isEnabled(recipient.userId(), ch)) {
        skipped.put(ch, "OPTED_OUT");
        continue;
      }
      if (ch.requiresBinding()) {
        var binding = bindingRepo.findActive(recipient.userId(), ch);
        if (binding.isEmpty()) {
          skipped.put(ch, "BINDING_MISSING");
          continue;
        }
        // 끊긴 Slack 워크스페이스로는 어차피 발송이 실패하므로 적재하지 않고, 남는 채널이 없으면 CHAT 으로 폴백한다(WD-2035).
        if (ch == ChannelType.SLACK && isWorkspaceRevoked(binding.get())) {
          skipped.put(ch, "WORKSPACE_REVOKED");
          // 다른 채널로 나가면 Slack 을 뺀 흔적이 남지 않으므로 여기서 기록한다(WD-2035).
          log.info(
              "끊긴 Slack 워크스페이스라 Slack 발송을 건너뜁니다: userId={}, workspaceId={}",
              recipient.userId(),
              binding.get().workspaceId());
          continue;
        }
      }
      resolved.add(ch);
    }

    boolean forced = false;
    // 폴백을 막은 수신자(다른 Recipient 로 이미 앱 알림을 받는 사용자)는 빈 채널 목록 그대로 — 행도 안내도 만들지 않는다(WD-1459).
    if (resolved.isEmpty() && !recipient.suppressChatFallback()) {
      resolved.add(ChannelType.CHAT);
      forced = true;
    }
    return new ResolvedRouting(resolved, skipped, forced);
  }

  /** 연결이 가리키는 워크스페이스가 활성이 아닌지. 워크스페이스가 없는 연결은 판정하지 않고 발송 단계의 안내에 맡긴다. */
  private boolean isWorkspaceRevoked(UserChannelBinding binding) {
    return binding.workspaceId() != null
        && workspaceRepo.findActiveById(binding.workspaceId()).isEmpty();
  }
}
