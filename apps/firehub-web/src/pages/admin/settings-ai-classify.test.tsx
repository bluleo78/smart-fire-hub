/**
 * AI 분류 전용 공급자 탭(#707) E2E → vitest 이전 (WD-1435 Task 2) — `e2e/pages/admin/ai-classify-settings.spec.ts`.
 *
 * 판정: 문구·요청 본문(PUT 에 모델이 실리는가)·dirty/되돌리기·진행 중 입력 변경 시 늦은 응답 폐기는 모두
 * 「happy-dom 에서 거짓 통과하거나 잴 수 없는가」에 해당하지 않아 vitest 로 옮겼다.
 * E2E 에는 화면당 `@wiring` 1건(설정하기 → 저장 → 설정 상태)만 남긴다.
 *
 * 응답을 붙잡아 두는 시험(#721)의 「아무것도 나타나지 않음」 단언 앞에는 실제 시간 대기가 있다 —
 * 기다릴 양성 신호가 없어서(응답이 버려지는 것이 기대 결과) 응답 처리 시간을 한 번 흘려 준다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { createAiClassifyCredential, createAiCredential } from '../../../e2e/factories/admin.factory';
import { chooseOption, createGate, sleep } from './adminShared.test-helpers';
import { LOAD } from './adminTest.test-helpers';
import {
  aiAuthStatusServer,
  aiClassifyServer,
  aiCredentialFailure,
  aiCredentialServer,
  conflictResponse,
  gatedPost,
  renderSettings,
} from './settingsTest.test-helpers';

const USING_CHAT = 'AI 에이전트 설정을 사용 중입니다.';
/** 채팅 탭과 같은 미설정 경고(`AiUnconfiguredNotice`) — 전체 문자열로 고정한다 */
const NOT_CONFIGURED = 'AI 설정이 없습니다. 설정해야 AI 기능을 쓸 수 있습니다.';
const CLEAR_LABEL = '분류 전용 설정 해제';
const CLEAR_BODY =
  '분류 전용 인증·키·모델이 삭제되고, AI 분류는 AI 에이전트 설정으로 실행됩니다. 저장된 API 키는 복구할 수 없습니다.';
/** `useAiCredentialForm` 이 "저장은 됐는데 다시 못 읽었다"에 쓰는 문구 */
const STALE_NOTICE =
  '저장은 완료됐지만 화면을 다시 읽지 못했습니다. 지금 보이는 값은 서버 상태와 다를 수 있습니다 — 새로고침하세요.';

/** 분류 탭 패널 — 토스트에도 같은 문구가 뜰 수 있어 단언은 패널 안으로 좁힌다 */
const panel = () => screen.getByRole('tabpanel', { name: 'AI 분류' });
const byId = (id: string) => panel().querySelector(`#${id}`) as HTMLElement;
const savedChatCredential = () =>
  aiCredentialServer(createAiCredential({ agentType: 'cli-api', configured: true, secretFieldNames: ['apiKey'] })).handlers;

/** 분류 서버 핸들러와 함께 설정 화면을 열어 AI 분류 탭까지 간다 */
async function openClassify(classify: ReturnType<typeof aiClassifyServer>, extra: Parameters<typeof renderSettings>[0] = {}) {
  const view = renderSettings({ ...extra, handlers: [...(extra.handlers ?? []), ...classify.handlers, ...savedChatCredential()] });
  await view.user.click(await screen.findByRole('tab', { name: 'AI 분류' }, LOAD));
  await within(await screen.findByRole('tabpanel', { name: 'AI 분류' })).findByText('분류 모델 설정', {}, LOAD);
  return view;
}

/** 미설정 → 「분류 전용 설정하기」를 눌러 폼을 연다 */
async function openForm(view: Awaited<ReturnType<typeof openClassify>>) {
  await view.user.click(within(panel()).getByRole('button', { name: '분류 전용 설정하기' }));
  await within(panel()).findByText('AI 분류에 사용할 에이전트 유형');
}

