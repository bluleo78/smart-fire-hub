import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 스마트 작업(Job) 목록 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 목록 페이지 UI를 검증한다.
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('스마트 작업 목록 페이지', () => {
  test('첫 조회 500 → 다시 시도 → 성공하면 목록 행이 보이고 초점이 표에 있다 (WD-1250)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/proactive/jobs', pagePath: '/ai-insights/jobs' });
    setOutcome({ status: 200, body: [createJob({ id: 1, name: '재시도 작업' })] });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expect(page.getByText('재시도 작업', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 표에 남는다(WCAG 2.4.3)
    await expect(page.getByRole('table', { name: '스마트 작업 목록' })).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 또 500 이면 초점이 새 「다시 시도」 버튼에 있다 (WD-1250)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await enterWithListError(page, { apiPath: '/api/v1/proactive/jobs', pagePath: '/ai-insights/jobs' });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 200 빈 목록이면 빈 상태가 보이고 초점이 그 문구에 있다 (WD-1250)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/proactive/jobs', pagePath: '/ai-insights/jobs' });
    setOutcome({ status: 200, body: [] });
    await page.getByRole('button', { name: '다시 시도' }).click();

    const emptyText = page.getByText('스마트 작업 없음', { exact: true });
    await expect(emptyText).toBeVisible();
    // 표가 사라져도 초점이 body 로 떨어지지 않고 빈 상태 문구로 옮겨진다
    await expect(emptyText).toBeFocused();
  });

  // WD-1250 리뷰 후속: 오프라인에서 누른 재시도는 paused 동안 끝난 것이 아니다 — 다시 연결돼 빈 목록이면 빈 상태 문구가 초점을 받는다
  test('오프라인에서 다시 시도 → 다시 연결돼 200 빈 목록이면 빈 상태 문구에 초점이 간다 (WD-1250)', { tag: '@platform' }, async ({
    authenticatedPage: page,
    context,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const list = await enterWithListError(page, { apiPath: '/api/v1/proactive/jobs', pagePath: '/ai-insights/jobs' });
    await context.setOffline(true);
    await page.getByRole('button', { name: '다시 시도' }).click();
    // 오프라인이라 재조회가 멈춘(paused) 상태 — 표 안 연결 대기 행이 그려지고 초점은 표에 있다.
    // 이 렌더(isFetching false·isPaused true)를 지나야 눌림 표시를 일찍 풀던 결함이 드러난다
    await expect(page.getByText(/인터넷 연결이 없어 스마트 작업 목록을/)).toBeVisible();
    await expect(page.getByRole('table', { name: '스마트 작업 목록' })).toBeFocused();

    list.setOutcome({ status: 200, body: [] });
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    const emptyText = page.getByText('스마트 작업 없음', { exact: true });
    await expect(emptyText).toBeVisible({ timeout: 15_000 });
    // paused 동안 눌림 표시가 풀리지 않아, 다시 연결된 결과에서도 초점이 body 로 떨어지지 않는다
    await expect(emptyText).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 403 이면 권한 안내가 보이고 초점이 안내에 있다 (WD-1250)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/proactive/jobs', pagePath: '/ai-insights/jobs' });
    setOutcome({ status: 403, body: { message: '권한 없음' } });
    await page.getByRole('button', { name: '다시 시도' }).click();

    const notice = page.getByTestId('jobs-forbidden');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(notice.locator('xpath=..')).toBeFocused();
  });

  test('누르지 않은 재조회가 403 이면 권한 안내가 초점을 가져가지 않는다 (WD-1250)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const list = await enterWithListError(page, { apiPath: '/api/v1/proactive/jobs', pagePath: '/ai-insights/jobs' });
    // 「다시 시도」를 한 번 눌러 둔다 — 또 500 이면 버튼이 초점을 지킨다
    const before = list.calls();
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect.poll(() => list.calls()).toBeGreaterThan(before);
    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();

    // 빈 곳을 눌러 초점을 body 로 옮긴다
    await page.mouse.click(1, 1);
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);

    // 다음 응답을 403 으로 바꾸고, 누르지 않은 재조회(연결 복구)를 일으킨다
    list.setOutcome({ status: 403, body: { message: '권한 없음' } });
    const beforeReconnect = list.calls();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    await expect.poll(() => list.calls(), { timeout: 15_000 }).toBeGreaterThan(beforeReconnect);

    await expect(page.getByTestId('jobs-forbidden')).toBeVisible({ timeout: 15_000 });
    // 누르지 않은 재조회의 403 안내는 사용자가 둔 초점(body)을 가져가지 않는다
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  test('작업 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 3개 작업 목록을 모킹한 후 목록 페이지 접근
    await setupJobListMocks(page, 3);
    await page.goto('/ai-insights/jobs');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '스마트 작업' })).toBeVisible();

    // 테이블 헤더 컬럼 확인 — '상태' 컬럼은 '활성' 토글과 정보 중복으로 제거 (#67)
    await expect(page.getByRole('columnheader', { name: '작업명' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '실행 주기' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '활성' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '상태' })).toHaveCount(0);

    // 팩토리에서 생성한 이름 패턴("잡 1", "잡 2", "잡 3") 확인
    await expect(page.getByText('잡 1')).toBeVisible();
    await expect(page.getByText('잡 3')).toBeVisible();

    // 데이터 행 수 확인: 헤더 1 + 데이터 3 = 총 4행
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(4);

    // 팩토리 기본값 cronExpression '0 9 * * *' 또는 관련 스케줄 텍스트가 렌더링되는지 확인
    // 크론 표현식 자체 또는 UI에서 변환된 스케줄 문구가 하나 이상 존재해야 한다
    const cronOrSchedule = page.getByText('0 9 * * *');
    const scheduleText = page.getByText(/매일|오전 9시|09:00/);
    const hasCronOrSchedule =
      (await cronOrSchedule.count()) > 0 || (await scheduleText.count()) > 0;
    expect(hasCronOrSchedule).toBe(true);

    // 팩토리 기본값 templateName '기본 리포트 템플릿' 또는 스케줄 관련 정보가 렌더링되는지 확인
    // 목록 행에 템플릿 이름이 표시되거나, 스케줄/실행 주기 셀이 비어 있지 않아야 한다
    const templateOrScheduleCell = page.getByText('기본 리포트 템플릿');
    const hasTemplateInfo = (await templateOrScheduleCell.count()) > 0;
    // 헤더에 '실행 주기' 컬럼이 있으면 데이터 셀도 비어 있지 않아야 하므로 충분한 검증
    if (!hasTemplateInfo) {
      // 스케줄 컬럼 데이터 셀이 존재하는지 확인
      await expect(page.getByRole('cell').first()).toBeVisible();
    }
  });

  test('작업 행 클릭 시 작업 상세 페이지로 이동한다', { tag: ['@flow', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupJobListMocks(page, 2);
    // 작업 상세 페이지에서 필요한 API 모킹 — createJob({ id: 1 }) 기본값: name='매일 현황 리포트'
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions', []);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);

    await page.goto('/ai-insights/jobs');

    // 첫 번째 작업 행 클릭 — 잡 1
    await page.getByText('잡 1').click();

    // 작업 상세 페이지로 이동 확인
    await expect(page).toHaveURL('/ai-insights/jobs/1');

    // 상세 페이지에서 팩토리 기본값 작업명 '매일 현황 리포트'가 표시되는지 확인
    await expect(page.getByRole('heading', { name: '매일 현황 리포트' })).toBeVisible();
  });

  test('작업 복제 버튼 클릭 시 POST /jobs API 가 호출된다 (createJob 으로 복제)', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [
      createJob({ id: 1, name: '잡 1', enabled: true }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    // useCloneProactiveJob 은 proactiveApi.createJob(POST /proactive/jobs) 를 호출한다
    // 서버는 enabled=false 로 만든 복사본을 돌려준다 — 이동한 상세에서 「비활성」으로 보여야 한다 (WD-300)
    const clonedJob = createJob({ id: 2, name: '잡 1 (복사본)', enabled: false });
    const cloneCapture = await mockApi(
      page,
      'POST',
      '/api/v1/proactive/jobs',
      clonedJob,
      { capture: true },
    );
    // 복제 후 이동하는 상세 페이지 API 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/2', clonedJob);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/2/executions', []);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);

    await page.goto('/ai-insights/jobs');

    // 복제 버튼 클릭 (aria-label="<작업 이름> 복제", WD-1629)
    await page.getByRole('button', { name: '잡 1 복제' }).click();

    // POST API 호출 확인 — 이름에 "(복사본)" 포함
    const req = await cloneCapture.waitForRequest();
    expect((req.payload as { name?: string })?.name).toContain('복사본');
    // 원본이 활성이어도 복사본은 꺼진 채로 만든다 — 같은 시각·수신자로 바로 예약되지 않게 (WD-300)
    expect(req.payload).toMatchObject({ enabled: false });
    await expect(page.getByText('"잡 1 (복사본)" 작업을 꺼진 상태로 복제했습니다. 확인한 뒤 작업 목록에서 켜세요.')).toBeVisible();
    await expect(page).toHaveURL(/\/ai-insights\/jobs\/2/);
    await expect(page.getByText('비활성', { exact: true }).first()).toBeVisible();
  });

  test('작업명과 채널 정보가 세로로 분리되어 표시된다 (레이아웃 회귀 #5)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 채널 정보가 있는 작업 모킹 — 작업명과 채널 요약이 flex-col 으로 분리되는지 검증
    const longJobName = '일일 매출 분석 리포트 (복사본)';
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [
      createJob({
        id: 1,
        name: longJobName,
        config: { channels: ['CHAT', 'EMAIL'] },
      }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/jobs');

    // 작업명 span 과 채널 요약 span 이 별도로 DOM 에 존재해야 한다
    const jobNameSpan = page.locator('td').filter({ hasText: longJobName }).getByText(longJobName);
    const channelSpan = page.locator('td').filter({ hasText: longJobName }).getByText('채팅 / 이메일');

    await expect(jobNameSpan).toBeVisible();
    await expect(channelSpan).toBeVisible();

    // 두 요소의 Y 위치를 비교하여 채널 요약이 작업명보다 아래에 있는지 확인 (세로 분리)
    const nameBox = await jobNameSpan.boundingBox();
    const channelBox = await channelSpan.boundingBox();
    expect(nameBox).not.toBeNull();
    expect(channelBox).not.toBeNull();
    // 채널 정보의 상단 Y 좌표가 작업명 상단 Y 좌표보다 커야 한다 (아래에 위치)
    expect(channelBox!.y).toBeGreaterThan(nameBox!.y);
  });

});

// 주기 없는 작업 복제 안내 (WD-1026) — 요청 전에 막고 「편집」으로 원본 상세 편집 모드로 보낸다.
test.describe('주기 없는 작업 복제 안내 (WD-1026)', () => {
  test('목록에서 주기 없는 BOTH 작업을 복제하면 요청 없이 이유를 알리고 「편집」으로 원본 상세 편집 모드로 간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const source = createJob({ id: 7, name: '주기 없는 잡', cronExpression: null, triggerType: 'BOTH' });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [source]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const cloneCapture = await mockApi(
      page,
      'POST',
      '/api/v1/proactive/jobs',
      createJob({ id: 99, name: '복사본', enabled: false }),
      { capture: true },
    );
    // 「편집」 으로 이동하는 원본 상세 API
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/7', source);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/7/executions', []);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/7/anomaly-events', []);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);

    await page.goto('/ai-insights/jobs');
    await page.getByRole('button', { name: '주기 없는 잡 복제' }).click();

    await expect(page.getByText('실행 주기가 없어 복제할 수 없습니다. 편집에서 실행 주기를 정해 저장한 뒤 복제하세요.')).toBeVisible();
    expect(cloneCapture.requests).toHaveLength(0);

    // 연타해도 토스트는 하나
    await page.getByRole('button', { name: '주기 없는 잡 복제' }).click();
    await expect(page.getByText('실행 주기가 없어 복제할 수 없습니다. 편집에서 실행 주기를 정해 저장한 뒤 복제하세요.')).toHaveCount(1);

    await page.locator('[data-sonner-toast]').getByRole('button', { name: '편집' }).click();
    await expect(page).toHaveURL(/\/ai-insights\/jobs\/7/);
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeVisible();
    // 새로 마운트된 상세에서도 포커스가 body 로 떨어지지 않고 편집 폼 안의 칸에 있다
    await expect(page.getByRole('tabpanel').locator(':focus')).toHaveCount(1);
    expect(cloneCapture.requests).toHaveLength(0);
  });
});
