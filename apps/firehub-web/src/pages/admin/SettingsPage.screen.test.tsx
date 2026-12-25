/**
 * 설정 화면 E2E → vitest 이전 (WD-1435 Task 1) — `e2e/pages/admin/settings.spec.ts` 와
 * `settings-tab-url.spec.ts` 의 시험 가운데 happy-dom + MSW 로 재지·재현할 수 있는 계약을 옮긴 파일.
 *
 * 판정 규칙(CLAUDE.md 「테스트 종류 판정」): 「happy-dom 에서 이 단언이 거짓 통과하거나 잴 수 없는가」.
 *  - 옮긴 것: 렌더·값 반영, 저장 페이로드(부분 단언 금지), 클라이언트 검증과 PUT 미발생, 서버 400 사유
 *    토스트, SMTP 6키 해제·재조회·연결 테스트, 이탈 가드(앱 셸), 탭 주소(?tab=) 판정.
 *  - E2E 에 남긴 것: 포커스 이동·복원(`@input` — WD-590·WD-643·#727 입력 시험), 계산된 CSS 폰트
 *    (`@layout` — section-heading), 새로고침 뒤 탭 유지(`@platform` — tab-url 첫 시험).
 *
 * E2E 와의 조건 차이 한 가지: `settings.spec.ts` 는 `GET /settings/ai-credential` 을 모킹하지 않아
 * 실측 500(자격증명 유형을 모름 → 실행 설정 칸 미잠금)이었다. 이 파일은 그 조건을
 * `credentialUnavailableHandler`(헬퍼 기본값)로 재현한다 — 성공 응답(기본 sdk)을 깔면 WD-59 잠금이
 * 걸려 같은 계약이 어긋난다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { pressTab, tapKey } from '@/test/tabPress';

import { createAiClassifyCredential, createAiCredential, createAiSettings, createSmtpSettings } from '../../../e2e/factories/admin.factory';
import { ADMIN_PERMISSION_CODES, createGate, expectNoRequest, fill, permissionsHandler, sleep } from './adminShared.test-helpers';
import { LOAD, securityLevelHandlers } from './adminTest.test-helpers';
import {
  captureSettingsPut,
  captureSmtpTest,
  openSettingsTab,
  renderSettings,
  renderSettingsApp,
  SETTINGS_FETCH_ERROR,
  settingsGetHandler,
  smtpClearServer,
} from './settingsTest.test-helpers';

/** `PUT /api/v1/settings` 가 보낸 `settings` 맵 — 저장 계약은 이 페이로드로 고정한다 */
const putSettings = (puts: Record<string, string>[]) => puts[puts.length - 1];

/**
 * id 로 찾은 입력의 현재 값(문자열). 없으면 null.
 * jest-dom 의 `toHaveValue` 는 `type=number` 칸의 값을 숫자로 바꿔(`1.0` → `1`) 표기 계약을 훼손하므로
 * 이 파일의 값 단언은 이 함수로 문자열 본연의 값을 본다.
 */
function inputValue(id: string): string | null {
  const el = document.getElementById(id) as HTMLInputElement | null;
  return el ? String(el.value) : null;
}

/** 설정 화면을 그리고 AI 탭이 서버 값(max_turns=10)으로 채워질 때까지 기다린다 — 골격(로딩) 게이트 */
async function renderAiReady(opts: { path?: string; handlers?: RequestHandler[] } = {}) {
  const view = renderSettings(opts);
  await waitFor(() => expect(inputValue('ai-max-turns')).toBe('10'), LOAD);
  return view;
}

/**
 * 이메일 탭을 열고 호스트 칸이 그려질 때까지(조회 완료) 기다린다 — E2E `openEmailTab` 의 대응.
 * GET 기본 핸들러는 `renderSettings` 의 `settingsHandlers` 가 맡으므로 중첩해 넣지 않는다
 * (호스트 쪽 기본 핸들러를 앞에 두면 이 파일이 전달한 조회 원본을 가려버린다).
 */
async function openEmail(handlers: RequestHandler[] = []) {
  const view = renderSettings({ handlers });
  await openSettingsTab(view.user, '이메일', 'smtp-host');
  return view;
}

