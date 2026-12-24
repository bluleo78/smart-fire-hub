/**
 * 취소 요청의 제한 시간 (WD-1876) — 응답이 없으면 「중단」과 다음 전송이 함께 막히므로 10초에 끊는다.
 */
import { describe, expect, it, vi } from 'vitest';

import { aiApi } from './ai';
import { client } from './client';

describe('aiApi.cancelChat (WD-1876)', () => {
  it('10초 제한으로 요청한다', () => {
    const post = vi.spyOn(client, 'post').mockResolvedValue({} as never);
    void aiApi.cancelChat('s 1');
    expect(post).toHaveBeenCalledWith('/ai/chat/s%201/cancel', undefined, { timeout: 10_000 });
  });
});
