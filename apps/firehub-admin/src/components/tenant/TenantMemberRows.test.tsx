import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TenantMemberResponse } from '@/types/platform';

import { TenantMemberRows } from './TenantMemberRows';

/** 행이 다시 그려진 횟수 — 배지를 렌더마다 카운터를 올리는 스텁으로 바꿔 센다. */
const badgeRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/MembershipRoleBadge', () => ({
  MembershipRoleBadge: ({ role }: { role: string }) => {
    badgeRenders.count += 1;
    return <span>{role}</span>;
  },
}));

function member(over: Partial<TenantMemberResponse> & { userId: number }): TenantMemberResponse {
  return {
    username: `user${over.userId}`,
    email: `u${over.userId}@example.com`,
    role: 'ADMIN',
    status: 'ACTIVE',
    accountActive: true,
    ...over,
  };
}

interface HarnessProps {
  members: TenantMemberResponse[];
  canAssignOwner?: boolean;
  assignPending?: boolean;
  onAssignOwner?: (m: TenantMemberResponse) => void;
}

/** 기본 콜백 — 모듈에 두어 Harness 가 다시 그려져도 같은 참조를 넘긴다(인라인이면 memo 가 늘 다시 그린다) */
const noop = () => {};

/** 부모 state(tick)로 강제 재렌더하되 props 는 그대로 넘기는 래퍼 — 다이얼로그 열림 state 를 흉내 낸다. */
function Harness({ members, canAssignOwner = true, assignPending = false, onAssignOwner = noop }: HarnessProps) {
  const [tick, setTick] = useState(0);
  return (
    <>
      <button onClick={() => setTick((t) => t + 1)}>tick-{tick}</button>
      <table>
        <tbody>
          <TenantMemberRows
            members={members}
            canAssignOwner={canAssignOwner}
            assignPending={assignPending}
            onAssignOwner={onAssignOwner}
          />
        </tbody>
      </table>
    </>
  );
}

describe('TenantMemberRows', () => {
  beforeEach(() => {
    badgeRenders.count = 0;
  });

  it('부모가 같은 props 로 다시 그려도 행을 다시 그리지 않는다 (WD-1302)', () => {
    const members = [member({ userId: 1 }), member({ userId: 2 }), member({ userId: 3 })];
    render(<Harness members={members} />);
    expect(badgeRenders.count).toBe(3);

    fireEvent.click(screen.getByRole('button', { name: /^tick-/ }));
    expect(screen.getByRole('button', { name: 'tick-1' })).toBeTruthy();
    expect(badgeRenders.count).toBe(3);
  });

  it('assignPending 이 바뀌면 버튼 잠금이 갱신된다', () => {
    const members = [member({ userId: 1 }), member({ userId: 2 })];
    /** 「소유자로 지정」 버튼들의 잠김 여부 */
    const lockStates = () =>
      screen.getAllByRole('button', { name: '소유자로 지정' }).map((b) => (b as HTMLButtonElement).disabled);
    const { rerender } = render(<Harness members={members} assignPending={false} />);
    expect(lockStates()).toEqual([false, false]);
    rerender(<Harness members={members} assignPending />);
    expect(lockStates()).toEqual([true, true]);
  });

  it('members 가 새 배열이면 다시 그린다', () => {
    const first = [member({ userId: 1 })];
    const { rerender } = render(<Harness members={first} />);
    expect(screen.queryByText('user2')).toBeNull();
    rerender(<Harness members={[...first, member({ userId: 2 })]} />);
    expect(screen.getByText('user2')).toBeTruthy();
  });

  it('canAssignOwner 가 false 면 소유자로 지정 버튼이 없다', () => {
    render(<Harness members={[member({ userId: 1 })]} canAssignOwner={false} />);
    expect(screen.queryByRole('button', { name: '소유자로 지정' })).toBeNull();
  });

  it('버튼을 누르면 그 멤버로 onAssignOwner 를 부른다', () => {
    const target = member({ userId: 7 });
    const onAssign = vi.fn();
    render(<Harness members={[target]} onAssignOwner={onAssign} />);
    fireEvent.click(screen.getByRole('button', { name: '소유자로 지정' }));
    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onAssign).toHaveBeenCalledWith(target);
  });

  it('OWNER·SUSPENDED·비활성 계정 멤버에는 버튼을 그리지 않는다', () => {
    render(
      <Harness
        members={[
          member({ userId: 1, role: 'OWNER' }),
          member({ userId: 2, status: 'SUSPENDED' }),
          member({ userId: 3, accountActive: false }),
          member({ userId: 4 }),
        ]}
      />,
    );
    expect(screen.getAllByRole('button', { name: '소유자로 지정' })).toHaveLength(1);
  });
});
