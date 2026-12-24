import { useCallback, useEffect, useRef, useState } from 'react';

import type { AIMessage, RunFollow } from '../../types/ai';
import { CompactionIndicator } from './CompactionIndicator';
import { MessageBubble } from './MessageBubble';
import { RunAnnouncement, RunFollowCard, ToolProgress } from './RunStatus';
import { ThinkingIndicator } from './ThinkingIndicator';

interface MessageListProps {
  messages: AIMessage[];
  pendingUserMessage?: string | null;
  streamingMessage?: Partial<AIMessage> | null;
  isStreaming?: boolean;
  isThinking?: boolean;
  /** 컨텍스트 자동 압축 진행 여부 (#692) */
  isCompacting?: boolean;
  /** 압축 시작 시각(ms) — 경과 시간 표시용 */
  compactionStartedAt?: number | null;
  /** 끊겼거나 다시 연 대화의 서버 작업을 이어 보는 중 (WD-1876) */
  runFollow?: RunFollow | null;
  /** messages 에서 이번 답변의 확정된 글이 시작되는 자리 (WD-1876) */
  activeReplyFrom?: number;
}

/** 스크롤 컨테이너 하단 기준 허용 오차 (px) — 이 범위 이내면 "맨 아래"로 판단 */
const BOTTOM_THRESHOLD = 50;

export function MessageList({ messages, pendingUserMessage, streamingMessage, isStreaming, isThinking, isCompacting, compactionStartedAt, runFollow, activeReplyFrom = messages.length }: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  /**
   * 사용자가 맨 아래에 있는지 여부.
   * true일 때만 스트리밍 이벤트에 반응하여 자동 스크롤을 수행한다.
   * 새 메시지 전송(messages 배열 변경) 시에는 항상 맨 아래로 스크롤하고 플래그를 true로 재설정한다.
   */
  const [isAtBottom, setIsAtBottom] = useState(true);
  /** 진행 표시가 지금 보이는 도구 문구(시간 제외). 없으면 '' (WD-1876) */
  const [toolLabel, setToolLabel] = useState('');

  /**
   * 스크롤 이벤트 핸들러 — 사용자가 맨 아래에 있는지 감지한다.
   * scrollTop + clientHeight >= scrollHeight - BOTTOM_THRESHOLD 이면 맨 아래로 판단.
   */
  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - BOTTOM_THRESHOLD;
    setIsAtBottom(atBottom);
  }, []);

  /**
   * 새 메시지가 추가될 때(사용자 전송 또는 스트리밍 완료)마다 무조건 맨 아래로 스크롤하고
   * isAtBottom 플래그를 true로 재설정한다. pendingUserMessage도 동일하게 처리.
   */
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    setIsAtBottom(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, pendingUserMessage]);

  /**
   * 스트리밍 토큰 수신 시 자동 스크롤 — 사용자가 맨 아래에 있을 때만 실행.
   * 사용자가 위로 스크롤한 경우(isAtBottom=false) 강제 스크롤하지 않는다.
   */
  useEffect(() => {
    if (!isAtBottom) return;
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [streamingMessage, isStreaming, isThinking, isCompacting, isAtBottom, runFollow, toolLabel]);

  // 압축 중에는 "생각하는 중" 대신 압축 진행 표시만 보여준다 — 두 표시가 겹치면
  // 무엇을 기다리는지 오히려 흐려진다.
  // WD-1876: 이어 보는 중에는 안내 카드가, 오래 도는 도구가 있으면 진행 표시가 그 자리를 대신한다.
  const showProgress = isStreaming && !runFollow && !isCompacting;
  const showThinking = showProgress && isThinking && !toolLabel;

  /**
   * 렌더할 스트리밍 버블 (없으면 null).
   * 조건식을 JSX에 직접 쓰면 toolCalls가 빈 배열일 때 length(0)가 그대로 렌더되므로,
   * 값으로 좁혀서 내보낸다.
   */
  const streamingBubble =
    streamingMessage?.content || streamingMessage?.toolCalls?.length ? streamingMessage : null;

  return (
    // relative: 각주 구역의 숨은 제목(sr-only, absolute)이 이 상자 안에 갇혀야 한다. 없으면 바깥 앱 틀이 그만큼 길어져
    // 맨 아래로 스크롤하거나 각주를 누를 때 앱 화면 전체가 위로 밀린다(WD-1874)
    <div ref={scrollContainerRef} className="relative h-full overflow-y-auto" onScroll={handleScroll}>
      <RunAnnouncement
        follow={runFollow}
        toolLabel={showProgress ? toolLabel : ''}
        unknown={messages.at(-1)?.notice === 'run-unknown'}
      />
      <div className="space-y-3 p-3">
        {messages.map((message, index) => (
          <MessageBubble key={message.id} message={message} toolsRunning={isStreaming && index >= activeReplyFrom} />
        ))}
        {pendingUserMessage && (
          <MessageBubble message={{ role: 'user', content: pendingUserMessage, timestamp: new Date().toISOString() }} />
        )}
        {streamingBubble && <MessageBubble key="streaming" message={streamingBubble} isStreaming={isStreaming} />}
        {isCompacting && <CompactionIndicator startedAt={compactionStartedAt} />}
        {showProgress && (
          <ToolProgress
            messages={messages.slice(activeReplyFrom)}
            streamingMessage={streamingMessage}
            onLabelChange={setToolLabel}
          />
        )}
        {runFollow && <RunFollowCard follow={runFollow} />}
        {showThinking && <ThinkingIndicator />}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
