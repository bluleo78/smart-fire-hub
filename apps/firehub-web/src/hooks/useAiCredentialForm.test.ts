/**
 * useAiCredentialForm 단위 테스트.
 *
 * 이 훅이 지키는 계약 중 하나라도 틀리면 실제 사고로 이어진다 — "빈 비밀 입력을 보내지 않는다"
 * (건드리지 않은 비밀이 삭제됨), "canLoadModels 의 저장된 키 절반"(400 이 나는 버튼을 활성으로
 * 보여줌), "유형 전환 시 payload/secret 초기화"(다른 유형의 비밀이 새 유형 필드로 새어나감)가
 * 전부 여기 있다. 모든 테스트는 실제 훅(`useAiCredentialForm`)을 호출한다 — 로직을 훅 밖에
 * 재구현해 그것을 검증하지 않는다.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { settingsApi } from '../api/settings';
import { KEPT_SECRET_TARGET_NOTICE } from '../lib/ai-credential-screen';
import { STALE_CONFLICT_MESSAGE } from '../lib/api-error';
import type { AiCredentialResponse } from '../types/settings';
import { useAiCredentialForm } from './useAiCredentialForm';

vi.mock('../api/settings', () => ({
  settingsApi: {
    getAiCredential: vi.fn(),
    putAiCredential: vi.fn(),
    probeAiCredential: vi.fn(),
  },
}));

// 토스트는 이 훅의 계약이 아니다 — jsdom 에서 sonner 가 DOM 을 건드리지 않게 막는다.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const mockedGet = vi.mocked(settingsApi.getAiCredential);
const mockedPut = vi.mocked(settingsApi.putAiCredential);
const mockedProbe = vi.mocked(settingsApi.probeAiCredential);

/** GET 응답 픽스처 빌더. 필드별 기본값은 "테넌트가 opencode 를 직접 설정해 둔 상태"다. */
function makeResponse(overrides: Partial<AiCredentialResponse> = {}): AiCredentialResponse {
  return {
    agentType: 'opencode',
    payload: { providerId: 'openai', baseURL: 'https://x.example/v1', reasoningEffort: 'medium' },
    secretFieldNames: [],
    configured: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGet.mockResolvedValue({ data: makeResponse() } as never);
  mockedPut.mockResolvedValue({} as never);
  mockedProbe.mockResolvedValue({ data: { ok: true, models: ['gpt-4o'], message: null } } as never);
});

/** 초기 GET 이 끝날 때까지 기다린다 — 이후에 폼을 조작해야 `load()` 의 시딩이 조작값을 덮지 않는다. */
async function renderLoaded() {
  const view = renderHook(() => useAiCredentialForm());
  await waitFor(() => expect(view.result.current.isLoading).toBe(false));
  return view;
}

