import { LayoutGrid, MessageCircle, Monitor, PanelRight, Sparkles, X } from 'lucide-react';

import type { AIMode } from '../../types/ai';
import { Button } from '../ui/button';
import { useAI } from './AIProvider';
import { ChatInput } from './ChatInput';
import { MessageList } from './MessageList';
import { SessionSwitcher } from './SessionSwitcher';
import { TokenUsageChip } from './TokenUsageChip';

interface AIChatPanelProps {
  showModeSwitch?: boolean;
  showSessionSwitcher?: boolean;
  className?: string;
}

const modeIcons: Record<AIMode, React.ReactNode> = {
  side: <PanelRight className="h-3.5 w-3.5" />,
  floating: <MessageCircle className="h-3.5 w-3.5" />,
  fullscreen: <Monitor className="h-3.5 w-3.5" />,
  native: <LayoutGrid className="h-3.5 w-3.5" />,
};

const modeLabels: Record<AIMode, string> = {
  side: '사이드 패널',
  floating: '플로팅',
  fullscreen: '전체 화면',
  native: '네이티브',
};

export function AIChatPanel({ showModeSwitch = true, showSessionSwitcher = true, className }: AIChatPanelProps) {
  const {
    mode,
    setMode,
    closeAI,
    currentSessionId,
    messages,
    isStreaming,
    isThinking,
    isUploading,
    isLoadingHistory,
    streamingMessage,
    pendingUserMessage,
    sendMessage,
    stopStreaming,
    startNewSession,
    onSessionDeleted,
    loadSession,
    contextTokens,
    isCompacting,
    compactionStartedAt,
    runFollow,
    activeReplyFrom,
    isOpen,
    openFocusOriginRef,
    restoreDraft,
    setRestoreDraft,
    inputStore,
  } = useAI();

  // WD-1876: 기록이 빈 대화를 이어 볼 때도 안내는 보인다
  const hasMessages = messages.length > 0 || pendingUserMessage || streamingMessage || runFollow;

  return (
    // data-ai-chat-panel: ChatInput 열림 포커스 가드의 패널 경계(WD-579)
    // 채팅 면은 카드 단계(WD-755) — 사이드·떠 있는 패널이 페이지 바탕과 한 면으로 붙지 않고, muted 말풍선이 한 단계 위로 읽힌다
    <div data-ai-chat-panel className={`flex flex-col h-full bg-card ${className || ''}`}>
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-4 w-4 text-primary shrink-0" />
          <span className="text-sm font-medium truncate">AI 어시스턴트</span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <TokenUsageChip tokens={contextTokens} isCompacting={isCompacting} />
          {showModeSwitch && (
            <>
              {/* floating/native 모드는 UI에서 일시 숨김 (유용성 부족 / 불안정) */}
              {(Object.keys(modeIcons) as AIMode[]).filter((m) => m !== 'floating' && m !== 'native').map((m) => (
                <Button
                  key={m}
                  variant={mode === m ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  onClick={() => setMode(m)}
                  title={modeLabels[m]}
                >
                  {modeIcons[m]}
                </Button>
              ))}
            </>
          )}
          {/* #341: 아이콘 전용 버튼이라 접근 가능한 이름이 없었다 — 스크린리더가 "버튼"으로만 읽음 */}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={closeAI}
            aria-label="AI 어시스턴트 닫기"
            title="닫기"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Session Switcher */}
      {showSessionSwitcher && (
        <div className="px-2 py-1.5 border-b">
          <SessionSwitcher currentSessionId={currentSessionId} onNewSession={startNewSession} onSessionDeleted={onSessionDeleted} onSelectSession={(session) => loadSession(session.sessionId)} />
        </div>
      )}

      {/* Content area - constrained to remaining space */}
      <div className="flex-1 min-h-0">
        {/* Empty state */}
        {!hasMessages && !isLoadingHistory && (
          <div className="h-full flex flex-col items-center justify-center px-4 text-center">
            <Sparkles className="h-8 w-8 text-muted-foreground/50 mb-3" />
            <p className="text-sm text-muted-foreground mb-1">AI 어시스턴트에게 물어보세요</p>
            <p className="text-xs text-muted-foreground">무엇이든 질문해 보세요</p>
          </div>
        )}

        {/* Loading history */}
        {isLoadingHistory && (
          <div className="h-full flex items-center justify-center">
            <div className="flex flex-col items-center gap-2">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <p className="text-xs text-muted-foreground">대화 이력을 불러오는 중...</p>
            </div>
          </div>
        )}

        {/* Message List */}
        {hasMessages && !isLoadingHistory && (
          <MessageList
            messages={messages}
            pendingUserMessage={pendingUserMessage}
            streamingMessage={streamingMessage}
            isStreaming={isStreaming}
            isThinking={isThinking}
            isCompacting={isCompacting}
            compactionStartedAt={compactionStartedAt}
            runFollow={runFollow}
            activeReplyFrom={activeReplyFrom}
          />
        )}
      </div>

      {/* Input */}
      <div className="border-t p-3">
        <ChatInput
          // 쓰던 글·첨부는 AI 가 닫히거나 모드가 바뀌어도 남는다(WD-1874)
          draftStore={inputStore}
          onSend={sendMessage}
          onStop={stopStreaming}
          isStreaming={isStreaming}
          isUploading={isUploading}
          // 이력 로딩 중에는 보내기만 막는다(WD-1004) — 보낸 글이 이력 도착 때 덮여 사라지는 것을 방지
          sendBlocked={isLoadingHistory}
          // 빠른 입력에서 못 보낸 글을 입력창에 남긴다(WD-1029)
          restoreDraft={restoreDraft}
          onRestoreDraftConsumed={() => setRestoreDraft(null)}
          focusOnOpen={isOpen}
          focusOriginRef={openFocusOriginRef}
        />
      </div>
    </div>
  );
}
