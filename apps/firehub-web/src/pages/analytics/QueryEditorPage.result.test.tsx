/**
 * QueryEditorPage 실행 결과 시험(WD-1437) — E2E query-editor·extended·result-announce·stale-result·export-policy·result-virtualization 에서 옮겼다.
 *
 * 범위: 실행 결과 표(NULL·exactValues·0행·DML·잘림)·실행 오류 패널·스크린리더 안내(aria-live)·이전 실행 결과 안내·내보내기 정책.
 * 저장·차트 버튼은 QueryEditorPage.test.tsx 가 맡는다. 실제 다운로드(@platform)·스크롤 기하(@layout)·키 입력(@input)은 E2E 에 남았다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Navigate, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AnalyticsQueryResult } from '@/types/analytics';

import { createQueryResult, createSavedQuery } from '../../../e2e/factories/analytics.factory';
import {
  API,
  captureRequests,
  editEditorSql,
  expectNoRequest,
  expectNoToast,
  findToast,
  mockOffsetSize,
  queryEditorHandlers,
  queryEditorRoutes,
  readEditorSql,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import QueryEditorPage from './QueryEditorPage';

// 결과 표는 가상화라 스크롤 상자 높이가 0 이면 행을 그리지 않는다 — 파일 전체에서 표가 보이는 크기를 준다
let restoreSize: () => void = () => {};
beforeEach(() => {
  restoreSize = mockOffsetSize(800, 600);
});
afterEach(() => {
  restoreSize();
});

/** 실행 응답을 시험이 바꿀 수 있게 하는 ad-hoc 실행 핸들러 — 요청 본문도 기록한다 */
function executeMock(first: { status?: number; body: unknown } | AnalyticsQueryResult) {
  const reply = { current: 'body' in first && !('columns' in first) ? first : { status: 200, body: first } } as { current: { status?: number; body: unknown } };
  const captured = captureRequests('POST', '/analytics/queries/execute', () =>
    HttpResponse.json(reply.current.body as object, { status: reply.current.status ?? 200 }),
  );
  return { ...captured, set: (next: { status?: number; body: unknown } | AnalyticsQueryResult) => {
    reply.current = 'body' in next && !('columns' in next) ? next : { status: 200, body: next };
  } };
}

/** 저장 쿼리 1 번 화면 — 결과 시험의 기본 장면 */
function renderSaved(handlers: Parameters<typeof renderAnalytics>[1]['handlers'] = []) {
  return renderAnalytics(queryEditorRoutes(QueryEditorPage, { list: false }), {
    path: '/analytics/queries/1',
    handlers: [...handlers, ...queryEditorHandlers({ query: createSavedQuery() })],
  });
}

type View = ReturnType<typeof renderSaved>;

/** 저장 쿼리가 그려진 뒤 「실행」을 누른다 */
async function openAndRun(view: View) {
  await screen.findByRole('heading', { level: 1, name: '테스트 쿼리' });
  await runQuery(view);
}
async function runQuery(view: View) {
  await view.user.click(screen.getByRole('button', { name: '실행' }));
}

/** 결과 영역(region) */
const resultRegion = () => screen.getByRole('region', { name: '쿼리 결과' });

