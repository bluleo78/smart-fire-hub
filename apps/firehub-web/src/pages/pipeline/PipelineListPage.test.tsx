/**
 * 파이프라인 목록 화면 시험(WD-1439) — 아래 E2E(apps/firehub-web/e2e/pages/pipeline)에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-list.spec.ts (WD-1255·WD-621·WD-170·WD-310·WD-419·WD-437·WD-122·#165·#549·이슈 #68)
 *  - pipeline-list-next-page-error.spec.ts (WD-956·WD-990 의 요청·문구·aria 상태)
 *  - pipeline-list-row-click.spec.ts (WD-1290 의 이동·window.open 판정)
 *  - pipeline-list-sortable.spec.ts (정렬 순환·범위 안내)
 *  - pipeline-menu-permission.spec.ts (WD-1307 메뉴·라우트 권한 — 앱 셸이 필요해 renderPage)
 *  - pipeline-detail-permissions.spec.ts 의 목록·/pipelines/new 쪽(WD-219 — 추가·삭제 버튼, 쓰기 권한 없는 직접 진입). 상세 쪽은 PipelineEditorPage.run-permissions.test.tsx
 * 폭·기하·포커스·실제 새 탭·캔버스는 happy-dom 이 재지 못해 E2E 에 판정 태그로 남겼다.
 */
import { onlineManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderPage } from '@/test/renderPage';

import { createAdminUserDetail } from '../../../e2e/factories/auth.factory';
import { createPipeline, createPipelines } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineListPage from './PipelineListPage';
import {
  advance,
  API,
  captureRequests,
  createGate,
  deleteImpactHandler,
  expectNoNewRequests,
  expectNoRequest,
  expectQueriesSettled,
  fakeIntervals,
  findToast,
  middleClick,
  PIPELINE_PERMISSIONS,
  renderPipeline,
} from './pipelineTest.test-helpers';

/** 이 화면의 시작 주소 */
const LIST = '/pipelines';

/** 목록 조회(GET /pipelines)를 고정 응답으로 돌려주는 핸들러 */
function listOf(items: ReturnType<typeof createPipelines>, overrides?: Parameters<typeof createPageResponse>[1]): RequestHandler {
  return http.get(API + '/pipelines', () => HttpResponse.json(createPageResponse(items, overrides)));
}

/** 목록 화면을 올린다 — 조회 핸들러는 시험이 넘긴다 */
function renderList(handlers: RequestHandler[], opts: { permissions?: string[] } = {}) {
  return renderPipeline(<PipelineListPage />, { path: LIST, handlers, permissions: opts.permissions });
}

/** 데이터 행(머리글 제외)의 이름 칸 글자들 */
const rowNames = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent);

