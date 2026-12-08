import { Copy, Play, Plus, Zap } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import type { ProactiveJob } from '@/api/proactive';
import { TruncatedLink } from '@/components/TruncatedLink';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cloneBlockedReason, cloneSuccessMessage, useCanWriteProactive,useCloneProactiveJob, useDisableProactiveJob, useExecuteProactiveJob, useProactiveJobs, useUpdateProactiveJob } from '@/hooks/queries/useProactiveMessages';
import { useJobToggleLock } from '@/hooks/useJobToggleLock';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { useMinuteNow } from '@/hooks/useNowMs';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useProgressiveReveal } from '@/hooks/useProgressiveReveal';
import { extractApiError, handleApiError, isForbiddenError, isJobAlreadyRunning, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { cronToLabel } from '@/lib/cron-label';
import { getExecutionDisplayStatus } from '@/lib/error-classifier';
import { isFocusDropped } from '@/lib/focus-lost';
import { parseUtcDate, timeAgo } from '@/lib/formatters';
import { formatNextRunShortWithZone } from '@/lib/next-run';
import { CHANNEL_TYPE_LABELS, channelTypeLabel } from '@/lib/validations/proactive-job';

import { OwnerIneligibleBadge } from './components/OwnerIneligibleBadge';
import { ProactiveReadForbiddenNotice } from './components/ProactiveReadForbiddenNotice';
import { ProactiveWriteNotice } from './components/ProactiveWriteNotice';

function channelSummary(config: Record<string, unknown>): string {
  const channels = config?.channels;
  if (!Array.isArray(channels) || channels.length === 0) return '-';

  const parts: string[] = [];

  for (const ch of channels) {
    if (typeof ch === 'string') {
      // 구 형식: channels: ['CHAT', 'EMAIL']
      // WD-994: 라벨이 있는 알려진 타입만 넣는다 — 모르는 타입은 예전처럼 건너뛴다(channelTypeLabel 은 모르면 받은 문자열을 돌려줌)
      if (Object.hasOwn(CHANNEL_TYPE_LABELS, ch)) parts.push(channelTypeLabel(ch));
    } else if (ch && typeof ch === 'object') {
      // 신 형식: channels: [{ type: 'CHAT', recipientUserIds: [...], recipientEmails: [...] }]
      const c = ch as { type?: string; recipientUserIds?: unknown[]; recipientEmails?: unknown[] };
      const userCount = (c.recipientUserIds?.length ?? 0) + (c.recipientEmails?.length ?? 0);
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
function isAnomalyIdle(config: Record<string, unknown>): boolean {
  const anomaly = config?.anomaly as { enabled?: unknown; metrics?: unknown } | undefined;
  if (!anomaly || anomaly.enabled !== true) return false;
  return !Array.isArray(anomaly.metrics) || anomaly.metrics.length === 0;
}

export default function ProactiveJobListPage() {
  const navigate = useNavigate();
  const { data: jobsData, isLoading, isPending, isFetching, isError, error, isPaused, refetch } = useProactiveJobs();
  const jobs = jobsData ?? [];
  // 행을 25개씩 나눠 공개한다(WD-1298). 120건을 한 번에 그리면 진입에서 긴 작업이 601ms(CPU 4x) 걸려 화면이 멈춘다.
  // 가상화가 아닌 이유: 가상화는 화면 밖 행을 DOM 에서 빼 Tab 이동·브라우저 찾기·표 행 의미를 깨뜨리지만,
  // 점진 공개는 결국 모든 행이 DOM 에 남는다. 훅이라 early return 보다 앞에서 부른다.
  const { visibleCount, done: revealDone } = useProgressiveReveal(jobs.length);
  // 행이 있으면 1분마다 「지남」을 다시 판정한다(WD-1167) — 훅이라 early return 보다 앞에서 부른다
  const now = useMinuteNow(jobs.length > 0);
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 「스마트 작업 없음」 빈 화면 대신 표 안에서 연결 대기로 그린다(WD-971).
  const { waiting, offline } = useOfflinePaused({ data: jobsData, isPaused });
  // 「다시 시도」 포커스(WD-1250): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다.
  // 훅이라 early return 보다 앞에서 부른다. 403 은 아래에서 권한 안내로 일찍 빠지므로 버튼이 없다.
  // 눌린 재시도를 기록하려고 refetch 를 감싼다(WD-1250 리뷰) — 재시도가 빈 목록(200 [])이나 403 으로 끝나면 훅이 초점을 준 표가
  // 사라져 초점이 body 로 떨어지므로, 그때 빈 상태 문구·권한 안내로 옮긴다.
  // 공용 훅(useListRetryFocus)은 빈 목록·403 결과를 다루지 않으므로, 화면에서 refetch 를 감싸 눌림을 ref 에 기록한다.
  // state 가 아니라 ref 인 이유: 부모 effect 가 재조회 끝에 false 로 풀기 전에 자식(403 안내)의 마운트 effect 가 먼저 돌아
  // 이번 결과에 한해 true 로 읽는다. 누르지 않은 재조회의 403 은 false 라 초점을 가져가지 않는다.
  const retryPressedRef = useRef(false);
  const pressedRefetch = () => {
    retryPressedRef.current = true;
    return refetch();
  };
  const { tableProps, retryAction } = useListRetryFocus({ isPending, isError, isFetching, data: jobsData, error, refetch: pressedRefetch });
  // 받아 둔 목록 없이 조회가 실패했는가 — 403 조기 반환·빈 상태·표 안 실패 행이 같은 조건을 쓴다
  const loadFailed = isError && !jobsData;
  // 빈 상태 문구 — 눌린 재시도가 빈 목록으로 끝났을 때 초점을 받는다
  const emptyTextRef = useRef<HTMLParagraphElement>(null);
  // 빈 상태가 그려지는 조건(아래 early return 과 같다)
  const showEmpty = !isLoading && !waiting && !offline && !loadFailed && jobs.length === 0;
  useEffect(() => {
    // 오프라인으로 멈춘(paused) 재조회는 isFetching 이 false 여도 아직 끝나지 않았다 — 다시 연결돼 결과가 올 때까지
    // 눌림 표시를 붙잡아 두어야 빈 목록 결과에서 초점을 되찾는다(리포트 양식 탭과 같은 규칙, WD-1250 리뷰 후속)
    if (!retryPressedRef.current || isFetching || isPaused) return;
    // 재조회가 끝났다 — 표시는 한 번만 쓴다
    retryPressedRef.current = false;
    if (showEmpty && isFocusDropped()) emptyTextRef.current?.focus({ preventScroll: true });
  }, [isFetching, isPaused, showEmpty]);
  const updateMutation = useUpdateProactiveJob();
  const disableMutation = useDisableProactiveJob();
  const executeMutation = useExecuteProactiveJob();
  const cloneMutation = useCloneProactiveJob();
  // 생성·복제(POST /proactive/jobs)·활성 전환(PUT)·지금 실행(POST /execute)은 서버가 proactive:write 로 막는다 —
  // 권한이 없으면 눌러도 늘 403 인 진입점을 숨긴다(WD-133). 최종 판정은 서버이고 여기는 노출 결정용이다.
  const { canWrite, isLoading: isPermissionsLoading } = useCanWriteProactive();

  // 조회만 가능한 사용자에게 버튼이 없는 이유를 알린다 — 권한을 불러오는 중에는 깜빡이지 않게 숨긴다.
  // 빈 상태도 별도 early return 이라 두 갈래 모두에서 같은 안내를 쓴다.
  const readonlyNotice =
    !isPermissionsLoading && !canWrite ? (
      <ProactiveWriteNotice subject="스마트 작업" testId="jobs-readonly-notice" />
    ) : null;

  // 행별 활성 전환 잠금(WD-511) — 요청 중인 행은 요청한 값을 바로 보이고 잠겨, 더블클릭이 끄기 요청을 두 번 보내지 않는다.
  const toggleLock = useJobToggleLock();

  const handleToggle = (job: ProactiveJob, enabled: boolean) => {
    // 끄기는 끄기 전용 API(읽기 권한)로 — 쓰기 권한을 잃은 작성자도 자기 작업을 끌 수 있어야 한다(WD-192).
    // 켜기는 자동 실행을 늘리므로 여전히 쓰기 권한이 필요한 PUT 으로만 한다.
    // mutate 콜백은 마지막 호출에만 불리므로 행마다 자기 결과를 받도록 mutateAsync 를 쓴다(WD-511).
    toggleLock.run(job.id, enabled, () =>
      (!enabled
        ? disableMutation.mutateAsync(job.id)
        : updateMutation.mutateAsync({ id: job.id, data: { enabled } })
      ).then(
        () => toast.success(`작업이 ${enabled ? '활성화' : '비활성화'}되었습니다.`),
        // 서버 사유(권한 없음 403 등)가 있으면 그대로 보여 준다(WD-511 리뷰) — 다른 행 동작(복제·실행)과 같은 처리
        (err) => handleApiError(err, '상태 변경에 실패했습니다.'),
      ),
    );
  };

  const handleClone = (e: React.MouseEvent, job: ProactiveJob) => {
    e.stopPropagation();
    // 주기 없는 작업은 서버가 400 으로 거절하므로 요청 전에 이유를 알리고, 「편집」으로 원본 상세를 편집 모드로 연다(WD-1026)
    const blockedReason = cloneBlockedReason(job);
    if (blockedReason) {
      toast.error(blockedReason, {
        // 연타해도 같은 토스트를 갱신해 겹겹이 쌓이지 않게 한다
        id: `clone-blocked-${job.id}`,
        action: {
          label: '편집',
          onClick: () => navigate(`/ai-insights/jobs/${job.id}?tab=overview`, { state: { startEditing: true } }),
        },
      });
      return;
    }
    cloneMutation.mutate(job, {
      onSuccess: (created) => {
        toast.success(cloneSuccessMessage(created.name));
        navigate(`/ai-insights/jobs/${created.id}?tab=overview`);
      },
      onError: (err) => handleApiError(err, '작업 복제에 실패했습니다.'),
    });
  };

  const handleExecute = (e: React.MouseEvent, job: ProactiveJob) => {
    e.stopPropagation();
    executeMutation.mutate(job.id, {
      onSuccess: () => {
        toast.success(`"${job.name}" 실행이 시작되었습니다.`, {
          action: {
            label: '결과 보기',
            onClick: () => navigate(`/ai-insights/jobs/${job.id}?tab=executions`),
          },
        });
      },
      onError: (err) => {
        // 이미 실행 중(409)이면 실패가 아니라 진행 중인 실행이 있다는 안내와 「실행 이력」 바로가기를 보인다(WD-368).
        // 그 밖의 오류(권한 등)도 사유 없는 「실패」 대신 서버 안내를 보인다 — 상세 화면과 같게.
        if (isJobAlreadyRunning(err)) {
          toast.error(extractApiError(err, '이미 실행 중인 작업입니다.'), {
            action: {
              label: '실행 이력',
              onClick: () => navigate(`/ai-insights/jobs/${job.id}?tab=executions`),
            },
          });
          return;
        }
        handleApiError(err, '실행에 실패했습니다.');
      },
    });
  };

  // 조회 권한이 없으면(403) 「잠시 후 다시 시도」는 거짓 안내다 — 다시 시도해도 같으므로 권한 안내만 보인다 (WD-137).
  // 오류 분기보다 먼저 봐야 하고, early return 이라 쓰기 안내(readonlyNotice)도 함께 뜨지 않는다.
  // 받아 둔 목록이 있으면 배경 재조회가 403 이어도 목록을 유지한다(WD-1250 리뷰, 양식 탭과 같은 규칙)
  if (loadFailed && isForbiddenError(error)) {
    return <ProactiveReadForbiddenNotice subject="스마트 작업" testId="jobs-forbidden" focusOnMountIfDroppedRef={retryPressedRef} />;
  }

  // 연결 대기 중에는 빈 화면(첫 작업 만들기 CTA 포함)으로 떨어지지 않고 아래 표의 대기 행으로 그린다(WD-971)
  // 첫 조회 실패(받아 둔 목록 없음)는 빈 상태가 아니라 아래 표 안 실패 행으로 그린다(WD-1250)
  if (showEmpty) {
    return (
      <div className="space-y-4">
        {readonlyNotice}
        <div className="rounded-lg border border-dashed flex flex-col items-center justify-center py-16 gap-3 text-center">
          <Zap className="h-10 w-10 text-muted-foreground" />
          <div>
            <p ref={emptyTextRef} tabIndex={-1} className="text-sm font-medium focus-visible:outline-none">스마트 작업 없음</p>
            <p className="text-xs text-muted-foreground mt-1">
              AI가 주기적으로 데이터를 분석하고 리포트를 보내드립니다.
            </p>
          </div>
          {/* 쓰기 권한이 있을 때만 생성 CTA 를 보인다(WD-133) */}
          {canWrite && (
            <Button size="sm" variant="outline" onClick={() => navigate('/ai-insights/jobs/new')}>
              <Plus className="h-4 w-4" />
              첫 작업 만들기
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          스케줄에 따라 자동으로 AI 분석을 실행하고 결과를 전달합니다.
        </p>
        {canWrite && (
          <Button size="sm" onClick={() => navigate('/ai-insights/jobs/new')}>
            <Plus className="h-4 w-4" />
            새 스마트 작업
          </Button>
        )}
      </div>
      {readonlyNotice}

      <div className="rounded-md border">
        {/* TooltipProvider 는 행마다 두지 않고 표 전체에 하나만 둔다(WD-1298) — 행마다 두면 120행에서 Provider 가 수백 개 생긴다 */}
        <TooltipProvider>
        <Table
          aria-label="스마트 작업 목록"
          {...tableProps}
          // 남은 행을 아직 공개 중이면 바쁨으로 알린다 — 스크린 리더가 덜 그려진 행 수를 확정값으로 읽지 않게
          aria-busy={tableProps['aria-busy'] || !revealDone || undefined}
        >
          <TableHeader>
            <TableRow>
              <TableHead>작업명</TableHead>
              <TableHead>실행 주기</TableHead>
              <TableHead>마지막 실행</TableHead>
              <TableHead>다음 실행</TableHead>
              <TableHead>활성</TableHead>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[80px]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || waiting ? (
              <TableSkeletonRows columns={6} rows={5} />
            ) : offline ? (
              // 실패가 아닌 중립 대기 상태라 role=status 로 알린다. 연결되면 자동 재조회한다(WD-971).
              <TableEmptyRow colSpan={6} message={offlineListMessage('스마트 작업')} />
            ) : loadFailed ? (
              // WD-1250: 첫 조회가 실패하면 서버 사유와 「다시 시도」를 표 안에 보인다(빈 상태·CTA 로 오인 방지).
              // 재조회만 실패해 받아 둔 목록이 있으면 그대로 둔다. 403 은 위에서 권한 안내로 조기 반환한다.
              <TableErrorRow
                colSpan={6}
                {...listLoadErrorProps(error, '스마트 작업')}
                // 4xx·사용자 전환 오류는 다시 해도 같은 결과라 「다시 시도」를 두지 않는다(isRetryableLoadError)
                action={isRetryableLoadError(error) ? retryAction : undefined}
              />
            ) : jobs.length > 0 ? (
              jobs.slice(0, visibleCount).map((job) => (
                /* 행은 표 행 의미를 지키려고 role·tabIndex 를 주지 않는다 — 키보드 진입점은 작업명 링크,
                   행 onClick 은 마우스 편의일 뿐이다 (WD-927, WD-816 사용자 목록과 같은 관례). */
                <TableRow
                  key={job.id}
                  className="cursor-pointer hover:bg-muted/50 transition-colors"
                  onClick={() => navigate(`/ai-insights/jobs/${job.id}`)}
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
                      <span className="text-xs text-muted-foreground">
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
                      {isAnomalyIdle(job.config) && (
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
                    {!job.enabled || !job.cronExpression?.trim() || job.triggerType === 'ANOMALY' ? (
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
                    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
                      {/* 전환 요청이 진행 중이면 요청한 값을 바로 보이고 잠근다(WD-511) — 낡은 checked 로 다시 눌려 중복 요청이 나가지 않게. */}
                      <Switch
                        checked={toggleLock.requestedValue(job.id) ?? job.enabled}
                        aria-label={`${job.name} 활성화`}
                        aria-busy={toggleLock.isPending(job.id)}
                        // 요청 중에는 disabled 대신 aria-disabled 로 잠근다(WD-511 리뷰) — disabled 는 포커스를 빼앗아 키보드 사용자가
                        // 방금 누른 행에서 밀려난다. 클릭은 useJobToggleLock 이 무시하므로 중복 요청은 그대로 막힌다.
                        aria-disabled={toggleLock.isPending(job.id) || undefined}
                        disabled={!canWrite && !job.enabled}
                        title={canWrite || job.enabled ? undefined : '스마트 작업 쓰기 권한이 있어야 켤 수 있습니다'}
                        onCheckedChange={(checked) => handleToggle(job, checked)}
                      />
                    </span>
                  </TableCell>
                  <TableCell>
                    {/* 아이콘 버튼에 시각적 툴팁 제공 — aria-label만으로는 마우스 사용자가 기능을 파악하기 어려움.
                        복제(POST /proactive/jobs)·지금 실행(POST /execute)은 쓰기 권한이 있을 때만 보인다(WD-133). */}
                    {canWrite && (
                      <div className="flex items-center gap-1">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            {/* 히트 영역 32×32(size="icon-sm" = size-8, WD-924), 아이콘 24px — 디자인 최소 클릭 영역을 넘기고(WD-891) 아이콘은 버튼 안에서 오조작 없이 또렷하게 보이게 한다 */}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label="복제"
                              onClick={(e) => handleClone(e, job)}
                              disabled={cloneMutation.isPending}
                            >
                              <Copy className="size-6" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>복제</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            {/* 히트 영역 32×32, 아이콘 24px — 디자인 최소 클릭 영역을 넘긴다(WD-891) */}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label="지금 실행"
                              onClick={(e) => handleExecute(e, job)}
                              disabled={executeMutation.isPending}
                            >
                              <Play className="size-6" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>지금 실행</TooltipContent>
                        </Tooltip>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableEmptyRow colSpan={6} message="스마트 작업이 없습니다." />
            )}
          </TableBody>
        </Table>
        </TooltipProvider>
      </div>
    </div>
  );
}