/** 설정됨(sdk + oauthToken + Haiku) 응답 */
const configuredSdk = () =>
  createAiClassifyCredential({ configured: true, secretFieldNames: ['oauthToken'], model: 'claude-haiku-4-5' });

describe('설정 AI 분류 — 미설정·설정 화면', () => {
  it('미설정이면 채팅 설정 사용 배너에 채팅의 에이전트 유형·모델을 보여준다', async () => {
    await openClassify(aiClassifyServer());

    const p = within(panel());
    expect(p.getByText(USING_CHAT, { exact: true })).toBeVisible();
    expect(p.getByText('Claude API', { exact: true })).toBeVisible(); // AGENT_TYPE_LABELS['cli-api']
    expect(p.getByText('claude-sonnet-5')).toBeVisible();
    expect(p.getByRole('button', { name: '분류 전용 설정하기' })).toBeVisible();
    expect(byId('ai-classify-agent-type')).toBeNull();
    expect(p.queryByRole('button', { name: CLEAR_LABEL })).toBeNull();
  });

  it('채팅 자격증명이 미설정이면 「사용 중입니다」 대신 미설정 안내를 보여주고 값 표를 안 그린다', async () => {
    await openClassify(aiClassifyServer(), {
      handlers: [...aiCredentialServer(createAiCredential({ configured: false })).handlers], // openClassify 이 늘 덧붙이는 configured:true 핸들러보다 앞 → 이긴다
    });
    const p = within(panel());
    expect(p.queryByText('AI 에이전트 설정을 사용 중입니다.')).toBeNull();
    expect(p.getByText(NOT_CONFIGURED, { exact: true })).toBeVisible();
    // 값 표(dt 라벨)를 그리지 않는다
    expect(p.queryByText('호스팅 위치')).toBeNull();
    expect(p.queryByText('에이전트 유형')).toBeNull();
    expect(p.getByRole('button', { name: '분류 전용 설정하기' })).toBeVisible();
  });

  // 채팅 조회가 실패(500)·거부(403)면 configured 가 의미 없다 — 어느 쪽으로도 단정하지 않고 버튼만 남긴다.
  it.each([500, 403])('채팅 자격증명 조회가 %i 이면 사용 중·미설정 어느 쪽도 단정하지 않는다', async (status) => {
    await openClassify(aiClassifyServer(), { handlers: [aiCredentialFailure(status)] });
    const p = within(panel());
    expect(p.queryByText(USING_CHAT, { exact: true })).toBeNull();
    expect(p.queryByText(NOT_CONFIGURED)).toBeNull();
    expect(p.queryByText('에이전트 유형')).toBeNull();
    expect(p.getByRole('button', { name: '분류 전용 설정하기' })).toBeVisible();
  });

  /**
   * 채팅 자격증명을 처음 저장한 직후 재조회가 실패하면 채팅 폼은 옛 값(configured:false)을 들고 있다 —
   * 이때 분류 탭이 「AI 설정이 없습니다」를 단정하면 방금 저장한 설정과 어긋난다. 모르는 상태로 보고 배너를 그리지 않는다.
   */
  it('채팅 자격증명 저장 뒤 재조회가 실패하면 분류 탭은 미설정 경고를 단정하지 않는다', async () => {
    const chat = aiCredentialServer(createAiCredential({ agentType: 'sdk', configured: false, payload: {}, secretFieldNames: [] }));
    const view = renderSettings({
      handlers: [
        // 앞에 둔 핸들러가 이긴다 — PUT 이후의 채팅 GET 만 500 으로 떨군다.
        http.get('/api/v1/settings/ai-credential', () =>
          chat.puts.length > 0 ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : undefined,
        ),
        ...chat.handlers,
        ...aiClassifyServer().handlers,
        aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' })).handler,
      ],
    });
    await waitFor(() => expect(document.getElementById('ai-cred-oauth-token')).not.toBeNull(), LOAD);
    await view.user.click(document.getElementById('ai-cred-oauth-token') as HTMLElement);
    await view.user.paste('sk-ant-oat01-first');
    await view.user.click(within(screen.getByRole('tabpanel', { name: 'AI 에이전트' })).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(chat.puts).toHaveLength(1));
    expect(await screen.findByText(STALE_NOTICE, {}, LOAD)).toBeVisible();

    await view.user.click(screen.getByRole('tab', { name: 'AI 분류' }));
    const p = within(await screen.findByRole('tabpanel', { name: 'AI 분류' }));
    expect(await p.findByRole('button', { name: '분류 전용 설정하기' }, LOAD)).toBeVisible();
    expect(p.queryByText(NOT_CONFIGURED)).toBeNull();
    expect(p.queryByText(USING_CHAT, { exact: true })).toBeNull();
  });

  it('설정하기 → sdk + 토큰 + Haiku 저장 시 PUT 에 모델이 실리고 설정 상태로 바뀐다', async () => {
    const classify = aiClassifyServer(() => (classify.puts.length > 0 ? configuredSdk() : createAiClassifyCredential()));
    const view = await openClassify(classify);
    await openForm(view);
    const p = within(panel());
    // 분류 탭에는 채팅 탭의 "AI 설정이 없습니다" 경고도, 인증 확인 버튼도 없다.
    expect(p.queryByText(NOT_CONFIGURED)).toBeNull();
    expect(p.queryByRole('button', { name: '인증 확인' })).toBeNull();

    await view.user.click(byId('ai-classify-oauth-token'));
    await view.user.paste('sk-ant-oat01-classify');
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Haiku 4.5');
    await view.user.click(p.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(classify.puts).toHaveLength(1));
    expect(classify.puts[0]).toEqual({
      agentType: 'sdk',
      payload: {},
      secret: { oauthToken: 'sk-ant-oat01-classify' },
      model: 'claude-haiku-4-5',
      expectedUpdatedAt: {},
    });
    // 재조회가 configured:true 를 반영하면 배너가 사라지고 해제 버튼이 나타난다
    expect(await p.findByRole('button', { name: CLEAR_LABEL })).toBeVisible();
    expect(p.queryByText(USING_CHAT, { exact: true })).toBeNull();
  });

  it('모델 없이 저장하면 화면이 막고 PUT 을 보내지 않는다', async () => {
    const classify = aiClassifyServer();
    const view = await openClassify(classify);
    await openForm(view);
    await view.user.click(byId('ai-classify-oauth-token'));
    await view.user.paste('sk-ant-oat01-x');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));

    expect(await within(panel()).findByText('분류 모델을 선택하세요', { exact: true })).toBeVisible();
    await sleep(100); // 오류가 동기로 뜨므로, 뒤늦게 나가는 요청이 없는지 한 번 흘려 본다
    expect(classify.puts).toHaveLength(0);
  });

  it('서버 400 메시지를 그대로 보여준다', async () => {
    const rejection =
      'AI 모델(gpt)이 opencode 형식(공급자/모델)이 아니거나 선택한 공급자와 일치하지 않습니다. 관리자 설정에서 모델을 다시 선택하세요.';
    const classify = aiClassifyServer();
    const view = await openClassify(classify, {
      handlers: [http.put('/api/v1/settings/ai-classify-credential', () => HttpResponse.json({ message: rejection }, { status: 400 }))],
    });
    await openForm(view);
    await view.user.click(byId('ai-classify-oauth-token'));
    await view.user.paste('sk-ant-oat01-x');
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Haiku 4.5');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));

    expect(await screen.findByText(rejection, {}, LOAD)).toBeVisible();
  });
});

