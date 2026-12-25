/**
 * AI 공급자 호스팅 위치 선언 — 채팅·분류 자격증명, 임베딩 (E2E ai-hosting-declaration, S3 §5-5 를 옮김)
 *
 * 서버 계약(Task 1 4171b61d + 231008d7): 자격증명 `payload.hosting`/임베딩 `hosting` 은 'EXTERNAL'|'SELF_HOSTED',
 * Claude 계열의 SELF_HOSTED 는 400, 자체 호스팅으로 "올리는" 선언은 security:settings 가 없으면 403
 * HOSTING_DECLARATION_FORBIDDEN, 전송 대상(공급자·주소)이 바뀌면 선언은 유지되지 않는다. 화면은 같은 규칙으로 먼저
 * 잠그고(권한) 되돌리고(대상 변경) 알린다 — 그래서 저장 바디의 hosting 을 셀 단위로 단언한다.
 * (비활성 라벨의 흐림 CSS·호버 시 툴팁 없음은 계산된 스타일·호버라 E2E 에 남겼다 — ai-hosting-declaration.spec.ts)
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderPage } from '@/test/renderPage';
import type { AiClassifyCredentialUpsertPayload, AiCredentialUpsertPayload } from '@/types/settings';

import {
  createAiClassifyCredential,
  createAiCredential,
  createEmbeddingConfig,
} from '../../../e2e/factories/admin.factory';
import { createAdminUserDetail } from '../../../e2e/factories/auth.factory';
import { ADMIN_ROLES, adminErrorBody, LOAD, settingsHandlers } from './adminTest.test-helpers';


/** 자체 호스팅 선언 권한(security:settings)이 있는 ADMIN 의 권한 코드 */
const WITH_SECURITY = ['user:read', 'role:read', 'dataset:read', 'ai:settings', 'security:settings'];
/** 자체 호스팅 선언 권한(security:settings)이 없는 사용자 — 설정 화면은 ADMIN 이라 열린다 */
const WITHOUT_SECURITY = ['user:read', 'role:read', 'dataset:read', 'ai:settings'];

/** 권한 없음 안내(라디오 aria-describedby 본문). */
const NO_PERMISSION_HINT = '보안 설정 권한이 있어야 자체 호스팅으로 선언할 수 있습니다.';
/** 권한 없는 사용자에게 보이는 강등 안내 — 다시 선언하라는 대신 요청 경로를 알린다. */
const DEMOTED_NO_PERMISSION =
  '공급자나 주소가 바뀌어 호스팅 위치를 외부 서비스로 되돌렸습니다. 새 주소가 조직 내부 서버라면 보안 설정 권한이 있는 관리자에게 자체 호스팅 선언을 요청하세요.';

const credentialGroup = () => screen.findByRole('group', { name: '자격증명' }, LOAD);
const hostingGroup = async () => within(await credentialGroup()).getByRole('radiogroup', { name: '호스팅 위치' });

/** 사설 주소 opencode 자격증명(저장된 상태). */
const corpOpencode = (hosting?: 'EXTERNAL' | 'SELF_HOSTED') =>
  createAiCredential({
    agentType: 'opencode',
    configured: true,
    payload: { providerId: 'openai', baseURL: 'http://10.0.0.5/v1', ...(hosting ? { hosting } : {}) },
    secretFieldNames: ['apiKey'],
  });

/** 자격증명 GET/PUT 모킹 — PUT 바디를 puts 에 모은다 */
function credentialHandlers(get = createAiCredential(), putResponse?: Response) {
  const puts: AiCredentialUpsertPayload[] = [];
  return {
    puts,
    handlers: [
      http.get('/api/v1/settings/ai-credential', () => HttpResponse.json(get)),
      http.put('/api/v1/settings/ai-credential', async ({ request }) => {
        puts.push((await request.json()) as AiCredentialUpsertPayload);
        return putResponse ?? HttpResponse.json({});
      }),
    ],
  };
}