describe('useAiCredentialForm', () => {
  it('configured 는 서버 응답을 그대로 반영한다', async () => {
    const configuredView = await renderLoaded(); // 기본 픽스처: configured true
    expect(configuredView.result.current.configured).toBe(true);
    configuredView.unmount();

    mockedGet.mockResolvedValue({
      data: makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames: [], configured: false }),
    } as never);
    const { result } = await renderLoaded();
    expect(result.current.configured).toBe(false);
    expect(result.current.agentType).toBe('sdk');
  });

  it('로드 실패 시 configured 는 초기값(false)이지만 loadFailed 로 "모름"을 구분할 수 있다', async () => {
    // 화면은 loadFailed 일 때 미설정 안내를 그리지 않는다 — 그 판단 근거가 이 두 값의 조합이다.
    mockedGet.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useAiCredentialForm());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.configured).toBe(false);
    expect(result.current.loadFailed).toBe(true);
  });

  it('비밀 입력을 건드리지 않으면 secret 에 싣지 않는다', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPayloadField('baseURL', 'https://y.example/v1'));
    await act(() => result.current.save());
    expect(mockedPut).toHaveBeenCalledTimes(1);
    expect(mockedPut.mock.calls[0][0].secret).toEqual({});
  });

  it('빈 문자열로 지운 비밀도, 건드리지 않은 비밀도 PUT 에는 똑같이 빠진다 — 빈 문자열 값은 절대 안 싣는다', async () => {
    // 이 훅은 필드 단위 "삭제" 제스처를 제공하지 않는다(위 useAiCredentialForm.ts 의 해당 분기
    // 주석 참고) — 빈 값은 "생략"과 같은 결과여야 한다. 리뷰어의 뮤턴트(`typed !== undefined`)는
    // "타이핑했다가 지운 값"과 "아예 안 건드린 값"을 구분해 전자를 `''`(서버 계약상 삭제)로
    // 실어 보낸다 — 기본 URL 만 고치고 저장해도 저장된 API 키가 조용히 사라지는 경로다.
    mockedGet.mockResolvedValue({
      data: makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames: ['oauthToken', 'apiKey'] }),
    } as never);
    const { result } = await renderLoaded();

    // apiKey: 타이핑했다가 다시 지운다("삭제하려는 것처럼 보이는" 제스처).
    act(() => result.current.setSecretInput('apiKey', 'sk-typed'));
    act(() => result.current.setSecretInput('apiKey', ''));
    // oauthToken: 아예 건드리지 않는다.

    await act(() => result.current.save());

    const sentSecret = mockedPut.mock.calls[0][0].secret;
    expect(sentSecret).toEqual({}); // '' 값이 실린 키가 하나도 없어야 한다
    expect(sentSecret).not.toHaveProperty('apiKey');
    expect(sentSecret).not.toHaveProperty('oauthToken');
  });

  it('로드 직후 secretFieldNames 가 있어도 secretInputs 는 비어 있다(마스크 시드 금지)', async () => {
    // secretFieldNames 는 "이름"만 준다 — 값 자체를 시드할 원본이 없다. 여기서 플레이스홀더를
    // 채워 넣으면 다음 save() 가 그 플레이스홀더를 진짜 비밀값으로 암호화해 버린다.
    mockedGet.mockResolvedValue({ data: makeResponse({ secretFieldNames: ['apiKey'] }) } as never);
    const { result } = await renderLoaded();
    expect(result.current.secretInputs).toEqual({});
  });

  describe('canLoadModels', () => {
    it('저장된 키가 있으면(같은 유형) 키 입력 없이도 활성이다', async () => {
      mockedGet.mockResolvedValue({ data: makeResponse({ secretFieldNames: ['apiKey'] }) } as never);
      const { result } = await renderLoaded();
      act(() => result.current.setPayloadField('baseURL', 'https://x.example/v1'));
      expect(result.current.canLoadModels).toBe(true);
    });

    it('저장된 키도 타이핑한 키도 없으면 기본 URL 이 있어도 비활성이다', async () => {
      // 느슨해지는 방향의 회귀를 잡는다 — `secretFieldNames.includes('apiKey')` 를 `true` 로
      // 바꿔치기해도(저장된 키가 있는 척) 이 테스트가 없으면 들키지 않는다. 기본 픽스처는
      // secretFieldNames: [] 이고 아무 키도 타이핑하지 않았다.
      const { result } = await renderLoaded();
      expect(result.current.canLoadModels).toBe(false);
    });

    it('저장된 키가 있어도 기본 URL 을 저장된 값과 다르게 고치면 재사용하지 않는다', async () => {
      // 스펙 "프로브" 절: "baseURL 이 저장된 값과 다르면 apiKey 를 요청에 반드시 포함해야
      // 한다." 서버는 이것을 MSG_BASE_URL_MISMATCH → 400 으로 강제한다. 저장된 키가 있고
      // 유형이 맞아도, 기본 URL 만 고친 채 키를 생략하면 그 400 을 그대로 맞는다 — 버튼이
      // 활성인데 누르면 늘 실패하는 막다른 길이다.
      mockedGet.mockResolvedValue({ data: makeResponse({ secretFieldNames: ['apiKey'] }) } as never);
      const { result } = await renderLoaded();
      expect(result.current.canLoadModels).toBe(true); // 고치기 전 sanity check

      act(() => result.current.setPayloadField('baseURL', 'https://different.example/v1'));
      expect(result.current.canLoadModels).toBe(false);
    });

    it('타이핑한 키만 있어도 활성이다(저장된 키가 전혀 없어도)', async () => {
      const { result } = await renderLoaded(); // 기본 픽스처: secretFieldNames: []
      act(() => result.current.setSecretInput('apiKey', 'sk-typed'));
      expect(result.current.canLoadModels).toBe(true);
    });

    it('기본 URL 이 없으면 저장된 키·타이핑한 키가 있어도 비활성이다', async () => {
      mockedGet.mockResolvedValue({
        data: makeResponse({ payload: { providerId: 'openai', baseURL: '', reasoningEffort: '' }, secretFieldNames: ['apiKey'] }),
      } as never);
      const { result } = await renderLoaded();
      expect(result.current.canLoadModels).toBe(false);
    });

    it('유형을 로컬에서 바꾸면 노출되는 secretFieldNames 가 즉시 비워진다', async () => {
      mockedGet.mockResolvedValue({ data: makeResponse({ secretFieldNames: ['apiKey'] }) } as never);
      const { result } = await renderLoaded();
      expect(result.current.secretFieldNames).toEqual(['apiKey']); // 전환 전 sanity check

      act(() => result.current.setAgentType('sdk'));
      expect(result.current.secretFieldNames).toEqual([]);
    });

    it('로컬에서 유형만 바꾸고 아직 저장하지 않았으면 저장된 키를 재사용하지 않는다', async () => {
      // 서버에 저장된 문서는 여전히 opencode 다. sdk 로 전환한 채(아직 저장 안 함) baseURL 을
      // 손으로 다시 채워도(원래 sdk 필드는 아니지만 raw setter 라 막지 않는다), 그 baseURL 로
      // 프로브를 날리면서 opencode 문서의 apiKey 를 재사용하면 안 된다.
      mockedGet.mockResolvedValue({ data: makeResponse({ secretFieldNames: ['apiKey'] }) } as never);
      const { result } = await renderLoaded();
      expect(result.current.canLoadModels).toBe(true); // 스위치 전 sanity check

      act(() => result.current.setAgentType('sdk'));
      act(() => result.current.setPayloadField('baseURL', 'https://x.example/v1'));
      expect(result.current.canLoadModels).toBe(false);
    });
  });

  it('기본 URL 을 고치면 모델 목록이 무효화된다', async () => {
    const { result } = await renderLoaded();
    await act(() => result.current.loadModels());
    expect(result.current.models).not.toBeNull();

    act(() => result.current.setPayloadField('baseURL', 'https://other.example/v1'));
    expect(result.current.models).toBeNull();
  });

  /**
   * #721 — 요청이 도는 동안 목록을 무효화하는 입력이 있으면, 늦게 도착한 옛 요청의 응답은 버린다.
   * 성공·ok:false·HTTP 오류 세 분기를 모두 고정한다(#716 은 실패 분기를 놓쳐 회귀가 났다).
   */
  describe('늦게 도착한 옛 프로브 응답(#721)', () => {
    /** 테스트가 원하는 순간에 풀거나 거절할 수 있는 프로브. */
    function deferProbe() {
      let resolve!: (value: unknown) => void;
      let reject!: (reason: unknown) => void;
      mockedProbe.mockImplementationOnce(
        () =>
          new Promise((res, rej) => {
            resolve = res;
            reject = rej;
          }) as never,
      );
      return {
        resolve: (data: unknown) => resolve({ data }),
        reject: (err: unknown) => reject(err),
      };
    }
    const OK = { ok: true, models: ['a-model-1', 'a-model-2'], message: null };

    it('요청 중 기본 URL 을 바꾸면 늦은 성공 응답으로 models 를 채우지 않는다', async () => {
      const probe = deferProbe();
      const { result } = await renderLoaded();
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.loadModels();
      });
      expect(result.current.isLoadingModels).toBe(true);

      act(() => result.current.setPayloadField('baseURL', 'https://other.example/v1'));
      // 옛 요청은 버려졌다 — 새 URL 로 곧바로 다시 불러올 수 있어야 한다.
      expect(result.current.isLoadingModels).toBe(false);

      await act(async () => {
        probe.resolve(OK);
        await pending;
      });
      expect(result.current.models).toBeNull();
      expect(result.current.modelsError).toBeNull();
    });

    it('요청 중 기본 URL 을 바꾸면 늦은 ok:false 응답을 modelsError 에 붙이지 않는다', async () => {
      const probe = deferProbe();
      const { result } = await renderLoaded();
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.loadModels();
      });
      act(() => result.current.setPayloadField('baseURL', 'https://other.example/v1'));
      await act(async () => {
        probe.resolve({ ok: false, models: [], message: '옛 URL 의 실패' });
        await pending;
      });
      expect(result.current.modelsError).toBeNull();
      expect(result.current.models).toBeNull();
    });

    it('요청 중 기본 URL 을 바꾸면 늦은 HTTP 오류를 modelsError 에 붙이지 않는다', async () => {
      const probe = deferProbe();
      const { result } = await renderLoaded();
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.loadModels();
      });
      act(() => result.current.setPayloadField('baseURL', 'https://other.example/v1'));
      await act(async () => {
        probe.reject(
          Object.assign(new Error('bad request'), {
            isAxiosError: true,
            response: { status: 400, data: { message: '옛 URL 의 실패' } },
          }),
        );
        await pending;
      });
      expect(result.current.modelsError).toBeNull();
    });

    it.each([
      ['유형 전환', (r: { current: ReturnType<typeof useAiCredentialForm> }) => r.current.setAgentType('sdk')],
      ['reset', (r: { current: ReturnType<typeof useAiCredentialForm> }) => r.current.reset()],
    ])('요청 중 %s 이 있으면 늦은 성공 응답을 버린다', async (_name, mutate) => {
      const probe = deferProbe();
      const { result } = await renderLoaded();
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.loadModels();
      });
      act(() => mutate(result));
      await act(async () => {
        probe.resolve(OK);
        await pending;
      });
      expect(result.current.models).toBeNull();
      expect(result.current.isLoadingModels).toBe(false);
    });

    it('요청 중 저장 후 재조회(재시드)가 끝나면 늦은 성공 응답을 버린다', async () => {
      const probe = deferProbe();
      const { result } = await renderLoaded();
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.loadModels();
      });
      await act(() => result.current.save());
      await act(async () => {
        probe.resolve(OK);
        await pending;
      });
      expect(result.current.models).toBeNull();
    });

    it('진행 중에 loadModels 를 또 불러도 프로브는 한 번만 나간다', async () => {
      const probe = deferProbe();
      const { result } = await renderLoaded();
      let first!: Promise<void>;
      act(() => {
        first = result.current.loadModels();
        void result.current.loadModels(); // 같은 틱의 연속 호출(더블 클릭)
      });
      await act(() => result.current.loadModels()); // 렌더 뒤의 재호출
      expect(mockedProbe).toHaveBeenCalledTimes(1);

      await act(async () => {
        probe.resolve(OK);
        await first;
      });
      expect(result.current.models).toEqual(OK.models);
      expect(result.current.isLoadingModels).toBe(false);
    });

    it('버려진 옛 요청이 끝나도, 그 사이 시작된 새 요청의 진행 표시와 결과를 건드리지 않는다', async () => {
      const oldProbe = deferProbe();
      const newProbe = deferProbe();
      const { result } = await renderLoaded();
      let oldPending!: Promise<void>;
      let newPending!: Promise<void>;
      act(() => {
        oldPending = result.current.loadModels();
      });
      act(() => result.current.setPayloadField('baseURL', 'https://other.example/v1'));
      act(() => {
        newPending = result.current.loadModels();
      });
      expect(mockedProbe).toHaveBeenCalledTimes(2);

      // 옛 요청이 실패로 먼저 끝난다 — 새 요청은 아직 돌고 있다.
      await act(async () => {
        oldProbe.resolve({ ok: false, models: [], message: '옛 URL 의 실패' });
        await oldPending;
      });
      expect(result.current.isLoadingModels).toBe(true);
      expect(result.current.modelsError).toBeNull();

      await act(async () => {
        newProbe.resolve({ ok: true, models: ['b-model'], message: null });
        await newPending;
      });
      expect(result.current.models).toEqual(['b-model']);
      expect(result.current.isLoadingModels).toBe(false);
    });
  });

  it('프로브가 4xx(요청 형태 오류)로 응답하면 modelsError 에 서버 메시지를 담는다', async () => {
    // ok:false 는 200 으로 오는 upstream 실패이고, 이것은 별개 경로다 — 요청 형태 자체가
    // 잘못됐을 때(예: 저장된 키가 없는데 secret 생략) HTTP 오류로 온다(설계서 "프로브" 절).
    mockedProbe.mockRejectedValue(
      Object.assign(new Error('bad request'), {
        isAxiosError: true,
        response: { status: 400, data: { message: '저장된 API 키가 없어 secret 을 생략할 수 없습니다.' } },
      }),
    );
    const { result } = await renderLoaded();
    await act(() => result.current.loadModels());
    expect(result.current.models).toBeNull();
    expect(result.current.modelsError).toBe('저장된 API 키가 없어 secret 을 생략할 수 없습니다.');
  });

  it('프로브가 ok:false 로 응답하면 modelsError 에 메시지를 담고 models 는 null 이다', async () => {
    mockedProbe.mockResolvedValue({
      data: { ok: false, models: [], message: '자격증명이 거부되었습니다.' },
    } as never);
    const { result } = await renderLoaded();
    await act(() => result.current.loadModels());
    expect(result.current.models).toBeNull();
    expect(result.current.modelsError).toBe('자격증명이 거부되었습니다.');
  });

  it('유형을 바꾸면 이전 유형의 비밀 입력이 폼에서 지워진다', async () => {
    mockedGet.mockResolvedValue({ data: makeResponse({ agentType: 'sdk', payload: {} }) } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setSecretInput('oauthToken', 'oat'));
    expect(result.current.secretInputs.oauthToken).toBe('oat');

    act(() => result.current.setAgentType('opencode'));
    expect(result.current.secretInputs.oauthToken).toBeUndefined();
  });

  it('유형을 바꾸면 이전 유형의 payload 도 지워진다 — 저장 시 옛 필드를 싣지 않는다', async () => {
    // 기본 픽스처는 opencode(payload 에 providerId/baseURL/reasoningEffort 가 있다). sdk 로
    // 바꾼 뒤 저장하면 그 payload 가 조금도 남아 있으면 안 된다 — sdk 는 payload 가 없는 유형이다.
    const { result } = await renderLoaded();
    act(() => result.current.setAgentType('sdk'));
    await act(() => result.current.save());

    expect(mockedPut).toHaveBeenCalledTimes(1);
    expect(mockedPut.mock.calls[0][0].agentType).toBe('sdk');
    expect(mockedPut.mock.calls[0][0].payload).toEqual({});
  });

  it('유형을 두 번 바꿔도(opencode → sdk → opencode) 원래 payload 가 되살아나지 않는다', async () => {
    // save() 는 목적 유형의 필드만 걸러 보내므로, opencode → sdk 전환만으로는(sdk 는 payload
    // 필드가 아예 없다) payload 를 지우지 않는 버그를 가려낼 수 없다 — payloadOut 이 항상 {}
    // 이기 때문이다. sdk 를 한 번 거쳐 다시 opencode 로 돌아왔을 때도 baseURL 이 원래 값으로
    // 살아 있으면, "유형이 바뀌면 payload 를 지운다"가 로컬 상태 수준에서 실제로 동작하지
    // 않는다는 뜻이다(save() 의 목적지 필터링에 가려 조용히 통과하는 버그).
    const { result } = await renderLoaded(); // 기본 픽스처: opencode, baseURL='https://x.example/v1'
    act(() => result.current.setAgentType('sdk'));
    act(() => result.current.setAgentType('opencode'));
    await act(() => result.current.save());

    expect(mockedPut.mock.calls[0][0].payload.baseURL).toBe('');
  });

  it('미설정(configured=false) 상태에서 비밀을 입력하고 저장하면 PUT 으로 새로 만든다', async () => {
    // 플랫폼으로 복귀하는 DELETE 경로는 없다(#706) — 미설정 테넌트의 첫 저장도 항상 PUT 이다.
    mockedGet
      .mockResolvedValueOnce({
        data: makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames: [], configured: false }),
      } as never)
      .mockResolvedValueOnce({
        data: makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames: ['oauthToken'], configured: true }),
      } as never);
    const { result } = await renderLoaded();

    act(() => result.current.setSecretInput('oauthToken', 'sk-ant-oat01-new'));
    await act(() => result.current.save());

    expect(mockedPut).toHaveBeenCalledExactlyOnceWith({
      agentType: 'sdk',
      payload: {},
      secret: { oauthToken: 'sk-ant-oat01-new' },
      expectedUpdatedAt: {},
    });
    // 재조회가 서버의 configured:true 를 반영한다.
    expect(result.current.configured).toBe(true);
  });

  it('저장에 성공하면 secretInputs 가 비워지고 hasUnsavedInput 이 false 가 된다', async () => {
    mockedGet
      .mockResolvedValueOnce({ data: makeResponse({ agentType: 'cli-api', payload: {}, secretFieldNames: [] }) } as never)
      .mockResolvedValueOnce({
        data: makeResponse({ agentType: 'cli-api', payload: {}, secretFieldNames: ['apiKey'] }),
      } as never);
    const { result } = await renderLoaded();

    act(() => result.current.setSecretInput('apiKey', 'sk-new'));
    expect(result.current.hasUnsavedInput).toBe(true);

    await act(() => result.current.save());

    // 타이핑한 값이 실제로 PUT 바디에 실렸는지 — mock 이 되돌려준 "저장 후" 상태가 아니라
    // 훅이 <b>보낸</b> 요청 그 자체를 본다. 이 단언이 없으면 secretOut 조립이 통째로 사라져도
    // (예: `if (typed && ...)` 를 `if (false)` 로 바꿔도) 아래 상태 단언들은 여전히 초록이다 —
    // mock 의 두 번째 GET 이 `secretFieldNames: ['apiKey']` 를 그대로 되돌려주기 때문이다.
    expect(mockedPut.mock.calls[0][0].secret).toEqual({ apiKey: 'sk-new' });

    expect(result.current.secretInputs).toEqual({});
    expect(result.current.hasUnsavedInput).toBe(false);
    // 재조회가 새 secretFieldNames 를 반영했다 — 다음 canLoadModels 판정이 이 값을 쓴다.
    expect(result.current.secretFieldNames).toEqual(['apiKey']);
  });

  it('저장은 성공했지만 재조회가 실패하면 staleNotice 를 세운다', async () => {
    mockedGet
      .mockResolvedValueOnce({ data: makeResponse() } as never)
      .mockRejectedValueOnce(new Error('network down'));
    const { result } = await renderLoaded();

    await act(() => result.current.save());
    expect(result.current.staleNotice).not.toBeNull();
  });

  it('GET 이 403 이면 isLocked 를 세우고 loadFailed 는 세우지 않는다', async () => {
    mockedGet.mockRejectedValue(
      Object.assign(new Error('forbidden'), { isAxiosError: true, response: { status: 403, data: {} } }),
    );
    const { result } = renderHook(() => useAiCredentialForm());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isLocked).toBe(true);
    expect(result.current.loadFailed).toBe(false);
  });

  it('GET 이 403 이 아닌 오류면 loadFailed 를 세우고 isLocked 는 세우지 않는다', async () => {
    mockedGet.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useAiCredentialForm());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.loadFailed).toBe(true);
    expect(result.current.isLocked).toBe(false);
  });

  /**
   * fix round 1 — Ruling #42: `save()` 가 쓰기(PUT)의 성공/실패를 boolean 으로
   * 보고한다. 재조회 실패는 "쓰기 실패"가 아니므로 여전히 `true` 다 — 페이지가 이 값으로
   * `verifyAuth()` 호출을 조건부로 만든다(위 재조회 실패 테스트가 staleNotice 를, 이 테스트가
   * 반환값을 각각 고정한다).
   */
  it('저장이 성공하면(재조회가 실패해도) save() 는 true 를 돌려준다', async () => {
    mockedGet
      .mockResolvedValueOnce({ data: makeResponse() } as never)
      .mockRejectedValueOnce(new Error('network down'));
    const { result } = await renderLoaded();

    let resolved: boolean | undefined;
    await act(async () => {
      resolved = await result.current.save();
    });
    expect(resolved).toBe(true);
  });

  /** WD-778 리뷰 SHOULD 5 — `failureNote` 를 주면 실패 토스트의 서버 사유 끝에 덧붙인다(토스트는 하나). */
  it('save({ failureNote }) 가 실패하면 실패 토스트 끝에 그 안내를 덧붙인다', async () => {
    const { result } = await renderLoaded();
    mockedPut.mockRejectedValueOnce(new Error('500'));

    await act(async () => {
      await result.current.save({ model: 'openai/gpt-4o', failureNote: '다른 설정도 저장하지 않았습니다.' });
    });
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/ 다른 설정도 저장하지 않았습니다\.$/);
  });

  it('PUT 이 실패하면 save() 는 false 를 돌려준다', async () => {
    const { result } = await renderLoaded();
    mockedPut.mockRejectedValueOnce(new Error('500'));

    let resolved: boolean | undefined;
    await act(async () => {
      resolved = await result.current.save();
    });
    expect(resolved).toBe(false);
  });

  /**
   * fix round 1 — Ruling #41: `reset()` 이 로컬 편집을 마지막 `original` 스냅샷으로 되돌린다.
   * 네트워크 호출 없이 즉시 반영되는지(= `save()`/재조회를 부르지 않는지)까지 함께 고정한다 —
   * "되돌리기"가 서버를 다시 때리면 그 자체로 또 하나의 예상 밖 부작용이 된다.
   */
  it('reset() 은 유형·payload·비밀 입력을 마지막 동기화 상태로 되돌리고 네트워크를 부르지 않는다', async () => {
    const { result } = await renderLoaded(); // 기본 픽스처: opencode, configured true
    const getCallsBefore = mockedGet.mock.calls.length;

    act(() => {
      result.current.setAgentType('sdk');
      result.current.setSecretInput('apiKey', 'sk-typed');
    });
    expect(result.current.agentType).toBe('sdk');
    expect(result.current.hasUnsavedInput).toBe(true);

    act(() => result.current.reset());

    expect(result.current.agentType).toBe('opencode');
    expect(result.current.secretInputs).toEqual({});
    expect(result.current.hasUnsavedInput).toBe(false);
    expect(mockedGet.mock.calls.length).toBe(getCallsBefore); // 재조회 없음
    expect(mockedPut).not.toHaveBeenCalled();
  });

  /**
   * <b>변종: `savedAgentType` 을 지금 유형(`agentType`)으로 내준다.</b> 비교 기준이 지금 값을
   * 따라가면 유형 전환 경고·저장 확인 다이얼로그가 절대 뜨지 않는다. 저장된 유형은 재조회로
   * 서버와 다시 동기화될 때만 바뀌어야 한다.
   */
  it('savedAgentType 은 로컬 전환에 따라가지 않고, 저장 후 재조회로만 갱신된다', async () => {
    mockedGet
      .mockResolvedValueOnce({ data: makeResponse({ agentType: 'sdk', payload: {} }) } as never)
      .mockResolvedValueOnce({ data: makeResponse() } as never); // 저장 후 재조회: opencode
    const { result } = await renderLoaded();
    expect(result.current.savedAgentType).toBe('sdk');
    expect(result.current.typeChanged).toBe(false);

    act(() => result.current.setAgentType('opencode'));
    expect(result.current.savedAgentType).toBe('sdk');
    expect(result.current.typeChanged).toBe(true);

    await act(() => result.current.save());
    expect(result.current.savedAgentType).toBe('opencode');
    expect(result.current.typeChanged).toBe(false);
  });

  it('저장된 자격증명이 없으면(configured=false) 유형을 바꿔도 typeChanged 는 false 다 — 잃을 비밀이 없다', async () => {
    mockedGet.mockResolvedValue({
      data: makeResponse({ agentType: 'sdk', payload: {}, configured: false }),
    } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setAgentType('opencode'));
    expect(result.current.typeChanged).toBe(false);
  });
});