describe('설정 AI 분류 — opencode 모델 불러오기', () => {
  /** 분류 전용 설정을 opencode + OpenAI + URL + 키로 채운다 */
  async function fillOpencode(view: Awaited<ReturnType<typeof openClassify>>, baseUrl: string) {
    await openForm(view);
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'OpenCode');
    await chooseOption(view.user, byId('ai-classify-provider'), 'OpenAI');
    await view.user.click(byId('ai-classify-base-url'));
    await view.user.paste(baseUrl);
    await view.user.click(byId('ai-classify-opencode-api-key'));
    await view.user.paste('sk-classify');
  }

  it('opencode 의 모델 불러오기는 분류 probe 로만 가고 채팅 probe 는 부르지 않는다', async () => {
    let chatProbes = 0;
    const classify = aiClassifyServer(createAiClassifyCredential(), { ok: true, models: ['gpt-4o-mini'], message: null });
    const view = await openClassify(classify, {
      handlers: [
        http.post('/api/v1/settings/ai-credential/probe', () => {
          chatProbes += 1;
          return HttpResponse.json({ ok: true, models: [], message: null });
        }),
      ],
    });
    await fillOpencode(view, 'https://gw.example/v1');
    await view.user.click(within(panel()).getByRole('button', { name: '모델 불러오기' }));

    await waitFor(() => expect(classify.probes).toHaveLength(1));
    expect(classify.probes[0]).toEqual({ baseURL: 'https://gw.example/v1', apiKey: 'sk-classify' });
    expect(chatProbes).toBe(0);

    await chooseOption(view.user, byId('ai-classify-model'), 'gpt-4o-mini');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(classify.puts).toHaveLength(1));
    expect(classify.puts[0]).toMatchObject({ agentType: 'opencode', model: 'openai/gpt-4o-mini' });
  });

  /** 진행 중에 URL 을 바꾼 뒤 응답이 도착하는 순서를 시험이 만든다 */
  async function startGatedProbe(body: { ok: boolean; models: string[]; message: string | null }) {
    const probe = gatedPost('/settings/ai-classify-credential/probe', { body });
    const view = await openClassify(aiClassifyServer(createAiClassifyCredential()), { handlers: [probe.handler] });
    await fillOpencode(view, 'https://gateway-a.example.com/v1');
    await view.user.click(within(panel()).getByRole('button', { name: '모델 불러오기' }));
    await waitFor(() => expect(probe.hits()).toBe(1));
    return { view, probe };
  }

  it('모델 불러오기 중 기본 URL 을 바꾸면 늦게 도착한 옛 URL 의 목록을 채우지 않고, 진행 중엔 버튼이 잠긴다(#721)', async () => {
    const { view, probe } = await startGatedProbe({ ok: true, models: ['a-model-1', 'a-model-2'], message: null });
    expect(within(panel()).getByRole('button', { name: '불러오는 중...' })).toBeDisabled();

    await view.user.clear(byId('ai-classify-base-url'));
    await view.user.paste('https://gateway-b.example.com/v1');
    // 옛 요청은 버려졌다 — 버튼은 곧바로 새 URL 용으로 되돌아온다.
    await waitFor(() => expect(within(panel()).getByRole('button', { name: '모델 불러오기' })).toBeEnabled());
    probe.release();
    await sleep(150);

    expect(within(panel()).queryByText(/✓ 모델 \d+개/)).toBeNull();
    expect(within(panel()).getByPlaceholderText('먼저 모델을 불러오세요')).toBeVisible();
    expect(probe.hits()).toBe(1);
  });

  it('모델 불러오기 중 기본 URL 을 바꾸면 늦게 도착한 옛 URL 의 실패를 붙이지 않는다(#721)', async () => {
    const failure = '게이트웨이 A 가 자격증명을 거부했습니다.';
    const { view, probe } = await startGatedProbe({ ok: false, models: [], message: failure });

    await view.user.clear(byId('ai-classify-base-url'));
    await view.user.paste('https://gateway-b.example.com/v1');
    probe.release();
    await sleep(150);

    expect(within(panel()).queryByText(failure)).toBeNull();
    expect(within(panel()).queryByRole('button', { name: '직접 입력으로 전환' })).toBeNull();
    expect(within(panel()).getByPlaceholderText('먼저 모델을 불러오세요')).toBeVisible();
  });
});

