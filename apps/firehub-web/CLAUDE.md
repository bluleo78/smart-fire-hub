# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

See also the root [CLAUDE.md](../../CLAUDE.md) for monorepo-level commands and cross-app architecture.

## Commands

```bash
pnpm dev              # Vite dev server (proxies /api to localhost:5010)
pnpm build            # TypeScript check + Vite production build
pnpm lint             # ESLint (flat config, ignores dist and src/components/ui)
pnpm typecheck        # tsc -b --noEmit
pnpm preview          # Preview production build locally
pnpm test:e2e         # Playwright E2E 테스트 (Vite dev 서버 자동 기동)
pnpm test:e2e:headed  # 브라우저 창을 띄워서 E2E 테스트 실행
pnpm test:e2e:ui      # Playwright UI 모드 (인터랙티브 디버깅)
```

### 테스트 종류 판정 (WD-1429)

**새 테스트의 기본은 vitest 이다.** E2E 는 happy-dom 이 재지 못하는 이유가 있을 때만 남기고, 그 이유를 판정 태그로 단다(`e2e/require-reason-tag` lint 가 새 E2E 에 태그를 강제한다).

| vitest 로 갈 것 | 파일 |
|---|---|
| 순수 로직 | `*.test.ts` |
| payload, 4xx/5xx 안내, 권한, 조건부 렌더, 유효성, 빈/로딩/실패 상태, 문구, 캐시 갱신, URL 상태 | `*.test.tsx` + MSW |

| 태그 | E2E 로 남기는 이유 |
|---|---|
| `@layout` | 폭·겹침·넘침·스크롤·정렬·sticky·반응형 등, happy-dom/jsdom 이 재지 못하는 기하 |
| `@input` | 포커스 이동·복원, IME, 드래그, 길게 누르기, 호버, 붙여넣기, 파일 드롭, 키보드 탐색 |
| `@platform` | 다운로드, 클립보드, 실제 SSE/스트림, PDF·인쇄·미디어, 새로고침 뒤 유지, 하드 이동(`window.location.replace/assign`)·세션 만료·사용자 전환, 오프라인 전환 |
| `@wiring` | 화면당 1건. 라우트 → 페이지 → API → 화면의 대표 정상 흐름 |
| `@flow` | 여러 화면을 넘나드는 흐름 |

- `@smoke` 는 판정 태그가 아니다. 함께 단다: `test('…', { tag: ['@wiring', '@smoke'] }, …)`
- 태그는 제목 문자열 안의 `@태그`, 두 번째 인자의 `tag`, 감싸는 `test.describe` 의 같은 두 자리에서 읽는다.
- 애매할 때 던질 질문: **「happy-dom 에서 이 단언이 거짓 통과하거나 잴 수 없는가 → E2E」**
- E2E 를 vitest 로 옮길 때: ① 결함 주입으로 새 테스트가 실제로 깨지는지 확인한다 ② 화면당 `@wiring` 1건은 E2E 에 남긴다 ③ 옮긴 뒤 `pnpm e2e:tag-baseline` 으로 기준선(`e2e/untagged-baseline.json`)을 낮춘다.

### E2E 테스트 (Playwright)

- 설정: `playwright.config.ts`, 테스트 디렉토리: `e2e/`
- API 모킹 기반 — `page.route()`로 백엔드 API를 모킹하므로 백엔드(Spring Boot + PostgreSQL) 불필요
- 모킹 데이터는 `src/types/`의 타입을 적용하여 API 스펙 변경 시 컴파일 에러로 감지
- 타입 체크: `npx tsc -p tsconfig.e2e.json --noEmit`

#### 디렉토리 구조
- `e2e/factories/` — 모킹 데이터 팩토리 (auth, dataset, pipeline, analytics, ai-insight, admin)
- `e2e/fixtures/` — API 모킹 헬퍼 + 인증/도메인별 fixture (auth, base, dataset, pipeline, analytics, ai-insight, admin)
- `e2e/flows/` — 유저 플로우 시나리오 (해피 패스 연속 시나리오)
- `e2e/pages/` — 개별 페이지 상세 테스트 (유효성 검사, 엣지 케이스)

#### E2E 테스트 작성 의무 (중요)

