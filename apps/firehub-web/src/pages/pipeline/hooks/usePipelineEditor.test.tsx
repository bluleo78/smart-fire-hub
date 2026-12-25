/**
 * usePipelineEditor — 편집 취소가 되돌아갈 스텝 자리(WD-1969).
 * 배치는 캔버스 크기를 알게 된 뒤에 하므로 취소 기준 스냅샷에는 자리가 없다. 수정 시작·저장 때의 자리를 지키는지 본다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { server } from '@/test/msw/server';

import { createPipelineDetail, createStep } from '../../../../e2e/factories/pipeline.factory';
import { usePipelineEditor } from './usePipelineEditor';

const detail = createPipelineDetail({
  id: 1,
  steps: [
    createStep({ id: 11, name: 'a', stepOrder: 11 }),
    createStep({ id: 12, name: 'b', stepOrder: 12, dependsOnStepNames: ['a'] }),
  ],
  updatedAt: '2026-01-01T00:00:00Z',
});

/** 훅을 띄우고 상세를 불러온다. measured 면 캔버스 크기까지 알린다 */
function setup({ measured = true } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => usePipelineEditor(1), { wrapper });
  act(() => result.current.loadFromApi(detail));
  const measure = () =>
    act(() => result.current.dispatch({ type: 'SET_CANVAS_SIZE', payload: { width: 1200, height: 600 } }));
  if (measured) measure();

  const positions = () => result.current.state.steps.map((s) => s.position);
  const move = (x: number, y: number) =>
    act(() =>
      result.current.dispatch({
        type: 'UPDATE_NODE_POSITION',
        payload: { tempId: result.current.state.steps[0].tempId, position: { x, y } },
      }),
    );
  return { result, positions, move, measure };
}

/** 서로 다른 자리의 수 — 스텝 수와 같으면 겹친 스텝이 없다 */
const distinct = (positions: { x: number; y: number }[]) => new Set(positions.map((p) => `${p.x},${p.y}`)).size;