describe('설정 — 렌더링', () => {
  it('설정 페이지가 올바르게 로드된다', async () => {
    renderSettings();

    // 골격 뒤에 제목과 탭 목록이 모두 그려진다
    expect(await screen.findByRole('heading', { name: '설정' }, LOAD)).toBeInTheDocument();
    for (const name of ['일반', 'AI 에이전트', '이메일', '임베딩']) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }
  });

  it('모든 탭에 아이콘이 렌더링된다 (UI 일관성)', async () => {
    renderSettings();
    await screen.findByRole('tab', { name: 'AI 에이전트' }, LOAD);

    // 이슈 #4: "일반" 탭만 아이콘이 없어 탭 그룹 내 UI 불일관 — 수정 회귀 방지
    for (const name of ['일반', 'AI 에이전트', '이메일', '임베딩']) {
      expect(screen.getByRole('tab', { name }).querySelector('svg')).not.toBeNull();
    }
  });

  it('AI 에이전트 탭이 기본 선택되고 서버 응답 값이 각 필드에 반영된다', async () => {
    renderSettings();
    await waitFor(() => expect(inputValue('ai-max-turns')).toBe('10'), LOAD);

    // AI 에이전트 탭이 기본 선택되어 있다(주소 없음 = defaultValue "ai")
    expect(screen.getByRole('tab', { name: 'AI 에이전트' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('모델 설정')).toBeInTheDocument();

    // 응답 → UI 반영. 모델은 코드값(claude-sonnet-5)이 사람이 읽는 라벨로 표시되어야 한다.
    expect(document.getElementById('ai-model')).toHaveTextContent('Claude Sonnet 5');
    expect(inputValue('ai-max-turns')).toBe('10');
    expect(inputValue('ai-temperature')).toBe('1.0');
    expect(inputValue('ai-max-tokens')).toBe('16384');
    expect(inputValue('ai-session-max-tokens')).toBe('50000');
    expect(inputValue('ai-system-prompt')).toBe(
      '당신은 Smart Fire Hub의 AI 어시스턴트입니다.\n응답은 한국어로 하고, 마크다운 형식을 사용하세요.',
    );

    // 계약: AI 동작 설정 6키는 테넌트 전용이라 전부 조작 가능해야 한다.
    // (자격증명 유형을 모르는 상태 — 위 헤더 주석의 E2E 조건 — 에서는 WD-59 잠금이 걸리지 않는다)
    for (const id of ['ai-model', 'ai-max-turns', 'ai-max-tokens', 'ai-session-max-tokens', 'ai-system-prompt', 'ai-temperature']) {
      expect(document.getElementById(id)).toBeEnabled();
    }
  });

  it('일반 탭 클릭 시 탭 내용이 전환된다', async () => {
    const view = renderSettings();
    await screen.findByRole('tab', { name: '일반' }, LOAD);

    await view.user.click(screen.getByRole('tab', { name: '일반' }));

    expect(await screen.findByText('준비 중입니다', {}, LOAD)).toBeInTheDocument();
  });
});

describe('설정 — 저장 페이로드 경계', () => {
  /**
   * 저장 페이로드는 AI 동작 설정 6키 중 <b>실제로 바꾼 키만</b> 담는다. 편집하지 않은 키까지 보내면
   * 서버가 기본값으로 내려준 값이 그대로 저장값으로 굳어, 이후 코드 기본값이 바뀌어도 따라가지 않는다.
   */
  it('설정 변경 후 저장하면 바꾼 키만 PUT 되고 미편집 키는 담기지 않는다', async () => {
    const put = captureSettingsPut();
    const view = await renderAiReady({ handlers: [settingsGetHandler(), put.handler] });

    await fill(view.user, document.getElementById('ai-max-turns')!, '15');
    const saveButton = screen.getByRole('button', { name: '저장' });
    expect(saveButton).toBeEnabled();
    await view.user.click(saveButton);

    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeInTheDocument();
    const settings = putSettings(put.puts);
    // 경계 단언: 페이로드는 바꾼 키 하나만 담는다 — 부분 단언(toMatchObject)으로 두면
    // 나머지 5키(서버가 기본값으로 내려준 값)가 섞여 들어와도 통과한다.
    expect(Object.keys(settings)).toEqual(['ai.max_turns']);
    expect(settings['ai.max_turns']).toBe('15');
  });

  it('이미 저장된 키라도 이번에 손대지 않았으면 페이로드에 담기지 않는다', async () => {
    // 계약: 제외 기준은 "이번에 바꾸지 않았다" 하나뿐이다 — 이미 저장된 키인지 여부와 무관하다.
    // 저장할 때마다 기존 값을 같은 값으로 다시 쓰면 updated_at 과 감사 로그가 오염된다.
    const put = captureSettingsPut();
    const view = await renderAiReady({
      handlers: [
        settingsGetHandler({ ai: createAiSettings({ 'ai.temperature': { overridden: true, value: '0.7' } }) }),
        put.handler,
      ],
    });
    // 저장된 값이 실려 있는 상태에서 출발한다는 전제를 먼저 고정한다
    expect(inputValue('ai-temperature')).toBe('0.7');

    // temperature 는 건드리지 않고 다른 키 하나만 편집한다
    await fill(view.user, document.getElementById('ai-max-turns')!, '15');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('설정이 저장되었습니다.', {}, LOAD);

    const settings = putSettings(put.puts);
    expect(Object.keys(settings)).toEqual(['ai.max_turns']);
    expect(settings).not.toHaveProperty('ai.temperature');
  });

  it('변경 전에는 저장 버튼이 비활성이고 편집 가능 필드를 바꾸면 활성화된다', async () => {
    const view = await renderAiReady();

    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    await fill(view.user, document.getElementById('ai-max-turns')!, '15');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
  });

  it('되돌리기 버튼 클릭 시 변경 사항이 서버 값으로 초기화된다', async () => {
    const view = await renderAiReady();

    await fill(view.user, document.getElementById('ai-max-turns')!, '20');
    await view.user.click(screen.getByRole('button', { name: '되돌리기' }));

    // 서버가 준 원래 값(10)으로 복원 + dirty 해제
    await waitFor(() => expect(inputValue('ai-max-turns')).toBe('10'), LOAD);
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  });
});

describe('설정 — 숫자 표기 검증과 서버 거부 사유 (#727)', () => {
  for (const value of ['587.0', '5e2']) {
    it(`이메일 탭 포트에 ${value} 를 넣으면 포트 칸에 오류가 붙고 PUT 이 나가지 않는다`, async () => {
      const put = captureSettingsPut();
      const view = await openEmail([put.handler]);

      await fill(view.user, document.getElementById('smtp-port')!, value);
      await view.user.click(screen.getByRole('button', { name: '저장' }));

      // 표기가 서버(Java)가 읽는 정수 문법인지 칸에서 막는다 — `Number()` 만으로는 통과해 400 이 된다.
      expect(await screen.findByText('1~65535 사이의 정수를 입력하세요', {}, LOAD)).toBeInTheDocument();
      expect(await screen.findByText('입력값을 확인하세요.', {}, LOAD)).toBeInTheDocument();
      await expectNoRequest(put.puts);
    });
  }

  it('SMTP 포트를 정말 비우고 저장하면 지금처럼 포트 필수 오류로 막힌다 (WD-906)', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-port')!, '');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('포트를 입력하세요', {}, LOAD)).toBeInTheDocument();
    await expectNoRequest(put.puts);
  });

  it('AI 탭 저장을 서버가 400 으로 거부하면 서버가 준 사유를 그대로 보여준다', async () => {
    const SERVER_REASON = '최대 턴 수는 1에서 50 사이여야 합니다';
    const put = captureSettingsPut({
      status: 400,
      body: { status: 400, error: 'Bad Request', message: SERVER_REASON, errors: null },
    });
    const view = await renderAiReady({ handlers: [settingsGetHandler(), put.handler] });

    await fill(view.user, document.getElementById('ai-max-turns')!, '20');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    // 요청은 나갔고(클라이언트 검증 통과), 서버 사유가 토스트로 보인다 — 뭉뚱그린 문구가 아니다.
    expect(await screen.findByText(SERVER_REASON, {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('설정 저장에 실패했습니다.')).toBeNull();
    expect(put.puts).toHaveLength(1);
  });

  it('이메일 탭 저장을 서버가 400 으로 거부하면 서버가 준 사유를 그대로 보여준다', async () => {
    const SERVER_REASON = 'SMTP 포트 번호가 유효하지 않습니다: 2525';
    const put = captureSettingsPut({
      status: 400,
      body: { status: 400, error: 'Bad Request', message: SERVER_REASON, errors: null },
    });
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-port')!, '2525');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(SERVER_REASON, {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('설정 저장에 실패했습니다.')).toBeNull();
    expect(put.puts).toHaveLength(1);
  });
});

describe('설정 — 시스템 프롬프트·숫자 칸 접근성 연결 (WD-590·WD-643·WD-536)', () => {
  /** 칸의 aria-describedby id 목록 — 각 id 의 요소가 DOM 에 정확히 하나 있는지도 함께 단언한다 */
  function describedByIds(inputId: string): string[] {
    const raw = document.getElementById(inputId)?.getAttribute('aria-describedby') ?? '';
    const ids = raw.split(/\s+/).filter(Boolean);
    for (const id of ids) {
      expect(document.querySelectorAll(`#${id}`), `describedby id "${id}" 가 가리키는 요소`).toHaveLength(1);
    }
    return ids;
  }

  it('같은 폼의 숫자 칸(최대 응답 토큰)도 범위를 벗어나 저장하면 aria-invalid 와 오류 문구가 필드에 연결된다', async () => {
    const put = captureSettingsPut();
    const view = await renderAiReady({ handlers: [settingsGetHandler(), put.handler] });

    const maxTokens = screen.getByRole('spinbutton', { name: '최대 응답 토큰' });
    expect(maxTokens).not.toHaveAttribute('aria-invalid');
    expect(maxTokens).toHaveAccessibleDescription('AI 응답의 최대 토큰 수 (1~65536)');

    await fill(view.user, maxTokens, '0');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(maxTokens).toHaveAttribute('aria-invalid', 'true'), LOAD);
    expect(maxTokens).toHaveAccessibleDescription(/^1~65536 사이의 정수를 입력하세요/);
    await expectNoRequest(put.puts);
  });

  it('지원 안 함 안내가 보이는 칸은 describedby 에 안내 id 가 들어가고, 반영되는 칸에는 없다', async () => {
    // sdk 는 Temperature·최대 응답 토큰을 반영하지 않아(WD-59) 칸이 잠기고 안내가 붙는다 — 여기선 성공 조회로 유형을 안다.
    await renderAiReady({
      handlers: [http.get('/api/v1/settings/ai-credential', () => HttpResponse.json(createAiCredential({ agentType: 'sdk' })))],
    });

    for (const id of ['ai-temperature', 'ai-max-tokens']) {
      expect(describedByIds(id)).toEqual([`${id}-desc`, `${id}-hint`]);
      expect(document.getElementById(`${id}-hint`)).toHaveTextContent('현재 공급자에서는 적용되지 않습니다');
    }
    expect(document.getElementById('ai-temperature')).toHaveAccessibleDescription(
      '응답의 창의성 수준 (0.0: 결정적, 1.0: 창의적) 현재 공급자에서는 적용되지 않습니다',
    );
    // 최대 턴 수는 sdk 에서도 반영된다 — 안내도, 안내 id 도 없다
    expect(describedByIds('ai-max-turns')).toEqual(['ai-max-turns-desc']);
    expect(document.getElementById('ai-max-turns-hint')).toBeNull();
  });

  it('시스템 프롬프트가 상한을 넘으면 글자 수 표시가 describedby 에 들어가고, 상한 안으로 돌아오면 빠진다', async () => {
    const view = await renderAiReady();

    // 평소에는 글자 수를 읽히지 않는다(칸에 들어갈 때마다 숫자를 읽어 시끄럽다)
    expect(describedByIds('ai-system-prompt')).toEqual(['ai-system-prompt-desc']);

    await fill(view.user, document.getElementById('ai-system-prompt')!, 'a'.repeat(20_001));
    await waitFor(
      () => expect(describedByIds('ai-system-prompt')).toEqual(['ai-system-prompt-desc', 'ai-system-prompt-count']),
      LOAD,
    );
    expect(screen.getByTestId('ai-system-prompt-count')).toHaveAttribute('id', 'ai-system-prompt-count');

    await fill(view.user, document.getElementById('ai-system-prompt')!, 'a'.repeat(20_000));
    await waitFor(() => expect(describedByIds('ai-system-prompt')).toEqual(['ai-system-prompt-desc']), LOAD);
  });

  it('정확히 20,000자는 저장되고 PUT 페이로드에 잘리지 않은 값이 실린다', async () => {
    const put = captureSettingsPut();
    const view = await renderAiReady({ handlers: [settingsGetHandler(), put.handler] });

    const prompt = 'a'.repeat(20_000);
    await fill(view.user, document.getElementById('ai-system-prompt')!, prompt);
    const count = screen.getByTestId('ai-system-prompt-count');
    expect(count).toHaveTextContent('20,000 / 20,000자');
    expect(count).not.toHaveClass('text-destructive');

    await view.user.click(screen.getByRole('button', { name: '저장' }));

    // 저장 요청이 실제로 나갔음을 먼저 잡는다(E2E waitForRequest 의 대응)
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);
    const settings = putSettings(put.puts);
    expect(Object.keys(settings)).toEqual(['ai.system_prompt']);
    expect(settings['ai.system_prompt']).toHaveLength(20_000);
    expect(screen.queryByText('시스템 프롬프트는 20,000자 이하로 입력하세요')).toBeNull();
  });

  it('이미 상한을 넘겨 저장된 값은 잘리지 않고 그대로 보이며, 다른 칸을 저장하려 하면 오류로 막힌다', async () => {
    const put = captureSettingsPut();
    const stored = 'b'.repeat(20_005);
    const view = await renderAiReady({
      handlers: [
        settingsGetHandler({ ai: createAiSettings({ 'ai.system_prompt': { overridden: true, value: stored } }) }),
        put.handler,
      ],
    });

    // 화면이 값을 자르지 않는다 — 입력창 값의 길이가 서버 값 그대로다
    expect(inputValue('ai-system-prompt')).toBe(stored);
    expect(screen.getByTestId('ai-system-prompt-count')).toHaveTextContent('20,005 / 20,000자');
    expect(screen.getByTestId('ai-system-prompt-count')).toHaveClass('text-destructive');

    // 다른 칸만 고쳐 저장해도 validate() 가 프롬프트 초과를 잡아 저장을 막는다(알려진 제약)
    await fill(view.user, document.getElementById('ai-max-turns')!, '15');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('시스템 프롬프트는 20,000자 이하로 입력하세요', {}, LOAD)).toBeInTheDocument();
    await expectNoRequest(put.puts);
  });
});

