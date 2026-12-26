import type { Page } from '@playwright/test';

import type { ChannelSetting } from '../../../src/api/channels';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 알림 채널 OAuth 연동 결과 안내 (WD-405) — WD-1440 에서 브라우저가 필요한 것만 남김
 * - 예전에는 제공자 동의 화면에서 「취소」하면 콜백이 500 JSON 을 팝업에 남기고, 원래 화면은 아무 안내도 하지 않았다.
 *   또 팝업을 noopener 로 열어 window.open 이 늘 null 을 돌려줘, 실제로 열렸는데도 「팝업이 차단되었습니다」가 떴다.
 * - 이제 콜백 페이지가 BroadcastChannel('firehub-oauth') 로 결과를 알리고 창을 닫으며, 채널 카드(useOAuthConnect)가 그 결과를 토스트로 보인다.
 * - 가짜 팝업(window.open 스텁)으로 하던 취소·연결·실패·다른 채널 무시 시험은 vitest(src/pages/settings/ChannelsPage.test.tsx)로 옮겼다.
 *   여기는 진짜 팝업 창이 열리고 닫히는 일이라 happy-dom 이 재현하지 못한다.
 * - WD-2033: 앱은 동의 창을 닫지 않고 10분 동안 기다린다. 사용자가 창을 직접 닫는 일과 오래 걸리는 동의를 진짜 창으로 확인한다.
 */

const RESULT_CHANNEL = 'firehub-oauth';

/** 저절로 닫히지도 결과를 알리지도 않는 동의 페이지 — 사용자가 아직 동의 중인 창 */
const CONSENT_PATH = '/oauth-consent-test';

const SETTINGS: ChannelSetting[] = [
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
];

/** 동의를 마친 뒤 서버가 돌려주는 설정 */
const CONNECTED_SETTINGS: ChannelSetting[] = [{ ...SETTINGS[0], connected: true, displayAddress: '카카오톡' }];

/**
 * 가만히 있는 동의 페이지로 연동을 시작하는 모킹을 걸고 설정 화면을 연다.
 * 팝업은 새 페이지라 page.route 가 닿지 않으므로 컨텍스트에 건다.
 */
async function openSettingsWithIdleConsent(page: Page) {
  await page.context().route(`**${CONSENT_PATH}`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>동의 화면</p>' }),
  );
  await mockApi(page, 'GET', '/api/v1/channels/settings', SETTINGS);
  await mockApi(page, 'GET', '/api/v1/oauth/kakao/auth-url', { url: CONSENT_PATH });
  await page.goto('/settings/channels');
}

/** 「연동하기」를 누르고 동의 창이 동의 페이지를 다 띄울 때까지 기다린다 */
async function openConsentPopup(page: Page) {
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: '연동하기' }).click();
  const popup = await popupPromise;
  await popup.waitForURL(`**${CONSENT_PATH}`);
  return popup;
}

test.describe('알림 채널 OAuth 연동 결과 안내 (WD-405)', () => {
  test('실제 팝업 — 열리면 「차단됨」 안내가 없고, 콜백 페이지가 취소를 알리고 창을 닫으면 원래 화면에 취소 안내가 뜬다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // 제공자 대신, 취소 뒤 돌아오는 콜백 페이지와 같은 일(결과 알림 + 창 닫기)을 하는 같은 출처 페이지로 보낸다.
    // 팝업은 새 페이지라 page.route 가 닿지 않으므로 컨텍스트에 건다.
    await page.context().route('**/oauth-cancel-test', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><p>카카오 연결을 취소했습니다.</p><script>setTimeout(()=>{const c=new BroadcastChannel('${RESULT_CHANNEL}');c.postMessage({channel:'KAKAO',result:'cancelled'});c.close();window.close();},300)</script>`,
      }),
    );
    await mockApi(page, 'GET', '/api/v1/channels/settings', SETTINGS);
    await mockApi(page, 'GET', '/api/v1/oauth/kakao/auth-url', { url: '/oauth-cancel-test' });
    await page.goto('/settings/channels');

    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: '연동하기' }).click();
    const popup = await popupPromise;
    await popup.waitForEvent('close');

    await expect(page.getByText('KAKAO 연동이 취소되었습니다.')).toBeVisible();
    await expect(page.getByText('팝업이 차단되었습니다', { exact: false })).toHaveCount(0);
  });

  test('결과 없이 창을 닫으면 「아직 완료되지 않았습니다」가 한 번 뜨고, 늦게 온 연결 결과는 이어서 완료로 안내한다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await openSettingsWithIdleConsent(page);
    const popup = await openConsentPopup(page);

    await popup.close();
    await expect(page.getByText('KAKAO 연동이 아직 완료되지 않았습니다.')).toHaveCount(1);

    // 늦게 온 결과 — 서버는 이제 연결됨이고, 같은 출처의 다른 창(콜백 페이지 자리)이 알린다
    await mockApi(page, 'GET', '/api/v1/channels/settings', CONNECTED_SETTINGS);
    const callback = await page.context().newPage();
    await callback.goto(CONSENT_PATH);
    await callback.evaluate((name) => {
      const channel = new BroadcastChannel(name);
      channel.postMessage({ channel: 'KAKAO', result: 'connected' });
      channel.close();
    }, RESULT_CHANNEL);

    await expect(page.getByText('KAKAO 연동이 완료되었습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '연결 해제' })).toBeVisible();
  });

  test('동의 창을 연 채 61초가 지나도 안내가 없고 창이 열려 있다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // 시계는 goto 전에 설치해야 앱의 타이머가 가짜 시계를 쓴다
    await page.clock.install();
    await openSettingsWithIdleConsent(page);
    const popup = await openConsentPopup(page);

    // 토스트는 서버를 읽은 뒤에야 뜨므로 「지금 토스트가 없다」만으로는 부족하다 — 상태를 다시 읽지 않는 것까지 본다
    let rereads = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/channels/settings') rereads += 1;
    });
    await page.clock.runFor(61_000);

    expect(rereads).toBe(0);
    expect(popup.isClosed()).toBe(false);
    await expect(page.getByText('연동이', { exact: false })).toHaveCount(0);
  });
});
