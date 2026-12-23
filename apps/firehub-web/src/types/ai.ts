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
}

export interface AIStreamEvent {
  type: 'init' | 'text' | 'tool_use' | 'tool_result' | 'turn' | 'done' | 'error' | 'compaction';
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
