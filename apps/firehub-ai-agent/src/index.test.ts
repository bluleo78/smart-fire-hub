/**
 * 서버가 시작할 때 만료된 첨부 사이드카를 정리하는지 고정한다 (WD-1933 리뷰 후속).
 *
 * CLI·opencode 방식은 사이드카를 더 쓰지 않아, 저장할 때만 정리하면 그 방식만 쓰는 서버에 옛 파일이 남는다.
 * 포트를 열거나 Neo4j 에 붙지 않게 그 둘만 모킹하고, 파일은 임시 HOME 에 실제로 쓴다.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';
import { mkdir, utimes, writeFile } from 'fs/promises';
import { join } from 'path';
import { useTempHome } from './agent/temp-home.fixture.js';

vi.mock('dotenv', () => ({ default: { config: vi.fn() } }));
vi.mock('./app.js', () => ({
  createApp: () => ({
    listen: (_port: unknown, onListening: () => void) => {
      onListening();
      return { close: vi.fn() };
    },
  }),
}));
vi.mock('./graphrag/neo4j-client.js', () => ({
  closeDriver: vi.fn(),
  warmUpGraphRead: vi.fn().mockResolvedValue(undefined),
}));

describe('서버 시작', () => {
  const home = useTempHome('index-startup');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('첨부를 저장하지 않아도 7일 지난 사이드카를 지우고 새 것은 남긴다', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // 테스트 프로세스에 종료 신호 처리기를 남기지 않는다.
    vi.spyOn(process, 'on').mockReturnThis();
    const dir = join(home.path, '.firehub', 'session-attachments', 't3');
    await mkdir(dir, { recursive: true });
    const expired = join(dir, 'expired.json');
    const fresh = join(dir, 'fresh.json');
    await writeFile(expired, '[]');
    await writeFile(fresh, '[]');
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await utimes(expired, eightDaysAgo, eightDaysAgo);

    await import('./index.js');

    await vi.waitFor(() => expect(existsSync(expired)).toBe(false));
    expect(existsSync(fresh)).toBe(true);
  });
});
