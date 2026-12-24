/**
 * 끊긴 AI 챗 실행을 이어 보는 조회기와 순수 도우미 (WD-1876). React 에 기대지 않는다.
 */
import { aiApi } from '../../api/ai';
import { isClientError, isUnauthorizedError } from '../../lib/api-error';
import type { AIMessage, AIRunStatus, AIToolCall } from '../../types/ai';

/** 앞 응답을 받은 뒤 다음 조회까지의 간격 */
export const RUN_POLL_MS = 5_000;
/** 스트림에서 이 시간 동안 아무 이벤트(ping 포함)도 없으면 끊긴 것으로 본다 */
export const STREAM_SILENCE_MS = 90_000;
/** 취소한 작업의 정리(기록 저장)가 끝나기를 기다리는 최대 시간과 묻는 간격 — 보통 1초 안에 끝난다 */
export const CANCEL_SETTLE_MS = 5_000;
export const CANCEL_POLL_MS = 500;

/**
 * 다시 해도 같은 결과인 거절인가 (WD-1876). 네트워크 오류·5xx·408·429 는 일시 장애이고,
 * 401 도 토큰 갱신 중일 수 있어 계속 묻는다.
 */
export function isFinalRejection(error: unknown): boolean {
  return isClientError(error) && !isUnauthorizedError(error);
}

/**
 * 실행 상태를 끝날 때까지 묻는다 (WD-1876). 바로 한 번 묻고, 응답 뒤 RUN_POLL_MS 마다 다시 묻는다.
 * 연결이 돌아오거나(online) 화면이 다시 보이면 기다리지 않고 바로 묻는다.
 */
export function followChatRun(
  sessionId: string,
  handlers: {
    onRunning(status: AIRunStatus): void;
    /** 끝(unknown 포함). reject 하면 일시 실패로 보고 5초 뒤 다시 묻는다 */
    onFinished(status: AIRunStatus): Promise<void>;
  },
): { stop(): void } {
  let stopped = false;
  // 끝 상태를 처리하는 중 — 이때 깨우면 onFinished 가 겹쳐 불린다
  let finishing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | null = null;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    request?.abort();
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', wake);
  };

  const ask = async () => {
    clearTimeout(timer);
    const mine = new AbortController();
    request = mine;
    // 멈췄거나 새 요청에 밀려난 응답은 버린다
    const current = () => !stopped && request === mine;
    try {
      let status: AIRunStatus;
      try {
        status = (await aiApi.getChatStatus(sessionId, mine.signal)).data;
      } catch (error) {
        if (!isFinalRejection(error)) throw error;
        status = { status: 'unknown' };
      }
      if (!current()) return;
      if (status.status === 'running') {
        handlers.onRunning(status);
      } else {
        finishing = true;
        await handlers.onFinished(status);
        stop();
      }
    } catch (error) {
      // 일시 실패 — 아래에서 다시 묻는다. 처리 코드의 결함도 여기로 오므로 흔적은 남긴다(버린 요청의 중단은 제외)
      if (current()) console.warn('[AI] 작업 상태 확인 실패 — 다시 묻습니다', error);
    }
    finishing = false;
    if (current()) timer = setTimeout(() => void ask(), RUN_POLL_MS);
  };

  function wake() {
    if (stopped || finishing || document.visibilityState === 'hidden') return;
    request?.abort();
    void ask();
  }

  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  void ask();
  return { stop };
}

/** 서버 실행이 시작된 뒤(그 1초 전부터)의 글인가 (WD-1876) */
export function isSinceRunStart(message: AIMessage, startedAt: string): boolean {
  return Date.parse(message.timestamp) >= Date.parse(startedAt) - 1000;
}

/** 이번 답변에서 결과를 못 받은 도구를 「확인 불가」로 둔다. replyStartedAt 은 글이 서버 기록일 때만 준다 (WD-1876) */
export function markUnfinishedReply(messages: AIMessage[], replyStartedAt?: string): AIMessage[] {
  return markMissingResults(messages, activeReplyStart(messages, { pendingUserMessage: false, replyStartedAt }));
}

