import { readdir, access } from 'fs/promises';
import { createReadStream } from 'fs';
import readline from 'readline';
import path from 'path';
import os from 'os';
import { readCliTranscript } from './agent-cli.js';
import type { CliTranscript } from './agent-cli.js';
import { loadSessionAttachments } from './file-downloader.js';

export interface HistoryToolCall {
  name: string;
  input: Record<string, unknown>;
  result?: string;
  /** WD-1876: 실패한 도구 결과일 때만 true. 성공이면 필드를 두지 않는다. */
  isError?: boolean;
}

export interface HistoryAttachment {
  id: number;
  name: string;
  mimeType: string;
  fileSize: number;
  category: string;
}

export interface HistoryMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: HistoryToolCall[];
  /**
   * WD-1876: 답변의 마지막 메시지에만 — 정상으로 끝났으면 true, 취소·오류로 끊겼으면 false. 웹이 상태를 알 수 없는
   * 작업의 답변이 끝까지 온 것인지 가리는 데 쓴다. CLI·opencode 기록에만 있다(SDK 가 쓰는 JSONL 에는 둘 수 없다).
   */
  finished?: boolean;
  attachments?: HistoryAttachment[];
  timestamp: string;
}

/** WD-1876: 방금 저장하는 답변의 마지막 메시지에 정상으로 끝났는지 적는다. 이미 적었으면 그대로 둔다. */
export function markReplyFinished(messages: HistoryMessage[], finished: boolean): void {
  const last = messages.at(-1);
  if (last?.role === 'assistant') last.finished ??= finished;
}

/**
 * sessionId에 해당하는 JSONL 트랜스크립트 파일 경로를 탐색한다.
 * Claude SDK는 실행 시 cwd를 기반으로 프로젝트 디렉터리를 결정하는데,
 * Node.js 프로세스의 cwd(/app)와 다를 수 있다. 따라서 모든 프로젝트
 * 디렉터리를 스캔하여 sessionId와 일치하는 파일을 찾는다.
 *
 * <p><b>이 스캔은 테넌트로 좁혀지지 않는다 — 의도된 한계다.</b> CLI 경로는 cwd 가 테넌트별
 * 워크스페이스라 프로젝트 디렉터리까지 갈리지만, SDK 경로는 cwd 를 지정하지 않아 모든 테넌트가
 * 한 프로젝트 디렉터리를 공유한다. 경로로는 귀속을 알 수 없으므로 SDK 세션의 테넌트 판정은
 * `session-owner.ts` 의 표식이 담당하고(라우트에서 스캔 전에 먼저 걸린다), 1차 게이트는 여전히
 * firehub-api 의 `verifySessionOwnership` + `ai_session` RLS 다. SDK 실행에 테넌트별 cwd 를
 * 주는 것이 정공법이지만 SDK 의 세션 재개 경로가 프로젝트 디렉터리에 묶여 있어 별건으로 둔다.
 */
