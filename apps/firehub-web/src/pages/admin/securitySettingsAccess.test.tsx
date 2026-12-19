/**
 * 데이터 보안 설정 접근 (E2E security-settings-access 를 옮김).
 * 스펙 §5-1: /admin/settings 가드는 "ADMIN 또는 security:settings", 탭별 권한 노출.
 */
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import {
  createLevels,
  createLevelUsage,
  createMyClearance,
} from '../../../e2e/factories/security-level.factory';

/** 등급 목록·사용량·내 자격 — E2E setupSecurityLevelMocks(내 등급 4)와 같은 응답 */
const securityLevelHandlers = [
  http.get('/api/v1/security-levels', () => HttpResponse.json(createLevels())),
  http.get('/api/v1/security-levels/usage', () => HttpResponse.json(createLevelUsage())),
  http.get('/api/v1/security-levels/my-clearance', () => HttpResponse.json(createMyClearance(4))),
];

describe('데이터 보안 설정 접근', () => {
  it('security:settings 만 가진 일반 사용자는 데이터 보안 탭만 본다', async () => {
    const { location } = renderPage('/admin/settings', {
      permissions: ['security:settings', 'dataset:read'],
      handlers: securityLevelHandlers,
    });
    expect(await screen.findByRole('heading', { name: '설정', level: 1 }, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();
    expect(location()).toBe('/admin/settings');
    expect(await screen.findAllByTestId('security-level-row')).toHaveLength(4);
    expect(screen.queryByRole('tab', { name: 'AI 에이전트' })).toBeNull();
    // 사이드바 관리 섹션에는 설정만
    expect(screen.getByRole('link', { name: '설정' })).toBeVisible();
    expect(screen.queryByRole('link', { name: '사용자 관리' })).toBeNull();
  });

  // WD-121: 권한이 없으면 홈으로 튕기지 않고 레이아웃 안에서 권한 안내를 보인다(말없이 홈으로 보내면 이유를 모른다).
  it('권한 없는 일반 사용자에게는 홈으로 튕기지 않고 권한 안내를 보인다', async () => {
    const { location } = renderPage('/admin/settings');
    expect(await screen.findByTestId('screen-forbidden', {}, { timeout: PAGE_LOAD_TIMEOUT })).toHaveTextContent(
      '이 화면을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.',
    );
    expect(location()).toBe('/admin/settings');
    // 권한 안내(새 화면)를 위에서 먼저 기다렸으므로 화면 제목 부재는 동기로 본다 — location() 은 렌더 전에 바뀐다(WD-1659·WD-1663)
    expect(screen.queryByRole('heading', { name: '설정' })).toBeNull();
  });

  // WD-121: 다른 관리 화면은 각자의 권한 코드로 열린다 — security:settings 로는 역할 관리가 열리지 않는다.
  it('security:settings 로는 역할 관리(role:read)가 열리지 않는다', async () => {
    const { location } = renderPage('/admin/roles', { permissions: ['security:settings'] });
    expect(await screen.findByTestId('screen-forbidden', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();
    expect(location()).toBe('/admin/roles');
    expect(screen.queryByRole('heading', { name: '역할 관리' })).toBeNull();
  });
});
