import { afterEach, describe, expect, it, vi } from 'vitest';

import { newRunKey } from './run-key';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newRunKey (WD-1245)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('UUID v4 형식이고 매번 다르다', () => {
    const a = newRunKey();
    expect(a).toMatch(UUID_V4);
    expect(newRunKey()).not.toBe(a);
  });

  it('crypto.randomUUID 가 없어도 UUID v4 형식이다', () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    for (let i = 0; i < 20; i++) expect(newRunKey()).toMatch(UUID_V4);
  });
});