**프론트엔드 코드를 수정하거나 새 기능을 추가할 때, 반드시 회귀 테스트를 함께 작성한다 — 위 「테스트 종류 판정」으로 vitest 또는 판정 태그를 단 E2E.** 테스트 없는 프론트엔드 변경은 완료로 간주하지 않는다.

#### 테스트 품질 기준 — "요소가 보이는가?"만으로는 부족하다

E2E 테스트는 **입력 → 처리 → 출력** 전체 파이프라인을 검증해야 한다:

1. **폼 입력 → API payload 검증**: 사용자가 입력한 값이 정확한 형태로 API에 전달되는지 `route.request().postDataJSON()`으로 캡처하여 검증
2. **API 응답 → UI 반영 검증**: 모킹 API의 응답 데이터가 화면의 테이블/카드/라벨에 정확히 렌더링되는지 셀 단위로 검증
3. **필터/검색 → API 파라미터 검증**: 필터 변경 시 API가 올바른 query param으로 재호출되는지, 결과가 화면에 반영되는지 검증
4. **상태 변경 → UI 즉시 반영**: 토글, 선택, 삭제 등 이벤트 후 컴포넌트 상태가 변경되는지 검증
5. **에러 처리**: 서버 에러(400/404/500) 시 에러 메시지가 올바르게 표시되는지 검증
6. **유효성 검사**: Zod 스키마의 모든 규칙이 UI에 에러 메시지로 반영되는지 검증

```typescript
// 나쁜 예 — 요소 존재만 확인 (스모크 테스트)
await expect(page.getByText('데이터셋 1')).toBeVisible();

// 좋은 예 — 입력→API→결과 전체 검증
let capturedPayload: unknown;
await page.route((url) => url.pathname === '/api/v1/datasets', (route) => {
  if (route.request().method() === 'POST') {
    capturedPayload = route.request().postDataJSON();
    return route.fulfill({ status: 200, body: JSON.stringify(mockResponse) });
  }
  return route.continue();
});

await page.getByLabel('이름').fill('새 데이터셋');
await page.getByLabel('테이블명').fill('new_dataset');
await page.getByRole('button', { name: '저장' }).click();

// API payload 검증
expect(capturedPayload).toMatchObject({
  name: '새 데이터셋',
  tableName: 'new_dataset',
});
// 저장 후 UI 반영 검증
await expect(page.getByText('새 데이터셋')).toBeVisible();
```

#### 새 테스트 추가 시
1. 팩토리: `e2e/factories/`에서 모킹 데이터 생성 함수 추가 (타입 필수 적용)
2. Fixture: `e2e/fixtures/`에서 도메인 API 모킹 헬퍼 추가
3. 테스트: `e2e/flows/` (해피 패스) 또는 `e2e/pages/` (상세)에 spec 파일 추가
4. `auth.fixture.ts`의 `test`, `expect`를 import하여 인증 fixture 사용
5. 셀렉터: `getByRole`/`getByLabel`/`getByText` 우선, `data-testid`는 필요한 곳만
6. 관리자 페이지: `setupAdminAuth(page)` 호출 필요 (ADMIN 사용자 + 관리 화면 권한 코드). 비 ADMIN 권한별 접근은 `/api/v1/auth/me/permissions` 를 덮어써서 검증

## Architecture

### Stack

Vite + React 19 + TypeScript, TanStack Query, React Router v7 (BrowserRouter), shadcn/ui (new-york style, Radix + Tailwind CSS v4), Zod + React Hook Form, Axios. Path alias `@/` maps to `src/`.

### Layered Structure

```
src/
  api/          # Axios API modules (one per domain: datasets, pipelines, ai, etc.)
  types/        # TypeScript interfaces matching backend DTOs
  lib/          # Utilities: validations/ (Zod schemas), api-error.ts, formatters.ts
  hooks/        # useAuth (AuthContext consumer), useRecentDatasets
    queries/    # TanStack Query hooks (one file per domain)
  components/
    ui/         # shadcn/ui primitives (auto-generated, lint-ignored)
    layout/     # AppLayout (sidebar + header + AI panel), UserNav
    ai/         # AI chat system (AIProvider, panels, message rendering)
  pages/        # Route pages organized by domain
    data/       # Dataset CRUD, categories, import, SQL query
    pipeline/   # Pipeline editor (DAG canvas), triggers, executions
    admin/      # User/role management, audit logs, settings, API connections
```

