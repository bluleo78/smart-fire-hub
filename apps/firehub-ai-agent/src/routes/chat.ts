import { Router, Request, Response } from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { ProviderFactory } from '../providers/index.js';
import type { AgentType, ProviderConfig } from '../providers/index.js';
// providers/index.js 가 아니라 providers/types.js 에서 직접 가져온다 — chat.test.ts 가
// '../providers/index.js' 를 통째로 목킹하므로(ProviderFactory 만 정의), 여기서 그 경로로
// 가져오면 목이 정의하지 않은 값이라 undefined 가 되어 라우트가 깨진다.
import { AGENT_RUN_SETTING_SUPPORT, isKnownAgentType } from '../providers/types.js';
import { parseSharePurpose } from '../mcp/api-client.js';
import { parseDbDialect, parseRowSearch } from '../agent/db-dialect.js';
import { internalAuth } from '../middleware/auth.js';
import { sanitizeScreenContext } from './screen-context.js';
import { authedJsonBody, CHAT_BODY_LIMIT } from '../http/json-body.js';
import { readSessionTranscript } from '../agent/transcript-reader.js';
import { checkSessionOwnership } from '../agent/session-owner.js';
import { isValidTenantId } from '../agent/tenant-paths.js';
import { AdminActionableError } from '../agent/admin-actionable-error.js';
import { buildClaudeChildEnv, VERIFY_MAX_RETRIES } from '../agent/claude-child-env.js';
import {
  acquireSessionRun,
  cancelSessionRun,
  getSessionRunStatus,
  recordRunEvent,
  recordRunFailure,
  registerNewSessionRun,
  releaseSessionRun,
  SESSION_BUSY_WAIT_MS,
  type SessionRun,
  UNKNOWN_FAILURE_MESSAGE,
} from '../agent/session-runs.js';

const execFileAsync = promisify(execFile);

const router = Router();

// Health check endpoint
router.get('/health', (req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
  });
});

