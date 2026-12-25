/**
 * 설정 AI 에이전트 탭(테넌트 AI 자격증명·동작 설정) E2E → vitest 이전 (WD-1435 Task 2) —
 * `e2e/pages/admin/tenant-ai-settings.spec.ts`.
 *
 * 판정: 유형별 폼·미설정/조회실패/권한 안내 문구, 저장 요청 모양(손대지 않은 비밀 생략·model 동봉·PUT 한 번), 인증 배지(저장값 기준)와
 * 늦은 응답 폐기(#721·#722), WD-59 공급자별 비활성은 happy-dom + MSW 로 재현된다.
 * E2E 에 남긴 것: 화면당 `@wiring` 1건(미설정 → 첫 저장), 375px 에서 키 칸 폭·버튼 줄바꿈(`@layout` — WD-358).
 *
 * 응답을 붙잡는 시험의 「일어나지 않았다」 단언 앞 `sleep` 은 응답 처리 시간을 한 번 흘려 주는 것이다 —
 * 버려지는 것이 기대 결과라 기다릴 양성 신호가 없다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { server as mswServer } from '@/test/msw/server';
import type { AiCredentialResponse } from '@/types/settings';

import { createAiCredential, createAiSettings } from '../../../e2e/factories/admin.factory';
import { chooseOption, createGate, fill, sleep } from './adminShared.test-helpers';
import { LOAD } from './adminTest.test-helpers';
import {
  aiAuthStatusServer,
  aiCredentialFailure,
  aiCredentialServer,
  aiProbeHandler,
  captureSettingsPut,
  conflictResponse,
  gatedPost,
  renderSettings,
  settingsGetHandler,
} from './settingsTest.test-helpers';
import { API } from './userTest.test-helpers';

/** 테넌트에 자격증명이 없을 때(`configured:false`)의 안내 — 미설정은 곧 AI 중단이다(#706). 전체 문자열로 고정한다. */
const NOT_CONFIGURED_NOTE = 'AI 설정이 없습니다. 설정해야 AI 기능을 쓸 수 있습니다.';
const SECRET_SET_HINT = '현재 값이 설정되어 있습니다. 바꾸려면 새 값을 입력하세요 — 비워 두면 현재 값이 그대로 유지됩니다.';
const UNSUPPORTED = '현재 공급자에서는 적용되지 않습니다';

const $id = (id: string) => document.getElementById(id) as HTMLInputElement;
/** 필드 한 개를 감싸는 컨테이너(라벨·입력·힌트·배지) */
const fieldBox = (id: string) => $id(id).closest('div.space-y-2') as HTMLElement;
/** 자격증명 `fieldset`(legend 「자격증명」) — 「재정의 해제」·배지 같은 부재 단언을 이 안으로 좁힌다 */
const credentialGroup = () => screen.getByRole('group', { name: '자격증명' });
const aiPanel = () => screen.getByRole('tabpanel', { name: 'AI 에이전트' });
const saveButton = () => screen.getByRole('button', { name: '저장' });

/** AI 탭을 그리고 자격증명 폼(유형 선택)이 나타날 때까지 기다린다. 조회 실패 시험은 `ready` 를 바꾼다 */
async function openAi(handlers: RequestHandler[] = [], ready = 'ai-cred-agent-type') {
  const view = renderSettings({ handlers });
  await waitFor(() => expect(document.getElementById(ready)).not.toBeNull(), LOAD);
  return view;
}

const pickAgentType = (view: Awaited<ReturnType<typeof openAi>>, label: string) =>
  chooseOption(view.user, $id('ai-cred-agent-type'), label);

const OPENCODE_CREDENTIAL = createAiCredential({
  agentType: 'opencode',
  configured: true,
  payload: { providerId: 'openai', baseURL: 'https://api.openai.com/v1' },
  secretFieldNames: ['apiKey'],
});
const SDK_CREDENTIAL = createAiCredential({ agentType: 'sdk', configured: true, payload: {}, secretFieldNames: ['oauthToken'] });
const SDK_BOTH = createAiCredential({ agentType: 'sdk', configured: true, secretFieldNames: ['oauthToken', 'apiKey'] });