describe('실행 결과 표', () => {
  it('실행하면 컬럼 머리·셀·실행 시간이 표시된다', async () => {
    const exec = executeMock(createQueryResult());
    const view = renderSaved([exec.handler]);
    await openAndRun(view);
    for (const name of ['id', 'name', 'value']) expect(await screen.findByRole('columnheader', { name })).toBeVisible();
    expect(screen.getByRole('cell', { name: '항목 1' })).toBeVisible();
    expect(screen.getByRole('cell', { name: '100' })).toBeVisible();
    expect(screen.getAllByText(/42\s*ms/).length).toBeGreaterThan(0);
    // 저장 쿼리의 SQL 로 ad-hoc 실행하며 서버 상한(maxRows)을 싣는다
    expect(exec.calls[0].body).toMatchObject({ sql: 'SELECT * FROM test_table LIMIT 100', maxRows: 1000 });
  });

  it('잘린(truncated) 결과는 「(상위 N행)」 뱃지와 실행 시간을 보인다', async () => {
    const view = renderSaved([
      executeMock(createQueryResult({ rows: [{ id: 1, name: '항목 1', value: 100 }], truncated: true, executionTimeMs: 55 })).handler,
    ]);
    await openAndRun(view);
    expect((await screen.findAllByText(/상위 1행/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/55\s*ms/).length).toBeGreaterThan(0);
  });

  it('컬럼이 없는 SELECT 와 0행 SELECT 는 「결과가 없습니다.」 빈 상태이고 표 머리·내보내기가 없다 (WD-1190)', async () => {
    const exec = executeMock(createQueryResult({ columns: [], rows: [], executionTimeMs: 10 }));
    const view = renderSaved([exec.handler]);
    await openAndRun(view);
    expect(await within(resultRegion()).findByText('결과가 없습니다.')).toBeVisible();
    expect(screen.queryByRole('button', { name: '내보내기' })).not.toBeInTheDocument();
    // 서버가 컬럼명만 내린 0행 SELECT 도 헤더만 있는 빈 표 대신 빈 상태
    exec.set(createQueryResult({ columns: ['seq'], rows: [], totalRows: 0 }));
    await runQuery(view);
    await waitFor(() => expect(document.querySelector('thead')).toBeNull());
    expect(within(resultRegion()).getByText('결과가 없습니다.')).toBeVisible();
  });

  it('비 SELECT 결과는 영향받은 행 수를 보인다', async () => {
    const view = renderSaved([
      executeMock(createQueryResult({ queryType: 'UPDATE', columns: [], rows: [], affectedRows: 5, executionTimeMs: 12 })).handler,
    ]);
    await openAndRun(view);
    // WD-1264: sr-only status 에도 같은 문구가 있어 화면 결과 영역(region)으로 좁힌다
    expect(await within(resultRegion()).findByText(/5개 행이 처리되었습니다/)).toBeVisible();
  });

  it('null 값은 NULL 글자가 아니라 dash(-)로 표시된다 (#13)', async () => {
    const view = renderSaved([
      executeMock(
        createQueryResult({
          rows: [
            { id: 1, name: null, value: 100 },
            { id: 2, name: '항목 2', value: null },
          ],
        }),
      ).handler,
    ]);
    await openAndRun(view);
    expect(await screen.findByText('항목 2')).toBeVisible();
    expect(screen.queryByText('NULL')).not.toBeInTheDocument();
    const dashes = Array.from(document.querySelectorAll('span.italic.text-xs')).filter((n) => n.textContent === '-');
    expect(dashes).toHaveLength(2);
  });

  it('정밀도를 잃는 칸은 exactValues 원문을 보이고 깎인 숫자는 보이지 않는다 (WD-105)', async () => {
    // 실제 서버 JSON 처럼 원문 자릿수 숫자 리터럴을 문자열로 보낸다 — JS 객체로 만들면 시험 코드에서 이미 깎인다
    const body = `{
      "queryType": "SELECT",
      "columns": ["dec", "neg", "big", "arr", "plain"],
      "rows": [
        {"dec": 123456789012.123456, "neg": -987654321098.000001, "big": 9007199254740993,
         "arr": [123456789012.123456, null], "plain": 1.5},
        {"dec": 2.5, "neg": -1, "big": 42, "arr": [1, 2], "plain": null}
      ],
      "affectedRows": 2, "executionTimeMs": 5, "totalRows": 2, "truncated": false, "error": null,
      "exportAllowed": true, "runId": "run-wd105",
      "exactValues": {"0": {"dec": "123456789012.123456", "neg": "-987654321098.000001",
        "big": "9007199254740993", "arr": "[123456789012.123456,null]"}}
    }`;
    const view = renderSaved([
      http.post(`${API}/analytics/queries/execute`, () => new HttpResponse(body, { headers: { 'Content-Type': 'application/json' } })),
    ]);
    await openAndRun(view);
    const table = await screen.findByRole('table');
    for (const exact of ['123456789012.123456', '-987654321098.000001', '9007199254740993', '[123456789012.123456,null]']) {
      const cell = within(table).getByRole('cell', { name: exact });
      expect(cell).toHaveAttribute('title', exact);
    }
    // 브라우저 double 로 깎인 값은 어디에도 보이지 않는다
    for (const truncated of ['123456789012.12346', '-987654321098', '9007199254740992', '[123456789012.12346,null]']) {
      expect(within(table).queryByRole('cell', { name: truncated })).not.toBeInTheDocument();
    }
    // 원문이 없는 칸·행은 기존처럼 rows 값을 그린다(숫자·배열·null)
    for (const plain of ['1.5', '2.5', '42', '[1,2]']) expect(within(table).getByRole('cell', { name: plain })).toBeVisible();
    expect(Array.from(table.querySelectorAll('span.italic.text-xs')).filter((n) => n.textContent === '-')).toHaveLength(1);
  });

  it('1000행 결과는 보이는 행만 그린다 (WD-1283)', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, name: `행${i + 1}`, note: 'a' }));
    const view = renderSaved([executeMock(createQueryResult({ columns: ['id', 'name', 'note'], rows, totalRows: 1000 })).handler]);
    await openAndRun(view);
    expect(await screen.findByRole('columnheader', { name: 'id' })).toBeVisible();
    await waitFor(() => expect(document.querySelectorAll('tbody tr[data-index]').length).toBeGreaterThan(0));
    expect(document.querySelectorAll('tbody tr[data-index]').length).toBeLessThan(100);
  });
});

