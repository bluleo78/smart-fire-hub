import { type QueryClient, type QueryKey, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import type { RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { aiApi, AIChatHttpError, streamAIChat } from '../../api/ai';
import { client as apiClient } from '../../api/client';
import { uploadFiles } from '../../api/files';
import { buildScreenContext, type ScreenEntityKind, type ScreenNameLookup } from '../../components/ai/screen-context';
import { getInvalidationKeys } from '../../components/ai/widgets/invalidationMap';
import { buildNavigationContext } from '../../components/ai/widgets/routes';
import { extractApiError, isClientError, isForbiddenError, isNotFoundError } from '../../lib/api-error';
import { isLeaveActionRunning, type LeaveAction, registerLeaveBlocker } from '../../lib/unsaved-changes-guard-registry';
import type { AIAttachment, AIMessage, AIRunStatus, AISession, AIStreamEvent, AIToolCall, CanvasLayout, RunFollow } from '../../types/ai';
import {
  activeReplyStart, CANCEL_POLL_MS, CANCEL_SETTLE_MS, collectToolCalls, followChatRun, hasFinishedReply, historyThroughRun, isFinalRejection,
  isSinceRunStart, markUnfinishedReply, RUN_POLL_MS, STREAM_SILENCE_MS,
} from './chat-run-follow';
import { dashboardDetailKey } from './useAnalytics';
import { datasetDetailKey } from './useDatasets';
import { pipelineDetailKey } from './usePipelines';

// ai_session.title 컬럼은 DB에서 VARCHAR(255) — 서버가 한 번 더 방어하지만(WD-58), 애초에
// 과도하게 긴 원문을 그대로 보내지 않도록 전송 전 여기서도 안전하게 잘라낸다.
const SESSION_TITLE_MAX_LENGTH = 200;

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** 새 세션 제목으로 쓸 문자열을 안전한 길이로 트렁케이트한다(말줄임표 포함). */
function buildSessionTitle(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length <= SESSION_TITLE_MAX_LENGTH) return trimmed;
  return `${trimmed.slice(0, SESSION_TITLE_MAX_LENGTH)}…`;
}

/**
 * 화면 대상 종류별 상세 캐시 키 (WD-759).
 * 각 상세 훅이 쓰는 키 함수를 그대로 써서 어긋나지 않게 한다
 * (id 는 모두 parseRouteId 로 읽은 number — 상세 화면도 같은 방식으로 읽는다).
 */
const SCREEN_DETAIL_KEY: Record<ScreenEntityKind, (id: number) => QueryKey> = {
  dataset: datasetDetailKey,
  pipeline: pipelineDetailKey,
  dashboard: dashboardDetailKey,
};

/**
 * 화면 컨텍스트에 붙일 이름을 TanStack Query 캐시에서만 찾는 lookup 을 만든다 (WD-759).
 * 상세 화면이 이미 불러온 단건 데이터를 다시 쓰므로 새 네트워크 요청이 없다 — 캐시에 없으면 undefined(ID 만 전달).
 */
function createCachedScreenNameLookup(queryClient: QueryClient): ScreenNameLookup {
  // 세 상세 응답 모두 name 을 가지므로 name 만 읽는다
  return (kind, id) => queryClient.getQueryData<{ name?: string }>(SCREEN_DETAIL_KEY[kind](id))?.name;
}

/**
 * 나오던 답변을 확정 메시지로 만든다. 글도 도구 호출도 없으면 null — 빈 답변 줄을 만들지 않는다.
 * 확정(turn·done)·중단·오류가 같은 조건·모양을 쓰도록 한곳에 둔다 (WD-1827).
 */
function toReplyMessage(current: Partial<AIMessage> | null): AIMessage | null {
  if (!current?.content && !current?.toolCalls?.length) return null;
  return {
    id: current.id || `assistant-${Date.now()}`,
    role: 'assistant',
    content: current.content || '',
    toolCalls: current.toolCalls,
    contentBlocks: current.contentBlocks,
    timestamp: current.timestamp || new Date().toISOString(),
  };
}

/** 서버 작업이 실패로 끝났을 때의 안내 — 스트림 error 이벤트와 이어 본 결과가 같은 문구를 쓴다 (WD-1876) */
function runErrorContent(message: string | undefined): string {
  return message === 'max_turns_exceeded'
    ? '대화 턴 수가 초과되었습니다. 이어서 대화하시려면 메시지를 보내주세요.'
    : `오류: ${message || '알 수 없는 오류가 발생했습니다'}`;
}

/** 답변이 오류·안내로 끝날 때 붙이는 메시지 */
function errorReply(content: string): AIMessage {
  return { id: `error-${Date.now()}`, role: 'assistant', content, timestamp: new Date().toISOString() };
}

/** 작업이 끝났는지 알 수 없을 때의 안내 카드 (WD-1876) */
function runUnknownNotice(): AIMessage {
  return {
    id: `run-unknown-${Date.now()}`,
    role: 'assistant',
    content: '작업 결과 확인 불가',
    notice: 'run-unknown',
    timestamp: new Date().toISOString(),
  };
}

/** 이어 본 작업의 도구들로 화면 캐시를 다시 읽는다 — 같은 키는 한 번만 (WD-1876) */
function invalidateForTools(queryClient: QueryClient, calls: { name: string; input?: Record<string, unknown> }[]) {
  const keys = new Map<string, QueryKey>();
  for (const call of calls) {
    for (const key of getInvalidationKeys(call.name, call.input)) keys.set(JSON.stringify(key), key);
  }
  keys.forEach(queryKey => void queryClient.invalidateQueries({ queryKey }));
}

/** 이어 본 작업이 끝난 뒤의 기록 읽기 제한 — 응답이 영영 안 와도 다음 조회 때 다시 읽게 한다 (WD-1876) */
const RUN_HISTORY_TIMEOUT_MS = 30_000;

/** 끊겼거나 다시 연 대화에서 이어 보고 있는 서버 실행 (WD-1876) */
interface FollowedRun {
  sessionId: string;
  /** 다시 연 대화에서만 — 기록에서 이번 답변의 자리를 찾는 서버 시각 */
  replyStartedAt?: string;
  /** 서버가 알려 준 시작 시각 — 상태가 사라진 뒤 기록에서 이번 답변을 찾는다. 화면의 글은 브라우저 시각이라 견주지 않는다 */
  serverStartedAt?: string;
  cancelling: boolean;
  stop: () => void;
}

/** 연 대화에 서버 작업이 있는지 한 번 묻는다. 일시 실패는 'retry', 거절은 null(없던 일) (WD-1876) */
async function askRunStatus(sessionId: string) {
  try {
    const { data } = await aiApi.getChatStatus(sessionId);
    return { ...data, startedAtMs: Date.now() - (data.elapsedMs ?? 0) };
  } catch (error) {
    return isFinalRejection(error) ? null : 'retry' as const;
  }
}

/** toolUseId 가 같은 도구 호출의 자리 (WD-1793). 공급자가 id 를 다시 쓰면 나중 호출의 결과이므로 뒤에서부터 찾는다. */
function findCallById(calls: AIToolCall[], toolUseId: string | undefined): number {
  return toolUseId ? calls.map(call => call.toolUseId).lastIndexOf(toolUseId) : -1;
}

/** 앞 전송이 끝나기 전에 보낸 질문을 거절할 때의 안내 (WD-1842) */
const OVERLAPPING_SEND_MESSAGE =
  '앞 질문을 보내는 중이거나 답변이 나오는 중이라 보내지 않았습니다. 잠시 후 다시 보내 주세요.';

/** 보내기 전에 대화가 바뀌어 질문을 버릴 때의 안내 (WD-1004, WD-1843) */
const CONVERSATION_CHANGED_MESSAGE = '대화가 바뀌어 보내지 않았습니다. 다시 보내 주세요.';

/** 서버의 답변 실행을 취소한다. 실패해도 화면의 중단은 그대로 둔다 (WD-57) */
function cancelServerRun(sessionId: string): Promise<void> {
  return aiApi.cancelChat(sessionId).then(
    () => undefined,
    (err) => console.warn('[AI] 서버 응답 취소 실패 — 화면에서만 중단됩니다', err),
  );
}

export function useAISessions(page = 0, size = 20) {
  return useQuery({
    queryKey: ['ai-sessions', page, size],
    queryFn: () => aiApi.getSessions({ page, size }).then(r => r.data),
  });
}

/** 대화 삭제 mutation 의 키 — usePendingSessionDeletes 가 진행 중인 삭제를 찾는 데 쓴다 (WD-973) */
const DELETE_SESSION_MUTATION_KEY = ['ai-sessions', 'delete'] as const;

export function useDeleteAISession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: DELETE_SESSION_MUTATION_KEY,
    // WD-989: 이미 다른 곳에서 지운 대화(404)는 원하던 결과(없음)와 같으므로 실패가 아니라 「지운 것」으로 처리한다.
    // 호출처의 mutateAsync().then 성공 경로(현재 대화 전환·초점 이동)를 그대로 타도록 throw 하지 않고 alreadyGone 만 알린다.
    // 404 외(500 등)는 지금처럼 그대로 throw 해 실패로 둔다.
    mutationFn: async (id: number): Promise<{ alreadyGone: boolean }> => {
      try {
        await aiApi.deleteSession(id);
        return { alreadyGone: false };
      } catch (err) {
        if (isNotFoundError(err)) return { alreadyGone: true };
        throw err;
      }
    },
    onSuccess: (data, id) => {
      // WD-973: 성공 즉시 캐시에서 그 줄을 뺀다. 재조회가 끝나기 전에는 pending 도 풀려 지운 줄이 다시 눌릴 수
      // 있고, 그러면 이미 지워진 id 로 DELETE 가 또 나가 실패 토스트가 뜬다. (query 만 건드리므로 mutationKey 와 무관)
      // WD-989: 404(이미 지움)도 같다.
      queryClient.setQueriesData<AISession[]>({ queryKey: ['ai-sessions'] }, (old) =>
        Array.isArray(old) ? old.filter((s) => s.id !== id) : old,
      );
      if (data.alreadyGone) toast.info('이미 삭제된 대화입니다.');
      else toast.success('대화가 삭제되었습니다.');
    },
    // 삭제 API 실패 시 사용자에게 오류 피드백 제공
    onError: () => {
      toast.error('대화 삭제에 실패했습니다.');
    },
    // WD-989: 성공·404·실패 모두 목록을 다시 받는다 — 실패해도 서버 상태와 어긋난 줄(이미 지워진 줄 등)을 바로잡는다.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-sessions'] });
    },
  });
}

