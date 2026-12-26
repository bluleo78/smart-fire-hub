/**
 * 갱신 재전송 키 (WD-2055).
 *
 * <p>서버는 갱신마다 리프레시 토큰을 회전시키는데, 응답이 오기 전에 새로고침하면 새 쿠키를 잃고 다음 문서가 옛 토큰을
 * 다시 보낸다. 이 탭만 아는 무작위 키를 갱신 요청에 실으면, 서버는 회전 직후(유예 안) 같은 키로 다시 온 옛 토큰에
 * 같은 후속 토큰을 돌려준다. 쿠키만 훔친 쪽은 키가 없어 지금처럼 거절된다.
 *
 * <p>탭마다 다른 키(sessionStorage)를 쓴다 — 탭 사이에 키를 나누면 잠금 없는 환경에서 진 탭도 후속 토큰을 받는데, 그 응답이
 * 늦게 도착하면 그사이 다른 탭이 회전시킨 새 쿠키를 이미 쓴 토큰으로 덮어 모든 탭이 로그아웃된다. 진 탭은 지금처럼 401 을 받고
 * 회전 표식으로 재확인한다(client.ts postRefresh, WD-1141).
 */

import { newRunKey } from '../lib/run-key';

/** 키를 두는 sessionStorage 이름 — 새로고침 뒤 문서도 같은 키를 보내야 해서 메모리가 아니라 저장소에 둔다 */
export const REFRESH_REPLAY_KEY = 'refreshReplayKey';

/** 키를 싣는 요청 헤더 — 서버와 같은 이름이어야 한다 */
export const REFRESH_REPLAY_HEADER = 'X-Refresh-Replay-Key';

/**
 * 갱신 요청에 실을 헤더 — 저장된 키를 쓰고, 없으면 만들어 저장한다.
 * 저장소를 못 쓰는 브라우저는 다음 문서가 같은 키를 알 수 없으므로 헤더 없이 갱신한다(기존 동작).
 */
export function refreshReplayHeaders(): Record<string, string> {
  try {
    let key = sessionStorage.getItem(REFRESH_REPLAY_KEY);
    if (!key) {
      key = newRunKey();
      sessionStorage.setItem(REFRESH_REPLAY_KEY, key);
    }
    return { [REFRESH_REPLAY_HEADER]: key };
  } catch {
    return {};
  }
}
