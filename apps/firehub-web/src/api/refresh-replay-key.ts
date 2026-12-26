/**
 * 갱신 재전송 키 (WD-2055).
 *
 * <p>서버는 갱신마다 리프레시 토큰을 회전시키는데, 응답이 오기 전에 새로고침하면 새 쿠키를 잃고 다음 문서가 옛 토큰을
 * 다시 보낸다. 이 탭만 아는 무작위 키를 갱신 요청에 실으면, 서버는 회전 직후(유예 안) 같은 키로 다시 온 옛 토큰에
 * 같은 후속 토큰을 돌려준다. 쿠키만 훔친 쪽은 키가 없어 지금처럼 거절된다.
 *
 * <p>탭마다 다른 키를 쓴다 — 탭 사이에 키를 나누면 잠금 없는 환경에서 진 탭도 후속 토큰을 받는데, 그 응답이
 * 늦게 도착하면 그사이 다른 탭이 회전시킨 새 쿠키를 이미 쓴 토큰으로 덮어 모든 탭이 로그아웃된다. 진 탭은 지금처럼 401 을 받고
 * 회전 표식으로 재확인한다(client.ts postRefresh, WD-1141).
 *
 * <p>그래서 키는 문서가 살아 있는 동안 메모리에만 두고, 문서를 떠날 때만 sessionStorage 로 넘긴다. 브라우저의 「탭 복제」와
 * window.open 은 sessionStorage 를 복사하므로, 살아 있는 탭의 저장소에 키가 남아 있으면 복제된 탭이 같은 키를 보낸다.
 */

import { newRunKey } from '../lib/run-key';

/** 떠나는 문서가 같은 탭의 다음 문서(새로고침 등)에 키를 넘기는 sessionStorage 이름 */
export const REFRESH_REPLAY_KEY = 'refreshReplayKey';

/** 키를 싣는 요청 헤더 — 서버와 같은 이름이어야 한다 */
export const REFRESH_REPLAY_HEADER = 'X-Refresh-Replay-Key';

/**
 * 넘긴 키를 쓸 수 있는 시간(ms). 서버의 재전송 유예(회전 뒤 5초)가 지나면 키는 쓸모가 없다 — 외부 사이트로 떠나 오래 머문
 * 탭을 복제한 뒤 두 탭으로 돌아와도 같은 키를 나눠 갖지 않게 버린다. 느린 요청을 생각해 유예보다 넉넉히 둔다.
 */
const HANDOVER_TTL_MS = 10_000;

/** 떠나는 문서의 키를 떠난 시각과 함께 저장소에 넘긴다. 저장소를 못 쓰면 던진다. */
function handOverKey(key: string) {
  sessionStorage.setItem(REFRESH_REPLAY_KEY, `${Date.now()}:${key}`);
}

/** 앞 문서가 넘긴 키를 꺼낸다 — 꺼내면서 지워, 이 문서가 사는 동안 복제된 탭이 같은 키를 얻지 못하게 한다. */
function takeStoredKey(): string | null {
  try {
    const [leftAt, key] = (sessionStorage.getItem(REFRESH_REPLAY_KEY) ?? '').split(':');
    sessionStorage.removeItem(REFRESH_REPLAY_KEY);
    return key && Date.now() - Number(leftAt) < HANDOVER_TTL_MS ? key : null;
  } catch {
    return null;
  }
}

/**
 * 이 문서의 키. 첫 갱신이 아니라 모듈을 읽을 때 꺼낸다 — 키가 저장소에 남아 있는 틈을 줄인다.
 * 모듈을 읽기 전에 다시 새로고침하면 키는 저장소에 그대로 있어 그다음 문서가 꺼낸다.
 */
let documentKey = takeStoredKey();

// 문서를 떠날 때 다음 문서에 넘긴다. 떠나기 확인을 취소하면 pagehide 가 오지 않아 넘기지 않는다.
window.addEventListener('pagehide', () => {
  if (!documentKey) return;
  try {
    handOverKey(documentKey);
  } catch {
    // 넘기지 못하면 다음 문서는 새 키로 갱신한다(기존 동작)
  }
});

// 뒤로 가기로 되살아난 문서(bfcache)는 모듈을 다시 읽지 않는다 — 저장소에 남은 키를 지우고, 제 키가 없었으면 그것을 이어 쓴다
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  const stored = takeStoredKey();
  documentKey ??= stored;
});

/** 시험·E2E 앱 이어 쓰기 전용 — 새 문서가 시작할 때처럼 저장소에서 키를 다시 꺼낸다. */
export function resetRefreshReplayKeyForTest() {
  documentKey = takeStoredKey();
}

/**
 * 갱신 요청에 실을 헤더 — 이 문서의 키를 쓰고, 없으면 만든다.
 * 저장소를 못 쓰는 브라우저에서도 보낸다 — 다음 문서가 키를 이어받지 못해 새 키로 갱신할 뿐이다.
 */
export function refreshReplayHeaders(): Record<string, string> {
  documentKey ??= newRunKey();
  return { [REFRESH_REPLAY_HEADER]: documentKey };
}
