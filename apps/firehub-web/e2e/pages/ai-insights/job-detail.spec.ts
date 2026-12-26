import { createJob, createJobExecution, createTemplates } from '../../factories/ai-insight.factory';
import { createDataset } from '../../factories/dataset.factory';
import { mockProactivePermissions, setupJobDetailMocks, setupNewJobMocks } from '../../fixtures/ai-insight.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';
import { expectNoHorizontalOverflow } from '../../fixtures/long-unbroken-name';

/**
 * 스마트 작업(Job) 상세 페이지 E2E 테스트
 * - 대표 정상 흐름(@wiring)과, happy-dom 이 잴 수 없는 입력(포커스)·기하(뷰포트 폭·숨김 CSS) 검증만 남긴다.
 * - 문구·payload·요청 수·권한·모드 전환 같은 나머지 검증은 src/pages/ai-insights/ProactiveJobDetailPage.more.test.tsx 로 옮겼다(WD-1438).
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('스마트 작업 상세 페이지', () => {
  test('작업 정보가 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 잡 ID 1 상세 페이지 모킹
    await setupJobDetailMocks(page, 1);

    await page.goto('/ai-insights/jobs/1');

    // 작업명이 헤더에 표시되는지 확인 (팩토리 기본값: "매일 현황 리포트")
    await expect(page.getByRole('heading', { name: '매일 현황 리포트' })).toBeVisible();

    // 헤더 영역 내 활성 뱃지 확인 (enabled: true 기본값)
    // header와 overview 탭 두 곳에 모두 표시될 수 있으므로 header로 범위를 좁힌다
    await expect(page.locator('header').locator('[data-slot="badge"]').filter({ hasText: '활성' })).toBeVisible();

    // 탭 목록 확인
    await expect(page.getByRole('tab', { name: '개요' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '실행 이력' })).toBeVisible();

    // 팩토리 기본값 cronExpression '0 9 * * *' 또는 변환된 스케줄 설명이 표시되는지 확인
    const cronText = page.getByText('0 9 * * *');
    const scheduleDesc = page.getByText(/매일|오전 9시|09:00|스케줄/);
    const hasCron = (await cronText.count()) > 0 || (await scheduleDesc.count()) > 0;
    expect(hasCron).toBe(true);

    // 팩토리 기본값 templateName '기본 리포트 템플릿'이 페이지 어딘가에 표시되는지 확인
    await expect(page.getByText('기본 리포트 템플릿')).toBeVisible();
  });

  test('실행 이력의 시작 시각 링크로 키보드(Tab·Enter)만으로 실행 상세를 연다 (WD-436)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 행 클릭은 마우스로만 열려 키보드 사용자는 실행 상세에 들어갈 수 없었다 — 시작 시각이 링크가 되어 Tab 으로 닿아야 한다
    const execution = createJobExecution({ id: 5, jobId: 1, status: 'COMPLETED' });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions', [execution]);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/5', execution);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/5/html', '', { status: 404 });

    await page.goto('/ai-insights/jobs/1?tab=executions');

    const link = page.getByRole('row').nth(1).getByRole('link');
    await expect(link).toHaveAttribute('href', '/ai-insights/jobs/1/executions/5');
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL('/ai-insights/jobs/1/executions/5');
  });

  // 모니터링 탭 패널은 forceMount 라 다른 탭에서도 DOM 에 있다 — 개요 탭에서는 CSS(data-[state=inactive]:hidden)로 화면·접근성 트리에서 숨어야 한다.
  // 숨김이 CSS 라 happy-dom 이 못 봐 vitest 로 옮기지 못했다. 같은 시험이 숫자 칸 오류가 탭을 오가도 풀리지 않는 것도 본다(WD-906 후속).
  test('개요 탭에서는 모니터링 패널의 칸이 화면·접근성 트리에서 숨고 숫자 칸 오류는 풀리지 않는다 (WD-906)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const job = createJob({
      id: 1,
      config: {
        channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
        anomaly: {
          enabled: true,
          metrics: [{ id: 'm-1', name: '활성 사용자 수', source: 'system', metricKey: 'active_user_count', pollingInterval: 120 }],
          sensitivity: 'medium',
          cooldownMinutes: 45,
        },
      },
    });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', job);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions', []);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', createTemplates());
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/anomaly-events', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ id: 1, name: '소방 데이터셋' })]));

    await page.goto('/ai-insights/jobs/1');
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('tab', { name: /모니터링/ }).click();
    const cooldown = page.locator('#cooldown');
    await cooldown.fill('1e');
    await expect(cooldown).toHaveAttribute('aria-invalid', 'true');

    // 개요 탭으로 갔다 와도 오류는 풀리지 않는다 — 모니터링 패널은 언마운트하지 않지만(forceMount) 개요 탭에서는 숨어야 한다
    await page.getByRole('tab', { name: '개요' }).click();
    await expect(cooldown).toBeHidden();
    await expect(page.getByRole('tabpanel', { name: /모니터링/ })).toHaveCount(0);
    await expect(page.getByRole('tabpanel', { name: '개요' })).toBeVisible();
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeDisabled();
    await page.getByRole('tab', { name: /모니터링/ }).click();
    await expect(cooldown).toHaveValue('1e');
  });
});

// WD-295: 좁은 화면(390px)에서 머리글 버튼 줄이 화면 밖으로 넘쳐 「삭제」가 잘리고 본문이 가로로 밀리던 회귀를 막는다.
test.describe('스마트 작업 상세 — 모바일 머리글', () => {
  test('320px 폭(재배치 기준, #345)에서 복제·지금 실행·편집·삭제가 모두 화면 안에 있고 본문이 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await setupJobDetailMocks(page, 1);

    await page.goto('/ai-insights/jobs/1');
    await expect(page.getByRole('heading', { name: '매일 현황 리포트' })).toBeVisible();

    // 네 버튼의 오른쪽 끝이 모두 화면 폭(320) 안에 있어야 한다 — 이전에는 「삭제」가 382~430 에 걸쳤다.
    const header = page.locator('header').filter({ has: page.getByRole('heading', { name: '매일 현황 리포트' }) });
    for (const name of ['복제', '지금 실행', '편집', '삭제']) {
      const box = await header.getByRole('button', { name, exact: true }).boundingBox();
      expect(box, `${name} 버튼 위치`).not.toBeNull();
      expect(box!.x + box!.width, `${name} 버튼 오른쪽 끝`).toBeLessThanOrEqual(320);
    }

    // 본문(main)이 가로로 스크롤되지 않아야 한다.
    const overflow = await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

// WD-2097 리뷰 후속: 폭 390 에서 메트릭 이름이 한 글자씩 세로로 눌리던 것을 막는다 — 줄 수·위치는 happy-dom 이 재지 못한다(@layout).
test.describe('스마트 작업 상세 — 모니터링 메트릭 행 모바일 폭', () => {
  test('390px 폭에서 메트릭 이름은 한 줄이고 폴링 주기·삭제가 다음 줄로 내려간다 (WD-2097)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupJobDetailMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({
      id: 1,
      triggerType: 'ANOMALY',
      config: {
        channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
        anomaly: {
          enabled: true,
          metrics: [{ id: 'm-1', name: '파이프라인 실패율', source: 'system', metricKey: 'pipeline_failure_rate', pollingInterval: 30 }],
          sensitivity: 'medium',
          cooldownMinutes: 45,
        },
      },
    }));

    await page.goto('/ai-insights/jobs/1');
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('tab', { name: /모니터링/ }).click();

    // 이상 탐지 이력 표에도 같은 이름이 있어 메트릭 행의 span 만 고른다
    const name = page.locator('span').filter({ hasText: /^파이프라인 실패율$/ });
    const interval = page.getByLabel('폴링 주기', { exact: true });
    const remove = page.getByRole('button', { name: '파이프라인 실패율 메트릭 삭제' });
    await expect(interval).toBeVisible();
    const [nameBox, intervalBox, removeBox] = [await name.boundingBox(), await interval.boundingBox(), await remove.boundingBox()];
    // text-sm 한 줄은 20px — 두 줄(40px)이면 눌린 것이다
    expect(nameBox!.height, '이름 높이').toBeLessThan(30);
    expect(intervalBox!.y, '폴링 주기는 이름 아래 줄').toBeGreaterThanOrEqual(nameBox!.y + nameBox!.height);
    expect(removeBox!.y, '삭제는 이름 아래 줄').toBeGreaterThanOrEqual(nameBox!.y + nameBox!.height);
    expect(removeBox!.x + removeBox!.width, '삭제 버튼 오른쪽 끝').toBeLessThanOrEqual(390);
    await expectNoHorizontalOverflow(page);

    // 이름·폴링 주기만 한 줄에 들어가는 중간 폭에서도 삭제 버튼이 혼자 다음 줄로 떨어지지 않는다
    for (const width of [460, 480, 500, 520]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(async () => {
          const [i, r] = [await interval.boundingBox(), await remove.boundingBox()];
          return r!.y < i!.y + i!.height && r!.x > i!.x;
        }, { message: `폭 ${width}: 삭제가 폴링 주기 오른쪽 같은 줄` })
        .toBe(true);
    }
  });
});

// WD-1550 완료 기준 3번: 실행 상태 줄이 좁은 폭에서 넘치지 않는다 — 긴 사유 + 「실행 상세」 링크 조합이
// 줄을 밖으로 밀던 회귀를 막는다. happy-dom 은 폭·넘침을 재지 못해 E2E 로 남긴다(@layout).
test.describe('스마트 작업 상세 — 실행 상태 줄 모바일 폭', () => {
  test('320px 폭에서 긴 사유의 실행 상태 줄이 화면 안에 있고 본문이 가로로 넘치지 않는다 (WD-1550)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await setupJobDetailMocks(page, 1);
    // 마지막 실행이 있어야 헤더 아래 실행 상태 줄이 그린다 — 사유를 길게 해 줄바꿈·넘침을 겨눈다.
    await mockApi(
      page,
      'GET',
      '/api/v1/proactive/jobs/1',
      createJob({
        id: 1,
        lastExecution: createJobExecution({
          id: 9,
          jobId: 1,
          status: 'FAILED',
          deliveredChannels: [],
          errorMessage:
            '이메일 발송 실패: SMTP 연결 거부 — 받는 주소가 유효하지 않아 전체 발송이 중단되었습니다. 사유가 아주 길어져도 칸 안에서 줄바꿈되어야 한다.',
        }),
      }),
    );

    await page.goto('/ai-insights/jobs/1');
    const reason = page.getByTestId('job-execution-reason');
    await expect(reason).toBeVisible();
    // 긴 사유가 줄 안에서 줄바꿈된다 — white-space: nowrap 이 들어와도 본문 넘침으로 이어진다.
    await expect(reason).toHaveCSS('white-space', 'normal');

    // 「실행 상세」 링크의 오른쪽 끝이 화면 폭(320) 안에 있어야 한다.
    const link = page.getByRole('link', { name: '실행 상세' });
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box, '실행 상세 링크 위치').not.toBeNull();
    expect(box!.x + box!.width, '실행 상세 링크 오른쪽 끝').toBeLessThanOrEqual(320);

    // 본문(main)이 가로로 스크롤되지 않아야 한다.
    const overflow = await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

// 주기 없는 작업 복제 안내 (WD-1026) — 요청 전 막기·토스트 「편집」 동작은 vitest 로 옮겼고, 편집 폼 첫 칸으로 포커스가 가는지만 남긴다.
test.describe('주기 없는 작업 복제 안내 (WD-1026)', () => {
  /** 원본 작업을 모킹한다 (나중 등록이 우선이라 기본 모킹을 덮어쓴다) */
  async function setupSource(page: import('@playwright/test').Page, overrides: Parameters<typeof createJob>[0]) {
    await setupJobDetailMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1, ...overrides }));
  }

  test('실행 이력 탭에서 토스트 「편집」을 누르면 개요 탭으로 옮겨 편집 모드가 되고 첫 칸에 포커스가 간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupSource(page, { cronExpression: null, triggerType: 'BOTH' });
    await page.goto('/ai-insights/jobs/1?tab=executions');
    await page.getByRole('button', { name: '복제' }).click();
    await page.locator('[data-sonner-toast]').getByRole('button', { name: '편집' }).click();

    await expect(page).toHaveURL(/tab=overview/);
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeVisible();
    // 포커스가 body 로 떨어지지 않고 편집 폼 안의 칸에 있다
    await expect(page.getByRole('tabpanel').locator(':focus')).toHaveCount(1);
  });
});

