import { Bell, Bot, CheckCheck, ChevronLeft, ExternalLink, MessageCircle, X } from 'lucide-react';
import { type KeyboardEvent as ReactKeyboardEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { NOTIFICATION_PANEL_GAP, useNotificationPanelMaxHeight } from '@/components/ai/notificationPanelHeight';
import ReportModal from '@/components/ai/ReportModal';
import { Button } from '@/components/ui/button';
import { LoadMoreFailure, LoadMoreOfflineNotice } from '@/components/ui/load-more-failure';
import { RestrictedNotice } from '@/components/ui/restricted-notice';
import { DelayedStatus } from '@/components/ui/table-empty';
import { useLoadMoreLimit } from '@/hooks/useLoadMoreLimit';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { useSubmitGuard } from '@/hooks/useSubmitGuard';
import { ARIA_DISABLED_CLASS } from '@/lib/ariaDisabled';

import type { ProactiveMessage } from '../../api/proactive';
import {
  useMarkAllAsRead,
  useMarkAsRead,
  useProactiveMessages,
  useUnreadCount,
} from '../../hooks/queries/useProactiveMessages';
import { isCoveredByInert, isImeComposing } from '../../hooks/useOverlayEscape';
import { isRetryableLoadError, listLoadErrorProps, REPORT_LEVEL_BLOCKED_MESSAGE } from '../../lib/api-error';
import { isFocusDropped, LOAD_FAILURE_FOCUS_SELECTOR, loadFailureFocusTarget } from '../../lib/focus-lost';
import { relativeOrShortDate } from '../../lib/formatters';
import { getSections, REPORT_OWNER_ONLY_NOTICE } from '../../lib/proactive-utils';
import { scrollIntoViewNearest } from '../../lib/scroll-into-view-nearest';

// ── Helpers ───────────────────────────────────────────────────────────────────

// #355: 7일 분기와 절대일자 폴백만 로컬 파싱이라 timeAgo(UTC 파싱)와 경계에서 어긋났다.
// formatters의 relativeOrShortDate로 이관 — 서버 문자열은 전부 UTC로 해석한다.
const getRelativeTime = relativeOrShortDate;

// ── Sub-components ─────────────────────────────────────────────────────────────

const REMARK_PLUGINS = [remarkGfm];

/** 알림 목록 한 페이지 크기 — "더 보기" 1회당 이만큼 더 불러온다 (#351) */
const PAGE_SIZE = 50;

/**
 * 「더 보기」 자리 — 평소의 「더 보기」, 실패 안내의 「다시 시도」, 버튼 없는 실패 안내를 같은 자리로 본다 (WD-1857·WD-1878).
 * data-load-failure 는 첫 조회 실패 상자(ListLoadFailure)에도 있어 그 「다시 시도」도 여기에 걸린다.
 */
const LOAD_MORE_SELECTOR = `[data-load-more], ${LOAD_FAILURE_FOCUS_SELECTOR}`;

/** 받은 목록이 없을 때의 빈 배열 — 렌더마다 새 배열이면 [messages] 에 기대는 effect 가 매번 다시 돈다 (WD-1857) */
const EMPTY_MESSAGES: ProactiveMessage[] = [];

function EmptyState({ unreadOnly = false }: { unreadOnly?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 px-4 text-center">
      <div
        className="flex items-center justify-center w-10 h-10 rounded-full mb-3"
        style={{ background: 'color-mix(in oklch, var(--primary) 10%, transparent)' }}
      >
        <Bell className="h-5 w-5" style={{ color: 'var(--primary)', opacity: 0.5 }} />
      </div>
      {/* #520: 안 읽음 필터가 켜져 있을 때는 "전체 알림 없음"과 다른 문구로 안내한다 */}
      <p className="text-sm font-medium text-foreground mb-1">
        {unreadOnly ? '안 읽은 알림이 없습니다' : '새 알림이 없습니다'}
      </p>
      <p className="text-xs text-muted-foreground">
        {unreadOnly
          ? '모든 알림을 확인했습니다'
          : 'AI 스마트 작업이 완료되면 여기에 표시됩니다'}
      </p>
    </div>
  );
}

/**
 * 첫 조회(받아 둔 목록이 없는 조회) 실패 안내 — 빈 상태로 보이면 알림이 없는 줄 안다 (WD-1857).
 * 「다시 시도」는 다시 하면 나아질 수 있는 실패에만 주고, 낭독 영역(DelayedStatus) 밖 형제로 둔다 — 안에 두면 초점이 끊긴다.
 */
function ListLoadFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { tone, message } = listLoadErrorProps(error, '알림');
  const muted = tone === 'muted';
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center" data-load-failure>
      <DelayedStatus
        role={muted ? 'status' : 'alert'}
        className={`text-sm [overflow-wrap:anywhere] ${muted ? 'text-muted-foreground' : 'text-destructive'}`}
      >
        {message}
      </DelayedStatus>
      {isRetryableLoadError(error) && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          다시 시도
        </Button>
      )}
    </div>
  );
}

