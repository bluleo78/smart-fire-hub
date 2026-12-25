import { Copy, Play } from 'lucide-react';
import { memo } from 'react';
import { useNavigate } from 'react-router-dom';

import type { ProactiveJob } from '@/api/proactive';
import { PendingButton } from '@/components/PendingButton';
import { TruncatedLink } from '@/components/TruncatedLink';
import { Switch } from '@/components/ui/switch';
import { TableCell, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cronToLabel } from '@/lib/cron-label';
import { getExecutionDisplayStatus } from '@/lib/error-classifier';
import { parseUtcDate, timeAgo } from '@/lib/formatters';
import { ignoreEnterRepeat } from '@/lib/ignoreEnterRepeat';
import { formatNextRunShortWithZone, isUnscheduledJob } from '@/lib/next-run';
import { rowClickProps } from '@/lib/row-click';
import { CHANNEL_TYPE_LABELS, channelTypeLabel, NON_DELIVERING_CHANNELS } from '@/lib/validations/proactive-job';

import { isAnomalyTrigger } from '../anomaly-trigger';
import { resolveChannelList } from '../default-channels';
import { OwnerIneligibleBadge } from './OwnerIneligibleBadge';

/** 서버가 보내지 않는 채널(웹훅·Slack·카카오) 라벨 뒤에 붙이는 안내 — 그 밖의 채널은 빈 문자열 (WD-1492). */
function undeliveredSuffix(type: string): string {
  return NON_DELIVERING_CHANNELS.has(type) ? '(전달 안 됨)' : '';
}

function channelSummary(config: Record<string, unknown>): string {
  // WD-1485: channels 가 없음·null·빈 배열이면 서버가 채팅으로 보내므로 기본 채널로 채워 보여준다
  const { channels } = resolveChannelList(config);
  if (channels.length === 0) return '-';

  const parts: string[] = [];

  for (const ch of channels) {
    if (typeof ch === 'string') {
      // 구 형식: channels: ['CHAT', 'EMAIL']
      // WD-994: 라벨이 있는 알려진 타입만 넣는다 — 모르는 타입은 예전처럼 건너뛴다(channelTypeLabel 은 모르면 받은 문자열을 돌려줌)
      if (Object.hasOwn(CHANNEL_TYPE_LABELS, ch)) parts.push(channelTypeLabel(ch) + undeliveredSuffix(ch));
    } else if (ch && typeof ch === 'object') {
      // 신 형식: channels: [{ type: 'CHAT', recipientUserIds: [...], recipientEmails: [...] }]
      const c = ch as { type?: string; recipientUserIds?: unknown[]; recipientEmails?: unknown[] };
      const userCount = (c.recipientUserIds?.length ?? 0) + (c.recipientEmails?.length ?? 0);
      // WD-1492: 서버가 보내지 않는 채널은 수신자 수 대신 「(전달 안 됨)」을 붙인다
      const suffix = c.type ? undeliveredSuffix(c.type) : '';
      if (c.type && suffix) {
        parts.push(channelTypeLabel(c.type) + suffix);
        continue;
      }
      const label = channelTypeLabel(c.type);
      if (userCount > 0) {
        parts.push(`${label} ${userCount}`);
      } else {
        parts.push(label);
      }
    }
  }

  return parts.join(' / ') || '-';
}

/**
 * 이상 탐지가 켜져 있는데 감시할 메트릭이 하나도 없는 상태인지 판정한다 (#362).
 *
 * <p>MetricPollerService는 anomaly.metrics를 순회할 뿐이라 빈 리스트면 enabled=true여도 절대 발화하지 않는다.
 * 목록에도 같은 신호를 노출해, 상세를 열어보지 않고는 알 수 없던 조용한 오설정을 드러낸다.
 * config는 임의 JSON이라 모든 단계를 옵셔널 체이닝으로 방어한다 — 예상과 다른 모양의 행 하나가
 * 목록 전체를 백지로 만든 전례가 있다(94fe44b4). */
