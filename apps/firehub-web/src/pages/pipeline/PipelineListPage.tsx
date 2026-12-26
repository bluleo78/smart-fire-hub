import { Clock, GitBranch, Info, Plus, Trash2 } from 'lucide-react';
import { useMemo,useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { PageHeading } from '@/components/PageHeading';
import { PendingButton } from '@/components/PendingButton';
import { TruncatedLink } from '@/components/TruncatedLink';
import { SimplePagination } from '@/components/ui/simple-pagination';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { TruncatedText } from '@/components/ui/truncated-text';
import { handleApiError, isForbiddenError, listLoadErrorProps } from '@/lib/api-error';
import { rowClickProps } from '@/lib/row-click';
import { iGa } from '@/lib/utils';

import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { StatusBadge } from '../../components/ui/status-badge';
import {
  SortableHeader,
  type SortDirection,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { LIST_SYNC_INTERVAL_MS } from '../../hooks/queries/listSync';
import { useDeletePipeline,usePipelinePermissions,usePipelines } from '../../hooks/queries/usePipelines';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { formatDateOnly, formatDateTimeMinute } from '../../lib/formatters';
import { getPageAfterDelete } from '../../lib/pagination';
import { PipelineDeleteConfirmDialog } from './components/PipelineDeleteConfirmDialog';

export default function PipelineListPage() {
  const navigate = useNavigate();
  const [page, setPage] = useState(0);
  const size = 10;

  // 삭제 확인 창이 열린 행의 id(WD-1606). 창이 열린 동안은 「주기 재조회」만 멈춘다 — 창이 열린 채 폴링으로 행이 사라지면 확인 대상이 어긋난다.
  // boolean 이 아니라 id 를 드는 이유: Radix 는 사용자가 닫을 때만 onOpenChange(false) 를 부르므로, 열린 채 행이 사라져 창이 언마운트되면
  // 닫힘 통지가 없다. 그래서 「그 id 의 행이 아직 목록에 있는가」를 아래에서 파생해 행이 사라지면 저절로 폴링을 되살린다.
  // 목록이 고정되는 것은 아니다: 같은 탭의 다른 변경이 일으킨 무효화·재연결 재조회는 남을 수 있다.
  const [openDeleteId, setOpenDeleteId] = useState<number | null>(null);
  // 체류 중 다른 세션의 생성·삭제를 60초 안에 반영한다(WD-1606). 홈 건강 폴링과 같은 주기.
  const { data: pipelinesData, isLoading, isError, error, refetch, isPaused, isFetching } = usePipelines(
    { page, size },
    { refetchInterval: openDeleteId != null ? undefined : LIST_SYNC_INTERVAL_MS },
  );
  // 열린 창의 행이 응답에서 사라졌으면(다른 경로의 무효화·쪽 이동) 열림 표시를 비워 폴링을 되살린다. 렌더 중 setState 는 아래 쪽 보정과 같은 방식.
  if (openDeleteId != null && pipelinesData && !pipelinesData.content.some((p) => p.id === openDeleteId)) {
    setOpenDeleteId(null);
  }
  // 폴링 응답에서 지금 쪽이 범위 밖이 되면(마지막 쪽 행이 모두 지워짐) 마지막 쪽으로, 전부 지워졌으면 첫 쪽으로 옮긴다(WD-1606).
  // !isFetching: 쪽을 옮기면 그 쪽의 옛 캐시(예: 이전에 보정돼 {content:[], totalPages:2} 로 남은 3쪽)가 먼저 보이는데,
  // 그 옛 totalPages 로 판정하면 다른 세션이 다시 채운 쪽에서 즉시 되돌려진다. 새로 받는 중에는 판정하지 않고 실제 응답으로만 판정한다.
  if (pipelinesData && !isFetching && page > 0 && page >= Math.max(pipelinesData.totalPages, 1)) {
    setPage(Math.max(pipelinesData.totalPages - 1, 0));
  }
  // 「다시 시도」 수동 재시도 중 여부(WD-956). 실패한 쪽은 data 가 없어 재조회하면 v5 가 pending(isLoading)으로 되돌려
  // 스켈레톤이 오류 행을 대신하고 초점 잡힌 버튼이 언마운트된다. 그래서 재시도한 쪽에서만(retrying = retryingPage === page)
  // 오류 행과 잠긴 버튼을 유지한다 — 재시도 중 캐시에 없는 다른 쪽으로 옮기면 그 쪽에는 번지지 않는다.
  const [retryingPage, setRetryingPage] = useState<number | null>(null);
  const retrying = retryingPage === page;
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 「파이프라인이 없습니다」 대신 연결 대기로 그린다(WD-971).
  // 「다시 시도」 중(retrying)에는 오류 행·잠긴 버튼을 그대로 두되(초점 유지, WD-956), 오프라인이면 그 행의 문구만 연결 대기로 바꾼다.
  const { waiting, offline } = useOfflinePaused({ data: pipelinesData, isPaused });
  // 오프라인 연결 대기 안내 문구 — 빈 행·오류 행 두 곳에서 같은 문구를 쓴다
  const offlineMessage = offlineListMessage('파이프라인');
  const handleRetry = () => {
    // 재시도 중 겹침 클릭은 PendingButton 이 막는다(aria-disabled + 클릭 가드).
    const target = page;
    setRetryingPage(target);
    // 조회가 끝나면(성공·실패 모두) 그 쪽일 때만 해제한다 — 그 사이 다른 쪽 재시도가 시작됐으면 건드리지 않는다.
    void refetch().finally(() => setRetryingPage((p) => (p === target ? null : p)));
  };
  // 조회 실패를 빈 목록으로 그리지 않는다 (WD-122) — 403 이면 권한 안내, 그 밖은 불러오기 실패 안내.
  const isForbidden = isError && isForbiddenError(error);
  const deletePipeline = useDeletePipeline();
  // 추가(pipeline:write)·삭제(pipeline:delete) 버튼은 서버 권한과 같은 기준으로 숨긴다(WD-219) — 예전엔 조회 전용 사용자에게도 보여 눌러야 403 을 받았다.
  const { canWritePipeline, canDeletePipeline, isLoading: permissionsLoading, isFailedUnknown, isOfflinePaused } = usePipelinePermissions();
  // WD-1585 리뷰 후속: 권한을 아직 모르면(조회 중·한 번도 못 받고 실패·오프라인 멈춤) 「권한 없음」이라 단정하지 않는다(WD-1337 — 없음이 아니라 모름)
  const writePermissionUnknown = !canWritePipeline && (permissionsLoading || isFailedUnknown || isOfflinePaused);
  // WD-1585: 빈 목록 설명 — 쓰기 권한 있음은 시작 안내, 없음은 버튼이 없는 까닭, 모르면 비워 둔다(위 주석)
  const emptyDescription = canWritePipeline
    ? '새 파이프라인을 만들어 시작하세요.'
    : writePermissionUnknown
      ? undefined
      : '파이프라인 만들기 권한이 없습니다.';

  /**
   * 클라이언트 사이드 정렬 상태 — 이슈 #80 1차 대응.
   * - 현재 페이지 내 정렬만 수행한다. 백엔드 sort 파라미터 연동은 후속 작업.
   */
  type SortKey = 'name' | 'stepCount' | 'createdAt';
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortOrder, setSortOrder] = useState<SortDirection>('none');

  const toggleSort = (key: SortKey) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortOrder('asc');
      return;
    }
    if (sortOrder === 'asc') setSortOrder('desc');
    else if (sortOrder === 'desc') {
      setSortKey(null);
      setSortOrder('none');
    } else setSortOrder('asc');
  };

  const rawPipelines = pipelinesData?.content || [];
  // 다음 쪽 조회가 실패하면 data 가 비어 totalPages 가 0 이 돼 쪽 이동이 사라진다(WD-956).
  // 마지막 성공 응답의 totalPages 를 기억해 실패 중에도 이전 쪽·다른 쪽으로 이동하게 한다.
  const [lastTotalPages, setLastTotalPages] = useState(0);
  if (pipelinesData && pipelinesData.totalPages !== lastTotalPages) {
    setLastTotalPages(pipelinesData.totalPages);
  }
  const totalPages = pipelinesData ? pipelinesData.totalPages : lastTotalPages;
  // 불러오기 실패 안내 문구 — 권한 없음 / 다음 쪽 실패(쪽 이동이 그려지면 이동 권유 포함) / 첫 쪽 실패.
  // 403·첫 쪽 실패의 문구·tone 은 공용 규칙(listLoadErrorProps)이 정하고, 쪽 이동 문구만 여기서 덮는다(WD-990).
  const loadError = listLoadErrorProps(error, '파이프라인');
  let errorMessage = loadError.message;
  // 403 이면 권한 안내를 그대로 두므로 쪽 이동 문구로 덮지 않는다
  if (!isForbidden && page > 0 && totalPages > 1) {
    errorMessage = '이 쪽을 불러오지 못했습니다. 다시 시도하거나 다른 쪽으로 이동하세요.';
  } else if (!isForbidden && page > 0) {
    errorMessage = '이 쪽을 불러오지 못했습니다. 다시 시도하세요.'; // 쪽 이동이 그려지지 않으면 이동 권유를 뺀다
  }

  /**
   * 정렬이 적용된 파이프라인 목록 (현재 페이지 내).
   * - 원본 배열을 변형하지 않기 위해 slice() 후 정렬.
   */
  const pipelines = useMemo(() => {
    if (!sortKey || sortOrder === 'none') return rawPipelines;
    const sorted = rawPipelines.slice();
    sorted.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') cmp = a.name.localeCompare(b.name, 'ko');
      else if (sortKey === 'stepCount') cmp = a.stepCount - b.stepCount;
      else if (sortKey === 'createdAt') cmp = a.createdAt.localeCompare(b.createdAt);
      return sortOrder === 'asc' ? cmp : -cmp;
    });
    return sorted;
  }, [rawPipelines, sortKey, sortOrder]);

  const handleDelete = async (id: number, name: string) => {
    try {
      await deletePipeline.mutateAsync(id);
      // 현재 페이지의 마지막 항목을 삭제한 경우, 페이지를 앞으로 보정해
      // "검색 결과 없음" 오표시(#549)를 방지한다.
      setPage((prev) => getPageAfterDelete(rawPipelines.length, prev));
      toast.success(`파이프라인 "${name}"${iGa(name)} 삭제되었습니다.`);
    } catch (error) {
      handleApiError(error, '파이프라인 삭제에 실패했습니다.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeading>파이프라인 관리</PageHeading>
        {/* 조회 권한이 없으면 만들어도 볼 수 없으니 추가 버튼을 숨긴다 (WD-122). 생성 권한(pipeline:write)이 없어도 숨긴다 (WD-219). */}
        {!isForbidden && canWritePipeline && (
          <Button asChild>
            <Link to="/pipelines/new">
              <Plus className="h-4 w-4" />
              새 파이프라인
            </Link>
          </Button>
        )}
      </div>

      {/* 클라이언트 사이드 정렬 범위 안내 — 정렬 활성 시에만 표시하여 혼동 방지 (이슈 #165) */}
      {sortKey && (
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>현재 페이지 내 정렬이 적용됩니다. 전체 정렬은 페이지를 이동하면 초기화됩니다.</span>
        </div>
      )}

      {/* WD-634: 긴 값 상한 = (표 폭 100cqw − --k) × 몫. --k = 짧은 칸 선언 폭(상태·스텝 수·트리거·생성일·삭제) + 긴 값 칸 여백
          WD-650: 상태 칸은 가장 넓은 배지 「비활성」(약 65px, 칸 여백 포함)이 들어가도록 4.5rem — 선언 폭보다 넓으면 --k 가 모자라 표가 넘친다
          WD-2078: 표가 --k 보다 좁으면 비례식이 0 이 되어 값이 사라지므로 바닥(8rem·4rem)을 두고, 넘치는 만큼은 가로로 스크롤한다 */}
      <div className="@container [--k:calc(4.5rem_+_5.25rem_+_3.75rem_+_7rem_+_3.75rem_+_2rem)] rounded-md border">
        <Table aria-label="파이프라인 목록">
          <TableHeader>
            <TableRow>
              <SortableHeader
                direction={sortKey === 'name' ? sortOrder : 'none'}
                onSort={() => toggleSort('name')}
                title="현재 페이지 내에서만 정렬됩니다"
              >
                이름
              </SortableHeader>
              <TableHead className="w-[4.5rem]">상태</TableHead>
              <SortableHeader
                className="w-[5.25rem]"
                direction={sortKey === 'stepCount' ? sortOrder : 'none'}
                onSort={() => toggleSort('stepCount')}
                title="현재 페이지 내에서만 정렬됩니다"
              >
                스텝 수
              </SortableHeader>
              <TableHead className="w-[3.75rem]">트리거</TableHead>
              <TableHead>생성자</TableHead>
              <SortableHeader
                className="w-[7rem]"
                direction={sortKey === 'createdAt' ? sortOrder : 'none'}
                onSort={() => toggleSort('createdAt')}
                title="현재 페이지 내에서만 정렬됩니다"
              >
                생성일
              </SortableHeader>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[3.75rem]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(isLoading || waiting) && !retrying ? (
              <TableSkeletonRows columns={7} rows={5} />
            ) : offline && !retrying ? (
              // 실패가 아닌 중립 대기 상태라 role=status(polite)로 알린다. 연결되면 자동 재조회하므로 버튼은 두지 않는다(WD-971).
              <TableEmptyRow colSpan={7} message={offlineMessage} />
            ) : pipelines.length > 0 ? (
              pipelines.map((pipeline) => (
                <TableRow
                  key={pipeline.id}
                  className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
                  // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290)
                  {...rowClickProps(`/pipelines/${pipeline.id}`, navigate)}
                >
                  {/* WD-559·WD-634: 긴 값은 표 컨테이너 비례 상한(cqw)으로 말줄임 — 이유는 TruncatedText 설명 */}
                  <TableCell className="font-medium">
                    {/* 키보드 접근성(WD-396): 행 클릭은 마우스 전용이라 이름을 상세 링크로 둔다 */}
                    <TruncatedLink to={`/pipelines/${pipeline.id}`} value={pipeline.name} className="max-w-[max(8rem,min(24rem,calc((100cqw_-_var(--k))_*_0.7)))]" />
                  </TableCell>
                  <TableCell>
                    <StatusBadge type={pipeline.isActive ? 'active' : 'inactive'}>
                      {pipeline.isActive ? '활성' : '비활성'}
                    </StatusBadge>
                  </TableCell>
                  <TableCell className="tabular-nums">{pipeline.stepCount}</TableCell>
                  <TableCell>
                    {pipeline.triggerCount > 0 && (
                      <Badge variant="outline" className="text-xs gap-1">
                        <Clock className="h-3 w-3" />
                        {pipeline.triggerCount}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <TruncatedText value={pipeline.createdBy} className="max-w-[max(4rem,min(12rem,calc((100cqw_-_var(--k))_*_0.3)))]" />
                  </TableCell>
                  <TableCell className="tabular-nums" title={formatDateTimeMinute(pipeline.createdAt)}>
                    {formatDateOnly(pipeline.createdAt)}
                  </TableCell>
                  <TableCell>
                    {/* WD-170: 함께 삭제될 자동 생성 임시 데이터셋 개수를 안내하는 파이프라인 전용 확인 창.
                        삭제 권한(pipeline:delete)이 없으면 버튼을 그리지 않는다(WD-219) — 열 자체는 두어 표 모양을 유지한다. */}
                    {canDeletePipeline && (
                      <PipelineDeleteConfirmDialog
                        pipelineId={pipeline.id}
                        itemName={pipeline.name}
                        onConfirm={() => handleDelete(pipeline.id, pipeline.name)}
                        // 닫을 때는 이 행이 열려 있던 경우에만 비운다 — 다른 행의 열림 표시를 지우지 않게 한다.
                        onOpenChange={(open) => setOpenDeleteId((prev) => (open ? pipeline.id : prev === pipeline.id ? null : prev))}
                        // WD-1629: 행마다 같은 「삭제」 이름이면 스크린리더 버튼 목록에서 행을 구분할 수 없어 파이프라인 이름을 앞에 붙인다(동작 낱말은 끝에).
                        trigger={
                          <Button variant="outline" size="sm" aria-label={`${pipeline.name} 삭제`}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        }
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : isError || retrying ? (
              <TableErrorRow
                colSpan={7}
                className="py-12"
                // 재시도 중 오프라인이면 실패 문구 대신 연결 대기 안내로 바꾼다(WD-971). muted 톤이면 TableErrorRow 가 role=status(polite)로 읽고
                // 톤이 바뀌면 라이브 리전만 새로 마운트한다(WD-990) — 버튼(action)은 같은 행에 마운트된 채라 WD-956 초점이 유지되고, 연결되면 refetch 가 끝나 목록으로 바뀐다.
                tone={offline ? 'muted' : loadError.tone}
                message={offline ? offlineMessage : errorMessage}
                // 403 은 다시 해도 같아 버튼을 두지 않는다. 요청 중에는 disabled 대신 aria-disabled 로 잠가(초점 유지) 중복 요청을 막는다(WD-956).
                action={
                  isForbidden ? undefined : (
                    <PendingButton pending={retrying} variant="outline" size="sm" className="mt-3" onClick={handleRetry}>
                      다시 시도
                    </PendingButton>
                  )
                }
              />
            ) : (
              <TableEmptyRow
                colSpan={7}
                message="파이프라인이 없습니다."
                // WD-1585: 다른 목록(데이터셋·쿼리·차트)과 같이 아이콘·굵은 제목·설명·버튼 4요소로 그린다.
                //   설명은 버튼과 같은 권한(pipeline:write)으로 갈라, 버튼이 없는 까닭(권한 없음)을 안내한다.
                //   오프라인 대기 행은 빈 목록이 아니므로 icon·description 을 넘기지 않는다.
                //   권한을 모르는 동안은 설명을 비워 둔다 — 권한 있는 사용자가 「권한 없음」을 보고 듣지 않게.
                icon={GitBranch}
                description={emptyDescription}
                // 빈 목록에서 바로 만들 수 있게 다른 목록과 같은 버튼을 둔다(WD-621). 머리말 버튼과 같은 권한(pipeline:write)으로만 보인다.
                emptyAction={
                  canWritePipeline ? (
                    <Button asChild size="sm" variant="outline">
                      <Link to="/pipelines/new">
                        <Plus className="h-4 w-4" />
                        새 파이프라인 만들기
                      </Link>
                    </Button>
                  ) : undefined
                }
              />
            )}
          </TableBody>
        </Table>
      </div>

      <SimplePagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
