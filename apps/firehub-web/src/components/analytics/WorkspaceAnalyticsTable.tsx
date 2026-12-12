import { Share2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { AnalyticsDeleteConfirmDialog } from '@/components/analytics/AnalyticsDeleteConfirmDialog';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { OnceAlertDialogAction } from '@/components/ui/once-alert-dialog-action';
import { SearchInput } from '@/components/ui/search-input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import {
  useAdminDeleteAnalyticsItem,
  useAdminUnshareAnalyticsItem,
  useWorkspaceAnalyticsItems,
} from '@/hooks/queries/useAnalytics';
import { hasVisibleRows, useListRetryFocus } from '@/hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { handleApiError, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { formatDateShort, formatRelativeTime } from '@/lib/formatters';
import { iGa } from '@/lib/utils';
import type { AnalyticsAdminItem, AnalyticsAdminKind } from '@/types/analytics';

/** 종류별 문구 — 대시보드·차트·쿼리가 다른 곳은 여기에만 둔다. */
const COPY: Record<AnalyticsAdminKind, { entity: string; tableLabel: string; empty: string; unshareBody: string }> = {
  dashboards: {
    entity: '대시보드',
    tableLabel: '워크스페이스 전체 대시보드',
    empty: '워크스페이스에 대시보드가 없습니다.',
    unshareBody: '다른 사람의 대시보드 목록과 화면에서 사라집니다. 위젯이 쓰는 차트·쿼리의 공유 여부는 바뀌지 않습니다.',
  },
  charts: {
    entity: '차트',
    tableLabel: '워크스페이스 전체 차트',
    empty: '워크스페이스에 차트가 없습니다.',
    unshareBody: '다른 사람의 차트 목록에서 사라지고, 이 차트를 담은 다른 사람의 대시보드 위젯은 「볼 수 없는 차트」로 가려집니다.',
  },
  queries: {
    entity: '쿼리',
    tableLabel: '워크스페이스 전체 쿼리',
    empty: '워크스페이스에 저장된 쿼리가 없습니다.',
    unshareBody: '다른 사람의 쿼리 목록에서 사라져 열거나 실행할 수 없게 됩니다. 이 쿼리로 만든 차트의 공유 여부는 바뀌지 않습니다.',
  },
};

/** 쿼리·차트 삭제는 CASCADE 영향 범위를 보여 주는 창을, 대시보드는 위젯만 함께 사라지므로 일반 삭제 창을 쓴다. */
const IMPACT_KIND: Partial<Record<AnalyticsAdminKind, 'query' | 'chart'>> = {
  queries: 'query',
  charts: 'chart',
};

/** 작성자 표시 — 계정이 지워졌으면 이름이 없다. */
function ownerLabel(item: AnalyticsAdminItem): string {
  return item.ownerName ?? '알 수 없는 사용자';
}

