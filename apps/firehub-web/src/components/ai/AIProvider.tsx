import type { ReactNode, RefObject } from 'react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { useAIChat } from '../../hooks/queries/useAIChat';
import { useCanvasState } from '../../hooks/useCanvasState';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { returnFocusWhenLost } from '../../lib/focus-lost';
import type { LeaveAction } from '../../lib/unsaved-changes-guard-registry';
import type { AIMessage, AIMode, CanvasLayout, RunFollow } from '../../types/ai';
import { AILeaveDialog } from './AILeaveDialog';
import { type ChatInputStore, createChatInputStore } from './chat-input-store';
import { revealPageBehindAI } from './reveal-page';
import { getWidget } from './widgets/WidgetRegistry';

interface AIContextValue {
  isOpen: boolean;
  mode: AIMode;
  currentSessionId: string | null;
  messages: AIMessage[];
  isStreaming: boolean;
  isThinking: boolean;
  isUploading: boolean;
  isLoadingHistory: boolean;
  streamingMessage: Partial<AIMessage> | null;
  pendingUserMessage: string | null;
  contextTokens: number | null;
  isCompacting: boolean;
  compactionStartedAt: number | null;
  /** 끊겼거나 다시 연 대화의 서버 작업을 이어 보는 중이면 그 정보 (WD-1876) */
  runFollow: RunFollow | null;
  /** messages 에서 이번 답변의 확정된 글이 시작되는 자리 (WD-1876) */
  activeReplyFrom: number;
  /**
   * 마지막으로 패널이 열린 순간의 document.activeElement(WD-579).
   * ChatInput 의 포커스 가드와 AISidePanel 의 닫힘 시 포커스 복귀(#333)가 함께 쓴다.
   */
  openFocusOriginRef: RefObject<Element | null>;
  /**
   * 사이드 패널의 지금 폭(px, WD-1786). 사이드 패널이 한 번도 뜨지 않았으면 null 이고, 뜨면 바꾸지 않았어도 기본 폭이 들어간다.
   * 전체 화면에서는 패널이 언마운트되므로 여기 두고, 돌아올 때 같은 폭으로 연다. 폭이 달라지면 본문 폭도 달라져 그래프를 다시 맞추게 된다.
   */
  sidePanelWidthRef: RefObject<number | null>;
  /**
   * 입력창의 보내지 않은 글·첨부(WD-1874). AI 가 닫히거나 모드가 바뀌면 입력창이 새로 마운트되므로 여기 둔다.
   * 참조가 고정된 보관소라 글자를 쳐도 문맥 값이 바뀌지 않는다.
   */
  inputStore: ChatInputStore;
  /** 빠른 입력에서 보내지 못한 글(WD-1029) — 패널 입력창이 비어 있으면 채우고 비운다 */
  restoreDraft: string | null;
  setRestoreDraft: (draft: string | null) => void;
  openAI: () => void;
  closeAI: () => void;
  /**
   * 열려던 AI 화면 코드를 받지 못했을 때(WD-2007) — 직전에 떠 있던 화면(previous)으로 돌아가고, 없으면 닫는다.
   * 옮겨 간 화면을 드러내려고(revealPage) 바꾼 모드였으면 돌아가지 않고 닫는다 — 돌아가면 그 화면을 다시 가린다.
   * 닫을 때 closeAI 와 달리 보내지 못한 글(restoreDraft)을 남겨, 다음에 열면 입력창에 보이게 한다.
   */
  recoverUnloadedAI: (previous: AIMode | null) => void;
  toggleAI: () => void;
  setMode: (mode: AIMode) => void;
  /** 옮겨 간(옮겨 갈) 화면이 AI 에 가리지 않게 한다(WD-1875). to 는 목적지(뒤로 가기는 없음). AI 창을 닫았으면 true */
  revealPage: (to?: string) => boolean;
  sendMessage: (content: string, files?: File[]) => Promise<boolean>;
  /** 이력 로딩 중이면 그 대화에 묶어 보관했다가 로딩이 끝나면(같은 대화일 때만) 보낸다 — 「AI 에게 묻기」용 (WD-1004) */
  sendAfterHistoryLoaded: (content: string) => void;
  stopStreaming: () => void;
  startNewSession: () => void;
  /** 대화 삭제 성공 뒤 호출 — 지운 것이 지금 열린 대화면(스트리밍이면 서버 취소 후) 캔버스까지 초기화하며 새 대화로 바꾼다 (WD-972) */
  onSessionDeleted: (sessionId: string) => void;
  loadSession: (sessionId: string) => void;
  /** 이번 답변에서 받은 도구 호출(input)이면 자동 이동 권한을 한 번만 돌려준다 — 화면 이동 위젯용 (WD-1788) */
  claimAutoNavigate: (input: object) => boolean;
  // Canvas state (native mode) -- grouped to prevent AIContextValue bloat
  canvas: ReturnType<typeof useCanvasState>;
}