### Key Patterns

**API Client** (`src/api/client.ts`): Axios instance at `/api/v1` with automatic JWT Bearer injection. Response interceptor handles 401 by refreshing token via `/api/v1/auth/refresh` (HttpOnly cookie) with a queue for concurrent failed requests. Access token is stored in-memory (not localStorage).

**Authentication** (`src/hooks/AuthContext.tsx` + `auth-context-value.ts`): `AuthProvider` wraps the app, provides `useAuth()` hook with `user`, `isAdmin`, `hasRole()`, `login/signup/logout`. Route protection via `ProtectedRoute` (redirects to `/login`) and `AdminOrPermissionRoute` (ADMIN 또는 화면별 권한 코드 — 없으면 레이아웃 안 권한 안내, WD-121).

**Server State**: All data fetching uses TanStack Query hooks in `src/hooks/queries/`. Pattern: `useQuery` for reads, `useMutation` with `queryClient.invalidateQueries()` for writes. Polling via `refetchInterval` for active executions/imports.

**Form Validation**: Zod schemas in `src/lib/validations/` + `@hookform/resolvers`. Each domain has its own schema file.

**Error Handling**: `handleApiError()` / `extractApiError()` in `src/lib/api-error.ts` extracts backend `ErrorResponse.message` and shows via Sonner toast.

**Routing** (`src/App.tsx`): All pages are lazy-loaded with `React.lazy()` + `Suspense`. Routes nest under `ProtectedRoute > AppLayout`, admin routes additionally nest under `AdminOrPermissionRoute permission="…"`.

**AI Chat System**: SSE streaming via raw `fetch` (not Axios) in `src/api/ai.ts`. `AIProvider` context manages chat state with three display modes: side panel, floating, fullscreen. Toggle with Cmd/Ctrl+K. Session management with compaction support.

**Pipeline Visualization**: `@xyflow/react` for DAG rendering with dagre auto-layout (`src/pages/pipeline/utils/dagre-layout.ts`). Supports SQL, Python, and API_CALL step types with CodeMirror editors.

**Code Splitting**: Manual chunks in `vite.config.ts` for CodeMirror, xyflow/dagre, and react-markdown. AI panels and page components are lazy-loaded.

### Conventions

- **코드 주석 필수**: 컴포넌트, 훅, 주요 로직 블록에 한국어 주석(JSDoc/인라인)을 작성한다. "무엇을 하는지"와 "왜 이렇게 하는지"를 설명하여 코드 이해를 돕는다.
- shadcn/ui components in `src/components/ui/` are generated via `npx shadcn` CLI; do not manually edit them
  - 예외: `command.tsx` 의 `CommandList` 기본 `label` 「검색 결과」(cmdk 기본 「Suggestions」 대체, WD-1256) — shadcn 으로 다시 만들면 이 기본값을 다시 넣는다
  - 예외: `dialog.tsx` 의 `DialogContent`·`alert-dialog.tsx` 의 `AlertDialogContent` 기본 `aria-modal="true"`(Radix 가 달지 않음 — ARIA APG Dialog, WD-1388)·`Dialog` 의 `DialogModalContext`(Root `modal={false}` 면 aria-modal 을 달지 않음, WD-1388 리뷰 후속) — shadcn 으로 다시 만들면 다시 넣는다. admin 복사본(`apps/firehub-admin/src/components/ui/`)도 같다
  - 예외: `tabs.tsx` 의 `TabsTrigger` 는 `flex-1` 대신 `flex-[1_0_auto]`(긴 라벨이 칸 밖으로 넘치지 않게, WD-1356)·`max-sm:grow-0`(줄바꿈된 탭이 줄 전체로 늘지 않게, WD-1356 리뷰 후속)·`min-h-8`(WD-883) — shadcn 으로 다시 만들면 이 셋을 다시 넣는다
  - 예외: `dialog.tsx` 의 `DialogContent` 는 높이 제한·세로 스크롤(WD-1110), 제목·닫기 X sticky 고정과 열 때·초점 이동 때의 초점 보정·대화상자 자체 focus-visible 링(WD-1120), 배경 inert(WD-1387), 한글 조합 중 Esc 에 닫지 않는 `onEscapeKeyDown` 처리(WD-1767, `alert-dialog.tsx` 의 `AlertDialogContent` 도 같다)를 직접 고쳤다 — shadcn 으로 다시 만들면 이 동작들과 `dialog.test.tsx`·`alert-dialog.test.tsx`·`e2e/pages/admin/audit-logs.spec.ts` 의 시험을 다시 맞춘다
  - 예외: `switch.tsx` 의 track 포커스 링(WD-924)·ring-offset 배경색 간격(WD-1630) — shadcn 으로 다시 만들면 다시 넣는다
  - 예외: `radio-group.tsx` 의 `RadioGroup` 화살표 키 선택 보정(Radix 가 keyup 이 포커스 이동보다 먼저 오면 선택하지 않음, WD-1632) — shadcn 으로 다시 만들면 다시 넣는다
  - 예외: `sonner.tsx` 의 `style` 종류별 글자색 네 줄(`--success-text`·`--info-text`·`--warning-text`·`--error-text` — sonner 기본 글자색은 밝은 배경에서 대비 4.5:1 미만, WD-1910) — shadcn 으로 다시 만들면 다시 넣는다. admin 복사본도 같다
