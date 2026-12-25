import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import { FireHubApiClient, type SharePurpose } from '../mcp/api-client.js';
import type { DbDialect } from './db-dialect.js';
import { createFireHubMcpServer } from '../mcp/firehub-mcp-server.js';
import { fetchSessionPermissionsFailClosed } from '../mcp/session-permissions.js';
import { systemPromptFor, FILE_ATTACHMENT_PROMPT } from './system-prompt.js';
import { loadSubagents, buildSubagentGuide } from './subagent-loader.js';
import {
  DEFAULT_MODEL,
  DEFAULT_MAX_TURNS,
  HEARTBEAT_INTERVAL_MS,
  MAX_BUDGET_USD,
  COST_ALARM_TOKENS,
  COST_ALARM_TURNS,
} from '../constants.js';
import { truncate, timestamp } from '../utils.js';
import { processMessage, createDesignGuardRelayState } from './process-message.js';
import { resolveSystemPrompt } from './prompt-utils.js';
import { totalInputTokens } from './token-usage.js';
import {
  downloadChatFiles,
  cleanupChatFiles,
  toAttachmentMeta,
  saveSessionAttachments,
  formatAttachmentLine,
  attachmentNameRule,
} from './file-downloader.js';
import { checkToolPolicy, DISALLOWED_TOOLS } from './tool-policy.js';
import { claimSession } from './session-owner.js';
import { sdkChatFilesDir } from './tenant-paths.js';
import { createTracker, buildHaltMessage } from './failure-streak.js';
import { buildClaudeChildEnv, resolveClaudeCredential } from './claude-child-env.js';
import { MissingAiCredentialError } from './ai-auth-failure.js';

import type { SSEEvent } from '../providers/types.js';
export type { SSEEvent } from '../providers/types.js';

// #216: SDK 의 E96()/getExternalMcpMode 는 query() 옵션의 env 가 아닌
// **현재 프로세스의 process.env.ENABLE_TOOL_SEARCH** 를 직접 읽는다 (cli.js dm8).
// 따라서 options.env 에만 설정하면 SDK 내부 모드 결정은 영향받지 않고
// "tst-auto" 기본 모드 그대로 동작 → 임계치 도달 시 ToolSearch 가 다시 발생.
// 모듈 로드 시점에 process.env 를 직접 설정하여 SDK 가 "standard" 모드를
// 선택하도록 강제한다. ENABLE_EXPERIMENTAL_MCP_CLI 도 동일 이유로 차단.
if (!('ENABLE_TOOL_SEARCH' in process.env) || process.env.ENABLE_TOOL_SEARCH !== 'false') {
  process.env.ENABLE_TOOL_SEARCH = 'false';
}
if (!('ENABLE_EXPERIMENTAL_MCP_CLI' in process.env) || process.env.ENABLE_EXPERIMENTAL_MCP_CLI !== 'false') {
  process.env.ENABLE_EXPERIMENTAL_MCP_CLI = 'false';
}

export interface AgentOptions {
  message: string;
  sessionId?: string;
  /**
   * 실행 테넌트. **필수다** — 디스크 산출물 경로가 이 값에서 파생되므로(`tenant-paths.ts`),
   * 선택 필드로 두면 전달을 빠뜨린 호출부가 조용히 전역 경로를 쓰게 된다. 컴파일러가 모든
   * 호출부를 대신 훑도록 필수로 봉인한다.
   *
   * <p><b>경로 스코핑 전용이다.</b> MCP 도구가 firehub-api 로 되돌아올 때 API 는 이 값을 믿지
   * 않고 `X-On-Behalf-Of` 사용자의 멤버십에서 서버측으로 다시 파생한다(설계서 §4.4 — 내부
   * 토큰은 만능 자격증명이라 헤더로 받은 테넌트를 신뢰할 수 없다).
   */
  tenantId: number;
  userId: number;
  fileIds?: number[];
  model?: string;
  maxTurns?: number;
  systemPrompt?: string;
  /** true이면 systemPrompt가 기본 SYSTEM_PROMPT를 완전히 대체한다 */
  overrideSystemPrompt?: boolean;
  apiKey?: string;
  oauthToken?: string;
  abortSignal?: AbortSignal;
  /** S3: 'share' 면 MCP 도구의 api 호출에 X-AI-Purpose: share 를 싣는다(ChatProviderOptions.aiPurpose 참고). */
  aiPurpose?: SharePurpose;
  /** WD-198: 스마트 작업 실행 id — MCP 도구의 api 호출에 X-Proactive-Execution-Id 를 싣는다(ChatProviderOptions 참고). */
  proactiveExecutionId?: number;
  /** WD-79: 테넌트 저장소 방언 — MCP 도구 노출·설명에 반영한다(ChatProviderOptions.dbDialect 참고). */
  dbDialect?: DbDialect;
  /** WD-744: 「행 검색 가능」 플래그(ChatProviderOptions.rowSearch 참고). */
  rowSearch?: boolean;
  /**
   * 프로액티브 리포트 디렉터리 — 있으면 인메모리 MCP 서버에 write_report_file 을 실어 report-writer 하위 에이전트가
   * 이 안의 세 파일에만 저장하게 한다(WD-765). Write 는 이 실행에서도 차단된다.
   */
  reportDir?: string;
}