/** 화면을 드러내게 한 이동 — 떠난 경로와 목적지(뒤로 가기는 없음) */
interface RevealMove {
  from: string;
  to?: string;
}

/** 뒤로 가기로 떠날 때 주소가 바뀌기를 기다리는 시간 (WD-1875) */
const BACK_SETTLE_MS = 300;

/**
 * AI 를 열었던 자리로 초점을 돌려준다. 화면을 옮기며 닫혔으면(move) 같은 화면일 때만 돌려준다 —
 * 다른 화면이면 새 화면 제목이 초점을 받는다(WD-1875).
 */
function returnFocusToOpener(opener: Element | null, move: RevealMove | null): void {
  if (!(opener instanceof HTMLElement) || opener === document.body) return;
  if (!move) return returnFocusWhenLost(opener);
  const { from, to } = move;
  const returnIfSamePage = () => {
    const target = new URL(to ?? window.location.href, window.location.origin);
    if (target.pathname === from) returnFocusWhenLost(opener);
  };
  if (to !== undefined) returnIfSamePage();
  // 뒤로 가기는 갈 곳을 미리 알 수 없다 — 주소가 바뀔 틈을 준 뒤 견준다
  else setTimeout(returnIfSamePage, BACK_SETTLE_MS);
}

const AICtx = createContext<AIContextValue | null>(null);

// eslint-disable-next-line react-refresh/only-export-components
export function useAI() {
  const ctx = useContext(AICtx);
  if (!ctx) throw new Error('useAI must be used within AIProvider');
  return ctx;
}

function getStoredMode(): AIMode {
  try {
    const stored = localStorage.getItem('ai-mode');
    // floating 모드는 UI에서 일시 숨김 — 잔존 값은 side 로 강제 폴백
    if (stored === 'floating') return 'side';
    if (stored === 'side' || stored === 'fullscreen' || stored === 'native') {
      return stored;
    }
  } catch {
    // ignore localStorage errors
  }
  return 'side';
}