describe('useAiCredentialForm — 엔드포인트 주입(#707 분류 탭 재사용)', () => {
  it('enabled=false 면 조회하지 않고, true 가 되는 순간 주입된 api.get 을 한 번 부른다', async () => {
    const get = vi.fn(async () => ({
      data: { agentType: 'cli-api', payload: {}, secretFieldNames: ['apiKey'], configured: true, model: 'm' },
    }));
    const api = { get, put: vi.fn(async () => ({})), probe: vi.fn() };
    const onResponse = vi.fn();
    const { result, rerender } = renderHook(
      ({ enabled }) => useAiCredentialForm({ api, enabled, onResponse }),
      { initialProps: { enabled: false } },
    );
    expect(get).not.toHaveBeenCalled();
    expect(mockedGet).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(get).toHaveBeenCalledTimes(1);
    expect(result.current.agentType).toBe('cli-api');
    expect(onResponse).toHaveBeenCalledWith(expect.objectContaining({ model: 'm' }), false);
  });

  it('save 는 주입된 api.put 으로 가고 채팅 PUT 은 부르지 않는다', async () => {
    const api = {
      get: vi.fn(async () => ({ data: { agentType: 'sdk', payload: {}, secretFieldNames: [], configured: false } })),
      put: vi.fn(async () => ({})),
      probe: vi.fn(),
    };
    const { result } = renderHook(() => useAiCredentialForm({ api }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setSecretInput('apiKey', 'sk-x'));
    await act(async () => {
      await result.current.save();
    });
    expect(api.put).toHaveBeenCalledWith({
      agentType: 'sdk',
      payload: {},
      secret: { apiKey: 'sk-x' },
      expectedUpdatedAt: {},
    });
    expect(mockedPut).not.toHaveBeenCalled();
  });

  /**
   * WD-778 — 페이지가 유형·자격증명과 모델을 한 번에 바꾸면 `save({ model })` 로 같은 PUT 에 모델을 싣는다.
   * 모델을 주지 않은 `save()` 바디에는 `model` 키 자체가 없어야 한다(서버는 키가 있으면 모델도 저장한다).
   */
  it('save({ model }) 은 같은 PUT 바디에 model 을 싣고, save() 는 model 키를 싣지 않는다', async () => {
    const api = {
      get: vi.fn(async () => ({ data: { agentType: 'sdk', payload: {}, secretFieldNames: [], configured: false } })),
      put: vi.fn(async () => ({})),
      probe: vi.fn(),
    };
    const { result } = renderHook(() => useAiCredentialForm({ api }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setSecretInput('apiKey', 'sk-x'));
    await act(async () => {
      await result.current.save({ model: 'claude-sonnet-5' });
    });
    expect(api.put).toHaveBeenLastCalledWith({
      agentType: 'sdk',
      payload: {},
      secret: { apiKey: 'sk-x' },
      model: 'claude-sonnet-5',
      expectedUpdatedAt: {},
    });

    act(() => result.current.setSecretInput('apiKey', 'sk-y'));
    await act(async () => {
      await result.current.save();
    });
    expect(api.put).toHaveBeenCalledTimes(2);
    expect((api.put.mock.calls[1] as unknown[])[0]).not.toHaveProperty('model');
  });

  it('reload 는 주입된 api.get 을 다시 불러 서버 상태로 재시드한다 — 분류 탭의 "설정 해제" 뒤 경로다', async () => {
    // 폼 밖의 쓰기(DELETE)가 서버 문서를 바꾼 뒤, 화면이 낡은 값을 그대로 보여주면 안 된다.
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        data: { agentType: 'cli-api', payload: {}, secretFieldNames: ['apiKey'], configured: true, model: 'm1' },
      })
      .mockResolvedValueOnce({
        data: { agentType: 'sdk', payload: {}, secretFieldNames: [], configured: false, model: '' },
      });
    const onResponse = vi.fn();
    const api = { get, put: vi.fn(async () => ({})), probe: vi.fn() };
    const { result } = renderHook(() => useAiCredentialForm({ api, onResponse }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(get).toHaveBeenCalledTimes(1);
    expect(result.current.configured).toBe(true);

    await act(async () => {
      await result.current.reload();
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(result.current.configured).toBe(false);
    expect(result.current.agentType).toBe('sdk');
    // 폼 밖의 값(모델)도 재조회 응답으로 다시 흘러야 한다 — 분류 탭이 이 통로로만 모델을 받는다.
    expect(onResponse).toHaveBeenLastCalledWith(expect.objectContaining({ model: '' }), false);
  });

  it('조회 실패 토스트는 주입된 loadErrorMessage 를 쓴다 — 탭마다 다른 자원이라 문구가 달라야 한다', async () => {
    const api = { get: vi.fn().mockRejectedValue(new Error('network down')), put: vi.fn(), probe: vi.fn() };
    const { result } = renderHook(() =>
      useAiCredentialForm({ api, loadErrorMessage: 'AI 분류 설정을 불러오지 못했습니다.' }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.loadFailed).toBe(true);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('AI 분류 설정을 불러오지 못했습니다.');
    expect(vi.mocked(toast.error)).not.toHaveBeenCalledWith('AI 자격증명을 불러오지 못했습니다.');
  });
});

/**
 * S3 §5-5 호스팅 위치. 서버는 전송 대상(providerId/baseURL)이 바뀌면 자체 호스팅 선언을 유지하지 않고, 대상이 바뀐 채
 * SELF_HOSTED 를 보내면 security:settings 를 요구한다(231008d7) — 화면이 같은 규칙으로 먼저 외부로 되돌려야 저장 결과와
 * 화면이 어긋나지 않고, 권한 없는 사용자가 403 을 맞지 않는다.
 */
describe('useAiCredentialForm — 호스팅 위치', () => {
  const selfHosted = () =>
    makeResponse({ payload: { providerId: 'corp', baseURL: 'http://10.0.0.5/v1', reasoningEffort: '', hosting: 'SELF_HOSTED' } });

  it('opencode 저장은 hosting 을 항상 명시한다 — 저장 문서에 키가 없으면 EXTERNAL', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setSecretInput('apiKey', 'sk-x'));
    await act(() => result.current.save());
    expect(mockedPut.mock.calls[0][0].payload.hosting).toBe('EXTERNAL');
  });

  it('키 없는 저장 문서와 "외부 서비스" 선택은 dirty 가 아니다', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPayloadField('hosting', 'EXTERNAL'));
    expect(result.current.hasUnsavedInput).toBe(false);
    expect(result.current.savedHosting).toBe('EXTERNAL');
  });

  it('저장된 자체 호스팅에서 기본 URL 을 바꾸면 외부로 되돌리고 알린다', async () => {
    mockedGet.mockResolvedValue({ data: selfHosted() } as never);
    const { result } = await renderLoaded();
    expect(result.current.canKeepSavedSelfHosted).toBe(true);
    expect(result.current.savedHosting).toBe('SELF_HOSTED');
    act(() => result.current.setPayloadField('baseURL', 'https://api.openai.com/v1'));
    expect(result.current.payload.hosting).toBe('EXTERNAL');
    expect(result.current.hostingDemoted).toBe(true);
    expect(result.current.canKeepSavedSelfHosted).toBe(false);
    // 저장값은 저장 전까지 그대로다 — AI 분류 탭 요약은 화면 편집이 아니라 실제로 쓰이는 값을 보여야 한다.
    expect(result.current.savedHosting).toBe('SELF_HOSTED');
    await act(() => result.current.save());
    expect(mockedPut.mock.calls[0][0].payload).toMatchObject({ baseURL: 'https://api.openai.com/v1', hosting: 'EXTERNAL' });
  });

  it('끝 슬래시·공백만 다른 주소는 같은 목적지라 선언을 유지한다', async () => {
    mockedGet.mockResolvedValue({ data: selfHosted() } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setPayloadField('baseURL', ' http://10.0.0.5/v1/ '));
    expect(result.current.payload.hosting).toBe('SELF_HOSTED');
    expect(result.current.hostingDemoted).toBe(false);
    expect(result.current.canKeepSavedSelfHosted).toBe(true);
  });

  it('공급자 변경도 전송 대상 변경이다', async () => {
    mockedGet.mockResolvedValue({ data: selfHosted() } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setPayloadField('providerId', 'openai'));
    expect(result.current.payload.hosting).toBe('EXTERNAL');
    expect(result.current.hostingDemoted).toBe(true);
  });

  it('호스팅을 다시 고르면 강등 안내가 내려간다', async () => {
    mockedGet.mockResolvedValue({ data: selfHosted() } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setPayloadField('baseURL', 'http://10.0.0.9/v1'));
    act(() => result.current.setPayloadField('hosting', 'SELF_HOSTED'));
    expect(result.current.hostingDemoted).toBe(false);
    expect(result.current.payload.hosting).toBe('SELF_HOSTED');
  });

  it('Claude 계열 저장에는 hosting 을 싣지 않는다 — 서버가 외부로 고정한다', async () => {
    mockedGet.mockResolvedValue({
      data: makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames: [] }),
    } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setSecretInput('apiKey', 'sk-ant'));
    await act(() => result.current.save());
    expect(mockedPut.mock.calls[0][0].payload).toEqual({});
  });
});

