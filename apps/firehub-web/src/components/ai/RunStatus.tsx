/**
 * 오래 걸리는 서버 작업의 진행·끊김·확인 불가 표시 (WD-1876).
 *
 * 지난 시간은 눈으로 보는 카드에만 두고, 읽어 주는 영역(RunAnnouncement)에는 상태 문구만 둔다 —
 * 시간이 섞이면 스크린리더가 1초마다 다시 읽는다.
 */
import { Loader2, WifiOff } from 'lucide-react';
import { type ReactNode, useLayoutEffect } from 'react';

import { collectToolCalls } from '../../hooks/queries/chat-run-follow';
import { useNowMs } from '../../hooks/useNowMs';
import { formatElapsed } from '../../lib/formatters';
import type { AIMessage, RunFollow } from '../../types/ai';
import { getToolDisplay } from './tool-labels';

/** 도구가 이 시간보다 오래 돌면 진행 표시를 띄운다 */
const TOOL_PROGRESS_AFTER_MS = 10_000;

const FOLLOW_TEXT: Record<RunFollow['kind'], { title: string; detail: string }> = {
  disconnected: {
    title: '연결이 끊겼습니다',
    detail: '작업은 서버에서 계속되고 있습니다. 끝나면 결과가 여기에 나옵니다.',
  },
  resumed: { title: '작업이 계속되고 있습니다', detail: '끝나면 결과가 여기에 나옵니다.' },
};
const UNKNOWN_TITLE = '작업 결과 확인 불가';
const UNKNOWN_DETAIL = '서버가 다시 시작되어 작업이 끝났는지 알 수 없습니다.';

/** 진행·끊김·확인 불가와 압축 진행 표시(CompactionIndicator)가 함께 쓰는 카드 */
export function StatusCard({ testId, icon, title, detail }: { testId: string; icon: ReactNode; title: string; detail?: string }) {
  return (
    <div className="flex w-full justify-start" data-testid={testId}>
      <div className="max-w-[85%] rounded-lg bg-muted px-3 py-2 text-muted-foreground">
        <div className="flex items-center gap-2 text-sm">
          {icon}
          <span>{title}</span>
        </div>
        {detail && <p className="mt-1 text-xs">{detail}</p>}
      </div>
    </div>
  );
}

const spinner = <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />;
const offline = <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;

/**
 * 이번 답변에서 10초 넘게 도는 도구의 진행 표시. 여럿이면 가장 나중에 시작한 것 —
 * 위임(에이전트 실행)보다 안쪽 도구가 지금 하는 일을 말한다.
 * messages 는 이번 답변의 확정된 글만 넘긴다. 1초 시계가 목록 전체를 다시 그리지 않도록 시계는 여기 두고,
 * 무엇을 보이는지만(시간 없이) onLabelChange 로 알린다.
 */
export function ToolProgress({
  messages,
  streamingMessage,
  onLabelChange,
}: {
  messages: AIMessage[];
  streamingMessage?: Partial<AIMessage> | null;
  onLabelChange?: (label: string) => void;
}) {
  const pending = collectToolCalls(messages, streamingMessage).flatMap(
    (call) =>
      call.startedAt !== undefined && call.result === undefined && !call.resultUnknown
        ? [{ name: call.name, startedAt: call.startedAt }]
        : [],
  );
  const now = useNowMs(pending.length > 0);
  const latest = pending
    .filter((call) => now - call.startedAt > TOOL_PROGRESS_AFTER_MS)
    .sort((a, b) => a.startedAt - b.startedAt)
    .at(-1);
  const label = latest ? `${getToolDisplay(latest.name).label} 중` : '';

  useLayoutEffect(() => {
    onLabelChange?.(label);
    return () => onLabelChange?.('');
  }, [label, onLabelChange]);

  if (!latest) return null;
  return <StatusCard testId="tool-progress" icon={spinner} title={`${label} · ${formatElapsed(now - latest.startedAt)}`} />;
}

/** 끊겼거나 다시 연 대화의 서버 작업을 이어 보는 중이라는 안내 */
export function RunFollowCard({ follow }: { follow: RunFollow }) {
  const now = useNowMs(true);
  const { title, detail } = FOLLOW_TEXT[follow.kind];
  return (
    <StatusCard
      testId="run-follow-card"
      icon={follow.kind === 'disconnected' ? offline : spinner}
      title={`${title} · ${formatElapsed(now - follow.startedAtMs)}`}
      detail={detail}
    />
  );
}

/** 작업이 끝났는지 알 수 없을 때의 안내 */
export function RunUnknownCard() {
  return <StatusCard testId="run-unknown-card" icon={offline} title={UNKNOWN_TITLE} detail={UNKNOWN_DETAIL} />;
}

/** 읽어 주는 영역 — 늘 있고 글만 바뀐다(새로 만든 live region 은 첫 글을 읽지 않는 스크린리더가 있다) */
export function RunAnnouncement({
  follow,
  toolLabel,
  unknown,
}: {
  follow?: RunFollow | null;
  toolLabel: string;
  unknown: boolean;
}) {
  const text = follow
    ? `${FOLLOW_TEXT[follow.kind].title}. ${FOLLOW_TEXT[follow.kind].detail}`
    : toolLabel || (unknown ? `${UNKNOWN_TITLE}. ${UNKNOWN_DETAIL}` : '');
  return (
    <div role="status" className="sr-only">
      {text}
    </div>
  );
}
