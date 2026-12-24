import { Bell } from 'lucide-react';
import type { ReactNode } from 'react';
import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useUnreadCount } from '../../hooks/queries/useProactiveMessages';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { isCoveredByInert, isImeComposing } from '../../hooks/useOverlayEscape';
import { isChunkLoadError } from '../../lib/chunk-load-error';
import { isFocusDropped, isFocusLost } from '../../lib/focus-lost';
import { FOCUS_RING } from '../../lib/focus-ring';
import { cn } from '../../lib/utils';
import type { AIMode } from '../../types/ai';
import { FloatingIcon, FullscreenIcon, NativeIcon,SideIcon } from './AIChipIcons';
import { useAI } from './AIProvider';
import { AIStatusChipDropdown } from './AIStatusChipDropdown';

// 벨을 눌러야 뜨는 패널이라 react-markdown·remark-gfm·ReportModal 을 첫 진입에서 빼려고 lazy 로 읽는다 (WD-1279)
const loadNotificationPanel = () =>
  import('./AINotificationPanel').then((m) => ({ default: m.AINotificationPanel }));
// 청크를 못 받으면 브라우저가 같은 주소의 실패한 모듈 import 를 기억해 새로고침 전에는 다시 받지 못한다 —
// 그래서 lazy 를 다시 만들어 재시도하지 않고, 경계가 새로고침을 안내한다
const AINotificationPanel = lazy(loadNotificationPanel);
/** 벨에 올리거나 포커스하면 패널 청크를 미리 받는다 — 실패는 패널을 열 때 경계가 처리하므로 여기서는 삼킨다 */
const prefetchNotificationPanel = () => {
  loadNotificationPanel().catch(() => undefined);
};

/**
 * 패널 청크를 못 받으면(배포로 옛 청크가 사라짐·네트워크 끊김) 패널만 닫고 알린다 (WD-1279).
 * 경계가 없으면 오류가 AppLayout 의 PageErrorBoundary 까지 올라가 화면 전체가 오류 화면으로 바뀐다.
 * 청크 로드 실패가 아닌 오류(패널 안 버그)는 안내로 덮지 않고 다시 던져 원래 경계가 보이고 기록하게 한다.
 */
class NotificationPanelLoadBoundary extends Component<
  { children: ReactNode; onError: () => void },
  { error: unknown }
> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(error: unknown) {
    if (!isChunkLoadError(error)) return;
    console.error('[AIStatusChip] 알림 패널 청크를 받지 못했습니다', error);
    toast.error('알림을 불러오지 못했습니다. 페이지를 새로고침해 주세요.');
    this.props.onError();
  }
  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    // 청크 로드 실패가 아니면 위 경계로 올린다
    if (!isChunkLoadError(error)) throw error;
    return null;
  }
}

/**
 * 알림 패널 청크를 받는 동안 보이는 자리 (WD-1279 리뷰 후속).
 * 벨은 이미 aria-expanded=true 라, 빈 화면 대신 패널 자리에 로딩 상태를 알리고(role=status)
 * 패널처럼 Esc(벨로 포커스 복귀)·바깥 클릭으로 닫히고 안을 누르면 남는다 — 청크가 늦게 와도 열린 것처럼 보이는데 아무것도 안 듣는 틈을 없앤다.
 * 남긴 차이: 화면 가장자리 위치 보정·자기 포커스는 하지 않는다(청크를 받는 잠깐 동안의 자리라).
 */
