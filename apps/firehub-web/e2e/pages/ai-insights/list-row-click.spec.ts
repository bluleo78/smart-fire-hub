import type { Locator, Page } from '@playwright/test';

import { createJob, createReport, createTemplate } from '../../factories/ai-insight.factory';
import {
  mockProactivePermissions,
  setupExecutionDetailMocks,
  setupJobDetailWithExecutionsMocks,
  setupJobListMocks,
  setupTemplateListMocks,
} from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen, waitForAuxClick } from '../../fixtures/row-click';

/**
 * AI 인사이트 목록 행 클릭 판정 (WD-1291)
 * - 작업 목록·실행 이력·리포트 목록·내장 양식 카드·사용자 양식 카드가 WD-1290 의 도우미(rowClickProps)를 쓴다.
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 * - 판정이 포인터 입력(끌기·보조 버튼)에 달려 happy-dom 으로 잴 수 없어 모든 테스트에 @input 을 단다.
 */

// 쓰기 권한 사용자를 전제로 한다(실행·복제 버튼은 proactive:write 가 있어야 보인다, WD-133).
// window.open 감시도 모든 묶음에 필요해 여기서 한 번 심는다(WD-1291).
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
  await spyWindowOpen(page);
});

/** 같은 탭 이동·새 탭 판정 공통 다섯 테스트 — 대상마다 화면 준비·끌기 칸·상세 경로만 다르다. */
interface Target {
  /** 목록 화면을 모킹하고 연다(spyWindowOpen 은 호출 전에 심어져 있다) */
  open: (page: Page) => Promise<void>;
  /** 끌기·클릭 대상(링크·버튼이 아닌 글자 칸 또는 문단) */
  cell: (page: Page) => Locator;
  /** 목록 화면 경로(이동하지 않았음을 확인) */
  listUrl: string;
  /** 상세 경로(새 탭 인자·같은 탭 이동 확인) */
  detailUrl: (page: Page) => Promise<string>;
  /** 클릭 위치 — 칸 안에 링크가 있으면(실행 이력) 링크 바깥 여백을 눌러야 행 판정을 시험한다. 없으면 칸 가운데 */
  clickPosition?: { x: number; y: number };
  /** 일반 클릭이 이동한 뒤 상세 화면이 요청하는 API 모킹 */
  mockDetail: (page: Page) => Promise<void>;
}

function defineCommonTests(targets: Target) {
  test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    await dragSelect(page, targets.cell(page));
    // 이동이 있다면 비동기로 일어나므로 잠깐 기다린 뒤 URL 을 본다(즉시 단언은 이동 전이라 항상 통과한다).
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(targets.listUrl);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    // 상세를 모킹해 둔다 — 안 해 두면 잘못 이동한 상세가 오류로 목록에 되돌아와 「이동 안 함」 단언이 헛통과한다.
    await targets.mockDetail(page);
    const cell = targets.cell(page);
    await selectCellText(cell);
    await cell.click({ modifiers: ['Shift'], position: targets.clickPosition });
    await page.waitForTimeout(300);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(targets.listUrl);
  });

  test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await targets.cell(page).click({ modifiers: ['ControlOrMeta'], position: targets.clickPosition });
    const popup = await popupPromise;
    // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
    await popup.close();
    expect(await readOpened(page)).toEqual([[await targets.detailUrl(page), '_blank', 'noopener']]);
    await expect(page).toHaveURL(targets.listUrl);
  });

  test('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await targets.cell(page).click({ button: 'middle', position: targets.clickPosition });
    const popup = await popupPromise;
    await popup.close();
    expect(await readOpened(page)).toEqual([[await targets.detailUrl(page), '_blank', 'noopener']]);
    await expect(page).toHaveURL(targets.listUrl);
  });

  test('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    await targets.mockDetail(page);
    const expected = await targets.detailUrl(page);
    await targets.cell(page).click({ position: targets.clickPosition });
    await expect(page).toHaveURL(expected);
  });
}

// 작업 목록은 검색어·필터를 URL 에 두지 않는다(?view=workspace 뿐) — 그래서 「목록 유지」는 목록 경로 그대로만 단언한다.
const JOB_LIST_URL = '/ai-insights/jobs';

test.describe('스마트 작업 목록 행 클릭 (WD-1291)', () => {
  async function openJobList(page: Page) {
    await setupJobListMocks(page, 2);
    await page.goto(JOB_LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  }

  defineCommonTests({
    open: openJobList,
    // 「실행 주기」 칸(0: 작업명, 1: 실행 주기) — 링크·버튼이 없는 글자 칸
    cell: (page) => page.getByRole('row').nth(1).getByRole('cell').nth(1),
    listUrl: JOB_LIST_URL,
    detailUrl: async () => '/ai-insights/jobs/1',
    mockDetail: async (page) => {
      await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1 }));
      await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions', []);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    },
  });

  test('실행 버튼 가운데 클릭은 새 탭을 열지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openJobList(page);
    await page.getByRole('row').nth(1).getByRole('button', { name: '지금 실행' }).click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(JOB_LIST_URL);
  });

  test('활성 스위치 칸 여백 가운데 클릭은 새 탭을 열지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openJobList(page);
    // 스위치를 감싼 span 의 모서리(둥근 스위치 버튼 바깥)를 가운데 클릭한다 — 이 칸은 click 만 막고 auxclick 은 행으로 새던 자리.
    const wrapper = page.getByRole('row').nth(1).getByRole('switch').locator('..');
    await wrapper.click({ button: 'middle', position: { x: 2, y: 2 } });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(JOB_LIST_URL);
  });

  test('이름 링크 가운데 클릭은 window.open 을 부르지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 링크 가운데 클릭의 브라우저 기본 동작(새 탭)은 모킹 없는 탭의 401 로그아웃을 일으켜 URL 판정을 흐리므로 막는다.
    await page.addInitScript(() => window.addEventListener('auxclick', (e) => e.preventDefault(), true));
    await openJobList(page);
    await page.getByRole('row').nth(1).getByRole('link').first().click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
  });
});

