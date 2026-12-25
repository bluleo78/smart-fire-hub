import { Link as RouterLink } from 'react-router-dom';

import type { ProactiveJobExecution } from '@/api/proactive';
import { Badge } from '@/components/ui/badge';
import { isInFlightStatus } from '@/hooks/queries/useProactiveMessages';
import { getExecutionDisplayStatus, isDeliveryFailed } from '@/lib/error-classifier';
import { getStatusBadgeVariant, getStatusLabel } from '@/lib/formatters';
import { useTerminalAnnounceWith } from '@/pages/pipeline/components/ExecutionStatusLine';

import { DeliveryFailedBadge } from './DeliveryFailedBadge';

/**
 * 스마트 작업 개요에 띄울 실행 한 줄의 값 (WD-1550).
 *
 * 서버 응답 전체를 넘기지 않고 이 줄이 실제로 읽는 네 필드만 모은다 — 카드(마지막 실행 상태)와
 * 같은 실행을 가리키되, 줄은 표시에 필요한 최소 정보만 의존하게 하기 위해서다.
 */
export type JobExecutionView = {
  /** 실행 id — 실행 상세 링크와 안내 문구의 번호. 「지금 실행」 직후 아직 모르면 null(WD-2009) */
  id: number | null;
  /** 작업 id — 실행 상세 링크의 작업 경로 */
  jobId: number;
  /** 실행 상태 — PENDING 은 실행중으로 보이고, 건너뜀도 FAILED 로 오므로 화면 표시는 getExecutionDisplayStatus 로 바꿔 쓴다 */
  status: ProactiveJobExecution['status'];
  /** 실패·건너뜀 사유 — 없을 수 있다(정상 완료·실행중) */
  errorMessage: string | null;
  /**
   * 성공한 발송 채널 — 발송 실패(카드의 「발송 실패」 뱃지)를 같은 입력으로 판정하기 위해서다.
   *
   * 카드는 `isDeliveryFailed(job.lastExecution)` 로 채널까지 견주어 판정하는데, 이 값이 빠지면
   * 줄과 카드가 같은 실행을 다르게(줄: 발송 실패, 카드: 정상) 보여 준다 — 오늘 서버는 「전 채널 실패」에만
   * 사유를 남겨 결과가 같지만, 부분 실패에도 사유를 남기는 순간 한 화면 안에서 뱃지가 갈린다.
   * 번호를 모르는 실행(「지금 실행」 직후)은 아직 발송 결과가 없어 `null` 이다.
   */
  deliveredChannels: string[] | null;
};

/**
 * 스마트 작업 실행의 끝남 안내 문구 (WD-1550) — `실행 #<id> <상태 낱말>[ — <사유>]`.
 *
 * 상태 낱말은 카드와 같은 getExecutionDisplayStatus 를 거친 getStatusLabel 이다(완료/실패/건너뜀) —
 * 한 화면은 「건너뜀」이고 안내는 「실패」로 읽히면 사용자가 헷갈리기 때문이다. 사유를 붙이는 이유는
 * 파이프라인 안내가 첫 실패 스텝 이름을 붙이는 것과 같다: 개요에서 "무엇이 망했는지"를 한 줄로 짚어
 * 주지 않으면 사용자가 실행 이력 탭을 열어야 한다. 사유가 없으면 뒤에 사유를 붙이지 않는다.
 *
 * @param execution 끝남 시점의 실행 — id·상태·사유만 읽는다
 */
function jobAnnounceMessage(
  execution: Pick<JobExecutionView, 'id' | 'status' | 'errorMessage'>,
): string {
  const displayStatus = getExecutionDisplayStatus(execution.status, execution.errorMessage);
  const head = `실행 #${execution.id} ${getStatusLabel(displayStatus)}`;
  return execution.errorMessage ? `${head} — ${execution.errorMessage}` : head;
}

interface JobExecutionStatusLineProps {
  /** 지금 보고 있는 실행 — 없으면(실행 전·요청 실패) 줄 자체를 그리지 않는다 */
  execution: JobExecutionView | undefined;
}

/**
 * 스마트 작업 상세 헤더 아래 실행 상태 줄 (WD-1550).
 *
 * 왜 이 줄이 있는가: 「지금 실행」을 눌러도 시작 토스트뿐이라 결과를 알 수 없었고, 마지막 실행 상태
 * 카드는 1440 첫 화면(첫 뷰포트) 바깥 + `role="status"` 안내가 없어 보조기술 사용자는 실행이 끝났는지
 * 알 수 없었다(WCAG 2.2 AA 4.1.3). 시작한 자리에서 실행 id·상태·사유·상세 링크를 함께 보여 주고,
 * 끝남 전이 때 `role="status"` 로 한 번만 안내한다.
 *
 * 안내(끝남 문구)는 같은 줄 안에 보이는 텍스트로 둔다 — sr-only 로 따로 두면 보이는 줄과 안내가
 * 어긋나(줄은 완료인데 안내는 비어 있음) 스크린리더 사용자만 다른 화면을 보게 된다.
 *
 * 닫기 버튼은 없다(기획에 없음) — 줄은 마지막 실행이 있는 한 늘 보인다.
 */
export function JobExecutionStatusLine({ execution }: JobExecutionStatusLineProps) {
  // 훅은 조건 밖에서 부른다 — hooks 규칙(실행이 없을 때는 빈 안내를 돌려준다).
  // 잠깐 거치는 PENDING 은 끝남이 아니다(WD-2009).
  const announce = useTerminalAnnounceWith(execution, (status) => !isInFlightStatus(status), jobAnnounceMessage);
  if (!execution) return null;

  // 의도된 건너뜀(서버는 FAILED + 문구)은 실행 카드와 같게 회색 「건너뜀」 뱃지 + 중립 톤 사유로 보인다 (WD-191)
  const displayStatus = getExecutionDisplayStatus(execution.status, execution.errorMessage);
  const isSkipped = displayStatus === 'SKIPPED';
  // 발송 실패(WD-1508): isDeliveryFailed 참고 — 상태 뱃지는 「완료」 그대로, 사유 글자만 빨강 대신 주황이다.
  // 카드(JobOverviewTab)와 같은 입력(deliveredChannels 포함)으로 판정해 한 화면에서 두 자리가 갈리지 않게 한다.
  const deliveryFailed = isDeliveryFailed(execution);
  const reasonTone = isSkipped ? 'text-muted-foreground' : deliveryFailed ? 'text-caution' : 'text-destructive';

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {/* 번호를 모르는 동안은 「새 실행」이고 상세 링크를 그리지 않는다 — 갈 곳이 아직 없다(WD-2009) */}
      <span className="font-medium">{execution.id === null ? '새 실행' : `실행 #${execution.id}`}</span>
      <Badge variant={getStatusBadgeVariant(displayStatus)}>{getStatusLabel(displayStatus)}</Badge>
      {deliveryFailed && <DeliveryFailedBadge />}
      {/* break-words: 390 폭에서 긴 사유가 칸 밖으로 뻗지 않고 줄바꿈되게 한다(카드와 같은 처리) */}
      {execution.errorMessage && (
        <span className={`min-w-0 break-words ${reasonTone}`} data-testid="job-execution-reason">
          {execution.errorMessage}
        </span>
      )}
      {execution.id !== null && (
        <RouterLink
          to={`/ai-insights/jobs/${execution.jobId}/executions/${execution.id}`}
          className="text-primary underline-offset-4 hover:underline shrink-0"
        >
          실행 상세
        </RouterLink>
      )}
      <span role="status" className="text-muted-foreground">
        {announce}
      </span>
    </div>
  );
}
