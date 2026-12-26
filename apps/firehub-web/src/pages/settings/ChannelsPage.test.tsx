/**
 * 알림 채널 설정 화면 E2E → vitest 이전 (WD-1440 Task 6) — `e2e/pages/settings/channels-page.spec.ts` 와
 * `oauth-connect-result.spec.ts`(WD-405) 의 시험 가운데 happy-dom + MSW 로 재현할 수 있는 계약을 옮긴 파일.
 *
 * 판정 규칙(CLAUDE.md 「테스트 종류 판정」): 「happy-dom 에서 이 단언이 거짓 통과하거나 잴 수 없는가」.
 *  - 옮긴 것: 카드·배지·버튼·안내 문구, 권한(notification:admin)별 Slack 분기, 선호 PATCH payload·토스트,
 *    요청 중 aria-busy·스피너·중복 클릭 무시, 재조회 실패 안내, 연결 해제 대화상자, 테스트 발송, auth-url 400,
 *    Slack 회원 ID 연동(정규화·형식 검증·4xx), OAuth 동의 창 10분 기다림(닫힘·시간 지남·늦은 결과)·BroadcastChannel 결과 안내(WD-2033).
 *  - E2E 에 남긴 것: 호버 툴팁·Space 키(@input), 28px 타이포·스켈레톤 높이·아이콘 배경색·스피너 자리·고대비 색(@layout),
 *    실제 팝업 창 열림·닫힘(@platform), 화면 대표 흐름(@wiring).
 *
 * 시간: 기다림 시험은 화면을 올리기 전에 가짜 시계(타이머·Date)를 켜고 앞으로 민다. 실제 시간만큼도 저절로 흐르게(shouldAdvanceTime) 두어
 * MSW 응답·user-event·waitFor 가 멈추지 않는다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChannelSetting } from '@/api/channels';
import { server } from '@/test/msw/server';

import {
  API,
  captureRequests,
  channelSettingsHandler,
  createGate,
  errorResponse,
  expectNoRequest,
  expectQueriesSettled,
  fill,
  findToast,
  MOCK_CHANNEL_SETTINGS,
  renderCommon,
  sleep,
} from '../commonTest.test-helpers';
import ChannelsPage from './ChannelsPage';

const PREF_PATH = '/channels/settings/EMAIL/preference';
const NOTICE = '최신 채널 설정을 불러오지 못했습니다.';
const RESULT_CHANNEL = 'firehub-oauth';
/** 정지·제거된 소속의 요청을 서버가 거절할 때의 문구(WD-2031) */
const NOT_ACTIVE_MESSAGE =
  '이 워크스페이스를 이용할 수 없는 상태라 이 작업을 할 수 없습니다. 워크스페이스 관리자나 운영자에게 문의하세요.';

afterEach(() => {
  vi.restoreAllMocks();
});

/** 한 채널만 바꾼 목록 */
function withChannel(channel: ChannelSetting['channel'], patch: Partial<ChannelSetting>): ChannelSetting[] {
  return MOCK_CHANNEL_SETTINGS.map((s) => (s.channel === channel ? { ...s, ...patch } : s));
}

/** 제목(라벨)이 같은 카드 — 같은 글자가 displayAddress 등에 또 나올 수 있어 카드 제목으로 찾는다 */
function cardOf(label: string): HTMLElement {
  const title = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="card-title"]')).find(
    (el) => el.textContent === label,
  );
  const card = title?.closest<HTMLElement>('[data-slot="card"]');
  if (!card) throw new Error(`${label} 카드를 찾지 못했다`);
  return card;
}

/** 채널 활성화 스위치 */
const switchOf = (label: string) => screen.getByRole('switch', { name: `${label} 채널 활성화` });

/** 재조회 실패 안내 배너(role=status) — 없으면 undefined */
const notice = () => screen.queryAllByRole('status').find((el) => el.textContent?.includes(NOTICE));

type SettingsRead = Parameters<typeof channelSettingsHandler>[0];

/**
 * 화면을 올리고 카드가 그려지고 권한 조회까지 끝날 때까지 기다린다 — 「없음」 단언이 로딩 전 숨김이 아님을 보장한다.
 * @param opts.settings 목록 또는 호출마다 응답을 정하는 함수(기본 MOCK_CHANNEL_SETTINGS)
 */
async function openChannels(
  opts: { settings?: ChannelSetting[] | SettingsRead; permissions?: string[]; handlers?: RequestHandler[] } = {},
) {
  const { settings = MOCK_CHANNEL_SETTINGS, permissions, handlers = [] } = opts;
  const read: SettingsRead = typeof settings === 'function' ? settings : () => settings;
  const view = renderCommon(<ChannelsPage />, {
    path: '/settings/channels',
    handlers: [...handlers, channelSettingsHandler(read)],
    permissions,
  });
  await waitFor(() => expect(document.querySelector('[data-slot="card-title"]')).not.toBeNull());
  await expectQueriesSettled(view.queryClient);
  return view;
}

/** 선호 PATCH 를 붙잡는 핸들러 — respond 가 없으면 곧바로 204 */
function prefPatch(respond?: () => Promise<Response> | Response) {
  return captureRequests('patch', PREF_PATH, respond ?? (() => new Response(null, { status: 204 })));
}

/** 가짜 팝업 — 버튼이 보낸 주소·opener 를 확인할 수 있게 그대로 돌려준다 */
function stubPopup() {
  const popup = { closed: false, opener: {}, location: { href: '' }, close: vi.fn() };
  vi.spyOn(window, 'open').mockImplementation(() => popup as unknown as Window);
  return popup;
}

/** 콜백 페이지가 보내는 것과 같은 결과 알림을 보낸다(같은 출처의 다른 BroadcastChannel 인스턴스) */
function broadcastResult(channel: string, result: string) {
  const bc = new BroadcastChannel(RESULT_CHANNEL);
  bc.postMessage({ channel, result });
  bc.close();
}

