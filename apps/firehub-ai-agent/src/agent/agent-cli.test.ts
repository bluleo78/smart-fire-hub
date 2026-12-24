/**
 * agent-cli.ts 단위 테스트
 *
 * 핵심 회귀 방지 대상:
 * - #240: firehub subagent 정의가 spawn된 claude CLI에 전달되어야 한다.
 *   누락 시 메인 에이전트가 `Agent(subagent_type: "pipeline-builder")` 호출 시
 *   "Agent type not found" 에러가 발생하고 subagent rules.md가 우회된다.
 * - #260: subagent 정의는 `--agents <json>` 인자가 아닌 cwd `.claude/agents/<name>.md`
 *   파일로 전달되어야 한다. JSON 인자가 172KB → Linux MAX_ARG_STRLEN(128KB) 초과로 spawn E2BIG 재발.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import { readFileSync, existsSync } from 'fs';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { useTempHome } from './temp-home.fixture.js';
import { join } from 'path';
import { MAX_BUDGET_USD, COST_ALARM_TURNS, MAX_TURNS_REACHED_MESSAGE } from '../constants.js';

// child_process.spawn을 모킹하여 실제 CLI를 띄우지 않고 인자만 검증한다.
const spawnMock = vi.fn();
vi.mock('child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

// #259: --system-prompt-file 의 파일은 finally 에서 unlink 되므로
// spawn 호출 시점에 즉시 캡처해두어야 테스트에서 검증 가능.
let capturedSystemPromptFile: { path: string; content: string } | null = null;

// loadSubagents가 디스크를 읽지 않도록 모킹.
vi.mock('./subagent-loader.js', async () => {
  const actual = await vi.importActual<typeof import('./subagent-loader.js')>('./subagent-loader.js');
  return {
    ...actual,
    loadSubagents: vi.fn(() => ({
      'pipeline-builder': {
        description: '파이프라인 빌더',
        prompt: '당신은 파이프라인 빌더입니다.',
      },
      'dataset-manager': {
        description: '데이터셋 매니저',
        prompt: '당신은 데이터셋 매니저입니다.',
      },
      'smart-job-manager': {
        description: '스마트 작업 매니저',
        prompt: '당신은 스마트 작업 매니저입니다.',
      },
      'data-analyst': {
        description: '데이터 분석가',
        prompt: '당신은 데이터 분석가입니다.',
      },
    })),
    buildSubagentGuide: vi.fn(
      () =>
        '\n\n## 전문 에이전트 활용\n\n### pipeline-builder\n파이프라인 빌더\n\n### dataset-manager\n데이터셋 매니저\n\n### smart-job-manager\n스마트 작업 매니저\n\n',
    ),
  };
});

import { executeCliAgent, readCliTranscript } from './agent-cli.js';
import { HALT_AT } from './failure-streak.js';
import { loadSubagents } from './subagent-loader.js';
import { TIBERO_SQL_GUIDE } from './tibero-sql-guide.js';

/** spawn() 호출 시 사용할 가짜 child process — readline 호환 stdout Readable + stderr EventEmitter. */
function makeFakeChild() {
  const stdout = Readable.from([]); // 빈 stream → 즉시 종료
  const stderr = new EventEmitter() as EventEmitter & { on: EventEmitter['on'] };

  const child = new EventEmitter() as EventEmitter & {
    stdout: Readable;
    stderr: EventEmitter;
    kill: (sig?: string) => void;
  };
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn();

  return child;
}

/**
 * 특정 stdout 라인을 순차적으로 내보내는 가짜 child process를 생성한다.
 * Tier2 강제중단 테스트에서 사용 (lines를 스트리밍하는 Readable 생성).
 */
function makeFakeChildWithLines(lines: string[]) {
  const stdout = Readable.from(lines.map((l) => l + '\n'));
  const stderr = new EventEmitter() as EventEmitter & { on: EventEmitter['on'] };

  const child = new EventEmitter() as EventEmitter & {
    stdout: Readable;
    stderr: EventEmitter;
    kill: (sig?: string) => void;
  };
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn();

  return child;
}

describe('executeCliAgent — Tier2 연속 실패 강제중단 (#271)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('동일 도구가 동일 오류로 8회 실패하면 child.kill + error emit', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = `tu_${i}`;
      lines.push(
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'execute_sql_query', input: { sql: `q${i}` }, id }] },
        }),
      );
      lines.push(
        JSON.stringify({
          type: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: id, content: 'column "x" does not exist', is_error: true }],
          },
        }),
      );
    }
    lines.push(JSON.stringify({ type: 'result' }));

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    // 제너레이터의 모든 이벤트를 수집한다.
    const events: Array<{ type: string; message?: unknown }> = [];
    for await (const ev of executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; message?: unknown });
    }

    const errs = events.filter((e) => e.type === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(String(errs[0].message)).toContain('execute_sql_query');
    expect(child.kill).toHaveBeenCalled();
  });
});