/**
 * WD-1936 — 저장을 기다리는 동안의 잠금. 상태·문구·취소 잠금은 vitest 가 보고,
 * 여기는 happy-dom 이 흉내 내지 못하는 inert 의 클릭 차단·Tab 건너뛰기와 초점 유지만 본다.
 */
test.describe('WD-1936 — 저장 중 편집 칸 잠금', () => {
  test('저장을 기다리는 동안 칸이 눌리지 않고 초점은 저장 버튼에 남으며, 실패하면 이어서 고칠 수 있다 (WD-1936)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupJobDetailMocks(page, 1);
    // 저장(PUT)은 release() 를 부를 때까지 붙잡았다가 500 으로 돌려준다
    const { release } = await holdApi(page, 'PUT', '/api/v1/proactive/jobs/1', 500, { status: 500, message: '저장 실패' });

    await page.goto('/ai-insights/jobs/1');
    await page.getByRole('button', { name: '편집' }).click();
    const prompt = page.locator('#job-prompt');
    await prompt.fill('보낸 프롬프트');

    await page.getByRole('button', { name: '저장', exact: true }).click();
    const saving = page.getByRole('button', { name: '저장 중...' });
    await expect(saving).toBeFocused();

    // 잠긴 칸의 가운데를 실제 마우스로 눌러 쳐도 들어가지 않는다(locator.click 은 잠긴 요소를 기다려 쓰지 않는다)
    await prompt.scrollIntoViewIfNeeded();
    const box = await prompt.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.keyboard.type('그사이 쓴 글');
    await expect(prompt).toHaveValue('보낸 프롬프트');
    await expect(prompt).not.toBeFocused();

    // Tab 으로도 잠긴 개요 패널에는 들어가지 않는다
    const panel = prompt.locator('xpath=ancestor::*[@role="tabpanel"][1]');
    await saving.focus();
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      expect(await panel.evaluate((el) => el.contains(document.activeElement))).toBe(false);
    }
    // Tab 이 실제로 움직였는지 — 초점이 제자리면 위 단언이 헛통과한다
    await expect(saving).not.toBeFocused();

    release();
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeVisible();
    await prompt.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 이어 씀');
    await expect(prompt).toHaveValue('보낸 프롬프트 이어 씀');
  });
});