/** 편집 충돌(WD-2011) — 409 EDIT_CONFLICT 응답 모양의 axios 오류 */
const conflictError = () =>
  Object.assign(new Error('conflict'), {
    isAxiosError: true,
    response: { status: 409, data: { code: 'EDIT_CONFLICT', message: '충돌' } },
  });

describe('useAiCredentialForm — 편집 충돌 (WD-2011)', () => {
  const T1 = { 'ai.credential': '2026-12-01T09:00:00.123456' };
  const T2 = { 'ai.credential': '2026-12-02T09:00:00.654321' };
  const loaded = (updatedAtByKey: Record<string, string> = T1) =>
    mockedGet.mockResolvedValue({ data: makeResponse({ updatedAtByKey }) } as never);

  it('GET 이 준 시각 문자열을 그대로 기준으로 보내고, 빈 객체도 빼지 않는다', async () => {
    loaded();
    const view = await renderLoaded();
    await act(() => view.result.current.save());
    expect(mockedPut.mock.calls[0][0].expectedUpdatedAt).toEqual(T1);
    view.unmount();

    loaded({});
    const { result } = await renderLoaded();
    await act(() => result.current.save());
    expect(mockedPut.mock.calls[1][0].expectedUpdatedAt).toEqual({});
  });

  it('modelVersion 을 주면 ai.model 기준을 함께 보내고 새 시각을 onSaved 로 준다 (WD-2029)', async () => {
    loaded();
    mockedPut.mockResolvedValue({ data: { updatedAtByKey: { ...T2, 'ai.model': 'M2' } } } as never);
    const { result } = await renderLoaded();
    const onSaved = vi.fn();
    await act(() => result.current.save({ model: 'gpt-4o', modelVersion: { expected: null, onSaved } }));
    expect(mockedPut.mock.calls[0][0].expectedUpdatedAt).toEqual({ ...T1, 'ai.model': null });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith('M2');
  });

  it('응답의 ai.model 시각은 자격증명 기준에 섞이지 않는다 (WD-2029)', async () => {
    loaded();
    mockedPut.mockResolvedValue({ data: { updatedAtByKey: { ...T2, 'ai.model': 'M2' } } } as never);
    const { result } = await renderLoaded();
    // 재조회를 실패시켜 PUT 응답에서 옮긴 기준이 그대로 남게 한다
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(() => result.current.save({ model: 'gpt-4o', modelVersion: { expected: 'M1', onSaved: vi.fn() } }));
    await act(() => result.current.save());
    expect(mockedPut.mock.calls[1][0].expectedUpdatedAt).toEqual(T2);
  });

  it('덮어쓰기는 modelVersion 을 줘도 expectedUpdatedAt 이 없다 (WD-2029)', async () => {
    loaded();
    const { result } = await renderLoaded();
    const onSaved = vi.fn();
    await act(() =>
      result.current.save({ model: 'gpt-4o', overwrite: true, modelVersion: { expected: 'M1', onSaved } }),
    );
    expect(mockedPut.mock.calls[0][0]).not.toHaveProperty('expectedUpdatedAt');
    // 본문 없는 응답이면 새 시각을 모른다
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('409 는 토스트 없이 충돌 창을 열고 편집을 남긴다', async () => {
    loaded();
    mockedPut.mockRejectedValueOnce(conflictError());
    const { result } = await renderLoaded();
    act(() => result.current.setSecretInput('apiKey', 'sk-mine'));
    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.save();
    });
    expect(saved).toBe(false);
    expect(result.current.conflictOpen).toBe(true);
    expect(result.current.conflictAction).toBe('save');
    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-mine' });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('덮어쓰기는 기준 키 없이 보내고, 실패하면 창을 둔 채 토스트로 알리며, 성공하면 닫는다', async () => {
    loaded();
    mockedPut.mockRejectedValueOnce(conflictError()).mockRejectedValueOnce(new Error('boom'));
    const { result } = await renderLoaded();
    await act(() => result.current.save());

    await act(() => result.current.save({ overwrite: true }));
    expect(mockedPut.mock.calls[1][0]).not.toHaveProperty('expectedUpdatedAt');
    expect(result.current.conflictOpen).toBe(true);
    expect(toast.error).toHaveBeenCalledWith('저장에 실패했습니다.');

    await act(() => result.current.save({ overwrite: true }));
    expect(result.current.conflictOpen).toBe(false);
  });

  it('저장 뒤 재조회가 실패해도 다음 저장은 PUT 응답의 기준을 보낸다', async () => {
    loaded();
    mockedPut.mockResolvedValue({ data: { updatedAtByKey: T2 } } as never);
    const { result } = await renderLoaded();
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(() => result.current.save());
    expect(result.current.staleNotice).not.toBeNull();

    await act(() => result.current.save());
    expect(mockedPut.mock.calls[1][0].expectedUpdatedAt).toEqual(T2);
  });

  // 리뷰 후속 — 예전에는 저장 전 값으로 돌아가, 다음 저장이 방금 저장한 것을 알림 없이 되돌렸다.
  it('저장 뒤 재조회가 실패해도 reset() 은 저장한 값으로 돌아간다', async () => {
    mockedGet.mockResolvedValue({
      data: makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames: ['oauthToken'], updatedAtByKey: T1 }),
    } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setAgentType('opencode'));
    act(() => result.current.setPayloadField('providerId', 'openai'));
    act(() => result.current.setPayloadField('baseURL', 'https://saved.example/v1'));
    act(() => result.current.setSecretInput('apiKey', 'sk-new'));
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(() => result.current.save());
    expect(result.current.staleNotice).not.toBeNull();
    // 저장된 비밀 이름도 새 유형의 것만 남는다
    expect(result.current.secretFieldNames).toEqual(['apiKey']);

    act(() => result.current.setPayloadField('baseURL', 'https://typo.example/v1'));
    act(() => result.current.reset());

    expect(result.current.agentType).toBe('opencode');
    expect(result.current.payload.baseURL).toBe('https://saved.example/v1');
    expect(result.current.hasUnsavedInput).toBe(false);
  });

  it('덮어쓴 뒤 재조회가 실패하면 보내지 않은 비밀을 「설정됨」으로 보이지 않는다', async () => {
    mockedGet.mockResolvedValue({ data: makeResponse({ secretFieldNames: ['apiKey'], updatedAtByKey: T1 }) } as never);
    const { result } = await renderLoaded();
    mockedGet.mockRejectedValue(new Error('network down'));
    await act(() => result.current.save());
    expect(result.current.secretFieldNames).toEqual(['apiKey']);

    await act(() => result.current.save({ overwrite: true }));
    expect(result.current.secretFieldNames).toEqual([]);
  });

  it.each([
    ['입력을 고치면', (form: ReturnType<typeof useAiCredentialForm>) => form.setSecretInput('apiKey', 'sk-newer')],
    ['되돌리면', (form: ReturnType<typeof useAiCredentialForm>) => form.reset()],
  ])('저장 응답을 기다리는 동안 %s 409 에 창 대신 다시 저장하라고 알린다', async (_name, change) => {
    loaded();
    const { result } = await renderLoaded();
    act(() => result.current.setSecretInput('apiKey', 'sk-mine'));
    let reject!: (error: unknown) => void;
    mockedPut.mockReturnValueOnce(new Promise((_resolve, fail) => (reject = fail)) as never);
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.save();
    });
    act(() => change(result.current));
    let saved: boolean | undefined;
    await act(async () => {
      reject(conflictError());
      saved = await saving;
    });

    expect(saved).toBe(false);
    expect(result.current.conflictOpen).toBe(false);
    expect(toast.info).toHaveBeenCalledWith(STALE_CONFLICT_MESSAGE);
    // 기준은 옛것 그대로라 다시 저장하면 충돌을 다시 알린다
    expect(result.current.baseline).toEqual(T1);
  });

  it('「다시 불러오기」는 최신 값과 기준을 받고 창을 닫는다', async () => {
    loaded();
    mockedPut.mockRejectedValueOnce(conflictError());
    const { result } = await renderLoaded();
    await act(() => result.current.save());
    loaded(T2);

    await act(() => result.current.handleConflictReload());

    expect(result.current.conflictOpen).toBe(false);
    expect(result.current.baseline).toEqual(T2);
    expect(result.current.isLoading).toBe(false);
  });

  it('창을 닫은 뒤 온 「다시 불러오기」 응답은 버린다', async () => {
    loaded();
    mockedPut.mockRejectedValueOnce(conflictError());
    const { result } = await renderLoaded();
    await act(() => result.current.save());
    act(() => result.current.setSecretInput('apiKey', 'sk-mine'));

    let release!: (value: unknown) => void;
    mockedGet.mockReturnValueOnce(new Promise((resolve) => (release = resolve)) as never);
    let reloading!: Promise<void>;
    act(() => {
      reloading = result.current.handleConflictReload();
    });
    act(() => result.current.setConflictOpen(false));
    await act(async () => {
      release({ data: makeResponse({ updatedAtByKey: T2 }) });
      await reloading;
    });

    expect(result.current.baseline).toEqual(T1);
    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-mine' });
  });

  // 동작 설정만 충돌했을 때(WD-2029)
  describe('alongsideConflict 다시 불러오기', () => {
    async function reload(prepareGet: () => void) {
      loaded();
      const { result } = await renderLoaded();
      act(() => result.current.setSecretInput('apiKey', 'sk-mine'));
      act(() => result.current.openConflict('save'));
      prepareGet();
      const apply = vi.fn();
      await act(() => result.current.handleConflictReload(async () => apply, { alongsideConflict: true }));
      expect(apply).toHaveBeenCalledOnce();
      expect(result.current.conflictOpen).toBe(false);
      return { result, apply };
    }

    it('자격증명 시각이 그대로면 자격증명은 건드리지 않는다', async () => {
      const { result, apply } = await reload(() => loaded());

      expect(apply).toHaveBeenCalledWith(false);
      expect(result.current.secretInputs).toEqual({ apiKey: 'sk-mine' });
      expect(result.current.staleNotice).toBeNull();
    });

    it('그사이 자격증명도 바뀌었으면 함께 반영한다', async () => {
      const { result, apply } = await reload(() => loaded(T2));

      expect(apply).toHaveBeenCalledWith(true);
      expect(result.current.baseline).toEqual(T2);
      expect(result.current.secretInputs).toEqual({});
    });

    it('시각이 그대로여도 저장 뒤 재조회가 실패해 낡아 있었으면 맞추고 안내를 지운다', async () => {
      loaded();
      const { result } = await renderLoaded();
      act(() => result.current.setSecretInput('apiKey', 'sk-mine'));
      mockedPut.mockResolvedValueOnce({ data: { updatedAtByKey: T2 } } as never);
      mockedGet.mockRejectedValueOnce(new Error('boom'));
      await act(() => result.current.save());
      expect(result.current.staleNotice).not.toBeNull();
      expect(result.current.secretInputs).toEqual({});
      act(() => result.current.openConflict('save'));
      loaded(T2);

      await act(() => result.current.handleConflictReload(async () => () => {}, { alongsideConflict: true }));

      expect(result.current.staleNotice).toBeNull();
    });

    it('자격증명만 읽지 못하면 함께 읽은 값은 반영하고 낡았을 수 있다고 알린다', async () => {
      const { result, apply } = await reload(() => mockedGet.mockRejectedValueOnce(new Error('boom')));

      expect(apply).toHaveBeenCalledWith(false);
      expect(result.current.baseline).toEqual(T1);
      expect(result.current.staleNotice).toContain('자격증명을 다시 읽지 못했습니다');
    });
  });

  it('함께 읽는 값이 실패하면 아무것도 바꾸지 않고 창을 둔다', async () => {
    loaded();
    mockedPut.mockRejectedValueOnce(conflictError());
    const { result } = await renderLoaded();
    await act(() => result.current.save());
    loaded(T2);

    await act(() => result.current.handleConflictReload(() => Promise.reject(new Error('boom'))));

    expect(result.current.conflictOpen).toBe(true);
    expect(result.current.baseline).toEqual(T1);
    expect(toast.error).toHaveBeenCalled();
  });
});

