import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadSubagents, buildSubagentGuide, resetSubagentCache } from './subagent-loader.js';
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { findPgOnlySyntax } from './tibero-prompt-lint.fixture.js';

// Helpers

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-loader-test-'));
}

function writeFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content, 'utf-8');
}

function makeSubagentDir(root: string, agentName: string, agentMd: string, extras?: Record<string, string>): string {
  const agentDir = path.join(root, agentName);
  fs.mkdirSync(agentDir, { recursive: true });
  writeFile(agentDir, 'agent.md', agentMd);
  if (extras) {
    for (const [filename, content] of Object.entries(extras)) {
      writeFile(agentDir, filename, content);
    }
  }
  return agentDir;
}

const BASIC_AGENT_MD = `---
name: test-agent
description: "A test agent"
---

This is the agent prompt body.
`;

// Suppress console output for most tests
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── SL-01: Frontmatter parsing ────────────────────────────────────────────────

describe('SL-01: frontmatter parsing — name and description', () => {
  it('parses name and description correctly', () => {
    const root = makeTempDir();
    makeSubagentDir(root, 'my-agent', BASIC_AGENT_MD);

    const agents = loadSubagents(root);

    expect(agents['my-agent']).toBeDefined();
    expect(agents['my-agent'].description).toBe('A test agent');
    expect(agents['my-agent'].prompt).toContain('This is the agent prompt body.');
  });
});

// ── SL-02: Frontmatter parsing — tools ────────────────────────────────────────

describe('SL-02: frontmatter parsing — tools', () => {
  it('parses tools as string array', () => {
    const root = makeTempDir();
    const md = `---
name: tool-agent
description: "Agent with tools"
tools:
  - mcp__firehub__*
  - Read
  - Grep
---

Body.
`;
    makeSubagentDir(root, 'tool-agent', md);

    const agents = loadSubagents(root);

    expect(agents['tool-agent'].tools).toEqual(['mcp__firehub__*', 'Read', 'Grep']);
  });

  it('리스트 중간의 YAML 주석·빈 줄 뒤 항목도 누락 없이 파싱한다 (#577)', () => {
    // 회귀: 주석 줄에서 리스트 루프가 멈춰 뒤 항목이 조용히 잘리면 tools 화이트리스트가 축소된다
    const root = makeTempDir();
    const md = `---
name: tool-agent
description: "Agent with commented tools"
tools:
  - mcp__firehub__list_triggers
  # 사전 확인용 조회 도구

  - mcp__firehub__get_pipeline
mcpServers:
  - firehub
---

Body.
`;
    makeSubagentDir(root, 'tool-agent', md);

    const agents = loadSubagents(root);

    expect(agents['tool-agent'].tools).toEqual([
      'mcp__firehub__list_triggers',
      'mcp__firehub__get_pipeline',
    ]);
  });
});

// ── SL-03: Frontmatter parsing — model ───────────────────────────────────────

describe('SL-03: frontmatter parsing — model', () => {
  it('parses model field when it is not "inherit"', () => {
    const root = makeTempDir();
    const md = `---
name: model-agent
description: "Agent with model"
model: sonnet
---

Body.
`;
    makeSubagentDir(root, 'model-agent', md);

    const agents = loadSubagents(root);

    expect(agents['model-agent'].model).toBe('sonnet');
  });

  it('omits model field when model is "inherit"', () => {
    const root = makeTempDir();
    const md = `---
name: inherit-model-agent
description: "Agent with inherit model"
model: inherit
---

Body.
`;
    makeSubagentDir(root, 'inherit-model-agent', md);

    const agents = loadSubagents(root);

    expect(agents['inherit-model-agent'].model).toBeUndefined();
  });
});

// ── SL-04: Frontmatter parsing — mcpServers ──────────────────────────────────

describe('SL-04: frontmatter parsing — mcpServers', () => {
  it('parses mcpServers and converts to AgentMcpServerSpec array', () => {
    const root = makeTempDir();
    const md = `---
name: mcp-agent
description: "Agent with mcp servers"
mcpServers:
  - firehub
  - other
---

Body.
`;
    makeSubagentDir(root, 'mcp-agent', md);

    const agents = loadSubagents(root);

    expect(agents['mcp-agent'].mcpServers).toEqual(['firehub', 'other']);
  });
});

// ── SL-05: Frontmatter parsing — maxTurns ────────────────────────────────────

describe('SL-05: frontmatter parsing — maxTurns', () => {
  it('parses maxTurns as a number', () => {
    const root = makeTempDir();
    const md = `---
name: turns-agent
description: "Agent with maxTurns"
maxTurns: 15
---

Body.
`;
    makeSubagentDir(root, 'turns-agent', md);

    const agents = loadSubagents(root);

    expect(agents['turns-agent'].maxTurns).toBe(15);
  });

  it('preserves maxTurns: 0 (no falsy-check bug)', () => {
    const root = makeTempDir();
    const md = `---
name: zero-turns-agent
description: "Agent with maxTurns 0"
maxTurns: 0
---

Body.
`;
    makeSubagentDir(root, 'zero-turns-agent', md);

    const agents = loadSubagents(root);

    expect(agents['zero-turns-agent']).toBeDefined();
    expect(agents['zero-turns-agent'].maxTurns).toBe(0);
  });
});

// ── SL-06: Knowledge file collection ─────────────────────────────────────────