describe('executeCliAgent — #428/#429 subagent 결과 중복 relay 억제 (화이트리스트 폐지)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('pipeline-builder 위임 완료 후 메인이 같은 요청에서 재요약하면 억제한다(문구 변형 포함)', async () => {
    const delegateToolUseId = 'toolu_delegate_1';
    const lines: string[] = [
      // 메인이 pipeline-builder 에 위임(Agent tool_use, parent 없음)
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'pipeline-builder', prompt: 'Mode: DESIGN\n...' },
            },
          ],
        },
      }),
      // subagent 자신의 완료 텍스트 — parent_tool_use_id = 위임 tool_use id.
      // 실제 라이브 재현에서 관찰된 동의어 표현("생성해도 될지")을 사용해, 정규식 기반
      // 판별이었다면 놓쳤을 케이스를 회귀 가드로 고정한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateToolUseId,
        message: {
          content: [{ type: 'text', text: '## 설계안 ...\n이 설계 그대로 생성해도 될지 확인 부탁드립니다.' }],
        },
      }),
      // 메인이 같은 요청 안에서 재요약을 시도(parent 없음) — 억제 대상
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '## 설계안 재요약 ...\n이대로 생성할까요?' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '파이프라인 만들어줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // subagent 자신의 확인 텍스트는 그대로 노출되고, 메인의 재요약은 억제되어 정확히 1개만 남는다.
    expect(texts).toEqual(['## 설계안 ...\n이 설계 그대로 생성해도 될지 확인 부탁드립니다.']);
  });

  it('pipeline-builder 위임이 없으면 메인 텍스트를 억제하지 않는다', async () => {
    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '일반 응답입니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '안녕',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(['일반 응답입니다.']);
  });

  it('#429: smart-job-manager(화이트리스트 밖 subagent) 위임 완료 후 메인 재요약도 억제한다', async () => {
    const delegateToolUseId = 'toolu_delegate_sjm';
    const lines: string[] = [
      // 메인이 smart-job-manager 에 위임(Agent tool_use, parent 없음) — pipeline-builder 등
      // 3개 화이트리스트에 없는 subagent_type 이라는 점이 이 테스트의 핵심.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'smart-job-manager', prompt: '스마트 작업 만들어줘' },
            },
          ],
        },
      }),
      // subagent 자신의 완료 텍스트(설계안 + 확인 질문).
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateToolUseId,
        message: {
          content: [{ type: 'text', text: '## 설계안 ...\n이대로 생성할까요?' }],
        },
      }),
      // 메인이 같은 요청 안에서 재요약을 시도(parent 없음) — 억제 대상.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '## 설계안 재요약 ...\n확인 부탁드립니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '스마트 작업 만들어줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    expect(texts).toEqual(['## 설계안 ...\n이대로 생성할까요?']);
  });

  it('#429: subagent 완료 후 메인이 새 tool_use 를 발행하면 억제를 해제하고 이후 메인 텍스트를 emit 한다', async () => {
    const delegateToolUseId = 'toolu_delegate_reset';
    const lines: string[] = [
      // 메인이 pipeline-builder 에 위임.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'pipeline-builder', prompt: 'Mode: DESIGN\n...' },
            },
          ],
        },
      }),
      // subagent 완료 텍스트 — 억제 플래그가 세팅된다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateToolUseId,
        message: { content: [{ type: 'text', text: '파이프라인을 생성했습니다.' }] },
      }),
      // 메인이 새 도구(다른 subagent 위임이 아닌 일반 도구)를 호출 — 재서술이 아니라 실제
      // 다음 작업이라는 구조적 증거이므로 이 시점에 억제가 해제되어야 한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_use', id: 'toolu_run', name: 'mcp__firehub__run_pipeline', input: { pipelineId: 1 } }],
        },
      }),
      // run_pipeline 결과에 대한 메인의 정당한 보고 — 억제되지 않고 emit 되어야 한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '파이프라인 실행을 시작했습니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '파이프라인 만들고 바로 실행해줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    expect(texts).toEqual(['파이프라인을 생성했습니다.', '파이프라인 실행을 시작했습니다.']);
  });

  it('#429: subagent 내부 tool_use(parent 있음)는 억제를 해제하지 않는다', async () => {
    const delegateToolUseId = 'toolu_delegate_internal';
    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'smart-job-manager', prompt: '스마트 작업 만들어줘' },
            },
          ],
        },
      }),
      // subagent 완료 텍스트 — 억제 플래그 세팅.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateToolUseId,
        message: { content: [{ type: 'text', text: '## 설계안 ...\n이대로 생성할까요?' }] },
      }),
      // subagent 가 완료 *후* 내부적으로 또 다른 도구를 호출하는 비정상 케이스를 가정해도
      // (parent_tool_use_id 가 위임 id) 메인의 억제 상태에는 영향이 없어야 한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateToolUseId,
        message: {
          content: [{ type: 'tool_use', id: 'toolu_internal', name: 'mcp__firehub__list_proactive_jobs', input: {} }],
        },
      }),
      // 메인의 재요약 시도 — 여전히 억제되어야 한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '## 설계안 재요약 ...\n확인 부탁드립니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '스마트 작업 만들어줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    expect(texts).toEqual(['## 설계안 ...\n이대로 생성할까요?']);
  });

  it('#430: SendMessage 로 재개한 비동기 subagent 가 지연 완료(task_notification)되면, 메인이 이미 직접 완료 보고를 한 뒤라도 재서술을 억제한다', async () => {
    // #428/#429는 같은 요청 안에서 Agent 로 위임 → parent_tool_use_id 로 태깅된 텍스트가
    // 인터리브되는 경우를 다뤘다. #430은 다른 턴(별도 HTTP 요청)에서 시작된 비동기 subagent 를
    // SendMessage 로 재개했는데, 메인이 그 완료를 기다리지 않고 스스로 도구를 호출해 먼저
    // 완료 보고를 한 뒤, 뒤늦게 도착한 system/task_notification 때문에 같은 내용을 또
    // 보고하던 실제 라이브 재현 패턴을 고정한다.
    const sendMessageToolUseId = 'toolu_sendmsg_1';
    const lines: string[] = [
      // 메인이 이전 턴에 pin된 subagent 를 SendMessage 로 재개(parent 없음)
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_use', id: sendMessageToolUseId, name: 'SendMessage', input: { to: 'a60d5da10faae7e5b' } },
          ],
        },
      }),
      // 메인이 위임 완료를 기다리지 않고 스스로 도구를 호출해 먼저 완료 보고를 한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_use', id: 'toolu_create_job', name: 'mcp__firehub__create_proactive_job', input: {} }],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: "'파이프라인 실패율 주간 체크' 스마트 작업이 등록됐습니다." }] },
      }),
      // 뒤늦게 비동기 subagent 완료 알림 도착 — SendMessage 의 tool_use id 를 참조.
      JSON.stringify({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'a60d5da10faae7e5b',
        tool_use_id: sendMessageToolUseId,
        status: 'completed',
      }),
      // 메인이 뒤늦은 알림을 보고 같은 내용을 다시 보고하려는 시도 — 억제 대상.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: "'파이프라인 실패율 주간 체크' 스마트 작업이 등록됐습니다." }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '네, 이대로 생성해주세요.',
      tenantId: 1,
      userId: 1,
      sessionId: 'cli-existing-session',
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    expect(texts).toEqual(["'파이프라인 실패율 주간 체크' 스마트 작업이 등록됐습니다."]);
  });

  it('#430: task_notification 의 tool_use_id 가 위임 목록에 없으면(무관한 알림) 메인 텍스트를 억제하지 않는다', async () => {
    const lines: string[] = [
      JSON.stringify({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'unrelated-task',
        tool_use_id: 'toolu_never_registered',
        status: 'completed',
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '일반 응답입니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '안녕',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(['일반 응답입니다.']);
  });
});

describe('executeCliAgent — #573 2차 수정: 동기(run_in_background:false) Agent 위임 fallback relay', () => {
  // 1차 수정(process-message.ts, SDK 프로바이더)은 실제 재현 경로인 CLI 프로바이더
  // (agentType: "cli" → agent-cli.ts)에 이식되지 않아 크로스체크에서 그대로 재발했다(회귀).
  // 이 describe 는 agent-cli.ts 에 이식한 fallback relay 를 라이브 트레이스
  // (crosscheck-573-attempt1.sse) 와 동일한 이벤트 시퀀스로 고정한다.
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('PM-573e: 동기 위임 tool_result 가 텍스트 없이 턴이 끝나면 footer 를 제거하고 강제로 relay 한다', async () => {
    const delegateToolUseId = 'toolu_sync_delegate_1';
    const lines: string[] = [
      // 메인이 dataset-manager 에 동기(run_in_background:false) 위임 — 크로스체크 실측 케이스.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: {
                subagent_type: 'dataset-manager',
                prompt: 'Mode: DESIGN\n...',
                run_in_background: false,
              },
            },
          ],
        },
      }),
      // 동기 위임 경로는 subagent 내부 텍스트가 interleave 되지 않고 tool_result 문자열
      // 하나로만 온다 — 실측 트레이스와 동일하게 agentId/<usage> footer 를 포함한다.
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: delegateToolUseId,
              content:
                "created_at은 시스템 예약 컬럼이라 사용할 수 없습니다. 대체 이름을 제안합니다.\n\n이 스키마로 생성할까요?agentId: ac10e871dec5c7204 (use SendMessage with to: 'ac10e871dec5c7204', summary: '<5-10 word recap>' to continue this agent)\n<usage>subagent_tokens: 19710\ntool_uses: 0\nduration_ms: 3010</usage>",
            },
          ],
        },
      }),
      // 메인이 아무 텍스트도 내지 않고 바로 턴 종료 — 회귀 재현.
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '테스트용 데이터셋 만들어줘. 컬럼은 created_at(날짜), value(숫자) 두개만.',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // 내부 식별자(agentId)/사용량 footer 는 제거되고 제안 본문만 강제 relay 되어야 한다.
    expect(texts).toEqual([
      'created_at은 시스템 예약 컬럼이라 사용할 수 없습니다. 대체 이름을 제안합니다.\n\n이 스키마로 생성할까요?',
    ]);
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });

  it('#582: 동기 위임 tool_result 에 다른 subagent 코드명이 포함되면 강제 relay 시 redact 한다', async () => {
    const delegateToolUseId = 'toolu_sync_delegate_582';
    const lines: string[] = [
      // 메인이 data-analyst 에 동기(run_in_background:false) 위임.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: {
                subagent_type: 'data-analyst',
                prompt: 'Mode: DESIGN\n...',
                run_in_background: false,
              },
            },
          ],
        },
      }),
      // data-analyst 자신의 응답 안에 다른 subagent 코드명(dataset-manager)이 그대로 포함된
      // 실측 크로스체크 재현 케이스(crosscheck-578-572-02/03).
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: delegateToolUseId,
              content:
                "현재는 빈 테이블이라 dataset-manager를 통한 데이터 임포트가 선행되어야 정확한 분석이 가능합니다.agentId: ac10e871dec5c7204 (use SendMessage with to: 'ac10e871dec5c7204', summary: '<5-10 word recap>' to continue this agent)\n<usage>subagent_tokens: 19710\ntool_uses: 0\nduration_ms: 3010</usage>",
            },
          ],
        },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '화재발생현황 데이터셋을 분석해서 월별 평균 사망자수를 내줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // 코드명(dataset-manager)은 중립 표현으로 치환되고, 실제 분석 안내 내용은 그대로 보존되어야 한다.
    expect(texts).toEqual([
      '현재는 빈 테이블이라 전문 에이전트를 통한 데이터 임포트가 선행되어야 정확한 분석이 가능합니다.',
    ]);
    expect(texts.join('')).not.toContain('dataset-manager');
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });

  it('PM-573f: 메인이 텍스트로 정상 relay 했으면 fallback 을 중복 적용하지 않는다', async () => {
    const delegateToolUseId = 'toolu_sync_delegate_2';
    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'dataset-manager', prompt: '...', run_in_background: false },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_result', tool_use_id: delegateToolUseId, content: '제안 내용...확인할까요?' }],
        },
      }),
      // 메인이 정상적으로 시스템 프롬프트를 준수해 텍스트로 relay 함.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '제안 내용...확인할까요?' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '테스트',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // fallback 이 중복 적용됐다면 같은 텍스트가 2번 나온다 — 정확히 1개여야 한다.
    expect(texts).toEqual(['제안 내용...확인할까요?']);
  });

  it('PM-573g: 비동기 위임(run_in_background 미지정)의 tool_result 는 fallback 대상이 아니다', async () => {
    const delegateToolUseId = 'toolu_async_delegate_1';
    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'dataset-manager', prompt: '...' },
            },
          ],
        },
      }),
      // 비동기 위임의 tool_result 는 보통 "Async agent launched..." 같은 안내이며 최종 응답이
      // 아니다 — run_in_background:false 로 표시되지 않았으므로 fallback 대상에서 제외돼야 한다.
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: delegateToolUseId, content: 'Async agent launched successfully.' },
          ],
        },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '테스트',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    expect(events.filter((e) => e.type === 'text')).toEqual([]);
  });

  it('PM-573h: 동기 위임 결과 이후 메인이 새 tool_use 를 발행하면(후속 작업) fallback relay 를 적용하지 않는다', async () => {
    const delegateToolUseId = 'toolu_sync_delegate_3';
    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'dataset-manager', prompt: '...', run_in_background: false },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_result', tool_use_id: delegateToolUseId, content: '스키마 확정, 생성 진행합니다.' }],
        },
      }),
      // 메인이 확인 텍스트 없이 바로 다음 도구를 호출 — 실제 후속 작업이 진행 중이라는 증거.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_use', id: 'toolu_create_dataset', name: 'mcp__firehub__create_dataset', input: {} }],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_create_dataset', content: '{"id":1}' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '데이터셋 생성이 완료됐습니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '테스트',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // fallback 이 잘못 끼어들었다면 '스키마 확정, 생성 진행합니다.' 가 먼저 나왔을 것이다.
    expect(texts).toEqual(['데이터셋 생성이 완료됐습니다.']);
  });

  it('PM-573i: 동기 위임 id 에 대해 뒤늦게 도착하는 중복 task_notification(#430)이 메인의 정상 relay 텍스트를 억제하지 않는다', async () => {
    // 라이브 크로스체크로 실제 확인된 2차 회귀의 진짜 원인: `Agent(run_in_background:false)` 로
    // 위임해도 CLI 는 내부적으로 같은 호출에 대해 `system/task_notification`(#430) 을 중복
    // 발사할 수 있다(관찰상 tool_result 직후 거의 즉시 도착). 이전 구현은 동기 위임 id 를
    // pendingDesignGuardToolUseIds 화이트리스트에도 함께 등록해, 이 중복 알림이 "이미
    // 사용자에게 보였다"는 잘못된 전제로 suppressMainText 를 세팅했고, 메인이 tool_result 를
    // 정상적으로 relay 하려는 유일한 텍스트까지 억제해 완전히 빈 응답이 재발했다.
    const delegateToolUseId = 'toolu_sync_delegate_430';
    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'dataset-manager', prompt: '...', run_in_background: false },
            },
          ],
        },
      }),
      // #430 중복 알림이 tool_result 보다 먼저 도착 — 라이브 재현과 동일 순서.
      JSON.stringify({
        type: 'system',
        subtype: 'task_notification',
        task_id: delegateToolUseId,
        tool_use_id: delegateToolUseId,
        status: 'completed',
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: delegateToolUseId,
              content: '다음과 같이 설계안을 제안합니다...이대로 생성할까요?',
            },
          ],
        },
      }),
      // 메인이 시스템 프롬프트를 준수해 tool_result 를 텍스트로 relay 하려는 시도 — 억제되면 안 된다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '다음과 같이 설계안을 제안합니다...이대로 생성할까요?' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '테스트용 데이터셋 만들어줘.',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // 중복 task_notification 때문에 억제됐다면 texts 가 빈 배열이었을 것이다(회귀 시 관찰된 증상).
    expect(texts).toEqual(['다음과 같이 설계안을 제안합니다...이대로 생성할까요?']);
  });
});

