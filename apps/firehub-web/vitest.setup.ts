/**
 * Vitest 공통 설정 — jest-dom matcher 확장, 각 테스트 후 DOM cleanup.
 */
import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';

import { resetListPositionsForTest } from './src/lib/list-position';

/**
 * Node 25+ 는 `--localstorage-file` 없이 뜨면 전역 `localStorage` 를 쓸 수 없는 객체로 둔다. 그 전역이 jsdom·happy-dom 의
 * Storage 를 가려 `localStorage.removeItem` 이 TypeError 를 낸다(Node 26 에서 client.refresh 테스트가 그렇게 깨졌다).
 * 쓸 수 없을 때만 메모리 Storage 로 채운다 — 정상 환경(환경의 Storage 가 보이는 Node)에서는 아무것도 바꾸지 않는다.
 */
function installMemoryStorageIfBroken(name: 'localStorage' | 'sessionStorage') {
  const current = (globalThis as Record<string, unknown>)[name] as Storage | undefined;
  if (current && typeof current.removeItem === 'function') return;
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
  Object.defineProperty(globalThis, name, { value: storage, configurable: true, writable: true });
}
installMemoryStorageIfBroken('localStorage');
installMemoryStorageIfBroken('sessionStorage');

/** server.ts 가 listen 할 때 남기는 표식 — 이 파일은 msw 를 import 하지 않고 표식만 읽는다(*.test.ts 등 안 켜는 시험의 로딩 비용 0). */
type FirehubMsw = {
  server: { resetHandlers(): void; close(): void };
  unhandledRequests: string[];
  /** 진행 중 쿼리를 끝내고 늦게 나간 요청이 마지막 받이에 닿게 한다(server.ts). */
  settle(): Promise<void>;
};
const getMsw = () => (globalThis as { __firehubMsw?: FirehubMsw }).__firehubMsw;

/** 모인 미처리 요청을 비우면서, 있으면 실패시킨다. */
function failOnLeaked(m: FirehubMsw) {
  const leaked = m.unhandledRequests.splice(0);
  if (leaked.length !== 0) {
    throw new Error(`MSW 핸들러가 없는 요청: ${leaked.join(', ')}`);
  }
}

/**
 * 모든 *.test.tsx 에서 MSW 를 자동으로 켜, 핸들러 없는 요청이 실제 네트워크로 나가 삼켜지지 않고 afterEach 에서 시험 실패가 되게 한다(WD-1473).
 * *.test.ts(순수 로직)는 건너뛰어 msw 로딩 비용 0 을 유지한다. 켜진 시험은 매 시험 뒤 핸들러·localStorage 가 비워진다.
 */
beforeAll(async () => {
  const path = expect.getState().testPath;
  // 경로를 못 읽으면 조용히 MSW 를 끄지 않고 바로 알린다(vitest 가 바뀌어 가드가 무력화되는 것을 막는다)
  if (path === undefined) {
    throw new Error('vitest.setup: testPath 를 읽지 못해 MSW 자동 기동을 판단할 수 없습니다');
  }
  if (!path.endsWith('.test.tsx') || getMsw()) return;
  const { startMswServer } = await import('./src/test/msw/server');
  startMswServer();
});

afterEach(async () => {
  cleanup();
  // 목록 자리(건수·스크롤)는 모듈 메모리에 남고 MemoryRouter 의 첫 기록 키는 늘 같아, 비우지 않으면 다음 시험이 앞 시험의 건수로 시작한다 (WD-2060)
  resetListPositionsForTest();
  const m = getMsw();
  // MSW 를 켠 테스트만 해당 — 진행 중 요청을 마무리한 뒤 미처리 요청을 읽어야, cleanup 뒤 늦게 나간 요청이
  // 다음(무관한) 테스트를 실패시키지 않고 이 테스트에서 잡힌다(WD-1429 리뷰 후속).
  if (!m) return;
  await m.settle();
  m.server.resetHandlers();
  localStorage.clear();
  failOnLeaked(m);
});

afterAll(async () => {
  const m = getMsw();
  if (!m) return;
  // 파일 마지막 테스트 뒤에 나간 요청도 닫기 전에 한 번 더 확인한다.
  await m.settle();
  try {
    failOnLeaked(m);
  } finally {
    m.server.close();
  }
});