describe('SL-06: knowledge file collection', () => {
  it('excludes agent.md from knowledge files', () => {
    const root = makeTempDir();
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD, {
      'kb.md': '# Knowledge',
    });

    const agents = loadSubagents(root);
    const prompt = agents['agent'].prompt;

    // agent.md body should be there but no duplicate "agent.md" heading
    expect(prompt).toContain('### kb.md');
    expect(prompt).not.toContain('### agent.md');
  });

  it('only collects *.md files (not .txt etc.)', () => {
    const root = makeTempDir();
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD, {
      'notes.txt': 'this is text',
      'data.json': '{}',
      'info.md': '# Info',
    });

    const agents = loadSubagents(root);
    const prompt = agents['agent'].prompt;

    expect(prompt).toContain('### info.md');
    expect(prompt).not.toContain('notes.txt');
    expect(prompt).not.toContain('data.json');
  });

  it('sorts knowledge files alphabetically', () => {
    const root = makeTempDir();
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD, {
      'c-last.md': 'C content',
      'a-first.md': 'A content',
      'b-middle.md': 'B content',
    });

    const agents = loadSubagents(root);
    const prompt = agents['agent'].prompt;

    const posA = prompt.indexOf('### a-first.md');
    const posB = prompt.indexOf('### b-middle.md');
    const posC = prompt.indexOf('### c-last.md');

    expect(posA).toBeGreaterThan(-1);
    expect(posB).toBeGreaterThan(-1);
    expect(posC).toBeGreaterThan(-1);
    expect(posA).toBeLessThan(posB);
    expect(posB).toBeLessThan(posC);
  });
});

// ── SL-07: Knowledge inline injection ────────────────────────────────────────

describe('SL-07: knowledge file inline injection', () => {
  it('inlines knowledge content into the prompt', () => {
    const root = makeTempDir();
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD, {
      'kb.md': '# Knowledge\nSome knowledge content.',
    });

    const agents = loadSubagents(root);
    const prompt = agents['agent'].prompt;

    expect(prompt).toContain('This is the agent prompt body.');
    expect(prompt).toContain('## 참고 지식');
    expect(prompt).toContain('### kb.md');
    expect(prompt).toContain('Some knowledge content.');
  });

  it('does not add knowledge section when no knowledge files exist', () => {
    const root = makeTempDir();
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD);

    const agents = loadSubagents(root);
    const prompt = agents['agent'].prompt;

    expect(prompt).not.toContain('## 참고 지식');
  });
});

// ── SL-08: Token budget — 50KB warning ────────────────────────────────────────

describe('SL-08: token budget — 50KB warning', () => {
  it('logs a warning when knowledge files exceed 50KB', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = makeTempDir();
    // Create a file just over 50KB
    const bigContent = 'x'.repeat(51 * 1024);
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD, {
      'big.md': bigContent,
    });

    const agents = loadSubagents(root);

    expect(agents['agent']).toBeDefined(); // still loaded
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('50KB'));
  });
});

// ── SL-09: Token budget — 100KB skip ──────────────────────────────────────────

describe('SL-09: token budget — 100KB skip', () => {
  it('skips the subagent when knowledge files exceed 100KB', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const root = makeTempDir();
    const bigContent = 'x'.repeat(101 * 1024);
    makeSubagentDir(root, 'agent', BASIC_AGENT_MD, {
      'huge.md': bigContent,
    });

    const agents = loadSubagents(root);

    expect(agents['agent']).toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('100KB'));
  });
});

// ── SL-10: Missing agent.md → skip ───────────────────────────────────────────

describe('SL-10: missing agent.md → skip', () => {
  it('skips folder that has no agent.md', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = makeTempDir();
    const agentDir = path.join(root, 'no-agent-md');
    fs.mkdirSync(agentDir, { recursive: true });
    writeFile(agentDir, 'kb.md', '# Knowledge');

    const agents = loadSubagents(root);

    expect(agents['no-agent-md']).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('agent.md not found'));
  });
});

// ── SL-11: Missing name/description → skip ───────────────────────────────────

describe('SL-11: missing name or description → skip', () => {
  it('skips subagent with missing name', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = makeTempDir();
    const md = `---
description: "No name"
---

Body.
`;
    makeSubagentDir(root, 'no-name', md);

    const agents = loadSubagents(root);

    expect(agents['no-name']).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"name"'));
  });

  it('skips subagent with missing description', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = makeTempDir();
    const md = `---
name: no-desc
---

Body.
`;
    makeSubagentDir(root, 'no-desc', md);

    const agents = loadSubagents(root);

    expect(agents['no-desc']).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"description"'));
  });
});

// ── SL-12: Empty subagents/ folder ───────────────────────────────────────────

describe('SL-12: empty subagents/ folder → empty object', () => {
  it('returns empty object for an empty subagents directory', () => {
    const root = makeTempDir();

    const agents = loadSubagents(root);

    expect(agents).toEqual({});
  });
});

// ── SL-13: Non-existent subagents/ folder ────────────────────────────────────

describe('SL-13: non-existent subagents/ folder → empty object', () => {
  it('returns empty object when subagents directory does not exist', () => {
    const agents = loadSubagents('/nonexistent/path/that/does/not/exist');

    expect(agents).toEqual({});
  });
});

// ── SL-14: maxTurns: 0 preserved (falsy-check bug prevention) ────────────────

describe('SL-14: maxTurns: 0 preserved', () => {
  it('does not drop maxTurns when value is 0', () => {
    const root = makeTempDir();
    const md = `---
name: zero-agent
description: "Zero turns"
maxTurns: 0
---

Body.
`;
    makeSubagentDir(root, 'zero-agent', md);

    const agents = loadSubagents(root);
    const agent = agents['zero-agent'];

    expect(agent).toBeDefined();
    // maxTurns must be explicitly 0, not undefined
    expect(agent.maxTurns).toBe(0);
    expect('maxTurns' in agent).toBe(true);
  });
});

// ── SL-15: buildSubagentGuide ────────────────────────────────────────────────

