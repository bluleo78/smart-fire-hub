import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { GraphSyncStatus } from '@/types/ontology';

import { createGraphSyncStatus } from '../../../../e2e/factories/ontology.factory';
import { GraphSyncBanner } from './GraphSyncBanner';

/**
 * 상태 한 건 — 시험마다 다른 값만 덮어쓴다. 서버는 Z 가 붙은 시각을 보내지만, 여기서는 타임존 없이 적어
 * 그런 값도 UTC 로 읽는지(parseUtcDate 계약)까지 함께 본다(시험 시간대는 Asia/Seoul).
 */
function sync(overrides: Partial<GraphSyncStatus> = {}): GraphSyncStatus {
  return createGraphSyncStatus({
    datasetId: 1,
    datasetName: '탐색용 화재 데이터',
    state: 'FAILED',
    lastSyncedAt: '2026-12-23T16:30:00',
    canRetry: false,
    ...overrides,
  });
}

/** 배너와 초점을 돌려받을 자리를 함께 그린다 — update 로 상태를 바꿔 다시 그린다. */
function renderBanner(syncs: GraphSyncStatus[] | undefined, { retrying = false, callbackRef = false } = {}) {
  const onRetry = vi.fn();
  const fallbackRef = createRef<HTMLDivElement>();
  const ui = (next: GraphSyncStatus[] | undefined, nextRetrying: boolean) => (
    <>
      {/* callbackRef: 렌더마다 새 콜백 ref 라 커밋마다 ref 가 null 이 됐다가 다시 붙는다(Radix 탭 같은 합성 ref) */}
      <div
        ref={callbackRef ? (node) => void (fallbackRef.current = node) : fallbackRef}
        tabIndex={-1}
        data-testid="fallback"
      />
      <input aria-label="다른 입력" />
      <GraphSyncBanner syncs={next} retrying={nextRetrying} onRetry={onRetry} focusFallbackRef={fallbackRef} />
    </>
  );
  const view = render(ui(syncs, retrying));
  return { onRetry, update: (next: GraphSyncStatus[] | undefined) => view.rerender(ui(next, retrying)) };
}

/** 초점 복귀(requestAnimationFrame)가 돌 틈을 준다 — 「옮기지 않는다」를 단언하기 전에. */
async function nextFrames() {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
}

const retryButton = () => screen.getByRole('button', { name: '다시 시도' });