const PASSWORD_KEPT_HINT = '저장된 비밀번호가 있습니다. 비워 두면 유지됩니다.';
/** 예전 두 평면 모델의 어휘 — 새 화면은 이 표현을 한 글자도 쓰지 않는다(E2E 와 같은 대조군) */
const LEGACY_VOCAB = /재정의|오버라이드|상속|플랫폼 기본값|플랫폼 값/;
/** STARTTLS 스위치의 접근 가능한 설명(WD-627) — 세 발송 경로의 실제 동작을 말한다 */
const STARTTLS_DESCRIPTION =
  '켜면 STARTTLS 로 암호화를 강제합니다(서버가 지원하지 않으면 발송 실패). 끄면 서버가 지원할 때만 암호화합니다. 포트 465 는 이 설정과 관계없이 접속 즉시 TLS 로 암호화합니다.';
/** 저장된 6키 페이로드의 정렬된 키 목록 — `PUT /settings` 한 벌 단언용 */
const SMTP_KEYS_SORTED = [
  'smtp.from_address',
  'smtp.host',
  'smtp.password',
  'smtp.port',
  'smtp.starttls',
  'smtp.username',
];
/** 저장된 비밀번호를 유지하는 저장의 페이로드 키 — `smtp.password` 가 빠진다(서버 PUT 은 받은 키만 쓴다) */
const KEYS_WITHOUT_PASSWORD = [
  'smtp.from_address',
  'smtp.host',
  'smtp.port',
  'smtp.starttls',
  'smtp.username',
];