// 새 작업의 개요 패널은 내리지 않고 CSS 로 숨긴다(WD-1942) — happy-dom 은 그 숨김을 재지 못한다.
test.describe('새 작업 개요 탭 숨김 (WD-1942)', () => {
  test('모니터링 탭에서는 작업 이름 칸이 숨고 개요로 돌아오면 다시 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    await page.goto('/ai-insights/jobs/new');
    const name = page.locator('#job-name');
    await expect(name).toBeVisible();

    await page.getByRole('tab', { name: /모니터링/ }).click();
    await expect(page.getByRole('switch', { name: '이상 탐지' })).toBeVisible();
    // 칸은 DOM 에 남은 채(내려가지 않음) 화면에서만 빠져야 한다
    await expect(name).toBeAttached();
    await expect(name).toBeHidden();

    await page.getByRole('tab', { name: '개요' }).click();
    await expect(name).toBeVisible();
  });
});

// 이슈 #640 — 앱 셸 사이드바 링크가 작업 폼의 미저장 이탈 가드에 걸리는지. 가드 로직(취소·확정·변경 없음 대조)은 vitest(ProactiveJobDetailPage.more.test.tsx)가 화면 옆 일반 링크로 보고,
// 실제 사이드바 배선은 앱 셸이 있는 이 E2E 한 건만 지킨다(WD-1438).
test.describe('이슈 #640 — 사이드바 SPA 네비게이션 이탈 가드', () => {
  test('작업명 입력 후 사이드바 "쿼리" 링크 클릭 시 이탈 확인 다이얼로그가 표시되고 URL이 유지된다', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    await page.goto('/ai-insights/jobs/new');
    await expect(page.getByRole('heading', { name: '새 스마트 작업' })).toBeVisible();

    await page.locator('#job-name').fill('exp-job-43-unsaved-test');
    await expect(page.getByText('미저장 변경사항')).toBeVisible();

    // 사이드바 "쿼리" 링크 클릭 — useUnsavedChangesGuard 의 document click capture 가 가로채야 한다
    await page.getByRole('navigation').getByRole('link', { name: '쿼리' }).click();

    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/ai-insights/jobs/new');
  });
});

