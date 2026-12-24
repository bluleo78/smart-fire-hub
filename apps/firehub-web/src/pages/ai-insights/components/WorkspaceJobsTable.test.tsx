import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ProactiveJobAdminSummary } from '@/api/proactive';
import { Table, TableBody } from '@/components/ui/table';

import { WorkspaceJobRow, WorkspaceJobsTable } from './WorkspaceJobsTable';

// WD-1608: 표가 워크스페이스 조회 훅에 넘기는 주기만 본다 — 훅 자체는 훅 테스트가 검증한다
const workspaceHook = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/queries/useProactiveMessages', () => ({
  useWorkspaceProactiveJobs: (opts: unknown) => {
    workspaceHook(opts);
    return { data: [], isLoading: false, isError: false, isPaused: false };
  },
  useAdminDisableProactiveJob: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAdminDeleteProactiveJob: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAdminDisablingProactiveJobIds: () => [],
  useDeletingProactiveJobIds: () => [],
}));

// 행이 다시 그려졌는지는 행 안쪽 자식(삭제 확인 대화)의 렌더 횟수로 잰다 — 행이 다시 그려지면 자식 함수도 다시 불린다.
const dialogRender = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/delete-confirm-dialog', () => ({
  DeleteConfirmDialog: () => {
    dialogRender();
    return <span>삭제 대화</span>;
  },
}));

// 부모가 다시 그려도 같은 참조를 넘긴다 — useMinuteNow 가 같은 분 안에서 같은 Date 를 주는 것과 같다(WD-1401)
const FIXED_NOW = new Date(1_000);

const job = {
  id: 1,
  name: '워크스페이스 작업',
  ownerName: '홍길동',
  ownerEligible: true,
  enabled: true,
  lastExecutionStatus: 'COMPLETED',
  nextExecuteAt: '2026-12-12T00:00:00',
  timezone: 'Asia/Seoul',
} as unknown as ProactiveJobAdminSummary;

const handlers = { onDisable: vi.fn(), onDelete: vi.fn() };
// 표의 tableActionRef 처럼 렌더 사이에 참조가 바뀌지 않는 ref (WD-1925)
const disableButtonRef = () => {};

/** 행과 무관한 부모 상태만 바꿔 다시 그리게 하는 래퍼 — 렌더마다 새 행 element 를 만든다 */
function Parent({ deletePending = false }: { deletePending?: boolean }) {
  const [count, setCount] = useState(0);
  return (
    <>
      <button onClick={() => setCount((c) => c + 1)}>부모 {count}</button>
      <Table>
        <TableBody>
          <WorkspaceJobRow
            job={job}
            now={FIXED_NOW}
            disablePending={false}
            deletePending={deletePending}
            disableButtonRef={disableButtonRef}
            {...handlers}
          />
        </TableBody>
      </Table>
    </>
  );
}

describe('WorkspaceJobRow (WD-1401)', () => {
  // Table 래퍼가 가로 스크롤 판정에 ResizeObserver 를 쓰는데 jsdom 에는 없다
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  it('같은 props 로 부모가 다시 그려도 행은 다시 그리지 않는다', () => {
    dialogRender.mockClear();
    render(<Parent />);
    expect(screen.getByText('워크스페이스 작업')).toBeInTheDocument();
    expect(dialogRender).toHaveBeenCalledTimes(1);

    act(() => screen.getByRole('button', { name: '부모 0' }).click());
    expect(screen.getByRole('button', { name: '부모 1' })).toBeInTheDocument();
    expect(dialogRender).toHaveBeenCalledTimes(1);
  });

  it('행 props 가 바뀌면 그 행은 다시 그린다', () => {
    dialogRender.mockClear();
    const { rerender } = render(<Parent />);
    rerender(<Parent deletePending />);
    expect(dialogRender).toHaveBeenCalledTimes(2);
  });
});

describe('WorkspaceJobsTable 60초 동기화 (WD-1608)', () => {
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  it('active 면 60초 주기로 다시 조회하도록 훅에 넘긴다', () => {
    workspaceHook.mockClear();
    render(<WorkspaceJobsTable active />);
    expect(workspaceHook).toHaveBeenLastCalledWith({ refetchInterval: 60_000 });
  });

  it('active 가 아니면(숨긴 탭) 주기를 넘기지 않는다', () => {
    workspaceHook.mockClear();
    render(<WorkspaceJobsTable active={false} />);
    expect(workspaceHook).toHaveBeenLastCalledWith({ refetchInterval: undefined });
  });
});
