import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useRouteRemount } from './useRouteRemount';

/** id 로 routeKey 를 만들어 훅을 띄운다 — go(id) 는 그 주소로의 전환이다 */
function setup(initial: string | undefined) {
  const { result, rerender } = renderHook(({ id }) => useRouteRemount(id ?? 'new', id), {
    initialProps: { id: initial },
  });
  return { result, go: (id: string | undefined) => rerender({ id }) };
}

// WD-1746: 같은 라우트 요소에서 다른 항목으로 바뀌면 본문을 다시 마운트한다.
describe('useRouteRemount', () => {
  it('routeKey 가 같으면 key 가 그대로다', () => {
    const { result, go } = setup('1');
    const before = result.current.key;
    go('1');
    expect(result.current.key).toBe(before);
  });

  it('routeKey 가 바뀌면 key 가 달라진다', () => {
    const { result, go } = setup('1');
    const before = result.current.key;
    go('2');
    expect(result.current.key).not.toBe(before);
  });

  it('keepFor 로 알린 id 로의 전환은 건너뛰고, 그 뒤 전환은 다시 마운트한다', () => {
    const { result, go } = setup(undefined);
    const before = result.current.key;
    act(() => result.current.keepFor(9));
    go('9');
    expect(result.current.key).toBe(before);
    go('2');
    expect(result.current.key).not.toBe(before);
  });

  it('표식은 바로 다음 전환 한 번만 유효하다', () => {
    const { result, go } = setup(undefined);
    const before = result.current.key;
    act(() => result.current.keepFor(9));
    go('2');
    const other = result.current.key;
    expect(other).not.toBe(before);
    go('9');
    expect(result.current.key).not.toBe(other);
  });
});
