/**
 * 화면별 탭 제목 시험 (WD-1440 Task 8) — e2e/pages/page-title.spec.ts(WD-580·WD-534, WCAG 2.4.2)의 10건을 모두 옮겼다.
 * 왜 앱 전체(renderPage)인가: 제목은 라우터 최상단 PageTitleSync 와 각 화면이 거는 덮어쓰기(DetailPageTitle·권한 안내·워크스페이스 선택)가
 * 함께 만든다 — 한 쪽만 보면 화면이 덮어쓰기를 빠뜨려도 통과한다. 사이드바 클릭 이동도 실제 셸에서 한다.
 * 경로 → 이름 표 자체는 src/lib/page-title.test.ts, 덮어쓰기 규칙은 PageTitleSync.test.tsx 가 지킨다.
 * 브랜드는 window.__APP_CONFIG__(config.js 가 심는 값)로 바꾼다 — getBranding 이 렌더 때 동기로 읽는다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createTokenResponse,createUserDetail } from '../../e2e/factories/auth.factory';
import { createDatasetDetail } from '../../e2e/factories/dataset.factory';
import { createExecution, createPipelineDetail, createPipelines, createTrigger } from '../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../e2e/fixtures/api-mock';
import { API, errorResponse, resetAuthGlobals,TENANT_A, TENANT_B } from './commonTest.test-helpers';

afterEach(() => {
  // 모듈 전역 토큰·갱신 대기·런타임 브랜딩이 다음 시험으로 새지 않게 비운다
  resetAuthGlobals();
  delete window.__APP_CONFIG__;
});

/** 제목이 기대값이 될 때까지 기다린다 — 제목은 이동·조회 뒤 effect 로 갱신된다 */
const expectTitle = (title: string) => waitFor(() => expect(document.title).toBe(title), { timeout: PAGE_LOAD_TIMEOUT });

/** 데이터셋 목록·상세가 부르는 보조 조회 — 카테고리·태그·보안 등급·저장소 기능 */
const datasetSideHandlers = [
  http.get(`${API}/dataset-categories`, () => HttpResponse.json([])),
  http.get(`${API}/datasets/tags`, () => HttpResponse.json([])),
  http.get(`${API}/security-levels`, () => HttpResponse.json([])),
  http.get(`${API}/data-store/capabilities`, () =>
    HttpResponse.json({ backend: 'POSTGRESQL', geometry: true, rowSearch: true, maxVarcharLength: 10000, defaultVarcharLength: 255 }),
  ),
];

/** 목록 화면이 읽는 조회 — 빈 목록 */
const emptyList = (path: string) => http.get(`${API}${path}`, () => HttpResponse.json(createPageResponse([])));

/** 데이터셋 상세가 읽는 조회(E2E setupDatasetDetailMocks 와 같은 값) */
function datasetDetailHandlers() {
  const detail = createDatasetDetail({ id: 1 });
  return [
    http.get(`${API}/datasets/1`, () => HttpResponse.json(detail)),
    http.get(`${API}/datasets/1/data`, () =>
      HttpResponse.json({ columns: detail.columns, rows: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
    ),
    http.get(`${API}/datasets/1/stats`, () => HttpResponse.json([])),
    http.get(`${API}/datasets/1/queries`, () => HttpResponse.json(createPageResponse([]))),
    http.get(`${API}/analytics/queries/schema`, () => HttpResponse.json({ tables: [] })),
  ];
}

/** 파이프라인 편집기가 마운트 때 읽는 조회(E2E setupPipelineEditorMocks 와 같은 값) */
function pipelineEditorHandlers() {
  return [
    http.get(`${API}/pipelines/1`, () => HttpResponse.json(createPipelineDetail({ id: 1 }))),
    http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([createExecution({ id: 1, pipelineId: 1 })]))),
    http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json([createTrigger({ pipelineId: 1 })])),
    http.get(`${API}/pipelines/1/trigger-events`, () => HttpResponse.json([])),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 1000 }))),
    http.get(`${API}/api-connections`, () => HttpResponse.json([])),
  ];
}

const ADMIN_PERMISSIONS = ['user:read', 'user:write', 'role:read', 'pipeline:read', 'pipeline:write', 'dataset:read'];

