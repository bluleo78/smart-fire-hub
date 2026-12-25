/**
 * useAiClassifyForm 단위 테스트(#707).
 *
 * 이 훅이 소유한 "탭이 폼을 펼칠지(`editing`)"와 "모델 오류 문구(`modelError`)"의 수명이
 * 틀리면 사용자가 화면을 <b>오해</b>한다 — 분류 전용 설정이 실제로 저장됐는데 "AI 에이전트
 * 설정을 사용 중입니다." 배너가 뜨거나, 모델을 비운 채 유형을 바꿨는데 옛 오류가 남는다.
 * 두 결정만 여기서 고정한다(자격증명 상태 기계 자체는 `useAiCredentialForm.test.ts`).
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiClassifyCredentialApi } from '../api/settings';
import type { AiClassifyCredentialResponse } from '../types/settings';
import { CLASSIFY_MODEL_REQUIRED, useAiClassifyForm } from './useAiClassifyForm';

vi.mock('../api/settings', () => ({
  // 분류 엔드포인트만 쓴다. `settingsApi` 도 최소로 둔다 — `useAiCredentialForm` 의 기본
  // 엔드포인트 상수가 이 모듈을 참조하기 때문(호출은 하지 않는다).
  aiClassifyCredentialApi: {
    get: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    probe: vi.fn(),
  },
  settingsApi: {
    getAiCredential: vi.fn(),
    putAiCredential: vi.fn(),
    probeAiCredential: vi.fn(),
  },
}));

// 토스트는 이 훅의 계약이 아니다 — jsdom 에서 sonner 가 DOM 을 건드리지 않게 막는다.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const mockedGet = vi.mocked(aiClassifyCredentialApi.get);
const mockedPut = vi.mocked(aiClassifyCredentialApi.put);
const mockedDelete = vi.mocked(aiClassifyCredentialApi.delete);

/** GET 응답 픽스처. 기본값은 "분류 전용 설정이 없는 테넌트"다. */
function makeResponse(overrides: Partial<AiClassifyCredentialResponse> = {}): AiClassifyCredentialResponse {
  return {
    agentType: 'sdk',
    payload: {},
    secretFieldNames: [],
    configured: false,
    model: '',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGet.mockResolvedValue({ data: makeResponse() } as never);
  mockedPut.mockResolvedValue({} as never);
});

/** 탭을 열고(=조회 시작) 최초 조회가 끝날 때까지 기다린다. */
async function renderActivated() {
  const view = renderHook(() => useAiClassifyForm());
  act(() => view.result.current.activate());
  await waitFor(() => expect(view.result.current.cred.isLoading).toBe(false));
  return view;
}