describe('설정 AI 분류 — 해제·재조회 실패', () => {
  it('설정 해제는 확인창을 거쳐 DELETE 를 보내고 미설정 배너로 돌아온다', async () => {
    const classify = aiClassifyServer(() =>
      classify.deleteCount() > 0
        ? createAiClassifyCredential()
        : createAiClassifyCredential({ configured: true, agentType: 'cli-api', secretFieldNames: ['apiKey'], model: 'claude-haiku-4-5' }),
    );
    const view = await openClassify(classify);

    await view.user.click(await within(panel()).findByRole('button', { name: CLEAR_LABEL }));
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: CLEAR_LABEL })).toBeVisible();
    expect(within(dialog).getByText(CLEAR_BODY, { exact: true })).toBeVisible();
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(classify.deleteCount()).toBe(0);

    await view.user.click(within(panel()).getByRole('button', { name: CLEAR_LABEL }));
    dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: CLEAR_LABEL }));
    await waitFor(() => expect(classify.deleteCount()).toBe(1));
    expect(await within(panel()).findByText(USING_CHAT, { exact: true })).toBeVisible();
  });

  /**
   * 저장은 성공했는데 직후 재조회가 실패한 상태 — 「취소」를 내주면 폼이 접히며 "AI 에이전트 설정을 사용 중"이라는
   * 거짓 배너가 뜬다(분류 전용 설정은 실제로 저장돼 쓰이는 중). 그래서 취소 자체를 내주지 않는다.
   */
  it('저장 후 재조회가 실패하면 경고 배너만 남고 취소로 미설정 화면에 빠지지 않는다', async () => {
    const classify = aiClassifyServer();
    const view = await openClassify(classify, {
      // 앞에 둔 핸들러가 이긴다 — PUT 이후의 GET 만 500 으로 떨군다.
      handlers: [
        http.get('/api/v1/settings/ai-classify-credential', () =>
          classify.puts.length > 0 ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : undefined,
        ),
      ],
    });
    await openForm(view);
    await view.user.click(byId('ai-classify-oauth-token'));
    await view.user.paste('sk-ant-oat01-stale');
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Haiku 4.5');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(classify.puts).toHaveLength(1));
    expect(classify.puts[0]).toMatchObject({ agentType: 'sdk', model: 'claude-haiku-4-5' });

    const p = within(panel());
    expect(await p.findByText(STALE_NOTICE, { exact: true })).toBeVisible();
    expect(p.queryByRole('button', { name: '취소' })).toBeNull();
    expect(p.queryByRole('button', { name: CLEAR_LABEL })).toBeNull();
    // 폼은 그대로 펼쳐져 있고, 거짓 미설정 배너는 없다.
    expect(byId('ai-classify-model')).toBeVisible();
    expect(p.queryByText(USING_CHAT, { exact: true })).toBeNull();
  });
});

