import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdir } from 'fs/promises';
import { join } from 'path';
import { useTempHome } from './temp-home.fixture.js';
import { processMessage, createDesignGuardRelayState } from './process-message.js';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { MAX_BUDGET_USD, COST_ALARM_TOKENS } from '../constants.js';
import { HALT_AT } from './failure-streak.js';

// Mock dependencies needed for executeAgent
vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...actual,
    query: vi.fn(),
  };
});

vi.mock('../mcp/api-client.js', () => ({
  FireHubApiClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.getSessionPermissions = vi.fn().mockResolvedValue([]);
    return this;
  }),
}));

vi.mock('../mcp/firehub-mcp-server.js', () => ({
  createFireHubMcpServer: vi.fn().mockReturnValue({}),
}));

const mockTag = () => '[Test]';

// Suppress console output during tests
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('processMessage', () => {
  // AS-01: system init message returns init event
  it('AS-01: system init message returns init event', () => {
    const msg = {
      type: 'system',
      subtype: 'init',
      session_id: 'sess-1',
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{ type: 'init', sessionId: 'sess-1' }]);
  });

  // AS-02: system non-init message returns empty
  it('AS-02: system non-init message returns empty array', () => {
    const msg = {
      type: 'system',
      subtype: 'something',
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([]);
  });

  // AS-16: system compact_boundary returns compaction completed event
  it('AS-16: system compact_boundary returns compaction completed event', () => {
    const msg = {
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: 120000 },
      uuid: 'test-uuid',
      session_id: 'sess-1',
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{
      type: 'compaction',
      status: 'completed',
      trigger: 'auto',
      preTokens: 120000,
    }]);
  });

  // AS-17: system status compacting returns compaction started event
  it('AS-17: system status compacting returns compaction started event', () => {
    const msg = {
      type: 'system',
      subtype: 'status',
      status: 'compacting',
      uuid: 'test-uuid',
      session_id: 'sess-1',
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{
      type: 'compaction',
      status: 'started',
    }]);
  });

  // AS-18: system status null returns empty array
  it('AS-18: system status null returns empty array', () => {
    const msg = {
      type: 'system',
      subtype: 'status',
      status: null,
      uuid: 'test-uuid',
      session_id: 'sess-1',
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([]);
  });

  // AS-03: assistant text block when not streamed
  it('AS-03: assistant text block emits text event when hasStreamedText=false', () => {
    const msg = {
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hello' }],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{ type: 'text', content: 'hello' }]);
  });

  // AS-04: assistant text block when already streamed returns empty
  it('AS-04: assistant text block returns empty when hasStreamedText=true', () => {
    const msg = {
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hello' }],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, true);

    expect(result).toEqual([]);
  });

  // AS-05: assistant tool_use block
  it('AS-05: assistant tool_use block emits tool_use event', () => {
    const msg = {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', name: 'list_categories', input: {} }],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{ type: 'tool_use', toolName: 'list_categories', input: {} }]);
  });

  // AS-06: assistant mixed text+tool_use blocks produces 2 events in order
  it('AS-06: assistant mixed text and tool_use blocks emit events in order', () => {
    const msg = {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'I will call a tool' },
          { type: 'tool_use', name: 'list_categories', input: { page: 1 } },
        ],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ type: 'text', content: 'I will call a tool' });
    expect(result[1]).toEqual({
      type: 'tool_use',
      toolName: 'list_categories',
      input: { page: 1 },
    });
  });

  // AS-07: user tool_result with string content
  it('AS-07: user tool_result with string content emits tool_result event', () => {
    const msg = {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tool1', content: 'result text' }],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    // #206/#265: tool_result 페이로드는 항상 isError 필드를 포함한다 (safeTool 에러 전파용)
    expect(result).toEqual([
      // WD-775: 짝지을 tool_use_id 를 toolUseId 로도 싣는다
      { type: 'tool_result', toolName: 'tool1', result: 'result text', isError: false, toolUseId: 'tool1' },
    ]);
  });

  // AS-08: user tool_result with array content joins text fields with \n
  it('AS-08: user tool_result with array content joins text fields with newline', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool2',
            content: [
              { type: 'text', text: 'line1' },
              { type: 'text', text: 'line2' },
            ],
          },
        ],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([
      { type: 'tool_result', toolName: 'tool2', result: 'line1\nline2', isError: false, toolUseId: 'tool2' },
    ]);
  });

  // AS-09: user tool_result with undefined content
  it('AS-09: user tool_result with no content field has result=undefined', () => {
    const msg = {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tool3' }],
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([
      { type: 'tool_result', toolName: 'tool3', result: undefined, isError: false, toolUseId: 'tool3' },
    ]);
  });

  // AS-10: result success returns done event with correct inputTokens
  it('AS-10: result success returns done event with summed inputTokens', () => {
    const msg = {
      type: 'result',
      subtype: 'success',
      session_id: 'sess-1',
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 5,
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    // totalInputTokens = 100 + 10 + 5 = 115, totalOutputTokens = 50
    expect(result).toEqual([{ type: 'done', sessionId: 'sess-1', inputTokens: 115, outputTokens: 50 }]);
  });

  // AS-11: result error returns error event with joined messages
  it('AS-11: result error returns error event with joined error messages', () => {
    const msg = {
      type: 'result',
      subtype: 'error',
      errors: ['err1', 'err2'],
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{ type: 'error', message: 'err1; err2', sessionId: undefined, inputTokens: 0, outputTokens: 0 }]);
  });

  // AS-12: result with modelUsage logs correctly and still returns events
  it('AS-12: result success with modelUsage still returns done event correctly', () => {
    const msg = {
      type: 'result',
      subtype: 'success',
      session_id: 'sess-2',
      usage: {
        input_tokens: 200,
        output_tokens: 80,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 0,
      },
      modelUsage: {
        'claude-sonnet-4-6': {
          inputTokens: 200,
          outputTokens: 80,
          cacheReadInputTokens: 20,
          cacheCreationInputTokens: 0,
        },
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    // totalInputTokens = 200 + 20 + 0 = 220, totalOutputTokens = 80
    expect(result).toEqual([{ type: 'done', sessionId: 'sess-2', inputTokens: 220, outputTokens: 80 }]);
  });

  // AS-13: stream_event text_delta returns text event
  it('AS-13: stream_event content_block_delta with text_delta returns text event', () => {
    const msg = {
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'chunk' },
      },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([{ type: 'text', content: 'chunk' }]);
  });

  // AS-14: stream_event message_delta returns empty array
  it('AS-14: stream_event message_delta returns empty array', () => {
    const msg = {
      type: 'stream_event',
      event: { type: 'message_delta' },
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([]);
  });

  // AS-15: unknown message type returns empty array
  it('AS-15: unknown message type returns empty array', () => {
    const msg = {
      type: 'something_else',
    } as unknown as SDKMessage;

    const result = processMessage(msg, mockTag, false);

    expect(result).toEqual([]);
  });
});

describe('executeAgent', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Reset env
    delete process.env.ANTHROPIC_API_KEY;
  });

  // AS-19: apiKey option is written into cleanEnv.ANTHROPIC_API_KEY
  it('AS-19: sets ANTHROPIC_API_KEY from apiKey option and yields done event', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    // Simulate a minimal successful SDK stream: system init → result success
    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-api-key',
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

    const events: unknown[] = [];
    for await (const event of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test-key',
    })) {
      events.push(event);
    }

    // Verify query was called with env containing the provided apiKey
    expect(mockQuery).toHaveBeenCalledOnce();
    const callArgs = mockQuery.mock.calls[0][0] as { options?: { env?: Record<string, string> } };
    expect(callArgs.options?.env?.ANTHROPIC_API_KEY).toBe('sk-test-key');

    // Verify at least a done event was yielded (not an error)
    expect(events.some((e) => (e as { type: string }).type === 'done')).toBe(true);
    expect(events.every((e) => (e as { type: string }).type !== 'error')).toBe(true);
  });

  // WD-79: Tibero 테넌트는 Tibero 메인 프롬프트와 Tibero 서브에이전트 정의를 받는다(PG 는 그대로).
  it.each([
    ['TIBERO', true],
    [undefined, false],
  ] as const)('dbDialect=%s → systemPrompt·agents 가 방언을 따른다 (WD-79)', async (dbDialect, tibero) => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);
    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 's',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
    const { executeAgent } = await import('./agent-sdk.js');
    const { TIBERO_SQL_GUIDE } = await import('./tibero-sql-guide.js');

    for await (const _e of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test-key',
      ...(dbDialect ? { dbDialect } : {}),
    })) {
      /* drain */
    }

    const opts = (mockQuery.mock.calls[0][0] as {
      options: { systemPrompt: string; agents: Record<string, { prompt: string }> };
    }).options;
    expect(opts.systemPrompt.includes(TIBERO_SQL_GUIDE) && TIBERO_SQL_GUIDE.length > 0).toBe(tibero);
    expect(opts.systemPrompt.includes('search_dataset_rows')).toBe(!tibero);
    expect(opts.agents['data-analyst'].prompt.includes('Tibero')).toBe(tibero);
  });

  // AS-21 (#216): deferred-tools(ToolSearch 메타 호출) 강제 비활성 검증.
  //
  // 1차 fix(f81beb89): settingSources:[] 만 적용 → 회귀 발생.
  // 2차 fix: options.env.ENABLE_TOOL_SEARCH=false 추가 → 여전히 회귀.
  //   원인 — SDK 의 E96()/getExternalMcpMode(cli.js dm8) 는 query() 옵션의 env 가
  //   아닌 **호스트 process.env.ENABLE_TOOL_SEARCH** 를 직접 읽는다.
  //   따라서 options.env 는 Bash subprocess 환경에만 영향, SDK 내부 모드 결정
  //   에는 영향 없음 → "tst-auto" 기본 모드 유지 → 임계치 도달 시 ToolSearch 발생.
  // 3차 fix: 모듈 로드 시점에 process.env 를 직접 설정 (agent-sdk.ts top-level).
  //
  // SDK 내부 isToolSearchEnabled 는 다음 두 경로에서 disable:
  //   (a) process.env.ENABLE_TOOL_SEARCH ∈ {"false","0","off","no"} → "standard"
  //   (b) disallowedTools 에 "ToolSearch" 포함 → XOq 체크에서 즉시 false
  // 본 테스트는 (a) process.env 가 실제 설정되었는지, (b) options.env 와
  // disallowedTools 가 SDK 에 전달되는지를 모두 검증한다.
  it('AS-21: deferred-tools 강제 비활성 (env+disallowedTools 이중 차단, #216)', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-settings',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

     
    for await (const _event of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test-key',
    })) {
      // drain
    }

    expect(mockQuery).toHaveBeenCalledOnce();
    const callArgs = mockQuery.mock.calls[0][0] as {
      options?: {
        settingSources?: string[];
        disallowedTools?: string[];
        env?: Record<string, string>;
      };
    };
    // (구 검증 유지) ~/.claude 상속 차단
    expect(callArgs.options?.settingSources).toEqual([]);
    // (a) **process.env** — SDK E96()/dm8 이 직접 읽는 핵심 신호.
    //     모듈 로드 시점에 agent-sdk.ts top-level 에서 설정되어야 한다.
    expect(process.env.ENABLE_TOOL_SEARCH).toBe('false');
    expect(process.env.ENABLE_EXPERIMENTAL_MCP_CLI).toBe('false');
    // (a-2) options.env 도 함께 설정되어야 Bash subprocess 환경 일관성 보장
    expect(callArgs.options?.env?.ENABLE_TOOL_SEARCH).toBe('false');
    expect(callArgs.options?.env?.ENABLE_EXPERIMENTAL_MCP_CLI).toBe('false');
    // (b) ToolSearch 자체를 disallowedTools 로 명시적 차단 (이중 안전망)
    expect(callArgs.options?.disallowedTools).toContain('ToolSearch');
  });

  // AS-22 (#256): 메인 에이전트 host 도구 화이트리스트/블랙리스트 강제.
  //
  // 배경: ai-driven-agent-inspector 라운드 9 trace(skill-repro-010.sse)에서
  // 메인 에이전트가 `Skill(superpowers:brainstorming)`, `TaskCreate`,
  // `TaskUpdate` 를 자유 호출. allowedTools 에 host filesystem/shell/web 도구가
  // 광범위하게 포함돼 있었고 disallowedTools 에 Skill/Task* 명시 차단 누락.
  //
  // 본 테스트는:
  //   (a) allowedTools 가 mcp__firehub__* + Agent 로 좁혀졌는지
  //   (b) disallowedTools 에 Skill/TaskCreate/TaskUpdate/TaskList/TaskGet/
  //       TaskStop/TaskOutput + Read/Write/Edit/NotebookEdit/Bash/Glob/Grep/LS +
  //       WebFetch/WebSearch + ToolSearch/mcp__claude-search__* 가 포함됐는지
  // 를 검증해 회귀를 방지한다.
  it('AS-22: 메인 에이전트 host 도구 화이트리스트/블랙리스트 강제 (#256)', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-tools',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

     
    for await (const _event of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test-key',
    })) {
      // drain
    }

    expect(mockQuery).toHaveBeenCalledOnce();
    const callArgs = mockQuery.mock.calls[0][0] as {
      options?: {
        allowedTools?: string[];
        disallowedTools?: string[];
      };
    };

    const disallowed = callArgs.options?.disallowedTools ?? [];

    // #266: allowedTools 는 미전달 (allow-by-default). disallowedTools 만으로 명시 차단.
    expect(callArgs.options?.allowedTools).toBeUndefined();

    // strict 모드 기본값(테스트 환경) 기준: 호스트 파일 변조 / skill·task ecosystem /
    // meta-search 가 명시 차단된다. WebFetch/WebSearch/Read/Bash/Glob/Grep/LS/
    // AskUserQuestion 등은 차단 대상 아님 (#266).
    for (const blocked of [
      'Write',
      'Edit',
      'NotebookEdit',
      'Skill',
      'TaskCreate',
      'TaskUpdate',
      'TaskList',
      'TaskGet',
      'TaskStop',
      'TaskOutput',
      'ToolSearch',
      'mcp__claude-search__*',
    ]) {
      expect(disallowed).toContain(blocked);
    }
    for (const allowed of ['WebFetch', 'WebSearch', 'AskUserQuestion', 'Glob', 'Grep', 'LS', 'TodoWrite']) {
      expect(disallowed).not.toContain(allowed);
    }
  });

  // WD-765: 스마트 작업 리포트 실행(reportDir)은 인메모리 MCP 서버에 전용 저장 도구를 싣는다. Write 는 어느 경로에서도
  // 차단이고 리포트 저장은 write_report_file 만 한다. 일반 채팅(reportDir 없음)은 MCP 서버에 reportDir 을 넘기지 않는다.
  it('AS-WD765: reportDir 을 MCP 서버로 넘기고 disallowedTools 의 Write 차단은 유지한다', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const { createFireHubMcpServer } = await import('../mcp/firehub-mcp-server.js');
    const mockQuery = vi.mocked(query);
    const reportDir = '/tmp/proactive-report/t1/1-100';

    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-report',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
    const { executeAgent } = await import('./agent-sdk.js');

    for await (const _event of executeAgent({ message: 'hello', tenantId: 1, userId: 1, apiKey: 'sk-test-key', reportDir })) {
      // drain
    }

    const serverOpts = vi.mocked(createFireHubMcpServer).mock.calls.at(-1)?.[1] as { reportDir?: string } | undefined;
    expect(serverOpts?.reportDir).toBe(reportDir);
    const callArgs = mockQuery.mock.calls.at(-1)?.[0] as { options?: { disallowedTools?: string[] } };
    expect(callArgs.options?.disallowedTools).toContain('Write');
  });

  it('AS-WD765: 일반 채팅(reportDir 없음)은 MCP 서버에 reportDir 을 넘기지 않는다', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const { createFireHubMcpServer } = await import('../mcp/firehub-mcp-server.js');
    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-chat',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    vi.mocked(query).mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
    const { executeAgent } = await import('./agent-sdk.js');

    for await (const _event of executeAgent({ message: 'hello', tenantId: 1, userId: 1, apiKey: 'sk-test-key' })) {
      // drain
    }

    const serverOpts = vi.mocked(createFireHubMcpServer).mock.calls.at(-1)?.[1] as { reportDir?: string } | undefined;
    expect(serverOpts?.reportDir).toBeUndefined();
  });

  // AS-23: 동일 도구가 동일 오류로 8회 연속 실패하면 Tier2 강제중단
  it('AS-23: 동일 도구가 동일 오류로 8회 실패하면 강제중단 + error emit', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    // tool_use + tool_result 페어를 10회 반복 — 8회째에서 halt가 트리거되어야 한다
    async function* fakeStream() {
      for (let i = 0; i < 10; i++) {
        // assistant: tool_use 블록
        yield {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', name: 'execute_sql_query', input: { sql: `SELECT c${i}` } }],
          },
        };
        // user: tool_result 블록 (isError=true, 동일 오류 메시지)
        yield {
          type: 'user',
          message: {
            content: [{
              type: 'tool_result',
              tool_use_id: `tu_${i}`,
              content: 'column "x" does not exist',
              is_error: true,
            }],
          },
        };
      }
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-halt',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

    const events: { type: string; message?: unknown }[] = [];
    for await (const event of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test-key',
    })) {
      events.push(event as { type: string; message?: unknown });
    }

    const errs = events.filter((e) => e.type === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(String(errs[0].message)).toContain('execute_sql_query');
    // 10회 전에 중단되어야 한다
    expect(events.filter((e) => e.type === 'tool_result').length).toBeLessThan(10);
  });

  // AS-24: 성공이 섞이면 streak 리셋 → 강제중단 없음
  it('AS-24: 성공이 섞이면 리셋되어 중단되지 않음', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    // 14회 중 매 3번째(i % 3 === 2)만 성공 → streak 계속 리셋됨
    async function* fakeStream() {
      for (let i = 0; i < 14; i++) {
        yield {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', name: 'execute_sql_query', input: { sql: 'q' } }],
          },
        };
        const ok = i % 3 === 2;
        yield {
          type: 'user',
          message: {
            content: [{
              type: 'tool_result',
              tool_use_id: `tu_${i}`,
              content: ok ? 'ok' : 'column "x" does not exist',
              is_error: !ok,
            }],
          },
        };
      }
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-mix',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

    const events: { type: string }[] = [];
    for await (const event of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test-key',
    })) {
      events.push(event as { type: string });
    }

    expect(events.filter((e) => e.type === 'error').length).toBe(0);
  });

  // WD-1846: 도구를 함께 부르면 마지막 도구가 아니라 결과의 호출 id 로 실패 도구를 정해야 한다
  describe('AS-WD1846: 함께 부른 도구의 연속 실패 집계', () => {
    /** [execute_sql_query, list_datasets] 를 함께 부르고 results(i) 를 돌려주는 턴을 HALT_AT 번 되풀이해 error 문구를 모은다 */
    async function haltMessages(results: (i: number) => unknown[]): Promise<string[]> {
      const { query } = await import('@anthropic-ai/claude-agent-sdk');
      async function* fakeStream() {
        for (let i = 0; i < HALT_AT; i++) {
          yield {
            type: 'assistant',
            message: {
              content: [
                { type: 'tool_use', id: `a_${i}`, name: 'execute_sql_query', input: { sql: 'q' } },
                { type: 'tool_use', id: `b_${i}`, name: 'list_datasets', input: {} },
              ],
            },
          };
          yield { type: 'user', message: { content: results(i) } };
        }
        yield {
          type: 'result',
          subtype: 'success',
          session_id: 'sess-parallel',
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        };
      }
      vi.mocked(query).mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
      const { executeAgent } = await import('./agent-sdk.js');

      const messages: string[] = [];
      for await (const event of executeAgent({ message: 'hello', tenantId: 1, userId: 1, apiKey: 'sk-test-key' })) {
        if (event.type === 'error') messages.push(String(event.message));
      }
      return messages;
    }

    it('실패한 도구 이름으로 세고 중단한다', async () => {
      const messages = await haltMessages((i) => [
        { type: 'tool_result', tool_use_id: `a_${i}`, content: 'column "x" does not exist', is_error: true },
        { type: 'tool_result', tool_use_id: `b_${i}`, content: 'ok', is_error: false },
      ]);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('반복 실패');
      expect(messages[0]).toContain('execute_sql_query');
      expect(messages[0]).not.toContain('list_datasets');
    });

    it('id 없는 결과는 지금처럼 마지막 도구로 센다', async () => {
      const messages = await haltMessages(() => [
        { type: 'tool_result', content: 'column "x" does not exist', is_error: true },
      ]);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('list_datasets');
    });
  });

  // AS-20 (#708): 요청에 자격증명이 없으면 ambient ANTHROPIC_API_KEY 가 있어도 즉시 error.
  // 예전엔 ambient 키가 있으면 그것으로 진행했다(이 테스트는 env 가 비어 있을 때만 error 를 봤다).
  it('AS-20: yields error event when apiKey is missing even if ambient ANTHROPIC_API_KEY is set', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    const { executeAgent } = await import('./agent-sdk.js');

    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'ambient-must-not-leak';
    const events: unknown[] = [];
    try {
      for await (const event of executeAgent({
        message: 'hello',
        tenantId: 1,
        userId: 1,
        // no apiKey
      })) {
        events.push(event);
      }
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }

    // query should never be called — we bail out before reaching it
    expect(mockQuery).not.toHaveBeenCalled();

    // Should yield exactly one error event
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'AGENT_AUTH_OR_QUOTA_FAILURE' });
  });

  // AS-25 (Task 1): 인증 우선순위 — OAuth 구독 토큰 > 메서드 API 키 > 프로세스 환경 폴백.
  it('AS-25: oauthToken이 있으면 CLAUDE_CODE_OAUTH_TOKEN 설정하고 ANTHROPIC_API_KEY 제거', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-oauth',
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

    const events: unknown[] = [];
    for await (const event of executeAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      oauthToken: 'oat-1',
      apiKey: 'sk-should-be-dropped',
    })) {
      events.push(event);
    }

    expect(mockQuery).toHaveBeenCalledOnce();
    const callArgs = mockQuery.mock.calls[0][0] as {
      options?: { env?: Record<string, string | undefined> };
    };
    expect(callArgs.options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe('oat-1');
    expect(callArgs.options?.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(events.every((e) => (e as { type: string }).type !== 'error')).toBe(true);
  });

  it('AS-26: oauthToken 없고 apiKey 있으면 ANTHROPIC_API_KEY 설정', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-apikey',
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

    for await (const _event of executeAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-1',
    })) {
      // drain
    }

    const callArgs = mockQuery.mock.calls[0][0] as {
      options?: { env?: Record<string, string | undefined> };
    };
    expect(callArgs.options?.env?.ANTHROPIC_API_KEY).toBe('sk-1');
    expect(callArgs.options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('AS-27: 토큰·키 모두 없으면 error 이벤트 후 query 미호출', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    const { executeAgent } = await import('./agent-sdk.js');

    const events: unknown[] = [];
    for await (const event of executeAgent({ message: 'hi', tenantId: 1, userId: 1 })) {
      events.push(event);
    }

    expect(mockQuery).not.toHaveBeenCalled();
    expect(events.some((e) => (e as { type: string }).type === 'error')).toBe(true);
  });

  it('AS-BUDGET: queryOptions에 maxBudgetUsd가 설정된다', async () => {
    const mockQuery = vi.mocked((await import('@anthropic-ai/claude-agent-sdk')).query);
    async function* fakeStream() {
      yield { type: 'result', subtype: 'success', session_id: 's', usage: {} } as never;
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof mockQuery>);
    const { executeAgent } = await import('./agent-sdk.js');
    for await (const _e of executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-test' } as never)) {
      void _e;
    }
    const opts = (mockQuery.mock.calls[0][0] as { options: { maxBudgetUsd?: number } }).options;
    expect(opts.maxBudgetUsd).toBe(MAX_BUDGET_USD);
  });

  it('AS-ALARM: 누적 토큰이 임계 초과 시 cost_alarm 1회 emit', async () => {
    const mockQuery = vi.mocked((await import('@anthropic-ai/claude-agent-sdk')).query);
    const big = COST_ALARM_TOKENS + 1_000_000;
    async function* fakeStream() {
      yield {
        type: 'stream_event',
        event: { type: 'message_start', message: { usage: { input_tokens: big } } },
      } as never;
      yield { type: 'result', subtype: 'success', session_id: 's', usage: {} } as never;
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof mockQuery>);
    const { executeAgent } = await import('./agent-sdk.js');
    const events: Array<{ type: string }> = [];
    for await (const e of executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-test' } as never)) {
      events.push(e as { type: string });
    }
    expect(events.filter((e) => e.type === 'cost_alarm')).toHaveLength(1);
  });

  it('AS-ALARM-NONE: 임계 미만이면 cost_alarm 없음', async () => {
    const mockQuery = vi.mocked((await import('@anthropic-ai/claude-agent-sdk')).query);
    async function* fakeStream() {
      yield {
        type: 'stream_event',
        event: { type: 'message_start', message: { usage: { input_tokens: 100 } } },
      } as never;
      yield { type: 'result', subtype: 'success', session_id: 's', usage: {} } as never;
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof mockQuery>);
    const { executeAgent } = await import('./agent-sdk.js');
    const events: Array<{ type: string }> = [];
    for await (const e of executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-test' } as never)) {
      events.push(e as { type: string });
    }
    expect(events.filter((e) => e.type === 'cost_alarm')).toHaveLength(0);
  });
});

