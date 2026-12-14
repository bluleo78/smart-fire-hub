/**
 * SchemaExplorer memo 재렌더 단위 테스트 (WD-1075)
 *
 * 내부 Input 을 렌더 횟수 스파이로 바꿔야 해서 WD-912 시험(SchemaExplorer.test.tsx, 실제 Input 사용)과 파일을 나눈다.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentProps, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createSchemaColumn, createSchemaTableList } from '../../../../e2e/factories/analytics.factory';
import { SchemaExplorer } from './SchemaExplorer';

type Props = ComponentProps<typeof SchemaExplorer>;

// WD-1075: SchemaExplorer 가 실제로 다시 그려졌는지 보려고 내부 Input 의 렌더 횟수를 센다.
// (Profiler 는 부모가 새로 만든 Profiler 요소 자체가 렌더돼 memo 가 막은 경우에도 onRender 가 불려 쓸 수 없다)
const inputRenders = vi.hoisted(() => vi.fn());
// WD-1284: 테이블 줄이 다시 그려진 횟수 — 줄마다 Table2 아이콘을 한 번 그리므로 아이콘 렌더 횟수로 센다
const rowRenders = vi.hoisted(() => vi.fn());
vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  Table2: () => {
    rowRenders();
    return null;
  },
}));
vi.mock('../../../components/ui/input', () => ({
  Input: (props: Record<string, unknown>) => {
    inputRenders();
    return <input {...props} />;
  },
}));

describe('SchemaExplorer 재렌더 (WD-1075)', () => {
  it('부모의 무관한 상태가 바뀌어도 같은 props 면 다시 그리지 않는다', () => {
    inputRenders.mockClear();
    // 안정된 props — 테스트 본문에서 한 번만 만들어 두어 부모가 다시 그려져도 참조가 바뀌지 않는다
    const stableTables: Props['tables'] = [
      { tableName: 'orders', columns: [{ columnName: 'id', dataType: 'integer' }] } as Props['tables'][number],
    ];
    const stableInsert = () => {};
    const stableRetry = () => {};

    function Parent() {
      const [n, setN] = useState(0);
      return (
        <div>
          <button onClick={() => setN(n + 1)}>입력 {n}</button>
          <SchemaExplorer tables={stableTables} onInsertAtCursor={stableInsert} onRetry={stableRetry} />
        </div>
      );
    }

    render(<Parent />);
    expect(inputRenders).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /입력/ }));
    fireEvent.click(screen.getByRole('button', { name: /입력/ }));
    // 마운트 1회만 — memo 가 없으면 부모 상태 변경마다 다시 그려 3회가 된다
    expect(inputRenders).toHaveBeenCalledTimes(1);
  });

  it('검색칸에 글자를 칠 때 테이블 줄은 지연된 결과가 나올 때 한 번만 다시 그린다 (WD-1284)', () => {
    const stableTables: Props['tables'] = ['orders', 'products', 'users'].map(
      (tableName) =>
        ({ tableName, columns: [{ columnName: 'id', dataType: 'integer' }] }) as Props['tables'][number],
    );
    const stableInsert = () => {};
    const stableRetry = () => {};
    rowRenders.mockClear();

    render(<SchemaExplorer tables={stableTables} onInsertAtCursor={stableInsert} onRetry={stableRetry} />);
    expect(rowRenders).toHaveBeenCalledTimes(3);

    // 'o' 는 orders·products 에 걸려 목록이 2줄로 줄어든다. orders·products 는 이름으로 걸려 같은 객체·같은 펼침·같은 활성이라
    // 줄 memo(WD-1395)로 건너뛰어 3 + 0 = 3 이다 — 목록 memo 가 없으면 8, 줄 memo 가 없으면 5.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'o' } });
    expect(rowRenders).toHaveBeenCalledTimes(3);
  });
});

/**
 * 펼침·접기 성능 (WD-1395) — 예전에는 테이블 하나를 펼치면 새 Set 이 목록 props 로 내려가 150개 줄이 전부 다시 그려졌다.
 * 이제 줄이 memo 컴포넌트라 펼침이 바뀐 줄(과 활성 줄이 옮겨 간 직전 줄)만 다시 그려진다.
 * E2E 의 줄별 커밋 카운터(__E2E__ 빌드 전용) 대신, 줄마다 한 번 그리는 Table2 아이콘 렌더 횟수의 증가분으로 센다.
 */