/**
 * 상태를 알 수 없는 작업의 답변이 기록에 끝까지 저장돼 있는가 (WD-1876). 서버는 끝난 결과를 1시간만 보관하므로
 * 늦게 돌아온 화면은 기록으로 끝을 가린다. 끊긴 답변도 기록에 일부 남으므로, 글이 있고 모든 도구에 결과가 있으며
 * 서버가 정상으로 끝났다고 적은 것(finished)만 끝난 것으로 본다. 그 값이 없는 기록은 도구를 부른 글이 마지막이면 끊긴
 * 것이다 — 답변이 이어졌다면 마무리 글이 따로 저장된다.
 * startedAt(서버 시각)을 모르면 마지막 질문으로 찾는다 — 같은 질문을 되풀이했을 때 앞 답변을 이번 것으로 보지 않게 수도 견준다.
 */
export function hasFinishedReply(history: AIMessage[], shown: AIMessage[], startedAt?: string): boolean {
  let from: number;
  if (startedAt) {
    from = activeReplyStart(history, { pendingUserMessage: false, replyStartedAt: startedAt });
  } else {
    const questions = (messages: AIMessage[]) => messages.filter(m => m.role === 'user').map(m => m.content.trim());
    const asked = questions(shown);
    const saved = questions(history);
    const question = asked.at(-1);
    const count = (list: string[]) => list.filter(q => q === question).length;
    if (question === undefined || saved.at(-1) !== question || count(saved) < count(asked)) return false;
    from = activeReplyStart(history, { pendingUserMessage: false });
  }
  const reply = history.slice(from);
  const last = reply.at(-1);
  return last?.role === 'assistant' && !!last.content
    && (last.finished ?? !last.toolCalls?.length)
    && collectToolCalls(reply).every(call => call.result !== undefined);
}

/**
 * 이 실행의 답변까지만 남긴다 — 그 뒤에 보낸 새 질문은 화면이 따로 갖고 있어 겹치지 않게 뺀다 (WD-1876).
 * 새 질문은 실행이 끝난 뒤(서버 시각)에 저장된 것이다. 이미 화면에 읽어 둔 것(loadedIds)은 빼지 않는다.
 */
export function historyThroughRun(
  history: AIMessage[],
  { startedAt, elapsedMs }: AIRunStatus,
  loadedIds: Set<string>,
): AIMessage[] {
  if (!startedAt || elapsedMs === undefined) return history;
  // 끝난 실행의 elapsedMs 는 끝날 때 멈춘 값이다
  const finishedAt = Date.parse(startedAt) + elapsedMs;
  const cut = history.findIndex(m => m.role === 'user' && Date.parse(m.timestamp) > finishedAt && !loadedIds.has(m.id));
  return cut < 0 ? history : history.slice(0, cut);
}

/** 확정된 글과 받는 중인 글의 도구 호출을 함께 모은다 (WD-1876) */
export function collectToolCalls(messages: AIMessage[], streaming?: Partial<AIMessage> | null): AIToolCall[] {
  return [...messages.flatMap(m => m.toolCalls ?? []), ...(streaming?.toolCalls ?? [])];
}

/** from 부터의 글에서 결과를 못 받은 도구를 「확인 불가」로 둔다 — 끝나지 못한 도구를 「완료」로 보이지 않게 (WD-1876) */
export function markMissingResults(messages: AIMessage[], from: number): AIMessage[] {
  return messages.map((m, i) => (
    i < from || !m.toolCalls ? m : {
      ...m,
      toolCalls: m.toolCalls.map(c => (c.result === undefined ? { ...c, resultUnknown: true } : c)),
    }
  ));
}

/**
 * 이번 답변의 확정된 글이 시작되는 자리 (WD-1876).
 * replyStartedAt(서버 시각)이 있으면 그 1초 전 이후의 첫 글, 없으면 마지막 질문 다음이다.
 * 질문이 아직 확정 전이면 확정된 글이 없으므로 목록 끝이다.
 */
export function activeReplyStart(
  messages: AIMessage[],
  opts: { pendingUserMessage: boolean; replyStartedAt?: string },
): number {
  if (opts.pendingUserMessage) return messages.length;
  const { replyStartedAt } = opts;
  if (replyStartedAt) {
    const index = messages.findIndex(m => isSinceRunStart(m, replyStartedAt));
    return index < 0 ? messages.length : index;
  }
  return messages.map(m => m.role).lastIndexOf('user') + 1;
}
