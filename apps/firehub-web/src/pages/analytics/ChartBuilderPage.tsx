import { useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { ArrowLeft, BarChart2, Download, FileImage, FileType,LayoutDashboard,Loader2, Lock, Play,Save } from 'lucide-react';
import { type FormEvent, memo, type Ref, useCallback,useDeferredValue, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { analyticsApi } from '../../api/analytics';
import { AxisConfigPanel } from '../../components/analytics/AxisConfigPanel';
import { BOXPLOT_REQUIRED_COLUMNS_LABEL, findMissingBoxplotStats } from '../../components/analytics/boxplot-stats';
import { chartSupportsValueTable } from '../../components/analytics/chart-a11y';
import { chartAxisCandidates } from '../../components/analytics/chart-axis-candidates';
import { findMissingChartColumns } from '../../components/analytics/chart-missing-columns';
import { findMissingChartAxesMessage } from '../../components/analytics/chart-required-axes';
import { ChartConfigWithheldNotice } from '../../components/analytics/ChartConfigWithheldNotice';
import { MemoChartRenderer } from '../../components/analytics/ChartRenderer';
import { ChartTableToggle } from '../../components/analytics/ChartTableToggle';
import { ChartTypeSelector } from '../../components/analytics/ChartTypeSelector';
import { hasMixedSignValues, isEmptyValue, isNonNumericValue, isNumericColumn, isScatterXNotNumeric, isWeightColumn } from '../../components/analytics/numeric-columns';
import { SharedReadOnlyNotice } from '../../components/analytics/SharedReadOnlyNotice';
import { EditConflictDialog } from '../../components/EditConflictDialog';
import { DetailPageTitle } from '../../components/PageTitleSync';
import { PendingButton } from '../../components/PendingButton';
import { RequiredMark } from '../../components/RequiredMark';
import { ResourceEntryFailure } from '../../components/ResourceEntryFailure';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { ExportBlockedTooltip } from '../../components/ui/ExportBlockedTooltip';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { SearchableSelect } from '../../components/ui/searchable-select';
import { Separator } from '../../components/ui/separator';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../components/ui/tooltip';
import {
  CHART_LIST_KEY,
  DASHBOARD_LIST_KEY,
  dashboardDetailQueryOptions,
  seedDashboardInListCache,
  useAddWidget,
  useAllDashboards,
  useAllSavedQueries,
  useChart,
  useCreateChart,
  useCreateDashboard,
  useExecuteSavedQuery,
  useUpdateChart,
} from '../../hooks/queries/useAnalytics';
import { useInvalidateListsOnEntryNotFound } from '../../hooks/queries/useInvalidateListsOnEntryNotFound';
import { useRefetchErrorToast } from '../../hooks/queries/useRefetchErrorToast';
import { useAuth } from '../../hooks/useAuth';
import { useConflictReload } from '../../hooks/useConflictReload';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useIsOwner } from '../../hooks/useIsOwner';
import { useRouteRemount } from '../../hooks/useRouteRemount';
import { useSubmitGuard } from '../../hooks/useSubmitGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { extractApiError, handleApiError, isClientError, isDuplicateName, isEditConflict, isNotFoundError, isUserSwitchedError } from '../../lib/api-error';
import {
  exportChartAsPng,
  exportChartAsSvg,
  findChartSvg,
  hasChartLegend,
  sanitizeFilename,
} from '../../lib/chart-export';
import { MAX_WIDGET_POSITION_Y } from '../../lib/dashboard-grid-limits';
import { ignoreEnterRepeat } from '../../lib/ignoreEnterRepeat';
import { fetchQueryForSave } from '../../lib/query-client';
import { parseRouteId } from '../../lib/route-id';
import { newRunKey } from '../../lib/run-key';
import { hasVisibleText } from '../../lib/text-rules';
import { MAX_DESCRIPTION_LENGTH } from '../../lib/validations/description';
import type { AnalyticsQueryResult, Chart, ChartConfig,ChartType, Dashboard } from '../../types/analytics';

// ============================================================
// Auto chart type recommendation
// ============================================================

function isGeoJsonColumn(col: string, rows: Record<string, unknown>[]): boolean {
  return rows.slice(0, 5).some((r) => {
    const v = r[col];
    // 이미 파싱된 객체 (analytics API 응답)
    if (v && typeof v === 'object' && 'type' in v && 'coordinates' in v) return true;
    // JSON 문자열 (dataset data API 응답)
    if (typeof v !== 'string') return false;
    try {
      const parsed = JSON.parse(v);
      return parsed && typeof parsed === 'object' && 'type' in parsed && 'coordinates' in parsed;
    } catch {
      return false;
    }
  });
}

/**
 * 이름으로 쓰는 컬럼(들)의 값 조합이 몇 가지인가(WD-1955) — 파이는 행마다 조각을 하나씩 그리고 히트맵은 같은 칸의 값을 하나로 합치므로(WD-2022),
 * 행 수보다 적으면 데이터가 되풀이되거나 합쳐진다. 막대·선도 행마다 X 값을 하나씩 놓으므로 겹치면 같은 X 가 되풀이된다(WD-2023).
 * 값은 차트가 읽는 방식(String, 빈 값은 '')대로 견준다.
 */
function countDistinctKeys(cols: string[], rows: Record<string, unknown>[]): number {
  return new Set(rows.map((row) => JSON.stringify(cols.map((col) => String(row[col] ?? ''))))).size;
}

/**
 * 날짜 컬럼인가 — 비어 있지 않은 앞 10개 값 중 하나라도 YYYY-MM-DD 를 담은 문자열이면 날짜로 본다(앞쪽 행의 날짜가 비어 있어도 알아보게).
 * 추천 타입(recommendChartType)과 시간 축 차트의 기본 X축(buildDefaultConfig)이 같은 판정을 쓰게 함께 쓴다(WD-2023).
 */
function isDateColumn(col: string, rows: Record<string, unknown>[]): boolean {
  let seen = 0;
  for (const row of rows) {
    const v = row[col];
    if (isEmptyValue(v)) continue;
    if (typeof v === 'string' && /\d{4}-\d{2}-\d{2}/.test(v)) return true;
    seen += 1;
    if (seen === 10) break;
  }
  return false;
}

function recommendChartType(
  columns: string[],
  rows: Record<string, unknown>[]
): ChartType {
  if (columns.length < 2 || rows.length === 0) return 'TABLE';

  // GeoJSON 감지 → MAP 추천
  const geoCols = columns.filter((col) => isGeoJsonColumn(col, rows));
  if (geoCols.length > 0) return 'MAP';

  const isNumeric = (col: string): boolean => isNumericColumn(col, rows);

  const isDate = (col: string): boolean => isDateColumn(col, rows);

  // WD-1955: 지도 판정 뒤로는 축 후보(빈 컬럼·시스템 컬럼 제외)만 본다
  const candidates = chartAxisCandidates(columns, rows);
  const numericCols = candidates.filter(isNumeric);
  const dateCols = candidates.filter(isDate);
  const categoryCols = candidates.filter((c) => !isNumeric(c) && !isDate(c));

  // 그릴 숫자 값이 없으면 어떤 차트도 뜻이 없으므로 표로 보여 준다(WD-1955)
  if (numericCols.length === 0) return 'TABLE';

  // CANDLESTICK: open/high/low/close 가 모두 숫자 컬럼일 때만 — 하나라도 없으면 그릴 수 없다(WD-1955)
  const lowerNumericCols = numericCols.map((c) => c.toLowerCase());
  if (['open', 'high', 'low', 'close'].every((k) => lowerNumericCols.includes(k))) return 'CANDLESTICK';

  // BOXPLOT: 뷰가 읽는 통계(min·q1·median·q3·max)가 모두 숫자 컬럼일 때만 — `MAX(amount)` 의 max 하나로 추천하지 않는다(WD-1955)
  if (findMissingBoxplotStats(numericCols).length === 0) return 'BOXPLOT';

  // HEATMAP: 카테고리 2개 + 수치 1개 정확히 일치. 실제로 그려질 행·열(기본 설정)의 같은 칸이 겹치면
  // 어떤 계산이 맞는지 모르는 채 합계를 먼저 보이지 않도록 표로 보여 준다(WD-1955·WD-2022)
  if (categoryCols.length === 2 && numericCols.length === 1) {
    const { xAxis, yAxis } = buildDefaultConfig(columns, rows, 'HEATMAP');
    return countDistinctKeys([xAxis, ...yAxis], rows) === rows.length ? 'HEATMAP' : 'TABLE';
  }

  // HISTOGRAM: 수치 컬럼 1개만 있는 경우 — 단일 값 분포
  if (numericCols.length === 1 && categoryCols.length === 0 && dateCols.length === 0) return 'HISTOGRAM';

  // WATERFALL: 카테고리 1개 + 수치 1개이며 수치에 양수/음수 모두 존재
  if (categoryCols.length === 1 && numericCols.length === 1) {
    // WD-843: 부호 판정도 차트와 같은 toPlotNumber 규칙으로 읽는다(불리언·공백은 숫자가 아니다)
    if (hasMixedSignValues(numericCols[0], rows)) return 'WATERFALL';
  }

  // 선 차트는 실제로 그려질 X축(첫 날짜 컬럼)의 값이 행마다 달라야 한다 — 겹치면 같은 X 위치가 되풀이되므로 표로 보여 준다(WD-2023)
  if (dateCols.length > 0) {
    const { xAxis } = buildDefaultConfig(columns, rows, 'LINE');
    return countDistinctKeys([xAxis], rows) === rows.length ? 'LINE' : 'TABLE';
  }
  if (numericCols.length >= 2) return 'SCATTER';
  // 여기까지 오면 숫자 1개와 카테고리 여럿이다
  // 같은 카테고리가 여러 행이면 파이 조각·막대가 되풀이되므로 표로 보여 준다(WD-1955·WD-2023)
  if (countDistinctKeys([categoryCols[0]], rows) !== rows.length) return 'TABLE';
  // 겹치지 않으면 행 수가 곧 카테고리 가짓수다 — 5가지까지는 원형, 더 많으면 막대
  return rows.length > 5 ? 'BAR' : 'PIE';
}

/** X축도 숫자 축인 차트 타입 — 타입을 바꿀 때 문자 X축을 숫자 컬럼으로 바꾼다(WD-308) */
const NUMERIC_X_AXIS_TYPES: ReadonlySet<ChartType> = new Set<ChartType>(['SCATTER', 'HISTOGRAM']);

/** X축이 시간 흐름인 차트 타입 — 컬럼 순서와 상관없이 첫 날짜 컬럼을 기본 X축으로 잡는다(WD-2023) */
const TIME_X_AXIS_TYPES: ReadonlySet<ChartType> = new Set<ChartType>(['LINE', 'AREA', 'CANDLESTICK']);

// 「대시보드로 가기」 토스트 고정 id — 다시 띄우면 대체되고 언마운트·차트 변경 때 이 id 로 닫는다(WD-1148)
const GUARD_CANCEL_TOAST_ID = 'chart-added-to-dashboard';

function buildDefaultConfig(
  columns: string[],
  rows: Record<string, unknown>[],
  chartType: ChartType
): ChartConfig {
  // MAP 차트: 공간 컬럼 자동 선택
  if (chartType === 'MAP') {
    const spatialCol = columns.find((col) => isGeoJsonColumn(col, rows)) ?? columns[0];
    return { xAxis: '', yAxis: [], spatialColumn: spatialCol };
  }

  const isNumeric = (col: string): boolean => isNumericColumn(col, rows);

  // WD-1955: 기본 축은 후보(빈 컬럼·시스템 컬럼 제외)에서 고른다. 후보가 하나도 없을 때만 첫 컬럼으로 대신한다.
  // 공간 컬럼은 축 이름으로 읽을 수 없어 뺀다(지도에서 막대로 바꿀 때) — 다른 후보가 없을 때만 남긴다
  const axisCandidates = chartAxisCandidates(columns, rows);
  const nonSpatialCols = axisCandidates.filter((col) => !isGeoJsonColumn(col, rows));
  const candidates = nonSpatialCols.length > 0 ? nonSpatialCols : axisCandidates;
  const fallbackCol = candidates[0] ?? columns[0] ?? '';
  const numericCols = candidates.filter(isNumeric);
  const nonNumericCols = candidates.filter((c) => !isNumeric(c));
  const categoryCols = nonNumericCols; // 날짜 포함 비수치 컬럼
  // 시간 축 차트는 첫 날짜 컬럼, 그 밖이거나 날짜가 없으면 첫 비수치 컬럼을 X축으로 잡는다(WD-2023)
  const dateCol = TIME_X_AXIS_TYPES.has(chartType) ? nonNumericCols.find((c) => isDateColumn(c, rows)) : undefined;
  const defaultXAxis = dateCol ?? nonNumericCols[0] ?? fallbackCol;

  // CANDLESTICK: 시가/고가/저가/종가 컬럼을 자동 매핑
  if (chartType === 'CANDLESTICK') {
    const lowerMap = Object.fromEntries(columns.map((c) => [c.toLowerCase(), c]));
    return {
      xAxis: defaultXAxis,
      yAxis: [],
      open: lowerMap['open'],
      high: lowerMap['high'],
      low: lowerMap['low'],
      close: lowerMap['close'],
    };
  }

  // BOXPLOT: xAxis만 설정, 나머지 컬럼은 컴포넌트가 직접 읽음
  if (chartType === 'BOXPLOT') {
    return { xAxis: nonNumericCols[0] ?? fallbackCol, yAxis: [] };
  }

  // HEATMAP: x=카테고리[0], y=카테고리[1], valueColumn=수치[0]
  if (chartType === 'HEATMAP') {
    return {
      xAxis: categoryCols[0] ?? fallbackCol,
      yAxis: categoryCols[1] ? [categoryCols[1]] : [],
      valueColumn: numericCols[0],
    };
  }

  // SCATTER: 두 축 모두 숫자 축 — x=첫 수치 컬럼, y=나머지 수치 컬럼(최대 3) (WD-308).
  // 숫자 컬럼이 없으면 첫 후보 컬럼을 두고 미리보기가 「숫자 컬럼이어야 합니다」로 안내한다.
  if (chartType === 'SCATTER') {
    return { xAxis: numericCols[0] ?? fallbackCol, yAxis: numericCols.slice(1, 4) };
  }

  // HISTOGRAM: x=수치 컬럼, yAxis 없음
  if (chartType === 'HISTOGRAM') {
    return { xAxis: numericCols[0] ?? fallbackCol, yAxis: [] };
  }

  // WATERFALL: x=카테고리, y=수치 1개
  if (chartType === 'WATERFALL') {
    return {
      xAxis: nonNumericCols[0] ?? fallbackCol,
      yAxis: numericCols[0] ? [numericCols[0]] : [],
    };
  }

  const yAxis =
    chartType === 'PIE' || chartType === 'DONUT'
      ? numericCols.slice(0, 1)
      : numericCols.slice(0, 3);

  return {
    xAxis: defaultXAxis,
    yAxis,
    showLegend: true,
    showGrid: true,
    stacked: false,
  };
}

// ============================================================
// Save Dialog
// ============================================================

interface SaveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  onNameChange: (v: string) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
  isShared: boolean;
  onIsSharedChange: (v: boolean) => void;
  onSave: () => void;
  isSaving: boolean;
  isEdit: boolean;
  /** 설정이 가려진 차트(WD-31②) — 이름·설명·공유만 바뀐다는 것을 보이는 설명으로 알린다. */
  configWithheld?: boolean;
  /** 이름 중복 409(WD-824)의 서버 문구 — 이름 칸 아래에 보인다 */
  nameError?: string | null;
}

