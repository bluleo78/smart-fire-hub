import { describe, expect, it, vi } from 'vitest';
import { Neo4jError, type Session } from 'neo4j-driver';
import { WriteTargetGoneError, writeGraph } from './graph-write.js';

// 드라이버가 실제로 던지는 것과 같은 종류의 오류를 만든다.
function driverError(code: string): Neo4jError {
  return new Neo4jError('실패', code, '', '');
}
// executeWrite 만 있는 세션.
function sessionOf(executeWrite: ReturnType<typeof vi.fn>): Session {
  return { executeWrite } as unknown as Session;
}
const GONE = 'Neo.ClientError.Statement.EntityNotFound';

describe('writeGraph', () => {
  it('기다리던 대상이 지워진 오류면 다시 해 그 결과를 돌려준다', async () => {
    const executeWrite = vi.fn().mockRejectedValueOnce(driverError(GONE)).mockResolvedValueOnce('됨');
    await expect(writeGraph(sessionOf(executeWrite), async () => '됨')).resolves.toBe('됨');
    expect(executeWrite).toHaveBeenCalledTimes(2);
  });

  it('work 가 대상이 지워졌다고 알리면 다시 한다', async () => {
    const work = vi.fn().mockRejectedValueOnce(new WriteTargetGoneError('지워짐')).mockResolvedValueOnce('됨');
    const executeWrite = vi.fn((run: () => Promise<unknown>) => run());
    await expect(writeGraph(sessionOf(executeWrite), work)).resolves.toBe('됨');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('세 번 모두 지워진 오류면 그 오류를 던진다', async () => {
    const executeWrite = vi.fn().mockRejectedValue(driverError(GONE));
    await expect(writeGraph(sessionOf(executeWrite), async () => null)).rejects.toMatchObject({ code: GONE });
    expect(executeWrite).toHaveBeenCalledTimes(3);
  });

  it('그 밖의 오류는 다시 하지 않는다', async () => {
    const executeWrite = vi.fn().mockRejectedValue(driverError('Neo.ClientError.Statement.SyntaxError'));
    await expect(writeGraph(sessionOf(executeWrite), async () => null)).rejects.toThrow('실패');
    expect(executeWrite).toHaveBeenCalledTimes(1);
  });
});
