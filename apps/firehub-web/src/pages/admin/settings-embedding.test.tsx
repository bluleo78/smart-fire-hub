/**
 * 설정 임베딩 탭(#713) E2E → vitest 이전 (WD-1435 Task 2) — `e2e/pages/admin/embedding-settings.spec.ts`.
 *
 * 판정: 저장·연결 테스트 요청 본문, 영향도 쿼리, 재임베딩 확인 창, 오류 문구·토스트, 진행 중 입력이 바뀔 때 늦은 응답 폐기(#716),
 * 필수 입력 안내(WD-862), 이탈 가드, 재임베딩 카드는 모두 happy-dom + MSW 로 재현된다.
 * E2E 에 남긴 것: 화면당 `@wiring` 1건(미설정 → Ollama 저장), 탭 스트립 계산된 overflow-y(`@layout`).
 *
 * 「일어나지 않았다」 단언(늦은 응답을 버림) 앞의 `sleep` 은 응답 처리 시간을 한 번 흘려 주는 것이다 —
 * 버려지는 것이 기대 결과라 기다릴 양성 신호가 없다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { server as mswServer } from '@/test/msw/server';

import {
  createEmbeddingConfig,
  createEmbeddingStatus,
  UNCONFIGURED_EMBEDDING,
} from '../../../e2e/factories/admin.factory';
import { chooseOption, createGate, fill, sleep } from './adminShared.test-helpers';
import { LOAD } from './adminTest.test-helpers';
import {
  conflictResponse,
  gatedPost,
  renderSettings,
  renderSettingsApp,
} from './settingsTest.test-helpers';
import { API } from './userTest.test-helpers';

const BASE_PAYLOAD = {
  provider: 'OLLAMA',
  model: 'bge-m3',
  baseUrl: 'http://host.docker.internal:11434',
  // S3 §5-5 — 화면은 호스팅 위치를 항상 명시한다(생략 시 서버가 대상 변경 여부로 강등하는 규칙과 어긋나지 않게).
  hosting: 'EXTERNAL',
};
// WD-2011 — 저장(PUT)에만 싣는 편집 충돌 기준(연결 테스트에는 없다). 팩토리 기본 응답의 시각 그대로다.
const STAMP = createEmbeddingConfig().updatedAtByKey;
const KEY_HINT = '저장된 키 ****ab12 — 비우면 유지됩니다';
const INPUT_CHANGED = '저장 중 입력이 바뀌어 저장하지 않았습니다. 다시 저장하세요.';
const TIMEOUT_FAILURE =
  '임베딩 연결 테스트 실패: 임베딩 서버가 제한 시간 안에 응답하지 않았습니다 — 서버 상태와 Base URL 을 확인하세요';

/** 임베딩 API 서버 — E2E `setupEmbeddingMocks` 와 같은 응답·캡처. 각 오류 상태는 `opts` 로 흉내 낸다 */
function embeddingServer(
  opts: {
    config?: ReturnType<typeof createEmbeddingConfig>;
    status?: ReturnType<typeof createEmbeddingStatus>;
    probe?: { status?: number; body: unknown };
    impact?: { status?: number; body: unknown };
    save?: { status?: number; body?: unknown };
  } = {},
) {
  const config = opts.config ?? createEmbeddingConfig();
  const probes: unknown[] = [];
  const impacts: URL[] = [];
  const saves: unknown[] = [];
  const reindexes: unknown[] = [];
  const handlers: RequestHandler[] = [
    http.get(`${API}/settings/embedding`, () => HttpResponse.json(config)),
    http.get(`${API}/admin/embedding/status`, () => HttpResponse.json(opts.status ?? createEmbeddingStatus())),
    http.post(`${API}/settings/embedding/test`, async ({ request }) => {
      probes.push(await request.json());
      return HttpResponse.json((opts.probe?.body ?? { dimension: config.dimension ?? 1024 }) as object, {
        status: opts.probe?.status ?? 200,
      });
    }),
    http.get(`${API}/settings/embedding/impact`, ({ request }) => {
      impacts.push(new URL(request.url));
      return HttpResponse.json((opts.impact?.body ?? { chunks: 0, datasets: 0, rowSearchIndexes: 0 }) as object, {
        status: opts.impact?.status ?? 200,
      });
    }),
    http.put(`${API}/settings/embedding`, async ({ request }) => {
      saves.push(await request.json());
      return HttpResponse.json((opts.save?.body ?? config) as object, { status: opts.save?.status ?? 200 });
    }),
    http.post(`${API}/admin/embedding/reindex-all`, async ({ request }) => {
      reindexes.push(await request.text());
      return HttpResponse.json({ chunks: 10, datasets: 2, rowSearchIndexes: 0 }, { status: 202 });
    }),
  ];
  return { handlers, probes, impacts, saves, reindexes };
}