// 브라우저 시간대가 UTC 인 컨테이너에서 서울 작업의 마지막 실행이 작업 시간대로 보이는지 (WD-1077·1097·1101·1175 대표).
// vitest 는 TZ=Asia/Seoul 이라 이 조합(브라우저 UTC + 서울 작업)을 만들 수 없어 @platform 으로 남긴다(WD-1438).
test.describe('브라우저 UTC 에서 작업 시간대 표시 (WD-1097)', () => {
  test.use({ timezoneId: 'UTC' });

  test('브라우저가 UTC 여도 마지막 실행은 작업 시간대(KST) 날짜·시각으로 보인다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    // 16:39:05 UTC = 다음 날 01:39 KST — 브라우저 시간으로 찍으면 날짜가 하루 앞서 보이던 재현 조건
    await setupJobDetailMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({
      id: 1,
      lastExecutedAt: '2026-11-24T16:39:05',
      nextExecuteAt: '2026-11-25T00:00:00',
      timezone: 'Asia/Seoul',
      cronExpression: '0 9 * * *',
    }));
    await page.goto('/ai-insights/jobs/1');

    const value = page.getByText('마지막 실행', { exact: true }).locator('xpath=following-sibling::div[1]');
    await expect(value).toHaveText(/2026-11-25.*01:39 KST$/);
    await expect(value).not.toContainText('오후 4:39');
  });
});