- shadcn config: new-york style, neutral base color, Lucide icons, CSS variables enabled
- Theming via `next-themes` (dark/light/system)
- Toast notifications via Sonner (`toast.success()`, `toast.error()`)
- ESLint flat config with `typescript-eslint`, `react-hooks`, `react-refresh` plugins
- Vite proxy forwards `/api` requests to backend at `localhost:5010` with SSE buffering disabled

## Testing

테스트 작성 원칙과 커버리지 관리는 [루트 가이드라인](../../docs/testing-guidelines.md) 참고.

### 이 앱의 테스트 명령어

```bash
# 단위 테스트 (Vitest + React Testing Library)
pnpm test:unit                     # 단위 테스트 + 커버리지 (reports: coverage/unit/)

# E2E 테스트 (Playwright + monocart-coverage-reports)
pnpm test:e2e                      # E2E 전체
pnpm exec playwright test --project=chromium  # 직접 실행
# 리포트: coverage/e2e/index.html
```

### 단위·화면 테스트 (vitest + MSW)

- `renderScreen` 이 기본이다. `renderPage` 는 다른 라우트로 이동한 뒤의 화면, 앱 셸, 권한 라우트 가드, 여러 화면에 걸친 경우에만 쓴다.
- 모든 `*.test.tsx` 에서 MSW 가 자동으로 켜지고, 핸들러 없는 요청은 그 시험을 실패시킨다. `*.test.ts` 는 MSW 를 켜지 않으니 네트워크가 필요한 시험(예: 실제 API 모듈을 쓰는 renderHook)은 `.test.tsx` 로 쓰거나 `startMswServer()` 를 부른다.
- 오류 시험에는 401 대신 403/404/409/500 을 쓴다(401 은 토큰 갱신·로그아웃 흐름을 탄다).
- 테스트 파일을 잘게 나누지 않는다 — 화면 테스트는 파일마다 모듈 로딩에 수 초가 든다.
- 커밋 훅(`pre-commit`)은 `VITEST_SKIP_PAGE_TESTS=1` 로 화면·페이지 테스트를 빼고 돈다. 전부는 push 게이트가 돈다.

### 커버리지 현황 (2026-04-14)

- Lines (E2E 기준, MCR V8): **80.15%** (24,883/31,047) — 목표 80% 달성 ✅
- Lines (Istanbul 기준): **81.94%** — 목표 달성 ✅
- 목표: 신규 80% / 전체 70% (가이드라인 참조)
- E2E가 주 측정 채널. 단위 테스트는 pure-logic 파일(훅/리듀서/유틸) 대상으로 추가 중.

## E2E Coverage
- 기본 실행(`pnpm test:e2e`)은 속도를 위해 V8 coverage 수집 비활성화.
- coverage 리포트가 필요하면 `E2E_COVERAGE=1 pnpm test:e2e` 로 실행.
- 산출물: `apps/firehub-web/coverage/`.
- pre-commit 훅에서는 항상 off.