describe('useAiClassifyForm', () => {
  /**
   * <b>변종: 저장 성공 시 `setEditingUnconfigured(false)` 를 그대로 둔다.</b> 그러면 저장 뒤
   * 재조회가 실패했을 때 `configured` 가 아직 false 라 폼이 접히고, 분류 전용 설정이 실제로
   * 쓰였는데도 "AI 에이전트 설정을 사용 중입니다." 배너가 뜬다.
   */
  it('저장은 성공하고 재조회가 실패해도 폼이 접히지 않는다(채팅 설정 사용 중 배너 금지)', async () => {
    const view = await renderActivated();
    act(() => view.result.current.startEditing());
    act(() => view.result.current.setModel('claude-sonnet-5'));

    // 저장 직후의 재조회만 실패시킨다.
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    let saved: boolean | undefined;
    await act(async () => {
      saved = await view.result.current.save();
    });

    expect(saved).toBe(true);
    expect(mockedPut).toHaveBeenCalledOnce();
    // "썼지만 다시 못 읽었다" 분기에 실제로 들어왔는지 고정한다.
    expect(view.result.current.cred.configured).toBe(false);
    expect(view.result.current.cred.staleNotice).not.toBeNull();
    // 그래도 폼은 펼친 채여야 한다 — 미설정 배너를 그리면 거짓말이다.
    expect(view.result.current.editing).toBe(true);
  });

  /**
   * <b>변종: `cancelEditing` 이 staleNotice 를 보지 않고 항상 접는다.</b> 그러면 저장 후 재조회가
   * 실패한 화면에서 "취소"를 누른 사용자가 위 테스트가 막아 둔 바로 그 거짓 배너를 보게 된다 —
   * 분류 전용 설정이 저장돼 쓰이는 중인데 "AI 에이전트 설정을 사용 중입니다."
   */
  it('저장 후 재조회 실패 상태에서는 cancelEditing 이 폼을 접지도 입력을 되돌리지도 않는다', async () => {
    const view = await renderActivated();
    act(() => view.result.current.startEditing());
    act(() => view.result.current.setModel('claude-sonnet-5'));

    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      await view.result.current.save();
    });
    expect(view.result.current.cred.staleNotice).not.toBeNull();

    act(() => view.result.current.cancelEditing());

    expect(view.result.current.editing).toBe(true);
    // 방금 저장한 값이 화면에 그대로 남아야 한다 — savedModel('') 로 되돌리면 저장된 설정을 지운
    // 것처럼 보인다.
    expect(view.result.current.model).toBe('claude-sonnet-5');
    expect(view.result.current.cred.staleNotice).not.toBeNull();
  });

  /** 평소(저장 전) 취소는 그대로 접고 입력을 버린다 — 위 가드가 기능을 통째로 죽이지 않았는지. */
  it('저장하지 않은 편집에서는 cancelEditing 이 폼을 접고 입력을 버린다', async () => {
    const view = await renderActivated();
    act(() => view.result.current.startEditing());
    act(() => view.result.current.setModel('claude-sonnet-5'));
    expect(view.result.current.editing).toBe(true);

    act(() => view.result.current.cancelEditing());

    expect(view.result.current.editing).toBe(false);
    expect(view.result.current.model).toBe('');
  });

  /** 재조회가 성공하면 서버 `configured` 가 폼을 계속 펼친다(위 수정의 부작용 없음 확인). */
  it('저장 후 재조회가 성공하면 서버 configured 로 폼이 유지된다', async () => {
    const view = await renderActivated();
    act(() => view.result.current.startEditing());
    act(() => view.result.current.setModel('claude-sonnet-5'));

    mockedGet.mockResolvedValueOnce({
      data: makeResponse({ configured: true, model: 'claude-sonnet-5' }),
    } as never);
    await act(async () => {
      await view.result.current.save();
    });

    expect(view.result.current.cred.configured).toBe(true);
    expect(view.result.current.editing).toBe(true);
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  /**
   * <b>변종: `setAgentType` 이 모델만 비우고 `modelError` 를 남긴다.</b> 유형을 바꾸면 모델
   * 입력 자체가 사라지는데 "분류 모델을 선택하세요" 오류만 남아 떠 있다.
   */
  it('에이전트 유형을 바꾸면 모델과 함께 모델 오류도 사라진다', async () => {
    const view = await renderActivated();
    act(() => view.result.current.startEditing());

    // 모델 공백으로 저장 → 화면이 먼저 막고 오류를 세운다.
    let saved: boolean | undefined;
    await act(async () => {
      saved = await view.result.current.save();
    });
    expect(saved).toBe(false);
    expect(mockedPut).not.toHaveBeenCalled();
    expect(view.result.current.modelError).toBe(CLASSIFY_MODEL_REQUIRED);

    act(() => view.result.current.cred.setAgentType('opencode'));

    expect(view.result.current.model).toBe('');
    expect(view.result.current.modelError).toBeNull();
  });

  /**
   * #724 — <b>변종: 저장된 유형으로 돌아올 때도 모델을 비운다(옛 동작).</b> 유형을 눌러 보기만
   * 했는데 저장된 모델이 사라지고 폼이 dirty 로 남는다. opencode 로 고정한 이유: base 의
   * setAgentType 이 payload(공급자·기본 URL)도 비우므로, <b>모델만 복원하는 변종</b>도
   * `hasUnsavedInput` 단언에서 걸린다.
   */
  it('저장된 유형으로 돌아오면 저장된 모델·payload 가 복원되고 dirty 가 풀린다', async () => {
    const payload = { providerId: 'openai', baseURL: 'https://gw.example/v1' };
    mockedGet.mockResolvedValue({
      data: makeResponse({
        agentType: 'opencode',
        payload,
        secretFieldNames: ['apiKey'],
        configured: true,
        model: 'openai/gpt-4o-mini',
      }),
    } as never);
    const view = await renderActivated();
    expect(view.result.current.hasUnsavedInput).toBe(false);

    // 다른 유형으로 가면 모델을 비운다(의도된 동작 — 유형마다 모델 형식이 다르다).
    act(() => view.result.current.cred.setAgentType('sdk'));
    expect(view.result.current.model).toBe('');
    expect(view.result.current.hasUnsavedInput).toBe(true);

    act(() => view.result.current.cred.setAgentType('opencode'));

    expect(view.result.current.model).toBe('openai/gpt-4o-mini');
    expect(view.result.current.cred.payload).toEqual(payload);
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  /**
   * #724 — <b>변종: revert 가 cancelEditing 을 그대로 부른다 / 모델을 안 되돌린다.</b> 되돌리기는
   * 유형·비밀 입력·모델을 저장값으로 돌리되 폼은 펼쳐 둔다. 서버는 건드리지 않는다.
   */
  it('revert 는 유형·비밀 입력·모델을 저장값으로 되돌리고 서버를 부르지 않는다', async () => {
    mockedGet.mockResolvedValue({
      data: makeResponse({ configured: true, secretFieldNames: ['oauthToken'], model: 'claude-haiku-4-5' }),
    } as never);
    const view = await renderActivated();
    const getsBefore = mockedGet.mock.calls.length;

    act(() => view.result.current.cred.setAgentType('cli-api'));
    act(() => view.result.current.cred.setSecretInput('apiKey', 'sk-ant-api03-discard'));
    act(() => view.result.current.setModel('claude-sonnet-5'));
    expect(view.result.current.hasUnsavedInput).toBe(true);

    act(() => view.result.current.revert());

    expect(view.result.current.cred.agentType).toBe('sdk');
    expect(view.result.current.cred.secretInputs).toEqual({});
    expect(view.result.current.model).toBe('claude-haiku-4-5');
    expect(view.result.current.hasUnsavedInput).toBe(false);
    expect(view.result.current.editing).toBe(true);
    expect(mockedGet.mock.calls.length).toBe(getsBefore);
    expect(mockedPut).not.toHaveBeenCalled();
  });

  /**
   * #724 — <b>변종: 재조회 실패 상태 가드를 뺀다.</b> 그때의 savedModel 은 저장 전 값이라, revert 나
   * "저장된 유형으로 복귀"가 그 값을 되살리면 방금 저장한 모델이 화면에서 옛 모델로 바뀐다.
   */
  it('저장 후 재조회 실패 상태에서는 revert 도 유형 복귀도 저장 전 모델을 되살리지 않는다', async () => {
    mockedGet.mockResolvedValue({
      data: makeResponse({ configured: true, secretFieldNames: ['oauthToken'], model: 'claude-haiku-4-5' }),
    } as never);
    const view = await renderActivated();
    act(() => view.result.current.setModel('claude-sonnet-5'));
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      await view.result.current.save();
    });
    expect(view.result.current.cred.staleNotice).not.toBeNull();

    act(() => view.result.current.revert());
    expect(view.result.current.model).toBe('claude-sonnet-5');

    act(() => view.result.current.cred.setAgentType('cli-api'));
    act(() => view.result.current.cred.setAgentType('sdk'));
    expect(view.result.current.model).toBe('');
  });
});