// SSE chat endpoint
router.post('/chat', ...authedJsonBody({ limit: CHAT_BODY_LIMIT }), async (req: Request, res: Response) => {
  const {
    message,
    sessionId,
    tenantId,
    userId,
    fileIds,
    model,
    maxTurns: reqMaxTurns,
    systemPrompt,
    temperature,
    maxTokens,
    apiKey,
    oauthToken,
    agentType,
    baseUrl,
    providerId,
    reasoningEffort,
    navigationContext,
    screenContext,
    aiPurpose,
    dbDialect,
    rowSearch,
  } = req.body;

  const hasMessage = message && typeof message === 'string';
  const hasFileIds = Array.isArray(fileIds) && fileIds.length > 0;

  if (!hasMessage && !hasFileIds) {
    res.status(400).json({ error: 'message or fileIds is required' });
    return;
  }

  if (!userId || typeof userId !== 'number') {
    res.status(400).json({ error: 'userId is required and must be a number' });
    return;
  }

  // 테넌트는 디스크 산출물 경로의 파생 입력이라 없으면 진행할 수 없다 — 전역 경로로 폴백하는
  // 대신 400 으로 거절한다(fail-closed). firehub-api 가 항상 실어 보낸다.
  //
  // 판정은 경로 파생과 **같은 술어**를 쓴다(`isValidTenantId`) — 복제해 두면 여기가 더 느슨할 때
  // 나쁜 값이 통과해 제너레이터가 돌기 시작한 뒤 tenantSegment 에서 터지고, 그 시점엔 200 + SSE
  // 헤더가 이미 나가 있어 클라이언트는 의도한 400 대신 밋밋한 error 이벤트를 본다.
  if (!isValidTenantId(tenantId)) {
    res.status(400).json({ error: 'tenantId is required and must be a positive integer' });
    return;
  }

  // agentType 은 **필수**다 — 예전엔 생략 시 'sdk' 로 기본값을 줬는데, 그러면 opencode 테넌트가
  // 이 필드를 빠뜨린 요청이 조용히 Claude SDK 경로로 떨어진다(agentType 이 없거나 오타여도
  // ProviderFactory.createChatProvider 가 결국 'sdk' 취급 없이 즉시 throw 하긴 하지만, SSE 헤더가
  // 이미 나간 뒤라 클라이언트는 400 대신 error 이벤트를 받는다 — 여기서 일찍 걸러 명확한 400 으로
  // 끝낸다). firehub-api 는 이제 이 필드를 항상 보낸다(설계서 "API 인터페이스" 절).
  if (!isKnownAgentType(agentType)) {
    res.status(400).json({
      error: 'agentType is required and must be one of: sdk, cli, cli-api, opencode',
    });
    return;
  }

  // WD-57 세션 가드: 같은 세션의 이전 실행이 아직 돌고 있으면 잠깐 기다리고, 그래도 남아 있으면 409 로 거절한다.
  // 겹쳐 돌면 트랜스크립트 전체 덮어쓰기로 턴이 유실되고 응답이 섞인다. SSE 헤더를 보내기 **전에** 판정해야
  // 상태 코드로 거절할 수 있다. 새 세션(sessionId 없음)은 아직 겹칠 상대가 없으므로 init 에서 등록한다(아래).
  const requestedSessionId = typeof sessionId === 'string' && sessionId ? sessionId : undefined;
  let run: SessionRun | null = null;
  if (requestedSessionId) {
    run = await acquireSessionRun(tenantId, requestedSessionId, userId, SESSION_BUSY_WAIT_MS);
    if (!run) {
      console.warn(`[Agent] 세션 ${requestedSessionId} 은 이전 실행이 진행 중이라 새 요청을 거절한다(409)`);
      res.status(409).json({ code: 'session_busy', error: '이전 응답을 처리 중입니다. 잠시 후 다시 시도해 주세요.' });
      return;
    }
  }
  // 공급자에 넘길 취소 신호. 새 세션은 init 전에 실행이 시작되므로 컨트롤러를 먼저 만들어 두고 등록 때 넘긴다.
  const controller = run?.controller ?? new AbortController();

  // Set SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('Transfer-Encoding', 'chunked');

  res.write(':ok\n\n');

  // 클라이언트 연결 끊김 감지 (abort 하지 않음 — Claude 작업은 계속 진행)
  let clientDisconnected = false;
  res.on('close', () => {
    if (!res.writableFinished) {
      clientDisconnected = true;
      console.log('[Agent] Client disconnected, Claude work continues');
    }
  });

  // 30초마다 ping 이벤트 전송 — Spring Boot 프록시 타임아웃 방지
  const PING_INTERVAL_MS = 30_000;
  const pingTimer = setInterval(() => {
    if (!clientDisconnected && !res.writableFinished) {
      res.write(
        `event: ping\ndata: ${JSON.stringify({ type: 'ping', timestamp: Date.now() })}\n\n`,
      );
    }
  }, PING_INTERVAL_MS);

  try {
    const providerConfig: ProviderConfig = {
      agentType: agentType as AgentType,
      apiKey,
      oauthToken: typeof oauthToken === 'string' ? oauthToken : undefined,
      model,
      // opencode 전용 — ProviderFactory.createChatProvider 의 opencode 분기가 이 필드들로
      // OpenCodeChatProvider 를 구성하고, agent-opencode.ts 의 buildOpenCodeConfig 가 provider
      // 블록에 그대로 싣는다(옵션 3 폐기, 2026-09-19 이슈 #693).
      baseUrl: typeof baseUrl === 'string' ? baseUrl : undefined,
      providerId: typeof providerId === 'string' ? providerId : undefined,
      reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : undefined,
    };
    const provider = ProviderFactory.createChatProvider(providerConfig);
    // WD-59: 이 공급자가 반영하지 못하는 실행 설정은 넘기지 않는다(지원 여부의 단일 출처는 AGENT_RUN_SETTING_SUPPORT).
    const support = AGENT_RUN_SETTING_SUPPORT[agentType];
    // WD-1876: 새 세션의 시작 시각 — 등록은 init 에서 하지만 지난 시간은 실행을 시작한 때부터 잰다.
    const startedAt = Date.now();
    const events = provider.execute({
      message: message || '',
      sessionId: requestedSessionId,
      tenantId,
      userId,
      fileIds: hasFileIds ? (fileIds as number[]) : undefined,
      model,
      maxTurns: reqMaxTurns ?? (Number(process.env.MAX_TURNS) || 10),
      // WD-759: 화면 컨텍스트에는 사용자가 붙인 이름이 들어 있어, 붙이기 직전에 한 줄·태그 흉내 제거·길이 상한으로 정리한다.
      systemPrompt: [systemPrompt, navigationContext, sanitizeScreenContext(screenContext)]
        .filter(Boolean)
        .join('\n\n') || undefined,
      temperature: support.temperature ? temperature : undefined,
      maxTokens: support.maxTokens ? maxTokens : undefined,
      // WD-57: 명시적 취소(POST /agent/chat/:sessionId/cancel)만 이 신호를 abort 한다 — 클라이언트 연결 끊김은
      // 여전히 작업을 계속한다(위 close 핸들러). 공급자는 abort 시 자식을 kill(SDK 는 abort)하고 진행분을 저장한다.
      abortSignal: controller.signal,
      // S3: api 가 Slack 인바운드처럼 답변이 발송되는 경로에서만 'share' 를 싣는다(AiChatRequestBuilder) — 이 실행의
      // MCP 호출이 X-AI-Purpose: share 를 붙여 share_policy 판정을 받게 한다. 'share' 외의 값은 버린다 — 특히
      // 'none'(AI 판정 제외)이 바디로 들어와도 LLM 실행에 실리면 안 된다(proactive.ts 와 같은 규칙).
      aiPurpose: parseSharePurpose(aiPurpose),
      // WD-79·WD-1513: 테넌트 저장소 방언 — 'TIBERO'·'MYSQL' 만 그 방언, 나머지는 PG(기존 동작 유지).
      dbDialect: parseDbDialect(dbDialect),
      // WD-744: 「행 검색 가능」 플래그 — 불리언만 값이고, 없거나 모르는 값이면 방언 기준(PG 켬·Tibero 끔)으로 떨어진다.
      rowSearch: parseRowSearch(rowSearch),
    });

    for await (const event of events) {
      // 새 세션은 첫 init 에서 받은 id 로 등록한다 — 첫 턴도 취소할 수 있고, 첫 턴 중 같은 세션으로 들어온 요청이 가드에 걸린다.
      if (!run && event.type === 'init' && typeof event.sessionId === 'string') {
        run = registerNewSessionRun(tenantId, event.sessionId, userId, controller, startedAt);
      }
      // WD-1876: 연결이 끊겨 버리는 이벤트도 상태 조회에는 남아야 하므로 아래 continue 보다 먼저 기록한다.
      if (run) recordRunEvent(run, event);
      // 취소된 뒤의 이벤트(공급자의 종결 error 등)는 중계하지 않는다 — 사용자가 이미 멈춘 응답이다.
      // 루프는 끝까지 소비해 공급자의 정리(트랜스크립트 저장)가 끝난 뒤에 슬롯을 놓는다.
      if (clientDisconnected || controller.signal.aborted) continue;

      const eventType = event.type;
      const eventData = JSON.stringify(event);
      res.write(`event: ${eventType}\n`);
      res.write(`data: ${eventData}\n\n`);
    }

    if (!clientDisconnected) {
      res.end();
    }
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error('[Agent] Chat error:', errorMessage);

    // 관리자가 조치해야 풀리는 실패만 문구를 그대로 내보낸다. 나머지는 예전처럼 고정 문구로
    // 뭉갠다 — 내부 오류 원문이 사용자 화면에 새면 안 된다(이슈 #350/#313).
    //
    // 왜 예외를 뒀는가: #697(배포 측 ambient 인증 파일)·#698(baseUrl SSRF 재검증)은 자바 쪽에
    // 대응 검사가 없어 ai-agent 안에서만 판별된다. 고정 문구로 뭉개면 관리자는 무엇을 고쳐야
    // 할지 알 수 없고, 운영자가 DB 질의로 대상을 찾아다니는 수밖에 없었다. AdminActionableError
    // 의 message 는 경로·호스트·IP 를 담지 않도록 그 클래스가 규칙으로 못박고 있다.
    const isActionable = error instanceof AdminActionableError;
    if (isActionable && error.detail) {
      console.error('[Agent] Chat error detail:', error.detail);
    }
    const userMessage = isActionable ? error.message : UNKNOWN_FAILURE_MESSAGE;

    // WD-1876: 연결이 끊긴 실행의 실패도 상태 조회로 알 수 있게 돌아가기 전에 남긴다.
    if (run) recordRunFailure(run, userMessage);

    if (clientDisconnected) return;

    if (!res.headersSent) {
      res.status(500).json({ error: isActionable ? userMessage : 'Internal server error' });
    } else {
      // 취소된 실행의 뒤늦은 오류는 알리지 않는다(사용자가 이미 멈춘 응답) — 응답만 닫는다.
      if (!controller.signal.aborted) {
        res.write(`event: error\n`);
        res.write(`data: ${JSON.stringify({ type: 'error', message: userMessage })}\n\n`);
      }
      res.end();
    }
  } finally {
    clearInterval(pingTimer);
    // 정상 종료·오류·취소 어느 경로든 여기서 슬롯을 놓는다. 공급자 제너레이터의 finally(트랜스크립트 저장)가
    // 끝난 뒤라 다음 실행은 최신 기록을 읽는다 — done 이벤트 시점에 놓으면 그 저장과 경합한다.
    if (run) releaseSessionRun(run);
  }
});