/**
 * Task 9: 세션 사용자 권한 조회 → MCP 도구 필터링 연동 테스트.
 *
 * fetchSessionPermissionsFailClosed 가 성공 시 권한 배열을 그대로 반환하고,
 * 실패 시 `[]` 로 폴백(fail-closed)하는지 검증한다. 또한 executeAgent 실행 경로에서
 * 권한 조회가 실패해도 에이전트가 정상 기동하고, createFireHubMcpServer 에
 * `userPermissions: []` 가 전달되어 T8 필터가 파괴 도구를 차단하도록 한다.
 */
describe('fetchSessionPermissionsFailClosed (Task 9)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('AS-T9-1: returns permission codes on success', async () => {
    const { fetchSessionPermissionsFailClosed } = await import('../mcp/session-permissions.js');
    const apiClient = {
      getSessionPermissions: vi.fn().mockResolvedValue(['dataset:read', 'dataset:delete']),
    } as unknown as import('../mcp/api-client.js').FireHubApiClient;

    const result = await fetchSessionPermissionsFailClosed(apiClient);
    expect(result).toEqual(['dataset:read', 'dataset:delete']);
  });

  it('AS-T9-2: returns [] (fail-closed) when backend errors', async () => {
    const { fetchSessionPermissionsFailClosed } = await import('../mcp/session-permissions.js');
    const apiClient = {
      getSessionPermissions: vi.fn().mockRejectedValue(new Error('API 오류 (500): boom')),
    } as unknown as import('../mcp/api-client.js').FireHubApiClient;

    const result = await fetchSessionPermissionsFailClosed(apiClient);
    // 중요: undefined 가 아닌 빈 배열이어야 T8 필터가 파괴 도구를 차단(fail-closed)한다
    expect(result).toEqual([]);
    expect(result).not.toBeUndefined();
  });

  it('AS-T9-2b: 요청 타임아웃을 api 클라이언트에 넘긴다 (WD-63 — 멈춘 api 가 stdio 핸드셰이크를 막지 않게)', async () => {
    const { fetchSessionPermissionsFailClosed, SESSION_PERMISSIONS_TIMEOUT_MS } = await import(
      '../mcp/session-permissions.js'
    );
    const getSessionPermissions = vi.fn().mockResolvedValue([]);
    const apiClient = { getSessionPermissions } as unknown as import('../mcp/api-client.js').FireHubApiClient;

    await fetchSessionPermissionsFailClosed(apiClient);
    await fetchSessionPermissionsFailClosed(apiClient, undefined, 1234);
    expect(getSessionPermissions).toHaveBeenNthCalledWith(1, SESSION_PERMISSIONS_TIMEOUT_MS);
    expect(getSessionPermissions).toHaveBeenNthCalledWith(2, 1234);
  });

  it('AS-T9-3: executeAgent still runs and passes userPermissions=[] to MCP server on permission fetch failure', async () => {
    const { FireHubApiClient } = await import('../mcp/api-client.js');
    const { createFireHubMcpServer } = await import('../mcp/firehub-mcp-server.js');
    const { query } = await import('@anthropic-ai/claude-agent-sdk');

    // FireHubApiClient 인스턴스의 getSessionPermissions 가 500 으로 실패하도록 재구성
    vi.mocked(FireHubApiClient).mockImplementationOnce(function (this: Record<string, unknown>) {
      this.getSessionPermissions = vi.fn().mockRejectedValue(new Error('API 오류 (500): boom'));
      return this as unknown as import('../mcp/api-client.js').FireHubApiClient;
    } as unknown as typeof FireHubApiClient);

    // 최소한의 성공 스트림
    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-t9',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    vi.mocked(query).mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');

    const events: unknown[] = [];
    for await (const event of executeAgent({
      message: 'hello',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test',
    })) {
      events.push(event);
    }

    // 에이전트는 여전히 실행되어 done 이벤트를 방출해야 한다 (권한 조회 실패가 치명적이지 않음)
    expect(events.some((e) => (e as { type: string }).type === 'done')).toBe(true);
    expect(events.every((e) => (e as { type: string }).type !== 'error')).toBe(true);

    // createFireHubMcpServer 는 userPermissions: [] 로 호출되어야 한다 (fail-closed)
    expect(createFireHubMcpServer).toHaveBeenCalled();
    const callArgs = vi.mocked(createFireHubMcpServer).mock.calls.at(-1);
    expect(callArgs).toBeDefined();
    // 두 번째 인자는 { userPermissions: [] } 여야 한다
    const options = callArgs?.[1] as { userPermissions?: string[] } | undefined;
    expect(options?.userPermissions).toEqual([]);
  });

  // S3: Proactive 실행(aiPurpose 'share')이면 MCP 도구에 주입되는 api 클라이언트가 share 목적을 싣는다.
  it("AS-S3: aiPurpose 'share' 를 FireHubApiClient 의 purpose 로 넘기고, 없으면 undefined", async () => {
    const { FireHubApiClient } = await import('../mcp/api-client.js');
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-s3',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    const { executeAgent } = await import('./agent-sdk.js');
    for (const aiPurpose of ['share', undefined] as const) {
      vi.mocked(FireHubApiClient).mockClear();
      vi.mocked(query).mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
      const events = executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-test', aiPurpose });
      for await (const _event of events) {
        void _event;
      }
      expect(vi.mocked(FireHubApiClient).mock.calls[0][4]).toEqual({ purpose: aiPurpose });
    }
  });

  // WD-198: 스마트 작업 실행 id 를 MCP 도구에 주입되는 api 클라이언트로 넘긴다(X-Proactive-Execution-Id).
  it('AS-WD198: proactiveExecutionId 를 FireHubApiClient 옵션으로 넘긴다', async () => {
    const { FireHubApiClient } = await import('../mcp/api-client.js');
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    async function* fakeStream() {
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-198',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    const { executeAgent } = await import('./agent-sdk.js');
    vi.mocked(FireHubApiClient).mockClear();
    vi.mocked(query).mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
    const events = executeAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      apiKey: 'sk-test',
      aiPurpose: 'share',
      proactiveExecutionId: 21,
    });
    for await (const _event of events) {
      void _event;
    }
    expect(vi.mocked(FireHubApiClient).mock.calls[0][4]).toEqual({ purpose: 'share', proactiveExecutionId: 21 });
  });
});