function SaveDialog({
  open,
  onOpenChange,
  name,
  onNameChange,
  description,
  onDescriptionChange,
  isShared,
  onIsSharedChange,
  onSave,
  isSaving,
  isEdit,
  configWithheld = false,
  nameError,
}: SaveDialogProps) {
  // 이름이 비어 만들기·저장 버튼이 꺼진 이유를 이름 칸 아래에 알린다(WD-1213).
  // 중복 오류(WD-824)가 보이면 안내를 빼서 한 번에 한 메시지만 둔다.
  const nameHint =
    !hasVisibleText(name) && !nameError
      ? `이름을 입력하면 ${isEdit ? '저장할' : '만들'} 수 있습니다.`
      : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          {/* 새 차트 창은 제출 버튼 「만들기」·WD-516 표와 같은 동사(「새 X」·「만듭니다」)로 맞춘다(WD-1357) */}
          <DialogTitle>{isEdit ? '차트 수정' : '새 차트'}</DialogTitle>
          {configWithheld ? (
            // 잠금 상태에서는 설정이 저장되지 않는다는 점을 눈에 보이게 알린다(WD-31②)
            <DialogDescription>차트 설정은 잠겨 있어 이름·설명·공유만 바꿀 수 있습니다.</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {isEdit ? '차트 설정을 수정하여 저장합니다.' : '차트 이름과 설정을 입력하여 만듭니다.'}
            </DialogDescription>
          )}
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            {/* WD-964: 별표는 aria-hidden, 필수는 aria-required 로 알린다(native required 는 쓰지 않음) */}
            <Label htmlFor="chart-name">
              <span>
                이름 <RequiredMark />
              </span>
            </Label>
            <Input
              id="chart-name"
              aria-required="true"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="차트 이름을 입력하세요"
              maxLength={200}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'chart-name-error' : nameHint ? 'chart-name-hint' : undefined}
            />
            {nameHint && (
              <p id="chart-name-hint" className="text-sm text-muted-foreground">
                {nameHint}
              </p>
            )}
            {nameError && (
              <p id="chart-name-error" role="alert" className="text-sm text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="chart-description">설명</Label>
            <Input
              id="chart-description"
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              placeholder="선택사항"
              maxLength={MAX_DESCRIPTION_LENGTH}
            />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="chart-shared" className="cursor-pointer">
              공유 차트
            </Label>
            <Switch
              id="chart-shared"
              checked={isShared}
              onCheckedChange={onIsSharedChange}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          {/* (WD-1977) 저장 중 잠금은 pending(aria-disabled) — disabled 면 누른 버튼의 초점이 body 로 떨어져 실패 뒤에도 안 돌아온다. */}
          <PendingButton onClick={onSave} onKeyDown={ignoreEnterRepeat} pending={isSaving} disabled={!hasVisibleText(name)}>
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            {isEdit ? '저장' : '만들기'}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Save Dialog Host (WD-1359)
// — 저장 창의 열림·입력값·이름 중복 오류 상태를 이 컴포넌트 안에 가둔다.
//   상태가 페이지(ChartBuilderPage)에 있으면 「저장」 클릭·글자 입력마다 페이지 전체가 다시 그려져
//   (수백 개 JSX 생성 + 스타일 재계산) 느린 기기에서 클릭 응답이 200ms 를 넘었다.
//   페이지는 ref 의 open/close/getForm/setForm/setNameError 만 부르므로 열기·입력이 페이지를 다시 그리지 않는다.
// ============================================================

/** 저장 창 입력값 */
interface SaveFormValues {
  name: string;
  description: string;
  isShared: boolean;
}

/** 페이지가 저장 창을 다루는 명령 모음 */
interface SaveDialogHostHandle {
  /** 창을 연다. initial 이 있으면 입력값을 그것으로 채우고, 이름 중복 오류는 항상 비운다 */
  open: (initial?: SaveFormValues) => void;
  /** 창을 닫는다 */
  close: () => void;
  /** 지금 입력값 — 저장 요청이 항상 최신 값을 읽도록 state 가 아닌 ref 로 읽는다 */
  getForm: () => SaveFormValues;
  /** 입력값을 바꾼다(서버 차트로 채우기·기본 이름 채우기) — 열림 상태는 건드리지 않는다 */
  setForm: (next: SaveFormValues | ((prev: SaveFormValues) => SaveFormValues)) => void;
  /** 이름 중복(409) 오류 문구를 정한다 — null 이면 지운다 */
  setNameError: (message: string | null) => void;
}

type SaveDialogHostProps = Pick<SaveDialogProps, 'onSave' | 'isSaving' | 'isEdit' | 'configWithheld'> & {
  ref: Ref<SaveDialogHostHandle>;
};

// memo: 페이지가 칩·축 변경으로 다시 그려질 때 닫힌 저장 창까지 따라 그리지 않게 한다(onSave 는 페이지가 안정된 함수로 넘긴다)
const SaveDialogHost = memo(function SaveDialogHost({ ref, onSave, isSaving, isEdit, configWithheld }: SaveDialogHostProps) {
  const [open, setOpen] = useState(false);
  const [form, setFormState] = useState<SaveFormValues>({ name: '', description: '', isShared: false });
  // 이름 중복 409(WD-824)의 서버 문구 — 이름 칸 아래에 보이고 이름을 고치거나 다시 저장하면 사라진다
  const [nameError, setNameError] = useState<string | null>(null);
  // 저장 함수가 렌더 사이에 낡은 값을 읽지 않도록 최신 입력값을 ref 에도 둔다
  const formRef = useRef(form);

  const setForm = useCallback((next: SaveFormValues | ((prev: SaveFormValues) => SaveFormValues)) => {
    const value = typeof next === 'function' ? next(formRef.current) : next;
    formRef.current = value;
    setFormState(value);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      open: (initial) => {
        if (initial) setForm(initial);
        setNameError(null);
        setOpen(true);
      },
      close: () => setOpen(false),
      getForm: () => formRef.current,
      setForm,
      setNameError,
    }),
    [setForm],
  );

  return (
    <SaveDialog
      open={open}
      onOpenChange={setOpen}
      name={form.name}
      onNameChange={(v) => {
        setForm((p) => ({ ...p, name: v }));
        // 이름을 고치면 중복 안내는 낡은 것이다(WD-824)
        setNameError(null);
      }}
      nameError={nameError}
      description={form.description}
      onDescriptionChange={(v) => setForm((p) => ({ ...p, description: v }))}
      isShared={form.isShared}
      onIsSharedChange={(v) => setForm((p) => ({ ...p, isShared: v }))}
      onSave={onSave}
      isSaving={isSaving}
      isEdit={isEdit}
      configWithheld={configWithheld}
    />
  );
});

// ============================================================
// Add to Dashboard Dialog (#97)
// — 차트 → 대시보드 워크플로우 단축. 사용자가 차트 편집 페이지에서 즉시
//   대시보드를 선택해 위젯으로 추가할 수 있게 함. 백엔드는 기존
//   POST /api/v1/dashboards/{id}/widgets 엔드포인트 활용.
// ============================================================

interface AddToDashboardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chartId: number;
  chartType: ChartType;
  // 미저장 변경 가드를 지나게 하려고 부모의 requestNavigate 를 받는다 — 직접 navigate 하면 가드를 우회한다(WD-1106 ②)
  onNavigate: (to: string) => void;
}