// 실행 이력은 작업 상세의 탭이라 목록 URL 에 ?tab=executions 가 들어 있다 — 새 탭을 열어도 이 URL 이 그대로여야 한다.
const EXECUTIONS_URL = '/ai-insights/jobs/1?tab=executions';

test.describe('실행 이력 행 클릭 (WD-1291)', () => {
  defineCommonTests({
    open: async (page) => {
      await setupJobDetailWithExecutionsMocks(page, 1, 3);
      await page.goto(EXECUTIONS_URL);
      await expect(page.getByRole('row')).toHaveCount(4);
    },
    // 「실행 시간」 칸(시작 시각 글자 + 링크) — 끌기는 칸 여백에서 시작해 글자 위로 지나간다
    cell: (page) => page.getByRole('row').nth(1).getByRole('cell').nth(0),
    listUrl: EXECUTIONS_URL,
    // 칸 왼쪽 여백 — 시작 시각 링크 위를 누르면 링크 기본 동작이라 행 판정을 시험하지 못한다
    clickPosition: { x: 3, y: 3 },
    // 실행 번호는 목록 순서에 달려 있어 행 안 시작 시각 링크의 href 에서 읽는다
    detailUrl: async (page) => (await page.getByRole('row').nth(1).getByRole('link').first().getAttribute('href')) ?? '',
    mockDetail: async (page) => {
      // 모든 실행의 상세 모킹 — 어느 번호가 첫 행이든 이동 뒤 화면이 로그아웃으로 튀지 않게 한다
      for (const id of [1, 2, 3]) await setupExecutionDetailMocks(page, 1, id);
    },
  });
});

const REPORT_LIST_URL = '/ai-insights/reports';
const REPORT_DETAIL_URL = '/ai-insights/jobs/3/executions/11/report';

test.describe('리포트 목록 행 클릭 (WD-1291)', () => {
  async function openReportList(page: Page) {
    await mockApi(page, 'GET', '/api/v1/proactive/reports', [createReport()]);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [createJob({ id: 3, name: '월간 화재 통계' })]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto(REPORT_LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  }

  defineCommonTests({
    open: openReportList,
    // 「생성일」 칸(0: 제목, 1: 스마트 작업, 2: 생성일)
    cell: (page) => page.getByRole('row').nth(1).getByRole('cell').nth(2),
    listUrl: REPORT_LIST_URL,
    detailUrl: async () => REPORT_DETAIL_URL,
    mockDetail: async (page) => {
      await mockApi(page, 'GET', '/api/v1/proactive/jobs/3', createJob({ id: 3, name: '월간 화재 통계' }));
      await mockApi(page, 'GET', '/api/v1/proactive/jobs/3/executions/11/html', '<h1>리포트 본문</h1>');
    },
  });

  test('PDF 버튼 가운데 클릭은 새 탭을 열지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openReportList(page);
    await page.getByRole('row').nth(1).getByRole('button', { name: 'PDF 다운로드' }).click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(REPORT_LIST_URL);
  });
});

// /ai-insights/templates 는 이 주소로 리다이렉트된다 — 처음부터 이 주소로 들어가 「목록 유지」를 단언한다.
const TEMPLATE_LIST_URL = '/ai-insights/reports?tab=templates';

/** 양식 카드 — 이름으로 카드를 찾고 설명 문단을 끌기·클릭 대상으로 삼는다(카드 안 링크·버튼이 아닌 글자). */
function templateCardParagraph(page: Page, templateName: string) {
  return page.locator('[data-slot="card"]').filter({ hasText: templateName }).locator('[data-slot="card-description"]');
}

async function openTemplateList(page: Page) {
  // 기본 설명 문구는 팩토리 기본값('기본 분석 리포트 템플릿')이라 두 카드 모두 설명 글자가 있다 — 별도 모킹 덧씌우기 없음.
  await setupTemplateListMocks(page);
  await page.goto(TEMPLATE_LIST_URL);
  await expect(page.getByRole('tab', { name: '리포트 양식' })).toHaveAttribute('data-state', 'active');
  await expect(templateCardParagraph(page, '일일 현황 리포트')).toBeVisible();
}

test.describe('내장 양식 카드 행 클릭 (WD-1291)', () => {
  defineCommonTests({
    open: openTemplateList,
    cell: (page) => templateCardParagraph(page, '일일 현황 리포트'),
    listUrl: TEMPLATE_LIST_URL,
    detailUrl: async () => '/ai-insights/templates/1',
    mockDetail: async (page) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates/1', createTemplate({ id: 1, name: '일일 현황 리포트' }));
      await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    },
  });
});

test.describe('사용자 양식 카드 행 클릭 (WD-1291)', () => {
  defineCommonTests({
    open: openTemplateList,
    cell: (page) => templateCardParagraph(page, '주간 통계 리포트'),
    listUrl: TEMPLATE_LIST_URL,
    detailUrl: async () => '/ai-insights/templates/2',
    mockDetail: async (page) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates/2', createTemplate({ id: 2, name: '주간 통계 리포트', builtin: false }));
      await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    },
  });
});