/**
 * SDK 경로가 세션 귀속 표식을 실제로 남기는지 확인한다.
 *
 * <p><b>왜 이 테스트가 따로 필요한가.</b> `session-owner.test.ts` 는 모듈을 직접 부르고
 * `chat.test.ts` 는 판정 함수를 목으로 막는다 — 둘 다 "에이전트를 실행하면 표식이 생긴다" 는
 * 배선은 검증하지 못한다. 그리고 표식이 정말 필요한 곳이 바로 이 경로다: CLI 는 cwd 가
 * 테넌트별이라 프로젝트 디렉터리까지 갈리지만 SDK 는 cwd 를 지정하지 않아 모든 테넌트가 한
 * 디렉터리를 공유하고, `agentType` 기본값이 `sdk` 다. 여기 배선이 빠지면 기본 경로에서만
 * 심층방어가 통째로 사라진다.
 */
describe('executeAgent — 세션 귀속 표식 배선', () => {
  const home = useTempHome('firehub-agent-sdk-owner');

  // AS-OWN-01: init 이벤트의 sessionId 가 요청 테넌트 디렉터리에 표식으로 남는다.
  it('AS-OWN-01: writes the ownership marker under the requesting tenant', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const mockQuery = vi.mocked(query);

    async function* fakeStream() {
      yield { type: 'system', subtype: 'init', session_id: 'sdk-sess-1' };
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sdk-sess-1',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);

    const { executeAgent } = await import('./agent-sdk.js');
    for await (const _e of executeAgent({
      message: 'hi',
      tenantId: 7,
      userId: 1,
      apiKey: 'sk-test',
    })) {
      // drain
    }

    // 표식은 실패해도 채팅을 죽이지 않는 fire-and-forget 이라 기록이 한 틱 늦을 수 있다.
    await vi.waitFor(async () => {
      const markers = await readdir(join(home.path, '.firehub', 'session-owner', 't7'));
      expect(markers).toContain('sdk-sess-1');
    });
    // 다른 테넌트 디렉터리에는 생기지 않아야 한다 — 생겼다면 테넌트 파생이 틀린 것이다.
    await expect(readdir(join(home.path, '.firehub', 'session-owner', 't1'))).rejects.toThrow();
  });
});