/** 최종 리뷰(WD-2011) — 빈 칸으로 저장했는데 저장돼 있던 비밀이 사라진 경우를 알린다. */
describe('useAiCredentialForm — 저장 뒤 사라진 비밀 알림 (WD-2011)', () => {
  const NOTICE = '저장된 API 키가 없습니다 — 다시 입력해 저장하세요';
  const withKey = () => makeResponse({ secretFieldNames: ['apiKey'] });

  /** 첫 PUT 은 409, 덮어쓰기는 성공. 그 뒤 조회는 `after` 를 돌려준다 */
  async function overwriteAfterConflict(before: AiCredentialResponse, after: AiCredentialResponse, warning?: string) {
    mockedGet.mockResolvedValue({ data: before } as never);
    mockedPut.mockRejectedValueOnce(conflictError()).mockResolvedValue({ data: { warning } } as never);
    const view = await renderLoaded();
    await act(() => view.result.current.save());
    mockedGet.mockResolvedValue({ data: after } as never);
    await act(() => view.result.current.save({ overwrite: true }));
    return view;
  }

  it('덮어쓴 뒤 저장된 키가 없으면 성공으로 끝내지 않고 알리며, 다음 저장에도 안내를 남긴다', async () => {
    const { result } = await overwriteAfterConflict(withKey(), makeResponse());
    expect(result.current.secretNotice).toBe(NOTICE);
    expect(toast.error).toHaveBeenCalledWith(NOTICE);
    expect(toast.success).not.toHaveBeenCalled();

    await act(() => result.current.save());
    expect(result.current.secretNotice).toBe(NOTICE);

    // 키를 다시 넣어 저장하면 안내가 내려간다
    act(() => result.current.setSecretInput('apiKey', 'sk-new'));
    mockedGet.mockResolvedValue({ data: withKey() } as never);
    await act(() => result.current.save());
    expect(result.current.secretNotice).toBeNull();
  });

  it('모델 목록 미지원 경고는 그대로 함께 띄운다', async () => {
    await overwriteAfterConflict(withKey(), makeResponse(), '모델 목록 미지원');
    expect(toast.warning).toHaveBeenCalledWith('모델 목록 미지원');
    expect(toast.error).toHaveBeenCalledWith(NOTICE);
  });

  it('sdk 는 둘 중 하나만 사라져도 그 이름으로 알린다', async () => {
    const sdk = (secretFieldNames: string[]) => makeResponse({ agentType: 'sdk', payload: {}, secretFieldNames });
    const { result } = await overwriteAfterConflict(sdk(['oauthToken', 'apiKey']), sdk(['apiKey']));
    expect(result.current.secretNotice).toBe('저장된 OAuth 토큰이 없습니다 — 다시 입력해 저장하세요');
  });

  it('키가 남아 있으면 알리지 않는다', async () => {
    const { result } = await overwriteAfterConflict(withKey(), withKey());
    expect(result.current.secretNotice).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('저장했습니다.');
  });

  it('원래 키를 쓰지 않던 설정에는 알리지 않는다', async () => {
    const { result } = await overwriteAfterConflict(makeResponse(), makeResponse());
    expect(result.current.secretNotice).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('저장했습니다.');
  });

  /** 상대가 기본 URL 을 바꾸며 자기 키를 넣은 뒤, 내가 키 칸을 비운 채 덮어쓴다 */
  async function overwriteOverOtherTarget(theirPayload: Record<string, string>, mineBaseUrl?: string) {
    mockedGet.mockResolvedValue({ data: withKey() } as never);
    mockedPut.mockRejectedValueOnce(conflictError());
    const view = await renderLoaded();
    if (mineBaseUrl) act(() => view.result.current.setPayloadField('baseURL', mineBaseUrl));
    await act(() => view.result.current.save());
    // 덮어쓰기 직전 조회는 상대의 문서, 저장 뒤 조회는 내 문서다
    mockedGet.mockResolvedValueOnce({ data: { ...withKey(), payload: theirPayload } } as never);
    await act(() => view.result.current.save({ overwrite: true }));
    return view;
  }

  it('상대가 접속 대상을 바꾼 뒤 키를 비워 덮어쓰면 키를 다시 넣으라고 알리고, 키를 저장할 때까지 남긴다', async () => {
    const { result } = await overwriteOverOtherTarget({ providerId: 'openai', baseURL: 'https://other.example/v1' });
    expect(result.current.secretNotice).toBe(KEPT_SECRET_TARGET_NOTICE);
    expect(toast.error).toHaveBeenCalledWith(KEPT_SECRET_TARGET_NOTICE);
    expect(toast.success).not.toHaveBeenCalled();

    await act(() => result.current.save());
    expect(result.current.secretNotice).toBe(KEPT_SECRET_TARGET_NOTICE);

    act(() => result.current.setSecretInput('apiKey', 'sk-new'));
    await act(() => result.current.save());
    expect(result.current.secretNotice).toBeNull();
  });

  it('상대가 접속 대상을 그대로 두었거나 내가 보내는 대상과 같으면 알리지 않는다', async () => {
    // 끝 슬래시만 다른 주소는 같은 대상이다
    const same = await overwriteOverOtherTarget({ providerId: 'openai', baseURL: 'https://x.example/v1/' });
    expect(same.result.current.secretNotice).toBeNull();
    same.unmount();

    const url = 'https://other.example/v1';
    const mine = await overwriteOverOtherTarget({ providerId: 'openai', baseURL: url }, url);
    expect(mine.result.current.secretNotice).toBeNull();
  });

  it('덮어쓰기 직전 조회가 실패해도 저장은 그대로 한다', async () => {
    mockedGet.mockResolvedValue({ data: withKey() } as never);
    mockedPut.mockRejectedValueOnce(conflictError());
    const { result } = await renderLoaded();
    await act(() => result.current.save());
    mockedGet.mockRejectedValueOnce(new Error('network down'));
    await act(() => result.current.save({ overwrite: true }));
    expect(mockedPut).toHaveBeenCalledTimes(2);
    expect(result.current.secretNotice).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('저장했습니다.');
  });

  it('덮어쓰기가 다시 409 면 창을 둔 채 토스트로 알린다', async () => {
    mockedPut.mockRejectedValue(conflictError());
    const { result } = await renderLoaded();
    await act(() => result.current.save());
    expect(toast.error).not.toHaveBeenCalled();
    await act(() => result.current.save({ overwrite: true }));
    expect(result.current.conflictOpen).toBe(true);
    expect(toast.error).toHaveBeenCalledWith('그사이 또 바뀌었습니다 — 최신 내용을 확인하거나 다시 시도하세요');
  });
});

