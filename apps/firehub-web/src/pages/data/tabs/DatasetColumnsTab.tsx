import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  KeyRound,
  Pencil,
  Trash2,
} from 'lucide-react';
import React, { lazy, Suspense } from 'react';

import { PendingButton } from '../../../components/PendingButton';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../components/ui/alert-dialog';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { OnceAlertDialogAction } from '../../../components/ui/once-alert-dialog-action';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../../../components/ui/tooltip';
import { useColumnStats, useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { useColumnStatsMap } from '../../../hooks/useColumnStatsMap';
import { useDirtyAggregator } from '../../../hooks/useUnsavedChangesGuard';
import type { DatasetColumnResponse,DatasetDetailResponse } from '../../../types/dataset';
import { ColumnExpandedStats,NullProgressBar } from '../components/ColumnStats';
import { ColumnStatsNoticeRow } from '../components/ColumnStatsNoticeRow';
import { DataTypeBadge } from '../components/DataTypeBadge';
import { DescriptionCell } from '../components/DescriptionCell';
import { MergeLoadPkWarning } from '../components/MergeLoadPkWarning';
import { useColumnManager } from '../hooks/useColumnManager';
import { useStatsArrivalMessage } from '../hooks/useStatsArrivalMessage';

const ColumnDialog = lazy(() =>
  import('../components/ColumnDialog').then((m) => ({ default: m.ColumnDialog }))
);
// 기본 키 일괄 설정 다이얼로그 (#117) — 복합 PK 변경 시 단일 토글로는 중간 상태가 unique 하지 않을 수 있어 별도 UI 필요.
const PrimaryKeysDialog = lazy(() =>
  import('../components/PrimaryKeysDialog').then((m) => ({ default: m.PrimaryKeysDialog }))
);

interface DatasetColumnsTabProps {
  dataset: DatasetDetailResponse;
  datasetId: number;
  /** 저장하지 않은 필드 설명이 하나라도 있는지 부모(DatasetDetailPage)에 알린다 (WD-1789) */
  onDirtyChange?: (dirty: boolean) => void;
}

// Total column count for colSpan on expanded row — 조회 전용이면 「작업」 열이 빠져 하나 줄어든다 (WD-139)
const TOTAL_COLS = 11;

export const DatasetColumnsTab = React.memo(function DatasetColumnsTab({
  dataset,
  datasetId,
  onDirtyChange,
}: DatasetColumnsTabProps) {
  const hasData = (dataset.rowCount ?? 0) > 0;
  const statsMap = useColumnStatsMap(datasetId, hasData);
  // 펼친 자리에 까닭(로딩·실패 등)을 알리려면 조회 상태가 필요하다 — useColumnStatsMap 과 같은 쿼리 키라 요청은 늘지 않는다 (WD-1837)
  const statsQuery = useColumnStats(datasetId, hasData);
  // 펼친 행의 펼치기 버튼 — 「다시 시도」 버튼이 초점을 쥔 채 사라지면 안내 행이 초점을 여기로 옮긴다 (WD-1837)
  const expandedToggleRef = React.useRef<HTMLButtonElement>(null);
  // 기본 키 일괄 설정 다이얼로그 오픈 상태 (#117)
  const [primaryKeysOpen, setPrimaryKeysOpen] = React.useState(false);
  // 필드 추가·편집·삭제·순서·기본 키·설명 편집은 모두 서버가 dataset:write 로 막는다 — 없으면 편집 진입점을 숨기고
  // 「작업」 열째로 뺀다(빈 열만 남지 않게). 매핑 탭(WD-131)과 같은 규칙이다 (WD-139).
  const { canWriteDataset } = useDatasetPermissions();
  // 펼친 행이 차지할 열 수 — 「작업」 열 유무를 따른다
  const expandedColSpan = canWriteDataset ? TOTAL_COLS : TOTAL_COLS - 1;
  // 설명 칸은 여러 개가 함께 열릴 수 있어(친 글이 남은 칸, WD-1803) 칸별 dirty 를 합쳐 부모에 알린다 (WD-1789)
  const { isAnyDirty, makeReporter } = useDirtyAggregator();
  React.useEffect(() => {
    onDirtyChange?.(isAnyDirty);
  }, [isAnyDirty, onDirtyChange]);
  // 탭 전환으로 unmount 되면 칸의 글도 사라진다 — 부모 쪽 가드를 함께 푼다 (WD-1789)
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const {
    localColumns,
    expandedColumnId,
    selectedColumn,
    editingColumnId,
    addColumnOpen,
    setAddColumnOpen,
    editColumnOpen,
    setEditColumnOpen,
    deleteColumnOpen,
    setDeleteColumnOpen,
    setEditingColumnId,
    isReorderPending,
    handlers,
  } = useColumnManager({ dataset, datasetId });

  // 불러오는 중에 펼쳐 기다리던 필드의 통계가 도착하면 스크린 리더에 알린다 (WD-1852)
  const expandedColumn = localColumns.find((col) => col.id === expandedColumnId);
  const arrivalMessage = useStatsArrivalMessage(
    expandedColumn,
    !!expandedColumn && statsMap.has(expandedColumn.columnName),
  );

  // 방금 키보드로 누른 이동 버튼 — React 는 옮긴 행의 초점을 되돌리지만 스크롤은 그대로 두어, 여러 번 옮기면 초점 있는 버튼이
  // 화면 밖으로 나간다. 순서가 바뀐 커밋 뒤에 초점이 아직 그 버튼에 있을 때만 화면 안으로 옮긴다.
  // 한 번 쓰면 비운다 — 남겨 두면 저장 실패로 순서가 되돌아가거나 재조회로 필드가 늘 때도 화면이 옛 버튼으로 끌려간다.
  // 이동 버튼의 scroll-mt-16 은 본문 맨 위에 고정된 AI 상태 칩에 버튼이 가리지 않게 하는 여백이다 (WD-1853)
  const lastMoveButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const columnOrderKey = localColumns.map((c) => c.id).join(',');
  React.useLayoutEffect(() => {
    const button = lastMoveButtonRef.current;
    lastMoveButtonRef.current = null;
    if (button && button === document.activeElement) button.scrollIntoView({ block: 'nearest' });
  }, [columnOrderKey]);
  const handleMove = (event: React.MouseEvent<HTMLButtonElement>, index: number, direction: 'up' | 'down') => {
    // 마우스로 누르면(detail 이 1 이상) 기억하지 않는다 — 누른 버튼은 이미 보이고, 스크롤하면 행이 포인터 아래에서 움직인다
    lastMoveButtonRef.current = event.detail === 0 ? event.currentTarget : null;
    handlers.moveColumn(index, direction);
  };

  // (#91) 100% NULL인 컬럼 수를 집계 — 헤더에 "값이 모두 비어 있는 필드 N개" 보조 메트릭으로 노출하고, 행도 시각 강조한다.
  // (WD-1084) 경고 문구가 h2 접근 이름(「필드 목록 (N개)」)에 섞이지 않도록 h2 밖 형제 요소로 두고, '이상'이라는 모호한 말 대신 뜻을 풀어 쓴다.
  // (WD-1084 리뷰) 10만 행을 넘는 데이터셋은 통계가 샘플이라 nullPercent 100 이 「샘플에서 모두 비어 있음」일 뿐이다 —
  // 세는 필드 중 하나라도 샘플 통계면 문구에 「샘플 기준」을 붙여 「모두 비어 있다」고 단정하지 않는다.
  const emptyColumnStats = React.useMemo(
    () =>
      localColumns
        .map((col) => statsMap.get(col.columnName))
        .filter((stats) => stats !== undefined && stats.nullPercent >= 100),
    [localColumns, statsMap],
  );
  const emptyColumnCount = emptyColumnStats.length;
  const emptyCountSampled = emptyColumnStats.some((stats) => stats?.sampled);

  return (
    <div className="space-y-4">
      {/* 통계 도착 알림 (WD-1852) — 도착 전부터 떠 있는 노드여야 낭독되므로(WD-815) 늘 그리고 글만 바꾼다 */}
      <div role="status" className="sr-only" data-testid="column-stats-arrival">
        {arrivalMessage}
      </div>

      <div className="flex items-center justify-between">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-xl leading-7 font-semibold">필드 목록 ({dataset.columns.length}개)</h2>
          {emptyColumnCount > 0 && (
            <span className="text-sm font-normal text-destructive" data-testid="empty-column-count">
              값이 모두 비어 있는 필드 {emptyColumnCount}개{emptyCountSampled && ' (샘플 기준)'}
            </span>
          )}
        </div>
        {canWriteDataset && (
          <div className="flex items-center gap-2">
            {/* 기본 키 일괄 설정 — 복합 PK 변경 진입점 (#117) */}
            <Button variant="outline" onClick={() => setPrimaryKeysOpen(true)}>
              <KeyRound className=" h-4 w-4" />
              기본 키 설정
            </Button>
            <Button onClick={() => setAddColumnOpen(true)}>필드 추가</Button>
          </div>
        )}
      </div>

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {/* WD-1255: 펼치기 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-8"><span className="sr-only">펼치기</span></TableHead>
              <TableHead>순서</TableHead>
              <TableHead>필드명</TableHead>
              <TableHead>표시명</TableHead>
              <TableHead>데이터 타입</TableHead>
              <TableHead>NULL</TableHead>
              <TableHead>인덱스</TableHead>
              <TableHead>설명</TableHead>
              <TableHead>Null %</TableHead>
              <TableHead>Distinct</TableHead>
              {canWriteDataset && <TableHead>작업</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {localColumns.map((col: DatasetColumnResponse, index: number) => {
              const stats = statsMap.get(col.columnName);
              // WD-1820·WD-1837: 펼치면 항상 아래에 행이 생긴다(통계가 없으면 까닭 안내) — aria-expanded 는 이 값을 그대로 알린다.
              const isExpanded = expandedColumnId === col.id;
              const isEditingDesc = editingColumnId === col.id;

              // (#91) NULL 비율 100% → 행 좌측에 destructive 보더 + 미세한 배경, "비어있음" 배지 노출 (샘플 통계면 전체가 비었다고 단정할 수 없어 「샘플에서 비어있음」 — WD-1093)
              const isAllNull = !!stats && stats.nullPercent >= 100;
              const rowClass = [
                // WD-755: 펼친 행은 단색 bg-muted — TableRow 의 hover(hover:bg-muted/50)와 같은 값이면
                // 펼침 상태와 마우스 hover 를 구분할 수 없어서 한 단계 진한 면으로 둔다.
                isExpanded ? 'bg-muted' : '',
                isAllNull ? 'border-l-4 border-l-destructive bg-destructive/5' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <React.Fragment key={col.id}>
                  <TableRow
                    className={rowClass || undefined}
                    data-testid={isAllNull ? 'empty-column-row' : undefined}
                  >
                    <TableCell className="w-8 p-1">
                      <Button
                        ref={isExpanded ? expandedToggleRef : undefined}
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => handlers.toggleExpand(col.id)}
                        disabled={!hasData}
                        // WD-1820: 펼침 여부는 aria-expanded 가 알리므로 이름은 상태에 따라 바꾸지 않는다(중복·모순 낭독 방지).
                        aria-label={`${col.columnName} 통계 펼치기`}
                        aria-expanded={isExpanded}
                      >
                        <ChevronRight
                          className={`h-3.5 w-3.5 transition-transform ${
                            isExpanded ? 'rotate-90' : ''
                          } ${!hasData ? 'text-muted-foreground' : ''}`}
                        />
                      </Button>
                    </TableCell>
                    <TableCell>{index + 1}</TableCell>
                    <TableCell className="font-mono text-sm">
                      <div className="flex items-center gap-1.5">
                        {col.isPrimaryKey && (
                          <span
                            className="inline-flex items-center gap-0.5 text-warning"
                            title="기본 키"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span className="text-xs font-semibold">PK</span>
                          </span>
                        )}
                        {col.columnName}
                      </div>
                    </TableCell>
                    <TableCell>{col.displayName || '-'}</TableCell>
                    <TableCell>
                      <DataTypeBadge dataType={col.dataType} maxLength={col.maxLength} />
                    </TableCell>
                    <TableCell>{col.isNullable ? '허용' : '불허'}</TableCell>
                    <TableCell>{col.isIndexed ? '예' : '아니오'}</TableCell>
                    <TableCell className="max-w-[160px]">
                      <DescriptionCell
                        col={col}
                        datasetId={datasetId}
                        isEditing={isEditingDesc}
                        onStartEdit={canWriteDataset ? () => setEditingColumnId(col.id) : undefined}
                        // 편집 중인 칸이 이 칸일 때만 닫는다 — 늦게 끝난 저장이 다른 칸의 편집을 닫지 않게 (WD-1771)
                        onEndEdit={() => setEditingColumnId((cur) => (cur === col.id ? null : cur))}
                        onDirtyChange={makeReporter(String(col.id))}
                      />
                    </TableCell>
                    <TableCell>
                      {stats ? (
                        <div className="flex items-center gap-2">
                          <NullProgressBar percent={stats.nullPercent} />
                          {isAllNull && (
                            <Badge variant="destructive" className="shrink-0 text-[10px]">
                              {stats.sampled ? '샘플에서 비어있음' : '비어있음'}
                            </Badge>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-sm">-</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {stats ? (
                        <Badge variant="outline">{stats.distinctCount.toLocaleString()}</Badge>
                      ) : (
                        <span className="text-muted-foreground text-sm">-</span>
                      )}
                    </TableCell>
                    {canWriteDataset && (
                    <TableCell>
                      {/* 행 액션 아이콘 — 스크린리더와 마우스 사용자를 위해 aria-label과 시각적 Tooltip을 함께 제공 */}
                      <TooltipProvider>
                        <div className="flex items-center gap-0.5">
                          {/* 저장 중·끝에서도 disabled 로 끄지 않는다 — 누른 버튼의 초점이 body 로 떨어진다. 끝에 닿았을 때 반대쪽
                              버튼으로 초점을 옮기지도 않는다 — Enter 를 한 번 더 누르면 방금 옮긴 것이 되돌아간다 (WD-1853) */}
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <PendingButton
                                variant="ghost"
                                size="icon-sm"
                                className="scroll-mt-16"
                                aria-label={`${col.columnName} 위로 이동`}
                                onClick={(event) => handleMove(event, index, 'up')}
                                pending={index === 0 || isReorderPending}
                              >
                                <ChevronUp className="h-4 w-4" />
                              </PendingButton>
                            </TooltipTrigger>
                            <TooltipContent>위로 이동</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <PendingButton
                                variant="ghost"
                                size="icon-sm"
                                className="scroll-mt-16"
                                aria-label={`${col.columnName} 아래로 이동`}
                                onClick={(event) => handleMove(event, index, 'down')}
                                pending={index === localColumns.length - 1 || isReorderPending}
                              >
                                <ChevronDown className="h-4 w-4" />
                              </PendingButton>
                            </TooltipTrigger>
                            <TooltipContent>아래로 이동</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`${col.columnName} 편집`}
                                onClick={() => handlers.editClick(col)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>편집</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`${col.columnName} 삭제`}
                                onClick={() => handlers.deleteClick(col)}
                                disabled={localColumns.length <= 1}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>삭제</TooltipContent>
                          </Tooltip>
                        </div>
                      </TooltipProvider>
                    </TableCell>
                    )}
                  </TableRow>

                  {/* 통계가 있으면 뒤 재조회가 실패해도 통계를 보인다 (WD-1837) */}
                  {isExpanded &&
                    (stats ? (
                      <TableRow>
                        <TableCell colSpan={expandedColSpan} className="p-0">
                          <ColumnExpandedStats stats={stats} dataType={col.dataType} />
                        </TableCell>
                      </TableRow>
                    ) : (
                      <ColumnStatsNoticeRow query={statsQuery} colSpan={expandedColSpan} toggleRef={expandedToggleRef} />
                    ))}
                </React.Fragment>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <Suspense fallback={null}>
        <ColumnDialog
          mode="add"
          datasetId={datasetId}
          open={addColumnOpen}
          onOpenChange={setAddColumnOpen}
          // 데이터 보유 시 NULL 허용 잠금·필드명 중복 사전 차단 (WD-99)
          hasData={hasData}
          existingColumns={dataset.columns}
        />
        {/* 필드마다 창을 새로 만들어 폼·제출 잠금을 나눈다 — 한 필드의 저장이 다른 필드의 창을 잠그거나 덮지 않게 (WD-1870) */}
        <ColumnDialog
          key={selectedColumn?.id ?? 'none'}
          mode="edit"
          datasetId={datasetId}
          // 누를 때의 사본이 아니라 지금 값을 넘긴다 — 열어 둔 사이에 끝난 저장이 창에 반영되게 (WD-1870)
          column={localColumns.find((col) => col.id === selectedColumn?.id) ?? selectedColumn}
          open={editColumnOpen}
          onOpenChange={setEditColumnOpen}
          hasData={hasData}
          existingColumns={dataset.columns}
        />
        <PrimaryKeysDialog
          datasetId={datasetId}
          columns={localColumns}
          hasData={hasData}
          open={primaryKeysOpen}
          onOpenChange={setPrimaryKeysOpen}
        />
      </Suspense>

      <AlertDialog open={deleteColumnOpen} onOpenChange={setDeleteColumnOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>필드 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              '{selectedColumn?.columnName}' 필드를 삭제하시겠습니까? 이 작업은 되돌릴 수
              없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* WD-441: 마지막 기본 키 필드를 지우면 이 데이터셋에 병합 적재하는 파이프라인이 매 실행 실패한다 — 미리 알린다. */}
          {deleteColumnOpen &&
            selectedColumn?.isPrimaryKey &&
            localColumns.filter((c) => c.isPrimaryKey).length === 1 && (
              <MergeLoadPkWarning datasetId={datasetId} />
            )}
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            {/* WD-522: 더블클릭해도 DELETE 는 한 번만 — 창이 열린 동안 확인을 한 번만 받는다 */}
            <OnceAlertDialogAction onClick={handlers.deleteColumn} variant="destructive">
              삭제
            </OnceAlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