export async function* executeAgent(options: AgentOptions): AsyncGenerator<SSEEvent> {
  const {
    message,
    sessionId,
    tenantId,
    userId,
    fileIds,
    model,
    maxTurns = Number(process.env.MAX_TURNS) || DEFAULT_MAX_TURNS,
    systemPrompt,
    overrideSystemPrompt,
    apiKey,
    oauthToken,
    abortSignal,
  } = options;

  const startTime = Date.now();
  const elapsed = () => `${((Date.now() - startTime) / 1000).toFixed(1)}s`;
  const tag = () => `[Claude ${timestamp()} +${elapsed()}]`;

  console.log(`${tag()} ▶ User: "${truncate(message, 500)}"`);

  // #708: 요청 자격증명이 없으면 권한 조회·파일 다운로드 같은 부수효과 전에 실패한다.
  // 예전엔 ambient ANTHROPIC_API_KEY 가 있으면 그것으로 진행했다 — AI 자격증명은 테넌트 전용이므로
  // 요청이 주지 않은 값은 절대 쓰지 않는다(호스트 키체인 로그인도 env 로 가릴 수 없어 spawn 전 차단).
  if (!resolveClaudeCredential({ apiKey, oauthToken })) {
    // 프로액티브가 502 + 코드로 응답할 수 있게 코드도 싣는다(채팅 웹은 message 만 쓴다).
    const missing = new MissingAiCredentialError();
    yield { type: 'error' as const, message: missing.message, code: missing.code };
    return;
  }

  const apiBaseUrl = process.env.API_BASE_URL || 'http://localhost:8080/api/v1';
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN || '';
  // S3: Proactive 실행이면 share 목적 — 이 클라이언트가 MCP 도구 전체에 주입된다.
  // WD-198: 스마트 작업 실행이면 실행 id 도 싣는다 — api 가 이 실행에서 읽은 데이터셋 등급을 리포트에 남긴다.
  const apiClient = new FireHubApiClient(apiBaseUrl, internalToken, userId, tenantId, {
    purpose: options.aiPurpose,
    proactiveExecutionId: options.proactiveExecutionId,
  });

  // 세션 사용자 권한 조회 + 첨부 파일 다운로드를 병렬 실행한다.
  // 두 작업은 서로 독립적이므로 순차 대기할 필요가 없다.
  // 권한 조회 실패 시 빈 배열로 폴백해 파괴 도구를 차단한다(fail-closed).
  const chatFilesDir = sdkChatFilesDir(tenantId, userId, Date.now());
  const [userPermissions, downloadResult] = await Promise.all([
    fetchSessionPermissionsFailClosed(apiClient, () => `${tag()} [AI Chat]`),
    fileIds?.length
      ? downloadChatFiles(apiClient, fileIds, chatFilesDir)
      : Promise.resolve(null),
  ]);
  // GraphRAG 도구는 내부적으로 LLM completion 을 호출하므로 요청 자격증명을 함께 넘긴다.
  // (넘기지 않으면 컨테이너의 고정 env 만 보게 되어 채팅과 인증 경로가 갈라진다.)
  const firehubServer = createFireHubMcpServer(apiClient, {
    userPermissions,
    dbDialect: options.dbDialect,
    rowSearch: options.rowSearch,
    credentials: { apiKey, oauthToken },
    // WD-765: 스마트 작업 리포트 실행이면 전용 저장 도구(write_report_file)를 이 실행의 reportDir 에 고정해 연다.
    reportDir: options.reportDir,
  });

  const abortController = new AbortController();
  if (abortSignal) {
    abortSignal.addEventListener('abort', () => abortController.abort(), { once: true });
    // WD-57: 준비 단계(권한 조회·첨부 다운로드) 중 이미 취소됐으면 리스너가 다시 불리지 않으므로 지금 반영한다.
    if (abortSignal.aborted) abortController.abort();
  }

  // #708: 자식 env 는 공용 헬퍼로 만든다 — ambient 자격증명(ANTHROPIC_API_KEY/AUTH_TOKEN/BASE_URL,
  // CLAUDE_CODE_OAUTH_TOKEN, Bedrock/Vertex 전환, AWS 체인)과 중첩 세션 변수를 걷어내고 요청
  // 자격증명 하나만 싣는다(OAuth 우선). CLAUDE_CODE_MAX_RETRIES 도 여기서 설정된다(#711).
  const cleanEnv = buildClaudeChildEnv(process.env, { apiKey, oauthToken });
  // Auto-compact at ~60% of effective context window (~108K tokens)
  cleanEnv.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '60';
  // #216: deferred-tools(ToolSearch 메타 호출) 강제 비활성화.
  //
  // Claude Agent SDK 의 도구 노출 모드는 ENABLE_TOOL_SEARCH 환경변수로 제어된다
  // (SDK 내부 getExternalMcpMode/E96, cli.js):
  //   - 미설정 / "auto" / "auto:N" → "tst-auto" (자동 임계치 도달 시 ToolSearch 활성)
  //   - "true" / "1" / "on"        → "tst"      (항상 ToolSearch 활성)
  //   - "false" / "0" / "off"      → "standard" (ToolSearch 완전 비활성)
  //
  // settingSources: [] 만으로는 호스트의 ~/.claude/settings.json 상속만 차단되므로
  // SDK 기본 "tst-auto" 가 임계치를 넘으면 ToolSearch 가 그대로 발생한다.
  // 서비스 백엔드는 firehub MCP 도구를 시스템 프롬프트로 명시했으므로 deferred
  // 모드가 필요 없다 → "standard" 모드로 강제 고정.
  cleanEnv.ENABLE_TOOL_SEARCH = 'false';
  // 호스트의 ENABLE_EXPERIMENTAL_MCP_CLI 가 주입되어 mcp-cli 모드로 빠지지 않도록
  // 함께 차단한다. ai-agent 백엔드는 in-process MCP 서버(createSdkMcpServer)만 쓴다.
  cleanEnv.ENABLE_EXPERIMENTAL_MCP_CLI = 'false';

  // Build enhanced prompt from parallel-downloaded files (see Promise.all above).
  // 이미지 파일은 base64 content block으로 직접 전달하여 Claude가 시각적으로 분석 가능하게 한다.
  // 비이미지 파일은 경로를 텍스트로 안내하여 Read 도구로 접근하도록 한다.
  // WD-1933: 받은 파일이 있으면 content 블록으로 보낸다 — 문자열 prompt 에는 uuid 를 줄 수 없다.
  // 이 uuid 가 JSONL user 줄에 그대로 남아, 이력을 읽을 때 첨부를 보낸 메시지에 붙인다.
  let attachmentContent: SDKUserMessage['message']['content'] | null = null;
  const messageId = randomUUID();

  if (fileIds?.length && downloadResult) {
    const { files, failed } = downloadResult;

    if (failed > 0) {
      console.warn(`${tag()} ${failed}개 파일 다운로드 실패 (만료/삭제됨)`);
    }

    if (files.length > 0) {
      const imageFiles = files.filter((f) => f.mimeType.startsWith('image/'));
      const nonImageFiles = files.filter((f) => !f.mimeType.startsWith('image/'));

      // 이미지 파일: base64로 읽어 image content block 생성
      if (imageFiles.length > 0) {
        const blocks: Extract<SDKUserMessage['message']['content'], Array<unknown>> = [];
        // WD-1929: 이미지 블록에는 이름이 없어, 각 그림 바로 앞에 그 파일의 이름·fileId 줄을 끼운다.
        // 줄을 한곳에 모으면 순서로 짝을 추측해야 하고 이름이 같은 그림은 구분할 수 없다.
        // text 블록들을 이어 붙인 모양은 「[첨부 파일]\n…읽을 수 있습니다.\n\n<메시지>」로 지켜야 한다 —
        // transcript-reader 의 stripFileMetadata 가 이 모양으로 대화 이력에서 원문만 되살린다.
        // 그래서 이름 규칙(WD-1931)도 「…읽을 수 있습니다.」 뒤가 아니라 앞에 둔다.
        for (const [index, img] of imageFiles.entries()) {
          const header = index === 0 ? '[첨부 파일]\n' : '';
          blocks.push({ type: 'text' as const, text: `${header}${formatAttachmentLine(img, false)}\n` });
          const data = await fs.readFile(img.localPath);
          blocks.push({
            type: 'image' as const,
            source: {
              type: 'base64' as const,
              media_type: img.mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data: data.toString('base64'),
            },
          });
        }

        // 이미지 안내 + 비이미지 파일 안내 + 사용자 메시지를 마지막 text block으로 추가
        // fileId 포함은 formatAttachmentLine이 single source of truth (refs #264)
        let textContent =
          `${attachmentNameRule('fileId 와 경로는')}\n` +
          '각 그림은 바로 앞줄에 적힌 파일입니다. 이미 첨부되어 있어 Read 도구 없이 바로 읽을 수 있습니다.';
        if (nonImageFiles.length > 0) {
          const fileList = nonImageFiles
            .map((f) => formatAttachmentLine(f, true))
            .join('\n');
          textContent += `\n${fileList}\nRead 도구로 읽을 수 있습니다.`;
        }
        // 공백뿐인 메시지도 기본 문구로 바꾼다 — 그대로 두면 이력에서 되살릴 원문이 없어 안내문·경로가 보인다.
        textContent += `\n\n${message.trim() ? message : '첨부된 파일을 분석해주세요.'}`;
        blocks.push({ type: 'text' as const, text: textContent });
        attachmentContent = blocks;
      } else {
        // 비이미지 파일만 있는 경우: 동일 helper 사용
        const fileList = nonImageFiles
          .map((f) => formatAttachmentLine(f, true))
          .join('\n');
        const text =
          // 목록 뒤에 빈 줄을 두지 않는다 — 이름이 「분석하세요.」로 끝나면 이력이 그 자리부터 원문으로 읽는다
          `[첨부 파일]\n${fileList}\n` +
          `${attachmentNameRule('fileId 와 경로는')}\n` +
          `위 파일들은 Read 도구로 읽을 수 있습니다.\n\n` +
          (message || '첨부된 파일을 분석해주세요.');
        attachmentContent = [{ type: 'text' as const, text }];
      }
    }
  }

  // Load subagents and build dynamic delegation guide
  // WD-79: Tibero 테넌트는 메인 프롬프트·서브에이전트 모두 Tibero 문법 판을 받는다(PG 는 기존과 바이트 동일).
  const subagents = loadSubagents(undefined, options.dbDialect, options.rowSearch);
  const subagentGuide = buildSubagentGuide(subagents);
  // #260: 파일 첨부 가이드는 fileIds가 있는 요청에만 동적 첨부 (cold cache_creation 945 토큰 절감)
  const fileAttachmentGuide = fileIds?.length ? FILE_ATTACHMENT_PROMPT : '';
  const basePrompt = `${systemPromptFor(options.dbDialect, options.rowSearch)}${subagentGuide}${fileAttachmentGuide}`;

  const effectiveSystemPrompt = resolveSystemPrompt(basePrompt, systemPrompt, overrideSystemPrompt);

  // 첨부가 있으면 AsyncIterable<SDKUserMessage>로, 없으면 string으로 전달
  const prompt: Parameters<typeof query>[0]['prompt'] = attachmentContent
    ? (async function* () {
        yield {
          type: 'user' as const,
          uuid: messageId,
          message: { role: 'user' as const, content: attachmentContent! },
          parent_tool_use_id: null,
          session_id: '',
        } satisfies SDKUserMessage;
      })()
    : message;

  const queryOptions: Parameters<typeof query>[0] = {
    prompt,
    options: {
      model: model || DEFAULT_MODEL,
      systemPrompt: effectiveSystemPrompt,
      maxTurns,
      // #277: 쿼리 전체(서브에이전트 턴 포함) USD 예산 하드 캡. 초과 시 error_max_budget_usd.
      maxBudgetUsd: MAX_BUDGET_USD,
      abortController,
      env: cleanEnv,
      mcpServers: {
        firehub: firehubServer,
      },
      // #266: allow-by-default — allowedTools 는 양수 화이트리스트 효과가 강해
      // (그 외 host 도구 전체 차단) 새 도구 등장 시마다 회귀를 만들어 의도적으로 미전달.
      // 메인은 라우팅/위임 역할이고, 위험한 도구는 아래 disallowedTools 로 명시 차단한다.
      //
      // #216 / #256: 메타-검색·skill·task·host 파일 변조 도구만 명시 차단.
      // SDK 의 isToolSearchEnabled 는 disallowedTools 에 ToolSearch 가 있으면
      // 곧바로 비활성으로 폴백한다 (cli.js XOq 체크 — "may have been disallowed via
      // disallowedTools"). 정책은 ./tool-policy.ts 가 single source of truth — CLI 프로바이더도 동일 리스트 적용.
      // WD-765: 프로액티브 리포트 실행도 Write 를 풀지 않는다 — report-writer 는 MCP 의 write_report_file 로만 저장한다.
      disallowedTools: [...DISALLOWED_TOOLS],
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
      // settingSources: 호스트 사용자의 ~/.claude/settings.json 상속을 차단한다.
      // 'user'로 설정하면 개발자/운영자의 deferred-tools, enableAllProjectMcpServers
      // 등이 SDK에 주입되어 매 신규 툴 호출마다 ToolSearch 메타-툴이 한 턴 더 추가됨
      // (#216). 서비스 백엔드는 시스템 프롬프트와 MCP 서버를 코드로 명시하므로
      // 사용자 설정을 상속할 이유가 없다. 빈 배열로 명시적 차단.
      settingSources: [],
      ...(Object.keys(subagents).length > 0 && { agents: subagents }),
      ...(sessionId ? { resume: sessionId } : {}),
    },
  };

  console.log(
    `${tag()} SDK query starting (model=${model || DEFAULT_MODEL}, maxTurns=${maxTurns})`,
  );
  const agentQuery = query(queryOptions);
  let doneEmitted = false;
  let hadToolResult = false;
  let turnNumber = 1;
  let toolCallStart = 0;
  let lastToolName = '';
  // WD-1846: 호출 id → 도구 이름. 도구를 함께 부르면 결과의 주인이 마지막 도구가 아닐 수 있어 id 로 찾는다.
  // 결과가 턴 경계 뒤에 올 수도 있으므로 비우지 않고, 같은 id 는 나중 등록이 이긴다.
  const toolNameById = new Map<string, string>();
  let firstTextReceived = false;
  let hasStreamedText = false;
  // #428: DESIGN 가드 subagent(pipeline-builder 등)가 이미 확인 질문으로 응답을 마쳤을 때
  // 메인이 같은 요청 안에서 이를 재요약해 중복 확인을 노출하지 않도록 하는 요청-스코프 상태.
  // #578: subagent 코드명 목록을 넘겨 메인 텍스트의 코드명 노출을 코드 레벨에서 억제한다.
  // #581: 사용자 원문을 넘겨 라우팅 어휘 치환의 예외(사용자가 직접 쓴 데이터 문맥)를 판정한다.
  const designGuardRelayState = createDesignGuardRelayState(Object.keys(subagents), message);
  let lastTurnContextTokens = 0;
  // Tier2 강제중단용 연속 실패 트래커 (WD-1846: 도구 이름은 결과의 호출 id 로 찾는다)
  const haltTracker = createTracker();
  // #277 소프트 알람: 턴별 토큰 누적 + 1회 emit 플래그
  let cumulativeTokens = 0;
  let costAlarmEmitted = false;

  // Heartbeat: log periodically when waiting for Claude API response
  let waitTimer: ReturnType<typeof setInterval> | null = null;
  let waitStart = 0;
  const startWaitHeartbeat = () => {
    stopWaitHeartbeat();
    waitStart = Date.now();
    waitTimer = setInterval(() => {
      const waitSec = Math.round((Date.now() - waitStart) / 1000);
      console.log(`${tag()} ⏳ Waiting for Claude API response... (${waitSec}s)`);
    }, HEARTBEAT_INTERVAL_MS);
  };
  const stopWaitHeartbeat = () => {
    if (waitTimer) {
      clearInterval(waitTimer);
      waitTimer = null;
    }
  };

  try {
    for await (const msg of agentQuery) {
      stopWaitHeartbeat();

      // Extract per-turn context size from message_start stream events
      if (msg.type === 'stream_event') {
        const evt = msg.event as { type: string; message?: { usage?: Record<string, number> } };
        if (evt.type === 'message_start' && evt.message?.usage) {
          // #336: 세 경로가 같은 합산을 복제하던 것을 공용 헬퍼로 통일.
          lastTurnContextTokens = totalInputTokens(evt.message.usage);
          // #277: 턴별 토큰을 누적해 임계 초과 시 cost_alarm 1회 emit(중단 안 함)
          cumulativeTokens += lastTurnContextTokens;
          if (
            !costAlarmEmitted &&
            (cumulativeTokens >= COST_ALARM_TOKENS || turnNumber >= COST_ALARM_TURNS)
          ) {
            costAlarmEmitted = true;
            console.warn(
              `${tag()} [cost-alarm] 누적 ${cumulativeTokens} 토큰 / ${turnNumber} 턴 — 비싼 작업 진행 중`,
            );
            yield {
              type: 'cost_alarm',
              tokens: cumulativeTokens,
              turns: turnNumber,
              message: `이 작업이 누적 ${cumulativeTokens.toLocaleString()} 토큰을 소비하며 진행 중입니다.`,
            };
          }
        }
      }

      const events = processMessage(msg, tag, hasStreamedText, designGuardRelayState);
      for (const event of events) {
        // Tier2 halt 판정 결과를 이벤트 처리 후 사용하기 위한 플래그
        let haltNow = false;
        let haltMessage = '';
        if (event.type === 'tool_use') {
          // #256: 옵션이 어떤 이유로 무력화돼도(plugin 채널 우회 등) 런타임에서 차단.
          // 차단 시 abort 신호로 SDK 스트림을 즉시 종료시킨다.
          // #276: Agent 위임은 정의된 subagent 화이트리스트(loadSubagents 키)로 백스톱.
          // #588: parent_tool_use_id 로 "메인의 top-level 호출"과 "이미 위임된 subagent 내부
          // 호출"을 구분해 위임 전용 도구(DELEGATION_ONLY_TOOLS)의 메인 직접 호출만 차단한다.
          const parentToolUseId =
            'parent_tool_use_id' in msg
              ? (msg as { parent_tool_use_id: string | null }).parent_tool_use_id
              : null;
          const policyDeny = checkToolPolicy(
            String(event.toolName || ''),
            event.input as Record<string, unknown> | undefined,
            Object.keys(subagents),
            parentToolUseId,
          );
          if (policyDeny) {
            console.warn(`${tag()} [policy] ${policyDeny} — aborting stream`);
            yield { type: 'error', message: policyDeny };
            doneEmitted = true;
            try { abortController.abort(); } catch { /* ignore */ }
            return;
          }
          toolCallStart = Date.now();
          lastToolName = String(event.toolName || '');
          if (typeof event.toolUseId === 'string') {
            toolNameById.set(event.toolUseId, lastToolName);
          }
        }
        if (event.type === 'tool_result') {
          hadToolResult = true;
          // WD-1846: 결과의 호출 id 로 실제 도구를 찾는다. id 가 없거나 등록되지 않았으면 마지막 도구로 본다
          // (tool_result 의 toolName 은 id 나 'unknown' 이라 도구 이름으로 쓰지 않는다).
          const resultToolName =
            (typeof event.toolUseId === 'string' ? toolNameById.get(event.toolUseId) : undefined) ??
            lastToolName;
          if (toolCallStart) {
            const toolDuration = ((Date.now() - toolCallStart) / 1000).toFixed(1);
            console.log(`${tag()} Tool ${resultToolName} completed in ${toolDuration}s`);
            toolCallStart = 0;
          }
          // 연속 실패 기록 + halt 판정 (WD-1846: 실제로 결과를 낸 도구 이름으로 센다)
          const resultText = String((event as { result?: unknown }).result ?? '');
          const { halt } = haltTracker.record(
            resultToolName,
            resultText,
            Boolean((event as { isError?: unknown }).isError),
          );
          if (halt) {
            haltNow = true;
            haltMessage = buildHaltMessage(resultToolName, resultText);
          }
        }
        // init 이벤트에서 sessionId 확보 → 세션 귀속 표식 기록.
        //
        // 이 경로에 표식이 **꼭** 필요하다. CLI 경로는 cwd 가 테넌트별 워크스페이스라 SDK
        // 트랜스크립트의 프로젝트 디렉터리까지 갈리지만, 여기서는 cwd 를 지정하지 않아 모든
        // 테넌트가 `~/.claude/projects/{cwd 파생}` 한 곳을 공유한다 — 경로로는 귀속을 알 수 없어
        // `findTranscriptFilePath` 가 전 프로젝트 디렉터리를 훑는다. 표식이 없으면
        // `/agent/history` 의 심층방어가 이 기본 경로(agentType 기본값 = sdk)에서만 통째로
        // 비어 버린다(session-owner.ts 참조).
        if (event.type === 'init' && event.sessionId) {
          void claimSession(tenantId, String(event.sessionId));
        }
        // 첨부 파일 메타데이터 사이드카 저장
        if (event.type === 'init' && event.sessionId && downloadResult?.files.length) {
          saveSessionAttachments(
            tenantId,
            String(event.sessionId),
            toAttachmentMeta(downloadResult.files),
            messageId,
          ).catch((err) => console.warn(`${tag()} 첨부 메타 저장 실패:`, err));
        }
        if (event.type === 'text' && !firstTextReceived) {
          firstTextReceived = true;
          hasStreamedText = true;
          console.log(`${tag()} First text token received`);
        }
        if (event.type === 'done' || event.type === 'error') {
          doneEmitted = true;
          // Override cumulative inputTokens with last turn's actual context size
          if (lastTurnContextTokens > 0) {
            console.log(`${tag()} Context: ${lastTurnContextTokens} tokens (cumulative was ${event.inputTokens})`);
            event.inputTokens = lastTurnContextTokens;
          }
          console.log(`${tag()} Total ${turnNumber} turn(s)`);
        }
        yield event;
        // #711: error 는 종결 이벤트다. 계속 소비하면 SDK 가 뒤이어 보내는 result 가 두 번째
        // error 나 done 을 만들어 프론트가 "실패 후 정상 종료"처럼 보게 된다 — 정확히 한 번만
        // 알리고 스트림을 끊는다(위 policyDeny 처리와 같은 방식).
        if (event.type === 'error') {
          try {
            abortController.abort();
          } catch {
            /* ignore */
          }
          return;
        }
        // Tier2: 실패 결과를 프론트에 전달한 뒤 강제중단
        if (haltNow) {
          console.warn(`${tag()} [failure-streak] ${haltMessage} — aborting stream`);
          yield { type: 'error', message: haltMessage };
          doneEmitted = true;
          try {
            abortController.abort();
          } catch {
            /* ignore */
          }
          return;
        }
      }
      // Emit turn event right after processing all tool_results in a user message
      // so the frontend can commit the current turn and show ThinkingIndicator
      // during the (potentially long) Claude API wait
      if (hadToolResult && msg.type === 'user') {
        hadToolResult = false;
        turnNumber++;
        console.log(`${tag()} ── Turn ${turnNumber} waiting ──`);
        yield { type: 'turn' };
      }
      startWaitHeartbeat();
    }
    stopWaitHeartbeat();
  } catch (error: unknown) {
    stopWaitHeartbeat();
    if (error instanceof Error && error.name === 'AbortError') {
      console.log(`${tag()} Aborted`);
      return;
    }
    // Don't emit error if done/error was already sent (e.g. process exit after completion)
    if (doneEmitted) {
      return;
    }
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`${tag()} Error: ${errorMessage}`);
    yield { type: 'error', message: errorMessage };
  } finally {
    if (fileIds?.length) {
      await cleanupChatFiles(chatFilesDir);
    }
  }
}

export { processMessage } from './process-message.js';