describe('SL-15: buildSubagentGuide', () => {
  it('returns empty string when no agents are provided', () => {
    const guide = buildSubagentGuide({});

    expect(guide).toBe('');
  });

  it('generates correct markdown with agent names and descriptions', () => {
    const agents: Record<string, AgentDefinition> = {
      'pipeline-builder': {
        description: '파이프라인을 설계하고 생성하는 전문 에이전트.',
        prompt: 'You are a pipeline builder.',
      },
      'data-analyst': {
        description: '데이터를 분석하는 에이전트.',
        prompt: 'You are a data analyst.',
      },
    };

    const guide = buildSubagentGuide(agents);

    expect(guide).toContain('## 전문 에이전트 활용');
    expect(guide).toContain('Agent 도구로 호출하며');
    expect(guide).toContain('### pipeline-builder');
    expect(guide).toContain('파이프라인을 설계하고 생성하는 전문 에이전트.');
    expect(guide).toContain('### data-analyst');
    expect(guide).toContain('데이터를 분석하는 에이전트.');
  });

  it('starts the guide with a leading newline for system prompt appending', () => {
    const agents: Record<string, AgentDefinition> = {
      'test-agent': {
        description: 'A test agent.',
        prompt: 'Test.',
      },
    };

    const guide = buildSubagentGuide(agents);

    expect(guide.startsWith('\n\n')).toBe(true);
  });
});

// ── SL-17: dataset-manager subagent integration ─────────────────────────────

describe('SL-17: dataset-manager subagent is loaded from real subagents dir', () => {
  it('loads dataset-manager subagent', () => {
    // 실제 subagents/ 디렉토리(default path)를 스캔해 dataset-manager가 올바르게
    // 로드되는지 확인하는 통합성 테스트. agent.md와 knowledge 파일이 모두 반영돼야 한다.
    const agents = loadSubagents();
    const ds = agents['dataset-manager'];

    expect(ds).toBeDefined();
    // description: 위임 금지 규칙과 도메인(데이터셋) 명시
    expect(ds.description).toContain('데이터셋');
    expect(ds.description).toContain('위임하지 마세요');
    // prompt(= systemPrompt): agent.md 본문의 파괴 작업 체크리스트 + GEOMETRY 감지 규칙
    expect(ds.prompt).toContain('GEOMETRY');
    expect(ds.prompt).toContain('파괴 작업 체크리스트');
  });
});

// ── SL-DA: data-analyst subagent integration ─────────────────────────────────

describe('SL-DA: data-analyst subagent integration', () => {
  it('loads data-analyst from real subagents directory', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    expect(agents['data-analyst']).toBeDefined();
    expect(agents['data-analyst'].description).toContain('SQL 분석');
    expect(agents['data-analyst'].tools).toContain('mcp__firehub__execute_analytics_query');
    expect(agents['data-analyst'].tools).toContain('mcp__firehub__get_data_schema');
    expect(agents['data-analyst'].tools).toContain('mcp__firehub__create_chart');
  });

  it('data-analyst prompt includes workflow phases', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['data-analyst'].prompt;
    expect(prompt).toContain('EXPLORE');
    expect(prompt).toContain('ANALYZE');
    expect(prompt).toContain('PERSIST');
    expect(prompt).toContain('VISUALIZE');
  });

  it('data-analyst rules.md is inlined into prompt', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['data-analyst'].prompt;
    expect(prompt).toContain('execute_analytics_query');
    expect(prompt).toContain('EDA SQL');
  });

  // 이슈 #249 회귀 방지: data-analyst가 쿼리 결과의 PII 컬럼을 자동 마스킹하도록 명시
  it('SL-DA-PII (refs #249): data-analyst 프롬프트가 PII 자동 마스킹 규칙을 포함한다', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['data-analyst'].prompt;
    // #246/#249 참조 + 마스킹 키워드 + 핵심 PII 키워드가 인라인되어 있어야 함
    expect(prompt).toMatch(/#246|#249/);
    expect(prompt).toMatch(/마스킹/);
    expect(prompt).toContain('이메일');
    expect(prompt).toMatch(/전화|phone/);
    // 마스킹 형식 예시도 포함
    expect(prompt).toMatch(/a\*\*\*@e\*\*\*\.com/);
    expect(prompt).toMatch(/010-\*\*\*\*-\d{4}/);
  });

  // 이슈 #269 — data-analyst는 Read 도구가 없어 직접 위험은 없으나, 방어선 일관화 +
  // 이슈 처방 충족을 위해 chat-files 직접 접근 금지·임포트 워크플로 안내를 인라인한다.
  it('SL-DA-CHATFILES (#269): data-analyst 프롬프트가 chat-files 직접 접근 금지를 포함한다', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['data-analyst'].prompt;
    expect(prompt).toContain('chat-files');
    expect(prompt).toMatch(/start_import|dataset-manager/);
  });

  // GraphRAG 연결: subagent tools 는 SDK 화이트리스트(deny-by-default)라 frontmatter 에
  // 없으면 호출 자체가 불가능하다. data-analyst 가 분석 도중 관계·속성 질의를 보조
  // 근거로 쓸 수 있도록 조회 계열 graphrag 도구 2개가 등록되어 있어야 한다.
  it('SL-DA-GRAPHRAG: data-analyst 가 graphrag 조회 도구를 보유하고 사용 지침을 인라인한다', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const tools = agents['data-analyst'].tools;
    expect(tools).toContain('mcp__firehub__graphrag_query');
    expect(tools).toContain('mcp__firehub__graphrag_structured_query');
    // 구축(쓰기) 계열은 분석 에이전트 범위 밖 — 권한 확대 방지
    expect(tools).not.toContain('mcp__firehub__graphrag_ingest');
    expect(tools).not.toContain('mcp__firehub__graphrag_project_table');

    const prompt = agents['data-analyst'].prompt;
    expect(prompt).toContain('graphrag_query');
    expect(prompt).toContain('graphrag_structured_query');
    // 근거 없을 때 환각 금지 + 우회 경로 지침
    expect(prompt).toMatch(/환각/);
    expect(prompt).toContain('sourceChunks');
  });

  // 행 검색: subagent tools 는 deny-by-default 화이트리스트라 frontmatter 에 없으면 호출 불가.
  it('SL-DA-ROWSEARCH: data-analyst 가 행 검색 도구를 보유한다', () => {
    resetSubagentCache();
    const agents = loadSubagents(path.join(__dirname, 'subagents'));
    expect(agents['data-analyst'].tools).toContain('mcp__firehub__search_dataset_rows');
  });

  // 행 검색 결과는 원본 행을 그대로 돌려주므로(API 는 마스킹 안 함) 서브에이전트 PII 마스킹 대상 목록에 있어야 한다.
  it('SL-DA-ROWSEARCH-PII: 행 검색 결과가 PII 마스킹 대상 목록에 포함된다', () => {
    resetSubagentCache();
    const agents = loadSubagents(path.join(__dirname, 'subagents'));
    const prompt = agents['data-analyst'].prompt;
    const piiLine = prompt.split('\n').find((l) => l.includes('결과에 PII 시그널 컬럼'));
    expect(piiLine).toContain('search_dataset_rows');
  });
});

