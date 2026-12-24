import { type MutableRefObject,useEffect, useId, useRef, useState } from 'react';

import { isImeComposing } from '../../hooks/useOverlayEscape';
import type { AIMessage,AIMode } from '../../types/ai';
import { Input } from '../ui/input';
import { FullscreenIcon,SideIcon } from './AIChipIcons';

interface AIStatusChipDropdownProps {
  isAIOpen: boolean;
  mode: AIMode;
  onModeChange: (mode: AIMode) => void;
  onOpen: () => void;
  onNewSession: () => void;
  onSendMessage: (content: string) => Promise<void> | void;
  /** 대화 이력을 불러오는 중인지 — true 면 빠른 입력은 보내지 않고 글을 남긴다(WD-1004) */
  isLoadingHistory?: boolean;
  /** 첨부 파일을 올리는 중인지 — 답변 중(isStreaming)과 같이 빠른 입력을 막는다(WD-1842) */
  isUploading?: boolean;
  messages: AIMessage[];
  isStreaming: boolean;
  isThinking: boolean;
  contextTokens: number | null;
  currentSessionId: string | null;
  inputFocusedRef: MutableRefObject<boolean>;
  onCloseDropdown: () => void;
  /** 열리자마자 포커스를 받을지 — 키보드(ArrowDown)로 열었을 때만 true(WD-427) */
  autoFocus?: boolean;
}

function StatusIndicator({ isStreaming, isThinking }: { isStreaming: boolean; isThinking: boolean }) {
  if (isStreaming) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-ai-accent">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-ai-accent" style={{ animation: 'ai-chip-pulse 1.5s ease-in-out infinite' }} />
        응답 중
      </span>
    );
  }
  if (isThinking) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-warning">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-warning" style={{ animation: 'ai-chip-pulse 1.5s ease-in-out infinite' }} />
        도구 실행 중
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-xs text-success">
      <span className="inline-block w-1.5 h-1.5 rounded-full bg-success" />
      대기 중
    </span>
  );
}