function NotificationItem({
  message,
  onSelect,
  onMarkRead,
}: {
  message: ProactiveMessage;
  onSelect: (msg: ProactiveMessage) => void;
  onMarkRead: (id: number) => void;
}) {
  const isUnread = !message.read;
  const sections = getSections(message.content);
  // 리포트 등급 때문에 서버가 요약을 비운 알림(WD-198)은 미리보기 자리에 등급 안내를 짧게 보인다 — 빈 줄로 남기면 내용 없는 알림처럼 보인다.
  const preview = message.reportLevelBlocked
    ? REPORT_LEVEL_BLOCKED_MESSAGE
    : (sections[0]?.content?.slice(0, 80) ?? '');
  const relTime = getRelativeTime(message.createdAt);

  const handleClick = () => {
    if (isUnread) onMarkRead(message.id);
    onSelect(message);
  };

  return (
    <button
      type="button"
      className="w-full text-left group transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      style={{
        borderLeft: `3px solid ${isUnread ? 'var(--primary)' : 'transparent'}`,
        background: isUnread ? 'color-mix(in oklch, var(--primary) 4%, transparent)' : 'transparent',
      }}
      onClick={handleClick}
      // 상세에서 돌아올 때 연 알림을 다시 찾는 표시 (WD-1765)
      data-message-id={message.id}
      aria-label={`AI 인사이트: ${message.title}${isUnread ? ' (안 읽음)' : ''}`}
    >
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        {/* Icon */}
        <div
          className="shrink-0 mt-0.5 flex items-center justify-center w-6 h-6 rounded-full"
          style={{
            background: isUnread
              ? 'color-mix(in oklch, var(--primary) 15%, transparent)'
              : 'color-mix(in oklch, var(--muted-foreground) 10%, transparent)',
          }}
        >
          <Bot
            className="h-3 w-3"
            style={{ color: isUnread ? 'var(--primary)' : 'var(--muted-foreground)' }}
          />
        </div>

        <div className="flex-1 min-w-0">
          {/* Title row */}
          <div className="flex items-center justify-between gap-2 mb-0.5">
            <span
              className="text-xs font-semibold truncate"
              style={{ color: isUnread ? 'var(--foreground)' : 'var(--muted-foreground)' }}
            >
              {message.title}
            </span>
            <span className="text-[10px] text-muted-foreground shrink-0">{relTime}</span>
          </div>

          {/* Job name */}
          {message.jobName && (
            <span className="text-[11px] text-muted-foreground block mb-0.5 truncate">
              {message.jobName}
            </span>
          )}

          {/* Preview */}
          {preview && (
            <p className="text-[11px] text-muted-foreground leading-relaxed line-clamp-2">
              {preview}
            </p>
          )}
        </div>

        {/* Unread dot */}
        {isUnread && (
          <span
            className="shrink-0 mt-1.5 w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: 'var(--primary)' }}
          />
        )}
      </div>
    </button>
  );
}