describe('실행 오류', () => {
  it('실행 오류(200 + error)는 결과 영역에 사유가 보이고 내보내기는 없다', async () => {
    const view = renderSaved([
      executeMock(createQueryResult({ error: 'column "unknown_col" does not exist', rows: [], columns: [] })).handler,
    ]);
    await openAndRun(view);
    expect(await screen.findByText('column "unknown_col" does not exist')).toBeVisible();
    expect(screen.queryByRole('button', { name: '내보내기' })).not.toBeInTheDocument();
  });

  it('SQL 열람 거부(403)는 토스트와 함께 결과 영역의 「쿼리 오류」 패널로 남고 이전 결과 행은 사라진다 (WD-1189)', async () => {
    const denied = '쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.';
    const exec = executeMock(createQueryResult());
    const view = renderSaved([exec.handler]);
    await openAndRun(view);
    expect(await screen.findByRole('cell', { name: '항목 1' })).toBeVisible();

    // 같은 SQL 을 다시 실행했는데 그 사이 열람 권한을 잃은 경우
    exec.set({ status: 403, body: { status: 403, code: 'DATASET_SQL_ACCESS_DENIED', message: denied } });
    await runQuery(view);
    // 거부 토스트가 뜨고(오류 패널과 함께 남는 것이 계약의 절반이다)
    await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).toHaveTextContent(denied));
    // 실패가 결과 영역의 「쿼리 오류」 패널로 남는다 — 토스트가 아니라 영역 안에 같은 문구가 있다
    const region = resultRegion();
    expect(await within(region).findByText('쿼리 오류')).toBeVisible();
    expect(within(region).getByText(denied)).toBeVisible();
    // 이전 실행의 성공 결과 행은 남지 않고, 행·실행 시간 뱃지와 내보내기도 없다
    expect(screen.queryByRole('cell', { name: '항목 1' })).not.toBeInTheDocument();
    expect(screen.queryByText('0ms', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '내보내기' })).not.toBeInTheDocument();
  });
});

