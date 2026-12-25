import { CHART_TYPE_LABELS, type ChartType } from '../../../types/analytics';

/**
 * 그릴 값이 하나도 없을 때 차트 대신 보여 주는 안내(WD-1944·WD-2021).
 * 렌더러(값 컬럼이 모두 빔)와 캔들스틱 뷰(일부 값은 있지만 온전한 봉이 없음)가 같은 문구를 쓴다.
 * height 가 없으면(fillParent) 부모 높이를 채운다 — NonNumericValueNotice 와 같은 규칙이다.
 */
export function EmptyValueNotice({ chartType, height }: { chartType: ChartType; height?: number }) {
  return (
    <div
      data-testid="chart-empty-value"
      className={`flex items-center justify-center text-muted-foreground text-sm ${height ? '' : 'h-full'}`}
      style={height ? { height } : undefined}
    >
      {/* 「폭포 차트」처럼 이름이 이미 「차트」로 끝나면 겹쳐 쓰지 않는다 */}
      {`${CHART_TYPE_LABELS[chartType].replace(/ 차트$/, '')} 차트로 그릴 값이 없습니다.`}
    </div>
  );
}
