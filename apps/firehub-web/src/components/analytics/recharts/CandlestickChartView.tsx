// apps/firehub-web/src/components/analytics/recharts/CandlestickChartView.tsx
// OHLC 데이터를 캔들스틱으로 표시. open>close=빨간색, open<=close=녹색.
// ResizeObserver로 컨테이너 크기 감지 후 커스텀 SVG 렌더링.
import { useEffect, useRef, useState } from 'react';

import { displayWidth } from '../../../lib/table-cell-width';
import { chartItemName, type Ohlc, type OhlcKeys, readOhlc } from '../chart-derived-data';
import { formatRangeTicks } from '../chart-styles';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';
import { ChartValueTableOnly } from '../ChartValueTableOnly';
import { isNonNumericValue } from '../numeric-columns';
import { EmptyValueNotice } from './EmptyValueNotice';
import { NonNumericValueNotice } from './NonNumericValueNotice';

const MARGIN = { top: 20, right: 20, bottom: 40, left: 60 };
const CANDLE_RATIO = 0.5;
/** 눈금 글자(크기 10) 한 칸의 폭 — 숫자 0 하나가 약 6px 이다 */
const TICK_CELL_PX = 6;

/** 봉 하나(꼬리 둘과 몸통) — 네 값이 모두 있는 행만 그린다(WD-2021) */
function Candle({ ohlc, cx, width, toY }: { ohlc: Ohlc; cx: number; width: number; toY: (v: number) => number }) {
  const bullish = ohlc.close >= ohlc.open;
  // #375: 상승/하락은 시리즈가 아니라 의미(양/음)다 — 범주형 팔레트가 아닌 시맨틱 토큰을 쓴다.
  const color = bullish ? 'var(--success)' : 'var(--destructive)';
  const bodyTop = toY(Math.max(ohlc.open, ohlc.close));
  const bodyBottom = toY(Math.min(ohlc.open, ohlc.close));
  const bodyH = Math.max(bodyBottom - bodyTop, 1);
  return (
    <>
      {/* 위 꼬리 */}
      <line x1={cx} y1={toY(ohlc.high)} x2={cx} y2={bodyTop} stroke={color} strokeWidth={1.5} />
      {/* 아래 꼬리 */}
      <line x1={cx} y1={bodyBottom} x2={cx} y2={toY(ohlc.low)} stroke={color} strokeWidth={1.5} />
      {/* 몸통 */}
      <rect
        x={cx - width / 2} y={bodyTop}
        width={width} height={bodyH}
        fill={color}
        stroke={color}
        strokeWidth={1}
        fillOpacity={bullish ? 0.2 : 1}
      />
    </>
  );
}