describe('usePipelineEditor — 취소가 되돌아갈 자리 (WD-1969)', () => {
  it('수정 시작 뒤 옮기고 취소하면 수정 직전 자리', () => {
    const { result, positions, move } = setup();
    const before = positions();
    // 배치가 실제로 됐는지(두 스텝이 겹쳐 있지 않은지) 먼저 확인한다
    expect(before[0]).not.toEqual(before[1]);

    act(() => result.current.beginEdit());
    move(500, 500);
    act(() => result.current.cancelEdit());

    expect(positions()).toEqual(before);
    expect(result.current.state.isDirty).toBe(false);
  });

  it('보기 모드에서 자동 정렬한 자리도 취소 뒤 남는다', () => {
    const { result, positions, move } = setup();
    // 수정 모드 밖에서 자리가 바뀐 상태(자동 정렬·화살표 이동)를 만든 뒤 수정을 시작한다
    act(() => result.current.dispatch({ type: 'AUTO_LAYOUT' }));
    move(40, 50);
    const before = positions();

    act(() => result.current.beginEdit());
    move(500, 500);
    act(() => result.current.cancelEdit());

    expect(positions()).toEqual(before);
  });

  it('저장 뒤 취소는 저장 때 자리', async () => {
    server.use(
      http.put('/api/v1/pipelines/1', () => HttpResponse.json({ ...detail, updatedAt: '2026-01-02T00:00:00Z' })),
    );
    const { result, positions, move } = setup();

    act(() => result.current.beginEdit());
    move(300, 300);
    const saved = positions();
    await act(async () => {
      expect(await result.current.save()).toBe(true);
    });
    move(700, 700);
    act(() => result.current.cancelEdit());

    expect(positions()).toEqual(saved);
  });

  it('새 스텝이 생긴 재조회 뒤 취소하면 겹치지 않게 다시 배치한다', () => {
    const { result, positions, move } = setup();
    act(() => result.current.beginEdit());
    act(() => result.current.dispatch({ type: 'SET_META', payload: { name: 'q' } }));
    // 편집 중 온 재조회 — 화면은 그대로 두고 취소 기준만 바뀐다
    act(() => result.current.loadFromApi({ ...detail, steps: [...detail.steps, createStep({ id: 13, name: 'c', stepOrder: 13, dependsOnStepNames: ['b'] })] }));
    move(500, 500);
    act(() => result.current.cancelEdit());

    expect(result.current.state.steps).toHaveLength(3);
    expect(result.current.state.layoutPending).toBe(false);
    expect(distinct(positions())).toBe(3);
  });

  // 개요 캔버스가 아직 뜨지 않은 탭(실행 이력·트리거)에서도 머리글의 「수정」은 누를 수 있다
  it('배치 전에 수정을 시작하고 크기를 알린 뒤 취소해도 스텝이 겹치지 않는다', () => {
    const { result, positions, measure } = setup({ measured: false });
    expect(result.current.state.layoutPending).toBe(true);

    act(() => result.current.beginEdit());
    measure();
    act(() => result.current.cancelEdit());

    expect(distinct(positions())).toBe(2);
  });

  it('크기를 알리기 전에 취소하면 배치 대기로 남고, 이후 크기를 알리면 배치한다', () => {
    const { result, positions, measure } = setup({ measured: false });

    act(() => result.current.beginEdit());
    act(() => result.current.cancelEdit());
    expect(result.current.state.layoutPending).toBe(true);

    measure();
    expect(result.current.state.layoutPending).toBe(false);
    expect(distinct(positions())).toBe(2);
  });

  // 캔버스는 layoutCount 가 늘 때 화면을 맞춘다 — 삽입에 맞춘 화면으로 옛 자리를 보면 스텝이 잘린다
  it('취소가 편집 중의 재배치를 되돌리면 layoutCount 가 늘고, 스텝만 옮겼으면 그대로다', () => {
    const { result, positions, move } = setup();
    const before = positions();
    const count = () => result.current.state.layoutCount!;
    const start = count();

    act(() => result.current.beginEdit());
    move(500, 500);
    act(() => result.current.cancelEdit());
    expect(count()).toBe(start);

    act(() => result.current.beginEdit());
    const [source, target] = result.current.state.steps.map((s) => s.tempId);
    act(() => result.current.dispatch({ type: 'INSERT_STEP_BETWEEN', payload: { sourceTempId: source, targetTempId: target } }));
    const inserted = count();
    act(() => result.current.cancelEdit());
    expect(positions()).toEqual(before);
    expect(count()).toBeGreaterThan(inserted);
  });

  it('새 스텝을 저장하고 재조회 전에 수정을 시작해도 취소하면 놓은 자리로 돌아간다', async () => {
    const withNew = {
      ...detail,
      steps: [...detail.steps, createStep({ id: 13, name: 'c', stepOrder: 13, dependsOnStepNames: ['b'] })],
      updatedAt: '2026-01-02T00:00:00Z',
    };
    server.use(http.put('/api/v1/pipelines/1', () => HttpResponse.json({ updatedAt: withNew.updatedAt })));
    const { result, positions, move } = setup();
    act(() => result.current.beginEdit());
    act(() => result.current.dispatch({ type: 'ADD_STEP_AFTER', payload: { sourceTempId: result.current.state.steps[1].tempId } }));
    act(() =>
      result.current.dispatch({
        type: 'UPDATE_STEP',
        // 이름 끝 공백은 저장이 뗀다
        payload: { tempId: result.current.state.steps[2].tempId, changes: { name: 'c ', scriptContent: 'SELECT 1' } },
      }),
    );
    move(300, 300);
    await act(async () => {
      expect(await result.current.save()).toBe(true);
    });
    const saved = positions();

    // 재조회가 오기 전이라 새 스텝에는 서버 id 가 없다. 편집 중에 온 재조회는 취소 기준만 바꾼다
    act(() => result.current.beginEdit());
    act(() => result.current.dispatch({ type: 'SET_META', payload: { name: 'q' } }));
    act(() => result.current.loadFromApi(withNew));
    move(700, 700);
    act(() => result.current.cancelEdit());

    expect(result.current.state.steps.map((s) => s.id)).toEqual([11, 12, 13]);
    expect(positions()).toEqual(saved);
  });

  it('「다시 불러오기」 뒤 취소는 수정 시작 때 자리가 아니라 불러온 내용의 배치다', async () => {
    server.use(http.get('/api/v1/pipelines/1', () => HttpResponse.json(detail)));
    const { result, positions, move } = setup();
    const laidOut = positions();
    // 수정 시작 때 자리를 자동 배치와 다르게 만든다
    move(40, 50);
    act(() => result.current.beginEdit());

    await act(async () => {
      expect(await result.current.reloadLatest()).toBe(true);
    });
    move(500, 500);
    act(() => result.current.cancelEdit());

    expect(positions()).toEqual(laidOut);
  });
});
