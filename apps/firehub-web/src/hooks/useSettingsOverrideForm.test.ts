/**
 * useSettingsOverrideForm 단위 테스트.
 *
 * 이 훅이 지키는 계약 중 **하나만 틀려도 조용한 데이터 사고**가 되는 것이 fetch-once 다:
 * 재조회가 `original` 을 서버 값으로 다시 시드하면, 사용자가 입력한 진짜 비밀번호가 담긴
 * `form` 과 마스크(`****3f2a`)로 갱신된 `original` 이 갈라져 저장 대상 판정
 * (`form[key] === original[key]` → 제외)이 무너진다. 그래서 호출 횟수만이 아니라
 * **`original` 이 첫 응답 그대로인지**까지 단언한다 — 횟수만 보면 가드 없이도 통과한다.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { settingsApi } from '../api/settings';
import type { ResolvedSettingResponse } from '../types/settings';
import { useSettingsOverrideForm } from './useSettingsOverrideForm';

vi.mock('../api/settings', () => ({
  settingsApi: {
    getByPrefix: vi.fn(),
    update: vi.fn(),
  },
}));

// 토스트는 이 훅의 계약이 아니다 — jsdom 에서 sonner 가 DOM 을 건드리지 않게 막는다.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

type DemoForm = {
  'demo.host': string;
  'demo.password': string;
};

// 모듈 레벨 상수 — 훅 계약이 요구한다(인라인 객체 금지).
const DEMO_DEFAULTS: DemoForm = { 'demo.host': '', 'demo.password': '' };

// 플래그는 **이름 있는 인자**로 받는다. 위치 불리언(`row(k, v, false, false)`)은 호출부에서
// 어느 쪽이 overridden 이고 어느 쪽이 tenantEditable 인지 읽을 수 없고, 두 값을 맞바꿔 써도
// 타입이 통과한다 — 이 훅의 계약이 정확히 그 두 플래그의 해석이므로 값싸게 틀릴 자리를 없앤다.
const row = (
  key: string,
  value: string | null,
  { overridden = false, tenantEditable = true }: { overridden?: boolean; tenantEditable?: boolean } = {},
): ResolvedSettingResponse => ({
  key,
  value,
  description: null,
  updatedAt: null,
  overridden,
  tenantEditable,
});

const mockedGet = vi.mocked(settingsApi.getByPrefix);

beforeEach(() => {
  vi.clearAllMocks();
  mockedGet.mockResolvedValue({
    data: [row('demo.host', 'smtp.platform.com'), row('demo.password', '****3f2a')],
  } as never);
});

describe('useSettingsOverrideForm', () => {
  /**
   * <b>StrictMode 안에서 렌더하는 것이 이 테스트의 전부다.</b> 평범한 `renderHook` + `rerender`
   * 로는 이 계약을 증명할 수 없다 — `load` 는 `useCallback([prefix])` 라 참조가 안정적이고,
   * 의존성이 그대로인 `useEffect` 는 재렌더에서 애초에 다시 돌지 않는다. 실제로 가드 두 줄을
   * 지운 변이에서도 그 형태의 테스트는 <b>초록으로 통과했다</b>(공허했다).
   *
   * StrictMode 는 마운트 시 effect 를 실행 → 정리 → 다시 실행한다. 가드가 없으면 두 번째
   * 실행이 재조회를 걸고, 그 응답으로 `original` 이 <b>덮어써진다</b>. 그래서 첫 응답과 이후
   * 응답의 마스크를 다르게 만들어(`mockResolvedValueOnce`) 호출 횟수만이 아니라 값까지
   * 어긋나게 한다 — 횟수 단언 하나만 두면 그것도 절반은 공허하다.
   */
  it('최초 1회만 조회하고, effect 재실행이 있어도 original 을 다시 시드하지 않는다', async () => {
    // 두 번째 이후의 조회는 다른 마스크를 내려준다 — 재조회가 일어나면 original 이 오염된다.
    mockedGet
      .mockResolvedValueOnce({
        data: [row('demo.host', 'smtp.platform.com'), row('demo.password', '****3f2a')],
      } as never)
      .mockResolvedValue({
        data: [row('demo.host', 'smtp.platform.com'), row('demo.password', '****ffff')],
      } as never);

    const { result, rerender } = renderHook(
      () => useSettingsOverrideForm<DemoForm>({ prefix: 'demo', defaults: DEMO_DEFAULTS }),
      { wrapper: StrictMode },
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // 사용자가 진짜 비밀번호를 입력한다.
    act(() => result.current.updateField('demo.password', 'real-app-password'));
    rerender();
    rerender();
    // 마운트 시 걸린 조회가 마이크로태스크로 늦게 도착할 수 있으므로 한 틱 흘려보낸다.
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedGet).toHaveBeenCalledTimes(1);
    // 호출 횟수만으로는 부족하다 — 값이 실제로 첫 응답 그대로여야 한다.
    expect(result.current.original['demo.password']).toBe('****3f2a');
    expect(result.current.form['demo.password']).toBe('real-app-password');
  });

  it('바뀐 키만 페이로드에 담고, 마스크가 그대로인 키는 제외한다', async () => {
    const { result } = renderHook(() =>
      useSettingsOverrideForm<DemoForm>({ prefix: 'demo', defaults: DEMO_DEFAULTS }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.updateField('demo.host', 'smtp.ourcompany.com'));
    const { payload, droppedChangedKeys } = result.current.buildChangedPayload();

    expect(Object.keys(payload)).toEqual(['demo.host']);
    expect(payload['demo.host']).toBe('smtp.ourcompany.com');
    // 손대지 않은 비밀번호 마스크는 절대 실리지 않는다.
    expect(payload).not.toHaveProperty('demo.password');
    expect(droppedChangedKeys).toEqual([]);
  });

  it('비운 키는 페이로드가 아니라 거부 목록으로 간다', async () => {
    const { result } = renderHook(() =>
      useSettingsOverrideForm<DemoForm>({ prefix: 'demo', defaults: DEMO_DEFAULTS }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateField('demo.host', '');
      // 양성 대조군: 값이 있는 편집은 실제로 실린다 — 없으면 "아무것도 안 실린다"로도 통과한다.
      result.current.updateField('demo.password', 'new-value');
    });
    const { payload, droppedChangedKeys } = result.current.buildChangedPayload();

    expect(payload).toEqual({ 'demo.password': 'new-value' });
    expect(droppedChangedKeys).toEqual(['demo.host']);
    expect(result.current.hasChanges).toBe(true);
  });

  it('조회 실패는 loadFailed 로 보고만 하고, 무엇을 할지는 호출자가 정한다', async () => {
    mockedGet.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() =>
      useSettingsOverrideForm<DemoForm>({ prefix: 'demo', defaults: DEMO_DEFAULTS }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.loadFailed).toBe(true);
    expect(result.current.form).toEqual(DEMO_DEFAULTS);
  });
});