## E2E 앱 이어 쓰기 (WD-1431)
- 기본 끔, `E2E_REUSE_APP=1` 로 켠다(옵트인): 켜면 같은 워커의 테스트는 브라우저 문서를 새로 열지 않고 React 앱만 다시 띄운다(`e2e/fixtures/reuse-app.ts`, `src/main.tsx` 의 `__e2eRemount`).
  - 왜 기본이 아닌가: 같은 커밋(2cb809dfd)에서 웹 E2E 전체를 끔/켬으로 다시 쟀더니 켬은 1202초·flaky 11, 끔은 1684초·flaky 7(-29%)이었다. 켬에서만 흔들린 것이 `api-connections:4917`·`ai-insights/hit-area:80`·`ai-session-switcher-keyboard:436` 이라, 「켬이 flaky 를 늘리면 기본으로 켜지 않는다」는 이슈 기준에 따라 기본을 끔으로 뒀다. 이 셋의 원인을 고쳐 같은 조건 끔/켬 재측정에서 켬 flaky 가 끔 이하임을 보이면 기본을 켬으로 바꾼다.
  - 테스트마다 되돌리는 것:
    - 쿼리 캐시
    - localStorage·sessionStorage(시작 값을 다시 넣는다)
    - body·html 의 style·data 속성과 #root 밖 노드
    - 주소
    - `src/lib/e2e-reuse.ts` 의 `resetAppStateForE2E` 가 부르는 것: `navigator.onLine`·`visibilityState` 덮어쓰기, onlineManager·focusManager, `__schemaRowRenders`, 그리고 api client·AuthContext 갱신 큐·app-history·스크롤 위치·미저장 가드·위젯 렌더 큐·다이얼로그 초점 복원·모달 배경 inert·그래프 탐색 결과 안내·온톨로지 스키마 변경 기억의 `reset…ForTest`.
  - 그 밖의 모듈 수준 변수(새 싱글턴·캐시·플래그)는 같은 워커의 다음 테스트로 그대로 넘어간다.
  - 새로 만들면 그 모듈에 `reset…ForTest` 를 export 하고 `resetAppStateForE2E` 의 동적 import 목록에 넣는다.
- 켜기: `E2E_REUSE_APP=1 pnpm test:e2e`. `E2E_COVERAGE=1` 이면 켜도 늘 꺼진다. 원인 확인: `E2E_REUSE_DEBUG=1` 이면 더럽힘 원인·새로 연 수를 찍는다.
- 「더럽힘」 = 다시 띄우기로 되돌릴 수 없는 일을 한 테스트. 그 테스트는 문서를 실제로 새로 열고, 끝나면 컨텍스트를 버린다.
  - 자동: `page.addInitScript`·`exposeFunction/Binding`·`emulateMedia`·`setExtraHTTPHeaders`·`routeWebSocket`·`addStyleTag`·`addScriptTag`, `page.clock` 의 시계 조작, `context` 의 시작 스크립트·쿠키·권한·`route`·오프라인·위치·`newPage`·`newCDPSession`. `page.route` 가 앞 테스트들이 받아 둔 청크(script·stylesheet)를 겨누거나 핸들러가 청크 요청을 받으면 더럽힘이다.
  - 감싸기 밖이라 직접 표시하는 도우미: `setBrowserOnline`·`setTabVisible`(permissions-offline.fixture), `mockBrandingConfig`(branding.fixture).
  - `page.evaluate` 로 window·document·html·body 에 단 리스너는 테스트 끝에 저절로 뗀다(`reuse-app-state-leak.spec.ts` 카나리가 지킨다).
- `markReusedPageDirty(page)` 를 **첫 goto 전에** 부를 때: evaluate 로 문서 전역을 바꾸는 경우(`navigator.onLine`·`visibilityState`·프로토타입 등), 그리고 단언이 「이 문서가 지연 청크·패널을 처음 받는 순간」에 기대는 경우(Suspense 자리표시, 첫 렌더 비용 — MB-09, edge-icon-keys 「+ 삽입 직후 패널이 따라오는 중」).
- 화면을 이미 만진 뒤(클릭·키·입력) `page.route` 로 받아 둔 청크를 겨누면 문서를 몰래 새로 열지 않고 오류를 던진다 — 그 테스트 맨 앞에 `markReusedPageDirty(page)` 를 둔다. 만지기 전(beforeEach 의 goto 뿐)이면 저절로 새로 연다.
- 앱 출처 밖(`data:`·`about:`·다른 출처)에서 끝난 테스트도 더럽힘이다 — 그 문서에서는 앱 출처 저장소를 비울 수 없어 컨텍스트를 버린다(`reuse-app-replaced-document.spec.ts` 가 지킨다).
- 한계(새 탭과 다른 점):
  - 다시 띄우기로 처리한 `page.goto` 는 응답 대신 `null` 을 돌리고, `waitUntil`·`timeout`·`referer` 옵션을 무시한다. 응답·상태 코드를 보는 테스트는 `markReusedPageDirty(page)` 를 먼저 부른다.
  - 「이번 테스트의 첫 항목」을 지키는 것은 `page.goBack` 감싸기뿐이다. 화면의 `history.back()`·Alt+Left 는 그 항목을 지나 앞 테스트의 화면으로 갈 수 있다.
  - 시작 정리가 마우스를 `(0, 0)` 으로 옮긴다(앞 테스트의 호버 지우기). 그 자리에 호버로 반응하는 요소가 있으면 시작부터 호버 상태다.

