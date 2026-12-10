/**
 * SchemaExplorer memo 재렌더 단위 테스트 (WD-1075)
 *
 * 내부 Input 을 렌더 횟수 스파이로 바꿔야 해서 WD-912 시험(SchemaExplorer.test.tsx, 실제 Input 사용)과 파일을 나눈다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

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
