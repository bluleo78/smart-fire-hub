import type { Locator } from '@playwright/test';

import type { ChannelSetting } from '../../../src/api/channels';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi, holdRequests } from '../../fixtures/hold-api';
import { expectSingleLine } from '../../fixtures/long-name-layout';
import { expectInsideHorizontally, expectNoHorizontalOverflow } from '../../fixtures/long-unbroken-name';

/**
 * 채널 설정 페이지 E2E 테스트 (WD-1440 — 브라우저가 필요한 것만 남김)
 * - /api/v1/channels/settings를 모킹하여 백엔드 없이 테스트한다.
 * - 카드·배지·버튼·권한 분기·토글 payload/토스트·재조회 실패 안내·연결 해제·테스트 발송·auth-url 400·Slack 회원 ID 연동·
 *   OAuth 동의 창의 10분 기다림·닫힘 안내는 vitest(src/pages/settings/ChannelsPage.test.tsx)로 옮겼다(진짜 창은 oauth-connect-result.spec.ts).
 * - 남긴 것: 화면 대표 흐름(@wiring), 호버 툴팁·Space 키(@input), 계산된 스타일·기하(@layout).
 */

/**
 * 기본 채널 설정 목업 데이터 — ChannelSetting 타입으로 API 스펙 정합성 보장.
 * displayAddress 는 서버(ChannelSettingsService)처럼 모든 채널에 채운다 — CHAT 「웹 인박스」, 미연결 KAKAO 「카카오톡」 (WD-896)
 */
const MOCK_CHANNEL_SETTINGS: ChannelSetting[] = [
  {
    channel: 'CHAT',
    enabled: true,
    connected: true,
    needsReauth: false,
    displayAddress: '웹 인박스',
    oauthStartUrl: null,
    workspaceId: null,
    slackLink: null,
  },
  {
    channel: 'EMAIL',
    enabled: true,
    connected: true,
    needsReauth: false,
    displayAddress: 'test@example.com',
    oauthStartUrl: null,
    workspaceId: null,
    slackLink: null,
  },
  {
    channel: 'KAKAO',
    enabled: false,
    connected: false,
    needsReauth: false,
    displayAddress: '카카오톡',
    oauthStartUrl: 'https://kauth.kakao.com/oauth/authorize?client_id=test',
    workspaceId: null,
    slackLink: null,
  },
  {
    channel: 'SLACK',
    enabled: false,
    connected: true,
    needsReauth: true,
    displayAddress: 'workspace.slack.com',
    oauthStartUrl: 'https://slack.com/oauth/v2/authorize?client_id=test',
    workspaceId: null,
    slackLink: null,
  },
];

/**
 * 채널 설정 API 모킹 헬퍼
 * @param permissions - 내 권한 코드. Slack 연동/재연결 버튼은 notification:admin 이 있어야 보인다(WD-433). 생략하면 픽스처 기본값(없음).
 */
async function setupChannelMocks(page: Parameters<typeof mockApi>[0], permissions?: string[]) {
  await mockApi(page, 'GET', '/api/v1/channels/settings', MOCK_CHANNEL_SETTINGS);
  if (permissions) await mockApi(page, 'GET', '/api/v1/auth/me/permissions', permissions);
}

