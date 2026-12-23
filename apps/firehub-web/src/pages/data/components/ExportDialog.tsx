import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, FileText, MapPin } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { exportsApi } from '../../../api/exports';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Skeleton } from '../../../components/ui/skeleton';
import { DelayedStatus } from '../../../components/ui/table-empty';
import { offlineMessage, useOfflinePaused } from '../../../hooks/useOnlineStatus';
import {
  extractApiError,
  handleApiError,
  handleApiErrorAsync,
  isForbiddenError,
  isRetryableLoadError,
} from '../../../lib/api-error';
import { downloadBlob, localDateStamp } from '../../../lib/download';
import { trackExportJob } from '../../../lib/export-job-tracking';
import { isFocusDropped } from '../../../lib/focus-lost';
import { cn } from '../../../lib/utils';
import type { ExportFormat } from '../../../types/export';

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  datasetId: number;
  datasetName: string;
  search?: string;
}

const FORMAT_OPTIONS: {
  value: ExportFormat;
  label: string;
  icon: typeof FileText;
}[] = [
  { value: 'CSV', label: 'CSV', icon: FileText },
  { value: 'EXCEL', label: 'Excel', icon: FileSpreadsheet },
  { value: 'GEOJSON', label: 'GeoJSON', icon: MapPin },
];

/**
 * 추정 조회 실패 안내 (WD-1804) — 실패하면 제목과 꺼진 버튼만 남아 까닭도 다시 할 길도 없었다.
 * 403 은 다시 해도 같은 권한 문제라 흐린 권한 안내만, 그 밖은 서버 사유를 보이고 다시 하면 나아질 수 있을 때만 「다시 시도」를 준다.
 */
function EstimateFailure({
  error,
  focusRetry,
  onRetry,
}: {
  error: unknown;
  /** 「다시 시도」를 누른 뒤의 실패인지 — 참이면 새 버튼으로 초점을 돌린다 */
  focusRetry: boolean;
  onRetry: () => void;
}) {
  const retryRef = useRef<HTMLButtonElement>(null);
  const forbidden = isForbiddenError(error);
  const retryable = isRetryableLoadError(error);

  // 다시 시도하는 동안 버튼이 사라지면 Radix 가 초점을 대화상자로 옮긴다 — 거기(또는 body)에 있을 때만 새 버튼으로 돌리고,
  // 사용자가 「취소」 등으로 옮겼으면 그대로 둔다(WD-1804)
  useEffect(() => {
    if (!focusRetry) return;
    const active = document.activeElement;
    if (isFocusDropped(active) || active?.getAttribute('role') === 'dialog') retryRef.current?.focus();
  }, [focusRetry]);

  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center">
      <DelayedStatus
        role={forbidden ? 'status' : 'alert'}
        // 가운데 정렬 세로 배치에서는 물려받은 줄바꿈이 최소 폭을 줄이지 못한다 — 공백 없는 긴 서버 문구가 창을 넘치지 않게 어디서든 끊는다
        className={cn('text-sm [overflow-wrap:anywhere]', forbidden ? 'text-muted-foreground' : 'text-destructive')}
      >
        {forbidden
          ? '이 데이터셋을 내보낼 권한이 없습니다. 관리자에게 권한을 요청하세요.'
          : extractApiError(error, '내보내기 정보를 불러오지 못했습니다.')}
      </DelayedStatus>
      {/* 버튼은 DelayedStatus 밖에 둔다 — 안에 두면 지연 뒤 노드를 갈아 끼우며 초점이 끊긴다 */}
      {retryable && (
        <Button ref={retryRef} variant="outline" size="sm" onClick={onRetry}>
          다시 시도
        </Button>
      )}
    </div>
  );
}

