import { defineConfig, devices } from '@playwright/test';

import { assertPlaywrightPatched } from '../../patches/assert-playwright-patch.mjs';
import { EXPECT_TIMEOUT_MS, TEST_TIMEOUT_MS } from './e2e/fixtures/timeouts';

// WD-1427: playwright-core 재시도 간격 patch 가 설치본에 걸렸는지 확인한다(빠졌으면 여기서 멈춘다).
assertPlaywrightPatched(import.meta.url);

/**
 * Playwright E2E 설정 (firehub-admin)
 * - API 는 page.route() 로 모킹하므로 백엔드 서버가 필요 없다.
 * - 기본 포트 5051: firehub-web 의 5173 과도, admin dev 서버 5050 과도 겹치지 않는
 *   격리 포트다. 겹치면 다른 워크트리/다른 앱의 stale 서버로 테스트가 돈다.
 * - 5060 을 쓰지 않는 이유: Chromium 이 SIP 표준 포트(5060/5061)를 unsafe port 로 하드코딩
 *   차단한다(net::ERR_UNSAFE_PORT). --explicitly-allowed-ports 로 뚫을 수는 있지만, 그 플래그는
 *   이 설정을 복사해 가는 쪽이 함께 가져가야만 동작하는 보이지 않는 전제가 된다. 안전한 포트를
 *   고르면 전제가 없어진다.
 */
const PW_PORT = process.env.PW_PORT ?? '5051';
const BASE_URL = `http://localhost:${PW_PORT}`;

export default defineConfig({
  testDir: './e2e',
  outputDir: '../../test-results/e2e-admin',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // 무엇을: expect 기본 타임아웃을 5초에서 20초로 늘린다.
  // 왜: 다른 빌드가 CPU 를 쓰는 부하에서는 Vite dev 서버의 비번들 모듈 수백 개를 테스트마다 새 브라우저가
  //     받아 렌더하는 시간이 5초를 넘겨 첫 단언이 깨졌다(WD-1411, 부하 재현 23/48 실패 → 20초에서 0).
  // 비용: 통과하는 단언은 지연이 없고, 틀린 단언만 상한만큼 늦게 실패한다.
  // 같은 값을 e2e/fixtures/timeouts.ts 에서 가져온다 — mockApi 요청 캡처 대기·expect.poll 상한과 어긋나지 않게(WD-1411 리뷰 후속).
  expect: { timeout: EXPECT_TIMEOUT_MS },
  // 테스트 타임아웃도 expect 상한에 맞춰 올린다(기본 30초). expect 하나가 20초까지 기다리면 30초 테스트 상한에 걸려, 단언 실패 대신
  // 원인을 알 수 없는 「Test timeout」으로 끝난다. 통과하는 테스트는 지연이 없다.
  timeout: TEST_TIMEOUT_MS,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : '80%',
  reporter: 'html',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec vite --port ${PW_PORT} --strictPort`,
    url: BASE_URL,
    // 항상 새 서버를 띄운다. 이 리포지토리는 남아 있던 dev 서버가 **다른 워크트리의 코드**를
    // 서빙해 테스트가 엉뚱한 빌드를 검증한 전례가 반복됐다(stale 서버 함정). 재사용을 끄면
    // 그 부류가 통째로 사라지고, 냉시동 비용은 실측 2.3초라 값이 싸다.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