describe('설정 — 이메일(SMTP) 저장 상태 (#712 워크스페이스 전용)', () => {
  /** 이메일 탭 패널 — 토스트와 같은 문구를 구별하려면 스코프가 필요하다 */
  const emailPanel = () => screen.getByRole('tabpanel', { name: '이메일' });

  it('미설정이면 안내와 빈 폼을 보여주고 해제 버튼·연결 테스트는 없다', async () => {
    const view = await openEmail([settingsGetHandler({ smtp: [] })]);

    expect(within(emailPanel()).getByText(/SMTP 서버가 설정되지 않았습니다/)).toBeInTheDocument();
    // 빈 폼 — 응답에 없는 키는 빈 값, 포트·STARTTLS 는 발송 코드의 기본값과 같은 초기값이다.
    expect(inputValue('smtp-port')).toBe('587');
    expect(inputValue('smtp-username')).toBe('');
    expect(inputValue('smtp-password')).toBe('');
    expect(inputValue('smtp-from')).toBe('');
    expect(document.getElementById('smtp-starttls')).toHaveAttribute('data-state', 'checked');
    for (const id of ['smtp-host', 'smtp-port', 'smtp-username', 'smtp-password', 'smtp-from']) {
      expect(document.getElementById(id)).toBeEnabled();
    }

    // 지울 것이 없으므로 해제 버튼이 없다. 저장된 설정이 없어 연결 테스트도 막히고 이유를 말한다.
    expect(screen.queryByRole('button', { name: '설정 해제' })).toBeNull();
    expect(screen.getByRole('button', { name: '연결 테스트' })).toBeDisabled();
    expect(within(emailPanel()).getByText(/저장된 SMTP 설정이 없어/)).toBeInTheDocument();
    // 아직 아무것도 바꾸지 않았다 — 빈 폼이 dirty 로 시작하면 이탈 가드가 헛경보를 낸다.
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();

    expect(within(emailPanel()).queryByText(LEGACY_VOCAB)).toBeNull();
    expect(screen.queryByText('플랫폼 전용')).toBeNull();
    expect(view.user).toBeDefined();
  });

  it('미설정에서 입력해 저장하면 6키가 한 벌로 PUT 되고 설정된 상태로 바뀐다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([settingsGetHandler({ smtp: [] }), put.handler]);

    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    await fill(view.user, document.getElementById('smtp-username')!, 'mailer');
    await fill(view.user, document.getElementById('smtp-password')!, 'app-secret');
    await fill(view.user, document.getElementById('smtp-from')!, 'noreply@ourcompany.com');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    const settings = putSettings(put.puts);
    // 손대지 않은 포트·STARTTLS 까지 6키 전부가 실린다 — 빠진 키는 저장되지 않아 발송 코드의 폴백에 기대게 된다.
    expect(Object.keys(settings).sort()).toEqual(SMTP_KEYS_SORTED);
    expect(settings).toEqual({
      'smtp.host': 'smtp.ourcompany.com',
      'smtp.port': '587',
      'smtp.username': 'mailer',
      'smtp.password': 'app-secret',
      'smtp.starttls': 'true',
      'smtp.from_address': 'noreply@ourcompany.com',
    });

    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeInTheDocument();
    // 저장 응답으로 설정된 상태가 된다 — 안내가 사라지고 해제 버튼이 생기며, 평문 비밀번호는 칸에서 지워지고
    // "저장됨" 안내로 바뀐다(마스크는 입력에 들어가지 않는다).
    await waitFor(() => expect(screen.getByRole('button', { name: '설정 해제' })).toBeInTheDocument(), LOAD);
    expect(within(emailPanel()).queryByText(/SMTP 서버가 설정되지 않았습니다/)).toBeNull();
    expect(inputValue('smtp-password')).toBe('');
    expect(within(emailPanel()).getByText(PASSWORD_KEPT_HINT)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '연결 테스트' })).toBeEnabled();
  });

  it('설정된 상태는 저장값을 보여주되 비밀번호 마스크는 입력에 넣지 않고 옛 어휘가 없다', async () => {
    const view = await openEmail();

    expect(inputValue('smtp-port')).toBe('587');
    expect(inputValue('smtp-username')).toBe('user@example.com');
    expect(inputValue('smtp-from')).toBe('noreply@example.com');
    // 서버 마스크(`****3f2a`)는 편집 가능한 입력에 들어가지 않는다 — 들어가면 덧붙인 문자열이 센티널 판정을
    // 벗어나 진짜 비밀번호로 저장된다. 저장 사실은 안내문이 말한다.
    expect(inputValue('smtp-password')).toBe('');
    expect(within(emailPanel()).getByText(PASSWORD_KEPT_HINT)).toBeInTheDocument();
    expect(document.getElementById('smtp-starttls')).toHaveAttribute('data-state', 'checked');

    expect(within(emailPanel()).queryByText(/SMTP 서버가 설정되지 않았습니다/)).toBeNull();
    expect(screen.getByRole('button', { name: '설정 해제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '되돌리기' })).toBeDisabled();

    // 옛 두 평면 UI(배지·번들 그룹·개별 해제)가 어디에도 남지 않았다.
    expect(within(emailPanel()).queryByText(LEGACY_VOCAB)).toBeNull();
    expect(emailPanel().querySelectorAll('fieldset')).toHaveLength(0);
    expect(screen.queryByText('5개 항목이 함께 적용됩니다')).toBeNull();
    expect(screen.queryByText('플랫폼 전용')).toBeNull();
    expect(view.user).toBeDefined();
  });

  // WD-537: 서버는 smtp.starttls 로 소문자 true/false 만 받는다. 예전에 저장된 'yes' 를 그대로 다시
  // 보내면 저장이 400 으로 막히므로, 화면은 발송 시점 판정(true 가 아니면 STARTTLS 끔)과 같게 'false' 로 보낸다.
  it('예전에 저장된 STARTTLS 값 yes 는 꺼짐으로 보이고 저장 시 false 로 보낸다(WD-537)', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([
      settingsGetHandler({ smtp: createSmtpSettings({ 'smtp.starttls': { value: 'yes' } }) }),
      put.handler,
    ]);

    expect(document.getElementById('smtp-starttls')).toHaveAttribute('data-state', 'unchecked');
    // 정규화는 불러온 값 자체에 반영돼 손대기 전에는 dirty 가 아니다.
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();

    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    const settings = putSettings(put.puts);
    expect(settings['smtp.host']).toBe('smtp.ourcompany.com');
    expect(settings['smtp.starttls']).toBe('false');
  });

  it('한 칸만 바꿔도 나머지 키를 함께 보내고, 비워 둔 비밀번호는 키째 빠진다', async () => {
    // 저장된 비밀번호가 있는 상태에서 빈 칸은 "유지"다. 빈 문자열을 보내면 비밀번호가 지워지고,
    // 마스크를 보내면 서버의 형태 판정(길이 4/8)에 기대게 되므로, 키 자체가 없어야 한다.
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    const settings = putSettings(put.puts);
    expect(settings).toEqual({
      'smtp.host': 'smtp.ourcompany.com',
      'smtp.port': '587',
      'smtp.username': 'user@example.com',
      'smtp.starttls': 'true',
      'smtp.from_address': 'noreply@example.com',
    });
    expect(Object.keys(settings).sort()).toEqual(KEYS_WITHOUT_PASSWORD);
  });

  it('비밀번호를 새로 입력하면 그 값이 그대로 전송된다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-password')!, 'new-app-password');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    const settings = putSettings(put.puts);
    expect(settings['smtp.password']).toBe('new-app-password');
    expect(Object.keys(settings).sort()).toEqual(SMTP_KEYS_SORTED);
  });

  it('STARTTLS 를 끄면 false 로 저장된다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);
    const starttls = document.getElementById('smtp-starttls');

    // WD-627: 스위치 설명이 세 발송 경로의 실제 동작을 말하고, 스위치의 접근 가능한 설명으로 연결된다.
    expect(starttls).toHaveAccessibleDescription(STARTTLS_DESCRIPTION);
    expect(screen.queryByText('TLS 암호화로 SMTP 연결 보안')).toBeNull();

    await view.user.click(starttls!);
    await waitFor(() => expect(starttls).toHaveAttribute('data-state', 'unchecked'), LOAD);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    expect(putSettings(put.puts)['smtp.starttls']).toBe('false');
  });
});

