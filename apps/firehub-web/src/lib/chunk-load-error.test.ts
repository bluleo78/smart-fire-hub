import { describe, expect, it } from 'vitest';

import { isChunkLoadError, OfflineChunkError } from './chunk-load-error';

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: http://localhost/assets/AINotificationPanel-abc.js',
    'error loading dynamically imported module: http://localhost/assets/x.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/x.css',
  ])('청크 로드 실패 문구는 참: %s', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('이름이 ChunkLoadError 면 참', () => {
    const e = new Error('Loading chunk 3 failed');
    e.name = 'ChunkLoadError';
    expect(isChunkLoadError(e)).toBe(true);
  });

  it('오프라인이라 시작하지 않은 오류(OfflineChunkError)는 참 (WD-2007)', () => {
    expect(isChunkLoadError(new OfflineChunkError())).toBe(true);
  });

  it('일반 렌더 오류·Error 가 아닌 값은 거짓', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of null (reading 'title')"))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});