/** WD-2029 — 편집 충돌 기준(칸별 수정 시각)은 화면 값(original)과 함께만 움직인다. */
describe('useSettingsOverrideForm — 칸별 기준 시각 (WD-2029)', () => {
  const T1 = '2026-12-01T09:00:00.123456';
  const T2 = '2026-12-02T09:00:00.654321';
  const KEYS = ['ai.temperature', 'ai.max_turns'];
  const DEFAULTS = { 'ai.temperature': '', 'ai.max_turns': '' };
  const rows = (temperatureAt: string | null, maxTurnsAt: string | null) => [
    { ...row('ai.temperature', '0.5'), updatedAt: temperatureAt },
    { ...row('ai.max_turns', '10'), updatedAt: maxTurnsAt },
  ];

  async function renderLoaded(data = rows(T1, T1)) {
    mockedGet.mockResolvedValueOnce({ data } as never);
    const view = renderHook(() => useSettingsOverrideForm({ prefix: 'ai', defaults: DEFAULTS }));
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    return view;
  }

  it('메타 재조회는 기준을 옮기지 않는다', async () => {
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue({ data: rows(T2, T2) } as never);
    await act(async () => {
      await result.current.refreshMeta();
    });
    expect(result.current.baselineOf(['ai.temperature'])).toEqual({ 'ai.temperature': T1 });
  });

  it('commitSaved 는 보낸 칸의 기준만 옮긴다', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.updateField('ai.max_turns', '20'));
    act(() => result.current.commitSaved(rows(T2, T2), ['ai.max_turns']));
    expect(result.current.baselineOf(KEYS)).toEqual({ 'ai.temperature': T1, 'ai.max_turns': T2 });
    expect(result.current.hasChanges).toBe(false);
  });

  // 묶음 저장 뒤의 PUT /settings 는 모델을 보내지 않는데 응답에는 모델 행도 온다 — 그사이 남이 바꾼 시각을 가져오면 안 된다.
  it('화면 값이 달라도 보내지 않은 칸의 기준은 옮기지 않는다', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.updateField('ai.temperature', '0.7'));
    act(() => result.current.updateField('ai.max_turns', '20'));
    act(() => result.current.commitSaved(rows(T2, T2), ['ai.max_turns']));
    expect(result.current.baselineOf(KEYS)).toEqual({ 'ai.temperature': T1, 'ai.max_turns': T2 });
  });

  it('본문 없는 저장 응답이면 기준을 그대로 둔다', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.updateField('ai.max_turns', '20'));
    act(() => result.current.commitSaved('' as never, ['ai.max_turns']));
    expect(result.current.baselineOf(KEYS)).toEqual({ 'ai.temperature': T1, 'ai.max_turns': T1 });
    expect(result.current.hasChanges).toBe(false);
  });

  it('저장한 적 없는 칸의 기준은 null', async () => {
    const { result } = await renderLoaded([{ ...row('ai.temperature', '1.0'), updatedAt: null }]);
    expect(result.current.baselineOf(KEYS)).toEqual({ 'ai.temperature': null, 'ai.max_turns': null });
  });

  it('prepareReload 를 반영하면 기준도 새 시각이다', async () => {
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValueOnce({ data: rows(T2, T2) } as never);
    await act(async () => {
      (await result.current.prepareReload())();
    });
    expect(result.current.baselineOf(KEYS)).toEqual({ 'ai.temperature': T2, 'ai.max_turns': T2 });
  });

  it('commitSavedKey 에 시각을 주면 그 칸 기준이 바뀌고, 안 주면 그대로다', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.commitSavedKey('ai.max_turns', '20', T2));
    act(() => result.current.commitSavedKey('ai.temperature', '0.7'));
    expect(result.current.baselineOf(KEYS)).toEqual({ 'ai.temperature': T1, 'ai.max_turns': T2 });
  });
});