function NotificationPanelLoading({
  onClose,
  bellButtonRef,
}: {
  onClose: (options?: { restoreFocus?: boolean }) => void;
  bellButtonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  /** 자리 안 누름을 바깥 클릭과 가르는 루트(WD-1765) */
  const rootRef = useRef<HTMLDivElement>(null);
  // 그린 직후 누른 Esc 가 전체화면 Esc(useOverlayEscape)로 새지 않게 그리기 전에 붙인다 — 드롭다운과 같은 까닭(WD-257)
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 한글 조합 취소용 Escape·이미 위 레이어(드롭다운 등)가 처리한 Escape 로는 닫지 않는다
      if (e.key !== 'Escape' || isImeComposing(e) || e.defaultPrevented) return;
      // 가려진(inert) 동안에는 위 겹의 몫(WD-1736)
      if (isCoveredByInert(bellButtonRef.current)) return;
      e.preventDefault();
      onClose({ restoreFocus: true });
    };
    // 패널처럼 바깥 mousedown 으로 닫는다 — 벨 클릭은 벨의 열고 닫기에 맡긴다(여기서 닫으면 클릭이 다시 연다)
    const onMouseDown = (e: MouseEvent) => {
      if (bellButtonRef.current?.contains(e.target as Node)) return;
      // 자리 안 누름은 바깥이 아니다 — 포털이 없어 contains 로 충분하다(WD-1765)
      if (rootRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose, bellButtonRef]);
  return (
    <div
      ref={rootRef}
      role="status"
      // 패널(AINotificationPanel)과 같은 자리·크기의 틀 — 청크가 오면 그대로 패널로 바뀐다
      className="absolute w-80 max-w-[calc(100vw-1rem)] h-[480px] rounded-xl border border-primary/30 bg-popover shadow-2xl flex items-center justify-center text-sm text-muted-foreground"
      style={{ top: '100%', right: '50%', transform: 'translateX(50%)', marginTop: 8 }}
    >
      알림을 불러오는 중…
    </div>
  );
}

type ChipState = 'idle' | 'streaming' | 'thinking' | 'error' | 'side' | 'floating' | 'fullscreen' | 'native';

function getChipState(ctx: {
  isStreaming: boolean;
  isThinking: boolean;
  isOpen: boolean;
  mode: AIMode;
}): ChipState {
  // error state reserved for future use
  if (ctx.isStreaming) return 'streaming';
  if (ctx.isThinking) return 'thinking';
  if (ctx.isOpen && ctx.mode === 'native') return 'native';
  if (ctx.isOpen && ctx.mode === 'fullscreen') return 'fullscreen';
  if (ctx.isOpen && ctx.mode === 'floating') return 'floating';
  if (ctx.isOpen && ctx.mode === 'side') return 'side';
  return 'idle';
}

/*
 * 칩 배경 틴트는 전부 10%로 통일한다 (#372).
 * 무엇: 칩 라벨은 `color: var(--primary|--warning|--destructive)`를 그대로 쓰는 전경이고,
 *       배경은 같은 토큰의 틴트다. 틴트가 진할수록 전경-배경 명도차가 줄어 대비가 떨어진다.
 * 왜:   디자인 토큰 역할 계약(docs/design-system/01-design-tokens.md §1-3)이 보장하는 한도는
 *       `bg-X/10`까지다. 기존 15~30% 틴트에서는 라이트 모드 대비가 3.68~4.34:1로 AA(4.5:1)에
 *       미달했다(ocean/sunset primary, warning, destructive 전부).
 *       상태 구분은 배경 농도가 아니라 보더 농도·글로우가 담당하므로 시각적 위계는 유지된다.
 */
/**
 * streaming 상태의 글로우(WD-1588). chipStyles(inline style)에 boxShadow 를 두면 Tailwind 초점 링(box-shadow)을
 * 통째로 덮어 링이 사라진다 — 그래서 글로우는 클래스(--tw-shadow)로 두어 링(--tw-ring-shadow)과 합성한다.
 * chipStyles 에는 boxShadow 를 넣지 않는다.
 */
const STREAMING_GLOW_CLASS = 'shadow-[0_0_12px_color-mix(in_oklch,var(--primary)_20%,transparent)]';