describe('설정 — 이메일(SMTP) 형식 검증 (#728·WD-906)', () => {
  const emailPanel = () => screen.getByRole('tabpanel', { name: '이메일' });

  it('필수 칸(호스트·발신자 주소)을 비우면 필드 오류가 붙고 PUT 이 나가지 않는다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-host')!, '');
    await fill(view.user, document.getElementById('smtp-from')!, '');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await within(emailPanel()).findByText('SMTP 호스트를 입력하세요', {}, LOAD)).toBeInTheDocument();
    expect(await within(emailPanel()).findByText('발신자 주소를 입력하세요', {}, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('입력값을 확인하세요.', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('설정이 저장되었습니다.')).toBeNull();
    await expectNoRequest(put.puts);

    // 오류는 그 칸을 고치면 사라진다.
    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    await waitFor(() => expect(within(emailPanel()).queryByText('SMTP 호스트를 입력하세요')).toBeNull(), LOAD);
  });

  it('발신자 주소가 이메일 형식이 아니면 그 칸에 오류가 붙고 PUT 이 나가지 않는다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-from')!, 'not-an-email');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(
      await within(emailPanel()).findByText(
        '올바른 이메일 주소를 입력하세요 (예: noreply@example.com 또는 표시명 <noreply@example.com>)',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
    // 오류는 시각 표시뿐 아니라 보조 기술에도 전달된다 — 오류가 난 칸만.
    expect(document.getElementById('smtp-from')).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('smtp-host')).not.toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByText('입력값을 확인하세요.', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('설정이 저장되었습니다.')).toBeNull();
    await expectNoRequest(put.puts);

    // 고치면 오류가 사라지고 저장된다.
    await fill(view.user, document.getElementById('smtp-from')!, 'alerts@ourcompany.com');
    await waitFor(
      () => expect(within(emailPanel()).queryByText(/올바른 이메일 주소를 입력하세요/)).toBeNull(),
      LOAD,
    );
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);
    expect(putSettings(put.puts)['smtp.from_address']).toBe('alerts@ourcompany.com');
  });

  it('"표시명 <주소>" 형태의 발신자는 막지 않고 그대로 저장한다', async () => {
    // 발송 코드(EmailDeliveryChannel 의 helper.setFrom)가 받는 형태다 — 막으면 과잉 차단이다.
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-from')!, 'Fire Hub <noreply@ourcompany.com>');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    expect(putSettings(put.puts)['smtp.from_address']).toBe('Fire Hub <noreply@ourcompany.com>');
    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeInTheDocument();
  });

  it('호스트·발신자 주소의 앞뒤 공백은 떼어 보내고, 저장 뒤 폼은 clean 이다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-host')!, '  smtp.ourcompany.com ');
    await fill(view.user, document.getElementById('smtp-from')!, ' alerts@ourcompany.com  ');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    const settings = putSettings(put.puts);
    expect(settings['smtp.host']).toBe('smtp.ourcompany.com');
    expect(settings['smtp.from_address']).toBe('alerts@ourcompany.com');

    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeInTheDocument();
    // 칸에 다듬기 전 문자열이 남으면 저장 직후에도 dirty 로 남는다(저장 버튼·이탈 가드).
    await waitFor(() => expect(inputValue('smtp-host')).toBe('smtp.ourcompany.com'), LOAD);
    expect(inputValue('smtp-from')).toBe('alerts@ourcompany.com');
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeDisabled(), LOAD);
  });

  it('호스트 중간에 공백이 있으면 그 칸에 오류가 붙고 PUT 이 나가지 않는다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-host')!, 'smtp ourcompany.com');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await within(emailPanel()).findByText('SMTP 호스트에는 공백을 넣을 수 없습니다', {}, LOAD)).toBeInTheDocument();
    expect(document.getElementById('smtp-host')).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(put.puts);
  });

  // #728 회귀 — 서버만 거부하던 발신자 주소. 이제 웹과 서버가 같은 문법이라 칸에서 막힌다.
  for (const from of ['a@b_c.com', 'noreply@example.com?x=1', 'Fire Hub <noreply@exam_ple.com>']) {
    it(`도메인에 허용되지 않는 문자가 든 발신자(${from})는 그 칸에 오류가 붙고 PUT 이 나가지 않는다`, async () => {
      const put = captureSettingsPut();
      const view = await openEmail([put.handler]);

      await fill(view.user, document.getElementById('smtp-from')!, from);
      await view.user.click(screen.getByRole('button', { name: '저장' }));

      expect(
        await within(emailPanel()).findByText(/올바른 이메일 주소를 입력하세요/, {}, LOAD),
      ).toBeInTheDocument();
      expect(document.getElementById('smtp-from')).toHaveAttribute('aria-invalid', 'true');
      expect(await screen.findByText('입력값을 확인하세요.', {}, LOAD)).toBeInTheDocument();
      await expectNoRequest(put.puts);
    });
  }

  it('포트를 비우면 조사가 맞는 문구("포트를")로 오류가 붙는다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-port')!, '');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await within(emailPanel()).findByText('포트를 입력하세요', {}, LOAD)).toBeInTheDocument();
    expect(within(emailPanel()).queryByText(/을\(를\)/)).toBeNull();
    await expectNoRequest(put.puts);
  });

  it('포트가 범위를 벗어나면 저장이 거부된다', async () => {
    const put = captureSettingsPut();
    const view = await openEmail([put.handler]);

    await fill(view.user, document.getElementById('smtp-port')!, '70000');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await within(emailPanel()).findByText('1~65535 사이의 정수를 입력하세요', {}, LOAD)).toBeInTheDocument();
    await expectNoRequest(put.puts);
  });

  it('비밀번호가 저장되지 않은 릴레이는 사용자 이름·비밀번호를 빈 문자열로 저장한다', async () => {
    // 저장된 비밀번호가 없으면 빈 칸은 "유지"가 아니라 "비밀번호 없음"이다 — 키가 빈 값으로 실린다.
    const put = captureSettingsPut();
    const view = await openEmail([
      settingsGetHandler({ smtp: createSmtpSettings({ 'smtp.password': { value: '' } }) }),
      put.handler,
    ]);
    expect(within(emailPanel()).getByText(/설정된 비밀번호가 없습니다 \(인증 없는 SMTP\)/)).toBeInTheDocument();

    await fill(view.user, document.getElementById('smtp-username')!, '');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.puts).toHaveLength(1), LOAD);

    const settings = putSettings(put.puts);
    expect(settings['smtp.username']).toBe('');
    expect(settings['smtp.password']).toBe('');
    expect(Object.keys(settings).sort()).toEqual(SMTP_KEYS_SORTED);
  });
});
describe('설정 — SMTP 해제·조회 실패', () => {
  const emailPanel = () => screen.getByRole('tabpanel', { name: '이메일' });

  it('설정 해제는 확인을 거쳐 DELETE /settings/smtp 를 한 번 부르고 미설정 화면으로 돌아간다', async () => {
    const clear = smtpClearServer();
    const view = await openEmail([clear.handler]);

    // 해제 전에 편집을 하나 남겨 둔다 — 해제가 미저장 편집까지 함께 치우는지(dirty 해제) 확인한다.
    await fill(view.user, document.getElementById('smtp-username')!, 'someone-else');

    await view.user.click(screen.getByRole('button', { name: '설정 해제' }));
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    // 발신자 주소까지 6개 항목이 함께 지워진다는 사실을 누르기 전에 알린다.
    expect(within(dialog).getByText(/발신자 주소 6개 항목이 모두 삭제됩니다/)).toBeInTheDocument();
    expect(within(dialog).queryByText(LEGACY_VOCAB)).toBeNull();

    // 취소하면 아무것도 지우지 않는다(음성 대조군).
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(clear.deleteCount()).toBe(0);
    expect(inputValue('smtp-host')).toBe('smtp.gmail.com');

    await view.user.click(screen.getByRole('button', { name: '설정 해제' }));
    const confirm = await screen.findByRole('alertdialog', {}, LOAD);
    await view.user.click(within(confirm).getByRole('button', { name: '설정 해제' }));

    expect(await screen.findByText('SMTP 설정을 해제했습니다.', {}, LOAD)).toBeInTheDocument();
    expect(clear.deleteCount()).toBe(1);
    // 미설정 화면 — 값이 비고, 안내가 뜨고, 해제 버튼이 사라지고, 편집 흔적(dirty)도 없다.
    expect(within(emailPanel()).getByText(/SMTP 서버가 설정되지 않았습니다/)).toBeInTheDocument();
    expect(inputValue('smtp-host')).toBe('');
    expect(inputValue('smtp-username')).toBe('');
    expect(inputValue('smtp-password')).toBe('');
    // 비밀번호 칸은 원래 빈 칸이라 값 단언만으로는 해제를 증명하지 못한다 — "저장됨" 안내가 사라져야 한다.
    expect(within(emailPanel()).queryByText(PASSWORD_KEPT_HINT)).toBeNull();
    expect(inputValue('smtp-from')).toBe('');
    expect(screen.queryByRole('button', { name: '설정 해제' })).toBeNull();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '연결 테스트' })).toBeDisabled();
  });

  it('설정 해제가 실패하면 설정된 화면을 그대로 둔다', async () => {
    const clear = smtpClearServer({ fail: true });
    const view = await openEmail([clear.handler]);

    await view.user.click(screen.getByRole('button', { name: '설정 해제' }));
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    await view.user.click(within(dialog).getByRole('button', { name: '설정 해제' }));

    expect(await screen.findByText('SMTP 설정 해제에 실패했습니다.', {}, LOAD)).toBeInTheDocument();
    expect(clear.deleteCount()).toBe(0);
    // 서버에는 아직 설정이 있다 — 화면이 미리 "미설정"으로 뒤집히면 거짓이다.
    expect(inputValue('smtp-host')).toBe('smtp.gmail.com');
    expect(within(emailPanel()).getByText(PASSWORD_KEPT_HINT)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '설정 해제' })).toBeInTheDocument();
    expect(within(emailPanel()).queryByText(/SMTP 서버가 설정되지 않았습니다/)).toBeNull();
  });

  it('설정 조회가 실패하면 편집 가능한 빈 폼 대신 재시도 화면이 뜬다', async () => {
    // 빈 폼을 그리면 "미설정"과 구별되지 않고, 거기서 저장하면 기존 설정(비밀번호 포함)을 덮어쓴다.
    // 호출 횟수가 아니라 플래그로 분기한다 — 최초 GET 실패와 재시도 성공을 한 시험에서 잇기 위해서다.
    let failing = true;
    const view = renderSettings({
      handlers: [
        settingsGetHandler({ smtp: () => (failing ? SETTINGS_FETCH_ERROR : createSmtpSettings()) }),
      ],
    });
    // 실패 상태에는 입력창 자체가 없으니(종단 상태) 호스트 칸을 기다리지 않고 탭만 연다.
    await openSettingsTab(view.user, '이메일');

    expect(await screen.findByText(/SMTP 설정을 불러오지 못했습니다/, {}, LOAD)).toBeInTheDocument();
    expect(document.getElementById('smtp-host')).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    expect(screen.queryByRole('button', { name: '설정 해제' })).toBeNull();

    failing = false;
    await view.user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(inputValue('smtp-host')).toBe('smtp.gmail.com'), LOAD);
    expect(screen.getByRole('button', { name: '저장' })).toBeVisible();
  });

  // WD-1985 리뷰 후속: 저장 뒤 재조회에 기대면 그 조회만 실패했을 때 다음 저장이 자기 저장과 충돌한다.
  it('저장 뒤 설정 조회가 안 되는 상태여도 저장 응답으로 화면을 맞추고 다시 조회하지 않는다', async () => {
    let fetchFails = false;
    const counts: Record<string, number> = {};
    const put = captureSettingsPut();
    const view = await openEmail([
      settingsGetHandler({ smtp: () => (fetchFails ? SETTINGS_FETCH_ERROR : createSmtpSettings()) }, counts),
      put.handler,
    ]);
    // 최초 조회가 끝난 뒤에만 조회를 실패시킨다.
    fetchFails = true;

    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeDisabled(), LOAD);
    expect(inputValue('smtp-host')).toBe('smtp.ourcompany.com');
    expect(put.puts).toHaveLength(1);
    expect(counts['smtp']).toBe(1);
  });
});