describe('실행 결과 안내 — 스크린리더 (WD-1264)', () => {
  /** 성공 안내 문장이 든 status 영역 */
  const successStatus = () => screen.queryAllByRole('status').filter((n) => n.textContent?.includes('쿼리 실행 완료'));

  it('성공 — status 에 요약 문장, 결과 region, 포커스는 결과로 옮겨지지 않는다', async () => {
    const view = renderSaved([executeMock(createQueryResult()).handler]);
    await openAndRun(view);
    await waitFor(() => expect(successStatus()).toHaveLength(1));
    expect(successStatus()[0]).toHaveTextContent(/^쿼리 실행 완료 — 2행, 42ms$/);
    expect(within(resultRegion()).getByRole('columnheader', { name: 'id' })).toBeVisible();
    expect(document.activeElement?.closest('[role="region"][aria-label="쿼리 결과"]')).toBeNull();
  });

  it('0행 — 결과가 없다고 안내한다', async () => {
    const view = renderSaved([executeMock(createQueryResult({ rows: [], totalRows: 0 })).handler]);
    await openAndRun(view);
    await waitFor(() => expect(successStatus()).toHaveLength(1));
    expect(successStatus()[0]).toHaveTextContent(/^쿼리 실행 완료 — 결과가 없습니다\. \(42ms\)$/);
  });

  it('DML — 처리 행 수를 안내한다', async () => {
    const view = renderSaved([executeMock(createQueryResult({ queryType: 'INSERT', columns: [], rows: [], affectedRows: 3 })).handler]);
    await openAndRun(view);
    const status = await waitFor(() => {
      const found = screen.getAllByRole('status').find((n) => n.textContent?.includes('3개 행이 처리되었습니다'));
      expect(found).toBeDefined();
      return found as HTMLElement;
    });
    expect(status).toHaveTextContent(/^3개 행이 처리되었습니다\. \(42ms\)$/);
  });

  it('오류 응답(200 + error) — alert 에 제목과 사유가 담긴다', async () => {
    const view = renderSaved([
      executeMock(createQueryResult({ error: '쿼리가 참조하는 테이블 중 접근할 수 없는 테이블이 있습니다.', rows: [], columns: [] })).handler,
    ]);
    await openAndRun(view);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('쿼리 오류');
    expect(alert).toHaveTextContent('쿼리가 참조하는 테이블 중');
  });

  it('500 응답 — 서버가 준 사유와 함께 alert 로 쿼리 오류가 보인다', async () => {
    const view = renderSaved([executeMock({ status: 500, body: { message: '서버 오류' } }).handler]);
    await openAndRun(view);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('쿼리 오류');
    // 제목만 남으면 실패 이유를 알 수 없다
    expect(alert).toHaveTextContent('서버 오류');
  });

  it('같은 오류로 재실행 — alert 패널이 새로 붙어 다시 안내된다', async () => {
    const view = renderSaved([executeMock(createQueryResult({ error: '문법 오류', rows: [], columns: [] })).handler]);
    await openAndRun(view);
    const first = await screen.findByRole('alert');
    expect(first).toHaveTextContent('문법 오류');
    await runQuery(view);
    // 같은 문장이라도 DOM 노드가 바뀌어야 스크린리더가 새 알림으로 읽는다
    await waitFor(() => expect(first.isConnected).toBe(false));
    expect(await screen.findByRole('alert')).toHaveTextContent('문법 오류');
  });

  it('성공 뒤 오류 — status 에서 성공 문장이 사라진다', async () => {
    const exec = executeMock(createQueryResult());
    const view = renderSaved([exec.handler]);
    await openAndRun(view);
    await waitFor(() => expect(successStatus()).toHaveLength(1));
    exec.set(createQueryResult({ error: '문법 오류', rows: [], columns: [] }));
    await runQuery(view);
    expect(await screen.findByRole('alert')).toHaveTextContent('쿼리 오류');
    await waitFor(() => expect(successStatus()).toHaveLength(0));
  });

  it('같은 결과로 재실행 — 안내 span 이 새로 만들어진다', async () => {
    const view = renderSaved([executeMock(createQueryResult()).handler]);
    await openAndRun(view);
    await waitFor(() => expect(successStatus()).toHaveLength(1));
    const span = successStatus()[0].querySelector('span') as HTMLElement;
    expect(span).toHaveTextContent('쿼리 실행 완료 — 2행, 42ms');
    await runQuery(view);
    await waitFor(() => expect(span.isConnected).toBe(false));
    await waitFor(() => expect(successStatus()).toHaveLength(1));
    expect(successStatus()[0].querySelector('span')).toHaveTextContent('쿼리 실행 완료 — 2행, 42ms');
  });
});

