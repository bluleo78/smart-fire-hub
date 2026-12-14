/**
 * QueryEditorPage 저장 대화상자 폴더 칸 (WD-1517)
 *
 * 폴더 칸이 「검색 + 새 폴더 이름 직접 입력」 콤보박스로 바뀐 뒤에도 저장 payload 규약이 그대로인지 고정한다.
 * 신규 저장은 `folder: 값 || null`, 수정은 `folder: 값`(「폴더 없음」은 ''). api 계층만 모킹해 화면 전체를 그린다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SavedQuery } from '../../types/analytics';

const api = vi.hoisted(() => ({
  getSchema: vi.fn(),
  getFolders: vi.fn(),
  getQuery: vi.fn(),
  createQuery: vi.fn(),
  updateQuery: vi.fn(),
}));
vi.mock('../../api/analytics', () => ({ analyticsApi: api }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1 } }) }));

import QueryEditorPage from './QueryEditorPage';

/** 수정 화면용 저장 쿼리 — 폴더 「운영」에 들어 있다 */
const EXISTING: SavedQuery = {
  id: 7,
  name: '월간 매출',
  description: null,
  sqlText: 'SELECT 1',
  datasetId: null,
  datasetName: null,
  folder: '운영',
  isShared: false,
  createdByName: '관리자',
  createdBy: 1,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  chartCount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getSchema.mockResolvedValue({
    data: { dialect: 'POSTGRESQL', schema: 'public', tables: [] },
  });
  api.getFolders.mockResolvedValue({ data: ['운영', '분석'] });
  api.getQuery.mockResolvedValue({ data: EXISTING });
  api.createQuery.mockResolvedValue({ data: { ...EXISTING, id: 99, name: '새 쿼리' } });
  api.updateQuery.mockResolvedValue({ data: EXISTING });
});

/** 새 쿼리(`/new?sql=`) 또는 기존 쿼리(`/7`) 화면을 그린다 */
function renderPage(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/analytics/queries/new" element={<QueryEditorPage />} />
          <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 툴바 「저장」 버튼을 눌러 저장 대화상자를 열고 대화상자를 돌려준다 */
async function openSaveDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '저장' }));
  return screen.findByRole('dialog');
}

describe('QueryEditorPage 저장 대화상자 폴더 콤보박스', () => {
  it('기존 폴더 목록(getFolders)이 대화상자 콤보박스에 나온다', async () => {
    const user = userEvent.setup();
    renderPage('/analytics/queries/new?sql=SELECT%201');
    const dialog = await openSaveDialog(user);
    // 폴더 목록은 비동기로 들어오므로 열린 팝업에서 기다린다
    await user.click(within(dialog).getByRole('combobox', { name: '폴더' }));
    expect(await screen.findByRole('option', { name: '운영' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '분석' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '폴더 없음' })).toBeInTheDocument();
    // 새 이름을 칠 수 있는 입력 칸이 있다(옛 Select 에는 없었다)
    expect(screen.getByPlaceholderText('폴더 검색 또는 새 폴더 이름 입력')).toBeInTheDocument();
  });

  it('새 폴더 「분기 보고」 를 고르고 만들면 createQuery payload folder 가 "분기 보고"', async () => {
    const user = userEvent.setup();
    renderPage('/analytics/queries/new?sql=SELECT%201');
    const dialog = await openSaveDialog(user);
    await user.click(within(dialog).getByRole('combobox', { name: '폴더' }));
    await user.type(screen.getByPlaceholderText('폴더 검색 또는 새 폴더 이름 입력'), '분기 보고');
    await user.click(await screen.findByRole('option', { name: '새 폴더 「분기 보고」' }));
    // 고른 새 폴더 이름이 폴더 칸에 보인다
    expect(within(dialog).getByRole('combobox', { name: '폴더' })).toHaveTextContent('분기 보고');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(api.createQuery).toHaveBeenCalledTimes(1));
    expect(api.createQuery.mock.calls[0][0]).toMatchObject({ folder: '분기 보고' });
  });

  it('폴더를 고르지 않으면 folder 가 null', async () => {
    const user = userEvent.setup();
    renderPage('/analytics/queries/new?sql=SELECT%201');
    const dialog = await openSaveDialog(user);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(api.createQuery).toHaveBeenCalledTimes(1));
    expect(api.createQuery.mock.calls[0][0].folder).toBeNull();
  });

  it('기존 쿼리 수정에서 폴더를 새 이름으로 바꾸면 updateQuery payload folder 가 새 이름', async () => {
    const user = userEvent.setup();
    renderPage('/analytics/queries/7');
    const dialog = await openSaveDialog(user);
    const trigger = within(dialog).getByRole('combobox', { name: '폴더' });
    // 수정 화면은 지금 폴더를 채워 연다
    await waitFor(() => expect(trigger).toHaveTextContent('운영'));
    await user.click(trigger);
    await user.type(screen.getByPlaceholderText('폴더 검색 또는 새 폴더 이름 입력'), '감사');
    await user.click(await screen.findByRole('option', { name: '새 폴더 「감사」' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(api.updateQuery).toHaveBeenCalledTimes(1));
    expect(api.updateQuery.mock.calls[0][0]).toBe(7);
    expect(api.updateQuery.mock.calls[0][1]).toMatchObject({ folder: '감사' });
  });

  it('수정에서 「폴더 없음」 을 고르면 folder 가 ""', async () => {
    const user = userEvent.setup();
    renderPage('/analytics/queries/7');
    const dialog = await openSaveDialog(user);
    const trigger = within(dialog).getByRole('combobox', { name: '폴더' });
    await waitFor(() => expect(trigger).toHaveTextContent('운영'));
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: '폴더 없음' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(api.updateQuery).toHaveBeenCalledTimes(1));
    expect(api.updateQuery.mock.calls[0][1].folder).toBe('');
  });
});
