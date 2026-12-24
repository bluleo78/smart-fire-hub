import React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { formatColumnAverage } from '../../../lib/formatters';
import type { ColumnStatsResponse } from '../../../types/dataset';

/**
 * 그릴 값이 없는 열의 통계 버튼 표시 — 빈 자리면 누를 수 있는 곳인지 알 수 없다(WD-1831).
 * 버튼 이름은 sr-only 글이 정하므로 낭독에서는 빼고, 버튼 안이라 span 만 쓴다.
 */
function EmptyMiniDisplay() {
  return (
    <span aria-hidden="true" className="flex h-5 items-center text-xs text-muted-foreground">
      -
    </span>
  );
}

// Mini histogram for numeric columns
export function NumericMiniChart({ stats }: { stats: ColumnStatsResponse }) {
  const bars = stats.topValues.slice(0, 5);
  if (bars.length === 0) return <EmptyMiniDisplay />;
  const maxCount = Math.max(...bars.map((b) => b.count));
  return (
    <svg width="100%" height="20" style={{ display: 'block' }}>
      {bars.map((bar, i) => {
        const barWidth = maxCount > 0 ? (bar.count / maxCount) * 100 : 0;
        const x = (i / bars.length) * 100;
        const w = 100 / bars.length - 1;
        const barH = maxCount > 0 ? Math.max(2, (bar.count / maxCount) * 18) : 0;
        return (
          <rect
            key={i}
            x={`${x}%`}
            y={20 - barH}
            width={`${w}%`}
            height={barH}
            fill="var(--primary)"
            opacity={0.7 + (barWidth / 100) * 0.3}
          />
        );
      })}
    </svg>
  );
}

// Segmented bar for text columns
export function TextMiniChart({ stats }: { stats: ColumnStatsResponse }) {
  const top3 = stats.topValues.slice(0, 3);
  if (top3.length === 0) return <EmptyMiniDisplay />;
  const total = top3.reduce((s, v) => s + v.count, 0);
  const colors = ['hsl(215, 70%, 60%)', 'hsl(215, 70%, 75%)', 'hsl(215, 70%, 88%)'];
  const pcts = top3.map((bar) => (total > 0 ? (bar.count / total) * 100 : 0));
  const offsets = pcts.reduce<number[]>((acc, _, i) => {
    acc.push(i === 0 ? 0 : acc[i - 1] + pcts[i - 1]);
    return acc;
  }, []);
  return (
    <svg width="100%" height="20" style={{ display: 'block' }}>
      {top3.map((bar, i) => {
        const pct = total > 0 ? (bar.count / total) * 100 : 0;
        return (
          <rect
            key={i}
            x={`${offsets[i]}%`}
            y={8}
            width={`${pct}%`}
            height={8}
            fill={colors[i]}
          />
        );
      })}
    </svg>
  );
}

// Two-color ratio bar for boolean columns
export function BooleanMiniChart({ stats }: { stats: ColumnStatsResponse }) {
  const trueEntry = stats.topValues.find((v) => v.value?.toLowerCase() === 'true');
  const falseEntry = stats.topValues.find((v) => v.value?.toLowerCase() === 'false');
  const trueCount = trueEntry?.count ?? 0;
  const falseCount = falseEntry?.count ?? 0;
  const total = trueCount + falseCount;
  if (total === 0) return <EmptyMiniDisplay />;
  const truePct = (trueCount / total) * 100;
  return (
    <svg width="100%" height="20" style={{ display: 'block' }}>
      <rect x="0" y="8" width={`${truePct}%`} height={8} fill="hsl(142, 70%, 45%)" />
      <rect x={`${truePct}%`} y="8" width={`${100 - truePct}%`} height={8} fill="hsl(0, 60%, 60%)" />
    </svg>
  );
}

