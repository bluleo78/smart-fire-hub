export type AIMode = 'side' | 'floating' | 'fullscreen' | 'native';

export type CanvasWidth = 'full' | 'half' | 'third';
export type CanvasHeight = 'full' | 'half' | 'third';

export interface CanvasLayout {
  width: CanvasWidth;
  height: CanvasHeight;
  page?: 'new' | 'current';
  pageLabel?: string;
  replace?: string;
}

export interface CanvasWidget {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  layout: CanvasLayout;
  timestamp: string;
}

export interface CanvasPage {
  id: string;
  label: string;
  widgets: CanvasWidget[];
}

export type AgentType = 'sdk' | 'cli' | 'cli-api';

export interface AISession {
  id: number;
  sessionId: string;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AIAttachment {
  id: number;
  name: string;
  mimeType: string;
  fileSize: number;
  category: 'IMAGE' | 'PDF' | 'TEXT' | 'DATA';
  previewUrl?: string;
}

export type ContentBlock =
  | { type: 'text'; textStart: number }
  | { type: 'tool_use'; toolCallIndex: number };

export interface AIMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  toolCalls?: AIToolCall[];
  contentBlocks?: ContentBlock[];
  timestamp: string;
  attachments?: AIAttachment[];
  /** 화면이 붙이는 안내 카드 (WD-1876). 'run-unknown': 작업이 끝났는지 알 수 없다 */
  notice?: 'run-unknown';
  /** 서버 기록만: 답변의 마지막 메시지가 정상으로 끝난 것인가. 공급자에 따라 없다 (WD-1876) */
  finished?: boolean;
}

/** 서버 실행 상태 조회 응답 (WD-1876) */
export interface AIRunStatus {
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  startedAt?: string;
  elapsedMs?: number;
  /** failed 만 */
  message?: string;
  /** 끝난 상태만. 화면 캐시 무효화용이라 input 은 datasetId·id 만 온다 */
  toolCalls?: { name: string; input: Record<string, unknown> }[];
}

/** 끊겼거나(disconnected) 다시 연 대화(resumed)의 서버 실행을 이어 보는 중 (WD-1876) */
export interface RunFollow {
  kind: 'disconnected' | 'resumed';
  /** 실행이 시작된 때 — 이 브라우저 시계 기준(Date.now() - elapsedMs) */
  startedAtMs: number;
  /** 서버가 알려 준 시작 시각 — 다시 연 대화에서 이번 답변의 자리를 찾는 데 쓴다 */
  replyStartedAt?: string;
}

export interface AIToolCall {
  /** 화면이 붙이는 호출 id — 캔버스가 중복 위젯을 가리는 데 쓴다. 이력에는 없을 수 있다 (WD-1809) */
  id?: string;
  /** 서버가 준 호출 id — 결과를 이 호출에 짝짓는 데 쓴다. 이력 등 없는 경우 undefined (WD-1793) */
  toolUseId?: string;
  name: string;
  input: Record<string, unknown>;
  result?: string;
  /** MCP 도구 호출 실패 여부 — safeTool()이 isError: true를 반환한 경우 true */
  isError?: boolean;
  /** tool_use 를 받은 때(WD-1876) — 받는 중 답변만, 진행 시간 표시용 */
  startedAt?: number;
  /** 이어 본 작업이 결과를 못 받은 채 끝났다(취소·실패·확인 불가) — 「완료」 대신 「확인 불가」로 보인다(WD-1876) */
  resultUnknown?: boolean;
}

export interface AIStreamEvent {
  type: 'init' | 'text' | 'tool_use' | 'tool_result' | 'turn' | 'done' | 'error' | 'compaction' | 'ping';
  sessionId?: string;
  content?: string;
  toolName?: string;
  /** tool_use·tool_result 가 짝을 짓는 호출 id (WD-1793) */
  toolUseId?: string;
  input?: Record<string, unknown>;
  result?: string;
  /** tool_result 이벤트에서 MCP 도구 호출 실패 여부 */
  isError?: boolean;
  message?: string;
  /** error 이벤트의 구분 코드. 'session_busy' = 같은 세션의 이전 응답이 아직 처리 중이라 거절됨(WD-57) */
  code?: string;
  inputTokens?: number;
  status?: 'started' | 'completed';
  preTokens?: number;
}
