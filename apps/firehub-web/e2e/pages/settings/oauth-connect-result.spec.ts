import type { ChannelSetting } from '../../../src/api/channels';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 알림 채널 OAuth 연동 결과 안내 (WD-405) — WD-1440 에서 브라우저가 필요한 것만 남김
 * - 예전에는 제공자 동의 화면에서 「취소」하면 콜백이 500 JSON 을 팝업에 남기고, 원래 화면은 아무 안내도 하지 않았다.
 *   또 팝업을 noopener 로 열어 window.open 이 늘 null 을 돌려줘, 실제로 열렸는데도 「팝업이 차단되었습니다」가 떴다.
 * - 이제 콜백 페이지가 BroadcastChannel('firehub-oauth') 로 결과를 알리고 창을 닫으며, 버튼은 그 결과를 토스트로 보인다.
 * - 가짜 팝업(window.open 스텁)으로 하던 취소·연결·실패·다른 채널 무시 시험은 vitest(src/pages/settings/ChannelsPage.test.tsx)로 옮겼다.
 *   여기는 진짜 팝업 창이 열리고 닫히는 일이라 happy-dom 이 재현하지 못한다.
 */

const RESULT_CHANNEL = 'firehub-oauth';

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
});
