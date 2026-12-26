/**
 * 갱신 재전송 키 단위 테스트 (WD-2055) — 새로고침 뒤 문서는 같은 키를 이어 보내고, 복제한 탭은 다른 키를 보낸다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  REFRESH_REPLAY_HEADER,
  REFRESH_REPLAY_KEY,
  refreshReplayHeaders,
  resetRefreshReplayKeyForTest,
} from './refresh-replay-key';

/** 서버가 받는 키 길이(32~128자) 안의 무작위 UUID */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('refreshReplayHeaders (WD-2055)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    resetRefreshReplayKeyForTest();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('처음 부르면 무작위 키를 만들어 헤더로 준다', () => {
    expect(refreshReplayHeaders()[REFRESH_REPLAY_HEADER]).toMatch(UUID_V4);
  });

  // 탭 복제·window.open 은 sessionStorage 를 복사한다 — 살아 있는 문서의 저장소에 키가 없어야 복제된 탭이 새 키를 만든다
  it('문서가 사는 동안 저장소에 키를 두지 않아, 복제한 탭은 다른 키를 만든다', () => {
    const original = refreshReplayHeaders();
    expect(sessionStorage.getItem(REFRESH_REPLAY_KEY)).toBeNull();

    resetRefreshReplayKeyForTest(); // 복사된 저장소로 시작하는 새 문서
    const duplicated = refreshReplayHeaders();
    expect(duplicated[REFRESH_REPLAY_HEADER]).toMatch(UUID_V4);
    expect(duplicated).not.toEqual(original);
  });

  it('문서를 떠날 때 넘긴 키를 다음 문서가 이어 쓰고 저장소에서 지운다', () => {
    const before = refreshReplayHeaders();
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem(REFRESH_REPLAY_KEY)).toContain(before[REFRESH_REPLAY_HEADER]);

    resetRefreshReplayKeyForTest();
    expect(sessionStorage.getItem(REFRESH_REPLAY_KEY)).toBeNull();
    expect(refreshReplayHeaders()).toEqual(before);
  });

  it('뒤로 가기로 되살아난 문서는 넘겨 둔 키를 저장소에서 지우고 같은 키를 쓴다', () => {
    const before = refreshReplayHeaders();
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));

    expect(sessionStorage.getItem(REFRESH_REPLAY_KEY)).toBeNull();
    expect(refreshReplayHeaders()).toEqual(before);
  });

  it('키가 없던 문서가 뒤로 가기로 되살아나면 저장소에 남은 키를 이어 쓴다', () => {
    sessionStorage.setItem(REFRESH_REPLAY_KEY, `${Date.now()}:other-document-key`);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));

    expect(refreshReplayHeaders()).toEqual({ [REFRESH_REPLAY_HEADER]: 'other-document-key' });
  });

  // 외부 사이트에 머문 탭의 저장소에는 넘긴 키가 남는다 — 그 탭을 복제해 돌아와도 두 탭이 같은 키를 쓰지 않아야 한다
  it('떠난 지 오래된 키는 버리고 새 키를 만든다', () => {
    const before = refreshReplayHeaders();
    window.dispatchEvent(new Event('pagehide'));
    const leftAt = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(leftAt + 10_001);

    resetRefreshReplayKeyForTest();
    expect(refreshReplayHeaders()).not.toEqual(before);
  });

  it('다시 불러도 같은 키를 쓴다', () => {
    expect(refreshReplayHeaders()).toEqual(refreshReplayHeaders());
  });

  // 탭 사이에 키를 나누면 진 탭의 늦은 응답이 새 쿠키를 덮을 수 있다 — 모든 탭이 보는 localStorage 에는 두지 않는다
  it('키를 다른 탭과 나누지 않는다', () => {
    localStorage.clear();
    refreshReplayHeaders();

    expect(localStorage.length).toBe(0);
  });

  it('저장소를 못 써도 갱신 헤더를 만들고 문서를 떠날 때 오류를 내지 않는다', () => {
    // happy-dom 의 sessionStorage 는 spyOn 복원이 남아 다음 시험까지 던지므로 전역을 통째로 갈아 끼운다
    const denied = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    vi.stubGlobal('sessionStorage', { getItem: denied, setItem: denied, removeItem: denied });
    const onError = vi.fn();
    window.addEventListener('error', onError);

    resetRefreshReplayKeyForTest();
    expect(refreshReplayHeaders()[REFRESH_REPLAY_HEADER]).toMatch(UUID_V4);
    window.dispatchEvent(new Event('pagehide'));

    window.removeEventListener('error', onError);
    expect(onError).not.toHaveBeenCalled();
  });

  // 평문 http 배포(보안 컨텍스트 아님)에는 crypto.randomUUID 가 없다
  it('crypto.randomUUID 가 없어도 키를 만든다', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });

    expect(refreshReplayHeaders()[REFRESH_REPLAY_HEADER]).toMatch(UUID_V4);
  });
});