// 이름 내보내기 — 이 컴포넌트를 렌더링하는 단위 시험이 쓴다(WD-1106 ⑤)
export function AddToDashboardDialog({
  open,
  onOpenChange,
  chartId,
  chartType,
  onNavigate,
}: AddToDashboardDialogProps) {
  const [selectedDashboardId, setSelectedDashboardId] = useState<number | null>(null);
  // 첫 페이지(100개)만 쓰면 101번째 이후 대시보드가 조용히 빠지므로 전 페이지를 모은다 (#737)
  const { data: allDashboards, isLoading, isError, refetch, isRefetching } = useAllDashboards();
  // 위젯은 대시보드 작성자만 넣을 수 있다 — 목록은 남이 공유한 대시보드도 주므로(보기용) 내 대시보드만 고르게 거른다(WD-196).
  // 거르지 않으면 남의 대시보드를 골랐을 때 서버가 404 로 거절해 「대시보드를 찾을 수 없습니다」가 뜬다.
  const isOwner = useIsOwner();
  const dashboards = (allDashboards ?? []).filter((d) => isOwner(d.createdBy));
  // 인증 로딩이 끝나기 전에는 useIsOwner 가 모두 false 라 내 대시보드가 있어도 빈 목록처럼 보인다 —
  // 그래서 빈 상태(만들기 입력) 판정에서는 로딩으로 취급한다(WD-1076). 로딩 기준은 user == null 이 아니라 인증
  // isLoading 이다 — 사용자 조회가 실패해 user 가 계속 null 이면 로딩은 끝나지만 빈 목록으로 보내지 않고
  // 아래 isUserMissing 안내를 보인다(WD-1106 ⑤ 를 WD-1148 에서 바꿈).
  const { isLoading: isAuthLoading, user } = useAuth();
  // 인증 로딩이 끝났는데 user 가 없으면(조회 실패) useIsOwner 가 전부 false 라 내 대시보드가 있어도
  // 빈 목록처럼 보인다 — 빈 상태(만들기)로 보내면 이미 있는 이름으로 만들다 막히므로 안내만 보인다(WD-1148)
  const isUserMissing = !isAuthLoading && user == null;

  // 빈 상태(WD-1076)에서 새 대시보드 이름과 중복 409 서버 문구 — 이름을 고치면 문구가 사라진다
  const [newName, setNewName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  // WD-1213: 이름이 비어 「만들고 추가」가 꺼진 이유 — 버튼과 같은 판정을 한 번만 계산해 안내 표시와 aria-describedby 에 함께 쓴다
  // (중복 오류가 있으면 오류만 보인다)
  const newNameHint = !hasVisibleText(newName) && !nameError ? '이름을 입력하면 만들고 추가할 수 있습니다.' : undefined;

  // 방금 만든 대시보드 id — #737 오류 안내 예외를 이 대시보드로만 좁히는 데 쓴다(선택된 아무 항목이 아니라)
  const [createdDashboardId, setCreatedDashboardId] = useState<number | null>(null);

  // 다이얼로그를 열 때마다 선택 초기화 — state-based tracking으로 cascading render 방지
  const [openTracker, setOpenTracker] = useState(false);
  if (open !== openTracker) {
    setOpenTracker(open);
    if (open) {
      setSelectedDashboardId(null);
      setNewName('');
      setNameError(null);
      // 지난 번에 만든 대시보드 id 가 다시 열 때 남아 #737 오류 안내 예외가 엉뚱한 항목에 적용되지 않게 비운다
      setCreatedDashboardId(null);
    }
  }

  // 대상 대시보드 id 는 두 경로 모두 mutate 변수로 넘긴다 — 훅이 선택 상태를 따라가면 진행 중 선택 변경이 대상을 바꾼다
  const addWidget = useAddWidget();
  const createDashboard = useCreateDashboard();
  const queryClient = useQueryClient();
  // 같은 틱의 연속 클릭·Enter 연타로 대시보드가 둘 만들어지는 것을 동기 잠금으로 막는다
  const guardSubmit = useSubmitGuard();
  // (WD-1106 ①) 떠난 뒤 이동 금지 — 요청 도중 사용자가 다른 화면으로 떠나 이 컴포넌트가 언마운트되면,
  // 늦게 온 성공 응답이 이동을 다시 불러 사용자를 대시보드로 끌고 간다. 성공 직후 이 ref 로 떠남을 가른다.
  // setup 에서 true 로 되살리는 건 StrictMode(개발) 이 마운트→정리→재마운트를 한 번 더 도는 동작 때문 —
  // 정리만 남으면 재마운트 뒤에도 false 로 굳어 이동이 영영 안 일어난다.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // (WD-1148) 차트가 바뀌면 래퍼가 다시 마운트하므로(WD-1377) 같은 인스턴스에 id 가 바뀌는 경우는 새 차트 저장 직후(/new → /:id, 래퍼가 예외로 남기는 전환)뿐 —
  // 그때도 늦은 응답이 이동을 못 하게 최신 chartId 를 ref 로 들고 시작 차트와 비교한다.
  // 렌더 중 ref 대입은 react-hooks/refs 규칙이 막고, 렌더가 버려져도 값이 앞서 바뀌지 않도록 커밋 직후(layout effect)에 갱신한다
  const chartIdRef = useRef(chartId);
  useLayoutEffect(() => {
    chartIdRef.current = chartId;
  }, [chartId]);

  // 만들고 추가 진행 중에는 목록 재조회로 새 대시보드가 보여도 빈 상태 화면을 유지한다 —
  // 목록 화면으로 바뀌면 사용자가 새 대시보드를 골라 차트가 두 번 들어간다. 조회 실패는 「없음」이 아니다(#737).
  const [isCreating, setIsCreating] = useState(false);
  const isListLoading = isLoading || isAuthLoading;
  // 조회 실패 안내를 보이는가 — 다만 방금 만든 대시보드가 목록에 있고 선택된 동안에는 오류 화면이 덮지 않는다
  // (WD-1106 ③, WD-1148 에서 방금 만든 것으로 좁힘). 안내 표시와 「추가」 비활성이 같은 조건을 쓰도록 한 곳에서 계산한다
  const isListErrorShown =
    isError &&
    !(
      createdDashboardId !== null &&
      selectedDashboardId === createdDashboardId &&
      dashboards.some((d) => d.id === createdDashboardId)
    );
  // 목록을 믿을 수 없는 상태(사용자 조회 실패·목록 오류) — 「추가」를 막는다
  const isListBlocked = isUserMissing || isListErrorShown;
  const isEmptyState =
    isCreating || (!isListLoading && !isError && !isUserMissing && dashboards.length === 0);
  // 목록 오류 안내를 그리는가 — 만드는 중(POST 진행)에는 백그라운드 재조회가 실패해도 만들기 폼을 안내로 바꾸지 않는다.
  // 「추가」 비활성(isListBlocked)과 같은 자리에서 계산해 두 조건이 어긋나지 않게 한다
  const showListError = isListErrorShown && !isCreating;

  // 위젯이 들어간 뒤의 처리(토스트·닫기·이동)를 한 곳에서 한다. 예외는 기록만 한다 —
  // 위젯은 이미 들어갔으므로 실패 토스트를 띄우거나 미처리 거부로 두면 사용자가 다시 눌러 위젯이 중복된다(WD-1148).
  // 이동은 떠나 있는 동안(언마운트)·다른 차트로 바뀐 뒤에는 하지 않고(WD-1106 ①), 미저장 변경이 있으면 가드 확인을 지난다(②)
  const finishAdded = (message: string, dashboardId: number, startChartId: number) => {
    try {
      toast.success(message);
      onOpenChange(false);
      if (mountedRef.current && chartIdRef.current === startChartId) {
        onNavigate(`/analytics/dashboards/${dashboardId}`);
      }
    } catch (postError) {
      console.error('대시보드 추가 후 처리 실패', postError);
    }
  };

  // 위젯 위치·크기: MAP 은 전체 폭·큰 높이 (DashboardEditorPage 와 동일 규칙)
  // positionY 는 호출부가 대상 대시보드의 기존 위젯 아래로 계산해 넘긴다 (서버 상한 240 이하여야 한다)
  const buildWidgetRequest = (positionY: number) => {
    const isMapChart = chartType === 'MAP';
    return {
      chartId,
      positionX: 0,
      positionY,
      width: isMapChart ? 12 : 6,
      height: isMapChart ? 6 : 4,
    };
  };

  // 내 대시보드가 없을 때(WD-1076) 이름만으로 대시보드를 만들고 차트를 한 번에 넣는다.
  const handleCreateAndAdd = guardSubmit(async () => {
    const name = newName.trim();
    if (!hasVisibleText(name)) return;
    // 누른 순간의 차트 — 응답 뒤 이동은 아직 이 차트를 보고 있을 때만 한다(WD-1148)
    const startChartId = chartId;
    setNameError(null);
    setIsCreating(true);
    try {
      let created: Dashboard;
      try {
        // 설명·자동 새로고침은 보내지 않는다 — 나중에 대시보드에서 고친다
        created = await createDashboard.mutateAsync({ name, isShared: false });
      } catch (error) {
        // 이름 중복(409)은 서버 문구를 입력 아래에 보이고 토스트는 생략한다
        if (isDuplicateName(error)) {
          setNameError(extractApiError(error, '이미 있는 대시보드 이름입니다. 다른 이름을 입력하세요.'));
          return;
        }
        handleApiError(error, '대시보드 생성에 실패했습니다.');
        return;
      }
      // 만든 결과를 목록 캐시에 씨앗으로 넣는다 — 재조회 성공에 기대지 않도록,
      // 재조회가 실패해도 목록에 항목과 선택이 남아 재시도할 수 있다(WD-1106 ③).
      // 만들기 try 밖에 둔다: 씨앗 실패가 "생성 실패"로 오인되면 이미 만든 대시보드를 두고 다시 만들게 된다.
      // 씨앗은 보조 수단이므로 실패는 무시한다(목록은 재조회로 채워진다).
      setCreatedDashboardId(created.id);
      try {
        seedDashboardInListCache(queryClient, created);
      } catch {
        // 무시 — 위 주석 참고
      }
      // try 는 위젯 추가 요청만 감싼다 — 성공 뒤 토스트·닫기·이동에서 난 예외가 「추가 실패」로 오인되면
      // 이미 들어간 위젯을 다시 넣게 된다(WD-1148)
      try {
        await addWidget.mutateAsync({ dashboardId: created.id, ...buildWidgetRequest(0) }); // 새 대시보드는 비어 있어 맨 위(0)
      } catch (error) {
        // 다른 사용자로 바뀐 오류는 화면이 다시 열리므로 토스트·선택 없이 끝낸다.
        if (isUserSwitchedError(error)) return;
        // 만들기는 성공했으므로 대화상자를 유지하고 새 대시보드를 미리 선택해 바로 「추가」를 다시 누를 수 있게 한다
        setSelectedDashboardId(created.id);
        // 방금 만든 뒤의 부분 실패라 서버 사유를 그대로 보인다(403 권한 없음 등 — 일반 문구로 덮지 않는다).
        // 「추가」를 다시 눌러 나을 수 있는 경우(응답 없음=네트워크, 5xx)에만 재시도 안내를 붙인다 —
        // 4xx 는 다시 눌러도 같은 결과라 안내가 거짓이 된다
        // (네트워크·5xx·408/429 는 재시도 가능, 그 밖의 4xx 는 isClientError)
        const noResponse = axios.isAxiosError(error) && !error.response;
        const retryable = axios.isAxiosError(error) && !isClientError(error);
        // 응답이 없으면(네트워크) 서버 사유가 없으므로 「네트워크 오류」로 알린다. 사유 뒤에는 마침표로 안내와 구분한다
        const rawReason = extractApiError(
          error,
          noResponse ? '네트워크 오류' : '알 수 없는 오류',
        );
        // 뒤에 마침표로 안내를 붙일 때만, 서버 사유가 이미 마침표로 끝나면 '..' 이 되므로 끝의 마침표 하나를 걷어 낸다
        // (안내를 붙이지 않으면 서버 문구를 그대로 둔다)
        const reason = retryable ? rawReason.replace(/[.。]$/, '') : rawReason;
        toast.error(
          `대시보드를 만들었지만 차트를 추가하지 못했습니다: ${reason}` +
            (retryable ? '. 「추가」를 다시 누르세요' : ''),
        );
        // 씨앗이 이미 목록에 새 대시보드를 두므로 빈 입력이 다시 뜨지는 않는다. 재조회(위젯 수 등 서버 값 반영)를
        // 끝낸 뒤에 만들기 상태를 풀어, 재시도 때 오래된 목록 값으로 판단하지 않게 한다
        await queryClient.invalidateQueries({ queryKey: DASHBOARD_LIST_KEY });
        return;
      }
      finishAdded(`'${name}' 대시보드를 만들고 차트를 추가했습니다.`, created.id, startChartId);
    } finally {
      setIsCreating(false);
    }
  });

  // 「추가」 진행 중(상세 조회 + 위젯 추가) 여부 — 이 동안 「추가」·목록 선택·닫기를 막는다(WD-1076 반려)
  const [isAdding, setIsAdding] = useState(false);
  // 만들고 추가·추가 어느 쪽이든 진행 중이면 닫기·취소를 막는다
  const isBusy = isCreating || isAdding;

  // 같은 잠금(guardSubmit)으로 감싸 같은 틱의 연속 클릭도 한 번만 추가한다
  const handleAdd = guardSubmit(async () => {
    // 누른 순간의 대상을 고정한다 — 상세 조회를 기다리는 동안 선택이 바뀌어도 위젯·토스트·이동이 같은 대시보드를 향하게
    const targetId = selectedDashboardId;
    if (!targetId) return;
    // 누른 순간의 차트 — 응답 뒤 이동은 아직 이 차트를 보고 있을 때만 한다(WD-1148)
    const startChartId = chartId;
    const targetName = dashboards.find((d) => d.id === targetId)?.name ?? '대시보드';
    setIsAdding(true);
    // 위젯이 실제로 들어갔는가 — 성공 뒤 토스트·닫기·이동은 try 밖에서 한다.
    // 안에서 하면 거기서 난 예외가 「추가 실패」로 알려져 사용자가 다시 눌러 위젯이 중복된다(WD-1148)
    let added = false;
    try {
      // 대상 대시보드의 기존 위젯 맨 아래(y+h 최댓값)에 넣는다. 상세 캐시를 공유하고, 오래된 값이면 다시 읽는다 —
      // 쿼리 옵션은 useDashboard 와 같은 한 곳에서 쓴다(키·조회 함수가 어긋나면 캐시를 못 나눠 읽는다)
      const detail = await fetchQueryForSave(queryClient, {
        ...dashboardDetailQueryOptions(targetId),
        staleTime: 0,
      });
      const bottom = detail.widgets.reduce((acc, w) => Math.max(acc, w.positionY + w.height), 0);
      // 아래 끝이 상한을 넘는 자리에 넣으면 기존 위젯과 겹친다 — 그래서 자리가 없으면 넣지 않는다(WD-1106 ④)
      if (bottom > MAX_WIDGET_POSITION_Y) {
        toast.error(`이 대시보드는 위젯을 둘 자리가 없습니다(마지막 행 ${bottom}, 상한 ${MAX_WIDGET_POSITION_Y}). 대시보드에서 위젯을 옮긴 뒤 다시 시도하세요.`);
        return;
      }
      await addWidget.mutateAsync({ dashboardId: targetId, ...buildWidgetRequest(bottom) });
      added = true;
    } catch (error) {
      // 상세 조회·위젯 추가 실패
      handleApiError(error, '대시보드에 차트 추가 실패');
    } finally {
      setIsAdding(false);
    }
    if (!added) return;
    // isAdding 이 풀린 뒤(finally 다음)에 처리한다 — 성공 뒤 예외가 「추가 실패」로 오인되지 않게 try 밖
    finishAdded(`'${targetName}'에 차트가 추가되었습니다.`, targetId, startChartId);
  });

  // 진행 중에는 닫지 못하게 한다 — 닫아도 요청은 계속돼 뒤늦게 이동·토스트가 나온다
  const handleOpenChange = (next: boolean) => {
    if (!next && isBusy) return;
    onOpenChange(next);
  };

  // form 으로 감싸 빈 상태의 이름 입력에서 Enter 로도 제출된다
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (isEmptyState) void handleCreateAndAdd();
  };

  // 목록 조회 오류 안내 — 「다시 시도」로 재조회한다. 방금 만든 대시보드를 고른 동안은 이 안내가 뜨지 않는다(isListErrorShown)
  const listError = (
    <div role="alert" className="flex items-center justify-between gap-2 text-sm text-destructive">
      <span>대시보드 목록을 불러오지 못했습니다.</span>
      {/* disabled 로 잠그면 누른 버튼의 포커스가 body 로 떨어지므로 aria-disabled 로 잠근다(WD-637·678) */}
      <PendingButton type="button" variant="outline" size="sm" pending={isRefetching} onClick={() => void refetch()}>
        다시 시도
      </PendingButton>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>대시보드에 추가</DialogTitle>
          <DialogDescription>
            {isEmptyState
              ? '새 대시보드를 만들어 이 차트를 넣으세요.'
              : '이 차트를 추가할 대시보드를 선택하세요.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-2 py-2 max-h-80 overflow-y-auto">
            {isListLoading && !isCreating ? (
              <p className="text-sm text-muted-foreground">대시보드 목록을 불러오는 중...</p>
            ) : isUserMissing ? (
              // 사용자 정보를 못 받아 내 대시보드를 가를 수 없다 — 목록·빈 상태·만들기를 모두 숨기고 안내만 보인다(WD-1148)
              <p role="alert" className="text-sm text-destructive">
                사용자 정보를 확인하지 못해 대시보드 목록을 보일 수 없습니다. 페이지를 새로 고친 뒤 다시 시도하세요.
              </p>
            ) : isEmptyState ? (
              <div className="space-y-1.5">
                <p className="text-sm text-muted-foreground">
                  아직 대시보드가 없습니다.
                </p>
                <Label htmlFor="add-dash-new-name">
                  <span>
                    새 대시보드 이름 <RequiredMark />
                  </span>
                </Label>
                <Input
                  id="add-dash-new-name"
                  aria-required="true"
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    setNameError(null);
                  }}
                  maxLength={200}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={
                    nameError ? 'add-dash-name-error' : newNameHint ? 'add-dash-new-name-hint' : undefined
                  }
                />
                {/* WD-1213: 이름이 비어 「만들고 추가」가 꺼진 이유를 알린다(중복 오류가 있으면 오류만) */}
                {newNameHint && (
                  <p id="add-dash-new-name-hint" className="text-sm text-muted-foreground">
                    {newNameHint}
                  </p>
                )}
                {nameError && (
                  <p id="add-dash-name-error" role="alert" className="text-sm text-destructive">
                    {nameError}
                  </p>
                )}
              </div>
            ) : (
              <>
                {/* 조회 실패를 "대시보드 없음"으로 위장하지 않는다(#737) — 캐시 목록이 없으면 안내만(목록이 비어 아래는 그려지지 않음),
                    있으면 목록은 그대로 두고 안내를 위에 덧붙인다(「추가」는 막힘) */}
                {showListError && listError}
                {dashboards.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setSelectedDashboardId(d.id)}
                    disabled={isAdding}
                    aria-pressed={selectedDashboardId === d.id}
                    className={`w-full text-left px-3 py-2 rounded border transition-colors ${
                      selectedDashboardId === d.id
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:bg-muted'
                    }`}
                  >
                    <div className="font-medium text-sm">{d.name}</div>
                    {d.description && (
                      // 말줄임된 설명을 마우스 올리면 전체로 볼 수 있게 title 부여(WD-1003)
                      <div className="text-xs text-muted-foreground mt-0.5 truncate" title={d.description}>
                        {d.description}
                      </div>
                    )}
                  </button>
                ))}
              </>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={isBusy} onClick={() => onOpenChange(false)}>
              취소
            </Button>
            {isEmptyState ? (
              <Button type="submit" disabled={!hasVisibleText(newName) || isCreating}>
                {isCreating && <Loader2 className="h-4 w-4 animate-spin" />}
                만들고 추가
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => void handleAdd()}
                // 목록 조회 오류 안내가 떠 있는 동안은 확인되지 않은 선택에 추가하지 않게 막는다 —
                // 선택은 유지해 「다시 시도」가 성공하면 그대로 이어진다(방금 만든 대시보드를 고른 동안은 오류 안내도 안 뜬다)
                disabled={!selectedDashboardId || isAdding || isListBlocked}
              >
                {isAdding && <Loader2 className="h-4 w-4 animate-spin" />}
                추가
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// ChartBuilderPage
// ============================================================

/** 쿼리 없이 저장을 눌렀을 때 「저장된 쿼리」 칸 아래에 보이는 안내 문구 (WD-1358) */
const QUERY_REQUIRED_MESSAGE = '쿼리를 선택하면 저장할 수 있습니다.';
/** 저장된 쿼리가 하나도 없을 때 같은 자리에 보이는 안내 문구 — 뒤에 쿼리 만들기 링크가 붙는다 (WD-1358 후속) */
const NO_SAVED_QUERY_MESSAGE = '저장된 쿼리가 없습니다. 쿼리를 만들어 저장하면 차트를 저장할 수 있습니다.';

/**
 * (WD-1191) 안정 직렬화 — 값이 같으면 늘 같은 문자열이 나오도록 객체 키를 정렬하고, 객체 안에서
 * 값이 null·undefined 인 키는 키가 없는 것과 같게 뺀다. 서버(JSONB)에서 온 config 는 키 순서가 뒤섞여 있고
 * null 을 명시할 수 있어(화면은 같은 칸을 undefined 로 비우거나 아예 키를 두지 않는다) 그대로 직렬화하면
 * 같은 값이 다른 문자열이 돼 미저장 표시가 남았다(리뷰 지적 3).
 */
const stableStringify = (value: unknown): string => {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
};

/**
 * (WD-1191) 미저장 판정용 스냅샷 — 미저장 표시를 켜는 화면 필드(타입·축 설정·쿼리)를 고정 순서 배열로
 * 직렬화해 비교한다. config 는 안정 직렬화를 쓴다 — 이 값이 마지막으로 저장·적재한 기준과 같으면
 * 「바뀐 게 없다」라 보고 미저장 표시를 끈다.
 * 저장 창의 이름·설명·공유(saveForm)는 넣지 않는다 — 저장할 때만 반영되는 창 안 입력이라 markDirty 를 켜지 않고,
 * 편집 모드는 창을 열 때마다 서버 값으로 다시 채운다. 넣으면 창을 취소한 뒤 스냅샷이 기준과 영영 달라져
 * 타입을 왕복해도 표시가 남았다(리뷰 지적 2).
 */
const chartSnapshot = (
  chartType: ChartType,
  config: ChartConfig,
  selectedQueryId: number | null,
): string => JSON.stringify([chartType, stableStringify(config), selectedQueryId]);

/**
 * 차트 빌더 라우트 래퍼(WD-1371 · WD-1377).
 *
 * 새 차트(/analytics/charts/new)와 기존 차트(/analytics/charts/:id)는 같은 라우트 요소라 React 가 컴포넌트 인스턴스를
 * 재사용한다. 빌더 state 는 「첫 마운트에만 읽는 입력」(initialQueryId 등)과 applyChart 가 덮어쓰지 않는 값(미리보기
 * 행·열, 표 보기 토글, 잘림 표시, 내보내기 권한)이 섞여 있어, 인스턴스를 재사용하면 앞 화면 값이 다음 화면에 남는다 —
 * 새 차트 → 기존 차트(저장 없이), 기존 차트 → 다른 기존 차트, /new?queryId 변경이 대표적이다(WD-1377).
 *
 * 그래서 **차트 조각(id)이나 검색 문자열이 바뀌는 전환마다** 빌더 본문을 다시 마운트해 모든 state 를 처음 값으로
 * 되돌린다. 예외(새 차트 저장 직후 /new → /:id 는 미리보기·고른 쿼리 유지, WD-1239)와 판정 방식은 useRouteRemount 참고.
 */
export default function ChartBuilderPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  // 같은 차트 조각 + 같은 검색 문자열 = 같은 화면의 같은 입력. 하나라도 다르면 다시 마운트할 이유가 생긴다
  const { key, keepFor } = useRouteRemount(`${id ?? 'new'}|${searchParams.toString()}`, id);
  return <ChartBuilderPageContent key={key} onJustCreated={keepFor} />;
}