/**
 * 삭제 요청이 진행 중인 세션 id 집합 (WD-973).
 * 같은 QueryClient 를 쓰는 모든 목록(패널·전체 화면)이 공유해, 응답 전에 같은 줄을 다시 지우지 못하게 한다.
 */
export function usePendingSessionDeletes(): Set<number> {
  const ids = useMutationState({
    filters: { mutationKey: DELETE_SESSION_MUTATION_KEY, status: 'pending' },
    select: (m) => m.state.variables as number,
  });
  return useMemo(() => new Set(ids), [ids]);
}

export function useAIChat(options?: {
  onCanvasWidget?: (widget: { id: string; toolName: string; input: Record<string, unknown>; canvas?: CanvasLayout }) => void;
  /** 답변·업로드 중의 로그아웃·전환을 맡는다. true: 확인 창이 맡아 열려 있다. 없으면 맡지 않는다 (WD-1821) */
  onLeaveAction?: (action: LeaveAction) => boolean;
  /** 호출한 쪽이 결과를 받지 못하는 전송(「AI 에게 물어보기」·session_busy)이 실패하면 글을 돌려준다 (WD-1842) */
  onUnsent?: (content: string) => void;
  /** 새 대화가 첫 응답으로 id 를 받았을 때 (WD-1842) */
  onSessionStarted?: (sessionId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<AIMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  // WD-1788: 「이번 답변의 자동 이동 권한」 — 지금 받는 답변의 tool_use 로 온 input 객체만 담는다.
  // 화면 이동 위젯은 여기서 권한을 꺼낸 경우에만 저절로 이동한다. 지난 대화의 위젯은 답변 중에 처음 그려져도 권한이 없다.
  // WD-1809: 답변이 정상 종료(done)해도 남긴다 — 위젯 코드가 늦게 오거나 이벤트가 한 렌더로 합쳐져도 한 번 이동해야 한다.
  // 버리는 때는 discardAutoNavigate·discardAutoNavigateAfterReply 에 적는다.
  const autoNavigateInputsRef = useRef(new WeakSet<object>());
  /** 답변이 끝난 순간의 화면 경로 — 답변을 받는 중이면 null (WD-1809) */
  const replyEndPathRef = useRef<string | null>(null);
  /** 이 호출의 자동 이동 권한을 한 번만 꺼낸다. 꺼내면 사라져 다시 마운트돼도(취소한 이동 포함) 또 이동하지 않는다 (WD-1788, WD-1776) */
  const claimAutoNavigate = useCallback((input: object) => {
    // WD-1809: 답변이 끝난 뒤 사용자가 스스로 다른 화면으로 갔으면, 늦게 그려진 위젯이 그 화면에서 끌고 가지 않는다
    if (!autoNavigateInputsRef.current.delete(input)) return false;
    const endPath = replyEndPathRef.current;
    if (endPath !== null && endPath !== window.location.pathname) return false;
    // 이 이동으로 화면이 바뀌는 것은 사용자의 이동이 아니다 — 같은 답변의 다음 이동을 막지 않게 비교를 끈다
    replyEndPathRef.current = null;
    return true;
  }, []);
  /**
   * 남은 자동 이동 권한을 모두 버린다 — 뒤늦게 그려지는 위젯이 갑자기 화면을 옮기지 않게 한다 (WD-1809).
   * 새 질문 전송·중단·대화 전환·오류·종료 신호 없는 연결 닫힘에서 부른다.
   */
  const discardAutoNavigate = useCallback(() => {
    autoNavigateInputsRef.current = new WeakSet();
    replyEndPathRef.current = null;
  }, []);
  /** 이동으로 AI 창을 닫은 답변 — 남은 호출에는 권한을 주지 않아, 다시 열어도 저절로 이동하지 않는다 (WD-1875) */
  const autoNavigateBlockedRef = useRef(false);
  // WD-1809: 도구 호출 id 의 번호. 캔버스가 id 로 중복 위젯을 가리므로 답변·턴·대화가 바뀌어도 되돌리지 않고 늘기만 한다.
  const toolCallSeqRef = useRef(0);
  const [streamingMessage, setStreamingMessage] = useState<Partial<AIMessage> | null>(null);
  const [pendingUserMessage, setPendingUserMessage] = useState<string | null>(null);
  const [currentSessionId, setCurrentSessionIdState] = useState<string | null>(null);
  // WD-972: "지금 열린 대화" 를 동기로 읽는 ref. state 는 다음 렌더에야 반영되고 클로저는 낡아, 삭제 응답이
  // 늦게 올 때(그 사이 다른 대화로 옮겼거나 목록 컴포넌트가 사라졌을 때)의 판단에 쓸 수 없다.
  // 그래서 현재 대화를 바꾸는 모든 곳은 이 함수로 state 와 ref 를 함께 바꾼다.
  const currentSessionIdRef = useRef<string | null>(null);
  // WD-972: 기록 불러오기 요청 번호 — 마지막으로 요청한 loadSession(또는 새 대화 전환)만 결과를 반영하게 한다.
  // 같은 대화를 A→B→A 로 다시 열면 세션 id 비교만으로는 먼저 보낸 낡은 응답을 가려내지 못해서 번호로도 판단한다.
  const loadSeqRef = useRef(0);
  // WD-1827: 전송 번호. 새 전송·중단·대화 전환이 올리며, 번호가 밀린 전송의 콜백은 지금 화면을 건드리지 않는다.
  const sendSeqRef = useRef(0);
  // WD-1842: 진행 중인 전송의 자리. 한 번에 한 전송만 받아, 겹친 전송이 나오던 답변을 끊지 않게 한다.
  // state 와 달리 바로 읽히며, 놓을 때는 자기 token 일 때만 놓아 앞 전송의 늦은 종료가 새 전송의 자리를 풀지 않는다.
  // WD-1843: 자리 자체가 올리기를 끊는 손잡이다 — 대화를 옮기면 끊어, 새 대화의 입력창이 버려질 올리기를 기다리지 않게 한다.
  const activeSendRef = useRef<AbortController | null>(null);
  const setCurrentSessionId = useCallback((id: string | null) => {
    currentSessionIdRef.current = id;
    setCurrentSessionIdState(id);
  }, []);
  const [contextTokens, setContextTokens] = useState<number | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  // 압축 시작 시각 — 대화 영역 진행 표시의 경과 시간 계산용. 미압축 시 null.
  const [compactionStartedAt, setCompactionStartedAt] = useState<number | null>(null);
  // SSE 콜백은 클로저라 state 를 읽으면 stale 이므로, 완료 시점 경과 계산은 ref 로 한다.
  const compactionStartedAtRef = useRef<number | null>(null);
  const [isThinking, setIsThinking] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesCommittedRef = useRef(false);
  /**
   * 답변이 끝났으면 남은 자동 이동 권한을 버린다. 받는 중이면 그대로 둔다 (WD-1809).
   * 숨어 있던 위젯을 드러내는 사용자 조작(패널 새로 열기·모드 바꾸기·캔버스 페이지 넘기기·위젯 닫기)에서 부른다.
   */
  const discardAutoNavigateAfterReply = useCallback(() => {
    if (messagesCommittedRef.current) discardAutoNavigate();
  }, [discardAutoNavigate]);
  /**
   * 남은 자동 이동 권한을 버리고, 지금 보내는(파일 올리기 포함)·받는 답변의 뒤 호출에도 주지 않는다 (WD-1875).
   * 보내는 중이 아닐 때 켜져도 다음 전송·대화가 끄므로 해가 없다.
   */
  const blockAutoNavigateForReply = useCallback(() => {
    discardAutoNavigate();
    autoNavigateBlockedRef.current = true;
  }, [discardAutoNavigate]);
  // 대화 이력 로딩 상태. sendMessage 가 클로저 없이 최신값을 읽도록 state 와 ref 를 함께 갱신한다 (WD-1004).
  const [isLoadingHistory, setIsLoadingHistoryState] = useState(false);
  const isLoadingHistoryRef = useRef(false);
  const setLoadingHistory = useCallback((v: boolean) => {
    isLoadingHistoryRef.current = v;
    setIsLoadingHistoryState(v);
  }, []);
  /**
   * 이력 로딩 중에 들어온 「AI 에게 묻기」 질문 보관함 (WD-1004).
   * 로딩 중 sendMessage 는 글을 버리므로 여기 두었다가, 그 로딩이 끝났을 때 아직 같은 대화가 열려 있으면 한 번 보낸다.
   * 대화를 바꾸는 모든 동작(새 대화·다른 대화 열기·삭제 후 새 대화)이 비우므로 엉뚱한 대화로 가지 않는다. 마지막 질문 하나만 남긴다.
   */
  const pendingAskRef = useRef<{ content: string; sessionId: string | null } | null>(null);
  const streamingContentRef = useRef<Partial<AIMessage> | null>(null);
  // 스트리밍 중단 시 메시지 유실 방지용 — messages[]에 커밋되기 전 userMessage 보관
  const pendingUserMessageObjRef = useRef<AIMessage | null>(null);
  // WD-57: 진행 중인 스트림의 세션 id. 새 세션은 init 이벤트에서야 알게 되는데 stopStreaming 은 그 직후에도
  // 불릴 수 있어 state(다음 렌더에 반영)가 아니라 ref 로 읽는다.
  const streamSessionIdRef = useRef<string | null>(null);
  // WD-57: 보낸 취소 요청. 다음 전송은 이것이 끝난 뒤에 나가야 취소가 새 요청의 실행을 잘못 멈추지 않는다.
  const pendingCancelRef = useRef<Promise<void> | null>(null);
  /** 방금 연 대화에 도는 작업이 있는지 묻는 중 — 답이 오기 전에 보내면 앞 작업을 이어 볼 길을 잃으므로 전송이 기다린다 (WD-1876) */
  const openingRunRef = useRef<Promise<void> | null>(null);
  /** 앞 대화 상태·취소를 기다리느라 아직 나가지 않은 전송 — 이때의 「중단」은 이 전송만 거둔다 (WD-1876) */
  const waitingSendRef = useRef(false);

  // WD-1876: 이어 보는 중인 서버 실행. 콜백은 ref 로, 화면은 state 로 읽는다.
  const followRef = useRef<FollowedRun | null>(null);
  const [runFollow, setRunFollow] = useState<RunFollow | null>(null);
  /** 받는 중인 스트림의 무신호 감시 타이머 (WD-1876) */
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 언마운트 뒤에 끝난 스트림·상태 응답이 조회를 새로 시작하지 않게 한다 (WD-1876)
  const mountedRef = useRef(true);
  // 이어 본 작업이 끝날 때 화면에 보이던 도구를 읽는다 (WD-1876)
  const messagesRef = useRef<AIMessage[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  /** 스트림 감시와 상태 조회를 모두 멈춘다 (WD-1876) */
  const stopWatching = useCallback(() => {
    clearTimeout(silenceTimerRef.current);
    followRef.current?.stop();
    followRef.current = null;
    setRunFollow(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopWatching();
    };
  }, [stopWatching]);

  /**
   * 압축 진행 표시 해제.
   * 스트림이 어떤 경로로 끝나든(완료·오류·중단·스트림 조기 종료·새 턴 시작) 표시가 남으면
   * 대화 영역에 "요약하는 중"이 영원히 돌게 되므로 모든 종료 지점에서 호출한다.
   */
  const clearCompaction = useCallback(() => {
    setIsCompacting(false);
    compactionStartedAtRef.current = null;
    setCompactionStartedAt(null);
  }, []);

  const [isUploading, setIsUploading] = useState(false);

  // options.onCanvasWidget을 ref로 관리하여 sendMessage useCallback에서 stale closure 없이 최신 콜백 참조
  // useCallback 의존성에 options를 추가하면 매 렌더마다 sendMessage가 재생성되므로 ref 패턴 사용
  const onCanvasWidgetRef = useRef(options?.onCanvasWidget);
  useEffect(() => {
    onCanvasWidgetRef.current = options?.onCanvasWidget;
  });

  // WD-1842: 같은 이유로 ref 로 읽는다
  const onUnsentRef = useRef(options?.onUnsent);
  const onSessionStartedRef = useRef(options?.onSessionStarted);
  useEffect(() => {
    onUnsentRef.current = options?.onUnsent;
    onSessionStartedRef.current = options?.onSessionStarted;
  });

  // 차단 조건은 스트리밍 시작 때 등록되므로, onLeaveAction 도 ref 로 최신 것을 읽는다 (WD-1821)
  const onLeaveActionRef = useRef(options?.onLeaveAction);
  useEffect(() => {
    onLeaveActionRef.current = options?.onLeaveAction;
  });

  // 생성된 Blob URL을 추적하여 컴포넌트 언마운트 또는 세션 교체 시 일괄 해제 (메모리 누수 방지)
  const blobUrlsRef = useRef<string[]>([]);

  /** Blob URL을 생성하고 추적 목록에 등록한다. */
  const createTrackedBlobUrl = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    blobUrlsRef.current.push(url);
    return url;
  }, []);

  /** 추적 중인 모든 Blob URL을 해제한다. */
  const revokeAllBlobUrls = useCallback(() => {
    blobUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    blobUrlsRef.current = [];
  }, []);

  // 컴포넌트 언마운트 시 누적된 Blob URL 전체 해제
  useEffect(() => {
    return () => {
      revokeAllBlobUrls();
    };
  }, [revokeAllBlobUrls]);

  // WD-1876: 이어 보는 중에는 다시 열면 이어지므로 잃는 것이 없다 — 묻지 않는다
  const isReceiving = isStreaming && !runFollow;

  // 스트리밍/업로드 중 새로고침·탭 닫기·주소창 직접 이동 시 메시지가 경고 없이
  // 통째로 유실되는 것을 막는다 (WD-56). 패널이 상주하는 AIProvider 전역에서
  // 쓰이므로 인앱 SPA 라우팅(useUnsavedChangesGuard)과 달리 브라우저 레벨
  // 네비게이션만 막으면 충분하다.
  useEffect(() => {
    if (!isReceiving && !isUploading) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // (WD-1800·WD-1821) 진행 중인 로그아웃·전환의 하드 이동은 묻지 않는다 — 물을 것은 요청 전에 물었다.
      if (isLeaveActionRunning()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    // 같은 조건(스트리밍/업로드 중)을 「떠나기 막는 것」 집합에도 등록한다 (WD-1122). beforeunload 리스너는 가드 레지스트리 밖이라
    // client.ts 의 만료 표식이 「가드 없음」으로 오판해 같은 화면의 배경 요청마다 로그인 이동·확인 창을 되풀이했다.
    // 위에서 막혀 있을 때만 이 지점에 오므로 항상 true 를 돌려주면 되고, 정리 시 리스너와 함께 해제한다.
    // 로그아웃·전환은 요청을 보내기 전에 앱 확인 창이 맡아 묻는다 (WD-1821)
    const unregisterLeaveBlocker = registerLeaveBlocker(
      () => true,
      (action) => onLeaveActionRef.current?.(action) ?? false,
    );
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unregisterLeaveBlocker();
    };
  }, [isReceiving, isUploading]);

  /**
   * 보관한 「AI 에게 물어보기」 질문을 버리고 사용자에게 알린다 (WD-1004).
   * 보관할 때 알림 패널은 이미 닫혀 있어 말없이 지우면 질문이 사라진 걸 알 수 없기 때문이다. 보관한 질문이 있을 때만 알린다.
   */
  const discardPendingAsk = useCallback((
    message = '대화가 바뀌어 「AI 에게 물어보기」 질문을 보내지 않았습니다.',
    options?: { silent?: boolean },
  ): boolean => {
    if (!pendingAskRef.current) return false;
    pendingAskRef.current = null;
    // silent(WD-1050): 호출부가 자기 안내 토스트로 합칠 때 알림 없이 비운다
    if (!options?.silent) toast.info(message);
    return true;
  }, []);

  /**
   * 끝맺지 못한 전송의 질문(아직 messages[]에 없으면)과 나오던 답변을 대화에 남긴다 (WD-1827).
   * 중단할 때 부른다. 정상으로 끝난 전송이면 남길 것이 없다.
   */
  const keepUnfinishedReply = useCallback(() => {
    const kept = [pendingUserMessageObjRef.current, toReplyMessage(streamingContentRef.current)]
      .filter((m): m is AIMessage => m !== null);
    if (kept.length > 0) setMessages(prev => [...prev, ...kept]);
    // 비워 두어야 다시 불러도 같은 글이 두 번 붙지 않는다
    pendingUserMessageObjRef.current = null;
    streamingContentRef.current = null;
  }, []);

  /**
   * 지금 전송을 화면에서 뗀다 — 번호를 올려 늦은 콜백이 화면을 건드리지 못하게 하고 (WD-1827), 자리를 비워 다음 전송을 받는다 (WD-1842).
   * 새 대화의 첫 응답 전이면 id 를 몰라 서버 실행을 취소할 수 없다. 연결을 끊지 않고 살려 두었다가 init 을 받으면
   * 그때 취소하고 끊는다(sendMessage 의 이벤트 콜백) — 중단뿐 아니라 다른 대화로 떠날 때도 같다 (WD-1842).
   * 연결이 있었으면 true — 중단이 서버 취소도 보낼지 정하는 데 쓴다.
   */
  const detachStream = useCallback((): boolean => {
    sendSeqRef.current += 1;
    activeSendRef.current?.abort();
    activeSendRef.current = null;
    waitingSendRef.current = false;
    // WD-1876: 새 대화·다른 대화·중단으로 떠나면 감시와 조회도 멈춘다
    stopWatching();
    const controller = abortControllerRef.current;
    abortControllerRef.current = null;
    if (streamSessionIdRef.current !== null) controller?.abort();
    return controller !== null;
  }, [stopWatching]);

  /**
   * 기록의 이미지 첨부에 인증된 blob URL 을 배경에서 넣는다 (img 태그는 JWT 헤더를 보낼 수 없다).
   * 도착할 때마다 함수형 갱신으로 해당 첨부에만 넣는다 — 목록을 덮으면 그 사이 보낸 새 글이 사라진다 (WD-1004).
   */
  const loadImagePreviews = useCallback((msgs: AIMessage[], isStale: () => boolean) => {
    for (const msg of msgs) {
      if (!msg.attachments?.length) continue;
      for (const att of msg.attachments) {
        if (!att.mimeType.startsWith('image/') || att.previewUrl) continue;
        void apiClient.get(`/files/${att.id}/content`, { responseType: 'blob' })
          .then((res) => {
            // 그 사이 다른 대화로 옮겼으면 버린다
            if (isStale()) return;
            const url = createTrackedBlobUrl(res.data as Blob);
            setMessages((prev) => prev.map((m) => (
              m.id !== msg.id ? m : {
                ...m,
                attachments: m.attachments?.map((a) => (a.id === att.id ? { ...a, previewUrl: url } : a)),
              }
            )));
          }).catch(() => {});
      }
    }
  }, [createTrackedBlobUrl]);

  /** 기록으로 바꿀 때 화면에 있던 이미지 미리보기를 옮겨 담는다 — 다시 받지 않고, 옛 blob 이 쌓이지 않게 (WD-1876) */
  const keepImagePreviews = useCallback((history: AIMessage[]): AIMessage[] => {
    const urls = new Map([...messagesRef.current, pendingUserMessageObjRef.current]
      .flatMap(m => m?.attachments ?? [])
      .map(a => [a.id, a.previewUrl]));
    return history.map(m => (!m.attachments ? m : {
      ...m,
      attachments: m.attachments.map(a => ({ ...a, previewUrl: a.previewUrl ?? urls.get(a.id) })),
    }));
  }, []);

  /** 이어 보기를 끝내고 받는 중 상태를 걷는다. 보이던 글은 부르기 전에 확정하거나 기록으로 바꾼다 (WD-1876) */
  const closeFollow = useCallback(() => {
    stopWatching();
    messagesCommittedRef.current = true;
    streamingContentRef.current = null;
    pendingUserMessageObjRef.current = null;
    setStreamingMessage(null);
    setPendingUserMessage(null);
    setIsStreaming(false);
  }, [stopWatching]);

  /** 화면에 보이던 이번 답변의 도구 — 서버가 도구 목록을 주지 않을 때 다시 읽을 화면을 고르는 데 쓴다 (WD-1876) */
  const visibleReplyCalls = useCallback((follow: FollowedRun): AIToolCall[] => {
    const from = activeReplyStart(messagesRef.current, {
      pendingUserMessage: pendingUserMessageObjRef.current !== null,
      replyStartedAt: follow.replyStartedAt,
    });
    return collectToolCalls(messagesRef.current.slice(from), streamingContentRef.current);
  }, []);

  /**
   * 이어 보던 작업이 끝났다 (WD-1876). 기록을 읽어 한 번에 바꾸고, 기록으로 바꿀 수 없으면 보이던 것을 남긴다.
   * 일시 오류는 던져서 조회기가 다음 차례에 다시 부르게 한다.
   */
  const finishFollow = useCallback(async (follow: FollowedRun, status: AIRunStatus) => {
    const isGone = () => followRef.current !== follow;
    let history: AIMessage[] | null = null;
    try {
      const response = await aiApi.getSessionMessages(follow.sessionId, { timeout: RUN_HISTORY_TIMEOUT_MS });
      history = response.data as AIMessage[];
    } catch (error) {
      if (isGone()) return;
      if (!isFinalRejection(error)) throw error;
    }
    if (isGone()) return;

    const startedAt = status.startedAt ?? follow.serverStartedAt;
    let hasReply = false;
    if (history && status.status === 'unknown') {
      // 끝난 지 1시간이 넘어 서버가 결과를 지웠을 수 있다 — 답변이 끝까지 저장돼 있으면 정상으로 끝난 것이다
      const pending = pendingUserMessageObjRef.current;
      hasReply = hasFinishedReply(history, pending ? [...messagesRef.current, pending] : messagesRef.current, startedAt);
    } else if (history) {
      hasReply = history.some(m => m.role === 'assistant' && (!startedAt || isSinceRunStart(m, startedAt)));
    }
    const errorContent = status.status === 'failed' ? runErrorContent(status.message) : null;
    invalidateForTools(queryClient, status.toolCalls ?? visibleReplyCalls(follow));

    if (history && hasReply) {
      history = keepImagePreviews(history);
      // 취소·실패로 끝났으면 결과 없는 도구는 끝나지 못한 것이다
      if (status.status !== 'succeeded') {
        history = markUnfinishedReply(history, startedAt);
      }
      setMessages(errorContent ? [...history, errorReply(errorContent)] : history);
      const seq = loadSeqRef.current;
      loadImagePreviews(history, () => loadSeqRef.current !== seq || currentSessionIdRef.current !== follow.sessionId);
    } else {
      // 기록에 이번 답변이 없다 — 보이던 질문·답변을 그대로 확정한다. 열 때 기록을 못 읽어 보이던 것이 없으면 기록을 채운다
      const nothingShown = !messagesRef.current.length && !pendingUserMessageObjRef.current && !streamingContentRef.current;
      const filled = history && nothingShown ? keepImagePreviews(history) : null;
      keepUnfinishedReply();
      // 실패는 오류 문구, 취소는 안내 없음, 그 밖(성공했다는데 답이 없음·확인 불가)은 확인 불가 카드
      // 기록을 읽을 수 없어도 서버가 알려 준 실패·취소는 그대로 믿는다
      const unknown = status.status === 'unknown' || status.status === 'succeeded';
      const notice = unknown ? runUnknownNotice() : errorContent ? errorReply(errorContent) : null;
      setMessages(prev => {
        const kept = markUnfinishedReply(filled ?? prev, follow.replyStartedAt);
        return notice ? [...kept, notice] : kept;
      });
    }
    closeFollow();
  }, [queryClient, keepImagePreviews, loadImagePreviews, visibleReplyCalls, keepUnfinishedReply, closeFollow]);

  /** 이어 보는 실행의 상태를 묻기 시작한다 — 바로 한 번 묻는다 (WD-1876) */
  const pollFollow = useCallback((follow: FollowedRun) => {
    follow.stop = followChatRun(follow.sessionId, {
      onRunning: (status) => {
        if (followRef.current !== follow) return;
        follow.serverStartedAt = status.startedAt ?? follow.serverStartedAt;
        if (status.elapsedMs === undefined) return;
        const serverStartedAtMs = Date.now() - status.elapsedMs;
        // 응답 지연만큼의 흔들림으로 다시 그리지 않는다
        setRunFollow(prev => (prev && Math.abs(prev.startedAtMs - serverStartedAtMs) >= 1000
          ? { ...prev, startedAtMs: serverStartedAtMs }
          : prev));
      },
      onFinished: (status) => finishFollow(follow, status),
    }).stop;
  }, [finishFollow]);

  /** 서버 실행을 끝날 때까지 이어 본다 (WD-1876) */
  const startFollow = useCallback((
    sessionId: string,
    kind: RunFollow['kind'],
    startedAtMs: number,
    startedAt?: string,
    /** 화면의 글이 서버 기록이면 startedAt 과 견줄 수 있다. 여기서 주고받은 글은 브라우저 시각이라 견주지 않는다 */
    replyStartedAt?: string,
  ) => {
    if (!mountedRef.current) return;
    const follow: FollowedRun = { sessionId, replyStartedAt, serverStartedAt: startedAt, cancelling: false, stop: () => {} };
    followRef.current = follow;
    setRunFollow({ kind, startedAtMs, replyStartedAt });
    setIsStreaming(true);
    pollFollow(follow);
  }, [pollFollow]);

  /**
   * 다시 연 대화의 작업이 이미 끝나 있다 (WD-1876). 실패·취소면 끝나지 못한 도구와 오류를 바로 알리고,
   * 처음 읽은 기록(loaded)이 끝나기 전의 것일 수 있어 한 번 더 읽어 빠진 답변을 채운다.
   * 전송은 다시 읽기를 기다리지 않으므로, 그사이 보낸 질문과 답변은 뒤에 그대로 둔다.
   */
  const showFinishedRun = useCallback(async (
    sessionId: string,
    status: AIRunStatus,
    loaded: AIMessage[],
    isLeft: () => boolean,
  ) => {
    const { startedAt } = status;
    const settle = (list: AIMessage[]) => (status.status === 'succeeded' ? list : markUnfinishedReply(list, startedAt));
    if (status.status !== 'succeeded') {
      const notice = status.status === 'failed' ? [errorReply(runErrorContent(status.message))] : [];
      setMessages(prev => [...settle(prev), ...notice]);
    }
    try {
      const { data } = await aiApi.getSessionMessages(sessionId, { timeout: RUN_HISTORY_TIMEOUT_MS });
      if (isLeft()) return;
      const loadedIds = new Set(loaded.map(m => m.id));
      const reread = historyThroughRun(data as AIMessage[], status, loadedIds);
      // 브라우저·서버 시계를 견주지 않고, 달라졌을 때만 바꾼다
      if (JSON.stringify(reread) === JSON.stringify(loaded)) return;
      const fresh = settle(keepImagePreviews(reread));
      const freshIds = new Set(fresh.map(m => m.id));
      setMessages(prev => [...fresh, ...prev.filter(m => !loadedIds.has(m.id) && !freshIds.has(m.id))]);
      invalidateForTools(queryClient, status.toolCalls ?? []);
      loadImagePreviews(fresh, isLeft);
    } catch (error) {
      console.warn('[AI] 끝난 작업의 기록 다시 읽기 실패', error);
    }
  }, [queryClient, keepImagePreviews, loadImagePreviews]);

  /**
   * 지금 연 대화에 서버 작업이 있는지 보고, 도는 중이면 이어 본다 (WD-1876). 대화를 열 때와 session_busy 로 거절됐을 때 부른다.
   * 모르는 작업·거절이면 아무것도 하지 않는다. 답이 올 때까지 전송이 기다린다(openingRunRef).
   * loaded 는 대화를 열 때 화면에 둔 서버 기록이다(못 읽었으면 빈 배열). 없으면 여기서 주고받던 대화라, 이미 끝났어도
   * 이어 보기의 끝 처리로 결과를 보인다.
   */
  const resumeRun = useCallback((
    sessionId: string,
    request: ReturnType<typeof askRunStatus>,
    loaded?: AIMessage[],
  ) => {
    const loadSeq = loadSeqRef.current;
    const sendSeq = sendSeqRef.current;
    const isLeft = () => !mountedRef.current || loadSeqRef.current !== loadSeq || currentSessionIdRef.current !== sessionId;
    const isOutdated = () => isLeft() || sendSeqRef.current !== sendSeq;
    const apply = (status: Awaited<typeof request>) => {
      if (isOutdated() || !status) return;
      if (status === 'retry') {
        // 도는 작업이 끝난 것처럼 보인 채로 남지 않게 뒤에서 다시 묻는다. 전송은 이것까지 기다리지 않는다
        void wait(RUN_POLL_MS).then(async () => {
          if (!isOutdated()) apply(await askRunStatus(sessionId));
        });
        return;
      }
      if (status.status === 'unknown') return;
      if (status.status !== 'running' && loaded) {
        void showFinishedRun(sessionId, status, loaded, isLeft);
        return;
      }
      messagesCommittedRef.current = false;
      streamSessionIdRef.current = sessionId;
      startFollow(sessionId, 'resumed', status.startedAtMs, status.startedAt, loaded && status.startedAt);
    };
    const opening = request.then(apply).finally(() => {
      if (openingRunRef.current === opening) openingRunRef.current = null;
    });
    openingRunRef.current = opening;
  }, [startFollow, showFinishedRun]);

  /**
   * 이어 보던 작업의 서버 취소가 성공한 뒤 (WD-1876). 서버는 취소를 받자마자 답하고 정리는 그 뒤에 하므로, 잠깐 끝나기를
   * 기다려 정상 끝남처럼 결과와 화면을 다시 읽는다 — 끊긴 동안 서버가 바꾼 것도 보이게. 그 안에 끝나지 않거나
   * 알 수 없으면 보이던 것을 남기고 멈춘다.
   */
  const stopCancelledFollow = useCallback(async (follow: FollowedRun) => {
    if (followRef.current !== follow) return;
    // 조회기와 겹쳐 처리하지 않게 먼저 멈춘다
    follow.stop();
    const deadline = Date.now() + CANCEL_SETTLE_MS;
    let status: AIRunStatus | null;
    for (;;) {
      try {
        status = (await aiApi.getChatStatus(follow.sessionId)).data;
      } catch (error) {
        console.warn('[AI] 취소 뒤 작업 상태 확인 실패', error);
        status = null;
      }
      if (followRef.current !== follow) return;
      if (status?.status !== 'running' || Date.now() >= deadline) break;
      await wait(CANCEL_POLL_MS);
      if (followRef.current !== follow) return;
    }
    if (!status || status.status === 'running' || status.status === 'unknown') {
      invalidateForTools(queryClient, visibleReplyCalls(follow));
      keepUnfinishedReply();
      setMessages(prev => markUnfinishedReply(prev, follow.replyStartedAt));
      closeFollow();
      return;
    }
    try {
      await finishFollow(follow, status);
    } catch (error) {
      // 기록 읽기의 일시 실패 — 다시 이어 보며 읽는다
      console.warn('[AI] 끝난 작업의 기록 읽기 실패 — 다시 읽습니다', error);
      if (followRef.current !== follow) return;
      follow.cancelling = false;
      pollFollow(follow);
    }
  }, [queryClient, visibleReplyCalls, keepUnfinishedReply, closeFollow, finishFollow, pollFollow]);

  /**
   * 이어 보는 중이면 안내하고 true (WD-1876). 서버가 앞 작업을 돌리는 동안 보내면 session_busy 로 거절되면서
   * 조회까지 멈춰 「중단」과 결과가 모두 사라진다. 기다리는 사이에 바뀌므로 ref 로 읽는다.
   */
  const blockedByFollow = useCallback(() => {
    if (!followRef.current) return false;
    toast.info('앞 작업이 서버에서 계속되고 있습니다. 끝난 뒤 다시 보내 주세요.');
    return true;
  }, []);

  /** 기다리던 전송의 「보내는 중」 표시를 걷는다. 그사이 이어 보기가 시작됐으면 받는 중 상태는 둔다 (WD-1876) */
  const clearWaitingSend = useCallback(() => {
    waitingSendRef.current = false;
    setPendingUserMessage(null);
    setIsThinking(false);
    if (!followRef.current) setIsStreaming(false);
  }, []);

  /** 보냈으면 true(스트리밍 시작), 어떤 이유로든 보내지 못했으면 false — 호출한 입력창이 글을 돌려주는 데 쓴다 (WD-1004). */
  const sendMessage = useCallback(async (content: string, files?: File[]): Promise<boolean> => {
    // WD-1004: 이력 응답이 오기 전에 보내면 loadSession 의 setMessages(msgs) 가 방금 보낸 글·답을 덮어쓴다.
    // 그래서 로딩 중에는 보내지 않고 안내만 한다(입력창은 그대로 둔다).
    if (isLoadingHistoryRef.current) {
      toast.info('대화 이력을 불러오는 중입니다. 잠시 후 다시 보내 주세요.');
      return false;
    }
    // WD-1842: 앞 전송(파일 올리기·답변)이 끝나기 전에는 보내지 않는다. 입력창이 글을 돌려주도록 false.
    if (activeSendRef.current !== null) {
      toast.info(OVERLAPPING_SEND_MESSAGE);
      return false;
    }
    const token = new AbortController();
    activeSendRef.current = token;
    const release = () => {
      if (activeSendRef.current === token) activeSendRef.current = null;
    };
    // WD-1809: 앞 답변에서 남은(그려지지 않은) 자동 이동 권한은 새 질문을 보낼 때 버린다. 아래의 취소 대기·파일 올리기보다
    // 먼저 버려, 기다리는 동안이나 올리기가 실패한 뒤에 갑자기 이동하지 않게 한다.
    discardAutoNavigate();
    // 새 답변은 다시 저절로 이동할 수 있다. 올린 뒤가 아니라 여기서 풀어야 올리는 동안의 이동이 건 막음이 남는다 (WD-1875)
    autoNavigateBlockedRef.current = false;

    // WD-57: 직전에 누른 "응답 중단"의 서버 취소가 아직 가는 중이면 먼저 도착시킨다. 순서가 뒤집히면
    // 늦게 도착한 취소가 이 새 요청의 실행을 멈출 수 있다. (실패해도 진행 — 서버 가드가 겹침을 막는다)
    // WD-1876: 방금 연 대화의 작업 상태를 묻는 중이면 그 답도 기다린다 — 도는 작업이 있으면 아래에서 막는다
    if (pendingCancelRef.current || openingRunRef.current) {
      // 기다리는 동안(최대 10초) 입력칸만 비어 보이지 않게 보내는 중임을 보인다. 이어 보는 중이면 그 표시를 둔다 (WD-1876)
      const isShownWaiting = !followRef.current;
      if (isShownWaiting) {
        setPendingUserMessage(content);
        setIsStreaming(true);
        setIsThinking(true);
        waitingSendRef.current = true;
      }
      await Promise.all([pendingCancelRef.current, openingRunRef.current]);
      pendingCancelRef.current = null;
      // WD-1004: 취소를 기다리는 사이 다른 대화를 열거나 새 대화로 바꿨으면, 여기서 보내면 옛 대화로 가거나
      // 새로 불러온 이력에 덮인다 — 보내지 않고 안내만 한다.
      if (isLoadingHistoryRef.current || currentSessionIdRef.current !== currentSessionId) {
        toast.info(CONVERSATION_CHANGED_MESSAGE);
        release();
        return false;
      }
      // 기다리는 사이 「중단」을 눌렀다 — 보내지 않고 글을 입력창에 돌려준다 (WD-1876)
      if (activeSendRef.current !== token) return false;
      // 이어 보기로 막히거나 파일 올리기가 실패해도 표시가 남지 않게 걷는다. 바로 보내면 아래에서 다시 켠다.
      // 켜지 않았으면 걷지 않는다 — 이어 보던 질문까지 지워진다
      if (isShownWaiting) clearWaitingSend();
    }
    // WD-1876: 중단이 성공했으면 여기를 지난다. 파일을 올리기 전에 막는다
    if (blockedByFollow()) {
      release();
      return false;
    }

    // Upload files first if any
    let attachments: AIAttachment[] = [];
    let fileIds: number[] | null = null;

    if (files && files.length > 0) {
      setIsUploading(true);
      try {
        const uploaded = await uploadFiles(files, token.signal);
        fileIds = uploaded.map(f => f.id);
        // 미리보기는 순서로 짝짓는다 — 이름이 같은 이미지가 둘일 수 있다 (WD-1843)
        attachments = uploaded.map((f, i) => ({
          id: f.id,
          name: f.originalName,
          mimeType: f.mimeType,
          fileSize: f.fileSize,
          category: f.fileCategory,
          previewUrl: f.mimeType.startsWith('image/')
            ? createTrackedBlobUrl(files[i])
            : undefined,
        }));
      } catch {
        // 대화를 옮겨 끊은 것은 실패가 아니다 — 아래에서 대화가 바뀌었다고 알린다 (WD-1843)
        if (!token.signal.aborted) {
          toast.error('파일 업로드에 실패했습니다.');
          release();
          return false;
        }
      } finally {
        setIsUploading(false);
      }
    }

    // WD-1843: 올리는 사이 대화를 바꾸면 자리를 잃는다. 여기서 보내면 옛 대화로 가므로 보내지 않는다(입력창이 글을 돌려준다).
    if (activeSendRef.current !== token) {
      toast.info(CONVERSATION_CHANGED_MESSAGE);
      return false;
    }
    // WD-1876: 파일을 올리는 사이 이어 보기가 시작됐을 수 있다
    if (blockedByFollow()) {
      release();
      return false;
    }

    const userMessage: AIMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content,
      timestamp: new Date().toISOString(),
      attachments: attachments.length > 0 ? attachments : undefined,
    };

    let userMessageCommitted = false;

    const assistantId = `assistant-${Date.now()}`;
    const assistantTimestamp = new Date().toISOString();

    // 중단이 취소할 대화. 앞 전송이 남긴 값을 이번 전송의 대화로 바꾼다 (WD-1842)
    streamSessionIdRef.current = currentSessionId;

    // 이 전송의 번호. 확정 플래그는 파일 올리기가 끝난 여기서 내린다 — 그 전에 내리면 올리는 동안
    // 늦게 온 앞 전송의 종료가 앞 질문을 한 번 더 붙인다 (WD-1827)
    const seq = ++sendSeqRef.current;
    const isStale = () => sendSeqRef.current !== seq;
    // WD-1876: 앞 스트림이 남긴 무신호 감시는 끈다 (이어 보는 중에는 여기까지 오지 않는다)
    clearTimeout(silenceTimerRef.current);
    /** 이 전송의 실행 시작 시각(화면 시계)과 init 으로 확인한 대화 — init 뒤의 끊김만 이어 볼 수 있다 */
    const sentAtMs = Date.now();
    let initSessionId: string | null = null;
    messagesCommittedRef.current = false;
    pendingUserMessageObjRef.current = userMessage;
    setPendingUserMessage(content);
    setIsStreaming(true);
    // WD-1788: 파일을 올리는 동안 남은 앞 답변의 자동 이동 권한도 새 답변을 시작할 때 버린다
    discardAutoNavigate();
    setIsThinking(true);
    // 이전 턴이 비정상 종료해 압축 표시가 남았더라도 새 턴에서 스스로 회복한다
    clearCompaction();
    streamingContentRef.current = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: assistantTimestamp,
    };
    setStreamingMessage(streamingContentRef.current);

    // WD-1793: 이번 답변에서 확정된 도구 호출 — 턴이 끝난 뒤 온 결과를 짝짓는다. 답변마다 새로 만들어 앞 답변에는 붙지 않는다.
    const committedCalls = new Map<string, AIToolCall>();

    /**
     * 결과를 담은 새 toolCall 을 만들고 캔버스 배치·화면 갱신을 실행한다 (WD-1793).
     * 받는 중 메시지와 확정된 메시지 두 경로가 함께 쓴다.
     */
    const applyToolResult = (
      target: AIToolCall,
      event: Pick<AIStreamEvent, 'result' | 'isError'>,
    ): AIToolCall => {
      // 상태에 들어간 객체는 제자리에서 고치지 않고 새 객체로 바꾼다(input 은 같은 객체 유지 — WD-1788)
      const call: AIToolCall = {
        ...target,
        result: event.result,
        // isError 전달: MCP 도구 실패 시 UI에서 실패 상태를 표시하기 위해 보존
        ...(event.isError !== undefined && { isError: event.isError }),
      };

      // Canvas widget placement: fire callback at tool_result time (idempotent, no useEffect)
      // Fires for ALL tool results — AIProvider decides whether to place on canvas based on mode
      // onCanvasWidgetRef.current 사용: 최신 콜백을 참조 (stale closure 방지)
      if (onCanvasWidgetRef.current) {
        const canvasLayout = call.input?.canvas as CanvasLayout | undefined;
        onCanvasWidgetRef.current({
          id: call.id!, // WD-1809: 여기의 호출은 모두 tool_use 에서 id 를 받았다
          toolName: call.name,
          input: call.input || {},
          canvas: canvasLayout,
        });
      }

      // Auto-invalidate TanStack Query cache
      // 도구 입력도 넘긴다 — 입력의 작업 id 로 그 작업의 캐시만 고르는 항목이 있다(WD-667)
      const keys = getInvalidationKeys(call.name, call.input);
      for (const key of keys) {
        queryClient.invalidateQueries({ queryKey: key });
      }
      return call;
    };

    const commitTurn = () => {
      if (messagesCommittedRef.current) return;
      const turnMsg = toReplyMessage(streamingContentRef.current);
      if (!turnMsg) return;

      // WD-1793: 이 턴의 도구 결과가 아직 안 왔을 수 있어 호출을 기억해 둔다
      for (const call of turnMsg.toolCalls || []) {
        if (call.toolUseId) committedCalls.set(call.toolUseId, call);
      }

      if (!userMessageCommitted) {
        userMessageCommitted = true;
        setMessages(prev => [...prev, userMessage, turnMsg]);
        setPendingUserMessage(null);
        pendingUserMessageObjRef.current = null;
      } else {
        setMessages(prev => [...prev, turnMsg]);
      }

      // Start new streaming message for next turn
      const newId = `assistant-${Date.now()}`;
      streamingContentRef.current = {
        id: newId,
        role: 'assistant',
        content: '',
        timestamp: new Date().toISOString(),
      };
      setStreamingMessage({ ...streamingContentRef.current });
      setIsThinking(true);
    };

    const commitMessages = () => {
      release();
      if (messagesCommittedRef.current) return;
      messagesCommittedRef.current = true;
      replyEndPathRef.current = window.location.pathname;
      const assistantMsg = toReplyMessage(streamingContentRef.current);

      if (!userMessageCommitted) {
        setMessages(prev =>
          assistantMsg ? [...prev, userMessage, assistantMsg] : [...prev, userMessage]
        );
      } else if (assistantMsg) {
        setMessages(prev => [...prev, assistantMsg]);
      }

      setStreamingMessage(null);
      setPendingUserMessage(null);
      pendingUserMessageObjRef.current = null;
      setIsStreaming(false);
      setIsThinking(false);
      clearCompaction();
      streamingContentRef.current = null;
    };

    /**
     * 답변이 오류·연결 끊김으로 끝날 때 안내를 붙인다. 이미 확정(done·중단)했으면 아무것도 하지 않는다.
     * 첫 단계에서는 [질문, 안내]만 남기고, 질문이 이미 커밋된 뒤에는 질문을 되풀이하지 않고 나오던 답변을 남긴다 (WD-1827).
     */
    const commitError = (content: string) => {
      if (messagesCommittedRef.current) return;
      messagesCommittedRef.current = true;
      // WD-1809: 오류로 끝난 답변의 화면 이동은 저절로 하지 않는다
      discardAutoNavigate();
      const before = userMessageCommitted ? toReplyMessage(streamingContentRef.current) : userMessage;
      const errorMessage = errorReply(content);
      pendingUserMessageObjRef.current = null;
      setMessages(prev => (before ? [...prev, before, errorMessage] : [...prev, errorMessage]));
    };

    /**
     * done·error 없이 스트림을 잃었다 (WD-1876). 서버 작업은 계속되므로 보이던 답변을 둔 채 상태를 묻는다.
     * 앞 스트림의 콜백은 끊어 늦게 온 이벤트가 화면을 바꾸지 않게 한다.
     */
    const followDisconnected = () => {
      if (isStale() || messagesCommittedRef.current || !initSessionId) return;
      detachStream();
      // 끊긴 답변의 화면 이동은 저절로 하지 않는다
      discardAutoNavigate();
      setIsThinking(false);
      clearCompaction();
      startFollow(initSessionId, 'disconnected', sentAtMs);
    };

    /** init 뒤에는 이벤트(ping 포함)가 올 때마다 무신호 시간을 다시 잰다 (WD-1876) */
    const watchSilence = () => {
      if (!initSessionId) return;
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = setTimeout(followDisconnected, STREAM_SILENCE_MS);
    };

    // 새 세션일 때만 네비게이션 컨텍스트 전달
    const navContext = !currentSessionId ? buildNavigationContext() : undefined;
    // 매 메시지마다 현재 화면 컨텍스트 전달 (useLocation 대신 직접 읽어 불필요한 리렌더 방지)
    // 상세 화면이면 캐시에 있는 이름을 붙여 에이전트가 질문과 화면 대상의 관련성을 판단하게 한다 (WD-759)
    const screen = buildScreenContext(window.location.pathname, createCachedScreenNameLookup(queryClient));

    const controller = streamAIChat(
      content,
      currentSessionId,
      fileIds,
      (event: AIStreamEvent) => {
        if (isStale()) {
          // WD-1842: 밀려났는데 이벤트가 오는 것은 첫 응답 전에 중단했거나 대화를 떠난 전송뿐이다(다른 경우는 연결을 끊는다).
          // 이제야 id 를 알았으므로 서버 실행을 취소하고 연결을 끊는다. 대화는 저장하지 않고 나머지 이벤트는 버린다.
          if (event.type === 'init' && event.sessionId) {
            void cancelServerRun(event.sessionId);
            controller.abort();
          }
          return;
        }
        // WD-1876: init 으로 확인한 대화만 끊김 뒤에 이어 본다
        if (event.type === 'init' && event.sessionId) initSessionId = event.sessionId;
        watchSilence();
        // WD-1876: 요약이 실패하면 completed 가 오지 않는다 — 답변이 이어지면 요약은 끝난 것이다
        if (compactionStartedAtRef.current !== null && event.type !== 'compaction' && event.type !== 'ping') clearCompaction();
        switch (event.type) {
          case 'init':
            if (event.sessionId) {
              const isNewSession = !currentSessionId;
              streamSessionIdRef.current = event.sessionId;
              setCurrentSessionId(event.sessionId);
              if (isNewSession) {
                // WD-1842: 대화 id 변경과 같은 자리에서 알려, 새 대화의 초안이 버려지지 않게 한다
                onSessionStartedRef.current?.(event.sessionId);
                const title = content ? buildSessionTitle(content) : '파일 첨부';
                aiApi.createSession({ sessionId: event.sessionId, title })
                  .then(() => queryClient.invalidateQueries({ queryKey: ['ai-sessions'] }))
                  .catch(err => {
                    // 세션 "제목 저장"만 실패하는 게 아니라 세션 row 자체가 생성되지 않을 수 있어
                    // (WD-58) 채팅 흐름은 유지하되 콘솔에 남겨 조기에 발견할 수 있게 한다.
                    console.warn('[AI] createSession 실패 — 세션이 영속화되지 않았을 수 있습니다', err);
                  });
              }
            }
            break;
          case 'text': {
            setIsThinking(false);
            if (streamingContentRef.current) {
              const blocks = streamingContentRef.current.contentBlocks || [];
              const lastBlock = blocks[blocks.length - 1];
              // 새 text 블록 생성 시 현재 content 길이를 시작 오프셋으로 기록
              const textStart = (streamingContentRef.current.content || '').length;
              streamingContentRef.current = {
                ...streamingContentRef.current,
                content: (streamingContentRef.current.content || '') + (event.content || ''),
                contentBlocks: lastBlock?.type === 'text'
                  ? blocks
                  : [...blocks, { type: 'text' as const, textStart }],
              };
              setStreamingMessage({ ...streamingContentRef.current });
            }
            break;
          }
          case 'tool_use': {
            setIsThinking(true);
            if (streamingContentRef.current) {
              // WD-1788: 메시지·캔버스로 넘어가는 바로 이 객체에 자동 이동 권한을 준다(객체 동일성이 키)
              const input = event.input || {};
              if (!autoNavigateBlockedRef.current) autoNavigateInputsRef.current.add(input);
              const newToolCalls = [
                ...(streamingContentRef.current.toolCalls || []),
                // WD-1809: 받는 자리에서 겹치지 않는 id 를 붙인다(답변 안 순번은 답변마다 되풀이된다)
                // WD-1793: 결과를 짝지을 서버의 호출 id 는 따로 담는다 — 공급자가 다시 쓸 수 있어 위 id 로 쓰지 않는다
                {
                  startedAt: Date.now(),
                  id: `live-tool-${++toolCallSeqRef.current}`,
                  toolUseId: event.toolUseId,
                  name: event.toolName || '',
                  input,
                },
              ];
              streamingContentRef.current = {
                ...streamingContentRef.current,
                toolCalls: newToolCalls,
                contentBlocks: [
                  ...(streamingContentRef.current.contentBlocks || []),
                  { type: 'tool_use' as const, toolCallIndex: newToolCalls.length - 1 },
                ],
              };
              setStreamingMessage({ ...streamingContentRef.current });
            }
            break;
          }
          case 'tool_result':
            if (streamingContentRef.current) {
              const { toolUseId } = event;
              const current = streamingContentRef.current.toolCalls || [];
              // WD-1793: 결과를 부른 도구에 id 로 붙인다. 받는 중 메시지에 없으면 이미 확정된 메시지에서 찾는다.
              let index = findCallById(current, toolUseId);
              const committed = index < 0 && toolUseId ? committedCalls.get(toolUseId) : undefined;
              if (toolUseId && committed) {
                const call = applyToolResult(committed, event);
                committedCalls.set(toolUseId, call);
                setMessages(prev => prev.map(message =>
                  message.toolCalls?.includes(committed)
                    ? { ...message, toolCalls: message.toolCalls.map(c => (c === committed ? call : c)) }
                    : message,
                ));
                break;
              }
              // 결과나 마지막 호출에 id 가 없으면 종전대로 마지막 도구에 붙인다. 그 밖의 모르는 id 는 다른 도구를 덮지 않게 버린다.
              if (index < 0 && (!toolUseId || !current.at(-1)?.toolUseId)) index = current.length - 1;
              // 짝이 없으면 상태를 건드리지 않는다 — 빈 배열이 상태에 남으면 렌더 조건의 length(0)가 화면에 찍힌다.
              if (index < 0) break;
              const target = current[index];
              const toolCalls = [...current];
              toolCalls[index] = applyToolResult(target, event);
              streamingContentRef.current = { ...streamingContentRef.current, toolCalls };
              setStreamingMessage({ ...streamingContentRef.current });
            }
            break;
          case 'turn':
            commitTurn();
            break;
          case 'compaction':
            if (event.status === 'started') {
              setIsCompacting(true);
              compactionStartedAtRef.current = Date.now();
              setCompactionStartedAt(compactionStartedAtRef.current);
            } else if (event.status === 'completed') {
              // After compaction, token count resets significantly
              if (typeof event.preTokens === 'number') {
                setContextTokens(null); // Will be updated on next done event
              }
              // 완료 메시지에 "무엇을 얼마나 오래" 요약했는지 남긴다 —
              // 진행 표시가 사라진 뒤에도 95초의 공백이 무엇이었는지 사후에 알 수 있어야 한다.
              const startedAt = compactionStartedAtRef.current;
              const elapsedSec = startedAt != null ? Math.floor((Date.now() - startedAt) / 1000) : null;
              const detail = [
                typeof event.preTokens === 'number' ? `${event.preTokens.toLocaleString()} 토큰` : null,
                elapsedSec !== null ? `${elapsedSec}초 소요` : null,
              ].filter(Boolean).join(', ');
              clearCompaction();
              setMessages(prev => [...prev, {
                id: `system-compaction-${Date.now()}`,
                role: 'system' as const,
                content: detail
                  ? `컨텍스트가 길어져 자동으로 요약되었습니다. (${detail})`
                  : '컨텍스트가 길어져 자동으로 요약되었습니다.',
                timestamp: new Date().toISOString(),
              }]);
            }
            break;
          case 'done':
            if (typeof event.inputTokens === 'number') {
              setContextTokens(event.inputTokens);
            }
            clearCompaction();
            commitMessages();
            break;
          case 'error': {
            release();
            console.error('AI stream error:', event.message);
            if (typeof event.inputTokens === 'number') {
              setContextTokens(event.inputTokens);
            }
            // WD-57: 같은 세션의 이전 응답이 아직 처리 중이라 서버가 거절했다. 이 메시지는 처리되지 않았으므로
            // 보낸 대화로 남기지 않고(새로고침하면 없는 턴이 된다) 안내만 띄운다.
            if (event.code === 'session_busy') {
              // WD-1809: 오류로 끝난 답변의 화면 이동은 저절로 하지 않는다. 이미 정상 종료(done)한 답변이면 남긴다
              if (!messagesCommittedRef.current) discardAutoNavigate();
              messagesCommittedRef.current = true;
              const busyMessage = event.message || '이전 응답을 처리 중입니다. 잠시 후 다시 시도해 주세요.';
              // WD-1842: 글은 입력창에 돌아가지만 첨부는 돌아가지 않으므로 다시 붙이라고 알린다
              toast.error(attachments.length > 0 ? `${busyMessage} 첨부한 파일은 다시 붙여 주세요.` : busyMessage);
              pendingUserMessageObjRef.current = null;
              // WD-1842: 처리되지 않은 질문은 입력창에 돌려준다
              if (content) onUnsentRef.current?.(content);
            } else {
              commitError(runErrorContent(event.message));
            }
            setIsStreaming(false);
            setIsThinking(false);
            // 압축 도중 오류로 끊기면 진행 표시가 영구히 남으므로 함께 해제
            clearCompaction();
            setStreamingMessage(null);
            setPendingUserMessage(null);
            streamingContentRef.current = null;
            // WD-1876: 화면이 모르던 앞 작업이 서버에서 돌고 있다 — 이어 본다. 이 전송의 늦은 종료가 끼어들지 않게 먼저 뗀다
            if (event.code === 'session_busy' && currentSessionId) {
              detachStream();
              resumeRun(currentSessionId, askRunStatus(currentSessionId));
            }
            break;
          }
        }
      },
      (error) => {
        // 밀려난 전송의 연결 오류는 새 답변을 끊지 않는다 (WD-1827)
        if (isStale()) return;
        release();
        console.error('AI stream error:', error);
        // WD-1876: init 뒤의 네트워크 오류는 서버 작업의 실패가 아니다 — 이어 본다
        if (initSessionId && !messagesCommittedRef.current) {
          followDisconnected();
          return;
        }
        // fetch() 자체가 실패했거나(오프라인/DNS/연결 실패 등) HTTP 오류로 거절돼 SSE 스트림이 열리지 못한 경우.
        // 서버가 보낸 'error' 이벤트 분기(위 case 'error')와 동일하게, 첫 단계를 아직 커밋하지 않았으면
        // 낙관적으로만 표시되던 userMessage를 messages에 커밋하고 에러 안내를 함께 추가해 메시지가
        // 소리소문 없이 사라지지 않도록 한다.
        // 서버가 HTTP 오류로 거절한 경우(WD-550)엔 네트워크 문구 대신 서버가 준 문구(검증 실패 등)를 보여 준다.
        // 문구가 없으면 상태 코드라도 알려 네트워크 장애로 오인하지 않게 한다.
        // 사용자 바뀜(WD-1142)은 extractApiError 가 바뀜 문구로, 그 밖의 비-HTTP 실패는 네트워크 문구로 돌려준다.
        const errorContent = error instanceof AIChatHttpError
          ? `오류: ${error.serverMessage ?? `요청을 처리하지 못했습니다 (HTTP ${error.status})`}`
          : `오류: ${extractApiError(error, '네트워크 연결에 실패했습니다. 다시 시도해주세요.')}`;
        // 이미 정상 종료(done)한 뒤 연결만 끊긴 것이면 commitError 가 아무것도 하지 않는다
        commitError(errorContent);
        setIsStreaming(false);
        setIsThinking(false);
        clearCompaction();
        setStreamingMessage(null);
        setPendingUserMessage(null);
        streamingContentRef.current = null;
      },
      () => {
        // 밀려난 전송의 종료는 새 답변을 확정하지 않는다 (WD-1827)
        if (isStale()) return;
        // Stream ended - commit if not already done
        // WD-1876: init 뒤에 done 없이 닫혔으면 서버 작업은 계속된다 — 이어 본다
        if (initSessionId && !messagesCommittedRef.current) {
          followDisconnected();
          return;
        }
        // WD-1809: done 없이 연결만 닫혔으면 정상 종료인지 알 수 없다 — 그 답변의 화면 이동은 저절로 하지 않는다
        if (!messagesCommittedRef.current) discardAutoNavigate();
        commitMessages();
      },
      navContext,
      screen,
    );
    abortControllerRef.current = controller;
    return true;
  }, [currentSessionId, queryClient, createTrackedBlobUrl, clearCompaction, setCurrentSessionId, discardAutoNavigate, blockedByFollow, detachStream, startFollow, resumeRun, clearWaitingSend]);

  const stopStreaming = useCallback(() => {
    // WD-1876: 이어 보는 중에는 서버 취소가 성공해야 멈춘다 — 화면만 멈추고 서버는 도는 상태를 만들지 않는다
    const follow = followRef.current;
    if (follow) {
      if (follow.cancelling) return;
      follow.cancelling = true;
      pendingCancelRef.current = aiApi.cancelChat(follow.sessionId).then(
        () => stopCancelledFollow(follow),
        (err) => {
          if (followRef.current !== follow) return;
          follow.cancelling = false;
          console.warn('[AI] 서버 응답 취소 실패 — 계속 이어 봅니다', err);
          // 기본 자리(오른쪽 아래)는 다시 눌러야 할 「중단」을 덮는다 — 위쪽 가운데에 띄운다
          toast.error('연결되지 않아 작업을 중단하지 못했습니다. 연결된 뒤 다시 눌러 주세요.', { position: 'top-center' });
        },
      );
      return;
    }
    // WD-1876: 아직 나가지 않은 전송만 거둔다 — 전송 번호를 올리면 묻고 있던 앞 작업의 상태까지 버려져 이어 보지 못한다
    if (waitingSendRef.current) {
      activeSendRef.current = null;
      clearWaitingSend();
      return;
    }
    const sessionId = streamSessionIdRef.current;
    // id 를 아직 모르면(첫 응답 전) detachStream 이 연결을 살려 두어 init 에서 취소한다 (WD-1842)
    if (detachStream() && sessionId) {
      // WD-57: 브라우저 연결만 끊으면 서버는 작업을 계속한다(의도된 설계) — 서버 실행도 명시적으로 취소한다.
      pendingCancelRef.current = cancelServerRun(sessionId);
    }
    // 답변이 끝난 것으로 표시한다 — discardAutoNavigateAfterReply 가 읽는다
    messagesCommittedRef.current = true;
    // WD-1809: 사용자가 중단한 답변의 화면 이동은 저절로 하지 않는다
    discardAutoNavigate();
    setIsStreaming(false);
    setIsThinking(false);
    // 사용자가 중단하면 압축 진행 표시도 즉시 걷는다
    clearCompaction();

    keepUnfinishedReply();

    setStreamingMessage(null);
    setPendingUserMessage(null);
  }, [clearCompaction, discardAutoNavigate, detachStream, keepUnfinishedReply, stopCancelledFollow, clearWaitingSend]);

  const startNewSession = useCallback(() => {
    // 스트리밍 중 새 세션 시작 시 기존 전송을 화면에서 떼어 상태 오염 방지
    detachStream();
    // WD-1809: 떠나는 대화의 남은 자동 이동 권한을 버린다
    discardAutoNavigate();
    autoNavigateBlockedRef.current = false;
    setMessages([]);
    setCurrentSessionId(null);
    setStreamingMessage(null);
    setPendingUserMessage(null);
    pendingUserMessageObjRef.current = null;
    // 떠난 뒤의 중단이 옛 답변을 새 대화에 붙이지 않게 비운다 (WD-1827)
    streamingContentRef.current = null;
    setIsStreaming(false);
    setIsThinking(false);
    // 진행 중이던 기록 요청을 낡은 것으로 만든다(번호 증가) — 그 응답은 버려진다
    loadSeqRef.current += 1;
    openingRunRef.current = null;
    // 다른 대화로 가는 것이므로 이전 대화용으로 보관한 질문은 버리고 알린다 (WD-1004)
    discardPendingAsk();
    // 로딩 중이던 기록 요청은 loadSession 이 버리고(로딩 표시도 건드리지 않음) 여기서 로딩 표시를 끈다 (WD-972)
    setLoadingHistory(false);
    setContextTokens(null);
    clearCompaction();
  }, [clearCompaction, setCurrentSessionId, setLoadingHistory, discardPendingAsk, discardAutoNavigate, detachStream]);


  const loadSession = useCallback(async (sessionId: string) => {
    // 스트리밍 중 다른 세션으로 전환 시 기존 전송을 화면에서 떼어 새 세션 상태 오염 방지
    detachStream();
    // WD-1809: 떠나는 대화의 남은 자동 이동 권한을 버린다
    discardAutoNavigate();
    autoNavigateBlockedRef.current = false;
    // 이 요청의 번호 — 응답 때 최신 번호와 다르면 낡은 응답이다
    const seq = ++loadSeqRef.current;
    openingRunRef.current = null;
    // 새 로딩이 시작되면 이전 로딩 때 보관한 질문은 버리고 알린다. 단 같은 대화를 다시 여는 것이면 그 대화용 질문이므로 유지한다 (WD-1004)
    if (pendingAskRef.current?.sessionId !== sessionId) discardPendingAsk();
    const isStale = () => loadSeqRef.current !== seq || currentSessionIdRef.current !== sessionId;
    setLoadingHistory(true);
    setCurrentSessionId(sessionId);
    setMessages([]);
    setStreamingMessage(null);
    setPendingUserMessage(null);
    pendingUserMessageObjRef.current = null;
    // 떠난 뒤의 중단이 옛 답변을 다른 대화에 붙이지 않게 비운다 (WD-1827)
    streamingContentRef.current = null;
    setIsStreaming(false);
    setIsThinking(false);
    setContextTokens(null);
    clearCompaction();
    // WD-1876: 서버 작업이 아직 도는 대화인지 기록과 함께 묻는다
    const statusRequest = askRunStatus(sessionId);
    try {
      const response = await aiApi.getSessionMessages(sessionId);
      const msgs = response.data as AIMessage[];
      // WD-972: 기록을 기다리는 사이 다른 대화로 옮겼거나(지운 뒤 새 대화 포함) 새 요청이 있으면 늦게 온 기록을 버린다
      if (isStale()) return;
      // 글 이력은 바로 보여 주고 로딩을 푼다 — 이미지 내려받기가 보내기를 막지 않게 한다 (WD-1004)
      setMessages(msgs);
      setLoadingHistory(false);
      loadImagePreviews(msgs, isStale);
      resumeRun(sessionId, statusRequest, msgs);
    } catch (error) {
      if (isStale()) return;
      // 세션 히스토리 로드 실패 시 사용자에게 에러 피드백 제공
      console.error('Failed to load session history:', error);
      if (isClientError(error)) {
        // WD-1050: 보관 질문은 알림 없이 비우고 안내 토스트 하나로 합친다(기본 discardPendingAsk 는 토스트를 또 띄우므로 silent).
        const hadPending = discardPendingAsk(undefined, { silent: true });
        const gone = isNotFoundError(error) || (axios.isAxiosError(error) && error.response?.status === 410);
        // 권한 없음·없어진 대화는 다시 해도 같은 결과라 그 대화 선택을 풀고 새 대화로 시작한다.
        const unselect = gone || isForbiddenError(error);
        const base = hadPending
          ? '대화 이력을 불러오지 못해 「AI 에게 물어보기」 질문을 보내지 않았습니다.'
          : '대화 이력을 불러오지 못했습니다.';
        toast.error(unselect ? `${base} 새 대화로 시작합니다.` : base);
        if (unselect) {
          // startNewSession 이 스트림 ref·로딩·압축까지 함께 정리한다(보관 질문은 위에서 이미 비웠다).
          startNewSession();
          // 404·410 은 그 대화가 없어진 것이므로 목록을 다시 받게 한다
          if (gone) void queryClient.invalidateQueries({ queryKey: ['ai-sessions'] });
        } else {
          // 그 밖의 4xx(400·409 등)는 대화를 유지한다
          setMessages([]);
        }
      } else {
        // 5xx·네트워크 오류는 일시 장애일 수 있어 대화를 유지하고 보관 질문도 지금처럼 보낸다
        toast.error('대화 이력을 불러오지 못했습니다.');
        setMessages([]); // 빈 상태 명시적 처리
        // 기록만 못 읽었을 수 있다 — 도는 작업이면 이어 보고, 끝나면 기록을 다시 읽어 채운다 (WD-1876)
        resumeRun(sessionId, statusRequest, []);
      }
    } finally {
      // 버려진(다른 대화로 옮긴) 응답은 로딩 표시를 끄지 않는다 — 옮긴 대화가 아직 로딩 중일 때 빈 상태가 깜빡이지 않게 (WD-972)
      if (!isStale()) setLoadingHistory(false);
    }
  }, [loadImagePreviews, resumeRun, clearCompaction, setCurrentSessionId, setLoadingHistory, discardPendingAsk, startNewSession, queryClient, discardAutoNavigate, detachStream]);

  /** 결과를 받을 호출부가 없는 전송 — 보내지 못하면 onUnsent 로 글을 돌려준다 (WD-1842) */
  const sendOrReturn = useCallback((content: string) => {
    void sendMessage(content).then((sent) => {
      if (!sent) onUnsentRef.current?.(content);
    });
  }, [sendMessage]);

  /**
   * 「AI 에게 묻기」용 전송 (WD-1004). 이력 로딩 중이 아니면 바로 보내고, 로딩 중이면 지금 불러오는 대화에 묶어 보관한다.
   * 보관한 질문은 아래 effect 가 로딩이 끝났을 때(성공·실패 모두) 그 대화가 아직 열려 있을 때만 보낸다.
   */
  const sendAfterHistoryLoaded = useCallback((content: string) => {
    if (!isLoadingHistoryRef.current) {
      sendOrReturn(content);
      return;
    }
    // 이미 보관한 질문이 있으면 새 질문이 그것을 대신한다 — 말없이 바뀌지 않게 알린다
    discardPendingAsk('앞서 보관한 「AI 에게 물어보기」 질문 대신 새 질문을 보냅니다.');
    pendingAskRef.current = { content, sessionId: currentSessionIdRef.current };
  }, [sendOrReturn, discardPendingAsk]);

  // 이력 로딩이 끝나면 보관한 질문을 보낸다. effect 에서 보내는 이유: 렌더가 끝난 뒤의 sendMessage 가 새로 열린 대화 id 를 알고 있다.
  // 보낸 대화가 아직 그 대화일 때만 보내고, 어떤 경우든 비워 두 번 보내지 않는다.
  useEffect(() => {
    if (isLoadingHistory) return;
    const pending = pendingAskRef.current;
    if (!pending) return;
    if (pending.sessionId !== currentSessionIdRef.current) {
      // 로딩이 끝났는데 다른 대화가 열려 있으면 버리고 알린다 (WD-1004)
      discardPendingAsk();
      return;
    }
    pendingAskRef.current = null;
    sendOrReturn(pending.content);
  }, [isLoadingHistory, sendOrReturn, discardPendingAsk]);

  /**
   * 대화 삭제가 성공한 뒤 호출한다 (WD-972). 지운 것이 ref 기준 지금 열린 대화일 때만 새 대화로 바꾸고 true 를 돌려준다.
   * 스트리밍 중이면 브라우저 연결만 끊지 않고 stopStreaming 으로 서버 실행까지 취소한다(WD-57).
   */
  const handleSessionDeleted = useCallback((sessionId: string) => {
    if (sessionId !== currentSessionIdRef.current) return false;
    // 스트리밍 중이 아니면 stopStreaming 이 아무것도 취소하지 않는다(내부에서 같은 조건을 본다)
    stopStreaming();
    startNewSession();
    return true;
  }, [stopStreaming, startNewSession]);

  // WD-1876: 이번 답변의 확정된 글이 시작되는 자리 — 진행 표시·도구 상태가 읽는다
  const activeReplyFrom = useMemo(
    () => activeReplyStart(messages, { pendingUserMessage: pendingUserMessage !== null, replyStartedAt: runFollow?.replyStartedAt }),
    [messages, pendingUserMessage, runFollow?.replyStartedAt],
  );

  return {
    messages,
    runFollow,
    activeReplyFrom,
    isStreaming,
    isThinking,
    isUploading,
    isLoadingHistory,
    isCompacting,
    compactionStartedAt,
    streamingMessage,
    pendingUserMessage,
    currentSessionId,
    // 동기로 바뀌는 현재 대화 ref(읽기 전용) — 제공자가 초안을 지금 대화에 묶을 때 쓴다(WD-1050)
    currentSessionIdRef: currentSessionIdRef as RefObject<string | null>,
    contextTokens,
    sendMessage,
    sendAfterHistoryLoaded,
    stopStreaming,
    startNewSession,
    loadSession,
    handleSessionDeleted,
    claimAutoNavigate,
    discardAutoNavigateAfterReply,
    blockAutoNavigateForReply,
  };
}