describe('채널 설정 — 카드 렌더링', () => {
  it('페이지 진입 시 4개 채널 카드가 표시된다', async () => {
    await openChannels();

    expect(screen.getByRole('heading', { name: '알림 채널 설정' })).toBeInTheDocument();
    for (const label of ['앱 알림', '이메일', '카카오 알림톡', 'Slack']) {
      expect(screen.getByText(label, { exact: true })).toBeInTheDocument();
    }
  });

  it('KAKAO 미연결 상태 — 「연동하기」 버튼이 표시된다', async () => {
    await openChannels();
    expect(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연동하기' })).toBeInTheDocument();
  });

  it('KAKAO 연결됨 상태 — 「연결 해제」 버튼이 표시된다', async () => {
    await openChannels({ settings: withChannel('KAKAO', { connected: true, enabled: true }) });
    expect(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연결 해제' })).toBeInTheDocument();
  });

  it('CHAT 토글은 비활성화(disabled) 상태다', async () => {
    await openChannels();
    expect(switchOf('앱 알림')).toBeDisabled();
  });

  it('EMAIL displayAddress 가 카드에 표시된다', async () => {
    await openChannels();
    expect(within(cardOf('이메일')).getByText('test@example.com')).toBeInTheDocument();
  });
});

describe('채널 설정 — 선호 토글', () => {
  it('EMAIL 토글 OFF → PATCH 경로·payload 와 비활성화 토스트', async () => {
    const patch = prefPatch();
    const { user } = await openChannels({ handlers: [patch.handler] });

    expect(switchOf('이메일')).toBeChecked();
    await user.click(switchOf('이메일'));

    await waitFor(() => expect(patch.calls).toHaveLength(1));
    expect(patch.calls[0].url.pathname).toBe(`${API}${PREF_PATH}`);
    expect(patch.calls[0].body).toEqual({ enabled: false });
    await findToast('이메일 채널이 비활성화되었습니다.');
  });

  it('EMAIL 토글 ON 성공 → 활성화 토스트 (refs #36)', async () => {
    const patch = prefPatch();
    const { user } = await openChannels({ settings: withChannel('EMAIL', { enabled: false }), handlers: [patch.handler] });

    expect(switchOf('이메일')).not.toBeChecked();
    await user.click(switchOf('이메일'));

    await waitFor(() => expect(patch.calls).toHaveLength(1));
    expect(patch.calls[0].body).toEqual({ enabled: true });
    await findToast('이메일 채널이 활성화되었습니다.');
  });

  it('403 거절 — 토스트에 서버 문구를 보이고 스위치는 원래 값이다 (WD-2031)', async () => {
    const patch = prefPatch(() => errorResponse(403, NOT_ACTIVE_MESSAGE));
    const { user } = await openChannels({ handlers: [patch.handler] });

    await user.click(switchOf('이메일'));

    await findToast(NOT_ACTIVE_MESSAGE);
    await waitFor(() => expect(switchOf('이메일')).not.toHaveAttribute('aria-busy'));
    expect(switchOf('이메일')).toBeChecked();
  });

  it('요청이 500 으로 끝나면 원래 상태로 돌아오고 aria-busy 가 사라지며 실패 토스트가 뜬다', async () => {
    const gate = createGate();
    const patch = prefPatch(async () => {
      await gate.promise;
      // 서버 문구가 없는 실패 — 고정 토스트를 보인다
      return new Response(null, { status: 500 });
    });
    const { user } = await openChannels({ handlers: [patch.handler] });

    await user.click(switchOf('이메일'));
    await waitFor(() => expect(switchOf('이메일')).toHaveAttribute('aria-busy', 'true'));
    expect(switchOf('이메일')).toHaveAttribute('data-state', 'unchecked');
    gate.release();

    await waitFor(() => expect(switchOf('이메일')).not.toHaveAttribute('aria-busy'));
    // 실패하면 서버 값(켜짐)으로 돌아온다
    expect(switchOf('이메일')).toBeChecked();
    await findToast('채널 설정 변경에 실패했습니다.');
  });
});

describe('채널 설정 — 요청 중 busy (WD-1150·WD-1169)', () => {
  it('요청 중 클릭을 더 해도 요청은 1회, disabled 없이 aria-busy·aria-disabled', async () => {
    const gate = createGate();
    const patch = prefPatch(async () => {
      await gate.promise;
      return new Response(null, { status: 204 });
    });
    let settings = MOCK_CHANNEL_SETTINGS;
    const { user } = await openChannels({ settings: () => settings, handlers: [patch.handler] });

    await user.click(switchOf('이메일'));
    await waitFor(() => expect(switchOf('이메일')).toHaveAttribute('aria-busy', 'true'));
    const sw = switchOf('이메일');
    // 요청 중에는 요청한 값(꺼짐)을 바로 보이고, 보조기기에는 aria-disabled 로 토글이 무시됨을 알린다
    expect(sw).toHaveAttribute('data-state', 'unchecked');
    expect(sw).toHaveAttribute('aria-disabled', 'true');
    // 진짜 비활성이 아니므로 disabled 속성이 없다
    expect(sw).not.toHaveAttribute('disabled');

    await user.click(sw);
    await expectNoRequest(patch.calls, 300, { from: 1 });

    // 성공 후 재조회가 새 값(꺼짐)을 돌려주게 한 뒤 푼다
    settings = withChannel('EMAIL', { enabled: false });
    gate.release();
    await waitFor(() => expect(sw).not.toHaveAttribute('aria-busy'));
    expect(sw).not.toHaveAttribute('aria-disabled');
    expect(sw).toHaveAttribute('data-state', 'unchecked');
  });

  it('요청 중에는 스위치 옆에 스피너가 보이고(aria-hidden) 끝나면 사라진다', async () => {
    const gate = createGate();
    const patch = prefPatch(async () => {
      await gate.promise;
      return new Response(null, { status: 204 });
    });
    const { user } = await openChannels({ handlers: [patch.handler] });

    expect(screen.queryByTestId('channel-switch-pending-EMAIL')).toBeNull();
    await user.click(switchOf('이메일'));
    const spinner = await screen.findByTestId('channel-switch-pending-EMAIL');
    // 장식이므로 보조기기에는 숨긴다(상태는 스위치의 aria-busy 가 알린다)
    expect(spinner).toHaveAttribute('aria-hidden', 'true');
    gate.release();
    await waitFor(() => expect(screen.queryByTestId('channel-switch-pending-EMAIL')).toBeNull());
  });

  it('PATCH 성공에서 잠김이 풀리고 재조회가 붙잡혀도 요청한 값을 유지하며, 재조회가 500 이어도 새 값·토스트와 일치한다', async () => {
    const patch = prefPatch();
    const refetchGate = createGate();
    let holdRefetch = false;
    let getCalls = 0;
    const { user } = await openChannels({
      settings: async () => {
        getCalls += 1;
        if (!holdRefetch) return MOCK_CHANNEL_SETTINGS;
        await refetchGate.promise;
        return errorResponse(500, '서버 오류');
      },
      handlers: [patch.handler],
    });
    expect(getCalls).toBe(1);
    holdRefetch = true;

    // 클릭 전부터 data-state 변화를 모두 기록한다 — 옛 값(checked)이 한 번이라도 비치면 잡아내기 위함
    const states: string[] = [];
    const observer = new MutationObserver(() => states.push(switchOf('이메일').getAttribute('data-state') ?? ''));
    observer.observe(switchOf('이메일'), { attributes: true, attributeFilter: ['data-state'] });
    try {
      await user.click(switchOf('이메일'));
      await waitFor(() => expect(getCalls).toBeGreaterThanOrEqual(2));
      // 재조회를 놓기 전 — 잠김은 PATCH 성공에서 풀리고, 캐시 선반영으로 요청한 값(꺼짐)과 토스트가 보인다
      await waitFor(() => expect(switchOf('이메일')).not.toHaveAttribute('aria-busy'));
      expect(switchOf('이메일')).not.toHaveAttribute('aria-disabled');
      expect(switchOf('이메일')).toHaveAttribute('data-state', 'unchecked');
      await findToast('이메일 채널이 비활성화되었습니다.');

      refetchGate.release();
      // 재조회가 실패로 끝나면 서버와 다를 수 있다는 가벼운 안내가 뜬다
      await waitFor(() => expect(notice()).toBeDefined());
      // 재조회가 실패로 끝난 뒤에도 새 값이 유지되고, 카드는 맞게 보이므로 빨간 오류 배너로 가리지 않는다
      expect(switchOf('이메일')).toHaveAttribute('data-state', 'unchecked');
      expect(screen.queryByText('채널 설정을 불러오는 데 실패했습니다.', { exact: false })).toBeNull();
      expect(states, '재조회 전후로 옛 값(checked)으로 깜빡였다 (WD-1150)').not.toContain('checked');
    } finally {
      observer.disconnect();
    }
  });

  it('재조회가 계속 실패하는 중 다시 토글이 성공해도, 다음 재조회가 끝나기 전에 안내가 사라지지 않는다 (WD-1169 리뷰 후속)', async () => {
    const patch = prefPatch();
    const gate = createGate();
    let phase: 'first' | 'fail' | 'held' = 'first';
    let getCalls = 0;
    const { user } = await openChannels({
      settings: async () => {
        getCalls += 1;
        if (phase === 'first') return MOCK_CHANNEL_SETTINGS;
        if (phase === 'held') await gate.promise;
        // 실제 응답처럼 약간의 지연 — 즉시 끝나면 fetching→idle 전환이 한 번에 합쳐져 화면이 「조회 중」을 보지 못한다
        await sleep(30);
        return errorResponse(500, '서버 오류');
      },
      handlers: [patch.handler],
    });
    // 첫 조회 뒤로는 재조회가 늘 500 — 첫 토글 뒤 안내가 뜬다
    phase = 'fail';
    await user.click(switchOf('이메일'));
    await waitFor(() => expect(switchOf('이메일')).toHaveAttribute('data-state', 'unchecked'));
    await waitFor(() => expect(notice()).toBeDefined());

    // 다시 토글이 성공하면 캐시에 새 값을 쓴다. 그 뒤 재조회를 붙잡아, 결과가 오기 전에도 안내가 남는지 본다 —
    // 캐시 쓰기는 서버에서 받아 온 것이 아니라 안내를 지울 근거가 아니다
    phase = 'held';
    const before = getCalls;
    await user.click(switchOf('이메일'));
    await waitFor(() => expect(switchOf('이메일')).toHaveAttribute('data-state', 'checked'));
    await findToast('이메일 채널이 활성화되었습니다.');
    await waitFor(() => expect(getCalls).toBeGreaterThan(before));
    // 붙잡힌 동안 안내가 사라졌다면 다시 뜰 길이 없으므로 흘려 보낸 뒤에도 그대로여야 한다
    await sleep(300);
    expect(notice()).toBeDefined();

    // 붙잡은 재조회도 500 으로 끝나면 안내는 그대로다 — 조회가 끝나 「다시 불러오기」가 다시 눌릴 수 있게 된 뒤 본다
    gate.release();
    await waitFor(() => expect(within(notice() as HTMLElement).getByRole('button', { name: '다시 불러오기' })).toBeEnabled());
    expect(notice()).toBeDefined();
    expect(switchOf('이메일')).toHaveAttribute('data-state', 'checked');
  });

  it('성공 직후 다시 토글하면 두 번째 PATCH 가 나간다 — 재조회가 끝나기 전에도 (WD-1169)', async () => {
    const patch = prefPatch();
    const gate = createGate();
    let holdRefetch = false;
    let getCalls = 0;
    const { user, queryClient } = await openChannels({
      settings: async () => {
        getCalls += 1;
        if (holdRefetch) await gate.promise;
        return MOCK_CHANNEL_SETTINGS;
      },
      handlers: [patch.handler],
    });
    // 재조회는 붙잡아 둔다 — 재조회가 끝나기 전에도 다시 토글할 수 있어야 한다
    holdRefetch = true;

    await user.click(switchOf('이메일'));
    await waitFor(() => expect(getCalls).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(switchOf('이메일')).not.toHaveAttribute('aria-busy'));
    await user.click(switchOf('이메일'));

    await waitFor(() => expect(patch.calls).toHaveLength(2));
    expect(patch.calls.map((c) => c.body)).toEqual([{ enabled: false }, { enabled: true }]);
    // 붙잡은 재조회를 풀고 정리될 때까지 기다린다 — 끝난 뒤에는 서버 값(켜짐)이다
    gate.release();
    await expectQueriesSettled(queryClient);
    await waitFor(() => expect(switchOf('이메일')).toBeChecked());
    expect(switchOf('이메일')).not.toHaveAttribute('aria-busy');
  });
});

describe('채널 설정 — Slack 권한(WD-433)', () => {
  it('SLACK needsReauth + notification:admin — 「재연결」 버튼과 「재인증 필요」 배지', async () => {
    await openChannels({ permissions: ['notification:admin'] });
    const slack = cardOf('Slack');
    expect(await within(slack).findByRole('button', { name: '재연결' })).toBeInTheDocument();
    expect(within(slack).getByText('재인증 필요')).toBeInTheDocument();
  });

  it('SLACK 재연결 — notification:admin 이 없으면 버튼 대신 관리자 안내가 보인다', async () => {
    await openChannels();
    const slack = cardOf('Slack');
    expect(within(slack).getByText('재인증 필요')).toBeInTheDocument();
    expect(
      within(slack).getByText('Slack 워크스페이스 재연결은 관리자만 할 수 있습니다. 관리자에게 요청하세요.'),
    ).toBeInTheDocument();
    expect(within(slack).queryByRole('button', { name: '재연결' })).toBeNull();
    // 카카오 개인 연동은 권한과 무관하게 그대로다
    expect(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연동하기' })).toBeInTheDocument();
  });

  it('SLACK 미설치 — notification:admin 이 없으면 「연동」 안내, 있으면 「연동하기」 버튼', async () => {
    const notInstalled = withChannel('SLACK', { connected: false, needsReauth: false, workspaceId: null });
    const first = await openChannels({ settings: notInstalled });
    let slack = cardOf('Slack');
    expect(
      within(slack).getByText('Slack 워크스페이스 연동은 관리자만 할 수 있습니다. 관리자에게 요청하세요.'),
    ).toBeInTheDocument();
    expect(within(slack).queryByRole('button', { name: '연동하기' })).toBeNull();
    first.unmount();

    // 권한이 생기면(관리자) 같은 상태에서 버튼이 보인다
    await openChannels({ settings: notInstalled, permissions: ['notification:admin'] });
    slack = cardOf('Slack');
    expect(await within(slack).findByRole('button', { name: '연동하기' })).toBeInTheDocument();
    expect(within(slack).queryByText('관리자만 할 수 있습니다', { exact: false })).toBeNull();
  });

  it('SLACK 연결 해제 뒤 — 일반 사용자는 회원 ID 연동만, 관리자는 재연결 버튼과 연동 칸이 함께 (WD-2017)', async () => {
    const revoked = withChannel('SLACK', { connected: false, needsReauth: true, workspaceId: 5 });
    const { unmount } = await openChannels({ settings: revoked });

    let slack = cardOf('Slack');
    expect(within(slack).getByText('Slack 회원 ID 연동')).toBeInTheDocument();
    expect(within(slack).queryByRole('button', { name: '재연결' })).toBeNull();
    expect(within(slack).queryByText('관리자만 할 수 있습니다', { exact: false })).toBeNull();
    unmount();

    // 관리자는 재연결(워크스페이스 OAuth)과 자기 계정 연동 칸을 함께 본다
    await openChannels({ settings: revoked, permissions: ['notification:admin'] });
    slack = cardOf('Slack');
    expect(await within(slack).findByRole('button', { name: '재연결' })).toBeInTheDocument();
    expect(within(slack).getByText('Slack 회원 ID 연동')).toBeInTheDocument();
    // 재연결 OAuth 를 마쳐도 서버는 같은 상태를 돌려주므로 회원 ID 입력이 없으면 다시 붙을 수 없다(WD-2035)
    expect(within(slack).getByLabelText('Slack 회원 ID')).toBeInTheDocument();
  });
});

describe('채널 설정 — 연결 해제', () => {
  const kakaoConnected = withChannel('KAKAO', { connected: true, needsReauth: false, enabled: true });

  it('연결 해제 확인 버튼은 destructive, 취소는 outline 이다 (WD-13)', async () => {
    const { user } = await openChannels({ settings: kakaoConnected });

    await user.click(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연결 해제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '연결 해제' })).toHaveAttribute('data-variant', 'destructive');
    expect(within(dialog).getByRole('button', { name: '취소' })).toHaveAttribute('data-variant', 'outline');
  });

  it('연결 해제 403 거절 — 토스트에 서버 문구를 보인다 (WD-2031)', async () => {
    const denied = '비활성화된 계정입니다.';
    const del = captureRequests('delete', '/channels/settings/KAKAO', () => errorResponse(403, denied));
    const { user } = await openChannels({ settings: kakaoConnected, handlers: [del.handler] });

    await user.click(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연결 해제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '연결 해제' }));

    await findToast(denied);
  });

  it('연결 해제 성공 뒤 재조회가 500 이면 「최신이 아닐 수 있음」 안내가 뜨고, 다시 불러오기로 맞춰진다 (WD-1169 리뷰)', async () => {
    const del = captureRequests('delete', '/channels/settings/KAKAO', () => new Response(null, { status: 204 }));
    let mode: 'connected' | 'fail' | 'disconnected' = 'connected';
    const { user } = await openChannels({
      settings: async () => {
        // 재조회는 실제 응답처럼 약간의 지연 — 즉시 끝나면 fetching→idle 전환이 한 번에 합쳐져 화면이 「조회 중」을 보지 못한다
        if (mode !== 'connected') await sleep(30);
        if (mode === 'fail') return errorResponse(500, '서버 오류');
        return mode === 'connected' ? kakaoConnected : MOCK_CHANNEL_SETTINGS;
      },
      handlers: [del.handler],
    });
    // 첫 조회는 끝났으므로 연결 해제 뒤 재조회만 500 으로 실패시킨다
    mode = 'fail';
    await user.click(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연결 해제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '연결 해제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    await findToast('카카오 알림톡 연결이 해제되었습니다.');
    // 연결 해제는 재조회로만 카드가 바뀌므로 카드는 옛 「연결됨」 그대로다 — 토스트와 어긋남을 안내로 알린다
    await waitFor(() => expect(notice()).toBeDefined());
    // 보여 줄 카드가 있으므로 카드를 가리는 빨간 오류 배너는 아니다
    expect(screen.queryByText('채널 설정을 불러오는 데 실패했습니다.', { exact: false })).toBeNull();

    // 서버가 다시 응답하면 「다시 불러오기」로 실제 상태(미연결)에 맞춰지고 안내가 사라진다
    mode = 'disconnected';
    await user.click(within(notice() as HTMLElement).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(notice()).toBeUndefined());
    expect(within(cardOf('카카오 알림톡')).queryByRole('button', { name: '연결 해제' })).toBeNull();
  });
});

