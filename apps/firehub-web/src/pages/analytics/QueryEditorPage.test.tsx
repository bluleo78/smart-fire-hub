/**
 * QueryEditorPage 화면 시험(WD-1437) — E2E query-editor·extended·save-name-hint·save-error-alert·edit-conflict·tibero-schema·chart-button 에서 옮겼다.
 *
 * 범위: 화면 뼈대(제목·툴바·스키마 패널·오류 화면)와 저장 대화상자(payload·이름 안내·저장 오류·충돌), 방언별 삽입, 「차트로 만들기」 막기.
 * 실행 결과·내보내기·알림은 QueryEditorPage.result.test.tsx, 폴더 칸 세부는 .folder.test.tsx 가 맡는다.
 * SQL 은 저장 쿼리의 sqlText 나 ?sql= 로 채운다. 편집은 CodeMirror 변경(transaction)을 직접 보내는 editEditorSql 로 흉내 낸다 —
 * 실제 키 입력·키맵은 happy-dom 에서 믿을 수 없어 E2E(@input)에 남겼다.
 */
import { undo } from '@codemirror/commands';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { type ReactNode, useContext, useEffect, useMemo } from 'react';
import {
  Link,
  Navigate,
  type NavigateFunction,
  Route,
  Routes,
  UNSAFE_NavigationContext as NavigationContext,
  useNavigate,
} from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { MAX_DESCRIPTION_LENGTH } from '@/lib/validations/description';
import { holdNextGet, releaseAndProcess, releaseHeldReload, reloadThenDismiss, reloadWithNewerFetch } from '@/test/heldReload';
import { server as mswServer } from '@/test/msw/server';
import { expectCappedAt, sleep } from '@/test/screenAssertions';
import type { SavedQuery, UpdateSavedQueryRequest } from '@/types/analytics';