/**
 * #708/#711: ambient 자격증명 차단과 인증 실패의 단일 error 변환.
 * ambient 값을 process.env 에 실제로 심어 두고, query() 에 넘어간 env 에 그 값이 없음을 본다.
 */
describe('executeAgent — ambient 자격증명 차단 / 공급자 오류 (#708, #711)', () => {
  const AMBIENT = {
    ANTHROPIC_AUTH_TOKEN: 'ambient-bearer',
    ANTHROPIC_BASE_URL: 'https://ambient.example',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
    AWS_ACCESS_KEY_ID: 'AKIA-ambient',
    CLAUDE_CODE_OAUTH_TOKEN: 'ambient-oauth',
    ANTHROPIC_API_KEY: 'ambient-key',
    CLAUDE_CODE_MAX_RETRIES: '10',
  } as const;

  function withAmbient<T>(fn: () => Promise<T>): Promise<T> {
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(AMBIENT)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    return fn().finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
  }

  it('AS-AMBIENT-01: 요청 API 키만 자식 env 에 실리고 ambient 인증 경로는 하나도 도달하지 않는다', async () => {
    const mockQuery = vi.mocked((await import('@anthropic-ai/claude-agent-sdk')).query);
    async function* fakeStream() {
      yield { type: 'result', subtype: 'success', session_id: 's', usage: {} } as never;
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof mockQuery>);
    const { executeAgent } = await import('./agent-sdk.js');

    await withAmbient(async () => {
      for await (const _e of executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-request' })) {
        void _e;
      }
    });

    const env = (mockQuery.mock.calls.at(-1)![0] as { options: { env: NodeJS.ProcessEnv } }).options.env;
    expect(env.ANTHROPIC_API_KEY).toBe('sk-request');
    for (const name of Object.keys(AMBIENT)) {
      if (name === 'ANTHROPIC_API_KEY' || name === 'CLAUDE_CODE_MAX_RETRIES') continue;
      expect(env[name], name).toBeUndefined();
    }
    // #711: 재시도 횟수는 호스트 값(10)이 아니라 코드가 정한 값이다.
    expect(env.CLAUDE_CODE_MAX_RETRIES).toBe('2');
  });

  it('AS-AUTH-ERR: 인증 실패 assistant(error=authentication_failed) → 한국어 error 1건, text/done 없음', async () => {
    const mockQuery = vi.mocked((await import('@anthropic-ai/claude-agent-sdk')).query);
    async function* fakeStream() {
      yield {
        type: 'assistant',
        parent_tool_use_id: null,
        error: 'authentication_failed',
        message: {
          content: [{ type: 'text', text: 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' }],
        },
      } as never;
      yield {
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Failed to authenticate. API Error: 401',
        session_id: 's',
        usage: {},
      } as never;
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof mockQuery>);
    const { executeAgent } = await import('./agent-sdk.js');

    const events: Array<{ type: string; message?: string }> = [];
    for await (const e of executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-bad' })) {
      events.push(e as { type: string; message?: string });
    }

    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('API 키 또는 OAuth 토큰');
    expect(errors[0].message).toContain('설정 › AI 에이전트');
    // #711: 프로액티브가 502 + 이 코드로 응답하도록 기계 판독 코드를 싣는다.
    expect((errors[0] as { code?: string }).code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
    expect(events.some((e) => e.type === 'text')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('AS-RESULT-ISERR: 회복 가능 오류(rate_limit) 뒤 result(success, is_error) → error 1건, done 없음', async () => {
    const mockQuery = vi.mocked((await import('@anthropic-ai/claude-agent-sdk')).query);
    async function* fakeStream() {
      yield {
        type: 'assistant',
        parent_tool_use_id: null,
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'API Error: 429 rate_limit_error' }] },
      } as never;
      yield {
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'API Error: 429 rate_limit_error',
        session_id: 's',
        usage: {},
      } as never;
    }
    mockQuery.mockReturnValue(fakeStream() as unknown as ReturnType<typeof mockQuery>);
    const { executeAgent } = await import('./agent-sdk.js');

    const events: Array<{ type: string; message?: string }> = [];
    for await (const e of executeAgent({ message: 'hi', tenantId: 1, userId: 1, apiKey: 'sk-ok' })) {
      events.push(e as { type: string; message?: string });
    }

    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('요청 한도');
    expect(events.some((e) => e.type === 'text')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });
});

describe('processMessage — 공급자 오류 (#711)', () => {
  it('PM-ISERR: result(success) 에 is_error=true 면 done 이 아니라 error 다', () => {
    const events = processMessage(
      {
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Invalid API key · Please run /login',
        session_id: 's',
        usage: {},
      } as unknown as SDKMessage,
      mockTag,
      false,
    );
    expect(events.map((e) => e.type)).toEqual(['error']);
    expect(String(events[0].message)).toContain('API 키 또는 OAuth 토큰');
  });

  it('PM-PENDING-ERRSUB: 억제된 공급자 오류 뒤 result 가 error_* subtype 이면 번역된 안내와 코드를 쓴다', () => {
    const state = createDesignGuardRelayState();
    processMessage(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'API Error: 429 rate_limit_error' }] },
      } as unknown as SDKMessage,
      mockTag,
      false,
      state,
    );
    const events = processMessage(
      {
        type: 'result',
        subtype: 'error_during_execution',
        errors: ['API Error: 429 rate_limit_error'],
        session_id: 's',
        usage: {},
      } as unknown as SDKMessage,
      mockTag,
      false,
      state,
    );
    expect(events.map((e) => e.type)).toEqual(['error']);
    expect(String(events[0].message)).toContain('요청 한도');
    expect(events[0].code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
  });

  it('PM-MAXOUT: max_output_tokens 오류는 Claude Code 가 자동 회복하므로 error 로 바꾸지 않는다', () => {
    const events = processMessage(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        error: 'max_output_tokens',
        message: { content: [{ type: 'text', text: '부분 응답' }] },
      } as unknown as SDKMessage,
      mockTag,
      false,
    );
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });

  it('PM-SUBAGENT-ERR: subagent(parent_tool_use_id 있음) 오류는 메인 error 로 바꾸지 않는다', () => {
    const events = processMessage(
      {
        type: 'assistant',
        parent_tool_use_id: 'toolu_1',
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'API Error: 429' }] },
      } as unknown as SDKMessage,
      mockTag,
      false,
    );
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });
});