// 지식그래프 구축 파이프라인은 dataset-manager 담당. frontmatter tools 는 deny-by-default
// 화이트리스트라, 6단계 중 하나라도 빠지면 그 지점에서 파이프라인이 끊긴다.
describe('SL-DM-GRAPHRAG: dataset-manager 지식그래프 구축 파이프라인', () => {
  it('구축 6단계 도구를 모두 보유하고 질의 도구는 보유하지 않는다', () => {
    resetSubagentCache();
    const agents = loadSubagents(path.join(__dirname, 'subagents'));
    const tools = agents['dataset-manager'].tools;

    for (const name of [
      'mcp__firehub__graphrag_list_ontologies',
      'mcp__firehub__graphrag_describe_ontology',
      'mcp__firehub__graphrag_bind_ontology',
      'mcp__firehub__graphrag_infer_mapping',
      'mcp__firehub__graphrag_activate_mapping',
      'mcp__firehub__graphrag_project_table',
    ]) {
      expect(tools, `${name} 누락 — 파이프라인 단절`).toContain(name);
    }
    // 그래프 질의는 메인 담당, DOCUMENT 적재(고비용 LLM)는 범위 밖
    expect(tools).not.toContain('mcp__firehub__graphrag_query');
    expect(tools).not.toContain('mcp__firehub__graphrag_ingest');
  });

  it('프롬프트가 바인딩→추론→승인→활성화→투영 순서와 DESIGN 확인을 명시한다', () => {
    resetSubagentCache();
    const agents = loadSubagents(path.join(__dirname, 'subagents'));
    const prompt = agents['dataset-manager'].prompt;

    // 순서가 프롬프트 내에서 실제로 앞뒤로 배치되어야 모델이 단계를 건너뛰지 않는다
    const order = [
      'graphrag_bind_ontology',
      'graphrag_infer_mapping',
      'graphrag_activate_mapping',
      'graphrag_project_table',
    ].map((t) => prompt.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));

    // 활성화 전 사용자 승인(2턴 분리) 요구
    expect(prompt).toMatch(/활성화할까요|승인/);
  });
});