type Server = ReturnType<typeof embeddingServer>;

/** 임베딩 탭을 연다 — 앞에 둔 `extra` 핸들러가 서버 핸들러를 이긴다 */
async function openEmbedding(server: Server, extra: RequestHandler[] = []) {
  const view = renderSettings({ handlers: [...extra, ...server.handlers] });
  await view.user.click(await screen.findByRole('tab', { name: '임베딩' }, LOAD));
  await screen.findByText('임베딩 provider 설정', {}, LOAD);
  return view;
}

// 필수 표시(*)가 라벨에 붙어 있어(WD-862) 정확히 일치하지 않는다 — 앞부분만 본다(E2E getByLabel 의 부분 일치와 같다).
const model = () => screen.getByLabelText(/^모델/) as HTMLInputElement;
const baseUrl = () => screen.getByLabelText(/^Base URL/) as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: '저장' });
const probeButton = () => screen.getByRole('button', { name: '연결 테스트' });
/** 연결 테스트 결과 줄(<p role="status">) */
const statusLines = () => document.querySelectorAll('p[role="status"]');
/** 토스트(sonner) 본문들 — 결과 줄과 같은 문구가 겹칠 수 있어 토스트만 따로 본다 */
const toastTexts = () => [...document.querySelectorAll('[data-sonner-toast]')].map((t) => t.textContent ?? '');
const expectToast = (text: string) => waitFor(() => expect(toastTexts().some((t) => t.includes(text))).toBe(true), LOAD);

