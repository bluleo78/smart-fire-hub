/**
 * SQL 쿼리 이력 팝오버(SqlQueryHistory) 화면 시험 (WD-1436 기타 탭) — sql-query-history.spec.ts 를 옮겼다.
 * 옮김: 이력 없음 안내, 쿼리 종류별 배지(INSERT/UPDATE/DELETE/기타), 실패 표시와 오류문, 이력 항목 선택 시 에디터 채움,
 *       서버가 SQL 을 가린 행(WD-1409)의 안내·선택 불가·규모 숨김. 남긴 것: 이력 선택 대표 흐름 1건(@wiring).
 * 이력 팝오버는 데이터 탭의 SQL 편집기 안에 있어 데이터 탭을 올려 「SQL」 → 「이력」 순으로 연다.
 */
import { EditorView } from '@codemirror/view';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import { API,renderDataTabScreen } from '../dataTest.test-helpers';

const dataset = createDatasetDetail({ id: 1 });

/** 쿼리 이력 레코드 */
function makeHistory(o: {
  id?: number;
  queryType: string;
  sql: string | null;
  sqlHidden?: boolean;
  success?: boolean;
  affectedRows?: number;
  executionTimeMs?: number;
  error?: string | null;
}) {
  return {
    id: o.id ?? 1,
    queryType: o.queryType,
    sql: o.sql,
    sqlHidden: o.sqlHidden ?? false,
    success: o.success ?? true,
    affectedRows: o.affectedRows ?? 0,
    executionTimeMs: o.executionTimeMs ?? 10,
    error: o.error ?? null,
    executedAt: '2024-01-01T00:00:00Z',
  };
}

/** 페이지네이션 래퍼 */
/** 이력 응답을 주고 데이터 탭 → 「SQL」 → 「이력」 팝오버를 연다 */
async function openHistory(items: unknown[]) {
  const view = renderDataTabScreen(dataset, [], {
    handlers: [http.get(API + '/datasets/1/queries', () => HttpResponse.json(createPageResponse(items)))],
  });
  await view.user.click(await screen.findByRole('button', { name: /SQL/ }));
  await view.user.click(await screen.findByRole('button', { name: '이력' }));
  await screen.findByText('쿼리 이력');
  return view;
}

/** 에디터에 들어 있는 SQL */
async function editorText() {
  const editor = await screen.findByRole('textbox', { name: '데이터셋 SQL 쿼리 편집' });
  const view = EditorView.findFromDOM(editor.closest('.cm-editor') as HTMLElement);
  if (!view) throw new Error('편집기 상태를 찾지 못했다');
  return view.state.doc.toString();
}

/** 이력 행(버튼) — 가린 행·보이는 행을 글자로 찾는다 */
const rowButton = (text: string | RegExp) => screen.getAllByRole('button').find((b) => (typeof text === 'string' ? b.textContent?.includes(text) : text.test(b.textContent ?? '')))!;