describe('화면별 탭 제목 (WD-580)', () => {
  it('사이드바로 이동할 때마다 제목이 「화면 이름 · 브랜드명」으로 바뀐다', async () => {
    const { user, location } = renderPage('/', {
      permissions: ADMIN_PERMISSIONS,
      handlers: [
        http.get(`${API}/pipelines`, () => HttpResponse.json(createPipelines(2))),
        emptyList('/users'),
        ...datasetSideHandlers,
      ],
    });
    // 홈은 브랜드명만
    await screen.findByRole('link', { name: '데이터셋' }, { timeout: PAGE_LOAD_TIMEOUT });
    await expectTitle('Smart Fire Hub');

    // SPA 이동 — 새로고침 없이 경로만 바뀌어도 제목이 따라와야 한다
    await user.click(screen.getByRole('link', { name: '데이터셋' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    await expectTitle('데이터셋 · Smart Fire Hub');

    await user.click(await screen.findByRole('link', { name: '파이프라인' }));
    await waitFor(() => expect(location()).toBe('/pipelines'));
    await expectTitle('파이프라인 · Smart Fire Hub');

    await user.click(await screen.findByRole('link', { name: '사용자 관리' }));
    await waitFor(() => expect(location()).toBe('/admin/users'));
    await expectTitle('사용자 관리 · Smart Fire Hub');

    // 홈으로 돌아오면 다시 브랜드명만
    await user.click(within(screen.getByRole('navigation')).getByRole('link', { name: '홈' }));
    await waitFor(() => expect(location()).toBe('/'));
    await expectTitle('Smart Fire Hub');
  });

  it('상세 화면은 「리소스 이름 · 섹션 이름」을 쓰고, 목록으로 돌아가면 목록 제목으로 돌아온다 (WD-534)', async () => {
    const { user, location } = renderPage('/data/datasets/1', { permissions: ADMIN_PERMISSIONS, handlers: [...datasetDetailHandlers(), ...datasetSideHandlers] });
    expect(await screen.findByRole('heading', { level: 1, name: '테스트 데이터셋' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    await expectTitle('테스트 데이터셋 · 데이터셋 · Smart Fire Hub');

    // 상세가 언마운트되면 덮어쓰기가 풀려 목록 제목이 된다 — 이전 리소스 이름이 남으면 안 된다
    await user.click(within(screen.getByLabelText('현재 위치')).getByRole('link', { name: '데이터셋' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    await expectTitle('데이터셋 · Smart Fire Hub');
  });

  it('파이프라인 상세는 「파이프라인 이름 · 파이프라인」', async () => {
    renderPage('/pipelines/1', { permissions: ADMIN_PERMISSIONS, handlers: pipelineEditorHandlers() });
    await expectTitle('테스트 파이프라인 · 파이프라인 · Smart Fire Hub');
  });

  it('새 파이프라인 화면은 이름이 없어 섹션 제목을 쓴다', async () => {
    renderPage('/pipelines/new', { permissions: ADMIN_PERMISSIONS, handlers: pipelineEditorHandlers() });
    expect(await screen.findByRole('heading', { level: 1, name: '새 파이프라인' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    await expectTitle('파이프라인 · Smart Fire Hub');
  });

  it('사용자 상세는 「사용자 이름 · 사용자 관리」', async () => {
    renderPage('/admin/users/1', {
      permissions: ADMIN_PERMISSIONS,
      handlers: [
        http.get(`${API}/users/1`, () =>
          HttpResponse.json(createUserDetail({ id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com' })),
        ),
        http.get(`${API}/roles`, () => HttpResponse.json([])),
      ],
    });
    await expectTitle('테스트 사용자 · 사용자 관리 · Smart Fire Hub');
  });

  it('없는 경로는 404 제목을 쓴다', async () => {
    renderPage('/this-page-does-not-exist-580');
    expect(await screen.findByText('페이지를 찾을 수 없습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    await expectTitle('페이지를 찾을 수 없음 · Smart Fire Hub');
  });

  it('로그인 화면 제목', async () => {
    // 로그아웃 상태 — 토큰 갱신이 거절돼 로그인으로 간다
    renderPage('/login', { handlers: [http.post(`${API}/auth/refresh`, () => errorResponse(403, '세션 없음'))] });
    expect(await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    await expectTitle('로그인 · Smart Fire Hub');
  });

  it('브랜드명은 런타임 브랜딩(config.js)을 따른다', async () => {
    window.__APP_CONFIG__ = { brandName: 'Acme Data', logoUrl: null, faviconUrl: '/vite.svg' };
    const { user, location } = renderPage('/', { handlers: datasetSideHandlers });
    await screen.findByRole('link', { name: '데이터셋' }, { timeout: PAGE_LOAD_TIMEOUT });
    await expectTitle('Acme Data');

    await user.click(screen.getByRole('link', { name: '데이터셋' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    await expectTitle('데이터셋 · Acme Data');
    // 벤더 기본 브랜드가 제목에 남지 않아야 한다
    expect(document.title).not.toMatch(/Smart Fire Hub/);
  });

  it('테넌트 미선택이면 원래 경로 대신 워크스페이스 선택 제목을 쓴다', async () => {
    // 멤버십이 둘이라 백엔드가 자동 선택하지 않은 토큰 — ProtectedRoute 가 SelectTenantPage 를 그 자리에서 그린다
    renderPage('/data/datasets', {
      handlers: [
        http.post(`${API}/auth/refresh`, () =>
          HttpResponse.json(createTokenResponse({ activeTenantId: null, memberships: [TENANT_A, TENANT_B] })),
        ),
      ],
    });
    expect(await screen.findByRole('heading', { name: '워크스페이스 선택' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    // URL 은 그대로인데 제목이 「데이터셋」이면 보이는 화면과 어긋난다
    expect(window.location.pathname).toBe('/data/datasets');
    await expectTitle('워크스페이스 선택 · Smart Fire Hub');
  });

  it('화면 권한이 없으면 접근 권한 없음 제목을 쓰고, 다른 화면으로 가면 풀린다', async () => {
    // 기본 사용자는 USER 역할·빈 권한 — /admin/users(user:read) 는 레이아웃 안 권한 안내만 보인다
    const { user, location } = renderPage('/admin/users', { handlers: datasetSideHandlers });
    expect(await screen.findByTestId('screen-forbidden', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(location()).toBe('/admin/users');
    await expectTitle('접근 권한 없음 · Smart Fire Hub');

    // 안내가 언마운트되면 덮어쓰기가 풀려 경로 기반 제목으로 돌아온다
    await user.click(screen.getByRole('link', { name: '데이터셋' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    await expectTitle('데이터셋 · Smart Fire Hub');
  });
});
