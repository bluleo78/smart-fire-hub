import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { offlineMessage } from '../../../hooks/useOnlineStatus';
import { ExportDialog } from './ExportDialog';

const estimateExport = vi.fn();
// 체크박스가 그려질 때마다 checked 값을 적는다 — 옛 선택이 한 프레임이라도 그려졌는지 렌더 단위로 본다(DOM 변화 관찰은 같은 텍스트 노드 갱신을 놓친다)
const checkedLog: boolean[] = [];
vi.mock('../../../components/ui/checkbox', () => ({
  Checkbox: ({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: () => void }) => {
    checkedLog.push(checked);
    return <input type="checkbox" role="checkbox" aria-checked={checked} checked={checked} onChange={onCheckedChange} />;
  },
}));
vi.mock('../../../api/exports', () => ({
  exportsApi: { estimateExport: (...args: unknown[]) => estimateExport(...args) },
}));

/**
 * ExportDialog 재오픈 초기화 시험 (WD-1341 리뷰 후속).
 * 0개로 닫았다 다시 열 때 옛 선택(빨간 안내·비활성 버튼)이 첫 프레임에 그려졌다 지워지면 번쩍임이 된다 —
 * 초기화를 렌더 중에 해서 옛 선택이 DOM 에 한 번도 그려지지 않아야 한다. 다시 시도하는 단언은 useEffect 로 되돌려도 통과하므로
 * 체크박스가 그려질 때마다 값을 적어 옛 선택이 한 번도 그려지지 않았는지 본다.
 */
const HINT = '컬럼을 1개 이상 선택하세요';

function renderDialog(client: QueryClient, open: boolean, datasetId = 1) {
  return (
    <QueryClientProvider client={client}>
      <ExportDialog open={open} onOpenChange={() => {}} datasetId={datasetId} datasetName="고객" />
    </QueryClientProvider>
  );
}

describe('ExportDialog 재오픈', () => {
  beforeEach(() => {
    estimateExport.mockReset();
    estimateExport.mockResolvedValue({
      data: {
        rowCount: 2,
        async: false,
        hasGeometryColumn: false,
        columns: [
          { columnName: 'row_id', displayName: 'row_id', isGeometry: false },
          { columnName: 'val', displayName: 'val', isGeometry: false },
        ],
      },
    });
  });

  it('0개로 닫았다 다시 열면 옛 안내가 한 번도 그려지지 않고 전체 선택으로 열린다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    const { rerender } = render(renderDialog(client, true));
    await user.click(await screen.findByRole('button', { name: '선택 해제' }));
    expect(await screen.findByText(HINT)).toBeTruthy();

    rerender(renderDialog(client, false));
    await waitFor(() => expect(screen.queryByText(HINT)).toBeNull());

    checkedLog.length = 0;
    await act(async () => {
      rerender(renderDialog(client, true));
    });
    // 다시 열린 뒤 그려진 체크박스는 한 번도 해제 상태가 아니었다
    expect(checkedLog.length).toBeGreaterThan(0);
    expect(checkedLog.every(Boolean)).toBe(true);
    expect(screen.queryByText(HINT)).toBeNull();
    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'true']);
  });

  it('열린 채로 다른 데이터셋으로 바뀌어도(추정치가 캐시에 있어도) 옛 0개 선택·안내가 한 번도 그려지지 않는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // 두 번째 데이터셋의 추정치를 미리 캐시에 두어, 바뀐 첫 렌더부터 내용이 그려지게 한다
    client.setQueryData(['export-estimate', 2, undefined], {
      rowCount: 1,
      async: false,
      hasGeometryColumn: false,
      columns: [{ columnName: 'a', displayName: 'a', isGeometry: false }],
    });
    const user = userEvent.setup();
    const { rerender } = render(renderDialog(client, true, 1));
    await user.click(await screen.findByRole('button', { name: '선택 해제' }));
    expect(await screen.findByText(HINT)).toBeTruthy();

    checkedLog.length = 0;
    await act(async () => {
      rerender(renderDialog(client, true, 2));
    });
    expect(checkedLog.length).toBeGreaterThan(0);
    expect(checkedLog.every(Boolean)).toBe(true);
    expect(screen.queryByText(HINT)).toBeNull();
    expect((await screen.findAllByRole('checkbox')).map((b) => b.getAttribute('aria-checked'))).toEqual(['true']);
  });
});