describe('executeCliAgent — #572 2차 수정: data-analyst 동기 위임과 조사 도구의 병렬 tool_use 배치', () => {
  // 1차 수정(#572, commit 44a81286)은 "data-analyst 위임은 항상 run_in_background:false" 규칙만
  // 추가했으나, 크로스체크에서 3회 연속 재현됐다 — 실제 재현 경로는 라이브 trace
  // (test-results/subagent-eval/2026-09-09T10-05/traces/crosscheck-572-r1.sse)와 동일하게, 메인이
  // Agent(data-analyst, run_in_background:false) 위임과 find_datasets/get_dataset 등 조사 도구를
  // 같은 turn 안에서 병렬로 발행하는 것이다 — 실행이 가벼운 도구가 먼저 끝나고 무거운 Agent 위임의
  // tool_result 는 가장 마지막에 도착한다. 메인은 자체 조사 결과로 결론 텍스트를 작성해 응답을
  // 마치고, data-analyst 의 실제 분석 결과는 어떤 text 에도 노출되지 않은 채 폐기됐다.
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('PM-572-2: 위임 tool_result 를 받기 전에 조사 도구가 병렬 발행되면, 메인의 자체 재조사 텍스트는 억제되고 위임의 실제 결과만 relay 된다', async () => {
    const delegateToolUseId = 'toolu_da_delegate';
    const delegateResultText =
      '"화재발생현황" 데이터셋을 찾아 월별 평균 사망자수를 집계했습니다: 1월 2.3명, 2월 1.8명...(LINE 차트 생성 완료)';
    const wrongMainText =
      '"화재발생현황"이라는 이름의 데이터셋은 없고, death_count 컬럼이 있는 fire_incidents 데이터셋은 0건이라 평균을 계산할 수 없습니다.';

    const lines: string[] = [
      // 메인이 data-analyst 에 동기 위임 — 라이브 trace 와 동일한 프롬프트.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: {
                subagent_type: 'data-analyst',
                description: '월별 평균 사망자수 분석',
                run_in_background: false,
                prompt: '화재발생현황 데이터셋을 찾아서 월별 평균 사망자수를 집계해줘.',
              },
            },
          ],
        },
      }),
      // 위임의 tool_result 가 오기 전에 메인이 조사 도구를 발행 — 병렬 배치의 정확한 재현.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_use', id: 'toolu_find_1', name: 'mcp__firehub__find_datasets', input: { query: '화재발생현황' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_find_1', content: '[{"datasetId":87,"name":"지역별 화재 통계"}]' },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_use', id: 'toolu_schema_1', name: 'mcp__firehub__get_data_schema', input: { datasetIds: [67, 87] } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_schema_1', content: '{"tables":[]}' }] },
      }),
      // 위임의 실제 tool_result 는 가장 마지막에 도착 — 라이브 trace 와 동일한 순서.
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_result', tool_use_id: delegateToolUseId, content: delegateResultText }],
        },
      }),
      // 메인이 자체 조사 결과로 재구성한 결론 텍스트로 응답 — 반드시 사용자에게 노출되면 안 된다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: wrongMainText }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '화재발생현황 데이터셋을 분석해서 월별 평균 사망자수를 내줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // 메인의 자체 재조사 텍스트(wrongMainText)는 절대 노출되지 않고, 위임의 실제 결과만 relay 된다.
    expect(texts).toEqual([delegateResultText]);
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });

  it('PM-572-2c: 라이브 재현으로 확정된 실제 메커니즘 — 조사 도구는 subagent 내부(parent 태그)이고, 메인은 위임의 tool_result 를 문자 그대로 relay 하지 않고 재구성(paraphrase)만 한다', async () => {
    // 2026-09-09 라이브 재현(curl 직접 호출, 동일 프롬프트 3회)으로 확정된 실제 원인: 최초
    // 가설(메인이 top-level 로 조사 도구를 병렬 발행)과 달리, find_datasets/get_dataset 등은
    // 전부 data-analyst subagent **내부**(parent_tool_use_id = 위임 tool_use id)에서 정당하게
    // 호출된 것이었다 — 이는 아무 문제가 없다. 진짜 결함은 위임의 tool_result 가 도착한 뒤
    // 메인이 그 내용을 문자 그대로 relay 하지 않고 자신의 말로 재구성(표 행 누락·문구 변경)해서
    // 응답한 것 — "텍스트를 냈다"는 사실만으로 정상 relay 로 신뢰하던 예전 로직이 이를 통과시켰다.
    const delegateToolUseId = 'toolu_01FCnsqvfY3XyXvjQx91Z6rQ';
    const delegateResultText =
      '이 테스트 더미셋도 0건, 사망자 관련 컬럼 없음. 확인 완료했습니다.\n\n## 결론: "화재발생현황"이라는 이름의 데이터셋은 존재하지 않으며, 월별 평균 사망자수를 산출할 수 있는 데이터가 없습니다\n\n| 데이터셋 | 사망자 관련 컬럼 | 행 수 |\n|---|---|---|\n| fire_incidents | death_count | 0건 |\n| fire_stats | casualties | 5건 |';
    const paraphrasedMainText =
      '"화재발생현황"이라는 이름의 데이터셋은 없고, 월별 평균 사망자수를 산출할 데이터가 없습니다.\n\n| 데이터셋 | 컬럼 | 행 수 |\n|---|---|---|\n| fire_incidents | death_count | 0건 |';

    const lines: string[] = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: delegateToolUseId,
              name: 'Agent',
              input: { subagent_type: 'data-analyst', run_in_background: false, prompt: '...' },
            },
          ],
        },
      }),
      // subagent 내부 조사 — parent_tool_use_id 가 위임 tool_use id 로 채워져 있다(정당한 흐름).
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateToolUseId,
        message: {
          content: [{ type: 'tool_use', id: 'toolu_inner_find', name: 'mcp__firehub__find_datasets', input: {} }],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: delegateToolUseId,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_inner_find', content: '[]' }] },
      }),
      // 위임의 최종 tool_result(top-level, parent 없음) — subagent 의 실제 완료 내용.
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_result', tool_use_id: delegateToolUseId, content: delegateResultText }],
        },
      }),
      // 메인이 이 tool_result 를 받고도 자신의 말로 재구성(paraphrase)한 텍스트로 응답 — 새
      // top-level tool_use 는 전혀 없다(라이브 재현과 동일).
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: paraphrasedMainText }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];

    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '화재발생현황 데이터셋을 분석해서 월별 평균 사망자수를 내줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }

    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // 메인의 paraphrase 텍스트는 노출되지 않고, 위임의 tool_result 원문이 정확히 1번 relay 된다.
    expect(texts).toEqual([delegateResultText]);
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });
});