describe('이전 실행 결과 안내 (WD-1535)', () => {
  const ERROR_MESSAGE = '쿼리가 참조하는 테이블 중 열람할 수 없거나 확인할 수 없는 테이블이 있습니다.';
  const BANNER = '이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요';

  /** ?sql= 로 SQL 을 채운 새 쿼리 화면 */
  async function openNew(handlers: Parameters<typeof renderAnalytics>[1]['handlers']) {
    const view = renderAnalytics(queryEditorRoutes(QueryEditorPage, { list: false }), {
      path: `/analytics/queries/new?sql=${encodeURIComponent('SELECT * FROM does_not_exist_xyz')}`,
      handlers: [...(handlers ?? []), ...queryEditorHandlers()],
    });
    await waitFor(async () => expect(await readEditorSql()).toContain('does_not_exist_xyz'));
    return view;
  }

  it('실행 전에는 안내도 결과 영역도 없다', async () => {
    await openNew([]);
    expect(screen.queryByRole('region', { name: '쿼리 결과' })).not.toBeInTheDocument();
    expect(screen.queryByText('이전 실행 결과', { exact: false })).not.toBeInTheDocument();
  });

  it('오류 결과도 SQL 을 바꾸면 안내가 뜨고(실행 시각 포함), 저장해 상세로 이동해도 남는다', async () => {
    let savedSql: string | undefined;
    const post = http.post(`${API}/analytics/queries`, async ({ request }) => {
      savedSql = ((await request.json()) as { sqlText: string }).sqlText;
      return HttpResponse.json(createSavedQuery({ id: 99 }));
    });
    // 저장 뒤 상세 조회는 저장한 SQL 을 그대로 준다 — 편집기가 내용을 갈아끼우지 않게
    const get = http.get(`${API}/analytics/queries/99`, () =>
      HttpResponse.json(createSavedQuery({ id: 99, ...(savedSql === undefined ? {} : { sqlText: savedSql }) })),
    );
    const { user, location } = await openNew([post, get, executeMock(createQueryResult({ error: ERROR_MESSAGE })).handler]);
    await user.click(screen.getByRole('button', { name: '실행' }));
    // 실행 직후: 오류 패널이 남았지만 SQL 은 그대로라 안내가 뜨지 않는다
    expect(await screen.findByText('쿼리 오류')).toBeVisible();
    expect(screen.queryByText('이전 실행 결과', { exact: false })).not.toBeInTheDocument();

    await editEditorSql({ replace: 'SELECT 1 AS n' });
    const banner = await screen.findByText(BANNER, { exact: false });
    expect(banner).toHaveTextContent(/\d{1,2}:\d{2}:\d{2} 실행/);

    // 관계(실행 시점 SQL ≠ 편집 SQL)가 바뀌지 않으므로 저장으로 상세 주소가 되어도 안내가 남는다
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(location()).toMatch(/^\/analytics\/queries\/99/));
    expect(savedSql).toBe('SELECT 1 AS n');
    // location() 은 렌더 전에 바뀐다(WD-1659) — /new 와 /:id 는 다른 Route 라 Editor 가 다시 마운트되므로 상세 화면 h1 을 기다린 뒤 안내 읽기와 단언을 함께 기다린다 (WD-1666)
    await screen.findByRole('heading', { level: 1, name: '테스트 쿼리' });
    await waitFor(() => expect(screen.getByText(BANNER, { exact: false })).toBeVisible());
  });

  it('재실행하면 안내가 사라지고 새 결과가 그려진다', async () => {
    const exec = executeMock(createQueryResult({ error: ERROR_MESSAGE }));
    const { user } = await openNew([exec.handler]);
    await user.click(screen.getByRole('button', { name: '실행' }));
    expect(await screen.findByText('쿼리 오류')).toBeVisible();
    await editEditorSql({ replace: 'SELECT 1 AS n' });
    expect(await screen.findByText(BANNER, { exact: false })).toBeVisible();

    exec.set(createQueryResult());
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(screen.queryByText(BANNER, { exact: false })).not.toBeInTheDocument());
    expect(await screen.findByRole('columnheader', { name: 'id' })).toBeVisible();
  });

  it('목록 「실행」 결과로 진입하면 로드 직후엔 안내가 없고, SQL 을 편집하면 뜬다', async () => {
    const executionResult = createQueryResult({ columns: ['id'], rows: [{ id: 1 }], totalRows: 1 });
    // 목록 「실행」과 같은 방식 — navigate(..., { state: { executionResult } })
    const { user } = renderAnalytics(
      <Routes>
        <Route path="/analytics/queries" element={<Navigate to="/analytics/queries/1" state={{ executionResult }} replace />} />
        <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
      </Routes>,
      { path: '/analytics/queries', handlers: queryEditorHandlers({ query: createSavedQuery() }) },
    );
    expect(await screen.findByRole('columnheader', { name: 'id' })).toBeVisible();
    await screen.findByRole('heading', { level: 1, name: '테스트 쿼리' });
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT * FROM test_table LIMIT 100'));
    expect(screen.queryByText(BANNER, { exact: false })).not.toBeInTheDocument();
    // 이 화면에서 실행한 적이 없어도, 편집본이 실행 SQL 과 다르면 결과가 지금 SQL 의 것이 아님을 알려야 한다
    await editEditorSql({ append: ' ' });
    expect(await screen.findByText(BANNER, { exact: false })).toBeVisible();
    void user;
  });
});

