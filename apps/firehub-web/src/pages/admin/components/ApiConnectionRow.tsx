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
 * props 를 conn·canDelete·onDelete·listSearch 로 제한해, 이 값이 그대로면(onDelete 는 페이지에서 useCallback 으로 고정, listSearch 는 문자열) 행이 다시 그려지지 않게 한다.
 * listSearch(WD-1557): 지금 목록 주소 쿼리(?page=·?q=) — 상세로 갈 때 router state 로 실어 「목록으로 돌아가기」가 보던 쪽으로 오게 한다.
 * 객체가 아니라 문자열로 받는 이유: 객체면 매 렌더 새로 만들어져 memo 가 깨진다.
 */
export const ApiConnectionRow = memo(function ApiConnectionRow({
  conn,
  canDelete,
  onDelete,
  listSearch,
}: {
  conn: ApiConnectionResponse;
  canDelete: boolean;
  onDelete: (id: number, connName: string) => Promise<void>;
  listSearch: string;
}) {
  // E2E 전용 — 행이 커밋된 횟수를 센다(운영 빌드에서는 빈 함수)
  useE2ERenderCount('__wd1296Commits', 'row');
  const navigate = useNavigate();
  const detailPath = `/admin/api-connections/${conn.id}`;
  // 일반 클릭은 목록 위치 state 를 싣고 이동하고, Ctrl/Cmd/가운데 새 탭은 state 없이 주소만 연다(rowClickProps 가 가른다)
  const listState = { listSearch };

  return (
    <TableRow
      className="cursor-pointer hover:bg-muted/50 transition-colors"
      // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
      {...rowClickProps(detailPath, (path) => navigate(path, { state: listState }))}
    >
      {/* WD-559·WD-634: 긴 값은 표 컨테이너 비례 상한(cqw)으로 말줄임 — 이유는 TruncatedText 설명 */}
      <TableCell className="font-medium">
        {/* 키보드 접근성(WD-396): 행 클릭은 마우스 전용이라 이름을 상세 링크로 둔다 */}
        <TruncatedLink to={detailPath} state={listState} value={conn.name} className="max-w-[min(16rem,calc((100cqw_-_var(--k))_*_0.3))]" />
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