export function AIProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  // 열림 순간의 포커스 위치를 기억한다(WD-579). layout effect 라 입력창 포커스(ChatInput 의 passive effect)보다 먼저,
  // 또 lazy 패널의 Suspense 바깥이라 청크 도착 전 열림 커밋에서 바로 실행된다.
  const openFocusOriginRef = useRef<Element | null>(null);
  const sidePanelWidthRef = useRef<number | null>(null);
  const [inputStore] = useState(createChatInputStore);
  // 지금 모드가 옮겨 간 화면을 드러내려고(revealPage) 바뀐 것이면 그 이동 — 닫히거나 모드를 직접 바꾸면 비운다(WD-2007)
  const revealedRef = useRef<RevealMove | null>(null);
  useLayoutEffect(() => {
    if (isOpen) openFocusOriginRef.current = document.activeElement;
    else revealedRef.current = null;
  }, [isOpen]);
  // 빠른 입력은 보내는 순간 패널을 열고 언마운트돼 자기 상태로 글을 되돌릴 수 없어 제공자가 들고 있는다(WD-1029)
  // 초안은 넣은 순간의 대화 id 와 함께 보관한다 — 다른 대화로 새어 들어가지 않게(WD-1050)
  const [draft, setDraft] = useState<{ content: string; sessionId: string | null } | null>(null);
  const [mode, setModeState] = useState<AIMode>(getStoredMode);

  const canvas = useCanvasState();
  const modeRef = useRef<AIMode>(getStoredMode());

  // Keep modeRef in sync so handleCanvasWidget doesn't capture stale mode
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const handleCanvasWidget = useCallback((widget: { id: string; toolName: string; input: Record<string, unknown>; canvas?: CanvasLayout }) => {
    if (modeRef.current !== 'native') return;
    // Only place widgets that have a registered widget component
    if (!getWidget(widget.toolName)) return;
    canvas.addWidget({
      id: widget.id,
      toolName: widget.toolName,
      input: widget.input,
      layout: widget.canvas || { width: 'full', height: 'full' },
      timestamp: new Date().toISOString(),
    });
  }, [canvas]);

  // 답변·업로드 중에 눌러 확인을 기다리는 로그아웃·전환 (WD-1821)
  const [leaveAction, setLeaveAction] = useState<LeaveAction | null>(null);
  const handleLeaveAction = useCallback((action: LeaveAction) => {
    // 함수를 state 에 넣으므로 updater 로 감싼다
    setLeaveAction(() => action);
    return true;
  }, []);
  const closeLeaveDialog = useCallback(() => setLeaveAction(null), []);

  // WD-1842: 새 대화에 묶인 초안은 그 대화가 id 를 받으면 따라간다 — 대화 변경으로 보고 버리지 않게
  const handleSessionStarted = useCallback((sessionId: string) => {
    setDraft((prev) => (prev && prev.sessionId === null ? { ...prev, sessionId } : prev));
  }, []);

  const {
    messages,
    isStreaming,
    isThinking,
    isUploading,
    isLoadingHistory,
    streamingMessage,
    pendingUserMessage,
    currentSessionId,
    currentSessionIdRef,
    sendMessage,
    sendAfterHistoryLoaded,
    stopStreaming,
    startNewSession: startNewSessionBase,
    loadSession: loadSessionBase,
    handleSessionDeleted: handleSessionDeletedBase,
    contextTokens,
    isCompacting,
    compactionStartedAt,
    runFollow,
    activeReplyFrom,
    claimAutoNavigate,
    discardAutoNavigateAfterReply,
    blockAutoNavigateForReply,
  } = useAIChat({
    onCanvasWidget: handleCanvasWidget,
    onLeaveAction: handleLeaveAction,
    // WD-1842: setRestoreDraft 는 아래에서 만들어지므로 부를 때 읽는다
    onUnsent: (content) => setRestoreDraft(content),
    onSessionStarted: handleSessionStarted,
  });

  // WD-1809: 답변이 끝난 뒤에 패널을 새로 열거나 모드를 바꿔 위젯이 처음 그려지면, 남은 권한으로 갑자기 이동한다 — 먼저 버린다.
  // 답변을 받는 중이면 그대로 둔다. layout effect 인 이유: 같은 커밋에서 그려지는 위젯의 passive effect(자동 이동)보다 먼저 돌아야 한다.
  // 직전 값을 ref 로 들고 비교하므로 첫 마운트는 해당하지 않는다.
  const prevViewRef = useRef({ isOpen, mode });
  useLayoutEffect(() => {
    const prev = prevViewRef.current;
    prevViewRef.current = { isOpen, mode };
    const opened = !prev.isOpen && isOpen;
    if (opened || prev.mode !== mode) discardAutoNavigateAfterReply();
  }, [isOpen, mode, discardAutoNavigateAfterReply]);

  // WD-1809: 캔버스는 한 페이지만 그린다. 답변이 끝난 뒤 사용자가 페이지를 넘기거나 위젯을 닫아 숨어 있던 이동 위젯이
  // 처음 그려져도 갑자기 이동하지 않게, 그 조작 전에 남은 권한을 버린다.
  const canvasForUser = useMemo(() => ({
    ...canvas,
    goToPage: (index: number) => {
      discardAutoNavigateAfterReply();
      canvas.goToPage(index);
    },
    removeWidget: (pageId: string, widgetId: string) => {
      discardAutoNavigateAfterReply();
      canvas.removeWidget(pageId, widgetId);
    },
  }), [canvas, discardAutoNavigateAfterReply]);

  // 훅이 setCurrentSessionId 안에서 동기로 바꾸는 ref 로 초안을 지금 대화에 묶는다(커밋을 기다리지 않음, WD-1050)
  const setRestoreDraft = useCallback((content: string | null) => {
    setDraft(content == null ? null : { content, sessionId: currentSessionIdRef.current });
  }, [currentSessionIdRef]);

  // 렌더 중 상태 조정(WD-1050): 열림→닫힘 또는 대화 변경이면 초안을 비운다.
  // 닫힘→열림은 비우지 않는다 — 빠른 입력은 같은 배치에서 초안을 넣고 패널을 연다.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const [prevSessionId, setPrevSessionId] = useState(currentSessionId);
  if (prevIsOpen !== isOpen || prevSessionId !== currentSessionId) {
    setPrevIsOpen(isOpen);
    setPrevSessionId(currentSessionId);
    // 대화가 바뀐 경우엔 초안의 sessionId 가 새 대화와 다를 때만 비운다 — 같은 배치에 들어온 새 대화용 초안은 남긴다(WD-1050)
    const sessionChanged = prevSessionId !== currentSessionId;
    if ((prevIsOpen && !isOpen) || (sessionChanged && draft && draft.sessionId !== currentSessionId)) setDraft(null);
  }
  // 초안은 「보내지 못한 그 순간의 현재 대화」에 묶인다. 사용자가 다른 대화를 연 뒤 실패하면
  // 그 대화 입력창에 나타난다(그 대화에서 다시 보내라는 뜻) — 현재 대화와 같을 때만 입력창에 넘긴다(WD-1050).
  const restoreDraft = draft && draft.sessionId === currentSessionId ? draft.content : null;

  const openAI = useCallback(() => setIsOpen(true), []);
  const closeAI = useCallback(() => setIsOpen(false), []);
  const toggleAI = useCallback(() => setIsOpen(prev => !prev), []);

  const setMode = useCallback((newMode: AIMode) => {
    revealedRef.current = null;
    setModeState(newMode);
    try {
      localStorage.setItem('ai-mode', newMode);
    } catch {
      // ignore localStorage errors
    }
  }, []);

  const recoverUnloadedAI = useCallback((previous: AIMode | null) => {
    const move = revealedRef.current;
    if (!previous || move) {
      const opener = openFocusOriginRef.current;
      // 비우지 않으면 칩이 닫힘을 보고 먼저 초점을 가져가 새 화면 제목이 받지 못한다
      if (move) openFocusOriginRef.current = null;
      returnFocusToOpener(opener, move);
      setIsOpen(false);
      // 직전 값도 함께 맞춰 위의 「열림→닫힘이면 초안을 비운다」에 걸리지 않게 한다
      setPrevIsOpen(false);
    }
    // 닫더라도 모드는 되돌린다 — 다시 열면 못 받은 화면이 아니라 받아 둔 화면이 뜬다
    if (previous) setMode(previous);
  }, [setMode]);

  // revealPage 가 부르는 순간의 「그려진」 값을 읽게 ref 에 담는다 — 알림 링크처럼 위젯이 사라지거나 모드가 바뀐 뒤에도 눌린다(WD-1874).
  // window.location 은 navigate 직후 이미 새 주소라 쓰지 않는다(WD-1875).
  // layout effect 인 이유: 같은 커밋에서 그려진 위젯의 자동 이동(passive effect)보다 먼저 담겨야 한다.
  const isDesktop = useMediaQuery('(min-width: 1024px)', true);
  const { pathname } = useLocation();
  const revealStateRef = useRef({ isOpen, mode, isDesktop, pathname });
  useLayoutEffect(() => {
    revealStateRef.current = { isOpen, mode, isDesktop, pathname };
  }, [isOpen, mode, isDesktop, pathname]);
  const revealPage = useCallback((to?: string) => {
    const view = revealStateRef.current;
    const move: RevealMove = { from: view.pathname, to };
    // 사이드를 받는 동안 또 옮겼으면 마지막 이동으로 바꿔 적는다
    if (revealedRef.current) revealedRef.current = move;
    const setModeToReveal = (newMode: AIMode) => {
      setMode(newMode);
      revealedRef.current = move;
    };
    if (!revealPageBehindAI({ ...view, setMode: setModeToReveal, closeAI })) return false;
    // 창을 닫았다. 복귀 지점을 비우지 않으면 패널이 연 버튼으로 초점을 돌려 새 화면 제목으로 옮기지 못한다
    // (useRouteChangeFocus 는 초점을 잃었을 때만 옮긴다).
    const opener = openFocusOriginRef.current;
    openFocusOriginRef.current = null;
    blockAutoNavigateForReply();
    returnFocusToOpener(opener, move);
    return true;
  }, [setMode, closeAI, blockAutoNavigateForReply]);

  const startNewSession = useCallback(() => {
    canvas.resetCanvas();
    startNewSessionBase();
  }, [canvas, startNewSessionBase]);

  const onSessionDeleted = useCallback((sessionId: string) => {
    // 훅이 새 대화로 바꿨을 때만 캔버스를 비운다(startNewSession 래퍼와 같은 효과)
    if (handleSessionDeletedBase(sessionId)) canvas.resetCanvas();
  }, [canvas, handleSessionDeletedBase]);

  const loadSession = useCallback(async (sessionId: string) => {
    canvas.resetCanvas();
    await loadSessionBase(sessionId);
  }, [canvas, loadSessionBase]);

  // Keyboard shortcut: Cmd/Ctrl+K
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        // Native mode handles its own Cmd/Ctrl+K for chat overlay toggle
        if (modeRef.current === 'native') return;
        e.preventDefault();
        setIsOpen(prev => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const ctxValue = useMemo(
    () => ({
      isOpen,
      mode,
      currentSessionId,
      messages,
      isStreaming,
      isThinking,
      isUploading,
      isLoadingHistory,
      streamingMessage,
      pendingUserMessage,
      contextTokens,
      isCompacting,
      compactionStartedAt,
      runFollow,
      activeReplyFrom,
      openFocusOriginRef,
      sidePanelWidthRef,
      inputStore,
      restoreDraft,
      setRestoreDraft,
      openAI,
      closeAI,
      recoverUnloadedAI,
      toggleAI,
      setMode,
      revealPage,
      sendMessage,
      sendAfterHistoryLoaded,
      stopStreaming,
      startNewSession,
      onSessionDeleted,
      loadSession,
      claimAutoNavigate,
      canvas: canvasForUser,
    }),
    [
      isOpen,
      mode,
      currentSessionId,
      messages,
      isStreaming,
      isThinking,
      isUploading,
      isLoadingHistory,
      streamingMessage,
      pendingUserMessage,
      contextTokens,
      isCompacting,
      compactionStartedAt,
      inputStore,
      runFollow,
      activeReplyFrom,
      restoreDraft,
      setRestoreDraft,
      openAI,
      closeAI,
      recoverUnloadedAI,
      toggleAI,
      setMode,
      revealPage,
      sendMessage,
      sendAfterHistoryLoaded,
      stopStreaming,
      startNewSession,
      onSessionDeleted,
      loadSession,
      claimAutoNavigate,
      canvasForUser,
    ]
  );

  return (
    <AICtx.Provider value={ctxValue}>
      {children}
      <AILeaveDialog action={leaveAction} onClose={closeLeaveDialog} />
    </AICtx.Provider>
  );
}