export function ExportDialog({
  open,
  onOpenChange,
  datasetId,
  datasetName,
  search,
}: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('CSV');
  /**
   * 선택된 컬럼명 목록. null 은 "사용자가 아직 건드리지 않음 = 전체"를 뜻한다.
   * 빈 배열을 "전체"로 해석하면 0개 선택과 구분되지 않아(WD-1341) null 로 분리했다.
   */
  const [selectedColumns, setSelectedColumns] = useState<string[] | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  // 같은 렌더 안에서 두 번 불려도(빠른 연타·Enter 반복) 두 번째 호출을 막는 즉시 반영 플래그 —
  // state 는 다음 렌더까지 옛 값이라 클로저 가드만으로는 부족하다(WD-1343)
  const exportingRef = useRef(false);
  // 「다시 시도」를 눌렀는지 — 다시 실패했을 때만 초점을 새 버튼으로 돌린다(WD-1804)
  const [retried, setRetried] = useState(false);
  const reasonId = useId();
  // 「포맷 선택」 글을 버튼 묶음의 이름으로 잇는 id (WD-1804)
  const formatLabelId = useId();

  // 다이얼로그가 열릴 때(또는 다른 데이터셋으로 열 때)만 이전 선택·포맷을 버린다 — 남아 있으면 이유 없이 0개로 막힌 채 열린다.
  // 닫히는 순간(open=false)에는 초기화하지 않는다: 닫힘 애니메이션 동안 형식이 CSV 로 바뀌고 모든 컬럼이 다시 체크되는 모습이 보였다(리뷰 지적).
  // 렌더 중 초기화(리뷰 후속 WD-1341): useEffect 는 열린 첫 프레임을 옛 선택으로 그린 뒤에야 고쳐 0개로 닫았다 다시 열면 빨간 안내·비활성 버튼이 번쩍였다.
  // 열림 전환·데이터셋 변경을 렌더 도중 감지해 같은 렌더 패스에서 state 를 갈아 끼우면 옛 선택이 화면에 그려지지 않는다.
  const [prevOpenKey, setPrevOpenKey] = useState({ open, datasetId });
  if (prevOpenKey.open !== open || prevOpenKey.datasetId !== datasetId) {
    setPrevOpenKey({ open, datasetId });
    if (open) {
      setSelectedColumns(null);
      setFormat('CSV');
      setRetried(false);
    }
  }

  const { data: estimate, error, isPending, isPaused, refetch } = useQuery({
    queryKey: ['export-estimate', datasetId, search],
    queryFn: () =>
      exportsApi.estimateExport(datasetId, search).then((r) => r.data),
    enabled: open,
  });
  // 오프라인이면 조회가 멈춘 채 로딩도 실패도 아니다 — 빈 창 대신 연결 대기 안내를 보인다(WD-1804)
  const { offline } = useOfflinePaused({ data: estimate, isPaused });

  // 체크 표시·토글 라벨·요청이 모두 따르는 단일 진실 — 건드리지 않았으면 전체 컬럼
  const allNames = estimate?.columns.map((c) => c.columnName) ?? [];
  // 현재 estimate 에 없는 옛 컬럼명(다른 조건으로 다시 불린 경우)은 거른다 — 남아 있으면 0개인데 0개로 안 보이는 선택이 된다
  const selected = (selectedColumns ?? allNames).filter((n) => allNames.includes(n));
  const allSelected = allNames.length > 0 && allNames.every((n) => selected.includes(n));
  // 컬럼이 아예 없는 데이터셋은 고를 것이 없으니 막지 않는다(예전처럼 내보낼 수 있다)
  const noneSelected = allNames.length > 0 && selected.length === 0;
  // GeoJSON 은 서버가 선택된 컬럼에서 지오메트리 타입을 찾으므로 그 컬럼을 해제하면 엉뚱한 오류가 난다 — 미리 막고 이유를 보인다
  // GEOMETRY 컬럼이 여럿이면 하나라도 선택돼 있으면 된다 — 요청의 geometryColumn 도 선택된 첫 GEOMETRY 컬럼으로 맞춘다
  const geometryNames = (estimate?.columns ?? []).filter((c) => c.isGeometry).map((c) => c.columnName);
  const selectedGeometry = geometryNames.find((n) => selected.includes(n));
  const geometryUnchecked =
    format === 'GEOJSON' && geometryNames.length > 0 && selectedGeometry === undefined;
  const exportBlockReason = noneSelected
    ? '컬럼을 1개 이상 선택하세요'
    : geometryUnchecked
      ? 'GeoJSON 은 GEOMETRY 컬럼을 선택해야 합니다'
      : null;

  /** 전부 선택돼 있으면 0개로, 아니면 전체로 되돌린다. */
  const handleToggleAll = () => {
    setSelectedColumns(allSelected ? [] : null);
  };

  /**
   * 개별 컬럼 토글 — 함수형 갱신으로 직전 state 를 기준으로 계산한다(리뷰 후속 WD-1341).
   * 렌더 시점 selected 로 next 를 만들면 한 렌더 안의 두 토글 중 하나가 사라질 수 있다. null(전체)은 allNames 로 펼쳐 시작하고 0개 상태도 그대로 유지한다.
   */
  const handleToggleColumn = (columnName: string) => {
    setSelectedColumns((prev) => {
      // 현재 estimate 에 없는 옛 컬럼명은 거른다 — 파생 선택(selected)과 같은 기준
      const base = (prev ?? allNames).filter((n) => allNames.includes(n));
      return base.includes(columnName)
        ? base.filter((n) => n !== columnName)
        : [...base, columnName];
    });
  };

  const handleExport = async () => {
    // 요청 중 재진입 차단 — 비동기 갈래는 응답이 늦어 버튼이 켜진 채라 연타 시 작업이 여러 건 시작됐다(WD-1343)
    if (!estimate || exportBlockReason || exportingRef.current) return;

    const geometryColumn = format === 'GEOJSON' ? selectedGeometry : undefined;

    const request = {
      format,
      // 전체 선택이면 생략(서버 기본=전체), 일부면 estimate 순서대로 알려진 컬럼만 보낸다
      columns: allSelected
        ? undefined
        : allNames.filter((n) => selected.includes(n)),
      search,
      geometryColumn,
    };

    // 두 갈래 모두 요청이 끝날 때까지 버튼을 끄고(state) 재진입을 막는다(ref) — 끄고 켜기를 한 곳에서 맞춘다(WD-1343)
    exportingRef.current = true;
    setIsExporting(true);
    try {
      if (estimate.async) {
        try {
          const { data } = await exportsApi.exportDatasetAsync(
            datasetId,
            request
          );
          // 추적은 다이얼로그 수명과 무관하게 이어진다 — 닫혀 언마운트돼도 완료 시 내려받는다(WD-157)
          trackExportJob(data.jobId, datasetName);
          onOpenChange(false);
        } catch (error) {
          handleApiError(error, '내보내기 요청에 실패했습니다.');
        }
      } else {
        try {
          const response = await exportsApi.exportDataset(datasetId, request);
          const ext =
            format === 'CSV' ? 'csv' : format === 'EXCEL' ? 'xlsx' : 'geojson';
          const filename = `${datasetName}_export_${localDateStamp()}.${ext}`;
          downloadBlob(filename, response.data as Blob);
          toast.success('파일이 다운로드되었습니다.');
          onOpenChange(false);
        } catch (error) {
          // responseType: 'blob'이므로 에러 응답 body도 Blob으로 전달된다.
          // 비동기 파싱으로 JSON 에러 메시지를 추출하여 토스트로 표시한다.
          await handleApiErrorAsync(error, '내보내기에 실패했습니다.');
        }
      }
    } finally {
      // 실패해 다이얼로그가 열린 채여도 다시 시도할 수 있도록 버튼을 되살린다(WD-1343)
      exportingRef.current = false;
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>데이터 내보내기</DialogTitle>
          <DialogDescription className="sr-only">데이터셋을 CSV, Excel 등 다양한 형식으로 내보냅니다.</DialogDescription>
        </DialogHeader>

        {/* 받아 둔 내용이 있으면 재조회가 실패해도 지우지 않는다. 없으면 오프라인 대기 → 로딩 → 실패 순으로 가른다(WD-1804) */}
        {estimate ? (
          <div className="space-y-4 py-2">
            {/* Row count */}
            <p className="text-sm text-muted-foreground">
              총{' '}
              <span className="font-semibold text-foreground">
                {estimate.rowCount.toLocaleString()}
              </span>
              행
              {estimate.async && (
                <>
                  {/* WD-1769: 화면낭독기·복사에서 「행」과 붙지 않게 공백 글자를 두고, 그 폭만큼 여백을 줄인다 */}
                  {' '}
                  <span className="ml-1 text-xs text-warning">
                    (대용량 — 비동기 내보내기)
                  </span>
                </>
              )}
            </p>

            {/* Format selection */}
            <div className="space-y-2">
              <p id={formatLabelId} className="text-sm font-medium">포맷 선택</p>
              {/* 선택은 색으로만 보였다 — 이름 있는 묶음과 aria-pressed 로 보조기술에도 알린다(WD-1804) */}
              <div role="group" aria-labelledby={formatLabelId} className="flex gap-2">
                {FORMAT_OPTIONS.map((opt) => {
                  const disabled =
                    opt.value === 'GEOJSON' && !estimate.hasGeometryColumn;
                  const selected = format === opt.value;
                  return (
                    <Button
                      key={opt.value}
                      variant={selected ? 'default' : 'outline'}
                      size="sm"
                      disabled={disabled}
                      aria-pressed={selected}
                      onClick={() => setFormat(opt.value)}
                      className="flex-1"
                    >
                      <opt.icon className="h-4 w-4" />
                      {opt.label}
                    </Button>
                  );
                })}
              </div>
              {!estimate.hasGeometryColumn && (
                <p className="text-xs text-muted-foreground">
                  GEOMETRY 컬럼이 없어 GeoJSON을 사용할 수 없습니다.
                </p>
              )}
            </div>

            {/* Column selection */}
            <div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">컬럼 선택</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-xs"
                    onClick={handleToggleAll}
                  >
                    {allSelected ? '선택 해제' : '전체 선택'}
                  </Button>
                </div>
                <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2">
                  {estimate.columns.map((col) => {
                    const checked = selected.includes(col.columnName);
                    return (
                      <label
                        key={col.columnName}
                        className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/50 cursor-pointer"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() =>
                            handleToggleColumn(col.columnName)
                          }
                        />
                        <span>
                          {col.displayName || col.columnName}
                          {col.isGeometry && (
                            <>
                              {/* WD-1769: 컬럼 이름과 붙어 읽히지 않게 공백 글자로 띄운다(여백 대신) */}
                              {' '}
                              <span className="text-xs text-muted-foreground">
                                (GEOMETRY)
                              </span>
                            </>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
              {/* 알림 영역은 늘 그려 두고 문구만 바꾼다 — 나타나는 순간에 만들어지면 화면낭독기가 못 읽는 경우가 있다 */}
              {/* 간격은 문구가 있을 때만 준다(empty:mt-0) — space-y 안에 두면 비어 있어도 목록 아래 8px 빈칸이 생겼다(리뷰 후속) */}
              <p id={reasonId} role="status" className="mt-2 text-xs text-destructive empty:mt-0">
                {exportBlockReason}
              </p>
            </div>
          </div>
        ) : offline ? (
          <DelayedStatus className="py-6 text-center text-sm text-muted-foreground">
            {offlineMessage('내보내기 정보를')}
          </DelayedStatus>
        ) : isPending ? (
          <div className="space-y-4 py-4">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <EstimateFailure
            error={error}
            focusRetry={retried}
            onRetry={() => {
              setRetried(true);
              void refetch();
            }}
          />
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button
            onClick={handleExport}
            disabled={isExporting || !estimate || exportBlockReason !== null}
            aria-describedby={exportBlockReason ? reasonId : undefined}
          >
            <Download className="h-4 w-4" />
            {isExporting ? '내보내는 중...' : '내보내기'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