const chipStyles: Record<ChipState, React.CSSProperties> = {
  idle: {
    background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
    border: '1px solid color-mix(in oklch, var(--primary) 30%, transparent)',
    color: 'var(--primary)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  streaming: {
    background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
    border: '1px solid color-mix(in oklch, var(--primary) 50%, transparent)',
    color: 'var(--primary)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  thinking: {
    background: 'color-mix(in oklch, var(--warning) 10%, transparent)',
    border: '1px solid color-mix(in oklch, var(--warning) 30%, transparent)',
    color: 'var(--warning)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  error: {
    background: 'color-mix(in oklch, var(--destructive) 10%, transparent)',
    border: '1px solid color-mix(in oklch, var(--destructive) 40%, transparent)',
    color: 'var(--destructive)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  side: {
    background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
    border: '1px solid var(--primary)',
    color: 'var(--primary)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  floating: {
    background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
    border: '1px solid var(--primary)',
    color: 'var(--primary)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  fullscreen: {
    background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
    border: '1px solid var(--primary)',
    color: 'var(--primary)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
  native: {
    background: 'color-mix(in oklch, var(--primary) 10%, transparent)',
    border: '1px solid color-mix(in oklch, var(--primary) 70%, transparent)',
    color: 'var(--primary)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
  },
};

function StatusDot() {
  return (
    <span
      className="shrink-0 rounded-full"
      style={{ width: 6, height: 6, backgroundColor: 'oklch(0.7 0.2 149)' }}
    />
  );
}

function PulseIcon() {
  return (
    <span
      className="shrink-0"
      style={{
        animation: 'ai-chip-pulse 1.5s ease-in-out infinite',
        fontSize: 12,
        lineHeight: 1,
      }}
    >
      ✦
    </span>
  );
}

function ThinkingIcon() {
  return (
    <span className="shrink-0" style={{ fontSize: 12, lineHeight: 1 }}>
      ⚡
    </span>
  );
}

function ErrorIcon() {
  return (
    <span className="shrink-0 flex items-center gap-0.5" style={{ fontSize: 12, lineHeight: 1 }}>
      <span>✦</span>
      <span style={{ fontWeight: 700, fontSize: 10 }}>!</span>
    </span>
  );
}

function ProgressBar() {
  return (
    <div
      className="overflow-hidden rounded-full"
      style={{ width: 20, height: 3, backgroundColor: 'currentColor', opacity: 0.2 }}
    >
      <div
        className="rounded-full"
        style={{
          width: '30%',
          height: '100%',
          backgroundColor: 'currentColor',
          opacity: 0.8,
          animation: 'ai-chip-slide 1s ease-in-out infinite',
        }}
      />
    </div>
  );
}

function ChipIcon({ state }: { state: ChipState }) {
  switch (state) {
    case 'idle':
      return <StatusDot />;
    case 'streaming':
      return <PulseIcon />;
    case 'thinking':
      return <ThinkingIcon />;
    case 'error':
      return <ErrorIcon />;
    case 'side':
      return <SideIcon />;
    case 'floating':
      return <FloatingIcon />;
    case 'fullscreen':
      return <FullscreenIcon />;
    case 'native':
      return <NativeIcon />;
  }
}

function getChipLabel(
  state: ChipState,
  currentSessionId: string | null,
  messageCount: number,
  currentToolName: string | null,
): string {
  if (state === 'streaming') return '응답 생성 중';
  if (state === 'thinking') return currentToolName || '처리 중';
  if (currentSessionId) {
    return `AI 대화 · ${messageCount}건`;
  }
  return 'AI 어시스턴트';
}

export function AIStatusChip() {
  const {
    isOpen,
    mode,
    isStreaming,
    isThinking,
    openAI,
    closeAI,
    setMode,
    currentSessionId,
    messages,
    streamingMessage,
    sendMessage,
    sendAfterHistoryLoaded,
    startNewSession,
    contextTokens,
    isLoadingHistory,
    isUploading,
    setRestoreDraft,
    openFocusOriginRef,
  } = useAI();
  const isDesktop = useMediaQuery('(min-width: 1024px)', true);

  const { data: unreadCount = 0 } = useUnreadCount();

  const [showDropdown, setShowDropdown] = useState(false);
  const [showNotificationPanel, setShowNotificationPanel] = useState(false);
  const [isHovering, setIsHovering] = useState(false); // hover wait animation
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 칩 클릭 뒤 호버 대기를 다시 시작하려고 기다리는 프레임 */
  const hoverFrameRef = useRef(0);
  /** 좁은 화면에서 AI 가 닫힌 직후의 mouseenter 는 무시한다 — 드러난 칩 밑에 마우스가 가만히 있던 것일 수 있다(WD-1875) */
  const ignoreMouseEnterRef = useRef(false);
  const inputFocusedRef = useRef(false);
  /** 초점이 드롭다운 안에 있는지 — 드롭다운이 사라질 때는 blur 가 오지 않아, 사라진 뒤에도 있었음을 안다(WD-1875) */
  const focusInDropdownRef = useRef(false);
  /** 칩과 드롭다운을 함께 감싸는 영역 — 포커스가 이 밖으로 나가면 드롭다운을 닫는다(WD-427) */
  const chipAreaRef = useRef<HTMLDivElement>(null);
  /** Esc 로 닫은 뒤 포커스를 돌려줄 칩(WD-427) */
  const chipRef = useRef<HTMLDivElement>(null);
  /** 키보드(ArrowDown)로 연 드롭다운은 열리자마자 포커스를 받는다 — 호버로 연 때는 포커스를 빼앗지 않는다(WD-427) */
  const [focusDropdownOnOpen, setFocusDropdownOnOpen] = useState(false);
  /** 알림 패널을 키보드로 닫은 뒤 포커스를 돌려줄 벨 버튼(WD-422) */
  const bellButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    return () => {
      clearTimeout(hoverTimerRef.current);
      clearTimeout(closeTimerRef.current);
      cancelAnimationFrame(hoverFrameRef.current);
    };
  }, []);

  // 좁은 화면에서 AI 가 닫히면(이동·X·Esc·칩) 드롭다운·호버 표시를 거둔다(WD-1875) — 드러난 화면을 덮지 않게.
  // 터치에는 칩을 벗어나는 마우스 이벤트가 없어, 칩을 눌러 열 때 건 3초 타이머의 드롭다운이 AI 뒤에 뜬 채 남는다.
  // 넓은 화면은 AI 가 칩을 덮지 않고 마우스가 벗어나면 스스로 닫히므로 그대로 둔다.
  // 상태는 렌더 중에 끄고(React 권장 방식), 타이머·ref·초점은 아래 layout effect 에서 정리한다.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen && !isDesktop) {
      setShowDropdown(false);
      setIsHovering(false);
    }
  }
  const wasOpenRef = useRef(isOpen);
  useLayoutEffect(() => {
    const closed = wasOpenRef.current && !isOpen;
    wasOpenRef.current = isOpen;
    if (!closed) return;
    // 드롭다운 안에 있던 초점은 요소와 함께 사라졌다 — Esc 로 닫을 때처럼 칩으로 돌린다(Ctrl+K 로 닫을 때).
    // 드롭다운에서 연 AI(아래 effect 가 복귀 지점을 칩으로 정한다)도 같다 — 전체 화면 모드는 옆 패널의 복귀 처리를 거치지 않는다.
    // 이동으로 닫혔으면(revealPage 가 복귀 지점을 비운다) 두어, 초점이 새 화면 제목으로 가게 한다.
    const origin = openFocusOriginRef.current;
    const returnToChip = origin !== null && (focusInDropdownRef.current || origin === chipRef.current);
    if (returnToChip && isFocusLost()) chipRef.current?.focus();
    // 넓은 화면은 드롭다운·호버를 그대로 둔다(위 까닭)
    if (isDesktop) return;
    focusInDropdownRef.current = false;
    clearTimeout(hoverTimerRef.current);
    clearTimeout(closeTimerRef.current);
    cancelAnimationFrame(hoverFrameRef.current);
    // 드롭다운 입력창은 blur 없이 사라지므로 직접 되돌린다
    inputFocusedRef.current = false;
    ignoreMouseEnterRef.current = true;
  }, [isOpen, isDesktop, openFocusOriginRef]);

  // 드롭다운 안에서 AI 를 열면(빠른 질문·Ctrl+K·버튼) 초점을 쥔 요소는 드롭다운과 함께 사라진다 — AI 를 닫을 때 돌아올 자리를
  // 칩으로 정해 둔다(WD-1875). 칩에 초점을 실제로 주지는 않는다 — 주면 칩이 가려지지 않는 배치(넓은 화면·전체 화면 모드)에서
  // 저절로 이동해도 새 화면 제목이 초점을 받지 못하고, 한 번 더 들어온 Enter 가 칩의 모드 순환을 누른다.
  // AIProvider 가 여는 순간의 자리를 적은(layout effect) 뒤에 고치도록 passive effect 로 둔다.
  useEffect(() => {
    if (!isOpen) return;
    // AI 가 열리면 빠른 질문 칸은 blur 없이 사라진다 — 남겨 두면 마우스가 벗어나도 드롭다운이 닫히지 않는다
    inputFocusedRef.current = false;
    const wasInDropdown = focusInDropdownRef.current;
    focusInDropdownRef.current = false;
    const origin = openFocusOriginRef.current;
    const originInDropdown = !!chipAreaRef.current?.contains(origin) && !chipRef.current?.contains(origin);
    // 드롭다운이 초점을 쥔 채 마우스로 닫히면 blur 가 오지 않아 표시가 남는다 — 여는 순간 초점이 다른 곳에 있었으면 그 자리로 둔다
    if (!wasInDropdown || !(originInDropdown || isFocusDropped(origin))) return;
    if (originInDropdown) {
      // 초점을 놓아 채팅 입력칸이 받게 하고, 채팅을 가리지 않게 드롭다운을 닫는다
      if (origin instanceof HTMLElement) origin.blur();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 초점이 드롭다운에 있었는지는 연 뒤의 DOM 을 봐야 알 수 있다
      setShowDropdown(false);
    }
    openFocusOriginRef.current = chipRef.current;
  }, [isOpen, openFocusOriginRef]);

  /** 빠른 질문을 보낸 뒤 드롭다운만 닫는다 — 초점은 옮기지 않는다(위 effect 참고, WD-1875) */
  const handleQuickQuestionSent = useCallback(() => setShowDropdown(false), []);

  /**
   * Esc 로 드롭다운을 닫는다. 포커스가 칩·드롭다운 안에 있었으면 칩으로 돌린다 — 드롭다운 안 요소가 사라지며
   * body 로 떨어지지 않게(WD-427). 호버로 열고 포커스는 본문에 있던 경우는 그 자리를 빼앗지 않는다.
   */
  const handleCloseDropdown = useCallback(() => {
    if (chipAreaRef.current?.contains(document.activeElement)) chipRef.current?.focus();
    setShowDropdown(false);
  }, []);

  /**
   * 드롭다운 Escape 닫기 — 칩·드롭다운 내부 포커스 모두 이 리스너 하나로 처리한다.
   * 호버로 연 드롭다운은 포커스가 드롭다운 밖(본문·채팅 입력창)에 있을 수 있어 요소 단위 onKeyDown 으로는
   * Escape 를 받지 못한다. 열려 있는 동안 document 에서 받아 닫고 preventDefault 로 소비해,
   * 전체 화면의 Escape(사이드 패널 복귀, WD-61)가 함께 실행되지 않게 한다.
   * useLayoutEffect 로 드롭다운이 그려지기 전에 붙인다 — useEffect 는 그린 뒤에 실행돼, 드롭다운이 보인 직후
   * 누른 Escape 를 놓치고 전체 화면 Escape 로 넘어갈 틈이 있다(부하 시 E2E 실패, WD-257).
   */
  useLayoutEffect(() => {
    if (!showDropdown) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      // 빠른 질문 입력창의 한글 조합 취소용 Escape 로는 닫지 않는다 (오버레이 Escape 와 같은 공용 판정)
      if (isImeComposing(e)) return;
      // 위 겹(Radix 대화상자 등)이 이미 쓴 Escape 로는 드롭다운을 닫지 않는다 — 한 번 누름은 한 겹만(WD-1736)
      if (e.defaultPrevented) return;
      // 모바일 서랍 등에 가려져(inert) 있으면 Escape 는 위 겹의 몫 — 소비하지 않아야 서랍이 닫힌다(WD-1736)
      if (isCoveredByInert(chipAreaRef.current)) return;
      e.preventDefault();
      handleCloseDropdown();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showDropdown, handleCloseDropdown]);

  /**
   * 알림 패널(과 청크를 받는 동안의 자리)을 닫는다. Esc·「닫기」로 닫으면 연 벨 버튼으로 포커스를 돌린다 —
   * 패널 안 요소가 사라지며 body 로 떨어지지 않게(WD-422). 고정 참조라 스트리밍 중 다시 그려져도 리스너를 다시 붙이지 않는다.
   */
  const handleCloseNotificationPanel = useCallback((options?: { restoreFocus?: boolean }) => {
    setShowNotificationPanel(false);
    if (options?.restoreFocus) bellButtonRef.current?.focus();
  }, []);

  const handleMouseEnter = useCallback(() => {
    if (ignoreMouseEnterRef.current) return;
    clearTimeout(closeTimerRef.current);
    if (!showDropdown) {
      setIsHovering(true); // start border animation
    }
    hoverTimerRef.current = setTimeout(() => {
      setIsHovering(false);
      setShowDropdown(true);
    }, 3000);
  }, [showDropdown]);

  /** mouseenter 를 무시하는 동안 마우스가 실제로 움직이면 지금처럼 호버를 시작한다(WD-1875) */
  const handleMouseMove = useCallback(() => {
    if (!ignoreMouseEnterRef.current) return;
    ignoreMouseEnterRef.current = false;
    handleMouseEnter();
  }, [handleMouseEnter]);

  const handleMouseLeave = useCallback(() => {
    ignoreMouseEnterRef.current = false;
    clearTimeout(hoverTimerRef.current);
    setIsHovering(false); // stop border animation
    if (!inputFocusedRef.current) {
      closeTimerRef.current = setTimeout(() => setShowDropdown(false), 300);
    }
  }, []);

  /**
   * 키보드로 드롭다운 열기(WD-427) — 예전에는 3초 호버로만 열려 키보드 사용자는 세션·토큰 사용량을 볼 수 없었다.
   * Enter·Space 는 지금처럼 패널 모드 순환으로 두고(바꾸면 익숙한 동작이 달라진다), 아래 방향키로 연다.
   */
  const openDropdownByKeyboard = () => {
    clearTimeout(hoverTimerRef.current);
    clearTimeout(closeTimerRef.current);
    setIsHovering(false);
    setFocusDropdownOnOpen(true);
    setShowDropdown(true);
  };

  /** 포커스가 칩·드롭다운 밖으로 나가면 닫는다 — Tab 으로 벗어났는데 드롭다운이 떠 있지 않게(WD-427) */
  const handleChipAreaBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    focusInDropdownRef.current = false;
    const next = e.relatedTarget as Node | null;
    if (showDropdown && next && !e.currentTarget.contains(next)) {
      setShowDropdown(false);
    }
  };

  const state = getChipState({ isStreaming, isThinking, isOpen, mode });
  const showProgressBar = state === 'streaming' || state === 'thinking';

  // Extract current tool name from streaming message
  const currentToolName = streamingMessage?.toolCalls?.length
    ? streamingMessage.toolCalls[streamingMessage.toolCalls.length - 1].name
    : null;

  const label = getChipLabel(state, currentSessionId, messages.length, currentToolName);

  const handleClick = () => {
    // When dropdown is visible, ignore chip click (use dropdown buttons instead)
    if (showDropdown) return;

    // Mode rotation: closed → side → fullscreen → closed
    // (floating/native modes are hidden in UI)
    if (!isOpen) {
      setMode('side');
      openAI();
    } else if (mode === 'side') {
      setMode('fullscreen');
    } else {
      closeAI();
    }

    // 직접 누른 것은 의도한 호버다 — 뒤이은 mousemove 가 타이머를 겹쳐 걸지 않게 무시를 푼다(WD-1875)
    ignoreMouseEnterRef.current = false;
    // Reset hover animation and restart 2s timer
    clearTimeout(hoverTimerRef.current);
    cancelAnimationFrame(hoverFrameRef.current);
    setIsHovering(false);
    // Brief delay to restart animation (allows CSS to reset)
    hoverFrameRef.current = requestAnimationFrame(() => {
      setIsHovering(true);
      hoverTimerRef.current = setTimeout(() => {
        setIsHovering(false);
        setShowDropdown(true);
      }, 3000);
    });
  };

  const style: React.CSSProperties = {
    ...chipStyles[state],
    borderRadius: 20,
    // WD-899: 세로 패딩은 0 으로 두고 높이는 minHeight 하나로만 정한다(padding 과 minHeight 가 겹쳐 정하지 않게). 클릭 영역 최소 32px(§2.12)
    padding: '0 16px',
    minHeight: 32,
    fontSize: 12,
    minWidth: 140,
    justifyContent: 'center',
    transition: 'all 200ms ease',
    cursor: 'pointer',
    userSelect: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: 'nowrap',
  };

  return (
    <div className="z-20 inline-flex items-center gap-1.5">
      {/* AI Status Chip — hover/click/dropdown 전용 */}
      <div
        ref={chipAreaRef}
        className="relative inline-flex flex-col items-center"
        onMouseEnter={handleMouseEnter}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onFocus={(e) => {
          focusInDropdownRef.current = !chipRef.current?.contains(e.target);
        }}
        onBlur={handleChipAreaBlur}
      >
        <div
          ref={chipRef}
          // WD-1588: 키보드 초점 3px 링(포인터 클릭엔 안 그림). streaming 글로우는 STREAMING_GLOW_CLASS 참고
          className={cn('relative overflow-hidden rounded-full', FOCUS_RING, state === 'streaming' && STREAMING_GLOW_CLASS)}
          role="button"
          tabIndex={0}
          onClick={handleClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleClick();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              openDropdownByKeyboard();
            }
          }}
          style={style}
          aria-label={`AI 상태: ${label}`}
          // 드롭다운은 세션 정보·빠른 질문 칸이 함께 있는 대화상자다(메뉴 항목만 있는 menu 가 아니다, WD-427)
          aria-haspopup="dialog"
          aria-expanded={showDropdown}
          aria-keyshortcuts="ArrowDown"
        >
          <ChipIcon state={state} />
          <span>{label}</span>
          {showProgressBar && <ProgressBar />}
          {isHovering && (
            <div
              className="absolute bottom-0 left-2 right-2 overflow-hidden rounded-full"
              style={{ height: 2 }}
            >
              <div
                className="h-full rounded-full"
                style={{
                  backgroundColor: 'var(--primary)',
                  animation: 'ai-chip-hover-progress 3s linear forwards',
                }}
              />
            </div>
          )}
        </div>
        <span className="sr-only" aria-live="polite">{label}</span>
        {showDropdown && (
          <AIStatusChipDropdown
            isAIOpen={isOpen}
            mode={mode}
            onModeChange={setMode}
            onOpen={openAI}
            onNewSession={startNewSession}
            onSendMessage={async (content) => {
              // 보내지 못했으면(false 또는 예외) 글을 패널 입력창에 남긴다 — 빠른 입력은 이미 닫혀 자기 상태로 못 되돌린다(WD-1029)
              try {
                const sent = await sendMessage(content);
                if (!sent) setRestoreDraft(content);
              } catch (err) {
                console.error('빠른 입력 전송 실패:', err);
                setRestoreDraft(content);
              }
            }}
            isLoadingHistory={isLoadingHistory}
            isUploading={isUploading}
            messages={messages}
            isStreaming={isStreaming}
            isThinking={isThinking}
            contextTokens={contextTokens}
            currentSessionId={currentSessionId}
            inputFocusedRef={inputFocusedRef}
            onCloseDropdown={handleQuickQuestionSent}
            autoFocus={focusDropdownOnOpen}
          />
        )}
      </div>

      {/* Notification Bell — 완전 독립 영역 */}
      <div className="relative">
        <button
          ref={bellButtonRef}
          type="button"
          // WD-899: 알림 벨 클릭 영역을 28→32px 로 키운다(최소 32×32, §2.12)
          // WD-1588: 키보드 초점 3px 링(기본 1px 윤곽 대신 디자인 시스템 링)
          className={cn('relative flex items-center justify-center h-8 w-8 rounded-full hover:bg-muted/80 transition-colors', FOCUS_RING)}
          aria-label={unreadCount > 0 ? `안 읽은 AI 인사이트 ${unreadCount}개` : 'AI 인사이트 알림'}
          aria-haspopup="dialog"
          aria-expanded={showNotificationPanel}
          // 누르기 전에 패널 청크를 미리 받아, 첫 클릭 때 빈 시간(Esc·포커스가 듣지 않는 틈)을 줄인다 (WD-1279)
          onPointerEnter={prefetchNotificationPanel}
          onFocus={prefetchNotificationPanel}
          onClick={() => {
            setShowDropdown(false);
            setShowNotificationPanel((prev) => !prev);
          }}
        >
          <Bell className="h-4 w-4 text-muted-foreground" />
          {unreadCount > 0 && (
            <span
              // #367: 16px 원에 `99+` 3자를 9px로 넣으면 판독성이 낮아 한 단계 키운다.
              // 벨 아이콘 위 절대배치라 레이아웃에는 영향이 없다.
              // WD-899: 벨 버튼이 28→32px 로 커져 기준 박스가 2px 씩 넓어졌다. 아이콘(16px) 대비 배지 위치를
              // 그대로 유지하려고 -top-0.5/-right-0.5 를 top-0/right-0 으로 바꾼다.
              className="absolute top-0 right-0 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground"
              aria-live="polite"
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
        {showNotificationPanel && (
          <NotificationPanelLoadBoundary onError={() => setShowNotificationPanel(false)}>
            <Suspense
              fallback={
                <NotificationPanelLoading onClose={handleCloseNotificationPanel} bellButtonRef={bellButtonRef} />
              }
            >
              <AINotificationPanel
                anchorRef={bellButtonRef}
                onClose={handleCloseNotificationPanel}
                onAskAI={(content) => {
                  // 패널은 스스로 닫히며(onClose) 벨로 초점을 돌린다 (WD-1765)
                  if (!isOpen) {
                    setMode('side');
                    openAI();
                  }
                  // 이력 로딩 중이면 그 대화에 묶어 보관했다가 로딩이 끝나면 보낸다 — 대화가 바뀌면 버려진다 (WD-1004)
                  sendAfterHistoryLoaded(content);
                }}
              />
            </Suspense>
          </NotificationPanelLoadBoundary>
        )}
      </div>
    </div>
  );
}