describe('내보내기', () => {
  beforeEach(() => {
    // happy-dom 에는 blob URL·앵커 다운로드·window.confirm 이 없다 — 실제 파일 저장(@platform)은 E2E 가 맡고 여기서는 호출만 막는다
    window.confirm = () => true;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const oneRow = (extra: Partial<AnalyticsQueryResult> = {}) =>
    createQueryResult({ rows: [{ id: 1, name: '항목 1', value: 100 }], columns: ['id', 'name', 'value'], ...extra });
  const exportRun = (runId: string, respond: () => Response = () => new HttpResponse('id,name,value\n1,항목 1,100', { headers: { 'Content-Type': 'text/csv' } })) =>
    captureRequests('POST', `/analytics/queries/runs/${runId}/export`, respond);
  async function openMenuAndPick(view: View, item: string) {
    await view.user.click(await screen.findByRole('button', { name: '내보내기' }));
    await view.user.click(await screen.findByRole('menuitem', { name: item }));
  }

  it('내보내기는 rows 가 아니라 runId 경로로 형식만 보내고 성공 토스트를 띄운다', async () => {
    const exec = executeMock(oneRow({ runId: 'run-1' }));
    const exp = exportRun('run-1');
    const view = renderSaved([exec.handler, exp.handler]);
    await openAndRun(view);
    await openMenuAndPick(view, 'CSV로 내보내기');
    await waitFor(() => expect(exp.calls).toHaveLength(1));
    // 본문은 형식뿐(rows·columnNames 를 싣지 않는다)
    expect(exp.calls[0].body).toEqual({ format: 'CSV' });
    expect(await findToast('파일이 다운로드되었습니다.')).toBeVisible();
  });

  it('내보내기 메뉴에 CSV 와 Excel 이 있다', async () => {
    const view = renderSaved([executeMock(oneRow()).handler]);
    await openAndRun(view);
    await view.user.click(await screen.findByRole('button', { name: '내보내기' }));
    expect(await screen.findByRole('menuitem', { name: 'Excel로 내보내기' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'CSV로 내보내기' })).toBeVisible();
  });

  it('잘린 결과 — 확인 창(제한 안내)에서 취소하면 내보내기 API 를 부르지 않는다 (#658)', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const exp = exportRun('run-test-1');
    const view = renderSaved([executeMock(oneRow({ truncated: true })).handler, exp.handler]);
    await openAndRun(view);
    await openMenuAndPick(view, 'CSV로 내보내기');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain('제한되어 있어');
    await expectNoRequest(exp.calls);
  });

  it('잘린 결과 — 확인하면 내보내되 잘림 경고 토스트가 뜬다 (#658)', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const exp = exportRun('run-test-1');
    const view = renderSaved([executeMock(oneRow({ truncated: true })).handler, exp.handler]);
    await openAndRun(view);
    await openMenuAndPick(view, 'CSV로 내보내기');
    await waitFor(() => expect(exp.calls).toHaveLength(1));
    expect(await findToast(/상위 1행만 내보내졌습니다/)).toBeVisible();
  });

  it('잘리지 않은 정상 결과는 확인 없이 바로 내보내지고 일반 성공 토스트가 뜬다 (#658)', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const exp = exportRun('run-test-1');
    const view = renderSaved([executeMock(oneRow()).handler, exp.handler]);
    await openAndRun(view);
    await openMenuAndPick(view, 'CSV로 내보내기');
    await waitFor(() => expect(exp.calls).toHaveLength(1));
    expect(confirm).not.toHaveBeenCalled();
    expect(await findToast('파일이 다운로드되었습니다.')).toBeVisible();
  });

  it('실행 기록이 만료·없음(404 QUERY_RUN_NOT_FOUND)이면 서버 문구를 보인다', async () => {
    const message = '실행 기록을 찾을 수 없습니다. 쿼리를 다시 실행한 뒤 내보내세요.';
    // blob 요청의 오류 본문은 Blob 으로 온다 — 비동기로 풀어 서버 message 를 보여야 한다
    const exp = exportRun('run-4', () =>
      HttpResponse.json({ status: 404, code: 'QUERY_RUN_NOT_FOUND', message }, { status: 404 }),
    );
    const view = renderSaved([executeMock(oneRow({ runId: 'run-4' })).handler, exp.handler]);
    await openAndRun(view);
    await openMenuAndPick(view, 'CSV로 내보내기');
    expect(await findToast(message)).toBeVisible();
  });
});

