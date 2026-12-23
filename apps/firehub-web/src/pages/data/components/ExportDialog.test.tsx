import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
