import { Download, FileText, Zap } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { PendingButton } from '@/components/PendingButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadMoreFailure, LoadMoreOfflineNotice } from '@/components/ui/load-more-failure';
import { SecurityLevelBadge } from '@/components/ui/SecurityLevelBadge';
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
import { useCanWriteProactive,useProactiveJobs, useReports } from '@/hooks/queries/useProactiveMessages';
import { useListPositionKey, useListScrollRestoration } from '@/hooks/useListPosition';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { useLoadMoreAnnounce } from '@/hooks/useLoadMoreAnnounce';
import { useLoadMoreLimit } from '@/hooks/useLoadMoreLimit';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { downloadReportPdf } from '@/hooks/useReportActions';
import { isForbiddenError, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { timeAgo } from '@/lib/formatters';
import { formatInstantInZone } from '@/lib/next-run';
import { rowClickProps } from '@/lib/row-click';

import { ProactiveReadForbiddenNotice } from '../components/ProactiveReadForbiddenNotice';

/** 행의 고유 id — 훅 의존성이라 렌더마다 새로 만들지 않게 모듈 상수로 둔다 */
const getReportExecutionId = (r: { executionId: number }) => r.executionId;

/** 행마다 리포트 뷰어 링크가 하나뿐이라 링크 주소의 실행 id 로 첫 새 행을 찾는다 */
const findReportRowLink = (tbody: HTMLElement, id: number) =>
  tbody.querySelector<HTMLElement>(`a[href$="/executions/${id}/report"]`);

/**
 * 생성된 리포트 목록 탭.
 *
 * 스마트 작업을 거치지 않고 리포트를 바로 찾을 수 있게 잡 횡단으로 나열한다.
 * 행 전체가 리포트 뷰어로 가는 마우스 클릭 타겟이고, 키보드로는 제목 링크로 연다(WD-335).
 * 잡 이름은 링크가 아닌 배지로만 표시한다 — 행 안에 목적지가 다른 링크가 둘이면 키보드 순회·스크린리더에서 모호해진다.
 */
export default function ReportListTab() {
  const navigate = useNavigate();
  // 리포트를 보고 「뒤로」 오면 불러온 건수와 표 스크롤을 되살린다 — 기록 칸별 키라 다른 화면에서 메뉴로 들어오면 처음부터다 (WD-2060)
  const positionKey = useListPositionKey('reports');
  const { limit, loadMore, pending, failed, failure, settle } = useLoadMoreLimit({ restoreKey: positionKey });
  // 머무는 동안 60초마다 다시 조회해 다른 세션이 만든 리포트를 반영한다 — 옵션이 없으면 마운트 때 한 번만 받아 옛 목록이 남는다(WD-1609)
  const {
    data: reportsData,
    isLoading,
    isPending,
    isFetching,
    isPaused,
    isError,
    isSuccess,
    isPlaceholderData,
    error,
    errorUpdatedAt,
    refetch,
  } = useReports({ limit, offset: 0 }, { refetchInterval: LIST_SYNC_INTERVAL_MS });
  const reports = reportsData ?? [];
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 「리포트가 없습니다」 대신 연결 대기로 그린다(WD-971)
  const { waiting, offline } = useOfflinePaused({ data: reportsData, isPaused });
  // 「더 보기」 조회가 실패하면 렌더 중에 limit 을 마지막 성공 값으로 되돌려 보던 목록을 남긴다(WD-956) — 오류 렌더가 그려지지 않는다.
  // 낡은 캐시로 먼저 보인 새 limit 은 재조회(isFetching)가 끝나기 전·오프라인으로 멈춘(isPaused) 동안 성공으로 세지 않는다 —
  // 세면 이어진 재조회 실패가 묻히고, 오류 캐시를 다시 열 때 요청이 나가기도 전에 20건으로 접힌다 (WD-1037, 실행 이력 WD-1019 과 같다).
  const refetchPending = isFetching || isPaused;
  // 돌려받는 값 — 확정 전 재조회 중이면 「더 보기」를 잠근다 (WD-1037 리뷰)
  const settleLocked = settle({ isError, isSuccess, isPlaceholderData, refetchPending, error });

  // 「더 보기」·「다시 시도」 응답 뒤 알림·초점 옮기기와 그 응답의 끝 판정은 공용 훅이 맡는다(WD-1032, 실행 이력과 같은 규칙).
  // 「더 보기」 응답 기다림 — 자리표시 데이터로 기다리거나 낡은 캐시 재조회가 확정되지 않음(settle).
  // 버튼 보임·잠금과 오프라인 안내(WD-1035)가 같은 값을 본다. 행이 limit 보다 적어도 기다리는 동안은 버튼을 남겨 초점을 지킨다 (WD-1032).
  const loadMoreLocked = isPlaceholderData || settleLocked;

  const { handleLoadMore, tableWrapRef, bottomRef, statusRef } = useLoadMoreAnnounce({
    items: reports,
    getId: getReportExecutionId,
    limit,
    failed,
    pending,
    isSuccess,
    isPlaceholderData,
    refetchPending,
    loadMore,
    noun: '리포트',
    noneMessage: '더 불러올 리포트가 없습니다.',
    findRowTarget: findReportRowLink,
  });
  // 조회 실패를 빈 목록으로 그리지 않는다 (WD-137) — 403 이면 권한 안내, 그 밖은 불러오기 실패 안내.
  const isForbidden = isError && isForbiddenError(error);
  // 이 기록 칸의 행이 그려진 뒤 표 상자의 스크롤을 되살린다 — 자리표시 행은 앞 건수라 짧아 기다린다.
  // 권한 안내로 빠진 동안은 표가 없다 — 다시 그려진 표를 새로 잇도록 함께 본다 (WD-2060)
  useListScrollRestoration(tableWrapRef, positionKey, !isForbidden && reports.length > 0 && !isPlaceholderData);
  // 「다시 시도」 포커스(WD-1347): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다.
  // 훅이라 403 조기 반환보다 앞에서 부른다. 403 은 권한 안내로 빠지므로 버튼이 없다.
  const { tableProps, retryAction, staleBanner } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    data: reportsData,
    error,
    errorUpdatedAt,
    refetch,
  });
  // 빈 상태를 "잡이 없음" / "잡은 있으나 리포트 없음" 으로 가르기 위해 잡 목록도 본다.
  // 리포트가 하나라도 있거나 조회가 실패했으면(빈 상태를 그리지 않으므로) 이 분기 자체가 필요 없어 요청을 내지 않는다.
  const { data: jobs = [] } = useProactiveJobs({ enabled: !isLoading && !waiting && !offline && !isError && reports.length === 0 });
  // 작업 생성은 서버가 proactive:write 로 막는다 — 권한이 없으면 눌러도 403 인 「스마트 작업 만들기」 CTA 를 숨긴다(WD-133).
  // permissionsKnown 이 거짓(권한 모름)이면 「권한이 없습니다」 설명을 비운다 — 쓰기 권한자에게 틀린 안내가 낭독되지 않게(WD-1587, WD-1586 리뷰와 같다).
  const { canWrite, permissionsKnown } = useCanWriteProactive();

  // 빈 상태는 두 갈래다 — 잡이 없는 사용자에게 "리포트가 없다"고만 하면 다음 행동을 알 수 없다
  const hasNoJobs = jobs.length === 0;
  // 첫 사용 빈 상태는 다른 목록과 같은 아이콘·제목·설명·버튼 4요소로 맞춘다(WD-1587) — 제목은 상황, 설명은 다음 행동·버튼이 없는 이유.
  const emptyMessage = hasNoJobs ? '생성된 리포트가 없습니다.' : '아직 생성된 리포트가 없습니다.';
  let emptyDescription: string | undefined;
  if (!hasNoJobs) emptyDescription = '스마트 작업이 실행되면 생성된 리포트가 여기에 쌓입니다.';
  else if (canWrite) emptyDescription = '스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.';
  else if (permissionsKnown) emptyDescription = '스마트 작업 만들기 권한이 없습니다.';
  // 잡이 없는데 만들 권한도 없으면 이어갈 행동이 없으므로 CTA 를 두지 않는다(안내 문구만 남긴다).
  const emptyAction = hasNoJobs ? (
    canWrite ? (
      <Button size="sm" onClick={() => navigate('/ai-insights/jobs/new')}>
        스마트 작업 만들기
      </Button>
    ) : undefined
  ) : (
    <Button variant="outline" size="sm" onClick={() => navigate('/ai-insights/jobs')}>
      스마트 작업 보기
    </Button>
  );

  // 조회 권한이 없으면 표·빈 상태·「스마트 작업 만들기」 CTA 대신 권한 안내만 보인다 — 다시 시도해도 같다.
  if (isForbidden) {
    return <ProactiveReadForbiddenNotice subject="리포트" testId="reports-forbidden" />;
  }

  return (
    // 높이를 뷰포트에 고정하지 않는다 — 리포트가 몇 건뿐일 때 거대한 빈 상자가 남는다.
    // 대신 최대 높이만 제한해 목록이 길어지면 내부 스크롤이 생기게 한다.
    <div className="flex flex-col">
      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {/* 이 래퍼는 flex-col 이고 간격 클래스가 없어 배너 아래 여백을 직접 둔다 */}
      {staleBanner && <div className="mb-4">{staleBanner}</div>}
      <div ref={tableWrapRef} className="max-h-[calc(100vh-280px)] overflow-auto border rounded-md">
        <Table {...tableProps}>
          <TableHeader>
            <TableRow>
              {/* 제목 칸에 최소 폭을 둔다 — 없으면 좁은 화면에서 고정 폭 칸들에 밀려 40px 로 줄어 제목이 0px 이 됐다(WD-334).
                  넘치는 폭은 바깥 상자의 가로 스크롤로 본다. */}
              <TableHead className="min-w-[180px]">제목</TableHead>
              <TableHead className="w-[200px]">스마트 작업</TableHead>
              <TableHead className="w-[240px]">생성일</TableHead>
              {/* 아이콘 버튼 2개(각 h-8 + gap) 가 잘리지 않도록 고정 폭을 준다 —
                  퍼센트 폭은 제목 컬럼에 밀려 액션이 화면 밖으로 나간다 */}
              <TableHead className="w-[96px] text-center">액션</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || waiting ? (
              <TableSkeletonRows columns={4} rows={5} />
            ) : offline ? (
              <TableEmptyRow colSpan={4} message={offlineListMessage('리포트')} />
            ) : reports.length > 0 ? (
              reports.map((report) => (
                <TableRow
                  key={report.executionId}
                  className="cursor-pointer hover:bg-muted/50"
                  // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
                  {...rowClickProps(
                    `/ai-insights/jobs/${report.jobId}/executions/${report.executionId}/report`,
                    navigate,
                  )}
                >
                  {/* 제목 셀은 유동 폭 — 픽셀 고정 대신 셀 폭을 따라 truncate 되게 한다 */}
                  <TableCell className="max-w-0 min-w-[180px]">
                    <div className="flex items-center gap-2 min-w-0">
                      {/* 키보드 접근성(WD-335): 행 클릭은 마우스로만 열리므로 제목을 뷰어 링크로 둔다 — Tab 으로 닿고 Enter 로 열린다.
                          행에 role="button" 을 주면 표의 행·칸 의미가 사라져 링크로 한다(WD-286 역할 목록과 같음).
                          클릭은 행 onClick 과 겹쳐 두 번 이동하지 않게 번지지 않게 막는다. */}
                      <Link
                        to={`/ai-insights/jobs/${report.jobId}/executions/${report.executionId}/report`}
                        className="text-sm font-medium truncate min-w-0 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {report.title}
                      </Link>
                      {/* 리포트 등급 배지(WD-198) — 열 수 없는 등급이면 서버가 요약을 비워 보낸다.
                          목록 칸이라 말줄임 + title(WD-658), 상한은 데이터셋 목록과 같게 둬 제목 폭을 남긴다(shrink-0: 제목이 먼저 줄어듦, WD-864) */}
                      {report.securityLevel && (
                        <SecurityLevelBadge level={report.securityLevel} truncate className="shrink-0 max-w-[5.25rem]" />
                      )}
                    </div>
                    {report.summary && (
                      <div className="text-xs text-muted-foreground truncate">{report.summary}</div>
                    )}
                  </TableCell>
                  {/* 작업명 배지는 칸 폭(헤더 200px)에서 말줄임한다 — 공백 없는 긴 작업명(최대 200자)이
                      칸을 늘려 생성일·액션 칸을 화면 밖으로 밀지 않게 한다. 전체 이름은 title 툴팁으로 본다 (WD-558) */}
                  <TableCell className="max-w-[200px]">
                    <Badge variant="outline" className="text-xs max-w-full" title={report.jobName}>
                      <span className="truncate">{report.jobName}</span>
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    {/* 행의 작업 시간대+약어로 보인다 — 브라우저 시간대면 UTC 브라우저에서 날짜가 어긋난다(WD-1101) */}
                    {formatInstantInZone(report.completedAt, report.jobTimezone)} ({timeAgo(report.completedAt)})
                  </TableCell>
                  <TableCell className="text-center">
                    {/* hover-only로 숨기지 않는다 — 터치·키보드에서 접근 불가가 된다 */}
                    <div className="flex justify-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="PDF 다운로드"
                        onClick={(e) => {
                          e.stopPropagation();
                          void downloadReportPdf(report.jobId, report.executionId);
                        }}
                      >
                        <Download className="h-4 w-4" />
                      </Button>
                      {/* 잡 이름을 링크로 만들지 않는 대신, 잡으로 가는 경로를 액션으로 제공한다 */}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="스마트 작업 보기"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/ai-insights/jobs/${report.jobId}`);
                        }}
                      >
                        <Zap className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            ) : isError ? (
              // 같은 키 재조회 실패면 이전 행이 남아 위 분기가 그대로 그린다. 「더 보기」(키가 바뀜) 실패는 보던 limit 으로 되돌려 이 갈래로 오지 않고 아래 「다시 시도」 안내로 알린다.
              // WD-1347: 고정 문장 대신 서버 사유를 보이고, 일시 오류(5xx·네트워크)일 때만 「다시 시도」를 둔다.
              // 4xx·사용자 전환 오류는 다시 해도 같은 결과라 버튼을 두지 않는다(isRetryableLoadError). 403 은 위에서 권한 안내로 빠진다.
              <TableErrorRow
                colSpan={4}
                className="py-12"
                {...listLoadErrorProps(error, '리포트')}
                action={isRetryableLoadError(error) ? retryAction : undefined}
              />
            ) : (
              <TableEmptyRow colSpan={4} message={emptyMessage} description={emptyDescription} icon={FileText} emptyAction={emptyAction} />
            )}
          </TableBody>
        </Table>
      </div>

      <div ref={bottomRef}>
        {failure ? (
          <LoadMoreFailure error={failure.error} noun="리포트" announceKey={failure.count} onRetry={handleLoadMore} pending={pending} />
        ) : (
          // 응답 대기 중(자리표시·낡은 캐시 재조회)에도 버튼을 남기고 잠그기만 한다 — 사라지면 키보드 초점이 body 로 떨어진다(WD-1016·WD-1032).
          // 행이 limit 보다 적어도 재조회가 확정될 때까지 남긴다 — 실행 이력(WD-1038)과 같은 규칙이다.
          // loadMoreLocked 에 isPlaceholderData 가 들어 있어 이를 「더 보기 로딩 중」으로 읽는 것은 이 탭에서 키를 바꾸는 입력이 limit 뿐이기 때문이다 — 필터 등이 생기면 다시 검토한다.
          (reports.length >= limit || loadMoreLocked) && (
            <div className="py-2 flex justify-center">
              {/* 낡은 캐시로 먼저 보인 새 limit 의 재조회가 끝나기 전에도 잠근다 — 확정 전에 다시 누른 뒤 실패하면 보던 40건이 아니라 20건으로 접힌다 (WD-1037 리뷰, 실행 이력 WD-1019 와 같다) */}
              <PendingButton variant="ghost" size="sm" pending={loadMoreLocked} onClick={handleLoadMore}>
                더 보기
              </PendingButton>
            </div>
          )
        )}
        {/* 「더 보기」 기다림이 오프라인으로 멈추면 연결 대기 안내 (WD-1035·WD-1037) —
            자리표시(isPlaceholderData)만 보면 낡은 캐시로 보인 채 재조회가 오프라인으로 멈춘 동안 안내가 없어,
            버튼 잠금과 같은 loadMoreLocked 를 본다 (WD-1032, 실행 이력 WD-1035 리뷰·WD-1038 과 같다) */}
        <LoadMoreOfflineNotice waiting={loadMoreLocked} isPaused={isPaused} label="리포트" />
      </div>
      {/* 「더 보기」 결과 알림 — 문구가 바뀔 때 읽히도록 늘 그려 둔다 (WD-1032) */}
      <p ref={statusRef} role="status" className="sr-only" data-testid="reports-load-status" />
    </div>
  );
}