import { createQueryResult, createSavedQuery, createSchemaInfo } from '../../../e2e/factories/analytics.factory';
import { errorResponse } from '../commonTest.test-helpers';
import {
  API,
  captureRequests,
  createGate,
  editEditorSql,
  expectNoRequest,
  expectNoToast,
  findEditorView,
  findToast,
  queryEditorHandlers,
  queryEditorRoutes,
  readEditorSql,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import QueryEditorPage from './QueryEditorPage';

/** 새 쿼리 화면 — sql 을 주면 ?sql= 로 편집기를 채운다 */
function renderNew(opts: { sql?: string; handlers?: Parameters<typeof renderAnalytics>[1]['handlers']; schema?: ReturnType<typeof createSchemaInfo> } = {}) {
  const query = opts.sql === undefined ? '' : `?sql=${encodeURIComponent(opts.sql)}`;
  return renderAnalytics(queryEditorRoutes(QueryEditorPage), {
    path: `/analytics/queries/new${query}`,
    handlers: [...(opts.handlers ?? []), ...queryEditorHandlers({ schema: opts.schema })],
  });
}

/** 저장 쿼리 화면 — query 의 상세를 돌려준다(id 는 query.id) */
function renderSaved(query: SavedQuery, extra: Parameters<typeof renderAnalytics>[1]['handlers'] = [], schema?: ReturnType<typeof createSchemaInfo>) {
  return renderAnalytics(queryEditorRoutes(QueryEditorPage), {
    path: `/analytics/queries/${query.id}`,
    handlers: [...extra, ...queryEditorHandlers({ query, schema })],
  });
}

/** 저장된 쿼리가 화면에 그려질 때까지 기다린다 */
async function findTitle(name = '테스트 쿼리') {
  return screen.findByRole('heading', { level: 1, name });
}

/** 툴바 「저장」 버튼(정확히 같은 이름) */
const toolbarSave = () => screen.getByRole('button', { name: '저장' });

/** 편집하는 사이 지워진 쿼리(WD-2063) — 기준 버전을 실은 첫 저장은 충돌(409), 덮어쓰기(기준 버전 없음)와 다시 불러오기는 404 */
const GONE = '쿼리를 찾을 수 없습니다.';
const conflictThenGonePut = http.put(`${API}/analytics/queries/1`, async ({ request }) =>
  'expectedUpdatedAt' in ((await request.json()) as object)
    ? errorResponse(409, '충돌', 'EDIT_CONFLICT')
    : errorResponse(404, GONE),
);
const goneGet = http.get(`${API}/analytics/queries/1`, () => errorResponse(404, GONE));

describe('주소 sql 파라미터 (WD-1571)', () => {
  it('리터럴 % 가 든 sql 을 두 번 디코드하지 않고 편집기에 그대로 채운다', async () => {
    const sql = "SELECT * FROM t WHERE name LIKE '%seoul%' AND code = '%20'";
    renderNew({ sql });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    expect(await readEditorSql()).toBe(sql);
  });
});

describe('화면 뼈대', () => {
  it('새 쿼리 화면 — h1 하나(새 쿼리)·저장·실행 버튼, SQL 이 비면 실행은 꺼져 있고 차트 버튼은 없다', async () => {
    renderNew();
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(h1).toHaveTextContent('새 쿼리');
    expect(toolbarSave()).toBeVisible();
    expect(screen.getByRole('button', { name: '실행' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '차트로 만들기' })).not.toBeInTheDocument();
  });

  it('SQL 편집 칸은 이름 있는 멀티라인 textbox 로 노출된다 (WD-420)', async () => {
    renderNew();
    const editor = await screen.findByRole('textbox', { name: 'SQL 쿼리 편집' });
    expect(editor).toHaveAttribute('aria-multiline', 'true');
  });

  it('저장 쿼리 화면 — 이름이 h1 하나로 나오고 SQL 이 편집기에 채워지며 실행이 켜진다 (#433)', async () => {
    renderSaved(createSavedQuery());
    expect(await findTitle()).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT * FROM test_table LIMIT 100'));
    expect(toolbarSave()).toBeVisible();
    expect(screen.getByRole('button', { name: '실행' })).toBeEnabled();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  it('스키마 탐색기에 「테이블 목록」과 스키마의 테이블이 나오고, 테이블을 누르면 컬럼이 펼쳐진다', async () => {
    const { user } = renderSaved(createSavedQuery());
    await findTitle();
    const panel = screen.getByTestId('query-schema-panel');
    expect(within(panel).getByText('테이블 목록')).toBeVisible();
    expect(within(panel).getByRole('button', { name: 'test_table' })).toBeVisible();
    expect(within(panel).getByRole('button', { name: 'another_table' })).toBeVisible();
    await user.click(within(panel).getByRole('button', { name: 'test_table' }));
    expect(within(panel).getByText('ID')).toBeVisible();
    expect(within(panel).getByText('이름')).toBeVisible();
  });

  it('「테이블 숨기기」를 누르면 「테이블 보기」로 바뀌고 다시 누르면 돌아온다', async () => {
    const { user } = renderSaved(createSavedQuery());
    await findTitle();
    await user.click(screen.getByRole('button', { name: '테이블 숨기기' }));
    await user.click(await screen.findByRole('button', { name: '테이블 보기' }));
    expect(await screen.findByRole('button', { name: '테이블 숨기기' })).toBeVisible();
  });

  it('공유 쿼리에는 「공유됨」 뱃지, 폴더가 있는 쿼리에는 폴더 뱃지가 툴바에 나온다', async () => {
    renderSaved(createSavedQuery({ isShared: true, folder: '업무용' }));
    await findTitle();
    const badges = Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
    expect(badges).toContain('공유됨');
    expect(badges).toContain('업무용');
  });

  it('공백만 있는 옛 폴더 쿼리는 뱃지가 없고 저장 창 폴더 칸은 안내 문구다 (WD-889)', async () => {
    const { user } = renderSaved(createSavedQuery({ folder: '   ' }));
    await findTitle();
    expect(document.querySelectorAll('[data-slot="badge"]')).toHaveLength(0);
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('combobox', { name: '폴더' })).toHaveTextContent('폴더 선택 (선택사항)');
  });

  it('존재하지 않는 쿼리(404)는 오류 안내와 「목록으로」만 보이고, 누르면 목록으로 간다 (#21)', async () => {
    const { user, location } = renderAnalytics(queryEditorRoutes(QueryEditorPage), {
      path: '/analytics/queries/99999',
      handlers: [
        http.get(`${API}/analytics/queries/99999`, () => HttpResponse.json({ message: 'Not found' }, { status: 404 })),
        ...queryEditorHandlers(),
      ],
    });
    expect(await screen.findByText('쿼리를 찾을 수 없습니다.')).toBeVisible();
    // 빈 편집기(새 쿼리)로 떨어지지 않는다
    expect(screen.queryByText('새 쿼리')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    expect(await screen.findByText('쿼리 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/queries');
  });

  it('변경이 없으면 「목록으로 돌아가기」가 확인 창 없이 목록으로 보낸다 (#57)', async () => {
    const { user, location } = renderSaved(createSavedQuery());
    await findTitle();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByText('쿼리 목록 화면')).toBeVisible();
    expect(location()).toBe('/analytics/queries');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(쿼리 목록 자리표시)을 위에서 먼저 기다렸으니 부재는 바로 본다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('저장 대화상자 — 저장·수정 payload', () => {
  it('새 쿼리 — 제목 「새 쿼리」·설명 「만듭니다」·제출 「만들기」이고, 이름·공유를 바꿔 만들면 POST payload 에 실린다 (WD-1357)', async () => {
    const post = captureRequests('POST', '/analytics/queries', () => createSavedQuery({ id: 99, name: '내 새 쿼리' }));
    const { user } = renderNew({
      sql: 'SELECT 1',
      handlers: [post.handler, http.get(`${API}/analytics/queries/99`, () => HttpResponse.json(createSavedQuery({ id: 99, name: '내 새 쿼리', sqlText: 'SELECT 1' })))],
    });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 쿼리' });
    expect(within(dialog).getByText('쿼리 이름과 설정을 입력하여 만듭니다.')).toBeInTheDocument();
    const name = within(dialog).getByRole('textbox', { name: '이름' });
    await user.clear(name);
    await user.type(name, '내 새 쿼리');
    await user.click(within(dialog).getByRole('switch', { name: '공유 쿼리' }));
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '내 새 쿼리', isShared: true, sqlText: 'SELECT 1' });
  });

  it('기존 쿼리 — 제목 「쿼리 수정」·제출 「저장」이고, 이름을 바꿔 저장하면 PUT payload 에 실린다 (WD-1357)', async () => {
    const put = captureRequests('PUT', '/analytics/queries/1', () => createSavedQuery({ name: '수정된 쿼리' }));
    const { user } = renderSaved(createSavedQuery(), [put.handler]);
    await findTitle();
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '쿼리 수정' });
    expect(within(dialog).getByText('쿼리 설정을 수정하여 저장합니다.')).toBeInTheDocument();
    const name = within(dialog).getByRole('textbox', { name: '이름' });
    expect(name).toHaveValue('테스트 쿼리');
    await user.clear(name);
    await user.type(name, '수정된 쿼리');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '수정된 쿼리' });
  });

  it('설명을 지우고 「폴더 없음」으로 옮기면 빈 문자열로 전송된다 (WD-197)', async () => {
    const put = captureRequests('PUT', '/analytics/queries/1', () => createSavedQuery({ description: null, folder: null }));
    const { user } = renderSaved(createSavedQuery({ folder: '보고서' }), [
      put.handler,
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['보고서'])),
    ]);
    await findTitle();
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    const desc = within(dialog).getByLabelText('설명');
    expect(desc).toHaveValue('테스트용 저장 쿼리');
    await user.clear(desc);
    await user.click(within(dialog).getByRole('combobox', { name: '폴더' }));
    await user.click(await screen.findByRole('option', { name: '폴더 없음' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ description: '', folder: '' });
  });

  it('폴더 목록에서 고른 폴더가 만들기 payload 에 실린다', async () => {
    const post = captureRequests('POST', '/analytics/queries', () => createSavedQuery({ id: 50, folder: '업무용' }));
    const { user } = renderNew({
      sql: 'SELECT 1',
      handlers: [
        post.handler,
        http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['업무용', '분석용', '공유'])),
        http.get(`${API}/analytics/queries/50`, () => HttpResponse.json(createSavedQuery({ id: 50, folder: '업무용', sqlText: 'SELECT 1' }))),
      ],
    });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: '폴더' }));
    expect(await screen.findByRole('option', { name: '분석용' })).toBeVisible();
    await user.click(screen.getByRole('option', { name: '업무용' }));
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ folder: '업무용' });
  });

  it('폴더 목록에 빈 폴더가 섞여 와도 폴더 칸이 열리고 선택지는 「폴더 없음」과 「운영」뿐이다 (WD-889)', async () => {
    const { user } = renderNew({
      sql: 'SELECT 1',
      handlers: [http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['', '  ', '\u200B', '운영']))],
    });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: '폴더' }));
    expect(await screen.findByRole('option', { name: '운영' })).toBeVisible();
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
  });

  it('Cf 문자만 있는 옛 폴더 쿼리를 저장하면 folder 를 빈 값으로 보내 400 이 나지 않는다 (WD-1103)', async () => {
    const put = captureRequests('PUT', '/analytics/queries/1', () => createSavedQuery({ folder: null }));
    const { user } = renderSaved(createSavedQuery({ folder: '\u200B' }), [put.handler]);
    await findTitle();
    expect(document.querySelectorAll('[data-slot="badge"]')).toHaveLength(0);
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('combobox', { name: '폴더' })).toHaveTextContent('폴더 선택 (선택사항)');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ folder: '' });
  });

  it('취소를 누르면 저장 창이 닫힌다', async () => {
    const { user } = renderNew();
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('저장 대화상자 — 이름 칸 안내 (WD-828)', () => {
  const HINT = '이름을 입력하면 만들 수 있습니다.';

  it('새 쿼리 — 이름이 비거나 공백·폭 없는 문자뿐이면 안내가 보이고 칸에 이어지며 만들기가 꺼진다, 이름을 넣으면 사라진다', async () => {
    const { user } = renderNew({ sql: 'SELECT 1' });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 쿼리' });
    const input = within(dialog).getByRole('textbox', { name: '이름' });
    const create = within(dialog).getByRole('button', { name: '만들기' });
    const hint = () => dialog.querySelector('#query-name-hint');

    for (const blank of ['', '   ', '\u200B']) {
      await user.clear(input);
      if (blank) await user.paste(blank);
      expect(hint()).toHaveTextContent(HINT);
      expect(input.getAttribute('aria-describedby')).toMatch(/query-name-hint/);
      expect(create).toBeDisabled();
    }
    await user.clear(input);
    await user.type(input, '새 이름');
    expect(hint()).toBeNull();
    expect(input.getAttribute('aria-describedby') ?? '').not.toMatch(/query-name-hint/);
    expect(create).toBeEnabled();
  });

  it('기존 쿼리 — 이름을 비우면 「저장할 수 있습니다」 안내가 보인다', async () => {
    const { user } = renderSaved(createSavedQuery());
    await findTitle();
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '쿼리 수정' });
    await user.clear(within(dialog).getByRole('textbox', { name: '이름' }));
    expect(dialog.querySelector('#query-name-hint')).toHaveTextContent('이름을 입력하면 저장할 수 있습니다.');
  });

  it('중복 이름 409 — 안내 대신 오류만 보이고 칸이 invalid 로 이어진다', async () => {
    const post = captureRequests('POST', '/analytics/queries', () =>
      HttpResponse.json(
        { status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 쿼리 이름입니다. 다른 이름을 입력하세요.' },
        { status: 409 },
      ),
    );
    const { user } = renderNew({ sql: 'SELECT 1', handlers: [post.handler] });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 쿼리' });
    const input = within(dialog).getByRole('textbox', { name: '이름' });
    await user.clear(input);
    await user.type(input, '겹치는 이름');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(dialog.querySelector('#query-name-error')).not.toBeNull());
    expect(dialog.querySelector('#query-name-hint')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toMatch(/query-name-error/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('저장 대화상자 — 저장 오류 role=alert (WD-1370)', () => {
  /** 새 쿼리 화면에서 저장 창을 열고 「만들기」를 누른다 */
  async function createFrom(sql: string | undefined, handlers: Parameters<typeof renderAnalytics>[1]['handlers'] = []) {
    const view = renderNew({ sql, handlers });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await view.user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 쿼리' });
    return { ...view, dialog, create: () => view.user.click(within(dialog).getByRole('button', { name: '만들기' })) };
  }

  it('SQL 을 비운 채 만들기 — 인라인 오류가 alert 하나로 안내되고 요청은 나가지 않는다', async () => {
    const post = captureRequests('POST', '/analytics/queries');
    const { dialog, create } = await createFrom(undefined, [post.handler]);
    await create();
    const alert = await within(dialog).findByRole('alert');
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    expect(alert).toHaveTextContent('SQL을 입력해야 저장할 수 있습니다.');
    expect(dialog).toBeVisible();
    await expectNoRequest(post.calls);
  });

  it('서버 저장 실패(500)도 alert 하나로 안내되고 payload 에 SQL 이 실리며 같은 문구의 토스트는 없다', async () => {
    const post = captureRequests('POST', '/analytics/queries', () =>
      HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '저장 중 서버 오류가 발생했습니다.' }, { status: 500 }),
    );
    const { dialog, create } = await createFrom('SELECT 1', [post.handler]);
    await create();
    const alert = await within(dialog).findByRole('alert');
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    expect(alert).toHaveTextContent('저장 중 서버 오류가 발생했습니다.');
    expect(post.calls).toHaveLength(1);
    expect(post.calls[0].body).toMatchObject({ sqlText: 'SELECT 1' });
    await expectNoToast();
    expect(screen.getAllByText('저장 중 서버 오류가 발생했습니다.')).toHaveLength(1);
  });

  it('이름 중복 409 는 이름 칸 alert 하나만 보이고 저장 오류 alert 이 겹치지 않는다', async () => {
    const post = captureRequests('POST', '/analytics/queries', () =>
      HttpResponse.json({ status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 쿼리 이름입니다.' }, { status: 409 }),
    );
    const { dialog, create } = await createFrom('SELECT 1', [post.handler]);
    await create();
    await within(dialog).findByRole('alert');
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('이미 있는 쿼리 이름입니다.');
    expect(post.calls[0].body).toMatchObject({ sqlText: 'SELECT 1' });
  });

  it('빈 SQL 로 「만들기」를 다시 눌러도 alert 노드가 새로 만들어져 두 번째 실패도 읽힌다', async () => {
    const { dialog, create } = await createFrom(undefined);
    await create();
    const first = await within(dialog).findByRole('alert');
    await create();
    // 같은 문구라도 노드가 바뀌어야 스크린리더가 다시 읽는다 — 첫 노드는 떨어지고 새 alert 가 하나 있다
    await waitFor(() => expect(first.isConnected).toBe(false));
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('SQL을 입력해야 저장할 수 있습니다.');
  });
});

/** 버전을 가진 가짜 쿼리 서버 — PUT 의 기준 버전이 다르면 409 EDIT_CONFLICT, 같거나 없으면 반영하고 버전을 올린다 */
const V1 = '2026-10-30T10:00:00.123456';
function versionedQueryServer() {
  let version = V1;
  let seq = 1;
  let description = 'base-desc';
  let sqlText = 'SELECT 1 AS base_col';
  const puts: UpdateSavedQueryRequest[] = [];
  const detail = () => createSavedQuery({ id: 1, description, sqlText, updatedAt: version });
  const handlers = [
    http.get(`${API}/analytics/queries/1`, () => HttpResponse.json(detail())),
    http.put(`${API}/analytics/queries/1`, async ({ request }) => {
      const body = (await request.json()) as UpdateSavedQueryRequest;
      puts.push(body);
      if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
        return HttpResponse.json(
          { status: 409, code: 'EDIT_CONFLICT', message: '이 쿼리는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
          { status: 409 },
        );
      }
      description = body.description ?? description;
      sqlText = body.sqlText ?? sqlText;
      seq += 1;
      version = `2026-10-30T10:00:0${seq}.111111`;
      return HttpResponse.json(detail());
    }),
  ];
  /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 내용(설명·SQL)과 버전이 바뀐다 */
  const otherTabSaves = (desc: string, sql: string) => {
    description = desc;
    sqlText = sql;
    seq += 1;
    version = `2026-10-30T10:00:0${seq}.654321`;
  };
  return { handlers, puts, otherTabSaves, version: () => version, description: () => description };
}

/** 편집 충돌 안내 창 */
const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

describe('동시 편집 충돌 (WD-364)', () => {
  // 충돌 창이 떠 있으면 저장 창은 aria-hidden 이라 role 조회에 안 잡힌다 — 마크업으로 직접 찾는다
  const saveDialog = () => document.querySelector<HTMLElement>('[role="dialog"]') as HTMLElement;

  async function open(server: ReturnType<typeof versionedQueryServer>) {
    const view = renderAnalytics(queryEditorRoutes(QueryEditorPage), {
      path: '/analytics/queries/1',
      handlers: [...server.handlers, ...queryEditorHandlers()],
    });
    await findTitle();
    await waitFor(async () => expect(await readEditorSql()).toContain('base_col'));
    return view;
  }
  async function openSaveAndEdit(user: Awaited<ReturnType<typeof open>>['user'], value: string) {
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '쿼리 수정' });
    const desc = within(dialog).getByLabelText('설명');
    await user.clear(desc);
    await user.type(desc, value);
  }
  const submit = (user: Awaited<ReturnType<typeof open>>['user']) =>
    user.click(within(saveDialog()).getByRole('button', { name: '저장' }));

  it('저장 요청이 상세의 updatedAt 을 그대로 싣고, 응답의 새 버전으로 이어 저장해도 충돌하지 않는다', async () => {
    const server = versionedQueryServer();
    const { user } = await open(server);
    await openSaveAndEdit(user, 'first');
    await submit(user);
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const afterFirst = server.version();
    await openSaveAndEdit(user, 'second');
    await submit(user);
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.description()).toBe('second');
  });

  it('다른 탭이 먼저 저장했으면 충돌 창이 뜨고(인라인 오류 없음), 「내 변경으로 덮어쓰기」는 같은 내용을 기준 버전 없이 다시 보낸다', async () => {
    const server = versionedQueryServer();
    const { user } = await open(server);
    await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await submit(user);

    const conflict = await conflictDialog();
    expect(conflict).toHaveTextContent('이 쿼리는 편집을 시작한 뒤 다른 사용자 또는 다른 탭에서 변경되었습니다');
    // 충돌은 저장 창의 인라인 오류로 띄우지 않는다
    expect(within(saveDialog()).queryByText('다른 곳에서 변경되었습니다')).not.toBeInTheDocument();
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.description()).toBe('other-tab');

    await user.click(within(conflict).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    // 기준 버전만 빠지고 나머지는 첫 저장과 같다
    expect(server.puts[1]).toEqual({ ...server.puts[0], expectedUpdatedAt: undefined });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await findToast('쿼리가 수정되었습니다.')).toBeVisible();
    expect(server.description()).toBe('mine');
  });

  it('「다시 불러오기」는 내 변경을 버리고 편집기·저장 창을 최신 내용으로 바꾸며, 이어 저장하면 최신 버전을 기준으로 보낸다', async () => {
    const server = versionedQueryServer();
    const { user } = await open(server);
    await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await submit(user);
    const conflict = await conflictDialog();

    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // 편집기 SQL 도 최신 서버 내용이다
    await waitFor(async () => expect(await readEditorSql()).toContain('other_col'));
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '쿼리 수정' });
    await waitFor(() => expect(within(dialog).getByLabelText('설명')).toHaveValue('other-tab'));

    const latest = server.version();
    const desc = within(dialog).getByLabelText('설명');
    await user.clear(desc);
    await user.type(desc, 'after-reload');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    expect(server.puts[1].sqlText).toBe('SELECT 2 AS other_col');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(server.description()).toBe('after-reload');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦은 응답이 편집기·입력·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = versionedQueryServer();
    const { user } = await open(server);
    await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await submit(user);
    const conflict = await conflictDialog();

    const held = await reloadThenDismiss(user, conflict, `${API}/analytics/queries/1`);

    const desc = within(saveDialog()).getByLabelText('설명');
    await user.clear(desc);
    await user.type(desc, 'after-close');
    await submit(user);
    await conflictDialog();
    await releaseHeldReload(held.release);

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(within(saveDialog()).getByLabelText('설명')).toHaveValue('after-close');
    // 고치지 않은 편집기 SQL 도 옛 값 그대로다
    expect(await readEditorSql()).toContain('base_col');
  });

  it('「다시 불러오기」 중 더 새 조회가 있었으면 그것까지 읽은 뒤 창을 닫아, 닫은 뒤 친 SQL 이 남는다 (WD-1740)', async () => {
    const server = versionedQueryServer();
    const { user, queryClient } = await open(server);
    await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await submit(user);
    const conflict = await conflictDialog();
    await reloadWithNewerFetch(user, conflict, `${API}/analytics/queries/1`, async () => {
      // 그사이 또 저장됐고 화면의 조회도 새로 돌았다
      server.otherTabSaves('third', 'SELECT 3 AS third_col');
      await queryClient.invalidateQueries({ queryKey: ['analytics', 'queries', 1], exact: true });
    });
    await waitFor(async () => expect(await readEditorSql()).toContain('third_col'));

    await editEditorSql({ append: ' -- typed' });
    await sleep(50);
    expect(await readEditorSql()).toBe('SELECT 3 AS third_col -- typed');
  });

  it('코드 없는 409(공유 쿼리 SQL 보호)는 충돌 창이 아니라 오류로 안내한다', async () => {
    const server = versionedQueryServer();
    const message = "공유 쿼리의 SQL은 수정할 수 없습니다. '복제' 후 수정하세요.";
    const shared = http.put(`${API}/analytics/queries/1`, () => HttpResponse.json({ status: 409, message }, { status: 409 }));
    const { user } = await (async () => {
      const view = renderAnalytics(queryEditorRoutes(QueryEditorPage), {
        path: '/analytics/queries/1',
        handlers: [shared, ...server.handlers, ...queryEditorHandlers()],
      });
      await findTitle();
      return view;
    })();
    await openSaveAndEdit(user, 'mine');
    await submit(user);
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each([
    ['500 (WD-1370)', { status: 500, error: 'Internal Server Error', message: '덮어쓰는 중 서버 오류가 발생했습니다.' }],
    ['이름 중복 (WD-1761)', { status: 409, code: 'DUPLICATE_NAME', message: '이미 있는 이름' }],
  ])('충돌 → 덮어쓰기가 실패하면 충돌 창이 열린 채 토스트로 안내된다 — %s', async (_, failure) => {
    const puts: Array<Record<string, unknown>> = [];
    const put = http.put(`${API}/analytics/queries/1`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      puts.push(body);
      // 기준 버전을 실은 첫 저장은 충돌, 덮어쓰기(기준 버전 없음)는 failure
      return 'expectedUpdatedAt' in body
        ? HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 })
        : HttpResponse.json(failure, { status: failure.status });
    });
    const { user } = renderSaved(createSavedQuery(), [put]);
    await findTitle();
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '쿼리 수정' });
    const desc = within(dialog).getByLabelText('설명');
    await user.clear(desc);
    await user.type(desc, '바뀐 설명');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await conflictDialog();
    await user.click(within(conflict).getByRole('button', { name: /덮어쓰기/ }));

    // 충돌 창은 열린 채, 저장 창(aria-hidden)이 아닌 토스트로 오류가 보인다
    await waitFor(() =>
      expect(document.querySelector('[data-sonner-toast]')).toHaveTextContent(failure.message),
    );
    expect(screen.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' })).toBeVisible();
    expect(puts).toHaveLength(2);
    expect(puts[0]).toHaveProperty('expectedUpdatedAt');
    expect(puts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(puts[1]).toMatchObject({ description: '바뀐 설명' });
  });

  it('덮어쓰기가 404(이미 삭제됨)면 충돌 창이 닫히고 삭제 안내와 입력만 남는다 (WD-2063)', async () => {
    const server = versionedQueryServer();
    const { user } = await open({ ...server, handlers: [conflictThenGonePut, ...server.handlers] });
    await openSaveAndEdit(user, 'mine');
    await submit(user);
    await user.click(within(await conflictDialog()).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).toHaveTextContent(GONE));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    const dialog = screen.getByRole('dialog', { name: '쿼리 수정' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(GONE);
    expect(within(dialog).getByLabelText('설명')).toHaveValue('mine');
  });

  it('「다시 불러오기」가 404 면 충돌 창이 닫히고 입력이 남는다 (WD-2063)', async () => {
    const server = versionedQueryServer();
    const { user } = await open(server);
    await openSaveAndEdit(user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await submit(user);
    const conflict = await conflictDialog();

    mswServer.use(goneGet);
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).toHaveTextContent(GONE));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    const dialog = screen.getByRole('dialog', { name: '쿼리 수정' });
    expect(within(dialog).getByLabelText('설명')).toHaveValue('mine');
  });
});

