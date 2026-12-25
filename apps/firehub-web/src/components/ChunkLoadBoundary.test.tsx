/**
 * ChunkLoadBoundary 단위 테스트 (WD-2007) — 청크 실패만 가두고, 그 밖의 렌더 오류는 위 경계로 올린다
 */
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChunkLoadBoundary } from './ChunkLoadBoundary';
import { PageErrorBoundary } from './PageErrorBoundary';

function Thrower({ error }: { error: Error }): never {
  throw error;
}

describe('ChunkLoadBoundary (WD-2007)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('청크 오류면 아무것도 그리지 않고 onChunkError 를 한 번 부른다', () => {
    const error = new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/x.js');
    const onChunkError = vi.fn();
    const { container } = render(
      <PageErrorBoundary>
        <ChunkLoadBoundary onChunkError={onChunkError}>
          <Thrower error={error} />
        </ChunkLoadBoundary>
      </PageErrorBoundary>,
    );
    expect(container).toBeEmptyDOMElement();
    expect(onChunkError).toHaveBeenCalledTimes(1);
    expect(onChunkError).toHaveBeenCalledWith(error);
  });

  it('일반 렌더 오류는 위 PageErrorBoundary 가 보이고 onChunkError 를 부르지 않는다', () => {
    const onChunkError = vi.fn();
    render(
      <PageErrorBoundary>
        <ChunkLoadBoundary onChunkError={onChunkError}>
          <Thrower error={new Error('버그')} />
        </ChunkLoadBoundary>
      </PageErrorBoundary>,
    );
    expect(screen.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toBeInTheDocument();
    expect(onChunkError).not.toHaveBeenCalled();
  });
});