describe('executeCliAgent — #240 subagent registration', () => {
  beforeEach(() => {
    spawnMock.mockReset();
    capturedSystemPromptFile = null;
    spawnMock.mockImplementation((_bin: string, args: unknown) => {
      const argv = args as string[];
      // #259: --system-prompt-file 의 임시 파일은 finally 에서 unlink 되므로
      // spawn 호출 시점에 즉시 읽어 캡처해둔다.
      const fileIdx = argv.indexOf('--system-prompt-file');
      if (fileIdx >= 0) {
        const path = argv[fileIdx + 1];
        try {
          capturedSystemPromptFile = { path, content: readFileSync(path, 'utf-8') };
        } catch {
          /* ignore */
        }
      }
      return makeFakeChild();
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('subagent 정의가 cwd .claude/agents/<name>.md 파일로 작성되어야 한다 (#240, #260)', async () => {
    const gen = executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 9999, // 고정 userId — userWorkDir 경로 예측 가능
      useSubscription: false,
      apiKey: 'sk-test',
    });

    for await (const _ev of gen) {
      // drain
    }

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [bin, args, opts] = spawnMock.mock.calls[0];
    expect(bin).toBe('claude');

    // #260: argv 에는 --agents 가 더 이상 포함되지 않아야 한다.
    const argv = args as string[];
    expect(argv).not.toContain('--agents');

    // cwd 의 .claude/agents/*.md 가 작성되어 있어야 한다.
    const cwd = (opts as { cwd: string }).cwd;
    const agentsDir = join(cwd, '.claude', 'agents');
    expect(existsSync(join(agentsDir, 'pipeline-builder.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'dataset-manager.md'))).toBe(true);

    const pbContent = readFileSync(join(agentsDir, 'pipeline-builder.md'), 'utf-8');
    expect(pbContent).toMatch(/^---\n/);
    expect(pbContent).toContain('name: pipeline-builder');
    expect(pbContent).toContain('description: "파이프라인 빌더"');
    expect(pbContent).toContain('당신은 파이프라인 빌더입니다.');
  });

  // #266: allow-by-default 정책 — --allowed-tools 미전달, --disallowed-tools 만 명시 차단
  // 이전 회귀(#256)에서 발견된 host 도구 우회를 막으면서, 신규 호스트 도구가 자동 차단돼
  // 채팅이 무응답으로 끊기는 사고(AskUserQuestion 회귀)를 동시에 방지한다.
  it('spawn된 claude CLI 인자: --allowed-tools 미전달, --disallowed-tools 만 명시 차단 (#266)', async () => {
    const gen = executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    });

    for await (const _ev of gen) {
      // drain
    }

    const argv = spawnMock.mock.calls[0][1] as string[];

    // --allowed-tools 는 더 이상 전달되지 않는다 (allow-by-default)
    expect(argv).not.toContain('--allowed-tools');

    // --disallowed-tools: 명시 차단 도구만 전달
    const disallowedIdx = argv.indexOf('--disallowed-tools');
    expect(disallowedIdx).toBeGreaterThan(-1);
    const disallowedValue = argv[disallowedIdx + 1];
    // 호스트 파일 변조 / skill·task ecosystem / meta-search 차단 유지
    for (const blocked of ['Skill', 'TaskCreate', 'TaskUpdate', 'Write', 'Edit', 'NotebookEdit', 'ToolSearch']) {
      expect(disallowedValue).toContain(blocked);
    }
    // #266: AskUserQuestion / Glob / Grep / LS / WebFetch / WebSearch 는 차단 대상이 아니다
    expect(disallowedValue).not.toContain('AskUserQuestion');
    expect(disallowedValue).not.toContain('WebFetch');
    expect(disallowedValue).not.toContain('WebSearch');

    // --disable-slash-commands: 호스트 skill ecosystem 자동 로드 차단
    expect(argv).toContain('--disable-slash-commands');
  });

  // WD-765: 스마트 작업 리포트 실행(reportDir)은 mcp.json 의 firehub env 로 reportDir 을 넘겨 전용 저장 도구를 연다.
  // Write 는 어느 경로에서도 차단(--disallowed-tools)이고 리포트 저장은 write_report_file 만 한다.
  it('reportDir 이 있으면 mcp.json env 에 FIREHUB_REPORT_DIR 를 싣고 Write 는 계속 차단한다 (WD-765)', async () => {
    const reportDir = '/tmp/proactive-report/t1/9998-100';
    for await (const _ev of executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 9998,
      useSubscription: false,
      apiKey: 'sk-test',
      reportDir,
    })) {
      // drain
    }

    const [, args, opts] = spawnMock.mock.calls[0];
    const argv = args as string[];
    const disallowedValue = argv[argv.indexOf('--disallowed-tools') + 1];
    expect(disallowedValue.split(',')).toContain('Write');

    const cwd = (opts as { cwd: string }).cwd;
    const cfg = JSON.parse(readFileSync(join(cwd, 'mcp.json'), 'utf-8')) as {
      mcpServers: { firehub: { env: Record<string, string> } };
    };
    expect(cfg.mcpServers.firehub.env.FIREHUB_REPORT_DIR).toBe(reportDir);
  });

  it('system-prompt-file 의 내용에 buildSubagentGuide 결과가 부착되어야 한다 (#259)', async () => {
    const gen = executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    });

    for await (const _ev of gen) {
      // drain
    }

    const argv = spawnMock.mock.calls[0][1] as string[];
    // #259: --system-prompt 직접 전달이 아닌 --system-prompt-file 로 파일 경로 전달.
    // ARG_MAX(128KB) 초과로 인한 spawn E2BIG 회피.
    expect(argv).toContain('--system-prompt-file');
    expect(argv).not.toContain('--system-prompt');

    expect(capturedSystemPromptFile).not.toBeNull();
    const systemPrompt = capturedSystemPromptFile!.content;
    // buildSubagentGuide가 반환한 헤더 마커가 포함되어야 한다.
    expect(systemPrompt).toContain('## 전문 에이전트 활용');
    expect(systemPrompt).toContain('pipeline-builder');
  });

  // WD-79: Tibero 테넌트는 Tibero 메인 프롬프트와 Tibero 서브에이전트 정의를 받는다(PG 는 그대로).
  // WD-744: 행 검색 안내는 방언이 아니라 rowSearch 플래그를 따른다 — 없으면 방언 기준(PG 켬·Tibero 끔).
  it.each([
    ['TIBERO', undefined, true, false],
    ['TIBERO', true, true, true],
    [undefined, undefined, false, true],
    [undefined, false, false, false],
  ] as const)(
    'dbDialect=%s · rowSearch=%s → 메인 프롬프트·서브에이전트 로드가 방언·플래그를 따른다 (WD-79·WD-744)',
    async (dbDialect, rowSearch, tibero, rowSearchShown) => {
      const loadSpy = vi.mocked(loadSubagents);
      loadSpy.mockClear();
      capturedSystemPromptFile = null;
      const gen = executeCliAgent({
        message: 'test',
        tenantId: 1,
        userId: 1,
        useSubscription: false,
        apiKey: 'sk-test',
        ...(dbDialect ? { dbDialect } : {}),
        ...(rowSearch !== undefined ? { rowSearch } : {}),
      });
      for await (const _ev of gen) {
        // drain
      }
      const systemPrompt = capturedSystemPromptFile!.content;
      expect(systemPrompt.includes(TIBERO_SQL_GUIDE) && TIBERO_SQL_GUIDE.length > 0).toBe(tibero);
      expect(systemPrompt.includes('search_dataset_rows')).toBe(rowSearchShown);
      expect(loadSpy).toHaveBeenCalledWith(undefined, tibero ? 'TIBERO' : undefined, rowSearch);
    },
  );
});

describe('executeCliAgent — #277 비용 가드레일', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('CLI-BUDGET-ARG: cliArgs에 --max-budget-usd 가 포함된다', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string });
    }
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain('--max-budget-usd');
    expect(args[args.indexOf('--max-budget-usd') + 1]).toBe(String(MAX_BUDGET_USD));
  });

  it('CLI-BUDGET-ERR: result error_max_budget_usd → 비용 한도 error 이벤트', async () => {
    const lines = [
      JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; message?: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; message?: string });
    }
    const errs = events.filter((e) => e.type === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(String(errs[0].message)).toContain('비용 한도');
  });

  // WD-59: --max-turns 상한에 닿으면 CLI 는 result.result 없이 error_max_turns 로 끝난다 — 영문 기본 문구 대신 안내를 낸다.
  it('CLI-MAXTURNS-ERR: result error_max_turns → 최대 턴 수 안내 error 이벤트', async () => {
    spawnMock.mockReturnValue(
      makeFakeChildWithLines([
        JSON.stringify({ type: 'result', subtype: 'error_max_turns', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }),
      ]),
    );
    const events: Array<{ type: string; message?: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; message?: string });
    }
    const errs = events.filter((e) => e.type === 'error');
    expect(errs).toHaveLength(1);
    expect(errs[0].message).toBe(MAX_TURNS_REACHED_MESSAGE);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('CLI-AUTH-ERR: result.result 에 "Not logged in" 포함 시 한국어 인증 안내 error 이벤트 (#410)', async () => {
    const lines = [
      JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        session_id: 's',
        result: 'Not logged in · Please run /login',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; message?: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; message?: string });
    }
    const errs = events.filter((e) => e.type === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    // 원문 영문 문구가 아니라 한국어 안내로 치환되어야 한다.
    expect(String(errs[0].message)).not.toContain('Not logged in');
    expect(String(errs[0].message)).toContain('인증이 만료');
  });

  it('CLI-AUTH-ERR-TEXT: 일반 assistant text 블록으로 인증 실패 문구가 오고 세션이 success 로 끝나는 경우도 한국어 안내로 치환 (#410 회귀)', async () => {
    // 크로스체크 재현: subtype=error* 경로가 아니라 assistant text 블록으로
    // "Failed to authenticate..." 가 오고, result.subtype 은 success(=done) 로 끝난다.
    const lines = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Failed to authenticate. API Error: 401 OAuth access token is invalid.' },
          ],
        },
      }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; message?: string; content?: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; message?: string; content?: string });
    }
    // 원문 영문 문구가 'text' 이벤트로도, 다른 어떤 이벤트로도 노출되면 안 된다.
    const leaked = events.some(
      (e) =>
        (typeof e.content === 'string' && /oauth access token is invalid/i.test(e.content)) ||
        (typeof e.message === 'string' && /oauth access token is invalid/i.test(e.message)),
    );
    expect(leaked).toBe(false);
    const errs = events.filter((e) => e.type === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(String(errs[0].message)).toContain('인증이 만료');
  });

  it('CLI-AUTH-ERR-DELTA: stream_event text_delta 로 인증 실패 문구가 조각나 오는 경우도 한국어 안내로 치환 (#410 회귀)', async () => {
    const lines = [
      JSON.stringify({ type: 'stream_event', delta: { type: 'text_delta', text: 'Failed to authenticate. ' } }),
      JSON.stringify({ type: 'stream_event', delta: { type: 'text_delta', text: 'Please run /login' } }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; message?: string; content?: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; message?: string; content?: string });
    }
    const textEvents = events.filter((e) => e.type === 'text');
    expect(textEvents.length).toBe(0);
    const errs = events.filter((e) => e.type === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(String(errs[0].message)).toContain('인증이 만료');
  });

  it('CLI-ALARM: 턴 수가 임계 초과 시 cost_alarm 1회', async () => {
    const lines: string[] = [];
    for (let i = 0; i < COST_ALARM_TURNS + 2; i++) {
      lines.push(JSON.stringify({ type: 'turn' }));
    }
    lines.push(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', usage: {} }));
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string });
    }
    expect(events.filter((e) => e.type === 'cost_alarm')).toHaveLength(1);
  });
});

/**
 * #623: CLI 프로바이더가 `result.usage`(claude -p 프로세스 전체의 누적 usage)를 그대로
 * `done.inputTokens`로 내보내던 결함 회귀 가드.
 *
 * agent-sdk.ts(#336)는 `stream_event`의 `message_start.usage`로 "이번 턴만의" 컨텍스트
 * 크기를 추적해 `result`의 누적값을 덮어쓰는데, agent-cli.ts에는 이 override가 없어서
 * 다중 턴(또는 중첩 subagent 위임) 대화에서 `done.inputTokens`가 실제 마지막 턴 크기가
 * 아니라 모든 턴의 누적 합으로 보고됐다 — 컨텍스트 게이지가 상시 100%에 가깝게 오표시됨.
 */