test.describe('채널 설정 페이지', () => {
  test('페이지 진입 시 4개 채널 카드가 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupChannelMocks(page);
    await page.goto('/settings/channels');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '알림 채널 설정' })).toBeVisible();

    // 4개 채널 이름이 모두 렌더링되는지 확인 (exact로 label만 매칭, description 제외)
    await expect(page.getByText('앱 알림', { exact: true })).toBeVisible();
    await expect(page.getByText('이메일', { exact: true })).toBeVisible();
    await expect(page.getByText('카카오 알림톡', { exact: true })).toBeVisible();
    await expect(page.getByText('Slack', { exact: true })).toBeVisible();
  });

  /**
   * 회귀 테스트: EMAIL 채널 미연결 시 SMTP 안내 툴팁이 표시되어야 한다 (#16)
   * - 이메일 스위치가 disabled 상태일 때 hover하면 SMTP 설정 안내 툴팁이 나타나야 함
   */
  test('EMAIL 채널 미연결 시 스위치 hover로 SMTP 안내 툴팁이 표시된다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // EMAIL을 미연결 상태로 오버라이드
    const disconnectedSettings: ChannelSetting[] = MOCK_CHANNEL_SETTINGS.map((s) =>
      s.channel === 'EMAIL'
        ? { ...s, connected: false, enabled: false }
        : s,
    );
    await mockApi(page, 'GET', '/api/v1/channels/settings', disconnectedSettings);
    await page.goto('/settings/channels');

    // 이메일 토글이 disabled 상태인지 확인
    const emailToggle = page.getByRole('switch', { name: '이메일 채널 활성화' });
    await expect(emailToggle).toBeVisible();
    await expect(emailToggle).toBeDisabled();

    // 이메일 토글 hover → SMTP 안내 툴팁 표시 검증
    await emailToggle.hover();
    await expect(page.getByText('이메일 채널을 사용하려면 관리자가 SMTP 설정을 먼저 완료해야 합니다.')).toBeVisible();
  });

  /**
   * 회귀 테스트(#538): 연결됐지만 사용자가 끈 채널의 「테스트 발송」 안내 툴팁 — 호버라 E2E 에 남긴다.
   * disabled 여부 자체는 vitest(ChannelsPage.test.tsx)가 본다.
   */
  test('SLACK 연결됨 + 비활성화(enabled: false) — 「테스트 발송」 호버 시 안내 툴팁 (#538)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const disabledButConnectedSlack: ChannelSetting[] = MOCK_CHANNEL_SETTINGS.map((s) =>
      s.channel === 'SLACK' ? { ...s, connected: true, needsReauth: false, enabled: false } : s,
    );
    await mockApi(page, 'GET', '/api/v1/channels/settings', disabledButConnectedSlack);
    await page.goto('/settings/channels');

    const slackCard = page.locator('[data-slot="card"]', { hasText: 'Slack' }).first();
    const testButton = slackCard.getByRole('button', { name: '테스트 발송' });
    await expect(testButton).toBeVisible();

    // disabled 버튼 자체는 pointer-events가 막히므로 force 로 호버
    await testButton.hover({ force: true });
    await expect(page.getByText('채널을 먼저 활성화하세요.')).toBeVisible();
  });

  // WD-895: 페이지 제목 h1 이 다른 페이지와 같은 앱 표준 타이포그래피(28px/600/36px)인지 검증
  test('페이지 제목 h1 이 앱 표준 28px / 600 / 줄 높이 36px 이다 (WD-895)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupChannelMocks(page);
    await page.goto('/settings/channels');

    const h1 = page.getByRole('heading', { level: 1, name: '알림 채널 설정' });
    await expect(h1).toHaveCSS('font-size', '28px');
    await expect(h1).toHaveCSS('font-weight', '600');
    await expect(h1).toHaveCSS('line-height', '36px');

    // 모바일 폭(375px)에서도 제목이 한 줄이고 페이지·본문이 가로로 넘치지 않는지 확인.
    // 크기를 바꾼 뒤 레이아웃(모바일 서랍 전환)이 늦게 반영될 수 있어 toPass 로 다시 잰다.
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(async () => {
      await expectSingleLine(h1);
      await expectNoHorizontalOverflow(page);
    }).toPass();
  });

  test('로딩 스켈레톤이 실제 채널 카드와 같은 높이·모서리·테두리라 로딩이 끝나도 밀리지 않는다 (WD-896)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 기본(권한 로딩 완료·notification:admin) 상태 기준 — SLACK 의 연결 해제 버튼이 그려진 뒤에 잰다
    await setupChannelMocks(page, ['notification:admin']);
    // SLACK 은 정상 연결 상태로 잰다 — 끊김(재인증 필요)은 안내 띠가 더해지는 예외 상태라 스켈레톤이 맞추는 대상이 아니다(WD-2035)
    await mockApi(
      page,
      'GET',
      '/api/v1/channels/settings',
      MOCK_CHANNEL_SETTINGS.map((s) => (s.channel === 'SLACK' ? { ...s, needsReauth: false, workspaceId: 5 } : s)),
    );

    const skeletons = page.getByTestId('channel-card-skeleton');
    // 스켈레톤도 Card(data-slot="card")라서 제외해야 실제 카드만 가리킨다
    const cards = page.locator('main [data-slot="card"]:not([data-testid="channel-card-skeleton"])');
    const slackDisconnect = page.getByRole('button', { name: '연결 해제' });
    const measure = (loc: Locator) =>
      loc.evaluateAll((els) =>
        els.map((el) => {
          const cs = window.getComputedStyle(el);
          return {
            height: el.getBoundingClientRect().height,
            radius: cs.borderTopLeftRadius,
            border: cs.borderTopWidth,
          };
        }),
      );

    /** 주어진 폭에서 설정 응답을 붙잡아 스켈레톤을 재고, 풀어 준 뒤 실제 카드를 재서 둘을 돌려준다 */
    const measureLoading = async (width: number) => {
      // 나중에 등록한 라우트가 먼저 받으므로 단계마다 새로 붙잡는다 — 풀면 setupChannelMocks 의 응답으로 넘어간다
      const held = await holdRequests(page, '/api/v1/channels/settings', 'GET');
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/settings/channels');
      await expect(skeletons).toHaveCount(4);
      await expectNoHorizontalOverflow(page);
      const before = await measure(skeletons);
      held.release();
      await expect(skeletons).toHaveCount(0);
      await expect(cards).toHaveCount(4);
      await expect(slackDisconnect).toBeVisible();
      return { before, after: await measure(cards) };
    };

    // 1) 데스크톱 2열 — 높이·모서리·테두리
    const desktop = await measureLoading(1280);
    desktop.before.forEach((s, i) => {
      expect(Math.abs(s.height - desktop.after[i].height)).toBeLessThanOrEqual(2);
      expect(s.radius).toBe(desktop.after[i].radius);
      expect(s.border).toBe(desktop.after[i].border);
    });

    // 2) 모바일 1열(같은 줄에 늘려지는 카드가 없어 4장 모두 자기 높이), 좁은 2열(EMAIL 설명이 두 줄로 꺾이는 폭)
    for (const width of [375, 768]) {
      const narrow = await measureLoading(width);
      narrow.before.forEach((s, i) => {
        expect(Math.abs(s.height - narrow.after[i].height), `${width}px ${i}번째 카드`).toBeLessThanOrEqual(2);
      });
    }
  });

  test('KAKAO 카드 아이콘 컨테이너에 카카오 브랜드 배경색이 적용된다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupChannelMocks(page);
    await page.goto('/settings/channels');

    await expect(page.getByText('카카오 알림톡', { exact: true })).toBeVisible();

    // 카카오 카드의 아이콘 컨테이너 배경색 검증
    // CardHeader 내 h-10.w-10 아이콘 컨테이너를 '카카오 알림톡' 텍스트 기준으로 탐색
    const bgColor = await page.evaluate(() => {
      // '카카오 알림톡' 텍스트 노드를 포함하는 카드 헤더 내 h-10 w-10 div를 찾는다
      const allDivs = Array.from(document.querySelectorAll<HTMLElement>('div.h-10.w-10'));
      const kakaoIconContainer = allDivs.find((div) => {
        // 같은 카드 헤더 내에 '카카오 알림톡' 텍스트가 있는지 확인
        const card = div.closest('[data-slot="card-header"], [data-slot="card"], header, .pb-3')
          ?? div.closest('div');
        return card?.textContent?.includes('카카오 알림톡');
      });
      if (!kakaoIconContainer) return null;
      return window.getComputedStyle(kakaoIconContainer).backgroundColor;
    });

    // #FEE500 → rgb(254, 229, 0)
    expect(bgColor).toBe('rgb(254, 229, 0)');
  });
});