function DetailView({
  message,
  onBack,
  onAskAI,
  onClose,
}: {
  message: ProactiveMessage;
  onBack: () => void;
  onAskAI: (msg: ProactiveMessage) => void;
  onClose: () => void;
}) {
  // 리포트 모달 열림 상태
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const sections = getSections(message.content);
  const relTime = getRelativeTime(message.createdAt);
  // 리포트 보기 링크 생성용 메타데이터 — content 내부가 아닌 최상위 필드로 읽는다
  // (백엔드 ProactiveMessageResponse에서 execution JOIN으로 jobId/executionId를 직접 반환)
  const jobId = message.jobId;
  const executionId = message.executionId;
  // 리포트를 가리키는 메시지인가 / 내가 그 전문을 열 수 있는가 (WD-162).
  // 서버는 작업 작성자에게만 리포트 전문을 열어 주므로, 작성자가 아닌 수신자에게 「리포트 보기」를 그리면 눌러도
  // 「리포트가 없습니다」만 보였다. 서버가 실어 준 canViewReport 로 버튼과 안내를 가른다 — 요약은 위 섹션에 그대로 보인다.
  const hasReport = !!jobId && !!executionId;
  const canOpenReport = hasReport && message.canViewReport;

  // 상세가 뜨면 초점을 가져온다 — 누른 목록 항목이 사라져 초점이 body 로 떨어지고, 낭독기는 상세가 열린 줄 모른다.
  // 그리기 전(layout effect)에 옮겨, 뜬 직후의 키 입력도 상세를 기준으로 받는다 (WD-1756)
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    // 이름이 알림 제목인 초점 자리 — 낭독기가 열린 알림을 읽고 다음 Tab 은 첫 버튼으로 간다. Tab 순서에는 넣지 않는다 (WD-1756)
    <div
      ref={rootRef}
      role="group"
      aria-label={message.title}
      tabIndex={-1}
      // 낮은 화면에서는 머리·작업명·아래 버튼만으로 패널이 차므로 상세 전체도 스크롤한다 — 본문은 최소 높이를 지킨다 (WD-2107)
      className="flex flex-col h-full overflow-y-auto outline-none"
    >
      {/* Detail header — WD-648: 여러 줄 제목에서도 뒤로 가기·시각을 첫 줄 옆에 둔다(items-start + 제목·시각 mt-1 로 버튼 가운데에 맞춤). */}
      <div className="flex items-start gap-2 px-3 py-2 border-b shrink-0">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center justify-center h-6 w-6 rounded hover:bg-muted/60 transition-colors text-muted-foreground"
          aria-label="목록으로 돌아가기"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        {/* WD-648: 상세라 말줄임 대신 줄바꿈 — min-w-0 flex-1 로 폭이 묶여 wrap-break-word 만으로 긴 제목도 감긴다. */}
        <span className="mt-1 min-w-0 flex-1 wrap-break-word text-xs font-semibold text-foreground">{message.title}</span>
        <span className="mt-1 text-[10px] text-muted-foreground shrink-0">{relTime}</span>
      </div>

      {/* Job name — 상세 화면이라 이름을 전부 읽히게 자르지 않고, 공백 없는 긴 작업명(최대 200자)도
          패널 폭(320px) 안에서 줄바꿈한다. 그대로 두면 패널 밖으로 뻗어 잘린다 (WD-632, WD-558 과 같은 방식) */}
      {message.jobName && (
        <div className="px-3 pt-2 pb-0 shrink-0">
          <span className="block wrap-anywhere text-[11px] text-muted-foreground uppercase tracking-wider">
            {message.jobName}
          </span>
        </div>
      )}

      {/* Sections */}
      <div className="flex-1 min-h-24 overflow-y-auto px-3 py-2 space-y-3">
        {message.reportLevelBlocked ? (
          // 리포트 등급이 내 현재 보안 등급보다 높아 서버가 요약을 비웠다(WD-198) — 「내용이 없습니다」가 아니라 이유를 알린다.
          <RestrictedNotice message={REPORT_LEVEL_BLOCKED_MESSAGE} data-testid="message-level-blocked" />
        ) : sections.length === 0 ? (
          <p className="text-xs text-muted-foreground">내용이 없습니다.</p>
        ) : (
          sections.map((section) => (
            <div key={section.key}>
              {sections.length > 1 && (
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">
                  {section.label}
                </p>
              )}
              <div className="prose prose-sm dark:prose-invert max-w-none prose-p:my-1 prose-headings:my-1.5 prose-ul:my-1 prose-ol:my-1 prose-li:my-0 text-xs leading-relaxed">
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                  {section.content}
                </ReactMarkdown>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Footer — 리포트 보기(작성자) 또는 열람 안내(받은 사람) + AI에게 물어보기 */}
      <div className="px-3 py-2.5 border-t space-y-1.5 shrink-0">
        {/* 받은 사람: 전문을 열 수 없으므로 버튼 대신 이유를 알린다 (WD-162) */}
        {hasReport && !canOpenReport && !message.reportLevelBlocked && (
          <RestrictedNotice message={REPORT_OWNER_ONLY_NOTICE} data-testid="report-owner-only-notice" />
        )}
        {canOpenReport && jobId && executionId && (
          <>
            <button
              onClick={() => setReportModalOpen(true)}
              className="flex items-center justify-center gap-1.5 w-full rounded-lg py-2 text-xs font-medium transition-colors hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              style={{
                background: 'var(--primary)',
                color: 'var(--primary-foreground)',
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              리포트 보기
            </button>
            <ReportModal
              open={reportModalOpen}
              onClose={() => {
                setReportModalOpen(false);
                onClose();
              }}
              // Escape 는 리포트 창만 닫는다 — 패널까지 닫으면 한 번에 두 겹이 닫힌다(WD-1736)
              onEscapeClose={() => setReportModalOpen(false)}
              jobId={jobId}
              executionId={executionId}
            />
          </>
        )}
        <button
          type="button"
          onClick={() => onAskAI(message)}
          className="flex items-center justify-center gap-1.5 w-full rounded-lg py-2 text-xs font-medium transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          style={{
            background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
            color: 'var(--primary)',
            border: '1px solid color-mix(in oklch, var(--primary) 20%, transparent)',
          }}
        >
          <MessageCircle className="h-3.5 w-3.5" />
          AI에게 물어보기
        </button>
      </div>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────────

interface AINotificationPanelProps {
  /**
   * 패널을 닫는다. restoreFocus 가 true 면 연 쪽(벨 버튼)으로 포커스를 돌려 달라는 뜻이다(WD-422) —
   * Esc·「닫기」처럼 키보드로 닫을 때는 패널 안 요소가 사라지며 포커스가 body 로 떨어지므로 되돌려야 하고,
   * 바깥 클릭은 사용자가 이미 다른 곳을 눌렀으니 그 자리를 빼앗지 않는다.
   */
  onClose: (options?: { restoreFocus?: boolean }) => void;
  onAskAI: (content: string) => void;
  /**
   * 패널을 연 버튼(벨). 이 안의 mousedown 은 바깥 클릭이 아니다 — 그렇지 않으면 mousedown 이 패널을 닫고
   * 이어지는 click 의 토글이 다시 열어 버려 벨로는 닫을 수 없다(WD-1308). 닫기는 벨의 click 토글이 맡는다.
   */
  anchorRef?: RefObject<HTMLElement | null>;
}

export function AINotificationPanel({ onClose, onAskAI, anchorRef }: AINotificationPanelProps) {
  const [visible, setVisible] = useState(false);
  const [selectedMessage, setSelectedMessage] = useState<ProactiveMessage | null>(null);
  /**
   * 이번 mousedown 이 패널의 React 트리 안에서 났는지 — 리포트 창(Radix Dialog)은 포털로 body 아래에 그려져
   * DOM 상 패널 밖이라 contains 로는 바깥 클릭이 된다. 그러면 창 안 버튼의 mousedown 에 패널과 창이 함께
   * 언마운트돼 뒤이은 click(PDF·새 탭·상세 보기)이 실행되지 않았다(WD-350). React 합성 이벤트는 포털을 거쳐
   * 패널로 전파되므로, 패널 루트의 캡처 핸들러가 먼저 표시하고 document 리스너가 그 표시를 본다.
   */
  const pointerInsideRef = useRef(false);

  /**
   * 패널을 화면 가장자리 안으로 밀어 넣는 가로 보정값(px) — 패널은 종 아이콘 가운데에 맞춰 놓이는데,
   * 휴대폰 폭에서는 종이 오른쪽에 있어 320px 패널의 오른쪽 약 40px 가 화면 밖으로 나가 「닫기」·알림 시각이
   * 잘렸다(WD-357). 종 기준 위치(offsetParent 중심)에서 패널이 놓일 자리를 계산해 좌우 여백 안으로 당긴다.
   */
  const panelRef = useRef<HTMLDivElement>(null);
  const [shiftX, setShiftX] = useState(0);
  useLayoutEffect(() => {
    const margin = 8; // 화면 가장자리와 띄울 최소 여백
    function clampToViewport() {
      const el = panelRef.current;
      const anchor = el?.offsetParent;
      if (!el || !anchor) return;
      const anchorRect = anchor.getBoundingClientRect();
      const width = el.offsetWidth;
      // 보정 없이 종 가운데에 맞췄을 때의 왼쪽 끝
      const naturalLeft = anchorRect.left + anchorRect.width / 2 - width / 2;
      const maxLeft = window.innerWidth - margin - width;
      const clampedLeft = Math.max(margin, Math.min(naturalLeft, maxLeft));
      setShiftX(clampedLeft - naturalLeft);
    }
    clampToViewport();
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, []);

  // 세로: 종 영역 아래 남는 높이를 max-height 로 건다 — 높은 화면에서는 480px 그대로다 (WD-2107)
  const maxHeight = useNotificationPanelMaxHeight(panelRef);

  // #351: 한 페이지 크기만큼씩 늘려가며 더 불러온다. 예전에는 50건 고정이라
  // 미읽음이 50건을 넘으면 나머지에 도달할 UI 경로가 아예 없었다.
  // 「더 보기」가 실패하면 보던 목록이 사라지지 않게 마지막 성공 건수로 되돌리는 공용 훅을 쓴다 (WD-1857)
  const { limit, loadMore, reset, pending, failed, failure, settle } = useLoadMoreLimit({ initial: PAGE_SIZE, step: PAGE_SIZE });

  // #520: 전체/안 읽음 필터. 안 읽은 알림이 수백 건 쌓여도 "더 보기"로 전체를
  // 스크롤하지 않고 unreadOnly 서버 필터로 바로 골라볼 수 있도록 한다.
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  /** 「더 보기」를 누른 때 보이던 알림 id 들과 스크롤 자리 — 받은 뒤 새 첫 알림을 찾고, 그사이 스크롤했는지 본다 (WD-1798) */
  const loadMoreFromRef = useRef<{ seenIds: Set<string>; scrollTop: number } | null>(null);

  // 필터를 바꾸면 이전 필터 기준으로 늘려둔 limit을 이어쓰지 않고 첫 페이지로 되돌린다.
  const handleFilterChange = (next: 'all' | 'unread') => {
    // 받는 중이던 「더 보기」의 자리는 버린다 — 다른 필터 목록에서 초점을 옮기지 않게 (WD-1798)
    loadMoreFromRef.current = null;
    setFilter(next);
    // 늘린 건수와 함께 실패 안내도 지운다 (WD-1857)
    reset();
  };

  const {
    data: messagesData,
    isLoading,
    isFetching,
    isPlaceholderData,
    isError,
    isSuccess,
    isPaused,
    isLoadingError,
    error,
    refetch,
  } = useProactiveMessages({ limit, unreadOnly: filter === 'unread' });
  const messages = messagesData ?? EMPTY_MESSAGES;
  // 조회 결과를 렌더 중에 반영한다 — 「더 보기」가 실패하면 오류 렌더를 그리기 전에 되돌린다.
  // 되돌려야 하므로 `||` 안에 넣지 않고 매 렌더 부른다 (WD-1857)
  const settleLocked = settle({ isError, isSuccess, isPlaceholderData, refetchPending: isFetching || isPaused, error });
  const markAsRead = useMarkAsRead();
  const markAllAsRead = useMarkAllAsRead();

  // #351: 배지는 서버 전체 집계를 쓴다. 받아온 페이지 안에서만 세면 헤더 벨 배지(전체 수)와
  // 어긋난다(140 vs 50). 같은 지표를 두 방식으로 계산하지 않는다.
  const { data: unreadCount = 0 } = useUnreadCount();
  // 「더 보기」를 받는 중 — limit 만 먼저 늘고 목록은 앞 페이지다 (WD-1798). 자리표시는 같은 필터의 목록뿐이라 limit 은 보지 않는다.
  // 첫 페이지 캐시가 정리된 뒤 같은 탭을 다시 누르면 남는 자리표시도 여기에 든다 (WD-1877)
  // 캐시로 먼저 보인 다음 쪽도 재조회가 끝나 확정되기 전에는 받는 중이다 (WD-1857)
  const loadingMore = isPlaceholderData || settleLocked;
  // 오프라인으로 멈춘 조회는 로딩도 실패도 아니라 「새 알림이 없습니다」로 보이므로 따로 가른다.
  // 자리표시는 넘기지 않는다 — 넘기면 오프라인 「더 보기」가 보던 목록을 통째로 안내로 바꾼다.
  // 필터를 바꾼 첫 조회는 데이터가 없어 스피너·연결 대기로 그려진다 (WD-1877)
  const { waiting, offline } = useOfflinePaused({ data: messagesData, isPaused });
  // 받아온 건수가 요청한 limit과 같으면 아직 더 남았을 수 있다.
  // 받는 중에도 버튼을 남겨야 누른 초점이 떨어지지 않는다 (WD-1798)
  const hasMore = loadingMore || messages.length >= limit;
  const moreLocked = isFetching || loadingMore;

  /**
   * 지금 보이는 알림을 적어 두고 한 페이지를 더 부른다 — 「더 보기」·「다시 시도」 공용 (WD-1798·WD-1857).
   * 다시 그려지기 전에 두 번 눌러도 한 페이지만 느는 것은 훅의 loadMore 가 지킨다.
   */
  const requestNextPage = () => {
    loadMoreFromRef.current = {
      seenIds: new Set(messages.map((m) => String(m.id))),
      scrollTop: listRef.current?.scrollTop ?? 0,
    };
    loadMore();
  };

  /** 「더 보기」 — aria-disabled 는 누름을 막지 않으므로 여기서 막는다 (WD-1798) */
  const handleLoadMore = () => {
    if (!moreLocked) requestNextPage();
  };

  // 「전체 읽음」 중복 요청 잠금 — isPending 은 다시 그려진 뒤에야 바뀌고, aria-disabled 는 누름을 막지 않는다 (WD-1798)
  const guardMarkAll = useSubmitGuard();
  const handleMarkAll = guardMarkAll(async () => {
    await markAllAsRead.mutateAsync();
  });

  // Mount animation
  useEffect(() => {
    const raf = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // 열리면 포커스를 패널로 옮긴다(WD-422) — 벨 버튼에 머물러 있으면 키보드 사용자는 패널이 열린 줄도,
  // 안으로 들어가려면 Tab 을 더 눌러야 하는 줄도 모른다. 패널 자체에 두어 스크린리더가 「AI 인사이트 알림」
  // 대화상자를 읽고, 다음 Tab 이 패널의 첫 버튼으로 간다.
  // 그리기 전(layout effect)에 옮긴다(WD-257·WD-1752) — 늦게 돌면 그 사이 Escape 로 닫으며 벨에 돌려준 포커스를
  // 닫히는 패널이 다시 가져가 body 로 떨어진다.
  useLayoutEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  // 상세를 열면 목록이 언마운트돼 스크롤·초점 자리를 잃으므로 연 알림과 스크롤 위치를 적어 둔다 (WD-1765)
  const listRef = useRef<HTMLDivElement>(null);
  const returnToRef = useRef<{ id: number; scrollTop: number } | null>(null);
  /**
   * 상세에서 돌아오거나 「더 보기」로 초점을 준 목록 항목과 그때의 스크롤 자리 — 뒤이은 재조회로 사라지거나 밀려나는지 지켜본다.
   * scrollTop 이 null 이면 사용자가 스크롤해 둔 자리라 밀려나도 스크롤을 옮기지 않는다
   */
  const returnedRef = useRef<{ item: HTMLElement; scrollTop: number | null } | null>(null);

  /** 알림 상세를 연다 — 돌아올 자리를 적어 둔다 (WD-1765) */
  const openMessage = (message: ProactiveMessage) => {
    returnToRef.current = { id: message.id, scrollTop: listRef.current?.scrollTop ?? 0 };
    returnedRef.current = null;
    setSelectedMessage(message);
  };

  // 목록이 다시 그려지면 보던 자리로 되돌리고 연 알림에 초점을 준다 (WD-1765)
  useLayoutEffect(() => {
    const returnTo = returnToRef.current;
    if (selectedMessage || !returnTo) return;
    returnToRef.current = null;
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = returnTo.scrollTop;
    // 알림이 목록에 없으면(「안 읽음」 필터 등) backToList 가 준 패널 초점이 그대로 남는다
    const item = list.querySelector<HTMLElement>(`[data-message-id="${returnTo.id}"]`);
    if (!item) return;
    // 스크롤은 아래에서 목록만 옮긴다 — 이 패널의 다른 초점 이동처럼 바깥 조상은 건드리지 않는다
    item.focus({ preventScroll: true });
    // 그 사이 새 알림이 끼어 목록이 밀렸어도 연 알림이 보이게
    scrollIntoViewNearest(list, item, 'y');
    returnedRef.current = { item, scrollTop: list.scrollTop };
  }, [selectedMessage]);

  // 돌아온 직후의 재조회로 그 알림이 새 알림에 밀려나면 다시 보이게 하고, 사라지면 초점이 body 로 떨어지므로 패널이 받는다.
  // 사용자가 이미 스크롤하거나 다른 곳으로 초점을 옮겼으면 건드리지 않는다 (WD-1765)
  useLayoutEffect(() => {
    const returned = returnedRef.current;
    if (!returned) return;
    const { item, scrollTop } = returned;
    if (item.isConnected) {
      const list = listRef.current;
      if (list && document.activeElement === item && list.scrollTop === scrollTop) {
        scrollIntoViewNearest(list, item, 'y');
        returned.scrollTop = list.scrollTop;
      }
      return;
    }
    returnedRef.current = null;
    if (isFocusDropped()) panelRef.current?.focus({ preventScroll: true });
  }, [messages]);

  // 「더 보기」로 받은 목록이 그려지면 새로 받은 첫 알림으로 초점을 옮긴다(없으면 마지막 알림).
  // 사용자가 그사이 초점을 옮겼으면 빼앗지 않는다. 목록이 비었으면 아래 훅이 패널로 보낸다 (WD-1798)
  useLayoutEffect(() => {
    const from = loadMoreFromRef.current;
    // 캐시로 먼저 보인 목록은 확정된 뒤에 옮긴다 (WD-1857)
    if (!from || loadingMore) return;
    loadMoreFromRef.current = null;
    const list = listRef.current;
    if (!list) return;
    const active = document.activeElement;
    // 받은 목록이 전보다 짧으면 브라우저가 스크롤을 끝으로 당기므로, 그만큼 줄어든 것은 사용자의 스크롤로 보지 않는다
    const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
    const scrolled = Math.abs(list.scrollTop - Math.min(from.scrollTop, maxScrollTop)) > 1;
    if (failed) {
      // 실패하면 사라진 「더 보기」(또는 접힌 알림)에서 떨어진 초점을 「다시 시도」(없으면 안내 상자)가 받는다. 기다리는 사이 스크롤했으면
      // 읽던 자리를 그대로 둔다 (WD-1857)
      if (!isFocusDropped(active) && active?.isConnected) return;
      const target = loadFailureFocusTarget(list);
      if (!target) return;
      target.focus({ preventScroll: true });
      if (!scrolled) scrollIntoViewNearest(list, target, 'y');
      return;
    }
    const onButton = !!active?.closest(LOAD_MORE_SELECTOR);
    if (!onButton && !isFocusDropped(active) && active?.isConnected) return;
    const items = Array.from(list.querySelectorAll<HTMLElement>('[data-message-id]'));
    // 그 사이 새 알림이 끼거나 보던 알림이 사라져 순번이 밀려도 맞도록, 보던 알림 가운데 남아 있는 마지막 것의 다음을 찾는다
    const lastSeenIndex = items.map((el) => from.seenIds.has(el.dataset.messageId ?? '')).lastIndexOf(true);
    const item = items[lastSeenIndex + 1] ?? items.at(-1);
    if (!item) return;
    // 스크롤은 목록만 옮긴다. 기다리는 사이 사용자가 스크롤했으면 보던 자리를 그대로 둔다
    item.focus({ preventScroll: true });
    if (!scrolled) scrollIntoViewNearest(list, item, 'y');
    // 뒤이은 재조회로 이 알림이 사라지면 초점이 body 로 떨어지므로 위 effect 가 함께 지켜본다
    returnedRef.current = { item, scrollTop: scrolled ? null : list.scrollTop };
  });

  /**
   * 누르고 있는 Enter 의 반복은 버튼을 누르지 않는다 — 「더 보기」 뒤 초점을 받은 새 알림이 저절로 열려 읽음 처리되거나,
   * 초점이 남은 「전체 읽음」이 실패할 때마다 다시 요청하지 않게 (WD-1798)
   */
  const ignoreRepeatedEnter = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
  };

  // 초점을 가진 「전체 읽음」·「더 보기」가 사라지면 패널이 받는다 — 이웃 「닫기」로 보내면 Enter 를 누르고 있을 때 패널이 닫힌다.
  // 위 effect 보다 뒤에 불러야 「더 보기」는 새 알림이 먼저 받는다 (WD-1798)
  const markAllFocus = useRemovedItemFocus({ selector: '[data-mark-all-read]', fallbackFocusRef: panelRef });
  // 「더 보기」 쪽은 스크롤을 옮기지 않는다 — 기다리는 사이 사용자가 목록의 다른 곳을 보고 있을 수 있다 (WD-1878)
  const loadMoreFocus = useRemovedItemFocus({ selector: LOAD_MORE_SELECTOR, fallbackFocusRef: panelRef, preventScroll: true });

  /** 상세에서 목록으로 — 상세의 버튼이 사라져 포커스가 body 로 떨어지지 않게 패널로 옮긴다(WD-422). 연 알림이 목록에 있으면 위 effect 가 그리로 다시 옮긴다(WD-1765) */
  const backToList = useCallback(() => {
    setSelectedMessage(null);
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  // Close on Escape
  // 그리기 전(layout effect)에 리스너를 붙인다(WD-257·WD-1752) — 화면에 뜬 패널보다 늦게 붙으면 그 틈의 Escape 를
  // 패널 대신 아래 전체 화면 오버레이(window 리스너)가 받아 닫힌다.
  useLayoutEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // 위 겹(리포트 창 등 Radix 레이어)이 이미 쓴 Escape 로는 목록으로 가거나 패널을 닫지 않는다 — 한 번 누름은 한 겹만(WD-1736)
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // 한글 조합 취소용 Escape 는 입력기의 몫 — 닫지도 소비하지도 않는다(WD-1744)
      if (isImeComposing(e)) return;
      // 모바일 서랍 등에 가려져(inert) 있으면 서랍의 몫 — 소비하지 않아야 서랍이 닫힌다
      if (isCoveredByInert(panelRef.current)) return;
      e.preventDefault();
      if (selectedMessage) {
        backToList();
      } else {
        onClose({ restoreFocus: true });
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, selectedMessage, backToList]);

  // Close on outside click
  // Escape 처럼 그리기 전(layout effect)에 리스너를 붙인다 — 그린 뒤에 붙으면 그 틈의 바깥 클릭을 놓치고,
  // 틈에 패널 안을 눌렀으면 그 표시(pointerInsideRef)가 남아 다음 바깥 클릭까지 무시한다 (WD-1756)
  useLayoutEffect(() => {
    function handleMouseDown(e: MouseEvent) {
      const inside = pointerInsideRef.current;
      pointerInsideRef.current = false;
      // 벨(연 버튼) 안의 누름은 바깥 클릭으로 세지 않는다 — 벨의 click 토글이 닫는다(WD-1308).
      // 표시(pointerInsideRef)는 위에서 먼저 소비해, 벨을 눌렀다고 옛 표시가 다음 바깥 클릭에 남지 않게 한다.
      if (anchorRef?.current?.contains(e.target as Node)) return;
      if (!inside) onClose();
    }
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [onClose, anchorRef]);

  const handleAskAI = (message: ProactiveMessage) => {
    const sections = getSections(message.content);
    const contextText = sections.map((s) => s.content).join('\n\n');
    onAskAI(
      `"${message.title}" 분석 결과에 대해 자세히 설명해 주세요.\n\n${contextText.slice(0, 500)}`,
    );
    // 누른 버튼이 패널과 함께 사라지므로 벨로 돌린다 — body 로 떨어지지 않게(WD-1765). 챗이 새로 열리면 벨이 「연 자리」로
    // 기록돼 ChatInput 이 이어 초점을 가져가고, 챗을 닫을 때 벨로 돌아온다
    onClose({ restoreFocus: true });
  };

  return (
    <div
      onMouseDownCapture={() => {
        pointerInsideRef.current = true;
      }}
      role="dialog"
      aria-label="AI 인사이트 알림"
      aria-modal="false"
      ref={panelRef}
      // 열릴 때 포커스를 받는 자리 — Tab 순서에는 넣지 않는다(WD-422)
      tabIndex={-1}
      className="absolute outline-none w-80 max-w-[calc(100vw-1rem)] h-[480px] rounded-xl border border-primary/30 bg-popover shadow-2xl backdrop-blur-xl overflow-hidden transition-[opacity,transform] duration-150 flex flex-col"
      style={{
        top: '100%',
        right: '50%',
        transform: `translateX(50%) translateY(${visible ? '0' : '4px'})`,
        // 가로 보정은 transform 이 아니라 margin 으로 — 열림 애니메이션(transform·opacity)이 보정까지 미끄러지듯 옮기지 않게
        marginRight: -shiftX,
        marginTop: NOTIFICATION_PANEL_GAP,
        maxHeight,
        opacity: visible ? 1 : 0,
      }}
    >
      {selectedMessage ? (
        // Detail view
        <DetailView
          message={selectedMessage}
          onBack={backToList}
          onAskAI={handleAskAI}
          // 리포트 창을 「닫기」·「실행 상세 보기」 등으로 닫으면(Escape 제외) 패널도 닫는다 — 창 안 버튼이 사라져 포커스가 body 로 떨어지지 않게 벨로 돌린다(WD-422)
          onClose={() => onClose({ restoreFocus: true })}
        />
      ) : (
        // List view
        <>
          {/* Panel header */}
          <div className="flex items-center justify-between px-3 py-2.5 border-b shrink-0" {...markAllFocus}>
            <div className="flex items-center gap-2">
              <Bell className="h-3.5 w-3.5" style={{ color: 'var(--primary)' }} />
              <span className="text-sm font-semibold text-foreground">AI 인사이트</span>
              {unreadCount > 0 && (
                <span
                  className="flex items-center justify-center h-4 min-w-4 px-1 rounded-full text-[9px] font-bold"
                  style={{
                    backgroundColor: 'var(--destructive)',
                    color: 'var(--destructive-foreground)',
                  }}
                  data-testid="notification-panel-unread-badge"
                >
                  {/* #351: 패널 헤더는 잘리지 않은 실제 수를 보여준다(헤더 벨의 99+ 축약과 대비). */}
                  {unreadCount}
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  // 실패해도 버튼이 남아 다시 누를 수 있다(WD-1798). 안내는 훅의 onError 가 한다 (WD-1857)
                  onClick={() => void handleMarkAll().catch(() => {})}
                  onKeyDown={ignoreRepeatedEnter}
                  // disabled 는 초점을 body 로 떨어뜨리므로 aria-disabled 로만 잠근다 (WD-1798)
                  aria-disabled={markAllAsRead.isPending || undefined}
                  data-mark-all-read
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors ${ARIA_DISABLED_CLASS}`}
                  // #351: 대상 범위가 "보이는 50건"이 아니라 서버 전량임을 문구로 명확히 한다.
                  aria-label={`안 읽은 알림 ${unreadCount}건 전체를 읽음 처리`}
                  title={`안 읽은 알림 ${unreadCount}건 전체를 읽음 처리합니다`}
                >
                  <CheckCheck className="h-3 w-3" />
                  전체 읽음
                </button>
              )}
              <button
                type="button"
                onClick={() => onClose({ restoreFocus: true })}
                className="flex items-center justify-center h-6 w-6 rounded hover:bg-muted/60 transition-colors text-muted-foreground"
                aria-label="알림 패널 닫기"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* #520: 전체/안 읽음 필터 탭 — 안 읽은 알림만 골라볼 방법이 없던 문제 해소 */}
          <div
            className="flex items-center gap-1 px-3 py-1.5 border-b shrink-0"
            role="tablist"
            aria-label="알림 필터"
          >
            {(
              [
                { key: 'all', label: '전체' },
                { key: 'unread', label: '안 읽음' },
              ] as const
            ).map((tab) => {
              const isActive = filter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handleFilterChange(tab.key)}
                  className="rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  style={{
                    background: isActive
                      ? 'color-mix(in oklch, var(--primary) 15%, transparent)'
                      : 'transparent',
                    color: isActive ? 'var(--primary)' : 'var(--muted-foreground)',
                  }}
                >
                  {tab.label}
                  {tab.key === 'unread' && unreadCount > 0 && ` (${unreadCount})`}
                </button>
              );
            })}
          </div>

          {/* Notification list */}
          <div
            ref={listRef}
            // scroll-pb-2: 맨 아래 「다시 시도」가 초점을 받을 때 초점 테두리가 상자 끝에 잘리지 않게 (WD-1857)
            className="flex-1 overflow-y-auto scroll-pb-2"
            style={{ minHeight: 0 }}
            role="list"
            aria-label="AI 인사이트 알림 목록"
            onKeyDown={ignoreRepeatedEnter}
            {...loadMoreFocus}
          >
            {isLoading || waiting ? (
              <div className="flex items-center justify-center py-10">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                {/* 필터를 바꿀 때마다 목록 대신 스피너가 보이므로 낭독기에도 알린다. 바로 끝나는 조회는 낭독 지연 전에 사라져 읽지 않는다 (WD-1877) */}
                <DelayedStatus className="sr-only">알림을 불러오는 중</DelayedStatus>
              </div>
            ) : offline ? (
              // 연결되면 저절로 다시 받으므로 「다시 시도」는 두지 않는다 (WD-1857)
              <div className="px-4 py-10 text-center">
                <DelayedStatus className="text-sm text-muted-foreground">{offlineListMessage('알림')}</DelayedStatus>
              </div>
            ) : isLoadingError ? (
              // 받은 목록이 있는 재조회 실패는 여기 오지 않아 보던 목록이 남는다. 누르면 스피너로 바뀌어 버튼이 사라지고
              // 초점은 위의 useRemovedItemFocus 가 패널로 보낸다 (WD-1857)
              <ListLoadFailure error={error} onRetry={() => void refetch()} />
            ) : messages.length === 0 ? (
              <EmptyState unreadOnly={filter === 'unread'} />
            ) : (
              <div className="divide-y" role="list">
                {messages.map((msg) => (
                  <div key={msg.id} role="listitem">
                    <NotificationItem
                      message={msg}
                      onSelect={openMessage}
                      onMarkRead={(id) => markAsRead.mutate(id)}
                    />
                  </div>
                ))}
                {/* #351: 50건 고정 페이지라 나머지에 도달할 경로가 없던 것을 해소한다. */}
                {/* 실패하면 보던 목록 아래에 안내와 「다시 시도」를 둔다. 「다시 시도」는 배경 재조회로는 잠그지 않는다 (WD-1857) */}
                {/* 목록이 limit 보다 줄면 다음 쪽이 없으므로(hasMore) 실패 안내도 거둔다 (WD-1857) */}
                {hasMore &&
                  (failure ? (
                    <LoadMoreFailure
                      error={failure.error}
                      noun="알림"
                      announceKey={failure.count}
                      onRetry={requestNextPage}
                      pending={pending}
                    />
                  ) : (
                    <div className="p-2">
                      <button
                        type="button"
                        onClick={handleLoadMore}
                        // disabled 는 초점을 body 로 떨어뜨리므로 aria-disabled 로만 잠근다 (WD-1798)
                        aria-disabled={moreLocked || undefined}
                        data-load-more
                        className={`w-full rounded py-1.5 text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors ${ARIA_DISABLED_CLASS}`}
                      >
                        {moreLocked ? '불러오는 중…' : '더 보기'}
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
          {/* 「더 보기」 등으로 앞 목록을 남긴 채 오프라인으로 멈추면 목록 밖 아래에 안내한다 — 안에 두면 초점 버튼 아래로 가려진다.
              안내가 없으면 상자도 숨겨 빈 여백이 남지 않는다 (WD-1857) */}
          <div className="shrink-0 px-3 py-2 empty:hidden">
            <LoadMoreOfflineNotice waiting={loadingMore} isPaused={isPaused} label="알림" />
          </div>
        </>
      )}
    </div>
  );
}