// Date range display
export function DateMiniDisplay({ stats }: { stats: ColumnStatsResponse }) {
  const min = stats.minValue ?? '';
  const max = stats.maxValue ?? '';
  if (!min && !max) return <EmptyMiniDisplay />;
  // 버튼 안에 그려지므로 div 대신 span 을 쓴다(WD-1805)
  return (
    <span className="flex h-5 items-center">
      <span className="text-xs text-muted-foreground truncate">
        {min} ~ {max}
      </span>
    </span>
  );
}

/**
 * 표본으로 구한 통계라는 안내 — 「필드」 탭의 펼친 통계와 「데이터」 탭의 통계 창이 같은 문구를 쓴다(WD-1859).
 */
function SampledNotice() {
  return (
    <p className="text-xs italic text-muted-foreground">
      * 10만행 초과 데이터셋으로 샘플링된 통계입니다
    </p>
  );
}

// Full stats popover content
export function ColumnStatsPopoverContent({ stats }: { stats: ColumnStatsResponse }) {
  const isNumeric = stats.dataType === 'INTEGER' || stats.dataType === 'DECIMAL';
  const isDate = stats.dataType === 'DATE' || stats.dataType === 'TIMESTAMP';
  return (
    // (WD-1859) 창이 안에서 스크롤되므로 넘친 글은 가로 스크롤로 가려진다 — 긴 열 이름·숫자·시각이 모두 칸 안에서 줄을 바꾸게 여기서 한 번에 정한다
    <div className="space-y-2 break-words text-sm">
      <div>
        <span className="font-semibold">{stats.columnName}</span>
        {/* WD-1769: 컬럼 이름과 타입이 붙어 읽히지 않게 공백 글자를 두고, 그 폭만큼 여백을 줄인다 */}
        {' '}
        <span className="ml-1 text-xs text-muted-foreground bg-muted px-1 py-0.5 rounded">
          {stats.dataType}
        </span>
      </div>
      {/* (WD-1859) Total 도 표본의 행 수라, 숫자를 전체 값으로 읽지 않게 격자보다 먼저 알린다 */}
      {stats.sampled && <SampledNotice />}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        <span className="text-muted-foreground">Total</span>
        <span>{stats.totalCount.toLocaleString()}</span>
        <span className="text-muted-foreground">Null</span>
        <span>{stats.nullCount.toLocaleString()} ({stats.nullPercent.toFixed(1)}%)</span>
        <span className="text-muted-foreground">Distinct</span>
        <span>{stats.distinctCount.toLocaleString()}</span>
        {isNumeric && (
          <>
            <span className="text-muted-foreground">Min</span>
            <span>{stats.minValue ?? '-'}</span>
            <span className="text-muted-foreground">Max</span>
            <span>{stats.maxValue ?? '-'}</span>
            <span className="text-muted-foreground">Avg</span>
            <span>{formatColumnAverage(stats.avgValue)}</span>
          </>
        )}
        {/* (WD-1831) 머리글의 날짜 범위는 말줄임되므로 창에서 전체 값을 보여 준다 — 값이 있는 쪽만 */}
        {isDate && stats.minValue && (
          <>
            <span className="text-muted-foreground">Min</span>
            <span>{stats.minValue}</span>
          </>
        )}
        {isDate && stats.maxValue && (
          <>
            <span className="text-muted-foreground">Max</span>
            <span>{stats.maxValue}</span>
          </>
        )}
      </div>
      {stats.topValues.length > 0 && (
        <div>
          <div className="text-xs font-medium mb-1">Top values</div>
          <div className="space-y-0.5">
            {/* (WD-1859) 값이 말줄임되면 뒷부분만 다른 값(시각의 소수 초 등)이 구분되지 않는다 —
                남는 폭을 다 써 줄을 바꾸고, 아주 긴 글은 3줄에서 자른 뒤 title 로 전체를 보여 준다. 건수는 찌그러지지 않는다 */}
            {stats.topValues.slice(0, 5).map((v, i) => {
              const value = v.value ?? 'NULL';
              return (
                <div key={i} className="flex justify-between text-xs">
                  <span className="text-muted-foreground min-w-0 line-clamp-3" title={value}>
                    {value}
                  </span>
                  <span className="ml-2 shrink-0 font-mono">{v.count.toLocaleString()}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 머리글의 미니 차트 — 누르면 컬럼 통계 팝오버가 열린다.
 * 키보드·스크린 리더로도 열 수 있게 버튼이며, `label`(머리글의 컬럼 이름)로 어느 열의 통계인지 알린다(WD-1805).
 * 통계가 아직 없는 열은 빈 버튼이 Tab 자리에 생기지 않게 자리만 잡는다.
 */
export function ColumnMiniChart({
  stats,
  label,
}: {
  stats: ColumnStatsResponse | undefined;
  label: string;
}) {
  if (!stats) return <div style={{ height: 20 }} />;

  const dt = stats.dataType;

  let chart: React.ReactNode;
  if (dt === 'INTEGER' || dt === 'DECIMAL') {
    chart = <NumericMiniChart stats={stats} />;
  } else if (dt === 'TEXT' || dt === 'VARCHAR') {
    chart = <TextMiniChart stats={stats} />;
  } else if (dt === 'BOOLEAN') {
    chart = <BooleanMiniChart stats={stats} />;
  } else if (dt === 'DATE' || dt === 'TIMESTAMP') {
    chart = <DateMiniDisplay stats={stats} />;
  } else {
    chart = <EmptyMiniDisplay />;
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        {/* 초점 테두리는 차트에서 2px 띄워 바깥에 그린다 — 안쪽이면 숫자 열의 같은 색 막대에 묻힌다(WD-1805) */}
        <button
          type="button"
          className="block h-5 w-full cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          title="클릭하여 통계 보기"
          onClick={(e) => e.stopPropagation()}
        >
          {/* 이름을 aria-label 이 아니라 내용으로 준다 — 날짜 열에 보이는 「최소 ~ 최대」 글도 이름에 들어가야 음성 제어로 누를 수 있다 */}
          <span className="sr-only">{label} 통계 보기 </span>
          {chart}
        </button>
      </PopoverTrigger>
      {/* (WD-1859) 3줄까지 늘어난 값이 여럿이면 낮은 화면에서 창이 화면 밖으로 나간다 — 남는 높이까지만 쓰고 안에서 스크롤한다 */}
      <PopoverContent
        align="start"
        className="max-h-(--radix-popover-content-available-height) w-64 overflow-y-auto"
        aria-label={`${label} 통계`}
      >
        <ColumnStatsPopoverContent stats={stats} />
      </PopoverContent>
    </Popover>
  );
}

// Null progress bar colored by percentage
export function NullProgressBar({ percent }: { percent: number }) {
  const color =
    percent === 0 ? 'bg-success' : percent <= 30 ? 'bg-warning' : 'bg-destructive';
  return (
    <div className="flex items-center gap-1.5">
      <div className="w-[60px] h-1.5 bg-muted rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full ${color}`}
          style={{ width: `${Math.min(percent, 100)}%` }}
        />
      </div>
      <span className="text-xs text-muted-foreground">{percent.toFixed(1)}%</span>
    </div>
  );
}

// Expanded stats panel for column detail view
export function ColumnExpandedStats({
  stats,
  dataType,
}: {
  stats: ColumnStatsResponse;
  dataType: string;
}) {
  const isNumeric = dataType === 'INTEGER' || dataType === 'DECIMAL';
  const isText = dataType === 'TEXT' || dataType === 'VARCHAR';
  const isDate = dataType === 'DATE' || dataType === 'TIMESTAMP';
  const isBoolean = dataType === 'BOOLEAN';

  const maxTopCount = stats.topValues.length > 0 ? Math.max(...stats.topValues.map((v) => v.count)) : 1;

  // WD-755: 펼친 통계 면은 카드보다 한 단계 들어간 background — 안의 분포 트랙(bg-muted)이 보이고 요약 칸(bg-card)이 떠 보인다
  // (WD-1871) 표 칸(TableCell) 안이라 whitespace-nowrap 을 물려받는다 — 긴 글이 표를 넓히지 않고 줄을 바꾸게 면 전체에서 푼다
  return (
    <div className="p-4 bg-background space-y-4 whitespace-normal">
      {/* (WD-1871) NULL 줄의 뒤 숫자도 표본의 행 수라, 전체 값으로 읽지 않게 첫 숫자보다 먼저 알린다 */}
      {stats.sampled && <SampledNotice />}

      {/* Common: null summary */}
      <div className="space-y-1">
        <div className="text-xs font-medium text-muted-foreground">
          NULL: {stats.nullCount.toLocaleString()} / {stats.totalCount.toLocaleString()}
        </div>
        <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full ${
              stats.nullPercent === 0
                ? 'bg-success'
                : stats.nullPercent <= 30
                ? 'bg-warning'
                : 'bg-destructive'
            }`}
            style={{ width: `${Math.min(stats.nullPercent, 100)}%` }}
          />
        </div>
      </div>

      {/* Numeric */}
      {isNumeric && (
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: '최솟값', value: stats.minValue ?? '-' },
            { label: '최댓값', value: stats.maxValue ?? '-' },
            {
              label: '평균값',
              value: formatColumnAverage(stats.avgValue),
            },
          ].map(({ label, value }) => (
            <div key={label} className="rounded-md border bg-card p-3 text-center">
              <div className="text-xs text-muted-foreground mb-1">{label}</div>
              {/* (WD-1881) 긴 숫자는 공백이 없어 좁은 칸에서 옆으로 넘친다 — 칸 폭 안에서 줄을 바꾼다 */}
              <div className="text-sm font-semibold font-mono break-words">{value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Text: top 5 frequency values */}
      {isText && stats.topValues.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">상위 빈도 값</div>
          {/* (WD-1871) 말줄임하면 앞부분이 같은 값(파일 경로 등)이 구분되지 않는다 — 칸 폭 안에서 줄을 바꾸고,
              아주 긴 값은 3줄에서 자른 뒤 title 로 전체를 보여 준다. 칸 폭이 고정이라 막대·건수 자리는 그대로다 */}
          {stats.topValues.slice(0, 5).map((tv) => (
            <div key={tv.value} className="flex items-center gap-2">
              <span
                className="text-xs font-mono w-32 break-words line-clamp-3 text-right shrink-0"
                title={tv.value}
              >
                {tv.value}
              </span>
              <div className="flex-1 h-4 bg-muted rounded overflow-hidden">
                <div
                  className="h-full bg-info rounded"
                  style={{ width: `${(tv.count / maxTopCount) * 100}%` }}
                />
              </div>
              <span className="text-xs text-muted-foreground w-12 shrink-0">
                {tv.count.toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Date */}
      {isDate && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground text-xs">범위:</span>
          <span className="font-mono text-xs">{stats.minValue ?? '-'}</span>
          <span className="text-muted-foreground">~</span>
          <span className="font-mono text-xs">{stats.maxValue ?? '-'}</span>
        </div>
      )}

      {/* Boolean */}
      {isBoolean && stats.topValues.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">True / False 비율</div>
          {(() => {
            const trueEntry = stats.topValues.find(
              (v) => v.value.toLowerCase() === 'true'
            );
            const falseEntry = stats.topValues.find(
              (v) => v.value.toLowerCase() === 'false'
            );
            const trueCount = trueEntry?.count ?? 0;
            const falseCount = falseEntry?.count ?? 0;
            const total = trueCount + falseCount || 1;
            const truePct = (trueCount / total) * 100;
            const falsePct = (falseCount / total) * 100;
            return (
              <div className="flex items-center gap-2">
                <div className="flex-1 h-4 rounded overflow-hidden flex">
                  <div
                    className="h-full bg-success"
                    style={{ width: `${truePct}%` }}
                    title={`true: ${trueCount}`}
                  />
                  <div
                    className="h-full bg-destructive"
                    style={{ width: `${falsePct}%` }}
                    title={`false: ${falseCount}`}
                  />
                </div>
                <span className="text-xs text-muted-foreground shrink-0">
                  T:{trueCount} / F:{falseCount}
                </span>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