function TokenProgressBar({ contextTokens }: { contextTokens: number | null }) {
  const maxTokens = 200000;
  const used = contextTokens ?? 0;
  const ratio = Math.min(used / maxTokens, 1);
  const percent = Math.round(ratio * 100);

  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>토큰 사용량</span>
        <span>{used > 0 ? `${(used / 1000).toFixed(1)}K / 200K` : '- / 200K'}</span>
      </div>
      {/* WD-755: 세션 정보 면(bg-muted) 안의 트랙이라 한 단계 밝은 card — 같은 muted 계열이면 트랙이 사라진다 */}
      <div className="h-1 w-full rounded-full bg-card overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: `${percent}%`,
            backgroundColor: ratio > 0.8 ? 'var(--destructive)' : ratio > 0.5 ? 'var(--caution)' : 'var(--ai-accent)',
          }}
        />
      </div>
    </div>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  highlighted = false,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  highlighted?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-col items-center justify-center gap-1.5 rounded-lg p-2.5 text-xs transition-colors hover:bg-muted/60 ${
        highlighted ? 'border border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground'
      }`}
      // 드롭다운이 menu 가 아닌 대화상자라 일반 버튼으로 둔다(WD-427). 현재 모드는 눌림 상태로 알린다.
      aria-pressed={highlighted === undefined ? undefined : highlighted}
    >
      {icon}
      <span className="text-[11px]">{label}</span>
    </button>
  );
}

function QuickInput({
  onSend,
  onOpen,
  inputFocusedRef,
  onCloseDropdown,
  blockedReason,
}: {
  onSend: (content: string) => Promise<void> | void;
  /** 지금 보낼 수 없는 이유(WD-1004·WD-1842), 없으면 null — 입력란은 켜 두어 글이 남는다 */
  blockedReason: string | null;
  onOpen: () => void;
  inputFocusedRef: MutableRefObject<boolean>;
  onCloseDropdown: () => void;
}) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // 보내기 막힘 안내 id (WD-1004)
  const blockedHintId = useId();

  // 보낼 수 있는지 — 버튼 disabled 와 Enter 가 같은 조건을 쓴다.
  // 막힌 동안에는 sendMessage 가 글을 받지 않으므로 보내지도, 지우지도, 닫지도 않는다(WD-1004·WD-1842)
  const canSend = !!value.trim() && !blockedReason;

  const handleSend = () => {
    if (!canSend) return;
    const trimmed = value.trim();
    // 못 보낸 글의 되돌림은 AIStatusChip 의 onSend 래퍼가 패널 입력창으로 한다(WD-1029) — 여기는 곧 언마운트된다
    void onSend(trimmed);
    onOpen();
    setValue('');
    onCloseDropdown();
  };

  return (
    <div className="space-y-1">
    <div className="flex items-center gap-2">
      {/* WD-755: 입력란은 공용 Input(폼 컨트롤 경계 border-input·바탕) — 칩 드롭다운 크기에 맞춰 높이·글자·포커스 링만 줄인다 */}
      <Input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={() => { inputFocusedRef.current = true; }}
        onBlur={() => { inputFocusedRef.current = false; }}
        onKeyDown={(e) => {
          // 한글 조합을 확정하는 Enter 로는 보내지 않는다(WD-1875) — 브라우저에 따라 Enter 가 두 번 온다
          if (e.key === 'Enter' && !isImeComposing(e.nativeEvent)) {
            e.preventDefault();
            handleSend();
          }
        }}
        placeholder="AI에게 질문하기..."
        aria-describedby={blockedReason ? blockedHintId : undefined}
        className="h-auto flex-1 rounded-lg px-3 py-1.5 text-xs text-foreground shadow-none md:text-xs focus-visible:border-primary/50 focus-visible:ring-1 focus-visible:ring-primary"
      />
      <button
        type="button"
        onClick={handleSend}
        disabled={!canSend}
        // 아이콘뿐이라 이름이 비어 있었다 — 키보드로 드롭다운에 들어오면 읽을 이름이 필요하다(WD-427)
        aria-label="질문 보내기"
        className="flex items-center justify-center rounded-lg bg-primary/20 p-1.5 text-primary transition-colors hover:bg-primary/30 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2L7 9" />
          <path d="M14 2L9.5 14L7 9L2 6.5L14 2Z" />
        </svg>
      </button>
    </div>
    {/* 보내기 막힘 안내(WD-1004·WD-1842) — 입력란과 aria-describedby 로 잇는다 */}
    {blockedReason && (
      <p id={blockedHintId} className="text-[11px] text-muted-foreground">
        {blockedReason}
      </p>
    )}
    </div>
  );
}

export function AIStatusChipDropdown({
  isAIOpen,
  mode,
  onModeChange,
  onOpen,
  onNewSession,
  onSendMessage,
  isLoadingHistory = false,
  isUploading = false,
  messages,
  isStreaming,
  isThinking,
  contextTokens,
  currentSessionId,
  inputFocusedRef,
  onCloseDropdown,
  autoFocus = false,
}: AIStatusChipDropdownProps) {
  const [visible, setVisible] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // 키보드로 열었으면 포커스를 드롭다운으로 옮긴다(WD-427) — 스크린리더가 「AI 상태 및 제어」를 읽고 다음 Tab 이 첫 칸으로 간다
  useEffect(() => {
    if (autoFocus) dropdownRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // Animation: mount -> visible
  useEffect(() => {
    const raf = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // 빠른 입력이 막힌 이유 — 이력 로딩, 업로드, 답변 순(WD-1842)
  const blockedReason = isLoadingHistory
    ? '대화 이력을 불러오는 중이라 잠시 뒤에 보낼 수 있습니다.'
    : isUploading
      ? '파일을 올리는 중이라 잠시 뒤에 보낼 수 있습니다.'
      : isStreaming
        ? '답변이 나오는 중이라 끝난 뒤에 보낼 수 있습니다.'
        : null;

  const lastAssistantMessage = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastPreview = lastAssistantMessage
    ? lastAssistantMessage.content.slice(0, 50) + (lastAssistantMessage.content.length > 50 ? '...' : '')
    : null;

  return (
    <div
      ref={dropdownRef}
      // 세션 정보·빠른 질문 칸·버튼이 섞인 영역이라 menu(화살표로 항목 이동) 대신 비모달 대화상자로 알린다(WD-427)
      role="dialog"
      aria-modal="false"
      aria-label="AI 상태 및 제어"
      tabIndex={-1}
      className="absolute outline-none w-80 rounded-xl border border-primary/30 bg-popover shadow-2xl backdrop-blur-xl transition-all duration-150"
      style={{
        top: '100%',
        left: '50%',
        marginTop: 8,
        opacity: visible ? 1 : 0,
        transform: `translateX(-50%) translateY(${visible ? '0' : '4px'})`,
      }}
    >
      <div className="p-3 space-y-3">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-sm text-ai-accent">✦</span>
            <span className="text-sm font-medium text-foreground">AI 어시스턴트</span>
          </div>
          <StatusIndicator isStreaming={isStreaming} isThinking={isThinking} />
        </div>

        {/* Session info — WD-755: 드롭다운(팝오버) 안에서 갈라지는 정보 면이라 머리 띠 단계 bg-muted, 안쪽 줄 구분은 divider */}
        <div className="rounded-lg bg-muted p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-muted-foreground uppercase tracking-wider">현재 세션</span>
            <span className="text-xs text-foreground">
              {currentSessionId ? 'AI 대화' : '-'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-muted-foreground">대화 수</span>
            <span className="text-xs text-foreground">{messages.length}건</span>
          </div>
          {isAIOpen && lastPreview && (
            <div className="pt-1 border-t border-divider">
              <span className="text-[10px] text-muted-foreground">마지막 응답</span>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed truncate">{lastPreview}</p>
            </div>
          )}
          <TokenProgressBar contextTokens={contextTokens} />
        </div>

        {/* Quick input (only when AI is closed) */}
        {!isAIOpen && (
          <QuickInput
            onSend={onSendMessage}
            blockedReason={blockedReason}
            onOpen={onOpen}
            inputFocusedRef={inputFocusedRef}
            onCloseDropdown={onCloseDropdown}
          />
        )}

        {/* Action buttons */}
        {!isAIOpen ? (
          /* Closed: grid — floating 모드는 UI에서 일시 숨김 */
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <ActionButton
                icon={<SideIcon />}
                label="사이드"
                onClick={() => { onModeChange('side'); onOpen(); }}
              />
              <ActionButton
                icon={<FullscreenIcon />}
                label="풀스크린"
                onClick={() => { onModeChange('fullscreen'); onOpen(); }}
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <ActionButton
                icon={<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><line x1="8" y1="3" x2="8" y2="13" /><line x1="3" y1="8" x2="13" y2="8" /></svg>}
                label="새 세션"
                onClick={onNewSession}
              />
              <ActionButton
                icon={<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="6" /><polyline points="8 4 8 8 11 10" /></svg>}
                label="세션 목록"
                onClick={onOpen}
              />
            </div>
          </div>
        ) : (
          /* Open: mode switch — floating 모드는 UI에서 일시 숨김 */
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <ActionButton
                icon={<SideIcon />}
                label="사이드"
                onClick={() => onModeChange('side')}
                highlighted={mode === 'side'}
              />
              <ActionButton
                icon={<FullscreenIcon />}
                label="풀스크린"
                onClick={() => onModeChange('fullscreen')}
                highlighted={mode === 'fullscreen'}
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <ActionButton
                icon={<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><line x1="8" y1="3" x2="8" y2="13" /><line x1="3" y1="8" x2="13" y2="8" /></svg>}
                label="새 세션"
                onClick={onNewSession}
              />
              <ActionButton
                icon={<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="6" /><polyline points="8 4 8 8 11 10" /></svg>}
                label="세션 목록"
                onClick={onOpen}
              />
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-center gap-2 pt-1 border-t">
          <span className="text-[11px] text-muted-foreground">
            {isAIOpen ? '⌘K 사이드 토글 | 클릭 모드 순환' : '⌘K 사이드 토글'}
          </span>
        </div>
      </div>
    </div>
  );
}
