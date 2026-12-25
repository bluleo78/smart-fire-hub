/**
 * 설정 화면(/admin/settings) 테스트 보조(WD-1435 Task 1) — E2E `settings*.spec.ts` 를 vitest 로
 * 옮기며 필요한 화면 렌더·설정 API 핸들러를 모은 것. Task 2(설정 B 탭 계열)가 같은 환경으로 다시 쓴다.
 *
 * 왜 여기에 두나: 저장 캡처(PUT /settings)·해제 캡처(DELETE /settings/smtp)·설정 조회의 재평가
 * 소스(저장 전/후 응답이 달라지는 시나리오)는 시험이 쥐고 흔들어야 해서, 시험 파일마다 다시 적지
 * 않고 한 곳에 모았다. `adminTest.test-helpers.settingsHandlers` 는 고정 응답이라 여기서는
 * <b>함수형 소스</b>(호출 시점마다 평가)와 캡처가 필요한 쪽을 맡는다.
 * (E2E `admin.fixture` 는 playwright 를 런타임에 import 하므로 vitest 에서는 쓰지 않는다 —
 * 응답 모양만 같게 맞춘다.)
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import type { RequestHandler } from 'msw';
import { http, HttpResponse } from 'msw';

import { renderPage } from '@/test/renderPage';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type {
  AiClassifyCredentialResponse,
  AiClassifyCredentialUpsertPayload,
  AiCredentialProbeRequest,
  AiCredentialResponse,
  AiCredentialUpsertPayload,
  ResolvedSettingResponse,
} from '@/types/settings';

import {
  createAiClassifyCredential,
  createAiCredential,
  createAiSettings,
  createSmtpSettings,
} from '../../../e2e/factories/admin.factory';
import { createAdminUserDetail } from '../../../e2e/factories/auth.factory';
import { ADMIN_PERMISSION_CODES, createGate, permissionsHandler } from './adminShared.test-helpers';
import { ADMIN_ROLES, LOAD, settingsHandlers } from './adminTest.test-helpers';
import SettingsPage from './SettingsPage';
import { ADMIN_AUTH, API } from './userTest.test-helpers';

/** 저장·해제가 편집 충돌로 거부된 응답(409 EDIT_CONFLICT, WD-2011). */
export const conflictResponse = () =>
  HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });

/**
 * 이 값을 돌려주면 해당 GET 이 500 으로 떨어진다 — E2E `admin.fixture.SETTINGS_FETCH_ERROR` 와 같은 규약.
 * (문자열 리터럴이라 소스 함수 안에서 `===` 비교로 분기할 수 있다.)
 */
export const SETTINGS_FETCH_ERROR = 'error' as const;

/**
 * `GET /settings` 의 응답 소스 — 고정 목록 또는 <b>호출 시점마다 평가되는 함수</b>.
 * 함수형은 저장·해제 직후 재조회에서 응답이 바뀌는 시나리오(예: 저장 전 `[]`, 저장 후 마스크)를 표현한다.
 */
export type SettingsSource =
  | ResolvedSettingResponse[]
  | (() => ResolvedSettingResponse[] | typeof SETTINGS_FETCH_ERROR);

/**
 * `GET /api/v1/settings` 를 prefix 로 가르는 핸들러 — E2E `setupSettingsMocks` 와 같은 분기 계약.
 * 앞에 두면 `settingsHandlers` 의 고정 핸들러를 이긴다(`renderSettings` 가 배열 순서를 그대로 지킨다).
 * 모르는 prefix 는 500 으로 끊는다 — 픽스처 누락을 조용히 다른 목록으로 대체하지 않는다.
 * @param counts 주면 prefix 별 조회 횟수를 센다 — 「탭을 오가도 조회는 1회」 같은 계약(#390-2b) 검출용
 */
export function settingsGetHandler(
  sources: { ai?: SettingsSource; smtp?: SettingsSource } = {},
  counts?: Record<string, number>,
): RequestHandler {
  const resolved: Record<string, SettingsSource> = {
    ai: sources.ai ?? createAiSettings(),
    smtp: sources.smtp ?? createSmtpSettings(),
  };
  return http.get(`${API}/settings`, ({ request }) => {
    const prefix = new URL(request.url).searchParams.get('prefix') ?? '';
    if (counts) counts[prefix] = (counts[prefix] ?? 0) + 1;
    const source = resolved[prefix];
    if (!source) {
      return HttpResponse.json(
        { message: `설정 모킹에 등록되지 않은 prefix: "${prefix}" — 픽스처에 목록을 추가하세요.` },
        { status: 500 },
      );
    }
    const body = typeof source === 'function' ? source() : source;
    if (body === SETTINGS_FETCH_ERROR) return HttpResponse.json({}, { status: 500 });
    return HttpResponse.json(body);
  });
}

