/**
 * ReportModal — AI 챗/알림에서 리포트를 빠르게 확인하는 모달.
 *
 * shadcn Dialog 기반. 현재 화면 위에 오버레이로 표시하여
 * 페이지 이동 없이 리포트를 확인할 수 있다.
 * 하단에 "실행 상세 보기" 링크로 상세 페이지 진입 가능.
 */

import { ExternalLink, FileDown, Loader2, Printer, XIcon } from 'lucide-react';
import { useCallback, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import { Link } from 'react-router-dom';
import remarkGfm from 'remark-gfm';

import ReportIframe from '@/components/ai/ReportIframe';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RestrictedNotice } from '@/components/ui/restricted-notice';
import { useExecution, useExecutionHtml } from '@/hooks/queries/useProactiveMessages';
import { useGuardedNavigate } from '@/hooks/useGuardedNavigate';
import { useReportActions } from '@/hooks/useReportActions';
import { REPORT_LEVEL_BLOCKED_MESSAGE } from '@/lib/api-error';
import { getExecutionDisplayStatus } from '@/lib/error-classifier';
import { getStatusBadgeVariant, getStatusLabel, timeAgo } from '@/lib/formatters';
import { getSections, reportBodyState } from '@/lib/proactive-utils';
import { ProactiveReadForbiddenNotice } from '@/pages/ai-insights/components/ProactiveReadForbiddenNotice';

import { useAI } from './AIProvider';

/** ReactMarkdown remark 플러그인 — GFM(테이블, 취소선 등) 지원 */
const REMARK_PLUGINS = [remarkGfm];

interface ReportModalProps {
  /** 모달 열림 상태 */
  open: boolean;
  /** 모달 닫기 핸들러 */
  onClose: () => void;
  /** Escape 로 닫을 때만 onClose 대신 부른다 — 창을 연 겹(알림 패널)은 남겨야 하는 호출처용(WD-1736) */
  onEscapeClose?: () => void;
  /** 프로액티브 작업 ID */
  jobId: number;
  /** 실행 ID */
  executionId: number;
}

/**
 * 리포트 모달 컴포넌트
 *
 * HTML 리포트가 있으면 iframe으로, 없으면 마크다운 폴백으로 렌더링한다.
 * 인쇄, PDF 다운로드, 새 탭 열기, 상세 페이지 이동 액션을 제공한다.
 */
