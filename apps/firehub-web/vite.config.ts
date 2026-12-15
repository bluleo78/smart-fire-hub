import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { visualizer } from 'rollup-plugin-visualizer'
import { createLogger, defineConfig } from 'vite'

import { proseSiblingSelectorsPlugin } from './src/vite-plugins/prose-sibling-selectors'

/**
 * Playwright E2E 용 서버인지 — playwright.config.ts 의 webServer.env 가 E2E=1 을 넘긴다(WD-257).
 * CI 변수로 고르지 않는다: CI 가 운영 이미지를 빌드할 때도 켜져 테스트 전용 코드가 번들에 들어간다.
 */
const IS_E2E = process.env.E2E === '1'

/**
 * /api 프록시 대상. E2E 는 page.route() 모킹 누락 요청이 언제나 즉시 실패하도록 닫힌 포트(9, discard)로 보낸다.
 * 5010 으로 보내면 다른 세션이 띄운 실제 api 가 있을 때만 401·토큰 갱신이 끼어들어 결과가 환경 따라 달라진다.
 */
const API_TARGET = IS_E2E ? 'http://localhost:9' : 'http://localhost:5010'

/**
 * 커스텀 로거 — 백엔드 없이 E2E 테스트 실행 시 발생하는 ECONNREFUSED proxy 경고를 억제한다.
 * Playwright page.route()로 모킹하지 못한 요청이 Vite proxy로 넘어와도 콘솔을 오염시키지 않는다.
 */
const logger = createLogger()
const originalError = logger.error.bind(logger)
logger.error = (msg, options) => {
  if (msg.includes('ECONNREFUSED')) return
  originalError(msg, options)
}

/**
 * 라이브러리별 청크 분리 (함수 형식).
 *
 * 원인(WD-1279): react 를 어느 청크에도 고정하지 않으면 Rollup 이 공유 의존인 react 를 그것을 쓰는 라이브러리 청크
 * (vendor-xyflow·vendor-markdown) 안에 두고, 진입이 React 를 받으려고 그 무거운 청크들을 정적으로 import 했다.
 * 해결은 React 계열(react·react-dom·scheduler·use-sync-external-store)을 vendor-react 로 고정한 것이다 —
 * 그러면 진입은 vendor-react 만 받고 라이브러리 청크는 쓰는 화면에서 받는다. (객체 형식이라서가 아니라, 고정이 없어서였다.
 * 함수 형식은 패키지 이름으로 청크를 고르기 쉬워 쓴다.) use-sync-external-store 는 react 에만 의존하는 shim 이라
 * 고정하지 않으면 xyflow(zustand) 쪽으로 끌려가 다시 react 를 묶는다.
 */
// React 전용 shim(예: use-sync-external-store)이 새로 생기면 vendor-react 에 더한다 — 빠지면 라이브러리 청크로 끌려가고 src/vendorChunks.test.ts 가 잡는다
const CHUNK_BY_PACKAGE: Record<string, string> = {
  react: 'vendor-react',
  'react-dom': 'vendor-react',
  scheduler: 'vendor-react',
  'use-sync-external-store': 'vendor-react',
  codemirror: 'vendor-codemirror',
  '@xyflow/react': 'vendor-xyflow',
  '@xyflow/system': 'vendor-xyflow',
  '@dagrejs/dagre': 'vendor-xyflow',
  '@dagrejs/graphlib': 'vendor-xyflow',
  'react-markdown': 'vendor-markdown',
  'remark-gfm': 'vendor-markdown',
  'maplibre-gl': 'vendor-maplibre',
}

function manualChunks(id: string): string | undefined {
  // 앱 소스·가상 모듈은 Rollup 기본 분할에 맡긴다
  const marker = '/node_modules/'
  const idx = id.lastIndexOf(marker)
  if (idx === -1) return undefined
  // 마지막 node_modules 뒤의 패키지 이름(스코프 포함) — pnpm 중첩 경로에서도 실제 패키지를 가리킨다
  const parts = id.slice(idx + marker.length).split('/')
  const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
  // @codemirror/* 는 전부 vendor-codemirror
  if (name.startsWith('@codemirror/')) return 'vendor-codemirror'
  return CHUNK_BY_PACKAGE[name]
}

// https://vite.dev/config/
export default defineConfig({
  customLogger: logger,
  // __E2E__: E2E 빌드에서만 테스트용 훅(그래프 인스턴스 노출 등)을 켠다 — src/types/build-constants.d.ts
  define: { __E2E__: JSON.stringify(IS_E2E) },
  plugins: [
    react(),
    tailwindcss(),
    // typography 형제 규칙(`h2 + *`)이 오버레이 포커스 가드 삽입 때 전역 스타일 재계산을 일으키지 않게 산출 CSS 를 고친다 (WD-1561)
    proseSiblingSelectorsPlugin(),
    // 번들 분석 리포트 — E2E preview 빌드와 vitest 안의 청크 회귀 빌드(src/vendorChunks.test.ts)는 임시 outDir 로
    // 빌드하므로 저장소 dist/stats.html 을 덮어쓰지 않게 끈다(vitest 는 process.env.VITEST 를 켠다)
    ...(IS_E2E || process.env.VITEST ? [] : [visualizer({ open: false, gzipSize: true, filename: 'dist/stats.html' })]),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        // SSE 스트리밍 응답 버퍼링 방지
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes, _req, res) => {
            if (proxyRes.headers['content-type']?.includes('text/event-stream')) {
              res.setHeader('Cache-Control', 'no-cache');
              res.setHeader('Connection', 'keep-alive');
              res.setHeader('X-Accel-Buffering', 'no');
            }
          });
        },
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks,
      },
    },
  },
})
