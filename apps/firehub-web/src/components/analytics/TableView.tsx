import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef } from 'react';

import {
  CELL_MAX_PX,
  CELL_PAD_PX,
  cellText,
  cellWidth,
  displayWidth,
  ROW_ESTIMATE_PX,
  WIDTH_SCAN_LIMIT,
} from '../../lib/table-cell-width';
import { hiddenSafeVirtualOptions } from '../../lib/virtual-row-measure';
import type { AnalyticsQueryResult } from '../../types/analytics';

interface TableViewProps {
  columns: string[];
  data: Record<string, unknown>[];
  height?: number;
  /** 브라우저 double 로 깎이는 칸의 서버 원문(WD-1943) — 행 인덱스(data 순서) → { 컬럼명: 원문 }. 있는 칸만 원문을 보인다. */
  exactValues?: AnalyticsQueryResult['exactValues'];
}

/**
 * 머리글 글자 폭(px)을 실제 머리글 글꼴(text-xs·font-semibold)로 잰다 — 칸 값용 ch 어림(라틴 글자 1.6칸, 14px 기준)으로
 * 12px 머리글의 영문 식별자를 재면 실제의 약 2배로 넓게 잡혀, 긴 열 이름 하나가 위젯 폭을 다 차지한다.
 * canvas 를 쓸 수 없으면 null — 호출부가 ch 어림으로 돌아간다.
 */
function measureHeaderPx(texts: string[]): number[] | null {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return null;
  ctx.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
  return texts.map((t) => Math.ceil(ctx.measureText(t).width));
}

/**
 * 표 차트 뷰. 행이 많아도(최대 1,000행) DOM 이 무거워지지 않도록 보이는 행만 그린다(WD-1287).
 * 바깥 div 가 스크롤 요소이고, 보이지 않는 구간은 위·아래 여백 행(aria-hidden)이 높이를 대신 채운다.
 */
export function TableView({ columns, data, height, exactValues }: TableViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // 열 폭: 가상화로 일부 행만 그려져도 스크롤 때 열이 출렁이지 않도록 전체 행(+헤더) 기준으로 미리 고정한다.
  // 쿼리 편집기 결과 표와 같은 폭 규칙(table-cell-width)을 쓰고, ch 는 col 이 상속하는 table 글꼴(text-sm = 본문) 기준이다.
  const columnWidths = useMemo(() => {
    const widths: Record<string, string> = {};
    const headerPx = measureHeaderPx(columns);
    columns.forEach((col, i) => {
      // 칸 값 폭: 상한(CELL_MAX_PX)은 표본 칸 값에만 적용한다
      let n = 0;
      // 원문이 있는 칸은 화면에 보일 원문 길이로 잰다(WD-1943). 이미 상한이면 남은 행은 볼 필요가 없다
      for (let r = 0; r < data.length && n < WIDTH_SCAN_LIMIT; r++) {
        n = Math.max(n, cellWidth(data[r][col], exactValues?.[r]?.[col], WIDTH_SCAN_LIMIT));
      }
      // 머리글 폭은 칸 값 상한과 무관하게 최소 폭에 반영한다 — table-fixed 라 모자라면 긴 열 이름이 말줄임된다
      const header = headerPx ? `${headerPx[i]}px` : `${displayWidth(col, Infinity)}ch`;
      widths[col] = `max(min(calc(${n}ch + ${CELL_PAD_PX}px), ${CELL_MAX_PX}px), calc(${header} + ${CELL_PAD_PX}px))`;
    });
    return widths;
  }, [columns, data, exactValues]);

  const rowVirtualizer = useVirtualizer({
    count: data.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    overscan: 10,
    ...hiddenSafeVirtualOptions, // 본문이 숨은 동안의 0 크기를 재지 않는다(WD-1786)
  });

  // 위·아래 여백: 그려진 행 바깥의 전체 높이를 여백 행 하나로 채워 스크롤바 길이를 유지한다
  const virtualItems = rowVirtualizer.getVirtualItems();
  const topPad = virtualItems[0]?.start ?? 0;
  const lastItem = virtualItems.at(-1);
  const bottomPad = lastItem ? rowVirtualizer.getTotalSize() - lastItem.end : 0;

  return (
    /* scroll-pt-10: thead가 sticky이므로 스크롤 대상 행이 헤더 뒤로 숨지 않도록 스크롤 패딩을 준다 */
    <div
      ref={scrollRef}
      className="rounded-md border overflow-auto overscroll-contain scroll-pt-10"
      style={{ maxHeight: height ?? '100%' }}
    >
      {/* aria-rowcount: 가상화로 일부 행만 DOM 에 있어도 스크린리더가 전체 행 수(헤더 포함)를 알게 한다 */}
      <table
        className="w-full text-sm border-collapse table-fixed"
        aria-rowcount={data.length === 0 ? 2 : data.length + 1}
      >
        <colgroup>
          {columns.map((col) => (
            <col key={col} style={{ width: columnWidths[col] }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 bg-muted/80 backdrop-blur-sm">
          <tr aria-rowindex={1}>
            {columns.map((col) => (
              <th
                key={col}
                className="px-3 py-2 text-left font-semibold truncate border-b text-xs"
                // 긴 열 이름이 말줄임되어도 전체 이름을 볼 수 있게 한다
                title={col}
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.length === 0 ? (
            <tr aria-rowindex={2}>
              <td
                colSpan={columns.length}
                className="px-3 py-8 text-center text-muted-foreground text-sm"
              >
                데이터 없음
              </td>
            </tr>
          ) : (
            <>
              {topPad > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={columns.length} style={{ height: topPad, padding: 0 }} />
                </tr>
              )}
              {virtualItems.map((vr) => {
                const row = data[vr.index];
                // 원문은 화면 순번이 아니라 데이터 행 인덱스로 찾는다 — 가상 인덱스 = 원래 행 인덱스(WD-1943)
                const exactRow = exactValues?.[vr.index];
                return (
                  <tr
                    key={vr.key}
                    data-index={vr.index}
                    aria-rowindex={vr.index + 2}
                    ref={rowVirtualizer.measureElement}
                    className="hover:bg-muted/40 transition-colors"
                  >
                    {columns.map((col) => {
                      // 표시 문자열은 열 폭 계산과 같은 규칙(cellText)으로 한 번만 만든다 — null 이면 undefined
                      const text = cellText(row[col], exactRow?.[col]);
                      return (
                        <td
                          key={col}
                          className="px-3 py-1.5 border-b whitespace-nowrap max-w-[200px] truncate"
                          title={text}
                        >
                          {text === undefined ? (
                            // null 값은 시각적으로 구분되는 dash로 표시 (빈 셀과 달리 null임을 명시)
                            <span className="text-muted-foreground italic text-xs select-none">-</span>
                          ) : (
                            text
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {bottomPad > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={columns.length} style={{ height: bottomPad, padding: 0 }} />
                </tr>
              )}
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}
