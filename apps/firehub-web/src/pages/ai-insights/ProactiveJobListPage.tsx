import { Plus, Zap } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import type { ProactiveJob } from '@/api/proactive';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LIST_SYNC_INTERVAL_MS } from '@/hooks/queries/listSync';
import { cloneBlockedReason, cloneSuccessMessage, useCanWriteProactive,useCloneProactiveJob, useCloningProactiveJobIds, useDeletingProactiveJobIds, useDisableProactiveJob, useExecuteProactiveJob, useExecutingProactiveJobIds, useProactiveJobs, useUpdateProactiveJob } from '@/hooks/queries/useProactiveMessages';
import { useJobToggleLock } from '@/hooks/useJobToggleLock';
import { hasVisibleRows, useListRetryFocus } from '@/hooks/useListRetryFocus';
import { useMinuteNow } from '@/hooks/useNowMs';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useProgressiveReveal } from '@/hooks/useProgressiveReveal';
import { useStillHere } from '@/hooks/useStillHere';
import { isForbiddenError, isJobAlreadyRunning, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { isFocusDropped } from '@/lib/focus-lost';

import { JobRow } from './components/JobRow';
import { ProactiveReadForbiddenNotice } from './components/ProactiveReadForbiddenNotice';
import { ProactiveWriteNotice } from './components/ProactiveWriteNotice';
import { notifyActionFailure, notifyJobAlreadyRunning } from './job-action-toast';
import { useOpenJobTab } from './job-tab-nav';

/**
 * @param active 화면에 보이는가 — 탭에 숨겨 둔(마운트 유지) 동안 false. 5초 폴링을 끈다(WD-1401).
 *   다시 보이면 폴링이 재개된다. 기본 true(탭 없는 단독 화면).
 */
export default function ProactiveJobListPage({ active = true }: { active?: boolean } = {}) {
  const navigate = useNavigate();
  // 토스트 버튼의 이동 — 화면을 떠난 뒤 눌려도 이탈 확인을 거치고 이력을 겹쳐 쌓지 않는다(WD-1799)
  const openJobTab = useOpenJobTab();
  // 늦게 온 응답이 이 목록을 떠난 뒤인지 판정한다 (WD-1904).
  // 「워크스페이스 전체」 탭으로 옮기면 주소의 경로도 그대로이고 이 목록도 마운트된 채라, 보이는 탭인지도 함께 본다.
  const markMounted = useStillHere();
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);
  const markHere = useCallback(() => {
    const stillMounted = markMounted();
    return () => stillMounted() && activeRef.current;
  }, [markMounted]);
  const { data: jobsData, isLoading, isPending, isFetching, isError, error, errorUpdatedAt, isPaused, refetch } = useProactiveJobs({
    polling: active,
    // 실행 중 작업이 없어도 60초마다 다시 조회해 다른 세션의 생성·삭제를 반영한다(WD-1608) — 숨긴 탭(active=false)은 돌지 않는다
    listSyncInterval: LIST_SYNC_INTERVAL_MS,
  });
  const jobs = jobsData ?? [];
  // 행을 25개씩 나눠 공개한다(WD-1298). 120건을 한 번에 그리면 진입에서 긴 작업이 601ms(CPU 4x) 걸려 화면이 멈춘다.
  // 가상화가 아닌 이유: 가상화는 화면 밖 행을 DOM 에서 빼 Tab 이동·브라우저 찾기·표 행 의미를 깨뜨리지만,
  // 점진 공개는 결국 모든 행이 DOM 에 남는다. 훅이라 early return 보다 앞에서 부른다.
  const { visibleCount, done: revealDone } = useProgressiveReveal(jobs.length);
  // 행이 있으면 1분마다 「지남」을 다시 판정한다(WD-1167) — 훅이라 early return 보다 앞에서 부른다
  // useMinuteNow 는 같은 분 안에서 같은 Date 참조라 memo 행(JobRow)은 분이 바뀔 때만 다시 그려진다(WD-1401)
  // 분 타이머는 숨긴 동안에도 돈다(1분에 한 번이라 비용이 작다). active 로 끄면 다시 보일 때 즉시 갱신된 새 Date 로
  // memo 행(JobRow) 전부가 다시 그려져 탭 복귀가 느려진다(라이브 4x CPU 133~212ms → 254~338ms, WD-1401).
  const now = useMinuteNow(jobs.length > 0);
  // useProgressiveReveal 은 숨긴 동안에도 끈 상태가 아니다: 남은 행을 setTimeout(0) 묶음으로 몇 번 더 공개한 뒤 스스로 멈추는
  // 일회성 작업이라 지속 비용이 없고, 멈추면 탭 복귀 때 일부 행만 보이는 어긋남이 생겨 그대로 둔다.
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
  const { tableProps, retryAction, staleBanner } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    data: jobsData,
    error,
    errorUpdatedAt,
    refetch: pressedRefetch,
  });
  // 보이는 행 없이 조회가 실패했는가 — 403 조기 반환·빈 상태·표 안 실패 행이 같은 조건을 쓴다(빈 목록 재조회 실패 포함, WD-1422)
  const loadFailed = isError && !hasVisibleRows(jobsData);
  // 빈 상태 문구 — 눌린 재시도가 빈 목록으로 끝났을 때 초점을 받는다
  const emptyTextRef = useRef<HTMLParagraphElement>(null);
  // 빈 상태가 그려지는 조건(아래 early return 과 같다) — 실패는 !loadFailed 가 걸러 여기 못 오고,
  // 보이는 행 없는 403 은 위 조기 반환, 그 밖의 실패는 아래 표 안 실패 행으로 간다(WD-1422)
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
  // 상세에서 지우는 중인 작업의 행은 「복제」·「지금 실행」을 잠근다 — 곧 사라질 작업에 요청을 보내지 않는다 (WD-1904)
  const deletingIds = useDeletingProactiveJobIds();
  // 떠났다 돌아오면 아래 mutation 의 isPending 은 새로 시작하므로, 진행 중인 요청을 캐시에서도 읽어 같은 작업을 두 번 보내지 않는다 (WD-1904)
  const cloningIds = useCloningProactiveJobIds();
  const executingIds = useExecutingProactiveJobIds();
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

  // WD-1401: 행이 memo 라 핸들러는 렌더마다 새로 만들면 안 된다 — mutation 객체는 렌더마다 바뀌지만
  // 그 안의 mutateAsync·navigate·openJobTab·markHere·toggleLock.run 은 안정 참조라 이것만 deps 로 쓴다.
  const { mutateAsync: disableAsync } = disableMutation;
  const { mutateAsync: updateAsync } = updateMutation;
  const { mutateAsync: cloneAsync } = cloneMutation;
  const { mutateAsync: executeAsync } = executeMutation;
  const { run: runToggle } = toggleLock;

  const handleToggle = useCallback((job: ProactiveJob, enabled: boolean) => {
    // 끄기는 끄기 전용 API(읽기 권한)로 — 쓰기 권한을 잃은 작성자도 자기 작업을 끌 수 있어야 한다(WD-192).
    // 켜기는 자동 실행을 늘리므로 여전히 쓰기 권한이 필요한 PUT 으로만 한다.
    // mutate 콜백은 마지막 호출에만 불리므로 행마다 자기 결과를 받도록 mutateAsync 를 쓴다(WD-511).
    // 떠난 뒤에는 어느 작업인지 알 수 없어 문구에 이름을 붙인다 (WD-1904)
    const stillHere = markHere();
    runToggle(job.id, enabled, () =>
      (!enabled
        ? disableAsync(job.id)
        : updateAsync({ id: job.id, data: { enabled } })
      ).then(
        () => toast.success(`${stillHere() ? '' : `「${job.name}」 `}작업이 ${enabled ? '활성화' : '비활성화'}되었습니다.`),
        // 서버 사유(권한 없음 403 등)가 있으면 그대로 보여 준다(WD-511 리뷰) — 다른 행 동작(복제·실행)과 같은 처리
        (err) => notifyActionFailure(err, job.name, '상태 변경에 실패했습니다.', !stillHere()),
      ),
    );
  }, [runToggle, disableAsync, updateAsync, markHere]);

  // 「복제」·「지금 실행」은 화면을 떠난 뒤에도 결과를 알려야 해 mutate 의 콜백(언마운트되면 불리지 않는다)이 아니라
  // mutateAsync 를 기다린다. 떠남 = 이 목록이 언마운트됐거나, 누를 때와 주소가 다르거나, 다른 탭에 가려졌다 (WD-1904)
  const handleClone = useCallback(async (e: React.MouseEvent, job: ProactiveJob) => {
    e.stopPropagation();
    // 주기 없는 작업은 서버가 400 으로 거절하므로 요청 전에 이유를 알리고, 「편집」으로 원본 상세를 편집 모드로 연다(WD-1026)
    const blockedReason = cloneBlockedReason(job);
    if (blockedReason) {
      toast.error(blockedReason, {
        // 연타해도 같은 토스트를 갱신해 겹겹이 쌓이지 않게 한다
        id: `clone-blocked-${job.id}`,
        action: {
          label: '편집',
          onClick: () => openJobTab(job.id, 'overview', { startEditing: true }),
        },
      });
      return;
    }
    const stillHere = markHere();
    // try 에는 요청만 둔다 — 성공 뒤 알림·이동의 예외가 복제 실패로 읽히지 않게
    let created;
    try {
      created = await cloneAsync(job);
    } catch (err) {
      notifyActionFailure(err, job.name, '작업 복제에 실패했습니다.', !stillHere());
      return;
    }
    toast.success(cloneSuccessMessage(created.name));
    // 떠났으면 복사본으로 끌고 가지 않는다 — 거기서 쓰던 값이 사라진다
    if (stillHere()) navigate(`/ai-insights/jobs/${created.id}?tab=overview`);
  }, [navigate, openJobTab, cloneAsync, markHere]);

  const handleExecute = useCallback(async (e: React.MouseEvent, job: ProactiveJob) => {
    e.stopPropagation();
    const stillHere = markHere();
    // 「결과 보기」·「실행 이력」 공통
    const openExecutions = () => openJobTab(job.id, 'executions');
    try {
      await executeAsync(job.id);
    } catch (err) {
      const away = !stillHere();
      // 이미 실행 중(409)은 실패가 아니라 진행 중 안내다(WD-368) — 그 밖의 오류는 서버 안내를 보인다, 상세 화면과 같게
      if (isJobAlreadyRunning(err)) {
        notifyJobAlreadyRunning(err, job.name, away, openExecutions);
        return;
      }
      notifyActionFailure(err, job.name, '실행에 실패했습니다.', away);
      return;
    }
    // 떠났어도 그대로 알린다 — 문구에 이미 작업 이름이 있다
    toast.success(`"${job.name}" 실행이 시작되었습니다.`, {
      action: { label: '결과 보기', onClick: openExecutions },
    });
  }, [openJobTab, executeAsync, markHere]);

  // 조회 권한이 없으면(403) 「잠시 후 다시 시도」는 거짓 안내다 — 다시 시도해도 같으므로 권한 안내만 보인다 (WD-137).
  // 오류 분기보다 먼저 봐야 하고, early return 이라 쓰기 안내(readonlyNotice)도 함께 뜨지 않는다.
  // 보이는 행이 있으면 배경 재조회가 403 이어도 그 목록을 유지하고(이 조기 반환은 못 온다), 캐시된 빈 목록 위 403 은 이 권한 안내로 떨어진다(WD-1250 리뷰·WD-1422)
  if (loadFailed && isForbiddenError(error)) {
    return <ProactiveReadForbiddenNotice subject="스마트 작업" testId="jobs-forbidden" focusOnMountIfDroppedRef={retryPressedRef} />;
  }

  // 연결 대기 중에는 빈 화면(첫 작업 만들기 CTA 포함)으로 떨어지지 않고 아래 표의 대기 행으로 그린다(WD-971)
  // 보이는 행 없는 첫 조회 실패(캐시된 빈 목록 포함)는 빈 상태가 아니라 아래 표 안 실패 행으로 그린다(WD-1250·WD-1422)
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

      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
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
              // 보이는 행이 있는 재조회 실패는 이 분기를 지나 그대로 두고, 보이는 행 없는 실패만 여기로 온다(WD-1422). 403 은 위에서 권한 안내로 조기 반환한다.
              <TableErrorRow
                colSpan={6}
                {...listLoadErrorProps(error, '스마트 작업')}
                // 4xx·사용자 전환 오류는 다시 해도 같은 결과라 「다시 시도」를 두지 않는다(isRetryableLoadError)
                action={isRetryableLoadError(error) ? retryAction : undefined}
              />
            ) : jobs.length > 0 ? (
              jobs.slice(0, visibleCount).map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  now={now}
                  canWrite={canWrite}
                  requestedEnabled={toggleLock.requestedValue(job.id)}
                  cloneDisabled={cloneMutation.isPending || cloningIds.includes(job.id) || deletingIds.includes(job.id)}
                  executeDisabled={executeMutation.isPending || executingIds.includes(job.id) || deletingIds.includes(job.id)}
                  onToggle={handleToggle}
                  onClone={handleClone}
                  onExecute={handleExecute}
                />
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