describe('GraphSyncBanner', () => {
  it('반영 중 1건은 이름을 보이고 단추가 없다', () => {
    renderBanner([sync({ state: 'SYNCING', canRetry: true })]);
    expect(screen.getByTestId('graph-sync-syncing')).toHaveTextContent('원본 데이터 변경 반영 중 — 탐색용 화재 데이터');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('반영 중이 여럿이면 datasetId 가 가장 작은 것을 대표로 「외 n개」를 붙인다', () => {
    renderBanner([
      sync({ datasetId: 3, datasetName: 'C', state: 'SYNCING' }),
      sync({ datasetId: 1, datasetName: 'A', state: 'SYNCING' }),
      sync({ datasetId: 2, datasetName: 'B', state: 'SYNCING' }),
    ]);
    expect(screen.getByText('원본 데이터 변경 반영 중 — A 외 2개')).toBeInTheDocument();
  });

  it('실패 1건은 마지막 반영 시각을 함께 보인다', () => {
    renderBanner([sync()]);
    expect(screen.getByTestId('graph-sync-failed')).toHaveTextContent(
      '원본 데이터 변경 반영 실패 — 탐색용 화재 데이터 (마지막 반영 12월 24일 01:30)',
    );
  });

  it('한 번도 반영하지 못한 실패는 「아직 반영한 적 없음」', () => {
    renderBanner([sync({ lastSyncedAt: null })]);
    expect(screen.getByText('원본 데이터 변경 반영 실패 — 탐색용 화재 데이터 (아직 반영한 적 없음)')).toBeInTheDocument();
  });

  it('실패가 여럿이면 가장 오래전에 반영한 것이 대표다', () => {
    renderBanner([
      sync({ datasetId: 1, datasetName: '새것', lastSyncedAt: '2026-12-23T16:30:00' }),
      sync({ datasetId: 2, datasetName: '옛것', lastSyncedAt: '2026-12-22T00:05:00' }),
    ]);
    expect(screen.getByText('원본 데이터 변경 반영 실패 — 옛것 외 1개 (마지막 반영 12월 22일 09:05)')).toBeInTheDocument();
  });

  it('반영한 적 없는 것이 먼저이고, 같으면 datasetId 가 작은 것이 대표다', () => {
    renderBanner([
      sync({ datasetId: 1, datasetName: '반영했던 것' }),
      sync({ datasetId: 3, datasetName: '없음3', lastSyncedAt: null }),
      sync({ datasetId: 2, datasetName: '없음2', lastSyncedAt: null }),
    ]);
    expect(screen.getByText('원본 데이터 변경 반영 실패 — 없음2 외 2개 (아직 반영한 적 없음)')).toBeInTheDocument();
  });

  it('다시 시도할 권한이 없으면 단추가 없다', () => {
    renderBanner([sync({ canRetry: false })]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('누르면 다시 시도할 수 있는 실패의 id 를 모두 넘긴다', async () => {
    const { onRetry } = renderBanner([
      sync({ datasetId: 1, canRetry: true }),
      sync({ datasetId: 2, canRetry: true }),
      sync({ datasetId: 3, canRetry: false }),
      sync({ datasetId: 4, state: 'SYNCING', canRetry: true }),
    ]);
    await userEvent.click(retryButton());
    expect(onRetry).toHaveBeenCalledExactlyOnceWith([1, 2]);
  });

  it('다시 시도하는 중에는 aria-disabled 이고 눌러도 부르지 않는다', async () => {
    const { onRetry } = renderBanner([sync({ canRetry: true })], { retrying: true });
    expect(retryButton()).toHaveAttribute('aria-disabled', 'true');
    // disabled 가 아니어야 초점이 남는다
    expect(retryButton()).not.toBeDisabled();
    await userEvent.click(retryButton());
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('실패와 반영 중이 함께면 배너 둘, 실패가 먼저다', () => {
    renderBanner([sync({ datasetId: 1, state: 'SYNCING' }), sync({ datasetId: 2 })]);
    const banners = screen.getAllByRole('status');
    expect(banners.map((b) => b.getAttribute('data-testid'))).toEqual(['graph-sync-failed', 'graph-sync-syncing']);
  });

  it.each([
    ['모두 반영됨', [sync({ state: 'SYNCED' })]],
    ['빈 목록', []],
    ['아직 받기 전', undefined],
  ])('%s 이면 아무것도 그리지 않는다', (_, syncs) => {
    renderBanner(syncs);
    expect(screen.queryByTestId('graph-sync-banner')).not.toBeInTheDocument();
  });

  it('초점을 쥔 단추가 사라지면 focusFallback 으로 초점을 돌려준다', async () => {
    const { update } = renderBanner([sync({ canRetry: true })]);
    retryButton().focus();
    update([sync({ state: 'SYNCING' })]);
    await waitFor(() => expect(screen.getByTestId('fallback')).toHaveFocus());
  });

  it('초점을 쥔 단추가 배너 전체와 함께 사라져도 focusFallback 으로 초점을 돌려준다', async () => {
    const { update } = renderBanner([sync({ canRetry: true })]);
    retryButton().focus();
    update([sync({ state: 'SYNCED' })]);
    expect(screen.queryByTestId('graph-sync-banner')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('fallback')).toHaveFocus());
  });

  it('정리되는 순간 돌아갈 자리의 ref 가 잠깐 비어도 다시 붙은 뒤 초점을 돌려준다', async () => {
    const { update } = renderBanner([sync({ canRetry: true })], { callbackRef: true });
    retryButton().focus();
    update([sync({ state: 'SYNCING' })]);
    await waitFor(() => expect(screen.getByTestId('fallback')).toHaveFocus());
  });

  it('초점이 다른 곳에 있으면 단추가 사라져도 옮기지 않는다', async () => {
    const { update } = renderBanner([sync({ canRetry: true })]);
    const other = screen.getByRole('textbox', { name: '다른 입력' });
    other.focus();
    update([sync({ state: 'SYNCING' })]);
    await nextFrames();
    expect(other).toHaveFocus();
  });

  // 선택되지 않은 탭은 초점만 받아도 선택된다(Radix) — 돌려주면 옮겨 간 탭에서 도로 끌려온다
  it('돌아갈 자리가 선택되지 않은 탭이면(탭을 옮긴 것이면) 초점을 주지 않는다', async () => {
    const { update } = renderBanner([sync({ canRetry: true })]);
    retryButton().focus();
    screen.getByTestId('fallback').setAttribute('aria-selected', 'false');
    update([]);
    await nextFrames();
    expect(document.body).toHaveFocus();
  });

  it('초점을 쥔 적 없는 단추가 사라지면 초점을 끌어오지 않는다', async () => {
    const { update } = renderBanner([sync({ canRetry: true })]);
    update([]);
    await nextFrames();
    expect(document.body).toHaveFocus();
  });
});