/**
 * WD-57: 진행 중 채팅 실행 취소. 사용자가 "응답 중단"을 눌렀을 때 firehub-api 가 부른다.
 *
 * <p>1차 소유권 검증(세션이 남의 것이 아님)은 firehub-api 가 하고, 여기서는 실행을 시작한 테넌트·사용자와 일치할
 * 때만 취소한다. 실행이 없거나 주인이 다르면 존재를 알리지 않고 404. 취소는 신호만 보내고 즉시 202 로 답한다 —
 * 정리가 끝나 슬롯이 풀리는 것은 /chat 라우트의 finally 다.
 */
router.post('/chat/:sessionId/cancel', ...authedJsonBody(), (req: Request, res: Response) => {
  const sessionId = req.params.sessionId as string;
  const { tenantId, userId } = req.body ?? {};
  if (!isValidTenantId(tenantId) || typeof userId !== 'number') {
    res.status(400).json({ error: 'tenantId and userId are required' });
    return;
  }
  if (!cancelSessionRun(tenantId, sessionId, userId)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  console.log(`[Agent] 세션 ${sessionId} 실행 취소 요청 — 공급자 실행을 중단한다`);
  res.status(202).json({ cancelled: true });
});

/**
 * WD-1876: 채팅 실행의 상태와 끝난 결과 조회. 스트림이 끊긴 화면이 firehub-api 를 거쳐 묻는다.
 *
 * <p>세션 소유 검증은 firehub-api 가 하고, 여기서는 실행을 시작한 테넌트·사용자에게만 내용을 준다. 그 밖에는
 * 모두 200 `unknown` — 실행이 있다는 사실도 알리지 않는다. GET 이라 인자는 쿼리스트링으로 받는다.
 */
router.get('/chat/:sessionId/status', internalAuth, (req: Request, res: Response) => {
  const tenantId = Number(req.query.tenantId);
  const userId = Number(req.query.userId);
  if (!isValidTenantId(tenantId) || !Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'tenantId and userId query parameters are required' });
    return;
  }
  res.json(getSessionRunStatus(tenantId, req.params.sessionId as string, userId));
});

