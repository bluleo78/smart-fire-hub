/** AI 패널 전체 화면 전환 E2E 도우미 (WD-1786) */

import type { Page } from '@playwright/test';

import { mockApi } from './api-mock';

export const chip = (page: Page) => page.getByRole('button', { name: /AI 상태/ });
export const chatInput = (page: Page) => page.getByPlaceholder('메시지를 입력하세요...');
/** 전체 화면에서만 렌더되는 세션 사이드바의 「대화 이력」 목록 — 전체 화면 여부 판별에 쓴다 */
export const fullscreenMarker = (page: Page) => page.getByRole('list', { name: '대화 이력' });

/** 세션이 있어야 「대화 이력」 목록이 그려진다(WD-61 spec 과 같은 방식) */
export async function mockSessions(page: Page) {
  await mockApi(page, 'GET', '/api/v1/ai/sessions', [
    { id: 1786, sessionId: 'session-wd1786', title: 'WD-1786 대화', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T01:00:00Z' },
  ]);
}