describe('방언별 삽입 (WD-76)', () => {
  const schemaTable = {
    tableName: 'orders',
    datasetName: '주문',
    datasetId: 1,
    columns: [{ columnName: 'region', dataType: 'VARCHAR', displayName: '지역' }],
  };
  const tibero = { tables: [schemaTable], dialect: 'TIBERO', schema: 'genia_t5' } as unknown as ReturnType<typeof createSchemaInfo>;
  const postgres = { tables: [schemaTable] } as ReturnType<typeof createSchemaInfo>;
  const mysql = { tables: [schemaTable], dialect: 'MYSQL' } as unknown as ReturnType<typeof createSchemaInfo>;

  async function open(schema: ReturnType<typeof createSchemaInfo>) {
    const view = renderNew({ schema });
    await screen.findByRole('button', { name: 'orders' });
    return view;
  }

  it('Tibero — 테이블 삽입은 스키마 한정·따옴표 없음', async () => {
    const { user } = await open(tibero);
    await user.click(screen.getByTitle('테이블명 삽입'));
    const text = await readEditorSql();
    expect(text).toContain('genia_t5.orders');
    expect(text).not.toContain('"orders"');
  });

  it('Tibero — 빠른 쿼리는 ROWNUM, LIMIT 없음', async () => {
    const { user } = await open(tibero);
    await user.click(screen.getByTitle('빠른 쿼리'));
    await user.click((await screen.findAllByRole('menuitem'))[0]);
    const text = await readEditorSql();
    expect(text).toContain('WHERE ROWNUM <= 100');
    expect(text).toContain('genia_t5.orders');
    expect(text).not.toContain('LIMIT');
  });

  it('Tibero — 컬럼 삽입은 따옴표 없음', async () => {
    const { user } = await open(tibero);
    await user.click(screen.getByRole('button', { name: 'orders' }));
    await user.click(await screen.findByTitle('컬럼명 삽입'));
    const text = await readEditorSql();
    expect(text).toContain('region');
    expect(text).not.toContain('"region"');
  });

  it('MySQL — 테이블·컬럼 삽입은 백틱, 빠른 쿼리는 백틱 + LIMIT 100', async () => {
    const { user } = await open(mysql);
    await user.click(screen.getByTitle('테이블명 삽입'));
    const tableText = await readEditorSql();
    expect(tableText).toContain('`orders`');
    expect(tableText).not.toContain('"orders"');
    await user.click(screen.getByTitle('빠른 쿼리'));
    await user.click((await screen.findAllByRole('menuitem'))[0]);
    const quick = await readEditorSql();
    expect(quick).toContain('FROM `orders`');
    expect(quick).toContain('LIMIT 100');
    expect(quick).not.toContain('ROWNUM');
    await user.click(screen.getByRole('button', { name: 'orders' }));
    await user.click(await screen.findByTitle('컬럼명 삽입'));
    const withColumn = await readEditorSql();
    expect(withColumn).toContain('`region`');
    expect(withColumn).not.toContain('"region"');
  });

  it('PG(dialect 없음) — 기존처럼 따옴표 식별자와 LIMIT 100', async () => {
    const { user } = await open(postgres);
    await user.click(screen.getByTitle('테이블명 삽입'));
    expect(await readEditorSql()).toContain('"orders"');
    await user.click(screen.getByTitle('빠른 쿼리'));
    await user.click((await screen.findAllByRole('menuitem'))[0]);
    expect(await readEditorSql()).toContain('LIMIT 100');
  });
});

