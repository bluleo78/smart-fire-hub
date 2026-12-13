import { Trash2 } from 'lucide-react';
import { memo } from 'react';
import { useNavigate } from 'react-router-dom';

import { StatusBadge } from '@/components/api-connection/StatusBadge';
import { TruncatedLink } from '@/components/TruncatedLink';
import { TruncatedText } from '@/components/ui/truncated-text';
import { authTypeBadgeVariant, authTypeLabel } from '@/lib/api-connection-form';
import { useE2ERenderCount } from '@/lib/e2e-render-count';
import { formatDateOnly } from '@/lib/formatters';
import { rowClickProps } from '@/lib/row-click';
import type { ApiConnectionResponse } from '@/types/api-connection';

import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { TableCell, TableRow } from '../../../components/ui/table';
import { ApiConnectionDeleteConfirmDialog } from './ApiConnectionDeleteConfirmDialog';

/**
 * API 연결 목록의 한 행.
 * 왜 별도 컴포넌트 + memo 인가(WD-1296): 행을 페이지 안에서 map 으로 그리면 「새 연결」 다이얼로그를 열거나
 * 칸에 입력할 때마다(페이지 state 변경) 보이지 않는 120개 행이 전부 다시 렌더돼 저사양에서 화면이 멈췄다.
 * props 를 conn·canDelete·onDelete 셋으로 제한해, 이 값이 그대로면(onDelete 는 페이지에서 useCallback 으로 고정) 행이 다시 그려지지 않게 한다.
 */
export const ApiConnectionRow = memo(function ApiConnectionRow({
  conn,
  canDelete,
  onDelete,
}: {
  conn: ApiConnectionResponse;
  canDelete: boolean;
  onDelete: (id: number, connName: string) => Promise<void>;
}) {
  // E2E 전용 — 행이 커밋된 횟수를 센다(운영 빌드에서는 빈 함수)
  useE2ERenderCount('__wd1296Commits', 'row');
  const navigate = useNavigate();

  return (
    <TableRow
      className="cursor-pointer hover:bg-muted/50 transition-colors"
      // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
      {...rowClickProps(`/admin/api-connections/${conn.id}`, navigate)}
    >
      {/* WD-559·WD-634: 긴 값은 표 컨테이너 비례 상한(cqw)으로 말줄임 — 이유는 TruncatedText 설명 */}
      <TableCell className="font-medium">
        {/* 키보드 접근성(WD-396): 행 클릭은 마우스 전용이라 이름을 상세 링크로 둔다 */}
        <TruncatedLink to={`/admin/api-connections/${conn.id}`} value={conn.name} className="max-w-[min(16rem,calc((100cqw_-_var(--k))_*_0.3))]" />
      </TableCell>
      <TableCell>
        {/* 배지 문구는 공용 표 — 모르는 값(OAUTH2 등)은 서버 값을 그대로 보인다(WD-681) */}
        <Badge variant={authTypeBadgeVariant(conn.authType)}>
          {authTypeLabel(conn.authType, 'badge')}
        </Badge>
      </TableCell>
      <TableCell className="text-muted-foreground text-sm font-mono">
        <TruncatedText value={conn.baseUrl} className="max-w-[min(24rem,calc((100cqw_-_var(--k))_*_0.47))]" />
      </TableCell>
      <TableCell>
        <StatusBadge status={conn.lastStatus} checkedAt={conn.lastCheckedAt} healthCheckPath={conn.healthCheckPath} />
      </TableCell>
      <TableCell className="text-muted-foreground">
        <TruncatedText value={conn.description} className="max-w-[min(14rem,calc((100cqw_-_var(--k))_*_0.23))]" />
      </TableCell>
      <TableCell className="text-muted-foreground text-sm">
        {/* WD-1523: 관리 영역 공통 표기(zero-pad YYYY-MM-DD) — 로케일 점 표기(formatDateShort)를 쓰면 화면마다 달라졌다 */}
        {formatDateOnly(conn.createdAt)}
      </TableCell>
      {/* 가운데 클릭은 click 이 아니라 auxclick 이라 onClick 막기로는 행에 닿는다 — 삭제 칸 여백에서 새 탭이 열리지 않게 따로 막는다(WD-1291). */}
      <TableCell onClick={(e) => e.stopPropagation()} onAuxClick={(e) => e.stopPropagation()}>
        {canDelete && (
          <ApiConnectionDeleteConfirmDialog
            connectionId={conn.id}
            itemName={conn.name}
            // (#647) 이름이 같은 다른 연결과 혼동해 잘못 삭제하지 않도록 ID/Base URL을 함께 표시
            extraDetail={`ID: ${conn.id} · ${conn.baseUrl}`}
            onConfirm={() => onDelete(conn.id, conn.name)}
            trigger={
              // 아이콘뿐인 버튼이라 이름을 준다(WD-396) — 없으면 스크린리더가 이름 없는 「버튼」으로만 읽는다.
              <Button variant="outline" size="sm" aria-label={`${conn.name} 삭제`}>
                <Trash2 className="h-4 w-4" />
              </Button>
            }
          />
        )}
      </TableCell>
    </TableRow>
  );
});