describe('useAiClassifyForm — 편집 충돌 (WD-2011)', () => {
  const T1 = { 'ai.classify_credential': '2026-12-01T09:00:00.123456', 'ai.classify_model': '2026-12-01T09:00:00.654321' };
  const conflictError = () =>
    Object.assign(new Error('conflict'), {
      isAxiosError: true,
      response: { status: 409, data: { code: 'EDIT_CONFLICT', message: '충돌' } },
    });
  const configured = () =>
    mockedGet.mockResolvedValue({
      data: makeResponse({ configured: true, model: 'claude-haiku-4-5', updatedAtByKey: T1 }),
    } as never);

  it('해제도 기준을 보내고, 409 면 해제 충돌 창을 열며 「그래도 해제」는 기준 없이 지운다', async () => {
    configured();
    mockedDelete.mockRejectedValueOnce(conflictError()).mockResolvedValue({} as never);
    const view = await renderActivated();

    await act(() => view.result.current.clear());
    expect(mockedDelete).toHaveBeenLastCalledWith(T1);
    expect(view.result.current.cred.conflictOpen).toBe(true);
    expect(view.result.current.cred.conflictAction).toBe('clear');

    mockedGet.mockResolvedValue({ data: makeResponse({ updatedAtByKey: {} }) } as never);
    await act(() => view.result.current.handleConflictOverwrite());
    expect(mockedDelete).toHaveBeenLastCalledWith(undefined);
    expect(view.result.current.cred.conflictOpen).toBe(false);
    expect(view.result.current.editing).toBe(false);
  });

  it('저장 충돌의 덮어쓰기는 기준 없이 모델을 실어 저장한다', async () => {
    configured();
    mockedPut.mockRejectedValueOnce(conflictError()).mockResolvedValue({ data: { updatedAtByKey: T1 } } as never);
    const view = await renderActivated();
    act(() => view.result.current.setModel('claude-sonnet-5'));
    await act(() => view.result.current.save());
    expect(view.result.current.cred.conflictAction).toBe('save');

    await act(() => view.result.current.handleConflictOverwrite());

    expect(mockedPut.mock.calls[1][0]).not.toHaveProperty('expectedUpdatedAt');
    expect(mockedPut.mock.calls[1][0].model).toBe('claude-sonnet-5');
    expect(view.result.current.cred.conflictOpen).toBe(false);
  });

  it('저장 응답을 기다리는 동안 모델을 고치면 409 에 덮어쓰기를 권하지 않는다', async () => {
    configured();
    const view = await renderActivated();
    act(() => view.result.current.setModel('claude-sonnet-5'));
    let reject!: (error: unknown) => void;
    mockedPut.mockReturnValueOnce(new Promise((_resolve, fail) => (reject = fail)) as never);
    let saving!: Promise<boolean>;
    act(() => {
      saving = view.result.current.save();
    });
    act(() => view.result.current.setModel('claude-opus-4-8'));
    await act(async () => {
      reject(conflictError());
      await saving;
    });
    expect(view.result.current.cred.conflictOpen).toBe(false);
    expect(view.result.current.model).toBe('claude-opus-4-8');
  });

  it('「그래도 해제」 뒤 다시 읽기가 성공하면 낡음 안내를 지운다', async () => {
    configured();
    mockedPut.mockResolvedValue({ data: { updatedAtByKey: T1 } } as never);
    mockedDelete.mockRejectedValueOnce(conflictError()).mockResolvedValue({} as never);
    const view = await renderActivated();
    act(() => view.result.current.setModel('claude-sonnet-5'));
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(() => view.result.current.save());
    expect(view.result.current.cred.staleNotice).not.toBeNull();

    await act(() => view.result.current.clear());
    mockedGet.mockResolvedValue({ data: makeResponse({ updatedAtByKey: {} }) } as never);
    await act(() => view.result.current.handleConflictOverwrite());

    expect(view.result.current.cred.staleNotice).toBeNull();
  });
});