/** 저장이 끝나기 전에 고친 입력은 저장 뒤 재조회에 지워지지 않는다. */
describe('useAiCredentialForm — 저장 중 고친 입력 (WD-2034)', () => {
  type Form = ReturnType<typeof useAiCredentialForm>;
  const T1 = { 'ai.credential': '2026-12-01T09:00:00.123456' };
  const T2 = { 'ai.credential': '2026-12-02T09:00:00.654321' };
  const T3 = { 'ai.credential': '2026-12-03T09:00:00.111111' };
  const URL = 'https://x.example/v1';

  /** 저장 뒤 조회가 돌려줄 문서 — 키가 저장됐고 기준은 T2 다 */
  const savedDoc = (overrides: Partial<AiCredentialResponse> = {}) =>
    makeResponse({ secretFieldNames: ['apiKey'], updatedAtByKey: T2, ...overrides });

  /** 손으로 풀 때까지 끝나지 않는 응답 */
  function deferred() {
    let resolve!: (value: unknown) => void;
    const promise = new Promise((done) => (resolve = done));
    return { promise: promise as never, resolve };
  }

  /** 열고, 편집하고, PUT 을 막은 채 저장을 누른다. finish() 가 PUT 을 풀어 저장을 끝낸다. */
  async function startSave(
    before: ((form: Form) => void) | ((form: Form) => void)[],
    initial: Partial<AiCredentialResponse> = {},
  ) {
    mockedGet.mockResolvedValue({ data: makeResponse({ updatedAtByKey: T1, ...initial }) } as never);
    const { result } = await renderLoaded();
    [before].flat().forEach((change) => act(() => change(result.current)));
    const put = deferred();
    mockedPut.mockReturnValueOnce(put.promise);
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.save();
    });
    const finish = () =>
      act(async () => {
        put.resolve({ data: { updatedAtByKey: T2 } });
        await saving;
      });
    /** 저장 중 편집 — 입력 하나가 렌더 하나가 되도록 나눠 부른다 */
    const edit = (change: (form: Form) => void) => act(() => change(result.current));
    return { result, put, finish, edit, saving: () => saving };
  }

  const typeKey = (value: string) => (form: Form) => form.setSecretInput('apiKey', value);
  const typeUrl = (value: string) => (form: Form) => form.setPayloadField('baseURL', value);

  it('저장 중 다시 넣은 키가 남고 저장되지 않은 변경으로 보인다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-typo'));
    edit(typeKey('sk-right'));
    mockedGet.mockResolvedValue({ data: savedDoc() } as never);
    await finish();

    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-right' });
    expect(result.current.hasUnsavedInput).toBe(true);
    expect(result.current.baseline).toEqual(T2);
    expect(toast.success).toHaveBeenCalledWith('저장했습니다.');

    await act(() => result.current.save());
    expect(mockedPut.mock.calls[1][0].secret).toEqual({ apiKey: 'sk-right' });
    expect(mockedPut.mock.calls[1][0].expectedUpdatedAt).toEqual(T2);
  });

  it('저장 중 기본 URL 만 고치면 보낸 키 칸은 비고 URL 만 남는다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    edit(typeUrl('https://y.example/v1'));
    mockedGet.mockResolvedValue({ data: savedDoc() } as never);
    await finish();

    expect(result.current.secretInputs.apiKey ?? '').toBe('');
    expect(result.current.payload.baseURL).toBe('https://y.example/v1');
    expect(result.current.hasUnsavedInput).toBe(true);
    expect(result.current.secretFieldNames).toEqual(['apiKey']);
  });

  it('고치지 않은 칸은 서버가 정리한 값을 받는다', async () => {
    const { result, finish, edit } = await startSave([typeUrl('https://z.example/v1/'), typeKey('sk-a')]);
    edit(typeKey('sk-b'));
    mockedGet.mockResolvedValue({
      data: savedDoc({ payload: { providerId: 'openai', baseURL: 'https://z.example/v1', reasoningEffort: 'medium' } }),
    } as never);
    await finish();

    expect(result.current.payload.baseURL).toBe('https://z.example/v1');
    edit(typeKey(''));
    expect(result.current.hasUnsavedInput).toBe(false);
  });

  it('저장 중 고쳤다가 보낸 값으로 되돌리면 변경이 없다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    edit(typeKey('sk-ab'));
    edit(typeKey('sk-a'));
    mockedGet.mockResolvedValue({ data: savedDoc() } as never);
    await finish();

    expect(result.current.secretInputs.apiKey ?? '').toBe('');
    expect(result.current.hasUnsavedInput).toBe(false);
  });

  it('저장 중 유형을 바꾸면 새 유형과 새 키가 남는다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    edit((form) => form.setAgentType('sdk'));
    edit(typeKey('sk-ant'));
    mockedGet.mockResolvedValue({ data: savedDoc() } as never);
    await finish();

    expect(result.current.agentType).toBe('sdk');
    expect(result.current.savedAgentType).toBe('opencode');
    expect(result.current.typeChanged).toBe(true);
    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-ant' });
  });

  it('저장 중 유형을 바꿨다 보낸 유형으로 돌아오면 보낸 주소·키가 복원되고 저장 뒤 변경이 없다', async () => {
    const next = 'https://b.example/v1';
    const { result, finish, edit } = await startSave([typeUrl(next), typeKey('sk-b')]);
    edit((form) => form.setAgentType('sdk'));
    edit((form) => form.setAgentType('opencode'));
    expect(result.current.payload.baseURL).toBe(next);
    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
    mockedGet.mockResolvedValue({
      data: savedDoc({ payload: { providerId: 'openai', baseURL: next, reasoningEffort: 'medium' } }),
    } as never);
    await finish();

    expect(result.current.payload.baseURL).toBe(next);
    expect(result.current.secretInputs).toEqual({});
    expect(result.current.hasUnsavedInput).toBe(false);
  });

  it('저장 중 유형을 바꿨다 돌아와도 자체 호스팅 강등 안내는 남는다', async () => {
    const payload = { providerId: 'openai', baseURL: URL, hosting: 'SELF_HOSTED' };
    const { result, edit } = await startSave(typeUrl('https://b.example/v1'), { payload });
    edit((form) => form.setAgentType('sdk'));
    expect(result.current.hostingDemoted).toBe(false);
    edit((form) => form.setAgentType('opencode'));

    expect(result.current.payload.hosting).toBe('EXTERNAL');
    expect(result.current.hostingDemoted).toBe(true);
  });

  it('저장이 끝난 뒤에는 유형을 바꿨다 돌아와도 옛 저장 값을 되살리지 않는다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    mockedGet.mockResolvedValue({ data: savedDoc() } as never);
    await finish();
    edit((form) => form.setAgentType('sdk'));
    edit((form) => form.setAgentType('opencode'));

    expect(result.current.payload).toEqual({});
    expect(result.current.secretInputs).toEqual({});
  });

  it('재조회를 기다리는 동안 고친 입력도 남는다', async () => {
    const { result, put, edit, saving } = await startSave(typeKey('sk-a'));
    const get = deferred();
    mockedGet.mockReturnValueOnce(get.promise);
    await act(async () => {
      put.resolve({ data: { updatedAtByKey: T2 } });
    });
    edit(typeKey('sk-b'));
    await act(async () => {
      get.resolve({ data: savedDoc() });
      await saving();
    });

    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
    expect(result.current.hasUnsavedInput).toBe(true);
  });

  it('PUT 과 재조회 사이 남이 저장했으면 다음 저장은 내 저장의 시각을 기준으로 보낸다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    edit(typeKey('sk-b'));
    mockedGet.mockResolvedValue({ data: savedDoc({ updatedAtByKey: T3 }) } as never);
    await finish();

    expect(result.current.baseline).toEqual(T2);
  });

  it('저장 중 주소를 저장 전 값으로 되돌리면 자체 호스팅 선언을 외부로 되돌리고 알린다', async () => {
    const payload = { providerId: 'openai', baseURL: URL, hosting: 'SELF_HOSTED' };
    const next = 'https://u1.example/v1';
    const { result, finish, edit } = await startSave(
      [typeUrl(next), (form) => form.setPayloadField('hosting', 'SELF_HOSTED')],
      { payload },
    );
    // 주소를 바꾸면 화면이 외부로 되돌리므로 자체 호스팅을 다시 고른 뒤 저장해야 한다
    edit(typeUrl(URL));
    mockedGet.mockResolvedValue({ data: savedDoc({ payload: { ...payload, baseURL: next } }) } as never);
    await finish();

    expect(result.current.payload.baseURL).toBe(URL);
    expect(result.current.payload.hosting).toBe('EXTERNAL');
    expect(result.current.hostingDemoted).toBe(true);
  });

  it('저장 중 주소를 고쳤다가 보낸 값으로 되돌려도 강등 안내는 남는다', async () => {
    const payload = { providerId: 'openai', baseURL: URL, hosting: 'EXTERNAL' };
    const next = 'https://u1.example/v1';
    const { result, finish, edit } = await startSave(
      [typeUrl(next), (form) => form.setPayloadField('hosting', 'SELF_HOSTED')],
      { payload },
    );
    edit(typeUrl(`${next}x`));
    edit(typeUrl(next));
    mockedGet.mockResolvedValue({
      data: savedDoc({ payload: { ...payload, baseURL: next, hosting: 'SELF_HOSTED' } }),
    } as never);
    await finish();

    expect(result.current.payload.hosting).toBe('EXTERNAL');
    expect(result.current.hostingDemoted).toBe(true);
    expect(result.current.hasUnsavedInput).toBe(true);
  });

  it('PUT 응답에 기준이 없으면 재조회의 시각을 기준으로 둔다', async () => {
    const { result, put, edit, saving } = await startSave(typeKey('sk-a'));
    edit(typeKey('sk-b'));
    mockedGet.mockResolvedValue({ data: savedDoc({ updatedAtByKey: T3 }) } as never);
    await act(async () => {
      put.resolve({ data: {} });
      await saving();
    });

    expect(result.current.baseline).toEqual(T3);
    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
  });

  it('저장 중 편집이 있는데 재조회의 유형이 보낸 유형과 다르면 지금 입력을 그대로 둔다', async () => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    edit(typeKey('sk-b'));
    mockedGet.mockResolvedValue({ data: savedDoc({ agentType: 'sdk', payload: {} }) } as never);
    await finish();

    expect(result.current.agentType).toBe('opencode');
    expect(result.current.savedAgentType).toBe('sdk');
    expect(result.current.payload.baseURL).toBe(URL);
    expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
  });

  it('호출부 값만 바뀌었으면(isStale) 보낸 비밀 칸은 비고 기준은 PUT 응답이다', async () => {
    mockedGet.mockResolvedValue({ data: makeResponse({ updatedAtByKey: T1 }) } as never);
    const { result } = await renderLoaded();
    act(() => result.current.setSecretInput('apiKey', 'sk-a'));
    mockedPut.mockResolvedValueOnce({ data: { updatedAtByKey: T2 } } as never);
    mockedGet.mockResolvedValue({ data: savedDoc({ updatedAtByKey: T3 }) } as never);
    await act(() => result.current.save({ isStale: () => true }));

    expect(result.current.secretInputs.apiKey ?? '').toBe('');
    expect(result.current.hasUnsavedInput).toBe(false);
    expect(result.current.baseline).toEqual(T2);
  });

  it('유형을 바꿔 저장하는 중 되돌리면 옛 자체 호스팅 선언은 외부로 되돌리고 알린다', async () => {
    const payload = { providerId: 'openai', baseURL: URL, hosting: 'SELF_HOSTED' };
    const { result, finish, edit } = await startSave(
      [(form) => form.setAgentType('sdk'), typeKey('sk-ant')],
      { payload },
    );
    edit((form) => form.reset());
    mockedGet.mockResolvedValue({ data: savedDoc({ agentType: 'sdk', payload: {} }) } as never);
    await finish();

    expect(result.current.agentType).toBe('opencode');
    expect(result.current.savedAgentType).toBe('sdk');
    expect(result.current.payload).toEqual({ ...payload, hosting: 'EXTERNAL' });
    expect(result.current.secretInputs).toEqual({});
    expect(result.current.hostingDemoted).toBe(true);
  });

  it('저장 중 주소를 고쳤는데 그사이 남이 자체 호스팅으로 저장했으면 그 선언을 내 주소에 붙이지 않는다', async () => {
    const { result, finish, edit } = await startSave(typeUrl('https://b.example/v1'));
    edit(typeUrl('https://d.example/v1'));
    const theirs = { providerId: 'openai', baseURL: 'https://c.example/v1', hosting: 'SELF_HOSTED' };
    mockedGet.mockResolvedValue({ data: savedDoc({ payload: theirs, updatedAtByKey: T3 }) } as never);
    await finish();

    expect(result.current.payload.baseURL).toBe('https://d.example/v1');
    expect(result.current.payload.hosting).toBe('EXTERNAL');
    // 내 선언이 내려간 것이 아니라 처음부터 외부였으므로 강등 안내는 없다
    expect(result.current.hostingDemoted).toBe(false);
  });

  describe('PUT 과 재조회 사이 남이 다른 주소로 저장했을 때', () => {
    const MINE = 'https://b.example/v1';
    const theirs = (hosting = 'EXTERNAL') =>
      savedDoc({
        payload: { providerId: 'openai', baseURL: 'https://c.example/v1', hosting },
        updatedAtByKey: T3,
      });

    it('키만 고쳤으면 그 키를 남의 주소에 붙이지 않고 내 주소와 함께 남긴다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b1')]);
      edit(typeKey('sk-b2'));
      mockedGet.mockResolvedValue({ data: theirs('SELF_HOSTED') } as never);
      await finish();

      expect(result.current.payload.baseURL).toBe(MINE);
      expect(result.current.payload.hosting).toBe('EXTERNAL');
      expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b2' });
      expect(result.current.hasUnsavedInput).toBe(true);
      // 「모델 불러오기」가 내 키를 보내는 곳은 내 주소다
      await act(() => result.current.loadModels());
      expect(mockedProbe).toHaveBeenLastCalledWith({ baseURL: MINE, apiKey: 'sk-b2' });
      // 다음 저장은 내 저장의 시각을 기준으로 보내 충돌로 알린다
      expect(result.current.baseline).toEqual(T2);
    });

    it('호스팅만 고쳤으면 자체 호스팅 선언을 내 주소·보낸 키와 함께 남긴다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b')]);
      edit((form) => form.setPayloadField('hosting', 'SELF_HOSTED'));
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await finish();

      expect(result.current.payload.baseURL).toBe(MINE);
      expect(result.current.payload.hosting).toBe('SELF_HOSTED');
      expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
    });

    it('주소를 고쳤으면 보낸 키도 함께 남긴다 — 서버의 키는 남의 주소용이다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b')]);
      edit(typeUrl('https://d.example/v1'));
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await finish();

      expect(result.current.payload.baseURL).toBe('https://d.example/v1');
      expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
    });

    it('저장된 주소의 자체 호스팅 선언도 키만 고쳤으면 내려가지 않는다', async () => {
      const payload = { providerId: 'openai', baseURL: URL, hosting: 'SELF_HOSTED' };
      const { result, finish, edit } = await startSave(typeKey('sk-a'), { payload });
      edit(typeKey('sk-b'));
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await finish();

      expect(result.current.payload).toMatchObject(payload);
      expect(result.current.hostingDemoted).toBe(false);
    });

    it('키를 지우기만 했으면 남길 키가 없으므로 서버 값을 받는다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b')]);
      edit(typeKey(''));
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await finish();

      expect(result.current.payload.baseURL).toBe('https://c.example/v1');
      expect(result.current.hasUnsavedInput).toBe(false);
    });

    it.each([
      ['모델 밖의 설정만 고쳤으면 서버 값을 받는다', false, 'https://c.example/v1', {}],
      ['모델을 고쳤으면 내 주소와 보낸 키를 남긴다', true, MINE, { apiKey: 'sk-b' }],
    ])('호출부에서 %s', async (_name, modelEdited, baseURL, secretInputs) => {
      const { result } = await renderLoaded();
      act(() => typeUrl(MINE)(result.current));
      act(() => typeKey('sk-b')(result.current));
      mockedPut.mockResolvedValueOnce({ data: { updatedAtByKey: T2 } } as never);
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await act(() => result.current.save({ isStale: () => true, isModelEdited: () => modelEdited }));

      expect(result.current.payload.baseURL).toBe(baseURL);
      expect(result.current.secretInputs).toEqual(secretInputs);
    });

    it('내가 고친 주소가 남이 저장한 주소와 같으면 옛 주소로 보낸 키는 비운다 — 서버에 그 주소의 키가 있다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b')]);
      edit(typeUrl('https://c.example/v1'));
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await finish();

      expect(result.current.payload.baseURL).toBe('https://c.example/v1');
      expect(result.current.secretInputs).toEqual({});
      expect(result.current.hasUnsavedInput).toBe(false);
    });

    it('내가 고친 주소가 남이 저장한 주소와 같아도 서버에 키가 없으면 보낸 키를 남긴다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b')]);
      edit(typeUrl('https://c.example/v1'));
      mockedGet.mockResolvedValue({ data: { ...theirs(), secretFieldNames: [] } } as never);
      await finish();

      expect(result.current.secretInputs).toEqual({ apiKey: 'sk-b' });
      expect(result.current.hasUnsavedInput).toBe(true);
    });

    it('내가 고친 주소가 남이 저장한 주소와 같으면 고치지 않은 호스팅은 그 주소의 서버 선언을 받는다', async () => {
      const { result, finish, edit } = await startSave([typeUrl(MINE), typeKey('sk-b')]);
      edit(typeUrl('https://c.example/v1'));
      mockedGet.mockResolvedValue({ data: theirs('SELF_HOSTED') } as never);
      await finish();

      expect(result.current.payload.hosting).toBe('SELF_HOSTED');
      expect(result.current.hasUnsavedInput).toBe(false);
    });

    it('남이 유형만 바꿨으면 건드리지 않은 내 자체 호스팅 선언은 내려가지 않는다', async () => {
      const payload = { providerId: 'openai', baseURL: URL, hosting: 'SELF_HOSTED' };
      const { result, finish, edit } = await startSave(typeKey('sk-a'), { payload });
      edit(typeKey('sk-b'));
      mockedGet.mockResolvedValue({ data: savedDoc({ agentType: 'sdk', payload: {}, updatedAtByKey: T3 }) } as never);
      await finish();

      expect(result.current.agentType).toBe('opencode');
      expect(result.current.payload).toMatchObject(payload);
      expect(result.current.hostingDemoted).toBe(false);
    });

    it('키를 새로 넣지 않고 덮어쓰면 남의 키가 내 주소와 짝지어졌을 수 있다고 알린다', async () => {
      const { result, finish, edit } = await startSave(typeUrl(MINE), { secretFieldNames: ['apiKey'] });
      edit((form) => form.setPayloadField('hosting', 'SELF_HOSTED'));
      mockedGet.mockResolvedValue({ data: theirs() } as never);
      await finish();
      mockedPut.mockResolvedValueOnce({ data: { updatedAtByKey: T3 } } as never);
      await act(() => result.current.save({ overwrite: true }));

      expect(result.current.secretNotice).toBe(KEPT_SECRET_TARGET_NOTICE);
    });
  });

  it('저장 중 저장 전 주소로 돌아와 다시 고른 자체 호스팅은 남는다', async () => {
    const payload = { providerId: 'openai', baseURL: URL, hosting: 'EXTERNAL' };
    const { result, finish, edit } = await startSave(typeUrl('https://b.example/v1'), { payload });
    edit(typeUrl(URL));
    edit((form) => form.setPayloadField('hosting', 'SELF_HOSTED'));
    mockedGet.mockResolvedValue({ data: savedDoc({ payload: { ...payload, baseURL: 'https://b.example/v1' } }) } as never);
    await finish();

    expect(result.current.payload).toMatchObject({ baseURL: URL, hosting: 'SELF_HOSTED' });
    expect(result.current.hostingDemoted).toBe(false);
  });

  it('저장 중 새 주소로 바꾼 뒤 다시 고른 자체 호스팅은 남는다', async () => {
    const payload = { providerId: 'openai', baseURL: URL, hosting: 'EXTERNAL' };
    const sent = 'https://b.example/v1';
    const next = 'https://c.example/v1';
    const declare = (form: Form) => form.setPayloadField('hosting', 'SELF_HOSTED');
    const { result, finish, edit } = await startSave([typeUrl(sent), declare], { payload });
    edit(typeUrl(next));
    expect(result.current.payload.hosting).toBe('EXTERNAL');
    edit(declare);
    mockedGet.mockResolvedValue({
      data: savedDoc({ payload: { ...payload, baseURL: sent, hosting: 'SELF_HOSTED' } }),
    } as never);
    await finish();

    expect(result.current.payload.baseURL).toBe(next);
    expect(result.current.payload.hosting).toBe('SELF_HOSTED');
    expect(result.current.hostingDemoted).toBe(false);
  });

  it.each([
    ['같은 주소면 불러온 모델 목록을 둔다', URL, ['gpt-4o']],
    ['서버가 다른 주소를 돌려주면 불러온 모델 목록을 버린다', 'https://c.example/v1', null],
  ])('저장 중 다른 칸을 고친 뒤 %s', async (_name, baseURL, models) => {
    const { result, finish, edit } = await startSave(typeKey('sk-a'));
    await act(() => result.current.loadModels());
    edit((form) => form.setPayloadField('reasoningEffort', 'high'));
    mockedGet.mockResolvedValue({ data: savedDoc({ payload: { providerId: 'openai', baseURL } }) } as never);
    await finish();

    expect(result.current.payload.reasoningEffort).toBe('high');
    expect(result.current.models).toEqual(models);
  });

  it('저장 중 편집이 없으면 지금처럼 서버 값으로 바꾼다', async () => {
    const { result, finish } = await startSave(typeKey('sk-a'));
    mockedGet.mockResolvedValue({ data: savedDoc({ updatedAtByKey: T3 }) } as never);
    await finish();

    expect(result.current.secretInputs).toEqual({});
    expect(result.current.hasUnsavedInput).toBe(false);
    expect(result.current.baseline).toEqual(T3);
  });
});