describe('executeCliAgent — #623 CLI inputTokens 누적→마지막 턴 override', () => {
  beforeEach(() => {
    capturedSystemPromptFile = null;
  });

  /** message_start stream_event 한 줄을 생성한다 (agent-sdk.ts와 동일한 usage 필드 형태). */
  function messageStart(usage: { input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }) {
    return JSON.stringify({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'message_start', message: { usage } },
    });
  }

  it('CLI-623a: 다중 턴 대화에서 done.inputTokens가 마지막 turn의 message_start usage와 일치하고 누적 합과는 다르다', async () => {
    // 턴1: 5,000 토큰 컨텍스트. 턴2(마지막, 중첩 tool_use 이후): 8,000 토큰 컨텍스트.
    // result.usage는 5,000+8,000보다도 훨씬 큰 "프로세스 전체 누적"을 흉내낸다(예: 다른
    // subagent 턴들까지 합산된 것처럼 50,000) — 세 값이 서로 겹치지 않게 해 override가
    // 실제로 동작해야만 테스트가 통과하도록 만든다(공허한 테스트 방지).
    const lines = [
      messageStart({ input_tokens: 2, cache_read_input_tokens: 4000, cache_creation_input_tokens: 998 }), // turn1 = 5000
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'mcp__firehub__get_dataset', input: { id: 254 } }] },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '{"id":254}' }] },
      }),
      // 중첩 subagent tool_use(parent_tool_use_id 있음) — 실제 위임 트레이스와 동일하게
      // parent가 태그된 블록이 섞여도 message_start 추적에는 영향이 없어야 한다.
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: 'tu_agent',
        message: { content: [{ type: 'tool_use', id: 'tu_nested', name: 'mcp__firehub__get_dataset', input: { id: 250 } }] },
      }),
      messageStart({ input_tokens: 2, cache_read_input_tokens: 7000, cache_creation_input_tokens: 998 }), // turn2(마지막) = 8000
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        session_id: 's',
        // 누적 usage — 실제로는 이보다 더 클 수 있지만, 마지막 턴(8000)과 뚜렷이 구분되게
        // input_tokens=10 + cache_read=48000 + cache_creation=1990 = 50000
        usage: { input_tokens: 10, cache_read_input_tokens: 48000, cache_creation_input_tokens: 1990, output_tokens: 42 },
      }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; inputTokens?: number; outputTokens?: number }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; inputTokens?: number; outputTokens?: number });
    }
    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    // 마지막 턴의 message_start usage 합(8000)과 일치해야 한다.
    expect(done!.inputTokens).toBe(8000);
    // 누적 usage 합(50000)과는 달라야 한다 — override가 실제로 적용됐다는 증거.
    expect(done!.inputTokens).not.toBe(50000);
    expect(done!.outputTokens).toBe(42);
  });

  it('CLI-623b: message_start 이벤트가 전혀 없으면(레거시/구버전 CLI) 기존처럼 누적 usage를 그대로 사용한다', async () => {
    const lines = [
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        session_id: 's',
        usage: { input_tokens: 10, cache_read_input_tokens: 48000, cache_creation_input_tokens: 1990, output_tokens: 42 },
      }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; inputTokens?: number }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(e as { type: string; inputTokens?: number });
    }
    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    // override할 lastTurnContextTokens가 없으므로(0) 원래 누적 합(50000)이 그대로 나가야 한다 —
    // fallback 안전성 확인(하위 호환).
    expect(done!.inputTokens).toBe(50000);
  });
});

/**
 * 재개(resume) 경로의 레거시 트랜스크립트 취급 — 코드리뷰 MAJOR 회귀 가드.
 *
 * <p>테넌트 세그먼트를 cwd 에 끼우면서 claude CLI 의 프로젝트 디렉터리가 갈렸으므로, 예전 cwd 에서
 * 만들어진 `claudeSessionId` 를 그대로 `--resume` 에 넘기면 CLI 가 "No conversation found" 로 죽고
 * result.subtype 이 `error_during_execution` 으로 돌아온다. 그 subtype 을 처리하지 않으면 **빈
 * 응답이 성공으로 보고**되고 낡은 id 가 다시 저장돼 그 세션이 영구히 같은 실패를 반복한다.
 */
describe('executeCliAgent — 레거시 트랜스크립트 재개 (코드리뷰 MAJOR)', () => {
  const home = useTempHome('firehub-cli-resume');

  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  /** 지정 경로에 CliTranscript 를 심는다. */
  async function seedTranscript(dir: string, sessionId: string, claudeSessionId: string) {
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, `${sessionId}.json`),
      JSON.stringify({
        claudeSessionId,
        messages: [{ id: 'u1', role: 'user', content: '이전 질문', timestamp: '2026-01-01T00:00:00Z' }],
      }),
    );
  }

  async function runResume(sessionId: string): Promise<string[]> {
    spawnMock.mockReturnValue(makeFakeChild());
    const gen = executeCliAgent({
      message: '이어서',
      tenantId: 7,
      userId: 1,
      sessionId,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never);
    for await (const _ of gen) {
      /* drain */
    }
    return (spawnMock.mock.calls[0][1] as string[]) ?? [];
  }

  // CLI-RESUME-01: 레거시 경로에서 읽었으면 --resume 을 붙이지 않는다.
  it('CLI-RESUME-01: drops the stale claudeSessionId when the transcript came from the legacy path', async () => {
    const legacyDir = join(home.path, '.firehub', 'transcripts');
    await seedTranscript(legacyDir, 'cli-old', 'claude-sess-from-old-cwd');

    const args = await runResume('cli-old');

    expect(args).not.toContain('--resume');
    expect(args).not.toContain('claude-sess-from-old-cwd');
  });

  // CLI-RESUME-02: 테넌트 경로에서 읽었으면 그대로 재개한다 — 위 가드가 정상 재개까지
  // 죽이지 않는지 확인한다(이게 없으면 "항상 버린다" 로도 CLI-RESUME-01 이 통과한다).
  it('CLI-RESUME-02: still resumes when the transcript is already tenant-scoped', async () => {
    const tenantDir = join(home.path, '.firehub', 'transcripts', 't7');
    await seedTranscript(tenantDir, 'cli-new', 'claude-sess-current');

    const args = await runResume('cli-new');

    expect(args).toContain('--resume');
    expect(args).toContain('claude-sess-current');
  });

  // CLI-RESUME-04: 봉투 없는 옛 배열 포맷도 재개된다. 정규화를 소비자(transcript-reader)에만
  // 두면 이 경로는 `saved.messages` 가 undefined 가 되어 이어 말하기가 깨진다 — 그래서
  // readCliTranscript 가 발생지에서 정규화한다.
  it('CLI-RESUME-04: resumes a legacy array-shaped transcript without an envelope', async () => {
    const dir = join(home.path, '.firehub', 'transcripts', 't7');
    await mkdir(dir, { recursive: true });
    // 봉투(`{claudeSessionId, messages}`) 없이 메시지 배열만 저장된 옛 파일.
    await writeFile(
      join(dir, 'cli-array.json'),
      JSON.stringify([
        { id: 'u1', role: 'user', content: '옛 질문', timestamp: '2026-01-01T00:00:00Z' },
      ]),
    );

    spawnMock.mockReturnValue(makeFakeChild());
    const events: Array<{ type: string }> = [];
    for await (const ev of executeCliAgent({
      message: '이어서',
      tenantId: 7,
      userId: 1,
      sessionId: 'cli-array',
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string });
    }

    // 던지지 않고 정상 진행했다는 것 자체가 검증 대상이다(정규화 전에는 messages 가 undefined 라
    // transcript.push 에서 TypeError 가 났다).
    expect(events.some((e) => e.type === 'init')).toBe(true);
    // 옛 메시지가 보존된 채 새 트랜스크립트가 테넌트 경로에 저장돼야 한다.
    const saved = JSON.parse(await readFile(join(dir, 'cli-array.json'), 'utf-8')) as {
      messages: Array<{ content: string }>;
    };
    expect(saved.messages[0].content).toBe('옛 질문');
  });

  // CLI-RESUME-03: error_* subtype 은 조용한 done 이 아니라 error 로 나가야 한다.
  it('CLI-RESUME-03: surfaces error_during_execution as an error event, not a silent done', async () => {
    const child = makeFakeChildWithLines([
      JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        result: 'No conversation found with session ID: claude-sess-from-old-cwd',
      }),
    ]);
    spawnMock.mockReturnValue(child);

    const events: Array<{ type: string; message?: unknown }> = [];
    for await (const ev of executeCliAgent({
      message: '이어서',
      tenantId: 7,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; message?: unknown });
    }

    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });
});