describe('설정 AI 분류 — 유형·모델 편집(dirty·되돌리기)', () => {
  /**
   * #724 — 설정된 탭에서 유형을 구경만 하고 저장된 유형으로 돌아오면 저장된 모델이 복원되고 dirty 가 풀려야 한다.
   * 예전에는 돌아올 때도 모델을 비워 아무것도 안 바꿨는데 저장이 활성으로 남았다.
   */
  it('설정된 상태에서 유형을 바꿨다 저장된 유형으로 돌아오면 저장된 모델이 복원되고 dirty 가 풀린다(#724)', async () => {
    const classify = aiClassifyServer(configuredSdk());
    const view = await openClassify(classify);
    const p = within(panel());
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    const save = () => p.getByRole('button', { name: '저장' });
    expect(save()).toBeDisabled();

    // 다른 유형으로 — 모델 형식이 달라질 수 있으므로 비우는 것은 의도된 동작이다.
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude API');
    expect(byId('ai-classify-model')).toHaveTextContent('모델을 선택하세요');
    expect(save()).toBeEnabled();

    // 저장된 유형으로 복귀 — 저장값과 같은 화면이어야 한다.
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude Agent SDK');
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5');
    expect(save()).toBeDisabled();
    expect(p.getByRole('button', { name: '되돌리기' })).toBeDisabled();
    expect(classify.puts).toHaveLength(0);
  });

  /** #724 — 설정된 탭에도 편집을 버릴 수단(되돌리기)이 있어야 한다. 네트워크 없이 유형·비밀 입력·모델을 저장값으로 돌린다. */
  it('설정된 상태의 되돌리기는 유형·비밀 입력·모델 편집을 저장값으로 돌린다(#724)', async () => {
    const classify = aiClassifyServer(configuredSdk());
    const view = await openClassify(classify);
    const p = within(panel());
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    const save = () => p.getByRole('button', { name: '저장' });
    const revert = () => p.getByRole('button', { name: '되돌리기' });
    expect(revert()).toBeDisabled(); // 편집이 없으면 되돌릴 것도 없다

    // 유형 전환 + 새 유형의 비밀 입력 — 저장값과 전혀 다른 화면
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude API');
    await view.user.click(byId('ai-classify-api-key'));
    await view.user.paste('sk-ant-api03-discard');
    expect(revert()).toBeEnabled();
    await view.user.click(revert());

    expect(byId('ai-classify-agent-type')).toHaveTextContent('Claude Agent SDK');
    // sdk 유형에도 API 키 칸이 있다 — 되돌린 뒤에는 방금 친 값이 남아 있으면 안 된다.
    expect((byId('ai-classify-api-key') as HTMLInputElement).value).toBe('');
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5');
    expect(save()).toBeDisabled();
    expect(revert()).toBeDisabled();

    // 모델만 바꾼 편집도 되돌린다.
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
    expect(save()).toBeEnabled();
    await view.user.click(revert());
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5');
    expect(save()).toBeDisabled();
    // 해제 버튼은 그대로 남아 있고, 서버로는 아무것도 가지 않았다.
    expect(p.getByRole('button', { name: CLEAR_LABEL })).toBeVisible();
    expect(classify.puts).toHaveLength(0);
    expect(classify.deleteCount()).toBe(0);
  });

  /**
   * #730 — 모델 Select 는 폼 모델이 빈 값이 되면 반드시 placeholder 로 돌아가야 한다. 예전에는 빈 값에 value={undefined} 를 넘겨
   * 비제어 모드가 되며 그 사이 고른 모델이 내부 상태에 남아 이후 비워질 때마다 옛 이름이 되살아났다.
   */
  it('빈 상태에서 골랐던 모델이, 유형을 오간 뒤 모델이 비워졌을 때 다시 나타나지 않는다(#730)', async () => {
    const classify = aiClassifyServer(configuredSdk());
    const view = await openClassify(classify);
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));

    // 다른 유형으로 가서(모델 비워짐) 모델을 하나 고른다 — 이때 고른 값이 남는 것이 결함이었다.
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude API');
    expect(byId('ai-classify-model')).toHaveTextContent('모델을 선택하세요');
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Sonnet 5');

    // 저장된 유형으로 복귀(저장값 복원) 후 다시 다른 유형으로 — 모델은 비워져 있어야 한다.
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude Agent SDK');
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5');
    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude API');
    expect(byId('ai-classify-model')).toHaveTextContent('모델을 선택하세요');

    // 화면과 폼 상태가 같다 — 저장은 모델 필수 오류로 막히고, 그때도 칸은 placeholder 다.
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));
    expect(await within(panel()).findByText('분류 모델을 선택하세요', { exact: true })).toBeVisible();
    expect(byId('ai-classify-model')).toHaveTextContent('모델을 선택하세요');
    expect(classify.puts).toHaveLength(0);
  });

  /** #730 변형 — 미설정 편집에서도 다른 유형에서 고른 모델이 유형 복귀 뒤에 남아 보이면 "모델은 골라져 있는데 저장 비활성"인 모순 화면이 된다. */
  it('미설정 편집에서 다른 유형에서 고른 모델이 유형 복귀 뒤 남아 보이지 않는다(#730)', async () => {
    const classify = aiClassifyServer();
    const view = await openClassify(classify);
    await openForm(view);
    expect(byId('ai-classify-model')).toHaveTextContent('모델을 선택하세요');

    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude API');
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Sonnet 5');

    await chooseOption(view.user, byId('ai-classify-agent-type'), 'Claude Agent SDK');
    expect(byId('ai-classify-model')).toHaveTextContent('모델을 선택하세요');
    expect(classify.puts).toHaveLength(0);
  });
});

