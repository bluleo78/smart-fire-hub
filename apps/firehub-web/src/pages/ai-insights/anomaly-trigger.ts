/**
 * 트리거 유형이 이상 탐지 폴러의 대상인지 판정한다 (WD-1470).
 *
 * 서버 MetricPollerService 는 config.anomaly.enabled 가 아니라 trigger_type IN ('ANOMALY','BOTH') 인 작업만 폴링한다.
 * 그래서 SCHEDULE 작업에 옛 행의 config.anomaly.enabled=true 가 남아 있어도 실제로는 감시되지 않는다.
 * 읽기 화면(상세 배지·목록 미동작 안내)이 enabled 만 보면 「활성」으로 거짓 표시하므로 이 판정을 함께 건다.
 * 값이 없는(null/undefined) 트리거는 서버 기본값과 같이 SCHEDULE 로 보아 false 이다.
 */
export function isAnomalyTrigger(triggerType: string | null | undefined): boolean {
  return triggerType === 'ANOMALY' || triggerType === 'BOTH';
}