describe('설정 — 이메일(SMTP) 편집 충돌 (WD-1985)', () => {
  /** 저장은 409 로 거부되고, 그 뒤의 조회는 다른 관리자가 바꾼 호스트를 돌려준다 */
  async function openConflicted() {
    let rejected = false;
    const view = await openEmail([
      settingsGetHandler({
        smtp: () => createSmtpSettings(rejected ? { 'smtp.host': { value: 'smtp.new.example.com' } } : {}),
      }),
      http.put('/api/v1/settings', () => {
        rejected = true;
        return HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }),
    ]);
    await fill(view.user, document.getElementById('smtp-port')!, '2525');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    return { view, dialog };
  }

  it('충돌 창의 「다시 불러오기」는 최신 값을 보여주고 포커스를 호스트 칸에 둔다', async () => {
    const { view, dialog } = await openConflicted();
    expect(dialog).toHaveTextContent('이 이메일 설정은 편집을 시작한 뒤');

    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(inputValue('smtp-host')).toBe('smtp.new.example.com');
    expect(inputValue('smtp-port')).toBe('587');
    // 저장 버튼은 편집이 없어 꺼져 있으므로 호스트 칸으로 간다
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('smtp-host')), LOAD);
  });

  it('「계속 편집」은 편집을 남기고 포커스를 저장 버튼에 돌려준다', async () => {
    const { view, dialog } = await openConflicted();

    await view.user.click(within(dialog).getByRole('button', { name: '계속 편집' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(inputValue('smtp-port')).toBe('2525');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '저장' })), LOAD);
  });
});

describe('설정 — 이메일 설정 해제 편집 충돌 (WD-1985 리뷰 후속)', () => {
  /** 기준이 실린 해제는 409, 기준 없는 해제는 204 — 보낸 본문을 순서대로 모은다 */
  async function openClearConflicted() {
    const bodies: string[] = [];
    const view = await openEmail([
      http.delete('/api/v1/settings/smtp', async ({ request }) => {
        const body = await request.text();
        bodies.push(body);
        return body.includes('expectedUpdatedAt')
          ? HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 })
          : new HttpResponse(null, { status: 204 });
      }),
    ]);
    await view.user.click(screen.getByRole('button', { name: '설정 해제' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'SMTP 설정 해제' }, LOAD);
    await view.user.click(within(confirm).getByRole('button', { name: '설정 해제' }));
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' }, LOAD);
    return { view, dialog, bodies };
  }

  it('그사이 바뀐 설정은 지우지 않고 해제 문구의 충돌 창을 띄우며, 「그래도 해제」는 기준 없이 지운다', async () => {
    const { view, dialog, bodies } = await openClearConflicted();
    expect(Object.keys(JSON.parse(bodies[0]).expectedUpdatedAt)).toContain('smtp.password');
    expect(dialog).toHaveTextContent('이메일 설정을 변경해 해제하지 않았습니다.');
    expect(dialog).toHaveTextContent('「그래도 해제」는 먼저 저장된 변경까지 모두 삭제합니다.');
    expect(within(dialog).queryByRole('button', { name: '내 변경으로 덮어쓰기' })).toBeNull();
    expect(inputValue('smtp-host')).toBe('smtp.gmail.com');

    await view.user.click(within(dialog).getByRole('button', { name: '그래도 해제' }));

    expect(await screen.findByText('SMTP 설정을 해제했습니다.', {}, LOAD)).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(inputValue('smtp-host')).toBe('');
    // 해제 버튼이 사라졌으므로 포커스는 호스트 칸으로 간다
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('smtp-host')), LOAD);
  });

  it('「계속 편집」은 설정을 두고 포커스를 설정 해제 버튼에 돌려준다', async () => {
    const { view, dialog, bodies } = await openClearConflicted();

    await view.user.click(within(dialog).getByRole('button', { name: '계속 편집' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);
    expect(bodies).toHaveLength(1);
    await waitFor(
      () => expect(document.activeElement).toBe(screen.getByRole('button', { name: '설정 해제' })),
      LOAD,
    );
  });
});