describe('설정 임베딩 — 저장·연결 테스트', () => {
  it('미설정 테넌트가 Ollama 를 저장한다(영향 0 이면 확인 창 없이 PUT)', async () => {
    const server = embeddingServer({
      config: UNCONFIGURED_EMBEDDING,
      status: createEmbeddingStatus({ configured: false, model: null, dimension: null }),
      probe: { body: { dimension: 1024 } },
    });
    const view = await openEmbedding(server);

    // 미설정 배너: 무엇이 멈췄는지 알린다. 검색이 멈춘 상태라 가장 강한 주의(caution) 변형이다(스펙 §6.1).
    const banner = (await screen.findByText('임베딩이 설정되지 않았습니다')).closest('[data-variant]');
    expect(banner).toHaveAttribute('data-variant', 'caution');
    expect(screen.getByText(/문서 검색·데이터셋 탐색·행 검색이 동작하지 않습니다/)).toBeVisible();
    expect(screen.getByRole('button', { name: '전체 재임베딩 실행' })).toBeDisabled();

    await fill(view.user, model(), 'bge-m3');
    await fill(view.user, baseUrl(), 'http://host.docker.internal:11434');
    await view.user.click(saveButton());

    await waitFor(() => expect(server.saves).toHaveLength(1));
    expect(server.impacts[0].searchParams.get('model')).toBe('bge-m3');
    expect(server.impacts[0].searchParams.get('dimension')).toBe('1024');
    expect(server.saves[0]).toEqual({ ...BASE_PAYLOAD, expectedUpdatedAt: {} });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await screen.findByText('임베딩 설정을 저장했습니다', {}, LOAD)).toBeVisible();
  });

  it('저장된 값이 폼에 채워지고 VOYAGE 선택지는 없다', async () => {
    const server = embeddingServer({
      config: createEmbeddingConfig({
        provider: 'OPENAI',
        model: 'text-embedding-3-small',
        baseUrl: 'https://api.openai.com',
        dimension: 1536,
        apiKeyMasked: '****ab12',
      }),
    });
    const view = await openEmbedding(server);

    await waitFor(() => expect(model().value).toBe('text-embedding-3-small'));
    expect(document.getElementById('embedding-provider')).toHaveTextContent('OpenAI');
    expect(baseUrl().value).toBe('https://api.openai.com');
    // 키는 값으로 내려오지 않는다 — 마스크는 안내문으로만.
    expect((screen.getByLabelText('API 키') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(KEY_HINT)).toBeVisible();

    await view.user.click(document.getElementById('embedding-provider')!);
    expect(await screen.findByRole('option', { name: 'OpenAI' })).toBeVisible();
    expect(screen.queryByRole('option', { name: /Voyage/ })).toBeNull();
  });

  it('연결 테스트는 측정 차원을, 실패는 서버 원인을 보여준다', async () => {
    const server = embeddingServer({ probe: { body: { dimension: 1024 } } });
    const view = await openEmbedding(server);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await view.user.click(probeButton());
    expect(await screen.findByText('연결 성공 · 1024차원', {}, LOAD)).toBeVisible();
    expect(server.probes).toEqual([BASE_PAYLOAD]);

    // 실패: 같은 경로를 400 으로 다시 모킹(앞에 둔 핸들러가 이긴다) — 서버가 알려준 원인을 그대로 보인다.
    const reason =
      '임베딩 연결 테스트 실패: 임베딩 서버에서 요청한 주소나 모델을 찾을 수 없습니다(HTTP 404) — Base URL 과 모델 이름을 확인하세요';
    mswServer.use(
      http.post(`${API}/settings/embedding/test`, () => HttpResponse.json({ message: reason }, { status: 400 })),
    );
    await view.user.click(probeButton());
    expect(await screen.findByText(/요청한 주소나 모델을 찾을 수 없습니다\(HTTP 404\)/, {}, LOAD)).toBeVisible();
  });

  it('모델·차원이 바뀌면 재임베딩 확인 창을 띄우고, 확인해야 저장한다', async () => {
    const server = embeddingServer({
      probe: { body: { dimension: 1536 } },
      impact: { body: { chunks: 120, datasets: 8, rowSearchIndexes: 2 } },
      save: { body: createEmbeddingConfig({ provider: 'OPENAI', model: 'text-embedding-3-small', dimension: 1536 }) },
    });
    const view = await openEmbedding(server);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await chooseOption(view.user, document.getElementById('embedding-provider')!, 'OpenAI');
    await fill(view.user, model(), 'text-embedding-3-small');
    await fill(view.user, baseUrl(), 'https://api.openai.com');
    await fill(view.user, screen.getByLabelText('API 키'), 'sk-test-1234');
    await view.user.click(saveButton());

    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    expect(server.impacts[0].searchParams.get('model')).toBe('text-embedding-3-small');
    expect(server.impacts[0].searchParams.get('dimension')).toBe('1536');
    expect(dialog).toHaveTextContent('bge-m3 (1024) → text-embedding-3-small (1536)');
    expect(dialog).toHaveTextContent('문서 청크 120 · 데이터셋 8 · 행 검색 색인 2');
    expect(dialog).toHaveTextContent('외부 API 는 비용이 발생합니다');
    // 취소하면 저장하지 않는다.
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(server.saves).toHaveLength(0);

    await view.user.click(saveButton());
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '저장하고 재임베딩' }));
    await waitFor(() => expect(server.saves).toHaveLength(1));
    expect(server.saves[0]).toEqual({
      provider: 'OPENAI',
      model: 'text-embedding-3-small',
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-test-1234',
      hosting: 'EXTERNAL',
      expectedUpdatedAt: STAMP,
    });
  });

  it('지원하지 않는 차원은 서버 문구로 막고 저장하지 않는다', async () => {
    const message = '지원하지 않는 차원 768 (지원: 1024, 1536)';
    const server = embeddingServer({ probe: { status: 400, body: { message } } });
    const view = await openEmbedding(server);
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await fill(view.user, model(), 'nomic-embed-text');
    await view.user.click(saveButton());

    // 저장 흐름의 probe 실패는 연결 테스트 결과 줄에도, 저장 실패 토스트에도 같은 서버 문구로 뜬다.
    await waitFor(() => expect(statusLines()[0]?.textContent).toBe(message), LOAD);
    await expectToast(message);
    expect(server.saves).toHaveLength(0);
  });

  it('입력을 바꾸면 직전 연결 테스트 결과를 지운다', async () => {
    // 남겨 두면 "연결 성공 · 1024차원" 이 바뀐 모델·주소에 대한 결과처럼 보인다.
    const server = embeddingServer({ probe: { body: { dimension: 1024 } } });
    const view = await openEmbedding(server);
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await view.user.click(probeButton());
    expect(await screen.findByText('연결 성공 · 1024차원', {}, LOAD)).toBeVisible();

    await fill(view.user, model(), 'bge-m3-v2');
    expect(statusLines()).toHaveLength(0);
  });

  it('저장 PUT 이 400 이면 서버 문구를 토스트로 보여준다', async () => {
    // probe·영향도는 통과(영향 0 → 확인 창 없이 PUT)했는데 서버가 저장 시 다시 probe 해 거부한 경우.
    const message = '임베딩 연결 테스트 실패: 임베딩 서버 오류(HTTP 503) — 서버 상태를 확인하세요';
    const server = embeddingServer({ save: { status: 400, body: { message } } });
    const view = await openEmbedding(server);
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await fill(view.user, model(), 'bge-m3-v2');
    await view.user.click(saveButton());

    await waitFor(() => expect(server.saves).toHaveLength(1));
    expect(server.saves[0]).toMatchObject({ model: 'bge-m3-v2' });
    await expectToast(message);
    expect(screen.queryByText('임베딩 설정을 저장했습니다')).toBeNull();
  });

  it('Base URL 을 바꾸면 키 안내가 바뀌고, 키 없이 저장하면 서버 400 문구를 보여준다', async () => {
    // 저장된 OpenAI 키는 저장된 Base URL 에만 쓸 수 있다(서버가 주소만 바꾼 저장의 키 재사용을 거부한다).
    const message = 'Base URL 을 바꾸면 API 키를 다시 입력해야 합니다';
    const server = embeddingServer({
      config: createEmbeddingConfig({
        provider: 'OPENAI',
        model: 'text-embedding-3-small',
        baseUrl: 'https://api.openai.com',
        dimension: 1536,
        apiKeyMasked: '****ab12',
      }),
      probe: { status: 400, body: { message } },
    });
    const view = await openEmbedding(server);
    expect(await screen.findByText(KEY_HINT, {}, LOAD)).toBeVisible();

    // 끝 슬래시만 다른 주소는 서버 정규화상 같은 주소다 — 안내를 바꾸지 않는다.
    await fill(view.user, baseUrl(), 'https://api.openai.com/');
    expect(screen.getByText(KEY_HINT)).toBeVisible();

    await fill(view.user, baseUrl(), 'https://proxy.example.com');
    expect(screen.getByText(message)).toBeVisible();
    expect(screen.queryByText(KEY_HINT)).toBeNull();

    await view.user.click(saveButton());
    await waitFor(() => expect(server.probes).toHaveLength(1));
    // 키 칸이 비었으므로 apiKey 는 보내지 않는다(서버가 저장된 키 재사용 여부를 판정한다).
    expect(server.probes[0]).toEqual({
      provider: 'OPENAI',
      model: 'text-embedding-3-small',
      baseUrl: 'https://proxy.example.com',
      hosting: 'EXTERNAL',
    });
    await waitFor(() => expect(statusLines()[0]?.textContent).toBe(message), LOAD);
    await expectToast(message);
    expect(server.saves).toHaveLength(0);
  });

  it('확인 뒤 저장 PUT 이 도는 동안에는 연결 테스트도 누를 수 없다', async () => {
    const server = embeddingServer({
      probe: { body: { dimension: 1536 } },
      impact: { body: { chunks: 3, datasets: 0, rowSearchIndexes: 0 } },
    });
    // PUT 을 붙잡아 두는 핸들러 — release() 전까지 응답하지 않는다.
    const gate = createGate();
    const view = await openEmbedding(server, [
      http.put(`${API}/settings/embedding`, async () => {
        await gate.promise;
        return HttpResponse.json(createEmbeddingConfig({ model: 'm2', dimension: 1536 }));
      }),
    ]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await fill(view.user, model(), 'm2');
    await view.user.click(saveButton());
    await view.user.click(within(await screen.findByRole('alertdialog', {}, LOAD)).getByRole('button', { name: '저장하고 재임베딩' }));

    await waitFor(() => expect(probeButton()).toBeDisabled());
    expect(saveButton()).toBeDisabled();
    gate.release();
    expect(await screen.findByText('임베딩 설정을 저장했습니다', {}, LOAD)).toBeVisible();
    await waitFor(() => expect(probeButton()).toBeEnabled());
  });
});