function isAnomalyIdle(config: Record<string, unknown>, triggerType: string | null | undefined): boolean {
  // 폴러는 trigger_type 이 ANOMALY/BOTH 인 작업만 폴링한다 — SCHEDULE 작업에 옛 enabled=true 가 남아도
  // 「이상 탐지 미동작」 안내는 틀린 정보이므로 보이지 않는다 (WD-1470).
  if (!isAnomalyTrigger(triggerType)) return false;
  const anomaly = config?.anomaly as { enabled?: unknown; metrics?: unknown } | undefined;
  // enabled 키가 없는 기존 설정은 서버 폴러가 트리거 유형만으로 계속 폴링하므로 켜짐으로 본다 — 명시적 false 만 꺼짐(WD-1475)
  if (!anomaly || anomaly.enabled === false) return false;
  return !Array.isArray(anomaly.metrics) || anomaly.metrics.length === 0;
}

interface JobRowProps {
  job: ProactiveJob;
  /** 1분마다 바뀌는 지금 시각(useMinuteNow 가 같은 분 안에서 같은 참조를 주는 Date) — 「지남」 판정이 모든 행에서 실제로 바뀌므로 prop 으로 받아 바뀔 때 다시 그린다 */
  now: Date;
  canWrite: boolean;
  /** 활성 전환 요청 중이면 요청한 값, 아니면 undefined — 행마다 다른 파생값을 부모가 계산해 원시값으로 넘긴다 */
  requestedEnabled: boolean | undefined;
  /** 복제·지금 실행 요청 진행 중 — 초점을 지키려 aria-disabled 로만 잠근다 (WD-1979) */
  clonePending: boolean;
  executePending: boolean;
  /** 지우는 중 — 사라질 행이라 복제·지금 실행을 네이티브 disabled 로 잠근다 */
  deleting: boolean;
  onToggle: (job: ProactiveJob, enabled: boolean) => void;
  onClone: (e: React.MouseEvent, job: ProactiveJob) => void;
  onExecute: (e: React.MouseEvent, job: ProactiveJob) => void;
}

/**
 * 「내 작업」 목록의 한 행 (WD-1401).
 *
 * 왜 memo 인가: 목록은 25행씩 점진 공개(useProgressiveReveal)하는데, 행이 인라인이면 배치가 올 때마다
 * 이미 보인 행(25+50+75+100…)까지 다시 그렸다. props 가 같으면 건너뛰도록 memo 로 묶고,
 * 핸들러는 부모가 useCallback 으로 안정 참조를 넘긴다. 행 이동용 navigate 는 행 안에서 직접 받는다.
 */