async function findTranscriptFilePath(sessionId: string): Promise<string | null> {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  let projectDirs: string[];
  try {
    projectDirs = await readdir(projectsDir);
  } catch {
    return null;
  }
  for (const dir of projectDirs) {
    const candidate = path.join(projectsDir, dir, `${sessionId}.jsonl`);
    try {
      await access(candidate);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

interface ParsedAssistant {
  textParts: string[];
  toolCalls: HistoryToolCall[];
  id: string;
  timestamp: string;
}

/**
 * AI에게 전달되는 첨부 파일 메타데이터 prefix를 제거하여 원본 사용자 메시지만 반환한다.
 * 패턴: "[첨부 파일]\n..." 로 시작하는 텍스트에서 파일 안내 부분을 제거.
 * 이름 규칙(attachmentNameRule, WD-1931)은 안내 문장 앞에 있어 함께 떨어진다.
 * SDK 이미지 경로는 그림마다 이름 줄이 따로 text 블록이라, 그 블록들을 이어 붙인 글이 이 모양이 된다(WD-1929).
 */
function stripFileMetadata(text: string): string {
  if (!text.startsWith('[첨부 파일]')) return text;
  // 마지막 "...수 있습니다.\n\n" 또는 "...분석하세요.\n\n" 이후의 원본 메시지 추출
  const match = text.match(/(?:읽을 수 있습니다\.|분석하세요\.)\s*\n\n([\s\S]+)$/);
  return match?.[1]?.trim() || text;
}

export async function readSessionTranscript(
  tenantId: number,
  sessionId: string,
): Promise<HistoryMessage[]> {
  // 사이드카에서 첨부 파일 메타데이터 로드
  const attachments = await loadSessionAttachments(tenantId, sessionId);

  /**
   * 사이드카 첨부 정보를 메시지에 병합한다. 메시지에 이미 있는 첨부(CLI transcript 직접 저장분)는 다시 붙이지 않는다.
   * WD-1933: messageId 가 있으면 그 user 메시지에 붙이고(이력에 없으면 버린다), 없으면(변경 전 저장분) 첫 user
   * 메시지에 붙인다. messageId 는 응답에 내보내지 않는다.
   *
   * @param savedInMessages 답을 받은 턴의 첨부가 모두 메시지에 적혀 있는 대화면 true — messageId 없는 나머지는 답 없이
   *   끝나 저장되지 않은 턴의 것이라 첫 메시지에 붙이지 않는다.
   */
  const mergeAttachments = (messages: HistoryMessage[], savedInMessages = false): HistoryMessage[] => {
    if (attachments.length === 0) return messages;
    const inlineIds = new Set(messages.flatMap((m) => m.attachments?.map((a) => a.id) ?? []));
    const firstUser = savedInMessages ? undefined : messages.find((m) => m.role === 'user');
    for (const { messageId, ...attachment } of attachments) {
      if (inlineIds.has(attachment.id)) continue;
      const target = messageId
        ? messages.find((m) => m.role === 'user' && m.id === messageId)
        : firstUser;
      if (target) (target.attachments ??= []).push(attachment);
    }
    return messages;
  };

  // CLI 에이전트 트랜스크립트 시도(테넌트 경로 → 레거시 경로 순).
  const cli = await readCliTranscript(tenantId, sessionId);
  if (cli) {
    // 아주 옛 포맷은 messages 래퍼 없이 배열 그대로 저장돼 있다 — 두 형태를 모두 받는다.
    const parsed = cli.transcript as CliTranscript | HistoryMessage[];
    const msgs = Array.isArray(parsed) ? parsed : (parsed.messages ?? []);
    // CLI 방식은 변경 전에도 첨부를 메시지에 함께 적었다. opencode 는 사이드카에만 적었으므로, opencode 로 시작했거나
    // (세션 id 가 oc-) opencode 로 이어 간(opencodeSessionId 가 있는) 대화는 제외한다.
    // 변경 전 사이드카는 마지막 저장 7일 뒤 지워지므로, 그 뒤에는 이 판정을 없애도 된다.
    const cliOnly = sessionId.startsWith('cli-') && (Array.isArray(parsed) || !parsed.opencodeSessionId);
    return mergeAttachments(msgs, cliOnly);
  }
  // 없으면 SDK JSONL 경로로 폴백

  // SDK 에이전트 JSONL 트랜스크립트 — 모든 프로젝트 디렉터리에서 탐색
  const filePath = await findTranscriptFilePath(sessionId);
  if (!filePath) return [];

  /**
   * createReadStream + readline을 통해 라인 단위 스트리밍 파싱.
   * readFile로 전체 파일을 메모리에 적재하면 대용량 세션에서 OOM이 발생하므로
   * 스트리밍 방식으로 전환하여 메모리 사용량을 O(파일 크기) → O(라인 크기)로 낮춘다.
   */
  async function* streamLines(fp: string): AsyncGenerator<string> {
    const fileStream = createReadStream(fp, { encoding: 'utf-8' });
    const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        yield line;
      }
    } finally {
      rl.close();
      fileStream.destroy();
    }
  }

  const messages: HistoryMessage[] = [];
  // Track assistant messages by API message ID to merge split lines
  const assistantByMsgId = new Map<string, ParsedAssistant>();
  // Track insertion order of assistant message IDs
  let lastAssistantMsgId: string | null = null;
  // Track tool_use_id → toolCall object for attaching tool_result later
  const toolCallsByUseId = new Map<string, HistoryToolCall>();

  let lineIter: AsyncGenerator<string>;
  try {
    lineIter = streamLines(filePath);
  } catch {
    return [];
  }

  for await (const line of lineIter) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = entry.type as string | undefined;
    if (type !== 'user' && type !== 'assistant') continue;

    // Skip synthetic/meta messages
    if (entry.isMeta) continue;

    const message = entry.message as Record<string, unknown> | undefined;
    if (!message) continue;

    // Skip synthetic model responses
    if (message.model === '<synthetic>') continue;

    const contentBlocks = message.content as unknown[] | undefined;
    if (!Array.isArray(contentBlocks)) continue;

    const id = (entry.uuid as string) ?? `${Date.now()}-${Math.random()}`;
    const timestamp = (entry.timestamp as string) ?? new Date().toISOString();

    if (type === 'user') {
      // Flush any pending assistant message before processing user message
      if (lastAssistantMsgId) {
        const pending = assistantByMsgId.get(lastAssistantMsgId);
        if (pending) {
          const content = pending.textParts.join('');
          const toolCalls = pending.toolCalls.length > 0 ? pending.toolCalls : undefined;
          if (content || toolCalls) {
            messages.push({
              id: pending.id,
              role: 'assistant',
              content,
              toolCalls,
              timestamp: pending.timestamp,
            });
          }
        }
        assistantByMsgId.clear();
        lastAssistantMsgId = null;
      }

      // Extract tool_result and attach to corresponding toolCall, then skip
      const hasToolResult = contentBlocks.some(
        (block) => (block as Record<string, unknown>).type === 'tool_result',
      );
      if (hasToolResult) {
        for (const block of contentBlocks) {
          const b = block as Record<string, unknown>;
          if (b.type === 'tool_result') {
            const toolUseId = b.tool_use_id as string;
            const tc = toolCallsByUseId.get(toolUseId);
            if (tc) {
              const resultContent = b.content;
              if (typeof resultContent === 'string') {
                tc.result = resultContent;
              } else if (Array.isArray(resultContent)) {
                tc.result = resultContent
                  .filter((c: unknown) => (c as Record<string, unknown>).type === 'text')
                  .map((c: unknown) => (c as Record<string, unknown>).text as string)
                  .join('');
              }
              // WD-1876: 다시 읽은 화면에서도 실패한 도구가 「완료」로 보이지 않게 남긴다.
              if (b.is_error === true) tc.isError = true;
            }
          }
        }
        continue;
      }

      const rawText = contentBlocks
        .filter((block) => (block as Record<string, unknown>).type === 'text')
        .map((block) => (block as Record<string, unknown>).text as string)
        .join('');

      if (!rawText) continue;

      // AI용 첨부 파일 메타데이터 prefix 제거 → 원본 사용자 메시지만 표시
      const text = stripFileMetadata(rawText);
      messages.push({ id, role: 'user', content: text, timestamp });
    } else {
      // assistant — merge lines with the same API message ID
      const msgId = (message.id as string) ?? id;

      let parsed = assistantByMsgId.get(msgId);
      if (!parsed) {
        // If there's a different pending assistant message, flush it first
        if (lastAssistantMsgId && lastAssistantMsgId !== msgId) {
          const prev = assistantByMsgId.get(lastAssistantMsgId);
          if (prev) {
            const content = prev.textParts.join('');
            const toolCalls = prev.toolCalls.length > 0 ? prev.toolCalls : undefined;
            if (content || toolCalls) {
              messages.push({ id: prev.id, role: 'assistant', content, toolCalls, timestamp: prev.timestamp });
            }
          }
          assistantByMsgId.delete(lastAssistantMsgId);
        }

        parsed = { textParts: [], toolCalls: [], id, timestamp };
        assistantByMsgId.set(msgId, parsed);
      }

      lastAssistantMsgId = msgId;

      for (const block of contentBlocks) {
        const b = block as Record<string, unknown>;
        if (b.type === 'text') {
          parsed.textParts.push(b.text as string);
        } else if (b.type === 'tool_use') {
          const tc: HistoryToolCall = {
            name: b.name as string,
            input: (b.input as Record<string, unknown>) ?? {},
          };
          parsed.toolCalls.push(tc);
          const toolUseId = b.id as string;
          if (toolUseId) toolCallsByUseId.set(toolUseId, tc);
        }
      }
    }
  }

  // Flush final pending assistant message
  if (lastAssistantMsgId) {
    const pending = assistantByMsgId.get(lastAssistantMsgId);
    if (pending) {
      const content = pending.textParts.join('');
      const toolCalls = pending.toolCalls.length > 0 ? pending.toolCalls : undefined;
      if (content || toolCalls) {
        messages.push({ id: pending.id, role: 'assistant', content, toolCalls, timestamp: pending.timestamp });
      }
    }
  }

  return mergeAttachments(messages);
}
