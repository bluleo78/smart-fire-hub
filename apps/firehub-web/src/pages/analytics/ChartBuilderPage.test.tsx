/**
 * 차트 빌더 화면 vitest (WD-1437) — E2E chart-save-name-hint.spec.ts(WD-1213)를 happy-dom + MSW 로 옮긴 것.
 * 저장 대화상자·「대시보드에 추가」(대시보드 0건) 의 이름 안내: 이름이 비면 버튼이 꺼지는 이유를 이름 칸 아래에 보이고 aria-describedby 로 칸에 잇는다.
 * 중복 이름 409(WD-824)가 있으면 안내 대신 오류만 보인다.
 * 옮기지 않은 것(E2E 에 @input 으로 남음): chart-save-dialog-focus.spec.ts — 저장 창을 닫은 뒤 초점이 「저장」 버튼으로 돌아오는지(happy-dom 은 초점 이탈을 재현하지 못해 거짓 통과한다).
 * 이 파일은 차트 빌더 화면 시험을 모으는 자리다 — 다른 묶음의 시험도 이어서 더한다.
 * 아래 「흐름·상태」 묶음(WD-1437, E2E chart-builder·chart-builder-interactive·-edit-conflict·-config-withheld·-unsaved-dirty·-many-items·-empty-y·-export 를 옮김)은
 * 화면 기본·저장 payload·쿼리 필수 안내·타입 유지·화면 전환·이탈 가드·충돌·설정 잠금·빈 Y축·항목 100개 초과·내보내기 비활성을 지킨다.
 * 실행 상태·늦은 응답·미리보기 유지는 ChartBuilderPage.run.test.tsx 가 맡는다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 쿼리 실행 비활성 툴팁의 위치(@input·@layout)·저장 오류 줄의 위치·초점·390px(@layout)·
 * 다운로드 파일(@platform)·모바일 머리글(@layout).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdNextGet, releaseHeldReload, reloadThenDismiss, reloadWithNewerFetch } from '@/test/heldReload';
import { server as mswServer } from '@/test/msw/server';
import { renderScreen } from '@/test/renderScreen';
import { expectCappedAt } from '@/test/screenAssertions';

import {
  createChart,
  createDashboard,
  createDashboardListItem,
  createQueryResult,
  createSavedQueryList,
  createSavedQueryListItem,
} from '../../../e2e/factories/analytics.factory';
import { errorResponse } from '../commonTest.test-helpers';
import {
  analyticsBaseHandlers,
  API,
  captureRequests,
  chartBuilderHandlers,
  chartDetail,
  chooseOption,
  createGate,
  expectNoRequest,
  expectNoToast,
  expectQueriesSettled,
  fill,
  findToast,
  mockElementSize,
  mockOffsetSize,
  navigateInApp,
  pickAndRun,
  pickQuery,
  queryCombobox,
  renderAnalytics,
  renderChartBuilder,
  runButton,
  sleep,
  toolbarSave,
  typeButton,
  typeGroup,
  type UserEvent,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';

/** 새 차트 화면에서 쿼리를 실행해 「저장」 대화상자를 연다 */
async function openNewSaveDialog() {
  const view = renderAnalytics(<ChartBuilderPage />, {
    path: '/analytics/charts/new',
    route: '/analytics/charts/new',
    handlers: chartBuilderHandlers(),
  });
  await view.user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
  await view.user.click(await screen.findByRole('option', { name: '저장 쿼리 1' }));
  await view.user.click(screen.getByRole('button', { name: '쿼리 실행' }));
  await screen.findByText('3개 컬럼, 2개 행 로드됨');
  await view.user.click(screen.getByRole('button', { name: '저장' }));
  const dialog = await screen.findByRole('dialog', { name: '새 차트' });
  return { ...view, dialog };
}

/** 저장된 차트(id 1) 화면을 그린다 */
function renderExisting(extra: Parameters<typeof renderAnalytics>[1]['handlers'] = []) {
  return renderAnalytics(<ChartBuilderPage />, {
    path: '/analytics/charts/1',
    route: '/analytics/charts/:id',
    handlers: [...extra, ...chartBuilderHandlers({ chart: createChart({ id: 1, chartType: 'BAR' }) })],
  });
}