/** 최종 리뷰(WD-2011) — 분류를 덮어썼는데 저장돼 있던 키가 사라진 경우(남이 해제하거나 유형을 바꿈). */
describe('useAiClassifyForm — 저장 뒤 사라진 비밀 알림 (WD-2011)', () => {
  const opencode = (secretFieldNames: string[]) =>
    makeResponse({
      agentType: 'opencode',
      payload: { providerId: 'openai', baseURL: 'https://x.example/v1' },
      configured: true,
      model: 'openai/gpt-4o',
      secretFieldNames,
    });

  it.each([
    ['키가 사라지면 알린다', ['apiKey'], [], '저장된 API 키가 없습니다 — 다시 입력해 저장하세요'],
    ['키가 남아 있으면 알리지 않는다', ['apiKey'], ['apiKey'], null],
    ['원래 키가 없으면 알리지 않는다', [], [], null],
  ])('%s', async (_name, before, after, notice) => {
    mockedGet.mockResolvedValue({ data: opencode(before) } as never);
    const view = await renderActivated();
    act(() => view.result.current.setModel('openai/gpt-4.1'));
    mockedGet.mockResolvedValue({ data: opencode(after) } as never);
    await act(() => view.result.current.handleConflictOverwrite());
    expect(view.result.current.cred.secretNotice).toBe(notice);
  });
});