describe('「차트로 만들기」 막기 (WD-1330·WD-1331)', () => {
  const REASON = '쿼리를 저장한 후 차트를 만들 수 있습니다.';
  const DIRTY_REASON = '저장하지 않은 변경이 있습니다. 저장한 후 차트를 만들 수 있습니다.';
  const CLONE_REASON = '저장된 쿼리와 SQL 이 달라 차트를 만들 수 없습니다. 복제해서 내 쿼리로 저장한 후 만들 수 있습니다.';
  const RERUN_REASON = '화면의 결과는 저장된 SQL 과 다른 SQL 로 실행한 것입니다. 다시 실행하면 차트를 만들 수 있습니다.';
  const idResult = createQueryResult({ queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }], totalRows: 1 });
  const execute = () => captureRequests('POST', '/analytics/queries/execute', () => idResult);
  const chartButton = () => screen.getByRole('button', { name: '차트로 만들기' });
  const run = async (user: Awaited<ReturnType<typeof renderNew>>['user']) => {
    await user.click(screen.getByRole('button', { name: '실행' }));
    await screen.findByRole('columnheader', { name: 'id' });
  };

  it('새 쿼리 결과에서는 비활성이고 title 없이 hover 로 이유가 보인다 (WD-1330)', async () => {
    const { user } = renderNew({ sql: 'SELECT 1', handlers: [execute().handler] });
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 1'));
    await run(user);
    expect(chartButton()).toBeDisabled();
    // title 은 disabled 버튼에서 뜨지 않으므로 달지 않는다
    expect(chartButton()).not.toHaveAttribute('title');
    await user.hover(screen.getByRole('group', { name: `차트로 만들기 — ${REASON}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(REASON);
  });

  it('저장된 쿼리는 활성이고 눌러 차트 빌더 주소로 이동한다', async () => {
    const { user, location } = renderSaved(createSavedQuery(), [execute().handler]);
    await findTitle();
    await run(user);
    expect(chartButton()).toBeEnabled();
    expect(screen.queryByRole('group', { name: /차트로 만들기 —/ })).not.toBeInTheDocument();
    await user.click(chartButton());
    await waitFor(() => expect(location()).toMatch(/^\/analytics\/charts\/new\?queryId=1/));
  });

  it('저장된 쿼리를 수정해 실행하면 비활성이고 이유가 보이며, 저장하면 다시 활성이 된다 (WD-1331)', async () => {
    // 서버는 저장한 SQL 을 돌려주고 이후 조회도 그 SQL 을 준다
    const base = createSavedQuery();
    let savedSql: string | undefined;
    const put = http.put(`${API}/analytics/queries/1`, async ({ request }) => {
      savedSql = ((await request.json()) as { sqlText: string }).sqlText;
      return HttpResponse.json(createSavedQuery({ sqlText: savedSql }));
    });
    const get = http.get(`${API}/analytics/queries/1`, () => HttpResponse.json(createSavedQuery(savedSql === undefined ? {} : { sqlText: savedSql })));
    const { user } = renderAnalytics(queryEditorRoutes(QueryEditorPage), {
      path: '/analytics/queries/1',
      handlers: [put, get, execute().handler, ...queryEditorHandlers({ query: base })],
    });
    await findTitle();
    await editEditorSql({ append: ' ' });
    expect(await screen.findByText('미저장 변경사항')).toBeVisible();
    await run(user);
    expect(chartButton()).toBeDisabled();
    expect(chartButton()).not.toHaveAttribute('title');
    await user.hover(screen.getByRole('group', { name: `차트로 만들기 — ${DIRTY_REASON}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(DIRTY_REASON);

    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    // 저장 payload 에 편집한 SQL 이 담겨야 한다(편집 = 끝에 공백 1개)
    await waitFor(() => expect(savedSql).toMatch(/ $/));
    await waitFor(() => expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument());
    await waitFor(() => expect(chartButton()).toBeEnabled());
    expect(screen.queryByRole('group', { name: `차트로 만들기 — ${DIRTY_REASON}` })).not.toBeInTheDocument();
  });

  it('저장된 SQL 에 CRLF 줄바꿈이 있어도 고치지 않고 실행하면 활성이다', async () => {
    // CodeMirror 는 줄바꿈을 LF 로 정규화하므로 비교도 정규화 후 해야 한다
    const { user } = renderSaved(createSavedQuery({ sqlText: 'SELECT 1\r\nFROM dual' }), [execute().handler]);
    await findTitle();
    await run(user);
    expect(chartButton()).toBeEnabled();
  });

  it('남이 공유한 쿼리는 그대로 실행하면 활성이고, SQL 을 고쳐 실행하면 막히며 복제 안내가 보인다', async () => {
    const shared = createSavedQuery({ id: 3, name: '공유 쿼리', sqlText: 'SELECT 1 AS shared', isShared: true, createdBy: 999, createdByName: '작성자B' });
    const { user } = renderSaved(shared, [execute().handler]);
    await findTitle('공유 쿼리');
    await run(user);
    expect(chartButton()).toBeEnabled();
    // SQL 수정 후 실행 → 저장 불가(미저장 표시 없음)인데도 막힌다
    await editEditorSql({ append: ' ' });
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(chartButton()).toBeDisabled());
    expect(chartButton()).not.toHaveAttribute('title');
    await user.hover(screen.getByRole('group', { name: `차트로 만들기 — ${CLONE_REASON}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(CLONE_REASON);
  });

  it('실행(A)→수정(B)→저장(B)은 화면 결과가 A 라 막히고 재실행하면 활성이다 (WD-1331 후속)', async () => {
    let savedSql: string | undefined;
    const put = http.put(`${API}/analytics/queries/1`, async ({ request }) => {
      savedSql = ((await request.json()) as { sqlText: string }).sqlText;
      return HttpResponse.json(createSavedQuery({ sqlText: savedSql }));
    });
    const get = http.get(`${API}/analytics/queries/1`, () => HttpResponse.json(createSavedQuery(savedSql === undefined ? {} : { sqlText: savedSql })));
    const { user } = renderAnalytics(queryEditorRoutes(QueryEditorPage), {
      path: '/analytics/queries/1',
      handlers: [put, get, execute().handler, ...queryEditorHandlers({ query: createSavedQuery() })],
    });
    await findTitle();
    await run(user);
    expect(chartButton()).toBeEnabled();
    await editEditorSql({ append: ' ' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument());
    await waitFor(() => expect(chartButton()).toBeDisabled());
    await user.hover(screen.getByRole('group', { name: `차트로 만들기 — ${RERUN_REASON}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(RERUN_REASON);
    // 복제 안내는 작성자에게 보이지 않는다
    expect(screen.queryByText(CLONE_REASON)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(chartButton()).toBeEnabled());
  });

  it('목록 「실행」으로 온 결과도 수정→저장하면 막히고 재실행하면 활성이다 (WD-1331 후속)', async () => {
    let savedSql: string | undefined;
    const put = http.put(`${API}/analytics/queries/1`, async ({ request }) => {
      savedSql = ((await request.json()) as { sqlText: string }).sqlText;
      return HttpResponse.json(createSavedQuery({ sqlText: savedSql }));
    });
    const get = http.get(`${API}/analytics/queries/1`, () => HttpResponse.json(createSavedQuery(savedSql === undefined ? {} : { sqlText: savedSql })));
    // 목록 「실행」은 navigate(..., { state: { executionResult } }) 로 결과를 넘긴다 — 같은 방식으로 진입한다
    const { user } = renderAnalytics(
      <Routes>
        <Route path="/analytics/queries" element={<Navigate to="/analytics/queries/1" state={{ executionResult: idResult }} replace />} />
        <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
      </Routes>,
      { path: '/analytics/queries', handlers: [put, get, execute().handler, ...queryEditorHandlers({ query: createSavedQuery() })] },
    );
    expect(await screen.findByRole('columnheader', { name: 'id' })).toBeVisible();
    await findTitle();
    expect(chartButton()).toBeEnabled();
    // 수정 후 실행 없이 저장 → 화면 결과는 저장 전 SQL 의 것이므로 막힌다
    await editEditorSql({ append: ' ' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument());
    await waitFor(() => expect(chartButton()).toBeDisabled());
    await user.hover(screen.getByRole('group', { name: `차트로 만들기 — ${RERUN_REASON}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(RERUN_REASON);
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(chartButton()).toBeEnabled());
  });

  it('남의 쿼리: 수정→실행→실행 없이 되돌려도 막히고 복제 안내가 보인다 (WD-1331 후속)', async () => {
    const shared = createSavedQuery({ id: 3, name: '공유 쿼리', sqlText: 'SELECT 1 AS shared', isShared: true, createdBy: 999, createdByName: '작성자B' });
    const { user } = renderSaved(shared, [execute().handler]);
    await findTitle('공유 쿼리');
    await editEditorSql({ append: ' ' });
    await run(user);
    // 실행 없이 편집을 되돌린다 — 편집기 SQL 은 저장본과 같지만 화면 결과는 수정본의 것
    await editEditorSql({ replace: 'SELECT 1 AS shared' });
    expect(await readEditorSql()).toBe('SELECT 1 AS shared');
    await waitFor(() => expect(chartButton()).toBeDisabled());
    await user.hover(screen.getByRole('group', { name: `차트로 만들기 — ${CLONE_REASON}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(CLONE_REASON);
  });
});

describe('왼쪽 테이블 목록 상태 (WD-912)', () => {
  const LOADING = '테이블 정보를 불러오는 중...';
  const EMPTY_TITLE = '표시할 테이블이 없습니다.';
  const EMPTY_HINT = '볼 수 있는 데이터셋이 생기면 여기에 테이블과 컬럼이 보입니다.';
  const ERROR_TITLE = '테이블 정보를 불러오지 못했습니다.';
  const schemaPath = `${API}/analytics/queries/schema`;

  it('테이블 0건이면 불러오는 중 대신 빈 상태 안내를 보인다', async () => {
    renderNew({ schema: { tables: [], dialect: 'POSTGRESQL', schema: 'data' } as unknown as ReturnType<typeof createSchemaInfo> });
    expect(await screen.findByText(EMPTY_TITLE)).toBeVisible();
    expect(screen.getByText(EMPTY_HINT)).toBeVisible();
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
  });

  it('응답을 기다리는 동안에는 불러오는 중(status)만 보인다', async () => {
    const gate = createGate();
    renderNew({
      handlers: [
        http.get(schemaPath, async () => {
          await gate.promise;
          return HttpResponse.json({ tables: [] });
        }),
      ],
    });
    const status = await screen.findByRole('status', { name: (_, el) => el.textContent?.includes(LOADING) ?? false });
    expect(status).toBeVisible();
    expect(screen.queryByText(EMPTY_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByText(EMPTY_TITLE)).toBeVisible();
  });

  it('조회가 실패하면 오류와 다시 시도를 보이고, 키보드로 다시 시도하면 잠겼다가 목록을 불러온다', async () => {
    let calls = 0;
    const gate = createGate();
    const { user } = renderNew({
      handlers: [
        http.get(schemaPath, async () => {
          calls += 1;
          if (calls === 1) return HttpResponse.json({ message: '스키마 조회 실패(테스트)' }, { status: 500 });
          await gate.promise;
          return HttpResponse.json({
            tables: [{ tableName: 't_orders', datasetName: '주문', datasetId: 1, columns: [{ columnName: 'region', dataType: 'VARCHAR', displayName: '지역' }] }],
          });
        }),
      ],
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(ERROR_TITLE);
    expect(alert).toHaveTextContent('스키마 조회 실패(테스트)');
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();

    // 키보드로 누른다 — 다시 시도 중에는 aria-disabled 로 잠긴다. 포커스가 버튼에 남는지는 happy-dom 이 잴 수 없어 E2E(@input)가 본다
    const retry = screen.getByRole('button', { name: '다시 시도' });
    retry.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'));

    gate.release();
    expect(await screen.findByRole('button', { name: 't_orders' })).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

/**
 * 설명 길이 상한 (WD-520) — e2e/pages/description-length-limit.spec.ts 의 「쿼리 저장 다이얼로그」 1건을 옮긴 것이다.
 * 설명 입력란이 2,000자에서 잘리고, 잘린 값이 그대로 저장 요청에 실린다.
 */
describe('저장 대화상자 — 설명 길이 상한 (WD-520)', () => {
  it('설명이 2,000자에서 잘리고, 잘린 값이 그대로 저장 요청에 실린다', async () => {
    const post = captureRequests('POST', '/analytics/queries', () => createSavedQuery({ id: 99 }));
    const { user } = renderNew({
      sql: 'SELECT 1',
      handlers: [post.handler, http.get(`${API}/analytics/queries/99`, () => HttpResponse.json(createSavedQuery({ id: 99, sqlText: 'SELECT 1' })))],
    });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 쿼리' });
    await expectCappedAt(user, within(dialog).getByLabelText('설명'));

    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { description: string }).description).toHaveLength(MAX_DESCRIPTION_LENGTH);
  });
});

/** 창이 바깥 클릭을 막으므로 앱 안 이동은 navigate 를 직접 부른다 */
let navigateRef: NavigateFunction | null = null;
function Navigator() {
  const navigate = useNavigate();
  useEffect(() => {
    navigateRef = navigate;
  }, [navigate]);
  return null;
}
const goTo = (path: string) => act(async () => void (await navigateRef!(path)));

describe('다른 쿼리로 옮기기 (WD-1746)', () => {
  const V1 = '2026-11-01T09:00:00.111111';
  const V2 = '2026-11-02T09:00:00.222222';
  const conflictBody = { status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' };
  /** 쿼리마다 이름·SQL·버전이 달라야 어느 것이 화면·요청에 실렸는지 가려진다 */
  const queryOf = (id: number) =>
    createSavedQuery({ id, name: `query-${id}`, sqlText: `SELECT ${id} AS q${id}`, updatedAt: id === 1 ? V1 : V2 });
  const detail = (id: number) => http.get(`${API}/analytics/queries/${id}`, () => HttpResponse.json(queryOf(id)));

  const renderRoutes = (handlers: Parameters<typeof renderAnalytics>[1]['handlers'] = [], path = '/analytics/queries/1') =>
    renderAnalytics(
      <>
        {queryEditorRoutes(QueryEditorPage)}
        <Navigator />
      </>,
      { path, handlers: [...(handlers ?? []), detail(1), detail(2), ...queryEditorHandlers()] },
    );

  type User = ReturnType<typeof renderRoutes>['user'];
  /** 저장 창을 열고 제출한다 */
  async function submitSave(user: User, button = '저장') {
    await user.click(toolbarSave());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: button }));
  }

  /** 2번을 먼저 열어 캐시에 두고 → 1번에서 충돌 → 「다시 불러오기」를 붙든 채 → 2번으로 이동한다 */
  async function conflictReloadThenLeave(response?: () => Response) {
    const puts: { url: string; body: UpdateSavedQueryRequest }[] = [];
    const view = renderRoutes(
      [
        http.put(`${API}/analytics/queries/:id`, async ({ request, params }) => {
          puts.push({ url: request.url, body: (await request.json()) as UpdateSavedQueryRequest });
          return params.id === '1' ? HttpResponse.json(conflictBody, { status: 409 }) : HttpResponse.json(queryOf(2));
        }),
      ],
      '/analytics/queries/2',
    );
    const { user } = view;
    await findTitle('query-2');
    await goTo('/analytics/queries/1');
    await findTitle('query-1');
    await submitSave(user);
    const conflict = await screen.findByRole('alertdialog');
    const held = holdNextGet(`${API}/analytics/queries/1`, response);
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(held.requested()).toBe(true));
    await goTo('/analytics/queries/2');
    await findTitle('query-2');
    return { ...view, held, puts };
  }

  it('붙든 「다시 불러오기」가 옮긴 뒤 끝나도 2번에는 창이 없고, 2번 SQL·버전으로 저장한다', async () => {
    const { user, held, puts } = await conflictReloadThenLeave();
    await releaseAndProcess(held.release, 'GET', '/analytics/queries/1');

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await readEditorSql()).toBe('SELECT 2 AS q2');
    await submitSave(user);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].url).toMatch(/\/analytics\/queries\/2$/);
    expect(puts[1].body.sqlText).toBe('SELECT 2 AS q2');
    expect(puts[1].body.expectedUpdatedAt).toBe(V2);
  });

  it('붙든 「다시 불러오기」가 옮긴 뒤 500 으로 끝나도 오류 토스트를 띄우지 않는다', async () => {
    const { held } = await conflictReloadThenLeave(() =>
      HttpResponse.json({ status: 500, message: '늦은 조회 실패' }, { status: 500 }),
    );
    await releaseAndProcess(held.release, 'GET', '/analytics/queries/1');
    await expectNoToast(0);
  });

  it('1번 저장을 붙든 채 옮긴 뒤 온 편집 충돌은 창이 아니라 서버 문구 토스트로 알린다', async () => {
    const gate = createGate();
    let requested = false;
    const { user } = renderRoutes([
      http.put(`${API}/analytics/queries/1`, async () => {
        requested = true;
        await gate.promise;
        return HttpResponse.json(conflictBody, { status: 409 });
      }),
    ]);
    await findTitle('query-1');
    await submitSave(user);
    await waitFor(() => expect(requested).toBe(true));
    await goTo('/analytics/queries/2');
    await findTitle('query-2');
    await releaseAndProcess(gate.release, 'PUT', '/analytics/queries/1');

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await findToast(conflictBody.message);
  });

  it('새 쿼리를 실행하고 저장하면 주소가 /:id 로 바뀌어도 실행 결과가 남는다 — 유지 확인용', async () => {
    const { user, location } = renderRoutes(
      [http.post(`${API}/analytics/queries`, () => HttpResponse.json(queryOf(2)))],
      '/analytics/queries/new?sql=SELECT%201',
    );
    await user.click(await screen.findByRole('button', { name: '실행' }));
    await screen.findByRole('region', { name: '결과 표' });
    await submitSave(user, '만들기');
    await findTitle('query-2');
    expect(location()).toBe('/analytics/queries/2');
    expect(screen.getByRole('region', { name: '결과 표' })).toBeInTheDocument();
  });

  it('남의 쿼리를 실행한 뒤 복제하면 복제본 주소에서도 실행 결과가 남는다 — 유지 확인용', async () => {
    const shared = createSavedQuery({ id: 3, name: '공유 쿼리', isShared: true, createdBy: 999, createdByName: '작성자B' });
    const { user, location } = renderRoutes(
      [
        http.get(`${API}/analytics/queries/3`, () => HttpResponse.json(shared)),
        http.post(`${API}/analytics/queries/3/clone`, () => HttpResponse.json(queryOf(2))),
      ],
      '/analytics/queries/3',
    );
    await findTitle('공유 쿼리');
    await user.click(screen.getByRole('button', { name: '실행' }));
    await screen.findByRole('region', { name: '결과 표' });
    await user.click(screen.getByRole('button', { name: '복제' }));
    await findTitle('query-2');
    expect(location()).toBe('/analytics/queries/2');
    expect(screen.getByRole('region', { name: '결과 표' })).toBeInTheDocument();
  });

  it('복제 응답을 붙든 채 옮기면 토스트만 띄우고 복제본으로 끌고 가지 않는다', async () => {
    const shared = createSavedQuery({ id: 3, name: '공유 쿼리', isShared: true, createdBy: 999, createdByName: '작성자B' });
    const gate = createGate();
    let requested = false;
    const { user, location } = renderRoutes(
      [
        http.get(`${API}/analytics/queries/3`, () => HttpResponse.json(shared)),
        http.post(`${API}/analytics/queries/3/clone`, async () => {
          requested = true;
          await gate.promise;
          return HttpResponse.json(queryOf(4));
        }),
        detail(4),
      ],
      '/analytics/queries/3',
    );
    await findTitle('공유 쿼리');
    await user.click(screen.getByRole('button', { name: '복제' }));
    await waitFor(() => expect(requested).toBe(true));
    await goTo('/analytics/queries/2');
    await findTitle('query-2');
    await releaseAndProcess(gate.release, 'POST', '/analytics/queries/3/clone');

    await findToast('복사본을 만들었습니다: query-4');
    expect(location()).toBe('/analytics/queries/2');
  });

  it('새 쿼리 저장 응답을 붙든 채 옮기면 토스트만 띄우고 주소를 바꾸지 않는다', async () => {
    const gate = createGate();
    let requested = false;
    const { user, location } = renderRoutes(
      [
        http.post(`${API}/analytics/queries`, async () => {
          requested = true;
          await gate.promise;
          return HttpResponse.json(queryOf(3));
        }),
        detail(3),
      ],
      '/analytics/queries/new?sql=SELECT%201',
    );
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await submitSave(user, '만들기');
    await waitFor(() => expect(requested).toBe(true));
    await goTo('/analytics/queries/2');
    await findTitle('query-2');
    await releaseAndProcess(gate.release, 'POST', '/analytics/queries');

    await findToast('쿼리 "query-3" 저장 완료');
    expect(location()).toBe('/analytics/queries/2');
  });
});

describe('저장하지 않은 편집 보호 (WD-1761)', () => {
  const DETAIL_KEY = ['analytics', 'queries', 1];
  type View = ReturnType<typeof renderAnalytics>;
  /** 편집기 변경이 일으키는 상태 갱신을 act 로 감싼다 */
  const edit = (change: Parameters<typeof editEditorSql>[0]) => act(() => editEditorSql(change));

  async function open(handlers: Parameters<typeof renderAnalytics>[1]['handlers'], title = '테스트 쿼리') {
    const view = renderAnalytics(queryEditorRoutes(QueryEditorPage), {
      path: '/analytics/queries/1',
      handlers: [...(handlers ?? []), ...queryEditorHandlers()],
    });
    await findTitle(title);
    await waitFor(async () => expect(await readEditorSql()).toContain('base_col'));
    return view;
  }

  /** 재조회를 일으키고 새 값이 캐시에 들어와 화면에 반영될 틈까지 준다 — 그 전에 단언하면 거짓 통과한다 */
  async function refetch(view: View, sqlText: string) {
    await act(async () => view.queryClient.invalidateQueries({ queryKey: DETAIL_KEY, exact: true }));
    expect(view.queryClient.getQueryData(DETAIL_KEY)).toMatchObject({ sqlText });
    await act(() => sleep(20));
  }

  async function openSaveDialog(user: View['user']) {
    await user.click(toolbarSave());
    return screen.findByRole('dialog', { name: '쿼리 수정' });
  }
  async function typeDescription(user: View['user'], value: string) {
    const desc = within(await openSaveDialog(user)).getByLabelText('설명');
    await user.clear(desc);
    await user.type(desc, value);
    return desc;
  }
  /** 열려 있는 저장 창의 버튼을 누른다 */
  const clickInDialog = (user: View['user'], name: string) =>
    user.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
  /** 저장 요청을 붙들었다가 release 하면 가짜 서버로 넘긴다 — 응답을 주지 않는 핸들러는 다음 핸들러로 넘어간다 */
  function holdPut() {
    const gate = createGate();
    let requested = false;
    const handler = http.put(`${API}/analytics/queries/1`, async () => {
      requested = true;
      await gate.promise;
    });
    return { handler, requested: () => requested, release: gate.release };
  }
  const unsaved = () => screen.queryByText('미저장 변경사항');

  it('SQL 을 고친 뒤 재조회가 와도 편집이 남고, 저장하면 편집 충돌로 알린다', async () => {
    const server = versionedQueryServer();
    const view = await open(server.handlers);
    await edit({ append: ' -- mine' });
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await refetch(view, 'SELECT 2 AS other_col');

    expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
    expect(unsaved()).toBeInTheDocument();
    const dialog = await openSaveDialog(view.user);
    expect(within(dialog).getByLabelText('설명')).toHaveValue('base-desc');
    await clickInDialog(view.user, '저장');
    expect(await conflictDialog()).toBeVisible();
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.description()).toBe('other-tab');
  });

  it('저장 창에서 설명만 고치는 중 재조회가 와도 입력이 남고, 저장하면 편집 충돌로 알린다', async () => {
    const server = versionedQueryServer();
    const view = await open(server.handlers);
    const desc = await typeDescription(view.user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await refetch(view, 'SELECT 2 AS other_col');

    expect(desc).toHaveValue('mine');
    await clickInDialog(view.user, '저장');
    expect(await conflictDialog()).toBeVisible();
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
  });

  it('저장 창 입력을 취소하면 그사이 온 새 값으로 바뀌고, 다음 저장은 최신 버전으로 나간다', async () => {
    const server = versionedQueryServer();
    const view = await open(server.handlers);
    await typeDescription(view.user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await refetch(view, 'SELECT 2 AS other_col');
    await clickInDialog(view.user, '취소');

    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2 AS other_col'));
    expect(unsaved()).not.toBeInTheDocument();
    const latest = server.version();
    const dialog = await openSaveDialog(view.user);
    expect(within(dialog).getByLabelText('설명')).toHaveValue('other-tab');
    await clickInDialog(view.user, '저장');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(server.puts[0].expectedUpdatedAt).toBe(latest);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('편집이 없으면 재조회한 새 값으로 바뀌고 그 버전으로 저장한다 — 유지 확인용', async () => {
    const server = versionedQueryServer();
    const view = await open(server.handlers);
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await refetch(view, 'SELECT 2 AS other_col');

    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2 AS other_col'));
    expect(unsaved()).not.toBeInTheDocument();
    const latest = server.version();
    await openSaveDialog(view.user);
    await clickInDialog(view.user, '저장');
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].expectedUpdatedAt).toBe(latest);
  });

  it('재조회로 바뀐 SQL 은 실행 취소로 옛 SQL 로 돌아가지 않는다', async () => {
    const server = versionedQueryServer();
    const view = await open(server.handlers);
    // 글을 지우는 편집을 저장까지 해 둔다 — 기록이 남아 있으면 지운 글이 새 SQL 앞뒤에 섞여 되살아난다
    await edit({ replace: 'SELECT mine' });
    await openSaveDialog(view.user);
    await clickInDialog(view.user, '저장');
    await findToast('쿼리가 수정되었습니다.');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await refetch(view, 'SELECT 2 AS other_col');
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2 AS other_col'));
    const editor = await findEditorView();
    act(() => {
      undo(editor);
    });

    expect(await readEditorSql()).toBe('SELECT 2 AS other_col');
    expect(unsaved()).not.toBeInTheDocument();
  });

  /** 첫 편집이 미저장으로 세어지고 나가려 하면 확인 창이 뜬다 */
  async function expectFirstEditGuarded(user: View['user']) {
    await edit({ append: ' -- again' });
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' })).toBeVisible();
  }

  it('저장 직후의 첫 편집도 미저장으로 세고 이탈 확인을 띄운다', async () => {
    const server = versionedQueryServer();
    const { user } = await open(server.handlers);
    await edit({ append: ' -- mine' });
    await openSaveDialog(user);
    await clickInDialog(user, '저장');
    await findToast('쿼리가 수정되었습니다.');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(unsaved()).not.toBeInTheDocument();

    await expectFirstEditGuarded(user);
  });

  it('새 쿼리를 만든 직후의 첫 편집도 미저장으로 센다', async () => {
    const created = createSavedQuery({ id: 2, name: 'query-2', sqlText: 'SELECT 1' });
    const { user } = renderNew({
      sql: 'SELECT 1',
      handlers: [
        http.post(`${API}/analytics/queries`, () => HttpResponse.json(created)),
        http.get(`${API}/analytics/queries/2`, () => HttpResponse.json(created)),
      ],
    });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    await clickInDialog(user, '만들기');
    await findTitle('query-2');

    await expectFirstEditGuarded(user);
  });

  it('남의 쿼리를 복제한 직후의 첫 편집도 미저장으로 센다', async () => {
    const shared = createSavedQuery({ id: 3, name: '공유 쿼리', isShared: true, createdBy: 999, createdByName: '작성자B' });
    const cloned = createSavedQuery({ id: 2, name: 'query-2' });
    const { user } = renderSaved(shared, [
      http.post(`${API}/analytics/queries/3/clone`, () => HttpResponse.json(cloned)),
      http.get(`${API}/analytics/queries/2`, () => HttpResponse.json(cloned)),
    ]);
    await findTitle('공유 쿼리');
    await user.click(screen.getByRole('button', { name: '복제' }));
    await findTitle('query-2');

    await expectFirstEditGuarded(user);
  });

  it('남의 공유 쿼리를 고쳐 보는 중 재조회가 와도 고친 SQL 이 남는다(미저장 표시는 없다)', async () => {
    let sqlText = 'SELECT 1 AS base_col';
    const view = await open(
      [
        http.get(`${API}/analytics/queries/1`, () =>
          HttpResponse.json(createSavedQuery({ id: 1, sqlText, isShared: true, createdBy: 999 })),
        ),
      ],
    );
    await edit({ append: ' -- mine' });
    sqlText = 'SELECT 2 AS other_col';
    await refetch(view, sqlText);

    expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
    expect(unsaved()).not.toBeInTheDocument();
  });

  it('저장 요청 중 창을 닫고 SQL 을 더 고치면 저장이 끝난 뒤에도 편집과 미저장 표시가 남는다', async () => {
    const server = versionedQueryServer();
    const put = holdPut();
    const { user } = await open([put.handler, ...server.handlers]);
    await openSaveDialog(user);
    await clickInDialog(user, '저장');
    await waitFor(() => expect(put.requested()).toBe(true));
    await clickInDialog(user, '취소');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await edit({ append: ' -- more' });
    put.release();
    await findToast('쿼리가 수정되었습니다.');
    await act(() => sleep(20));

    expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- more');
    expect(unsaved()).toBeInTheDocument();
  });

  it('건너뛴 새 값이 있을 때 저장 요청 중 창을 닫아도, 충돌 뒤 「내 변경으로 덮어쓰기」는 내 입력을 보낸다', async () => {
    const server = versionedQueryServer();
    const put = holdPut();
    const view = await open([put.handler, ...server.handlers]);
    await typeDescription(view.user, 'mine');
    server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
    await refetch(view, 'SELECT 2 AS other_col');
    await clickInDialog(view.user, '저장');
    await waitFor(() => expect(put.requested()).toBe(true));
    await clickInDialog(view.user, '취소');
    put.release();

    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]).toMatchObject({ description: 'mine', sqlText: 'SELECT 1 AS base_col' });
  });

  describe('저장 요청 중 창을 닫았는데 저장이 실패하면 (리뷰 후속)', () => {
    /** 설명을 고쳐 저장하고, 응답 전에 창을 닫는다 — 이어지는 응답은 server 가 준다 */
    async function saveThenClose(server: ReturnType<typeof versionedQueryServer>, failure: NonNullable<Parameters<typeof open>[0]> = []) {
      const put = holdPut();
      const view = await open([put.handler, ...failure, ...server.handlers]);
      await typeDescription(view.user, 'mine');
      await clickInDialog(view.user, '저장');
      await waitFor(() => expect(put.requested()).toBe(true));
      await clickInDialog(view.user, '취소');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      return { ...view, put };
    }
    const putFails = (status: number, code: string, message: string) =>
      http.put(`${API}/analytics/queries/1`, () => HttpResponse.json({ status, code, message }, { status }));

    it.each([
      ['500', 500, 'INTERNAL', '저장 서버 오류'],
      ['이름 중복 409', 409, 'DUPLICATE_NAME', '이미 있는 이름'],
    ])('%s — 토스트로 알리고, 그 뒤 재조회한 새 값이 반영된다', async (_, status, code, message) => {
      const server = versionedQueryServer();
      const view = await saveThenClose(server, [putFails(status, code, message)]);
      view.put.release();
      await findToast(message);

      server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
      await refetch(view, 'SELECT 2 AS other_col');
      expect(await readEditorSql()).toBe('SELECT 2 AS other_col');
    });

    it('500 — 저장 중 건너뛴 새 값도 실패한 때 반영된다', async () => {
      const server = versionedQueryServer();
      const view = await saveThenClose(server, [putFails(500, 'INTERNAL', '저장 서버 오류')]);
      server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
      await refetch(view, 'SELECT 2 AS other_col');
      expect(await readEditorSql()).toBe('SELECT 1 AS base_col');

      view.put.release();
      await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2 AS other_col'));
    });

    it('편집 충돌 — 충돌 창을 그냥 닫으면 건너뛴 새 값이 반영되고 최신 버전으로 저장된다', async () => {
      const server = versionedQueryServer();
      const view = await saveThenClose(server);
      server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
      await refetch(view, 'SELECT 2 AS other_col');
      view.put.release();
      const conflict = await conflictDialog();
      // 충돌 창이 떠 있는 동안에는 덮어쓸 내 입력을 지킨다
      expect(await readEditorSql()).toBe('SELECT 1 AS base_col');

      await view.user.click(within(conflict).getByRole('button', { name: '계속 편집' }));
      await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2 AS other_col'));
      const latest = server.version();
      await openSaveDialog(view.user);
      await clickInDialog(view.user, '저장');
      await waitFor(() => expect(server.puts).toHaveLength(2));
      expect(server.puts[1]).toMatchObject({ description: 'other-tab', expectedUpdatedAt: latest });
    });

    it.each(['내 변경으로 덮어쓰기', '다시 불러오기'])('저장 창을 닫은 채 「%s」가 404 면 창 입력을 버린다 (WD-2063)', async (action) => {
      const server = versionedQueryServer();
      const view = await saveThenClose(server, [conflictThenGonePut]);
      // 건너뛴 새 값이 있어야 버린 결과가 화면에 드러난다
      server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
      await refetch(view, 'SELECT 2 AS other_col');
      view.put.release();
      const conflict = await conflictDialog();
      mswServer.use(goneGet);
      await view.user.click(within(conflict).getByRole('button', { name: action }));

      await findToast(GONE);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2 AS other_col'));
      const dialog = await openSaveDialog(view.user);
      expect(within(dialog).getByLabelText('설명')).toHaveValue('other-tab');
    });

    it('SQL 편집이 있으면 실패 뒤에도 고친 SQL 과 미저장 표시가 남는다', async () => {
      const server = versionedQueryServer();
      const view = await saveThenClose(server, [putFails(500, 'INTERNAL', '저장 서버 오류')]);
      await edit({ append: ' -- mine' });
      server.otherTabSaves('other-tab', 'SELECT 2 AS other_col');
      await refetch(view, 'SELECT 2 AS other_col');
      view.put.release();
      await findToast('저장 서버 오류');
      await act(() => sleep(20));

      expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
      expect(unsaved()).toBeInTheDocument();
    });
  });

  describe('고친 채 복제 (WD-1777)', () => {
    const shared = createSavedQuery({
      id: 3,
      name: '공유 쿼리',
      sqlText: 'SELECT 1 AS base_col',
      isShared: true,
      createdBy: 999,
      createdByName: '작성자B',
      updatedAt: '2026-01-01T00:00:00',
    });
    // 원본과 SQL 을 일부러 다르게 둔다 — 편집기에 서버 값이 들어왔는지 가른다
    const cloned = createSavedQuery({
      id: 2,
      name: '공유 쿼리 (복사본)',
      sqlText: 'SELECT 1 AS cloned_col',
      updatedAt: '2026-01-02T00:00:00',
    });

    const confirmDialog = () => screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' });

    /** 남의 공유 쿼리 화면을 연다 — extra 핸들러가 복제·복제본 조회 기본값보다 앞선다. ui 로 앱 링크 등을 함께 그릴 수 있다 */
    async function openShared(
      extra: Parameters<typeof renderAnalytics>[1]['handlers'] = [],
      ui = queryEditorRoutes(QueryEditorPage),
    ) {
      const view = renderAnalytics(ui, {
        path: `/analytics/queries/${shared.id}`,
        handlers: [
          ...(extra ?? []),
          http.post(`${API}/analytics/queries/3/clone`, () => HttpResponse.json(cloned)),
          http.get(`${API}/analytics/queries/2`, () => HttpResponse.json(cloned)),
          ...queryEditorHandlers({ query: shared }),
        ],
      });
      await findTitle(shared.name);
      await waitFor(async () => expect(await readEditorSql()).toBe(shared.sqlText));
      return view;
    }

    /** 「복제」를 누르고 복제본 화면이 그려질 때까지 기다린다 */
    async function clone(user: View['user']) {
      await user.click(screen.getByRole('button', { name: '복제' }));
      await findTitle(cloned.name);
    }

    it('SQL 을 고친 뒤 복제하면 고친 SQL 이 미저장으로 남고, 저장하면 복제본에 저장된다', async () => {
      const put = captureRequests('PUT', '/analytics/queries/2', () => cloned);
      const { user } = await openShared([put.handler]);
      await edit({ append: ' -- mine' });
      expect(unsaved()).not.toBeInTheDocument();
      await clone(user);

      expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
      expect(unsaved()).toBeInTheDocument();
      const dialog = await openSaveDialog(user);
      expect(within(dialog).getByLabelText(/이름/)).toHaveValue(cloned.name);
      await clickInDialog(user, '저장');
      await findToast('쿼리가 수정되었습니다.');
      expect(put.calls).toHaveLength(1);
      expect(put.calls[0].body).toMatchObject({
        name: cloned.name,
        sqlText: 'SELECT 1 AS base_col -- mine',
        expectedUpdatedAt: cloned.updatedAt,
      });
      await waitFor(() => expect(unsaved()).not.toBeInTheDocument());
    });

    it('복제 중에는 aria-disabled 로 잠겨, 실패한 뒤에도 초점이 「복제」에 남는다 (WD-1977)', async () => {
      const gate = createGate();
      const clonePost = captureRequests('POST', '/analytics/queries/3/clone', async () => {
        await gate.promise;
        return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '복제 실패' }, { status: 500 });
      });
      const { user } = await openShared([clonePost.handler]);
      const button = screen.getByRole('button', { name: '복제' });
      act(() => button.focus());
      await user.keyboard('{Enter}');

      await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
      expect(button).not.toBeDisabled();
      expect(button).toHaveFocus();

      // 누르고 있는 Enter 의 자동 반복은 버린다
      expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);

      gate.release();
      await findToast('복제 실패');
      await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
      expect(button).toHaveFocus();
      expect(clonePost.calls).toHaveLength(1);
    });

    it('고친 채 복제한 뒤 나가려 하면 이탈 확인을 띄운다', async () => {
      const { user } = await openShared();
      await edit({ append: ' -- mine' });
      await clone(user);
      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

      expect(await confirmDialog()).toBeVisible();
    });

    it('고치지 않고 복제하면 서버의 복제본 SQL 이 보이고 미저장 표시가 없다 — 유지 확인용', async () => {
      const { user } = await openShared();
      await clone(user);

      await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 1 AS cloned_col'));
      expect(unsaved()).not.toBeInTheDocument();
    });

    it('복제 응답을 기다리는 동안 친 글도 남는다', async () => {
      const gate = createGate();
      const { user } = await openShared([
        http.post(`${API}/analytics/queries/3/clone`, async () => {
          await gate.promise;
          return HttpResponse.json(cloned);
        }),
      ]);
      await user.click(screen.getByRole('button', { name: '복제' }));
      await edit({ append: ' -- late' });
      gate.release();
      await findTitle(cloned.name);

      expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- late');
      expect(unsaved()).toBeInTheDocument();
    });

    it('복제가 실패하면 고친 SQL 과 화면이 그대로다', async () => {
      const { user } = await openShared([
        http.post(`${API}/analytics/queries/3/clone`, () =>
          HttpResponse.json({ status: 500, message: '복제 서버 오류' }, { status: 500 }),
        ),
      ]);
      await edit({ append: ' -- mine' });
      await user.click(screen.getByRole('button', { name: '복제' }));
      await findToast('복제 서버 오류');

      expect(await findTitle(shared.name)).toBeVisible();
      expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
      expect(unsaved()).not.toBeInTheDocument();
    });

    it('복제본 조회가 실패했다 다시 시도해도 고친 SQL 이 남는다', async () => {
      let gets = 0;
      const { user } = await openShared([
        http.get(`${API}/analytics/queries/2`, () => {
          gets += 1;
          return gets === 1
            ? HttpResponse.json({ status: 500, message: '조회 서버 오류' }, { status: 500 })
            : HttpResponse.json(cloned);
        }),
      ]);
      await edit({ append: ' -- mine' });
      await user.click(screen.getByRole('button', { name: '복제' }));
      await user.click(await screen.findByRole('button', { name: '다시 시도' }));
      await findTitle(cloned.name);

      expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
      expect(unsaved()).toBeInTheDocument();
    });

    // 복제본을 불러오는 중·조회 실패 화면은 편집기 전에 그려진다 — 그때도 가드 창이 있어야 한다
    describe('복제본을 아직 못 그린 화면의 이탈 확인', () => {
      const failGet = http.get(`${API}/analytics/queries/2`, () =>
        HttpResponse.json({ status: 500, message: '조회 서버 오류' }, { status: 500 }),
      );

      /** 앱 링크를 함께 둔 남의 공유 쿼리 화면을 열고, edited 면 SQL 을 고친 뒤 「복제」를 누른다 */
      async function cloneWithGet(get: typeof failGet, edited = true) {
        const view = await openShared(
          [get],
          <>
            {queryEditorRoutes(QueryEditorPage)}
            <Link to="/analytics/queries">사이드바 쿼리 목록</Link>
          </>,
        );
        if (edited) await edit({ append: ' -- mine' });
        await view.user.click(screen.getByRole('button', { name: '복제' }));
        return view;
      }

      it('조회 실패 화면의 「목록으로」는 확인 창을 띄운다', async () => {
        const { user, location } = await cloneWithGet(failGet);
        await user.click(await screen.findByRole('button', { name: '목록으로' }));

        expect(await confirmDialog()).toBeVisible();
        expect(location()).toBe('/analytics/queries/2');
      });

      it('조회 실패 화면에서 앱 링크를 누르면 확인 창을 띄운다', async () => {
        const { user, location } = await cloneWithGet(failGet);
        await screen.findByRole('button', { name: '다시 시도' });
        await user.click(screen.getByRole('link', { name: '사이드바 쿼리 목록' }));

        expect(await confirmDialog()).toBeVisible();
        expect(location()).toBe('/analytics/queries/2');
      });

      it('복제본을 불러오는 중에 앱 링크를 누르면 확인 창이 보인다', async () => {
        const gate = createGate();
        let requested = false;
        const { user, location } = await cloneWithGet(
          http.get(`${API}/analytics/queries/2`, async () => {
            requested = true;
            await gate.promise;
            return HttpResponse.json(cloned);
          }),
        );
        await waitFor(() => expect(requested).toBe(true));
        await user.click(screen.getByRole('link', { name: '사이드바 쿼리 목록' }));

        expect(await confirmDialog()).toBeVisible();
        expect(location()).toBe('/analytics/queries/2');
        gate.release();
      });

      it('고치지 않았으면 조회 실패 화면의 「목록으로」는 확인 없이 떠난다 — 유지 확인용', async () => {
        const { user, location } = await cloneWithGet(failGet, false);
        await user.click(await screen.findByRole('button', { name: '목록으로' }));

        expect(await screen.findByText('쿼리 목록 화면')).toBeVisible();
        expect(location()).toBe('/analytics/queries');
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
    });

    it('복제 직후 원본의 새 값이 와도 고친 SQL 이 남는다', async () => {
      let copied = false;
      let originalRefetches = 0;
      const { user } = await openShared([
        http.post(`${API}/analytics/queries/3/clone`, () => {
          copied = true;
          return HttpResponse.json(cloned);
        }),
        http.get(`${API}/analytics/queries/3`, () => {
          if (!copied) return HttpResponse.json(shared);
          originalRefetches += 1;
          return HttpResponse.json({ ...shared, sqlText: 'SELECT 9 AS owner_col', updatedAt: '2026-01-03T00:00:00' });
        }),
      ]);
      await edit({ append: ' -- mine' });
      await clone(user);
      // 원본 재조회가 실제로 온 뒤에 본다 — 응답이 화면에 닿을 틈을 한 번 더 준다
      await waitFor(() => expect(originalRefetches).toBeGreaterThanOrEqual(1));
      await act(() => sleep(20));

      expect(await readEditorSql()).toBe('SELECT 1 AS base_col -- mine');
      expect(unsaved()).toBeInTheDocument();
    });

    // 복제 응답은 왔지만 화면은 아직 원본인 틈 — 실제로는 아주 짧아 주소 이동을 붙들어 벌려 놓고 본다
    describe('복제본 화면으로 바뀌기 전의 틈', () => {
      /** 안쪽 화면의 앞으로 가는 이동(push)을 gate 가 열릴 때까지 미룬다 */
      function HeldNavigation({ gate, children }: { gate: ReturnType<typeof createGate>; children: ReactNode }) {
        const context = useContext(NavigationContext);
        const value = useMemo(() => {
          const { navigator } = context;
          const push: typeof navigator.push = (...args) => void gate.promise.then(() => act(() => navigator.push(...args)));
          return { ...context, navigator: { ...navigator, push } };
        }, [context, gate]);
        return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
      }

      /** 고치지 않은 공유 쿼리를 복제하고, 화면이 아직 원본일 때 돌려준다 — gate 를 열면 복제본으로 옮긴다 */
      async function cloneAndHold(extra: Parameters<typeof openShared>[0] = []) {
        const gate = createGate();
        const view = await openShared(
          extra,
          <HeldNavigation gate={gate}>{queryEditorRoutes(QueryEditorPage)}</HeldNavigation>,
        );
        await view.user.click(screen.getByRole('button', { name: '복제' }));
        await findToast(`복사본을 만들었습니다: ${cloned.name}`);
        expect(await findTitle(shared.name)).toBeVisible();
        return { ...view, gate };
      }

      it('그 틈에 처음 친 글도 미저장으로 표시되고, 나가려 하면 이탈 확인을 띄운다', async () => {
        const { user, gate } = await cloneAndHold();
        await edit({ append: ' -- late' });
        expect(unsaved()).toBeInTheDocument();
        gate.release();
        await findTitle(cloned.name);

        // 복제본의 SQL 에 이어 친 것이다 — 원본의 옛 SQL 이 섞이지 않는다
        expect(await readEditorSql()).toBe('SELECT 1 AS cloned_col -- late');
        expect(unsaved()).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
        expect(await confirmDialog()).toBeVisible();
      });

      it('그 틈에 원본의 새 값이 와도 기준본은 복제본이라, 이어 친 글이 복제본 이름·버전으로 저장된다', async () => {
        let copied = false;
        const renewed = { ...shared, sqlText: 'SELECT 9 AS owner_col', updatedAt: '2026-01-03T00:00:00' };
        const put = captureRequests('PUT', '/analytics/queries/2', () => cloned);
        const { user, gate, queryClient } = await cloneAndHold([
          put.handler,
          http.post(`${API}/analytics/queries/3/clone`, () => {
            copied = true;
            return HttpResponse.json(cloned);
          }),
          http.get(`${API}/analytics/queries/3`, () => HttpResponse.json(copied ? renewed : shared)),
        ]);
        await waitFor(() =>
          expect(queryClient.getQueryData(['analytics', 'queries', 3])).toMatchObject({ sqlText: renewed.sqlText }),
        );
        // 새 값이 화면에 닿을 틈을 준다
        await act(() => sleep(20));
        expect(await readEditorSql()).toBe('SELECT 1 AS cloned_col');
        await edit({ append: ' -- late' });
        gate.release();
        await findTitle(cloned.name);

        const dialog = await openSaveDialog(user);
        expect(within(dialog).getByLabelText(/이름/)).toHaveValue(cloned.name);
        await clickInDialog(user, '저장');
        await findToast('쿼리가 수정되었습니다.');
        expect(put.calls[0].body).toMatchObject({
          name: cloned.name,
          sqlText: 'SELECT 1 AS cloned_col -- late',
          expectedUpdatedAt: cloned.updatedAt,
        });
      });
    });
  });
});

describe('새 쿼리 화면의 ?sql= 이동 (WD-1761)', () => {
  const newPath = (sql: string) => `/analytics/queries/new?sql=${encodeURIComponent(sql)}`;
  const queryOf = (id: number) => createSavedQuery({ id, name: `query-${id}`, sqlText: `SELECT ${id} AS q${id}` });
  const detail = (id: number) => http.get(`${API}/analytics/queries/${id}`, () => HttpResponse.json(queryOf(id)));

  /** 앱 안 이동(Navigator)과 화면의 링크를 함께 둔 새 쿼리 화면 */
  const renderRoutes = (path: string, handlers: Parameters<typeof renderAnalytics>[1]['handlers'] = []) =>
    renderAnalytics(
      <>
        {queryEditorRoutes(QueryEditorPage)}
        <Navigator />
        <Link to={newPath('SELECT 2')}>다른 SQL 열기</Link>
      </>,
      { path, handlers: [...(handlers ?? []), detail(1), detail(2), ...queryEditorHandlers()] },
    );

  it('?sql= 이 바뀌면 새 SQL 이 보이고 미저장 표시가 없다', async () => {
    renderRoutes(newPath('SELECT 1'));
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 1'));
    await goTo(newPath('SELECT 2'));
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2'));
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  it('?sql= 이 없어지면 편집기가 빈다', async () => {
    renderRoutes(newPath('SELECT 1'));
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 1'));
    await goTo('/analytics/queries/new');
    await waitFor(async () => expect(await readEditorSql()).toBe(''));
  });

  it('편집한 뒤 다른 ?sql= 링크를 누르면 확인을 묻고, 「이탈」해야 새 SQL 로 바뀐다', async () => {
    const { user, location } = renderRoutes(newPath('SELECT 1'));
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 1'));
    await act(() => editEditorSql({ append: ' -- mine' }));
    await user.click(screen.getByRole('link', { name: '다른 SQL 열기' }));
    const confirm = await screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' });
    expect(await readEditorSql()).toBe('SELECT 1 -- mine');
    expect(location()).toBe(newPath('SELECT 1'));

    await user.click(within(confirm).getByRole('button', { name: '이탈' }));
    await waitFor(async () => expect(await readEditorSql()).toBe('SELECT 2'));
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  /** 실행 응답을 붙든 채 (before 를 하고) to 로 옮긴 뒤 response 로 끝낸다 */
  async function runThenLeave(
    from: string,
    to: string,
    response: () => Response,
    { before, handlers = [] }: { before?: (user: ReturnType<typeof renderRoutes>['user']) => Promise<void>; handlers?: Parameters<typeof renderRoutes>[1] } = {},
  ) {
    const gate = createGate();
    let requested = false;
    const { user } = renderRoutes(from, [
      http.post(`${API}/analytics/queries/execute`, async () => {
        requested = true;
        await gate.promise;
        return response();
      }),
      ...handlers,
    ]);
    const run = await screen.findByRole('button', { name: '실행' });
    await waitFor(() => expect(run).toBeEnabled());
    await user.click(run);
    await waitFor(() => expect(requested).toBe(true));
    await before?.(user);
    await goTo(to);
    await releaseAndProcess(gate.release, 'POST', '/analytics/queries/execute');
  }

  const rows2 = () => HttpResponse.json(createQueryResult());

  it('떠난 뒤 온 실행 성공은 토스트에 그 쿼리 이름을 붙인다', async () => {
    await runThenLeave('/analytics/queries/1', '/analytics/queries/2', rows2);
    await findToast(/쿼리 "query-1" — 2행 반환 \(42ms\)/);
  });

  it('떠난 뒤 온 실행 실패는 토스트에 그 쿼리 이름과 서버 문구를 함께 보인다', async () => {
    await runThenLeave('/analytics/queries/1', '/analytics/queries/2', () =>
      HttpResponse.json({ status: 500, message: '늦은 실행 실패' }, { status: 500 }),
    );
    await findToast(/쿼리 "query-1" — 늦은 실행 실패/);
  });

  it('떠난 뒤 온 SQL 오류(200 + error)는 토스트에 그 쿼리 이름과 이유를 함께 보인다', async () => {
    await runThenLeave('/analytics/queries/1', '/analytics/queries/2', () =>
      HttpResponse.json(createQueryResult({ error: 'column x does not exist' })),
    );
    await findToast(/쿼리 "query-1" — 쿼리 실행 오류\. column x does not exist/);
  });

  it('저장 전 새 쿼리의 늦은 결과는 「새 쿼리」로 알린다', async () => {
    await runThenLeave(newPath('SELECT 1'), newPath('SELECT 2'), rows2);
    await findToast(/쿼리 "새 쿼리" — 2행 반환/);
  });

  it('실행 중 이름을 붙여 저장한 새 쿼리의 늦은 결과는 저장한 이름으로 알린다', async () => {
    const save = async (user: ReturnType<typeof renderRoutes>['user']) => {
      await user.click(toolbarSave());
      await user.click(within(await screen.findByRole('dialog', { name: '새 쿼리' })).getByRole('button', { name: '만들기' }));
      await findTitle('query-1');
    };
    await runThenLeave(newPath('SELECT 1'), '/analytics/queries/2', rows2, {
      before: save,
      handlers: [http.post(`${API}/analytics/queries`, () => HttpResponse.json(queryOf(1), { status: 201 }))],
    });
    await findToast(/쿼리 "query-1" — 2행 반환/);
  });
});

describe('실행 버튼 초점 유지 (WD-1977)', () => {
  const responses: [string, () => Response][] = [
    ['성공', () => HttpResponse.json(createQueryResult())],
    ['500 실패', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })],
    ['쿼리 오류(200 error)', () => HttpResponse.json(createQueryResult({ error: '문법 오류', columns: [], rows: [] }))],
  ];

  it.each(responses)('키보드로 실행하면 실행 중·%s 뒤에도 초점이 「실행」에 남는다', async (_name, response) => {
    const gate = createGate();
    const run = captureRequests('POST', '/analytics/queries/execute', async () => {
      await gate.promise;
      return response();
    });
    const { user } = renderSaved(createSavedQuery(), [run.handler]);
    await findTitle();
    const button = screen.getByRole('button', { name: '실행' });
    await waitFor(() => expect(button).toBeEnabled());
    button.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(run.calls).toHaveLength(1));

    // 실행 중: 초점 유지 + 네이티브 disabled 가 아니라 aria-disabled
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    await user.keyboard('{Enter}');
    expect(run.calls).toHaveLength(1);

    gate.release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(button).toHaveFocus();
    expect(run.calls).toHaveLength(1);
    // 누르고 있던 Enter 의 반복은 기본 동작(click)을 취소한다
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
  });
});

describe('저장 창 제출 버튼의 초점 (WD-1977)', () => {
  it('저장 중에는 disabled 가 아니라 aria-disabled 로 잠겨, 실패한 뒤에도 초점이 「만들기」에 남는다', async () => {
    const gate = createGate();
    const post = captureRequests('POST', '/analytics/queries', async () => {
      await gate.promise;
      return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '저장 실패' }, { status: 500 });
    });
    const { user } = renderNew({ sql: 'SELECT 1', handlers: [post.handler] });
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' });
    await user.click(toolbarSave());
    const dialog = await screen.findByRole('dialog', { name: '새 쿼리' });
    await user.type(within(dialog).getByRole('textbox', { name: '이름' }), '내 쿼리');
    const submit = within(dialog).getByRole('button', { name: '만들기' });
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
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('저장 실패');
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-disabled'));
    expect(submit).toHaveFocus();
    expect(post.calls).toHaveLength(1);
  });
});