/** 워크스페이스 끊김 안내 (WD-2035) — 문구·권한 분기·해제는 vitest 가 보고, 여기는 모바일 폭의 기하만 본다. */
test.describe('Slack 워크스페이스 끊김 안내 (WD-2035)', () => {
  /** 연동한 워크스페이스가 끊긴 상태 */
  const REVOKED: ChannelSetting[] = MOCK_CHANNEL_SETTINGS.map((s) =>
    s.channel === 'SLACK' ? { ...s, connected: true, needsReauth: true, enabled: true, workspaceId: 5 } : s,
  );
  const ROLES = [
    { role: '관리자', permissions: ['notification:admin'], notice: '재연결하면 연동한 모든 사용자가', buttons: ['재연결', '연결 해제'] },
    { role: '멤버', permissions: [], notice: '관리자가 재연결하면', buttons: ['연결 해제'] },
  ];

  for (const { role, permissions, notice, buttons } of ROLES) {
    test(`390px 에서 ${role}의 안내 띠와 버튼이 Slack 카드 안에 있다`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await mockApi(page, 'GET', '/api/v1/channels/settings', REVOKED);
      await mockApi(page, 'GET', '/api/v1/auth/me/permissions', permissions);
      await page.goto('/settings/channels');

      const card = page.locator('main [data-slot="card"]', { has: page.getByText('Slack', { exact: true }) });
      const banner = card.locator('[data-slot="inline-banner"]');
      await expect(banner).toContainText(notice);

      const targets = [banner, ...buttons.map((name) => card.getByRole('button', { name }))];
      for (const [i, target] of targets.entries()) {
        await expectInsideHorizontally(target, card, i === 0 ? '끊김 안내 띠' : buttons[i - 1]);
      }
      await expectNoHorizontalOverflow(page);
    });
  }
});

