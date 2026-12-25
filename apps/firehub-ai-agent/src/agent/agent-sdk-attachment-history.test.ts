/**
 * Claude SDK 방식 대화를 다시 열면 첨부가 그것을 보낸 메시지에 보이는지 고정한다 (WD-1933).
 *
 * 예전엔 사이드카에 어느 메시지의 첨부인지 적지 않아, 이력을 읽으면 모두 첫 user 메시지에 붙었다.
 * 파일 시스템은 실제로 쓰고 api 클라이언트·query 만 모킹한다. 가짜 query 는 실제 SDK 처럼 받은 prompt 를
 * JSONL user 줄로 남긴다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import { access, appendFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { files } from './attachment-api.fixture.js';
import { useTempHome } from './temp-home.fixture.js';

vi.mock('../mcp/api-client.js', () => import('./attachment-api.fixture.js'));

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: vi.fn(),
}));

vi.mock('../mcp/firehub-mcp-server.js', () => ({
  createFireHubMcpServer: vi.fn().mockReturnValue({}),
}));

import { executeAgent } from './agent-sdk.js';
import { loadSessionAttachments, saveSessionAttachments, type AttachmentMeta } from './file-downloader.js';
import { readSessionTranscript } from './transcript-reader.js';

const OPTIONS = { tenantId: 3, userId: 7, apiKey: 'sk-test-key' };
const SESSION = 'session-1';

/** 첨부 하나를 가짜 api 에 등록한다. */
function attach(id: number, originalName: string) {
  const image = originalName.endsWith('.png');
  files.set(id, {
    originalName,
    mimeType: image ? 'image/png' : 'text/csv',
    fileCategory: image ? 'IMAGE' : 'DATA',
    content: Buffer.from(`content-${id}`),
  });
}

/** 사이드카에 직접 저장할 때 쓰는 메타. */
const meta = (id: number): AttachmentMeta => ({
  id,
  name: 'old.csv',
  mimeType: 'text/csv',
  fileSize: 3,
  category: 'DATA',
});

describe('SDK 방식 대화 이력의 첨부 위치 (WD-1933)', () => {
  const home = useTempHome('agent-sdk-attachment-history');
  let projectDir: string;
  /** query 가 받은 prompt 의 typeof. */
  let promptType = '';

  beforeEach(async () => {
    files.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    projectDir = join(home.path, '.claude', 'projects', 'any-project');
    await mkdir(projectDir, { recursive: true });
    vi.mocked(query).mockReset();
    vi.mocked(query).mockImplementation(({ prompt }) => {
      promptType = typeof prompt;
      async function* stream() {
        yield { type: 'system', subtype: 'init', session_id: SESSION };
        const lines: unknown[] = [];
        if (typeof prompt === 'string') {
          const content = [{ type: 'text', text: prompt }];
          lines.push({ type: 'user', uuid: randomUUID(), message: { role: 'user', content } });
        } else {
          for await (const msg of prompt as AsyncIterable<SDKUserMessage>) {
            lines.push({ type: 'user', uuid: msg.uuid ?? randomUUID(), message: msg.message });
          }
        }
        const reply = { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: '네' }] };
        lines.push({ type: 'assistant', uuid: randomUUID(), message: reply });
        const jsonl = lines.map((line) => `${JSON.stringify(line)}\n`).join('');
        await appendFile(join(projectDir, `${SESSION}.jsonl`), jsonl);
        yield { type: 'result', subtype: 'success', session_id: SESSION, usage: { input_tokens: 1, output_tokens: 1 } };
      }
      return stream() as unknown as ReturnType<typeof query>;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 사이드카에 그 첨부가 모두 적힐 때까지 기다린다 — 저장은 실행이 기다려 주지 않는다. */
  async function waitForSidecar(ids: number[]) {
    await vi.waitFor(async () => {
      const saved = await loadSessionAttachments(OPTIONS.tenantId, SESSION);
      expect(saved.map((a) => a.id)).toEqual(expect.arrayContaining(ids));
    });
  }

  /** 한 턴을 끝까지 돌린다. */
  async function send(message: string, fileIds?: number[]) {
    for await (const _event of executeAgent({ ...OPTIONS, sessionId: SESSION, message, fileIds })) {
      // 저장 결과만 보므로 이벤트는 흘려 보낸다.
    }
    // 세션 표식도 뒤에서 쓰인다 — 임시 HOME 을 지우기 전에 끝나게 기다린다.
    await vi.waitFor(() => access(join(home.path, '.firehub', 'session-owner', `t${OPTIONS.tenantId}`, SESSION)));
    const received = (fileIds ?? []).filter((id) => files.has(id));
    if (received.length > 0) await waitForSidecar(received);
  }

  const history = () => readSessionTranscript(OPTIONS.tenantId, SESSION);

  /** user 메시지마다 [글, 첨부 id 목록]. */
  const userAttachments = async () =>
    (await history())
      .filter((m) => m.role === 'user')
      .map((m) => [m.content, m.attachments?.map((a) => a.id)]);

  it('여러 메시지에 나눠 붙인 첨부가 보낸 메시지에 보인다', async () => {
    attach(21, 'chart.png');
    attach(22, 'after.png');
    attach(31, 'data.csv');
    attach(32, 'data.csv');

    await send('첫 질문');
    await send('그림 봐줘', [21]);
    await send('중간');
    await send('둘 다 봐줘', [31, 22]);
    await send('표만', [32]);

    expect(await userAttachments()).toEqual([
      ['첫 질문', undefined],
      ['그림 봐줘', [21]],
      ['중간', undefined],
      ['둘 다 봐줘', [31, 22]],
      ['표만', [32]],
    ]);
    // messageId 는 이력 응답에 내보내지 않는다.
    for (const attachment of (await history()).flatMap((m) => m.attachments ?? [])) {
      expect(Object.keys(attachment).sort()).toEqual(['category', 'fileSize', 'id', 'mimeType', 'name']);
    }
  });

  it('변경 전 대화를 이어 써도 옛 첨부는 첫 메시지, 새 첨부는 보낸 메시지에 보인다', async () => {
    attach(21, 'chart.png');
    await saveSessionAttachments(OPTIONS.tenantId, SESSION, [meta(11)]);

    await send('첫 질문');
    await send('그림 봐줘', [21]);

    expect(await userAttachments()).toEqual([
      ['첫 질문', [11]],
      ['그림 봐줘', [21]],
    ]);
  });

  it('이력에 없는 메시지의 첨부는 어디에도 붙지 않는다', async () => {
    await saveSessionAttachments(OPTIONS.tenantId, SESSION, [meta(11)], 'missing-uuid');

    await send('첫 질문');

    expect(await userAttachments()).toEqual([['첫 질문', undefined]]);
  });

  it('첨부가 없거나 모두 받지 못하면 prompt 는 문자열이다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await send('첨부 없음');
    expect(promptType).toBe('string');

    promptType = '';
    await send('받지 못함', [20]); // 20 은 등록하지 않아 다운로드에 실패한다.
    expect(promptType).toBe('string');
  });
});
