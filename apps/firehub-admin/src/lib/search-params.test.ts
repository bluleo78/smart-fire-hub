import { describe, expect, it, vi } from 'vitest';

import {
  parseNonNegativeInt,
  patchSearchParams,
  readDateParam,
  readOptionParam,
} from './search-params';

// WD-1352: 목록 조건을 주소 쿼리로 읽고 쓰는 도우미
describe('parseNonNegativeInt', () => {
  it('0 이상 정수 문자열만 받는다', () => {
    expect(parseNonNegativeInt('3', 0)).toBe(3);
    expect(parseNonNegativeInt('0', 5)).toBe(0);
  });
  it('음수·소수·문자·null 은 fallback', () => {
    expect(parseNonNegativeInt('-1', 0)).toBe(0);
    expect(parseNonNegativeInt('1.5', 0)).toBe(0);
    expect(parseNonNegativeInt(null, 0)).toBe(0);
    expect(parseNonNegativeInt('abc', 2)).toBe(2);
  });
});

describe('readOptionParam', () => {
  const allowed = ['ALL', 'ACTIVE', 'SUSPENDED'] as const;
  it('허용된 값은 그대로, 아니면 fallback', () => {
    expect(readOptionParam('SUSPENDED', allowed, 'ALL')).toBe('SUSPENDED');
    expect(readOptionParam('x', allowed, 'ALL')).toBe('ALL');
    expect(readOptionParam(null, allowed, 'ALL')).toBe('ALL');
  });
});

describe('readDateParam', () => {
  it('실재하는 YYYY-MM-DD 만 받는다', () => {
    expect(readDateParam('2026-12-01')).toBe('2026-12-01');
    expect(readDateParam('2026-13-01')).toBe('');
    expect(readDateParam('2026-02-30')).toBe('');
    expect(readDateParam('abc')).toBe('');
    expect(readDateParam(null)).toBe('');
  });
});

describe('patchSearchParams', () => {
  it('현재 주소에서 시작해 page 를 지우고 replace 로 쓴다', () => {
    window.history.replaceState(null, '', '/t?q=a&page=2');
    const setter = vi.fn();
    patchSearchParams(setter, { page: 0 }, { page: 0 });
    expect(setter).toHaveBeenCalledTimes(1);
    const [next, opts] = setter.mock.calls[0];
    expect((next as URLSearchParams).toString()).toBe('q=a');
    expect(opts).toEqual({ replace: true });
  });

  it('기본값과 같으면 키를 지운다', () => {
    window.history.replaceState(null, '', '/t?status=SUSPENDED');
    const setter = vi.fn();
    patchSearchParams(setter, { status: 'ALL' }, { status: 'ALL' });
    expect((setter.mock.calls[0][0] as URLSearchParams).has('status')).toBe(false);
  });

  it('값이 있으면 문자열로 설정하고 빈 값·null 은 지운다', () => {
    window.history.replaceState(null, '', '/t?q=old');
    const setter = vi.fn();
    patchSearchParams(setter, { page: 3, q: '', x: null });
    expect((setter.mock.calls[0][0] as URLSearchParams).toString()).toBe('page=3');
  });
});
