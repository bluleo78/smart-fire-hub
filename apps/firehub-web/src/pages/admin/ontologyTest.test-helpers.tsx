/**
 * 온톨로지(지식그래프) 화면 테스트 보조(WD-1435 Task 3) — E2E `ontology*.spec.ts` 를 vitest 로 옮기며 쓰는 렌더 도구.
 * Task 4(편집기·탐색)가 같은 도구를 다시 쓴다.
 *
 * describe 이름 규칙: `온톨로지 — <검증>` (예: '온톨로지 — 목록 게이트').
 *
 * 캔버스(Cytoscape)는 happy-dom 에서 그려지지 않으므로 시험 파일이 `vi.mock` 으로 가짜 모듈(cytoscape·-euler·-expand-collapse·-fcose)을 건다
 * (src/test/cytoscapeFake.ts 머리말 참고 — vi.mock 은 파일 맨 위로 끌어올려져 헬퍼에서 대신할 수 없다).
 * 그래서 이 화면 시험은 DOM(문구·패널·대체 노드 목록·data-node-count)만 단언하고, 캔버스 좌표·선택은 E2E 에 남긴다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { vi } from 'vitest';

import { renderScreen, type ScreenResult } from '@/test/renderScreen';

import { ADMIN_PERMISSION_CODES, permissionsHandler } from './adminShared.test-helpers';
import OntologyPage from './OntologyPage';

// 크기 감시는 이 시험들과 무관 — happy-dom 에 없을 수 있어 빈 구현을 둔다.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

/**
 * 온톨로지 화면을 `/knowledge-graph/:view` 라우트에 올린다.
 * @param view 'explore'(그래프 탐색) | 'model'(지식 모델)
 * @param opts.handlers 이 시험의 핸들러 — 앞쪽이 이긴다. ontologyHandlers() 는 따로 넘긴다
 * @param opts.admin 기본 true(ADMIN). false 면 일반 사용자 — permissions 로 권한 코드를 준다
 * @param opts.permissionsHandler 내 권한 응답을 직접 제어할 때(응답 시점 관찰) permissions 대신 준다
 * @param opts.search 시작 주소에 붙일 쿼리(예: '?ontology=2') — 주소로 온톨로지를 여는 시험(WD-1692)
 */
export function renderOntology(
  view: 'explore' | 'model',
  opts: {
    handlers: RequestHandler[];
    admin?: boolean;
    permissions?: string[];
    permissionsHandler?: RequestHandler;
    search?: string;
  },
): ScreenResult {
  const admin = opts.admin ?? true;
  return renderScreen(<OntologyPage />, {
    path: `/knowledge-graph/${view}${opts.search ?? ''}`,
    route: '/knowledge-graph/:view',
    handlers: [
      opts.permissionsHandler ?? permissionsHandler(opts.permissions ?? (admin ? ADMIN_PERMISSION_CODES : ['dataset:read'])),
      ...opts.handlers,
    ],
    auth: { isAdmin: admin },
  });
}

/**
 * 온톨로지 쓰기 API 캡처 — 보낸 본문(JSON, 없으면 null)을 `requests` 에 모으고 지정한 응답을 돌려준다.
 * 읽기 핸들러(ontologyHandlers)와 달리 시험마다 응답이 달라 여기서 한 줄로 만든다.
 * @param method HTTP 메서드
 * @param path '/api/v1/...' 경로(`:id` 같은 파라미터 가능)
 * @param opts.status 응답 상태(기본 200) — 204 면 본문 없이 답한다
 * @param opts.body 응답 본문(기본 {})
 * @param opts.gate 주면 이 promise 가 풀릴 때까지 응답을 붙잡는다(요청 중 구간을 시간에 기대지 않고 만든다)
 */
export function captureOntologyWrite(
  method: 'post' | 'patch' | 'put' | 'delete',
  path: string,
  opts: { status?: number; body?: unknown; gate?: Promise<void> } = {},
): { requests: unknown[]; handler: RequestHandler } {
  const requests: unknown[] = [];
  const handler = http[method](path, async ({ request }) => {
    const text = await request.text();
    requests.push(text ? (JSON.parse(text) as unknown) : null);
    if (opts.gate) await opts.gate;
    const status = opts.status ?? 200;
    if (status === 204) return new HttpResponse(null, { status });
    return HttpResponse.json((opts.body ?? {}) as object, { status });
  });
  return { requests, handler };
}

/** 그래프 컨테이너의 노드 수 속성(data-node-count) 읽기 — 필터·검색 후 그려질 노드 수다 */
export const nodeCountOf = (testId: 'instance-graph' | 'schema-graph') => screen.getByTestId(testId).getAttribute('data-node-count');

/** 그래프가 노드 n개로 그려질 때까지 기다린다(waitFor) — 동기 단언이 필요하면 nodeCountOf 를 직접 쓴다 */
export const expectNodeCount = (testId: 'instance-graph' | 'schema-graph', n: number) => waitFor(() => expect(nodeCountOf(testId)).toBe(String(n)));

