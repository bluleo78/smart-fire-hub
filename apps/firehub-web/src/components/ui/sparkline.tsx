import { cn } from '../../lib/utils';

/** 합계가 0 이하일 때 막대 대신 보이는 문구이자 aria-label 의 뒷부분 */
const EMPTY_TEXT = '최근 7일 없음';

interface SparklineProps {
  data: number[];
  color?: 'pipeline' | 'dataset' | 'dashboard';
  className?: string;
  /** 접근성 라벨 (예: "최근 7일 파이프라인 실행 추이") — 실데이터 배선 확인용 테스트에도 사용 */
  ariaLabel?: string;
  /** E2E 테스트에서 특정 스파크라인을 식별하기 위한 testid */
  testId?: string;
  /** 합계 뒤에 붙는 단위 (예: 파이프라인 "회", 데이터셋 "건") — aria-label 의 「합계 N단위」에 쓴다. 기본 "건" */
  unit?: string;
}

/**
 * 최근 7일 막대 스파크라인.
 *
 * WD-1533: 값이 전부 0(또는 빈 배열)이어도 min-h 2px 막대가 7개 그려져 「활동이 있다」고 읽히고,
 * 스크린리더는 라벨만 읽어 값을 알 수 없었다. 그래서
 * - 합계가 0 이하면 막대 대신 「최근 7일 없음」 문구를 보이고,
 * - 값이 있으면 aria-label 에 합계·일별 값을 담고 막대는 aria-hidden 으로 가린다(값이 이중으로 읽히지 않게).
 * 막대의 높이·색·클래스는 그대로 둔다(기존 E2E 가 높이를 검증한다).
 */
export function Sparkline({ data, color = 'dataset', className, ariaLabel, testId, unit = '건' }: SparklineProps) {
  const max = Math.max(...data, 1);
  // 합계가 0 이하(전부 0·빈 배열)면 보여 줄 활동이 없는 상태
  const total = data.reduce((sum, value) => sum + value, 0);
  const isEmpty = total <= 0;

  // 빈 상태면 「없음」, 아니면 합계·일별 값(오래된 날부터)을 라벨 뒤에 붙인다. ariaLabel 이 없으면 뒷부분만 쓴다
  const detail = isEmpty ? EMPTY_TEXT : `합계 ${total}${unit}, 일별(오래된 날부터) ${data.join(', ')}`;
  const label = ariaLabel ? `${ariaLabel} — ${detail}` : detail;

  const colorMap = {
    pipeline: { bar: 'bg-pipeline/20', high: 'bg-pipeline' },
    dataset: { bar: 'bg-primary/20', high: 'bg-primary' },
    dashboard: { bar: 'bg-dashboard-accent/20', high: 'bg-dashboard-accent' },
  };

  const colors = colorMap[color];
  const threshold = max * 0.75;

  return (
    <div
      className={cn('flex items-end gap-[2px] h-5', className)}
      role="img"
      aria-label={label}
      data-testid={testId}
    >
      {isEmpty ? (
        <span className="text-xs text-muted-foreground whitespace-nowrap">{EMPTY_TEXT}</span>
      ) : (
        data.map((value, i) => (
          <div
            key={i}
            aria-hidden="true"
            className={cn(
              'w-1 rounded-sm min-h-[2px] transition-all',
              value >= threshold ? colors.high : colors.bar
            )}
            style={{ height: `${(value / max) * 100}%` }}
          />
        ))
      )}
    </div>
  );
}