/**
 * 두 글 사이의 공백 글자 시험 (WD-1769). 접근성 이름은 happy-dom 이 공백을 스스로 넣으므로 DOM 글자(textContent)를 본다.
 */
describe('ExportDialog 글 사이 공백 (WD-1769)', () => {
  beforeEach(() => {
    estimateExport.mockReset();
  });

  function renderOpen() {
    render(renderDialog(new QueryClient({ defaultOptions: { queries: { retry: false } } }), true));
  }

  it('컬럼 이름과 「(GEOMETRY)」, 「행」과 대용량 안내가 띄어진다', async () => {
    estimateExport.mockResolvedValue({
      data: {
        rowCount: 200000,
        async: true,
        hasGeometryColumn: true,
        columns: [
          { columnName: 'geom', displayName: 'geom', isGeometry: true },
          { columnName: 'val', displayName: 'val', isGeometry: false },
        ],
      },
    });
    renderOpen();

    const geometry = await screen.findByText('(GEOMETRY)');
    expect(geometry.closest('label')?.textContent).toBe('geom (GEOMETRY)');
    expect(screen.getByText('val').closest('label')?.textContent).toBe('val');
    expect(screen.getByText('(대용량 — 비동기 내보내기)').closest('p')?.textContent).toBe(
      '총 200,000행 (대용량 — 비동기 내보내기)',
    );
  });

  it('바로 받는 내보내기는 행 수 뒤에 공백이 남지 않는다', async () => {
    estimateExport.mockResolvedValue({
      data: {
        rowCount: 2,
        async: false,
        hasGeometryColumn: false,
        columns: [{ columnName: 'val', displayName: 'val', isGeometry: false }],
      },
    });
    renderOpen();

    expect((await screen.findByText('2')).closest('p')?.textContent).toBe('총 2행');
  });
});

/** 추정 조회 성공 응답 — 지오메트리 없는 컬럼 하나(WD-1804 시험들이 함께 쓴다) */
const success = {
  data: {
    rowCount: 2,
    async: false,
    hasGeometryColumn: false,
    columns: [{ columnName: 'val', displayName: 'val', isGeometry: false }],
  },
};

/**
 * 포맷 선택 상태 시험 (WD-1804) — 색으로만 보이던 선택을 접근성 트리(묶음 이름·눌림 상태)로 확인한다.
 */
describe('ExportDialog 포맷 선택 상태 (WD-1804)', () => {
  beforeEach(() => {
    estimateExport.mockReset();
    estimateExport.mockResolvedValue(success);
  });

  it('고른 포맷이 「포맷 선택」 묶음 안에서 눌림으로 드러나고 바꾸면 함께 바뀐다', async () => {
    const user = userEvent.setup();
    render(renderDialog(new QueryClient({ defaultOptions: { queries: { retry: false } } }), true));

    const group = await screen.findByRole('group', { name: '포맷 선택' });
    const pressed = () =>
      within(group)
        .getAllByRole('button')
        .map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
    expect(pressed()).toEqual([['CSV', 'true'], ['Excel', 'false'], ['GeoJSON', 'false']]);

    await user.click(within(group).getByRole('button', { name: 'Excel' }));
    expect(pressed()).toEqual([['CSV', 'false'], ['Excel', 'true'], ['GeoJSON', 'false']]);
  });
});

/**
 * 추정 조회 실패·오프라인 멈춤 시험 (WD-1804) — 예전에는 제목과 꺼진 버튼만 남았다.
 */