/**
 * `PUT /api/v1/settings` 캡처 — 보낸 `settings` 맵을 `puts` 에 모은다.
 * 성공 응답은 실제 서버처럼 저장 직후의 SMTP 행이다(WD-1985) — 보낸 값을 기본 행에 얹고 비밀번호는 마스크로 바꾼다.
 * @param response 주면 그 응답(본문·상태)으로 답한다 — 서버 400 거부 시나리오용.
 */
export function captureSettingsPut(response?: { status?: number; body?: unknown }): {
  puts: Record<string, string>[];
  handler: RequestHandler;
} {
  const puts: Record<string, string>[] = [];
  return {
    puts,
    handler: http.put(`${API}/settings`, async ({ request }) => {
      const body = (await request.json()) as { settings: Record<string, string> };
      puts.push(body.settings);
      const rows = createSmtpSettings(
        Object.fromEntries(
          Object.entries(body.settings).map(([key, value]) => [
            key,
            { value: key === 'smtp.password' && value !== '' ? '****' : value },
          ]),
        ),
      );
      return HttpResponse.json((response?.body ?? rows) as object, { status: response?.status ?? 200 });
    }),
  };
}

/**
 * `DELETE /api/v1/settings/smtp` 캡처(#712 일괄 해제) — E2E `captureSmtpClear` 와 같은 규약.
 * 성공(204)은 `deleteCount` 에 세고, `fail` 이면 500 으로 답하며 세지 않는다.
 */
export function smtpClearServer(opts: { fail?: boolean } = {}): {
  deleteCount: () => number;
  handler: RequestHandler;
} {
  let count = 0;
  return {
    deleteCount: () => count,
    handler: http.delete(`${API}/settings/smtp`, () => {
      if (opts.fail) return new HttpResponse(null, { status: 500 });
      count += 1;
      return new HttpResponse(null, { status: 204 });
    }),
  };
}

/**
 * `POST /api/v1/settings/smtp/test` 캡처 — 연결 테스트 요청 본문을 모은다.
 * @param body 응답 본문(기본 성공)
 */
export function captureSmtpTest(body: unknown = { success: true }): {
  calls: unknown[];
  handler: RequestHandler;
} {
  const calls: unknown[] = [];
  return {
    calls,
    handler: http.post(`${API}/settings/smtp/test`, async ({ request }) => {
      // 앱은 본문 없이 POST 를 보낸다 — 빈 본문에서 request.json() 은 throw 하므로 텍스트로 확인해 둔다.
      const text = await request.text();
      calls.push(text ? (JSON.parse(text) as unknown) : null);
      return HttpResponse.json(body as object);
    }),
  };
}

/**
 * `GET /api/v1/settings/ai-credential` 응답 — 실패(500)가 기본이다.
 *
 * 왜 실패가 기본인가: E2E `settings.spec.ts` 는 이 경로를 모킹하지 않아(프록시가 500 을 돌려줌)
 * 「자격증명 유형을 모르는 상태」에서 계약을 쟀다 — `SettingsPage` 는 유형을 모르면 실행 설정 칸을
 * 잠그지 않으므로(WD-59) 6키 전부가 편집 가능해진다. vitest 로 옮기며 성공 응답(기본 sdk)을 깔면
 * 같은 계약이 WD-59 잠금으로 어긋나므로, E2E 와 같은 조건을 여기에 심는다.
 * 자격증명 성공이 필요한 시험(WD-643 안내·잠금)은 `handlers` 맨 앞에 성공 핸들러를 넣어 이긴다.
 */
export function credentialUnavailableHandler(): RequestHandler {
  return aiCredentialFailure(500);
}