/**
 * 그래프 탐색 탭의 그래프 의존 컨트롤(이름 검색·타입 묶기·타입 필터 패널·접기 토글)이 각각 count 개인지 본다 — E2E expectGraphControls 와 같은 묶음.
 * slotKept: 조회 실패·읽기 제한은 이름 검색·타입 묶기를 invisible 로 남겨 자리를 지킨다(WD-1372) — 사용자에게는 없는 것.
 */
export function expectGraphControls(count: 0 | 1, opts: { slotKept?: boolean } = {}) {
  const search = screen.queryByPlaceholderText('이름 검색');
  const group = screen.queryByRole('button', { name: '타입 묶기' });
  if (count === 0 && opts.slotKept) {
    // invisible 은 SearchInput 의 바깥 래퍼에 걸린다 — 조상 중에 있으면 보이지 않는 자리 지킴이다
    // 자리 지킴은 요소가 «있되» 보이지 않는 것 — 아예 사라지면(언마운트) 툴바가 밀리는 회귀라 먼저 존재를 단언한다
    expect(search).not.toBeNull();
    expect(group).not.toBeNull();
    for (const el of [search, group]) expect(el!.closest('.invisible')).not.toBeNull();
    // 접기 토글도 자리만 지키고(invisible) 패널은 없다 — 패널 자리는 빈 칸(aria-hidden)이 대신한다
    expect(screen.queryAllByTestId('type-filter-panel')).toHaveLength(0);
    expect(screen.queryAllByTestId('type-filter-panel-skeleton')).toHaveLength(0);
    for (const el of screen.queryAllByRole('button', { name: /^타입 필터 (접기|펼치기)$/ })) expect(el.closest('.invisible')).not.toBeNull();
    return;
  }
  expect(screen.queryAllByPlaceholderText('이름 검색')).toHaveLength(count);
  expect(screen.queryAllByRole('button', { name: '타입 묶기' })).toHaveLength(count);
  if (count === 0) expect(screen.queryAllByTestId('type-filter-panel-empty-slot')).toHaveLength(0);
  expectTypeFilterControls(count);
}

/** 타입 필터 패널·접기 토글이 각각 count 개 — 확정 상태에서 스켈레톤은 늘 0개(WD-1041) */
export function expectTypeFilterControls(count: 0 | 1) {
  expect(screen.queryAllByTestId('type-filter-panel')).toHaveLength(count);
  expect(screen.queryAllByTestId('type-filter-panel-skeleton')).toHaveLength(0);
  expect(screen.queryAllByRole('button', { name: /^타입 필터 (접기|펼치기)$/ })).toHaveLength(count);
}

/**
 * 대체 노드 목록에서 이름이 맞는 항목을 키보드(Enter)로 활성화해 노드 상세 서랍을 연다.
 * 캔버스(cytoscape)는 가짜라 노드를 클릭할 수 없으므로, 접근 가능한 대체 목록으로 같은 동작을 일으킨다.
 */
export async function openDrawerOf(user: ReturnType<typeof renderOntology>['user'], name: string) {
  const list = screen.getByTestId('instance-graph-node-list');
  const items = [...list.querySelectorAll<HTMLElement>('[data-graph-item]')];
  const item = items.find((el) => el.textContent?.includes(name));
  // 이름이 목록에 없으면(필터·검색으로 숨겨짐 등) 원인이 드러나게 보이는 항목을 함께 알린다
  if (!item) throw new Error(`대체 노드 목록에 「${name}」 항목이 없다 — 보이는 항목: ${items.map((el) => el.textContent?.trim()).join(', ') || '(없음)'}`);
  item.focus();
  await user.keyboard('{Enter}');
  return screen.findByTestId('node-detail-drawer');
}

/**
 * 대체 목록에서 open 항목만 펼침이고 그 aria-controls 가 열린 패널을 가리키는지, 나머지는 접힘이고 가리키는 것이 없는지 본다(WD-1796, WD-1806).
 * @param listTestId - 대체 목록의 testid
 * @param open - 펼쳐져 있어야 할 항목의 글 앞부분. null 이면 모두 접힘
 * @param panelTestId - 펼친 항목이 가리켜야 할 패널의 testid
 */
export function expectOnlyExpanded(listTestId: string, open: string | null, panelTestId: string) {
  const items = [...screen.getByTestId(listTestId).querySelectorAll<HTMLElement>('[data-graph-item]')];
  expect(items.length).toBeGreaterThan(0);
  const expanded = items.filter((item) => open !== null && item.textContent?.startsWith(open));
  expect(expanded).toHaveLength(open === null ? 0 : 1);
  for (const item of items) {
    if (expanded.includes(item)) {
      expect(item).toHaveAttribute('aria-expanded', 'true');
      expect(document.getElementById(item.getAttribute('aria-controls') ?? '')).toBe(screen.getByTestId(panelTestId));
    } else {
      expect(item).toHaveAttribute('aria-expanded', 'false');
      expect(item).not.toHaveAttribute('aria-controls');
    }
  }
}
