import type { ChannelSetting } from '@/api/channels';

/**
 * 카카오처럼 「연결돼 있고 재인증이 필요 없는」 상태인지 본다.
 * 연결이 있어도 토큰이 만료돼 재인증이 필요하면 쓸 수 없는 상태이므로 제외한다.
 */
function isUsable(setting: ChannelSetting): boolean {
  return setting.connected && !setting.needsReauth;
}

/**
 * OAuth 연동 창을 연 뒤 서버 상태를 다시 읽어, 이번 동의로 연동이 「완료」됐는지 판정한다.
 *
 * 왜 앞·뒤를 비교하는가: 이미 연결된 채널에서 「연결됨」만 보면 옛 상태를 완료로 잘못 알린다.
 * 그래서 연 때의 설정(before)과 지금 설정(after)을 견줘, 이번에 새로 쓸 수 있게 된 경우만 true 로 본다.
 *
 * - 슬랙: 워크스페이스 설치 또는 다른 워크스페이스 설치를 완료로 본다. 재인증이 풀린 경우도 완료이지만,
 *   슬랙 앱이 제거돼 재인증이 풀린 것(연결도 워크스페이스도 없음)은 완료가 아니다.
 * - 그 밖의 채널: 쓸 수 없던 상태가 쓸 수 있는 상태로 바뀐 경우만 완료다.
 *
 * @param before 창을 열기 전 같은 채널의 설정
 * @param after 다시 읽은 같은 채널의 설정 (창을 닫은 뒤뿐 아니라 기다림 중 읽을 때도 같다. 응답에 채널이 없으면 undefined)
 */
export function isOAuthCompleted(before: ChannelSetting, after: ChannelSetting | undefined): boolean {
  // 응답에 채널이 없으면 상태를 알 수 없으므로 완료로 말하지 않는다.
  if (after === undefined) return false;

  if (after.channel === 'SLACK') {
    // 새 워크스페이스 설치, 또는 다른 워크스페이스로 바뀜
    const installed = after.workspaceId != null && after.workspaceId !== before.workspaceId;
    // 재인증이 풀렸고 아직 연결이나 워크스페이스가 남아 있음 (앱 제거로 풀린 경우는 제외)
    const reauthCleared =
      before.needsReauth && !after.needsReauth && (after.connected || after.workspaceId != null);
    return installed || reauthCleared;
  }

  // 그 밖의 채널은 쓸 수 없던 상태에서 쓸 수 있는 상태로 바뀌었는지만 본다.
  return isUsable(after) && !isUsable(before);
}
