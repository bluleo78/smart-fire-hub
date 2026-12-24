import {
  BarChart2,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { AnalyticsDeleteConfirmDialog } from '../../components/analytics/AnalyticsDeleteConfirmDialog';
import { getChartTypeLabel } from '../../components/analytics/chart-missing-columns';
import { WorkspaceAnalyticsTable } from '../../components/analytics/WorkspaceAnalyticsTable';
import { PageHeading } from '../../components/PageHeading';
import { TruncatedLink } from '../../components/TruncatedLink';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { SearchInput } from '../../components/ui/search-input';
import { SimplePagination } from '../../components/ui/simple-pagination';
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { TableEmptyRow, TableErrorRow } from '../../components/ui/table-empty';
import { TableSkeletonRows } from '../../components/ui/table-skeleton';
import { Tabs, TabsControlsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  CHART_LIST_POLL_MS,
  useCanAdminAnalytics,
  useCharts,
  useDeleteChart,
} from '../../hooks/queries/useAnalytics';
import { useIsOwner } from '../../hooks/useIsOwner';
import { useLastPageInfo } from '../../hooks/useLastPageInfo';
import { hasVisibleRows, useListRetryFocus } from '../../hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { useTabFocusGuard } from '../../hooks/useTabFocusGuard';
import { handleApiError, isForbiddenError, listLoadErrorProps } from '../../lib/api-error';
import { formatDateShort, formatRelativeTime } from '../../lib/formatters';
import { getPageAfterDelete } from '../../lib/pagination';
import { rowClickProps } from '../../lib/row-click';
import { iGa } from '../../lib/utils';

/** 목록 보기 — 「워크스페이스 전체」는 analytics:admin 에게만 보인다(WD-199). */
type ListTab = 'mine' | 'shared' | 'workspace';

export default function ChartListPage() {
  // WD-985: 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다
  const searchInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [selectedTab, setSelectedTab] = useState<ListTab>('mine');
  // 관리자(analytics:admin)에게만 「워크스페이스 전체」 보기를 둔다 (WD-199) — 정지·제거된 작성자가 공유한 자산을 정리할 수 있게 한다.
  const { canAdmin } = useCanAdminAnalytics();
  // 관리자 권한이 사라져 「워크스페이스 전체」 탭이 없어지면 「내 …」로 되돌린다 — 없는 탭이 패널에 남지 않게(WD-514)
  const tab: ListTab = selectedTab === 'workspace' && !canAdmin ? 'mine' : selectedTab;
  // 토스트가 되돌린 초점이 탭을 고르지 않게 한다 (WD-1902)
  const guardTab = useTabFocusGuard(() => tab);
  const workspaceView = tab === 'workspace';
  const [page, setPage] = useState(0);
  const size = 10;
  // WD-1603: 행의 삭제 확인창이 열려 있는 동안은 목록 폴링을 멈춘다 — 폴링으로 그 행이 사라지면 창이 닫히고 초점이 body 로 떨어진다
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const sharedOnly = tab === 'shared';
  // WD-1583: 탭별 첫 사용 빈 상태의 아이콘·설명 — 둘이 함께 바뀌어야 해서 한 곳에서 짝지어 둔다
  const emptyState = sharedOnly
    ? { icon: Share2, description: '차트를 저장할 때 「공유 차트」를 켜면 여기에 표시됩니다.' }
    : { icon: BarChart2, description: '새 차트를 만들어 시작하세요.' };
  // 빈 상태의 「새 차트 만들기」 — 탭마다 같은 버튼을 한 곳에서 그린다(WD-1215 공유됨 안내와 함께 쓰임).
  const createChartButton = (
    <Button size="sm" variant="outline" onClick={() => navigate('/analytics/charts/new')}>
      <Plus className="h-4 w-4" />
      새 차트 만들기
    </Button>
  );
  // 「내 차트」 탭은 내가 만든 차트만 — 필터 없이 부르면 서버가 남의 공유 차트까지 섞어 준다(WD-328). 「공유됨」은 sharedOnly 그대로.
  const mineOnly = tab === 'mine';

  // 목록 훅과 쪽 수 기억(useLastPageInfo)이 같은 조회 조건 객체를 쓴다
  const chartParams = {
    search: search || undefined,
    sharedOnly: sharedOnly || undefined,
    mineOnly: mineOnly || undefined,
    page,
    size,
  };
  const {
    data: chartsData,
    isLoading,
    isPending,
    isFetching,
    isError,
    isPaused,
    isPlaceholderData,
    error: chartsError,
    errorUpdatedAt,
    refetch,
  } = useCharts(chartParams, {
    // 다른 세션의 차트 생성·삭제를 60초 안팎에 반영한다 — 이미 지워진 행을 눌러 404 를 만나는 일을 줄인다 (WD-1603)
    // 「워크스페이스 전체」 탭은 이 목록을 보이지 않으니(자체 폴링을 가진다) 숨은 폴링을 끄고, 삭제 확인창이 열린 동안도 끈다
    refetchInterval: workspaceView || deleteDialogOpen ? false : CHART_LIST_POLL_MS,
  });

  // 오프라인 멈춤 판정(공용 useOfflinePaused, WD-966·WD-982·WD-971): 받은 목록 없음 또는 쪽 이동 placeholder + paused 가 실제 오프라인이면 offline(안내),
  // 데이터 없이 온라인인데 paused(탭 숨김으로 재시도 멈춤)면 waiting(스켈레톤). offline 이면 흐림·inert 없이 안내를 보인다
  const { waiting, offline } = useOfflinePaused({ data: chartsData, isPaused, isPlaceholderData });

  // 「다시 시도」 포커스(WD-987): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다.
  // 403 은 다시 해도 같으므로 버튼을 두지 않는다
  const { tableProps, bodyProps, retryAction, staleBanner, recurringActionRef, focusTableForRefetch } = useListRetryFocus({
    isPending,
    // WD-982: 쪽 이동 중 이전 쪽 행 처리(pending 판정·흐림·inert)는 훅이 맡는다
    // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
    isPlaceholderData: isPlaceholderData && !offline,
    isError,
    isFetching,
    isPaused,
    data: chartsData,
    error: chartsError,
    errorUpdatedAt,
    refetch,
  });

  /**
   * 오류 행의 초기화 (WD-1422 반려 지적 ④) — 검색어만으로 목록이 빈 오류 행으로 비면
   * 목록을 벗어날 길이 없으므로 초기화 버튼을 오류 행에도 둔다.
   * 403 은 다시 해도 같으므로 초기화도 두지 않는다 — AuditLogListPage 와 같은 규칙.
   */
  const resetFiltersAction = Boolean(search) && !isForbiddenError(chartsError) ? (
    <Button
      // 오류 행 버튼에만 단다 — 초점을 가진 채 오류 행이 사라지면 표로 옮겼다가 오류 행이 다시 생기면 그 버튼으로 되돌린다(WD-1349 리뷰 후속).
      // 빈 행의 초기화 버튼은 화면마다 고유 초점 규칙을 따르므로 여기 ref 를 얹지 않는다(WD-1422 리뷰 후속).
      ref={recurringActionRef}
      variant="outline"
      size="sm"
      onClick={() => {
        // 초기화로 버튼이 사라지기 전에 초점을 표로 옮긴다.
        focusTableForRefetch();
        setSearch('');
        setPage(0);
      }}
    >
      검색 초기화
    </Button>
  ) : undefined;

  const deleteChart = useDeleteChart();
  // 남이 공유한 차트 줄에서는 편집·삭제를 숨긴다 — 서버가 작성자 외 요청을 404 로 거절한다(WD-196). 줄 클릭으로 보기는 그대로.
  const isOwner = useIsOwner();

  const charts = chartsData?.content ?? [];
  const { totalPages, totalElements } = useLastPageInfo(chartsData, chartParams);

  // WD-1603: 폴링 응답에서 다른 세션의 삭제로 총 쪽 수가 줄면 사용자가 범위 밖 빈 쪽에 남는다 — 마지막 쪽으로 되돌린다.
  // placeholder(쪽 이동 중 이전 쪽 data)의 totalPages 로는 판정하지 않는다 — 실제 응답이 와야 판정한다
  // 쪽 이동 때 그 쪽의 옛 캐시 응답(예: 삭제로 {content:[], totalPages:2} 로 캐시된 3쪽)이 먼저 보이는데, isPlaceholderData 는
  // 캐시가 있으면 false 라 막지 못한다 — 그 작은 totalPages 로 즉시 앞 쪽에 되돌리지 않도록 재요청이 끝난(!isFetching) 뒤에만 판정한다
  const pageOutOfRange = !!chartsData && !isPlaceholderData && !isFetching && page > 0 && page >= Math.max(chartsData.totalPages, 1);
  // effect 없이 렌더 중 setState 로 처리한다(react-hooks/set-state-in-effect 규칙, useLastPageInfo 와 같은 꼴)
  // 남은 차트가 하나도 없으면(totalPages 0) 첫 쪽으로 — DatasetListPage 등 다른 목록과 같은 판정
  if (pageOutOfRange) setPage(Math.max(chartsData.totalPages - 1, 0));

  const handleDelete = async (id: number, name: string) => {
    try {
      await deleteChart.mutateAsync(id);
      // 현재 페이지의 마지막 항목을 삭제한 경우, 페이지를 앞으로 보정해
      // "검색 결과 없음" 오표시(#549)를 방지한다.
      setPage((prev) => getPageAfterDelete(charts.length, prev));
      toast.success(`차트 "${name}"${iGa(name)} 삭제되었습니다.`);
    } catch (error) {
      handleApiError(error, '차트 삭제에 실패했습니다.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeading>차트</PageHeading>
        <Button onClick={() => navigate('/analytics/charts/new')}>
          <Plus className="h-4 w-4" />
          새 차트
        </Button>
      </div>

      {/* Tabs */}
      {/* 필터형 탭 — 목록을 TabsControlsContent 로 감싸 선택 탭이 실제 패널을 가리킨다(WD-514, ui/tabs.tsx). gap-6 은 이전 space-y-6 유지 */}
      <Tabs
        className="gap-6"
        value={tab}
        onValueChange={(v) => {
          setSelectedTab(v as ListTab);
          setPage(0);
        }}
      >
        {/* WD-890: 탭이 24~29px 로 낮아 누르기 빠듯했다 — 목록 높이를 h-10 으로 올리고 모든 탭(조건부 「워크스페이스 전체」 포함)에
            min-h-8(32px) 하한을 목록에서 한 번에 준다(대시보드 목록 WD-877 과 같은 방식) */}
        <TabsList className="group-data-[orientation=horizontal]/tabs:h-10 [&>[role=tab]]:min-h-8">
          <TabsTrigger value="mine" {...guardTab('mine')}>내 차트</TabsTrigger>
          <TabsTrigger value="shared" {...guardTab('shared')}>공유됨</TabsTrigger>
          {canAdmin && <TabsTrigger value="workspace" {...guardTab('workspace')}>워크스페이스 전체</TabsTrigger>}
        </TabsList>

        <TabsControlsContent value={tab} className="space-y-6">
          {workspaceView ? (
            <WorkspaceAnalyticsTable kind="charts" />
          ) : (
            <>
              {/* Filters */}
              <div className="flex items-center gap-3 flex-wrap">
                <SearchInput
                  placeholder="차트 검색..."
                  inputRef={searchInputRef}
                  // 입력이 멈춘 뒤 한 번만 검색한다(WD-513) — 글자마다 목록 요청·페이지 초기화가 나가지 않게
                  debounceMs={300}
                  value={search}
                  onChange={(value) => {
                    setSearch(value);
                    setPage(0);
                  }}
                />
              </div>

              {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
              {staleBanner}
              {/* Table */}
              <div className="rounded-md border">
                <Table
                  aria-label="차트 목록"
                  {...tableProps}
                >
                  <TableHeader>
                    <TableRow>
                      <TableHead>이름</TableHead>
                      <TableHead>타입</TableHead>
                      <TableHead>쿼리</TableHead>
                      <TableHead>수정일</TableHead>
                      {/* WD-890: 버튼 2개(32×2) + 간격 4 + 셀 좌우 여백 16 = 84px. 빈 머리는 스크린리더에 이름 없는 열로 읽혀 sr-only 「작업」을 준다 */}
                      <TableHead className="w-[84px]">
                        <span className="sr-only">작업</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <tbody {...bodyProps}>
                    {isLoading || waiting ? (
                      <TableSkeletonRows columns={5} rows={5} />
                    ) : offline ? (
                      // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
                      <TableEmptyRow colSpan={5} message={offlineListMessage('차트')} />
                    ) : isError && !hasVisibleRows(chartsData) ? (
                      // 목록 조회 실패 — 0건 안내로 오해되지 않게 실패 안내를 보인다. 보이는 행이 있는 재조회 실패는 이 분기를 지나 아래 목록 분기가 그대로 그린다 (WD-978·WD-1422)
                      <TableErrorRow
                        colSpan={5}
                        // 403 은 권한 안내(흐린 톤), 그 밖은 서버 사유 — 권한 문제를 일시 장애처럼 보이지 않게 한다 (WD-978 리뷰 후속)
                        {...listLoadErrorProps(chartsError, '차트')}
                        action={(retryAction || resetFiltersAction) && (
                          <div className="flex flex-wrap justify-center gap-x-2 [&>button]:mt-3">
                            {retryAction}
                            {resetFiltersAction}
                          </div>
                        )}
                      />
                    ) : charts.length > 0 ? (
                      charts.map((chart) => (
                        <TableRow
                          key={chart.id}
                          className="cursor-pointer hover:bg-muted/50 transition-colors group row-hover"
                          // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290)
                          {...rowClickProps(`/analytics/charts/${chart.id}`, navigate)}
                        >
                          <TableCell className="font-medium">
                            <div className="flex items-center gap-2">
                              <BarChart2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                              {/* min-w-0: flex 아이템 기본값(min-width:auto)이 truncate 축소를 막는 문제 방지 */}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  {/* WD-890: xl 미만(사이드바 펼친 1024 포함)에서 표가 넘치지 않게 이름·설명·쿼리 이름 상한을 줄임 —
                                      잘린 글자는 title 로 전체를 보임 */}
                                  {/* WD-933: 행 클릭만으로는 키보드 경로가 없어(남이 공유한 차트는 편집 버튼도 없다) 이름을 상세 링크로 둔다. title·말줄임은 TruncatedLink 가 한다 */}
                                  <TruncatedLink
                                    to={`/analytics/charts/${chart.id}`}
                                    value={chart.name}
                                    className="block max-w-[14rem] xl:max-w-xs"
                                  />
                                  {chart.isShared && (
                                    <Badge variant="secondary" className="text-xs gap-1 py-0">
                                      <Share2 className="h-2.5 w-2.5" />
                                      공유
                                    </Badge>
                                  )}
                                </div>
                                {chart.description && (
                                  <p
                                    className="text-xs text-muted-foreground truncate max-w-[14rem] xl:max-w-xs mt-0.5"
                                    title={chart.description}
                                  >
                                    {chart.description}
                                  </p>
                                )}
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {chart.createdByName}
                                </p>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs">
                              {getChartTypeLabel(chart.chartType)}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <span
                              className="text-sm text-muted-foreground truncate max-w-[8rem] xl:max-w-[200px] block"
                              title={chart.savedQueryName}
                            >
                              {chart.savedQueryName}
                            </span>
                          </TableCell>
                          <TableCell>
                            <span
                              className="text-sm text-muted-foreground"
                              title={formatDateShort(chart.updatedAt)}
                            >
                              {formatRelativeTime(chart.updatedAt)}
                            </span>
                          </TableCell>
                          <TableCell>
                            {/* 행 작업 버튼 — 마우스를 올리거나 키보드 포커스가 안에 들어오면 보인다(WD-412).
                                WD-890: 28px(h-7 w-7)였던 버튼을 icon-sm(32px)으로 키운다. 아이콘은 size- 클래스가 없으면 Button 이 16px 로 덮으므로 size-3.5(14px)를 준다 */}
                            {isOwner(chart.createdBy) && (
                              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="편집"
                                  // WD-1647: 행마다 같은 「편집」이면 스크린리더가 행을 구분할 수 없어 항목 이름을 넣는다
                                  aria-label={`${chart.name} 편집`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigate(`/analytics/charts/${chart.id}`);
                                  }}
                                >
                                  <Pencil className="size-3.5" />
                                </Button>
                                {/* WD-86: 함께 삭제되는 항목(CASCADE)을 창을 열 때 조회해 보여 준다 */}
                                <AnalyticsDeleteConfirmDialog
                                  kind="chart"
                                  id={chart.id}
                                  itemName={chart.name}
                                  onOpenChange={setDeleteDialogOpen}
                                  onConfirm={() => handleDelete(chart.id, chart.name)}
                                  trigger={
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      // WD-1639: 행마다 같은 「삭제」면 스크린리더가 행을 구분할 수 없어 항목 이름을 넣는다
                                      aria-label={`${chart.name} 삭제`}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <Trash2 className="size-3.5" />
                                    </Button>
                                  }
                                />
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableEmptyRow
                        colSpan={5}
                        // WD-1215: 「공유됨」 탭이 비었을 때 「차트가 없습니다.」 만 보이면 내 차트가 없는 것으로 오해되므로 탭 맥락을 문구에 담는다.
                        message={sharedOnly ? '공유된 차트가 없습니다.' : '차트가 없습니다.'}
                        resetFocusRef={searchInputRef}
                        searchKeyword={search || undefined}
                        onResetSearch={search ? () => { setSearch(''); setPage(0); } : undefined}
                        // WD-1215: 「공유됨」 0건은 어떻게 하면 채워지는지 한 줄 안내를 더한다. 검색 0건에서는 붙이지 않는다.
                        // WD-1242: 안내는 description 으로 넘겨 빈 상태 문구와 같은 라이브 리전 안에서 함께 낭독하고, 버튼은 리전 밖에 둔다.
                        // WD-1583: 검색어 없는 0건(첫 사용 빈 상태)은 아이콘·굵은 제목·설명·버튼 4요소로 보인다.
                        //   탭 맥락에 맞는 아이콘·설명은 위 emptyState 가 정한다(내 차트 BarChart2·시작 안내, 공유됨 Share2·공유 안내).
                        //   검색 0건은 공용 컴포넌트가 icon 을 무시하고 SearchX 하나만 그리며, 설명도 붙이지 않는다.
                        icon={emptyState.icon}
                        description={search ? undefined : emptyState.description}
                        emptyAction={search ? undefined : createChartButton}
                      />
                    )}
                  </tbody>
                </Table>
              </div>

              <SimplePagination
                page={page}
                totalPages={totalPages}
                onPageChange={setPage}
                totalElements={totalElements}
                pageSize={size}
              />
            </>
          )}
        </TabsControlsContent>
      </Tabs>
    </div>
  );
}