/**
 * `/settings/ai-credential`(GET/PUT/DELETE) 서버 — E2E `mockAiCredential` 과 같은 규약(WD-1435 Task 2).
 * `get` 은 고정값 또는 재평가 함수(저장 전/후 응답이 달라지는 시나리오 — 함수 안에서 반환값의 `puts` 를 참조할 수 있다).
 * PUT 은 본문을 `puts` 에 모으고 200 `{updatedAtByKey}`, DELETE 는 제거된 메서드라 405 로 답하되 `deleteCount()` 로 센다(#706 — 화면이 DELETE 를 보내지 않음을 단언).
 * 시험이 PUT 응답을 바꾸고 싶으면(400·502·200+warning) 이 핸들러 <b>앞에</b> 자기 `http.put` 을 둔다.
 */
export function aiCredentialServer(
  get: AiCredentialResponse | (() => AiCredentialResponse) = createAiCredential(),
): { puts: AiCredentialUpsertPayload[]; deleteCount: () => number; handlers: RequestHandler[] } {
  const puts: AiCredentialUpsertPayload[] = [];
  let deletes = 0;
  return {
    puts,
    deleteCount: () => deletes,
    handlers: [
      http.get(`${API}/settings/ai-credential`, () => HttpResponse.json(typeof get === 'function' ? get() : get)),
      http.put(`${API}/settings/ai-credential`, async ({ request }) => {
        puts.push((await request.json()) as AiCredentialUpsertPayload);
        return HttpResponse.json({ updatedAtByKey: { 'ai.credential': '2026-12-02T09:00:00.111111' } });
      }),
      http.delete(`${API}/settings/ai-credential`, () => {
        deletes += 1;
        return HttpResponse.json({}, { status: 405 });
      }),
    ],
  };
}

/** `GET /settings/ai-credential` 을 실패 상태로 — 조회 실패(500)·권한 없음(403) 시나리오 */
export function aiCredentialFailure(status: number): RequestHandler {
  return http.get(`${API}/settings/ai-credential`, () => HttpResponse.json({}, { status }));
}

/** 자격증명 모델 목록 불러오기(probe) 본문 — E2E `mockApi(POST …/probe)` 와 같은 응답 모양 */
export type ProbeBody = { ok: boolean; models: string[]; message: string | null; reason?: string };

/** `POST /settings/ai-credential/probe` — 요청 본문을 `calls` 에 모으고 고정 응답을 준다 */
export function aiProbeHandler(body: ProbeBody): { calls: AiCredentialProbeRequest[]; handler: RequestHandler } {
  const calls: AiCredentialProbeRequest[] = [];
  return {
    calls,
    handler: http.post(`${API}/settings/ai-credential/probe`, async ({ request }) => {
      calls.push((await request.json()) as AiCredentialProbeRequest);
      return HttpResponse.json(body);
    }),
  };
}

/**
 * 응답을 `release()` 전까지 붙잡는 POST 핸들러 — "입력을 바꾼 뒤 응답 도착" 순서를 시험이 결정적으로 만든다(#716·#721).
 * @param path `/api/v1` 뒤 경로
 * @param response 풀린 뒤 내려줄 상태·본문
 */
export function gatedPost(path: string, response: { status?: number; body: unknown }): {
  handler: RequestHandler;
  release: () => void;
  hits: () => number;
} {
  const gate = createGate();
  let hits = 0;
  return {
    release: gate.release,
    hits: () => hits,
    handler: http.post(`${API}${path}`, async () => {
      hits += 1;
      await gate.promise;
      return HttpResponse.json(response.body as object, { status: response.status ?? 200 });
    }),
  };
}

/** `GET /ai/auth-status`(인증 확인) — 호출 시점마다 `resolve()` 로 응답을 정한다. 호출 수는 `calls()` */
export function aiAuthStatusServer(resolve: (call: number) => { valid: boolean; email?: string } | Promise<{ valid: boolean; email?: string }>): {
  handler: RequestHandler;
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    handler: http.get(`${API}/ai/auth-status`, async () => {
      calls += 1;
      return HttpResponse.json(await resolve(calls));
    }),
  };
}

/**
 * `/settings/ai-classify-credential`(GET/PUT/DELETE) + `/probe`(POST) 서버(#707) — E2E `mockAiClassifyCredential` 과 같은 규약.
 * PUT 은 200 `{updatedAtByKey}`(WD-2011), DELETE 는 204. `get` 은 고정값 또는 재평가 함수. probe 는 `probeResponse` 를 주며 본문을 `probes` 에 모은다.
 * 시험이 PUT·probe 응답을 바꾸려면 이 핸들러들 <b>앞에</b> 자기 핸들러를 둔다.
 */