describe('SqlQueryHistory — 쿼리 이력 팝오버', () => {
  it('이력이 없으면 "이력이 없습니다." 메시지가 표시된다', async () => {
    await openHistory([]);
    expect(await screen.findByText('이력이 없습니다.')).toBeInTheDocument();
  });

  it.each([
    { type: 'INSERT', sql: 'INSERT INTO tbl VALUES (1)', rows: 1, variant: 'default' },
    { type: 'UPDATE', sql: 'UPDATE tbl SET col=1', rows: 3, variant: 'outline' },
    { type: 'DELETE', sql: 'DELETE FROM tbl WHERE id=1', rows: 1, variant: 'destructive' },
    { type: 'CREATE', sql: 'CREATE TABLE tbl (id INT)', rows: 0, variant: 'secondary' },
  ])('$type 쿼리 이력 — $variant 배지와 SQL·처리 행 수가 표시된다', async ({ type, sql, rows, variant }) => {
    await openHistory([makeHistory({ queryType: type, sql, affectedRows: rows })]);
    const badge = (await screen.findAllByText(type)).find((el) => el.getAttribute('data-slot') === 'badge')!;
    expect(badge).toHaveAttribute('data-variant', variant);
    expect(screen.getByText(sql)).toBeInTheDocument();
    expect(screen.getByText(rows + '행 | 10ms')).toBeInTheDocument();
  });

  it('success=false 이력 — 「실패」와 오류 메시지가 표시된다', async () => {
    await openHistory([makeHistory({ queryType: 'SELECT', sql: 'SELECT * FROM bad_table', success: false, error: '테이블을 찾을 수 없습니다' })]);
    expect(await screen.findByText('실패')).toBeInTheDocument();
    expect(screen.getByText('테이블을 찾을 수 없습니다')).toBeInTheDocument();
  });

  it('이력 항목을 누르면 해당 SQL 이 에디터에 채워지고 팝오버가 닫힌다', async () => {
    const targetSql = 'SELECT id, name FROM incidents LIMIT 10';
    const view = await openHistory([makeHistory({ queryType: 'SELECT', sql: targetSql, affectedRows: 10 })]);
    await view.user.click(await screen.findByText(targetSql));

    await waitFor(() => expect(screen.queryByText('쿼리 이력')).not.toBeInTheDocument());
    expect(await editorText()).toBe(targetSql);
  });

  // WD-1409: 서버가 SQL 을 null 로 가린 행(열람 불가·판정 불가)은 중립 안내만 보이고 선택되지 않는다.
  it('가린 쿼리 이력 행은 SQL 대신 안내를 보이고 눌러도 에디터를 채우지 않는다 (WD-1409)', async () => {
    const view = await openHistory([
      makeHistory({ id: 1, queryType: 'SELECT', sql: null, error: null, sqlHidden: true, success: false }),
      makeHistory({ id: 2, queryType: 'SELECT', sql: 'SELECT 1' }),
    ]);
    expect(await screen.findByText('표시할 수 없는 쿼리입니다')).toBeInTheDocument();
    // 가리는 까닭을 권한으로 단정하지 않는다(파싱 불가·판정 조회 실패도 가림 — 리뷰 후속)
    expect(screen.queryByText('열람 권한이 없는 데이터를 참조한 쿼리입니다')).not.toBeInTheDocument();
    expect(screen.getByText('실패')).toBeInTheDocument();
    const hiddenRow = rowButton('표시할 수 없는 쿼리입니다');
    expect(hiddenRow).toBeDisabled();

    // 가린 행을 눌러도 onSelect 가 불리지 않아 에디터 내용이 그대로여야 한다(null·빈 값 주입 방지)
    const before = await editorText();
    await view.user.click(hiddenRow);
    expect(await editorText()).toBe(before);
    expect(before).not.toContain('SELECT 1');
    expect(screen.getByText('쿼리 이력')).toBeInTheDocument();

    // 보이는 행은 그대로 선택된다 → 팝오버가 닫히고 에디터에 SQL 이 들어간다
    await view.user.click(screen.getByText('SELECT 1'));
    await waitFor(() => expect(screen.queryByText('쿼리 이력')).not.toBeInTheDocument());
    expect(await editorText()).toContain('SELECT 1');
  });

  // WD-1409 리뷰 후속: 성공한 가린 행에도 「N행 | Nms」 실행 규모를 그리지 않는다(가린 데이터셋에 몇 행을 건드렸는지 노출 방지).
  it('성공한 가린 이력 행은 처리 행 수·소요 시간을 보이지 않는다 (WD-1409)', async () => {
    await openHistory([
      // 서버는 0 으로 지워 보내지만, 옛 서버 응답(값이 남은 경우)에서도 그리지 않는지 보려고 값을 넣는다
      makeHistory({ id: 1, queryType: 'INSERT', sql: null, error: null, sqlHidden: true, success: true, affectedRows: 523, executionTimeMs: 12 }),
      makeHistory({ id: 2, queryType: 'SELECT', sql: 'SELECT 1', affectedRows: 7, executionTimeMs: 3 }),
    ]);
    await screen.findByText('표시할 수 없는 쿼리입니다');
    const hiddenRow = rowButton('표시할 수 없는 쿼리입니다');
    expect(hiddenRow).not.toHaveTextContent('523행');
    expect(hiddenRow).not.toHaveTextContent('12ms');
    // 보이는 행의 규모는 그대로
    expect(within(rowButton('SELECT 1')).getByText('7행 | 3ms')).toBeInTheDocument();
  });
});