function ChartBuilderPageContent({ onJustCreated }: { onJustCreated: (id: number) => void }) {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();

  // 주소 id 는 숫자만 받는다(WD-434) — parseInt 는 'abc' 를 NaN(새 차트 + 「NaN」 글자로), '15abc' 를 15(다른 차트)로 읽었다
  const chartId = parseRouteId(id);
  const isInvalidId = chartId === null;
  const isNew = id === undefined;

  // 저장 응답이 늦게 온 사이 사용자가 다른 화면으로 떠나면 이 인스턴스는 이미 언마운트됐다 —
  // 이 뒤의 onJustCreated·navigate 는 살아 있는 래퍼에 섞여 들어가 저장 직후 예외를 오인시킨다(WD-1377 리뷰 2).
  const isMounted = useIsMounted();

  // 접근성: 라벨↔컨트롤 연결용 id 접두사 (#432). 하드코딩 대신 useId 로 충돌을 원천 차단한다.
  const baseId = useId();

  // Pre-selected query from URL (?queryId=123)
  // WD-1571: queryId 는 parseRouteId 로 읽는다 — 'adhoc' 같은 숫자가 아닌 값을 parseInt 하면 NaN 쿼리 id 가 만들어졌다.
  const initialQueryId = parseRouteId(searchParams.get('queryId') ?? undefined) ?? null;
  // WD-1571: 이전 화면(데이터셋 상세·SQL 편집기)이 queryId=adhoc&sql=… 로 넘긴 SQL.
  // 숫자 쿼리 id 가 있으면 그쪽이 우선이라 null, sql 이 공백뿐이어도 null 이다(searchParams 가 이미 디코드한 값이라 다시 디코드하지 않는다).
  const rawHandoffSql = searchParams.get('sql');
  const handoffSql = initialQueryId === null && rawHandoffSql !== null && hasVisibleText(rawHandoffSql) ? rawHandoffSql : null;
  // 쿼리 편집기로 넘길 데이터셋 id — 양의 정수가 아니면 붙이지 않는다
  const handoffDatasetId = parseRouteId(searchParams.get('datasetId') ?? undefined) ?? null;

  // Form state
  const [selectedQueryId, setSelectedQueryId] = useState<number | null>(initialQueryId);
  const [chartType, setChartType] = useState<ChartType>('BAR');
  // 사용자가 차트 타입 버튼을 직접 눌렀는지 — 새 차트에서 쿼리를 다시 실행해도 사용자가 고른 타입을
  // 추천 타입으로 덮어쓰지 않기 위한 표식이다(WD-1212). 렌더에 쓰지 않으므로 state 가 아닌 ref 로 둔다.
  const chartTypeUserPickedRef = useRef(false);
  // 지도로 전환하기 직전의 비지도 설정 — 지도에서 돌아올 때 되살린다(WD-1501)
  const nonMapConfigRef = useRef<ChartConfig | null>(null);
  // 쿼리 실행 순번(WD-1239) — handleRunQuery 가 시작할 때 올리고, 쿼리를 바꾸거나 다른 차트로 옮겨도 올린다.
  // 응답이 돌아왔을 때 자기 순번이 최신이 아니면(그사이 쿼리·화면이 바뀜) 결과·토스트·타입 추천을 모두 버린다.
  // 렌더에 쓰지 않으므로 state 가 아닌 ref 로 둔다.
  const runSeqRef = useRef(0);
  // 지금 도는 최신 실행의 순번(WD-1243) — 「쿼리 실행」 잠금·스피너의 기준이다. 공용 mutation 의 isPending 은
  // 쿼리를 바꿔 대체된(옛) 실행의 응답이 올 때까지도 켜져 있어 새 쿼리를 실행할 수 없게 막았다. 대체되면 null 로 푼다.
  const [runningSeq, setRunningSeq] = useState<number | null>(null);
  // 진행 중 최신 실행의 취소 컨트롤러(WD-1244) — 대체된 실행의 HTTP 요청 자체를 끊어 브라우저에 같은 쿼리 요청이 겹쳐 쌓이지 않게 한다.
  // 서버는 끊긴 HTTP 요청의 SQL 을 스스로 멈추지 않으므로, 실행 키도 함께 들고 있다가 버릴 때 서버에 취소를 요청한다(WD-1245).
  // sent 는 그 키로 실행 요청을 실제로 보냈는지다 — 취소 대기 중에 대체·언마운트돼 보내지 못한 실행은 서버에 없으니 취소할 것도 없다.
  const runAbortRef = useRef<{ controller: AbortController; runKey: string; sent: boolean } | null>(null);
  // 버린 실행들의 서버 취소 요청(WD-1245) — 서버가 동시 실행 허가를 돌려줄 때까지 다음 실행을 기다리게 하려고 잡아 둔다.
  // 대체가 겹쳐도 다음 실행이 앞 취소를 모두 기다리도록 덮어쓰지 않고 앞 약속과 묶는다.
  // 취소 실패는 삼켜 항상 이행된다(취소는 최선 노력이며 실행을 막으면 안 된다).
  const pendingCancelRef = useRef<Promise<void> | null>(null);
  // 진행 중이던 실행을 대체 처리한다(WD-1243) — 순번을 올려 응답을 버리게 하고, 실행 중 잠금도 바로 푼다.
  // ref 와 setState 만 쓰므로 의존성이 없다.
  const invalidateRun = useCallback(() => {
    runSeqRef.current += 1;
    // 대체된 실행의 요청을 취소하고 비운다(WD-1244). 취소 오류는 순번이 이미 바뀌어 handleRunQuery 의 catch 에서 버려진다.
    const running = runAbortRef.current;
    if (running) {
      running.controller.abort();
      // 서버에서 도는 SQL 도 같은 실행 키로 취소한다(WD-1245) — 요청을 실제로 보낸 실행만 대상이다.
      // 응답은 허가가 돌아온 뒤에 오므로 다음 실행이 기다린다. 앞 취소가 아직 진행 중이면 그것과 묶는 것은 방어선이다 —
      // 실행은 보내기 전에 대기 중인 취소를 기다리고 기다린 뒤 ref 를 비우므로(6초 상한 포함) 지금 흐름에서는 거의 겹치지 않는다.
      if (running.sent) {
        const next = analyticsApi.cancelQueryRun(running.runKey).then(
          () => undefined,
          () => undefined,
        );
        pendingCancelRef.current = Promise.all([pendingCancelRef.current ?? Promise.resolve(), next]).then(
          () => undefined,
        );
      }
    }
    runAbortRef.current = null;
    setRunningSeq(null);
  }, []);
  // 화면을 떠나면(언마운트) 도는 실행도 대체 처리한다(WD-1244) — 요청을 끊고 순번을 올려, 취소 오류가 catch 의 순번 검사로 조용히 버려지게.
  useEffect(() => invalidateRun, [invalidateRun]);
  // 래퍼에 알리는 그 id 를 이 인스턴스도 함께 기록한다 — [chartId] 효과가 래퍼 결정을 다시 추측하지 않게(WD-1377 리뷰 3)
  const justCreatedIdRef = useRef<number | null>(null);
  // 차트가 바뀌면 이전 화면에서 고른 타입 표식이 다음 차트로 새지 않게 초기화한다(WD-1212 후속).
  // 진행 중이던 실행의 응답도 무효로 만든다 — 옛 응답이 새 화면의 타입·설정을 덮어쓰지 않게(WD-1239). 첫 마운트에 올라가도 무해하다.
  useEffect(() => {
    chartTypeUserPickedRef.current = false;
    // 저장 직후 전환(/new → 그 id)인지는 방금 onJustCreated 에 넘긴 id 로만 가른다 —
    // chartId 변화로 다시 추측하면 래퍼 규칙과 어긋난다(WD-1377 리뷰 3).
    const savedFromNew = justCreatedIdRef.current !== null && chartId === justCreatedIdRef.current;
    justCreatedIdRef.current = null;
    // 순번만 올리면 옛 실행의 잠금(runningSeq)이 남아 옮겨 간 차트의 「쿼리 실행」이 잠긴다 — 잠금도 함께 푼다(WD-1243).
    if (!savedFromNew) invalidateRun();
  }, [chartId, invalidateRun]);
  // WD-832: 미리보기 「표로 보기」 토글 — 차트 종류를 바꿔도 유지한다(표·지도 종류에서는 버튼이 없고 렌더러도 view 를 무시한다)
  const [tableView, setTableView] = useState(false);
  const [config, setConfig] = useState<ChartConfig>({
    xAxis: '',
    yAxis: [],
    showLegend: true,
    showGrid: true,
    stacked: false,
  });
  // 지금 X축이 어떻게 정해졌는가(WD-2023).
  // - picked: 사용자가 정했다(직접 고름·저장된 차트). 거짓이면 자동으로 잡은 축이라 선·영역 등으로 바꿀 때 날짜로 옮겨도 된다.
  // - dateSwap: 자동으로 날짜로 옮긴 앞·뒤 설정. 다른 타입으로 나갈 때 되돌려, 타입을 왕복하면 원래 설정과 같아지게 한다(「미저장 변경사항」이 남지 않게, WD-1191).
  const xAxisSourceRef = useRef<{ picked: boolean; dateSwap?: { before: ChartConfig; after: ChartConfig } }>({ picked: false });
  const [queryColumns, setQueryColumns] = useState<string[]>([]);
  // 쿼리 응답이 돌아온 시점의 최신 차트 타입·컬럼 — handleRunQuery 는 await 로 응답을 기다리는 동안 사용자가
  // 타입을 바꿀 수 있어, 클릭 시점에 캡처된 값(클로저)을 쓰면 보이는 타입과 만들어진 설정이 어긋난다(WD-1212 후속).
  const chartTypeRef = useRef<ChartType>(chartType);
  const queryColumnsRef = useRef<string[]>(queryColumns);
  useLayoutEffect(() => {
    chartTypeRef.current = chartType;
    queryColumnsRef.current = queryColumns;
  }, [chartType, queryColumns]);
  // 결과 행과, 그 행에서 브라우저 double 로 깎이는 칸의 서버 원문(exactValues, WD-1943·WD-1972 — 표 차트 미리보기와 그림 차트의 값 표가 쓴다).
  // 원문은 행 인덱스로 짝지으므로 한 상태로 묶는다 — 따로 두면 앞 결과의 원문이 새 행을 덮을 수 있다.
  const [queryData, setQueryData] = useState<Pick<AnalyticsQueryResult, 'rows' | 'exactValues'>>({ rows: [] });
  const queryRows = queryData.rows;
  // 숫자 컬럼 — 히트맵 가중치 목록에 숫자 컬럼만 보이게 한다(WD-354). 문자 컬럼을 고르면 히트맵이 사라졌다.
  const numericQueryColumns = useMemo(
    () => queryColumns.filter((col) => isWeightColumn(col, queryRows)),
    [queryColumns, queryRows],
  );
  // 결과가 행 상한(1000행)에 닿았는지(서버 truncated) — 받은 행이 전부인 것처럼 보이지 않게 안내한다(WD-320).
  // 서버는 상한을 넘는 결과가 실제로 있을 때만 truncated 로 표시한다(WD-454 — 정확히 1000행이거나 사용자 LIMIT 1000 이면 false).
  const [queryTruncated, setQueryTruncated] = useState(false);
  // 마지막 실행 결과의 조회자 기준 내보내기 가능(S4) — 차트 이미지도 원본 데이터를 담으므로 같은 정책을 따른다.
  // 서버가 true 를 준 경우만 허용(fail-closed).
  const [exportAllowed, setExportAllowed] = useState(false);
  // 저장 창의 열림·입력값·이름 오류는 SaveDialogHost 안에 있다 — 페이지가 들고 있으면 열기·입력마다 페이지가 다시 그려진다(WD-1359)
  const saveDialogRef = useRef<SaveDialogHostHandle>(null);
  // 쿼리 없이 저장을 눌렀을 때의 오류(WD-1358) — 저장 창을 열지 않고 「저장된 쿼리」 칸에 바로 보여 주며, 쿼리를 고르면 사라진다
  // 저장을 누른 횟수를 세어 두는 값이다(0 = 아직 안 눌렀거나 선택으로 지움) — 눌릴 때마다 오류 줄을 다시 마운트해(key)
  // 스크린리더가 두 번째 저장에서도 role="alert" 를 다시 읽게 한다. 같은 글자의 오류 줄이 그대로 있으면 다시 읽히지 않는다.
  const [queryRequiredAttempt, setQueryRequiredAttempt] = useState(0);
  // (WD-1977) 「쿼리 실행」 툴팁을 연 실행의 순번. 실행과 묶어 두어야 실행 중이 아닐 때 열림 상태가 되지 않고
  // (내용 없는 곳을 aria-describedby 가 가리킨다), 앞 실행에서 연 상태가 다음 실행에 되살아나지 않는다.
  const [runTipSeq, setRunTipSeq] = useState<number | null>(null);
  // 오류를 낸 「저장된 쿼리」 칸으로 포커스를 옮기기 위한 ref (디자인 가이드 09 E절: 제출 시 첫 오류 칸 포커스)
  const savedQueryTriggerRef = useRef<HTMLButtonElement>(null);
  // 대시보드 추가 다이얼로그 상태 (#97)
  const [addToDashboardOpen, setAddToDashboardOpen] = useState(false);

  // Queries list for dropdown
  // 첫 페이지(100개)만 쓰면 101번째 이후 저장 쿼리가 빠지고, 그 쿼리를 쓰는 기존 차트의 쿼리 칸이 비므로 전 페이지를 모은다 (#737)
  // isError: 조회 실패를 빈 목록으로 위장하지 않고 드롭다운 아래에 오류로 드러낸다 (#738)
  const {
    data: allQueries,
    isLoading: queriesLoading,
    isError: queriesError,
  } = useAllSavedQueries();
  const queries = allQueries ?? [];

  // 조회 결과 전체 — 조회 실패 화면(ResourceEntryFailure)이 오류·재조회 진행·실패 시각을 함께 쓴다 (WD-1228)
  const chartResult = useChart(chartId);
  // Existing chart (edit mode) — isError: 존재하지 않는 차트 ID(404 등) 접근 시 에러 감지
  const {
    data: existingChart,
    isLoading: chartLoading,
    isError: chartError,
    isLoadingError: isChartLoadingError,
    error: chartFetchError,
  } = chartResult;
  // 이미 불러온 차트의 재조회 실패는 편집기를 두고 토스트로만 알린다 (WD-1233)
  useRefetchErrorToast(chartResult, '차트 정보를 불러오지 못했습니다.');
  // 서버가 설정을 가린 차트(WD-31②) — 설정 패널·차트 타입·쿼리 실행을 잠그고, 저장 시 config·chartType 을 보내지 않는다(기존 값 유지).
  const configWithheld = existingChart?.configWithheld === true;

  // 「저장된 쿼리」 칸의 항목 — value 는 id 라 이름이 같은 쿼리도 각각 고른다(WD-1968).
  const queryOptions = queries.map((q) => ({ value: String(q.id), label: q.name }));
  // 목록에 없는(조회 실패·로딩 중) 기존 차트의 쿼리도 칸이 비지 않도록 차트가 가진 이름으로 항목을 둔다 (#738)
  if (
    existingChart &&
    selectedQueryId === existingChart.savedQueryId &&
    !queries.some((q) => q.id === existingChart.savedQueryId)
  ) {
    queryOptions.push({ value: String(existingChart.savedQueryId), label: existingChart.savedQueryName ?? '' });
  }
  // 저장(덮어쓰기)·이름 변경은 작성자만 — 서버가 남의 수정 요청을 404 로 거절한다(WD-196). 남이 공유한 차트는 저장 버튼 대신 안내를 둔다.
  // 설정을 바꿔 미리보기를 다시 그려 보는 것(읽기)은 그대로 허용하되, 저장할 수 없으니 「미저장 변경사항」·이탈 경고는 띄우지 않는다.
  const isOwner = useIsOwner();
  const canEdit = isNew || (existingChart != null && isOwner(existingChart.createdBy));

  const executeQuery = useExecuteSavedQuery();
  const createChart = useCreateChart();
  const updateChart = useUpdateChart();
  useInvalidateListsOnEntryNotFound({ isLoadingError: isChartLoadingError, error: chartFetchError }, CHART_LIST_KEY);

  /**
   * 지금 화면 내용의 기준 버전 — 그 내용을 불러온(또는 저장한) 시점의 서버 updatedAt(WD-364 낙관적 잠금).
   * 저장할 때 expectedUpdatedAt 으로 보내 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다.
   * 화면 내용을 서버 값으로 채우는 곳(applyChart)에서만 함께 바꾼다 — 내용과 기준이 어긋나면 다른 탭의 저장을 조용히 덮어쓴다.
   * 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다).
   */
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(null);
  // 마지막 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 띄운다
  const [editConflict, setEditConflict] = useState(false);
  // 「다시 불러오기」 조회 중 충돌 창을 닫으면 늦게 온 결과를 버린다(WD-1740)
  const { fetchLatest } = useConflictReload(editConflict);
  // 충돌 창의 「다시 불러오기」 진행 중 — 저장 중과 함께 창의 버튼을 막는다
  const [isReloading, setIsReloading] = useState(false);

  // 사용자 상호작용 후 변경 여부 추적
  // - 초기 로드(existingChart로부터 setState)는 변경으로 간주하지 않기 위해 핸들러에서 명시적으로 markDirty()를 호출
  const [isDirty, setIsDirty] = useState(false);
  // 저장할 수 없는 사용자(남의 공유 차트)는 변경을 추적하지 않는다 — 저장 못 할 「미저장 변경사항」 경고가 뜨지 않게(WD-196)
  const markDirty = useCallback(() => {
    if (canEdit) setIsDirty(true);
  }, [canEdit]);

  // (WD-1191) 마지막으로 저장·적재한 상태의 기준 스냅샷 — 「미저장 변경사항」은 지금 화면이 이 기준과
  // 다른지로만 끄고 켠다(타입 왕복처럼 기준으로 되돌아오면 저절로 꺼진다). null 이면 아직 기준이 없다.
  const baselineRef = useRef<string | null>(null);
  // (WD-1191) applyChart 는 useCallback([]) 이라 화면의 config 를 폐쇄에서 읽지 못한다 — 최신 값을 ref 로 물려 둔다.
  // 가려진 차트(WD-31②)는 서버 config 가 null 이어도 화면 config 는 그대로 두므로, 기준에 쓸 config 도 화면 값이어야 한다.
  const configRef = useRef(config);
  // (WD-1191) handleRunQuery 는 쿼리 응답을 기다린 뒤에 기준을 다시 잡는다 — 기다리는 동안 사용자가 바꾼
  // 미저장 여부·쿼리 선택을 놓치지 않게, 누른 순간의 폐쇄 값 대신 최신 값을 ref 로 읽는다.
  const isDirtyRef = useRef(isDirty);
  const selectedQueryIdRef = useRef(selectedQueryId);
  // (WD-1239 리뷰) 실행 중 새 차트를 저장하면 응답이 왔을 때는 이미 저장된 차트다 — 누른 순간의 isNew 대신 최신 값을 읽어
  // 저장된 타입·설정을 자동 추천이 덮지 않게 한다.
  const isNewRef = useRef(isNew);
  useEffect(() => {
    configRef.current = config;
    isDirtyRef.current = isDirty;
    selectedQueryIdRef.current = selectedQueryId;
  }, [config, isDirty, selectedQueryId]);
  // isNew 가 바뀔 때만 맞춘다 — handleSave 가 라우터 커밋 전에 내려 둔 값을, 그사이 다른 상태 변경이 되돌리지 않게
  useEffect(() => {
    isNewRef.current = isNew;
  }, [isNew]);
  // (WD-1191) 마운트 최초 스냅샷 — 신규 차트는 이 시점이 기준(쿼리 실행의 자동 추천이 다시 잡는다)이고,
  // 기존 차트는 아래 applyChart 가 서버 내용으로 덮어 쓴다.
  useEffect(() => {
    baselineRef.current = chartSnapshot(chartType, config, selectedQueryId);
    // 초기 한 번만 — 이후 기준은 저장·적재·이름 확정 지점에서만 바꾼다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // (WD-1191) dirty 되살리기 — 표시가 켜진 뒤 화면이 기준과 다시 같아지면 미저장 표시를 끈다.
  // 켜는 경로(markDirty)는 그대로 두고 여기서만 끈다: 실제로 바뀐 게 없을 때 표시와 이탈 확인이 남는 결함을 없앤다.
  useEffect(() => {
    if (!isDirty) return;
    if (baselineRef.current === null) return;
    if (chartSnapshot(chartType, config, selectedQueryId) !== baselineRef.current) return;
    setIsDirty(false);
  }, [isDirty, chartType, config, selectedQueryId]);

  // 미저장 변경 이탈 확인(WD-323) — 사이드바 등 앱 안 링크·브라우저 뒤로·새로고침·탭 닫기를 함께 막는다.
  // 전에는 화면 안 「뒤로」 버튼과 beforeunload 만 막아, 사이드바로 나가면 확인 없이 변경이 사라졌다.
  // 「대시보드에 추가」가 끝난 뒤 가려던 대시보드 경로 — 가드 확인 창에서 「취소」하면(onStay) 추가는 이미 끝났는데
  // 화면만 그대로라 사용자가 결과를 못 본다. 그래서 그 경우에만 「대시보드로 가기」 토스트로 길을 다시 열어 준다.
  // 대시보드 이동이 아닌 가드 취소(뒤로가기 등)에는 경로가 없어 토스트를 띄우지 않는다. 한 번 쓰면 비운다.
  // (WD-1166) 뒤로가기 창이 열린 중 추가가 끝나면 경로를 기억해 두었다가 「취소」 때 토스트를 띄우고, 「이탈」하면 onLeave 로 지운다
  // (이탈한 뒤 남은 경로가 나중의 무관한 취소에 토스트를 띄우지 않게).
  const pendingDashboardPathRef = useRef<string | null>(null);
  // 아래 requestNavigate 는 훅 반환값이라 onStay 보다 늦게 선언된다 — 토스트 클릭 시점에 최신 래퍼를 부르도록 ref 로 잇는다
  const requestDashboardNavigateRef = useRef<(to: string) => void>(() => {});
  // 「대시보드로 가기」 토스트는 고정 id 를 쓴다 — 다시 띄우면 이전 것을 대체해 하나만 남는다.
  // 토스트는 전역 Toaster 에 있어 페이지를 떠나도 남고, 떠난 뒤 눌리면 이 페이지의 낡은 이동 함수가 불려
  // 다음 화면의 미저장 가드를 건너뛰므로 언마운트 때 닫는다(닫힌 토스트는 클릭될 수 없다)
  // 차트가 바뀌면 래퍼가 다시 마운트하므로(WD-1377) 이 정리는 새 차트 저장 직후 전환과 페이지를 떠날 때만 쓰인다 — 이전 차트의 토스트·기억한 경로를 닫는다
  useEffect(() => {
    return () => {
      toast.dismiss(GUARD_CANCEL_TOAST_ID);
      pendingDashboardPathRef.current = null;
    };
  }, [chartId]);
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(isDirty, {
    // (WD-1377 리뷰 1) 같은 pathname 안에서 검색만 바뀌는 이동도 이탈로 본다 —
    // 래퍼가 검색까지 라우트 키로 다시 마운트하므로(WD-1377) 확인 없이 편집이 버려진다.
    interceptSamePathSearch: true,
    // (WD-1166) 「이탈」 확정 — 기억해 둔 대시보드 경로를 지운다
    onLeave: () => {
      pendingDashboardPathRef.current = null;
    },
    onStay: () => {
      const path = pendingDashboardPathRef.current;
      pendingDashboardPathRef.current = null;
      if (!path) return;
      toast('대시보드에 추가했습니다.', {
        id: GUARD_CANCEL_TOAST_ID,
        action: {
          label: '대시보드로 가기',
          onClick: () => {
            requestDashboardNavigateRef.current(path);
          },
        },
      });
    },
  });
  // 대화상자의 이동 요청 — 먼저 가드를 지나고(requestNavigate), 가로챘을 때(true)만 그 결과로 경로를 기억한다(가드가 꺼져 있으면 기억하지 않고 바로 이동한다)
  const requestDashboardNavigate = useCallback(
    (to: string) => {
      // (WD-1166) 가드가 가로챘을 때(true)만 기억한다 — dirty 사본으로 따로 추측하지 않는다. 이미 열린 창이면 훅이 대상을 바꾸지 않는다.
      pendingDashboardPathRef.current = requestNavigate(to) ? to : null;
    },
    [requestNavigate],
  );
  useLayoutEffect(() => {
    requestDashboardNavigateRef.current = requestDashboardNavigate;
  }, [requestDashboardNavigate]);

  // 차트 PNG/SVG 다운로드용 — 미리보기 컨테이너 ref. recharts/nivo SVG 추출에 사용 (이슈 #74).
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  // WD-1359: 미리보기 전용 지연 값 — 칩·축 변경 때 차트 재그리기(수백 ms, 개발 빌드·CPU 4x)가 클릭 처리 안에서
  // 동기로 돌아 칩 강조까지 늦던 문제를 푼다. 칩·패널·저장·내보내기는 즉시 값(chartType·config)을 그대로 쓰고
  // MemoChartRenderer 에만 지연 값을 넘긴다(연달아 눌러도 React 가 마지막 값으로 수렴시킨다).
  // 결과 행·컬럼도 함께 늦춘다 — 쿼리를 다시 실행하면 행·컬럼·기본 config 가 한 번에 바뀌는데, 행만 즉시 값이면
  // 새 컬럼과 옛 config(없는 축)가 짝지어 한 번 깨진 차트를 그리고 무거운 재그리기도 두 번 돈다.
  const deferredChartType = useDeferredValue(chartType);
  const deferredConfig = useDeferredValue(config);
  const deferredData = useDeferredValue(queryData);
  const deferredColumns = useDeferredValue(queryColumns);
  // 미리보기가 아직 즉시 값을 따라오지 못했는지 — 그동안 내보내기는 미리보기 DOM 의 옛 차트를 담게 되므로 막는다.
  const previewPending =
    deferredChartType !== chartType ||
    deferredConfig !== config ||
    deferredData !== queryData ||
    deferredColumns !== queryColumns;

  /** 서버 차트로 화면 내용과 기준 버전을 함께 채운다 — 초기 로드·재조회·충돌 후 「다시 불러오기」가 같은 길을 쓴다 */
  const applyChart = useCallback((chart: Chart) => {
    // 서버 차트가 지금과 다른 쿼리를 가리키면(충돌 뒤 「다시 불러오기」 등) 진행 중이던 실행의 응답을 무효로 만든다(WD-1239).
    // 같은 쿼리면 그대로 둬, 백그라운드 재조회가 정상 실행 결과를 버리지 않게 한다.
    // 순번만 올리면 대체된 실행의 잠금이 남으므로 invalidateRun 으로 잠금도 함께 푼다(WD-1243).
    if (chart.savedQueryId !== selectedQueryIdRef.current) invalidateRun();
    // 서버 차트로 설정을 통째로 바꾸므로 지도 진입 전에 맡겨 둔 옛 설정은 버린다(WD-1501 리뷰 후속)
    nonMapConfigRef.current = null;
    setSelectedQueryId(chart.savedQueryId);
    setChartType(chart.chartType);
    // 가려진 차트는 config 가 null 이다 — 기본 config 를 그대로 둬 렌더러가 null 에서 깨지지 않게 한다(WD-31②).
    if (chart.config) {
      setConfig(chart.config);
      xAxisSourceRef.current = { picked: true }; // 저장된 축은 타입을 바꿔도 지킨다(WD-2023)
    }
    saveDialogRef.current?.setForm({
      name: chart.name,
      description: chart.description ?? '',
      isShared: chart.isShared,
    });
    setBaseUpdatedAt(chart.updatedAt);
    // (WD-1191) 적재한 내용 자체가 미저장 판정의 기준 — 화면 config 는 가려진 차트에서 그대로 남으므로
    // 서버 config 가 없을 때는 화면 값(configRef)을 기준으로 쓴다.
    baselineRef.current = chartSnapshot(
      chart.chartType,
      chart.config ?? configRef.current,
      chart.savedQueryId,
    );
    // 서버 내용으로 채운 직후는 dirty가 아님
    setIsDirty(false);
  }, [invalidateRun]);

  // Load existing chart into state
  useEffect(() => {
    if (existingChart) applyChart(existingChart);
  }, [existingChart, applyChart]);

  // 뒤로가기 버튼 — dirty 면 가드 확인 창, 아니면 즉시 이동
  const handleBackClick = () => requestNavigate('/analytics/charts');

  // Pre-fill save form name for new charts
  useEffect(() => {
    if (isNew && !saveDialogRef.current?.getForm().name) {
      saveDialogRef.current?.setForm((prev) => ({ ...prev, name: '새 차트' }));
    }
  }, [isNew]);

  // Execute query to get columns + rows
  const handleRunQuery = useCallback(async () => {
    if (!selectedQueryId) {
      toast.error('쿼리를 선택하세요.');
      return;
    }
    // 이 실행의 순번 — 응답이 늦게 와도 그사이 쿼리·차트가 바뀌었는지 가려내는 표식이다(WD-1239)
    // 아직 도는 앞 실행이 있으면(빠른 두 번 클릭 등) 먼저 끊고 서버 취소를 요청한다(WD-1245 리뷰) — 순번을 올리기 전에 해야 한다
    if (runAbortRef.current) invalidateRun();
    const seq = ++runSeqRef.current;
    setRunningSeq(seq);
    // 이 실행의 취소 컨트롤러(WD-1244)와 서버 취소용 실행 키(WD-1245)
    const controller = new AbortController();
    const runKey = newRunKey();
    runAbortRef.current = { controller, runKey, sent: false };
    const running = runAbortRef.current;
    try {
      // 버린 실행의 서버 취소가 끝나 허가가 돌아올 때까지 기다렸다가 보낸다(WD-1245) — 안 그러면 새 실행이 동시 실행
      // 한도에 막힌다. 서버 응답이 더뎌도 화면이 멎지 않게 최대 6초만 기다리고, 취소 실패는 이미 삼켜져 있다.
      const pendingCancel = pendingCancelRef.current;
      if (pendingCancel) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          pendingCancel,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 6000);
          }),
        ]);
        clearTimeout(timer);
        if (pendingCancelRef.current === pendingCancel) pendingCancelRef.current = null;
        // 기다리는 사이 또 대체(쿼리 변경·이동)됐으면 이 실행은 보내지 않는다 — 잠금은 finally 가 순번을 보고 푼다
        if (seq !== runSeqRef.current) return;
      }
      // 이 키로 실제 요청을 보낸다 — 이제부터 버려지면 서버 취소 대상이다(WD-1245)
      running.sent = true;
      const result = await executeQuery.mutateAsync({
        id: selectedQueryId,
        signal: controller.signal,
        runKey,
      });
      // 그사이 쿼리를 바꿨거나 다른 차트로 옮겼으면 이 응답은 지금 화면의 것이 아니다 — 결과·토스트·타입 추천을 모두 버린다(WD-1239)
      if (seq !== runSeqRef.current) return;
      if (result.error) {
        toast.error(`쿼리 오류: ${result.error}`);
        return;
      }
      // 이전 결과의 컬럼 — 아래 「컬럼이 달라졌는지」 비교용. setQueryColumns 가 ref 를 갱신하기 전 값을 먼저 잡는다.
      const previousColumns = queryColumnsRef.current;
      setQueryColumns(result.columns);
      setQueryData({ rows: result.rows, exactValues: result.exactValues });
      setQueryTruncated(result.truncated);
      setExportAllowed(result.exportAllowed === true);
      toast.success(
        `${result.truncated ? `상위 ${result.rows.length}행까지` : `${result.rows.length}행`} 로드됨 (${result.executionTimeMs}ms)`,
      );

      // 새 차트에서만 결과로 차트 타입·설정을 자동 구성한다. 실행 중 저장했으면 이미 저장된 차트이므로 하지 않는다(WD-1239 리뷰).
      if (isNewRef.current) {
        if (!chartTypeUserPickedRef.current) {
          // 사용자가 타입을 고르기 전 — 결과에 맞는 추천 타입과 기본 설정을 적용한다(첫 실행 동작).
          const recommended = recommendChartType(result.columns, result.rows);
          const recommendedConfig = buildDefaultConfig(result.columns, result.rows, recommended);
          setChartType(recommended);
          setConfig(recommendedConfig);
          xAxisSourceRef.current = { picked: false };
          // (WD-1191 리뷰 지적 1) 자동 추천은 markDirty 를 켜지 않으므로 기준이 추천 이전 상태로 남는다.
          // 그대로 두면 이후 타입 왕복으로 추천 상태에 돌아와도 기준과 달라 「미저장 변경사항」과 이탈 확인이
          // 남으므로, 아직 미저장 표시가 아닐 때만 추천 결과를 기준으로 다시 잡는다.
          // 응답을 기다리는 동안 바뀐 값을 놓치지 않게 ref 로 최신 값을 읽고, 그사이 쿼리를 바꿨으면 기준을 건드리지 않는다.
          if (!isDirtyRef.current && selectedQueryIdRef.current === selectedQueryId) {
            baselineRef.current = chartSnapshot(recommended, recommendedConfig, selectedQueryId);
          }
        } else {
          // 사용자가 직접 고른 타입은 재실행이 덮어쓰지 않는다(WD-1212). 다만 결과 컬럼(길이·순서 포함)이
          // 이전과 달라졌다면 기존 축 설정이 새 결과에 없는 컬럼을 가리키므로, 고른 타입 기준으로 기본 설정만 다시 만든다.
          // 타입은 응답 시점의 최신 값(ref)으로 읽는다 — 쿼리가 도는 중 사용자가 타입을 바꿔도 보이는 타입과 설정이 맞는다.
          // 이 분기는 타입을 고를 때 markDirty 가 이미 켜졌으므로 기준(baselineRef)을 건드리지 않는다(WD-1191).
          const columnsChanged =
            result.columns.length !== previousColumns.length ||
            result.columns.some((col, i) => col !== previousColumns[i]);
          if (columnsChanged) {
            setConfig(buildDefaultConfig(result.columns, result.rows, chartTypeRef.current));
            // 지도 설정에는 X축이 없다 — 지도에 맡겨 둔 설정의 축을 사용자가 골랐는지는 그대로 기억한다(WD-2023)
            if (chartTypeRef.current !== 'MAP') xAxisSourceRef.current = { picked: false };
          }
        }
      }
    } catch (error) {
      // 늦게 온 앞 실행의 오류도 지금 화면과 무관하므로 안내하지 않는다(WD-1239)
      if (seq !== runSeqRef.current) return;
      handleApiError(error, '쿼리 실행에 실패했습니다.');
    } finally {
      // 자기 컨트롤러일 때만 비운다(WD-1244) — 대체된 실행이 새 실행의 컨트롤러를 지우면 안 된다
      if (runAbortRef.current === running) runAbortRef.current = null;
      // 자기 실행일 때만 잠금을 푼다(WD-1243) — 늦게 끝난 옛 실행이 그사이 시작한 새 실행의 잠금을 풀면 안 된다
      setRunningSeq((cur) => (cur === seq ? null : cur));
    }
  }, [selectedQueryId, executeQuery, invalidateRun]);

  // When chartType changes, rebuild default config if we already have columns but config is empty
  // MAP ↔ 비MAP 전환 시 항상 config 리빌드 (렌더링 패러다임이 다름)
  const handleChartTypeChange = (type: ChartType) => {
    // 사용자가 직접 고른 타입 — 이후 쿼리 재실행이 추천 타입으로 덮어쓰지 않게 표시한다(WD-1212)
    chartTypeUserPickedRef.current = true;
    if (type !== chartType) markDirty();
    setChartType(type);
    const switchingToOrFromMap = type === 'MAP' || chartType === 'MAP';
    // 지도로 들어갈 때 지금 설정(X·Y·범례·격자 등)을 맡겨 둔다 — 지도는 설정 모양이 달라 리빌드하지만,
    // 되돌아올 때 사용자가 고른 Y축·범례·격자를 잃지 않게 하려는 것(WD-1501)
    if (type === 'MAP' && chartType !== 'MAP') {
      nonMapConfigRef.current = config;
    }
    // 지도에서 나갈 때 맡겨 둔 설정이 있고 그 컬럼이 지금 쿼리 결과에 그대로 있으면 되살린다 — 아니면(쿼리·컬럼이 바뀜) 기본값으로 리빌드
    // 맡겨 둔 설정은 지도를 나가는 순간 컬럼 유무와 상관없이 늘 비운다 — 오래된 설정이 나중에 되살아나지 않게.
    if (chartType === 'MAP' && type !== 'MAP') {
      const saved = nonMapConfigRef.current;
      nonMapConfigRef.current = null;
      // 되살릴지는 돌아갈 타입이 실제로 읽는 컬럼(Y축뿐 아니라 groupBy·valueColumn·시가/고가/저가/종가 등)이
      // 모두 지금 쿼리 결과에 있는지로 판정한다. 히스토그램처럼 Y축을 안 쓰는 타입도 범례·격자·bins 를 이어 받는다.
      if (
        saved &&
        queryColumns.length > 0 &&
        saved.xAxis &&
        findMissingChartColumns(type, saved, queryColumns, queryRows).length === 0
      ) {
        applyTypeToConfig(saved, type);
        return;
      }
    }
    if (queryColumns.length > 0 && (!config.xAxis || switchingToOrFromMap)) {
      setConfig(buildDefaultConfig(queryColumns, queryRows, type));
      // 지도로 들어갈 때는 맡겨 둔 설정의 축을 사용자가 골랐는지 기억해 둔다 — 돌아올 때 되살린다(WD-2023)
      if (type !== 'MAP') xAxisSourceRef.current = { picked: false };
      return;
    }
    applyTypeToConfig(config, type);
  };

  /** 자동으로 잡힌 X축을 첫 날짜 컬럼으로 옮긴 설정 — 사용자가 고른 축이거나 날짜가 없으면 그대로 돌려준다(WD-2023) */
  const moveXAxisToDate = (base: ChartConfig, type: ChartType): ChartConfig => {
    if (xAxisSourceRef.current.picked) return base;
    const defaults = buildDefaultConfig(queryColumns, queryRows, type);
    if (defaults.xAxis === base.xAxis || !isDateColumn(defaults.xAxis, queryRows)) return base;
    // 히트맵의 열처럼 날짜가 Y축에 있었으면 같은 컬럼이 두 축에 놓이므로 빼고, 남은 Y축이 없으면 기본 숫자 컬럼을 둔다
    let yAxis = base.yAxis;
    if (yAxis.includes(defaults.xAxis)) {
      const restY = yAxis.filter((col) => col !== defaults.xAxis);
      yAxis = restY.length > 0 ? restY : defaults.yAxis;
    }
    const after = { ...base, xAxis: defaults.xAxis, yAxis };
    xAxisSourceRef.current = { picked: false, dateSwap: { before: base, after } };
    return after;
  };

  /** 날짜로 옮겼던 축을 되돌린 설정 — X축을 직접 고르면 dateSwap 이 지워지고, 그사이 바꾼 Y축은 그대로 둔다(WD-2023) */
  const undoDateSwap = (base: ChartConfig): ChartConfig => {
    const swap = xAxisSourceRef.current.dateSwap;
    if (!swap) return base;
    xAxisSourceRef.current = { picked: false };
    return { ...base, xAxis: swap.before.xAxis, yAxis: base.yAxis === swap.after.yAxis ? swap.before.yAxis : base.yAxis };
  };

  // 타입에 맞게 설정을 보정해 반영한다 — base 가 현재 설정과 다르면(되살린 설정) 그것을 반영하고,
  // 산점도·히스토그램은 X축도 숫자 축이라 문자 X축을 숫자 컬럼으로 바꾼다(WD-308).
  // 시간 축 차트(선·영역·캔들스틱)는 자동으로 잡힌 X축만 첫 날짜 컬럼으로 바꾸고, 나갈 때 되돌린다(WD-2023)
  const applyTypeToConfig = (base: ChartConfig, type: ChartType) => {
    const isTimeAxis = TIME_X_AXIS_TYPES.has(type);
    const config_ = isTimeAxis ? moveXAxisToDate(base, type) : undoDateSwap(base);
    if (config_ !== config) setConfig(config_);
    if (isTimeAxis) return;
    // 산점도·히스토그램은 X축도 숫자 축이다 — 다른 타입에서 고른 문자 X축(예: city)이 남으면 아무것도 그려지지 않으므로,
    // 숫자 컬럼이 있으면 첫 숫자 컬럼으로 바꾼다(WD-308). 숫자 판단은 빈 값을 세지 않는 isWeightColumn 으로 — 드문드문 빈 측정값 컬럼을
    // 문자로 오인해 바꾸지 않게. 숫자 컬럼이 없으면 그대로 두고 미리보기가 안내한다.
    if (NUMERIC_X_AXIS_TYPES.has(type) && queryColumns.length > 0 && !isWeightColumn(config_.xAxis, queryRows)) {
      // WD-1955: 바꿔 넣을 숫자 컬럼도 축 후보에서 고른다 — 내부 번호 id 같은 시스템 컬럼이 X축이 되지 않게
      const numericCols = chartAxisCandidates(queryColumns, queryRows).filter((col) => isWeightColumn(col, queryRows));
      const numericX = numericCols[0];
      if (numericX) {
        // 산점도는 Y 도 숫자여야 한다 — X 로 옮긴 컬럼은 Y 에서 빼고, 그래서 Y 가 비면 다음 숫자 컬럼을 Y 로 둔다
        const restY = config_.yAxis.filter((col) => col !== numericX);
        const yAxis =
          type === 'SCATTER' && restY.length === 0 ? numericCols.slice(1, 2) : restY;
        // Y 를 채울 숫자 컬럼이 없으면 바꾸지 않는다 — 산점도는 어차피 못 그리고, 되돌아갈 때 원래 X·Y 만 잃는다(WD-1955)
        if (type === 'SCATTER' && yAxis.length === 0) return;
        setConfig({ ...config_, xAxis: numericX, yAxis });
        // 자동으로 바꾼 숫자 축이다 — 선으로 바꿀 때 사용자가 고른 축으로 보지 않게 한다(WD-2023)
        xAxisSourceRef.current = { picked: false };
      }
    }
  };

  // 축 설정 변경 — AxisConfigPanel에 전달
  const handleConfigChange = (next: ChartConfig) => {
    markDirty();
    if (next.xAxis !== config.xAxis) xAxisSourceRef.current = { picked: true };
    setConfig(next);
  };

  // 쿼리 선택 변경
  // value 가 없으면 「쿼리 선택」(해제)
  const handleQueryChange = (value: string | undefined) => {
    const nextId = value === undefined ? null : parseInt(value, 10);
    if (nextId !== selectedQueryId) {
      // 선택이 바뀌면 「쿼리를 선택하면 저장할 수 있습니다」 오류는 더 이상 맞지 않으므로 지운다(WD-1358)
      setQueryRequiredAttempt(0);
      markDirty();
      // 쿼리가 바뀌면 진행 중이던 실행의 응답을 무효로 만들고 실행 잠금도 푼다 — 옛 쿼리 결과가 새 선택을 채우지 않게(WD-1239),
      // 옛 응답을 기다리느라 새 쿼리를 실행하지 못하는 일이 없게(WD-1243)
      invalidateRun();
    }
    // 쿼리가 바뀌면 지도 진입 전에 맡겨 둔 설정의 컬럼이 더는 맞지 않는다 — 버린다(WD-1501 리뷰 후속)
    nonMapConfigRef.current = null;
    setSelectedQueryId(nextId);
    setQueryColumns([]);
    setQueryData({ rows: [] });
    setQueryTruncated(false);
    setExportAllowed(false);
  };

  // 쿼리가 이미 골라져 있으면(서버 버전 다시 불러오기 등으로 선택이 채워진 경우 포함) 옛 오류는 보이지 않는다(WD-1358)
  const showQueryRequired = queryRequiredAttempt > 0 && !selectedQueryId;

  const handleSaveClick = () => {
    if (!canEdit) return; // 남의 차트는 저장 창을 열지 않는다(WD-196)
    if (!selectedQueryId) {
      // 쿼리 목록을 불러오는 중이거나 실패했거나 설정이 잠긴 차트면 칸이 비활성이라 고를 수도 포커스를 줄 수도 없다 —
      // 「쿼리를 선택하라」는 인라인 오류 대신 왜 저장할 수 없는지만 토스트로 알린다(실패는 칸 아래 안내도 이미 보인다)
      if (queriesLoading || queriesError || configWithheld) {
        toast.error(
          queriesError
            ? '저장 쿼리 목록을 불러오지 못해 저장할 수 없습니다.'
            : queriesLoading
              ? '저장 쿼리 목록을 불러오는 중입니다. 잠시 뒤 다시 저장해 주세요.'
              : '설정이 잠긴 차트는 쿼리를 고를 수 없어 저장할 수 없습니다.',
        );
        return;
      }
      // 쿼리 없이는 저장할 수 없다 — 창을 열고 나서야 토스트로 알리면 창 뒤에 가려진 쿼리 칸이 어디인지 안 보이므로,
      // 창을 열지 않고 칸에 인라인 오류를 내고 포커스를 옮긴다(디자인 가이드 06 인라인 우선·09 E절 첫 오류 칸 포커스)
      setQueryRequiredAttempt((n) => n + 1);
      savedQueryTriggerRef.current?.focus();
      return;
    }
    // 입력값 채우기·오류 비우기·열기가 모두 SaveDialogHost 안에서 일어나 페이지는 다시 그려지지 않는다
    saveDialogRef.current?.open(
      existingChart
        ? {
            name: existingChart.name,
            description: existingChart.description ?? '',
            isShared: existingChart.isShared,
          }
        : undefined,
    );
  };

  // WD-1378: 표·지도·표 보기에는 내보낼 차트 그림이 없어 메뉴 항목을 미리 비활성화한다(그 밖의 그림 없음은 핸들러가 안내)
  const downloadItemsDisabled =
    previewPending || deferredChartType === 'TABLE' || deferredChartType === 'MAP' || tableView;

  /**
   * 차트 미리보기를 SVG/PNG로 내보낸다 (이슈 #74).
   * - SVG: 본 차트 그림 영역의 <svg>를 그대로 직렬화하여 다운로드 (벡터, 무손실).
   * - PNG: SVG를 Canvas에 그려 래스터 변환 (보고서 첨부용, 2배 해상도).
   * 본 차트 그림이 없으면(쿼리 미실행·표·지도·누락 컬럼 안내 등) 파일 없이 토스트로 안내하고 종료.
   */
  const handleDownloadChart = async (format: 'svg' | 'png') => {
    // WD-1359: 지연 미리보기가 칩·축 변경을 아직 그리지 않았으면 옛 차트가 담기므로 내보내지 않는다(메뉴 항목도 비활성).
    if (previewPending) return;
    const svg = findChartSvg(previewContainerRef.current);
    if (!svg) {
      // WD-1378: 그림이 없는 화면(표·지도·누락 컬럼 안내 등)에서는 파일 없이 안내만 띄운다
      toast.error('다운로드할 차트가 없습니다. 차트 화면(표·지도 제외)에서 쿼리를 실행한 뒤 시도해 주세요.');
      return;
    }
    // 범례는 파일에 들어가지 않으므로 범례가 화면에 있으면 성공 토스트에 한계를 알린다
    const legendNote = hasChartLegend(previewContainerRef.current)
      ? ' (범례는 파일에 포함되지 않습니다)'
      : '';
    const baseName = sanitizeFilename(existingChart?.name ?? '차트');
    try {
      if (format === 'svg') {
        exportChartAsSvg(svg, baseName);
        toast.success(`SVG 파일을 다운로드했습니다.${legendNote}`);
      } else {
        await exportChartAsPng(svg, baseName);
        toast.success(`PNG 파일을 다운로드했습니다.${legendNote}`);
      }
    } catch (e) {
      toast.error(
        `차트 다운로드 실패: ${e instanceof Error ? e.message : '알 수 없는 오류'}`
      );
    }
  };

  /** force: 기준 버전을 보내지 않아 서버가 비교하지 않는다 — 편집 충돌 뒤 「내 변경으로 덮어쓰기」(WD-364) */
  const handleSave = async (force = false) => {
    // 클릭 시점의 최신 입력값을 ref 에서 읽는다
    const saveForm = saveDialogRef.current?.getForm();
    if (!saveForm || !hasVisibleText(saveForm.name)) return;
    saveDialogRef.current?.setNameError(null);
    // 방어용 — 저장 창은 쿼리가 있을 때만 열리므로(handleSaveClick, WD-1358) 화면에서는 닿지 않는다
    if (!selectedQueryId) {
      toast.error('쿼리를 선택하세요.');
      return;
    }
    // 가려진 차트는 설정을 바꿀 수 없고 보내지도 않으므로 축 검증을 건너뛴다(WD-31②).
    if (!configWithheld) {
      // WD-88: 원본 쿼리의 컬럼 이름이 바뀌어 설정이 결과에 없는 컬럼을 가리키면, 미리보기에 안내만 뜬 채로
      // 깨진 설정이 저장될 수 있다. 쿼리를 실행해 결과 컬럼을 알 때만(queryColumns 가 있을 때) 저장을 막는다.
      // 타입별 검증보다 먼저 둔다 — 이름이 틀린 경우 "공간 데이터 없음" 같은 덜 정확한 안내보다 원인을 바로 알려 준다.
      const missingColumns = findMissingChartColumns(chartType, config, queryColumns, queryRows);
      if (missingColumns.length > 0) {
        toast.error(`쿼리 결과에 없는 컬럼이 있어 저장할 수 없습니다: ${missingColumns.join(', ')}`);
        return;
      }
      if (chartType === 'MAP') {
        if (!config.spatialColumn) {
          toast.error('공간 컬럼을 선택하세요.');
          return;
        }
        // 선택된 공간 컬럼이 실제 GeoJSON 데이터를 포함하는지 검증
        // — 저장 시점에 row 데이터를 기반으로 타입을 검사해 비공간 컬럼 저장을 차단한다
        if (!isGeoJsonColumn(config.spatialColumn, queryRows)) {
          toast.error('선택한 컬럼에 공간 데이터(GeoJSON)가 없습니다. GEOMETRY 타입 컬럼을 선택하세요.');
          return;
        }
      } else if (chartType === 'CANDLESTICK') {
        // 캔들스틱은 yAxis 대신 시가/고가/저가/종가 4개 컬럼 매핑이 필수 (#663).
        // 하나라도 비어 있으면 CandlestickChartView가 0으로 폴백해 flat 캔들이 그려진다.
        if (!config.xAxis) {
          toast.error('X축을 설정하세요.');
          return;
        }
        if (!config.open || !config.high || !config.low || !config.close) {
          toast.error('시가/고가/저가/종가 컬럼을 모두 선택하세요.');
          return;
        }
      } else if (chartType === 'HEATMAP') {
        // 히트맵은 행(xAxis)/열(yAxis[0])/값(valueColumn) 3개 컬럼이 모두 필요하고
        // 서로 겹치면 격자가 깨진다 (#664) — 저장 시점에 명시적으로 차단한다.
        const col = config.yAxis[0];
        if (!config.xAxis || !col || !config.valueColumn) {
          toast.error('행, 열, 값(색상 기준) 컬럼을 모두 선택하세요.');
          return;
        }
        if (config.xAxis === col || config.xAxis === config.valueColumn || col === config.valueColumn) {
          toast.error('행, 열, 값 컬럼은 서로 달라야 합니다.');
          return;
        }
      } else if (['BOXPLOT', 'HISTOGRAM'].includes(chartType)) {
        // 이 타입들은 yAxis 대신 전용 컬럼 설정 사용 — xAxis만 필수
        if (!config.xAxis) {
          toast.error('X축을 설정하세요.');
          return;
        }
        // WD-305: 박스 플롯은 통계 컬럼을 그대로 읽는다 — 없으면 0 으로 납작하게 그려진 차트가 저장되므로 막는다.
        // 쿼리를 실행해 결과 컬럼을 알 때만 검사한다(위 없는 컬럼 검사와 같은 기준).
        if (chartType === 'BOXPLOT' && queryColumns.length > 0) {
          const missingStats = findMissingBoxplotStats(queryColumns);
          if (missingStats.length > 0) {
            toast.error(
              `박스 플롯은 쿼리 결과에 ${BOXPLOT_REQUIRED_COLUMNS_LABEL} 컬럼이 있어야 저장할 수 있습니다. 없는 컬럼: ${missingStats.join(', ')}`,
            );
            return;
          }
        }
      } else {
        // WD-505: 게이지·값 하나 타입·계열 타입의 필수 축은 미리보기 안내와 같은 규칙·문구로 검사한다
        const axesMessage = findMissingChartAxesMessage(chartType, config);
        if (axesMessage) {
          toast.error(axesMessage);
          return;
        }
        // WD-1955: X축이 숫자로 읽히지 않는 산점도는 미리보기가 안내만 그린다 — 그릴 수 없는 차트가 저장되지 않게 같은 문구로 막는다.
        // 값이 모두 빈 X축은 이번 결과만 빈 숫자 컬럼일 수 있어 막지 않는다 — 막으면 저장된 산점도의 이름도 못 바꾼다
        if (
          chartType === 'SCATTER' &&
          isScatterXNotNumeric(config.xAxis, queryRows) &&
          queryRows.some((row) => isNonNumericValue(row[config.xAxis]))
        ) {
          toast.error('산점도의 X축은 숫자 컬럼이어야 합니다');
          return;
        }
      }
    }

    try {
      if (isNew) {
        const created = await createChart.mutateAsync({
          name: saveForm.name,
          description: saveForm.description || undefined,
          savedQueryId: selectedQueryId,
          chartType,
          config,
          isShared: saveForm.isShared,
        });
        toast.success(`차트 "${created.name}" 저장 완료`);
        saveDialogRef.current?.close();
        // 이미 떠난 인스턴스 — 저장은 서버에 성공했으므로 안내(위 toast)까지만 하고 이동·표식은 하지 않는다.
        if (!isMounted()) return;
        // 저장 성공 → dirty 해제 후 신규 차트 상세로 replace
        // (WD-1191) 방금 보낸 내용을 기준으로 다시 잡는다 — 다음 미저장 판정은 여기서 시작한다.
        baselineRef.current = chartSnapshot(chartType, config, selectedQueryId);
        setIsDirty(false);
        // 같은 화면의 주소만 바뀌는 전환 — 래퍼에 미리 알려 그 전환에서 다시 마운트를 건너뛰게 한다(WD-1239).
        // 라우터 전환이 먼저 커밋되면 래퍼가 표식을 못 읽을 수 있으므로 navigate 전에 보낸다.
        justCreatedIdRef.current = created.id;
        onJustCreated(created.id);
        // 라우터 전환은 transition 으로 늦게 커밋된다 — 그 사이 도착한 응답도 저장된 차트로 보도록 바로 내린다
        isNewRef.current = false;
        navigate(`/analytics/charts/${created.id}`, { replace: true });
      } else {
        // 편집 기준 버전(WD-364) — 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다. 덮어쓰기는 빼고 보낸다.
        const version = force ? {} : { expectedUpdatedAt: baseUpdatedAt };
        const saved = await updateChart.mutateAsync({
          id: chartId!,
          // 가려진 차트는 이름·설명·공유만 보낸다 — config·chartType 을 빼야 서버의 기존 설정이 덮어써지지 않는다(WD-31②).
          data: configWithheld
            // 설명은 지웠어도 빈 문자열로 보낸다 — undefined 면 필드가 빠져 서버가 "변경 없음"으로 보고 옛 설명을 남긴다(WD-197).
            ? { name: saveForm.name, description: saveForm.description, isShared: saveForm.isShared, ...version }
            : {
                name: saveForm.name,
                description: saveForm.description,
                chartType,
                config,
                isShared: saveForm.isShared,
                ...version,
              },
        });
        // 새 버전을 바로 기준으로 삼는다 — 재조회를 기다리면 그 사이 다시 저장할 때 자기 저장과 충돌한다.
        // 응답에 버전이 없으면(옛 서버·모킹) null — 다음 저장은 비교 없이 나간다(자기 충돌보다 안전한 쪽)
        setBaseUpdatedAt(saved?.updatedAt ?? null);
        setEditConflict(false);
        toast.success('차트가 수정되었습니다.');
        saveDialogRef.current?.close();
        // 수정 성공 → dirty 해제 (페이지 이동은 없음)
        // (WD-1191) 방금 보낸 내용을 기준으로 다시 잡는다 — 가려진 차트는 config·chartType 을 보내지 않아도
        // 화면이 그대로므로 화면 값이 곧 기준이다.
        baselineRef.current = chartSnapshot(chartType, config, selectedQueryId);
        setIsDirty(false);
      }
    } catch (error) {
      // 편집 충돌은 토스트 대신 안내 창으로 — 사용자가 다시 불러올지 덮어쓸지 고른다(WD-364)
      // 떠난 뒤(WD-1746)에는 띄울 창·이름 칸이 없으므로 아래 두 409 도 서버 문구 토스트로 알린다
      if (isMounted() && isEditConflict(error)) {
        setEditConflict(true);
        return;
      }
      // 이름 중복(409 DUPLICATE_NAME, WD-824)은 서버 문구를 이름 칸 아래에 보이고 토스트는 생략한다
      if (isMounted() && isDuplicateName(error)) {
        saveDialogRef.current?.setNameError(extractApiError(error, '이미 있는 차트 이름입니다. 다른 이름을 입력하세요.'));
        return;
      }
      // 대상이 지워졌으면(404) 덮어쓰기는 성공할 수 없으므로 충돌 창을 닫는다(WD-2063)
      if (isMounted() && isNotFoundError(error)) setEditConflict(false);
      handleApiError(error, '차트 저장에 실패했습니다.');
    }
  };

  /**
   * 편집 충돌의 「다시 불러오기」(WD-364) — 최신 차트를 서버에서 새로 받아 화면을 그것으로 바꾸고 내 변경을 버린다.
   * 캐시의 차트가 재조회 결과와 같으면(구조 공유로 같은 참조) 로드 effect 가 다시 돌지 않으므로 applyChart 로 직접 채운다.
   * 저장 창은 닫는다 — 화면에서 최신 내용을 확인한 뒤 다시 저장하게 한다.
   */
  const handleReloadLatest = async () => {
    if (!chartId) return;
    setIsReloading(true);
    try {
      const latest = await fetchLatest(['analytics', 'charts', chartId], () =>
        analyticsApi.getChart(chartId).then((r) => r.data),
      );
      // 그사이 충돌 창이 닫혔다(WD-1740)
      if (!latest) return;
      applyChart(latest);
      setEditConflict(false);
      saveDialogRef.current?.close();
    } catch (error) {
      // 대상이 지워졌으면(404) 충돌 창에 남을 선택지가 없으므로 닫는다(WD-2063). 떠난 뒤의 실패는 fetchLatest 가 삼킨다
      if (isNotFoundError(error)) setEditConflict(false);
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
    } finally {
      setIsReloading(false);
    }
  };

  // 저장 창(memo)에 넘길 안정된 저장 함수 — 렌더마다 새 함수를 넘기면 memo 가 깨져 닫힌 창도 페이지와 함께 다시 그려진다.
  // 최신 handleSave 는 ref 로 읽는다(requestDashboardNavigateRef 와 같은 방식).
  const handleSaveRef = useRef(handleSave);
  useLayoutEffect(() => {
    handleSaveRef.current = handleSave;
  });
  const handleHostSave = useCallback(() => {
    void handleSaveRef.current();
  }, []);

  if (!isNew && chartLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  // 404·잘못된 id 만 찾을 수 없음, 그 밖은 다시 시도할 수 있는 조회 실패 (WD-1228)
  // 데이터가 이미 있으면(저장 뒤 재조회 실패 등) 실패 화면으로 바꾸지 않는다 — 저장 안 한 편집을 잃지 않게 (WD-1233)
  if (!isNew && ((chartError && !existingChart) || isInvalidId)) {
    return (
      <ResourceEntryFailure
        icon={BarChart2}
        noun="차트"
        notFoundMessage="차트를 찾을 수 없습니다."
        query={chartResult}
        notFound={isInvalidId}
        onBackToList={() => navigate('/analytics/charts')}
      />
    );
  }

  const isSaving = createChart.isPending || updateChart.isPending;
  const isRunning = runningSeq !== null;
  // 「쿼리 실행」 비활성 사유 하나 — 툴팁 차단 판정과 버튼 disabled 가 같은 값에서 나오게 해
  // 두 곳이 서로 어긋나(한쪽만 비활성 등) 사유와 동작이 불일치하는 것을 막는다(WD-1536).
  // 실행 중은 여기에 넣지 않는다 — disabled 는 누른 버튼의 초점을 body 로 떨어뜨려 PendingButton 의 pending 으로 잠근다(WD-1977)
  const runBlocked = !selectedQueryId || configWithheld;
  // 「쿼리 실행」 버튼 — 차단·미차단 두 래퍼가 같은 버튼을 쓴다.
  // 툴팁 트리거가 버튼 자신이라 실행 중에도 hover 가 닿아야 해 aria-disabled 의 pointer-events-none 을 되돌린다(클릭은 PendingButton 이 막는다).
  const runButtonElement = (
    <PendingButton
      size="sm"
      className="w-full gap-1.5 aria-disabled:pointer-events-auto aria-disabled:hover:bg-primary"
      onClick={handleRunQuery}
      onKeyDown={ignoreEnterRepeat}
      pending={isRunning}
      disabled={runBlocked}
    >
      {isRunning ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <Play className="h-4 w-4" />
      )}
      쿼리 실행
    </PendingButton>
  );
  // WD-1571: 넘긴 SQL 안내 — 새 차트이고 넘긴 SQL 이 있으며 저장 쿼리를 아직 고르지 않았을 때만 있다(고르면 사라진다).
  // 보일 SQL 과 쿼리 편집기 주소를 한 값으로 묶어 표시 조건과 내용이 따로 놀지 않게 한다.
  // 편집기 주소는 편집기 기존 순서(datasetId 먼저, sql 나중)를 따르고, datasetId 는 양의 정수일 때만 붙인다(parseRouteId).
  const sqlHandoff =
    isNew && handoffSql !== null && !selectedQueryId
      ? {
          sql: handoffSql,
          editorPath:
            '/analytics/queries/new?' +
            (handoffDatasetId !== null ? `datasetId=${handoffDatasetId}&` : '') +
            `sql=${encodeURIComponent(handoffSql)}`,
        }
      : null;
  // 쿼리 실행 완료 문구 — 결과가 없으면 null(상태 그릇에 텍스트 노드를 두지 않아 :empty 가 맞게, WD-916)
  const runStatusText =
    queryColumns.length === 0
      ? null
      : queryTruncated
        ? `${queryColumns.length}개 컬럼, 상위 ${queryRows.length}개 행 로드됨 (행 상한 — 결과가 더 있을 수 있음)`
        : `${queryColumns.length}개 컬럼, ${queryRows.length}개 행 로드됨`;

  return (
    <div className="space-y-6">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={existingChart?.name} />
      {/* Toolbar */}
      <div className="flex items-center gap-3 flex-wrap">
        <Button
          variant="ghost"
          size="icon"
          aria-label="목록으로 돌아가기"
          onClick={handleBackClick}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>

        {/* 좁은 화면(sm 미만)에서는 제목이 뒤로 가기 버튼 옆 한 줄을 모두 차지하고 버튼들은 다음 줄로 내려간다(WD-306) —
            버튼과 한 줄을 나누면 차트 이름이 「QA…」처럼 두세 글자만 남았다. 3rem = 뒤로 가기 버튼(2.25rem) + 간격(0.75rem). */}
        <div className="flex-1 basis-[calc(100%-3rem)] sm:basis-0 min-w-0 flex flex-col">
          {existingChart ? (
            /* 문서 개요에 페이지 heading 이 하나는 있어야 한다(02-typography §2.2, #433).
               툴바 내 제목이라 시각 크기(text-lg)는 그대로 두고 태그만 h1 으로 올린다.
               그래도 잘리는 긴 이름은 마우스를 올리거나 길게 눌러 전체를 볼 수 있게 title 을 단다(WD-306). */
            <h1 className="text-lg font-semibold truncate" title={existingChart.name}>
              {existingChart.name}
            </h1>
          ) : (
            <h1 className="text-lg font-semibold text-muted-foreground">새 차트</h1>
          )}
          {/* 미저장 변경사항 표시 — PipelineEditorPage와 동일한 시각 패턴 */}
          {isDirty && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <span className="text-muted-foreground">●</span>
              미저장 변경사항
            </span>
          )}
        </div>

        {/* 차트 이미지 다운로드 (PNG/SVG) — 보고서·문서 첨부용 (이슈 #74).
            비활성이면 사유 툴팁을 단다(주 버튼, 스펙 §5-4) — 실행 결과가 없으면 '먼저 쿼리를 실행해 주세요.',
            실행 결과가 있는데 정책상 내보내기 불가면 정책 차단 문구(WD-1216: 실행 전에도 사유를 알려 비활성 원인을 모르는 문제 해소). 트리거 안쪽을 감싸면 드롭다운 동작이 꼬이므로 분기로 나눈다.
            설정이 가려진 차트는 미리보기를 그릴 수 없으니 버튼을 아예 두지 않는다(WD-31②) — 내보내기 차단 툴팁보다 우선. */}
        {!configWithheld &&
          (queryColumns.length === 0 || !exportAllowed ? (
            <ExportBlockedTooltip
              blocked
              label="차트 다운로드"
              message={queryColumns.length === 0 ? '먼저 쿼리를 실행해 주세요.' : undefined}
            >
              <Button variant="outline" size="sm" className="gap-1.5" aria-label="차트 다운로드">
                <Download className="h-4 w-4" />
                다운로드
              </Button>
            </ExportBlockedTooltip>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  aria-label="차트 다운로드"
                >
                  <Download className="h-4 w-4" />
                  다운로드
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={downloadItemsDisabled} onSelect={() => void handleDownloadChart('png')}>
                  <FileImage className="h-4 w-4" />
                  PNG 이미지로 저장
                </DropdownMenuItem>
                <DropdownMenuItem disabled={downloadItemsDisabled} onSelect={() => void handleDownloadChart('svg')}>
                  <FileType className="h-4 w-4" />
                  SVG 벡터로 저장
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ))}

        {/* 대시보드 추가 (#97) — 차트가 저장된 상태에서만 활성화.
            저장 안 된 차트는 chartId가 없어 위젯으로 추가 불가. */}
        {chartId && (
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => setAddToDashboardOpen(true)}
            disabled={isDirty}
            title={isDirty ? '저장 후 대시보드에 추가할 수 있습니다' : '대시보드에 추가'}
          >
            <LayoutDashboard className="h-4 w-4" />
            대시보드에 추가
          </Button>
        )}

        {/* 저장은 작성자에게만(WD-196) */}
        {canEdit && (
          /* 우측 절대배치 컨테이너 — 쿼리 필수 거절 안내를 눌린 저장 버튼 바로 아래에 둔다(WD-1536).
             왼쪽 「데이터 소스」 패널의 오류는 툴바에서 1000px 넘게 떨어져 눌린 버튼과 이어지지 않았다.
             세로 흐름(flex-col)으로 두면 오류 문구의 max-content 가 툴바 행의 콘텐츠 폭을 키워 flex-1 제목을 잘리게 하고
             「다운로드」·「저장」 버튼 무리를 왼쪽으로 밀었다 — 그래서 버튼 폭만 남는 relative 안에 절대배치해
             형제 크기에 전혀 관여하지 않고, 오른쪽 끝에 고정된 채 왼쪽으로만 자라게 한다(z-10·불투명 배경으로 아래 콘텐츠를 가린다).
             alert 의 id·key·aria-describedby 는 그대로라 스크린리더·포커스 흐름(WD-1358)은 유지된다. */
          <div className="relative">
            <Button
              variant="outline"
              size="sm"
              onClick={handleSaveClick}
              disabled={isSaving}
              className="gap-1.5"
            >
              {isSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              저장
            </Button>
            {showQueryRequired && (
              // key — 저장을 누를 때마다 다시 마운트해 두 번째 저장에서도 스크린리더가 오류를 읽게 한다
              <p
                key={queryRequiredAttempt}
                id={`${baseId}-saved-query-error`}
                role="alert"
                className="absolute top-full right-0 mt-1 w-max max-w-[min(24rem,calc(100vw-2rem))] z-10 bg-background text-xs text-destructive"
              >
                {queries.length === 0 ? (
                  // 저장된 쿼리가 하나도 없으면 「쿼리를 선택」은 고를 것이 없는 막다른 안내다 — 쿼리를 만들 곳으로 안내한다
                  <>
                    {NO_SAVED_QUERY_MESSAGE}{' '}
                    <Link to="/analytics/queries/new" className="underline underline-offset-2">
                      쿼리 만들기
                    </Link>
                  </>
                ) : (
                  QUERY_REQUIRED_MESSAGE
                )}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 남이 공유한 차트 — 저장 버튼이 없는 이유와 할 수 있는 일을 알린다(WD-196). 차트 복제 기능은 아직 없어 안내만 둔다. */}
      {/* 설정이 잠긴 차트(WD-1952)는 타입·축·쿼리를 바꿀 수 없으므로 「설정을 바꿔 볼 수 있다」는 문구를 쓰지 않는다. */}
      {!canEdit && existingChart && (
        <SharedReadOnlyNotice
          testId="chart-shared-readonly"
          message={
            configWithheld
              ? `${existingChart.createdByName}님이 공유한 차트입니다 — 저장·이름 변경은 작성자만 할 수 있습니다.`
              : `${existingChart.createdByName}님이 공유한 차트입니다 — 설정을 바꿔 볼 수는 있지만 저장·이름 변경은 작성자만 할 수 있습니다.`
          }
        />
      )}

      {/* Main layout: config panel (left) + preview (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4 items-start">
        {/* Left: Config panel */}
        <div className="space-y-3">
          {/* Query selection */}
          <Card className="py-3 gap-2">
            <CardHeader className="px-4 pb-0">
              <CardTitle className="text-sm">데이터 소스</CardTitle>
            </CardHeader>
            <CardContent className="px-4 space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${baseId}-saved-query`} className="text-xs text-muted-foreground">
                  저장된 쿼리
                </Label>
                {/* WD-1968: 쿼리가 많아도 이름으로 검색해 고른다. 해제 항목(「쿼리 선택」)은 allowClear 로 남긴다 */}
                <SearchableSelect
                  id={`${baseId}-saved-query`}
                  triggerRef={savedQueryTriggerRef}
                  label="저장된 쿼리"
                  value={selectedQueryId ? String(selectedQueryId) : undefined}
                  onChange={handleQueryChange}
                  options={queryOptions}
                  allowClear
                  clearLabel="쿼리 선택"
                  placeholder="쿼리 선택"
                  searchPlaceholder="쿼리 이름 검색..."
                  emptyText="일치하는 쿼리가 없습니다."
                  // 목록을 모르는 상태(로딩·실패)에서 다른 쿼리로 덮어쓰지 못하도록 선택을 막는다 (#738).
                  // 설정이 가려진 차트도 막는다 — 쿼리를 바꾸면 보이지 않는 기존 설정과 어긋난다(WD-31②).
                  disabled={queriesLoading || queriesError || configWithheld}
                  // 쿼리 없이 저장을 눌렀을 때 빨간 테두리·오류 문구 연결(WD-1358)
                  aria-invalid={showQueryRequired ? true : undefined}
                  aria-describedby={showQueryRequired ? `${baseId}-saved-query-error` : undefined}
                  className="h-8"
                />
                {sqlHandoff && (
                  // WD-1571: 넘어온 SQL 은 저장된 쿼리가 아니라 빌더에서 실행할 수 없다 — SQL 과 다음 할 일(편집기에서 저장)을 알린다
                  <div data-testid="chart-sql-handoff" className="space-y-2 rounded-md border p-2">
                    {/* 알림(role=status)은 안내 문장에만 둔다 — 상자 전체에 두면 화면 낭독기가 긴 SQL 까지 읽는다(WD-1571 리뷰) */}
                    <p role="status" className="text-xs text-muted-foreground">
                      이전 화면에서 넘긴 SQL 은 저장된 쿼리가 아니라 여기서 바로 실행할 수 없습니다. 쿼리 편집기에서 열어 저장한 뒤 「차트로 만들기」를 누르세요.
                    </p>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{sqlHandoff.sql}</pre>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => requestNavigate(sqlHandoff.editorPath)}
                    >
                      쿼리 편집기에서 열기
                    </Button>
                  </div>
                )}
                {/* 저장 거절 안내(WD-1536)는 툴바 저장 버튼 바로 아래 컨테이너에서 그린다 — 패널에는 두지 않는다 */}
                {queriesError && (
                  // 조회 실패를 "쿼리 없음"으로 위장하지 않는다 — 대시보드 추가 다이얼로그와 같은 방식 (#737, #738)
                  <p role="alert" className="text-xs text-destructive">
                    저장 쿼리 목록을 불러오지 못했습니다.
                  </p>
                )}
              </div>
              {/* 비활성「쿼리 실행」에 다운로드와 같은 사유 툴팁을 단다(WD-1536) —
                  트리거 span 이 버튼 폭(w-full)을 잃지 않게 triggerClassName 을 넘긴다.
                  차단이 아닐 때는 실행 전·중·뒤의 트리 모양이 같아야 버튼이 다시 만들어지지 않아 초점이 남는다(WD-1977) —
                  항상 Tooltip 으로 감싸고, 열림은 실행 중에만 허용한다. */}
              {runBlocked ? (
                <ExportBlockedTooltip
                  blocked
                  label="쿼리 실행"
                  message={
                    configWithheld
                      ? '설정이 잠긴 차트는 쿼리를 바꾸거나 실행할 수 없습니다.'
                      : sqlHandoff
                        ? '넘긴 SQL 은 쿼리 편집기에서 저장한 뒤 실행할 수 있습니다.'
                        : '쿼리를 선택하면 실행할 수 있습니다.'
                  }
                  triggerClassName="w-full"
                >
                  {runButtonElement}
                </ExportBlockedTooltip>
              ) : (
                <TooltipProvider>
                  <Tooltip
                    open={runningSeq !== null && runTipSeq === runningSeq}
                    onOpenChange={(next) => setRunTipSeq(next ? runningSeq : null)}
                  >
                    <TooltipTrigger asChild>{runButtonElement}</TooltipTrigger>
                    {isRunning && (
                      <TooltipContent collisionPadding={16} className="max-w-xs break-keep">
                        쿼리를 실행하는 중입니다.
                      </TooltipContent>
                    )}
                  </Tooltip>
                </TooltipProvider>
              )}
              {configWithheld && (
                // 비활성 이유를 컨트롤 바로 아래에 알린다(디자이너 리뷰) — 위 툴팁과 겹쳐도 인라인 안내는 그대로 둔다(WD-1536)
                <p className="text-xs text-muted-foreground">설정이 잠긴 차트는 쿼리를 바꾸거나 실행할 수 없습니다.</p>
              )}
              {/* 실행 완료 문구(WD-916, WCAG 4.1.3): 새로 끼워진 live region 은 읽히지 않으므로 그릇을 늘 두고 글자만 바꾼다
                  (같은 결과로 다시 실행하면 글자가 그대로라 토스트가 알린다). 비었을 때는 space-y-3 의 12px 간격을 empty:-mt-3 로 상쇄한다. */}
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="text-xs text-muted-foreground empty:-mt-3"
              >
                {runStatusText}
              </div>
            </CardContent>
          </Card>

          {/* 설정이 가려진 차트(WD-31②)는 차트 타입·축 설정 대신 잠금 안내 한 장을 둔다.
              타입만 바꿔 저장해도 보이지 않는 기존 config 와 어긋나므로 타입 선택기도 함께 잠근다. */}
          {configWithheld ? (
            <Card className="py-3 gap-2">
              <CardContent className="px-4 py-2">
                <ChartConfigWithheldNotice />
              </CardContent>
            </Card>
          ) : (
            <>
            {/* Chart type */}
            <Card className="py-3 gap-2">
              <CardHeader className="px-4 pb-0">
                <CardTitle className="text-sm">차트 타입</CardTitle>
              </CardHeader>
              <CardContent className="px-4">
                <ChartTypeSelector value={chartType} onChange={handleChartTypeChange} />
              </CardContent>
            </Card>

            {/* Axis config */}
            <Card className="py-3 gap-2">
              <CardHeader className="px-4 pb-0">
                <CardTitle className="text-sm">축 설정</CardTitle>
              </CardHeader>
              <CardContent className="px-4">
                {queryColumns.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    먼저 쿼리를 실행하여 컬럼을 불러오세요.
                  </p>
                ) : (
                  <AxisConfigPanel
                    chartType={chartType}
                    columns={queryColumns}
                    numericColumns={numericQueryColumns}
                    config={config}
                    onChange={handleConfigChange}
                  />
                )}
              </CardContent>
            </Card>
            </>
          )}
        </div>

        {/* Right: Preview — sticky so it stays visible while scrolling config */}
        <Card className="py-3 gap-2 overflow-hidden lg:sticky lg:top-4">
          <CardHeader className="px-4 pb-0">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">미리보기</CardTitle>
              <div className="flex items-center gap-2">
                {queryRows.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {queryTruncated ? `상위 ${queryRows.length}행 기준` : `${queryRows.length}행 기준`}
                  </span>
                )}
                {/* WD-832: 값 표를 낼 수 있는 종류이고 미리보기 차트가 그려질 때만 — 가려진 설정·미실행 상태에는 버튼이 없다 */}
                {!configWithheld && queryColumns.length > 0 && chartSupportsValueTable(chartType) && (
                  <ChartTableToggle pressed={tableView} onPressedChange={setTableView} />
                )}
              </div>
            </div>
          </CardHeader>
          <Separator />
          <CardContent className="px-0 pt-0">
            {configWithheld ? (
              // 설정이 가려진 차트는 미리보기를 그리지 않는다(WD-31②). 정식 안내는 좌측 카드 한 곳에만 두고 여기는
              // 보조 상태만 보인다 — 같은 문장이 두 번 보이거나 읽히지 않게(디자이너 리뷰). 모바일은 높이를 줄인다.
              <div
                data-testid="chart-preview-withheld"
                className="flex h-[200px] flex-col items-center justify-center gap-1 px-4 text-center text-muted-foreground lg:h-[400px]"
              >
                <Lock className="h-5 w-5" aria-hidden="true" />
                <p className="text-xs">미리보기를 표시할 수 없습니다.</p>
              </div>
            ) : queryColumns.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center text-muted-foreground gap-2 px-4"
                style={{ height: 400 }}
              >
                <Play className="h-8 w-8 opacity-30" />
                <p className="text-sm">쿼리를 실행하면 차트가 표시됩니다.</p>
              </div>
            ) : (
              <div
                ref={previewContainerRef}
                data-testid="chart-builder-preview"
                className="px-4 pt-3"
                style={{ height: 460 }}
              >
                {/* WD-821: 저장 대화상자 등 부모 상태 변화로 미리보기 차트를 다시 계산하지 않는다 */}
                <MemoChartRenderer
                  chartType={deferredChartType}
                  config={deferredConfig}
                  data={deferredData.rows}
                  columns={deferredColumns}
                  exactValues={deferredData.exactValues}
                  fillParent
                  // WD-832: 문자열 원시값만 넘겨 WD-821 memo 를 유지한다
                  view={tableView ? 'table' : 'chart'}
                  // WD-505: 사용자가 비운 축을 결과 컬럼으로 추론하지 않는다 — 문자 컬럼이 값으로 읽혀 NaN 이 그려졌다
                  inferAxes={false}
                  // WD-826: 접근 이름에는 서버에 저장된 차트 이름만 쓴다(새 차트는 undefined → 축 정보로 자동 생성).
                  // 편집 중인 saveForm.name 을 넘기면 저장 대화상자에서 글자를 칠 때마다 prop 이 바뀌어 WD-821 memo 가 깨진다.
                  title={existingChart?.name}
                />
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 대시보드에 추가 다이얼로그 (#97) */}
      {chartId && (
        <AddToDashboardDialog
          open={addToDashboardOpen}
          onOpenChange={setAddToDashboardOpen}
          chartId={chartId}
          chartType={chartType}
          onNavigate={requestDashboardNavigate}
        />
      )}

      {/* Save Dialog */}
      <SaveDialogHost
        ref={saveDialogRef}
        onSave={handleHostSave}
        isSaving={isSaving}
        isEdit={!isNew}
        configWithheld={configWithheld}
      />

      {/* 편집 충돌 안내 창(WD-364) — 저장이 409 EDIT_CONFLICT 로 거부되면 저장 창 위에 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={(open) => {
          if (!open) setEditConflict(false);
        }}
        resourceLabel="차트"
        onReload={handleReloadLatest}
        onOverwrite={() => handleSave(true)}
        pending={isSaving || isReloading}
      />

      {unsavedChangesDialog}
    </div>
  );
}
