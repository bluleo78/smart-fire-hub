import type { Locator, Page } from '@playwright/test';

import type { ProactiveMessage } from '../../../src/api/proactive';
import { createMessage } from '../../factories/ai-insight.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdRequests } from '../../fixtures/hold-api';
import { readFocusStyle } from '../../fixtures/keyboard-focus';

/** 종 버튼의 접근 가능한 이름 — 안 읽은 알림이 있으면 건수가 붙는다 */
const bellSelector = /AI 인사이트 알림|안 읽은 AI 인사이트/;

/** 지연 로딩되는 패널 코드 요청 — dev(.tsx)·preview(해시 .js) 모두 */
const isPanelChunk = (url: URL) => /AINotificationPanel[^/]*\.(tsx|js)$/.test(url.pathname);

/** 패널 코드 응답을 붙잡는다 — 돌려받은 함수를 부르면 놓는다(페이지가 닫힌 뒤의 continue 오류는 무시한다) */
async function holdPanelChunk(page: Page): Promise<() => void> {
  let release!: () => void;
  const released = new Promise<void>((r) => {
    release = r;
  });
  await page.route(isPanelChunk, async (route) => {
    await released;
    await route.continue().catch(() => {});
  });
  return release;
}

/**
 * AINotificationPanel (상단 종 아이콘 알림 패널) E2E 테스트
 * - AIStatusChip 의 Bell 버튼 → AINotificationPanel 렌더링 전체 흐름 커버.
 * - useProactiveMessages/useMarkAllAsRead/useMarkAsRead 훅 경로 함께 커버된다.
 *
 * 주의:
 * - authenticatedPage 는 로그인 후 '/' 홈에 진입한 상태로 제공된다.
 * - page.reload() 는 in-memory access token 을 잃어버리므로 사용하지 않는다.
 * - 대신 테스트 시작 전 mockApi 로 /proactive/messages 를 미리 등록한 뒤
 *   홈 페이지 내에서 종 아이콘을 눌러 패널을 연다. (unreadCount 는 0이어도 상관없음)
 */
