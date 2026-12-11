import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * 화면·페이지 테스트 파일 목록 — `@/test/renderScreen`·`@/test/renderPage` 를 import 하는 *.test.tsx.
 * 지역 헬퍼 이름(renderPage 등)만으로 고르면 기존 단위 테스트가 섞여 걸리므로 import 경로로만 판정한다.
 */
function pageTestFiles(): string[] {
  return fs
    .globSync('src/**/*.test.tsx', { cwd: __dirname })
    .filter((f) => /from ['"]@\/test\/render(Page|Screen)['"]/.test(fs.readFileSync(path.join(__dirname, f), 'utf8')));
}

// Vitest 단위 테스트 + v8 커버리지 설정 — 로컬 리포트 전용 (CI 연동 없음)
// E2E는 Playwright 소관이므로 여기서는 단위 테스트만 다룬다.
export default defineConfig({
  plugins: [react()],
  // 빌드 상수 — 단위 테스트는 E2E 빌드가 아니다(src/types/build-constants.d.ts)
  define: { __E2E__: 'false' },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    globals: true,
    // WD-1426: happy-dom 이 jsdom 보다 빨라 시험 시간이 줄어든다.
    // 환경 차이로 깨지는 파일은 각 파일 머리의 @vitest-environment 로 jsdom 에 고정한다.
    // 주의: happy-dom 의 focus() 는 tabindex 를 따지지 않는다(jsdom 은 포커스 불가 요소의 focus() 를 무시) — main·table·div 같은
    // 비네이티브 요소의 초점 시험은 activeElement 만 보지 말고 tabindex 속성도 함께 단언하거나 jsdom 에 고정한다.
    environment: 'happy-dom',
    // KST 고정 — UTC 러너에서는 타임존 버그가 있어도 테스트가 통과한다 (#691).
    env: { TZ: 'Asia/Seoul' },
    include: ['src/**/*.test.{ts,tsx}'],
    // 커밋 훅은 느린 화면 테스트를 빼고(VITEST_SKIP_PAGE_TESTS=1), push 게이트와 풀테스트는 전부 돈다(WD-1429, 원본 WP-995).
    exclude: process.env.VITEST_SKIP_PAGE_TESTS === '1' ? [...configDefaults.exclude, ...pageTestFiles()] : configDefaults.exclude,
    // lazy 라우트 첫 로드가 느려 기본 5초로는 부족하다.
    testTimeout: 30_000,
    setupFiles: ['./vitest.setup.ts'],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      // 단위 테스트는 coverage/unit, Playwright E2E는 coverage/e2e로 분리
      reportsDirectory: './coverage/unit',
      exclude: [
        'dist/**',
        'node_modules/**',
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/*.test-helpers.ts',
        '**/*.d.ts',
        'vitest.config.ts',
        'vite.config.ts',
        'playwright.config.ts',
        'e2e/**',
        'src/main.tsx',
        'src/vite-env.d.ts',
        'src/components/ui/**',
      ],
    },
  },
});
