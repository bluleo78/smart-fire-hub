import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import {
  ADMIN_BRAND,
  composeDetailLabel,
  composePageTitle,
  NOT_FOUND_TITLE,
  resolvePageLabel,
} from './page-title';
import {
  getPageTitleOverride,
  pushPageTitleOverride,
  subscribePageTitleOverride,
} from './page-title-override';

/** 운영자 콘솔 경로 → 탭 제목 변환 단위 테스트 (WD-1553, WCAG 2.4.2) */
describe('resolvePageLabel', () => {
  it.each([
    ['/login', '로그인'],
    ['/signup', '첫 운영자 계정'],
    ['/', '테넌트'],
    ['/tenants', '테넌트'],
    ['/tenants/new', '테넌트 생성'],
    ['/tenants/42', '테넌트'],
    ['/accounts', '계정'],
    ['/audit-logs', '감사 로그'],
    ['/tenants/', '테넌트'],
  ])('%s → %s', (path, label) => {
    expect(resolvePageLabel(path)).toBe(label);
  });

  it.each(['/settings', '/nope/1'])('%s 는 404 제목이다', (path) => {
    expect(resolvePageLabel(path)).toBe(NOT_FOUND_TITLE);
  });
});

describe('composePageTitle', () => {
  it('화면 이름이 있으면 「화면 이름 · 브랜드명」, 없으면 브랜드명만', () => {
    expect(composePageTitle('계정')).toBe('계정 · 운영자 콘솔 · Smart Fire Hub');
    expect(composePageTitle(null)).toBe('운영자 콘솔 · Smart Fire Hub');
    expect(ADMIN_BRAND).toBe('운영자 콘솔 · Smart Fire Hub');
  });
});

describe('composeDetailLabel', () => {
  it('이름이 있으면 「리소스 이름 · 섹션 이름」(앞뒤 공백 제거)', () => {
    expect(composeDetailLabel('  Acme ', '테넌트')).toBe('Acme · 테넌트');
  });

  it.each([['  '], [null], [undefined]])('이름이 %j 이면 섹션 이름만', (name) => {
    expect(composeDetailLabel(name, '테넌트')).toBe('테넌트');
  });
});

/** 동기화 가드 — App.tsx 의 모든 <Route path> 가 404 아닌 제목으로 풀리는지 검사해 표 누락을 잡는다 */
describe('App.tsx 라우트 ↔ 제목 표 동기화', () => {
  const appSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8');
  const routePaths = [...appSource.matchAll(/path="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((path) => path !== '*');

  it('App.tsx 에서 라우트 경로를 뽑아낸다(정규식이 깨지면 가드가 공허해지므로 확인)', () => {
    expect(routePaths.length).toBeGreaterThanOrEqual(6);
    expect(routePaths).toContain('/tenants/:id');
  });

  it('모든 라우트가 404 아닌 제목으로 풀린다', () => {
    const missing = routePaths.filter(
      (path) => resolvePageLabel(path.replace(/:[A-Za-z]+/g, '1')) === NOT_FOUND_TITLE,
    );
    expect(missing).toEqual([]);
  });
});

describe('페이지 제목 덮어쓰기 저장소', () => {
  it('마지막에 건 것이 이기고, 해제는 자기 항목만 지운다', () => {
    expect(getPageTitleOverride()).toBeNull();
    const releaseA = pushPageTitleOverride('A');
    const releaseB = pushPageTitleOverride('B');
    expect(getPageTitleOverride()).toBe('B');
    releaseB();
    expect(getPageTitleOverride()).toBe('A');
    releaseA();
    expect(getPageTitleOverride()).toBeNull();
  });

  it('구독자는 push·해제마다 불리고, 구독 해제 뒤에는 불리지 않는다', () => {
    const listener = vi.fn();
    const unsubscribe = subscribePageTitleOverride(listener);
    const release = pushPageTitleOverride('X');
    release();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    pushPageTitleOverride('Y')();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