describe('설정 임베딩 — 진행 중 입력이 바뀌면 늦은 응답을 버린다(#716)', () => {
  it('연결 테스트 중 입력을 바꾸면 늦게 도착한 옛 값의 실패를 결과 줄에 붙이지 않는다', async () => {
    const probe = gatedPost('/settings/embedding/test', { status: 400, body: { message: TIMEOUT_FAILURE } });
    const view = await openEmbedding(embeddingServer(), [probe.handler]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await fill(view.user, model(), 'old-model');
    await view.user.click(probeButton());
    await waitFor(() => expect(probe.hits()).toBe(1));
    expect(probeButton()).toBeDisabled();

    // 요청이 도는 동안 입력을 바꾼다 — 이제 결과 줄은 새 입력의 것이어야 한다.
    await fill(view.user, model(), 'new-model');
    probe.release();

    // 응답 처리가 끝났다(busy 해제)는 것을 확인한 뒤에야 "결과 줄 없음" 단언이 의미를 가진다.
    await waitFor(() => expect(probeButton()).toBeEnabled());
    expect(statusLines()).toHaveLength(0);
    expect(toastTexts().join('')).not.toContain('제한 시간');
    expect(model().value).toBe('new-model');
  });

  it('연결 테스트 중 입력을 바꾸면 늦게 도착한 옛 값의 성공도 새 입력의 결과처럼 보이지 않는다', async () => {
    const probe = gatedPost('/settings/embedding/test', { body: { dimension: 1024 } });
    const view = await openEmbedding(embeddingServer(), [probe.handler]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await view.user.click(probeButton());
    await waitFor(() => expect(probe.hits()).toBe(1));
    await fill(view.user, baseUrl(), 'http://wrong-host:11434');
    probe.release();

    await waitFor(() => expect(probeButton()).toBeEnabled());
    expect(screen.queryByText('연결 성공 · 1024차원')).toBeNull();
    expect(statusLines()).toHaveLength(0);
  });

  it('저장 probe 중 입력을 바꾸면 옛 값으로 저장하지 않고 고친 입력을 지킨다', async () => {
    const server = embeddingServer({ impact: { body: { chunks: 0, datasets: 0, rowSearchIndexes: 0 } } });
    const probe = gatedPost('/settings/embedding/test', { body: { dimension: 1024 } });
    const view = await openEmbedding(server, [probe.handler]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await fill(view.user, model(), 'old-model');
    await view.user.click(saveButton());
    await waitFor(() => expect(probe.hits()).toBe(1));
    await fill(view.user, model(), 'edited-model');
    probe.release();

    // 멈춘 이유를 알린다(조용한 무동작 금지) — 옛 값은 저장되지 않고 고친 입력은 그대로 남는다.
    expect(await screen.findByText(INPUT_CHANGED, {}, LOAD)).toBeVisible();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(server.impacts).toHaveLength(0);
    expect(server.saves).toHaveLength(0);
    expect(model().value).toBe('edited-model');
    expect(statusLines()).toHaveLength(0);
  });

  it('저장 probe 가 실패하는 동안 입력을 바꾸면 옛 값의 실패 사유 대신 재저장 안내만 보여준다', async () => {
    const server = embeddingServer();
    const probe = gatedPost('/settings/embedding/test', { status: 400, body: { message: TIMEOUT_FAILURE } });
    const view = await openEmbedding(server, [probe.handler]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await fill(view.user, model(), 'old-model');
    await view.user.click(saveButton());
    await waitFor(() => expect(probe.hits()).toBe(1));
    // probe 가 도는 동안 입력을 고친다 — 뒤늦은 400 은 옛 값의 실패다.
    await fill(view.user, model(), 'edited-model');
    probe.release();

    // 멈춘 이유는 재저장 안내로 알리고, 옛 값의 서버 실패 문구는 토스트·결과 줄 어디에도 띄우지 않는다.
    expect(await screen.findByText(INPUT_CHANGED, {}, LOAD)).toBeVisible();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(toastTexts().join('')).not.toContain('제한 시간');
    expect(statusLines()).toHaveLength(0);
    expect(server.impacts).toHaveLength(0);
    expect(server.saves).toHaveLength(0);
    expect(model().value).toBe('edited-model');
  });

  it('저장 PUT 이 실패하는 동안 입력을 바꾸면 옛 값의 실패 사유 대신 재저장 안내만 보여준다', async () => {
    // probe·영향도는 통과(영향 0 → 확인 창 없이 PUT). PUT 을 붙잡아 두는 동안 입력을 고친다.
    const gate = createGate();
    let puts = 0;
    const view = await openEmbedding(embeddingServer(), [
      http.put(`${API}/settings/embedding`, async () => {
        puts += 1;
        await gate.promise;
        return HttpResponse.json(
          { message: '임베딩 연결 테스트 실패: 임베딩 서버 오류(HTTP 503) — 서버 상태를 확인하세요' },
          { status: 400 },
        );
      }),
    ]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));

    await fill(view.user, model(), 'old-model');
    await view.user.click(saveButton());
    await waitFor(() => expect(puts).toBe(1));
    await fill(view.user, model(), 'edited-model');
    gate.release();

    expect(await screen.findByText(INPUT_CHANGED, {}, LOAD)).toBeVisible();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(toastTexts().join('')).not.toContain('HTTP 503');
    expect(model().value).toBe('edited-model');
  });
});

describe('설정 임베딩 — 조회 실패·이탈 가드', () => {
  it('설정 조회가 실패하면 편집 가능한 빈 폼 대신 재시도 화면이 뜬다', async () => {
    // 빈 폼을 그리면 "미설정"과 구별되지 않고, 거기서 저장·연결 테스트를 누르면 기존 설정(키 포함)을 덮어쓸 수 있다.
    let failing = true;
    const server = embeddingServer();
    const view = renderSettings({
      handlers: [
        // 앞에 둔 핸들러가 이긴다 — failing 이 풀리면 undefined 를 돌려 원래(200) 핸들러에 넘긴다.
        http.get(`${API}/settings/embedding`, () =>
          failing ? HttpResponse.json({ message: '임베딩 설정 조회 실패' }, { status: 500 }) : undefined,
        ),
        ...server.handlers,
      ],
    });
    await view.user.click(await screen.findByRole('tab', { name: '임베딩' }, LOAD));

    expect(await screen.findByText('임베딩 설정을 불러오지 못했습니다', {}, LOAD)).toBeVisible();
    // 저장 폼(저장·연결 테스트) 자체가 없어야 한다 — 비활성이 아니라 부재.
    expect(screen.queryByLabelText(/^모델/)).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    expect(screen.queryByRole('button', { name: '연결 테스트' })).toBeNull();

    failing = false;
    await view.user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    expect(saveButton()).toBeVisible();
  });

  it('임베딩 탭의 미저장 편집은 다른 탭으로 옮긴 뒤에도 이탈 가드에 잡힌다', async () => {
    // 폼 상태가 탭 자신 소유였을 때는 탭을 바꾸는 순간 입력이 경고 없이 사라졌다. 이제 SettingsPage 가 상태를 갖고 이탈 가드에 dirty 를 보고한다.
    const server = embeddingServer();
    const view = renderSettingsApp('/admin/settings', server.handlers);
    await view.user.click(await screen.findByRole('tab', { name: '임베딩' }, LOAD));
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await fill(view.user, model(), 'bge-m3-v2');

    await view.user.click(screen.getByRole('tab', { name: 'AI 에이전트' }));
    await waitFor(() => expect(document.getElementById('ai-max-turns')).not.toBeNull());
    // 임베딩 탭으로 돌아오면 입력이 살아 있다 — 탭 언마운트로 유실되지 않았다는 직접 증거.
    await view.user.click(screen.getByRole('tab', { name: '임베딩' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '임베딩' })).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(model().value).toBe('bge-m3-v2'));

    const home = screen.getAllByRole('navigation').map((n) => within(n).queryByRole('link', { name: '홈' })).find(Boolean)!;
    await view.user.click(home);
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
    expect(view.location()).toBe('/admin/settings?tab=embedding');
  });
});

describe('설정 임베딩 — 필수 입력 안내 (WD-862)', () => {
  async function openUnconfigured() {
    const server = embeddingServer({
      config: UNCONFIGURED_EMBEDDING,
      status: createEmbeddingStatus({ configured: false, model: null, dimension: null }),
      probe: { body: { dimension: 1024 } },
    });
    const view = await openEmbedding(server);
    await screen.findByText('임베딩이 설정되지 않았습니다', {}, LOAD);
    return { server, view };
  }

  it('모델·Base URL 라벨에 필수 표시가 있고 placeholder 는 예시로 보인다', async () => {
    const { view } = await openUnconfigured();
    expect(document.querySelector('label[for="embedding-model"]')).toHaveTextContent('*');
    expect(document.querySelector('label[for="embedding-base-url"]')).toHaveTextContent('*');
    expect(baseUrl()).toHaveAttribute('placeholder', '예: http://host.docker.internal:11434');
    expect(model()).toHaveAttribute('placeholder', '예: bge-m3');
    await chooseOption(view.user, screen.getByRole('combobox', { name: 'Provider' }), 'OpenAI');
    expect(baseUrl()).toHaveAttribute('placeholder', '예: https://api.openai.com');
    expect(model()).toHaveAttribute('placeholder', '예: text-embedding-3-small');
  });

  for (const label of ['연결 테스트', '저장']) {
    it(`비운 채 ${label} 하면 API 를 부르지 않고 빈 칸 아래에 입력 안내를 보인다`, async () => {
      const { server, view } = await openUnconfigured();
      await view.user.click(screen.getByRole('button', { name: label }));

      expect(await screen.findByText('모델을 입력하세요')).toHaveAttribute('id', 'embedding-model-error');
      expect(document.getElementById('embedding-base-url-error')).toHaveTextContent('Base URL 을 입력하세요');
      expect(model()).toHaveAttribute('aria-invalid', 'true');
      expect(baseUrl()).toHaveAttribute('aria-invalid', 'true');
      expect(model().getAttribute('aria-describedby')).toMatch(/embedding-model-error/);
      expect(baseUrl().getAttribute('aria-describedby')).toMatch(/embedding-base-url-error/);
      // 오류 칸으로의 포커스 이동은 happy-dom 이 못 재므로 E2E(@input, embedding-settings.spec.ts)가 맡는다(WD-862).
      await sleep(100); // 오류가 동기로 뜨므로, 뒤늦게 나가는 요청이 없는지 한 번 흘려 본다
      expect(server.probes).toHaveLength(0);
      expect(statusLines()).toHaveLength(0);
      // 여러 칸 오류가 role=alert 로 겹쳐 낭독되지 않는지(announceError=false — WD-643) 함께 확인한다.
      expect(document.getElementById('embedding-model-error')).not.toHaveAttribute('role', 'alert');
      expect(document.getElementById('embedding-base-url-error')).not.toHaveAttribute('role', 'alert');
    });
  }

  it('공백만 넣은 Base URL 도 빈 값으로 본다', async () => {
    const { server, view } = await openUnconfigured();
    await fill(view.user, model(), 'bge-m3');
    await fill(view.user, baseUrl(), '   ');
    await view.user.click(screen.getByRole('button', { name: '연결 테스트' }));

    expect(await screen.findByText('Base URL 을 입력하세요')).toHaveAttribute('id', 'embedding-base-url-error');
    expect(document.getElementById('embedding-model-error')).toBeNull();
    // 포커스 이동은 E2E(@input)가 맡는다(WD-862).
    await sleep(100);
    expect(server.probes).toHaveLength(0);
  });

  it('빈 칸에 입력하면 그 칸 안내만 사라진다', async () => {
    const { view } = await openUnconfigured();
    await view.user.click(screen.getByRole('button', { name: '연결 테스트' }));
    await screen.findByText('모델을 입력하세요');
    await fill(view.user, model(), 'bge-m3');
    expect(document.getElementById('embedding-model-error')).toBeNull();
    expect(model()).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('embedding-base-url-error')).not.toBeNull();
  });
});

describe('설정 임베딩 — 재임베딩 카드', () => {
  it('현재 모델·차원과 진행률, 잡 실패 사유를 보여준다', async () => {
    const reason = '임베딩 서버 인증에 실패했습니다(HTTP 401) — 인증 정보(API 키·프록시 인증)를 확인하세요';
    await openEmbedding(
      embeddingServer({
        status: createEmbeddingStatus({
          model: 'text-embedding-3-small',
          dimension: 1536,
          documentChunks: { total: 500, embedded: 340 },
          job: { status: 'FAILED', lastError: reason, updatedAt: '2026-09-28T10:00:00Z' },
        }),
      }),
    );

    expect(await screen.findByText('text-embedding-3-small · 1536차원', {}, LOAD)).toBeVisible();
    expect(screen.getByText('340 / 500')).toBeVisible();
    expect(screen.getByText('재임베딩 실패')).toBeVisible();
    expect(screen.getByText(reason)).toBeVisible();
  });

  it('잡 실패 사유가 비어 있으면 대체 안내 문구를 보여준다', async () => {
    await openEmbedding(
      embeddingServer({
        status: createEmbeddingStatus({ job: { status: 'FAILED', lastError: null, updatedAt: '2026-09-28T10:00:00Z' } }),
      }),
    );

    expect(await screen.findByText('재임베딩 실패', {}, LOAD)).toBeVisible();
    expect(screen.getByText('재임베딩이 실패했습니다. 다시 시도하세요.')).toBeVisible();
  });

  it('전체 재임베딩 실행 시 대상 건수를 토스트로 알린다', async () => {
    const server = embeddingServer();
    const view = await openEmbedding(server);

    await view.user.click(await screen.findByRole('button', { name: '전체 재임베딩 실행' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '실행' }));
    await waitFor(() => expect(server.reindexes).toHaveLength(1));
    expect(await screen.findByText('재임베딩을 시작했습니다 (문서 청크 10, 데이터셋 2).', {}, LOAD)).toBeVisible();
  });
});

/**
 * WD-495 (e2e/pages/data/platform-db-search-disabled.spec.ts 에서 옮김): 플랫폼 DB 가 벡터 검색을 끈 설치본(Tibero)에서는
 * 임베딩 설정이 동작하지 않는다. GET /platform-db/capabilities 로 판단해 설정 폼·재임베딩 대신 안내 배너만 둔다.
 */
describe('설정 임베딩 — 플랫폼 DB 벡터 꺼짐 (WD-495)', () => {
  const EMBEDDING_BANNER = '이 설치본(Tibero)에서는 AI 벡터 검색이 꺼져 있어 임베딩 설정을 쓰지 않습니다.';
  const caps = (vectorSearch: boolean, trigramSearch: boolean) =>
    http.get(`${API}/platform-db/capabilities`, () => HttpResponse.json({ vectorSearch, trigramSearch }));

  it('벡터가 꺼지면 설정 폼·재임베딩 대신 안내 배너를 보이고 다른 탭은 그대로다', async () => {
    const view = renderSettings({ handlers: [caps(false, false), ...embeddingServer().handlers] });
    await view.user.click(await screen.findByRole('tab', { name: '임베딩' }, LOAD));

    const banner = (await screen.findByText(EMBEDDING_BANNER, {}, LOAD)).closest('[data-slot="inline-banner"]');
    expect(banner).toHaveAttribute('data-variant', 'info');
    expect(screen.queryByText('임베딩 provider 설정')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '전체 재임베딩 실행' })).not.toBeInTheDocument();
    expect(screen.queryByText('데이터셋 카탈로그')).not.toBeInTheDocument();
    expect(screen.queryByText('임베딩이 설정되지 않았습니다')).not.toBeInTheDocument();

    // 다른 설정 탭으로 옮겨도 정상 동작한다(숨김이 다른 탭을 깨지 않는다)
    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '이메일' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByText(EMBEDDING_BANNER)).not.toBeInTheDocument();
  });

  it('PG(벡터 켜짐)는 설정 폼과 재임베딩을 그대로 보인다', async () => {
    await openEmbedding(embeddingServer(), [caps(true, true)]);
    expect(screen.getByRole('button', { name: '전체 재임베딩 실행' })).toBeInTheDocument();
    expect(screen.queryByText(EMBEDDING_BANNER)).not.toBeInTheDocument();
  });
});