describe('차트 저장·대시보드에 추가 — 이름 안내 (WD-1213)', () => {
  it('새 차트 저장 — 이름을 비우면 안내가 보이고 칸에 이어진다', async () => {
    const { user, dialog } = await openNewSaveDialog();
    const input = dialog.querySelector<HTMLInputElement>('#chart-name')!;
    const createBtn = within(dialog).getByRole('button', { name: '만들기' });
    const hint = () => dialog.querySelector('#chart-name-hint');

    await fill(user, input, '');
    expect(hint()?.textContent).toBe('이름을 입력하면 만들 수 있습니다.');
    expect(input.getAttribute('aria-describedby')).toMatch(/chart-name-hint/);
    expect(createBtn).toBeDisabled();

    await fill(user, input, '   ');
    expect(hint()?.textContent).toBe('이름을 입력하면 만들 수 있습니다.');
    expect(createBtn).toBeDisabled();

    // 보이지 않는 글자(zero-width space)만 있어도 이름이 없는 것으로 본다
    fireEvent.change(input, { target: { value: '\u200B' } });
    expect(hint()?.textContent).toBe('이름을 입력하면 만들 수 있습니다.');
    expect(createBtn).toBeDisabled();

    await fill(user, input, '새 이름');
    expect(hint()).toBeNull();
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(createBtn).toBeEnabled();
  });

  it('기존 차트 수정 — 이름을 비우면 저장 안내', async () => {
    const { user } = renderExisting();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    const input = dialog.querySelector<HTMLInputElement>('#chart-name')!;
    await fill(user, input, '');

    expect(dialog.querySelector('#chart-name-hint')?.textContent).toBe('이름을 입력하면 저장할 수 있습니다.');
    expect(input.getAttribute('aria-describedby')).toMatch(/chart-name-hint/);
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('중복 이름 409 — 안내 대신 오류만', async () => {
    const { user } = renderExisting([
      http.put(`${API}/analytics/charts/1`, () =>
        HttpResponse.json(
          { status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 차트 이름입니다. 다른 이름을 입력하세요.' },
          { status: 409 },
        ),
      ),
    ]);
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByText('이미 있는 차트 이름입니다. 다른 이름을 입력하세요.')).toBeInTheDocument();
    expect(dialog.querySelector('#chart-name-error')).not.toBeNull();
    expect(dialog.querySelector('#chart-name-hint')).toBeNull();
    expect(dialog.querySelector('#chart-name')).toHaveAttribute('aria-describedby', 'chart-name-error');
  });

  it('대시보드에 추가(대시보드 0건) — 새 이름을 비우면 안내', async () => {
    const { user } = renderExisting();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(screen.getByRole('button', { name: '대시보드에 추가' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('아직 대시보드가 없습니다.')).toBeInTheDocument();

    const input = dialog.querySelector<HTMLInputElement>('#add-dash-new-name')!;
    const btn = within(dialog).getByRole('button', { name: '만들고 추가' });
    await fill(user, input, '');
    expect(dialog.querySelector('#add-dash-new-name-hint')?.textContent).toBe('이름을 입력하면 만들고 추가할 수 있습니다.');
    expect(input.getAttribute('aria-describedby')).toMatch(/add-dash-new-name-hint/);
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(btn).toBeDisabled();

    // 공백만 넣어도 이름이 없는 것으로 보고 안내가 남는다
    await fill(user, input, '   ');
    expect(dialog.querySelector('#add-dash-new-name-hint')?.textContent).toBe('이름을 입력하면 만들고 추가할 수 있습니다.');
    expect(btn).toBeDisabled();

    await fill(user, input, '첫 대시보드');
    expect(dialog.querySelector('#add-dash-new-name-hint')).toBeNull();
    expect(btn).toBeEnabled();
  });
});


// ───────────────────────── 흐름·상태 묶음 (WD-1437) ─────────────────────────

/** 차트 빌더를 앱 라우트 모양으로 그린다 — 공용 renderChartBuilder 에 이 화면을 끼운 것 */
function renderBuilder(path: string, handlers: RequestHandler[] = [], base: Parameters<typeof chartBuilderHandlers>[0] = {}) {
  return renderChartBuilder(ChartBuilderPage, path, handlers, base);
}

/** 눌린 차트 타입 버튼의 이름 */
function pressedTypeName(): string {
  const pressed = within(typeGroup()).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true');
  expect(pressed).toHaveLength(1);
  return pressed[0].getAttribute('aria-label') ?? '';
}

const NOT_FOUND_BODY = { message: 'Not found' };

describe('차트 빌더 — 화면 기본', () => {
  it('새 차트: h1 한 개·패널·초기 안내·타입 묶음(17개, 막대만 눌림)·쿼리 목록', async () => {
    const { user } = renderBuilder('/analytics/charts/new');
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(h1).toHaveTextContent('새 차트');
    expect(toolbarSave()).toBeInTheDocument();
    expect(screen.getByText('데이터 소스')).toBeInTheDocument();
    expect(screen.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeInTheDocument();
    expect(runButton()).toBeInTheDocument();

    expect(within(typeGroup()).getAllByRole('button')).toHaveLength(17);
    expect(typeButton('막대 차트')).toHaveAttribute('aria-pressed', 'true');
    expect(typeGroup().querySelectorAll('button[aria-pressed="true"]')).toHaveLength(1);
    await user.click(typeButton('선 차트'));
    expect(typeButton('선 차트')).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton('막대 차트')).toHaveAttribute('aria-pressed', 'false');
    expect(typeGroup().querySelectorAll('button[aria-pressed="true"]')).toHaveLength(1);

    await user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
    expect(await screen.findByRole('option', { name: '저장 쿼리 1' })).toBeInTheDocument();
  });

  it('기존 차트: 이름이 h1 이고 쿼리 칸에 연결된 쿼리 이름이 보인다', async () => {
    renderBuilder('/analytics/charts/1', [], { chart: createChart({ id: 1 }) });
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(h1).toHaveTextContent('테스트 차트');
    expect(typeButton('막대 차트')).toBeInTheDocument();
    expect(queryCombobox()).toHaveTextContent('저장 쿼리 1');
  });

  it('쿼리 실행 후 요약·「N행 기준」이 보이고 안내가 사라지며 타입 버튼의 data-variant 가 바뀐다', async () => {
    const result = createQueryResult({
      columns: ['category', 'amount'],
      rows: ['A', 'B', 'C', 'D', 'E', 'F'].map((category, i) => ({ category, amount: (i + 1) * 10 })),
      totalRows: 6,
    });
    const { user } = renderBuilder('/analytics/charts/new', [], { result });
    await pickAndRun(user, '2개 컬럼, 6개 행 로드됨');
    expect(screen.queryByText('쿼리를 실행하면 차트가 표시됩니다.')).not.toBeInTheDocument();
    expect(screen.getByText('6행 기준')).toBeInTheDocument();

    await user.click(typeButton('선 차트'));
    expect(typeButton('선 차트')).toHaveAttribute('data-variant', 'default');
    expect(typeButton('막대 차트')).toHaveAttribute('data-variant', 'outline');
    await user.click(typeButton('파이 차트'));
    expect(typeButton('파이 차트')).toHaveAttribute('data-variant', 'default');
  });
});

describe('차트 빌더 — 저장된 쿼리 검색 (WD-1968)', () => {
  const queries = [
    createSavedQueryListItem({ id: 1, name: '월별 화재 건수' }),
    createSavedQueryListItem({ id: 2, name: '지역별 출동 시간' }),
    createSavedQueryListItem({ id: 3, name: '지역별 출동 시간' }),
  ];

  it('이름으로 거르고, 일치가 없으면 안내한다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { queries });
    await screen.findByRole('combobox', { name: '저장된 쿼리' });
    await waitFor(() => expect(queryCombobox()).toBeEnabled());
    await user.click(queryCombobox());
    const search = screen.getByPlaceholderText('쿼리 이름 검색...');

    // 같은 이름의 쿼리 둘은 각각 남는다
    await user.type(search, '출동');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['지역별 출동 시간', '지역별 출동 시간']);

    // 해제 항목 라벨(「쿼리 선택」)에 걸리는 검색어도 일치 없음이다
    await user.clear(search);
    await user.type(search, '선택');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByText('일치하는 쿼리가 없습니다.')).toBeInTheDocument();
  });
});

describe('차트 빌더 — 쿼리 실행 비활성 사유 툴팁 (WD-1536)', () => {
  it('새 차트: 쿼리를 고르지 않으면 실행이 꺼지고 트리거 접근 이름·툴팁에 사유가 든다', async () => {
    const { user } = renderBuilder('/analytics/charts/new');
    await screen.findByRole('combobox', { name: '저장된 쿼리' });
    expect(runButton()).toBeDisabled();
    const REASON = '쿼리를 선택하면 실행할 수 있습니다.';
    await user.hover(screen.getByRole('group', { name: '쿼리 실행 — ' + REASON }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(REASON);
  });

  it('새 차트: 실행 중에는 「실행하는 중」 사유가 툴팁에 뜬다', async () => {
    const gate = createGate();
    const run = captureRequests('POST', '/analytics/queries/1/execute', async () => {
      await gate.promise;
      return createQueryResult();
    });
    const { user } = renderBuilder('/analytics/charts/new', [run.handler]);
    await pickQuery(user);
    await user.click(runButton());
    await waitFor(() => expect(runButton()).toHaveAttribute('aria-disabled', 'true'));
    // 클릭으로 닫힌 툴팁은 포인터가 새로 들어와야 다시 열린다
    await user.unhover(runButton());
    await user.hover(runButton());
    expect((await screen.findByRole('tooltip')).textContent).toBe('쿼리를 실행하는 중입니다.');
    gate.release();
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
  });
});

describe('차트 빌더 — 실행 버튼 초점 유지 (WD-1977)', () => {
  const responses: [string, () => Response][] = [
    ['성공', () => HttpResponse.json(createQueryResult())],
    ['500 실패', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })],
    ['쿼리 오류(200 error)', () => HttpResponse.json(createQueryResult({ error: '문법 오류', columns: [], rows: [] }))],
  ];

  it.each(responses)('키보드로 실행하면 실행 중·%s 뒤에도 같은 버튼 노드에 초점이 남는다', async (_name, response) => {
    const gate = createGate();
    const run = captureRequests('POST', '/analytics/queries/1/execute', async () => {
      await gate.promise;
      return response();
    });
    const { user } = renderBuilder('/analytics/charts/new', [run.handler]);
    await pickQuery(user);
    const button = runButton();
    button.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(run.calls).toHaveLength(1));

    expect(button).toHaveFocus();
    expect(runButton()).toBe(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    await user.keyboard('{Enter}');
    expect(run.calls).toHaveLength(1);

    gate.release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(runButton()).toBe(button);
    expect(button).toHaveFocus();
    expect(run.calls).toHaveLength(1);
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
  });
});

describe('차트 빌더 — 저장 payload', () => {
  it('새 차트 저장: 고른 쿼리·타입·설정·이름이 POST 본문에 실린다', async () => {
    const result = createQueryResult({
      columns: ['category', 'amount'],
      rows: ['A', 'B', 'C', 'D', 'E', 'F'].map((category, i) => ({ category, amount: (i + 1) * 10 })),
      totalRows: 6,
    });
    const created = createChart({ id: 42, name: '저장된 새 차트', savedQueryId: 1 });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = renderBuilder('/analytics/charts/new', [create.handler, chartDetail(created)], { result });
    await pickAndRun(user, '2개 컬럼, 6개 행 로드됨');

    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '저장된 새 차트');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '저장된 새 차트',
      savedQueryId: 1,
      chartType: 'BAR',
      isShared: false,
      config: { xAxis: 'category', yAxis: ['amount'] },
    });
  });

  it('기존 차트 수정: 이름을 바꾸면 PUT 본문에 새 이름이 실린다', async () => {
    const update = captureRequests('PUT', '/analytics/charts/1', () => createChart({ id: 1, name: '수정된 차트' }));
    const { user } = renderBuilder('/analytics/charts/1', [update.handler], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '수정된 차트');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ name: '수정된 차트' });
  });

  it('기존 차트 설명을 지우고 저장하면 빈 문자열로 전송된다 (WD-197)', async () => {
    const update = captureRequests('PUT', '/analytics/charts/1', () => createChart({ id: 1 }));
    const { user } = renderBuilder('/analytics/charts/1', [update.handler], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    const desc = within(dialog).getByLabelText('설명');
    expect(desc).toHaveValue('테스트용 막대 차트');
    await fill(user, desc, '');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ description: '' });
  });

  it('저장 창 제목·설명·제출 문구: 새 차트는 「만들기」, 기존 차트는 「저장」 (WD-1357)', async () => {
    const first = renderBuilder('/analytics/charts/new');
    await pickQuery(first.user);
    await first.user.click(toolbarSave());
    const created = await screen.findByRole('dialog', { name: '새 차트' });
    expect(within(created).getByText('차트 이름과 설정을 입력하여 만듭니다.')).toBeInTheDocument();
    expect(within(created).getByRole('button', { name: '만들기' })).toBeInTheDocument();
    first.unmount();

    const second = renderBuilder('/analytics/charts/1', [], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await second.user.click(toolbarSave());
    const edit = await screen.findByRole('dialog', { name: '차트 수정' });
    expect(within(edit).getByText('차트 설정을 수정하여 저장합니다.')).toBeInTheDocument();
    expect(within(edit).getByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('이름이 폭 없는 문자(U+200B)뿐이면 만들기가 막히고 POST 가 가지 않는다, 보이는 글자가 섞이면 저장된다 (WD-1114)', async () => {
    const create = captureRequests('POST', '/analytics/charts', () => createChart({ id: 99, name: '​차트' }));
    const { user } = renderBuilder('/analytics/charts/new', [create.handler, chartDetail(createChart({ id: 99 }))]);
    await pickAndRun(user);
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    const nameInput = within(dialog).getByPlaceholderText('차트 이름을 입력하세요');
    const submit = within(dialog).getByRole('button', { name: '만들기' });

    fireEvent.change(nameInput, { target: { value: '​' } });
    expect(submit).toBeDisabled();
    await user.click(submit);
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);

    fireEvent.change(nameInput, { target: { value: '​차트' } });
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '​차트' });
  });

  it('표 미리보기는 exactValues 원문을 보인다 (WD-1943)', async () => {
    const result = createQueryResult({
      columns: ['amount'],
      rows: [{ amount: 100 }, { amount: 200 }],
      totalRows: 2,
      exactValues: { '0': { amount: '777' } },
    });
    // 가상화 표는 스크롤 상자 높이가 0 이면 행을 그리지 않는다 — 크기를 고정하고 끝나면 되돌린다
    const restore = mockOffsetSize(800, 400);
    try {
      const { user } = renderBuilder('/analytics/charts/new', [], { result });
      await pickAndRun(user, '1개 컬럼, 2개 행 로드됨');
      expect(screen.getByRole('button', { name: '테이블' })).toHaveAttribute('data-variant', 'default');
      const table = await screen.findByRole('table');
      expect(await within(table).findByRole('cell', { name: '777' })).toBeInTheDocument();
      expect(within(table).getByRole('cell', { name: '200' })).toBeInTheDocument();
      expect(within(table).queryByRole('cell', { name: '100' })).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('다른 결과를 다시 불러오면 앞 결과의 원문이 남지 않는다 (WD-1943)', async () => {
    const first = createQueryResult({
      columns: ['amount'],
      rows: [{ amount: 100 }],
      totalRows: 1,
      exactValues: { '0': { amount: '777' } },
    });
    // 두 번째 결과에는 깎이는 칸이 없어 exactValues 필드가 빠진다
    const second = createQueryResult({ columns: ['amount'], rows: [{ amount: 300 }, { amount: 400 }], totalRows: 2 });
    let runs = 0;
    const execute = http.post(`${API}/analytics/queries/:id/execute`, () => HttpResponse.json(runs++ === 0 ? first : second));
    const restore = mockOffsetSize(800, 400);
    try {
      const { user } = renderBuilder('/analytics/charts/new', [execute]);
      await pickAndRun(user, '1개 컬럼, 1개 행 로드됨');
      expect(await screen.findByRole('cell', { name: '777' })).toBeInTheDocument();

      await user.click(runButton());
      expect(await screen.findByRole('cell', { name: '300' })).toBeInTheDocument();
      expect(screen.getByRole('cell', { name: '400' })).toBeInTheDocument();
      expect(screen.queryByRole('cell', { name: '777' })).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });
});

describe('차트 저장 — 쿼리 필수 안내 (WD-1358)', () => {
  /** 「쿼리를 선택하면 저장할 수 있습니다.」 오류 줄 — 없으면 undefined */
  const queryRequiredAlert = () =>
    screen.queryAllByRole('alert').find((a) => a.textContent?.includes('쿼리를 선택하면 저장할 수 있습니다.'));

  it('새 차트: 쿼리 없이 저장을 누르면 창이 열리지 않고 쿼리 칸에 오류가 보이며 POST·토스트가 없다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const { user, queryClient } = renderBuilder('/analytics/charts/new', [create.handler]);
    await expectQueriesSettled(queryClient);

    await user.click(toolbarSave());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(queryCombobox()).toHaveAttribute('aria-invalid', 'true'));
    expect(queryRequiredAlert()).toBeDefined();
    // 토스트로 중복 안내하지 않는다
    expect(screen.queryByText('쿼리를 선택하세요.')).not.toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);
  });

  it('새 차트: 오류가 뜬 뒤 쿼리를 고르면 오류가 사라지고, 실행 뒤 저장하면 고른 쿼리가 본문에 실린다', async () => {
    const created = createChart({ id: 99, name: '쿼리 선택 뒤 저장 차트', savedQueryId: 1 });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user, queryClient } = renderBuilder('/analytics/charts/new', [create.handler, chartDetail(created)]);
    await expectQueriesSettled(queryClient);

    await user.click(toolbarSave());
    await waitFor(() => expect(queryRequiredAlert()).toBeDefined());

    await pickQuery(user);
    expect(queryRequiredAlert()).toBeUndefined();
    expect(queryCombobox()).not.toHaveAttribute('aria-invalid', 'true');

    await user.click(runButton());
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '쿼리 선택 뒤 저장 차트');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '쿼리 선택 뒤 저장 차트', savedQueryId: 1 });
  });

  it('새 차트: 쿼리 목록 조회가 실패한 채 저장하면 사유 토스트만 보이고 창·인라인 오류는 없다', async () => {
    const { user, queryClient } = renderBuilder('/analytics/charts/new', [
      http.get(API + '/analytics/queries', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })),
    ]);
    expect(await screen.findByText('저장 쿼리 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    await expectQueriesSettled(queryClient);

    await user.click(toolbarSave());
    expect(await findToast('저장 쿼리 목록을 불러오지 못해 저장할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(queryRequiredAlert()).toBeUndefined();
  });

  it('새 차트: 쿼리 없이 저장을 다시 누르면 오류 줄이 새로 마운트된다(스크린리더가 다시 읽는다)', async () => {
    const { user, queryClient } = renderBuilder('/analytics/charts/new');
    await expectQueriesSettled(queryClient);

    await user.click(toolbarSave());
    await waitFor(() => expect(queryRequiredAlert()).toBeDefined());
    const first = queryRequiredAlert()!;

    await user.click(toolbarSave());
    await waitFor(() => expect(first.isConnected).toBe(false));
    expect(queryRequiredAlert()).toBeDefined();
  });

  it('새 차트: 저장된 쿼리가 0건이면 쿼리가 없다는 안내와 「쿼리 만들기」 링크를 보인다', async () => {
    const { user, queryClient } = renderBuilder('/analytics/charts/new', [], { queries: [] });
    await expectQueriesSettled(queryClient);

    await user.click(toolbarSave());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const alert = (await screen.findAllByRole('alert')).find((a) => a.textContent?.includes('저장된 쿼리가 없습니다.'))!;
    expect(alert).toBeDefined();
    expect(within(alert).getByRole('link', { name: '쿼리 만들기' })).toHaveAttribute('href', '/analytics/queries/new');
    expect(queryRequiredAlert()).toBeUndefined();
  });

  it('설정이 잠긴 차트에 쿼리가 없으면 사유 토스트만 보이고 창·인라인 오류는 없다', async () => {
    const chart = createChart({ id: 5, name: '가려진 차트', config: null, configWithheld: true, savedQueryId: 0 });
    const { user, queryClient } = renderBuilder('/analytics/charts/5', [], { chart });
    expect(await screen.findByText('설정이 잠긴 차트는 쿼리를 바꾸거나 실행할 수 없습니다.')).toBeInTheDocument();
    await expectQueriesSettled(queryClient);

    await user.click(toolbarSave());
    expect(await findToast('설정이 잠긴 차트는 쿼리를 고를 수 없어 저장할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(queryRequiredAlert()).toBeUndefined();
  });
});

describe('차트 빌더 — 다시 실행해도 고른 타입 유지 (WD-1212)', () => {
  /** 실행을 한 번 더 누르고 두 번째 요청이 끝나 버튼이 다시 켜질 때까지 기다린다 */
  async function rerun(user: UserEvent, calls: unknown[], count: number) {
    await user.click(runButton());
    await waitFor(() => expect(calls).toHaveLength(count));
    await waitFor(() => expect(runButton()).not.toHaveAttribute('aria-disabled'));
  }

  it('사용자가 고른 타입은 재실행이 추천 타입으로 덮어쓰지 않는다', async () => {
    const run = captureRequests('POST', '/analytics/queries/1/execute', () => createQueryResult());
    const { user } = renderBuilder('/analytics/charts/new', [run.handler]);
    await pickAndRun(user);
    const recommended = pressedTypeName();
    const picked = recommended === '선 차트' ? '막대 차트' : '선 차트';
    await user.click(typeButton(picked));
    expect(typeButton(picked)).toHaveAttribute('aria-pressed', 'true');

    await rerun(user, run.calls, 2);
    expect(typeButton(picked)).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton(recommended)).toHaveAttribute('aria-pressed', 'false');
  });

  it('타입을 고르기 전에는 재실행마다 추천이 적용된다', async () => {
    const run = captureRequests('POST', '/analytics/queries/1/execute', () => createQueryResult());
    const { user } = renderBuilder('/analytics/charts/new', [run.handler]);
    await pickAndRun(user);
    const recommended = pressedTypeName();
    await rerun(user, run.calls, 2);
    expect(pressedTypeName()).toBe(recommended);
  });

  it('컬럼이 다른 쿼리로 바꿔 실행해도 고른 타입은 유지되고 X축이 새 쿼리의 문자 컬럼으로 다시 만들어진다', async () => {
    const second = createQueryResult({
      columns: ['region', 'count'],
      rows: [{ region: '서울', count: 10 }, { region: '부산', count: 20 }],
    });
    const { user } = renderBuilder('/analytics/charts/new', [
      http.post(API + '/analytics/queries/2/execute', () => HttpResponse.json(second)),
    ]);
    await pickAndRun(user);
    const recommended = pressedTypeName();
    const picked = recommended === '막대 차트' ? '선 차트' : '막대 차트';
    await user.click(typeButton(picked));

    await pickAndRun(user, '2개 컬럼, 2개 행 로드됨', { name: '저장 쿼리 2' });
    expect(typeButton(picked)).toHaveAttribute('aria-pressed', 'true');
    // 이전 쿼리의 컬럼(name)이 아니라 새 쿼리의 문자 컬럼(region)이다
    expect(screen.getByRole('combobox', { name: 'X축' })).toHaveTextContent('region');
  });

  it('쿼리가 도는 중 타입을 바꾸면 응답 뒤 설정이 바뀐 타입(산점도) 기준으로 만들어진다', async () => {
    const gate = createGate();
    const { user } = renderBuilder('/analytics/charts/new', [
      http.post(API + '/analytics/queries/2/execute', async () => {
        await gate.promise;
        return HttpResponse.json(
          createQueryResult({
            columns: ['region', 'count'],
            rows: [{ region: '서울', count: 10 }, { region: '부산', count: 20 }],
          }),
        );
      }),
    ]);
    await pickAndRun(user);
    await user.click(typeButton('막대 차트'));

    await pickQuery(user, '저장 쿼리 2');
    await user.click(runButton());
    await waitFor(() => expect(runButton()).toHaveAttribute('aria-disabled', 'true'));
    await user.click(typeButton('산점도'));
    gate.release();
    await screen.findByText('2개 컬럼, 2개 행 로드됨');

    expect(typeButton('산점도')).toHaveAttribute('aria-pressed', 'true');
    // 산점도 기본 설정은 X 가 숫자 컬럼(count)이다 — 클릭 시점의 옛 타입(막대)으로 만들었다면 문자 컬럼(region)이 된다
    expect(screen.getByRole('combobox', { name: 'X축' })).toHaveTextContent('count');
  });
});

describe('차트 빌더 — 없는 차트', () => {
  const notFound = () => http.get(API + '/analytics/charts/99999', () => HttpResponse.json(NOT_FOUND_BODY, { status: 404 }));

  it('존재하지 않는 차트 ID 는 에러 안내와 「목록으로」 버튼을 보이고 빈 빌더는 없다', async () => {
    renderBuilder('/analytics/charts/99999', [notFound()]);
    expect(await screen.findByText('차트를 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
    expect(screen.queryByText('새 차트')).not.toBeInTheDocument();
  });

  it('「목록으로」를 누르면 차트 목록으로 이동한다', async () => {
    const { user, location } = renderBuilder('/analytics/charts/99999', [notFound()]);
    await user.click(await screen.findByRole('button', { name: '목록으로' }));
    expect(location()).toBe('/analytics/charts');
  });
});

/**
 * 저장 직후 /:id 로 바뀐 뒤에도 화면이 다시 마운트되지 않았음을 본다 (WD-1371·WD-1663).
 * location() 은 렌더 전에 바뀌어(WD-1659) 이동 직후의 결과 줄은 옛 화면 것일 수 있다 — 그래서 /:id 화면이 그려져 차트 상세 조회가 나간 것을 먼저 기다린다
 * (조회는 새 라우트가 커밋된 뒤에 나간다). 그 뒤에 결과 줄을 읽는다.
 * 다시 마운트됐다면 결과는 컴포넌트 state 라 사라진다 → 결과 줄 findBy 가 실패하고, 결과를 되살리려 쿼리를 다시 실행하면 실행 요청 수가 늘어 아래 단언이 잡는다.
 * @param detail 새 차트 상세(GET /analytics/charts/99) 요청 기록
 * @param run 저장 쿼리 실행(POST /analytics/queries/:id/execute) 요청 기록 — 저장 전에 한 번 실행한 상태여야 한다
 */
async function expectKeptAfterSave(detail: { calls: unknown[] }, run: { calls: unknown[] }): Promise<void> {
  await waitFor(() => expect(detail.calls.length).toBeGreaterThan(0));
  expect(queryCombobox()).toHaveTextContent('저장 쿼리 1');
  expect(await screen.findByText('3개 컬럼, 2개 행 로드됨')).toBeInTheDocument();
  expect(screen.queryByText('쿼리를 실행하면 차트가 표시됩니다.')).not.toBeInTheDocument();
  expect(run.calls).toHaveLength(1);
}

describe('차트 빌더 — 같은 화면에서 주소만 바뀌는 전환 (WD-1371·WD-1377)', () => {
  it('기존 차트에서 같은 화면의 「새 차트」로 옮기면 쿼리·저장 창 값이 초기화된다 (WD-1371)', async () => {
    const chart = createChart({
      id: 1, name: '매출 현황', description: '앞 차트 설명', isShared: true, savedQueryId: 2, savedQueryName: '저장 쿼리 2',
    });
    const { user, location } = renderBuilder('/analytics/charts/1', [], { chart });
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 2'));

    navigateInApp('/analytics/charts/new');
    await waitFor(() => expect(location()).toBe('/analytics/charts/new'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 화면은 기다려 읽는다 (WD-1663)
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('쿼리 선택'));

    await pickQuery(user);
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('새 차트');
    expect(within(dialog).getByLabelText('설명')).toHaveValue('');
    expect(within(dialog).getByRole('switch', { name: '공유 차트' })).toHaveAttribute('aria-checked', 'false');
  });

  it('새 차트 저장 직후 /:id 로 바뀌어도 다시 마운트하지 않는다 — 고른 쿼리·실행 결과가 남는다 (WD-1371)', async () => {
    const created = createChart({ id: 99, name: '새 차트', savedQueryId: 1, savedQueryName: '저장 쿼리 1' });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const detail = captureRequests('GET', '/analytics/charts/99', () => created);
    const run = captureRequests('POST', '/analytics/queries/:id/execute', () => createQueryResult());
    const { user, location } = renderBuilder('/analytics/charts/new', [create.handler, detail.handler, run.handler]);
    await pickAndRun(user);
    expect(run.calls).toHaveLength(1);

    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '새 차트', savedQueryId: 1 });
    await waitFor(() => expect(location()).toBe('/analytics/charts/99'));

    // 실행 결과는 컴포넌트 state 에만 있다 — 다시 마운트됐다면 초기 안내로 돌아가 있다
    await expectKeptAfterSave(detail, run);
  });

  it('기존 차트 → 다른 기존 차트로 옮기면 앞 차트의 실행 결과가 남지 않는다 (WD-1377)', async () => {
    const other = createChart({ id: 2, name: '다른 차트', savedQueryId: 2, savedQueryName: '저장 쿼리 2' });
    const { user, location } = renderBuilder('/analytics/charts/1', [chartDetail(other)], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(runButton());
    await screen.findByText(/개 컬럼, .*개 행 로드됨/);

    navigateInApp('/analytics/charts/2');
    await waitFor(() => expect(location()).toBe('/analytics/charts/2'));
    await screen.findByRole('heading', { name: '다른 차트' });
    expect(screen.queryByText(/개 컬럼, .*개 행 로드됨/)).not.toBeInTheDocument();
    expect(screen.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeInTheDocument();
  });

  it('새 차트에서 기존 차트로 돌아가면 앞 쿼리 실행 결과가 남지 않는다 (WD-1377)', async () => {
    const chart = createChart({ id: 1, name: '매출 현황', savedQueryId: 1, savedQueryName: '저장 쿼리 1' });
    const { user, location } = renderBuilder('/analytics/charts/new?queryId=1', [], { chart });
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));
    await user.click(runButton());
    await screen.findByText(/개 컬럼, .*개 행 로드됨/);

    navigateInApp('/analytics/charts/1');
    await waitFor(() => expect(location()).toBe('/analytics/charts/1'));
    await screen.findByRole('heading', { name: '매출 현황' });
    expect(queryCombobox()).toHaveTextContent('저장 쿼리 1');
    expect(screen.queryByText(/개 컬럼, .*개 행 로드됨/)).not.toBeInTheDocument();
    expect(screen.getByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeInTheDocument();
  });

  it('/new?queryId 가 바뀌면 고른 쿼리가 다시 읽힌다 (WD-1377)', async () => {
    const { location } = renderBuilder('/analytics/charts/new?queryId=1');
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));
    navigateInApp('/analytics/charts/new?queryId=2');
    await waitFor(() => expect(location()).toBe('/analytics/charts/new?queryId=2'));
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 2'));
  });

  it('/new?queryId=1 에서 실행해 저장하면 검색이 함께 바뀌어도 미리보기가 남는다 (WD-1377 리뷰 5)', async () => {
    const created = createChart({ id: 99, savedQueryId: 1, savedQueryName: '저장 쿼리 1' });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const detail = captureRequests('GET', '/analytics/charts/99', () => created);
    const run = captureRequests('POST', '/analytics/queries/:id/execute', () => createQueryResult());
    const { user, location } = renderBuilder('/analytics/charts/new?queryId=1', [create.handler, detail.handler, run.handler]);
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));
    await user.click(runButton());
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
    expect(run.calls).toHaveLength(1);

    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ savedQueryId: 1 });
    await waitFor(() => expect(location()).toBe('/analytics/charts/99'));

    await expectKeptAfterSave(detail, run);
  });

  it('저장 응답 전에 다른 차트로 옮기면 늦은 응답이 주소를 새 차트로 끌고 가지 않는다 (WD-1377 리뷰 2)', async () => {
    const gate = createGate();
    const create = captureRequests('POST', '/analytics/charts', async () => {
      await gate.promise;
      return createChart({ id: 99, name: '늦은 저장 차트' });
    });
    const other = createChart({ id: 2, name: '다른 차트', savedQueryId: 2, savedQueryName: '저장 쿼리 2' });
    const { user, location } = renderBuilder('/analytics/charts/new?queryId=1', [create.handler, chartDetail(other)]);
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));
    await user.click(runButton());
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 차트' });
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));

    navigateInApp('/analytics/charts/2');
    await waitFor(() => expect(location()).toBe('/analytics/charts/2'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(다른 차트)의 제목을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    await screen.findByRole('heading', { name: '다른 차트' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(await screen.findByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeInTheDocument();

    gate.release();
    // 늦은 응답이 처리된 뒤에도(안내 토스트까지는 뜬다) 주소가 새 차트로 끌려가지 않는다
    expect(await findToast(/저장 완료/)).toBeInTheDocument();
    expect(location()).toBe('/analytics/charts/2');
    expect(await screen.findByText('쿼리를 실행하면 차트가 표시됩니다.')).toBeInTheDocument();
  });
});

describe('차트 빌더 — 미저장 변경 이탈 가드 (이슈 #56)', () => {
  const backButton = () => screen.getByRole('button', { name: '목록으로 돌아가기' });
  const withChart = () => renderBuilder('/analytics/charts/1', [], { chart: createChart({ id: 1 }) });

  it('변경이 없으면 뒤로가기가 확인 없이 목록으로 이동한다', async () => {
    const { user, location } = withChart();
    await screen.findByRole('heading', { name: '테스트 차트' });
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    await user.click(backButton());
    await waitFor(() => expect(location()).toBe('/analytics/charts'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(차트 목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText('차트 목록 화면')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('타입을 바꾼 뒤 뒤로가기를 누르면 이탈 확인이 뜨고 주소는 그대로다', async () => {
    const { user, location } = withChart();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(typeButton('선 차트'));
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    await user.click(backButton());
    const alert = await screen.findByRole('alertdialog');
    expect(within(alert).getByRole('heading', { name: '저장하지 않은 변경사항' })).toBeInTheDocument();
    expect(within(alert).getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    expect(location()).toBe('/analytics/charts/1');
  });

  it('타입을 바꾼 채 사이드바 같은 앱 안 링크(<a href>)를 누르면 이탈 확인이 뜨고, 취소하면 머무르며 이동하지 않고, 이탈하면 이동한다 (WD-323)', async () => {
    const { user, location } = withChart();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(typeButton('선 차트'));
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();

    // 사이드바는 이 화면 밖이라 문서 click 가로채기를 태우려고 같은 앱 안 링크를 body 에 직접 둔다(<a> 클릭 경로 — 뒤로가기 버튼과 다른 경로)
    const link = document.createElement('a');
    link.href = '/analytics/dashboards';
    link.textContent = '사이드바 대시보드';
    document.body.appendChild(link);
    try {
      await user.click(link);
      const alert = await screen.findByRole('alertdialog');
      expect(within(alert).getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
      expect(location()).toBe('/analytics/charts/1');

      await user.click(within(alert).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(location()).toBe('/analytics/charts/1');
      // 주소가 그대로인 자리 — 화면 단언이 렌더 뒤에 읽히도록 기다려 읽는다 (WD-1663)
      expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();

      await user.click(link);
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
      await waitFor(() => expect(location()).toBe('/analytics/dashboards'));
    } finally {
      link.remove();
    }
  });

  it('이탈 확인에서 취소하면 머무르고 변경이 보존된다', async () => {
    const { user, location } = withChart();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(typeButton('선 차트'));
    await user.click(backButton());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/analytics/charts/1');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
  });

  it('이탈 확인에서 이탈을 누르면 차트 목록으로 이동한다', async () => {
    const { user, location } = withChart();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(typeButton('선 차트'));
    await user.click(backButton());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/analytics/charts'));
  });

  it('저장한 뒤에는 미저장 표시가 사라지고 뒤로가기가 확인 없이 이동한다', async () => {
    const update = captureRequests('PUT', '/analytics/charts/1', () => createChart({ id: 1, chartType: 'LINE' }));
    const { user, location } = renderBuilder('/analytics/charts/1', [update.handler], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(typeButton('선 차트'));
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update.calls).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument());

    await user.click(backButton());
    await waitFor(() => expect(location()).toBe('/analytics/charts'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(차트 목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText('차트 목록 화면')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('차트 편집 — 동시 편집 충돌 (WD-364)', () => {
  /** 서버 버전 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 보려고 소수점 6자리를 쓴다 */
  const V1 = '2026-10-30T10:00:00.123456';

  /** 버전을 가진 가짜 차트 서버 — PUT 의 기준 버전이 다르면 409 EDIT_CONFLICT, 같거나 없으면 반영하고 버전을 올린다 */
  function versionedServer() {
    let version = V1;
    let seq = 1;
    let description = 'base-desc';
    let name = '테스트 차트';
    const puts: Record<string, unknown>[] = [];
    const handlers: RequestHandler[] = [
      http.get(API + '/analytics/charts/1', () =>
        HttpResponse.json(createChart({ id: 1, name, description, updatedAt: version })),
      ),
      http.put(API + '/analytics/charts/1', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        puts.push(body);
        if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
          return HttpResponse.json(
            {
              status: 409,
              code: 'EDIT_CONFLICT',
              message: '이 차트는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
            },
            { status: 409 },
          );
        }
        description = (body.description as string | undefined) ?? description;
        seq += 1;
        version = '2026-10-30T10:00:0' + seq + '.111111';
        return HttpResponse.json(createChart({ id: 1, description, updatedAt: version }));
      }),
    ];
    return {
      handlers,
      puts,
      /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 내용과 버전이 바뀐다 */
      otherTabSaves(desc: string, nextName = name) {
        description = desc;
        name = nextName;
        seq += 1;
        version = '2026-10-30T10:00:0' + seq + '.654321';
      },
      version: () => version,
      description: () => description,
    };
  }

  const saveDialog = () => screen.queryByRole('dialog', { name: '차트 수정' });
  const conflictDialog = () => screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

  /** 저장 창을 열어 설명을 바꾸고 창을 돌려준다 */
  async function openSaveAndEdit(user: UserEvent, value: string) {
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await fill(user, within(dialog).getByLabelText('설명'), value);
    return dialog;
  }

  it('저장 요청이 상세의 updatedAt 을 그대로 싣고, 응답의 새 버전으로 이어 저장해도 충돌하지 않는다', async () => {
    const server = versionedServer();
    const { user } = renderBuilder('/analytics/charts/1', server.handlers);
    await screen.findByRole('heading', { name: '테스트 차트' });

    let dialog = await openSaveAndEdit(user, 'first');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    await waitFor(() => expect(saveDialog()).toBeNull());

    // 바로 다시 고쳐 저장 — 기준은 저장 응답의 새 버전이어야 한다(자기 저장과 충돌하지 않는다)
    const afterFirst = server.version();
    dialog = await openSaveAndEdit(user, 'second');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await waitFor(() => expect(saveDialog()).toBeNull());
    expect(conflictDialog()).toBeNull();
    expect(server.description()).toBe('second');
  });

  it('다른 탭이 먼저 저장했으면 충돌 창이 뜨고, 「내 변경으로 덮어쓰기」는 같은 내용을 기준 버전 없이 다시 보낸다', async () => {
    const server = versionedServer();
    const { user } = renderBuilder('/analytics/charts/1', server.handlers);
    await screen.findByRole('heading', { name: '테스트 차트' });

    const dialog = await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    expect(conflict).toHaveTextContent('이 차트는 편집을 시작한 뒤 다른 사용자 또는 다른 탭에서 변경되었습니다');
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    // 아직 아무것도 덮어쓰지 않았다 — 먼저 저장된 변경이 남아 있다
    expect(server.description()).toBe('other-tab');

    await user.click(within(conflict).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    // 기준 버전만 빠지고 나머지(설정 포함)는 첫 저장과 같다
    const firstWithoutVersion = { ...server.puts[0] };
    delete firstWithoutVersion.expectedUpdatedAt;
    expect(server.puts[1]).toEqual(firstWithoutVersion);
    await waitFor(() => expect(conflictDialog()).toBeNull());
    await waitFor(() => expect(saveDialog()).toBeNull());
    expect(await findToast('차트가 수정되었습니다.')).toBeInTheDocument();
    expect(server.description()).toBe('mine');
  });

  it('「다시 불러오기」는 내 변경을 버리고 최신 내용으로 바꾸며, 이어 저장하면 최신 버전을 기준으로 보낸다', async () => {
    const server = versionedServer();
    const { user } = renderBuilder('/analytics/charts/1', server.handlers);
    await screen.findByRole('heading', { name: '테스트 차트' });

    const dialog = await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(conflictDialog()).toBeNull());
    // 저장 창은 닫히고, 다시 열면 최신 서버 내용이 채워져 있다
    await waitFor(() => expect(saveDialog()).toBeNull());
    await user.click(toolbarSave());
    const reopened = await screen.findByRole('dialog', { name: '차트 수정' });
    await waitFor(() => expect(within(reopened).getByLabelText('설명')).toHaveValue('other-tab'));

    const latest = server.version();
    await fill(user, within(reopened).getByLabelText('설명'), 'after-reload');
    await user.click(within(reopened).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    await waitFor(() => expect(saveDialog()).toBeNull());
    expect(server.description()).toBe('after-reload');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦은 응답이 입력·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = versionedServer();
    const { user } = renderBuilder('/analytics/charts/1', server.handlers);
    await screen.findByRole('heading', { name: '테스트 차트' });

    const dialog = await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab', '다른 탭 차트');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    const held = await reloadThenDismiss(user, conflict, API + '/analytics/charts/1');

    await fill(user, within(dialog).getByLabelText('설명'), 'after-close');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await releaseHeldReload(held.release);

    expect(conflictDialog()).toBeInTheDocument();
    expect(within(dialog).getByLabelText('설명')).toHaveValue('after-close');
    // 고치지 않은 이름도 옛 값 그대로다
    expect(within(dialog).getByLabelText(/^이름/)).toHaveValue('테스트 차트');
  });

  it('「다시 불러오기」 중 더 새 조회가 있었으면 그것까지 읽은 뒤 창을 닫아, 닫은 뒤 친 설명이 남는다 (WD-1740)', async () => {
    const server = versionedServer();
    const { user, queryClient } = renderBuilder('/analytics/charts/1', server.handlers);
    await screen.findByRole('heading', { name: '테스트 차트' });
    const dialog = await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await reloadWithNewerFetch(user, conflict, API + '/analytics/charts/1', async () => {
      // 그사이 또 저장됐고 화면의 조회도 새로 돌았다
      server.otherTabSaves('third');
      await queryClient.invalidateQueries({ queryKey: ['analytics', 'charts', 1], exact: true });
    });
    await waitFor(() => expect(saveDialog()).toBeNull());

    // 저장 창의 입력은 미저장 표시를 켜지 않는다 — 이것도 덮이지 않아야 한다
    await user.click(toolbarSave());
    const reopened = await screen.findByRole('dialog', { name: '차트 수정' });
    await waitFor(() => expect(within(reopened).getByLabelText('설명')).toHaveValue('third'));
    await fill(user, within(reopened).getByLabelText('설명'), 'after-reload');
    await sleep(50);
    expect(within(reopened).getByLabelText('설명')).toHaveValue('after-reload');
  });

  it('「다시 불러오기」 조회 중 다른 차트로 옮기면 늦은 실패가 옮겨 간 화면에 안내되지 않는다 (WD-1746)', async () => {
    const server = versionedServer();
    const other = createChart({ id: 2, name: '다른 차트' });
    const { user, queryClient } = renderBuilder('/analytics/charts/1', [...server.handlers, chartDetail(other)]);
    await screen.findByRole('heading', { name: '테스트 차트' });

    const dialog = await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    // 본문에 message 가 없어야 화면의 기본 문구가 토스트로 뜬다
    const held = holdNextGet(API + '/analytics/charts/1', () => HttpResponse.json({ status: 500 }, { status: 500 }));
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(held.requested()).toBe(true));

    navigateInApp('/analytics/charts/2');
    await screen.findByRole('heading', { name: '다른 차트' });
    held.release();

    await expectQueriesSettled(queryClient);
    await expectNoToast();
    expect(conflictDialog()).toBeNull();
    expect(screen.getByRole('heading', { name: '다른 차트' })).toBeInTheDocument();
  });

  it.each([
    ['EDIT_CONFLICT', '이 차트는 다른 곳에서 변경되었습니다.'],
    ['DUPLICATE_NAME', '이미 있는 차트 이름입니다.'],
  ])('저장 응답 전에 다른 차트로 옮기면 늦은 409 %s 는 서버 문구 토스트로 알린다 (WD-1746)', async (code, message) => {
    const gate = createGate();
    let requested = false;
    const server = versionedServer();
    const other = createChart({ id: 2, name: '다른 차트' });
    const { user } = renderBuilder('/analytics/charts/1', [
      http.put(API + '/analytics/charts/1', async () => {
        requested = true;
        await gate.promise;
        return HttpResponse.json({ status: 409, code, message }, { status: 409 });
      }),
      ...server.handlers,
      chartDetail(other),
    ]);
    await screen.findByRole('heading', { name: '테스트 차트' });
    const dialog = await openSaveAndEdit(user, 'mine');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(requested).toBe(true));

    navigateInApp('/analytics/charts/2');
    await screen.findByRole('heading', { name: '다른 차트' });
    gate.release();

    expect(await findToast(message)).toBeInTheDocument();
    expect(conflictDialog()).toBeNull();
  });

  const GONE = '차트를 찾을 수 없습니다.';

  /** 기준 버전을 실은 첫 저장은 충돌, 덮어쓰기(기준 버전 없음)는 status 로 실패하는 서버를 띄워 덮어쓰기까지 누른다 */
  async function overwriteFails(status: number, message: string) {
    const server = versionedServer();
    const put = http.put(API + '/analytics/charts/1', async ({ request }) =>
      'expectedUpdatedAt' in ((await request.json()) as object)
        ? errorResponse(409, '충돌', 'EDIT_CONFLICT')
        : errorResponse(status, message),
    );
    const { user } = renderBuilder('/analytics/charts/1', [put, ...server.handlers]);
    await screen.findByRole('heading', { name: '테스트 차트' });
    const dialog = await openSaveAndEdit(user, 'mine');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await user.click(within(conflict).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    expect(await findToast(message)).toBeInTheDocument();
  }

  it('덮어쓰기가 404(이미 삭제됨)면 충돌 창이 닫히고 삭제 안내와 입력만 남는다 (WD-2063)', async () => {
    await overwriteFails(404, GONE);
    await waitFor(() => expect(conflictDialog()).toBeNull());
    expect(within(saveDialog()!).getByLabelText('설명')).toHaveValue('mine');
  });

  it('덮어쓰기가 500 이면 충돌 창이 남는다 (WD-2063)', async () => {
    await overwriteFails(500, '덮어쓰는 중 서버 오류가 발생했습니다.');
    const button = () => screen.getByRole('button', { name: '내 변경으로 덮어쓰기' });
    await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(conflictDialog()).toBeVisible();
  });

  it('「다시 불러오기」가 404 면 충돌 창이 닫히고 입력이 남는다 (WD-2063)', async () => {
    const server = versionedServer();
    const { user } = renderBuilder('/analytics/charts/1', server.handlers);
    await screen.findByRole('heading', { name: '테스트 차트' });
    const dialog = await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    mswServer.use(http.get(API + '/analytics/charts/1', () => errorResponse(404, GONE)));
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));

    expect(await findToast(GONE)).toBeInTheDocument();
    await waitFor(() => expect(conflictDialog()).toBeNull());
    expect(within(saveDialog()!).getByLabelText('설명')).toHaveValue('mine');
  });

  it('코드 없는 409 는 충돌 창이 아니라 서버 문구 토스트로 안내한다', async () => {
    const server = versionedServer();
    const { user } = renderBuilder('/analytics/charts/1', [
      http.put(API + '/analytics/charts/1', () =>
        HttpResponse.json({ status: 409, message: '같은 이름의 차트가 이미 있습니다.' }, { status: 409 }),
      ),
      ...server.handlers,
    ]);
    await screen.findByRole('heading', { name: '테스트 차트' });
    const dialog = await openSaveAndEdit(user, 'mine');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await findToast('같은 이름의 차트가 이미 있습니다.')).toBeInTheDocument();
    expect(conflictDialog()).toBeNull();
  });
});

describe('차트 빌더 — 설정이 가려진 차트의 편집 잠금 (WD-31②)', () => {
  const NOTICE = '이 차트의 설정은 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다';
  const LOCK_REASON = '설정이 잠긴 차트는 쿼리를 바꾸거나 실행할 수 없습니다.';
  const withheld = () =>
    renderBuilder('/analytics/charts/5', [], {
      chart: createChart({ id: 5, name: '가려진 차트', config: null, configWithheld: true, savedQueryId: 9 }),
      queries: [],
    });

  it('잠금 안내가 보이고 차트 타입·축 설정·쿼리 실행·다운로드를 쓸 수 없다', async () => {
    withheld();
    await screen.findByTestId('chart-config-withheld');
    // 정식 안내는 좌측 패널 한 곳에만 있고 같은 문장이 두 번 읽히지 않는다
    expect(screen.getAllByTestId('chart-config-withheld')).toHaveLength(1);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    // 정적 안내라 라이브 영역(role=status)으로 읽히지 않는다
    expect(screen.queryAllByRole('status').filter((s) => s.textContent?.includes(NOTICE))).toHaveLength(0);
    expect(screen.getByTestId('chart-config-withheld')).toHaveTextContent('설정 잠김');
    // 미리보기 자리는 같은 문장 대신 보조 상태만 보인다
    expect(screen.getByTestId('chart-preview-withheld').textContent).toBe('미리보기를 표시할 수 없습니다.');
    // 비활성 이유를 컨트롤 아래에 알린다
    expect(screen.getByText(LOCK_REASON)).toBeInTheDocument();
    // 차트 타입·축 설정 카드는 렌더링하지 않는다
    expect(screen.queryByText('차트 타입')).not.toBeInTheDocument();
    expect(screen.queryByText('축 설정')).not.toBeInTheDocument();
    // 쿼리를 바꾸거나 실행해 보이지 않는 설정과 어긋나게 만들 수 없다
    expect(runButton()).toBeDisabled();
    expect(queryCombobox()).toBeDisabled();
    // 그릴 미리보기가 없으니 다운로드 버튼도 두지 않는다
    expect(screen.queryByRole('button', { name: '차트 다운로드' })).not.toBeInTheDocument();
  });

  it('비활성 「쿼리 실행」에 hover 하면 설정 잠긴 사유 툴팁이 뜬다 (WD-1536)', async () => {
    const { user } = withheld();
    await screen.findByTestId('chart-config-withheld');
    await user.hover(screen.getByRole('group', { name: '쿼리 실행 — ' + LOCK_REASON }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(LOCK_REASON);
  });

  it('저장하면 config·chartType 없이 이름·설명·공유만 보낸다', async () => {
    const update = captureRequests('PUT', '/analytics/charts/5', () =>
      createChart({ id: 5, name: '바뀐 이름', config: null, configWithheld: true }),
    );
    const { user } = renderBuilder('/analytics/charts/5', [update.handler], {
      chart: createChart({ id: 5, name: '가려진 차트', config: null, configWithheld: true, savedQueryId: 9 }),
      queries: [],
    });
    await screen.findByTestId('chart-config-withheld');
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    // 잠금 상태에서는 설정이 저장되지 않는다는 설명을 보인다
    expect(within(dialog).getByText('차트 설정은 잠겨 있어 이름·설명·공유만 바꿀 수 있습니다.')).toBeInTheDocument();
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '바뀐 이름');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    const payload = update.calls[0].body as Record<string, unknown>;
    expect(payload).toMatchObject({ name: '바뀐 이름', isShared: false });
    expect(payload).not.toHaveProperty('config');
    expect(payload).not.toHaveProperty('chartType');
    expect(await findToast('차트가 수정되었습니다.')).toBeInTheDocument();
  });

  it('설정이 보이는 차트는 기존처럼 config·chartType 을 함께 보낸다 (대조군)', async () => {
    const chart = createChart({ id: 6, config: { xAxis: 'name', yAxis: ['value'] } });
    const update = captureRequests('PUT', '/analytics/charts/6', () => chart);
    const { user } = renderBuilder('/analytics/charts/6', [update.handler], { chart, queries: [] });
    await screen.findByRole('heading', { name: '테스트 차트' });
    expect(screen.queryByTestId('chart-config-withheld')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-preview-withheld')).not.toBeInTheDocument();
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ chartType: 'BAR', config: { xAxis: 'name', yAxis: ['value'] } });
  });
});

describe('차트 빌더 — 「미저장 변경사항」 표시 (WD-1191·WD-1377)', () => {
  /** 떠나기 확인(beforeunload) 이벤트를 직접 내어, 가드가 브라우저 확인창을 막는지(=dirty 인지) 돌려준다 */
  function beforeUnloadPrevented(): boolean {
    const ev = new Event('beforeunload', { cancelable: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    return ev.defaultPrevented;
  }
  const dirtyMark = () => screen.queryByText('미저장 변경사항');

  it('차트 타입을 왔다 갔다 해도 미저장 표시가 남지 않고 떠나기 확인도 막지 않는다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    expect(dirtyMark()).not.toBeInTheDocument();

    // 타입 왕복 — 쿼리를 실행하지 않아 축 설정은 그대로다
    await user.click(typeButton('히스토그램'));
    expect(dirtyMark()).toBeInTheDocument();
    expect(beforeUnloadPrevented()).toBe(true);
    await user.click(typeButton('막대 차트'));
    await waitFor(() => expect(dirtyMark()).not.toBeInTheDocument());
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('쿼리를 실행해도 표시가 켜지지 않지만, 축 설정을 실제로 바꾸면 표시가 다시 뜬다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(runButton());
    await screen.findAllByText(/행 로드됨/);
    expect(dirtyMark()).not.toBeInTheDocument();

    await chooseOption(user, screen.getByRole('combobox', { name: 'X축' }), 'id');
    expect(dirtyMark()).toBeInTheDocument();
  });

  it('신규 차트: 쿼리 실행(자동 추천) 뒤 타입을 왔다 갔다 해도 표시가 남지 않는다', async () => {
    const { user } = renderBuilder('/analytics/charts/new?queryId=1');
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));
    await user.click(runButton());
    await screen.findAllByText(/행 로드됨/);
    // 자동 추천은 표시를 켜지 않고 그 상태를 기준으로 잡는다
    expect(dirtyMark()).not.toBeInTheDocument();
    const recommended = pressedTypeName();
    expect(recommended).toBe('산점도');

    await user.click(typeButton('막대 차트'));
    expect(dirtyMark()).toBeInTheDocument();
    await user.click(typeButton(recommended));
    await waitFor(() => expect(dirtyMark()).not.toBeInTheDocument());
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('저장 창에서 이름을 고치고 취소해도 타입 왕복 뒤 표시가 남지 않고, 다시 열면 저장된 내용으로 보낸다', async () => {
    const update = captureRequests('PUT', '/analytics/charts/1', () => createChart({ updatedAt: '2024-01-02T00:00:00Z' }));
    const { user } = renderBuilder('/analytics/charts/1', [update.handler], { chart: createChart({ id: 1 }) });
    await screen.findByRole('heading', { name: '테스트 차트' });

    await user.click(toolbarSave());
    let dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '바꾼 이름');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(typeButton('히스토그램'));
    expect(dirtyMark()).toBeInTheDocument();
    await user.click(typeButton('막대 차트'));
    await waitFor(() => expect(dirtyMark()).not.toBeInTheDocument());
    expect(beforeUnloadPrevented()).toBe(false);

    // 다시 저장 창을 열면 취소한 이름이 아니라 저장된 이름으로 채워지고, 저장하면 저장된 내용 그대로 보낸다
    await user.click(toolbarSave());
    dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('테스트 차트');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({
      name: '테스트 차트',
      chartType: 'BAR',
      config: { xAxis: 'name', yAxis: ['value'] },
    });
  });

  it('신규 차트에서 저장 창에 쓴 이름은 취소해도 다음에 열 때 남는다', async () => {
    const { user } = renderBuilder('/analytics/charts/new?queryId=1');
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));

    await user.click(toolbarSave());
    let dialog = await screen.findByRole('dialog', { name: '새 차트' });
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('새 차트');
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '지역별 매출');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(toolbarSave());
    dialog = await screen.findByRole('dialog', { name: '새 차트' });
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('지역별 매출');
  });

  it('dirty 상태에서 같은 경로·다른 검색 링크를 누르면 이탈 확인이 뜨고, 취소하면 편집이 남고, 이탈하면 새 쿼리로 바뀐다 (WD-1377 리뷰 1)', async () => {
    const { user, location } = renderBuilder('/analytics/charts/new?queryId=1');
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 1'));
    await user.click(typeButton('히스토그램'));
    expect(dirtyMark()).toBeInTheDocument();

    // 앱 안에는 같은 경로 링크가 없어 문서 capture 핸들러를 태우려고 body 에 직접 주입한다(<a> 클릭 경로만 검증 가능)
    const link = document.createElement('a');
    link.href = '/analytics/charts/new?queryId=2';
    link.textContent = '쿼리 2';
    document.body.appendChild(link);
    try {
      await user.click(link);
      const alert = await screen.findByRole('alertdialog');
      expect(alert).toHaveTextContent('저장하지 않은 변경사항');
      expect(location()).toBe('/analytics/charts/new?queryId=1');

      await user.click(within(alert).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(location()).toBe('/analytics/charts/new?queryId=1');
      expect(dirtyMark()).toBeInTheDocument();

      await user.click(link);
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
      await waitFor(() => expect(location()).toBe('/analytics/charts/new?queryId=2'));
      await waitFor(() => expect(dirtyMark()).not.toBeInTheDocument());
      await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 2'));
    } finally {
      link.remove();
    }
  });
});

describe('차트 빌더 — 저장 쿼리·대시보드가 서버 목록 상한(100)을 넘을 때 (#737)', () => {
  /** 서버처럼 size 를 100 으로 자르고 page 에 맞는 조각을 돌려주는 목록 핸들러 — 요청한 size 도 기록한다 */
  function pagedList<T>(path: string, all: T[], sizes: number[]): RequestHandler {
    return http.get(API + path, ({ request }) => {
      const params = new URL(request.url).searchParams;
      const reqSize = Number(params.get('size') ?? 20);
      sizes.push(reqSize);
      const size = Math.max(1, Math.min(reqSize, 100));
      const pageNo = Math.max(0, Number(params.get('page') ?? 0));
      return HttpResponse.json({
        content: all.slice(pageNo * size, pageNo * size + size),
        page: pageNo,
        size,
        totalElements: all.length,
        totalPages: Math.ceil(all.length / size),
      });
    });
  }
  const ALL_QUERIES = createSavedQueryList(102);
  const ALL_DASHBOARDS = Array.from({ length: 102 }, (_, i) =>
    createDashboardListItem({ id: i + 1, name: '대시보드 ' + (i + 1) }),
  );

  it('두 번째 페이지의 저장 쿼리를 쓰는 기존 차트는 쿼리 칸에 그 이름이 보인다', async () => {
    const sizes: number[] = [];
    renderBuilder('/analytics/charts/1', [pagedList('/analytics/queries', ALL_QUERIES, sizes)], {
      chart: createChart({ id: 1, savedQueryId: 102 }),
    });
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('저장 쿼리 102'));
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.every((s) => s <= 100)).toBe(true);
  });

  it('「대시보드에 추가」 창에 두 번째 페이지 대시보드도 보이고 골라 추가된다', async () => {
    const sizes: number[] = [];
    const widget = captureRequests('POST', '/analytics/dashboards/101/widgets', () => ({
      id: 999, chartId: 1, positionX: 0, positionY: 0, width: 6, height: 4,
    }));
    const { user } = renderBuilder(
      '/analytics/charts/1',
      [
        widget.handler,
        pagedList('/analytics/dashboards', ALL_DASHBOARDS, sizes),
        // 추가 후 위치를 계산하려고 읽는 대시보드 상세 — 이 시험의 관심사가 아니라 최소 응답만 둔다
        http.get(API + '/analytics/dashboards/101', () => HttpResponse.json(createDashboard({ id: 101, name: '대시보드 101', widgets: [] }))),
      ],
      { chart: createChart({ id: 1, chartType: 'BAR' }) },
    );
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(screen.getByRole('button', { name: '대시보드에 추가' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('대시보드 1', { exact: true })).toBeInTheDocument();
    await user.click(await within(dialog).findByText('대시보드 101', { exact: true }));
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(widget.calls).toHaveLength(1));
    expect(widget.calls[0].body).toMatchObject({ chartId: 1 });
  });
});

describe('차트 빌더 — Y축 값 컬럼을 모두 해제했을 때 (WD-505)', () => {
  /** 문자 컬럼(region) + 숫자 컬럼(cnt, amt) — 추론하면 region 이 값으로 읽혀 NaN 이 된다 */
  const RESULT = createQueryResult({
    columns: ['region', 'cnt', 'amt'],
    rows: [
      { region: '서울', cnt: 5, amt: 100 },
      { region: '부산', cnt: 3, amt: 50 },
    ],
    totalRows: 2,
  });
  const yGroup = () => screen.getByRole('group', { name: 'Y축 (다중 선택)' });
  const yBox = (name: string) => within(yGroup()).getByRole('checkbox', { name });
  const surfaces = () => document.querySelectorAll('.recharts-surface');

  /** 차트가 그려지도록 요소 크기를 고정하고, 새 차트에서 쿼리를 실행해 원하는 타입을 고른다. 돌려주는 함수로 크기를 되돌린다 */
  async function openWithQuery(typeLabel: string, extra: RequestHandler[] = []) {
    const restore = mockElementSize(800, 400);
    const view = renderBuilder('/analytics/charts/new', extra, { result: RESULT });
    await pickAndRun(view.user);
    await view.user.click(typeButton(typeLabel));
    return { ...view, restore };
  }

  /** 체크된 Y축 체크박스를 모두 해제한다 */
  async function uncheckAllY(user: UserEvent) {
    for (const col of ['cnt', 'amt']) {
      if (yBox(col).getAttribute('aria-checked') === 'true') await user.click(yBox(col));
      expect(yBox(col)).toHaveAttribute('aria-checked', 'false');
    }
  }

  it('게이지: Y 를 모두 해제하면 NaN 대신 안내가 보이고, 다시 체크하면 게이지가 돌아온다', async () => {
    const { user, restore } = await openWithQuery('게이지');
    try {
      await waitFor(() => expect(surfaces().length).toBeGreaterThan(0));
      await uncheckAllY(user);
      await waitFor(() => expect(screen.getByTestId('chart-axis-required').textContent).toBe('값 컬럼(Y축)을 선택하세요.'));
      expect(surfaces()).toHaveLength(0);
      expect(document.body.textContent).not.toContain('NaN');

      // cnt 를 다시 체크하면 안내가 사라지고 게이지 수치(첫 행 cnt=5)가 그려진다
      await user.click(yBox('cnt'));
      await waitFor(() => expect(screen.queryByTestId('chart-axis-required')).not.toBeInTheDocument());
      await waitFor(() => expect(surfaces().length).toBeGreaterThan(0));
      expect(Array.from(document.querySelectorAll('svg text')).some((t) => t.textContent === '5')).toBe(true);
      expect(document.body.textContent).not.toContain('NaN');
    } finally {
      restore();
    }
  });

  it('퍼널: Y 를 모두 해제하면 「이름: NaN」 대신 안내가 보인다', async () => {
    const { user, restore } = await openWithQuery('퍼널');
    try {
      await waitFor(() => expect(surfaces().length).toBeGreaterThan(0));
      await uncheckAllY(user);
      await waitFor(() => expect(screen.getByTestId('chart-axis-required').textContent).toBe('값 컬럼(Y축)을 선택하세요.'));
      expect(document.body.textContent).not.toContain('NaN');

      // 단계 이름을 region 으로 두고 amt 를 다시 체크하면 단계 라벨이 실제 값으로 그려진다
      await chooseOption(user, screen.getByRole('combobox', { name: 'X축' }), 'region');
      await user.click(yBox('amt'));
      await waitFor(() => expect(screen.queryByTestId('chart-axis-required')).not.toBeInTheDocument());
      await waitFor(() =>
        expect(Array.from(document.querySelectorAll('svg text')).some((t) => t.textContent === '서울: 100')).toBe(true),
      );
      expect(document.body.textContent).not.toContain('NaN');
    } finally {
      restore();
    }
  });

  it('막대: Y 를 모두 해제하면 추론된 문자 시리즈 없이 안내가 보이고, 다시 체크하면 차트가 돌아온다', async () => {
    const { user, restore } = await openWithQuery('막대 차트');
    try {
      await waitFor(() => expect(surfaces().length).toBeGreaterThan(0));
      await uncheckAllY(user);
      await waitFor(() => expect(screen.getByTestId('chart-axis-required').textContent).toBe('Y축 컬럼을 선택하세요.'));
      // 범례·막대가 남지 않는다(과거: region 을 시리즈로 추론한 범례가 그려짐)
      expect(document.querySelectorAll('.recharts-legend-wrapper')).toHaveLength(0);
      expect(surfaces()).toHaveLength(0);
      expect(document.body.textContent).not.toContain('NaN');

      await user.click(yBox('cnt'));
      await waitFor(() => expect(screen.queryByTestId('chart-axis-required')).not.toBeInTheDocument());
      await waitFor(() => expect(surfaces().length).toBeGreaterThan(0));
    } finally {
      restore();
    }
  });

  it('게이지: Y 를 비운 채 저장하면 같은 안내 토스트로 막고 저장 요청을 보내지 않는다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const { user, restore } = await openWithQuery('게이지', [create.handler]);
    try {
      await uncheckAllY(user);
      await user.click(toolbarSave());
      const dialog = await screen.findByRole('dialog', { name: '새 차트' });
      await fill(user, within(dialog).getByPlaceholderText('차트 이름을 입력하세요'), '빈 게이지');
      await user.click(within(dialog).getByRole('button', { name: '만들기' }));

      // 미리보기와 같은 문구라 토스트 영역에서만 찾는다
      await findToast('값 컬럼(Y축)을 선택하세요.');
      expect(screen.getByRole('dialog', { name: '새 차트' })).toBeInTheDocument();
      await expectNoRequest(create.calls);
      expect(create.calls).toHaveLength(0);
    } finally {
      restore();
    }
  });
});

describe('차트 빌더 — 내보내기 버튼·메뉴 비활성 (WD-1216·WD-1378)', () => {
  const RESULT = createQueryResult({
    columns: ['category', 'amount'],
    rows: [{ category: 'A', amount: 10 }, { category: 'B', amount: 20 }, { category: 'C', amount: 30 }],
    totalRows: 3,
  });
  const NO_CHART_TOAST = '다운로드할 차트가 없습니다. 차트 화면(표·지도 제외)에서 쿼리를 실행한 뒤 시도해 주세요.';
  const downloadButton = () => screen.getByRole('button', { name: '차트 다운로드' });

  // 파일 내보내기 경로: downloadBlob(src/lib/download.ts) → URL.createObjectURL. 비활성·안내 경로에서 한 번도 불리지 않아야 한다
  const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  let createObjectURL: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    createObjectURL = vi.fn(() => 'blob:test');
    URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
  });

  /** 다운로드 메뉴를 열고 SVG·PNG 항목을 돌려준다 */
  async function openMenu(user: UserEvent) {
    await user.click(downloadButton());
    return {
      svg: await screen.findByRole('menuitem', { name: 'SVG 벡터로 저장' }),
      png: screen.getByRole('menuitem', { name: 'PNG 이미지로 저장' }),
    };
  }

  it('쿼리 실행 전에는 다운로드 버튼이 꺼져 있고 사유 툴팁이 「먼저 쿼리를 실행해 주세요.」다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: RESULT });
    await screen.findByRole('combobox', { name: '저장된 쿼리' });
    expect(downloadButton()).toBeDisabled();
    await user.hover(screen.getByRole('group', { name: /차트 다운로드/ }));
    expect((await screen.findByRole('tooltip')).textContent).toBe('먼저 쿼리를 실행해 주세요.');
  });

  for (const label of ['테이블', '지도']) {
    it(label + ' 차트 타입에서는 다운로드 메뉴 항목이 꺼지고 눌러도 내려받았다는 안내가 없다 (WD-1378)', async () => {
      const { user } = renderBuilder('/analytics/charts/new', [], { result: RESULT });
      await pickAndRun(user, '2개 컬럼, 3개 행 로드됨');
      await user.click(typeButton(label));

      const { svg, png } = await openMenu(user);
      expect(svg).toHaveAttribute('data-disabled', '');
      expect(png).toHaveAttribute('data-disabled', '');
      fireEvent.click(svg);
      // 늦게 뜨는 토스트까지 보려고 잠깐 기다린 뒤 다운로드 안내가 없음을 확인한다(실행 결과 토스트는 남아 있다)
      await sleep(150);
      expect(screen.queryByText(/파일을 다운로드했습니다/)).not.toBeInTheDocument();
      // 토스트만이 아니라 내보내기 경로 자체가 불리지 않았다
      expect(createObjectURL).not.toHaveBeenCalled();
    });
  }

  it('표 보기에서는 다운로드 메뉴 항목이 꺼진다 (WD-1378)', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: RESULT });
    await pickAndRun(user, '2개 컬럼, 3개 행 로드됨');
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    const { svg } = await openMenu(user);
    expect(svg).toHaveAttribute('data-disabled', '');
  });

  it('누락 컬럼 안내 화면에서는 파일 없이 안내 토스트만 뜬다 (WD-1378)', async () => {
    const chart = createChart({ id: 1, config: { xAxis: 'region', yAxis: ['total'] } });
    const { user } = renderBuilder('/analytics/charts/1', [], { chart, result: RESULT });
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(runButton());
    await screen.findByTestId('chart-missing-columns');

    const { svg } = await openMenu(user);
    await user.click(svg);
    expect(await findToast(NO_CHART_TOAST)).toBeInTheDocument();
    expect(screen.queryByText('파일을 다운로드했습니다.', { exact: false })).not.toBeInTheDocument();
    // 안내 토스트가 뜬 뒤에도 늦게 파일 내보내기가 시작되지 않는다 — 잠시 기다려 확인
    await sleep(150);
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

/**
 * 설명 길이 상한 (WD-520) — e2e/pages/description-length-limit.spec.ts 의 「차트 저장 다이얼로그」 1건을 옮긴 것이다.
 * 저장 대화상자의 설명 입력란이 2,000자에서 잘린다.
 */
describe('차트 저장 대화상자 — 설명 길이 상한 (WD-520)', () => {
  it('설명이 2,000자에서 잘린다', async () => {
    const { user } = renderExisting();
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    await expectCappedAt(user, within(dialog).getByLabelText('설명'));
  });
});

/* 넘긴 SQL(queryId=adhoc) 진입 (WD-1571) — 쿼리 id 가 숫자가 아니면 NaN 쿼리를 만들지 않고, sql 이 있으면 안내와 「쿼리 편집기에서 열기」를 보인다 */
const HANDOFF_NOTICE =
  '이전 화면에서 넘긴 SQL 은 저장된 쿼리가 아니라 여기서 바로 실행할 수 없습니다. 쿼리 편집기에서 열어 저장한 뒤 「차트로 만들기」를 누르세요.';
const HANDOFF_SQL = 'SELECT * FROM region_sales LIMIT 100';
const HANDOFF_ENC = encodeURIComponent(HANDOFF_SQL);

/** 현재 주소를 화면에 표식으로 낸다 — 편집기로 이동했는지 확인용 */
function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="probe">{loc.pathname + loc.search}</div>;
}

function renderHandoff(search: string) {
  return renderScreen(
    <Routes>
      <Route path="/analytics/charts/new" element={<ChartBuilderPage />} />
      <Route path="/analytics/queries/new" element={<LocationProbe />} />
    </Routes>,
    { path: '/analytics/charts/new?' + search, handlers: [...chartBuilderHandlers(), ...analyticsBaseHandlers()] },
  );
}

describe('ChartBuilderPage 넘긴 SQL 안내 (WD-1571)', () => {
  it('queryId=adhoc 와 sql 로 오면 넘긴 SQL 과 안내를 보이고 쿼리 실행은 꺼져 있다', async () => {
    renderHandoff('queryId=adhoc&sql=' + HANDOFF_ENC + '&datasetId=1');
    const box = await screen.findByTestId('chart-sql-handoff');
    expect(box).toHaveTextContent(HANDOFF_NOTICE);
    expect(box).toHaveTextContent(HANDOFF_SQL);
    expect(runButton()).toBeDisabled();
    expect(queryCombobox()).toHaveTextContent('쿼리 선택');
    expect(queryCombobox()).not.toHaveTextContent('NaN');
  });

  it('넘긴 SQL 안내 중 비활성 「쿼리 실행」 툴팁은 편집기에서 저장하라는 사유를 보인다', async () => {
    const { user } = renderHandoff('queryId=adhoc&sql=' + HANDOFF_ENC);
    await screen.findByTestId('chart-sql-handoff');
    const REASON = '넘긴 SQL 은 쿼리 편집기에서 저장한 뒤 실행할 수 있습니다.';
    await user.hover(screen.getByRole('group', { name: '쿼리 실행 — ' + REASON }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(REASON);
  });

  it('「쿼리 편집기에서 열기」는 sql·datasetId 를 실어 쿼리 편집기로 간다', async () => {
    const { user } = renderHandoff('queryId=adhoc&sql=' + HANDOFF_ENC + '&datasetId=1');
    await user.click(await screen.findByRole('button', { name: '쿼리 편집기에서 열기' }));
    expect(await screen.findByTestId('probe')).toHaveTextContent(
      '/analytics/queries/new?datasetId=1&sql=' + HANDOFF_ENC,
    );
  });

  it('queryId=abc 이고 sql 없음 → 쿼리 선택 상태, 안내 없음', async () => {
    renderHandoff('queryId=abc');
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('쿼리 선택'));
    expect(queryCombobox()).not.toHaveTextContent('NaN');
    expect(screen.queryByTestId('chart-sql-handoff')).toBeNull();
  });

  it('queryId=7(숫자) 이고 sql 도 있음 → 쿼리 7 선택, 안내 없음', async () => {
    renderHandoff('queryId=7&sql=' + HANDOFF_ENC);
    await waitFor(() => expect(runButton()).toBeEnabled());
    expect(screen.queryByTestId('chart-sql-handoff')).toBeNull();
  });

  it('sql 이 공백만 → 안내 없음', async () => {
    renderHandoff('queryId=adhoc&sql=' + encodeURIComponent('   '));
    await waitFor(() => expect(queryCombobox()).toHaveTextContent('쿼리 선택'));
    expect(screen.queryByTestId('chart-sql-handoff')).toBeNull();
  });

  it('안내 중 저장 쿼리를 고르면 안내가 사라진다', async () => {
    const { user } = renderHandoff('queryId=adhoc&sql=' + HANDOFF_ENC);
    await screen.findByTestId('chart-sql-handoff');
    await pickQuery(user);
    expect(screen.queryByTestId('chart-sql-handoff')).toBeNull();
  });

  it('datasetId 가 숫자가 아니면 편집기 주소에 붙이지 않는다', async () => {
    const { user } = renderHandoff('queryId=adhoc&sql=' + HANDOFF_ENC + '&datasetId=abc');
    const box = await screen.findByTestId('chart-sql-handoff');
    await user.click(within(box).getByRole('button', { name: '쿼리 편집기에서 열기' }));
    expect(await screen.findByTestId('probe')).toHaveTextContent('/analytics/queries/new?sql=' + HANDOFF_ENC);
    expect(screen.getByTestId('probe').textContent).not.toContain('datasetId');
  });
});

describe('저장 창 제출 버튼의 초점 (WD-1977)', () => {
  it('저장 중에는 disabled 가 아니라 aria-disabled 로 잠겨, 실패한 뒤에도 초점이 「저장」에 남는다', async () => {
    const gate = createGate();
    const put = captureRequests('PUT', '/analytics/charts/1', async () => {
      await gate.promise;
      return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '저장 실패' }, { status: 500 });
    });
    const { user } = renderExisting([put.handler]);
    await screen.findByRole('heading', { name: '테스트 차트' });
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
    const submit = within(dialog).getByRole('button', { name: '저장' });
    act(() => submit.focus());
    await user.keyboard('{Enter}');

    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'true'));
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveFocus();
    // 잠긴 동안 다시 눌러도 두 번째 요청은 없다
    await user.keyboard('{Enter}');

    // 누르고 있는 Enter 의 자동 반복은 버린다
    expect(fireEvent.keyDown(submit, { key: 'Enter', repeat: true })).toBe(false);

    gate.release();
    await findToast('저장 실패');
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled'));
    expect(submit).toHaveFocus();
    expect(put.calls).toHaveLength(1);
  });
});