describe('내보내기 정책 — 쿼리 편집기 (S4)', () => {
  const BLOCKED = '보안 등급 정책상 이 데이터는 내보낼 수 없습니다.';
  const RUN_MISSING = '실행 기록이 없습니다. 쿼리를 다시 실행한 뒤 내보내세요.';
  const RESULT = createQueryResult({ columns: ['v'], rows: [{ v: 'x' }], totalRows: 1 });

  it('exportAllowed=false 면 내보내기는 비활성 + 정책 툴팁이다', async () => {
    const view = renderSaved([executeMock({ ...RESULT, exportAllowed: false, runId: 'run-2' }).handler]);
    await openAndRun(view);
    expect(await screen.findByRole('button', { name: '내보내기' })).toBeDisabled();
    // 래퍼 접근 이름 = '동작 이름 — 사유'(스크린리더가 무엇이 막혔는지 먼저 듣는다)
    await view.user.hover(screen.getByRole('group', { name: `내보내기 — ${BLOCKED}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(BLOCKED);
  });

  it('exportAllowed 가 없으면(구버전 응답) 비활성 — fail-closed', async () => {
    const view = renderSaved([executeMock({ ...RESULT, exportAllowed: undefined, runId: 'run-3' } as unknown as AnalyticsQueryResult).handler]);
    await openAndRun(view);
    expect(await screen.findByRole('button', { name: '내보내기' })).toBeDisabled();
  });

  it('runId 가 없는 결과(구버전 응답)는 내보내기 비활성 + 다시 실행 안내', async () => {
    // 목록 「실행」으로 온 결과와 같은 경로 — navigate state 로 결과를 넘긴다
    const executionResult = { ...RESULT, exportAllowed: true, runId: null };
    const { user } = renderAnalytics(
      <Routes>
        <Route path="/analytics/queries" element={<Navigate to="/analytics/queries/1" state={{ executionResult }} replace />} />
        <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
      </Routes>,
      { path: '/analytics/queries', handlers: queryEditorHandlers({ query: createSavedQuery() }) },
    );
    expect(await screen.findByRole('button', { name: '내보내기' })).toBeDisabled();
    await user.hover(screen.getByRole('group', { name: `내보내기 — ${RUN_MISSING}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(RUN_MISSING);
    await expectNoToast();
  });
});