describe('설정 AI 에이전트 — 자격증명 미설정·저장', () => {
  /** #706 핵심 — 미설정 테넌트는 안내 + 직접 설정 폼을 보고, 첫 저장은 PUT 한 번으로 끝난다(DELETE 없음). */
  it('미설정(configured:false)이면 안내와 직접 설정 폼이 보이고, 저장은 PUT 한 번뿐 — DELETE 는 없다', async () => {
    const cred = aiCredentialServer(() =>
      cred.puts.length > 0
        ? createAiCredential({ agentType: 'sdk', configured: true, payload: {}, secretFieldNames: ['oauthToken'] })
        : createAiCredential({ agentType: 'sdk', configured: false, payload: {}, secretFieldNames: [] }),
    );
    const auth = aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' }));
    const view = await openAi([...cred.handlers, auth.handler]);

    expect(within(credentialGroup()).getByText(NOT_CONFIGURED_NOTE)).toBeVisible();
    // 라디오(플랫폼/직접) 선택지는 없다 — 폼이 곧바로 보인다.
    expect(within(aiPanel()).queryByRole('radio')).toBeNull();
    expect(within(credentialGroup()).queryByText('플랫폼 설정을 사용')).toBeNull();
    expect($id('ai-cred-oauth-token')).toBeEnabled();
    expect(within(fieldBox('ai-cred-oauth-token')).getByText('설정된 값이 없습니다.')).toBeVisible();

    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-ant-oat01-first');
    // 미설정 상태의 첫 저장은 잃을 비밀이 없으므로 확인 다이얼로그 없이 바로 나간다.
    await view.user.click(saveButton());

    await waitFor(() => expect(cred.puts).toHaveLength(1));
    expect(cred.puts[0]).toEqual({ agentType: 'sdk', payload: {}, secret: { oauthToken: 'sk-ant-oat01-first' }, expectedUpdatedAt: {} });
    expect(cred.deleteCount()).toBe(0);
    expect(await screen.findByText('저장했습니다.', {}, LOAD)).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // 재조회가 configured:true 를 반영하면 안내가 사라지고 힌트가 "설정됨"으로 바뀐다.
    await waitFor(() => expect(within(credentialGroup()).queryByText(NOT_CONFIGURED_NOTE)).toBeNull());
    expect(within(fieldBox('ai-cred-oauth-token')).getByText(SECRET_SET_HINT)).toBeVisible();
    expect(cred.deleteCount()).toBe(0);
  });

  /** 설정된 테넌트(`configured:true`)에는 미설정 안내도, 옛 라디오도 없다. */
  it('설정됨(configured:true)이면 미설정 안내가 없고 저장된 비밀이 힌트로 보인다', async () => {
    await openAi(aiCredentialServer(SDK_BOTH).handlers);

    expect($id('ai-cred-oauth-token')).toBeVisible();
    expect(within(credentialGroup()).queryByText(NOT_CONFIGURED_NOTE)).toBeNull();
    expect(within(aiPanel()).queryByRole('radio')).toBeNull();
    expect(within(fieldBox('ai-cred-api-key')).getByText(SECRET_SET_HINT)).toBeVisible();
  });

  /** 서버의 비밀 필수 규칙(#706)이 400 으로 거부하면 그 한국어 메시지가 그대로 토스트로 보여야 한다 — 일반 문구로 뭉개지 않는다. */
  it('비밀 없이 저장해 서버가 400 으로 거부하면 서버 메시지를 그대로 보여준다', async () => {
    const cred = aiCredentialServer(createAiCredential({ agentType: 'sdk', configured: false, payload: {}, secretFieldNames: [] }));
    const rejection = 'cli 자격증명은 oauthToken 중 최소 하나가 있어야 한다 — 값을 입력하세요.';
    let rejected = 0;
    const view = await openAi([
      http.put(`${API}/settings/ai-credential`, () => {
        rejected += 1;
        return HttpResponse.json({ status: 400, error: 'Bad Request', message: rejection }, { status: 400 });
      }),
      ...cred.handlers,
    ]);

    // 유형만 cli 로 바꾸고(미설정이라 유형 전환 경고·확인 다이얼로그가 없다) 비밀 없이 저장한다.
    await pickAgentType(view, 'Claude Code CLI');
    expect(screen.queryByText('유형을 바꾸면 이전 유형', { exact: false })).toBeNull();
    await view.user.click(saveButton());

    await waitFor(() => expect(rejected).toBe(1));
    expect(await screen.findByText(rejection, {}, LOAD)).toBeVisible();
    expect(screen.queryByText('저장했습니다.')).toBeNull();
    expect(cred.deleteCount()).toBe(0);
    // 실패했으므로 미설정 안내는 그대로다.
    expect(within(credentialGroup()).getByText(NOT_CONFIGURED_NOTE)).toBeVisible();
  });

  /** WD-52 — 서버가 검증을 건너뛰고 저장만 한 경우 `200 + {warning}` — 일반 성공 토스트 대신 경고 토스트로 분기돼야 한다. */
  it('저장 응답에 warning 이 있으면 "저장했습니다." 대신 경고 토스트가 뜬다', async () => {
    const warning = '공급자가 /models 를 지원하지 않아 모델 목록 검증을 건너뛰었습니다. 자격증명은 저장되었습니다.';
    const cred = aiCredentialServer(createAiCredential({ agentType: 'sdk', configured: false, payload: {}, secretFieldNames: [] }));
    let puts = 0;
    const view = await openAi([
      http.put(`${API}/settings/ai-credential`, () => {
        puts += 1;
        return HttpResponse.json({ warning });
      }),
      ...cred.handlers,
      // 저장 성공 뒤 자동으로 걸리는 인증 확인 — 이 시험의 관심사가 아니라 고정 응답을 준다.
      aiAuthStatusServer(() => ({ valid: true })).handler,
    ]);

    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-ant-oat01-first');
    await view.user.click(saveButton());

    await waitFor(() => expect(puts).toBe(1));
    expect(await screen.findByText(warning, {}, LOAD)).toBeVisible();
    expect(screen.queryByText('저장했습니다.')).toBeNull();
  });

  /** 요청 쪽 핵심 불변식 — 손대지 않은 비밀은 생략한다(빈 문자열은 서버 계약상 "삭제"라 OAuth 토큰이 딸려 사라진다). */
  it('저장 페이로드는 손대지 않은 비밀을 싣지 않는다 — 생략이지 빈 문자열이 아니다', async () => {
    const cred = aiCredentialServer(SDK_BOTH);
    const view = await openAi([...cred.handlers, aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' })).handler]);

    // API 키만 새로 입력한다 — OAuth 토큰 입력칸은 처음부터 빈 채로 둔다(유형도 안 바꾸므로 확인 다이얼로그 없이 바로 저장된다).
    await fill(view.user, $id('ai-cred-api-key'), 'sk-ant-new-key');
    await view.user.click(saveButton());

    await waitFor(() => expect(cred.puts).toHaveLength(1));
    expect(cred.puts[0]).toEqual({
      agentType: 'sdk',
      payload: {},
      secret: { apiKey: 'sk-ant-new-key' },
      expectedUpdatedAt: { 'ai.credential': '2026-12-01T09:00:00.123456' },
    });
    expect(cred.puts[0].secret).not.toHaveProperty('oauthToken');
    expect(cred.deleteCount()).toBe(0);
  });

  /**
   * 저장 성공 뒤 `cred.save()` 가 스스로 거는 재조회와 `verifyAuth()` 자동 호출을 화면에서 구별한다 — 저장 전/후 응답이 다른 GET 으로
   * 재조회 여부를(힌트 전환), 한 번도 「인증 확인」을 누르지 않았는데 배지가 나타나는지로 자동 검증 호출을 본다.
   */
  it('저장이 성공하면 서버 값으로 실제로 재조회되고, 인증 배지도 자동으로 다시 읽힌다', async () => {
    const cred = aiCredentialServer(() =>
      createAiCredential({ agentType: 'sdk', configured: true, secretFieldNames: cred.puts.length > 0 ? ['oauthToken', 'apiKey'] : ['oauthToken'] }),
    );
    const view = await openAi([...cred.handlers, aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' })).handler]);

    // 전제: 저장 전엔 API 키 힌트가 "없음"이고, "인증 확인"을 한 번도 안 눌렀으니 배지도 없다.
    expect(within(fieldBox('ai-cred-api-key')).getByText('설정된 값이 없습니다.')).toBeVisible();
    expect(within(aiPanel()).queryByText(/✓ 인증됨/)).toBeNull();

    await fill(view.user, $id('ai-cred-api-key'), 'sk-ant-new-key');
    await view.user.click(saveButton());
    expect(await screen.findByText('저장했습니다.', {}, LOAD)).toBeVisible();

    // 핵심 1: 재조회가 실제로 일어났다 — 힌트가 서버의 새 응답을 따라 "있음"으로 바뀐다.
    await waitFor(() => expect(within(fieldBox('ai-cred-api-key')).getByText(SECRET_SET_HINT)).toBeVisible(), LOAD);
    // 핵심 2: "인증 확인"을 누른 적이 없는데도 배지가 나타난다 — verifyAuth() 가 저장 성공 뒤 자동으로 불렸다는 증거다.
    expect((await within(aiPanel()).findAllByText(/✓ 인증됨/, {}, LOAD))[0]).toBeVisible();
  });
});

describe('설정 AI 에이전트 — 유형별 화면·조회 실패·권한', () => {
  /** 「유형(맨 앞) → 유형별 필드」 — opencode 는 Anthropic 인증 개념이 없으므로 OAuth 토큰이 사라지는 것까지 고정한다. */
  it('유형을 opencode 로 바꾸면 공급자·기본 URL·API 키·추론 강도가 나타나고 OAuth 토큰은 사라진다', async () => {
    const view = await openAi(aiCredentialServer(SDK_BOTH).handlers);
    expect($id('ai-cred-oauth-token')).toBeVisible();
    expect($id('ai-cred-api-key')).toBeVisible();

    await pickAgentType(view, 'OpenCode');

    for (const id of ['ai-cred-provider', 'ai-cred-base-url', 'ai-cred-opencode-api-key', 'ai-cred-reasoning-effort']) {
      expect($id(id)).toBeVisible();
    }
    // sdk 전용 입력은 사라진다 — id 가 달라 opencode API 키와 혼동될 여지가 없다.
    expect(document.getElementById('ai-cred-oauth-token')).toBeNull();
    expect(document.getElementById('ai-cred-api-key')).toBeNull();
    // 모델 칸도 opencode 4상태로 바뀌고, [모델 불러오기] 가 그 옆에 있다.
    expect($id('ai-model')).toBeVisible();
    expect(screen.getByRole('button', { name: '모델 불러오기' })).toBeVisible();

    // 추론 강도는 opencode 전용, `기본값` + low/medium/high 네 옵션이다.
    await view.user.click($id('ai-cred-reasoning-effort'));
    for (const name of ['기본값', 'low', 'medium', 'high']) {
      expect(await screen.findByRole('option', { name })).toBeVisible();
    }
  });

  it('opencode 에는 "인증 확인" 버튼이 없고, sdk 에는 있다', async () => {
    const view = await openAi(aiCredentialServer(SDK_BOTH).handlers);
    // sdk — OAuth 토큰·API 키 각각 옆에 하나씩, 그룹 안에 총 둘.
    expect(within(credentialGroup()).getAllByRole('button', { name: '인증 확인' })).toHaveLength(2);
    await pickAgentType(view, 'OpenCode');
    expect(within(credentialGroup()).queryByRole('button', { name: '인증 확인' })).toBeNull();
  });

  /** 조회 실패는 미설정과 다른 모양이어야 한다 — 훅의 안전한 초기값(configured:false)을 그대로 그리면 "모른다"를 "없다"로 단정하게 된다. */
  it('자격증명 조회가 실패하면 미설정 안내와 다른 실패 안내가 뜬다', async () => {
    await openAi([aiCredentialFailure(500)], 'ai-max-turns');

    const alert = await within(credentialGroup()).findByRole('alert', {}, LOAD);
    expect(alert).toHaveTextContent('자격증명 정보를 불러오지 못했습니다');
    // 미설정 문구와 섞이면 안 된다 — 둘은 서로 다른 사실(모른다 vs 없다)을 말한다.
    expect(within(credentialGroup()).queryByText(NOT_CONFIGURED_NOTE)).toBeNull();
    expect(document.getElementById('ai-cred-agent-type')).toBeNull(); // 실패 화면은 폼을 그리지 않는다
  });

  /** 잠금의 유일한 실재 경로는 GET 403(ai:settings 권한 없음)이다 — "볼 권한이 없다"를 "설정이 없다"로 단정하면 안 된다. */
  it('자격증명 조회가 403 이면 권한 안내만 뜨고 폼·미설정 안내는 그리지 않는다', async () => {
    await openAi([aiCredentialFailure(403)], 'ai-max-turns');

    expect(await within(credentialGroup()).findByText('AI 자격증명을 조회·변경할 권한이 없습니다.', {}, LOAD)).toBeVisible();
    expect(within(credentialGroup()).queryByText(NOT_CONFIGURED_NOTE)).toBeNull();
    expect(document.getElementById('ai-cred-agent-type')).toBeNull();
  });

  /** 유형 전환 경고 — Select 아래 정적 안내 + 저장 확인 다이얼로그 양쪽에 같은 사실이 실려야 한다. */
  it('유형을 바꾸면 이전 유형의 저장된 비밀이 삭제된다는 경고가 뜨고, 저장 확인에도 같은 내용이 실린다', async () => {
    const view = await openAi(aiCredentialServer(SDK_BOTH).handlers);
    // 아직 안 바꿨으면 경고가 없다 — 늘 붙어 있으면 배경 소음이 된다.
    expect(screen.queryByText('유형을 바꾸면 이전 유형', { exact: false })).toBeNull();

    await pickAgentType(view, 'Claude API');
    expect(screen.getByText('유형을 바꾸면 이전 유형(Claude Agent SDK)의 저장된 비밀이 삭제됩니다. 복구할 수 없습니다.')).toBeVisible();

    await view.user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    expect(within(dialog).getByText('자격증명 유형을 바꿀까요?')).toBeVisible();
    expect(
      within(dialog).getByText('유형을 Claude Agent SDK에서 Claude API(으)로 바꾸면 이전 유형의 저장된 비밀이 삭제됩니다. 복구할 수 없습니다.'),
    ).toBeVisible();
  });

  /** 비밀 필드는 서버 마스크를 절대 시드하지 않는다 — 설정 여부는 힌트 문구로만 전달된다(값 단언은 두 상태 모두 '' 라 공허하다). */
  it('비밀 입력은 항상 비어 있고, 설정 여부는 힌트 문구로만 전달된다', async () => {
    await openAi(aiCredentialServer(createAiCredential({ agentType: 'sdk', configured: true, secretFieldNames: ['apiKey'] })).handlers);

    expect($id('ai-cred-oauth-token').value).toBe('');
    expect($id('ai-cred-api-key').value).toBe('');
    expect(within(fieldBox('ai-cred-oauth-token')).getByText('설정된 값이 없습니다.')).toBeVisible();
    expect(within(fieldBox('ai-cred-api-key')).getByText(SECRET_SET_HINT)).toBeVisible();
  });

  it('자격증명 그룹엔 상태 배지도 [재정의 해제] 버튼도 라디오도 없다', async () => {
    await openAi(aiCredentialServer(SDK_BOTH).handlers);

    expect($id('ai-cred-oauth-token')).toBeVisible(); // 폼이 그려져 있어야 부재 단언이 공허하지 않다
    expect(within(credentialGroup()).queryByRole('button', { name: /재정의 해제/ })).toBeNull();
    expect(within(credentialGroup()).queryByText(/재정의|플랫폼|오버라이드|상속|우리 조직 값/)).toBeNull();
    expect(within(aiPanel()).queryByRole('radio')).toBeNull();
  });
});

describe('설정 AI 에이전트 — opencode 모델 불러오기', () => {
  const opencodeServer = () => aiCredentialServer(OPENCODE_CREDENTIAL).handlers;

  it('[모델 불러오기] 를 누르면 모델 칸이 Select 로 바뀌고 목록이 채워진다', async () => {
    const probe = aiProbeHandler({ ok: true, models: ['gpt-4o', 'gpt-4o-mini'], message: null });
    const view = await openAi([...opencodeServer(), probe.handler]);

    // 전제: 저장된 API 키가 있어(유형·기본 URL 도 저장된 값과 같다) 아무것도 새로 입력하지 않아도 버튼이 이미 활성이다.
    const loadButton = screen.getByRole('button', { name: '모델 불러오기' });
    expect(loadButton).toBeEnabled();
    await view.user.click(loadButton);

    expect(await screen.findByText('✓ 모델 2개', {}, LOAD)).toBeVisible();
    await view.user.click($id('ai-model'));
    expect(await screen.findByRole('option', { name: 'gpt-4o-mini' })).toBeVisible();
    await view.user.click(screen.getByRole('option', { name: 'gpt-4o' }));
    expect($id('ai-model')).toHaveTextContent('gpt-4o');
  });

  /** 기본 URL 을 고치면 이미 불러온 목록이 무효화되고 미로드로 돌아간다(미로드는 「먼저 모델을 불러오세요」 placeholder). */
  it('기본 URL 을 고치면 모델 칸이 미로드 상태로 되돌아간다', async () => {
    const probe = aiProbeHandler({ ok: true, models: ['gpt-4o'], message: null });
    const view = await openAi([...opencodeServer(), probe.handler]);
    await view.user.click(screen.getByRole('button', { name: '모델 불러오기' }));
    expect(await screen.findByText('✓ 모델 1개', {}, LOAD)).toBeVisible();

    await fill(view.user, $id('ai-cred-base-url'), 'https://api.openai.com/v2');

    const unloaded = screen.getByPlaceholderText('먼저 모델을 불러오세요');
    expect(unloaded).toBeVisible();
    expect(unloaded).toBeDisabled();
    expect(screen.queryByText('✓ 모델 1개')).toBeNull();
  });

  /** 프로브 실패는 미로드와 다른 모양이어야 하고, 전환 버튼을 눌러야만 자유 입력이 열린다(자동으로 열리면 "실패"와 "직접 입력 선택"이 구별되지 않는다). */
  it('프로브 실패는 오류 문구 + "직접 입력으로 전환" 을 보여주고, 눌러야만 자유 입력이 열린다', async () => {
    const probe = aiProbeHandler({ ok: false, models: [], message: '인증에 실패했습니다.' });
    const view = await openAi([...opencodeServer(), probe.handler]);
    await view.user.click(screen.getByRole('button', { name: '모델 불러오기' }));

    expect(await screen.findByText('인증에 실패했습니다.', {}, LOAD)).toBeVisible();
    const switchButton = screen.getByRole('button', { name: '직접 입력으로 전환' });
    // 실패 상태는 미로드와 같은 placeholder 를 쓰지만 disabled 인 채로 오류 문구와 함께 있다.
    expect(screen.getByPlaceholderText('먼저 모델을 불러오세요')).toBeVisible();
    expect(screen.queryByPlaceholderText('예: gpt-4o')).toBeNull();

    await view.user.click(switchButton);
    expect(screen.getByPlaceholderText('예: gpt-4o')).toBeEnabled();
    expect(screen.getByText('직접 입력한 모델을 사용합니다.')).toBeVisible();
  });

  /** WD-319 — 기본 URL 값 자체가 잘못돼 프로브가 실패하면(reason=INVALID_URL) 오류는 모델 칸이 아니라 「기본 URL」 칸 아래에 붙는다. */
  it('기본 URL 형식 오류는 「기본 URL」 칸 아래에 뜨고 모델 칸에는 뜨지 않는다 (WD-319)', async () => {
    const message = '기본 URL 형식이 올바르지 않습니다 — https:// 로 시작하는 올바른 주소를 입력하세요';
    const probe = aiProbeHandler({ ok: false, models: [], message, reason: 'INVALID_URL' });
    const view = await openAi([...opencodeServer(), probe.handler]);

    await fill(view.user, screen.getByLabelText(/^기본 URL/), 'ftp://bad host');
    await fill(view.user, screen.getByLabelText(/^API 키/), 'sk-test');
    await view.user.click(screen.getByRole('button', { name: '모델 불러오기' }));

    const shown = await screen.findByText('기본 URL 형식이 올바르지 않습니다', { exact: false }, LOAD);
    expect(probe.calls[0]).toMatchObject({ baseURL: 'ftp://bad host', apiKey: 'sk-test' });
    expect(shown).toBeVisible();
    // 오류 문구는 기본 URL 칸에 연결돼 있고, 모델 칸의 「직접 입력으로 전환」 오류 블록은 뜨지 않는다.
    expect(screen.getByLabelText(/^기본 URL/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/^기본 URL/)).toHaveAccessibleDescription(/기본 URL 형식이 올바르지 않습니다/);
    expect(screen.queryByRole('button', { name: '직접 입력으로 전환' })).toBeNull();

    // 기본 URL 을 고치면 오류가 사라진다.
    await fill(view.user, screen.getByLabelText(/^기본 URL/), 'https://api.openai.com/v1');
    await waitFor(() => expect(screen.queryByText('기본 URL 형식이 올바르지 않습니다', { exact: false })).toBeNull());
  });
});

describe('설정 AI 에이전트 — 요청 중 입력이 바뀌면 늦은 옛 응답을 버린다(#721)', () => {
  const OLD_URL = 'https://gateway-a.example.com/v1';
  const NEW_URL = 'https://gateway-b.example.com/v1';
  const OLD_FAILURE = '게이트웨이 A 가 자격증명을 거부했습니다.';
  const MODELS = { ok: true, models: ['a-model-1', 'a-model-2', 'a-model-3'], message: null };

  /** 저장된 opencode 자격증명(옛 URL)으로 화면을 열고 새 API 키를 입력해 둔다 — URL 을 바꿔도 버튼이 활성이게. */
  async function openWithOpencode(response: { status?: number; body: unknown }) {
    const probe = gatedPost('/settings/ai-credential/probe', response);
    const cred = aiCredentialServer(
      createAiCredential({ agentType: 'opencode', configured: true, payload: { providerId: 'openai', baseURL: OLD_URL }, secretFieldNames: ['apiKey'] }),
    );
    const view = await openAi([probe.handler, ...cred.handlers]);
    await fill(view.user, $id('ai-cred-opencode-api-key'), 'sk-typed');
    return { view, probe };
  }

  const loadButton = () => screen.getByRole('button', { name: '모델 불러오기' });

  it('요청 중 기본 URL 을 바꾸면 늦게 도착한 옛 URL 의 모델 목록을 채우지 않는다', async () => {
    const { view, probe } = await openWithOpencode({ body: MODELS });
    await view.user.click(loadButton());
    await waitFor(() => expect(probe.hits()).toBe(1));

    // 요청이 도는 동안 기본 URL 을 바꾼다 — 옛 요청은 버려지므로 버튼은 곧바로 새 URL 용으로 되돌아온다.
    await fill(view.user, $id('ai-cred-base-url'), NEW_URL);
    await waitFor(() => expect(loadButton()).toBeEnabled());
    probe.release();
    await sleep(150);

    expect(screen.queryByText(/✓ 모델 \d+개/)).toBeNull();
    expect(screen.getByPlaceholderText('먼저 모델을 불러오세요')).toBeVisible();
    expect($id('ai-cred-base-url').value).toBe(NEW_URL);
    expect(loadButton()).toBeEnabled();
  });

  it('요청 중 기본 URL 을 바꾸면 늦게 도착한 옛 URL 의 실패(ok:false)를 붙이지 않는다', async () => {
    const { view, probe } = await openWithOpencode({ body: { ok: false, models: [], message: OLD_FAILURE } });
    await view.user.click(loadButton());
    await waitFor(() => expect(probe.hits()).toBe(1));
    await fill(view.user, $id('ai-cred-base-url'), NEW_URL);
    probe.release();
    await sleep(150);

    expect(screen.queryByText(OLD_FAILURE)).toBeNull();
    expect(screen.queryByRole('button', { name: '직접 입력으로 전환' })).toBeNull();
    expect(screen.getByPlaceholderText('먼저 모델을 불러오세요')).toBeVisible();
  });

  it('요청 중 기본 URL 을 바꾸면 늦게 도착한 옛 URL 의 HTTP 400 도 붙이지 않는다', async () => {
    const { view, probe } = await openWithOpencode({ status: 400, body: { message: OLD_FAILURE } });
    await view.user.click(loadButton());
    await waitFor(() => expect(probe.hits()).toBe(1));
    await fill(view.user, $id('ai-cred-base-url'), NEW_URL);
    probe.release();
    await sleep(150);

    expect(screen.queryByText(OLD_FAILURE)).toBeNull();
    expect(screen.queryByRole('button', { name: '직접 입력으로 전환' })).toBeNull();
  });

  it('요청 중 유형을 바꿨다 돌아와도 늦게 도착한 옛 목록을 채우지 않는다', async () => {
    const { view, probe } = await openWithOpencode({ body: MODELS });
    await view.user.click(loadButton());
    await waitFor(() => expect(probe.hits()).toBe(1));

    await pickAgentType(view, 'Claude Agent SDK');
    await pickAgentType(view, 'OpenCode');
    // 유형 전환은 payload 를 비운다 — 기본 URL 이 빈 새 폼이다.
    expect($id('ai-cred-base-url').value).toBe('');
    probe.release();
    await sleep(150);

    expect(screen.queryByText(/✓ 모델 \d+개/)).toBeNull();
    expect(screen.getByPlaceholderText('먼저 모델을 불러오세요')).toBeVisible();
  });

  it('불러오는 동안 버튼이 "불러오는 중..."으로 잠겨 프로브가 한 번만 나가고, 응답이 오면 목록을 채운다', async () => {
    const { view, probe } = await openWithOpencode({ body: MODELS });
    await view.user.click(loadButton());
    await waitFor(() => expect(probe.hits()).toBe(1));

    const busy = screen.getByRole('button', { name: '불러오는 중...' });
    expect(busy).toBeDisabled();
    expect(screen.queryByRole('button', { name: '모델 불러오기' })).toBeNull();
    probe.release();

    // 입력을 바꾸지 않았으니 이 응답은 지금 폼의 것이다 — 정상 경로가 막히지 않았음을 함께 고정한다.
    expect(await screen.findByText('✓ 모델 3개', {}, LOAD)).toBeVisible();
    expect(loadButton()).toBeEnabled();
    expect(probe.hits()).toBe(1);
  });
});

describe('설정 AI 에이전트 — 인증 배지', () => {
  const BADGE = /✓ 인증됨|✗ 유효하지 않음/;
  const noBadge = () => {
    expect(aiPanel()).toBeVisible();
    expect(within(aiPanel()).queryByText(BADGE)).toBeNull();
  };
  const verifyIn = (view: Awaited<ReturnType<typeof openAi>>, id: string) =>
    view.user.click(within(fieldBox(id)).getByRole('button', { name: '인증 확인' }));

  /** 인증 배지는 서버가 <b>실제로 검증한 칸</b>에만 붙는다 — 예전엔 결과 하나를 두 칸에 모두 붙여 비어 있는 OAuth 칸까지 "✗ 유효하지 않음"이었다. */
  for (const c of [
    { name: 'sdk + API 키만 저장 → API 키 칸', agentType: 'sdk', saved: ['apiKey'], on: 'ai-cred-api-key', off: 'ai-cred-oauth-token' },
    { name: 'sdk + 둘 다 저장 → OAuth 칸(OAuth 우선)', agentType: 'sdk', saved: ['oauthToken', 'apiKey'], on: 'ai-cred-oauth-token', off: 'ai-cred-api-key' },
    { name: 'cli-api → API 키 칸', agentType: 'cli-api', saved: ['apiKey'], on: 'ai-cred-api-key', off: null },
  ] as const) {
    it(`인증 배지는 검증된 칸에만 붙는다 — ${c.name}`, async () => {
      const view = await openAi([
        ...aiCredentialServer(createAiCredential({ agentType: c.agentType, secretFieldNames: [...c.saved] })).handlers,
        aiAuthStatusServer(() => ({ valid: false })).handler,
      ]);
      await verifyIn(view, c.on);

      expect(await within(fieldBox(c.on)).findByText('✗ 유효하지 않음', {}, LOAD)).toBeVisible();
      expect(within(aiPanel()).getAllByText('✗ 유효하지 않음')).toHaveLength(1);
      if (c.off) expect(within(fieldBox(c.off)).queryByText('✗ 유효하지 않음')).toBeNull();
    });
  }

  /** 인증 확인이 진행 중일 때 저장하면, 늦게 도착한 낡은 응답이 새 결과를 덮어쓰지 못한다(latest-request-wins — verifySeqRef). */
  it('인증 확인이 진행 중일 때 저장하면, 늦게 도착한 낡은 응답이 새 결과를 덮어쓰지 못한다', async () => {
    const staleGate = createGate();
    const auth = aiAuthStatusServer((call) =>
      call === 1
        ? // A — 저장 전에 누른 "인증 확인". valid:true 를 들고 가장 늦게 도착한다.
          staleGate.promise.then(() => ({ valid: true, email: 'stale@example.com' }))
        : // B — 저장 성공 뒤 자동으로 걸리는 두 번째 확인. 즉시 응답하고 결과는 실패다.
          { valid: false },
    );
    const view = await openAi([...aiCredentialServer(SDK_BOTH).handlers, auth.handler]);

    // (A) "인증 확인"을 눌러 첫 번째 호출을 시작하고 응답을 붙잡아 둔다.
    await view.user.click(within(credentialGroup()).getAllByRole('button', { name: '인증 확인' })[0]);
    await waitFor(() => expect(auth.calls()).toBe(1));

    // (B) 그 사이 API 키를 바꿔 저장한다 — 유형은 안 건드렸으니 확인 다이얼로그 없이 저장되고, 성공하면 두 번째 verifyAuth() 가 자동으로 걸린다.
    await fill(view.user, $id('ai-cred-api-key'), 'sk-ant-second-call');
    await view.user.click(saveButton());
    expect(await screen.findByText('저장했습니다.', {}, LOAD)).toBeVisible();
    await waitFor(() => expect(auth.calls()).toBe(2));
    // B 의 답(무효)이 먼저 화면에 도달한다.
    expect((await within(aiPanel()).findAllByText(/✗ 유효하지 않음/, {}, LOAD))[0]).toBeVisible();

    // 이제 A 를 풀어 준다 — valid:true 가 마지막에 도착한다. 버려지는 것이 기대 결과라 양성 신호가 없어 처리 시간을 한 번 흘려 준다.
    staleGate.release();
    await sleep(150);

    // 핵심: 이미 낡은 A 의 valid:true 가 B(더 최신)의 결과를 되돌리면 안 된다.
    expect(within(aiPanel()).queryByText(/✓ 인증됨/)).toBeNull();
    expect(within(aiPanel()).getAllByText(/✗ 유효하지 않음/).length).toBeGreaterThan(0);
  });

  /**
   * #722 — 인증 배지는 <b>저장된 자격증명</b>을 검증한 결과다. 화면이 저장된 상태와 달라지면(유형 전환·비밀 타이핑) 그 결과는 지금 보이는 칸에 대한 말이
   * 아니므로 숨기고, 편집을 되돌려 화면이 다시 저장값과 같아지면 배지도 돌아온다.
   */
  it('인증 확인 뒤 저장 없이 유형을 바꾸면 새 유형의 칸에 배지가 옮겨 붙지 않고, 되돌리면 다시 보인다', async () => {
    const view = await openAi([...aiCredentialServer(SDK_CREDENTIAL).handlers, aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' })).handler]);
    await verifyIn(view, 'ai-cred-oauth-token');
    expect(await within(fieldBox('ai-cred-oauth-token')).findByText(/✓ 인증됨/, {}, LOAD)).toBeVisible();

    // Claude API — 빈 API 키 칸("설정된 값이 없습니다.")에 배지가 붙으면 안 된다.
    await pickAgentType(view, 'Claude API');
    expect(within(fieldBox('ai-cred-api-key')).getByText('설정된 값이 없습니다.')).toBeVisible();
    noBadge();

    // Claude Code CLI — OAuth 칸이 다시 보이지만 이 유형의 비밀은 저장된 적이 없다.
    await pickAgentType(view, 'Claude Code CLI');
    expect(within(fieldBox('ai-cred-oauth-token')).getByText('설정된 값이 없습니다.')).toBeVisible();
    noBadge();

    // 저장된 유형으로 되돌리면 화면이 저장값과 같아진다 — 검증 결과가 다시 유효하다.
    await pickAgentType(view, 'Claude Agent SDK');
    expect(within(fieldBox('ai-cred-oauth-token')).getByText(/✓ 인증됨/)).toBeVisible();
    expect(within(aiPanel()).getAllByText(/✓ 인증됨/)).toHaveLength(1);
  });

  it('인증 확인 뒤 새 토큰을 타이핑하면 배지가 사라지고, 입력을 지우거나 되돌리기를 누르면 다시 보인다', async () => {
    const view = await openAi([...aiCredentialServer(SDK_CREDENTIAL).handlers, aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' })).handler]);
    await verifyIn(view, 'ai-cred-oauth-token');
    expect(await within(fieldBox('ai-cred-oauth-token')).findByText(/✓ 인증됨/, {}, LOAD)).toBeVisible();

    // 방금 친 미저장 값은 검증된 적이 없다.
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-ant-oat01-unsaved');
    noBadge();
    await fill(view.user, $id('ai-cred-oauth-token'), '');
    expect(within(fieldBox('ai-cred-oauth-token')).getByText(/✓ 인증됨/)).toBeVisible();

    // 검증되지 않는 다른 칸(API 키)에 타이핑해도 화면은 저장값과 다르다 — 저장하면 자격증명이 바뀐다.
    await fill(view.user, $id('ai-cred-api-key'), 'sk-ant-unsaved');
    noBadge();
    await view.user.click(screen.getByRole('button', { name: '되돌리기' }));
    expect($id('ai-cred-api-key').value).toBe('');
    expect(within(fieldBox('ai-cred-oauth-token')).getByText(/✓ 인증됨/)).toBeVisible();
  });

  it('"✗ 유효하지 않음"도 유형을 바꾸면 새 유형의 빈 칸에 옮겨 붙지 않는다', async () => {
    const view = await openAi([...aiCredentialServer(SDK_CREDENTIAL).handlers, aiAuthStatusServer(() => ({ valid: false })).handler]);
    await verifyIn(view, 'ai-cred-oauth-token');
    expect(await within(fieldBox('ai-cred-oauth-token')).findByText('✗ 유효하지 않음', {}, LOAD)).toBeVisible();

    await pickAgentType(view, 'Claude API');
    expect(within(fieldBox('ai-cred-api-key')).getByText('설정된 값이 없습니다.')).toBeVisible();
    noBadge();
  });

  it('인증 확인이 진행 중일 때 토큰을 타이핑하면, 늦게 도착한 결과가 새 입력 옆에 붙지 않는다', async () => {
    const gate = createGate();
    const auth = aiAuthStatusServer(() => gate.promise.then(() => ({ valid: true, email: 'tenant@example.com' })));
    const view = await openAi([...aiCredentialServer(SDK_CREDENTIAL).handlers, auth.handler]);

    await verifyIn(view, 'ai-cred-oauth-token');
    await waitFor(() => expect(auth.calls()).toBe(1));
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-ant-oat01-typed-while-verifying');
    gate.release();
    // 응답이 화면에 반영됐다는 신호 — 버튼이 "검증 중..."에서 돌아온다(미저장 입력이라 잠긴 채로).
    expect(await within(fieldBox('ai-cred-oauth-token')).findByRole('button', { name: '인증 확인' }, LOAD)).toBeVisible();

    // 핵심: 늦게 온 결과는 저장된 토큰에 대한 것이다 — 방금 친 값 옆에 붙지 않는다.
    noBadge();
    // 입력을 지워 저장값으로 돌아오면 그 결과가 보인다(결과 자체는 버려지지 않았다).
    await fill(view.user, $id('ai-cred-oauth-token'), '');
    expect(await within(fieldBox('ai-cred-oauth-token')).findByText(/✓ 인증됨/)).toBeVisible();
  });

  it('유형을 바꿔 저장하면, 새 자격증명의 검증 결과가 오기 전까지 옛 유형의 배지가 새 칸에 붙지 않는다', async () => {
    const cred = aiCredentialServer(() =>
      cred.puts.length > 0
        ? createAiCredential({ agentType: 'cli-api', configured: true, secretFieldNames: ['apiKey'] })
        : createAiCredential({ agentType: 'sdk', configured: true, secretFieldNames: ['oauthToken'] }),
    );
    const gate = createGate();
    // 첫 호출(저장 전 sdk OAuth 검증)은 즉시 성공, 둘째 호출(저장 뒤 자동 검증)은 붙잡아 둔다 — 그 사이 화면에 옛 배지가 남는지 본다.
    const auth = aiAuthStatusServer((call) => (call === 1 ? { valid: true, email: 'old@example.com' } : gate.promise.then(() => ({ valid: false }))));
    const view = await openAi([...cred.handlers, auth.handler]);

    await verifyIn(view, 'ai-cred-oauth-token');
    expect(await within(fieldBox('ai-cred-oauth-token')).findByText(/✓ 인증됨/, {}, LOAD)).toBeVisible();

    await pickAgentType(view, 'Claude API');
    await fill(view.user, $id('ai-cred-api-key'), 'sk-ant-new-key');
    await view.user.click(saveButton());
    await view.user.click(within(await screen.findByRole('alertdialog', {}, LOAD)).getByRole('button', { name: '저장' }));
    expect(await screen.findByText('저장했습니다.', {}, LOAD)).toBeVisible();
    await waitFor(() => expect(auth.calls()).toBe(2));
    // 재조회가 끝나 화면이 새 저장값(cli-api + API 키 있음)을 보여 준다 — 이제 미저장 입력이 없다.
    await waitFor(() => expect(within(fieldBox('ai-cred-api-key')).getByText(/현재 값이 설정되어 있습니다\./)).toBeVisible(), LOAD);

    // 핵심: 새 API 키는 아직 검증되지 않았다 — 옛 sdk OAuth 의 "✓ 인증됨"이 붙으면 안 된다.
    noBadge();

    gate.release();
    expect(await within(fieldBox('ai-cred-api-key')).findByText('✗ 유효하지 않음', {}, LOAD)).toBeVisible();
  });
});

describe('설정 AI 에이전트 — 동작 설정(테넌트 전용 평면)', () => {
  const defaultHint = (scope: HTMLElement) => within(scope).queryAllByText('기본값', { exact: true });
  const systemPromptCard = () => $id('ai-system-prompt').closest('div.card-hover') as HTMLElement;

  it('플랫폼·재정의 문구가 없고, 저장 안 한 필드엔 기본값 힌트가, 저장된 필드엔 값만 보인다', async () => {
    await openAi([
      settingsGetHandler({ ai: createAiSettings({ 'ai.temperature': { overridden: true, value: '0.7' } }) }),
      ...aiCredentialServer(createAiCredential()).handlers,
    ]);

    // 저장 안 한 필드: 서버가 내려준 코드 기본값 + "기본값" 힌트
    expect($id('ai-max-turns').value).toBe('10');
    expect(defaultHint(fieldBox('ai-max-turns'))).toHaveLength(1);
    expect($id('ai-session-max-tokens').value).toBe('50000');
    expect(defaultHint(fieldBox('ai-session-max-tokens'))).toHaveLength(1);
    expect(defaultHint(systemPromptCard())).toHaveLength(1);
    // 저장된 필드: 값만 보이고 힌트는 없다
    expect($id('ai-temperature').value).toBe('0.7');
    expect(defaultHint(fieldBox('ai-temperature'))).toHaveLength(0);
    // WD-660: 배지가 없으면 라벨 줄 감싸개(flex)도 없다 — 기본값일 때만 labelAddon 을 넘긴다. 배지가 있는 칸은 감싼다.
    expect(document.querySelector('label[for="ai-temperature"]')!.parentElement).not.toHaveClass('flex');
    expect(document.querySelector('label[for="ai-max-turns"]')!.parentElement).toHaveClass('flex');
    expect(document.querySelector('label[for="ai-model"]')!.parentElement).toHaveClass('flex');
    // 저장 안 한 5키만 힌트를 단다(모델·최대 턴 수·최대 응답 토큰·세션 최대 토큰·시스템 프롬프트)
    expect(within(aiPanel()).getAllByText('기본값', { exact: true })).toHaveLength(5);

    // 플랫폼 상속·재정의 개념은 AI 탭 어디에도 없다
    expect(within(aiPanel()).queryByText(/재정의|플랫폼|오버라이드|상속/)).toBeNull();
    expect(within(aiPanel()).queryByRole('button', { name: /재정의 해제/ })).toBeNull();
    // 잠금(tenantEditable) 개념은 없다. Temperature·최대 응답 토큰은 WD-59 의 공급자별 비활성(sdk 미반영)이라 제외한다.
    for (const id of ['ai-model', 'ai-max-turns', 'ai-session-max-tokens', 'ai-system-prompt']) expect($id(id)).toBeEnabled();
  });

  it('저장 안 한 필드를 편집해 저장하면 그 키만 PUT 되고, 저장 후에는 기본값 힌트가 사라진다', async () => {
    const put = captureSettingsPut();
    // 저장 뒤 재조회는 "그 키가 저장된" 응답을 준다(실제 서버와 같은 흐름).
    const view = await openAi([
      settingsGetHandler({
        ai: () => (put.puts.length > 0 ? createAiSettings({ 'ai.max_turns': { overridden: true, value: '15' } }) : createAiSettings()),
      }),
      put.handler,
      ...aiCredentialServer(createAiCredential()).handlers,
    ]);

    expect(defaultHint(fieldBox('ai-max-turns'))).toHaveLength(1);
    await fill(view.user, $id('ai-max-turns'), '15');
    await view.user.click(saveButton());

    await waitFor(() => expect(put.puts).toHaveLength(1));
    // 손대지 않은 키(서버가 기본값으로 내려준 값)는 보내지 않는다 — 보내면 기본값이 저장값으로 굳는다.
    expect(put.puts[0]).toEqual({ 'ai.max_turns': '15' });

    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeVisible();
    await waitFor(() => expect(defaultHint(fieldBox('ai-max-turns'))).toHaveLength(0));
    expect($id('ai-max-turns').value).toBe('15');
    // 다른 필드는 여전히 기본값이다
    expect(defaultHint(fieldBox('ai-temperature'))).toHaveLength(1);
  });
});

/**
 * WD-59 — 최대 턴 수·Temperature·최대 응답 토큰은 공급자(자격증명 유형)마다 실제 반영 여부가 다르다. 반영 안 되는 칸은 비활성 + 안내이고 값은 보존한다.
 * 비활성 판정은 저장된 유형이 아니라 사용자가 고른 유형 기준이라 유형만 바꿔도 즉시 바뀌어야 한다.
 */
describe('설정 AI 에이전트 — 공급자별 반영 여부(WD-59)', () => {
  it('sdk 면 Temperature·최대 응답 토큰이 비활성 + 안내이고, 유형을 OpenCode 로 바꾸면 즉시 활성으로 바뀐다', async () => {
    const view = await openAi([
      settingsGetHandler({ ai: createAiSettings({ 'ai.temperature': { overridden: true, value: '0.3' } }) }),
      ...aiCredentialServer(createAiCredential({ agentType: 'sdk' })).handlers,
    ]);

    // 최대 턴 수는 sdk 에서도 반영된다(query maxTurns).
    expect($id('ai-max-turns')).toBeEnabled();
    expect(within(fieldBox('ai-max-turns')).queryByText(UNSUPPORTED)).toBeNull();
    for (const id of ['ai-temperature', 'ai-max-tokens']) {
      expect($id(id)).toBeDisabled();
      expect(within(fieldBox(id)).getByText(UNSUPPORTED)).toBeVisible();
    }
    // 저장된 값은 비활성 상태에서도 그대로 보인다(공급자 전환 시 보존).
    expect($id('ai-temperature').value).toBe('0.3');

    // 저장 전 유형 선택만 바꿔도 표시가 따라 바뀐다 — 사용자가 고르는 유형 기준이다.
    await pickAgentType(view, 'OpenCode');
    for (const id of ['ai-max-turns', 'ai-temperature', 'ai-max-tokens']) {
      expect($id(id)).toBeEnabled();
      expect(within(fieldBox(id)).queryByText(UNSUPPORTED)).toBeNull();
    }
    expect($id('ai-temperature').value).toBe('0.3');
  });

  it('opencode 에서 Temperature·최대 응답 토큰을 고쳐 저장하면 그 값이 PUT 페이로드에 실린다', async () => {
    const put = captureSettingsPut();
    const view = await openAi([put.handler, ...aiCredentialServer(OPENCODE_CREDENTIAL).handlers]);

    for (const id of ['ai-max-turns', 'ai-temperature', 'ai-max-tokens']) {
      expect($id(id)).toBeEnabled();
      expect(within(fieldBox(id)).queryByText(UNSUPPORTED)).toBeNull();
    }
    await fill(view.user, $id('ai-max-turns'), '2');
    await fill(view.user, $id('ai-temperature'), '0.2');
    await fill(view.user, $id('ai-max-tokens'), '2048');
    await view.user.click(saveButton());

    await waitFor(() => expect(put.puts).toHaveLength(1));
    expect(put.puts[0]).toEqual({ 'ai.max_turns': '2', 'ai.temperature': '0.2', 'ai.max_tokens': '2048' });
    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeVisible();
  });
});

/**
 * #720·WD-778 — 자격증명과 모델은 한 요청으로 저장된다. 자격증명 PUT 하나에 `model` 을 실어 서버가 한 트랜잭션으로 저장하므로
 * 자격증명이 거부되면 모델도 저장되지 않는다(보상 PUT 이 필요 없다). 나간 PUT 을 한 배열(order)로 기록해 갈래가 바뀌면 깨지게 한다.
 */
describe('설정 AI 에이전트 — 자격증명과 모델은 한 요청으로(#720·WD-778)', () => {
  /** 서버의 400 거부 문구(AiCredential.modelProblem 과 같은 모양) — 시험이 보는 것은 화면이 서버 문구를 그대로 보이는가다 */
  const PAIR_REJECTION =
    'AI 모델(anthropic/claude-sonnet-4)이 opencode 형식(공급자/모델)으로 남아 있어 Claude 실행형태에서 쓸 수 없습니다. 관리자 설정에서 모델을 다시 선택하세요.';

  /**
   * 나간 PUT 의 순서·본문을 기록하는 서버. 서버가 들고 있는 모델(`server.model`)은 성공한 `PUT /settings` 나 `model` 을 실은 성공한
   * 자격증명 PUT 만 바꾼다(실제 서버처럼). 저장된 자격증명도 흉내 낸다 — 성공한 PUT 뒤 재조회는 방금 저장한 유형·공급자를 돌려준다.
   * 모델 목록 불러오기는 늘 실패시켜 직접 입력으로 모델을 넣는다.
   */
  function recordSaves(opts: { credential: AiCredentialResponse; initialModel: string; credentialStatus?: number; probeFails?: boolean }) {
    const order: string[] = [];
    const settingsPuts: Record<string, string>[] = [];
    const credentialPuts: Record<string, unknown>[] = [];
    const server = { model: opts.initialModel };
    let stored = opts.credential;
    const handlers: RequestHandler[] = [
      settingsGetHandler({ ai: () => createAiSettings({ 'ai.model': { value: server.model, overridden: true } }) }),
      http.put(`${API}/settings`, async ({ request }) => {
        const { settings } = (await request.json()) as { settings: Record<string, string> };
        order.push('settings');
        settingsPuts.push(settings);
        if (settings['ai.model'] !== undefined) server.model = settings['ai.model'];
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(`${API}/settings/ai-credential`, () => HttpResponse.json(stored)),
      http.put(`${API}/settings/ai-credential`, async ({ request }) => {
        const body = (await request.json()) as { agentType: string; payload: Record<string, string>; secret?: Record<string, string>; model?: string };
        order.push('credential');
        credentialPuts.push(body);
        if (opts.credentialStatus && opts.credentialStatus >= 400) {
          // 한 트랜잭션 — 거부되면 자격증명도 모델도 바뀌지 않는다.
          return HttpResponse.json({ status: opts.credentialStatus, message: PAIR_REJECTION }, { status: opts.credentialStatus });
        }
        stored = createAiCredential({ agentType: body.agentType, configured: true, payload: body.payload, secretFieldNames: Object.keys(body.secret ?? {}) });
        if (body.model !== undefined) server.model = body.model;
        return new HttpResponse(null, { status: 204 });
      }),
      aiProbeHandler({ ok: false, models: [], message: '목록을 불러오지 못했습니다' }).handler,
      // 비-opencode 유형 저장 성공 뒤 자동으로 걸리는 인증 확인 — 이 시험의 관심사가 아니라 고정 응답을 준다.
      aiAuthStatusServer(() => ({ valid: true })).handler,
    ];
    return { order, settingsPuts, credentialPuts, server, handlers };
  }

  type View = Awaited<ReturnType<typeof openAi>>;
  const group = () => within(credentialGroup());

  /** OpenCode 폼에서 공급자 OpenAI·URL·키를 넣고, 목록 실패 → 직접 입력으로 `gpt-4o` 를 고른다 */
  async function fillOpencodeOpenAiWithGpt4o(view: View) {
    await chooseOption(view.user, group().getByRole('combobox', { name: '공급자' }), 'OpenAI');
    await fill(view.user, group().getByLabelText(/^기본 URL/), 'https://gateway-b.example.com/v1');
    await fill(view.user, group().getByLabelText(/^API 키/), 'sk-test-778');
    await view.user.click(screen.getByRole('button', { name: '모델 불러오기' }));
    await view.user.click(await screen.findByRole('button', { name: '직접 입력으로 전환' }, LOAD));
    await fill(view.user, screen.getByPlaceholderText('예: gpt-4o'), 'gpt-4o');
  }

  /** OpenCode → Claude Agent SDK 로 바꾸고 API 키를 넣는다 */
  async function switchToSdkWithApiKey(view: View) {
    await pickAgentType(view, 'Claude Agent SDK');
    await fill(view.user, group().getByLabelText(/^API 키/), 'sk-ant-778');
  }

  /** 저장 → (유형이 바뀌면) 확인 다이얼로그의 저장 */
  async function save(view: View, typeChanged: boolean) {
    await view.user.click(saveButton());
    if (typeChanged) await view.user.click(within(await screen.findByRole('alertdialog', {}, LOAD)).getByRole('button', { name: '저장' }));
  }

  it('Claude(sdk) → OpenCode + openai/gpt-4o 는 model 을 실은 자격증명 PUT 하나만 보낸다', async () => {
    const rec = recordSaves({ credential: SDK_CREDENTIAL, initialModel: 'claude-sonnet-5' });
    const view = await openAi(rec.handlers);

    await pickAgentType(view, 'OpenCode');
    await fillOpencodeOpenAiWithGpt4o(view);
    await save(view, true);

    await waitFor(() => expect(rec.order).toEqual(['credential']));
    expect(rec.credentialPuts[0]).toMatchObject({ agentType: 'opencode', payload: { providerId: 'openai' }, model: 'openai/gpt-4o' });
    expect(rec.settingsPuts).toHaveLength(0);
    expect(rec.server.model).toBe('openai/gpt-4o');
    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeVisible();
    // 저장이 끝나면 미저장 변경이 남지 않는다(모델의 저장 기준값도 확정됐다).
    await waitFor(() => expect(saveButton()).toBeDisabled());
  });

  it('OpenCode → Claude(sdk) + Claude 모델도 model 을 실은 자격증명 PUT 하나만 보낸다', async () => {
    const rec = recordSaves({ credential: createAiCredential({ ...OPENCODE_CREDENTIAL, payload: { providerId: 'openai', baseURL: 'https://api.openai.com/v1' } }), initialModel: 'openai/gpt-4o' });
    const view = await openAi(rec.handlers);

    await switchToSdkWithApiKey(view);
    await chooseOption(view.user, $id('ai-model'), 'Claude Sonnet 5');
    await save(view, true);

    await waitFor(() => expect(rec.order).toEqual(['credential']));
    expect(rec.credentialPuts[0]).toMatchObject({ agentType: 'sdk', model: 'claude-sonnet-5' });
    expect(rec.server.model).toBe('claude-sonnet-5');
    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeVisible();
  });

  /** OpenCode 공급자 바꾸기(anthropic → openai) + 모델 변경 — 순서 문제 없이 한 PUT 으로 간다. */
  it('OpenCode 공급자를 바꾸며 모델도 바꾸면 model 을 실은 자격증명 PUT 하나만 보낸다', async () => {
    const rec = recordSaves({
      credential: createAiCredential({
        agentType: 'opencode',
        configured: true,
        payload: { providerId: 'anthropic', baseURL: 'https://gateway-a.example.com/v1' },
        secretFieldNames: ['apiKey'],
      }),
      initialModel: 'anthropic/claude-sonnet-4',
    });
    const view = await openAi(rec.handlers);

    await fillOpencodeOpenAiWithGpt4o(view);
    await save(view, false);

    await waitFor(() => expect(rec.order).toEqual(['credential']));
    expect(rec.credentialPuts[0]).toMatchObject({ agentType: 'opencode', payload: { providerId: 'openai' }, model: 'openai/gpt-4o' });
    expect(rec.server.model).toBe('openai/gpt-4o');
  });

  it('모델만 바꾸면 PUT /settings 하나만 보낸다', async () => {
    const rec = recordSaves({ credential: SDK_CREDENTIAL, initialModel: 'openai/gpt-4o' });
    const view = await openAi(rec.handlers);

    await chooseOption(view.user, $id('ai-model'), 'Claude Sonnet 5');
    await save(view, false);

    await waitFor(() => expect(rec.order).toEqual(['settings']));
    expect(rec.settingsPuts[0]).toEqual({ 'ai.model': 'claude-sonnet-5' });
    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeVisible();
  });

  it('자격증명만 바꾸면 model 키 없는 자격증명 PUT 하나만 보낸다', async () => {
    const rec = recordSaves({ credential: SDK_CREDENTIAL, initialModel: 'claude-sonnet-5' });
    const view = await openAi(rec.handlers);

    await fill(view.user, group().getByLabelText(/^API 키/), 'sk-ant-only-key');
    await save(view, false);

    await waitFor(() => expect(rec.order).toEqual(['credential']));
    expect(rec.credentialPuts[0]).toMatchObject({ agentType: 'sdk', secret: { apiKey: 'sk-ant-only-key' } });
    expect(rec.credentialPuts[0]).not.toHaveProperty('model');
    expect(rec.server.model).toBe('claude-sonnet-5');
  });

  /** 서버가 묶음을 400 으로 거부하면(짝 검사 실패) 그 사유를 보이고 다른 요청은 보내지 않는다 — 편집은 남아 고친 뒤 다시 저장할 수 있다. */
  it('묶음 자격증명 PUT 이 400 이면 오류를 보이고 다른 PUT 은 보내지 않는다', async () => {
    const rec = recordSaves({ credential: OPENCODE_OPENAI(), initialModel: 'openai/gpt-4o', credentialStatus: 400 });
    const view = await openAi(rec.handlers);

    await switchToSdkWithApiKey(view);
    await chooseOption(view.user, $id('ai-model'), 'Claude Sonnet 5');
    await save(view, true);

    expect((await screen.findAllByText(PAIR_REJECTION, {}, LOAD))[0]).toBeVisible();
    expect(rec.order).toEqual(['credential']);
    expect(rec.credentialPuts[0]).toMatchObject({ agentType: 'sdk', model: 'claude-sonnet-5' });
    expect(rec.settingsPuts).toHaveLength(0);
    expect(rec.server.model).toBe('openai/gpt-4o');
    expect(screen.queryByText('설정이 저장되었습니다.')).toBeNull();
    expect(saveButton()).toBeEnabled(); // 편집은 남아 다시 저장할 수 있다
  });

  /** 묶음과 함께 다른 동작 설정(최대 턴 수)도 바꿨는데 묶음이 거부되면, 그 설정도 보내지 않았다는 사실을 거부 사유와 같은 토스트로 알린다. */
  it('묶음 자격증명 PUT 이 거부되면 함께 바꾼 다른 설정도 저장하지 않았다고 알린다', async () => {
    const rec = recordSaves({ credential: OPENCODE_OPENAI(), initialModel: 'openai/gpt-4o', credentialStatus: 400 });
    const view = await openAi(rec.handlers);

    await switchToSdkWithApiKey(view);
    await chooseOption(view.user, $id('ai-model'), 'Claude Sonnet 5');
    await fill(view.user, $id('ai-max-turns'), '20');
    await save(view, true);

    expect(await screen.findByText(`${PAIR_REJECTION} 다른 설정도 저장하지 않았습니다.`, {}, LOAD)).toBeVisible();
    expect(rec.order).toEqual(['credential']);
    expect(rec.settingsPuts).toHaveLength(0);
    expect(screen.queryByText('설정이 저장되었습니다.')).toBeNull();
  });

  /**
   * #720 재현 경로 그대로: Claude → OpenCode 전환 + 프로브 실패 → 직접 입력 → 저장 → 자격증명 502. 모델은 자격증명 PUT 바디의 `model` 로만 나가고
   * 그 PUT 이 거부되면 `PUT /settings` 는 하나도 나가지 않는다 — 서버에는 저장 전 모델이 그대로 남는다. 단언의 중심은 끝났을 때 서버에 남은 모델이다.
   */
  it('Claude→OpenCode 전환에서 모델을 실은 자격증명 PUT 이 502 로 거부되면 다른 PUT 은 없고 편집은 남는다', async () => {
    const rec = recordSaves({ credential: SDK_CREDENTIAL, initialModel: 'claude-sonnet-5', credentialStatus: 502 });
    const view = await openAi(rec.handlers);

    await pickAgentType(view, 'OpenCode');
    await fillOpencodeOpenAiWithGpt4o(view);
    await save(view, true);

    // 모델을 실은 자격증명 PUT 하나가 거부된다 → 다른 요청(모델 PUT·보상 PUT)은 없다(WD-778).
    await waitFor(() => expect(rec.credentialPuts).toHaveLength(1));
    expect(rec.credentialPuts[0]).toMatchObject({ agentType: 'opencode', model: 'openai/gpt-4o' });
    expect(rec.settingsPuts).toHaveLength(0);
    // 서버에 남은 모델은 옛 유형(Claude) 자격증명과 맞는 값이다 — #720 결함의 본체가 다시 생기지 않는다.
    expect(rec.server.model).toBe('claude-sonnet-5');

    // 거부 사유가 뜨고, 모순되는 성공 토스트는 없다.
    expect((await screen.findAllByText(PAIR_REJECTION, {}, LOAD))[0]).toBeVisible();
    expect(screen.queryByText('설정이 저장되었습니다.')).toBeNull();
    // 편집은 그대로 남아 다시 저장할 수 있다(모델 입력 유지, 저장 버튼 활성).
    expect((screen.getByPlaceholderText('예: gpt-4o') as HTMLInputElement).value).toBe('gpt-4o');
    expect(saveButton()).toBeEnabled();

    // 되돌리기 → 저장된 상태(Claude SDK + claude-sonnet-5)로 온전히 돌아온다. 모델 칸은 빈 칸이 아니다.
    await view.user.click(screen.getByRole('button', { name: '되돌리기' }));
    expect($id('ai-cred-agent-type')).toHaveTextContent('Claude Agent SDK');
    expect($id('ai-model')).toHaveTextContent('Claude Sonnet 5');
    expect(saveButton()).toBeDisabled();
  });

  /** 방어선 — 이미 어긋난 상태(Claude 유형 + `공급자/모델` 형식 모델)로 들어온 화면은 모델 Select 를 빈 칸으로 그리지 않고 저장값을 보이며, 다시 고르라고 안내한다. */
  it('Claude 유형인데 저장된 모델이 목록 밖이면 그 값을 보여 주고 다시 선택하라고 안내한다', async () => {
    const view = await openAi([
      settingsGetHandler({ ai: createAiSettings({ 'ai.model': { value: 'openai/gpt-4o', overridden: true } }) }),
      ...aiCredentialServer(createAiCredential({ agentType: 'sdk', configured: true })).handlers,
    ]);

    expect($id('ai-model')).toHaveTextContent('openai/gpt-4o');
    expect(within(aiPanel()).getByText('Claude 모델 목록에 없는 값입니다.', { exact: false })).toBeVisible();

    // 목록의 모델을 다시 고르면 안내가 사라진다.
    await chooseOption(view.user, $id('ai-model'), 'Claude Sonnet 5');
    expect(within(aiPanel()).queryByText('Claude 모델 목록에 없는 값입니다.', { exact: false })).toBeNull();
  });
});

/** WD-778 시험들이 공유하는 저장된 OpenCode(OpenAI) 자격증명 — 읽는 쪽에서 매번 새로 만든다 */
function OPENCODE_OPENAI(): AiCredentialResponse {
  return createAiCredential({
    agentType: 'opencode',
    configured: true,
    payload: { providerId: 'openai', baseURL: 'https://api.openai.com/v1' },
    secretFieldNames: ['apiKey'],
  });
}

/** 편집 충돌(WD-2011) — 창 제목 */
const CONFLICT_TITLE = '다른 곳에서 먼저 변경되었습니다';

describe('설정 AI 에이전트 — 편집 충돌 (WD-2011)', () => {
  const T1 = '2026-12-01T09:00:00.123456';

  /** 첫 PUT 은 409, 그 뒤는 성공. 거부 뒤의 조회는 다른 관리자가 바꾼 모델·온도를 돌려준다 */
  async function openConflicted({ editModel = true, otherModel = 'claude-haiku-4-5' } = {}) {
    const puts: Record<string, unknown>[] = [];
    const auth = aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' }));
    const view = await openAi([
      http.put(`${API}/settings/ai-credential`, async ({ request }) => {
        puts.push((await request.json()) as Record<string, unknown>);
        return puts.length === 1
          ? conflictResponse()
          : HttpResponse.json({ updatedAtByKey: { 'ai.credential': '2026-12-03T09:00:00.000001' } });
      }),
      settingsGetHandler({
        ai: () =>
          createAiSettings(
            puts.length > 0 ? { 'ai.model': { value: otherModel }, 'ai.max_turns': { value: '7' } } : {},
          ),
      }),
      ...aiCredentialServer(SDK_CREDENTIAL).handlers,
      captureSettingsPut().handler,
      auth.handler,
    ]);
    await view.user.click(screen.getAllByRole('button', { name: '인증 확인' })[0]);
    await waitFor(() => expect(within(aiPanel()).queryAllByText(/✓ 인증됨/).length).toBeGreaterThan(0), LOAD);
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    if (editModel) await chooseOption(view.user, $id('ai-model'), 'Claude Opus 4.8');
    await view.user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog', { name: CONFLICT_TITLE }, LOAD);
    return { view, dialog, puts };
  }

  it('저장 뒤 저장돼 있던 비밀이 사라졌으면 지속 배너로 알린다', async () => {
    let saved = false;
    const view = await openAi([
      aiAuthStatusServer(() => ({ valid: true, email: 'tenant@example.com' })).handler,
      ...aiCredentialServer(() => (saved ? createAiCredential({ ...SDK_BOTH, secretFieldNames: ['apiKey'] }) : SDK_BOTH))
        .handlers.slice(0, 1),
      http.put(`${API}/settings/ai-credential`, () => {
        saved = true;
        return HttpResponse.json({ updatedAtByKey: {} });
      }),
    ]);
    await fill(view.user, $id('ai-cred-api-key'), 'sk-mine');
    await view.user.click(saveButton());

    expect(await within(aiPanel()).findByText('저장된 OAuth 토큰이 없습니다 — 다시 입력해 저장하세요', {}, LOAD))
      .toBeInTheDocument();
  });

  it('409 면 토스트 없이 창을 띄우고 편집을 남기며, 받은 시각 문자열을 그대로 기준으로 보낸다', async () => {
    const { dialog, puts } = await openConflicted();

    // 모델도 함께 바꿨으므로 모델 기준(저장 행이 없었으면 null)도 싣는다(WD-2029)
    expect(puts[0].expectedUpdatedAt).toEqual({ 'ai.credential': T1, 'ai.model': null });
    expect(dialog).toHaveTextContent('이 AI 에이전트 설정은 편집을 시작한 뒤');
    expect(dialog).toHaveTextContent(
      'API 키·토큰 칸을 비워 두었다면 지금 저장된 값을 그대로 쓰고, 저장된 값이 없으면 비어 있게 됩니다.',
    );
    expect(dialog).toHaveTextContent('함께 바꾼 다른 설정도 아직 저장되지 않았으며');
    expect($id('ai-cred-oauth-token').value).toBe('sk-mine');
    expect(screen.queryByText('충돌')).toBeNull();
  });

  // 상대가 유형과 모델을 함께 바꿨으면, 모델 없이 보낸 내 자격증명은 상대의 모델과 짝지어져 거부되거나 어긋난 채 저장된다.
  it('자격증명만 바꿨어도 상대가 모델을 바꿨으면 화면의 모델을 함께 덮어쓴다', async () => {
    const { view, dialog, puts } = await openConflicted({ editModel: false });
    const shown = $id('ai-model').textContent;
    expect(dialog).toHaveTextContent('덮어쓰면 모델도 지금 화면에 보이는 값으로 저장됩니다.');
    expect(dialog).not.toHaveTextContent('함께 바꾼 다른 설정');

    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(puts).toHaveLength(2), LOAD);
    expect(puts[0]).not.toHaveProperty('model');
    expect(puts[1]).toMatchObject({ model: createAiSettings().find((s) => s.key === 'ai.model')?.value });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect($id('ai-model')).toHaveTextContent(shown ?? '');
    await waitFor(() => expect(saveButton()).toBeDisabled(), LOAD);
    // 모델을 바꾸지 않았으므로 자격증명 저장만 알린다
    expect(screen.queryByText('설정이 저장되었습니다.')).toBeNull();
  });

  // 고르지 않은 기본 모델이 저장되면 이후 기본값 변경을 따라가지 못하고, 유형과 어긋난 모델이면 덮어쓰기가 거부된다.
  it('상대가 모델을 바꾸지 않았으면 덮어쓸 때도 모델을 싣지 않는다', async () => {
    const loaded = createAiSettings().find((s) => s.key === 'ai.model')?.value as string;
    const { view, dialog, puts } = await openConflicted({ editModel: false, otherModel: loaded });

    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(puts).toHaveLength(2), LOAD);
    expect(puts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(puts[1]).not.toHaveProperty('model');
  });

  it.each([
    ['되돌리기를 누르면', (user: UserEvent) => user.click(screen.getByRole('button', { name: '되돌리기' }))],
    ['다른 설정을 고치면', (user: UserEvent) => fill(user, $id('ai-max-turns'), '999')],
  ])('저장 응답을 기다리는 동안 %s 충돌 창 대신 다시 저장하라고 알린다', async (_name, change) => {
    const gate = createGate();
    const view = await openAi([
      http.put(`${API}/settings/ai-credential`, async () => {
        await gate.promise;
        return conflictResponse();
      }),
      ...aiCredentialServer(SDK_CREDENTIAL).handlers,
    ]);
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());
    await change(view.user);
    gate.release();

    expect(
      await screen.findByText(/^저장 중 입력이 바뀌어 저장하지 않았습니다\. 그사이 다른 곳에서도/, {}, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('「다시 불러오기」는 자격증명 칸·모델·동작 설정을 최신 값으로 바꾸고 인증 배지를 지운다', async () => {
    const { view, dialog } = await openConflicted();

    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect($id('ai-cred-oauth-token').value).toBe('');
    expect($id('ai-model')).toHaveTextContent('Claude Haiku 4.5');
    expect($id('ai-max-turns').value).toBe('7');
    expect(within(aiPanel()).queryAllByText(/✓ 인증됨/)).toHaveLength(0);
    expect(saveButton()).toBeDisabled();
    // 저장 버튼은 편집이 없어 꺼져 있으므로 유형 칸으로 간다
    await waitFor(() => expect(document.activeElement).toBe($id('ai-cred-agent-type')), LOAD);
  });

  it('「내 변경으로 덮어쓰기」는 기준 키 없이 묶음 모델까지 다시 저장한다', async () => {
    const { view, dialog, puts } = await openConflicted();

    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(puts[1]).toMatchObject({ model: 'claude-opus-4-8', secret: { oauthToken: 'sk-mine' } });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(await screen.findByText('저장했습니다.', {}, LOAD)).toBeInTheDocument();
  });

  it('저장 중 다른 탭으로 옮겨 가면 토스트로 알리고, 돌아오면 창이 보인다', async () => {
    const gate = createGate();
    const view = await openAi([
      http.put(`${API}/settings/ai-credential`, async () => {
        await gate.promise;
        return conflictResponse();
      }),
      ...aiCredentialServer(SDK_CREDENTIAL).handlers,
    ]);
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());
    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    gate.release();

    expect(
      await screen.findByText(
        'AI 에이전트 설정이 저장되지 않았습니다. 편집하는 동안 다른 곳에서 먼저 바뀌었습니다 — AI 에이전트 탭에서 확인하세요.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await view.user.click(screen.getByRole('tab', { name: 'AI 에이전트' }));
    expect(await screen.findByRole('alertdialog', { name: CONFLICT_TITLE }, LOAD)).toBeVisible();
  });
});

describe('설정 AI 에이전트 — 동작 설정 편집 충돌 (WD-2029)', () => {
  const T1 = '2026-12-01T09:00:00.123456';
  const T2 = '2026-12-02T09:00:00.234567';
  const T3 = '2026-12-03T09:00:00.345678';
  const BEHAVIOR_ONLY_NOTE = '덮어써도 내가 바꾸지 않은 칸은 지금 저장된 값 그대로 남습니다.';
  type SettingsBody = { settings: Record<string, string>; expectedUpdatedAt?: Record<string, string | null> };

  /**
   * 동작 설정·자격증명 서버. `rows` 는 GET 과 PUT 응답이 함께 쓰는 저장 행이라 시험이 「남이 먼저 바꿈」을 고쳐 넣는다.
   * 모델만 저장 행이 있고(T1) 나머지는 없다. `conflictSettings` 는 앞에서부터 몇 번의 `PUT /settings` 를 409 로 거부할지다.
   */
  async function openBehavior({ conflictSettings = 0, gate }: { conflictSettings?: number; gate?: Promise<void> } = {}) {
    const rows: Record<string, { value: string; updatedAt: string | null }> = {
      'ai.model': { value: 'claude-sonnet-5', updatedAt: T1 },
    };
    const settingsPuts: SettingsBody[] = [];
    const credentialPuts: Record<string, unknown>[] = [];
    const view = await openAi([
      settingsGetHandler({ ai: () => createAiSettings(rows) }),
      http.put(`${API}/settings`, async ({ request }) => {
        const body = (await request.json()) as SettingsBody;
        settingsPuts.push(body);
        await gate;
        if (settingsPuts.length <= conflictSettings) return conflictResponse();
        for (const [key, value] of Object.entries(body.settings)) rows[key] = { value, updatedAt: T2 };
        return HttpResponse.json(createAiSettings(rows));
      }),
      http.put(`${API}/settings/ai-credential`, async ({ request }) => {
        const body = (await request.json()) as { model?: string };
        credentialPuts.push(body as Record<string, unknown>);
        if (body.model !== undefined) rows['ai.model'] = { value: body.model, updatedAt: T3 };
        return HttpResponse.json({
          updatedAtByKey: { 'ai.credential': T2, ...(body.model !== undefined && { 'ai.model': T3 }) },
        });
      }),
      ...aiCredentialServer(SDK_CREDENTIAL).handlers,
      aiAuthStatusServer(() => ({ valid: true })).handler,
    ]);
    return { view, rows, settingsPuts, credentialPuts };
  }
  type View = Awaited<ReturnType<typeof openAi>>;

  const pickModel = (view: View, label: string) => chooseOption(view.user, $id('ai-model'), label);
  const conflictDialog = () => screen.findByRole('alertdialog', { name: CONFLICT_TITLE }, LOAD);
  const noDialog = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
  /** 저장을 누르고 편집이 모두 확정될 때까지(버튼이 꺼질 때까지) 기다린다 */
  async function saveAndSettle(view: View) {
    await view.user.click(saveButton());
    await waitFor(() => expect(saveButton()).toBeDisabled(), LOAD);
  }

  it('모델만 바꾼 저장은 그 칸의 시각만 기준으로 보낸다', async () => {
    const { view, settingsPuts } = await openBehavior();

    await pickModel(view, 'Claude Opus 4.8');
    await saveAndSettle(view);
    await fill(view.user, $id('ai-max-turns'), '20');
    await saveAndSettle(view);

    expect(settingsPuts[0]).toEqual({ settings: { 'ai.model': 'claude-opus-4-8' }, expectedUpdatedAt: { 'ai.model': T1 } });
    // 저장 행이 없던 칸은 null 이다 — 남이 처음 저장했으면 충돌한다
    expect(settingsPuts[1]).toEqual({ settings: { 'ai.max_turns': '20' }, expectedUpdatedAt: { 'ai.max_turns': null } });
  });

  it('409 면 토스트 없이 창을 띄우고 편집을 남긴다', async () => {
    const { view } = await openBehavior({ conflictSettings: 1 });

    await fill(view.user, $id('ai-max-turns'), '20');
    await view.user.click(saveButton());
    const dialog = await conflictDialog();

    expect(dialog).toHaveTextContent('이 AI 에이전트 설정은 편집을 시작한 뒤');
    expect(dialog).toHaveTextContent(BEHAVIOR_ONLY_NOTE);
    expect(dialog).not.toHaveTextContent('API 키·토큰 칸을');
    expect($id('ai-max-turns').value).toBe('20');
    expect(screen.queryByText('다른 관리자가 먼저 바꿨습니다', { exact: false })).toBeNull();
  });

  it('덮어쓰기는 기준 없이 바꾼 칸만 다시 보내고 창을 닫는다', async () => {
    const { view, settingsPuts, credentialPuts } = await openBehavior({ conflictSettings: 1 });
    await fill(view.user, $id('ai-max-turns'), '20');
    await view.user.click(saveButton());

    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await noDialog();
    expect(settingsPuts).toHaveLength(2);
    expect(settingsPuts[1]).toEqual({ settings: { 'ai.max_turns': '20' } });
    expect(credentialPuts).toHaveLength(0);
    expect(saveButton()).toBeDisabled();
  });

  it('다시 불러오기는 최신 값과 새 기준으로 바꾼다', async () => {
    const { view, rows, settingsPuts } = await openBehavior({ conflictSettings: 1 });
    await fill(view.user, $id('ai-max-turns'), '20');
    rows['ai.max_turns'] = { value: '7', updatedAt: T3 };
    await view.user.click(saveButton());

    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '다시 불러오기' }));
    await noDialog();
    expect($id('ai-max-turns').value).toBe('7');
    await fill(view.user, $id('ai-max-turns'), '30');
    await saveAndSettle(view);

    expect(settingsPuts[1].expectedUpdatedAt).toEqual({ 'ai.max_turns': T3 });
  });

  it('이어서 저장하면 저장 응답의 시각을 기준으로 보낸다', async () => {
    const { view, settingsPuts } = await openBehavior();

    await fill(view.user, $id('ai-max-turns'), '20');
    await saveAndSettle(view);
    await fill(view.user, $id('ai-max-turns'), '30');
    await saveAndSettle(view);

    expect(settingsPuts[1].expectedUpdatedAt).toEqual({ 'ai.max_turns': T2 });
  });

  it('동작 설정이 충돌하면 자격증명은 보내지 않고, 덮어쓰기는 둘 다 기준 없이 보낸다', async () => {
    const { view, settingsPuts, credentialPuts } = await openBehavior({ conflictSettings: 1 });
    await fill(view.user, $id('ai-max-turns'), '20');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('API 키·토큰 칸을 비워 두었다면');
    expect(dialog).toHaveTextContent('함께 바꾼 다른 설정도 아직 저장되지 않았으며');
    expect(credentialPuts).toHaveLength(0);
    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(credentialPuts).toHaveLength(1), LOAD);
    await noDialog();
    expect(settingsPuts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(credentialPuts[0]).not.toHaveProperty('expectedUpdatedAt');
  });

  it('모델을 자격증명과 함께 저장하면 모델 기준도 싣고, 그 뒤 모델만 저장하면 응답의 새 시각을 보낸다', async () => {
    const { view, settingsPuts, credentialPuts } = await openBehavior();

    await pickModel(view, 'Claude Opus 4.8');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await saveAndSettle(view);
    await pickModel(view, 'Claude Haiku 4.5');
    await saveAndSettle(view);

    expect(credentialPuts[0].expectedUpdatedAt).toEqual({ 'ai.credential': T1, 'ai.model': T1 });
    expect(settingsPuts[0].expectedUpdatedAt).toEqual({ 'ai.model': T3 });
  });

  // PUT /settings 는 ai.* 행을 모두 돌려준다 — 두 요청 사이에 남이 저장한 모델 시각을 내 기준으로 삼으면 충돌을 놓친다.
  it('묶음 저장 뒤의 PUT /settings 응답에 남의 모델 시각이 있어도 모델 기준은 옮기지 않는다', async () => {
    const OTHER = '2026-12-04T09:00:00.456789';
    const gate = createGate();
    const { view, rows, settingsPuts } = await openBehavior({ gate: gate.promise });

    await pickModel(view, 'Claude Opus 4.8');
    await fill(view.user, $id('ai-max-turns'), '20');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());
    await waitFor(() => expect(settingsPuts).toHaveLength(1), LOAD);
    rows['ai.model'] = { value: 'claude-haiku-4-5', updatedAt: OTHER };
    gate.release();
    await waitFor(() => expect(saveButton()).toBeDisabled(), LOAD);

    await pickModel(view, 'Claude Sonnet 5');
    await saveAndSettle(view);

    expect(settingsPuts[1].expectedUpdatedAt).toEqual({ 'ai.model': T3 });
  });

  it('묶음 저장이 성공한 뒤 나머지 설정이 충돌하면 다시 저장 안내가 아니라 창을 띄운다', async () => {
    const { view, settingsPuts, credentialPuts } = await openBehavior({ conflictSettings: 1 });
    await pickModel(view, 'Claude Opus 4.8');
    await fill(view.user, $id('ai-max-turns'), '20');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent(BEHAVIOR_ONLY_NOTE);
    expect(screen.queryByText(/^저장 중 입력이 바뀌어/)).toBeNull();
    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await noDialog();
    expect(settingsPuts[1]).toEqual({ settings: { 'ai.max_turns': '20' } });
    expect(credentialPuts).toHaveLength(1);
  });

  it.each([
    ['동작 설정', () => $id('ai-max-turns'), '30'],
    ['자격증명 칸', () => $id('ai-cred-oauth-token'), 'sk-late'],
  ])('응답을 기다리는 동안 %s을 고치면 창 대신 다시 저장하라고 알린다', async (_name, field, value) => {
    const gate = createGate();
    const { view, credentialPuts } = await openBehavior({ conflictSettings: 1, gate: gate.promise });
    await fill(view.user, $id('ai-max-turns'), '20');
    await view.user.click(saveButton());
    await fill(view.user, field(), value);
    gate.release();

    expect(await screen.findByText(/^저장 중 입력이 바뀌어 저장하지 않았습니다/, {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(credentialPuts).toHaveLength(0);
  });

  it('동작 설정만 충돌했으면 자격증명을 읽지 못해도 다시 불러오고 인증 표시를 남긴다', async () => {
    const { view, rows } = await openBehavior({ conflictSettings: 1 });
    await view.user.click(screen.getAllByRole('button', { name: '인증 확인' })[0]);
    await waitFor(() => expect(within(aiPanel()).queryAllByText(/✓ 인증됨/).length).toBeGreaterThan(0), LOAD);
    await fill(view.user, $id('ai-max-turns'), '20');
    rows['ai.max_turns'] = { value: '7', updatedAt: T3 };
    await view.user.click(saveButton());
    const dialog = await conflictDialog();
    mswServer.use(http.get(`${API}/settings/ai-credential`, () => HttpResponse.json({ message: 'boom' }, { status: 500 })));

    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    await noDialog();
    expect($id('ai-max-turns').value).toBe('7');
    expect(within(aiPanel()).queryAllByText(/✓ 인증됨/).length).toBeGreaterThan(0);
    expect(within(aiPanel()).getByText(/자격증명을 다시 읽지 못했습니다/)).toBeVisible();
  });

  it('상대가 유형과 모델을 함께 바꿨으면 다시 불러오기가 유형도 바꾸고 인증 표시를 지운다', async () => {
    const { view, rows } = await openBehavior({ conflictSettings: 1 });
    await view.user.click(screen.getAllByRole('button', { name: '인증 확인' })[0]);
    await waitFor(() => expect(within(aiPanel()).queryAllByText(/✓ 인증됨/).length).toBeGreaterThan(0), LOAD);
    await pickModel(view, 'Claude Opus 4.8');
    rows['ai.model'] = { value: 'openai/gpt-4o', updatedAt: T3 };
    mswServer.use(
      http.get(`${API}/settings/ai-credential`, () =>
        HttpResponse.json({ ...OPENCODE_CREDENTIAL, updatedAtByKey: { 'ai.credential': T3 } }),
      ),
    );
    await view.user.click(saveButton());

    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '다시 불러오기' }));

    await noDialog();
    expect($id('ai-cred-agent-type')).toHaveTextContent('OpenCode');
    expect(within(aiPanel()).queryAllByText(/✓ 인증됨/)).toHaveLength(0);
    expect(saveButton()).toBeDisabled();
  });

  it('묶음 저장 뒤 재조회가 실패해도, 나머지 설정의 재저장·덮어쓰기는 자격증명을 다시 보내지 않는다', async () => {
    const { view, settingsPuts, credentialPuts } = await openBehavior({ conflictSettings: 2 });
    mswServer.use(http.get(`${API}/settings/ai-credential`, () => HttpResponse.json({ message: 'boom' }, { status: 500 })));
    await pickModel(view, 'Claude Opus 4.8');
    await fill(view.user, $id('ai-max-turns'), '20');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());
    // 창을 닫고 다시 저장해도 이미 저장된 비밀을 미저장으로 보지 않는다
    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '계속 편집' }));
    await noDialog();
    expect($id('ai-cred-oauth-token').value).toBe('');
    await view.user.click(saveButton());

    await view.user.click(within(await conflictDialog()).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await noDialog();
    expect(settingsPuts[2]).toEqual({ settings: { 'ai.max_turns': '20' } });
    expect(credentialPuts).toHaveLength(1);
  });

  it('묶음 저장이 성공한 뒤 입력을 고쳤으면 나머지 설정만 저장하지 않았다고 알린다', async () => {
    const gate = createGate();
    const { view, settingsPuts } = await openBehavior({ conflictSettings: 1, gate: gate.promise });
    await pickModel(view, 'Claude Opus 4.8');
    await fill(view.user, $id('ai-max-turns'), '20');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());
    await waitFor(() => expect(settingsPuts).toHaveLength(1), LOAD);
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-late');
    gate.release();

    expect(
      await screen.findByText(/^자격증명과 모델은 저장했지만, 저장 중 입력이 바뀌어 나머지 설정은 저장하지 않았습니다/, {}, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('묶음 저장이 성공한 뒤 다른 탭에 있으면 나머지 설정만 저장되지 않았다고 알린다', async () => {
    const gate = createGate();
    const { view, settingsPuts } = await openBehavior({ conflictSettings: 1, gate: gate.promise });
    await pickModel(view, 'Claude Opus 4.8');
    await fill(view.user, $id('ai-max-turns'), '20');
    await fill(view.user, $id('ai-cred-oauth-token'), 'sk-mine');
    await view.user.click(saveButton());
    await waitFor(() => expect(settingsPuts).toHaveLength(1), LOAD);
    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    gate.release();

    expect(await screen.findByText(/^나머지 AI 에이전트 설정이 저장되지 않았습니다/, {}, LOAD)).toBeInTheDocument();
  });

  it('다른 탭에 있으면 토스트로 알린다', async () => {
    const gate = createGate();
    const { view } = await openBehavior({ conflictSettings: 1, gate: gate.promise });
    await fill(view.user, $id('ai-max-turns'), '20');
    await view.user.click(saveButton());
    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    gate.release();

    expect(
      await screen.findByText(
        'AI 에이전트 설정이 저장되지 않았습니다. 편집하는 동안 다른 곳에서 먼저 바뀌었습니다 — AI 에이전트 탭에서 확인하세요.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });
});