export default function ReportModal({ open, onClose, onEscapeClose, jobId, executionId }: ReportModalProps) {
  const guardedNavigate = useGuardedNavigate();
  const { revealPage } = useAI();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  /** 마크다운 폴백 본문 — HTML 리포트가 없을 때 이 영역만 인쇄한다(WD-343) */
  const contentRef = useRef<HTMLDivElement>(null);
  /** 「실행 상세 보기」로 AI 까지 닫고 옮겨 갔는지 — 그때는 닫힌 창의 초점 복귀를 하지 않는다(WD-1875) */
  const revealedPageRef = useRef(false);

  // HTML 리포트 조회 — 모달이 열려 있을 때만 fetch. 실행 상세·리포트 보기와 같은 훅·캐시를 쓴다(WD-661)
  const { data: htmlResponse, isLoading: htmlLoading, error: htmlError } = useExecutionHtml(jobId, executionId, {
    enabled: open,
  });

  // 실행 메타데이터 조회 — useExecution 훅으로 통일 (RUNNING 시 폴링 포함).
  // HTML 처럼 열려 있을 때만 조회한다(WD-667) — 닫힌 모달도 조회하고 RUNNING 이면 5초마다 폴링해,
  // 채팅·알림의 리포트 메시지 N개가 N개의 요청을 계속 보냈다.
  const { data: execution, isLoading: metaLoading, error: metaError } = useExecution(jobId, executionId, {
    enabled: open,
  });
  const rawHtml = htmlResponse?.data ?? null;
  // 마크다운 폴백에 보일 섹션 — result 가 있어도 섹션이 없으면(예: {}) 폴백은 그려지지 않으므로 빈 상태 판단은 섹션 기준이다(WD-1098).
  const sections = execution?.result ? getSections(execution.result) : [];
  const isLoading = htmlLoading || metaLoading;

  // 본문에 그릴 것 하나를 한곳에서 고른다(WD-1098·WD-1177) — reportBodyState 한 곳의 판정만 쓴다.
  // 우선순위: 로딩 > 등급 차단 > 권한 부족(403) > 캐시 HTML > 마크다운 폴백 > 문구.
  // 실행(메타) 조회 오류를 함께 넘긴다 — 실행을 못 읽었으면 그 문구가 HTML 오류 문구보다 먼저다(WD-1098).
  // 로딩 중에는 상태를 정하지 않는다 — 오류도 본문도 없는 시점에 「리포트가 없습니다」 가 잠깐 뜨지 않게.
  const bodyState = isLoading
    ? null
    : reportBodyState(htmlError, rawHtml, sections.length > 0, {
        error: metaError,
        executionLoaded: execution !== undefined,
      });
  // 인쇄·PDF 를 위한 본문이 있는가 — 차단 403·오류·빈 상태에서는 누를 내용이 없어 두 버튼을 함께 잠군다(WD-1177).
  const hasBodyToPrint = bodyState?.state === 'html' || bodyState?.state === 'fallback';

  // PDF 다운로드 + 인쇄 공통 훅
  const { handleDownloadPdf, handlePrint, downloading } = useReportActions({
    jobId,
    executionId,
    iframeRef,
    contentRef,
  });

  // 실행 상세 페이지로 이동 — 모달을 닫고 이동한다. 뒤 화면에 저장 안 한 변경이 있으면 가드가 먼저 묻는다(WD-1776)
  // 바로 이동한 때에는 AI 가 상세를 가리지 않게 한다(WD-1841·WD-1875). 가드가 막은 때에는 「이탈」을 확인하면 AppLayout 이 드러낸다.
  const handleGoToDetail = useCallback(() => {
    onClose();
    const path = `/ai-insights/jobs/${jobId}/executions/${executionId}`;
    if (guardedNavigate(path)) revealedPageRef.current = revealPage(path);
  }, [onClose, guardedNavigate, jobId, executionId, revealPage]);

  /**
   * 마크다운 폴백 렌더링
   * HTML 리포트가 없고 실행 결과에 보일 섹션이 있을 때 섹션별 마크다운으로 표시(등급 차단·권한 부족이면 그리지 않는다)
   */
  const renderMarkdownFallback = () => {
    return (
      <div ref={contentRef} className="p-6 space-y-6 overflow-auto h-full">
        {sections.map((section) => (
          <div key={section.key}>
            <h3 className="text-sm font-semibold text-foreground mb-2">{section.label}</h3>
            <div className="prose prose-sm dark:prose-invert max-w-none">
              <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                {section.content}
              </ReactMarkdown>
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      {/* WD-1123: dvh 고정 높이. WD-1140: overflow-hidden 을 빼 아주 낮은 화면에서는 바깥 스크롤이 마지막 수단이 된다. */}
      <DialogContent
        className="sm:max-w-5xl h-[85dvh] flex flex-col p-0 gap-0"
        showCloseButton={false}
        // 연 버튼은 사라졌고 남은 조상(벨 자리)이 초점을 받으면 새 화면 제목으로 옮기지 못한다 — 복귀를 막아 제목에 넘긴다(WD-1875)
        onCloseAutoFocus={(e) => {
          if (!revealedPageRef.current) return;
          revealedPageRef.current = false;
          e.preventDefault();
        }}
        onEscapeKeyDown={
          onEscapeClose &&
          ((e) => {
            // preventDefault 로 Radix 의 onOpenChange(→ onClose)를 막고, 아래 겹도 이 Escape 를 건너뛰게 한다(WD-1736)
            e.preventDefault();
            onEscapeClose();
          })
        }
      >
        {/* 헤더 — 제목, 상태 뱃지, 시간, 액션 버튼 */}
        {/* WD-351: 좁은 폭(390·375)에서 버튼 묶음은 줄지 않고 제목 쪽만 줄어 「리포트 / #2」「1시간 / 전」처럼 단어 중간에서
            쪼개졌다. 왼쪽 묶음에 min-w-0 을 두고 제목·배지는 줄지 않게(제목은 아주 긴 번호만 9rem 에서 말줄임), 덜 중요한
            시각만 한 줄 말줄임(전체는 툴팁)하며, 버튼 묶음은 shrink-0 으로 고정한다.
            휴대폰 폭에서는 좌우 여백을 줄여 제목 자리를 넓힌다. */}
        <DialogHeader className="flex flex-row items-center justify-between gap-2 px-4 sm:px-6 py-4 border-b shrink-0 space-y-0">
          <div className="flex min-w-0 items-center gap-2 overflow-hidden sm:gap-3">
            {/* 의도된 예외(#788): 배지·시간·아이콘 버튼과 한 줄에 놓이는 툴바형 헤더라 heading-card(20px) 대신 16px 를 유지한다 */}
            <DialogTitle className="max-w-[9rem] shrink-0 truncate text-base font-semibold">
              리포트 #{executionId}
            </DialogTitle>
            <DialogDescription className="sr-only">AI 프로액티브 작업의 리포트 내용을 확인합니다.</DialogDescription>
            {/* 실행 상태 뱃지 — 실행 상세·이력과 같은 표시 상태를 쓴다(PENDING 은 실행중, 의도된 건너뜀은 건너뜀, WD-2009) */}
            {execution && (
              <>
                <Badge variant={getStatusBadgeVariant(getExecutionDisplayStatus(execution.status, execution.errorMessage))}>
                  {getStatusLabel(getExecutionDisplayStatus(execution.status, execution.errorMessage))}
                </Badge>
                {/* 시작 전(PENDING) 실행은 시작 시각이 없다 (WD-2009) */}
                {execution.startedAt && (
                  <span className="min-w-0 truncate text-xs text-muted-foreground" title={timeAgo(execution.startedAt)}>
                    {timeAgo(execution.startedAt)}
                  </span>
                )}
              </>
            )}
          </div>

          {/* 액션 버튼 그룹 — 인쇄, PDF, 새 탭, 닫기 */}
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={handlePrint}
              disabled={isLoading || !hasBodyToPrint}
              title="인쇄"
              className="h-8 w-8"
            >
              <Printer className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleDownloadPdf}
              disabled={downloading || isLoading || !hasBodyToPrint}
              title="PDF 다운로드"
              className="h-8 w-8"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileDown className="h-4 w-4" />
              )}
            </Button>
            {/* 새 탭에서 리포트 뷰어 열기 */}
            <Button variant="ghost" size="icon" asChild className="h-8 w-8" title="새 탭에서 열기">
              <Link
                to={`/ai-insights/jobs/${jobId}/executions/${executionId}/report`}
                target="_blank"
              >
                <ExternalLink className="h-4 w-4" />
              </Link>
            </Button>
            {/* 닫기 — p-0 레이아웃에서 기본 close 버튼이 겹치므로 헤더에 배치 */}
            <div className="w-px h-5 bg-border mx-1" />
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              title="닫기"
              className="h-8 w-8"
            >
              <XIcon className="h-4 w-4" />
            </Button>
          </div>
        </DialogHeader>

        {/* 본문 — bodyState 하나만 그린다(로딩 / 등급 차단 / HTML 리포트 / 권한 부족 / 마크다운 폴백 / 빈 상태) */}
        <div className="relative min-h-24 flex-1 overflow-hidden">
          {isLoading && (
            <div className="flex items-center justify-center h-full gap-2 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span className="text-sm">리포트를 불러오는 중...</span>
            </div>
          )}

          {/* 본문 상태가 level-blocked — 등급 차단 안내 (WD-198) — 요약·폴백·본문과 겹치지 않게 이 안내만 그린다(WD-1177) */}
          {bodyState?.state === 'level-blocked' && (
            <div className="flex items-center justify-center h-full px-6">
              <RestrictedNotice
                message={REPORT_LEVEL_BLOCKED_MESSAGE}
                className="max-w-md"
                data-testid="report-modal-level-blocked"
              />
            </div>
          )}

          {/* 본문 상태가 html — HTML 리포트 iframe (차단 403 이 아닐 때만 이 상태가 된다, WD-1177).
              rawHtml 은 TS 를 위해 다시 좁힌다 — 상태가 html 이면 값이 반드시 있으므로 렌더는 바뀌지 않는다. */}
          {bodyState?.state === 'html' && rawHtml && (
            <div className="h-full bg-white">
              <ReportIframe ref={iframeRef} html={rawHtml} />
            </div>
          )}

          {/* 권한 부족(403) — 오류 문구 대신 권한 안내 (WD-137·WD-1098).
              `!rawHtml` 을 뺐다 — 캐시된 HTML 이 있어도 권한 403 이 본문을 이겨 안내가 먼저다(WD-1177). */}
          {bodyState?.state === 'forbidden' && (
            <ProactiveReadForbiddenNotice subject="리포트" testId="report-modal-forbidden" />
          )}

          {/* 본문 상태가 fallback — 마크다운 섹션 폴백 (html 상태가 아닐 때만 이 상태가 된다, WD-1177) */}
          {bodyState?.state === 'fallback' && renderMarkdownFallback()}

          {/* 본문 상태가 message — 리포트도 결과도 없는 빈 상태 (WD-1098·WD-1177).
              문구는 reportBodyState 가 정한 값이다 — 실행 조회가 실패해 실행을 못 읽었으면 그 문구가 먼저고,
              그 다음이 HTML 조회 오류 문구, 둘 다 없으면 「리포트가 없습니다.」. */}
          {bodyState?.state === 'message' && (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              <p className="text-sm">{bodyState.text}</p>
            </div>
          )}
        </div>

        {/* 푸터 — 실행 상세 페이지로 이동 */}
        <DialogFooter className="border-t px-6 py-3 shrink-0 sm:justify-start">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleGoToDetail}
            className="gap-1.5 text-muted-foreground hover:text-foreground"
          >
            실행 상세 보기 →
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