/** Slack 본인 확인 코드 단계(WD-2017) — 흐름·문구·payload 는 vitest 가 보고, 여기는 좁은 폭의 기하만 본다. */
test.describe('Slack 확인 코드 칸 (WD-2017)', () => {
  test('390px 에서 코드 입력과 버튼 셋이 카드 안에 있고 가로로 넘치지 않는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const pending: ChannelSetting[] = MOCK_CHANNEL_SETTINGS.map((s) =>
      s.channel === 'SLACK'
        ? {
            ...s,
            connected: false,
            needsReauth: false,
            workspaceId: 1,
            slackLink: {
              needsVerification: false,
              slackUserId: null,
              pendingCode: { slackUserId: 'U0ABCDEF1234', expiresAt: '2030-01-01T00:00:00Z' },
            },
          }
        : s,
    );
    await mockApi(page, 'GET', '/api/v1/channels/settings', pending);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/settings/channels');

    const card = page.locator('[data-slot="card"]', { has: page.getByText('Slack', { exact: true }) });
    const parts = [
      card.getByLabel('확인 코드'),
      card.getByRole('button', { name: '확인', exact: true }),
      card.getByRole('button', { name: '코드 다시 받기' }),
      card.getByRole('button', { name: 'ID 바꾸기' }),
    ];
    // 모바일 서랍 전환이 늦게 반영될 수 있어 toPass 로 다시 잰다
    await expect(async () => {
      const outer = await card.boundingBox();
      expect(outer).not.toBeNull();
      for (const part of parts) {
        const box = await part.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(outer!.x);
        expect(box!.x + box!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(outer!.y + outer!.height);
      }
      await expectNoHorizontalOverflow(page);
    }).toPass();
  });
});

/** 선호 저장 요청 중 스위치 (WD-1150) — 요청 중 상태·중복 클릭 무시는 vitest 가 보고, 여기는 키보드와 기하만 본다. */
test.describe('채널 스위치 요청 중 busy (WD-1150)', () => {
  const PATH = '/api/v1/channels/settings/EMAIL/preference';

  test('요청 중 Space 키를 눌러도 요청은 1회다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupChannelMocks(page);
    const held = await holdApi(page, 'PATCH', PATH, 204, {});
    await page.goto('/settings/channels');
    const sw = page.getByRole('switch', { name: '이메일 채널 활성화' });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(sw).toHaveAttribute('aria-busy', 'true');
    // aria-disabled 라 Playwright 가 비활성으로 보고 기다리므로 force 로 실제 클릭을 보낸다(앱이 무시해야 한다)
    await sw.click({ force: true });
    await sw.focus();
    await page.keyboard.press('Space');
    await expectSingleHeldRequest(() => held.requests.length);
    held.release();
    await expect(sw).not.toHaveAttribute('aria-busy');
  });

  test('요청 중 스피너 자리를 늘 확보해 스위치가 움직이지 않는다 (WD-1169)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupChannelMocks(page);
    const held = await holdApi(page, 'PATCH', PATH, 204, {});
    await page.goto('/settings/channels');
    const sw = page.getByRole('switch', { name: '이메일 채널 활성화' });
    const spinner = page.getByTestId('channel-switch-pending-EMAIL');
    await expect(sw).toBeChecked();
    const before = await sw.boundingBox();
    expect(before).not.toBeNull();
    await sw.click();
    await expect(spinner).toBeVisible();
    expect((await sw.boundingBox())?.x).toBe(before?.x);
    held.release();
    await expect(spinner).toHaveCount(0);
  });

  test('고대비에서도 스피너가 보인다 (WD-1169)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await setupChannelMocks(page);
    const held = await holdApi(page, 'PATCH', PATH, 204, {});
    await page.goto('/settings/channels');
    const sw = page.getByRole('switch', { name: '이메일 채널 활성화' });
    const spinner = page.getByTestId('channel-switch-pending-EMAIL');
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(spinner).toBeVisible();
    // 강제 색 모드에서도 스피너를 그리는 선(stroke)이 실제 색이고, 뒤 배경색과 달라야 보인다 — Loader2 는 stroke 로 그린다.
    // currentColor 가 배경과 같은 색으로 풀리면 비투명이어도 보이지 않으므로 가장 가까운 불투명 배경과 비교한다
    const { stroke, background } = await spinner.evaluate((el) => {
      let node: Element | null = el.parentElement;
      let bg = 'rgba(0, 0, 0, 0)';
      while (node) {
        const c = getComputedStyle(node).backgroundColor;
        if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') {
          bg = c;
          break;
        }
        node = node.parentElement;
      }
      return { stroke: getComputedStyle(el).stroke, background: bg };
    });
    expect(stroke).not.toMatch(/^(none|transparent|rgba\(0, 0, 0, 0\))$/);
    expect(stroke).not.toBe(background);
    // 진짜 disabled 가 아니므로 GrayText 로 바뀌지 않는다
    await expect(sw).not.toHaveAttribute('disabled');
    held.release();
    await expect(spinner).toHaveCount(0);
  });
});
