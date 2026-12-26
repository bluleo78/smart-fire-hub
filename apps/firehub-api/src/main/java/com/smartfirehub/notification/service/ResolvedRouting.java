package com.smartfirehub.notification.service;

import com.smartfirehub.notification.ChannelType;
import java.util.List;
import java.util.Map;

/**
 * RoutingResolver 결과: 실제 enqueue할 채널 목록 + skip 사유.
 *
 * <p>skippedReasons 는 채널 → 사유 코드이며 코드는 OPTED_OUT, BINDING_MISSING, WORKSPACE_REVOKED(Slack 워크스페이스
 * 끊김), EXTERNAL_ONLY_EMAIL(외부 수신자), EXTERNAL_ADDRESS_MISSING(외부 수신자) 중 하나다. forcedChatFallback 은
 * resolved 가 비어 CHAT 이 강제됐는지를 뜻한다.
 */
public record ResolvedRouting(
    List<ChannelType> resolvedChannels,
    Map<ChannelType, String> skippedReasons,
    boolean forcedChatFallback) {}