describe('ExportDialog 추정 조회 실패 (WD-1804)', () => {
  const FAILED = '내보내기 정보를 불러오지 못했습니다.';
  const FORBIDDEN = '이 데이터셋을 내보낼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
  const httpError = (status: number, data?: unknown) =>
    new AxiosError('x', undefined, undefined, undefined, { status, data } as AxiosResponse);
  const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const exportButton = () => screen.getByRole('button', { name: '내보내기' }) as HTMLButtonElement;
  const retryButton = () => screen.queryByRole('button', { name: '다시 시도' });

  beforeEach(() => {
    estimateExport.mockReset();
  });

  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it('500 이면 안내와 「다시 시도」를 보이고, 성공하면 원래 내용이 나온다', async () => {
    estimateExport.mockRejectedValueOnce(httpError(500)).mockResolvedValue(success);
    const user = userEvent.setup();
    render(renderDialog(newClient(), true));

    expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
    expect(exportButton().disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('group', { name: '포맷 선택' })).toBeTruthy();
    expect(exportButton().disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(retryButton()).toBeNull();
    expect(estimateExport).toHaveBeenCalledTimes(2);
  });

  it('서버가 준 까닭이 있으면 그 문구를 보인다', async () => {
    estimateExport.mockRejectedValue(httpError(500, { message: '집계 서버 오류' }));
    render(renderDialog(newClient(), true));

    expect((await screen.findByRole('alert')).textContent).toBe('집계 서버 오류');
  });

  it('403 이면 권한 안내만 보이고 「다시 시도」는 없다', async () => {
    estimateExport.mockRejectedValue(httpError(403));
    render(renderDialog(newClient(), true));

    expect((await screen.findByText(FORBIDDEN)).closest('[role="status"]')).not.toBeNull();
    expect(retryButton()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('다시 해도 같은 400 이면 「다시 시도」가 없다', async () => {
    estimateExport.mockRejectedValue(httpError(400));
    render(renderDialog(newClient(), true));

    expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
    expect(retryButton()).toBeNull();
  });

  it('오프라인으로 조회가 멈추면 연결 대기 안내를 보이고 연결되면 이어 받는다', async () => {
    estimateExport.mockResolvedValue(success);
    onlineManager.setOnline(false);
    render(renderDialog(newClient(), true));

    expect(await screen.findByText(offlineMessage('내보내기 정보를'))).toBeTruthy();
    expect(estimateExport).not.toHaveBeenCalled();

    act(() => onlineManager.setOnline(true));
    expect(await screen.findByRole('group', { name: '포맷 선택' })).toBeTruthy();
  });

  it('실패한 창을 닫았다 다시 열면 새로 조회해 내용이 나온다', async () => {
    estimateExport.mockRejectedValueOnce(httpError(500)).mockResolvedValue(success);
    const client = newClient();
    const { rerender } = render(renderDialog(client, true));
    await screen.findByRole('alert');

    rerender(renderDialog(client, false));
    rerender(renderDialog(client, true));
    expect(await screen.findByRole('group', { name: '포맷 선택' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(estimateExport).toHaveBeenCalledTimes(2);
  });

  it('받아 둔 내용이 있으면 다시 열 때 재조회가 실패해도 내용이 남는다 — 유지 확인용', async () => {
    estimateExport.mockResolvedValueOnce(success).mockRejectedValue(httpError(500));
    const client = newClient();
    const { rerender } = render(renderDialog(client, true));
    await screen.findByText('val');

    rerender(renderDialog(client, false));
    await act(async () => {
      rerender(renderDialog(client, true));
    });
    await waitFor(() =>
      expect(client.getQueryState(['export-estimate', 1, undefined])?.status).toBe('error'),
    );
    expect(estimateExport).toHaveBeenCalledTimes(2);
    expect(screen.getByText('val')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
