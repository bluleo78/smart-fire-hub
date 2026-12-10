import { memo } from 'react';

import { AccountDisabledBadge } from '@/components/AccountDisabledBadge';
import { MembershipRoleBadge } from '@/components/MembershipRoleBadge';
import { MembershipStatusBadge } from '@/components/MembershipStatusBadge';
import { Button } from '@/components/ui/button';
import { TableCell, TableRow } from '@/components/ui/table';
import type { TenantMemberResponse } from '@/types/platform';

export interface TenantMemberRowsProps {
  members: TenantMemberResponse[];
  /** hasPermission('platform:tenant:create') 를 부모에서 계산해 넘긴다. */
  canAssignOwner: boolean;
  /** assignOwnerMutation.isPending — 요청 중에는 버튼을 잠근다. */
  assignPending: boolean;
  /** 부모는 setOwnerTarget 을 그대로 넘긴다(안정된 참조). */
  onAssignOwner: (member: TenantMemberResponse) => void;
}

/**
 * 테넌트 상세 멤버 표의 행들(TableRow 만 반환 — 머리·TableBody·로딩/빈 분기는 부모).
 *
 * 왜 memo 인가(WD-1302): 다이얼로그 열림 state 가 페이지에 있어, 열고 닫을 때마다 멤버 행 전체를
 * 다시 그렸다. props 가 그대로면 행을 건너뛰도록 memo 로 떼어, 부모가 불리언·안정된 콜백만 넘긴다.
 * 그러니 부모는 members 를 참조가 안정된 배열(쿼리 데이터 그대로, 또는 현재 페이지 조각처럼 useMemo 로
 * 고정한 것 — 렌더마다 filter·map·slice 로 새 배열을 만들지 않고)로, onAssignOwner 를 state 세터 그대로
 * (인라인 화살표로 감싸지 않고) 넘겨야 한다 — 새 참조를 넘기면 최적화가 조용히 꺼진다(WD-1405 페이지네이션 참고).
 */
export const TenantMemberRows = memo(function TenantMemberRows({
  members,
  canAssignOwner,
  assignPending,
  onAssignOwner,
}: TenantMemberRowsProps) {
  return (
    <>
      {members.map((m) => (
        <TableRow key={m.userId}>
          <TableCell title={`userId: ${m.userId}`}>{m.username}</TableCell>
          <TableCell>{m.email ?? '-'}</TableCell>
          <TableCell>
            <MembershipRoleBadge role={m.role} />
          </TableCell>
          <TableCell>
            {/* 멤버십 상태 옆에 전역 계정 비활성을 따로 단다(WD-313) — 비활성 계정이 「활성」 멤버로만 보이면
                로그인할 수 없는 사람을 정상 멤버로 오해한다(웹 사용자 관리 WD-3 와 같은 판단). */}
            <div className="flex flex-wrap items-center gap-1">
              <MembershipStatusBadge status={m.status} />
              {m.accountActive === false && <AccountDisabledBadge />}
            </div>
          </TableCell>
          <TableCell className="text-right">
            {/* 소유자 본인·정지된 멤버십·비활성 계정은 대상이 아니다(서버도 409 로 거절). 권한(platform:tenant:create)이
                없으면 눌러도 403 이라 버튼을 그리지 않는다(멤버 추가와 같은 기준). 확인 창은 누르는 즉시 닫히므로, 요청이 끝나기 전에 같은 지정을
                다시 열어 두 번 보내지 못하게 요청 중에는 버튼을 잠근다. 정지된 테넌트는 복구 수단이라 막지 않는다. */}
            {canAssignOwner && m.role !== 'OWNER' && m.status === 'ACTIVE' && m.accountActive && (
              <Button variant="outline" size="sm" disabled={assignPending} onClick={() => onAssignOwner(m)}>
                소유자로 지정
              </Button>
            )}
          </TableCell>
        </TableRow>
      ))}
    </>
  );
});