test.describe('AI 인사이트 알림 패널', () => {
  // 종 아이콘은 AppLayout 헤더에 있으므로 홈 페이지로 이동 후 테스트
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.goto('/', { waitUntil: 'commit' });
  });

  /** 프로액티브 메시지 목록 모킹 데이터 — read/unread 혼합 */
  const messages = [
    {
      id: 1,
      userId: 1,
      executionId: 100,
      jobName: '일일 데이터 품질 리포트',
      title: '데이터 품질 이상 감지',
      content: {
        summary: '어제 대비 NULL 값이 25% 증가했습니다. 확인이 필요합니다.',
      },
      messageType: 'PROACTIVE_INSIGHT',
      read: false,
      // eslint-disable-next-line no-restricted-syntax -- epoch 숫자 인자(서버 날짜 문자열 아님, #691 대상 아님)
      createdAt: new Date(Date.now() - 3600_000).toISOString(),
    },
    {
      id: 2,
      userId: 1,
      executionId: 101,
      jobName: '주간 요약',
      title: '주간 데이터 요약 리포트',
      content: { summary: '금주 데이터셋 업로드 12건이 완료되었습니다.' },
      messageType: 'PROACTIVE_INSIGHT',
      read: true,
      // eslint-disable-next-line no-restricted-syntax -- epoch 숫자 인자(서버 날짜 문자열 아님, #691 대상 아님)
      createdAt: new Date(Date.now() - 86400_000).toISOString(),
    },
  ];

  /** 종 아이콘(Bell) 버튼 locator — 아이콘 전용이라 accessible name 에 'AI 인사이트' 포함 */

  test('종 아이콘 클릭 시 알림 목록이 표시된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 패널 open 시 호출되는 messages API 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);

    // 헤더의 종 아이콘 클릭 — AIStatusChip 내부의 Bell 버튼
    await page.getByRole('button', { name: bellSelector }).first().click();

    // 패널 다이얼로그 렌더링 확인 (role=dialog, aria-label='AI 인사이트 알림')
    const dialog = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    await expect(dialog).toBeVisible();

    // 메시지 목록에 두 제목이 모두 표시
    await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();
    await expect(page.getByText('주간 데이터 요약 리포트')).toBeVisible();
  });

  test('알림 상세 → 뒤로 가기 흐름이 동작한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    // 읽음 처리 API — 클릭 시 호출
    await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});

    await page.getByRole('button', { name: bellSelector }).first().click();
    await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();

    // 첫 번째 메시지 항목 클릭 → DetailView 로 이동
    await page.getByRole('button', { name: /데이터 품질 이상 감지/ }).click();

    // DetailView 의 '목록으로 돌아가기' 버튼이 노출되어야 함
    const backBtn = page.getByRole('button', { name: '목록으로 돌아가기' });
    await expect(backBtn).toBeVisible();

    // AI에게 물어보기 버튼도 DetailView 푸터에 렌더링됨
    await expect(page.getByRole('button', { name: /AI에게 물어보기/ })).toBeVisible();

    // 뒤로 가기 → 목록 복귀
    await backBtn.click();
    await expect(page.getByText('주간 데이터 요약 리포트')).toBeVisible();
  });

  test('전체 읽음 버튼 클릭 시 markAllAsRead API 가 호출된다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    // #351: '전체 읽음' 노출 조건이 "받아온 페이지 내 미읽음"에서 서버 전체 집계로 바뀌었다.
    // base.fixture가 0을 주므로 여기서 덮어쓴 뒤 재진입해 쿼리를 다시 태운다.
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 1 });
    const markAllCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/proactive/messages/read-all',
      {},
      { capture: true },
    );
    await page.goto('/', { waitUntil: 'commit' });

    await page.getByRole('button', { name: bellSelector }).first().click();
    // 목록 데이터가 로드된 뒤 '전체 읽음' 버튼이 렌더링됨 (unreadCount > 0 조건)
    await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();

    await page.getByRole('button', { name: /전체를 읽음 처리/ }).click();

    // markAllAsRead API 가 실제로 호출되었는지 검증
    const req = await markAllCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/proactive/messages/read-all');
  });

  test('ESC 키로 패널이 닫힌다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', []);

    await page.getByRole('button', { name: bellSelector }).first().click();
    const dialog = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    await expect(dialog).toBeVisible();

    // Escape 키 → onClose 호출 → 패널 닫힘
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible({ timeout: 3000 });
  });

  test('상세 보기에서 ESC 키로 목록으로 돌아간다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});

    await page.getByRole('button', { name: bellSelector }).first().click();
    await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();

    // 첫 번째 메시지 클릭 → 상세 보기로 이동
    await page.getByRole('button', { name: /데이터 품질 이상 감지/ }).click();
    await expect(page.getByRole('button', { name: '목록으로 돌아가기' })).toBeVisible();

    // 상세 보기 상태에서 Escape → 목록으로 복귀 (onClose 대신 setSelectedMessage(null))
    await page.keyboard.press('Escape');
    await expect(page.getByText('주간 데이터 요약 리포트')).toBeVisible({ timeout: 3000 });
  });

  test('읽음 메시지는 왼쪽 테두리 없이 표시된다', async ({ authenticatedPage: page }) => {
    // read: true 메시지만 포함
    const readMessages = [
      {
        id: 3,
        userId: 1,
        executionId: 200,
        jobName: '주간 요약',
        title: '읽은 알림 제목',
        content: { summary: '이미 읽은 알림입니다.' },
        messageType: 'PROACTIVE_INSIGHT',
        read: true,
        // eslint-disable-next-line no-restricted-syntax -- epoch 숫자 인자(서버 날짜 문자열 아님, #691 대상 아님)
        createdAt: new Date(Date.now() - 86400_000).toISOString(),
      },
    ];
    await mockApi(page, 'GET', '/api/v1/proactive/messages', readMessages);

    await page.getByRole('button', { name: bellSelector }).first().click();

    // 읽음 알림 제목이 표시된다
    await expect(page.getByText('읽은 알림 제목')).toBeVisible();

    // read: true → unreadCount = 0 → "전체 읽음 처리" 버튼이 표시되지 않아야 한다
    await expect(page.getByRole('button', { name: '전체 읽음 처리' })).not.toBeVisible();
  });

  test('알림이 없으면 빈 상태 메시지가 표시된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', []);

    await page.getByRole('button', { name: bellSelector }).first().click();

    // EmptyState 문구
    await expect(page.getByText('새 알림이 없습니다')).toBeVisible();
    await expect(
      page.getByText('AI 스마트 작업이 완료되면 여기에 표시됩니다'),
    ).toBeVisible();
  });

  // #520: 안 읽음 필터 탭 — API 파라미터 전달 + 목록 갱신 전체 파이프라인 검증
  test.describe('안 읽음 필터 탭 (#520)', () => {
    // "안 읽음" 탭 선택 시 서버로 unreadOnly=true 요청, "전체" 탭에서는 파라미터 없이 전체 요청
    test('안 읽음 탭 클릭 시 unreadOnly=true 파라미터로 API가 재호출되고 안 읽은 알림만 표시된다', async ({
      authenticatedPage: page,
    }) => {
      const capturedRequests: URLSearchParams[] = [];

      // unreadOnly 쿼리 파라미터에 따라 다른 응답을 주는 동적 라우트
      await page.route('**/api/v1/proactive/messages*', (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const url = new URL(route.request().url());
        capturedRequests.push(url.searchParams);
        const unreadOnly = url.searchParams.get('unreadOnly') === 'true';
        const body = unreadOnly ? messages.filter((m) => !m.read) : messages;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });

      await page.getByRole('button', { name: bellSelector }).first().click();

      // 초기 진입 = "전체" 탭 → 두 메시지 모두 표시
      await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();
      await expect(page.getByText('주간 데이터 요약 리포트')).toBeVisible();

      // "안 읽음" 탭 클릭
      await page.getByRole('tab', { name: /안 읽음/ }).click();

      // 안 읽은 메시지만 남고, 읽은 메시지는 사라진다
      await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();
      await expect(page.getByText('주간 데이터 요약 리포트')).not.toBeVisible();

      // 마지막 요청이 실제로 unreadOnly=true 를 담고 있었는지 검증
      const lastParams = capturedRequests[capturedRequests.length - 1];
      expect(lastParams.get('unreadOnly')).toBe('true');

      // 다시 "전체" 탭 클릭 → 전체 목록으로 복귀
      await page.getByRole('tab', { name: '전체' }).click();
      await expect(page.getByText('주간 데이터 요약 리포트')).toBeVisible();
    });

    test('안 읽음 탭에서 안 읽은 알림이 없으면 전용 빈 상태 문구가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      // 모두 읽음 처리된 메시지만 존재하는 상황
      const allReadMessages = messages.map((m) => ({ ...m, read: true }));

      await page.route('**/api/v1/proactive/messages*', (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const url = new URL(route.request().url());
        const unreadOnly = url.searchParams.get('unreadOnly') === 'true';
        const body = unreadOnly ? [] : allReadMessages;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });

      await page.getByRole('button', { name: bellSelector }).first().click();
      await expect(page.getByText('주간 데이터 요약 리포트')).toBeVisible();

      await page.getByRole('tab', { name: /안 읽음/ }).click();

      // 안 읽음 전용 EmptyState 문구
      await expect(page.getByText('안 읽은 알림이 없습니다')).toBeVisible();
      await expect(page.getByText('모든 알림을 확인했습니다')).toBeVisible();
    });
  });

  /**
   * WD-357: 패널은 종 아이콘 가운데에 맞춰 놓이는데, 휴대폰 폭에서는 종이 오른쪽에 있어 320px 패널의 오른쪽이
   * 화면 밖으로 나가 「닫기」·알림 시각이 잘렸다. 패널이 화면 안(좌우 여백 포함)에 들어오는지 좌표로 확인한다.
   */
  test.describe('휴대폰 폭 위치 보정 (WD-357)', () => {
    for (const width of [375, 390]) {
      test(`${width}px 에서 패널·「닫기」·알림 시각이 화면 안에 있다`, async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width, height: 760 });
        await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);

        await page.getByRole('button', { name: bellSelector }).first().click();
        const dialog = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
        await expect(dialog).toBeVisible();
        await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();

        const panel = (await dialog.boundingBox())!;
        expect(panel.x).toBeGreaterThanOrEqual(0);
        expect(panel.x + panel.width).toBeLessThanOrEqual(width);

        const close = (await page.getByRole('button', { name: '알림 패널 닫기' }).boundingBox())!;
        expect(close.x + close.width).toBeLessThanOrEqual(width);
        // 첫 알림의 시각(「1시간 전」)도 잘리지 않는다
        const time = (await dialog.getByText(/1시간 전/).first().boundingBox())!;
        expect(time.x + time.width).toBeLessThanOrEqual(width);

        // 화면 안에 보이는 「닫기」를 눌러 실제로 닫힌다
        await page.getByRole('button', { name: '알림 패널 닫기' }).click();
        await expect(dialog).toHaveCount(0);
      });
    }

    test('넓은 화면에서는 지금처럼 종 아이콘 가운데에 맞춘다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);

      const bell = page.getByRole('button', { name: bellSelector }).first();
      await bell.click();
      const dialog = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await expect(dialog).toBeVisible();
      await expect(page.getByText('데이터 품질 이상 감지')).toBeVisible();

      const panel = (await dialog.boundingBox())!;
      // 종을 감싼 위치 기준 요소의 가운데와 패널 가운데가 같다(보정 0)
      const anchorCenter = await dialog.evaluate((el) => {
        const r = (el as HTMLElement).offsetParent!.getBoundingClientRect();
        return r.left + r.width / 2;
      });
      expect(Math.abs(panel.x + panel.width / 2 - anchorCenter)).toBeLessThanOrEqual(1);
    });
  });

  // WD-422: 사용자 정의 패널이라 포커스 처리가 없어, 키보드로 열어도 포커스가 벨에 머물고 Esc·「닫기」로 닫으면 body 로 사라졌다.
  test.describe('키보드 포커스 (WD-422)', () => {
    test('키보드로 열면 포커스가 패널로 가고, Esc 로 닫으면 벨 버튼으로 돌아온다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      const bell = page.getByRole('button', { name: bellSelector }).first();
      await bell.focus();
      await page.keyboard.press('Enter');

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await expect(panel).toBeVisible();
      await expect(panel).toBeFocused();
      // 다음 Tab 은 패널 안 버튼으로 간다
      await page.keyboard.press('Tab');
      await expect(page.locator(':focus')).toHaveAttribute('aria-label', /읽음 처리|알림 패널 닫기/);

      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(bell).toBeFocused();
      // 포커스가 돌아왔으니 Enter 로 바로 다시 열 수 있다
      await page.keyboard.press('Enter');
      await expect(panel).toBeVisible();
    });

    test('「알림 패널 닫기」를 키보드로 누르면 벨 버튼으로 포커스가 돌아온다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      const bell = page.getByRole('button', { name: bellSelector }).first();
      await bell.focus();
      await page.keyboard.press('Enter');

      const close = page.getByRole('button', { name: '알림 패널 닫기' });
      await close.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeHidden();
      await expect(bell).toBeFocused();
    });

    test('상세에서 Esc 로 목록에 돌아오면 연 알림이 포커스를 받고, 한 번 더 Esc 로 닫으면 벨로 돌아온다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});
      const bell = page.getByRole('button', { name: bellSelector }).first();
      await bell.click();

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await panel.getByRole('button', { name: /데이터 품질 이상 감지/ }).click();
      await expect(panel.getByRole('button', { name: '목록으로 돌아가기' })).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(panel.getByRole('button', { name: /데이터 품질 이상 감지/ })).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(bell).toBeFocused();
    });

    // 상세 묶음은 프로그램 초점만 받는 자리라, 패널 루트처럼 고대비(forced-colors)에서도 전역 초점 outline 을 그리지 않는다.
    test('키보드로 알림을 열면 상세가 포커스를 받고 고대비에서도 테두리가 없으며, 다음 Tab 은 「목록으로 돌아가기」다 (WD-1756)', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});
      await page.getByRole('button', { name: bellSelector }).first().focus();
      await page.keyboard.press('Enter');

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await panel.getByRole('button', { name: /데이터 품질 이상 감지/ }).focus();
      await page.keyboard.press('Enter');

      const detail = panel.getByRole('group', { name: '데이터 품질 이상 감지' });
      await expect(detail).toBeFocused();
      const style = await readFocusStyle(detail);
      expect(style.focusVisible, '키보드로 열어 :focus-visible 이어야 제외 규칙을 시험한다').toBe(true);
      expect(style.outlineStyle).toBe('none');

      await page.keyboard.press('Tab');
      await expect(panel.getByRole('button', { name: '목록으로 돌아가기' })).toBeFocused();
    });

    test('바깥을 클릭해 닫으면 누른 곳의 포커스를 빼앗지 않는다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      const bell = page.getByRole('button', { name: bellSelector }).first();
      await bell.click();
      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await expect(panel).toBeVisible();

      await page.mouse.click(5, 400);
      await expect(panel).toBeHidden();
      await expect(bell).not.toBeFocused();
    });
  });

  // WD-1798: 「전체 읽음」·「더 보기」는 요청 중 disabled 가 되거나 사라져 초점이 body 로 떨어졌다.
  // 비활성·제거된 버튼의 초점과 다음 Tab 자리는 실제 브라우저만 정하므로 E2E 로 확인한다.
  test.describe('패널 버튼의 키보드 초점 (WD-1798)', () => {
    test('「전체 읽음」을 Enter 로 눌러도 요청 중에는 버튼이, 버튼이 사라지면 패널이 초점을 갖는다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 1 });
      await mockApi(page, 'PUT', '/api/v1/proactive/messages/read-all', {});
      // 요청 중 상태를 시간에 기대지 않고 보도록 응답을 붙잡는다
      const { release } = await holdRequests(page, '/api/v1/proactive/messages/read-all', 'PUT');
      // 안 읽음 수 1 을 다시 받도록 재진입한다
      await page.goto('/', { waitUntil: 'commit' });
      await page.getByRole('button', { name: bellSelector }).first().click();

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      const markAll = panel.getByRole('button', { name: /전체를 읽음 처리/ });
      await markAll.focus();
      await page.keyboard.press('Enter');

      // 잠긴 것(요청 중)을 먼저 확인한 뒤 초점을 본다 — 잠기기 전에 보면 거짓 통과한다
      await expect(markAll).toBeDisabled();
      await expect(markAll).toBeFocused();

      // 읽음 처리 뒤의 안 읽음 수는 0 — 버튼이 사라진다
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
      release();

      await expect(markAll).toHaveCount(0);
      await expect(panel).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(panel.getByRole('button', { name: '알림 패널 닫기' })).toBeFocused();
    });

    test('「더 보기」를 Enter 로 누르면 요청 중에는 버튼이, 받은 뒤에는 새로 받은 첫 알림이 초점을 갖는다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      const all = Array.from({ length: 80 }, (_, i) => ({ ...messages[1], id: i + 1, title: `알림 ${i + 1}번` }));
      // 서버처럼 limit 만큼만 돌려준다
      await page.route(
        (url) => url.pathname === '/api/v1/proactive/messages',
        (route) => {
          const limit = Number(new URL(route.request().url()).searchParams.get('limit'));
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(all.slice(0, limit)) });
        },
      );
      await page.getByRole('button', { name: bellSelector }).first().click();

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      const loadMore = panel.getByRole('button', { name: '더 보기' });
      await loadMore.focus();
      // 첫 페이지를 받은 뒤에 붙잡는다 — 다음 쪽 요청만 멈춘다
      const { release } = await holdRequests(page, '/api/v1/proactive/messages', 'GET');
      await page.keyboard.press('Enter');

      await expect(panel.getByRole('button', { name: '불러오는 중…' })).toBeFocused();
      release();

      const firstNew = panel.getByRole('button', { name: 'AI 인사이트: 알림 51번' });
      await expect(firstNew).toBeFocused();
      await expect(firstNew).toBeInViewport();
    });

    // 실패해도 목록·초점이 남아야 한다. 버튼이 안내로 바뀔 때의 초점 자리는 실제 브라우저가 정한다 (WD-1857)
    test('「더 보기」가 실패하면 보던 목록이 남고 「다시 시도」가 초점을 가지며, 다시 받으면 새 첫 알림으로 간다', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      const all = Array.from({ length: 80 }, (_, i) => ({ ...messages[1], id: i + 1, title: `알림 ${i + 1}번` }));
      // 전역 조회 설정이 한 번 자동 재시도하므로(lib/query-retry.ts) 두 번 실패시켜야 실패 상태가 된다.
      // 「다시 시도」는 다시 하면 나아질 수 있는 오류(5xx 등)에만 있다 (WD-1878)
      let failuresLeft = 2;
      // 서버처럼 limit 만큼만 돌려주되, 다음 쪽(limit 100)의 처음 조회만 실패시킨다
      await page.route(
        (url) => url.pathname === '/api/v1/proactive/messages',
        (route) => {
          const limit = Number(new URL(route.request().url()).searchParams.get('limit'));
          if (limit === 100 && failuresLeft > 0) {
            failuresLeft -= 1;
            return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '조회 실패' }) });
          }
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(all.slice(0, limit)) });
        },
      );
      await page.getByRole('button', { name: bellSelector }).first().click();

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await panel.getByRole('button', { name: '더 보기' }).focus();
      await page.keyboard.press('Enter');

      const retry = panel.getByRole('button', { name: '다시 시도' });
      await expect(retry).toBeFocused();
      await expect(retry).toBeInViewport();
      await expect(panel.getByRole('button', { name: 'AI 인사이트: 알림 50번' })).toHaveCount(1);

      await page.keyboard.press('Enter');

      const firstNew = panel.getByRole('button', { name: 'AI 인사이트: 알림 51번' });
      await expect(firstNew).toBeFocused();
      await expect(retry).toHaveCount(0);
    });
  });

  // WD-1765: 상세를 열면 목록이 사라져, 돌아오면 맨 위로 가고 연 알림을 다시 찾아야 했다.
  test('목록 아래쪽 알림을 열었다가 돌아오면 보던 스크롤 자리에서 그 알림이 포커스를 받는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const many = Array.from({ length: 25 }, (_, i) => ({ ...messages[1], id: i + 1, title: `알림 ${i + 1}번` }));
    await mockApi(page, 'GET', '/api/v1/proactive/messages', many);
    await page.getByRole('button', { name: bellSelector }).first().click();

    const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    const list = panel.getByRole('list', { name: 'AI 인사이트 알림 목록' });
    const item = panel.getByRole('button', { name: 'AI 인사이트: 알림 20번' });
    await item.scrollIntoViewIfNeeded();
    // 키보드로 연다 — focus 가 스크롤을 더 옮길 수 있어 자리는 초점을 준 뒤에 잰다
    await item.focus();
    const before = await list.evaluate((el) => el.scrollTop);
    expect(before, '스크롤해야 보이는 알림이어야 복원을 시험한다').toBeGreaterThan(0);
    await page.keyboard.press('Enter');

    await panel.getByRole('button', { name: '목록으로 돌아가기' }).click();

    await expect(item).toBeInViewport();
    await expect(item).toBeFocused();
    expect(await list.evaluate((el) => el.scrollTop)).toBe(before);
  });

  // WD-1765: 스크롤 자리만 되돌리면, 상세를 보는 사이 위에 쌓인 새 알림에 연 알림이 밀려나 보이지 않는다.
  test('상세를 보는 사이 새 알림이 위에 쌓여도, 돌아오면 연 알림이 보이고 포커스를 받는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const opened = { ...messages[0], id: 1, title: '연 알림' };
    const newer = Array.from({ length: 15 }, (_, i) => ({ ...messages[1], id: 100 + i, title: `새 알림 ${i + 1}번` }));
    await mockApi(page, 'GET', '/api/v1/proactive/messages', [opened]);
    await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});
    await page.getByRole('button', { name: bellSelector }).first().click();

    const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    const item = panel.getByRole('button', { name: /AI 인사이트: 연 알림/ });
    await expect(item).toBeVisible();
    // 열면 읽음 처리 뒤 목록을 다시 받는다 — 그 응답에 새 알림이 끼어 있다
    await mockApi(page, 'GET', '/api/v1/proactive/messages', [...newer, { ...opened, read: true }]);
    const refetched = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/proactive/messages');
    await item.click();
    await refetched;

    await panel.getByRole('button', { name: '목록으로 돌아가기' }).click();

    await expect(panel.getByRole('button', { name: /AI 인사이트: 새 알림/ })).toHaveCount(15);
    await expect(item).toBeInViewport();
    await expect(item).toBeFocused();
  });

  // WD-1765: 재조회 응답보다 먼저 돌아오면 초점을 준 뒤에 목록이 밀린다. 사용자가 스크롤했으면 그 자리를 지킨다.
  for (const { name, scrolls } of [
    { name: '연 알림을 다시 보이게 한다', scrolls: false },
    { name: '사용자가 그사이 스크롤했으면 끌어오지 않는다', scrolls: true },
  ]) {
    test(`돌아온 뒤에 새 알림이 위에 쌓이면 ${name}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const old = Array.from({ length: 25 }, (_, i) => ({ ...messages[0], id: i + 1, title: `알림 ${i + 1}번` }));
      const newer = Array.from({ length: 15 }, (_, i) => ({ ...messages[1], id: 100 + i, title: `새 알림 ${i + 1}번` }));
      await mockApi(page, 'GET', '/api/v1/proactive/messages', old);
      await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});
      await page.getByRole('button', { name: bellSelector }).first().click();

      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      const list = panel.getByRole('list', { name: 'AI 인사이트 알림 목록' });
      const item = panel.getByRole('button', { name: /AI 인사이트: 알림 1번/ });
      await expect(item).toBeVisible();
      // 읽음 처리 뒤의 재조회 응답을 붙잡아 둔다
      await mockApi(page, 'GET', '/api/v1/proactive/messages', [...newer, { ...old[0], read: true }, ...old.slice(1)]);
      const { release } = await holdRequests(page, '/api/v1/proactive/messages', 'GET');
      await item.click();
      await panel.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(item).toBeFocused();
      if (scrolls) await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));

      release();

      await expect(panel.getByRole('button', { name: /AI 인사이트: 새 알림/ })).toHaveCount(15);
      await expect(item).toBeFocused();
      if (scrolls) await expect(item).not.toBeInViewport();
      // 목록 높이가 소수 픽셀이라 1px 미만은 잘릴 수 있다
      else await expect(item).toBeInViewport({ ratio: 0.99 });
    });
  }

  // WD-1765: 누른 버튼이 패널과 함께 사라져 초점이 body 로 떨어졌다. 챗이 닫혀 있었으면 입력창이 이어받고, 챗을 닫을 때 벨로 돌아온다.
  for (const chatOpen of [true, false]) {
    test(`챗이 ${chatOpen ? '열린' : '닫힌'} 채 「AI에게 물어보기」를 눌러도 포커스를 잃지 않는다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
      await mockApi(page, 'PUT', '/api/v1/proactive/messages/1/read', {});
      await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
      await page.route(
        (url) => url.pathname === '/api/v1/ai/chat',
        (route) =>
          route.fulfill({
            headers: { 'content-type': 'text/event-stream' },
            body: 'data: {"type":"done","inputTokens":1,"outputTokens":1}\n\n',
          }),
      );
      const input = page.getByPlaceholder('메시지를 입력하세요...');
      if (chatOpen) {
        await page.getByRole('button', { name: /AI 상태/ }).click();
        await expect(input).toBeFocused();
      }
      const bell = page.getByRole('button', { name: bellSelector }).first();
      await bell.click();
      const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
      await panel.getByRole('button', { name: /데이터 품질 이상 감지/ }).click();

      await panel.getByRole('button', { name: 'AI에게 물어보기' }).click();

      await expect(panel).toBeHidden();
      if (chatOpen) {
        await expect(bell).toBeFocused();
      } else {
        await expect(input).toBeFocused();
        await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
        await expect(bell).toBeFocused();
      }
    });
  }

  // WD-1279: 패널을 lazy 로 읽게 되면서, 청크를 못 받으면(배포로 옛 청크 삭제·네트워크 끊김) 화면 전체가 오류 화면이 되지 않고
  // 패널만 닫히며 안내 토스트가 뜨는지 확인한다.
  // dev(src/components/ai/AINotificationPanel.tsx)·preview(assets/AINotificationPanel-<hash>.js) 모두 막도록 경로 이름으로 가른다.
  test('패널 코드를 못 받으면 화면은 그대로 두고 안내만 띄운다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    await page.route(isPanelChunk, (route) => route.abort());

    const bell = page.getByRole('button', { name: bellSelector }).first();
    await bell.click();

    await expect(page.getByText('알림을 불러오지 못했습니다. 페이지를 새로고침해 주세요.')).toBeVisible();
    // 패널은 닫힌 상태로 돌아가고, 헤더(벨)는 그대로 남는다 — PageErrorBoundary 폴백으로 바뀌지 않았다
    await expect(bell).toHaveAttribute('aria-expanded', 'false');
    await expect(bell).toBeVisible();
  });

  // WD-1279 리뷰 후속: 패널 코드를 받는 동안 벨은 열림(aria-expanded=true)인데 화면이 비고 Esc 도 안 먹던 틈 —
  // 그 자리에 로딩 상태를 알리고, 패널처럼 Esc(벨로 포커스 복귀)·바깥 클릭으로 닫히는지 확인한다.
  test('패널 코드를 받는 동안 로딩 상태를 알리고 Esc·바깥 클릭으로 닫힌다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    // 확인이 끝나면(실패해도) 놓는다
    const release = await holdPanelChunk(page);

    try {
      const bell = page.getByRole('button', { name: bellSelector }).first();
      const loading = page.getByRole('status').filter({ hasText: '알림을 불러오는 중…' });

      // 1) Esc — 닫히고 벨로 포커스가 돌아온다
      await bell.click();
      await expect(loading).toBeVisible();
      await expect(bell).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(loading).toHaveCount(0);
      await expect(bell).toHaveAttribute('aria-expanded', 'false');
      await expect(bell).toBeFocused();

      // 2) 바깥 클릭 — 닫히고, 청크가 나중에 와도 패널이 혼자 열리지 않는다
      await bell.click();
      await expect(loading).toBeVisible();
      // 로딩 자리 안을 누르면 남는다 (WD-1765)
      await loading.click();
      await expect(loading).toBeVisible();
      await expect(bell).toHaveAttribute('aria-expanded', 'true');
      await page.mouse.click(5, 300);
      await expect(loading).toHaveCount(0);
      await expect(bell).toHaveAttribute('aria-expanded', 'false');
      release();
      await page.waitForTimeout(300);
      await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toHaveCount(0);

      // 3) 벨을 다시 누르면 닫히지 않고(벨 클릭은 바깥 클릭이 아님) 받은 패널이 열린다
      await bell.click();
      await expect(bell).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeVisible();
    } finally {
      release();
    }
  });

  // WD-1308: 열린 패널에서 벨을 누르면 mousedown 의 바깥 클릭 닫기와 click 의 토글이 겹쳐 닫혔다 곧바로 다시 열렸다.
  test('열린 패널에서 벨을 누르면 패널이 닫히고 aria-expanded 가 false 가 된다 (WD-1308)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    const bell = page.getByRole('button', { name: bellSelector }).first();
    const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    await bell.click();
    await expect(panel).toBeVisible();
    await expect(bell).toHaveAttribute('aria-expanded', 'true');

    await bell.click();
    await expect(panel).toBeHidden();
    await expect(bell).toHaveAttribute('aria-expanded', 'false');

    // 왕복 — 다시 누르면 열린다
    await bell.click();
    await expect(panel).toBeVisible();
    await expect(bell).toHaveAttribute('aria-expanded', 'true');
  });

  test('벨 안의 아이콘을 눌러도 패널이 닫힌다 (WD-1308)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', messages);
    const bell = page.getByRole('button', { name: bellSelector }).first();
    const panel = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    await bell.click();
    await expect(panel).toBeVisible();

    await bell.locator('svg').first().click();
    await expect(panel).toBeHidden();
    // 애니메이션으로 가려진 것이 아니라 실제로 닫혀 상태가 false 여야 한다
    await expect(bell).toHaveAttribute('aria-expanded', 'false');
  });
});