describe('설정 임베딩 — 편집 충돌 (WD-2011)', () => {
  const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' }, LOAD);

  it('저장 충돌은 창을 띄우고, 「다시 불러오기」는 최신 값을 보이고 닫는다', async () => {
    let rejected = false;
    const view = await openEmbedding(embeddingServer(), [
      http.get(`${API}/settings/embedding`, () =>
        HttpResponse.json(createEmbeddingConfig(rejected ? { model: 'other-admin-model' } : {})),
      ),
      http.put(`${API}/settings/embedding`, () => {
        rejected = true;
        return conflictResponse();
      }),
    ]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await fill(view.user, model(), 'mine');
    await view.user.click(saveButton());

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('이 임베딩 설정은 편집을 시작한 뒤');
    // Ollama 는 키를 쓰지 않으므로 키 안내가 없다
    expect(dialog).not.toHaveTextContent('API 키');
    // 충돌은 창으로만 알린다 — 저장 실패 토스트는 없다(다른 탭 자원의 조회 실패 토스트는 이 시험과 무관).
    expect(toastTexts().some((t) => /저장|충돌/.test(t))).toBe(false);

    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(model().value).toBe('other-admin-model');
    expect(statusLines()).toHaveLength(0);
  });

  it('OpenAI 키 칸을 비운 채 충돌하면 키를 다시 넣어야 하는 경우를 창에 알린다', async () => {
    const config = createEmbeddingConfig({
      provider: 'OPENAI',
      model: 'text-embedding-3-small',
      baseUrl: 'https://api.openai.com',
      apiKeyMasked: '****ab12',
    });
    const view = await openEmbedding(embeddingServer({ config }), [
      http.put(`${API}/settings/embedding`, () => conflictResponse()),
    ]);
    await waitFor(() => expect(model().value).toBe('text-embedding-3-small'));
    await fill(view.user, model(), 'text-embedding-3-large');
    await view.user.click(saveButton());

    expect(await conflictDialog()).toHaveTextContent(
      '그사이 Provider 나 Base URL 이 바뀌었다면 저장된 키를 쓸 수 없으니, 「계속 편집」을 누르고 API 키를 다시 입력한 뒤 저장하세요.',
    );
  });

  it('저장 중 다른 탭으로 옮겨 가면 토스트로 알리고, 돌아오면 창이 있다', async () => {
    const gate = createGate();
    const view = await openEmbedding(embeddingServer(), [
      http.put(`${API}/settings/embedding`, async () => {
        await gate.promise;
        return conflictResponse();
      }),
    ]);
    await waitFor(() => expect(model().value).toBe('bge-m3'));
    await fill(view.user, model(), 'mine');
    await view.user.click(saveButton());
    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    gate.release();

    await expectToast(
      '임베딩 설정이 저장되지 않았습니다. 편집하는 동안 다른 곳에서 먼저 바뀌었습니다 — 임베딩 탭에서 확인하세요.',
    );
    await view.user.click(screen.getByRole('tab', { name: '임베딩' }));
    expect(await conflictDialog()).toBeInTheDocument();
  });
});