describe('파이프라인 목록 — 렌더링·상태 (pipeline-list.spec)', () => {
  it('작업 열 머리글이 스크린리더 이름 「작업」을 가진다 (WD-1255)', async () => {
    renderList([listOf(createPipelines(5))]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    const head = document.querySelector('thead') as HTMLElement;
    expect(within(head).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('빈 목록일 때 빈 상태 메시지를 표시한다', async () => {
    renderList([listOf([])]);
    expect(await screen.findByText('파이프라인이 없습니다.')).toBeVisible();
  });

  it('빈 목록에서 만들기 버튼을 누르면 새 파이프라인 화면으로 간다 (WD-621)', async () => {
    const { user, location } = renderList([listOf([])]);
    // 빈 상태 행 안의 버튼 — 머리말 「새 파이프라인」과 구분해 빈 행 안에서 찾는다
    const emptyRow = (await screen.findByText('파이프라인이 없습니다.')).closest('tr') as HTMLElement;
    await user.click(within(emptyRow).getByRole('link', { name: '새 파이프라인 만들기' }));
    expect(location()).toBe('/pipelines/new');
  });

  it('생성 권한(pipeline:write)이 없으면 빈 목록에 만들기 버튼을 두지 않는다 (WD-621)', async () => {
    const { queryClient } = renderList([listOf([])], { permissions: ['pipeline:read'] });
    expect(await screen.findByText('파이프라인이 없습니다.')).toBeVisible();
    // 권한 응답이 처리된 뒤에 「없음」을 본다 — 로딩 중의 숨김과 구분
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('link', { name: '새 파이프라인 만들기' })).toBeNull();
    expect(screen.queryByRole('link', { name: '새 파이프라인' })).toBeNull();
  });

  it('파이프라인 추가 버튼 클릭 시 /new 페이지로 이동한다', async () => {
    const { user, location } = renderList([listOf(createPipelines(3))]);
    await user.click(await screen.findByRole('link', { name: /새 파이프라인/ }));
    expect(location()).toBe('/pipelines/new');
  });

  it('활성 파이프라인에 활성 뱃지가 표시된다 (status=active, success 색)', async () => {
    renderList([listOf([createPipeline({ id: 1, name: '활성 파이프라인', isActive: true })])]);
    await screen.findByRole('cell', { name: '활성 파이프라인' });
    // 이슈 #68: 의미↔색 매핑 통일 — '활성'은 success(녹색) variant
    const badge = Array.from(document.querySelectorAll('[data-slot="badge"]')).find((b) => b.textContent === '활성');
    expect(badge).toBeDefined();
    expect(badge).toHaveAttribute('data-status', 'active');
    expect(badge).toHaveAttribute('data-variant', 'success');
  });

  it('비활성 파이프라인에 비활성 뱃지가 표시된다 (status=inactive, secondary 색)', async () => {
    renderList([listOf([createPipeline({ id: 1, name: '비활성 파이프라인', isActive: false })])]);
    await screen.findByRole('cell', { name: '비활성 파이프라인' });
    const badge = Array.from(document.querySelectorAll('[data-slot="badge"]')).find((b) => b.textContent === '비활성');
    expect(badge).toBeDefined();
    expect(badge).toHaveAttribute('data-status', 'inactive');
    expect(badge).toHaveAttribute('data-variant', 'secondary');
  });

  it('트리거가 있는 파이프라인은 트리거 수 뱃지를 표시하고 0 이면 표시하지 않는다', async () => {
    renderList([
      listOf([
        createPipeline({ id: 1, name: '트리거 파이프라인', triggerCount: 3 }),
        createPipeline({ id: 2, name: '트리거 없는 파이프라인', triggerCount: 0 }),
      ]),
    ]);
    const withTrigger = (await screen.findByRole('cell', { name: '트리거 파이프라인' })).closest('tr') as HTMLElement;
    expect(within(withTrigger).getByText('3')).toBeVisible();
    // '0' 글자는 날짜 칸에도 있을 수 있어 뱃지 요소로 범위를 좁힌다
    const noTrigger = screen.getByRole('cell', { name: '트리거 없는 파이프라인' }).closest('tr') as HTMLElement;
    const zeroBadges = Array.from(noTrigger.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent === '0');
    expect(zeroBadges).toHaveLength(0);
  });

  it('쪽이 여럿이면 페이지네이션과 10개 행을 그린다', async () => {
    renderList([listOf(createPipelines(10), { totalElements: 25, totalPages: 3 })]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    // 머리글 1행 + 데이터 10행
    expect(screen.getAllByRole('row')).toHaveLength(11);
    expect(screen.getByRole('navigation', { name: '페이지네이션' })).toBeVisible();
  });

  it('목록 렌더 요약 — 제목·머리글·행·활성 뱃지·스텝 수 (E2E @wiring 이 라우트까지 같은 것을 본다)', async () => {
    renderList([listOf(createPipelines(5))]);
    expect(await screen.findByRole('heading', { name: '파이프라인 관리' })).toBeVisible();
    for (const name of ['이름', '상태', '스텝 수']) expect(screen.getByRole('columnheader', { name })).toBeVisible();
    expect(await screen.findByRole('cell', { name: '파이프라인 5' })).toBeVisible();
    expect(screen.getAllByRole('row')).toHaveLength(6);
    // 팩토리 기본값: isActive true, stepCount 2
    const first = screen.getAllByRole('row')[1];
    expect(within(first).getByText('활성')).toBeVisible();
    expect(within(first).getByRole('cell', { name: '2' })).toBeVisible();
  });

  it('서버 에러(500) 시 빈 목록이 아니라 불러오기 실패 안내를 보인다 (WD-122)', async () => {
    renderList([http.get(API + '/pipelines', () => HttpResponse.json({}, { status: 500 }))]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('파이프라인 목록을 불러오지 못했습니다.');
    // 조회 실패를 스크린리더에 알린다(role=alert, WD-938) — 500 은 빨간 글자 그대로
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(within(alert).getByText('파이프라인 목록을 불러오지 못했습니다.')).toHaveClass('text-destructive');
    const table = screen.getByRole('table', { name: '파이프라인 목록' });
    // 다시 시도 버튼은 alert 밖 같은 셀 안에 있다
    expect(within(table).getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(within(alert).queryByRole('button')).toBeNull();
    expect(within(table).queryByText('파이프라인이 없습니다.')).toBeNull();
    // 권한 문제는 아니므로 추가 버튼은 그대로 둔다
    expect(screen.getByRole('link', { name: '새 파이프라인' })).toBeVisible();
  });

  it('조회 권한이 없으면(403) 권한 안내를 보이고 추가 버튼을 숨긴다 (WD-122)', async () => {
    const list = captureRequests('get', '/pipelines', () =>
      HttpResponse.json({ status: 403, error: 'Forbidden', message: 'Missing required permission: pipeline:read' }, { status: 403 }),
    );
    const { queryClient } = renderList([list.handler]);
    const message = '파이프라인 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    const table = screen.getByRole('table', { name: '파이프라인 목록' });
    const status = await within(table).findByRole('status');
    expect(status).toHaveTextContent(message);
    // 권한 안내는 status·polite 로 알리되(WD-990) 흐린 안내 톤을 유지하고 assertive alert 는 함께 뜨지 않는다
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(within(status).getByText(message)).toHaveClass('text-muted-foreground');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(table).queryByText('파이프라인이 없습니다.')).toBeNull();
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('link', { name: '새 파이프라인' })).toBeNull();
    // 다시 해도 같아 버튼을 두지 않고, 요청은 한 번뿐이다
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    await expectNoRequest(() => list.calls.slice(1));
    expect(list.calls).toHaveLength(1);
  });
});

describe('파이프라인 목록 — 첫 사용 빈 상태 4요소 (WD-1585)', () => {
  const WRITE_HINT = '새 파이프라인을 만들어 시작하세요.';
  const NO_WRITE_HINT = '파이프라인 만들기 권한이 없습니다.';

  /** 빈 상태 제목을 담은 라이브 리전(role=status) */
  async function findEmptyStatus() {
    const title = await screen.findByText('파이프라인이 없습니다.', { exact: true });
    return { title, status: title.closest('[role="status"]') as HTMLElement };
  }

  /** 빈 셀 안의 장식 아이콘 중 링크·버튼 밖의 것(= 빈 상태 아이콘) */
  function emptyIcons(inside: HTMLElement) {
    const cell = inside.closest('[data-slot="table-visible-content"]') as HTMLElement;
    return Array.from(cell.querySelectorAll('svg[aria-hidden="true"]')).filter((el) => !el.closest('a, button'));
  }

  afterEach(() => {
    // 오프라인 시험이 다른 시험에 새지 않게 항상 온라인으로 되돌린다
    onlineManager.setOnline(true);
  });

  it('쓰기 권한이 있으면 GitBranch 아이콘·굵은 제목·설명이 있고 아이콘·버튼은 status 밖이다', async () => {
    const { queryClient } = renderList([listOf([])]);
    await findEmptyStatus();
    // 권한 응답이 목록보다 늦으면 설명이 잠깐 「권한 없음」일 수 있어, 쿼리가 끝난 뒤 리전을 다시 찾아 단언한다(지연 리전 교체로 떨어진 노드도 피함)
    await expectQueriesSettled(queryClient);
    const { title, status } = await findEmptyStatus();
    expect(title).toHaveClass('font-medium');
    expect(status.textContent?.trim()).toBe('파이프라인이 없습니다.' + WRITE_HINT);
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('link')).toBeNull();
    const icons = emptyIcons(status);
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass('lucide-git-branch');
    const emptyRow = title.closest('tr') as HTMLElement;
    expect(within(emptyRow).getByRole('link', { name: '새 파이프라인 만들기' })).toBeInTheDocument();
  });

  it('쓰기 권한이 없으면 같은 아이콘·제목과 권한 안내 설명이 있고 버튼은 없다', async () => {
    const { queryClient } = renderList([listOf([])], { permissions: ['pipeline:read'] });
    await findEmptyStatus();
    await expectQueriesSettled(queryClient);
    const { status } = await findEmptyStatus();
    expect(status.textContent?.trim()).toBe('파이프라인이 없습니다.' + NO_WRITE_HINT);
    const icons = emptyIcons(status);
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass('lucide-git-branch');
    expect(screen.queryByRole('link', { name: '새 파이프라인 만들기' })).toBeNull();
  });

  it('권한 응답을 기다리는 동안에는 「권한 없음」 설명을 보이지 않고, 받은 뒤 쓰기 안내로 바뀐다 (WD-1585 리뷰 후속)', async () => {
    // 목록은 바로 오고 권한은 시험이 풀 때까지 붙잡는다 — 권한을 모르는 동안 「권한 없음」을 단정하면 권한 있는 사용자에게 틀린 낭독이 나간다
    const permissionsGate = createGate();
    renderList([
      http.get(API + '/auth/me/permissions', async () => {
        await permissionsGate.promise;
        return HttpResponse.json(PIPELINE_PERMISSIONS);
      }),
      listOf([]),
    ]);
    try {
      const { status } = await findEmptyStatus();
      expect(status.textContent?.trim()).toBe('파이프라인이 없습니다.');
      expect(screen.queryByText(NO_WRITE_HINT)).toBeNull();
    } finally {
      permissionsGate.release();
    }
    expect(await screen.findByText(WRITE_HINT)).toBeInTheDocument();
    expect(screen.queryByText(NO_WRITE_HINT)).toBeNull();
  });

  it('권한 조회가 실패하면(모름) 「권한 없음」이라 단정하지 않는다 (WD-1585 리뷰 후속, WD-1337)', async () => {
    const { queryClient } = renderList([
      http.get(API + '/auth/me/permissions', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
      listOf([]),
    ]);
    await findEmptyStatus();
    await expectQueriesSettled(queryClient);
    const { status } = await findEmptyStatus();
    expect(status.textContent?.trim()).toBe('파이프라인이 없습니다.');
    expect(screen.queryByText(NO_WRITE_HINT)).toBeNull();
    expect(screen.queryByText(WRITE_HINT)).toBeNull();
  });

  it('오프라인 대기 행에는 아이콘·설명이 없다', async () => {
    onlineManager.setOnline(false);
    renderList([listOf([])]);
    const msg = await screen.findByText(/인터넷 연결이 없어/);
    const cell = msg.closest('[data-slot="table-visible-content"]') as HTMLElement;
    expect(cell.querySelector('.lucide-git-branch')).toBeNull();
    expect(screen.queryByText(WRITE_HINT)).toBeNull();
    expect(screen.queryByText(NO_WRITE_HINT)).toBeNull();
    expect(screen.queryByText('파이프라인이 없습니다.', { exact: true })).toBeNull();
  });
});

describe('파이프라인 목록 — 삭제 확인 창 (pipeline-list.spec)', () => {
  /** 삭제 대상 목록(파이프라인 1·2) + 영향 조회 + 삭제 붙잡기 */
  function setupDelete(impact: Parameters<typeof deleteImpactHandler>[0] = {}, impactStatus = 200, deleteStatus?: { status: number; body: unknown }) {
    const del = captureRequests('delete', '/pipelines/1', () =>
      deleteStatus ? HttpResponse.json(deleteStatus.body as Record<string, unknown>, { status: deleteStatus.status }) : new HttpResponse(null, { status: 204 }),
    );
    const impactCalls = captureRequests('get', '/pipelines/1/delete-impact', () => ({
      tempDatasetCount: 0,
      hasHiddenTempDatasets: false,
      activeExecution: 'NONE',
      downstreamChainTriggers: [],
      ...impact,
    }));
    const impactHandler = impactStatus === 200 ? impactCalls.handler : deleteImpactHandler({}, impactStatus);
    // 두 번째 파이프라인의 영향 조회는 열지 않으므로 기본값으로 둔다
    const view = renderList([del.handler, impactHandler, deleteImpactHandler(), listOf(createPipelines(2))]);
    return { ...view, del, impactCalls };
  }

  /** 첫 행의 삭제 버튼을 눌러 확인 창을 연다 */
  async function openFirstDelete(view: ReturnType<typeof setupDelete>) {
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await view.user.click(screen.getByRole('button', { name: '파이프라인 1 삭제' }));
    return screen.findByRole('alertdialog');
  }

  it('행 삭제 버튼 접근 이름에 파이프라인 이름이 들어가 행을 구분한다(WD-1629)', async () => {
    renderList([listOf(createPipelines(2))]);
    await screen.findByRole('cell', { name: '파이프라인 1' });

    expect(screen.getByRole('button', { name: '파이프라인 1 삭제' })).toBeVisible();
    expect(screen.getByRole('button', { name: '파이프라인 2 삭제' })).toBeVisible();
    expect(screen.queryAllByRole('button', { name: '삭제' })).toHaveLength(0);
  });

  it('삭제 버튼 클릭 시 확인 다이얼로그가 열리고 확인하면 DELETE 가 나간다', async () => {
    const view = setupDelete();
    const dialog = await openFirstDelete(view);
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await view.user.click(confirm);
    await waitFor(() => expect(view.del.calls).toHaveLength(1));
    expect(view.del.calls[0].url.pathname).toBe(API + '/pipelines/1');
  });

  it('삭제 확인 창에 함께 삭제될 자동 생성 임시 데이터셋 개수를 안내한다 (WD-170)', async () => {
    const view = setupDelete({ tempDatasetCount: 3 });
    const dialog = await openFirstDelete(view);
    const impact = await within(dialog).findByTestId('pipeline-delete-impact');
    expect(impact).toHaveTextContent('자동 생성된 임시 데이터셋 3개도 함께 삭제됩니다');
    // 안내를 받은 뒤 삭제 버튼이 켜지고, 누르면 그 파이프라인 삭제 요청이 간다
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await view.user.click(confirm);
    await waitFor(() => expect(view.del.calls).toHaveLength(1));
  });

  it('함께 삭제될 임시 데이터셋이 없으면 안내 문구 없이 일반 확인 창을 보인다 (WD-170)', async () => {
    const view = setupDelete();
    const dialog = await openFirstDelete(view);
    // 조회가 끝나 삭제 버튼이 켜진 뒤에 「없음」을 본다 — 조회 중에는 안내가 아직 없어 공허하게 통과한다
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    expect(within(dialog).queryByTestId('pipeline-delete-impact')).toBeNull();
    expect(dialog).not.toHaveTextContent('임시 데이터셋');
    expect(dialog).toHaveTextContent('"파이프라인 1" 파이프라인을 정말 삭제하시겠습니까?');
  });

  it('삭제 확인 창에 이 파이프라인을 선행으로 둔 연쇄 트리거가 꺼진다고 목록과 함께 안내한다 (WD-419)', async () => {
    const triggers = Array.from({ length: 6 }, (_, i) => ({
      triggerId: 10 + i,
      triggerName: '연쇄 트리거 ' + (i + 1),
      pipelineId: 100 + i,
      pipelineName: '하류 파이프라인 ' + (i + 1),
    }));
    const view = setupDelete({ tempDatasetCount: 1, downstreamChainTriggers: triggers });
    const dialog = await openFirstDelete(view);
    // 기존 임시 데이터셋 안내는 그대로 남는다
    expect(await within(dialog).findByTestId('pipeline-delete-impact')).toHaveTextContent('자동 생성된 임시 데이터셋 1개도 함께 삭제됩니다');
    const chain = within(dialog).getByTestId('pipeline-delete-chain-impact');
    expect(chain).toHaveTextContent('이 파이프라인을 선행으로 둔 연쇄 트리거 6개가 꺼집니다');
    // 5개까지 이름으로 보이고 나머지는 「외 1개」로 줄인다
    const items = within(chain).getAllByRole('listitem');
    expect(items).toHaveLength(6);
    expect(items[0]).toHaveTextContent(/^파이프라인 「하류 파이프라인 1」 — 트리거 「연쇄 트리거 1」$/);
    expect(items[4]).toHaveTextContent(/^파이프라인 「하류 파이프라인 5」 — 트리거 「연쇄 트리거 5」$/);
    expect(items[5]).toHaveTextContent(/^외 1개$/);
    expect(chain).not.toHaveTextContent('하류 파이프라인 6');
    // 꺼지는 것은 안내일 뿐 삭제를 막지 않는다
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await view.user.click(confirm);
    await waitFor(() => expect(view.del.calls).toHaveLength(1));
  });

  it.each([
    ['빈 목록', { downstreamChainTriggers: [] }],
    ['필드 자체가 없는 이전 서버 응답', { downstreamChainTriggers: undefined }],
  ])('하류 연쇄 트리거가 없으면(%s) 연쇄 트리거 안내를 보이지 않는다 (WD-419)', async (_name, impact) => {
    const view = setupDelete(impact as never);
    const dialog = await openFirstDelete(view);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    expect(within(dialog).queryByTestId('pipeline-delete-chain-impact')).toBeNull();
    expect(dialog).not.toHaveTextContent('연쇄 트리거');
  });

  it('볼 수 없는 임시 데이터셋이 함께 지워질 대상에 있으면 안내하고 삭제 버튼을 막는다 (WD-310)', async () => {
    const view = setupDelete({ tempDatasetCount: 1, hasHiddenTempDatasets: true });
    const dialog = await openFirstDelete(view);
    const impact = await within(dialog).findByTestId('pipeline-delete-impact');
    expect(impact).toHaveTextContent('볼 수 없는 임시 데이터셋이 있어 삭제할 수 없습니다');
    expect(impact).toHaveTextContent('관리자에게 삭제를 요청하세요');
    // 숨긴 개수·「함께 삭제됩니다」 안내는 보이지 않는다
    expect(dialog).not.toHaveTextContent('함께 삭제됩니다');
    // 삭제 버튼은 꺼져 있고, 삭제 요청은 가지 않는다
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
    await expectNoRequest(view.del.calls);
  });

  it('삭제 영향 조회가 실패하면 경고를 보이고 삭제는 허용한다 (WD-170)', async () => {
    const view = setupDelete({}, 500);
    const dialog = await openFirstDelete(view);
    expect(await within(dialog).findByTestId('pipeline-delete-impact')).toHaveTextContent('함께 삭제되는 항목을 불러오지 못했습니다');
    await view.user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(view.del.calls).toHaveLength(1));
    expect(view.del.calls[0].url.pathname).toBe(API + '/pipelines/1');
  });

  it('실행 중이라 삭제가 거부되면(409) 서버 안내 문구를 보이고 목록에 남긴다 (WD-437)', async () => {
    const message = '실행 중에는 삭제할 수 없습니다. 실행을 취소한 뒤 삭제하세요';
    const view = setupDelete({}, 200, { status: 409, body: { status: 409, error: 'Conflict', message } });
    const dialog = await openFirstDelete(view);
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await view.user.click(confirm);
    // 서버 문구가 토스트로 보이고, 성공 토스트는 없다
    await findToast(message);
    expect(document.querySelector('[data-sonner-toast]')?.textContent ?? '').not.toMatch(/삭제되었습니다/);
    expect(screen.queryByText(/삭제되었습니다/)).toBeNull();
    // 파이프라인은 목록에 그대로 남는다
    expect(screen.getByRole('cell', { name: '파이프라인 1' })).toBeVisible();
  });

  it.each([
    ['ACTIVE', '실행 중에는 삭제할 수 없습니다. 실행을 취소한 뒤 삭제하세요'],
    ['CANCELLING', '실행 취소가 진행 중입니다. 취소가 끝난 뒤 다시 삭제하세요'],
  ])('진행 중 실행이 있으면(%s) 확인 창이 안내하고 삭제 버튼을 막는다 (WD-437)', async (state, title) => {
    const view = setupDelete({ activeExecution: state as 'ACTIVE' | 'CANCELLING' });
    const dialog = await openFirstDelete(view);
    expect(await within(dialog).findByTestId('pipeline-delete-impact')).toHaveTextContent(title);
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
    await expectNoRequest(view.del.calls);
  });

  it('마지막 쪽의 유일한 항목을 삭제하면 이전 쪽으로 이동해 남은 항목을 보여준다 (#549)', async () => {
    // 총 11건 → size=10 기준 2쪽. 삭제 뒤 쪽을 보정하지 않으면 없는 page=1 을 다시 요청해 「결과 없음」으로 오표시된다
    const first = createPipelines(10);
    const last = createPipeline({ id: 11, name: '파이프라인 11' });
    let deleted = false;
    const list = http.get(API + '/pipelines', ({ request }) => {
      const requested = new URL(request.url).searchParams.get('page') ?? '0';
      if (!deleted) {
        return HttpResponse.json(
          requested === '1'
            ? createPageResponse([last], { page: 1, totalElements: 11, totalPages: 2 })
            : createPageResponse(first, { page: 0, totalElements: 11, totalPages: 2 }),
        );
      }
      return HttpResponse.json(
        requested === '1'
          ? createPageResponse([], { page: 1, totalElements: 10, totalPages: 1 })
          : createPageResponse(first, { page: 0, totalElements: 10, totalPages: 1 }),
      );
    });
    const del = captureRequests('delete', '/pipelines/11', () => {
      deleted = true;
      return new HttpResponse(null, { status: 204 });
    });
    const { user } = renderList([list, del.handler, deleteImpactHandler()]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    await screen.findByRole('cell', { name: '파이프라인 11' });
    await user.click(screen.getByRole('button', { name: '파이프라인 11 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    expect(await screen.findByRole('cell', { name: '파이프라인 10' })).toBeVisible();
    expect(screen.getByRole('cell', { name: '파이프라인 1' })).toBeVisible();
    expect(screen.queryByText('파이프라인이 없습니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '2 페이지' })).toBeNull();
    expect(del.calls).toHaveLength(1);
  });
});

/** 쪽별로 응답하는 목록 핸들러 — 30건 중 page 쿼리로 10건씩 나눠 주고, 쪽별 요청 수를 센다 */
function pagedList(opts: { failPages?: Set<number>; gates?: Record<number, Promise<void> | undefined> } = {}) {
  const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0 };
  const failPages = opts.failPages ?? new Set<number>();
  const gates = opts.gates ?? {};
  const all = createPipelines(30);
  const handler = http.get(API + '/pipelines', async ({ request }) => {
    const idx = Number(new URL(request.url).searchParams.get('page') ?? '0');
    counts[idx] = (counts[idx] ?? 0) + 1;
    // 재요청 중 상태를 보게 시험이 건 문이 풀릴 때까지 응답을 붙잡는다(실패 응답도 붙잡은 뒤)
    await gates[idx];
    if (failPages.has(idx)) return HttpResponse.json({ status: 500, error: 'Internal Server Error' }, { status: 500 });
    return HttpResponse.json(createPageResponse(all.slice(idx * 10, idx * 10 + 10), { page: idx, totalElements: 30 }));
  });
  return { handler, counts, failPages, gates };
}

const PAGE_FAIL_MESSAGE = '이 쪽을 불러오지 못했습니다. 다시 시도하거나 다른 쪽으로 이동하세요.';
const FIRST_FAIL_MESSAGE = '파이프라인 목록을 불러오지 못했습니다.';

describe('파이프라인 목록 — 다음 쪽 조회 실패 복구 (pipeline-list-next-page-error.spec, WD-956)', () => {
  it('다음 쪽 조회가 실패하면 쪽 이동이 남아 이전 쪽으로 돌아갈 수 있고 실패가 alert 로 알려진다', async () => {
    const paged = pagedList({ failPages: new Set([1]) });
    const { user } = renderList([paged.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    const table = screen.getByRole('table', { name: '파이프라인 목록' });
    const alert = await within(table).findByRole('alert');
    expect(alert).toHaveTextContent(PAGE_FAIL_MESSAGE);
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(within(table).getByRole('button', { name: '다시 시도' })).toBeVisible();
    // 쪽 이동이 사라지지 않는다
    const prev = screen.getByRole('button', { name: '이전 페이지' });
    await user.click(prev);
    expect(await screen.findByRole('cell', { name: '파이프라인 1' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('다음 쪽 실패 뒤 「다시 시도」로 그 쪽을 다시 받는다', async () => {
    const paged = pagedList({ failPages: new Set([1]) });
    const { user } = renderList([paged.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('alert');
    const before = paged.counts[1];

    paged.failPages.delete(1);
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('cell', { name: '파이프라인 11' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(paged.counts[1]).toBe(before + 1);
  });

  it('「다시 시도」 재요청 중에도 오류 행이 남고 버튼이 잠기며, 또 실패해도 유지되고 요청이 겹치지 않는다', async () => {
    const paged = pagedList({ failPages: new Set([1]) });
    const { user } = renderList([paged.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('alert');
    expect(paged.counts[1]).toBe(1);

    const gate = createGate();
    paged.gates[1] = gate.promise;
    const retry = screen.getByRole('button', { name: '다시 시도' });
    await user.click(retry);

    // 재요청 중 스켈레톤이 오류 행을 대신하지 않고 버튼은 잠긴다
    await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'));
    expect(within(screen.getByRole('table', { name: '파이프라인 목록' })).getByRole('alert')).toHaveTextContent(PAGE_FAIL_MESSAGE);
    // 잠긴 버튼을 다시 눌러도 요청은 늘지 않는다
    await user.click(retry);
    gate.release();
    // 또 실패해도 오류 행이 그대로고 잠금이 풀린다 — 요청 수 2 = 첫 요청 + 다시 시도 1회
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.getByRole('button', { name: '다시 시도' })).toBe(retry);
    expect(within(screen.getByRole('table', { name: '파이프라인 목록' })).getByRole('alert')).toHaveTextContent(PAGE_FAIL_MESSAGE);
    // 늦게 나가는 요청까지 본다 — 요청 수는 2 에서 늘지 않는다(쪽별 요청 수를 길이로 읽는다)
    await expectNoNewRequests(() => paged.counts[1], 2);
  });

  it('「다시 시도」 재요청이 지연된 뒤 성공하면 행이 보인다', async () => {
    const paged = pagedList({ failPages: new Set([1]) });
    const { user } = renderList([paged.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('alert');

    const gate = createGate();
    paged.gates[1] = gate.promise;
    paged.failPages.delete(1);
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true'));
    gate.release();
    expect(await screen.findByRole('cell', { name: '파이프라인 11' })).toBeVisible();
    expect(paged.counts[1]).toBe(2);
  });

  it('「다시 시도」 중 캐시에 없는 다른 쪽으로 옮기면 그 쪽에 오류 안내·잠긴 버튼이 번지지 않는다', async () => {
    const retryGate = createGate();
    const page3Gate = createGate();
    const paged = pagedList({ failPages: new Set([1]), gates: { 2: page3Gate.promise } });
    const { user } = renderList([paged.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('alert');

    paged.gates[1] = retryGate.promise;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true'));
    // 재시도 응답이 오기 전에 3쪽으로 이동한다
    const pager = screen.getByRole('navigation', { name: '페이지네이션' });
    await user.click(within(pager).getByRole('button', { name: '3 페이지' }));
    // 이동했는지(현재 쪽 표시) 확인한 뒤 본다 — 이동이 안 됐으면 이 시험이 아무것도 보지 못한다
    expect(within(pager).getByRole('button', { name: '3 페이지' })).toHaveAttribute('aria-current', 'page');
    await waitFor(() => expect(paged.counts[2]).toBe(1));
    // 3쪽은 아직 로딩 중 — 오류 안내와 잠긴 「다시 시도」가 없어야 한다(응답이 오면 상태가 풀려 잘못을 가린다).
    // 요청이 더 나가지 않는 것을 기다린 뒤 본다
    await expectNoNewRequests(() => paged.counts[2], 1);
    expect(within(screen.getByRole('table', { name: '파이프라인 목록' })).queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    retryGate.release();
    page3Gate.release();
  });

  it('쪽 이동이 없으면 다른 쪽으로 이동하라는 안내를 하지 않는다', async () => {
    const paged = pagedList({ failPages: new Set([0]) });
    renderList([paged.handler]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(FIRST_FAIL_MESSAGE);
    expect(alert).not.toHaveTextContent('다른 쪽');
  });

  it('첫 쪽 실패 응답에 서버 사유(message)가 있으면 그 사유를 보인다 (WD-990)', async () => {
    renderList([http.get(API + '/pipelines', () => HttpResponse.json({ message: '서버 점검 중입니다' }, { status: 500 }))]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('서버 점검 중입니다');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  it('첫 쪽부터 실패하면 다시 시도만 보이고 쪽 이동은 없다', async () => {
    const paged = pagedList({ failPages: new Set([0]) });
    renderList([paged.handler]);
    expect(await screen.findByRole('alert')).toHaveTextContent(FIRST_FAIL_MESSAGE);
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '다음 페이지' })).toBeNull();
  });
});

describe('파이프라인 목록 — 행 클릭 판정 (pipeline-list-row-click.spec, WD-1290)', () => {
  let openSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
  });
  afterEach(() => {
    openSpy.mockRestore();
  });

  /** 첫 행의 생성일 칸(행 안에서 링크·버튼이 아닌 곳) */
  async function firstRowDateCell() {
    await screen.findByRole('cell', { name: '파이프라인 1' });
    const row = screen.getAllByRole('row')[1];
    return Array.from(row.querySelectorAll('td.tabular-nums')).at(-1) as HTMLElement;
  }

  it('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다', async () => {
    const view = renderList([listOf(createPipelines(3))]);
    await view.user.click(await firstRowDateCell());
    expect(view.location()).toBe('/pipelines/1');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('Ctrl 클릭은 window.open 으로 새 탭에서 상세를 열고 지금 탭은 목록에 남는다', async () => {
    const view = renderList([listOf(createPipelines(3))]);
    const cell = await firstRowDateCell();
    await view.user.keyboard('{Control>}');
    await view.user.click(cell);
    await view.user.keyboard('{/Control}');
    expect(openSpy.mock.calls).toEqual([['/pipelines/1', '_blank', 'noopener']]);
    expect(view.location()).toBe(LIST);
  });

  it('가운데 클릭은 window.open 으로 새 탭에서 상세를 열고 지금 탭은 목록에 남는다', async () => {
    const view = renderList([listOf(createPipelines(3))]);
    const cell = await firstRowDateCell();
    middleClick(cell);
    expect(openSpy.mock.calls).toEqual([['/pipelines/1', '_blank', 'noopener']]);
    expect(view.location()).toBe(LIST);
  });

  it('Shift 클릭은 이동도 새 탭도 없다', async () => {
    const view = renderList([listOf(createPipelines(3))]);
    const cell = await firstRowDateCell();
    await view.user.keyboard('{Shift>}');
    await view.user.click(cell);
    await view.user.keyboard('{/Shift}');
    expect(openSpy).not.toHaveBeenCalled();
    expect(view.location()).toBe(LIST);
  });

  it('이름 링크 가운데 클릭은 window.open 을 부르지 않는다', async () => {
    const view = renderList([listOf(createPipelines(3))]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    const link = within(screen.getAllByRole('row')[1]).getAllByRole('link')[0];
    middleClick(link);
    expect(openSpy).not.toHaveBeenCalled();
    expect(view.location()).toBe(LIST);
  });
});

describe('파이프라인 목록 — 정렬 (pipeline-list-sortable.spec, #165·#359)', () => {
  const unsorted = [
    createPipeline({ id: 1, name: '다 파이프라인' }),
    createPipeline({ id: 2, name: '가 파이프라인' }),
    createPipeline({ id: 3, name: '나 파이프라인' }),
  ];

  it('이름 헤더를 누르면 오름차순→내림차순→해제로 돌고 범위 안내가 따라 켜지고 꺼진다', async () => {
    const { user } = renderList([listOf(unsorted)]);
    await screen.findByRole('cell', { name: '다 파이프라인' });
    // 정렬 미적용 상태: 범위 안내가 보이지 않는다
    expect(screen.queryByText('현재 페이지 내 정렬이 적용됩니다.', { exact: false })).toBeNull();
    expect(rowNames()).toEqual(['다 파이프라인', '가 파이프라인', '나 파이프라인']);

    const header = screen.getByRole('columnheader', { name: /이름/ });
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(rowNames()).toEqual(['가 파이프라인', '나 파이프라인', '다 파이프라인']);
    expect(screen.getByText(/현재 페이지 내 정렬이 적용됩니다/)).toBeVisible();

    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(rowNames()).toEqual(['다 파이프라인', '나 파이프라인', '가 파이프라인']);

    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'none');
    expect(rowNames()).toEqual(['다 파이프라인', '가 파이프라인', '나 파이프라인']);
    expect(screen.queryByText(/현재 페이지 내 정렬이 적용됩니다/)).toBeNull();
  });

  it('스텝 수 헤더는 숫자로 정렬한다', async () => {
    const { user } = renderList([
      listOf([
        createPipeline({ id: 1, name: 'A', stepCount: 10 }),
        createPipeline({ id: 2, name: 'B', stepCount: 2 }),
      ]),
    ]);
    await screen.findByRole('cell', { name: 'A' });
    await user.click(within(screen.getByRole('columnheader', { name: /스텝 수/ })).getByRole('button'));
    // 글자 정렬이었다면 '10' < '2' 로 A 가 앞이다 — 숫자 정렬이면 B(2) 가 앞
    expect(rowNames()).toEqual(['B', 'A']);
  });
});

/** 사이드바(링크)에서 이름이 정확히 맞는 메뉴 링크들 */
const sidebarLinks = (name: string) => screen.queryAllByRole('link', { name });

const LOAD = { timeout: 20_000 };

describe('파이프라인 메뉴·목록 권한 — pipeline:read (pipeline-menu-permission.spec, WD-1307)', () => {
  const FORBIDDEN_MESSAGE = '이 화면을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

  it('pipeline:read 가 없으면 파이프라인 메뉴가 없고 /pipelines 는 권한 안내만 보인다', async () => {
    // 목록 API 가 불리는지 잡는다 — 가드가 진입부터 막으면 한 번도 불리지 않아야 한다
    const list = captureRequests('get', '/pipelines', () => HttpResponse.json({ message: 'forbidden' }, { status: 403 }));
    const { queryClient, location } = renderPage(LIST, { permissions: ['apiconnection:read'], handlers: [list.handler] });

    expect(await screen.findByTestId('screen-forbidden', {}, LOAD)).toHaveTextContent(FORBIDDEN_MESSAGE);
    await screen.findByRole('link', { name: 'API 연결' });
    await expectQueriesSettled(queryClient);
    expect(location()).toBe(LIST);
    expect(sidebarLinks('파이프라인')).toHaveLength(0);
    expect(screen.queryByRole('heading', { level: 1, name: '파이프라인 관리' })).toBeNull();
    await expectNoRequest(list.calls);
  });

  it('권한이 하나도 없으면 자동화 그룹이 보이지 않는다', async () => {
    const { queryClient } = renderPage('/', { permissions: [] });
    await screen.findByRole('navigation', {}, LOAD);
    await expectQueriesSettled(queryClient);
    expect(within(screen.getByRole('navigation')).queryByText('자동화')).toBeNull();
  });

  it('pipeline:read 가 있으면 메뉴가 보이고 목록이 열린다', async () => {
    const { user } = renderPage('/', { permissions: ['pipeline:read'], handlers: [listOf(createPipelines(3)), deleteImpactHandler()] });
    await user.click(await screen.findByRole('link', { name: '파이프라인' }, LOAD));
    expect(await screen.findByRole('heading', { name: '파이프라인 관리' })).toBeVisible();
    expect(await screen.findByRole('cell', { name: createPipelines(3)[0].name })).toBeVisible();
  });

  it('ADMIN 은 권한 코드 없이도 메뉴와 목록이 보인다', async () => {
    const admin = createAdminUserDetail();
    const { user } = renderPage('/', {
      user: admin,
      roles: admin.roles,
      permissions: [],
      handlers: [listOf(createPipelines(3)), deleteImpactHandler()],
    });
    await user.click(await screen.findByRole('link', { name: '파이프라인' }, LOAD));
    expect(await screen.findByRole('heading', { name: '파이프라인 관리' })).toBeVisible();
    expect(await screen.findByRole('cell', { name: createPipelines(3)[0].name })).toBeVisible();
  });
});

describe('파이프라인 목록·생성 경로 — 권한별 추가·삭제 노출 (pipeline-detail-permissions.spec, WD-219)', () => {
  const READ_ONLY = ['pipeline:read', 'trigger:read', 'dataset:read'];

  /** 목록을 열고 행 값이 그려지고 조회가 끝날 때까지 기다린다 — 부재 단언 전 준비 절차 */
  async function openList(permissions: string[]) {
    const view = renderList([listOf(createPipelines(3)), deleteImpactHandler()], { permissions });
    expect(await screen.findByRole('cell', { name: '파이프라인 1' })).toBeVisible();
    await expectQueriesSettled(view.queryClient);
    return view;
  }

  it('조회 전용이면 「파이프라인 추가」와 행 삭제 버튼이 없고 목록은 보인다', async () => {
    await openList(READ_ONLY);

    expect(screen.queryByRole('link', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryAllByRole('button', { name: / 삭제$/ })).toHaveLength(0);
    expect(screen.getByRole('cell', { name: '파이프라인 3' })).toBeVisible();
  });

  it('pipeline:write·pipeline:delete 가 있으면 같은 준비 후 「파이프라인 추가」와 행마다 삭제가 보인다(대조군)', async () => {
    await openList([...READ_ONLY, 'pipeline:write', 'pipeline:delete']);

    expect(await screen.findByRole('link', { name: '새 파이프라인' })).toBeVisible();
    expect(await screen.findAllByRole('button', { name: / 삭제$/ })).toHaveLength(3);
  });

  it('pipeline:write 만 있으면 추가만, pipeline:delete 만 있으면 삭제만 보인다', async () => {
    const first = await openList([...READ_ONLY, 'pipeline:write']);
    expect(await screen.findByRole('link', { name: '새 파이프라인' })).toBeVisible();
    expect(screen.queryAllByRole('button', { name: / 삭제$/ })).toHaveLength(0);
    first.unmount();

    await openList([...READ_ONLY, 'pipeline:delete']);
    expect(await screen.findAllByRole('button', { name: / 삭제$/ })).toHaveLength(3);
    expect(screen.queryByRole('link', { name: '새 파이프라인' })).toBeNull();
  });

  it('pipeline:write 없이 /pipelines/new 로 직접 들어오면 편집기 대신 레이아웃 안 권한 안내가 보인다', async () => {
    const { queryClient, location } = renderPage('/pipelines/new', {
      permissions: [...READ_ONLY, 'pipeline:delete', 'pipeline:execute'],
      handlers: [listOf(createPipelines(3)), deleteImpactHandler()],
    });

    const forbidden = await screen.findByTestId('screen-forbidden', {}, LOAD);
    expect(forbidden).toHaveTextContent('이 화면을 볼 권한이 없습니다');
    await expectQueriesSettled(queryClient);
    // 레이아웃(사이드바) 안에 머문다 — 홈으로 튕기지 않는다
    expect(location()).toBe('/pipelines/new');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 권한 안내(screen-forbidden, 위에서 기다림)가 새 화면이므로 편집기 부재는 동기로 본다.
    // 사이드바 「파이프라인」 링크는 이동 전부터 있어 새 화면의 증거가 아니다 (WD-1663)
    expect(screen.getAllByRole('link', { name: '파이프라인' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
  });

  it('pipeline:write 가 있으면 같은 준비 후 /pipelines/new 에서 새 파이프라인 편집기가 열린다(대조군)', async () => {
    renderPage('/pipelines/new', {
      permissions: [...READ_ONLY, 'pipeline:write'],
      handlers: [listOf(createPipelines(3)), deleteImpactHandler(), http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 1000 })))],
    });

    expect(await screen.findByRole('heading', { name: '새 파이프라인' }, LOAD)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '저장' })).toBeVisible();
    expect(screen.queryByTestId('screen-forbidden')).toBeNull();
  });
});

describe('파이프라인 목록 — 다른 세션 변경 반영 (WD-1606)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 시험이 응답을 바꿀 수 있는 목록 핸들러 — 요청한 page 와 GET 횟수를 기록한다 */
  function liveList(initial: Record<number, { items: ReturnType<typeof createPipelines>; totalPages: number }>) {
    const state = { pages: initial, requested: [] as number[] };
    const handler = http.get(API + '/pipelines', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 0);
      state.requested.push(page);
      const entry = state.pages[page] ?? { items: [], totalPages: 1 };
      return HttpResponse.json(createPageResponse(entry.items, { page, totalPages: entry.totalPages }));
    });
    return { state, handler };
  }

  it('다른 세션이 지운 파이프라인 행이 60초 뒤 사라진다', async () => {
    fakeIntervals();
    const live = liveList({ 0: { items: createPipelines(2), totalPages: 1 } });
    renderList([live.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    expect(rowNames()).toEqual(['파이프라인 1', '파이프라인 2']);

    live.state.pages = { 0: { items: createPipelines(2).slice(1), totalPages: 1 } };
    await advance(60_000);
    await vi.waitFor(() => expect(rowNames()).toEqual(['파이프라인 2']), { timeout: 5000 });
  });

  it('다른 세션이 만든 파이프라인 행이 60초 뒤 보인다', async () => {
    fakeIntervals();
    const live = liveList({ 0: { items: createPipelines(2), totalPages: 1 } });
    renderList([live.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });

    live.state.pages = { 0: { items: createPipelines(3), totalPages: 1 } };
    await advance(60_000);
    await vi.waitFor(() => expect(rowNames()).toContain('파이프라인 3'), { timeout: 5000 });
  });

  it('2쪽을 보는 중 폴링 응답이 1쪽뿐이 되면 1쪽으로 옮겨 행을 보인다', async () => {
    fakeIntervals();
    const live = liveList({
      0: { items: createPipelines(10), totalPages: 2 },
      1: { items: createPipelines(11).slice(10), totalPages: 2 },
    });
    const { user } = renderList([live.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('cell', { name: '파이프라인 11' });

    // 2쪽의 마지막 행이 다른 세션에서 지워져 전체가 1쪽뿐이 된다
    live.state.pages = { 0: { items: createPipelines(10), totalPages: 1 }, 1: { items: [], totalPages: 1 } };
    live.state.requested.length = 0;
    await advance(60_000);
    // 1쪽은 앞서 받아 둔 캐시가 아직 신선해(가짜 시계는 setInterval 만) 다시 요청하지 않을 수 있다 — 화면 결과로 본다.
    await vi.waitFor(() => expect(screen.getByRole('cell', { name: '파이프라인 1' })).toBeVisible(), { timeout: 5000 });
    expect(screen.queryByText('파이프라인이 없습니다.')).toBeNull();
  });

  it('쪽 이동 때 옛 캐시의 작은 totalPages 가 있어도 새 응답이 그 쪽을 주면 그 쪽에 머문다', async () => {
    fakeIntervals();
    const full = (last: number) => ({
      0: { items: createPipelines(10), totalPages: last },
      1: { items: createPipelines(20).slice(10), totalPages: last },
    });
    const live = liveList({ ...full(3), 2: { items: createPipelines(21).slice(20), totalPages: 3 } });
    const view = renderList([live.handler]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await view.user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('cell', { name: '파이프라인 11' });
    await view.user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('cell', { name: '파이프라인 21' });

    // 3쪽의 마지막 행이 지워져 폴링이 2쪽으로 보정한다 — 3쪽 쿼리는 {content:[], totalPages:2} 로 캐시에 남는다
    live.state.pages = { ...full(2), 2: { items: [], totalPages: 2 } };
    await advance(60_000);
    await vi.waitFor(() => expect(screen.getByRole('cell', { name: '파이프라인 11' })).toBeVisible(), { timeout: 5000 });

    // 다른 세션이 다시 채워 3쪽이 생겼다 — 무효화로 3쪽 캐시를 낡게 하고 「다음」으로 간다
    live.state.pages = { ...full(3), 2: { items: createPipelines(21).slice(20), totalPages: 3 } };
    await view.queryClient.invalidateQueries({ queryKey: ['pipelines', 'list'] });
    await vi.waitFor(() => expect(screen.getByRole('button', { name: '다음 페이지' })).toBeEnabled(), { timeout: 5000 });
    await view.user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await vi.waitFor(() => expect(screen.getByRole('cell', { name: '파이프라인 21' })).toBeVisible(), { timeout: 5000 });
  });

  it('확인 창이 열린 채 그 행이 사라져 창이 언마운트돼도 폴링이 다시 돈다', async () => {
    fakeIntervals();
    const live = liveList({ 0: { items: createPipelines(2), totalPages: 1 } });
    const view = renderList([live.handler, deleteImpactHandler()]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await view.user.click(screen.getByRole('button', { name: '파이프라인 1 삭제' }));
    await screen.findByRole('alertdialog');

    // 창이 열린 채 다른 경로의 목록 무효화로 1번 행이 사라진다 — 닫힘 통지 없이 창이 언마운트된다
    live.state.pages = { 0: { items: createPipelines(2).slice(1), totalPages: 1 } };
    await view.queryClient.invalidateQueries({ queryKey: ['pipelines', 'list'] });
    await vi.waitFor(() => expect(rowNames()).toEqual(['파이프라인 2']), { timeout: 5000 });
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 5000 });

    const before = live.state.requested.length;
    await advance(60_000);
    await vi.waitFor(() => expect(live.state.requested.length).toBeGreaterThan(before), { timeout: 5000 });
  });

  it('삭제 확인 창이 열린 동안에는 목록을 다시 조회하지 않고, 닫으면 다시 돈다', async () => {
    fakeIntervals();
    const live = liveList({ 0: { items: createPipelines(2), totalPages: 1 } });
    const { user } = renderList([live.handler, deleteImpactHandler()]);
    await screen.findByRole('cell', { name: '파이프라인 1' });
    await user.click(screen.getByRole('button', { name: '파이프라인 1 삭제' }));
    const dialog = await screen.findByRole('alertdialog');

    const before = live.state.requested.length;
    await advance(60_000);
    await advance(60_000);
    expect(live.state.requested.length).toBe(before);

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 5000 });
    await advance(60_000);
    await vi.waitFor(() => expect(live.state.requested.length).toBeGreaterThan(before), { timeout: 5000 });
  });
});