/**
 * 낮은 화면에서의 패널 높이 (WD-2107)
 * 패널 높이가 480px 고정이라 휴대폰 가로 화면에서는 아래가 화면 밖으로 잘려 마지막 알림·상세의 버튼에 닿지 못했다.
 */
test.describe('AI 인사이트 알림 패널 — 낮은 화면 (WD-2107)', { tag: '@layout' }, () => {
  /** 알림 n건 — 상세 시험을 위해 긴 작업명·본문과 리포트 메타데이터를 선택해 넣는다 */
  const makeMessages = (count: number, extra: Partial<ProactiveMessage> = {}) =>
    Array.from({ length: count }, (_, i) => createMessage({ id: i + 1, title: `알림 ${i + 1}`, read: true, ...extra }));

  const openPanel = async (page: Page) => {
    await page.goto('/', { waitUntil: 'commit' });
    await page.getByRole('button', { name: bellSelector }).first().click();
    const dialog = page.getByRole('dialog', { name: 'AI 인사이트 알림' });
    await expect(dialog).toBeVisible();
    return dialog;
  };

  /** 패널의 아랫변 y — 화면 높이 이하여야 잘리지 않는다 */
  const bottomOf = async (dialog: Locator) => {
    const box = (await dialog.boundingBox())!;
    return box.y + box.height;
  };

  test('패널 코드를 받는 동안의 자리도 낮은 화면 안에 들어온다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages', []);
    await page.setViewportSize({ width: 812, height: 375 });
    const release = await holdPanelChunk(page);
    try {
      await page.goto('/', { waitUntil: 'commit' });
      await page.getByRole('button', { name: bellSelector }).first().click();
      const loading = page.getByRole('status').filter({ hasText: '알림을 불러오는 중' });
      await expect(loading).toBeVisible();
      await expect.poll(() => bottomOf(loading)).toBeLessThanOrEqual(375);
    } finally {
      release();
    }
  });

  test('알림 패널은 낮은 화면에서도 화면 안에 들어오고 마지막 알림까지 스크롤된다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await mockApi(page, 'GET', '/api/v1/proactive/messages', makeMessages(12));
    const dialog = await openPanel(page);
    await expect(dialog.getByRole('button', { name: 'AI 인사이트: 알림 1', exact: true })).toBeVisible();

    await expect.poll(() => bottomOf(dialog)).toBeLessThanOrEqual(390);
    await dialog.getByRole('list', { name: 'AI 인사이트 알림 목록' }).evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(dialog.getByRole('button', { name: 'AI 인사이트: 알림 12', exact: true })).toBeInViewport({ ratio: 1 });
  });

  test('알림 패널은 빈 상태에서도 화면 안이고, 창 높이를 바꾸면 따라간다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 812, height: 375 });
    await mockApi(page, 'GET', '/api/v1/proactive/messages', []);
    const dialog = await openPanel(page);
    await expect(dialog.getByText('새 알림이 없습니다')).toBeVisible();
    await expect.poll(() => bottomOf(dialog)).toBeLessThanOrEqual(375);

    // 연 채로 창을 키우면 원래 높이(480px)로, 다시 줄이면 화면 안으로
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(async () => (await dialog.boundingBox())!.height).toBe(480);
    await page.setViewportSize({ width: 812, height: 375 });
    await expect.poll(() => bottomOf(dialog)).toBeLessThanOrEqual(375);
  });

  test('낮은 화면의 상세 보기에서도 본문 끝과 아래 버튼까지 스크롤로 닿는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 812, height: 375 });
    // 최악의 경우 — 여러 줄 제목, 긴 작업명(200자), 긴 본문, 아래 버튼 두 개
    const [message] = makeMessages(1, {
      title: '아주 긴 알림 제목 '.repeat(12).trim(),
      jobName: '긴작업명'.repeat(50),
      content: { summary: `${'본문 문단입니다.\n\n'.repeat(30)}본문 마지막 줄` },
      jobId: 1,
      canViewReport: true,
    });
    await mockApi(page, 'GET', '/api/v1/proactive/messages', [message]);
    const dialog = await openPanel(page);
    await dialog.getByRole('button', { name: /^AI 인사이트: / }).click();
    await expect(dialog.getByRole('button', { name: '목록으로 돌아가기' })).toBeVisible();
    await expect.poll(() => bottomOf(dialog)).toBeLessThanOrEqual(375);

    // 사용자처럼 휠로만 내린다 — overflow-hidden 패널은 scrollIntoView 로는 닿지 않는 곳도 보여 거짓 통과한다
    const box = (await dialog.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const lastLine = dialog.getByText('본문 마지막 줄');
    const askButton = dialog.getByRole('button', { name: /AI에게 물어보기/ });
    await expect(async () => {
      await page.mouse.wheel(0, 200);
      await expect(lastLine).toBeInViewport({ ratio: 1, timeout: 200 });
    }).toPass({ timeout: 5000 });
    await expect(async () => {
      await page.mouse.wheel(0, 200);
      await expect(askButton).toBeInViewport({ ratio: 1, timeout: 200 });
    }).toPass({ timeout: 5000 });
    await expect(dialog.getByRole('button', { name: '리포트 보기' })).toBeInViewport({ ratio: 1 });
  });
});