describe('채널 설정 — 테스트 발송', () => {
  it('CHAT 카드에는 「테스트 발송」 버튼이 없다 (#85)', async () => {
    await openChannels();
    expect(within(cardOf('앱 알림')).queryByRole('button', { name: '테스트 발송' })).toBeNull();
  });

  it('EMAIL 연결됨 — 「테스트 발송」 버튼이 활성 상태다 (#85)', async () => {
    await openChannels();
    expect(within(cardOf('이메일')).getByRole('button', { name: '테스트 발송' })).toBeEnabled();
  });

  it('KAKAO 미연결·SLACK 재인증 필요 — 「테스트 발송」 버튼은 disabled (#85)', async () => {
    await openChannels();
    expect(within(cardOf('카카오 알림톡')).getByRole('button', { name: '테스트 발송' })).toBeDisabled();
    expect(within(cardOf('Slack')).getByRole('button', { name: '테스트 발송' })).toBeDisabled();
  });

  it('SLACK 연결됨 + 비활성화(enabled: false) — 「테스트 발송」 버튼은 disabled (#538)', async () => {
    await openChannels({ settings: withChannel('SLACK', { connected: true, needsReauth: false, enabled: false }) });
    expect(within(cardOf('Slack')).getByRole('button', { name: '테스트 발송' })).toBeDisabled();
  });

  it('EMAIL 이메일 채널 미연결 — 스위치가 disabled 다 (#16, 툴팁 호버는 E2E)', async () => {
    await openChannels({ settings: withChannel('EMAIL', { connected: false, enabled: false }) });
    expect(switchOf('이메일')).toBeDisabled();
  });

  it('EMAIL 테스트 발송 클릭 → POST /channels/settings/EMAIL/test 호출 + 성공 토스트 (#85)', async () => {
    const post = captureRequests('post', '/channels/settings/EMAIL/test', () => ({
      success: true,
      message: '테스트 메시지가 발송되었습니다.',
    }));
    const { user } = await openChannels({ handlers: [post.handler] });

    await user.click(within(cardOf('이메일')).getByRole('button', { name: '테스트 발송' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].url.pathname).toBe(`${API}/channels/settings/EMAIL/test`);
    await findToast('이메일 테스트 발송 성공');
  });

  it('EMAIL 테스트 발송 — 백엔드 success=false → 실패 토스트 (#85)', async () => {
    const post = captureRequests('post', '/channels/settings/EMAIL/test', () => ({
      success: false,
      message: 'SMTP 호스트 미설정',
    }));
    const { user } = await openChannels({ handlers: [post.handler] });

    await user.click(within(cardOf('이메일')).getByRole('button', { name: '테스트 발송' }));

    await findToast(/테스트 발송 실패.*SMTP 호스트 미설정/);
  });

  it('EMAIL 테스트 발송 403 거절 — 토스트에 서버 문구를 보인다 (WD-2031)', async () => {
    const post = captureRequests('post', '/channels/settings/EMAIL/test', () => errorResponse(403, NOT_ACTIVE_MESSAGE));
    const { user } = await openChannels({ handlers: [post.handler] });

    await user.click(within(cardOf('이메일')).getByRole('button', { name: '테스트 발송' }));

    await findToast(NOT_ACTIVE_MESSAGE);
  });

  it('EMAIL 테스트 발송 — 서버 문구 없는 실패는 고정 토스트 (WD-2031)', async () => {
    const post = captureRequests('post', '/channels/settings/EMAIL/test', () => new Response(null, { status: 500 }));
    const { user } = await openChannels({ handlers: [post.handler] });

    await user.click(within(cardOf('이메일')).getByRole('button', { name: '테스트 발송' }));

    await findToast('테스트 발송에 실패했습니다.');
  });
});

describe('채널 설정 — 카카오 연결 만료 (WD-2024)', () => {
  /** 만료 안내 문장 — 화면과 글자 그대로 같아야 한다 */
  const EXPIRED_NOTICE = '카카오 연결이 만료되었습니다. 재연결해야 알림을 다시 받을 수 있습니다.';
  const EXPIRED = withChannel('KAKAO', { connected: false, needsReauth: true, enabled: true });

  it('만료 — 「재인증 필요」 배지·안내 문장·「재연결」 버튼, 테스트 발송은 disabled', async () => {
    await openChannels({ settings: EXPIRED });
    const kakao = within(cardOf('카카오 알림톡'));

    expect(kakao.getByText('재인증 필요')).toBeInTheDocument();
    expect(kakao.getByText(EXPIRED_NOTICE)).toBeInTheDocument();
    expect(kakao.getByRole('button', { name: '재연결' })).toBeInTheDocument();
    expect(kakao.queryByText('미연결')).toBeNull();
    expect(kakao.getByRole('button', { name: '테스트 발송' })).toBeDisabled();
  });

  it('만료 — 「연결 해제」를 누르면 DELETE 요청 뒤 「미연결」이 된다', async () => {
    let settings = EXPIRED;
    // 서버는 해제한 연결을 REVOKED 로 두어 needsReauth 없이 돌려준다
    const del = captureRequests('delete', '/channels/settings/KAKAO', () => {
      settings = withChannel('KAKAO', { connected: false, needsReauth: false });
      return new Response(null, { status: 204 });
    });
    const { user } = await openChannels({ settings: () => settings, handlers: [del.handler] });

    await user.click(within(cardOf('카카오 알림톡')).getByRole('button', { name: '연결 해제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '연결 해제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    await waitFor(() => expect(within(cardOf('카카오 알림톡')).getByText('미연결')).toBeInTheDocument());
    expect(within(cardOf('카카오 알림톡')).queryByText(EXPIRED_NOTICE)).toBeNull();
  });

  it('연결한 적 없음 — 「미연결」·「연동하기」, 만료 안내 없음', async () => {
    await openChannels();
    const kakao = within(cardOf('카카오 알림톡'));

    expect(kakao.getByText('미연결')).toBeInTheDocument();
    expect(kakao.getByRole('button', { name: '연동하기' })).toBeInTheDocument();
    expect(kakao.queryByText(EXPIRED_NOTICE)).toBeNull();
  });

  it('SLACK 미연결 + needsReauth 는 배지가 「미연결」 그대로다', async () => {
    await openChannels({ settings: withChannel('SLACK', { connected: false, needsReauth: true, workspaceId: 5 }) });
    const slack = within(cardOf('Slack'));

    expect(slack.getByText('미연결')).toBeInTheDocument();
    expect(slack.queryByText('재인증 필요')).toBeNull();
    expect(slack.queryByText(EXPIRED_NOTICE)).toBeNull();
    expect(slack.queryByRole('button', { name: '연결 해제' })).toBeNull();
    // 스스로 해제한 카드에는 워크스페이스 끊김 띠가 뜨지 않는다(WD-2035)
    expect(slack.queryByText(/Slack 워크스페이스 연결이 끊겼습니다/)).toBeNull();
  });

  it('테스트 발송 뒤 설정을 다시 읽어 만료가 보인다', async () => {
    let settings = withChannel('KAKAO', { connected: true, needsReauth: false, enabled: true });
    // 서버는 발송하다 만료를 알게 되면 연결 상태를 바꾼 뒤 success=false 로 답한다
    const post = captureRequests('post', '/channels/settings/KAKAO/test', () => {
      settings = EXPIRED;
      return { success: false, message: '카카오 연결이 만료되었습니다' };
    });
    const { user } = await openChannels({ settings: () => settings, handlers: [post.handler] });
    expect(within(cardOf('카카오 알림톡')).getByText('연결됨')).toBeInTheDocument();

    await user.click(within(cardOf('카카오 알림톡')).getByRole('button', { name: '테스트 발송' }));

    await findToast(/테스트 발송 실패/);
    await waitFor(() => expect(within(cardOf('카카오 알림톡')).getByText('재인증 필요')).toBeInTheDocument());
  });
});

describe('채널 설정 — Slack 워크스페이스 끊김 (WD-2035)', () => {
  const ADMIN_NOTICE =
    'Slack 워크스페이스 연결이 끊겼습니다. 재연결하면 연동한 모든 사용자가 알림을 다시 받습니다.';
  const MEMBER_NOTICE = 'Slack 워크스페이스 연결이 끊겼습니다. 관리자가 재연결하면 알림을 다시 받습니다.';
  const MEMBER_HELP = 'Slack 워크스페이스 재연결은 관리자만 할 수 있습니다. 관리자에게 요청하세요.';
  /** 연동한 워크스페이스의 봇 토큰이 폐기된 상태 — 연결은 남아 있고 재인증이 필요하다 */
  const REVOKED = withChannel('SLACK', { connected: true, needsReauth: true, enabled: true, workspaceId: 5 });
  const ADMIN = ['notification:admin'];

  it('관리자 — 「재인증 필요」·관리자 안내·「재연결」·「연결 해제」, 테스트 발송은 disabled', async () => {
    await openChannels({ settings: REVOKED, permissions: ADMIN });
    const slack = within(cardOf('Slack'));

    expect(await slack.findByText(ADMIN_NOTICE)).toBeInTheDocument();
    expect(slack.getByText('재인증 필요')).toBeInTheDocument();
    expect(slack.getByRole('button', { name: '재연결' })).toBeInTheDocument();
    expect(slack.getByRole('button', { name: '연결 해제' })).toBeInTheDocument();
    expect(slack.getByRole('button', { name: '테스트 발송' })).toBeDisabled();
    expect(slack.queryByText(MEMBER_NOTICE)).toBeNull();
  });

  it('멤버 — 멤버 안내·관리자 요청 문장·「연결 해제」, 「재연결」 버튼은 없다', async () => {
    await openChannels({ settings: REVOKED });
    const slack = within(cardOf('Slack'));

    expect(slack.getByText(MEMBER_NOTICE)).toBeInTheDocument();
    expect(slack.getByText(MEMBER_HELP)).toBeInTheDocument();
    expect(slack.getByRole('button', { name: '연결 해제' })).toBeInTheDocument();
    expect(slack.queryByRole('button', { name: '재연결' })).toBeNull();
    expect(slack.queryByText(ADMIN_NOTICE)).toBeNull();
  });

  it('「연결 해제」를 누르면 DELETE 요청 뒤 「미연결」이 되고 안내가 사라진다', async () => {
    let settings = REVOKED;
    const del = captureRequests('delete', '/channels/settings/SLACK', () => {
      settings = withChannel('SLACK', { connected: false, needsReauth: true, workspaceId: null });
      return new Response(null, { status: 204 });
    });
    const { user } = await openChannels({ settings: () => settings, handlers: [del.handler] });

    await user.click(within(cardOf('Slack')).getByRole('button', { name: '연결 해제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '연결 해제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    await waitFor(() => expect(within(cardOf('Slack')).getByText('미연결')).toBeInTheDocument());
    expect(within(cardOf('Slack')).queryByText(MEMBER_NOTICE)).toBeNull();
  });

  it('끊긴 카드에서 관리자가 해제하고 재연결까지 마치면 회원 ID 칸으로 다시 연동할 수 있다', async () => {
    let settings = REVOKED;
    const del = captureRequests('delete', '/channels/settings/SLACK', () => {
      settings = withChannel('SLACK', { connected: false, needsReauth: true, workspaceId: null });
      return new Response(null, { status: 204 });
    });
    const { user, queryClient } = await openChannels({
      settings: () => settings,
      permissions: ADMIN,
      handlers: [del.handler],
    });

    await user.click(await within(cardOf('Slack')).findByRole('button', { name: '연결 해제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '연결 해제' }));
    await waitFor(() => expect(within(cardOf('Slack')).getByText('미연결')).toBeInTheDocument());

    // 재연결 OAuth 를 마친 뒤의 서버 응답 — 내 연결은 해제된 그대로이고 활성 워크스페이스 ID 만 온다
    settings = withChannel('SLACK', { connected: false, needsReauth: true, workspaceId: 5 });
    await queryClient.invalidateQueries();

    expect(await within(cardOf('Slack')).findByLabelText('Slack 회원 ID')).toBeInTheDocument();
    expect(within(cardOf('Slack')).getByRole('button', { name: '재연결' })).toBeInTheDocument();
  });

  it('권한을 읽는 동안에는 끊김 띠를 그리지 않고, 읽고 나면 관리자 띠가 보인다', async () => {
    const gate = createGate();
    let permissionReads = 0;
    renderCommon(<ChannelsPage />, {
      path: '/settings/channels',
      handlers: [
        http.get(`${API}/auth/me/permissions`, async () => {
          permissionReads += 1;
          await gate.promise;
          return HttpResponse.json(ADMIN);
        }),
        channelSettingsHandler(() => REVOKED),
      ],
    });
    // 카드는 그려졌고 권한 응답만 붙잡힌 상태 — 역할별 문장 어느 쪽도 먼저 보이지 않는다
    await waitFor(() => expect(within(cardOf('Slack')).getByText('재인증 필요')).toBeInTheDocument());
    await waitFor(() => expect(permissionReads).toBe(1));
    const slack = within(cardOf('Slack'));
    expect(slack.queryByText(ADMIN_NOTICE)).toBeNull();
    expect(slack.queryByText(MEMBER_NOTICE)).toBeNull();

    gate.release();

    expect(await slack.findByText(ADMIN_NOTICE)).toBeInTheDocument();
  });

  it('테스트 발송이 끊김으로 실패하면 까닭을 토스트로 보이고 카드가 「재인증 필요」가 된다', async () => {
    const reason = 'Slack 워크스페이스 연결이 끊겼습니다. 관리자가 재연결해야 합니다.';
    let settings = withChannel('SLACK', { connected: true, needsReauth: false, enabled: true, workspaceId: 5 });
    const post = captureRequests('post', '/channels/settings/SLACK/test', () => {
      settings = REVOKED;
      return { success: false, message: reason };
    });
    const { user } = await openChannels({ settings: () => settings, handlers: [post.handler] });
    expect(within(cardOf('Slack')).getByText('연결됨')).toBeInTheDocument();

    await user.click(within(cardOf('Slack')).getByRole('button', { name: '테스트 발송' }));

    await findToast(`테스트 발송 실패: ${reason}`);
    await waitFor(() => expect(within(cardOf('Slack')).getByText('재인증 필요')).toBeInTheDocument());
    expect(within(cardOf('Slack')).getByText(MEMBER_NOTICE)).toBeInTheDocument();
  });

  it.each([
    ['관리자', ADMIN],
    ['멤버', []],
  ])('끊긴 뒤 다른 워크스페이스가 활성(%s) — 회원 ID 칸이 보이고 안내는 없다', async (_role, permissions) => {
    await openChannels({
      settings: withChannel('SLACK', { connected: false, needsReauth: false, workspaceId: 9 }),
      permissions,
    });
    const slack = within(cardOf('Slack'));

    expect(slack.getByLabelText('Slack 회원 ID')).toBeInTheDocument();
    expect(slack.queryByText(/Slack 워크스페이스 연결이 끊겼습니다/)).toBeNull();
  });
});

describe('채널 설정 — OAuth 시작(auth-url)', () => {
  it('KAKAO 연동하기 클릭 — auth-url 400 응답 시 서버 메시지 에러 토스트 (refs #129)', async () => {
    const open = vi.spyOn(window, 'open');
    const { user } = await openChannels({
      settings: withChannel('KAKAO', { oauthStartUrl: '/api/v1/oauth/kakao/auth-url' }),
      handlers: [
        http.get(`${API}/oauth/kakao/auth-url`, () =>
          errorResponse(400, '카카오 OAuth 설정이 완료되지 않았습니다. 관리자에게 문의하세요.'),
        ),
      ],
    });

    await user.click(screen.getByRole('button', { name: '연동하기' }));

    await findToast('카카오 OAuth 설정이 완료되지 않았습니다. 관리자에게 문의하세요.');
    // 빈 client_id 로 OAuth 팝업이 열리면 안 된다
    expect(open).not.toHaveBeenCalled();
  });

  it('SLACK 재연결 클릭 — auth-url 400 응답 시 에러 토스트 (refs #129)', async () => {
    const { user } = await openChannels({
      settings: withChannel('SLACK', { oauthStartUrl: '/api/v1/oauth/slack/auth-url' }),
      permissions: ['notification:admin'],
      handlers: [
        http.get(`${API}/oauth/slack/auth-url`, () =>
          errorResponse(400, 'Slack OAuth 설정이 완료되지 않았습니다. 관리자에게 문의하세요.'),
        ),
      ],
    });

    await user.click(await screen.findByRole('button', { name: '재연결' }));

    await findToast('Slack OAuth 설정이 완료되지 않았습니다. 관리자에게 문의하세요.');
  });
});

describe('채널 설정 — Slack 회원 ID 연동 (#234·WD-2017)', () => {
  /** 워크스페이스 설치 완료 + 내 연결 없음 — 연동 칸이 보이는 기본 상태 */
  const INSTALLED_NO_BINDING = withChannel('SLACK', {
    connected: false,
    needsReauth: false,
    enabled: true,
    workspaceId: 1,
    displayAddress: 'Slack',
    oauthStartUrl: '/api/v1/oauth/slack/auth-url',
    slackLink: { needsVerification: false, slackUserId: null, pendingCode: null },
  });
  /** 코드를 보내 놓고 아직 확인하지 않은 상태(새로고침) */
  const PENDING = withChannel('SLACK', {
    ...INSTALLED_NO_BINDING.find((s) => s.channel === 'SLACK'),
    slackLink: {
      needsVerification: false,
      slackUserId: null,
      pendingCode: { slackUserId: 'U0ABCDEF12', expiresAt: '2030-01-01T00:00:00Z' },
    },
  });
  const LINK = '/oauth/slack/link-user';
  const CONFIRM = '/oauth/slack/link-user/confirm';
  const ID_HELP = '회원 ID 위치: Slack 프로필 → 더보기 → 회원 ID 복사';
  const CODE_HELP = 'U0ABCDEF12 의 Slack DM 으로 보낸 6자리 코드 · 10분 동안 유효';

  const sent = () => ({ slackUserId: 'U0ABCDEF12', expiresAt: '2030-01-01T00:00:00Z' });
  const linkOk = () => captureRequests('post', LINK, sent);
  const confirmOk = () => captureRequests('post', CONFIRM, () => new Response(null, { status: 204 }));
  const slack = () => within(cardOf('Slack'));
  const idInput = () => slack().getByLabelText('Slack 회원 ID');
  const codeInput = () => slack().getByLabelText('확인 코드');
  const button = (name: string) => slack().getByRole('button', { name });

  it('ID 단계 — 제목·안내·입력만 보이고 OAuth 버튼은 없으며, 열 때 초점을 옮기지 않는다', async () => {
    await openChannels({ settings: INSTALLED_NO_BINDING });

    expect(slack().getByText('Slack 회원 ID 연동')).toBeInTheDocument();
    expect(slack().getByText(ID_HELP)).toBeInTheDocument();
    // 해제할 연결이 없다 — 본인 확인 전 연결(needsVerification)일 때만 보인다
    expect(slack().queryByRole('button', { name: '연결 해제' })).toBeNull();
    expect(idInput()).toHaveAttribute('placeholder', 'U0123456789');
    expect(button('확인 코드 받기')).toBeDisabled();
    expect(slack().queryByRole('button', { name: '연동하기' })).toBeNull();
    expect(idInput()).not.toHaveFocus();
  });

  it('확인 코드 받기 → 정규화한 payload, 코드 단계로 바뀌고 배지는 「미연결」 그대로, 코드 칸에 초점', async () => {
    const link = linkOk();
    const { user } = await openChannels({ settings: INSTALLED_NO_BINDING, handlers: [link.handler] });

    await fill(user, idInput(), ' u0abcdef12 ');
    await user.click(button('확인 코드 받기'));

    await waitFor(() => expect(link.calls).toHaveLength(1));
    expect(link.calls[0].body).toEqual({ workspaceId: 1, slackUserId: 'U0ABCDEF12' });
    expect(await slack().findByText(CODE_HELP)).toBeInTheDocument();
    expect(codeInput()).toHaveFocus();
    expect(codeInput()).toHaveAttribute('inputmode', 'numeric');
    expect(codeInput()).toHaveAttribute('autocomplete', 'one-time-code');
    expect(slack().getByText('미연결')).toBeInTheDocument();
    expect(button('확인')).toBeDisabled();
  });

  it('붙여넣은 「482 913」 → Enter 로 확인 payload, 토스트·「연결됨」·테스트 발송 활성', async () => {
    let settings = PENDING;
    const confirm = captureRequests('post', CONFIRM, () => {
      settings = withChannel('SLACK', { connected: true, needsReauth: false, enabled: true, workspaceId: 1, slackLink: null });
      return new Response(null, { status: 204 });
    });
    const { user } = await openChannels({ settings: () => settings, handlers: [confirm.handler] });

    await user.click(codeInput());
    await user.paste('482 913');
    expect(codeInput()).toHaveValue('482913');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(confirm.calls).toHaveLength(1));
    expect(confirm.calls[0].body).toEqual({ workspaceId: 1, slackUserId: 'U0ABCDEF12', code: '482913' });
    await findToast('Slack 연동이 완료되었습니다.');
    await waitFor(() => expect(slack().getByText('연결됨')).toBeInTheDocument());
    expect(slack().queryByLabelText('확인 코드')).toBeNull();
    expect(button('테스트 발송')).toBeEnabled();
  });

  it('확인 성공 뒤 재조회가 붙잡혀도 코드 단계가 다시 비치지 않는다', async () => {
    const gate = createGate();
    let held = false;
    const confirm = confirmOk();
    const { user, queryClient } = await openChannels({
      settings: async () => {
        if (held) await gate.promise;
        return held ? withChannel('SLACK', { connected: true, needsReauth: false }) : PENDING;
      },
      handlers: [confirm.handler],
    });
    held = true;

    await fill(user, codeInput(), '482913');
    await user.click(button('확인'));

    await waitFor(() => expect(slack().getByText('연결됨')).toBeInTheDocument());
    expect(slack().queryByLabelText('확인 코드')).toBeNull();
    expect(slack().queryByLabelText('Slack 회원 ID')).toBeNull();
    gate.release();
    await expectQueriesSettled(queryClient);
  });

  it('틀린 코드 — 서버 문구를 입력 칸 아래 alert 로 보이고 토스트는 없다. 새로 입력하면 지운다', async () => {
    const message = '코드가 맞지 않습니다. (남은 횟수 4번)';
    const { user } = await openChannels({
      settings: PENDING,
      handlers: [http.post(`${API}${CONFIRM}`, () => errorResponse(400, message))],
    });

    await fill(user, codeInput(), '000000');
    await user.click(button('확인'));

    const alert = await slack().findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(codeInput()).toHaveAttribute('aria-invalid', 'true');
    expect(codeInput()).toHaveAccessibleDescription(message);
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();

    await user.type(codeInput(), '{Backspace}');
    expect(slack().queryByRole('alert')).toBeNull();
    expect(codeInput()).not.toHaveAttribute('aria-invalid');
  });

  it('5번 틀려 코드를 못 쓰게 된 뒤 설정을 다시 읽어도 코드 단계에 남고, 다시 받으면 코드 칸을 비우고 알린다', async () => {
    const message = '코드를 더 쓸 수 없습니다. 코드를 다시 받아 주세요.';
    let settings = PENDING;
    const link = linkOk();
    const { user, queryClient } = await openChannels({
      settings: () => settings,
      handlers: [link.handler, http.post(`${API}${CONFIRM}`, () => errorResponse(409, message))],
    });

    await fill(user, codeInput(), '000000');
    await user.click(button('확인'));
    expect(await slack().findByRole('alert')).toHaveTextContent(message);

    // 서버는 폐기한 코드를 더 알려 주지 않는다
    settings = INSTALLED_NO_BINDING;
    await queryClient.invalidateQueries();
    await expectQueriesSettled(queryClient);
    expect(slack().getByText(CODE_HELP)).toBeInTheDocument();

    await user.click(button('코드 다시 받기'));
    await waitFor(() => expect(link.calls).toHaveLength(1));
    expect(link.calls[0].body).toEqual({ workspaceId: 1, slackUserId: 'U0ABCDEF12' });
    await findToast('코드를 다시 보냈습니다.');
    expect(codeInput()).toHaveValue('');
    expect(codeInput()).toHaveFocus();
    expect(slack().queryByRole('alert')).toBeNull();
  });

  it('새로고침 — 서버에 보낸 코드가 있으면 코드 단계로 연다(초점은 옮기지 않는다)', async () => {
    await openChannels({ settings: PENDING });

    expect(slack().getByText(CODE_HELP)).toBeInTheDocument();
    expect(codeInput()).not.toHaveFocus();
    expect(slack().queryByLabelText('Slack 회원 ID')).toBeNull();
  });

  it('ID 바꾸기 — ID 단계로 돌아가 그 ID 가 채워지고 초점이 간다', async () => {
    const { user } = await openChannels({ settings: PENDING });

    await user.click(button('ID 바꾸기'));

    expect(idInput()).toHaveValue('U0ABCDEF12');
    expect(idInput()).toHaveFocus();
    expect(slack().queryByLabelText('확인 코드')).toBeNull();
  });

  it('다시 확인 — 제목·중지 안내·적어 둔 ID 와 저장된 이름이 보이고 배지는 「미연결」', async () => {
    await openChannels({
      settings: withChannel('SLACK', {
        connected: false,
        needsReauth: false,
        workspaceId: 1,
        displayAddress: '@minji',
        slackLink: { needsVerification: true, slackUserId: 'U0ABCDEF12', pendingCode: null },
      }),
    });

    expect(slack().getByText('Slack 본인 확인 필요')).toBeInTheDocument();
    expect(slack().getByText(`본인 확인 전까지 Slack 알림과 AI 대화 중지 · ${ID_HELP}`)).toBeInTheDocument();
    expect(idInput()).toHaveValue('U0ABCDEF12');
    expect(slack().getByText('@minji')).toBeInTheDocument();
    expect(slack().getByText('미연결')).toBeInTheDocument();
  });

  it('형식이 틀리면 요청 없이 입력 아래에 알린다', async () => {
    const link = linkOk();
    const { user } = await openChannels({ settings: INSTALLED_NO_BINDING, handlers: [link.handler] });

    await fill(user, idInput(), 'XYZ123');
    await user.click(button('확인 코드 받기'));

    expect(slack().getByRole('alert')).toHaveTextContent('올바른 Slack 회원 ID 형식이 아닙니다. (예: U0123456789)');
    expect(idInput()).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(link.calls);
  });

  it('코드 받기 거절 — 서버 문구를, 문구가 없으면 고정 문구를 입력 아래에 보인다', async () => {
    let response = () => errorResponse(429, '요청이 많아 잠시 보낼 수 없습니다. 3분 뒤 다시 시도해 주세요.');
    const { user } = await openChannels({
      settings: INSTALLED_NO_BINDING,
      handlers: [http.post(`${API}${LINK}`, () => response())],
    });

    await fill(user, idInput(), 'U0ABCDEF12');
    await user.click(button('확인 코드 받기'));
    expect(await slack().findByRole('alert')).toHaveTextContent('3분 뒤 다시 시도해 주세요.');

    response = () => new Response(null, { status: 500 });
    await user.click(button('확인 코드 받기'));
    await waitFor(() =>
      expect(slack().getByRole('alert')).toHaveTextContent('코드를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.'),
    );
  });

  it('W 로 시작하는 회원 ID(Enterprise Grid)도 보낸다 — 서버가 받는 형식과 같다', async () => {
    const link = linkOk();
    const { user } = await openChannels({ settings: INSTALLED_NO_BINDING, handlers: [link.handler] });

    await fill(user, idInput(), 'w0abcdef12');
    await user.click(button('확인 코드 받기'));

    await waitFor(() => expect(link.calls).toHaveLength(1));
    expect(link.calls[0].body).toEqual({ workspaceId: 1, slackUserId: 'W0ABCDEF12' });
  });

  /** 워크스페이스 설치가 고장 난 409 — 요청·확인 모두 이 코드로 거절된다 */
  const UNAVAILABLE_MESSAGE = 'Slack 워크스페이스 연결에 문제가 있습니다. 관리자에게 문의하세요.';
  const unavailable = () => errorResponse(409, UNAVAILABLE_MESSAGE, 'SLACK_WORKSPACE_UNAVAILABLE');
  const ADMIN = ['notification:admin'];

  it('관리자 — 코드 받기가 워크스페이스 문제로 거절되면 「재연결」이 보이고, 다시 받기에 성공하면 사라진다', async () => {
    let response: () => Response = unavailable;
    const { user } = await openChannels({
      settings: INSTALLED_NO_BINDING,
      permissions: ADMIN,
      handlers: [http.post(`${API}${LINK}`, () => response())],
    });
    expect(slack().queryByRole('button', { name: '재연결' })).toBeNull();

    await fill(user, idInput(), 'U0ABCDEF12');
    await user.click(button('확인 코드 받기'));
    expect(await slack().findByRole('button', { name: '재연결' })).toBeInTheDocument();

    response = () => HttpResponse.json(sent());
    await user.click(button('확인 코드 받기'));
    expect(await slack().findByText(CODE_HELP)).toBeInTheDocument();
    expect(slack().queryByRole('button', { name: '재연결' })).toBeNull();
  });

  it('관리자 — 재연결을 마치면 「재연결」과 옛 오류가 사라지고, 적어 둔 ID 는 남는다', async () => {
    const popup = stubPopup();
    const { user } = await openChannels({
      settings: INSTALLED_NO_BINDING,
      permissions: ADMIN,
      handlers: [
        http.post(`${API}${LINK}`, unavailable),
        http.get(`${API}/oauth/slack/auth-url`, () => HttpResponse.json({ url: 'https://slack.com/oauth' })),
      ],
    });
    const reconnect = async () => {
      popup.location.href = '';
      await user.click(button('재연결'));
      await waitFor(() => expect(popup.location.href).toBe('https://slack.com/oauth'));
    };

    await fill(user, idInput(), 'U0ABCDEF12');
    await user.click(button('확인 코드 받기'));
    expect(await slack().findByRole('alert')).toHaveTextContent(UNAVAILABLE_MESSAGE);

    // 취소했으면 문제가 그대로라 버튼·오류도 그대로다
    await reconnect();
    broadcastResult('SLACK', 'cancelled');
    await findToast('SLACK 연동이 취소되었습니다.');
    expect(button('재연결')).toBeInTheDocument();
    expect(slack().getByRole('alert')).toBeInTheDocument();

    await reconnect();
    broadcastResult('SLACK', 'connected');
    await findToast('SLACK 연동이 완료되었습니다.');
    await waitFor(() => expect(slack().queryByRole('button', { name: '재연결' })).toBeNull());
    expect(slack().queryByRole('alert')).toBeNull();
    expect(idInput()).toHaveValue('U0ABCDEF12');
  });

  it('열어 둔 채 다른 워크스페이스로 바뀌면 옛 회원 ID·코드 단계·「재연결」을 버린다', async () => {
    let settings = INSTALLED_NO_BINDING;
    const link = linkOk();
    const { user, queryClient } = await openChannels({
      settings: () => settings,
      permissions: ADMIN,
      handlers: [link.handler, http.post(`${API}${CONFIRM}`, unavailable)],
    });
    await fill(user, idInput(), 'U0ABCDEF12');
    await user.click(button('확인 코드 받기'));
    await slack().findByText(CODE_HELP);
    await fill(user, codeInput(), '482913');
    await user.click(button('확인'));
    expect(await slack().findByRole('button', { name: '재연결' })).toBeInTheDocument();

    settings = withChannel('SLACK', {
      ...INSTALLED_NO_BINDING.find((s) => s.channel === 'SLACK'),
      workspaceId: 2,
    });
    await queryClient.invalidateQueries();

    expect(await slack().findByLabelText('Slack 회원 ID')).toHaveValue('');
    expect(slack().queryByLabelText('확인 코드')).toBeNull();
    expect(slack().queryByRole('button', { name: '재연결' })).toBeNull();
  });

  it('본인 확인 전 — 「연결 해제」를 누르면 DELETE 요청 뒤 「본인 확인 필요」 안내와 코드 단계가 사라진다', async () => {
    let settings = withChannel('SLACK', {
      ...INSTALLED_NO_BINDING.find((s) => s.channel === 'SLACK'),
      slackLink: {
        needsVerification: true,
        slackUserId: 'U0ABCDEF12',
        pendingCode: { slackUserId: 'U0ABCDEF12', expiresAt: '2030-01-01T00:00:00Z' },
      },
    });
    // 서버는 해제한 Slack 연결을 REVOKED 로 두어 needsReauth 로 돌려주고, 보내 둔 코드도 지운다
    const del = captureRequests('delete', '/channels/settings/SLACK', () => {
      settings = withChannel('SLACK', {
        ...INSTALLED_NO_BINDING.find((s) => s.channel === 'SLACK'),
        needsReauth: true,
      });
      return new Response(null, { status: 204 });
    });
    const { user } = await openChannels({ settings: () => settings, handlers: [del.handler] });

    expect(codeInput()).toBeInTheDocument();
    await user.click(button('연결 해제'));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('본인 확인 전인 Slack 연결을 해제하시겠습니까?', { exact: false })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: '연결 해제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(await slack().findByText('Slack 회원 ID 연동')).toBeInTheDocument();
    // 코드 단계에 머물지 않고 빈 회원 ID 칸으로 돌아간다
    expect(slack().queryByLabelText('확인 코드')).toBeNull();
    expect(idInput()).toHaveValue('');
    expect(slack().queryByText('Slack 본인 확인 필요')).toBeNull();
    expect(slack().queryByRole('button', { name: '연결 해제' })).toBeNull();
  });

  it('관리자 — 확인이 워크스페이스 문제로 거절돼도 「재연결」이 보인다', async () => {
    const { user } = await openChannels({
      settings: PENDING,
      permissions: ADMIN,
      handlers: [http.post(`${API}${CONFIRM}`, unavailable)],
    });

    await fill(user, codeInput(), '482913');
    await user.click(button('확인'));

    expect(await slack().findByRole('button', { name: '재연결' })).toBeInTheDocument();
  });

  it('일반 사용자 — 워크스페이스 문제 거절에도 문구만 보이고 버튼·관리자 안내는 없다', async () => {
    const { user } = await openChannels({
      settings: INSTALLED_NO_BINDING,
      handlers: [http.post(`${API}${LINK}`, unavailable)],
    });

    await fill(user, idInput(), 'U0ABCDEF12');
    await user.click(button('확인 코드 받기'));

    expect(await slack().findByRole('alert')).toHaveTextContent(UNAVAILABLE_MESSAGE);
    expect(slack().queryByRole('button', { name: '재연결' })).toBeNull();
    expect(slack().queryByText('관리자만 할 수 있습니다', { exact: false })).toBeNull();
  });

  it('관리자 — 다른 409 거절에는 「재연결」이 생기지 않는다', async () => {
    const { user } = await openChannels({
      settings: PENDING,
      permissions: ADMIN,
      handlers: [
        http.post(`${API}${CONFIRM}`, () =>
          errorResponse(409, '코드를 더 쓸 수 없습니다.', 'SLACK_LINK_CODE_UNUSABLE'),
        ),
      ],
    });

    await fill(user, codeInput(), '482913');
    await user.click(button('확인'));

    expect(await slack().findByRole('alert')).toBeInTheDocument();
    expect(slack().queryByRole('button', { name: '재연결' })).toBeNull();
  });

  it('코드 받기가 실패하면 ID 칸으로 초점이 돌아온다', async () => {
    const { user } = await openChannels({
      settings: INSTALLED_NO_BINDING,
      handlers: [http.post(`${API}${LINK}`, () => errorResponse(429, '요청이 많습니다.'))],
    });
    await fill(user, idInput(), 'U0ABCDEF12');
    await user.click(button('확인 코드 받기'));
    await slack().findByRole('alert');
    expect(idInput()).toHaveFocus();
  });

  it('코드 단계의 확인·다시 받기가 실패해도 코드 칸으로 초점이 돌아온다', async () => {
    const { user } = await openChannels({
      settings: PENDING,
      handlers: [
        http.post(`${API}${CONFIRM}`, () => errorResponse(400, '코드가 맞지 않습니다.')),
        http.post(`${API}${LINK}`, () => errorResponse(429, '요청이 많습니다.')),
      ],
    });

    await fill(user, codeInput(), '000000');
    await user.click(button('확인'));
    await slack().findByRole('alert');
    expect(codeInput()).toHaveFocus();

    await user.click(button('코드 다시 받기'));
    await waitFor(() => expect(slack().getByRole('alert')).toHaveTextContent('요청이 많습니다.'));
    expect(codeInput()).toHaveFocus();
  });

  it('확인 실패 뒤 설정을 다시 읽는다 — 저장됐는데 응답만 잃은 연결은 「연결됨」으로 보인다', async () => {
    let settings = PENDING;
    const { user } = await openChannels({
      settings: () => settings,
      handlers: [
        http.post(`${API}${CONFIRM}`, () => {
          settings = withChannel('SLACK', { connected: true, needsReauth: false, workspaceId: 1, slackLink: null });
          return new Response(null, { status: 500 });
        }),
      ],
    });

    await fill(user, codeInput(), '482913');
    await user.click(button('확인'));

    await waitFor(() => expect(slack().getByText('연결됨')).toBeInTheDocument());
    expect(slack().queryByLabelText('확인 코드')).toBeNull();
  });

  it('확인 실패에 서버 문구가 없으면 고정 문구', async () => {
    const { user } = await openChannels({
      settings: PENDING,
      handlers: [http.post(`${API}${CONFIRM}`, () => new Response(null, { status: 500 }))],
    });

    await fill(user, codeInput(), '482913');
    await user.click(button('확인'));

    expect(await slack().findByRole('alert')).toHaveTextContent('코드를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  });
});

describe('채널 설정 — OAuth 팝업 결과 안내 (WD-405·#665)', () => {
  const KAKAO_AUTHORIZE = 'https://kauth.kakao.com/oauth/authorize?client_id=test';
  const DISCONNECTED = [
    {
      channel: 'KAKAO',
      enabled: false,
      connected: false,
      needsReauth: false,
      displayAddress: null,
      oauthStartUrl: '/api/v1/oauth/kakao/auth-url',
      workspaceId: null,
      slackLink: null,
    },
  ] satisfies ChannelSetting[];
  const CONNECTED = DISCONNECTED.map((s) => ({ ...s, connected: true, enabled: true }));

  /** 「연동하기」를 눌러 (가짜) 팝업이 열린 상태까지 만든다 */
  async function startConnect(settings: SettingsRead) {
    const popup = stubPopup();
    const view = await openChannels({
      settings,
      handlers: [http.get(`${API}/oauth/kakao/auth-url`, () => HttpResponse.json({ url: KAKAO_AUTHORIZE }))],
    });
    await view.user.click(screen.getByRole('button', { name: '연동하기' }));
    await waitFor(() => expect(popup.location.href).toBe(KAKAO_AUTHORIZE));
    return { ...view, popup };
  }

  it('동의를 취소하면 「취소」 안내가 뜨고, 팝업은 opener 를 끊은 채 제공자 주소로 간다', async () => {
    const { popup } = await startConnect(() => DISCONNECTED);
    expect(popup.opener).toBeNull();
    expect(popup.location.href).toBe(KAKAO_AUTHORIZE);

    broadcastResult('KAKAO', 'cancelled');

    await findToast('KAKAO 연동이 취소되었습니다.');
    expect(screen.queryByText('팝업이 차단되었습니다', { exact: false })).toBeNull();
  });

  it('연결되면 성공 안내와 함께 설정을 다시 읽어 카드가 「연결됨」으로 바뀐다', async () => {
    let settings: ChannelSetting[] = DISCONNECTED;
    await startConnect(() => settings);

    settings = CONNECTED;
    broadcastResult('KAKAO', 'connected');

    await findToast('KAKAO 연동이 완료되었습니다.');
    expect(await screen.findByRole('button', { name: '연결 해제' })).toBeInTheDocument();
  });

  it('제공자 오류(failed)는 다시 시도하라는 오류 안내를 띄우고, 다른 채널의 결과는 무시한다', async () => {
    await startConnect(() => DISCONNECTED);

    broadcastResult('SLACK', 'cancelled');
    broadcastResult('KAKAO', 'failed');

    await findToast('KAKAO 연동을 완료하지 못했습니다. 다시 시도해 주세요.');
    expect(screen.queryByText('SLACK 연동이 취소되었습니다.')).toBeNull();
  });

  it('팝업이 차단되면(window.open 이 null) 차단 안내가 뜬다', async () => {
    vi.spyOn(window, 'open').mockImplementation(() => null);
    const { user } = await openChannels({
      settings: DISCONNECTED,
      handlers: [http.get(`${API}/oauth/kakao/auth-url`, () => HttpResponse.json({ url: KAKAO_AUTHORIZE }))],
    });

    await user.click(screen.getByRole('button', { name: '연동하기' }));

    await findToast('팝업이 차단되었습니다.');
  });

  describe('동의 창 기다림 10분 (WD-2033)', () => {
    const DONE = 'KAKAO 연동이 완료되었습니다.';
    const CANCELLED = 'KAKAO 연동이 취소되었습니다.';
    const FAILED = 'KAKAO 연동을 완료하지 못했습니다. 다시 시도해 주세요.';
    const NOT_YET = 'KAKAO 연동이 아직 완료되지 않았습니다.';
    const EXPIRED_MESSAGE = 'KAKAO 연동 시간이 지났습니다. 다시 시도해 주세요.';
    const UNKNOWN = 'KAKAO 연동 상태를 확인하지 못했습니다. 새로고침 후 확인해 주세요.';
    const TEN_MINUTES = 600_000;
    const SLACK_DISCONNECTED: ChannelSetting = {
      ...DISCONNECTED[0],
      channel: 'SLACK',
      oauthStartUrl: '/api/v1/oauth/slack/auth-url',
    };

    /** 지금까지 띄운 토스트 문구 — 토스트는 저절로 사라지므로 화면이 아니라 호출로 센다 */
    let messages: () => unknown[];

    beforeEach(() => {
      // 화면을 올리기 전에 켜야 기다림의 타이머가 가짜 시계에 걸린다. 마이크로태스크·BroadcastChannel 은 그대로 둔다.
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const spies = (['success', 'info', 'error', 'warning'] as const).map((kind) => vi.spyOn(toast, kind));
      messages = () => spies.flatMap((spy) => spy.mock.calls.map((call) => call[0]));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** 가짜 시계를 ms 만큼 민다 */
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    /** 토스트가 정확히 이것들이 될 때까지 기다린다 */
    const expectMessages = (...expected: string[]) => waitFor(() => expect(messages()).toEqual(expected));

    /** 늦게 오는 안내(알림 배달·조회 응답)가 지나가게 한 뒤에도 토스트가 그대로인지 본다 */
    async function expectStill(...expected: string[]) {
      await act(() => sleep(100));
      expect(messages()).toEqual(expected);
    }

    /** 동의 창을 닫는다 — 닫힘 확인 여유(2초)가 지난 뒤까지 시간을 민다 */
    async function closeAndCheck(popup: { closed: boolean }) {
      popup.closed = true;
      await advance(2_500);
    }

    it.each([
      ['connected', DONE],
      ['cancelled', CANCELLED],
      ['failed', FAILED],
    ])('61초가 지나도 창을 닫지 않고, 그 뒤의 %s 결과를 안내한다', async (result, message) => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { popup } = await startConnect(() => settings);

      await advance(61_000);
      expect(messages()).toEqual([]);
      expect(popup.close).not.toHaveBeenCalled();

      if (result === 'connected') settings = CONNECTED;
      broadcastResult('KAKAO', result);

      await expectMessages(message);
      if (result === 'connected') {
        expect(await screen.findByRole('button', { name: '연결 해제' })).toBeInTheDocument();
      }
    });

    it('결과 없이 닫으면 2초 뒤 「아직 완료되지 않았습니다」를 한 번만 알리고, 늦게 온 연결 결과도 알린다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { popup } = await startConnect(() => settings);

      popup.closed = true;
      await advance(1_500);
      expect(messages()).toEqual([]);
      await advance(1_000);
      await expectMessages(NOT_YET);
      await advance(60_000);
      await expectStill(NOT_YET);

      settings = CONNECTED;
      broadcastResult('KAKAO', 'connected');
      await expectMessages(DONE, NOT_YET);
    });

    it('결과 알림이 없어도 서버가 연결됨이면 닫힘 뒤 완료를 한 번만 알린다 (신선한 캐시가 있어도 새로 읽는다)', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { popup } = await startConnect(() => settings);

      settings = CONNECTED;
      await closeAndCheck(popup);

      await expectMessages(DONE);
      expect(await screen.findByRole('button', { name: '연결 해제' })).toBeInTheDocument();
      broadcastResult('KAKAO', 'connected');
      await expectStill(DONE);
    });

    it('결과를 받은 뒤 창이 닫히면 더 알리지 않는다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { popup } = await startConnect(() => settings);

      settings = CONNECTED;
      broadcastResult('KAKAO', 'connected');
      await expectMessages(DONE);
      popup.closed = true;
      await advance(5_000);

      await expectStill(DONE);
    });

    it('닫힘 뒤 서버를 읽는 도중 결과가 오면 결과 안내 하나만 한다', async () => {
      const gate = createGate();
      let hold = false;
      let held = 0;
      const { popup, queryClient } = await startConnect(async () => {
        if (hold) {
          held += 1;
          await gate.promise;
        }
        return DISCONNECTED;
      });

      hold = true;
      await closeAndCheck(popup);
      await waitFor(() => expect(held).toBeGreaterThan(0));
      broadcastResult('KAKAO', 'cancelled');
      await expectMessages(CANCELLED);

      gate.release();
      await expectQueriesSettled(queryClient);
      await expectStill(CANCELLED);
    });

    it('만료된 카카오를 재연결하다 닫으면 옛 연결을 완료로 말하지 않는다', async () => {
      const expired = DISCONNECTED.map((s) => ({ ...s, needsReauth: true }));
      const popup = stubPopup();
      const { user } = await openChannels({
        settings: expired,
        handlers: [http.get(`${API}/oauth/kakao/auth-url`, () => HttpResponse.json({ url: KAKAO_AUTHORIZE }))],
      });
      await user.click(screen.getByRole('button', { name: '재연결' }));
      await waitFor(() => expect(popup.location.href).toBe(KAKAO_AUTHORIZE));

      await closeAndCheck(popup);

      await expectMessages(NOT_YET);
      await expectStill(NOT_YET);
    });

    it('SLACK 설치 뒤 닫으면 연결 전이어도 완료를 알린다', async () => {
      let settings: ChannelSetting[] = [SLACK_DISCONNECTED];
      const popup = stubPopup();
      const { user } = await openChannels({
        settings: () => settings,
        permissions: ['notification:admin'],
        handlers: [http.get(`${API}/oauth/slack/auth-url`, () => HttpResponse.json({ url: 'https://slack.test/oauth' }))],
      });
      await user.click(await screen.findByRole('button', { name: '연동하기' }));
      await waitFor(() => expect(popup.location.href).toBe('https://slack.test/oauth'));

      settings = [{ ...settings[0], workspaceId: 7 }];
      await closeAndCheck(popup);

      await expectMessages('SLACK 연동이 완료되었습니다.');
    });

    it('두 카드가 함께 닫혀 서버를 동시에 읽어도 둘 다 새 상태로 안내한다', async () => {
      let settings: ChannelSetting[] = [...DISCONNECTED, SLACK_DISCONNECTED];
      const gate = createGate();
      let hold = false;
      let held = 0;
      const popup = stubPopup();
      const { user } = await openChannels({
        settings: async () => {
          if (hold) {
            held += 1;
            await gate.promise;
          }
          return settings;
        },
        permissions: ['notification:admin'],
        handlers: [http.get(`${API}/oauth/:provider/auth-url`, () => HttpResponse.json({ url: KAKAO_AUTHORIZE }))],
      });
      for (const label of ['카카오 알림톡', 'Slack']) {
        popup.location.href = '';
        await user.click(await within(cardOf(label)).findByRole('button', { name: '연동하기' }));
        await waitFor(() => expect(popup.location.href).toBe(KAKAO_AUTHORIZE));
      }

      // 두 카드의 읽기가 겹치도록 응답을 붙잡았다가 함께 푼다
      settings = [...CONNECTED, { ...SLACK_DISCONNECTED, workspaceId: 7 }];
      hold = true;
      await closeAndCheck(popup);
      await waitFor(() => expect(held).toBeGreaterThanOrEqual(2));
      gate.release();

      await waitFor(() => expect(messages()).toHaveLength(2));
      expect(messages()).toEqual(expect.arrayContaining([DONE, 'SLACK 연동이 완료되었습니다.']));
    });

    it('창을 연 채 10분이 지나면 「시간이 지났습니다」를 알리고 창은 닫지 않는다', async () => {
      const { popup } = await startConnect(() => DISCONNECTED);

      await advance(TEN_MINUTES);

      await expectMessages(EXPIRED_MESSAGE);
      expect(popup.close).not.toHaveBeenCalled();
      broadcastResult('KAKAO', 'connected');
      await expectStill(EXPIRED_MESSAGE);
    });

    it('10분이 지났을 때 서버가 연결됨이면 완료를 알린다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      await startConnect(() => settings);

      settings = CONNECTED;
      await advance(TEN_MINUTES);

      await expectMessages(DONE);
      await expectStill(DONE);
    });

    it('닫힘 안내 뒤 10분이 지나면 카드만 맞추고 조용히 끝나며, 그 뒤의 결과는 듣지 않는다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { popup } = await startConnect(() => settings);
      await closeAndCheck(popup);
      await expectMessages(NOT_YET);

      settings = CONNECTED;
      await advance(TEN_MINUTES);
      expect(await screen.findByRole('button', { name: '연결 해제' })).toBeInTheDocument();
      await expectStill(NOT_YET);
      broadcastResult('KAKAO', 'connected');
      await expectStill(NOT_YET);
    });

    it('10분 직전에 닫으면 「아직」 하나만 알린다', async () => {
      const { popup } = await startConnect(() => DISCONNECTED);
      await advance(599_000);

      popup.closed = true;
      await advance(6_000);

      await expectMessages(NOT_YET);
      await expectStill(NOT_YET);
    });

    it('닫힌 직후 다시 누르면 앞선 기다림은 버리고 새 기다림만 알린다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { popup, user } = await startConnect(() => settings);
      popup.closed = true;
      await advance(1_000);

      const second = stubPopup();
      await user.click(screen.getByRole('button', { name: '연동하기' }));
      await waitFor(() => expect(second.location.href).toBe(KAKAO_AUTHORIZE));
      await advance(5_000);
      await expectStill();

      settings = CONNECTED;
      broadcastResult('KAKAO', 'connected');
      await expectMessages(DONE);
      await expectStill(DONE);
    });

    it('다시 눌렀는데 새 창을 열지 못하면 앞선 창의 기다림은 남는다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      const { user } = await startConnect(() => settings);
      server.use(http.get(`${API}/oauth/kakao/auth-url`, () => errorResponse(500, '서버 오류')));
      await user.click(screen.getByRole('button', { name: '연동하기' }));
      await expectMessages('서버 오류');

      settings = CONNECTED;
      broadcastResult('KAKAO', 'connected');
      await expectMessages(DONE, '서버 오류');
    });

    it('화면을 떠나면 창이 닫혀도, 10분이 지나도 알리지 않는다', async () => {
      const { popup, unmount } = await startConnect(() => DISCONNECTED);

      unmount();
      popup.closed = true;
      await advance(TEN_MINUTES);
      broadcastResult('KAKAO', 'connected');

      await expectStill();
    });

    it('auth-url 응답을 기다리다 화면을 떠나면 창을 열지 않는다', async () => {
      const gate = createGate();
      const authUrl = captureRequests('get', '/oauth/kakao/auth-url', async () => {
        await gate.promise;
        return { url: KAKAO_AUTHORIZE };
      });
      const open = vi.spyOn(window, 'open');
      const { user, unmount } = await openChannels({ settings: DISCONNECTED, handlers: [authUrl.handler] });
      await user.click(screen.getByRole('button', { name: '연동하기' }));
      await waitFor(() => expect(authUrl.calls).toHaveLength(1));

      unmount();
      gate.release();

      await expectStill();
      expect(open).not.toHaveBeenCalled();
    });

    it('닫힘 뒤 상태를 읽지 못하면 확인 안내를 하고, 늦게 온 결과는 그대로 알린다', async () => {
      let fail = false;
      const { popup } = await startConnect(() => (fail ? errorResponse(500, '서버 오류') : DISCONNECTED));

      fail = true;
      await closeAndCheck(popup);
      await advance(1_500); // 한 번 다시 읽을 때까지의 1초
      await expectMessages(UNKNOWN);

      broadcastResult('KAKAO', 'connected');
      await expectMessages(DONE, UNKNOWN);
    });

    it('닫힘 뒤 읽기가 한 번 실패해도 다시 읽어 연결됐으면 완료를 알린다', async () => {
      let settings: ChannelSetting[] = DISCONNECTED;
      let failures = 0;
      const { popup } = await startConnect(() => (failures > 0 ? (failures--, errorResponse(500, '서버 오류')) : settings));

      settings = CONNECTED;
      failures = 1;
      await closeAndCheck(popup);
      await waitFor(() => expect(failures).toBe(0)); // 첫 읽기는 실패했다
      await advance(1_500);

      await expectMessages(DONE);
      expect(await screen.findByRole('button', { name: '연결 해제' })).toBeInTheDocument();
    });

    it('다시 읽기를 기다리는 사이 결과가 오면 결과 안내 하나만 한다', async () => {
      let failed = 0;
      let fail = false;
      const { popup } = await startConnect(() => (fail ? (failed++, errorResponse(500, '서버 오류')) : DISCONNECTED));

      fail = true;
      await closeAndCheck(popup);
      await waitFor(() => expect(failed).toBe(1));
      expect(messages()).toEqual([]);
      broadcastResult('KAKAO', 'cancelled');
      await expectMessages(CANCELLED);

      await advance(3_000);
      await expectStill(CANCELLED);
    });

    it('다시 읽기를 기다리는 사이 화면을 떠나면 더 읽지도 알리지도 않는다', async () => {
      let failed = 0;
      let fail = false;
      const { popup, unmount } = await startConnect(() =>
        fail ? (failed++, errorResponse(500, '서버 오류')) : DISCONNECTED,
      );

      fail = true;
      await closeAndCheck(popup);
      await waitFor(() => expect(failed).toBe(1));
      await act(() => sleep(50)); // 실패 응답이 훅에 닿아 대기에 들어가게 한다
      unmount();
      await advance(3_000);

      await expectStill();
      expect(failed).toBe(1);
    });

    it('기다리는 중의 다른 채널 결과는 무시한다', async () => {
      await startConnect(() => DISCONNECTED);

      broadcastResult('SLACK', 'connected');

      await expectStill();
    });

    it('설정 재조회로 버튼이 사라져도 기다림은 남아 결과를 알린다', async () => {
      const email: ChannelSetting = MOCK_CHANNEL_SETTINGS[1];
      let settings: ChannelSetting[] = [email, ...DISCONNECTED];
      const popup = stubPopup();
      const patch = prefPatch();
      const { user } = await openChannels({
        settings: () => settings,
        handlers: [
          patch.handler,
          http.get(`${API}/oauth/kakao/auth-url`, () => HttpResponse.json({ url: KAKAO_AUTHORIZE })),
        ],
      });
      await user.click(screen.getByRole('button', { name: '연동하기' }));
      await waitFor(() => expect(popup.location.href).toBe(KAKAO_AUTHORIZE));

      // 이메일 토글의 재조회가 카카오도 연결됨으로 돌려줘 「연동하기」 버튼이 사라진다
      settings = [email, ...CONNECTED];
      await user.click(switchOf('이메일'));
      await waitFor(() => expect(screen.queryByRole('button', { name: '연동하기' })).toBeNull());
      broadcastResult('KAKAO', 'connected');

      await waitFor(() => expect(messages()).toContain(DONE));
    });
  });
});
