import { createJob, createReport, createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 목록 탭 E2E 테스트
 * - 행 클릭·빈 상태·탭 전환·더 보기·등급 배지·조회 실패 등 화면 판정은 vitest(ReportsPage.test.tsx)로 옮겼다(WD-1438).
 * - 여기에는 대표 렌더(@wiring)·키보드 열기(@input)·PDF 다운로드(@platform)·앱 셸 사이드바 활성(@flow)·line-clamp 높이(@layout)만 남긴다.
 */
const REPORTS = [createReport()];

const JOB = createJob({ id: 3, name: '월간 화재 통계' });

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 목록', () => {
  test('생성된 리포트가 목록에 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/reports', REPORTS);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [JOB]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/reports');

    await expect(page.getByRole('heading', { name: '리포트' })).toBeVisible();
    await expect(page.getByText('8월 화재 통계 리포트')).toBeVisible();
    // 제목 아래 요약 한 줄
    await expect(page.getByText('8월 화재 건수는 전월 대비 12% 감소했습니다.')).toBeVisible();
    // 잡 이름은 배지로만 — 링크가 아니어야 한다
    await expect(page.getByRole('link', { name: '월간 화재 통계' })).toHaveCount(0);
  });

  test('키보드만으로 리포트를 열 수 있다 — Tab 으로 제목 링크에 닿고 Enter 로 뷰어가 열린다 (WD-335)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/reports', REPORTS);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [JOB]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/3', JOB);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/3/executions/11/html', '<h1>리포트 본문</h1>');

    await page.goto('/ai-insights/reports');
    const titleLink = page.getByRole('link', { name: '8월 화재 통계 리포트' });
    await expect(titleLink).toHaveAttribute('href', '/ai-insights/jobs/3/executions/11/report');

    // 「생성된 리포트」 탭에서 Tab 을 눌러 가며 제목 링크에 포커스가 닿는지 본다(예전엔 PDF 다운로드로 건너뛰었다)
    await page.getByRole('tab', { name: '생성된 리포트' }).focus();
    let reached = false;
    for (let i = 0; i < 6 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await titleLink.evaluate((el) => el === document.activeElement);
    }
    expect(reached).toBe(true);

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/ai-insights\/jobs\/3\/executions\/11\/report$/);
  });

  test('PDF 는 서버가 준 파일 이름(리포트 제목)으로 저장되고, 헤더가 없을 때만 report-<실행번호>.pdf 다 (WD-345)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/reports', REPORTS);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [JOB]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    // 서버 규칙(WD-249): ASCII 대체 filename + UTF-8 filename*
    const pdf = await mockApi(page, 'GET', '/api/v1/proactive/jobs/3/executions/11/pdf', '%PDF-1.4', {
      capture: true,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition':
          "attachment; filename=\"8__________.pdf\"; filename*=UTF-8''8%EC%9B%94_%ED%99%94%EC%9E%AC_%ED%86%B5%EA%B3%84_%EB%A6%AC%ED%8F%AC%ED%8A%B8.pdf",
      },
    });

    await page.goto('/ai-insights/reports');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF 다운로드' }).click();
    expect((await download).suggestedFilename()).toBe('8월_화재_통계_리포트.pdf');
    expect(pdf.requests).toHaveLength(1);

    // 헤더가 없으면 예전 이름으로 대체
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/3/executions/11/pdf', '%PDF-1.4', {
      headers: { 'Content-Type': 'application/pdf' },
    });
    const fallback = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF 다운로드' }).click();
    expect((await fallback).suggestedFilename()).toBe('report-11.pdf');
  });

  test('양식 상세 편집 중에도 사이드바 리포트 메뉴가 활성으로 남는다', { tag: '@flow' }, async ({
    authenticatedPage: page,
  }) => {
    // 양식 상세는 구 경로(/ai-insights/templates/:id)를 그대로 쓰므로,
    // 메뉴 경로가 /ai-insights/reports 로 바뀐 뒤에도 별칭으로 활성 표시가 유지돼야 한다
    await mockApi(
      page,
      'GET',
      '/api/v1/proactive/templates/5',
      createTemplate({ id: 5, name: '월간 양식' }),
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/5');

    // 활성 항목은 aria-current="page" 로 표시된다
    await expect(page.getByRole('link', { name: '리포트', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('설명/스타일이 아주 길어도 헤더가 line-clamp로 제한되고 넘치지 않는다 (#513)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 회귀 방지: description/style에 오버플로우 처리(line-clamp)가 없으면
    // 헤더가 무한정 늘어나거나(설명) 줄바꿈 없이 잘려 사라진다(스타일)
    const LONG_TEXT = '설명'.repeat(200);
    const LONG_STYLE = 'A'.repeat(300);
    await mockApi(
      page,
      'GET',
      '/api/v1/proactive/templates/7',
      createTemplate({ id: 7, name: '긴 텍스트 양식', description: LONG_TEXT, style: LONG_STYLE }),
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/7');

    const description = page.getByText(LONG_TEXT);
    const style = page.getByText(LONG_STYLE);
    await expect(description).toBeVisible();
    await expect(style).toBeVisible();

    // line-clamp-2가 적용되면 실제 렌더 높이가 2줄 분량으로 제한된다 (문자열 전체 높이보다 훨씬 작음)
    const descriptionBox = await description.boundingBox();
    const styleBox = await style.boundingBox();
    expect(descriptionBox?.height ?? 0).toBeLessThan(60);
    expect(styleBox?.height ?? 0).toBeLessThan(60);

    // title 속성으로 전체 텍스트를 확인할 수 있어야 한다
    await expect(description).toHaveAttribute('title', LONG_TEXT);
    await expect(style).toHaveAttribute('title', LONG_STYLE);
  });
});
