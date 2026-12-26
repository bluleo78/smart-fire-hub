/**
 * 갱신 재전송 키 단위 테스트 (WD-2055) — 키가 이 탭에 남아야 새로고침 뒤 문서가 같은 키를 다시 보낸다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REFRESH_REPLAY_HEADER, REFRESH_REPLAY_KEY, refreshReplayHeaders } from './refresh-replay-key';

/** 서버가 받는 키 길이(32~128자) 안의 무작위 UUID */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('refreshReplayHeaders (WD-2055)', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('처음 부르면 무작위 키를 만들어 저장하고 헤더로 준다', () => {
    const headers = refreshReplayHeaders();

    expect(headers[REFRESH_REPLAY_HEADER]).toMatch(UUID_V4);
    expect(sessionStorage.getItem(REFRESH_REPLAY_KEY)).toBe(headers[REFRESH_REPLAY_HEADER]);
  });

  it('다시 불러도 저장된 키를 그대로 쓴다', () => {
    expect(refreshReplayHeaders()).toEqual(refreshReplayHeaders());
  });

  // 탭 사이에 키를 나누면 진 탭의 늦은 응답이 새 쿠키를 덮을 수 있다 — 모든 탭이 보는 localStorage 에는 두지 않는다
  it('키를 다른 탭과 나누지 않는다', () => {
    localStorage.clear();
    refreshReplayHeaders();

    expect(localStorage.length).toBe(0);
  });

  // 저장하지 못한 키를 보내면 다음 문서가 같은 키를 알 수 없으므로 헤더를 빼고 지금처럼 갱신한다
  it('저장소에 쓰지 못하면 헤더를 주지 않는다', () => {
    // happy-dom 의 sessionStorage 는 spyOn 복원이 남아 다음 시험까지 던지므로 전역을 통째로 갈아 끼운다
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });

    expect(refreshReplayHeaders()).toEqual({});
  });

  // 평문 http 배포(보안 컨텍스트 아님)에는 crypto.randomUUID 가 없다
  it('crypto.randomUUID 가 없어도 키를 만든다', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });

    expect(refreshReplayHeaders()[REFRESH_REPLAY_HEADER]).toMatch(UUID_V4);
  });
});
