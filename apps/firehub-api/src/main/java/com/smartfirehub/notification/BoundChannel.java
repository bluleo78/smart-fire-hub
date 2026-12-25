package com.smartfirehub.notification;

import com.smartfirehub.notification.repository.UserChannelBinding;

/** binding이 필요한 채널은 추가로 토큰 갱신 책임을 가진다. */
public interface BoundChannel extends Channel {
  /** 토큰 만료 직전이면 refresh. 갱신할 수 없으면 binding.status=TOKEN_EXPIRED 로 남기고 NeedsReauth. */
  RefreshResult refreshIfNeeded(UserChannelBinding binding);

  /** 토큰 갱신 결과 — 발송을 이어갈지, 사람에게 다시 연결을 요청할지, 나중에 재시도할지를 가른다. */
  sealed interface RefreshResult {
    /** 이제 쓸 연결 — 내가 갱신했거나, 그사이 다른 쪽(재연결·동시 갱신)이 바꾼 ACTIVE 행. */
    record Refreshed(UserChannelBinding binding) implements RefreshResult {}

    /** 갱신할 필요가 없어 지금 연결을 그대로 쓴다. */
    record StillValid() implements RefreshResult {}

    /** 사람이 다시 연결해야 한다. */
    record NeedsReauth(String reason) implements RefreshResult {}

    /** 일시 실패 — 연결 상태를 바꾸지 않았다. reason 은 {@link TransientFailureReason} 의 코드다. */
    record Failed(String reason) implements RefreshResult {}
  }
}