// WD-1833: 표 그래프 자동 반영 안내 — 일반·Tibero dataset-manager 둘 다.
describe('dataset-manager 의 표 자동 반영 안내 (WD-1833)', () => {
  beforeEach(() => resetSubagentCache());
  afterEach(() => resetSubagentCache());

  it.each(['POSTGRESQL', 'TIBERO'] as const)('%s 프롬프트는 자동 반영과 already_running 처리를 알린다', (dialect) => {
    const prompt = loadSubagents(undefined, dialect)['dataset-manager'].prompt;
    expect(prompt).toContain('활성 매핑이면 표가 바뀔 때 자동으로 반영되고 사라진 행의 노드도 정리되므로');
    expect(prompt).toMatch(/already_running`? 이면 다시 부르지 말고/);
  });
});

// ── SL-16: Graceful degradation across multiple subagents ────────────────────

describe('SL-16: graceful degradation', () => {
  it('loads valid subagents even when one subagent is invalid', () => {
    const root = makeTempDir();

    // Valid agent
    makeSubagentDir(root, 'good-agent', BASIC_AGENT_MD);

    // Invalid agent (no agent.md)
    const badDir = path.join(root, 'bad-agent');
    fs.mkdirSync(badDir, { recursive: true });
    writeFile(badDir, 'not-agent.md', '# Not valid');

    const agents = loadSubagents(root);

    expect(agents['good-agent']).toBeDefined();
    expect(agents['bad-agent']).toBeUndefined();
  });
});

describe('SL-ACM: api-connection-manager subagent integration', () => {
  it('loads api-connection-manager from real subagents directory', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    expect(agents['api-connection-manager']).toBeDefined();
    expect(agents['api-connection-manager'].description).toContain('API 연결');
    expect(agents['api-connection-manager'].tools).toContain('mcp__firehub__create_api_connection');
    expect(agents['api-connection-manager'].tools).toContain('mcp__firehub__delete_api_connection');
    // 회귀 방지(#237): rules.md §5 / examples.md Phase 3 EXECUTE가 요구하는 헬스체크 도구가
    // frontmatter allowlist에 포함되어야 subagent 위임 시 SDK가 차단하지 않는다.
    expect(agents['api-connection-manager'].tools).toContain('mcp__firehub__test_api_connection');
  });

  it('api-connection-manager prompt includes 4-phase workflow', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['api-connection-manager'].prompt;
    expect(prompt).toContain('IDENTIFY');
    expect(prompt).toContain('DESIGN');
    expect(prompt).toContain('EXECUTE');
    expect(prompt).toContain('CONFIRM');
  });

  it('api-connection-manager rules.md is inlined with authType info', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['api-connection-manager'].prompt;
    expect(prompt).toContain('API_KEY');
    expect(prompt).toContain('BEARER');
    expect(prompt).toContain('authConfig');
  });

  // WD-681: BASIC(아이디·비밀번호) 인증과 baseUrl 사용자 정보 금지·옛 연결의 가린 baseUrl 안내가 프롬프트에 있어야 한다.
  it('api-connection-manager prompt covers BASIC auth and baseUrl userinfo rules (WD-681)', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const def = agents['api-connection-manager'];
    expect(def.description).toContain('BASIC');
    expect(def.prompt).toContain('BASIC');
    expect(def.prompt).toContain('username');
    expect(def.prompt).toContain('password');
    // baseUrl 에 아이디:비밀번호@ 를 넣지 말라는 규칙과, 가린 baseUrl(user:****@)은 고치지 말라는 규칙
    expect(def.prompt).toContain('사용자 정보');
    expect(def.prompt).toContain(':****@');
  });

  it('api-connection-manager description and prompt include baseUrl keyword', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    // description은 에이전트 위임 판단에 사용됨 — baseUrl 관련 역할이 포함되어야 함
    const prompt = agents['api-connection-manager'].prompt;
    expect(prompt).toContain('baseUrl');
    expect(prompt).toContain('healthCheckPath');
    expect(prompt).toContain('test_api_connection');
  });
});

describe('SL-TM: trigger-manager subagent integration', () => {
  it('SL-TM-01: loads trigger-manager from real subagents directory', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    expect(agents['trigger-manager']).toBeDefined();
    expect(agents['trigger-manager'].description).toContain('트리거');
    expect(agents['trigger-manager'].tools).toContain('mcp__firehub__list_triggers');
    expect(agents['trigger-manager'].tools).toContain('mcp__firehub__delete_trigger');
  });

  it('SL-TM-02: trigger-manager tools include all 4 MCP trigger tools', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const tools = agents['trigger-manager'].tools;
    expect(tools).toContain('mcp__firehub__list_triggers');
    expect(tools).toContain('mcp__firehub__create_trigger');
    expect(tools).toContain('mcp__firehub__update_trigger');
    expect(tools).toContain('mcp__firehub__delete_trigger');
  });

  it('SL-TM-03: trigger-manager prompt inlines rules.md (examples.md excluded by default — #260)', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['trigger-manager'].prompt;
    // rules.md 핵심 키워드 — cron 필드명/6필드 규칙 (#233)
    expect(prompt).toContain('cron');
    expect(prompt).toContain('Spring CronTrigger 6필드');
    // #260: examples.md 는 기본 제외 — 토큰 비용 절감.
    // "새벽 집계" 는 agent.md 에도 등장하므로 examples.md 고유 대화 예시로 검증.
    expect(prompt).not.toContain('파이프라인 5번에 매일 오전 3시');
  });

  // 이슈 #269 회귀 방지 — Read/Bash를 가진 유일한 위임 대상인 pipeline-builder가
  // chat-files 경로를 추측·탐색하다 실패→우회 폭주하던 결함. 경계 규칙 인라인 보장.
  it('SL-PB-CHATFILES (#269): pipeline-builder 프롬프트가 chat-files 경계 규칙을 포함한다', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['pipeline-builder'].prompt;
    expect(prompt).toContain('chat-files');
    expect(prompt).toMatch(/추측|탐색/);
    expect(prompt).toMatch(/금지/);
    // 우회 폭주 차단 — 올바른 임포트 워크플로(start_import) 안내가 포함되어야 함
    expect(prompt).toMatch(/start_import/);
  });
});

describe('SL-DB: dashboard-builder subagent integration', () => {
  it('SL-DB-01: loads dashboard-builder from real subagents directory', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    expect(agents['dashboard-builder']).toBeDefined();
    expect(agents['dashboard-builder'].description).toContain('대시보드');
    expect(agents['dashboard-builder'].tools).toContain('mcp__firehub__create_dashboard');
    expect(agents['dashboard-builder'].tools).toContain('mcp__firehub__add_chart_to_dashboard');
  });

  it('SL-DB-02: dashboard-builder tools include all 5 MCP tools', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const tools = agents['dashboard-builder'].tools;
    expect(tools).toContain('mcp__firehub__create_dashboard');
    expect(tools).toContain('mcp__firehub__list_dashboards');
    expect(tools).toContain('mcp__firehub__list_charts');
    expect(tools).toContain('mcp__firehub__add_chart_to_dashboard');
    expect(tools).toContain('mcp__firehub__navigate_to');
  });

  it('SL-DB-03: dashboard-builder prompt inlines rules.md (examples.md excluded by default — #260)', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['dashboard-builder'].prompt;
    // rules.md 핵심 키워드 — 그리드 레이아웃 파라미터 + 12열 그리드 설명
    expect(prompt).toContain('positionX');
    expect(prompt).toContain('12열 그리드');
    // #260: examples.md 는 기본 제외.
    expect(prompt).not.toContain('화재 현황 대시보드');
  });

  // 이슈 #249 회귀 방지: dashboard-builder도 PII 마스킹 명문화 (#246 일반화)
  it('SL-DB-PII (refs #249): dashboard-builder 프롬프트가 PII 마스킹 규칙을 포함한다', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['dashboard-builder'].prompt;
    expect(prompt).toMatch(/#246|#249/);
    expect(prompt).toMatch(/마스킹/);
    expect(prompt).toContain('이메일');
    expect(prompt).toMatch(/a\*\*\*@e\*\*\*\.com/);
  });
});

describe('SL-AM: admin-manager subagent integration', () => {
  it('SL-AM-01: loads admin-manager from real subagents directory', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    expect(agents['admin-manager']).toBeDefined();
    expect(agents['admin-manager'].description).toContain('사용자');
    expect(agents['admin-manager'].tools).toContain('mcp__firehub__list_users');
    expect(agents['admin-manager'].tools).toContain('mcp__firehub__set_user_roles');
  });

  it('SL-AM-02: admin-manager tools include all 6 MCP tools', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const tools = agents['admin-manager'].tools;
    expect(tools).toContain('mcp__firehub__list_users');
    expect(tools).toContain('mcp__firehub__get_user');
    expect(tools).toContain('mcp__firehub__set_user_roles');
    expect(tools).toContain('mcp__firehub__set_user_active');
    expect(tools).toContain('mcp__firehub__list_roles');
    expect(tools).toContain('mcp__firehub__list_permissions');
  });

  it('SL-AM-03: admin-manager prompt inlines rules.md (examples.md excluded by default — #260)', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['admin-manager'].prompt;
    // rules.md 핵심 키워드 — 권한 게이팅 설명 + set_user_roles 동작 설명
    // (권한 키 평문 노출 금지 #254 정책 준수: role:assign 등 권한 키는 rules.md에서 제거됨)
    expect(prompt).toContain('권한이 없습니다. 관리자에게 문의해주세요');
    expect(prompt).toContain('교체(replace)');
    // WD-1197: USER 는 기본 역할 — 제거 요청 시 남는다고 답하는 규칙
    expect(prompt).toContain('USER 는 기본 역할이라 남는다');
    expect(prompt).not.toContain('모든 역할 제거');
    expect(prompt).not.toContain('역할 전체 제거');
    // #260: examples.md 는 기본 제외.
    expect(prompt).not.toContain('김철수');
  });
});

describe('SL-AM-04: admin-manager 멤버십 정지 문구 (#786)', () => {
  it('SL-AM-04: admin-manager 설명·프롬프트가 멤버십 정지 의미를 쓴다 (#786)', () => {
    resetSubagentCache();
    const agents = loadSubagents(path.join(__dirname, 'subagents'));
    expect(agents['admin-manager'].description).toContain('멤버십 정지');
    expect(agents['admin-manager'].prompt).toContain('다른 워크스페이스');
    expect(agents['admin-manager'].prompt).not.toMatch(/즉시 로그인 불가|로그인할 수 없/);
  });
});

describe('SL-AA: audit-analyst subagent integration', () => {
  it('SL-AA-01: loads audit-analyst from real subagents directory', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    expect(agents['audit-analyst']).toBeDefined();
    expect(agents['audit-analyst'].description).toContain('감사 로그');
    expect(agents['audit-analyst'].tools).toContain('mcp__firehub__list_audit_logs');
  });

  it('SL-AA-02: audit-analyst tools include list_audit_logs', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const tools = agents['audit-analyst'].tools;
    expect(tools).toContain('mcp__firehub__list_audit_logs');
    expect(tools).toContain('WebSearch');
    expect(tools).toHaveLength(2);
  });

  it('SL-AA-03: audit-analyst prompt inlines rules.md and examples.md content', () => {
    resetSubagentCache();
    const realSubagentsDir = path.join(__dirname, 'subagents');
    const agents = loadSubagents(realSubagentsDir);

    const prompt = agents['audit-analyst'].prompt;
    // rules.md 핵심 키워드 — 권한 게이팅 표 + 이상 탐지 패턴
    expect(prompt).toContain('audit:read');
    expect(prompt).toContain('FAILURE');
    // examples.md 핵심 키워드 — 대화 예시 + Phase 라벨
    expect(prompt).toContain('홍길동');
    expect(prompt).toContain('Phase 3 — ANALYZE');
  });
});

describe('loadSubagents error paths', () => {
  beforeEach(() => {
    resetSubagentCache();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSubagentCache();
  });

  it('returns empty object when directory does not exist', () => {
    // readdirSync throws when directory is missing — should return {}
    const result = loadSubagents('/nonexistent-path-xyz-12345');
    expect(result).toEqual({});
  });

  it('skips non-directory entries in subagents dir', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-test-'));
    // Create a file (not a dir) in the subagents dir
    fs.writeFileSync(path.join(tmpDir, 'readme.txt'), 'not a dir');
    const result = loadSubagents(tmpDir);
    // File entry skipped — no agents loaded
    expect(result).toEqual({});
    fs.rmSync(tmpDir, { recursive: true });
  });
});

// ── SL-16: 방언별 지식 파일 대체 (WD-79) ─────────────────────────────────────
//
// Tibero 테넌트는 서브에이전트 디렉터리의 `tibero/<파일명>` 이 있으면 같은 이름의 agent.md·지식 파일을
// 그것으로 대체한다. PG 는 `tibero/` 를 절대 읽지 않는다(PG 프롬프트 바이트 동일 보장).

/** `tibero/` 하위 파일까지 만드는 헬퍼 — makeSubagentDir 는 하위 디렉터리를 만들지 않는다. */
function writeTiberoFile(agentDir: string, name: string, content: string): void {
  fs.mkdirSync(path.join(agentDir, 'tibero'), { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'tibero', name), content, 'utf-8');
}

const TIBERO_AGENT_MD = `---
name: test-agent
description: "A tibero test agent"
tools:
  - mcp__firehub__execute_analytics_query
---

This is the TIBERO agent prompt body.
`;

describe('SL-16: 방언별 지식 파일 대체 (WD-79)', () => {
  it('TIBERO 는 tibero/rules.md 로 같은 이름의 rules.md 를 대체하고, PG 는 원본을 쓴다', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD, { 'rules.md': 'PG RULES' });
    writeTiberoFile(dir, 'rules.md', 'TIBERO RULES');

    const tibero = loadSubagents(root, 'TIBERO')['agent'];
    expect(tibero.prompt).toContain('### rules.md\n\nTIBERO RULES');
    expect(tibero.prompt).not.toContain('PG RULES');

    const pg = loadSubagents(root, 'POSTGRESQL')['agent'];
    expect(pg.prompt).toContain('### rules.md\n\nPG RULES');
    expect(pg.prompt).not.toContain('TIBERO RULES');
    // 방언 생략 = POSTGRESQL
    expect(loadSubagents(root)['agent'].prompt).toBe(pg.prompt);
  });

  it('TIBERO 는 tibero/agent.md 로 frontmatter(description·tools)와 본문을 대체한다', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD);
    writeTiberoFile(dir, 'agent.md', TIBERO_AGENT_MD);

    const tibero = loadSubagents(root, 'TIBERO')['agent'];
    expect(tibero.description).toBe('A tibero test agent');
    expect(tibero.tools).toEqual(['mcp__firehub__execute_analytics_query']);
    expect(tibero.prompt).toContain('TIBERO agent prompt body');

    const pg = loadSubagents(root, 'POSTGRESQL')['agent'];
    expect(pg.description).toBe('A test agent');
    expect(pg.tools).toBeUndefined();
  });

  it('tibero/ 에 대체본이 없는 파일은 TIBERO 에서도 원본을 쓴다', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD, { 'a.md': 'A ORIG', 'b.md': 'B ORIG' });
    writeTiberoFile(dir, 'b.md', 'B TIBERO');

    const prompt = loadSubagents(root, 'TIBERO')['agent'].prompt;
    expect(prompt).toContain('A ORIG');
    expect(prompt).toContain('B TIBERO');
    expect(prompt).not.toContain('B ORIG');
  });

  it('tibero/ 에만 있는 파일은 지식 파일로 더하지 않는다(대체만 한다)', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD, { 'rules.md': 'PG RULES' });
    writeTiberoFile(dir, 'extra.md', 'TIBERO ONLY EXTRA');

    const prompt = loadSubagents(root, 'TIBERO')['agent'].prompt;
    expect(prompt).not.toContain('TIBERO ONLY EXTRA');
    expect(prompt).not.toContain('### extra.md');
  });

  it('기본 제외 파일(examples.md)은 tibero/ 에 있어도 넣지 않는다', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD, { 'examples.md': 'PG EXAMPLES' });
    writeTiberoFile(dir, 'examples.md', 'TIBERO EXAMPLES');

    expect(loadSubagents(root, 'TIBERO')['agent'].prompt).not.toContain('EXAMPLES');
  });

  it('*.md 글롭은 tibero/ 하위 디렉터리를 줍지 않는다(PG 프롬프트에 tibero 흔적 없음)', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD, { 'rules.md': 'PG RULES' });
    writeTiberoFile(dir, 'rules.md', 'TIBERO RULES');

    const prompt = loadSubagents(root, 'POSTGRESQL')['agent'].prompt;
    expect(prompt).not.toContain('### tibero');
    expect(prompt).not.toContain('TIBERO');
  });

  it('PG 로드는 tibero/ 아래 파일을 한 번도 읽지 않는다', () => {
    const root = makeTempDir();
    const dir = makeSubagentDir(root, 'agent', BASIC_AGENT_MD, { 'rules.md': 'PG RULES' });
    writeTiberoFile(dir, 'rules.md', 'TIBERO RULES');
    writeTiberoFile(dir, 'agent.md', TIBERO_AGENT_MD);

    const readSpy = vi.spyOn(fs, 'readFileSync');
    const existsSpy = vi.spyOn(fs, 'existsSync');
    loadSubagents(root, 'POSTGRESQL');
    const touched = [...readSpy.mock.calls, ...existsSpy.mock.calls].map((c) => String(c[0]));
    expect(touched.some((p) => p.includes(`${path.sep}tibero${path.sep}`))).toBe(false);
  });

  it('100KB 한도는 대체한 뒤의 크기로 잰다', () => {
    const root = makeTempDir();
    const big = 'x'.repeat(101 * 1024);
    // 원본은 작고 Tibero 대체본이 크면 → TIBERO 만 건너뛴다
    const a = makeSubagentDir(root, 'small-pg', BASIC_AGENT_MD, { 'rules.md': 'small' });
    writeTiberoFile(a, 'rules.md', big);
    // 원본은 크고 Tibero 대체본이 작으면 → PG 만 건너뛴다
    const b = makeSubagentDir(root, 'big-pg', BASIC_AGENT_MD, { 'rules.md': big });
    writeTiberoFile(b, 'rules.md', 'small');

    const tibero = loadSubagents(root, 'TIBERO');
    expect(tibero['small-pg']).toBeUndefined();
    expect(tibero['big-pg']).toBeDefined();

    const pg = loadSubagents(root, 'POSTGRESQL');
    expect(pg['small-pg']).toBeDefined();
    expect(pg['big-pg']).toBeUndefined();
  });
});

// ── SL-17: 기본 경로 캐시는 방언별 (WD-79) ───────────────────────────────────

describe('SL-17: 기본 경로 캐시는 방언별이다 (WD-79)', () => {
  beforeEach(() => resetSubagentCache());
  afterEach(() => resetSubagentCache());

  it('TIBERO 를 먼저 불러도 이후 PG 결과가 Tibero 본으로 오염되지 않는다(반대 순서도)', () => {
    const tiberoFirst = loadSubagents(undefined, 'TIBERO');
    const pgAfter = loadSubagents(undefined, 'POSTGRESQL');
    expect(pgAfter['data-analyst'].prompt).not.toBe(tiberoFirst['data-analyst'].prompt);
    expect(pgAfter['data-analyst'].prompt).not.toContain('Tibero');

    resetSubagentCache();
    const pgFirst = loadSubagents(undefined, 'POSTGRESQL');
    const tiberoAfter = loadSubagents(undefined, 'TIBERO');
    expect(tiberoAfter['data-analyst'].prompt).toContain('Tibero');
    expect(pgFirst['data-analyst'].prompt).toBe(pgAfter['data-analyst'].prompt);
  });

  it('같은 방언은 캐시된 같은 객체를 돌려주고, resetSubagentCache 는 모든 방언을 비운다', () => {
    const pg1 = loadSubagents();
    const t1 = loadSubagents(undefined, 'TIBERO');
    expect(loadSubagents(undefined, 'POSTGRESQL')).toBe(pg1);
    expect(loadSubagents(undefined, 'TIBERO')).toBe(t1);

    resetSubagentCache();
    expect(loadSubagents()).not.toBe(pg1);
    expect(loadSubagents(undefined, 'TIBERO')).not.toBe(t1);
  });
});

// ── 화면 이름 「지식 모델」 (WD-2046) ─────────────────────────────────────────

describe('서브에이전트는 온톨로지를 사용자에게 「지식 모델」로 부른다 (WD-2046)', () => {
  beforeEach(() => resetSubagentCache());

  it.each(['POSTGRESQL', 'TIBERO'] as const)('dataset-manager %s 프롬프트', (dialect) => {
    const { prompt } = loadSubagents(undefined, dialect)['dataset-manager'];
    expect(prompt).toContain('"지식 모델에 연결해줘"');
    expect(prompt).toContain('사용자에게 말할 때(질문·확인·결과 보고)는 언제나 "지식 모델"이라고 부른다');
    expect(prompt).toContain('어느 지식 모델에 연결할지 사용자에게 묻는다');
    expect(prompt).toContain('복귀시킬지 다른 지식 모델을 쓸지 사용자에게 묻는다');
    expect(prompt).toContain('**다른 지식 모델로 바꾸면 이전 지식 모델 기준 매핑이 삭제된다.**');
  });

  // 그래프를 직접 조회하는 서브에이전트에게는 메인 프롬프트의 이름 규칙이 닿지 않는다.
  it.each(['POSTGRESQL', 'TIBERO'] as const)('data-analyst %s 프롬프트', (dialect) => {
    const { prompt } = loadSubagents(undefined, dialect)['data-analyst'];
    expect(prompt).toContain('사용자에게 말할 때는 언제나 "지식 모델"이라고 부른다');
  });
});

// ── SL-18: 실제 서브에이전트 — PG 바이트 동일 (WD-79) ────────────────────────
//
// 픽스처는 변경 전 코드의 loadSubagents() 결과를 덤프한 것이다(`__fixtures__/pg-prompts/`).
// FIREHUB_SUBAGENT_INCLUDE_EXAMPLES=1 이면 examples.md 가 들어가 픽스처와 달라지므로 건너뛴다.

describe('SL-18: 실제 서브에이전트 PG 프롬프트는 변경 전과 바이트 동일 (WD-79)', () => {
  const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'pg-prompts');
  const includeExamples = process.env.FIREHUB_SUBAGENT_INCLUDE_EXAMPLES === '1';
  beforeEach(() => resetSubagentCache());

  it.skipIf(includeExamples)('loadSubagents(undefined, POSTGRESQL) 의 각 prompt 가 픽스처와 같다', () => {
    const agents = loadSubagents(undefined, 'POSTGRESQL');
    const fixtureNames = fs
      .readdirSync(FIXTURES)
      .filter((f) => f.startsWith('subagent-') && f.endsWith('.txt'))
      .map((f) => f.slice('subagent-'.length, -'.txt'.length))
      .sort();
    expect(Object.keys(agents).sort()).toEqual(fixtureNames);
    for (const name of fixtureNames) {
      const expected = fs.readFileSync(path.join(FIXTURES, `subagent-${name}.txt`), 'utf-8');
      expect(agents[name].prompt, `${name} prompt`).toBe(expected);
    }
  });

  it.skipIf(includeExamples)('PG 의 description·tools·model·maxTurns 도 변경 전과 같다', () => {
    const agents = loadSubagents(undefined, 'POSTGRESQL');
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'subagent-definitions.json'), 'utf-8'));
    const actual = Object.fromEntries(
      Object.entries(agents).map(([name, def]) => {
        const { prompt: _prompt, ...rest } = def;
        return [name, rest];
      }),
    );
    expect(JSON.parse(JSON.stringify(actual))).toEqual(expected);
  });
});

// ── SL-19: 실제 서브에이전트 — Tibero 프롬프트 (WD-79) ───────────────────────

describe('SL-19: 실제 서브에이전트 Tibero 프롬프트 (WD-79)', () => {
  beforeEach(() => resetSubagentCache());
  afterEach(() => resetSubagentCache());

  it('11개 Tibero 프롬프트 모두 PG 전용 문법(::·DATE_TRUNC·ILIKE·LIMIT·ST_DWithin·psycopg2)이 없다', () => {
    const agents = loadSubagents(undefined, 'TIBERO');
    expect(Object.keys(agents).length).toBe(11);
    for (const [name, def] of Object.entries(agents)) {
      expect(findPgOnlySyntax(def.prompt), name).toEqual([]);
    }
  });

  it('검사 자체가 PG 프롬프트의 PG 전용 문법을 잡는다(예외 처리가 모든 줄을 통과시키지 않는지 확인)', () => {
    const pg = loadSubagents(undefined, 'POSTGRESQL');
    for (const name of ['data-analyst', 'pipeline-builder']) {
      expect(findPgOnlySyntax(pg[name].prompt).length, name).toBeGreaterThan(0);
    }
  });

  it('tibero/ 사본이 없는 서브에이전트는 Tibero 에서도 PG 와 같은 정의를 쓴다', () => {
    const pg = loadSubagents(undefined, 'POSTGRESQL');
    const tibero = loadSubagents(undefined, 'TIBERO');
    const variants = new Set(['data-analyst', 'pipeline-builder', 'dataset-manager']);
    for (const name of Object.keys(pg)) {
      if (variants.has(name)) {
        expect(tibero[name].prompt, name).not.toBe(pg[name].prompt);
      } else {
        expect(tibero[name], name).toEqual(pg[name]);
      }
    }
  });
});