## Smoke 분류 (#257)

pre-commit 단계에서 핵심 회귀를 빠르게 검증하기 위해 `@smoke` 태그를 사용한다. 분류는 의미 기반 — 정규식·키워드가 아니라 다음 기준으로 사람/AI가 판단한다.

### Smoke 인 것 (포함)
1. **Happy path** — 정상 입력 + 정상 API 응답에서 의도된 기본 결과가 나오는지 검증
2. **핵심 사용자 경로** — 사용자가 빈번히 거치는 흐름 (페이지 진입 + 핵심 데이터 표시, 도메인 대표 CRUD 1개, 핵심 위젯 진입)
3. **깨지면 도메인 전체가 사실상 불능** — 이 test 가 실패하면 그 도메인의 다른 동작이 의미 없을 정도

### Smoke 아닌 것 (제외)
1. **에지 케이스** — 잘못된 입력, 4xx/5xx 응답, 빈 상태, 권한 거부, 토큰 만료
2. **회귀 검증 전용** — 특정 이슈(#xx)의 재현 방지를 위한 test
3. **UI 미세 동작** — 호버, 툴팁, 접근성 속성, 정렬, 키보드 단축키, 스크롤 디테일
4. **통합 시나리오** — 여러 페이지/세션을 거치는 복합 흐름 (대부분 `e2e/flows/*`)

### 판단 보조 — test 하나를 두고 자문
- 이게 깨지면 사용자가 페이지를 못 쓰는가?
- 매일 거치는 흐름인가?
- "정상" 또는 "기본" 동작을 검증하는가?

위 셋 중 **둘 이상 yes** → smoke 후보. 아니면 제외.

### 부착 방법
```ts
test('데이터셋 목록이 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
  // ...
});
```

### 분포 기대치
- 도메인당 평균 1~3개 smoke (페이지 진입, 핵심 CRUD, 위젯)
- 한 spec 안에 여러 test 가 있어도 smoke 는 보통 1~2개 (가장 본질적인 것만)
- 총 ~80~120개 (전체 ~852 의 10~14%)

### 새 spec 작성 시
- 기본 동작 검증 test 를 가장 먼저 작성하고 `{ tag: '@smoke' }` 부착
- 이슈/에지는 그 다음 또는 별도 describe 블록으로 분리

### 게이트 동작 (#257)
- 커밋 훅(`pre-commit`): web 코드를 바꾸면 `@smoke` + 바꾼 도메인(`src/pages/<domain>/`) spec + 바꾼 spec 파일을 playwright 한 번에 돈다. 공유 영역(components/api/lib/hooks/types)·e2e 헬퍼·매핑 밖 페이지도 `@smoke` 만 — 전체 E2E 는 커밋 때 돌지 않고 push 게이트가 한 번 돈다 (WD-764)
- 비코드 단독: ~5s 통과
- push 시점(`pre-push`): 전체 E2E + gradle 풀 회귀 (안전망)

## Design System

UI 작업(새 페이지, 컴포넌트 생성, 기존 UI 수정) 시 반드시 [`docs/design-system/`](../../docs/design-system/index.md)의 디자인 가이드라인을 참조하여 구현한다. 타이포그래피, 간격, 페이지 패턴, 폼 패턴, 피드백 상태, 색상 토큰 등 모든 UI 규칙은 해당 문서가 단일 원본(Single Source of Truth)이다.