describe('SchemaExplorer 펼침·접기 재렌더 (WD-1395)', () => {
  const columns = () => [
    createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
    createSchemaColumn({ columnName: 'name', displayName: '이름' }),
    createSchemaColumn({ columnName: 'part', displayName: '부품' }),
    createSchemaColumn({ columnName: 'region', displayName: '지역' }),
  ];
  const tables = createSchemaTableList(150, { tablePrefix: 'perf_ds_', datasetPrefix: '성능 데이터셋 ', columns });
  // 컬럼은 id/name/region — 검색어 perf_ds_1 이 컬럼에 걸리지 않아 이름으로만 걸린 줄의 table 객체가 그대로다
  const searchTables = createSchemaTableList(150, {
    tablePrefix: 'perf_ds_',
    datasetPrefix: '성능 데이터셋 ',
    columns: () => columns().filter((c) => c.columnName !== 'part'),
  });
  const stableInsert = () => {};
  const stableRetry = () => {};
  const row = (name: string) => screen.getByRole('button', { name });
  const search = (value: string) =>
    fireEvent.change(screen.getByRole('textbox', { name: '테이블 · 컬럼 검색' }), { target: { value } });
  const expanded = () => screen.getByRole('group', { name: /테이블 목록/ }).querySelectorAll('button[aria-expanded="true"]').length;

  it('테이블 하나를 펼치고 접어도 다른 줄은 다시 그리지 않는다', async () => {
    const user = userEvent.setup();
    rowRenders.mockClear();
    render(<SchemaExplorer tables={tables} onInsertAtCursor={stableInsert} onRetry={stableRetry} />);
    expect(rowRenders).toHaveBeenCalledTimes(150);

    rowRenders.mockClear();
    await user.click(row('perf_ds_75'));
    expect(row('perf_ds_75')).toHaveAttribute('aria-expanded', 'true');
    // 클릭 = 포커스(활성 줄 이동: 직전 활성 perf_ds_1 과 perf_ds_75 가 그려진다) + 토글(perf_ds_75 한 번 더) — 150줄이 아니라 이 세 번뿐이다
    expect(rowRenders).toHaveBeenCalledTimes(3);

    rowRenders.mockClear();
    await user.click(row('perf_ds_75'));
    expect(row('perf_ds_75')).toHaveAttribute('aria-expanded', 'false');
    expect(rowRenders).toHaveBeenCalledTimes(1);
  });

  it('검색 중 자동 펼침 줄을 접어도 다른 줄은 다시 그리지 않는다', async () => {
    const user = userEvent.setup();
    render(<SchemaExplorer tables={tables} onInsertAtCursor={stableInsert} onRetry={stableRetry} />);
    search('p');
    await waitFor(() => expect(expanded()).toBe(10));

    rowRenders.mockClear();
    await user.click(row('perf_ds_2'));
    await waitFor(() => expect(row('perf_ds_2')).toHaveAttribute('aria-expanded', 'false'));
    expect(expanded()).toBe(9);
    // 활성 이동(perf_ds_1·perf_ds_2) + 토글(perf_ds_2) — 이 세 번뿐이다
    expect(rowRenders).toHaveBeenCalledTimes(3);
  });

  it('검색어가 바뀌어도 이름으로 남은 줄은 다시 그리지 않고, 검색을 지우면 걸러졌던 줄만 새로 그린다', async () => {
    const user = userEvent.setup();
    render(<SchemaExplorer tables={searchTables} onInsertAtCursor={stableInsert} onRetry={stableRetry} />);
    // 검색어 perf_ds_1 에 이름으로 남는 줄: 1, 10~19, 100~150 (62개)
    const kept = searchTables.filter((t) => t.tableName.includes('perf_ds_1')).length;
    expect(kept).toBe(62);

    rowRenders.mockClear();
    search('perf_ds_1');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'perf_ds_2' })).not.toBeInTheDocument()); // 지연 렌더 끝
    expect(rowRenders).toHaveBeenCalledTimes(0);

    // 검색 지움: 남아 있던 줄은 그대로, 걸러졌던 88줄만 새로 마운트된다
    rowRenders.mockClear();
    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^perf_ds_\d+$/ })).toHaveLength(150));
    expect(rowRenders).toHaveBeenCalledTimes(150 - kept);
  });
});
