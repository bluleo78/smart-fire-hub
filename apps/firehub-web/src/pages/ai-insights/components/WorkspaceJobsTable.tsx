import { memo, type RefCallback, useCallback, useRef } from 'react';
import { toast } from 'sonner';

import type { ProactiveJobAdminSummary } from '@/api/proactive';
import { PendingButton } from '@/components/PendingButton';
import { Badge } from '@/components/ui/badge';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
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
import { LIST_SYNC_INTERVAL_MS } from '@/hooks/queries/listSync';
import {
  useAdminDeleteProactiveJob,
  useAdminDisableProactiveJob,
  useAdminDisablingProactiveJobIds,
  useDeletingProactiveJobIds,
  useWorkspaceProactiveJobs,
} from '@/hooks/queries/useProactiveMessages';
import { useJobToggleLock } from '@/hooks/useJobToggleLock';
import { hasVisibleRows, useListRetryFocus } from '@/hooks/useListRetryFocus';
import { useMinuteNow } from '@/hooks/useNowMs';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useProgressiveReveal } from '@/hooks/useProgressiveReveal';
import { isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { parseUtcDate } from '@/lib/formatters';
import { formatNextRunShortWithZone } from '@/lib/next-run';

import { notifyActionFailure } from '../job-action-toast';
import { useStillOnTab } from '../useStillOnTab';
import { OwnerIneligibleBadge } from './OwnerIneligibleBadge';

/** 마지막 실행 상태 → 화면 문구. 관리자 목록은 오류 문구를 받지 않으므로(작업 내용 보호) 상태만 보인다. */
const LAST_STATUS_LABELS: Record<NonNullable<ProactiveJobAdminSummary['lastExecutionStatus']>, string> = {
  RUNNING: '실행 중',
  COMPLETED: '성공',
  FAILED: '실패',
};

/**
 * 표 한 행 (WD-1401).
 * 120행을 25행씩 나눠 공개하는 동안 부모가 다시 그려져도(공개 단계마다, 1분 시계 등) 이미 그린 행은 props 가 같으면 건너뛰도록
 * memo 로 묶는다. 삭제 확인 대화의 열림 상태가 이 컴포넌트 안에 있어 memo 로 빼도 유지된다.
 */
export const WorkspaceJobRow = memo(function WorkspaceJobRow({
  job,
  now,
  disablePending,
  deletePending,
  onDisable,
  onDelete,
  actionButtonRef,
}: {
  job: ProactiveJobAdminSummary;
  /** 1분마다 바뀌는 지금 시각 — useMinuteNow 가 같은 분 안에서 같은 참조를 주는 Date 라 memo 가 유지된다 */
  now: Date;
  disablePending: boolean;
  deletePending: boolean;
  onDisable: (job: ProactiveJobAdminSummary) => void;
  onDelete: (job: ProactiveJobAdminSummary) => void;
  /** 「끄기」·「삭제」가 사라지며 초점을 잃으면 표로 옮기는 ref — 참조가 고정돼 memo 를 깨지 않는다 (WD-1925) */
  actionButtonRef: RefCallback<HTMLButtonElement>;
}) {
  const rowRef = useRef<HTMLTableRowElement>(null);
  // 삭제 응답이 빠르면 확인 창이 닫히기 전에 행이 창째로 사라져, 버튼의 actionButtonRef 가 아니라 창의 복귀(restoreFocusRef)가 초점을 옮긴다 (WD-1925)
  const tableRef = useRef<HTMLTableElement>(null);
  const confirmDelete = () => {
    // 행이 사라진 뒤에는 표를 찾을 수 없어 확정할 때 잡아 둔다. 표는 평소 초점을 받지 못하므로 받을 수 있게 하고,
    // 표를 마우스로 누르면 useListRetryFocus 가 다시 뗀다
    tableRef.current = rowRef.current?.closest('table') ?? null;
    tableRef.current?.setAttribute('tabindex', '-1');
    onDelete(job);
  };
  return (
    <TableRow ref={rowRef} data-testid={`workspace-job-${job.id}`}>
      {/* 긴 작업명이 칸을 늘려 활성·끄기 칸을 화면 밖으로 밀지 않도록 셀 폭을 따라 말줄임한다 —
          전체 이름은 title 툴팁으로 본다 (WD-558, 내 작업 목록과 같은 패턴) */}
      <TableCell className="font-medium max-w-0 min-w-[180px]">
        <div className="truncate" title={job.name}>
          {job.name}
        </div>
      </TableCell>
      <TableCell className="text-sm">{job.ownerName ?? '-'}</TableCell>
      <TableCell>
        {job.ownerEligible ? (
          <span className="text-sm text-muted-foreground">정상</span>
        ) : (
          <OwnerIneligibleBadge
            reason={job.ownerIneligibleReason}
            variant="badge"
            testId={`workspace-job-${job.id}-ineligible`}
          />
        )}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {job.lastExecutionStatus ? LAST_STATUS_LABELS[job.lastExecutionStatus] : '-'}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {/* nextExecuteAt 은 타임존 표기 없는 UTC 벽시계다 — 내 작업 목록과 같은 해석을 쓴다 (#348).
            WD-1092: 시각 뒤에 작업 시간대 이름표(KST 등)를 붙여 다른 시간대 작업과 헷갈리지 않게 하고,
            Intl 이 거부하는 시간대 값이 와도 표 전체가 깨지지 않도록 공용 포매터(브라우저 시간대로 대체)를 쓴다 */}
        {job.enabled && job.nextExecuteAt
          ? formatNextRunShortWithZone(parseUtcDate(job.nextExecuteAt), job.timezone ?? 'Asia/Seoul', now)
          : '-'}
      </TableCell>
      <TableCell>
        <Badge variant={job.enabled ? 'default' : 'secondary'}>
          {job.enabled ? '활성' : '비활성'}
        </Badge>
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-1">
          {/* 잠금은 disabled 가 아니라 aria-disabled — 누른 버튼의 초점이 body 로 떨어지지 않게 (WD-1925) */}
          {job.enabled && (
            <PendingButton
              ref={actionButtonRef}
              size="sm"
              variant="outline"
              aria-label={`${job.name} 끄기`}
              onClick={() => onDisable(job)}
              pending={disablePending}
            >
              끄기
            </PendingButton>
          )}
          <DeleteConfirmDialog
            entityName="스마트 작업"
            itemName={job.name}
            extraDetail={job.ownerName ? `작성자: ${job.ownerName}` : undefined}
            onConfirm={confirmDelete}
            restoreFocusRef={tableRef}
            trigger={
              <PendingButton
                ref={actionButtonRef}
                size="sm"
                variant="ghost"
                className="text-destructive"
                aria-label={`${job.name} 삭제`}
                pending={deletePending}
              >
                삭제
              </PendingButton>
            }
          />
        </div>
      </TableCell>
    </TableRow>
  );
});

/**
 * WorkspaceJobsTable — 워크스페이스 전체 스마트 작업 (WD-192, proactive:admin 전용).
 *
 * 작성자가 정지·제거되거나 쓰기 권한을 잃은 작업은 「활성」인 채 실행 때마다 건너뛰는데, 그 작성자는 로그인도 못 할 수 있어 아무도
 * 정리할 수 없었다. 관리자는 여기서 남의 작업을 끄거나 삭제만 할 수 있다.
 * - 서버가 최소 정보(이름·작성자·활성·실행 자격·다음 실행·마지막 실행 상태)만 준다 — 프롬프트·설정·수신자·리포트는 없다.
 * - 행을 눌러 상세로 가지 않는다 — 남의 작업 상세는 서버가 404 로 막는다(열람·편집·켜기·지금 실행 불가).
 * - 켜기는 없다 — 자격 없는 사람이 남의 이름으로 자동 실행을 늘리면 안 된다.
 */
export function WorkspaceJobsTable({ active = true }: { active?: boolean } = {}) {
  // 보이는 탭일 때만 60초마다 다시 조회한다(WD-1608) — 관리자 탭은 forceMount 라 숨겨도 마운트돼 있어 active 로 가른다
  const { data: jobsData, isLoading, isPending, isFetching, isError, error, errorUpdatedAt, isPaused, refetch } = useWorkspaceProactiveJobs({
    refetchInterval: active ? LIST_SYNC_INTERVAL_MS : undefined,
  });
  const jobs = jobsData ?? [];
  // 120행을 한 번에 그리면 긴 작업이 생겨 25행씩 나눠 공개한다 (WD-1401, 내 작업 목록 WD-1298 과 같은 훅)
  const { visibleCount } = useProgressiveReveal(jobs.length);
  // 행이 있으면 1분마다 「지남」을 다시 판정한다(WD-1167)
  // 숨긴 동안에도 분 타이머·점진 공개는 그대로 둔다(WD-1401) — 타이머는 1분에 한 번이라 비용이 작고, 끄면 다시 보일 때
  // 즉시 갱신된 새 Date 로 memo 행 전부가 다시 그려져 탭 복귀가 느려진다. 점진 공개는 몇 묶음 뒤 스스로 멈추는 일회성이다.
  // 60초 동기화는 active 일 때만 돌아 숨긴 동안은 끌 것이 없다(WD-1608).
  const now = useMinuteNow(jobs.length > 0);
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 「스마트 작업이 없습니다」 대신 연결 대기로 그린다(WD-971)
  const { waiting, offline } = useOfflinePaused({ data: jobsData, isPaused });
  // 보던 행을 둔 채 재조회가 실패하면 「내 작업」 목록처럼 표 위 배너로 알린다 — 배너의 「다시 시도」와 초점은 훅이 맡는다 (WD-1918)
  // 보이는 행이 없는 실패는 표 안 실패 행의 「다시 시도」(retryAction)로 다시 조회한다 (WD-1925)
  // 「끄기」는 성공하면 버튼이, 「삭제」는 행이 사라지므로 tableActionRef 로 초점을 표에 남긴다 (WD-1925)
  const { tableProps, retryAction, staleBanner, tableActionRef } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    data: jobsData,
    error,
    errorUpdatedAt,
    refetch,
  });
  const disableMutation = useAdminDisableProactiveJob();
  const deleteMutation = useAdminDeleteProactiveJob();
  // 상세에서 보냈거나 이 표를 떠나기 전에 보낸 삭제가 진행 중인 작업 — 위 mutation 의 isPending 은 모른다 (WD-1918).
  // 행(memo)에는 배열이 아니라 행별 boolean 을 넘긴다
  const deletingIds = useDeletingProactiveJobIds();
  // 끄기도 같다 — 떠났다 돌아온 표에서 같은 작업을 또 끄면 같은 알림이 두 번 뜬다 (WD-1918)
  const disablingIds = useAdminDisablingProactiveJobIds();

  // 늦게 온 응답이 이 표를 떠난 뒤인지 판정한다 — 「내 작업」 탭에 가려진 것도 떠남이다 (WD-1918)
  const markHere = useStillOnTab(active);

  // 행(memo)에 넘기는 콜백은 참조를 고정한다 — mutateAsync 는 TanStack Query 가, markHere·runToggle 은 훅이 안정 참조로 준다 (WD-1401)
  const disableAsync = disableMutation.mutateAsync;
  const deleteAsync = deleteMutation.mutateAsync;
  // 「끄기」의 aria-disabled 는 다시 그려진 뒤에야 누름을 막는다 — 같은 틱의 두 번째 누름은 「내 작업」 스위치와 같은 잠금이 막는다 (WD-1925)
  const { run: runToggle } = useJobToggleLock();
  // 화면을 떠난 뒤에도 결과를 알려야 해 mutate 의 콜백(언마운트되면 불리지 않는다)이 아니라 mutateAsync 를 기다린다 (WD-1918).
  // try 에는 요청만 둔다 — 성공 알림의 예외가 요청 실패로 읽히지 않게
  const handleDisable = useCallback(
    (job: ProactiveJobAdminSummary) =>
      runToggle(job.id, false, async () => {
        const stillHere = markHere();
        try {
          await disableAsync(job.id);
        } catch (err) {
          notifyActionFailure(err, job.name, '작업을 끄지 못했습니다.', !stillHere());
          return;
        }
        toast.success(`"${job.name}" 작업을 껐습니다.`);
      }),
    [disableAsync, markHere, runToggle],
  );

  const handleDelete = useCallback(
    async (job: ProactiveJobAdminSummary) => {
      const stillHere = markHere();
      try {
        await deleteAsync(job.id);
      } catch (err) {
        notifyActionFailure(err, job.name, '작업 삭제에 실패했습니다.', !stillHere());
        return;
      }
      toast.success(`"${job.name}" 작업을 삭제했습니다.`);
    },
    [deleteAsync, markHere],
  );

  // 보이는 행 없이 조회가 실패했는가(빈 목록 캐시 위 재조회 실패 포함) — 빈 상태가 아니라 표 안 실패 행으로 그린다 (WD-1925).
  // 보이는 행이 있으면 재조회가 실패해도 표를 그대로 둔다 — 한 번의 실패로 보던 목록과 열린 삭제 확인 창이 사라지지 않게 (WD-1918).
  // 별도 오류 화면으로 조기 반환하지 않아 표가 늘 마운트돼 있고, 「다시 시도」를 누른 초점이 표로 옮겨 갈 수 있다
  const loadFailed = isError && !hasVisibleRows(jobsData);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        워크스페이스의 모든 스마트 작업입니다. 다른 사람의 작업은 끄거나 삭제만 할 수 있습니다.
      </p>
      {staleBanner}
      <div className="rounded-md border">
        <Table aria-label="워크스페이스 전체 스마트 작업" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>작업명</TableHead>
              <TableHead>작성자</TableHead>
              <TableHead>실행 자격</TableHead>
              {/* WD-1362: 시간 열은 내 작업 표(JobList)와 같은 과거 → 미래 순(마지막 실행 → 다음 실행)이다 — 두 표를 오가며 같은 열을 같은 방식으로 읽게 한다. */}
              <TableHead>마지막 실행</TableHead>
              <TableHead>다음 실행</TableHead>
              <TableHead>활성</TableHead>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[140px]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || waiting ? (
              <TableSkeletonRows columns={7} rows={5} />
            ) : offline ? (
              <TableEmptyRow colSpan={7} message={offlineListMessage('워크스페이스 스마트 작업')} />
            ) : loadFailed ? (
              <TableErrorRow
                colSpan={7}
                {...listLoadErrorProps(error, '워크스페이스 스마트 작업')}
                // 403·그 밖의 다시 해도 같은 4xx 에는 「다시 시도」를 두지 않는다 (WD-1925)
                action={isRetryableLoadError(error) ? retryAction : undefined}
              />
            ) : jobs.length > 0 ? (
              jobs.slice(0, visibleCount).map((job) => (
                <WorkspaceJobRow
                  key={job.id}
                  job={job}
                  now={now}
                  // 끄는 중인 그 행만 잠근다 — disableMutation.isPending 을 더하면 다른 행의 누름까지 안내 없이 무시된다 (WD-1925)
                  disablePending={disablingIds.includes(job.id) || deletingIds.includes(job.id)}
                  deletePending={deleteMutation.isPending || deletingIds.includes(job.id)}
                  onDisable={handleDisable}
                  onDelete={handleDelete}
                  actionButtonRef={tableActionRef}
                />
              ))
            ) : (
              <TableEmptyRow colSpan={7} message="워크스페이스에 스마트 작업이 없습니다." />
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
