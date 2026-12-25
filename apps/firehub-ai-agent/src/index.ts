import dotenv from 'dotenv';
import { createApp } from './app.js';
import { purgeExpiredSessionAttachments } from './agent/file-downloader.js';
import { DEFAULT_PORT } from './constants.js';
import { closeDriver, warmUpGraphRead } from './graphrag/neo4j-client.js';
import { createShutdown } from './shutdown.js';

dotenv.config({ path: '.env.local' });

// 앱 조립(미들웨어·라우터·에러 핸들러)은 app.ts 에서 한다 — 테스트가 같은 구성을 그대로 검증하기 위함(WD-550)
const app = createApp();
const PORT = process.env.PORT || DEFAULT_PORT;
// 기동 워밍업 루프를 종료(SIGTERM·SIGINT) 때 멈추기 위한 신호 — 끝나는 중에 Neo4j 재시도가 이어지지 않게(WD-1634 리뷰 후속).
const warmupAbort = new AbortController();

const server = app.listen(PORT, () => {
  console.log(`FireHub AI Agent service running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/agent/health`);
  console.log(`Chat endpoint: POST http://localhost:${PORT}/agent/chat`);
  // WD-1634 측정 — 갓 뜬 Neo4j 의 첫 쿼리가 ≈1초라 기동 직후 첫 그래프 조회가 느렸다.
  // 기동을 막지 않도록 기다리지 않고 백그라운드로 데운다(실패는 함수 안에서 로그만).
  void warmUpGraphRead({ signal: warmupAbort.signal });
  // WD-1933: CLI·opencode 방식은 첨부 사이드카를 더 쓰지 않아, 저장할 때의 정리만으로는 옛 파일이 만료돼도 남는다.
  purgeExpiredSessionAttachments().catch(() => {});
});

// 종료 순서(워밍업 중단 → 요청 다 끝나기 → 드라이버 닫기)는 shutdown.ts 에 있다(WD-1634 리뷰 후속).
const shutdown = createShutdown({ warmupAbort, server, closeDriver, exit: (code) => process.exit(code) });

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Claude Agent SDK 내부에서 abort 시 unhandled rejection이 발생하여
// 프로세스 전체가 크래시되는 것을 방지
process.on('unhandledRejection', (reason: unknown) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (message.includes('aborted') || message.includes('Operation aborted')) {
    console.warn('[Process] Suppressed SDK abort rejection:', message);
  } else {
    console.error('[Process] Unhandled rejection:', reason);
  }
});