// height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
export function CandlestickChartView({ data, config, height }: ChartViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ width: 0, height: 0 });

  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver(entries => {
      const { width, height: h } = entries[0].contentRect;
      setDims({ width, height: h });
    });
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  const openKey = config.open;
  const highKey = config.high;
  const lowKey = config.low;
  const closeKey = config.close;

  // #663: 매핑 미설정 시 임의 리터럴('open' 등)로 폴백하면 컬럼명이 다를 때
  // open=high=low=close=0인 flat 캔들이 오류 없이 조용히 그려진다.
  // 매핑이 비어 있으면 렌더링 대신 명시적으로 안내한다.
  if (!openKey || !highKey || !lowKey || !closeKey) {
    // containerRef를 계속 붙여둔다 — 그렇지 않으면 useEffect의 ResizeObserver가
    // 이 마운트 시점에 null을 관측해 매핑 완료 후에도 dims가 영영 0으로 남는다.
    return (
      <div
        ref={containerRef}
        style={{ width: '100%', height: height ?? '100%' }}
        className="flex items-center justify-center text-sm text-muted-foreground"
      >
        시가/고가/저가/종가 컬럼을 선택하세요.
      </div>
    );
  }

  const keys: OhlcKeys = [openKey, highKey, lowKey, closeKey];

  // 네 컬럼 가운데 하나라도 문자가 있으면 축·좌표가 NaN 이 된다 — 그림 대신 안내한다(WD-2004)
  if (data.some(d => keys.some(key => isNonNumericValue(d[key])))) {
    // 매핑 안내와 같은 이유로 containerRef 를 유지한다 — 떼면 숫자 컬럼으로 바꾼 뒤에도 크기를 재지 못한다
    return (
      <div ref={containerRef} style={{ width: '100%', height: height ?? '100%' }}>
        <NonNumericValueNotice />
      </div>
    );
  }

  // 네 값 중 하나라도 빈 값이면 0 으로 채우지 않고 봉을 비운다 — 자리와 X 이름은 남긴다(WD-2021)
  const candles = data.map(d => ({ label: chartItemName(d, config.xAxis), ohlc: readOhlc(d, keys) }));

  const containerH = height ?? dims.height;
  // WD-845: 측정 컨테이너는 height 미지정(fillParent)이면 부모를 채워야 ResizeObserver 가 부모 높이를 읽는다
  const containerCss = height ?? '100%';
  const plotH = containerH - MARGIN.top - MARGIN.bottom;

  // 빈 봉은 세로축 범위에서도 뺀다(WD-2021)
  const allVals = candles.flatMap(c => (c.ohlc ? [c.ohlc.high, c.ohlc.low] : []));
  // 온전한 봉이 하나도 없으면(예: 저가 컬럼 전체가 NULL) 그림 자리에 안내를 보인다 — Math.min(...[]) = Infinity 로 좌표가 NaN 이 되는 것도 막는다.
  // 일부 값은 있으므로 figure 가 값 표(「표로 보기」·화면 낭독용)는 내게 한다(WD-2021).
  if (allVals.length === 0) {
    return (
      <div ref={containerRef} style={{ width: '100%', height: containerCss }}>
        <EmptyValueNotice chartType="CANDLESTICK" />
        <ChartValueTableOnly />
      </div>
    );
  }
  const yMin = Math.min(...allVals);
  const yMax = Math.max(...allVals);
  const yRange = yMax - yMin || 1;
  const toY = (v: number) => plotH - ((v - yMin) / yRange) * plotH;

  const yTicks = Array.from({ length: 5 }, (_, i) => yMin + (yRange * i) / 4);
  const yTickLabels = formatRangeTicks(yTicks);
  // WD-2071: 큰 값의 눈금이 잘리지 않게 왼쪽 여백을 가장 긴 라벨에 맞춘다(12 = 축과의 간격 8 + 여유 4)
  const marginLeft = Math.max(MARGIN.left, Math.max(...yTickLabels.map(l => displayWidth(l, Infinity))) * TICK_CELL_PX + 12);
  const plotW = dims.width - marginLeft - MARGIN.right;
  // WD-845: 측정 높이가 위·아래 여백 합 이하(아주 낮은 위젯)면 plotH 가 0 이하라 뒤집혀 그려지므로 그리지 않는다
  // WD-846: 폭도 같은 이유 — 측정 폭이 좌우 여백 합 이하(아주 좁은 위젯)면 plotW 가 0 이하라 음수 폭이 되므로 그리지 않는다
  const canDraw = plotW > 0 && plotH > 0;

  const step = plotW / (candles.length || 1);
  const candleW = step * CANDLE_RATIO;
  const toX = (i: number) => step * i + step / 2;

  return (
    <div ref={containerRef} data-chart-measured={dims.width > 0 ? 'true' : undefined} style={{ width: '100%', height: containerCss }}>
      {/* WD-826: 그림만 보조기술에서 숨긴다 — 값은 figure 의 대체 표가 전달하고, 안내문은 위에서 따로 반환해 읽힌다 */}
      <ChartDrawingArea>
        {canDraw && (
          <svg className="block" width={dims.width} height={containerH}>
            <g transform={`translate(${marginLeft},${MARGIN.top})`}>
              {/* Y축 그리드 + 눈금 */}
              {yTicks.map((t, i) => (
                <g key={t} transform={`translate(0,${toY(t)})`}>
                  <line x1={0} x2={plotW} stroke="var(--border)" strokeDasharray="3 3" />
                  <text x={-8} textAnchor="end" fontSize={10} fill="var(--muted-foreground)" dy="0.32em">
                    {yTickLabels[i]}
                  </text>
                </g>
              ))}
              {/* 캔들 */}
              {candles.map(({ label, ohlc }, i) => {
                const cx = toX(i);
                return (
                  <g key={i}>
                    {ohlc && <Candle ohlc={ohlc} cx={cx} width={candleW} toY={toY} />}
                    {/* X 라벨 — 빈 봉도 어느 자리가 빠졌는지 알 수 있게 남긴다 */}
                    <text x={cx} y={plotH + 20} textAnchor="middle" fontSize={10}
                      fill="var(--muted-foreground)">{label}</text>
                  </g>
                );
              })}
            </g>
          </svg>
        )}
      </ChartDrawingArea>
    </div>
  );
}
