/**
 * 빌드 상수 — vite.config.ts·vitest.config.ts 의 define 이 값을 넣는다.
 * __E2E__: Playwright E2E 용 서버(dev·preview)로 띄운 빌드면 true. 운영 빌드에서는 false 라
 * `if (__E2E__)` 블록이 번들에서 빠진다(WD-257).
 */
declare const __E2E__: boolean;

/** E2E 앱 이어 쓰기(WD-1431) 진입점 — main.tsx 의 `__E2E__` 블록이 만들고, E2E fixture 가 init script 로 `__E2E_REUSE_APP__` 를 켠다. */
/** 테스트 시작 저장소 값 — fixture 가 __e2eRemount·시작 스크립트 쿠키로 넘긴다(WD-1431). */
type E2EStorageSeed = Record<'local' | 'session', Record<string, string>>;

interface Window {
  __E2E_REUSE_APP__?: boolean;
  /** 앱을 다시 띄웠으면 true, 문서가 바뀌어(#root 가 문서에서 떨어짐) 못 띄우면 false. */
  __e2eRemount?: (path: string, storage: E2EStorageSeed | null) => Promise<boolean>;
  __e2eUnmount?: () => void;
  /** 앱의 sonner toast — E2E 가 실제 토스트를 띄울 때 쓴다(main.tsx 의 `__E2E__` 블록, WD-1902). */
  __e2eToast?: typeof import('sonner').toast;
  /** 문서가 받은 사용자 입력(클릭·키·입력값) 수 — fixture 시작 스크립트가 세고 page.route 감싸기가 본다(다시 띄우면 0). */
  __e2eInputCount?: number;
  /** 테스트가 page.evaluate 로 window·document·html·body 에 단 리스너를 뗀다 — fixture 시작 스크립트가 만든다. */
  __e2eDropTestListeners?: () => void;
  /** Chromium Navigation API 중 fixture 가 쓰는 부분 — TS DOM lib 에 아직 없다. */
  navigation?: { currentEntry?: { key: string } | null };
}