describe('executeCliAgent — #578 위임 narration 가드(코드 레벨 백스톱)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function run(lines: string[]) {
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; content?: string; toolName?: string }> = [];
    for await (const ev of executeCliAgent({
      message: '트리거 바꿔줘',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string; toolName?: string });
    }
    return events;
  }

  // trig-010 실측 시퀀스: 메인 text(코드명 노출) → Agent(비동기) → 메인 text(위임 예고) →
  // subagent 내부 tool_use → subagent 확인 질문. 사용자에게는 subagent 확인 질문 하나만 남아야 한다.
  it('trig-010: 코드명 노출 텍스트와 위임 직후 예고 텍스트를 억제하고 subagent 텍스트만 남긴다', async () => {
    const delegateId = 'toolu_578_agent';
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'text', text: '트리거 유형 변경은 삭제+재생성이 필요한 작업이라 trigger-manager에게 위임합니다.' },
            { type: 'tool_use', id: delegateId, name: 'Agent', input: { subagent_type: 'pipeline-builder', prompt: '...' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: delegateId, content: 'Async agent launched successfully.' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '트리거 변경 작업을 진행 중입니다. 완료되면 결과를 전달드릴게요.' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateId,
        message: { content: [{ type: 'tool_use', id: 'toolu_sub_1', name: 'mcp__firehub__list_triggers', input: { pipelineId: 15 } }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateId,
        message: { content: [{ type: 'text', text: "'issue233_verify' 트리거(파이프라인 'fatal_fires_filter', ID: 32)를 삭제합니다. 계속할까요? (네 / 아니오)" }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    expect(texts).toEqual(["'issue233_verify' 트리거(파이프라인 'fatal_fires_filter', ID: 32)를 삭제합니다. 계속할까요? (네 / 아니오)"]);
  });

  // trig-002 실측: 메인이 `Bash("echo noop")` 를 먼저 호출 — 사용자 표시(tool_use/tool_result)에서 숨긴다.
  it('trig-002: 메인의 Bash("echo noop") 호출과 그 결과를 SSE 에서 숨긴다', async () => {
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'toolu_noop', name: 'Bash', input: { command: 'echo noop' } }] },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_noop', content: 'noop' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'toolu_lp', name: 'mcp__firehub__list_pipelines', input: {} }] },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_lp', content: '[]' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '파이프라인이 없습니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.filter((e) => e.type === 'tool_use').map((e) => e.toolName)).toEqual(['mcp__firehub__list_pipelines']);
    expect(events.filter((e) => e.type === 'tool_result')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(['파이프라인이 없습니다.']);
  });

  // trig-002 2차 실측(프롬프트 보강 후에도 재발): 조사 tool_result 와 Agent 사이의 영어 독백
  // "Found pipeline ID 18. Delegating trigger creation." — Agent 보다 먼저 도착하므로 다음 이벤트로 판정한다.
  it('trig-002: 조사 도구 → 텍스트 → Agent 위임 흐름에서 위임 직전 텍스트를 억제한다', async () => {
    const delegateId = 'toolu_578_pre';
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'toolu_lp', name: 'mcp__firehub__list_pipelines', input: {} }] },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_lp', content: '[{"id":18}]' }] },
      }),
      // 텍스트와 Agent 가 별도 assistant 메시지로 오는 경우
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'Found pipeline ID 18. Delegating trigger creation.' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: delegateId, name: 'Agent', input: { subagent_type: 'pipeline-builder', prompt: '...' } }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateId,
        message: { content: [{ type: 'text', text: "'주간 검증' 트리거가 등록되었습니다 (ID: 53)." }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(["'주간 검증' 트리거가 등록되었습니다 (ID: 53)."]);
    // 위임 직전 텍스트를 버렸어도 tool_use 이벤트 순서는 유지된다
    expect(events.filter((e) => e.type === 'tool_use').map((e) => e.toolName)).toEqual(['mcp__firehub__list_pipelines', 'Agent']);
  });

  // 라이브 raw stream-json 실측: 텍스트 assistant 메시지 뒤에 content_block_stop/message_delta/message_stop/
  // message_start 같은 stream_event 가 여러 줄 따라온 뒤에야 Agent tool_use 가 온다 — 이 줄들에서 flush 하면
  // 가드가 무력화된다(1차 구현의 실제 실패 원인). stream_event 는 보류를 유지해야 한다.
  it('텍스트와 Agent 사이에 stream_event 줄이 끼어도 위임 직전 텍스트를 억제한다', async () => {
    const delegateId = 'toolu_578_se';
    const se = (event: Record<string, unknown>) => JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event });
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'Pipeline ID 18 확인했습니다. 트리거 생성을 위임할게요.' }] },
      }),
      se({ type: 'content_block_stop', index: 0 }),
      se({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
      se({ type: 'message_stop' }),
      JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }),
      se({ type: 'message_start', message: { id: 'msg_2' } }),
      se({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: delegateId, name: 'Agent' } }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: delegateId, name: 'Agent', input: { subagent_type: 'pipeline-builder', prompt: '...' } }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: delegateId,
        message: { content: [{ type: 'text', text: '설계안입니다. 이대로 생성할까요?' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(['설계안입니다. 이대로 생성할까요?']);
  });

  it('텍스트 뒤 stream_event 를 지나 일반 도구 content_block_start 가 오면 그 앞에 텍스트를 내보낸다', async () => {
    const se = (event: Record<string, unknown>) => JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event });
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '트리거 목록을 불러올게요' }] },
      }),
      se({ type: 'content_block_stop', index: 0 }),
      se({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_lt', name: 'mcp__firehub__list_triggers' } }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'toolu_lt', name: 'mcp__firehub__list_triggers', input: { pipelineId: 15 } }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.map((e) => e.type).filter((t) => t !== 'init')).toEqual(['text', 'tool_use', 'done']);
  });

  // 최종 답변(뒤에 result 만 오는 텍스트)은 보류됐다가 그대로 나가야 한다 — 순서·내용 보존.
  it('최종 답변 텍스트는 보류 후 done 앞에 그대로 내보낸다', async () => {
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '최종 답변입니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.map((e) => e.type).filter((t) => t !== 'init')).toEqual(['text', 'done']);
    expect(events.find((e) => e.type === 'text')?.content).toBe('최종 답변입니다.');
  });

  // 허용 status(#260)와 최종 응답은 건드리지 않는다 — 과억제 회귀 방지.
  it('위임이 없는 요청의 허용 status 와 최종 응답은 그대로 통과한다', async () => {
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'text', text: '트리거 목록을 불러올게요' },
            { type: 'tool_use', id: 'toolu_lt', name: 'mcp__firehub__list_triggers', input: { pipelineId: 15 } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_lt', content: '[]' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '파이프라인 15번에는 트리거가 없습니다.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual([
      '트리거 목록을 불러올게요',
      '파이프라인 15번에는 트리거가 없습니다.',
    ]);
  });

  // 억제 후 subagent 가 아무 텍스트도 내지 않으면 빈 응답 대신 코드명을 가린 fallback 을 내보낸다.
  it('억제된 텍스트 외에 아무 텍스트도 나가지 않으면 코드명을 가린 fallback 을 내보낸다(빈 응답 방지)', async () => {
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'text', text: 'trigger-manager에게 위임합니다.' },
            { type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { subagent_type: 'pipeline-builder', prompt: '...' } },
          ],
        },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    const texts = events.filter((e) => e.type === 'text').map((e) => e.content);
    // #581: fallback 도 사용자 대상 메인 텍스트이므로 코드명에 더해 라우팅 어휘('위임')까지 가려진다.
    expect(texts).toEqual(['전문 에이전트에게 처리합니다.']);
  });

  // 위임 자체가 실패(is_error)하면 메인이 직접 설명해야 하므로 억제하지 않는다.
  it('Agent 위임 tool_result 가 is_error 면 이후 메인 텍스트를 억제하지 않는다', async () => {
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { subagent_type: 'pipeline-builder', prompt: '...' } }] },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a', is_error: true, content: 'Agent failed' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '처리 중 오류가 발생했습니다. 다시 시도해 주세요.' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(['처리 중 오류가 발생했습니다. 다시 시도해 주세요.']);
  });
});