describe('설정 — 이메일 저장 중 탭을 옮긴 편집 충돌 (WD-1985)', () => {
  it('충돌 창을 그릴 수 없는 다른 탭에서는 토스트로 알리고, 이메일 탭으로 돌아오면 창이 보인다', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const view = await openEmail([
      http.put('/api/v1/settings', async () => {
        await held;
        return HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }),
    ]);
    await fill(view.user, document.getElementById('smtp-port')!, '2525');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await view.user.click(screen.getByRole('tab', { name: '임베딩' }));
    release();

    expect(await screen.findByText(/이메일 설정이 저장되지 않았습니다/, {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await view.user.click(screen.getByRole('tab', { name: '이메일' }));
    expect(await screen.findByRole('alertdialog', {}, LOAD)).toBeInTheDocument();
    expect(inputValue('smtp-port')).toBe('2525');
  });
});

describe('설정 — 연결 테스트', () => {
  const emailPanel = () => screen.getByRole('tabpanel', { name: '이메일' });

  it('편집 중에는 연결 테스트가 "마지막 저장값으로 테스트한다"고 알리되 막지는 않는다', async () => {
    const view = await openEmail();
    const NOTICE = '저장 전 값이 아니라 마지막 저장값으로 테스트합니다';
    // 양성 대조군: clean 상태에서는 안내가 없다.
    expect(within(emailPanel()).queryByText(NOTICE)).toBeNull();

    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    expect(within(emailPanel()).getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '연결 테스트' })).toBeEnabled();
  });

  it('연결 테스트는 계속 동작한다 (POST /settings/smtp/test)', async () => {
    const test = captureSmtpTest();
    const view = await openEmail([test.handler]);

    const testBtn = screen.getByRole('button', { name: '연결 테스트' });
    expect(testBtn).toBeEnabled();
    await view.user.click(testBtn);

    expect(await screen.findByText('SMTP 연결에 성공했습니다.', {}, LOAD)).toBeInTheDocument();
    expect(test.calls).toHaveLength(1);
  });

  it('연결 테스트가 success=false 를 돌려주면 서버 메시지로 실패를 알린다', async () => {
    const test = captureSmtpTest({ success: false, message: 'SMTP 인증에 실패했습니다' });
    const view = await openEmail([test.handler]);

    await view.user.click(screen.getByRole('button', { name: '연결 테스트' }));

    expect(await screen.findByText('SMTP 인증에 실패했습니다', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('SMTP 연결에 성공했습니다.')).toBeNull();
  });
});

describe('설정 — 이탈 가드 (#86)', () => {
  /** 사이드바의 「홈」 링크 — nav 가 여럿일 수 있어 안의 링크를 찾아서 돌려준다 */
  const homeLink = () => {
    for (const nav of screen.getAllByRole('navigation')) {
      const link = within(nav).queryByRole('link', { name: '홈' });
      if (link) return link;
    }
    throw new Error('사이드바 홈 링크를 찾지 못했습니다');
  };

  /** 앱 셸을 띄우고 AI 탭의 최대 턴 수를 바꿔 dirty 상태를 만든다(E2E setupAiTabDirty) */
  async function dirtyAiTab() {
    const view = renderSettingsApp('/admin/settings');
    await waitFor(() => expect(inputValue('ai-max-turns')).toBe('10'), LOAD);
    await fill(view.user, document.getElementById('ai-max-turns')!, '20');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
    return view;
  }

  it('dirty 상태에서 사이드바 메뉴 클릭 시 이탈 다이얼로그가 표시된다', async () => {
    const view = await dirtyAiTab();

    await view.user.click(homeLink());

    expect(await screen.findByRole('alertdialog', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    // 주소는 그대로 /admin/settings 유지 (즉시 이동되지 않아야 한다)
    expect(view.location()).toBe('/admin/settings');
  });

  it('이탈 다이얼로그에서 취소 클릭 시 페이지에 머무르고 입력값이 보존된다', async () => {
    const view = await dirtyAiTab();

    await view.user.click(homeLink());
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), LOAD);

    expect(view.location()).toBe('/admin/settings');
    expect(inputValue('ai-max-turns')).toBe('20');
  });

  it('이탈 다이얼로그에서 이탈 클릭 시 변경값을 버리고 다른 페이지로 이동한다', async () => {
    const view = await dirtyAiTab();

    await view.user.click(homeLink());
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    await view.user.click(within(dialog).getByRole('button', { name: '이탈' }));

    // 이탈 확정은 다음 틱의 navigate 로 일어난다 — 주소가 실제로 바뀌었는지 본다.
    await waitFor(() => expect(view.location()).toBe('/'), LOAD);
    // location() 은 렌더 전에 바뀐다(WD-1659) — 홈 화면에만 있는 「퀵 액션」 영역을 먼저 기다린 뒤 대화상자 부재를 본다 (WD-1663)
    await screen.findByRole('region', { name: '퀵 액션' }, LOAD);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('이메일 탭의 미저장 편집도 이탈 가드에 잡힌다', async () => {
    // 이메일 탭도 dirty 가 될 수 있다 — 이슈 #86 의 원래 무대라 보고 경로가 실제로 이어져 있는지 확인한다.
    const view = renderSettingsApp('/admin/settings');
    await openSettingsTab(view.user, '이메일', 'smtp-host');
    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');

    await view.user.click(homeLink());
    expect(await screen.findByRole('alertdialog', {}, LOAD)).toBeInTheDocument();
    // 주소 검사는 pathname 까지만 — 이메일 탭을 연 것만으로 ?tab=email 이 붙어 있다(E2E 와 같은 판정).
    expect(view.location().split('?')[0]).toBe('/admin/settings');
  });

  it('이메일 탭 입력은 다른 탭에 다녀와도 그대로 남고 조회는 한 번이다', async () => {
    // #390-2b 회귀 가드. Radix TabsContent 는 비활성 탭을 언마운트하므로, 폼 state 를 SmtpSettingsTab 이
    // 소유하던 시절에는 탭을 바꾸는 순간 미저장 편집이 경고 없이 사라졌다(비밀번호는 재발급 받아야 하는 값).
    // `prefix=smtp` GET 횟수가 `original` 재시드를 잡는 유일한 표면이다 — 훅이 최초 1회만 조회하므로
    // 탭을 오가도 1회여야 한다(재시드되면 아래 페이로드 단언으로도 검출되지 않는다).
    const counts: Record<string, number> = {};
    const put = captureSettingsPut();
    const view = renderSettingsApp('/admin/settings', [settingsGetHandler({}, counts), put.handler]);

    await openSettingsTab(view.user, '이메일', 'smtp-host');
    expect(inputValue('smtp-host')).toBe('smtp.gmail.com');
    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    await fill(view.user, document.getElementById('smtp-password')!, 'new-app-password');

    await openSettingsTab(view.user, 'AI 에이전트', 'ai-max-turns');
    expect(inputValue('ai-max-turns')).toBe('10');
    await openSettingsTab(view.user, '이메일', 'smtp-host');

    // 값이 살아 있다.
    expect(inputValue('smtp-host')).toBe('smtp.ourcompany.com');
    expect(inputValue('smtp-password')).toBe('new-app-password');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
    expect(counts['smtp']).toBe(1);

    // 페이로드는 왕복한 편집이 6키 한 벌에 그대로 실리는지, 비밀번호는 새로 입력한 평문인지 본다.
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('설정이 저장되었습니다.', {}, LOAD)).toBeInTheDocument();
    expect(putSettings(put.puts)).toEqual({
      'smtp.host': 'smtp.ourcompany.com',
      'smtp.port': '587',
      'smtp.username': 'user@example.com',
      'smtp.password': 'new-app-password',
      'smtp.starttls': 'true',
      'smtp.from_address': 'noreply@example.com',
    });
  });

  it('이메일 탭이 clean 상태면 탭을 옮긴 뒤 떠나도 이탈 다이얼로그가 뜨지 않는다', async () => {
    // **양성 대조군 먼저**: 이 화면에서 dirty 가 실제로 관측 가능하다를 같은 시험 안에서 증명한다 —
    // 이게 없으면 아래 부재 단언은 "이 탭은 애초에 아무것도 못 한다"로도 통과한다.
    const view = renderSettingsApp('/admin/settings');
    await openSettingsTab(view.user, '이메일', 'smtp-host');
    expect(inputValue('smtp-host')).toBe('smtp.gmail.com');
    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();

    // 되돌리기로 진짜 clean 하게 만든다('되돌리기' 이름의 버튼은 리셋 하나뿐이다).
    await view.user.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(inputValue('smtp-host')).toBe('smtp.gmail.com');
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();

    await openSettingsTab(view.user, 'AI 에이전트', 'ai-max-turns');
    expect(inputValue('ai-max-turns')).toBe('10');

    await view.user.click(homeLink());
    // 이탈이 실제로 일어났음을 먼저 고정한다 — 다이얼로그가 막아 세운 경우와
    // "아무 데도 안 갔는데 다이얼로그도 없다"를 구별하는 것이 이 순서다.
    await waitFor(() => expect(view.location()).toBe('/'), LOAD);
    // 홈 화면에만 있는 「퀵 액션」 영역을 먼저 기다린 뒤 대화상자 부재를 본다 (WD-1663)
    await screen.findByRole('region', { name: '퀵 액션' }, LOAD);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('이메일 탭의 미저장 편집은 다른 탭으로 옮긴 뒤에도 이탈 가드에 잡힌다', async () => {
    // #390-2b 로 상태가 실제로 살아 있다는 유일한 증거다 — 폼 state 가 탭 언마운트로 사라지면
    // 이 다이얼로그가 뜨지 않는다(그때 결함은 유실에서 경고 누락으로 모습만 바꾼다).
    const view = renderSettingsApp('/admin/settings');
    await openSettingsTab(view.user, '이메일', 'smtp-host');
    await fill(view.user, document.getElementById('smtp-host')!, 'smtp.ourcompany.com');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();

    await openSettingsTab(view.user, 'AI 에이전트', 'ai-max-turns');
    expect(inputValue('ai-max-turns')).toBe('10');
    // AI 탭은 손대지 않았다 — 여기서 뜨는 다이얼로그의 원인이 이메일 탭임을 고정한다.
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();

    await view.user.click(homeLink());
    expect(await screen.findByRole('alertdialog', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    expect(view.location()).toBe('/admin/settings');
  });

  it('변경 없는(clean) 상태에서는 메뉴 이동이 정상적으로 즉시 이루어진다', async () => {
    const view = renderSettingsApp('/admin/settings');
    await screen.findByRole('tab', { name: 'AI 에이전트' }, LOAD);

    // dirty 상태가 아니므로 사이드바 메뉴 클릭 시 즉시 이동, 다이얼로그 없음
    await view.user.click(homeLink());
    await waitFor(() => expect(view.location()).toBe('/'), LOAD);
    // 홈 화면에만 있는 「퀵 액션」 영역을 먼저 기다린 뒤 대화상자 부재를 본다 (WD-1663)
    await screen.findByRole('region', { name: '퀵 액션' }, LOAD);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('설정 — 탭 주소 (WD-1252)', () => {
  it('잘못된 tab 값이면 기본 탭', async () => {
    renderSettings({ path: '/admin/settings?tab=nope' });
    await screen.findByRole('tab', { name: 'AI 에이전트' }, LOAD);

    expect(screen.getByRole('tab', { name: 'AI 에이전트' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('tabpanel', { name: 'AI 에이전트' }, LOAD)).toBeInTheDocument();
  });

  it('보안 권한이 없으면 ?tab=security 는 기본 탭', async () => {
    renderSettings({
      path: '/admin/settings?tab=security',
      handlers: [permissionsHandler(ADMIN_PERMISSION_CODES.filter((c) => c !== 'security:settings'))],
    });
    await screen.findByRole('tab', { name: 'AI 에이전트' }, LOAD);

    expect(screen.getByRole('tab', { name: 'AI 에이전트' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: '데이터 보안' })).toBeNull();
  });

  it('보안 권한 응답이 늦어도 ?tab=security 가 열린다', async () => {
    // 타이머가 아니라 관문으로 응답을 붙잡는다 — 권한이 오기 전 상태를 확인한 뒤 풀어 결정적으로 만든다.
    const gate = createGate();
    const view = renderSettings({
      path: '/admin/settings?tab=security',
      handlers: [
        // 권한 응답을 늦춘다 — 늦게 와도 주소의 ?tab=security 가 지워지지 않고 응답이 오면 그 탭이 열려야 한다.
        http.get('/api/v1/auth/me/permissions', async () => {
          await gate.promise;
          return HttpResponse.json(ADMIN_PERMISSION_CODES);
        }),
        ...securityLevelHandlers(),
      ],
    });

    // 권한 응답 전에는 보안 탭이 없지만 주소의 ?tab=security 는 그대로여야 한다.
    expect(screen.queryByRole('tab', { name: '데이터 보안' })).toBeNull();
    expect(view.location()).toContain('tab=security');
    gate.release();

    const securityTab = await screen.findByRole('tab', { name: '데이터 보안' }, LOAD);
    expect(securityTab).toHaveAttribute('aria-selected', 'true');
    expect(view.location()).toContain('tab=security');
  });

  it('?tab=ai-classify 로 들어오면 분류 자격증명을 조회한다', async () => {
    let gets = 0;
    const classifyGet = http.get('/api/v1/settings/ai-classify-credential', () => {
      gets += 1;
      return HttpResponse.json(createAiClassifyCredential());
    });
    renderSettings({ path: '/admin/settings?tab=ai-classify', handlers: [classifyGet] });

    expect(await screen.findByRole('tabpanel', { name: 'AI 분류' }, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('분류 모델 설정', {}, LOAD)).toBeInTheDocument();
    // 조회는 탭이 처음 열릴 때 한 번뿐이다 — 재요청이 있으면 이 대기 뒤에 센다.
    await sleep(200);
    expect(gets).toBe(1);
  });
});

// 주소는 바로 바뀌어도 화면의 탭 값은 늦게 바뀐다 — 그 사이에 원래 탭을 눌러도 마지막 누름이 이겨야 한다 (WD-1823)
describe('탭 잇달아 누르기 (WD-1823)', () => {
  const open = async () => renderAiReady();

  const tabOf = (name: string) => screen.getByRole('tab', { name });
  /** 주소와 선택된 탭이 함께 원래 탭인지 본다 */
  const expectOriginal = (location: () => string) => {
    expect(location()).toBe('/admin/settings');
    expect(tabOf('AI 에이전트')).toHaveAttribute('aria-selected', 'true');
  };

  it('전환이 끝나기 전에 원래 탭을 다시 누르면 원래 탭에 남는다', async () => {
    const { location } = await open();
    act(() => {
      pressTab(tabOf('AI 분류'));
      pressTab(tabOf('AI 에이전트'));
    });
    expectOriginal(location);
  });

  it('전환이 끝나기 전에 화살표 키로 돌아와도 원래 탭에 남는다', async () => {
    const { location } = await open();
    const other = tabOf('AI 분류');
    await act(async () => {
      pressTab(other);
      tapKey(other, 'ArrowLeft');
      await sleep(0);
    });
    expect(tabOf('AI 에이전트')).toHaveFocus();
    expectOriginal(location);
  });

  it('한 번 누름에 이력은 쌓이지 않고, 선택된 탭을 다시 눌러도 그대로다', async () => {
    const { location } = await open();
    const before = window.history.length;
    act(() => pressTab(tabOf('AI 분류')));
    expect(location()).toBe('/admin/settings?tab=ai-classify');
    expect(window.history.length).toBe(before);
    act(() => pressTab(tabOf('AI 분류')));
    expect(location()).toBe('/admin/settings?tab=ai-classify');
    expect(window.history.length).toBe(before);
  });

  it('다른 쿼리 키를 남긴다', async () => {
    const { location } = renderSettings({ path: '/admin/settings?tab=general&x=1' });
    await screen.findByRole('tab', { name: 'AI 에이전트' }, LOAD);
    act(() => pressTab(tabOf('AI 에이전트')));
    expect(location()).toBe('/admin/settings?x=1');
  });

  it('다른 화면으로 떠나는 중에 기본 탭을 누르면 이 화면에 남는다', async () => {
    const { location } = await open();
    act(() => pressTab(tabOf('AI 분류')));
    act(() => {
      // 지연 로딩 화면으로 가는 동안 — 주소는 이미 다음 화면이고 이 화면이 아직 보인다
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('AI 에이전트'));
    });
    expectOriginal(location);
  });
});