/** 공유 해제 확인 창 — 되돌릴 수 있는 변경이라 destructive 가 아닌 기본 확인 버튼을 쓴다. */
function UnshareConfirmDialog({
  kind,
  item,
  disabled,
  onConfirm,
}: {
  kind: AnalyticsAdminKind;
  item: AnalyticsAdminItem;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const copy = COPY[kind];
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" aria-label={`${item.name} 공유 해제`} disabled={disabled}>
          공유 해제
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.entity} 공유 해제</AlertDialogTitle>
          <AlertDialogDescription>
            &quot;{item.name}&quot; {copy.entity}(작성자: {ownerLabel(item)})의 공유를 해제하시겠습니까? {copy.unshareBody}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          {/* WD-524: 더블클릭의 두 번째 클릭이 닫힘 애니메이션 중 남은 버튼에 닿아 unshare 가 두 번 나갔다 —
              삭제 확인 창(WD-507/522)과 같은 OnceAlertDialogAction 으로 창이 열린 동안 한 번만 확인하고 버튼을 잠근다 */}
          <OnceAlertDialogAction onClick={onConfirm}>공유 해제</OnceAlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * WorkspaceAnalyticsTable — 워크스페이스 전체 대시보드·차트·저장 쿼리 (WD-199, analytics:admin 전용).
 *
 * 작성자가 정지·제거되면 그가 공유한 분석 자산은 다른 사람에게 계속 보이고 실행되는데, 수정·삭제가 작성자 한정이라 아무도 정리할 수
 * 없었다. 관리자는 여기서 남의 자산을 공유 해제하거나 삭제만 할 수 있다(WD-192 스마트 작업 「워크스페이스 전체」와 같은 방식).
 * - 서버가 최소 정보(이름·작성자·작성자 활성 여부·공유 여부·수정일)만 준다 — SQL·차트 설정·위젯·설명은 없다.
 * - 행을 눌러 상세로 가지 않는다 — 남의 비공개 자산은 서버가 404 로 막는다(열람·편집·실행 불가).
 * - 공유하기는 없다 — 남의 자산을 다른 사람에게 새로 공개하는 것은 작성자만 정한다.
 * - 목록은 페이지 없이 한 번에 받으므로 검색은 화면에서 이름·작성자로 거른다.
 */
export function WorkspaceAnalyticsTable({ kind }: { kind: AnalyticsAdminKind }) {
  // WD-985: 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다
  const searchInputRef = useRef<HTMLInputElement>(null);
  const copy = COPY[kind];
  const impactKind = IMPACT_KIND[kind];
  const { data: itemsData, isLoading, isPending, isFetching, isError, error, errorUpdatedAt, isPaused, refetch } = useWorkspaceAnalyticsItems(kind);
  // WD-1345 리뷰 후속: 받은 목록 없이 paused(오프라인·재시도 멈춤)면 isLoading·isError 가 모두 false 라 「워크스페이스에 ○○이(가) 없습니다」
  // 빈 상태로 오인된다 — 「내 ○○」 탭·WorkspaceJobsTable 과 같이 공용 useOfflinePaused 로 오프라인 안내(offline)·스켈레톤(waiting)을 따로 그린다
  const { waiting, offline } = useOfflinePaused({ data: itemsData, isPaused });
  // WD-1345: 보이는 행이 없는 조회 실패 — 「내 ○○」 탭과 같이 표 안 실패 행(서버 사유 + 「다시 시도」)으로 그린다.
  // 이미 받아 둔 행이 있으면 재조회만 실패해도 그 목록을 유지한다(다른 목록과 같은 규칙, 빈 목록 재조회 실패는 오류 행 WD-1422).
  const loadFailed = isError && !hasVisibleRows(itemsData);
  // 「다시 시도」 버튼과 그 뒤 키보드 초점 복귀를 공용 훅이 맡는다 — 표에 tableProps 를 펼치고 실패 행에 retryAction 을 넘긴다
  const { tableProps, retryAction, staleBanner } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    data: itemsData,
    error,
    errorUpdatedAt,
    refetch,
  });
  const unshareMutation = useAdminUnshareAnalyticsItem(kind);
  const deleteMutation = useAdminDeleteAnalyticsItem(kind);
  const [search, setSearch] = useState('');

  // 아직 목록이 없으면(조회 중·실패) 빈 목록 — itemsData 가 같은 동안 참조가 유지되도록 이 메모 안에서 기본값을 준다
  const filtered = useMemo(() => {
    const items = itemsData ?? [];
    const keyword = search.trim().toLowerCase();
    if (!keyword) return items;
    return items.filter(
      (item) => item.name.toLowerCase().includes(keyword) || (item.ownerName ?? '').toLowerCase().includes(keyword),
    );
  }, [itemsData, search]);

  const handleUnshare = (item: AnalyticsAdminItem) => {
    unshareMutation.mutate(item.id, {
      onSuccess: () => toast.success(`${copy.entity} "${item.name}"의 공유를 해제했습니다.`),
      onError: (err) => handleApiError(err, `${copy.entity} 공유 해제에 실패했습니다.`),
    });
  };

  const handleDelete = (item: AnalyticsAdminItem) => {
    deleteMutation.mutate(item.id, {
      onSuccess: () => toast.success(`${copy.entity} "${item.name}"${iGa(item.name)} 삭제되었습니다.`),
      onError: (err) => handleApiError(err, `${copy.entity} 삭제에 실패했습니다.`),
    });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        워크스페이스의 모든 {copy.entity}입니다. 다른 사람의 {copy.entity}는 공유 해제하거나 삭제만 할 수 있습니다.
      </p>
      <div className="flex items-center gap-3 flex-wrap">
        {/* WD-815: 0건 안내가 라이브 리전이라 글자마다 다시 읽히지 않도록 다른 검색 화면처럼 300ms 디바운스(SearchInput 이 onChange 호출 자체를 늦춤) */}
        <SearchInput inputRef={searchInputRef} placeholder="이름·작성자 검색..." value={search} onChange={setSearch} debounceMs={300} />
      </div>
      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
      <div className="rounded-md border">
        <Table aria-label={copy.tableLabel} {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              <TableHead>작성자</TableHead>
              <TableHead>공유</TableHead>
              <TableHead>수정일</TableHead>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[160px]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || waiting ? (
              <TableSkeletonRows columns={5} rows={5} />
            ) : offline ? (
              // 오프라인이면 목록을 받은 적이 없는데 정리할 것이 없다고 오인하지 않게 연결 대기 안내를 보인다(연결되면 자동 재조회)
              <TableEmptyRow colSpan={5} message={offlineListMessage(`워크스페이스 ${copy.entity}`)} />
            ) : loadFailed ? (
              // WD-1345: 조회 실패는 빈 상태로 오인되지 않게 서버 사유를 보이고(403 은 흐린 권한 안내),
              // 4xx·사용자 전환 오류는 다시 해도 같은 결과라 「다시 시도」를 두지 않는다(isRetryableLoadError)
              <TableErrorRow
                colSpan={5}
                {...listLoadErrorProps(error, `워크스페이스 ${copy.entity}`)}
                action={isRetryableLoadError(error) ? retryAction : undefined}
              />
            ) : filtered.length > 0 ? (
              filtered.map((item) => (
                <TableRow key={item.id} data-testid={`workspace-analytics-${kind}-${item.id}`}>
                  <TableCell className="font-medium">
                    <span className="block truncate max-w-xs" title={item.name}>
                      {item.name}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">
                    <div className="flex items-center gap-1.5">
                      <span>{ownerLabel(item)}</span>
                      {!item.ownerActive && (
                        // 정지·제거·계정 비활성 작성자 — 정리 대상을 고르는 근거라 눈에 띄게 둔다
                        <Badge variant="outline" className="text-xs py-0 text-destructive border-destructive/40">
                          비활성 작성자
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {item.isShared ? (
                      <Badge variant="secondary" className="text-xs gap-1 py-0">
                        <Share2 className="h-2.5 w-2.5" />
                        공유
                      </Badge>
                    ) : (
                      <span className="text-sm text-muted-foreground">비공개</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <span className="text-sm text-muted-foreground" title={formatDateShort(item.updatedAt)}>
                      {formatRelativeTime(item.updatedAt)}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      {item.isShared && (
                        <UnshareConfirmDialog
                          kind={kind}
                          item={item}
                          disabled={unshareMutation.isPending}
                          onConfirm={() => handleUnshare(item)}
                        />
                      )}
                      {impactKind ? (
                        <AnalyticsDeleteConfirmDialog
                          admin
                          kind={impactKind}
                          id={item.id}
                          itemName={item.name}
                          extraDetail={`작성자: ${ownerLabel(item)}`}
                          onConfirm={() => handleDelete(item)}
                          trigger={
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-destructive"
                              aria-label={`${item.name} 삭제`}
                              disabled={deleteMutation.isPending}
                            >
                              삭제
                            </Button>
                          }
                        />
                      ) : (
                        <DeleteConfirmDialog
                          entityName={copy.entity}
                          itemName={item.name}
                          extraDetail={`작성자: ${ownerLabel(item)}`}
                          onConfirm={() => handleDelete(item)}
                          trigger={
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-destructive"
                              aria-label={`${item.name} 삭제`}
                              disabled={deleteMutation.isPending}
                            >
                              삭제
                            </Button>
                          }
                        />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableEmptyRow
                colSpan={5}
                message={copy.empty}
                resetFocusRef={searchInputRef}
                searchKeyword={search || undefined}
                onResetSearch={search ? () => setSearch('') : undefined}
              />
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