describe('설정 AI 분류 — 편집 충돌 (WD-2011)', () => {
  const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' }, LOAD);

  /** 기준이 실린 해제는 409, 기준 없는 해제는 204 — 지운 뒤 조회는 미설정을 돌려준다 */
  async function openClearConflicted() {
    const bodies: string[] = [];
    let cleared = false;
    const classify = aiClassifyServer(() => (cleared ? createAiClassifyCredential() : configuredSdk()));
    const view = await openClassify(classify, {
      handlers: [
        http.delete('/api/v1/settings/ai-classify-credential', async ({ request }) => {
          const body = await request.text();
          bodies.push(body);
          if (body.includes('expectedUpdatedAt')) return conflictResponse();
          cleared = true;
          return new HttpResponse(null, { status: 204 });
        }),
      ],
    });
    await view.user.click(await within(panel()).findByRole('button', { name: CLEAR_LABEL }));
    const confirm = await screen.findByRole('alertdialog', { name: CLEAR_LABEL }, LOAD);
    await view.user.click(within(confirm).getByRole('button', { name: CLEAR_LABEL }));
    const dialog = await conflictDialog();
    return { view, dialog, bodies };
  }

  it('해제 충돌은 해제 문구의 창을 띄우고, 「그래도 해제」는 기준 없이 지워 「분류 전용 설정하기」로 간다', async () => {
    const { view, dialog, bodies } = await openClearConflicted();
    expect(JSON.parse(bodies[0]).expectedUpdatedAt).toEqual(configuredSdk().updatedAtByKey);
    expect(dialog).toHaveTextContent('AI 분류 설정을 변경해 해제하지 않았습니다.');
    expect(dialog).toHaveTextContent('「그래도 해제」는 먼저 저장된 변경까지 모두 삭제합니다.');
    expect(within(dialog).queryByRole('button', { name: '내 변경으로 덮어쓰기' })).toBeNull();

    await view.user.click(within(dialog).getByRole('button', { name: '그래도 해제' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(bodies).toEqual([expect.any(String), '']);
    await waitFor(
      () => expect(document.activeElement).toBe(within(panel()).getByRole('button', { name: '분류 전용 설정하기' })),
      LOAD,
    );
  });

  it('저장 뒤 저장돼 있던 토큰이 사라졌으면 지속 배너로 알린다', async () => {
    let saved = false;
    const classify = aiClassifyServer(() => ({ ...configuredSdk(), secretFieldNames: saved ? [] : ['oauthToken'] }));
    const view = await openClassify(classify, {
      handlers: [
        http.put('/api/v1/settings/ai-classify-credential', () => {
          saved = true;
          return HttpResponse.json({ updatedAtByKey: {} });
        }),
      ],
    });
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));

    expect(await within(panel()).findByText('저장된 OAuth 토큰이 없습니다 — 다시 입력해 저장하세요', {}, LOAD))
      .toBeInTheDocument();
  });

  it('저장 충돌의 「다시 불러오기」는 최신 모델을 보여주고 창을 닫는다', async () => {
    let rejected = false;
    const classify = aiClassifyServer(() => ({ ...configuredSdk(), model: rejected ? 'claude-opus-4-8' : 'claude-haiku-4-5' }));
    const view = await openClassify(classify, {
      handlers: [
        http.put('/api/v1/settings/ai-classify-credential', () => {
          rejected = true;
          return conflictResponse();
        }),
      ],
    });
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));
    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('이 AI 분류 설정은 편집을 시작한 뒤');

    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(byId('ai-classify-model')).toHaveTextContent('Claude Opus 4.8');
  });

  it('「다시 불러오기」의 최신 값이 미설정(남이 해제)이면 요약 화면으로 돌아간다', async () => {
    let rejected = false;
    const classify = aiClassifyServer(() => (rejected ? createAiClassifyCredential() : configuredSdk()));
    const view = await openClassify(classify, {
      handlers: [
        http.put('/api/v1/settings/ai-classify-credential', () => {
          rejected = true;
          return conflictResponse();
        }),
      ],
    });
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
    await view.user.click(within(panel()).getByRole('button', { name: '저장' }));

    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(within(panel()).getByRole('button', { name: '분류 전용 설정하기' })).toBeInTheDocument();
    expect(document.getElementById('ai-classify-model')).toBeNull();
  });

  it.each([
    ['저장', '저장'],
    ['해제', '해제'],
  ])('%s 중 다른 탭으로 옮겨 가면 토스트로 알린다', async (kind, verb) => {
    const gate = createGate();
    const held = async () => {
      await gate.promise;
      return conflictResponse();
    };
    const view = await openClassify(aiClassifyServer(configuredSdk()), {
      handlers: [
        http.put('/api/v1/settings/ai-classify-credential', held),
        http.delete('/api/v1/settings/ai-classify-credential', held),
      ],
    });
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    if (kind === '저장') {
      await chooseOption(view.user, byId('ai-classify-model'), 'Claude Sonnet 5');
      await view.user.click(within(panel()).getByRole('button', { name: '저장' }));
    } else {
      await view.user.click(within(panel()).getByRole('button', { name: CLEAR_LABEL }));
      const confirm = await screen.findByRole('alertdialog', { name: CLEAR_LABEL }, LOAD);
      await view.user.click(within(confirm).getByRole('button', { name: CLEAR_LABEL }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    }
    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    gate.release();

    expect(
      await screen.findByText(
        `AI 분류 설정이 ${verb}되지 않았습니다. 편집하는 동안 다른 곳에서 먼저 바뀌었습니다 — AI 분류 탭에서 확인하세요.`,
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });
});

describe('설정 AI 분류 — 저장 중 고친 입력 (WD-2034)', () => {
  it('저장 응답을 기다리는 동안 다시 친 API 키가 칸에 남고, 다시 저장하면 그 키가 나간다', async () => {
    const gate = createGate();
    const bodies: { secret: Record<string, string> }[] = [];
    const view = await openClassify(aiClassifyServer(configuredSdk()), {
      handlers: [
        // 첫 PUT 응답만 붙잡는다.
        http.put('/api/v1/settings/ai-classify-credential', async ({ request }) => {
          bodies.push((await request.json()) as { secret: Record<string, string> });
          if (bodies.length === 1) await gate.promise;
          return HttpResponse.json({ updatedAtByKey: {} });
        }),
      ],
    });
    await waitFor(() => expect(byId('ai-classify-model')).toHaveTextContent('Claude Haiku 4.5'));
    const keyInput = () => byId('ai-classify-api-key') as HTMLInputElement;
    const save = () => within(panel()).getByRole('button', { name: '저장' });
    await view.user.click(keyInput());
    await view.user.paste('sk-ant-api03-first');
    await view.user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));

    await view.user.clear(keyInput());
    await view.user.paste('sk-ant-api03-second');
    gate.release();

    // 저장이 끝난 뒤(버튼이 다시 켜짐)에도 새로 친 값이 남는다.
    expect(await screen.findByText('저장했습니다.', {}, LOAD)).toBeInTheDocument();
    expect(keyInput().value).toBe('sk-ant-api03-second');
    await waitFor(() => expect(save()).toBeEnabled());

    await view.user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].secret).toEqual({ apiKey: 'sk-ant-api03-second' });
  });
});