export const JobRow = memo(function JobRow({
  job,
  now,
  canWrite,
  requestedEnabled,
  clonePending,
  executePending,
  deleting,
  onToggle,
  onClone,
  onExecute,
}: JobRowProps) {
  const navigate = useNavigate();
  const togglePending = requestedEnabled !== undefined;
  return (
    <TableRow
      className="cursor-pointer hover:bg-muted/50 transition-colors"
      // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
      {...rowClickProps(`/ai-insights/jobs/${job.id}`, navigate)}
    >
      {/* 작업명 셀은 유동 폭 — 공백 없는 긴 이름(최대 200자)이 칸을 수천 px 로 늘려
          실행 주기·활성 칸을 화면 밖으로 밀지 않도록 셀 폭을 고정한다 (WD-558).
          작업명 한 줄만 말줄임(title 툴팁)하고, 아래 보조 줄(채널 요약·자격 배지·이상 탐지 경고)은
          잘리면 경고를 놓치므로 일부러 줄바꿈해 전부 보이게 한다. */}
      <TableCell className="font-medium max-w-0 min-w-[180px]">
        {/* 작업명과 채널 요약을 세로로 분리하여 가독성 개선 (#5) */}
        <div className="flex flex-col gap-0.5 min-w-0 whitespace-normal break-words">
          {/* 키보드 진입점 링크 — 말줄임·title 은 링크가 맡고, self-start 로 폭을 글자만큼만 둔다 */}
          <TruncatedLink to={`/ai-insights/jobs/${job.id}`} value={job.name} className="self-start" />
          <span className="text-xs text-muted-foreground" data-testid="channel-summary">
            {channelSummary(job.config)}
          </span>
          {/* 이상 탐지가 켜졌지만 메트릭이 0개면 그 사실을 목록에서 바로 보이게 한다 (#362).
              '다음 실행' 칸이 아니라 작업명 아래에 두는 이유: 이상 탐지는 cron 스케줄과
              독립적이라, cron이 정상 등록된 작업의 '다음 실행'을 덮어쓰면 오히려 틀린 정보가 된다. */}
          {/* 작성자가 정지·제거되거나 쓰기 권한을 잃으면 「활성」이어도 실행 때마다 건너뛴다 — 정상처럼 보이지 않게 알린다 (WD-192).
              값이 없는 응답(판정 전)은 조용히 둔다 — false 일 때만 보인다. */}
          {job.ownerEligible === false && (
            <OwnerIneligibleBadge reason={job.ownerIneligibleReason} variant="inline" />
          )}
          {isAnomalyIdle(job.config, job.triggerType) && (
            <span
              className="text-xs text-destructive font-medium"
              data-testid="anomaly-idle"
            >
              이상 탐지 미동작 — 메트릭 없음
            </span>
          )}
        </div>
      </TableCell>
      {/* ANOMALY 전용은 보존된 cron 을 스케줄 라벨로 보여 주지 않는다(WD-993) — 정기 실행 중인 줄로 읽히기 때문 */}
      <TableCell className="text-sm">
        {cronToLabel(job.cronExpression, job.triggerType)}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {job.lastExecutedAt ? timeAgo(job.lastExecutedAt) : '-'}
        {/* 최근 실행이 실패했으면 시각 옆에 바로 알린다 (WD-134). 예약 실행이 계속 실패해도
            목록에서는 정상처럼 보여, 실행 이력 탭을 열기 전에는 리포트가 안 만들어지는 걸 알 수 없었다.
            '상태' 배지 컬럼은 활성 토글과 겹쳐 뺐으므로(#67) 배지가 아닌 글자로 이 칸 안에만 둔다. */}
        {/* 의도된 건너뜀(서버는 FAILED 로 남김)은 빨간 「실패」 대신 회색 「건너뜀」으로 알린다 — 실행 상세와 같은 판정 (WD-191) */}
        {job.lastExecution?.status === 'FAILED' &&
          (getExecutionDisplayStatus(job.lastExecution.status, job.lastExecution.errorMessage) === 'SKIPPED' ? (
            <span
              className="ml-1.5 text-muted-foreground font-medium"
              title={job.lastExecution.errorMessage ?? undefined}
              data-testid="last-run-skipped"
            >
              · 건너뜀
            </span>
          ) : (
            <span
              className="ml-1.5 text-destructive font-medium"
              title={job.lastExecution.errorMessage ?? undefined}
              data-testid="last-run-failed"
            >
              · 실패
            </span>
          ))}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {/* nextExecuteAt은 타임존 표기 없는 UTC 벽시계이므로 parseUtcDate로 해석한다.
            new Date()를 쓰면 브라우저 로컬(KST)로 파싱돼 9시간 어긋난다 (#348, #349). */}
        {isUnscheduledJob(job) ? (
          /* 스케줄 없는 작업(triggerType=ANOMALY)은 애초에 등록 대상이 아니므로
             next_execute_at이 비어 있는 게 정상이다 — 경고 대상에서 제외한다.
             ANOMALY 전용은 cron 을 보존해 두지만(WD-993) 정기 예약 대상이 아니므로 미등록 경고 대상이 아니다. */
          '-'
        ) : job.nextExecuteAt ? (
          /* 작업 시간대 기준임을 약어로 밝힌다(WD-1077) — 모르는 시간대여도 던지지 않는 공용 함수. */
          formatNextRunShortWithZone(parseUtcDate(job.nextExecuteAt), job.timezone, now)
        ) : (
          /* 활성인데 다음 실행 시각이 없다 = 스케줄러에 등록되지 못한 상태 (#354).
             next_execute_at은 등록 성공 시에만 채워지므로 미등록의 관측 가능한 신호가 된다.
             이전에는 그냥 '-'로 보여서, 사용자는 '활성'만 믿고 매일 도는 줄 알았지만
             실제로는 한 번도 실행되지 않았고 그 사실이 부팅 ERROR 로그에만 남았다.
             '실패'로 단정하지 않는 이유: cron이 더 이상 발화하지 않는 경우도 같은 상태다. */
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className="text-destructive font-medium cursor-help"
                data-testid="schedule-unregistered"
              >
                미등록
              </span>
            </TooltipTrigger>
            <TooltipContent>
              스케줄러에 등록되지 않아 실행되지 않습니다. 실행 주기 설정을 확인하세요.
            </TooltipContent>
          </Tooltip>
        )}
      </TableCell>
      <TableCell>
        {/* 활성 여부는 상태 정보라 권한이 없어도 보인다(WD-133). 쓰기 권한이 없으면 켜기는 막고 끄기만 허용한다 —
            쓰기 권한을 잃은 작성자가 자기 작업을 정리할 수 있어야 하기 때문이다(WD-192).
            비활성 스위치를 눌렀을 때 클릭이 행으로 새어 상세로 이동하지 않도록 감싼 span 에서 막는다. */}
        {/* 가운데 클릭은 click 이 아니라 auxclick 이라 onClick 막기로는 행에 닿는다 — 새 탭이 열리지 않게 따로 막는다(WD-1291). */}
        <span className="inline-flex" onClick={(e) => e.stopPropagation()} onAuxClick={(e) => e.stopPropagation()}>
          {/* 전환 요청이 진행 중이면 요청한 값을 바로 보이고 잠근다(WD-511) — 낡은 checked 로 다시 눌려 중복 요청이 나가지 않게. */}
          <Switch
            checked={requestedEnabled ?? job.enabled}
            aria-label={`${job.name} 활성화`}
            aria-busy={togglePending}
            // 요청 중에는 disabled 대신 aria-disabled 로 잠근다(WD-511 리뷰) — disabled 는 포커스를 빼앗아 키보드 사용자가
            // 방금 누른 행에서 밀려난다. 클릭은 useJobToggleLock 이 무시하므로 중복 요청은 그대로 막힌다.
            aria-disabled={togglePending || undefined}
            disabled={!canWrite && !job.enabled}
            title={canWrite || job.enabled ? undefined : '스마트 작업 쓰기 권한이 있어야 켤 수 있습니다'}
            onCheckedChange={(checked) => onToggle(job, checked)}
          />
        </span>
      </TableCell>
      <TableCell>
        {/* 아이콘 버튼에 시각적 툴팁 제공 — aria-label만으로는 마우스 사용자가 기능을 파악하기 어려움.
            복제(POST /proactive/jobs)·지금 실행(POST /execute)은 쓰기 권한이 있을 때만 보인다(WD-133).
            접근 이름에는 작업 이름을 앞에 넣어 스크린리더가 행마다 버튼을 구분하게 한다(WD-1629) — 보이는 툴팁 글은 그대로. */}
        {canWrite && (
          // 잠긴 버튼(disabled)은 클릭이 버튼을 지나 이 칸에 닿는다 — 행으로 새어 상세로 이동하지 않게 스위치 칸처럼 막는다 (WD-1904)
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()} onAuxClick={(e) => e.stopPropagation()}>
            <Tooltip>
              <TooltipTrigger asChild>
                {/* 히트 영역 32×32(size="icon-sm" = size-8, WD-924), 아이콘 24px — 디자인 최소 클릭 영역을 넘기고(WD-891) 아이콘은 버튼 안에서 오조작 없이 또렷하게 보이게 한다 */}
                {/* 요청 중에는 disabled 대신 pending 으로 잠근다 — 누른 버튼의 초점이 body 로 떨어지지 않게 (WD-1979).
                    초점이 남는 만큼, 누르고 있던 Enter 가 응답 뒤 요청을 또 보내지 않게 자동 반복은 버린다. 아래 「지금 실행」도 같다 */}
                <PendingButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`${job.name} 복제`}
                  onClick={(e) => onClone(e, job)}
                  onKeyDown={ignoreEnterRepeat}
                  pending={clonePending}
                  disabled={deleting}
                >
                  <Copy className="size-6" />
                </PendingButton>
              </TooltipTrigger>
              <TooltipContent>복제</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                {/* 히트 영역 32×32, 아이콘 24px — 디자인 최소 클릭 영역을 넘긴다(WD-891) */}
                <PendingButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`${job.name} 지금 실행`}
                  onClick={(e) => onExecute(e, job)}
                  onKeyDown={ignoreEnterRepeat}
                  pending={executePending}
                  disabled={deleting}
                >
                  <Play className="size-6" />
                </PendingButton>
              </TooltipTrigger>
              <TooltipContent>지금 실행</TooltipContent>
            </Tooltip>
          </div>
        )}
      </TableCell>
    </TableRow>
  );
});
