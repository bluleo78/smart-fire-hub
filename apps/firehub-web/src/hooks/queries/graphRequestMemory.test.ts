// 화면의 그래프를 언제 요청했는지의 기록을 검증한다(WD-1834).
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { graphRequestedAt, noteGraphRequest } from './graphRequestMemory';

describe('graphRequestMemory (WD-1834)', () => {
  it('요청한 시각을 돌려주고, 늦게 온 옛 응답은 되돌리지 않는다', () => {
    const client = new QueryClient();
    noteGraphRequest(client, 1, 200);
    noteGraphRequest(client, 1, 100);
    expect(graphRequestedAt(client, 1, 300)).toBe(200);
  });

  it('받은 그래프가 없으면 0, 기록이 없으면 받은 시각이다', () => {
    const client = new QueryClient();
    noteGraphRequest(client, 1, 200);
    expect(graphRequestedAt(client, 1, 0)).toBe(0);
    expect(graphRequestedAt(client, 2, 300)).toBe(300);
  });
});
