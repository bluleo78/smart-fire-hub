import { useId } from 'react';

import { useTabFocusGuard } from '../../hooks/useTabFocusGuard';
import {
  type ChartConfig,
  type ChartType,
  HEATMAP_AGGREGATION_LABELS,
  HEATMAP_AGGREGATIONS,
  type HeatmapAggregation,
} from '../../types/analytics';
import { Checkbox } from '../ui/checkbox';
import { Label } from '../ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Switch } from '../ui/switch';
import { Tabs, TabsControlsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { BOXPLOT_REQUIRED_COLUMNS_LABEL } from './boxplot-stats';
import { getHeatmapAggregation } from './chart-derived-data';
import { toggleYAxisColumn } from './chart-missing-columns';

interface AxisConfigPanelProps {
  chartType: ChartType;
  columns: string[];
  /**
   * 숫자 컬럼(WD-354) — 히트맵 가중치 목록은 이 컬럼만 보인다. 문자 컬럼을 고르면 모든 가중치가 0 이 되어
   * 히트맵이 사라졌다. 넘기지 않으면 예전처럼 모든 컬럼을 보인다.
   */
  numericColumns?: string[];
  config: ChartConfig;
  onChange: (config: ChartConfig) => void;
}

const NO_COLUMN = '__none__';

export function AxisConfigPanel({ chartType, columns, numericColumns, config, onChange }: AxisConfigPanelProps) {
  // 접근성: 라벨↔컨트롤 연결용 id 접두사 (#432).
  // 하드코딩하지 않는 이유 — 이 패널은 차트 타입별로 다시 마운트되고,
  // 향후 여러 곳(대시보드 위젯 편집 등)에서 동시에 열릴 수 있어 id 가 실제로 충돌한다.
  const baseId = useId();
  const update = (patch: Partial<ChartConfig>) => onChange({ ...config, ...patch });
  // 지도 표시 모드(점/히트맵). 토스트가 되돌린 초점이 모드를 바꾸면 고른 색상·가중치 컬럼까지 지워지므로 막는다 (WD-1902)
  const mapMode = config.mapDisplayMode ?? 'points';
  const guardTab = useTabFocusGuard(() => mapMode);

  const showStackOption = chartType === 'BAR' || chartType === 'AREA';
  const showGroupBy = chartType === 'SCATTER';
  const isPieOrDonut = chartType === 'PIE' || chartType === 'DONUT';
  const isMap = chartType === 'MAP';
  const isCandlestick = chartType === 'CANDLESTICK';
  // WD-305: 박스 플롯은 Y축 선택을 쓰지 않고 통계 컬럼을 읽는다 — 쓰이지 않는 「Y축 (다중 선택)」 대신 무엇을 읽는지 안내한다.
  const isBoxplot = chartType === 'BOXPLOT';

  // 히트맵 가중치 후보 — 공간 컬럼을 빼고, 숫자 컬럼 목록이 있으면 숫자 컬럼만(WD-354).
  // 이미 문자 컬럼을 골라 둔 저장 차트는 그 값도 목록에 남겨 선택 상자가 비어 보이지 않게 하고 안내 문구를 띄운다.
  const weightIsNonNumeric =
    !!config.weightColumn && !!numericColumns && !numericColumns.includes(config.weightColumn);
  const weightOptions = columns.filter(
    (col) =>
      col !== config.spatialColumn &&
      (!numericColumns || numericColumns.includes(col) || col === config.weightColumn),
  );
  const isHeatmap = chartType === 'HEATMAP';

  if (isHeatmap) {
    // 히트맵은 xAxis=행, yAxis[0]=열, valueColumn=셀 색상 값 3개 역할이 필요하다 (#664).
    // 범용 X/Y(다중 선택) UI를 그대로 쓰면 "열" 선택이 "Y축 다중 선택"으로 오인되고
    // valueColumn을 바꿀 컨트롤이 아예 없어 열 카테고리와 값 컬럼이 겹쳐버린다.
    // 캔들스틱(#663)과 동일하게 세 필드를 각각 독립된 단일 Select로 분리한다.
    return (
      <div className="space-y-4">
        {/* 행 — xAxis */}
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-heatmap-row`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            행 (카테고리)
          </Label>
          <Select
            value={config.xAxis || NO_COLUMN}
            onValueChange={(v) => update({ xAxis: v === NO_COLUMN ? '' : v })}
          >
            <SelectTrigger id={`${baseId}-heatmap-row`} size="sm" className="text-sm">
              <SelectValue placeholder="컬럼 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 열 — yAxis[0] (다중 체크박스가 아니라 단일 Select) */}
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-heatmap-col`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            열 (카테고리)
          </Label>
          <Select
            value={config.yAxis[0] || NO_COLUMN}
            onValueChange={(v) => update({ yAxis: v === NO_COLUMN ? [] : [v] })}
          >
            <SelectTrigger id={`${baseId}-heatmap-col`} size="sm" className="text-sm">
              <SelectValue placeholder="컬럼 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 값 — valueColumn (셀 색상 기준) */}
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-heatmap-value`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            값 (색상 기준)
          </Label>
          <Select
            value={config.valueColumn || NO_COLUMN}
            onValueChange={(v) => update({ valueColumn: v === NO_COLUMN ? undefined : v })}
          >
            <SelectTrigger id={`${baseId}-heatmap-value`} size="sm" className="text-sm" aria-label="값 (색상 기준)">
              <SelectValue placeholder="컬럼 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 겹친 값 계산 — 행·열이 같은 데이터가 여러 건일 때 칸의 값을 정한다. 값이 늘 하나 있어야 해 「선택 안 함」은 없다(WD-2022) */}
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-heatmap-aggregation`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            겹친 값 계산
          </Label>
          <Select
            value={getHeatmapAggregation(config)}
            onValueChange={(v) => update({ valueAggregation: v as HeatmapAggregation })}
          >
            <SelectTrigger id={`${baseId}-heatmap-aggregation`} size="sm" className="text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HEATMAP_AGGREGATIONS.map((aggregation) => (
                <SelectItem key={aggregation} value={aggregation}>
                  {HEATMAP_AGGREGATION_LABELS[aggregation]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    );
  }

  if (isCandlestick) {
    // 캔들스틱은 yAxis가 아니라 시가/고가/저가/종가 4개 컬럼을 개별 매핑해야 렌더링된다 (#663).
    // 쿼리 컬럼명이 open/high/low/close와 다르면 자동 감지가 실패하므로, 직접 선택할 UI가 필요하다.
    const ohlcFields: { key: 'open' | 'high' | 'low' | 'close'; label: string }[] = [
      { key: 'open', label: '시가 (Open)' },
      { key: 'high', label: '고가 (High)' },
      { key: 'low', label: '저가 (Low)' },
      { key: 'close', label: '종가 (Close)' },
    ];
    return (
      <div className="space-y-4">
        {/* X축 — 캔들 라벨(보통 날짜) */}
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-x-axis`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            X축
          </Label>
          <Select
            value={config.xAxis || NO_COLUMN}
            onValueChange={(v) => update({ xAxis: v === NO_COLUMN ? '' : v })}
          >
            <SelectTrigger id={`${baseId}-x-axis`} size="sm" className="text-sm">
              <SelectValue placeholder="컬럼 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* OHLC 컬럼 매핑 */}
        {ohlcFields.map(({ key, label }) => (
          <div key={key} className="space-y-1.5">
            <Label
              htmlFor={`${baseId}-${key}`}
              className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
            >
              {label}
            </Label>
            <Select
              value={config[key] || NO_COLUMN}
              onValueChange={(v) => update({ [key]: v === NO_COLUMN ? undefined : v })}
            >
              <SelectTrigger id={`${baseId}-${key}`} size="sm" className="text-sm" aria-label={label}>
                <SelectValue placeholder="컬럼 선택" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
                {columns.map((col) => (
                  <SelectItem key={col} value={col}>
                    {col}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>
    );
  }

  if (isMap) {
    return (
      // 모드별 필드를 TabsControlsContent 로 그려 각 탭이 실제 패널을 가리킨다(WD-514). gap-4 는 이전 space-y-4 유지
      <Tabs
        className="gap-4"
        value={mapMode}
        onValueChange={(next) =>
          update({
            mapDisplayMode: next as 'points' | 'heatmap',
            // 모드 전환 시 반대 모드 전용 필드 초기화
            weightColumn: next === 'points' ? undefined : config.weightColumn,
            colorByColumn: next === 'heatmap' ? undefined : config.colorByColumn,
          })
        }
      >
        {/* 표시 모드 — 점 / 히트맵 토글 (#119) */}
        <div className="space-y-1.5">
          {/*
            탭 묶음(tablist)은 htmlFor 로 가리킬 수 있는 단일 입력이 아니므로 label 이 아니라
            span 으로 두고, aria-labelledby 로 tablist 에 이름을 준다 (#432).
            Label 기본 스타일(flex/leading-none)을 보충해 시각 결과를 유지한다.
          */}
          <span
            id={`${baseId}-map-mode`}
            className="flex items-center gap-2 leading-none text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            표시 모드
          </span>
          <TabsList className="h-8" aria-labelledby={`${baseId}-map-mode`}>
            <TabsTrigger value="points" {...guardTab('points')} className="text-xs">점</TabsTrigger>
            <TabsTrigger value="heatmap" {...guardTab('heatmap')} className="text-xs">히트맵</TabsTrigger>
          </TabsList>
        </div>

        {/* 공간 컬럼 (필수, 공통) */}
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-spatial`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            공간 컬럼
          </Label>
          <Select
            value={config.spatialColumn || NO_COLUMN}
            onValueChange={(v) => update({ spatialColumn: v === NO_COLUMN ? undefined : v })}
          >
            <SelectTrigger id={`${baseId}-spatial`} size="sm" className="text-sm" aria-label="공간 컬럼">
              <SelectValue placeholder="컬럼 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* points 모드: 색상 기준 */}
        <TabsControlsContent value="points" className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-color-by`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            색상 기준 (선택사항)
          </Label>
          <Select
            value={config.colorByColumn || NO_COLUMN}
            onValueChange={(v) => update({ colorByColumn: v === NO_COLUMN ? undefined : v })}
          >
            <SelectTrigger id={`${baseId}-color-by`} size="sm" className="text-sm">
              <SelectValue placeholder="선택 안 함" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns
                .filter((col) => col !== config.spatialColumn)
                .map((col) => (
                  <SelectItem key={col} value={col}>
                    {col}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </TabsControlsContent>

        {/* heatmap 모드: 가중치 컬럼 */}
        <TabsControlsContent value="heatmap" className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-weight`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            가중치 컬럼 (선택사항)
          </Label>
          <Select
            value={config.weightColumn || NO_COLUMN}
            onValueChange={(v) => update({ weightColumn: v === NO_COLUMN ? undefined : v })}
          >
            <SelectTrigger
              id={`${baseId}-weight`}
              size="sm"
              className="text-sm"
              aria-label="가중치 컬럼"
              aria-describedby={`${baseId}-weight-help`}
            >
              <SelectValue placeholder="없음 — 균등 가중치" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>없음 — 균등 가중치</SelectItem>
              {weightOptions.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* 도움말 문구를 aria-describedby 로 컨트롤에 연결한다 (#432, §J). */}
          <p id={`${baseId}-weight-help`} className="text-xs text-muted-foreground">
            숫자 컬럼만 고를 수 있습니다. 가장 작은 값부터 가장 큰 값까지의 상대 크기로, 값이 클수록 해당 위치의 밀도 기여가 커집니다.
          </p>
          {/* 예전에 문자 컬럼을 골라 저장한 차트 — 무엇이 문제인지 알리고 숫자 컬럼을 고르게 한다(WD-354) */}
          {weightIsNonNumeric && (
            <p className="text-xs text-destructive" role="alert">
              「{config.weightColumn}」은(는) 숫자 컬럼이 아니라 가중치로 쓸 수 없어 균등 가중치로 그립니다. 숫자 컬럼을 고르세요.
            </p>
          )}
        </TabsControlsContent>
      </Tabs>
    );
  }

  return (
    <div className="space-y-4">
      {/* X Axis */}
      <div className="space-y-1.5">
        <Label
          htmlFor={`${baseId}-x-axis`}
          className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
        >
          {isPieOrDonut ? '이름 (X축)' : 'X축'}
        </Label>
        <Select
          value={config.xAxis || NO_COLUMN}
          onValueChange={(v) => update({ xAxis: v === NO_COLUMN ? '' : v })}
        >
          <SelectTrigger id={`${baseId}-x-axis`} size="sm" className="text-sm">
            <SelectValue placeholder="컬럼 선택" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
            {columns.map((col) => (
              <SelectItem key={col} value={col}>
                {col}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isBoxplot && (
        <p className="text-xs text-muted-foreground break-keep" data-testid="boxplot-stats-hint">
          박스 플롯은 X축 카테고리별로 쿼리 결과의 {BOXPLOT_REQUIRED_COLUMNS_LABEL} 컬럼을 읽어 그립니다.
        </p>
      )}

      {/* Y Axis — multi-select for non-pie (박스 플롯은 통계 컬럼을 읽으므로 숨긴다) */}
      {isBoxplot ? null : !isPieOrDonut ? (
        <div className="space-y-1.5">
          {/*
            체크박스 묶음이라 가리킬 단일 입력이 없다 — label 대신 span 으로 두고
            group 컨테이너에 aria-labelledby 로 이름을 준다 (#432).
          */}
          <span
            id={`${baseId}-y-axis`}
            className="flex items-center gap-2 leading-none text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            Y축 (다중 선택)
          </span>
          <div
            role="group"
            aria-labelledby={`${baseId}-y-axis`}
            className="space-y-1 max-h-40 overflow-y-auto rounded-md border p-2"
          >
            {columns.length === 0 ? (
              <p className="text-xs text-muted-foreground px-1">컬럼 없음</p>
            ) : (
              columns.map((col) => {
                const checked = config.yAxis.includes(col);
                return (
                  <div key={col} className="flex items-center gap-2">
                    <Checkbox
                      id={`y-${col}`}
                      checked={checked}
                      onCheckedChange={(v) => {
                        // WD-88: 결과에 없는 이름(해제할 체크박스가 없음)을 걷어 내고, 새로 체크한 컬럼은
                        // 첫 누락 항목 자리에 넣는다 — 규칙과 이유는 toggleYAxisColumn 주석 참고.
                        update({ yAxis: toggleYAxisColumn(config.yAxis, col, Boolean(v), columns) });
                      }}
                    />
                    <label
                      htmlFor={`y-${col}`}
                      className="text-sm cursor-pointer select-none leading-none"
                    >
                      {col}
                    </label>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* Pie/Donut: single value column */
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-y-value`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            값 (Y축)
          </Label>
          <Select
            value={config.yAxis[0] || NO_COLUMN}
            onValueChange={(v) => update({ yAxis: v === NO_COLUMN ? [] : [v] })}
          >
            <SelectTrigger id={`${baseId}-y-value`} size="sm" className="text-sm">
              <SelectValue placeholder="컬럼 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>선택 안 함</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Group By (scatter only) */}
      {showGroupBy && (
        <div className="space-y-1.5">
          <Label
            htmlFor={`${baseId}-group-by`}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
          >
            그룹
          </Label>
          <Select
            value={config.groupBy || NO_COLUMN}
            onValueChange={(v) => update({ groupBy: v === NO_COLUMN ? undefined : v })}
          >
            <SelectTrigger id={`${baseId}-group-by`} size="sm" className="text-sm">
              <SelectValue placeholder="그룹 없음" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_COLUMN}>그룹 없음</SelectItem>
              {columns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Options */}
      <div className="space-y-2 pt-1" role="group" aria-labelledby={`${baseId}-options`}>
        {/* 스위치 묶음의 섹션 제목 — 단일 컨트롤이 없으므로 span + group aria-labelledby (#432). */}
        <span
          id={`${baseId}-options`}
          className="flex items-center gap-2 leading-none text-xs font-semibold text-muted-foreground uppercase tracking-wide"
        >
          옵션
        </span>

        <div className="flex items-center justify-between">
          <label className="text-sm cursor-pointer select-none" htmlFor="opt-legend">
            범례 표시
          </label>
          <Switch
            id="opt-legend"
            checked={config.showLegend ?? true}
            onCheckedChange={(v) => update({ showLegend: v })}
          />
        </div>

        {!isPieOrDonut && (
          <div className="flex items-center justify-between">
            <label className="text-sm cursor-pointer select-none" htmlFor="opt-grid">
              격자 표시
            </label>
            <Switch
              id="opt-grid"
              checked={config.showGrid ?? true}
              onCheckedChange={(v) => update({ showGrid: v })}
            />
          </div>
        )}

        {showStackOption && (
          <div className="flex items-center justify-between">
            <label className="text-sm cursor-pointer select-none" htmlFor="opt-stacked">
              스택 모드
            </label>
            <Switch
              id="opt-stacked"
              checked={config.stacked ?? false}
              onCheckedChange={(v) => update({ stacked: v })}
            />
          </div>
        )}
      </div>
    </div>
  );
}