// #581: CLI 경로 — 도구 호출이 전혀 없는 되묻기 턴(inspector crosscheck-578-trig-009 실측)의 라우팅 어휘를
// 치환한다. #578 가드(코드명/비동기 위임 직후)는 이 턴을 구조상 잡지 못하므로 별도 회귀 케이스로 고정.
describe('executeCliAgent — #581 되묻기 턴 라우팅 어휘 치환', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function run(lines: string[], message = '트리거 32번 삭제해줘') {
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; content?: string }> = [];
    for await (const ev of executeCliAgent({
      message,
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; content?: string });
    }
    return events;
  }

  it('trig-009: tool_use 0건 되묻기 델타의 "위임하되"가 경계에 걸쳐 와도 치환되고 문장은 보존된다', async () => {
    const events = await run([
      JSON.stringify({ type: 'stream_event', delta: { type: 'text_delta', text: '트리거 삭제(파괴 작업)는 위' } }),
      JSON.stringify({ type: 'stream_event', delta: { type: 'text_delta', text: '임하되, 먼저 어느 파이프라인 소속인지 알려주시겠어요?' } }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    const text = events.filter((e) => e.type === 'text').map((e) => e.content).join('');
    expect(text).toBe('트리거 삭제(파괴 작업)는 처리하되, 먼저 어느 파이프라인 소속인지 알려주시겠어요?');
  });

  it('trig-009: 완성 블록으로 온 되묻기도 치환되며 억제(빈 응답)되지 않는다', async () => {
    const events = await run([
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: '트리거 삭제(파괴 작업)는 위임하되, 먼저 어느 파이프라인 소속인지 알려주시겠어요?' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual([
      '트리거 삭제(파괴 작업)는 처리하되, 먼저 어느 파이프라인 소속인지 알려주시겠어요?',
    ]);
  });

  it('사용자가 "위임"을 직접 쓴 데이터 문맥이면 치환하지 않는다', async () => {
    const events = await run(
      [
        JSON.stringify({
          type: 'assistant',
          parent_tool_use_id: null,
          message: { content: [{ type: 'text', text: '업무 위임 테이블을 만들까요? 컬럼을 알려주세요.' }] },
        }),
        JSON.stringify({ type: 'result', subtype: 'success' }),
      ],
      '업무 위임 테이블 만들어줘',
    );
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(['업무 위임 테이블을 만들까요? 컬럼을 알려주세요.']);
  });
});

/**
 * #708: CLI 경로의 ambient 자격증명 차단. ambient 값을 process.env 에 실제로 심어 두고, spawn 에
 * 넘어간 env 에 그 값이 없음(또는 자격증명이 없으면 spawn 자체가 없음)을 본다.
 */
describe('executeCliAgent — ambient 자격증명 차단 (#708)', () => {
  const AMBIENT: Record<string, string> = {
    ANTHROPIC_API_KEY: 'ambient-key',
    ANTHROPIC_AUTH_TOKEN: 'ambient-bearer',
    ANTHROPIC_BASE_URL: 'https://ambient.example',
    CLAUDE_CODE_OAUTH_TOKEN: 'ambient-oauth',
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_ACCESS_KEY_ID: 'AKIA-ambient',
    CLAUDE_CODE_MAX_RETRIES: '10',
  };
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    spawnMock.mockReset();
    spawnMock.mockImplementation(() => makeFakeChildWithLines([
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } }),
    ]));
    for (const [k, v] of Object.entries(AMBIENT)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function drain(options: Record<string, unknown>) {
    const events: Array<{ type: string; message?: string }> = [];
    for await (const e of executeCliAgent({ message: 'hi', tenantId: 1, userId: 1, ...options } as never)) {
      events.push(e as { type: string; message?: string });
    }
    return events;
  }

  it('CLI-NOCRED-01: 구독(cli) 모드에 OAuth 토큰이 없으면 ambient 토큰이 있어도 spawn 없이 error 1건', async () => {
    const events = await drain({ useSubscription: true });
    expect(spawnMock).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect(events[0].message).toContain('AI 자격증명');
    // 프로액티브가 502 + 코드로 응답할 수 있게 코드를 싣는다.
    expect((events[0] as { code?: string }).code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
  });

  it('CLI-NOCRED-02: API(cli-api) 모드에 API 키가 없으면 ambient 키가 있어도 spawn 없이 error 1건', async () => {
    const events = await drain({ useSubscription: false });
    expect(spawnMock).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
  });

  it('CLI-AMBIENT-01: cli-api 모드 자식 env 에는 요청 API 키만 있고 ambient OAuth 토큰·Bearer·BASE_URL·Bedrock·AWS 는 없다', async () => {
    await drain({ useSubscription: false, apiKey: 'sk-request' });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const env = (spawnMock.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env;
    expect(env.ANTHROPIC_API_KEY).toBe('sk-request');
    // cli-api 에서 ambient OAuth 토큰이 남으면 claude CLI 와 stdio MCP 자식이 그 토큰을 고른다.
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    // #711: 호스트 값(10)이 아니라 코드가 정한 재시도 횟수.
    expect(env.CLAUDE_CODE_MAX_RETRIES).toBe('2');
  });

  it('CLI-AMBIENT-02: 구독 모드 자식 env 에는 요청 OAuth 토큰만 있고 ambient API 키는 없다', async () => {
    await drain({ useSubscription: true, oauthToken: 'oat-request' });
    const env = (spawnMock.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env;
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oat-request');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('CLI-AUTH-APIKEY (#711): API 키 무효 문구도 API 키·OAuth 토큰을 함께 안내하는 한국어 error 로 바뀐다', async () => {
    spawnMock.mockImplementation(() => makeFakeChildWithLines([
      JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        session_id: 's',
        result: 'Invalid API key · Fix external API key',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    ]));
    const events = await drain({ useSubscription: false, apiKey: 'sk-bad' });
    const errs = events.filter((e) => e.type === 'error');
    expect(errs).toHaveLength(1);
    expect(errs[0].message).toContain('API 키 또는 OAuth 토큰');
    expect(errs[0].message).not.toContain('Invalid API key');
  });
});

/**
 * #711 (코드리뷰): prod 는 agent_type=cli 다. claude CLI stream-json 의 result 도 is_error 를 싣고,
 * assistant 메시지에 error 종류가 붙을 수 있다 — SDK 경로와 같은 규칙으로 error 1건만 낸다.
 */
describe('executeCliAgent — 공급자 오류 (#711)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  async function run(lines: unknown[]) {
    spawnMock.mockReturnValue(makeFakeChildWithLines(lines.map((l) => JSON.stringify(l))));
    const events: Array<{ type: string; message?: string; code?: string }> = [];
    for await (const e of executeCliAgent({
      message: 'hi',
      tenantId: 1,
      userId: 1,
      useSubscription: true,
      oauthToken: 'oat-test',
    } as never)) {
      events.push(e as { type: string; message?: string; code?: string });
    }
    return events;
  }

  it('CLI-RESULT-ISERR: 회복 가능 오류(rate_limit) 뒤 result(success, is_error) → error 1건(+코드), text/done 없음', async () => {
    const events = await run([
      {
        type: 'assistant',
        parent_tool_use_id: null,
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'API Error: 429 rate_limit_error' }] },
      },
      { type: 'result', subtype: 'success', is_error: true, result: 'API Error: 429 rate_limit_error', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('요청 한도');
    expect(errors[0].code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
    expect(events.some((e) => e.type === 'text')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('CLI-RESULT-ISERR-TEXT: 구조화 종류 없이 result(success, is_error) 원문만 있어도 서명으로 인증 실패를 판정한다', async () => {
    const events = await run([
      { type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('API 키 또는 OAuth 토큰');
    expect(errors[0].code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('CLI-ASSIST-AUTH: assistant.error=authentication_failed 면 원문 없이 즉시 error 1건(+코드)', async () => {
    const events = await run([
      {
        type: 'assistant',
        parent_tool_use_id: null,
        error: 'authentication_failed',
        message: { content: [{ type: 'text', text: 'Credential rejected by upstream' }] },
      },
      { type: 'result', subtype: 'success', is_error: true, result: 'Credential rejected by upstream', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('API 키 또는 OAuth 토큰');
    expect(errors[0].code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
    expect(events.some((e) => e.type === 'text')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('CLI-AUTH-TEXT-CODE: 텍스트 서명으로 잡은 인증 실패도 코드를 싣는다', async () => {
    const events = await run([
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } },
      { type: 'result', subtype: 'success', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
  });

  // 코드리뷰 회귀: 외부 API 오류를 인용하는 정상 답변이 인증 실패로 오판돼 세션이 죽으면 안 된다
  // (AUTH_FAILURE_PATTERN 은 평범한 텍스트에 적용되므로 #410 의 좁은 서명만 둔다).
  it('CLI-NO-FALSE-AUTH: 정상 답변이 "Invalid API key" 를 인용해도 text 가 그대로 나가고 done 으로 끝난다', async () => {
    const quoted = "외부 연결 점검 결과 The call failed with 'Invalid API key' 오류가 반환되었습니다.";
    const events = await run([
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: quoted }] } },
      { type: 'result', subtype: 'success', is_error: false, result: quoted, session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { content?: string }).content).join('')).toContain('Invalid API key');
  });

  // 델타 검사는 누적 전체가 아니라 "직전 꼬리 + 새 델타" 창만 본다 — 서명이 델타 경계에 걸쳐도,
  // 앞에 긴 텍스트가 있어도 잡혀야 한다.
  it('CLI-DELTA-SPLIT: 긴 앞 텍스트 뒤 델타 경계에 걸친 인증 실패 서명도 잡는다', async () => {
    const events = await run([
      { type: 'stream_event', delta: { type: 'text_delta', text: '가'.repeat(200) + ' Not lo' } },
      { type: 'stream_event', delta: { type: 'text_delta', text: 'gged in · Please' } },
      { type: 'result', subtype: 'success', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('AGENT_AUTH_OR_QUOTA_FAILURE');
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('CLI-OK: 정상 성공(is_error=false)은 영향 없이 text + done 이다', async () => {
    const events = await run([
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '정상 답변입니다.' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '정상 답변입니다.', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { content?: string }).content).join('')).toContain('정상 답변');
  });
});

// S3: Proactive 실행이면 stdio MCP 프로세스 env 에 AI_PURPOSE=share 를 심는다(stdio-server.ts main 이 읽는다).
describe('buildMcpConfig — AI_PURPOSE(S3)', () => {
  type Cfg = { mcpServers: { firehub: { env: Record<string, string> } } };
  it("aiPurpose 'share' 면 env 에 AI_PURPOSE=share, 없으면 키 자체가 없다", async () => {
    const { buildMcpConfig } = await import('./agent-cli.js');
    const shared = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, 'share') as Cfg;
    expect(shared.mcpServers.firehub.env.AI_PURPOSE).toBe('share');
    const chat = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }) as Cfg;
    expect('AI_PURPOSE' in chat.mcpServers.firehub.env).toBe(false);
  });

  // WD-198: 스마트 작업 실행 id 를 stdio MCP 프로세스 env 로 넘긴다 — 채팅(없음)·잘못된 값은 키 자체가 없다.
  it('proactiveExecutionId 가 양의 정수면 env 에 PROACTIVE_EXECUTION_ID, 아니면 키가 없다', async () => {
    const { buildMcpConfig } = await import('./agent-cli.js');
    const run = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, 'share', 55) as Cfg;
    expect(run.mcpServers.firehub.env.PROACTIVE_EXECUTION_ID).toBe('55');
    for (const bad of [undefined, 0, -2]) {
      const cfg = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, 'share', bad) as Cfg;
      expect('PROACTIVE_EXECUTION_ID' in cfg.mcpServers.firehub.env).toBe(false);
    }
  });
});

// WD-79: stdio MCP 프로세스 env 에 DB_DIALECT 를 심는다(stdio-server.ts main 이 읽어 Tibero 에서 도구를 숨긴다).
describe('buildMcpConfig — DB_DIALECT(WD-79)', () => {
  type Cfg = { mcpServers: { firehub: { env: Record<string, string> } } };
  it('dbDialect 가 있으면 env 에 DB_DIALECT 를 싣고, 없으면 키 자체가 없다', async () => {
    const { buildMcpConfig } = await import('./agent-cli.js');
    // 7번째 인자는 WD-198 의 스마트 작업 실행 id — 방언은 그 뒤 8번째다.
    const t = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, undefined, undefined, 'TIBERO') as Cfg;
    expect(t.mcpServers.firehub.env.DB_DIALECT).toBe('TIBERO');
    const none = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }) as Cfg;
    expect('DB_DIALECT' in none.mcpServers.firehub.env).toBe(false);
  });

  // WD-744: 행 검색 플래그는 9번째 인자 — 값이 있으면(false 포함) 문자열로 싣고, 없으면 키가 없다(stdio 가 방언 기준으로 떨어진다).
  it('rowSearch 가 있으면 env 에 ROW_SEARCH 를 싣고, 없으면 키 자체가 없다 (WD-744)', async () => {
    const { buildMcpConfig } = await import('./agent-cli.js');
    const on = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, undefined, undefined, 'TIBERO', true) as Cfg;
    expect(on.mcpServers.firehub.env.ROW_SEARCH).toBe('true');
    const off = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, undefined, undefined, 'POSTGRESQL', false) as Cfg;
    expect(off.mcpServers.firehub.env.ROW_SEARCH).toBe('false');
    const none = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, undefined, undefined, 'TIBERO') as Cfg;
    expect('ROW_SEARCH' in none.mcpServers.firehub.env).toBe(false);
  });
});

// WD-765: 스마트 작업 리포트 실행이면 stdio MCP 프로세스 env 에 FIREHUB_REPORT_DIR 를 심는다 — stdio-server.ts main 이
// 그 env 가 있을 때만 write_report_file 을 등록한다(opencode WD-62 와 같은 경로). 일반 채팅은 키 자체가 없어 도구가 안 보인다.
describe('buildMcpConfig — FIREHUB_REPORT_DIR(WD-765)', () => {
  type Cfg = { mcpServers: { firehub: { env: Record<string, string> } } };
  it('reportDir 이 있으면 env 에 FIREHUB_REPORT_DIR 를 싣고, 없으면 키 자체가 없다', async () => {
    const { buildMcpConfig } = await import('./agent-cli.js');
    const reportDir = '/tmp/proactive-report/t3/7-100';
    // 10번째 인자 — rowSearch(9번째) 뒤.
    const run = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }, 'share', 55, undefined, undefined, reportDir) as Cfg;
    expect(run.mcpServers.firehub.env.FIREHUB_REPORT_DIR).toBe(reportDir);
    const chat = buildMcpConfig(7, 3, 'http://api', 'tok', { apiKey: 'k' }) as Cfg;
    expect('FIREHUB_REPORT_DIR' in chat.mcpServers.firehub.env).toBe(false);
  });
});

// WD-59: 설정 › AI 에이전트의 최대 턴 수를 claude CLI 의 --max-turns 로 넘긴다.
// `claude --help` 에는 없지만 CLI 가 받는 숨은 옵션이다(Agent SDK 의 maxTurns 도 이 인자로 CLI 에 전달된다).
describe('executeCliAgent — 최대 턴 수(--max-turns, WD-59)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  /** 성공 결과 한 줄로 끝나는 가짜 자식을 띄우고 spawn 인자를 돌려준다. */
  async function spawnArgs(extra: Record<string, unknown>): Promise<string[]> {
    spawnMock.mockReturnValue(
      makeFakeChildWithLines([JSON.stringify({ type: 'result', subtype: 'success', session_id: 's' })]),
    );
    for await (const _ of executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
      ...extra,
    } as never)) {
      /* consume */
    }
    return spawnMock.mock.calls[0][1] as string[];
  }

  it('maxTurns 가 있으면 --max-turns <값> 을 넘긴다', async () => {
    const args = await spawnArgs({ maxTurns: 3 });
    const i = args.indexOf('--max-turns');
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe('3');
  });

  it('maxTurns 가 없거나 양의 정수가 아니면 --max-turns 를 넘기지 않는다(CLI 기본값 유지)', async () => {
    expect(await spawnArgs({})).not.toContain('--max-turns');
    spawnMock.mockReset();
    expect(await spawnArgs({ maxTurns: 0 })).not.toContain('--max-turns');
  });
});

// WD-765: 리포트 저장 도구는 위임 전용이다 — CLI 스트림에서 메인 top-level(parent_tool_use_id 없음) 호출은 막고(child 종료),
// report-writer 하위 에이전트 안(parent_tool_use_id 있음) 호출은 통과시킨다. 형식·개인정보 가림 규칙이 하위 에이전트
// 규칙에만 있어, 메인이 직접 저장하면 그 규칙이 우회되기 때문이다.
describe('executeCliAgent — 리포트 저장 도구 위임 전용 (WD-765)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  /** write_report_file tool_use 한 줄을 parent 와 함께 흘린 뒤 이벤트를 모은다. */
  const run = async (parent: string | null) => {
    const lines: string[] = [
      JSON.stringify({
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
      }),
      JSON.stringify({ type: 'result', subtype: 'success' }),
    ];
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; message?: unknown }> = [];
    for await (const ev of executeCliAgent({
      message: '리포트',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; message?: unknown });
    }
    return { events, child };
  };

  it('메인이 직접 호출하면 정책 오류를 내고 child 를 종료한다', async () => {
    const { events, child } = await run(null);
    const errs = events.filter((e) => e.type === 'error');
    expect(errs).toHaveLength(1);
    expect(String(errs[0].message)).toMatch(/blocked by policy \(WD-765\)/);
    expect(child.kill).toHaveBeenCalled();
  });

  it('report-writer 하위 에이전트 안(parent_tool_use_id 있음)의 호출은 통과한다', async () => {
    const { events } = await run('toolu_delegate_report');
    // 정책 오류가 없고, 도구 호출이 그대로 tool_use 이벤트로 흘러간다(child 종료는 스트림 정리로도 일어나 판정에 쓰지 않는다)
    expect(events.filter((e) => e.type === 'error')).toHaveLength(0);
    expect(events.some((e) => e.type === 'tool_use')).toBe(true);
  });
});

/**
 * WD-767: CLI 공급자도 SDK 경로(process-message)와 같은 모양으로 tool_use 에 toolUseId 를, tool_result 에
 * 실제 tool_use_id(toolName 자리)와 isError 를 싣는다 — 프로액티브 수치 대조가 병렬 호출 결과를 바른 도구와
 * 짝짓고 실패한 조회를 출처에서 빼려면 필요하다.
 */
describe('executeCliAgent — tool_use/tool_result id·isError 전달 (WD-767)', () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('tool_use 에 toolUseId, tool_result 에 짝지은 tool_use_id 와 isError 를 싣는다', async () => {
    const lines = [
      JSON.stringify({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_use', id: 'toolu_q', name: 'mcp__firehub__execute_analytics_query', input: { sql: 'q' } },
            { type: 'tool_use', id: 'toolu_w', name: 'mcp__firehub__list_datasets', input: {} },
          ],
        },
      }),
      // 결과 순서가 발행 순서와 다르다 — 마지막 tool_use 로 짝지으면 틀린다
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'boom', is_error: true }] },
      }),
      JSON.stringify({
        type: 'user',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: '[{"n":1234}]' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success', result: '' }),
    ];
    spawnMock.mockReturnValue(makeFakeChildWithLines(lines));

    const events: Array<Record<string, unknown>> = [];
    for await (const ev of executeCliAgent({
      message: 'test',
      tenantId: 1,
      userId: 1,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as Record<string, unknown>);
    }

    const uses = events.filter((e) => e.type === 'tool_use');
    expect(uses.map((e) => e.toolUseId)).toEqual(['toolu_q', 'toolu_w']);
    const results = events.filter((e) => e.type === 'tool_result');
    // WD-775: tool_result 에도 toolUseId 를 싣는다 (toolName 자리 값은 SSE 계약상 그대로)
    expect(results).toEqual([
      { type: 'tool_result', toolName: 'toolu_w', result: 'boom', isError: true, toolUseId: 'toolu_w' },
      { type: 'tool_result', toolName: 'toolu_q', result: '[{"n":1234}]', isError: false, toolUseId: 'toolu_q' },
    ]);
  });
});