// WD-765: 리포트 저장 도구는 위임 전용이다 — SDK 스트림에서 메인 top-level(parent_tool_use_id 없음) 호출은 정책 오류로
// 끊고, report-writer 하위 에이전트 안(parent_tool_use_id 있음) 호출은 통과시킨다(agent-sdk 가 parent_tool_use_id 를
// checkToolPolicy 에 넘기는지 고정한다).
describe('executeAgent — 리포트 저장 도구 위임 전용 (WD-765)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  /** write_report_file tool_use 를 parent 와 함께 흘린 뒤 이벤트를 모은다. */
  const run = async (parent: string | null) => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    async function* fakeStream() {
      yield {
        type: 'assistant',
        parent_tool_use_id: parent,
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_write_1',
              name: 'mcp__firehub__write_report_file',
              input: { fileName: 'report.html', content: '<!DOCTYPE html>' },
            },
          ],
        },
      };
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-report',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    vi.mocked(query).mockReturnValue(fakeStream() as unknown as ReturnType<typeof query>);
    const { executeAgent } = await import('./agent-sdk.js');
    const events: { type: string; message?: unknown }[] = [];
    for await (const event of executeAgent({ message: '리포트', tenantId: 1, userId: 1, apiKey: 'sk-test-key' })) {
      events.push(event as { type: string; message?: unknown });
    }
    return events;
  };

  it('메인이 직접 호출하면 정책 오류로 스트림을 끊는다', async () => {
    const events = await run(null);
    const errs = events.filter((e) => e.type === 'error');
    expect(errs).toHaveLength(1);
    expect(String(errs[0].message)).toMatch(/blocked by policy \(WD-765\)/);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('report-writer 하위 에이전트 안(parent_tool_use_id 있음)의 호출은 통과한다', async () => {
    const events = await run('toolu_delegate_report');
    expect(events.filter((e) => e.type === 'error')).toHaveLength(0);
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });
});