// Session listing placeholder
router.get('/sessions', internalAuth, (_req: Request, res: Response) => {
  res.json({
    message: 'Session listing is managed by firehub-api',
    sessions: [],
  });
});

// Session history endpoint
/**
 * 세션 대화 이력.
 *
 * <p><b>테넌트는 쿼리스트링으로 받는다</b> — GET 이라 바디를 쓸 수 없다. firehub-api 가
 * `?tenantId=` 를 붙여 호출한다.
 *
 * <p><b>이 게이트는 심층방어다.</b> 1차 게이트는 firehub-api 의
 * `verifySessionOwnership` + `ai_session` RLS 이고, 여기서는 세션 귀속 표식이 **다른 테넌트를
 * 가리킬 때만** 404 로 막는다. 표식이 없는 세션(세그먼트 도입 전)은 통과시킨다 — 막으면 과거
 * 이력이 전부 사라지는 기능 회귀가 된다(`session-owner.ts` 참조). 존재를 알려 주지 않기 위해
 * 403 이 아니라 404 를 쓴다.
 */
router.get('/history/:sessionId', internalAuth, async (req: Request, res: Response) => {
  const sessionId = req.params.sessionId as string;
  const tenantId = Number(req.query.tenantId);
  if (!isValidTenantId(tenantId)) {
    res.status(400).json({ error: 'tenantId query parameter is required' });
    return;
  }
  try {
    if ((await checkSessionOwnership(tenantId, sessionId)) === 'other-tenant') {
      console.warn(`[Agent] History 거부 — 세션 ${sessionId} 은 테넌트 ${tenantId} 의 것이 아니다`);
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const messages = await readSessionTranscript(tenantId, sessionId);
    res.json(messages);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error('[Agent] History error:', errorMessage);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// API 키 유효성 검증 — Claude CLI로 실제 호출
// 셸을 경유하지 않고 execFileAsync에 직접 인수 배열을 전달하여 명령어 인젝션 방지
// API 키는 환경변수(ANTHROPIC_API_KEY)로 안전하게 전달
router.post('/api-key/verify', ...authedJsonBody(), async (req: Request, res: Response) => {
  const { apiKey } = req.body;
  if (!apiKey || typeof apiKey !== 'string') {
    res.json({ valid: false });
    return;
  }
  try {
    const { stdout } = await execFileAsync(
      'claude',
      ['-p', 'hi', '--output-format', 'json', '--no-session-persistence', '--model', 'haiku', '--disable-slash-commands'],
      {
        timeout: 30000,
        // #708: 공용 헬퍼로 ambient 자격증명·클라우드 전환 스위치를 걷어내고 검증 대상 키 하나만 싣는다
        // — 컨테이너에 다른 자격증명이 있으면 "아무 키나 valid" 가 될 수 있다.
        // #711: 재시도 0 — 기본 10회 재시도는 401 까지 재시도해 30초 타임아웃에 걸린 뒤에야 실패했다.
        env: buildClaudeChildEnv(process.env, { apiKey }, VERIFY_MAX_RETRIES),
      },
    );
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    res.json({ valid: parsed.is_error !== true });
  } catch {
    res.json({ valid: false });
  }
});

// CLI OAuth 토큰 유효성 검증 — Claude CLI로 실제 호출
// 셸을 경유하지 않고 execFileAsync에 직접 인수 배열을 전달하여 명령어 인젝션 방지
// OAuth 토큰은 환경변수(CLAUDE_CODE_OAUTH_TOKEN)로 안전하게 전달
router.post('/cli-auth/verify', ...authedJsonBody(), async (req: Request, res: Response) => {
  const { token } = req.body;
  if (!token || typeof token !== 'string') {
    res.json({ valid: false });
    return;
  }
  try {
    // 컨테이너에 ambient ANTHROPIC_API_KEY 가 있으면 claude CLI 는 OAuth 토큰보다 그 키를 우선한다 —
    // 걷어내지 않으면 이 엔드포인트가 "아무 토큰이나 valid:true" 로 검증하고 그 호출은 다른 계정에
    // 과금된다. #708: 공용 헬퍼가 그 키와 나머지 ambient 자격증명 전부를 걷어내고 토큰 하나만 싣는다.
    // #711: 재시도 0 — 잘못된 토큰이 401 재시도 백오프로 30초 타임아웃까지 매달리지 않게 한다.
    const childEnv = buildClaudeChildEnv(process.env, { oauthToken: token }, VERIFY_MAX_RETRIES);
    const { stdout } = await execFileAsync(
      'claude',
      ['-p', 'hi', '--output-format', 'json', '--no-session-persistence', '--model', 'haiku', '--disable-slash-commands'],
      {
        timeout: 30000,
        env: childEnv,
      },
    );
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    res.json({ valid: parsed.is_error !== true });
  } catch {
    res.json({ valid: false });
  }
});

export default router;