describe('executeCliAgent — tool_result 를 호출 id 로 짝짓기 (WD-1846)', () => {
  useTempHome('firehub-cli-pairing');

  const TOOL_A = 'mcp__firehub__execute_analytics_query';
  const TOOL_B = 'mcp__firehub__list_datasets';

  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const use = (id: string, name: string) => ({ type: 'tool_use', id, name, input: {} });
  const assistant = (...content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
  const result = (id: string | undefined, content: string, isError = false) =>
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
    });
  const done = JSON.stringify({ type: 'result', subtype: 'success', result: '' });

  /** 스트림을 끝까지 돌린 뒤, 이벤트가 아니라 **저장된 트랜스크립트 파일**을 다시 읽어 돌려준다. */
  async function run(sessionId: string, lines: string[]) {
    const child = makeFakeChildWithLines(lines);
    spawnMock.mockReturnValue(child);
    const events: Array<{ type: string; message?: unknown }> = [];
    for await (const ev of executeCliAgent({
      message: 'test',
      tenantId: 7,
      userId: 1,
      sessionId,
      useSubscription: false,
      apiKey: 'sk-test',
    } as never)) {
      events.push(ev as { type: string; message?: unknown });
    }
    const loaded = await readCliTranscript(7, sessionId);
    const assistants = (loaded?.transcript.messages ?? []).filter((m) => m.role === 'assistant');
    return { child, events, assistants };
  }

  it('함께 부른 도구의 결과가 순서가 바뀌어 와도 각자의 호출에 저장된다', async () => {
    const { assistants } = await run('pair-order', [
      assistant(use('a', TOOL_A), use('b', TOOL_B)),
      result('b', 'B 결과'),
      result('a', 'A 결과'),
      done,
    ]);

    // toEqual 이라 id 같은 필드가 저장 항목에 더해져도 실패한다
    expect(assistants[0].toolCalls).toEqual([
      { name: TOOL_A, input: {}, result: 'A 결과' },
      { name: TOOL_B, input: {}, result: 'B 결과' },
    ]);
  });

  it('턴이 기록된 뒤 늦게 온 결과는 원래 호출에 붙는다', async () => {
    const { assistants } = await run('pair-late', [
      assistant(use('a', TOOL_A)),
      JSON.stringify({ type: 'turn' }),
      assistant(use('b', TOOL_B)),
      result('a', 'A 결과'),
      result('b', 'B 결과'),
      done,
    ]);

    expect(assistants.map((m) => m.toolCalls)).toEqual([
      [{ name: TOOL_A, input: {}, result: 'A 결과' }],
      [{ name: TOOL_B, input: {}, result: 'B 결과' }],
    ]);
  });

  it('모르는 id 의 결과는 다른 호출의 결과를 덮지 않는다', async () => {
    const { assistants } = await run('pair-unknown', [
      assistant(use('a', TOOL_A)),
      result('a', 'A 결과'),
      result('zzz', '남의 결과'),
      done,
    ]);

    expect(assistants[0].toolCalls).toEqual([{ name: TOOL_A, input: {}, result: 'A 결과' }]);
  });

  it('실패한 결과(is_error)는 그 호출에만 isError 로 저장된다 (WD-1876)', async () => {
    const { assistants } = await run('pair-error', [
      assistant(use('a', TOOL_A), use('b', TOOL_B)),
      result('b', 'boom', true),
      result('a', 'A 결과'),
      done,
    ]);

    expect(assistants[0].toolCalls).toEqual([
      { name: TOOL_A, input: {}, result: 'A 결과' },
      { name: TOOL_B, input: {}, result: 'boom', isError: true },
    ]);
  });

  // 웹은 이 값으로 끝까지 온 답변과 끊긴 답변을 가린다. finally 가 한 번 더 저장해도 바뀌지 않아야 한다
  it.each([
    ['정상으로 끝남', true, [done]],
    ['예산 초과', false, [JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd' })]],
    ['오류로 끝난 결과', false, [JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'boom' })]],
    ['결과 없이 끊김', false, []],
  ])('finished — %s: %s (WD-1876)', async (_label, expected, end) => {
    const { assistants } = await run('finished', [
      assistant({ type: 'text', text: '확인해 볼게요' }),
      assistant(use('a', TOOL_A)),
      result('a', 'A 결과'),
      ...end,
    ]);

    expect(assistants.map((m) => m.finished)).toEqual([expected]);
  });

  it('id 없는 결과는 지금처럼 마지막 호출에 붙는다', async () => {
    const { assistants } = await run('pair-noid', [
      assistant(use('a', TOOL_A), use('b', TOOL_B)),
      result(undefined, 'X'),
      done,
    ]);

    const calls = assistants[0].toolCalls ?? [];
    expect(calls[0].result).toBeUndefined();
    expect(calls[1].result).toBe('X');
  });

  it('함께 부른 도구 중 실패한 도구 이름으로 연속 실패를 세고 중단한다', async () => {
    const lines: string[] = [];
    for (let i = 0; i < HALT_AT; i++) {
      lines.push(
        assistant(use(`a${i}`, TOOL_A), use(`b${i}`, TOOL_B)),
        result(`a${i}`, 'column "x" does not exist', true),
        result(`b${i}`, 'ok'),
      );
    }
    lines.push(done);

    const { child, events } = await run('pair-streak', lines);

    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(String(errors[0].message)).toContain('반복 실패');
    expect(String(errors[0].message)).toContain(TOOL_A);
    expect(String(errors[0].message)).not.toContain(TOOL_B);
    expect(child.kill).toHaveBeenCalled();
  });

  it('모르는 id 의 실패는 마지막 도구 이름으로 센다(폭주 차단 유지)', async () => {
    const strays = Array.from({ length: HALT_AT }, (_, i) => result(`zzz${i}`, 'column "x" does not exist', true));
    const { events } = await run('pair-unknown-streak', [assistant(use('a', TOOL_A), use('b', TOOL_B)), ...strays, done]);

    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(String(errors[0].message)).toContain(TOOL_B);
  });
});