/** 저장 응답을 기다리는 동안 고친 입력은 저장 성공 뒤 재조회에 지워지지 않는다. */
describe('useAiClassifyForm — 저장 중 고친 입력 (WD-2034)', () => {
  const sdk = (model: string) => makeResponse({ configured: true, secretFieldNames: ['oauthToken'], model });

  type Edits = ((form: ReturnType<typeof useAiClassifyForm>) => void)[];

  /** 저장을 누르고, PUT 을 붙잡아 둔 채 `edits` 를 차례로(하나가 렌더 하나) 한 뒤 응답을 준다. `error` 를 주면 저장이 실패한다. */
  async function saveHeld(view: Awaited<ReturnType<typeof renderActivated>>, edits: Edits, error?: Error) {
    let settle!: () => void;
    mockedPut.mockReturnValueOnce(
      new Promise((resolve, reject) => (settle = () => (error ? reject(error) : resolve({ data: {} })))) as never,
    );
    let saving!: Promise<boolean>;
    act(() => {
      saving = view.result.current.save();
    });
    edits.forEach((change) => act(() => change(view.result.current)));
    await act(async () => {
      settle();
      await saving;
    });
  }

  /** 모델을 claude-sonnet-5 로 바꿔 저장하고, PUT 응답을 붙잡아 둔 채 `edits` 를 차례로 한 뒤 응답을 흘려 보낸다. */
  async function saveWhileEditing(...edits: Edits) {
    mockedGet.mockResolvedValue({ data: sdk('claude-haiku-4-5') } as never);
    const view = await renderActivated();
    act(() => view.result.current.setModel('claude-sonnet-5'));
    mockedGet.mockResolvedValue({ data: sdk('claude-sonnet-5') } as never);
    await saveHeld(view, edits);
    return view;
  }

  it('저장 중 고친 모델이 남고 저장되지 않은 변경으로 보인다', async () => {
    const view = await saveWhileEditing((form) => form.setModel('claude-opus-4-8'));
    expect(view.result.current.model).toBe('claude-opus-4-8');
    expect(view.result.current.hasUnsavedInput).toBe(true);

    // 되돌리기의 기준은 방금 저장한 모델이다.
    act(() => view.result.current.revert());
    expect(view.result.current.model).toBe('claude-sonnet-5');
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  it('저장 중 키만 고치면 모델은 저장한 값이고 키가 남는다', async () => {
    const view = await saveWhileEditing((form) => form.cred.setSecretInput('oauthToken', 'sk-ant-oat01-new'));
    expect(view.result.current.model).toBe('claude-sonnet-5');
    expect(view.result.current.cred.secretInputs).toEqual({ oauthToken: 'sk-ant-oat01-new' });
    expect(view.result.current.hasUnsavedInput).toBe(true);
  });

  it('저장 중 모델을 비워 생긴 상태도 지우지 않는다', async () => {
    const view = await saveWhileEditing((form) => form.setModel(''));
    expect(view.result.current.model).toBe('');
    expect(view.result.current.hasUnsavedInput).toBe(true);
  });

  it('저장 중 고친 뒤 다시 저장하면 새 모델이 가고 변경이 없어진다', async () => {
    const view = await saveWhileEditing((form) => form.setModel('claude-opus-4-8'));
    mockedGet.mockResolvedValue({ data: sdk('claude-opus-4-8') } as never);
    await act(() => view.result.current.save());

    expect(mockedPut.mock.calls[1][0].model).toBe('claude-opus-4-8');
    expect(view.result.current.model).toBe('claude-opus-4-8');
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  // 누른 때의 모델은 저장 중에만 담는다 — 남으면 뒤의 「다시 불러오기」가 고친 모델을 버리지 못한다.
  it('저장이 끝난 뒤 고친 모델은 「다시 불러오기」가 서버 값으로 바꾼다', async () => {
    const view = await saveWhileEditing(() => {});
    act(() => view.result.current.setModel('claude-opus-4-8'));
    await act(() => view.result.current.handleConflictReload());

    expect(view.result.current.model).toBe('claude-sonnet-5');
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  it('재조회를 기다리는 동안 유형을 바꿨다 돌아오면 방금 저장한 모델이 복원된다', async () => {
    mockedGet.mockResolvedValue({ data: sdk('claude-haiku-4-5') } as never);
    const view = await renderActivated();
    act(() => view.result.current.setModel('claude-sonnet-5'));
    let resolve!: (value: unknown) => void;
    mockedGet.mockReturnValueOnce(new Promise((done) => (resolve = done)) as never);
    let saving!: Promise<boolean>;
    await act(async () => {
      saving = view.result.current.save();
    });
    act(() => view.result.current.cred.setAgentType('cli-api'));
    act(() => view.result.current.cred.setAgentType('sdk'));
    await act(async () => {
      resolve({ data: sdk('claude-sonnet-5') });
      await saving;
    });

    expect(view.result.current.model).toBe('claude-sonnet-5');
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  it('PUT 을 기다리는 동안 유형을 바꿨다 돌아오면 저장 전이 아니라 보낸 모델이 복원된다', async () => {
    const view = await saveWhileEditing((form) => {
      form.cred.setAgentType('cli-api');
    }, (form) => form.cred.setAgentType('sdk'));

    expect(view.result.current.model).toBe('claude-sonnet-5');
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  /** opencode 주소 A 를 B 로 바꿔 저장하고, 응답 전에 `edits` 를 한 뒤 `latest` 를 다시 읽는다. */
  async function saveOpencodeWhileEditing(
    latest: AiClassifyCredentialResponse,
    ...edits: Edits
  ) {
    mockedGet.mockResolvedValue({ data: opencode('https://a.example/v1', 'openai/old') } as never);
    const view = await renderActivated();
    act(() => view.result.current.cred.setPayloadField('baseURL', 'https://b.example/v1'));
    act(() => view.result.current.setModel('openai/new'));
    mockedGet.mockResolvedValue({ data: latest } as never);
    await saveHeld(view, edits);
    return view;
  }
  const opencode = (baseURL: string, model: string) =>
    makeResponse({
      agentType: 'opencode',
      configured: true,
      payload: { providerId: 'openai', baseURL },
      secretFieldNames: ['apiKey'],
      model,
    });

  it('PUT 을 기다리는 동안 유형을 바꿨다 돌아오면 보낸 주소도 복원된다', async () => {
    const view = await saveOpencodeWhileEditing(
      opencode('https://b.example/v1', 'openai/new'),
      (form) => form.cred.setAgentType('sdk'),
      (form) => form.cred.setAgentType('opencode'),
      (form) => form.cred.setSecretInput('apiKey', 'sk-new'),
    );

    expect(view.result.current.cred.payload.baseURL).toBe('https://b.example/v1');
    expect(view.result.current.cred.secretInputs).toEqual({ apiKey: 'sk-new' });
    expect(view.result.current.model).toBe('openai/new');
  });

  it('저장 중 고친 주소가 남이 저장한 주소와 같으면 모델은 서버 것을 받는다', async () => {
    const view = await saveOpencodeWhileEditing(opencode('https://c.example/v1', 'openai/theirs'), (form) =>
      form.cred.setPayloadField('baseURL', 'https://c.example/v1'),
    );

    expect(view.result.current.model).toBe('openai/theirs');
    expect(view.result.current.hasUnsavedInput).toBe(false);
  });

  it('저장 중 모델만 고쳤는데 그사이 남이 다른 주소로 저장했으면 주소도 내 것을 남긴다', async () => {
    const view = await saveOpencodeWhileEditing(opencode('https://c.example/v1', 'other/theirs'), (form) =>
      form.setModel('openai/newer'),
    );

    expect(view.result.current.model).toBe('openai/newer');
    expect(view.result.current.cred.payload.baseURL).toBe('https://b.example/v1');
  });

  it('PUT 을 기다리는 동안 유형을 바꿨다 돌아온 뒤 저장이 실패하면 보낸 키가 남아 있다', async () => {
    mockedGet.mockResolvedValue({ data: opencode('https://a.example/v1', 'openai/old') } as never);
    const view = await renderActivated();
    act(() => view.result.current.cred.setPayloadField('baseURL', 'https://b.example/v1'));
    act(() => view.result.current.cred.setSecretInput('apiKey', 'sk-b'));
    await saveHeld(
      view,
      [(form) => form.cred.setAgentType('sdk'), (form) => form.cred.setAgentType('opencode')],
      new Error('network'),
    );

    expect(view.result.current.cred.payload.baseURL).toBe('https://b.example/v1');
    expect(view.result.current.cred.secretInputs).toEqual({ apiKey: 'sk-b' });
  });

  it.each([
    ['다른 유형', sdk('claude-haiku-4-5')],
    ['다른 주소', opencode('https://c.example/v1', 'other/theirs')],
  ])('저장 중 키를 고쳤는데 그사이 남이 %s(으)로 저장했으면 모델도 내 것을 남긴다', async (_name, latest) => {
    const view = await saveOpencodeWhileEditing(latest, (form) => form.cred.setSecretInput('apiKey', 'sk-new'));

    expect(view.result.current.cred.agentType).toBe('opencode');
    expect(view.result.current.cred.payload.baseURL).toBe('https://b.example/v1');
    expect(view.result.current.model).toBe('openai/new');
    expect(view.result.current.hasUnsavedInput).toBe(true);
  });
});
