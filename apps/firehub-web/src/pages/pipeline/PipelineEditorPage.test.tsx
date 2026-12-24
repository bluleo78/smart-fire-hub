/**
 * 파이프라인 편집기 화면 시험(WD-1439) — 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-new-tabs-a11y.spec.ts (WD-919 저장 전 탭 접근성)
 * 뒤 Task 가 같은 파일에 편집기 시험을 describe 로 더한다(화면당 파일 하나).
 */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { pressTabThenReturnFocus } from '@/test/tabPress';

import PipelineEditorPage from './PipelineEditorPage';
import { expectQueriesSettled, pipelineEditorReadHandlers, renderPipeline } from './pipelineTest.test-helpers';

describe('파이프라인 편집기 — 저장 전 탭 접근성 (pipeline-new-tabs-a11y.spec, WD-919)', () => {
  it('새 파이프라인에는 탭 패널 역할이 없고 aria-labelledby 가 끊어지지 않는다', async () => {
    const { queryClient } = renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/new',
      route: '/pipelines/new',
      handlers: pipelineEditorReadHandlers(),
    });
    // 개요 본문(캔버스 빈 상태 「스텝 추가」)이 그려진 뒤에야 「없음」을 본다 — 마운트 전에는 빈 문서라 공허하게 통과한다
    expect((await screen.findAllByRole('button', { name: '스텝 추가' })).length).toBeGreaterThan(0);
    await expectQueriesSettled(queryClient);
    expect(document.querySelectorAll('[role="tablist"]')).toHaveLength(0);
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(document.querySelectorAll('[role="tabpanel"]')).toHaveLength(0);
    // aria-labelledby 가 대상 없는 요소를 가리키는 요소 0개 (이슈 재현 스크립트와 같은 기준)
    const dangling = [...document.querySelectorAll('[aria-labelledby]')].filter(
      (el) => !document.getElementById(el.getAttribute('aria-labelledby')!),
    );
    expect(dangling).toHaveLength(0);
  });

  it('저장 후 탭은 그대로다 — 선택된 탭이 존재하는 tabpanel 을 가리키고 탭 3개가 있다 (WD-919 회귀)', async () => {
    renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: pipelineEditorReadHandlers(1),
    });
    const overviewTab = await screen.findByRole('tab', { name: '개요' });
    // aria-controls ↔ tabpanel 짝 확인(WD-514)
    expect(overviewTab).toHaveAttribute('aria-selected', 'true');
    const controls = overviewTab.getAttribute('aria-controls');
    const tabId = overviewTab.getAttribute('id');
    expect(controls).toBeTruthy();
    expect(tabId).toBeTruthy();
    const panel = document.querySelector('[id="' + controls + '"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel).toHaveAttribute('role', 'tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', tabId!);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(within(screen.getByRole('tablist')).getByRole('tab', { name: '트리거' })).toBeVisible();
  });
});

describe('파이프라인 편집기 — 탭 초점 가드 (WD-1902)', () => {
  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', async () => {
    renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: pipelineEditorReadHandlers(1),
    });
    const overview = await screen.findByRole('tab', { name: '개요' });
    const triggers = screen.getByRole('tab', { name: '트리거' });
    pressTabThenReturnFocus(screen.getByRole('link', { name: '파이프라인 목록으로' }), triggers, overview);
    expect(triggers).toHaveAttribute('aria-selected', 'true');
    expect(triggers).toHaveFocus();
  });
});