export function aiClassifyServer(
  get: AiClassifyCredentialResponse | (() => AiClassifyCredentialResponse) = createAiClassifyCredential(),
  probeResponse: ProbeBody = { ok: true, models: [], message: null },
): {
  puts: AiClassifyCredentialUpsertPayload[];
  probes: AiCredentialProbeRequest[];
  deleteCount: () => number;
  handlers: RequestHandler[];
} {
  const puts: AiClassifyCredentialUpsertPayload[] = [];
  const probes: AiCredentialProbeRequest[] = [];
  let deletes = 0;
  return {
    puts,
    probes,
    deleteCount: () => deletes,
    handlers: [
      http.get(`${API}/settings/ai-classify-credential`, () => HttpResponse.json(typeof get === 'function' ? get() : get)),
      http.put(`${API}/settings/ai-classify-credential`, async ({ request }) => {
        puts.push((await request.json()) as AiClassifyCredentialUpsertPayload);
        return HttpResponse.json({
          updatedAtByKey: {
            'ai.classify_credential': '2026-12-02T09:00:00.111111',
            'ai.classify_model': '2026-12-02T09:00:00.222222',
          },
        });
      }),
      http.delete(`${API}/settings/ai-classify-credential`, () => {
        deletes += 1;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API}/settings/ai-classify-credential/probe`, async ({ request }) => {
        probes.push((await request.json()) as AiCredentialProbeRequest);
        return HttpResponse.json(probeResponse);
      }),
    ],
  };
}

/** 설정 화면 공통 핸들러 — 시험 핸들러 → (권한) → 자격증명 미확인 → 설정 기본 순서(앞이 이긴다) */
function baseHandlers(extra: RequestHandler[], ...before: RequestHandler[]): RequestHandler[] {
  return [...extra, ...before, credentialUnavailableHandler(), ...settingsHandlers()];
}

/**
 * 설정 화면을 <b>화면만</b>(앱 셸 없이) 띄운다 — renderScreen + ADMIN 인증 + 내 권한 + 설정 기본 핸들러.
 * 다른 라우트로 이동하거나 사이드바를 누르는 시험(이탈 가드)은 {@link renderSettingsApp} 을 쓴다.
 * @param opts.path 시작 주소(기본 /admin/settings — `?tab=` 로 바로 들어가는 시험에 쓴다)
 * @param opts.handlers 이 시험의 핸들러 — 앞에 두면 설정 기본 핸들러를 이긴다
 */
export function renderSettings(opts: { path?: string; handlers?: RequestHandler[] } = {}): ScreenResult {
  const { path = '/admin/settings', handlers = [] } = opts;
  return renderScreen(<SettingsPage />, {
    path,
    auth: ADMIN_AUTH,
    handlers: baseHandlers(handlers, permissionsHandler()),
  });
}

/**
 * 설정 화면을 <b>앱 전체</b>(라우트 가드·사이드바 포함)로 띄운다 — 이탈 가드 시험이
 * 사이드바 「홈」 링크를 실제로 누르기 위해서다(renderScreen 은 앱 셸이 없다).
 * 권한 코드는 E2E setupAdminAuth 와 같은 ADMIN 전체 목록.
 */
export function renderSettingsApp(
  path = '/admin/settings',
  handlers: RequestHandler[] = [],
): ScreenResult {
  return renderPage(path, {
    user: createAdminUserDetail(),
    roles: ADMIN_ROLES,
    permissions: ADMIN_PERMISSION_CODES,
    handlers: baseHandlers(handlers),
  });
}

/**
 * 설정 탭을 열고 그 탭의 입력창이 나타날 때까지(조회가 끝날 때까지) 기다린다.
 * 이메일 탭은 조회 중에는 입력창 자체를 그리지 않으므로(smtp.host 값 대기) 이 한 줄이 로드 게이트를 겸한다.
 */
export async function openSettingsTab(user: UserEvent, tabName: string, waitForInputId?: string) {
  await user.click(await screen.findByRole('tab', { name: tabName }, LOAD));
  if (waitForInputId) {
    await waitFor(() => expect(document.getElementById(waitForInputId)).not.toBeNull(), LOAD);
  }
}