/** 분류 자격증명 GET/PUT 모킹 */
function classifyHandlers(get = createAiClassifyCredential()) {
  const puts: AiClassifyCredentialUpsertPayload[] = [];
  return {
    puts,
    handlers: [
      http.get('/api/v1/settings/ai-classify-credential', () => HttpResponse.json(get)),
      http.put('/api/v1/settings/ai-classify-credential', async ({ request }) => {
        puts.push((await request.json()) as AiClassifyCredentialUpsertPayload);
        return HttpResponse.json({ updatedAtByKey: {} });
      }),
    ],
  };
}

/** 설정 화면을 연다 — 권한 코드와 이 시험의 모킹을 받는다 */
function openSettings(permissions: string[], handlers: RequestHandler[]) {
  return renderPage('/admin/settings', {
    user: createAdminUserDetail(),
    roles: ADMIN_ROLES,
    permissions,
    handlers: [...handlers, ...settingsHandlers()],
  });
}

describe('AI 공급자 호스팅 위치 선언 (S3 §5-5)', () => {
  it('Claude 계열은 선택지 없이 읽기 전용 "외부 서비스"', async () => {
    const cred = credentialHandlers(createAiCredential({ agentType: 'sdk', configured: true }));
    openSettings(WITH_SECURITY, cred.handlers);

    const group = await credentialGroup();
    expect(within(group).getByText('호스팅 위치', { exact: true })).toBeVisible();
    expect(within(group).queryByRole('radiogroup')).toBeNull();
    expect(within(group).queryAllByRole('radio')).toHaveLength(0);
    expect(within(group).getByText('외부 서비스', { exact: true })).toBeVisible();
    expect(
      within(group).getByText(
        "Claude 는 Anthropic 서버에서 실행됩니다. AI 분석 정책이 '자체 호스팅 모델만'인 등급의 데이터에는 사용되지 않습니다.",
      ),
    ).toBeVisible();
  });

  it('opencode 를 자체 호스팅으로 바꾸면 확인 후 payload.hosting=SELF_HOSTED 로 저장한다', async () => {
    const cred = credentialHandlers(corpOpencode());
    const { user } = openSettings(WITH_SECURITY, cred.handlers);

    // 저장 문서에 키가 없으면 기본 외부.
    const group = await hostingGroup();
    expect(within(group).getByRole('radio', { name: '외부 서비스' })).toBeChecked();
    await user.click(within(group).getByRole('radio', { name: '자체 호스팅' }));

    const dialog = await screen.findByRole('alertdialog');
    // 보안 탭 선택지와 같은 정책 이름으로 부르고, 등급 이름은 기본 설정의 예시로만 든다(테넌트가 정책을 바꿀 수 있다).
    expect(dialog).toHaveTextContent(
      "자체 호스팅으로 선언하면 AI 분석 정책이 '자체 호스팅 모델만'인 등급(예: 기본 설정의 민감·기밀)의 데이터가 이 공급자로 전송됩니다.",
    );
    // 사설 주소라 공용 주소 경고는 없다.
    expect(dialog).not.toHaveTextContent('공용 인터넷 주소');
    await user.click(within(dialog).getByRole('button', { name: '자체 호스팅으로 선언' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(await hostingGroup()).getByRole('radio', { name: '자체 호스팅' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(cred.puts).toHaveLength(1));
    expect(cred.puts[0]).toEqual({
      agentType: 'opencode',
      payload: { providerId: 'openai', baseURL: 'http://10.0.0.5/v1', reasoningEffort: '', hosting: 'SELF_HOSTED' },
      secret: {},
      expectedUpdatedAt: { 'ai.credential': '2026-12-01T09:00:00.123456' },
    });
  });

  it('공용 주소면 확인 창에 경고를 보이고, 취소하면 외부 그대로다', async () => {
    const cred = credentialHandlers(
      createAiCredential({
        agentType: 'opencode',
        configured: true,
        payload: { providerId: 'openai', baseURL: 'https://api.openai.com/v1' },
      }),
    );
    const { user } = openSettings(WITH_SECURITY, cred.handlers);
    await user.click(within(await hostingGroup()).getByRole('radio', { name: '자체 호스팅' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('이 주소는 공용 인터넷 주소로 보입니다');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(await hostingGroup()).getByRole('radio', { name: '외부 서비스' })).toBeChecked();
    // 취소는 아무것도 바꾸지 않는다 — 저장 버튼이 열리지 않는다(미저장 변경 없음).
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('security:settings 가 없으면 자체 호스팅 라디오가 비활성이고 이유를 한 곳에만 보인다', async () => {
    const cred = credentialHandlers(corpOpencode());
    openSettings(WITHOUT_SECURITY, cred.handlers);

    const group = await hostingGroup();
    const self = within(group).getByRole('radio', { name: '자체 호스팅' });
    expect(self).toBeDisabled();
    expect(self).toHaveAccessibleDescription(NO_PERMISSION_HINT);
    expect(within(group).getByRole('radio', { name: '외부 서비스' })).toBeEnabled();
    // 이유는 본문 한 곳에만 — 호버해도 툴팁이 라벨·선택값을 가리지 않는다(호버·흐림 CSS 는 E2E).
    expect(within(await credentialGroup()).getAllByText(NO_PERMISSION_HINT, { exact: true })).toHaveLength(1);
  });

  it('권한 없이도 저장된 자체 호스팅 선언은 같은 주소 그대로 유지·저장할 수 있다', async () => {
    const cred = credentialHandlers(corpOpencode('SELF_HOSTED'));
    const { user } = openSettings(WITHOUT_SECURITY, cred.handlers);

    expect(within(await hostingGroup()).getByRole('radio', { name: '자체 호스팅' })).toBeChecked();
    // 비밀만 바꾸는 저장 — 서버는 같은 목적지의 기존 선언 유지를 권한 없이 허용한다.
    await user.type(document.getElementById('ai-cred-opencode-api-key') as HTMLInputElement, 'sk-rotated');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(cred.puts).toHaveLength(1));
    expect(cred.puts[0].payload.hosting).toBe('SELF_HOSTED');
    expect(cred.puts[0].secret).toEqual({ apiKey: 'sk-rotated' });
  });

  it('저장된 자체 호스팅에서 기본 URL 을 바꾸면 외부로 되돌리고 알린 뒤 EXTERNAL 로 저장한다', async () => {
    const cred = credentialHandlers(corpOpencode('SELF_HOSTED'));
    const { user } = openSettings(WITHOUT_SECURITY, cred.handlers);
    expect(within(await hostingGroup()).getByRole('radio', { name: '자체 호스팅' })).toBeChecked();

    fireEvent.change(document.getElementById('ai-cred-base-url') as HTMLInputElement, {
      target: { value: 'https://api.openai.com/v1' },
    });

    const group = await hostingGroup();
    await waitFor(() => expect(within(group).getByRole('radio', { name: '외부 서비스' })).toBeChecked());
    // 권한이 없으면 "다시 선언하세요" 대신 요청 경로를 알리고, 이 배너가 비활성 이유를 겸한다(권한 안내 줄은 따로 없다).
    const cred1 = await credentialGroup();
    expect(within(cred1).getByText(DEMOTED_NO_PERMISSION)).toBeVisible();
    expect(within(cred1).queryByText(/자체 호스팅으로 다시 선언하세요/)).toBeNull();
    expect(within(cred1).queryByText(NO_PERMISSION_HINT, { exact: true })).toBeNull();
    // 새 목적지에 대한 선언은 "올리는" 변경이라 권한 없는 사용자는 다시 고를 수 없다(서버 403 과 같은 판정).
    const self = within(group).getByRole('radio', { name: '자체 호스팅' });
    expect(self).toBeDisabled();
    expect(self).toHaveAccessibleDescription(DEMOTED_NO_PERMISSION);

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(cred.puts).toHaveLength(1));
    expect(cred.puts[0].payload).toMatchObject({ baseURL: 'https://api.openai.com/v1', hosting: 'EXTERNAL' });
  });

  it('권한이 있으면 강등 안내가 자체 호스팅으로 다시 선언하라고 한다', async () => {
    const cred = credentialHandlers(corpOpencode('SELF_HOSTED'));
    openSettings(WITH_SECURITY, cred.handlers);
    await hostingGroup();
    fireEvent.change(document.getElementById('ai-cred-base-url') as HTMLInputElement, {
      target: { value: 'http://10.0.0.9/v1' },
    });

    const group = await hostingGroup();
    await waitFor(() => expect(within(group).getByRole('radio', { name: '외부 서비스' })).toBeChecked());
    expect(
      within(await credentialGroup()).getByText(
        '공급자나 주소가 바뀌어 호스팅 위치를 외부 서비스로 되돌렸습니다. 새 주소가 조직 내부 서버라면 자체 호스팅으로 다시 선언하세요.',
      ),
    ).toBeVisible();
    expect(within(group).getByRole('radio', { name: '자체 호스팅' })).toBeEnabled();
  });

  it('AI 분류 미설정 요약은 이어받은 채팅 설정의 호스팅 위치를 보인다', async () => {
    const cred = credentialHandlers(corpOpencode('SELF_HOSTED'));
    const { user } = openSettings(WITH_SECURITY, [...cred.handlers, ...classifyHandlers().handlers]);
    await user.click(await screen.findByRole('tab', { name: 'AI 분류' }, LOAD));
    const panel = await screen.findByRole('tabpanel', { name: 'AI 분류' });

    expect(await within(panel).findByText('AI 에이전트 설정을 사용 중입니다.')).toBeVisible();
    const row = within(panel).getByText('호스팅 위치');
    expect(row.tagName).toBe('DT');
    expect(row.nextElementSibling).toHaveTextContent(/^자체 호스팅$/);
  });

  it('서버가 403 HOSTING_DECLARATION_FORBIDDEN 으로 거부하면 서버 문구를 그대로 보인다', async () => {
    // 화면 판정과 서버 판정이 어긋난 경우(권한이 그 사이 회수됨 등) — 저장 실패를 조용히 삼키지 않는다.
    const message = '자체 호스팅 선언에는 보안 설정 권한(security:settings)이 필요합니다';
    const cred = credentialHandlers(
      corpOpencode(),
      HttpResponse.json(adminErrorBody(403, message, 'HOSTING_DECLARATION_FORBIDDEN'), { status: 403 }),
    );
    const { user } = openSettings(WITH_SECURITY, cred.handlers);
    await user.click(within(await hostingGroup()).getByRole('radio', { name: '자체 호스팅' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '자체 호스팅으로 선언' }));
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByText('저장했습니다.')).toBeNull();
  });

  it('AI 분류 탭도 같은 필드로 호스팅 위치를 저장한다', async () => {
    const cred = credentialHandlers(createAiCredential({ agentType: 'cli-api', configured: true, secretFieldNames: ['apiKey'] }));
    const classify = classifyHandlers(
      createAiClassifyCredential({
        agentType: 'opencode',
        configured: true,
        payload: { providerId: 'openai', baseURL: 'http://ollama:11434/v1' },
        secretFieldNames: ['apiKey'],
        model: 'openai/gpt-4o-mini',
      }),
    );
    const { user } = openSettings(WITH_SECURITY, [...cred.handlers, ...classify.handlers]);
    await user.click(await screen.findByRole('tab', { name: 'AI 분류' }, LOAD));
    const panel = await screen.findByRole('tabpanel', { name: 'AI 분류' });
    const group = await within(panel).findByRole('radiogroup', { name: '호스팅 위치' });

    await user.click(within(group).getByRole('radio', { name: '자체 호스팅' }));
    const dialog = await screen.findByRole('alertdialog');
    // 컨테이너 이름(점 없는 호스트)은 사설로 본다.
    expect(dialog).not.toHaveTextContent('공용 인터넷 주소');
    await user.click(within(dialog).getByRole('button', { name: '자체 호스팅으로 선언' }));
    await user.click(within(panel).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(classify.puts).toHaveLength(1));
    expect(classify.puts[0]).toMatchObject({ agentType: 'opencode', payload: { hosting: 'SELF_HOSTED' } });
  });

  describe('임베딩 탭', () => {
    /** 임베딩 설정·저장 모킹 — 저장 바디를 saves 에 모은다 */
    function embeddingHandlers(config = createEmbeddingConfig()) {
      const saves: unknown[] = [];
      return {
        saves,
        handlers: [
          http.get('/api/v1/settings/embedding', () => HttpResponse.json(config)),
          http.put('/api/v1/settings/embedding', async ({ request }) => {
            saves.push(await request.json());
            return HttpResponse.json(config);
          }),
          // 저장 전 연결 확인(차원 측정) — 응답 차원이 같아 확인 창 없이 저장으로 이어진다
          http.post('/api/v1/settings/embedding/test', () => HttpResponse.json({ dimension: 1024 })),
          http.get('/api/v1/settings/embedding/impact', () =>
            HttpResponse.json({ chunks: 0, datasets: 0, rowSearchIndexes: 0 }),
          ),
        ],
      };
    }
    async function openEmbeddingTab(permissions: string[], handlers: RequestHandler[]) {
      const view = openSettings(permissions, [...credentialHandlers().handlers, ...handlers]);
      await view.user.click(await screen.findByRole('tab', { name: '임베딩' }, LOAD));
      expect(await screen.findByText('임베딩 provider 설정')).toBeVisible();
      return view;
    }
    const embeddingHosting = async () =>
      within(await screen.findByRole('tabpanel', { name: '임베딩' })).getByRole('radiogroup', { name: '호스팅 위치' });

    it('자체 호스팅을 선언하면 저장 요청에 hosting 을 싣는다', async () => {
      const emb = embeddingHandlers();
      const { user } = await openEmbeddingTab(WITH_SECURITY, emb.handlers);

      expect(within(await embeddingHosting()).getByRole('radio', { name: '외부 서비스' })).toBeChecked();
      await user.click(within(await embeddingHosting()).getByRole('radio', { name: '자체 호스팅' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).not.toHaveTextContent('공용 인터넷 주소');
      await user.click(within(dialog).getByRole('button', { name: '자체 호스팅으로 선언' }));
      await user.click(screen.getByRole('button', { name: '저장' }));

      await waitFor(() => expect(emb.saves).toHaveLength(1));
      expect(emb.saves[0]).toEqual({
        provider: 'OLLAMA',
        model: 'bge-m3',
        baseUrl: 'http://host.docker.internal:11434',
        hosting: 'SELF_HOSTED',
        expectedUpdatedAt: createEmbeddingConfig().updatedAtByKey,
      });
    });

    it('권한이 없으면 비활성, 저장된 자체 호스팅도 Base URL 을 바꾸면 외부로 되돌린다', async () => {
      const emb = embeddingHandlers(createEmbeddingConfig({ hosting: 'SELF_HOSTED' }));
      const { user } = await openEmbeddingTab(WITHOUT_SECURITY, emb.handlers);

      expect(within(await embeddingHosting()).getByRole('radio', { name: '자체 호스팅' })).toBeChecked();
      fireEvent.change(screen.getByLabelText(/Base URL/), { target: { value: 'https://api.openai.com' } });
      const group = await embeddingHosting();
      await waitFor(() => expect(within(group).getByRole('radio', { name: '외부 서비스' })).toBeChecked());
      expect(within(group).getByRole('radio', { name: '자체 호스팅' })).toBeDisabled();
      expect(screen.getByText(DEMOTED_NO_PERMISSION)).toBeVisible();

      await user.click(screen.getByRole('button', { name: '저장' }));
      await waitFor(() => expect(emb.saves).toHaveLength(1));
      expect(emb.saves[0]).toMatchObject({ baseUrl: 'https://api.openai.com', hosting: 'EXTERNAL' });
    });
  });
});
