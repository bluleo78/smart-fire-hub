// WD-1427: playwright-core 재시도 간격 patch(patches/playwright-core@<판>.patch)가 설치본에 실제로 걸렸는지 확인한다.
// pnpm-workspace.yaml 의 allowUnusedPatches 가 켜져 있어(이미지의 --filter·--prod 설치용) Playwright 를 올리면
// patch 가 경고 없이 빠지고 E2E 가 다시 느려진다. web·admin 의 playwright.config.ts 가 시작할 때 부른다.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// patch 가 바꾼 자리 — 파일마다 (찾을 문자열, 있어야 할 개수)
const PATCHED = [
  // 액션 재시도(_retryAction) 끝값 500 → 100
  ['lib/server/dom.js', 'waitTime = [0, 20, 100, 100, 100]', 1],
  // expect 폴링 [100, 250, 500, 1e3] → 전부 100
  ['lib/server/frames.js', '[100, 100, 100, 100]', 1],
  // 셀렉터 대기 3곳 끝값 500 → 100
  ['lib/server/frames.js', '[0, 20, 50, 100, 100, 100]', 3],
];

/**
 * 부른 설정 파일(import.meta.url)에서 @playwright/test → playwright → playwright-core 순으로 설치본을 찾아
 * patch 자리가 모두 있는지 본다. 하나라도 없으면 다시 설치(또는 판을 올렸으면 patch 재생성)하라는 오류로 E2E 를 멈춘다.
 * @param {string} configUrl 부르는 playwright.config.ts 의 import.meta.url
 */
export function assertPlaywrightPatched(configUrl) {
  const require = createRequire(configUrl);
  const playwrightDir = dirname(
    require.resolve('playwright/package.json', { paths: [dirname(require.resolve('@playwright/test/package.json'))] }),
  );
  const coreDir = dirname(require.resolve('playwright-core/package.json', { paths: [playwrightDir] }));
  for (const [file, needle, count] of PATCHED) {
    const found = readFileSync(join(coreDir, file), 'utf8').split(needle).length - 1;
    if (found !== count) {
      throw new Error(
        `${coreDir}/${file} 에 재시도 간격 patch 자리(${needle})가 ${count}곳이어야 하는데 ${found}곳이다 — ` +
          // 흔한 원인은 patch 를 들이기 전에 설치한 node_modules 가 남은 것 — 일반 pnpm install 로는 바뀌지 않아 --force 를 안내한다.
          '먼저 저장소 루트에서 `pnpm install --force` 로 다시 설치한다(patch 전 설치본은 일반 `pnpm install` 로 바뀌지 않는다). ' +
          'Playwright 판을 올린 경우에만 ' +
          '새 판으로 `pnpm patch` 해 patches/ 와 pnpm-workspace.yaml 을 다시 만든다 (WD-1427)',
      );
    }
  }
}
