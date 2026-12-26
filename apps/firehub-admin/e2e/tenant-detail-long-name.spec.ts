import type { Page } from '@playwright/test';

import { createMember, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { expectInsideViewport, expectNoOverflow, VIEWPORT_WIDTH } from './fixtures/layout';

/**
 * WD-1204: 공백 없는 긴 테넌트 이름이 상세 페이지 제목(flex 자식 min-width:auto)과
 * 기본 정보 그리드(1fr 은 min-content 아래로 줄지 않음)를 가로로 넓히던 것.
 * 제목·값이 줄바꿈되고 페이지에 가로 스크롤이 생기지 않으며 버튼이 뷰포트 안에 남는지 검증한다.
 */
const LONG_NAME = 'a'.repeat(255);
const MEMBERS = [
  createMember({
    userId: 10,
    username: 'kimsb',
    email: 'kim@example.com',
    role: 'OWNER',
  }),
  createMember({
    userId: 11,
    username: 'leead',
    email: 'lee@example.com',
    role: 'ADMIN',
  }),
];

/** 두 상자가 세로로 겹치면 같은 줄이다. */
function expectSameRow(a: { y: number; height: number }, b: { y: number; height: number }) {
  expect(a.y).toBeLessThan(b.y + b.height);
  expect(b.y).toBeLessThan(a.y + a.height);
}

/** 상세 화면을 열고 멤버 표와 글꼴 적재를 기다린다. */
async function open(page: Page, name: string, status: 'ACTIVE' | 'SUSPENDED') {
  const tenant = createTenant({ id: 1, name, slug: 'hanbit', status, memberCount: 2 });
  await mockApi(page, 'GET', '/api/platform/tenants/1', tenant);
  await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
  await page.goto('/tenants/1');
  await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();
  // 글꼴이 바뀌면 글자 폭이 달라지므로 적재를 기다린 뒤 잰다.
  await page.evaluate(() => document.fonts.ready);
}

test.describe('테넌트 상세 — 공백 없는 긴 이름 (WD-1204)', () => {
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: 900 } });

  test('긴 이름이 페이지를 가로로 넓히지 않고 제목·기본 정보에서 줄바꿈된다', async ({ authenticatedPage: page }) => {
    await open(page, LONG_NAME, 'ACTIVE');

    // 페이지 전체에 가로 스크롤이 없다.
    await expectNoOverflow(page.locator('html'));

    // 제목은 전체 이름이 보이고(잘리지 않음) 뷰포트 안에서 끝난다.
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText(LONG_NAME);
    await expectInsideViewport(heading);

    // 기본 정보 카드의 이름 값도 뷰포트 안에서 끝나고 넘침이 없다.
    const card = page.locator('[data-slot="card"]').filter({ hasText: '기본 정보' });
    const value = card.getByText(LONG_NAME, { exact: true });
    await expectInsideViewport(value);
    await expectNoOverflow(value);

    // 뒤로가기·정지 버튼이 뷰포트 안에 남고 찌그러지지 않는다.
    await expectInsideViewport(page.getByRole('button', { name: '목록으로 돌아가기' }));
    const suspend = await expectInsideViewport(page.getByRole('button', { name: '테넌트 정지' }));
    // 줄어들어 글자가 두 줄로 꺾이지 않았는지 높이로 한 줄(기본 버튼 36px)인지 본다.
    expect(suspend.height).toBeLessThanOrEqual(40);
    // 넓은 화면에서는 긴 이름이어도 버튼이 다음 줄로 내려가지 않고 제목 옆에 남는다(WD-2079).
    const headingBox = await expectInsideViewport(heading);
    expectSameRow(suspend, headingBox);
  });

  test('짧은 이름은 제목 한 줄·정지 버튼 오른쪽 끝', async ({ authenticatedPage: page }) => {
    await open(page, '한빛소방', 'ACTIVE');

    const heading = page.getByRole('heading', { level: 1 });
    const headingBox = await expectInsideViewport(heading);
    expect(headingBox.height).toBeLessThanOrEqual(40);

    // expectInsideViewport 가 상자 없음을 분명한 단언 실패로 막고 상자를 돌려준다.
    // 제목의 부모는 뒤로가기·제목 묶음이라 머리줄은 한 단계 위다(WD-2079).
    const row = await expectInsideViewport(heading.locator('../..'));
    const suspend = await expectInsideViewport(page.getByRole('button', { name: '테넌트 정지' }));
    expect(Math.abs(suspend.x + suspend.width - (row.x + row.width))).toBeLessThanOrEqual(2);
    // 뒤로가기·제목·배지·버튼이 한 줄에 있다.
    expectSameRow(await expectInsideViewport(page.getByRole('button', { name: '목록으로 돌아가기' })), headingBox);
    expectSameRow(await expectInsideViewport(page.getByText('활성', { exact: true }).first()), headingBox);
    expectSameRow(suspend, headingBox);
  });
});

/** 제목의 어느 단어도 두 줄에 걸치지 않는다 — 걸치면 그 단어의 사각형이 2개 이상이 된다. */
async function expectWordsUnbroken(page: Page, name: string) {
  const words = await page.getByRole('heading', { level: 1 }).evaluate((h1) => {
    const text = h1.firstChild as Text;
    return Array.from(text.data.matchAll(/\S+/g), (m) => {
      const range = document.createRange();
      range.setStart(text, m.index);
      range.setEnd(text, m.index + m[0].length);
      return { word: m[0], rects: range.getClientRects().length };
    });
  });
  expect(words).toEqual(name.split(' ').map((word) => ({ word, rects: 1 })));
}

/**
 * WD-2079: 휴대폰 폭에서 뒤로가기·제목·배지·버튼이 한 줄을 나눠 가져 제목이 「Worksp / ace」처럼
 * 단어 중간에서 끊기던 것. 자리가 모자라면 배지·버튼이 다음 줄로 내려가고 제목은 단어 단위로만 꺾인다.
 */
test.describe('테넌트 상세 — 휴대폰 폭 제목 (WD-2079)', () => {
  const PHONE_WIDTH = 375;
  test.use({ viewport: { width: PHONE_WIDTH, height: 800 } });

  for (const [status, buttonName] of [
    ['ACTIVE', '테넌트 정지'],
    ['SUSPENDED', '테넌트 활성화'],
  ] as const) {
    test(`${status}: 제목이 단어 중간에서 끊기지 않고 버튼이 화면 안에 있다`, async ({ authenticatedPage: page }) => {
      await open(page, 'Default Workspace', status);

      await expectWordsUnbroken(page, 'Default Workspace');

      await expectNoOverflow(page.locator('html'));
      await expectInsideViewport(page.getByRole('button', { name: buttonName }), PHONE_WIDTH);
    });
  }

  // 한글은 기본 줄바꿈 규칙에서 글자 사이 어디서든 꺾이므로 영문 이름과 따로 본다.
  test('여러 단어인 한글 이름도 단어 중간에서 끊기지 않는다', async ({ authenticatedPage: page }) => {
    const name = '대한민국 소방청 중앙소방학교 교육훈련지원센터';
    await open(page, name, 'ACTIVE');

    await expectWordsUnbroken(page, name);
    await expectNoOverflow(page.locator('html'));
  });

  test('공백 없는 255자 이름도 페이지를 넓히지 않는다', async ({ authenticatedPage: page }) => {
    await open(page, LONG_NAME, 'ACTIVE');

    await expectNoOverflow(page.locator('html'));
    await expectInsideViewport(page.getByRole('heading', { level: 1 }), PHONE_WIDTH);
    await expectInsideViewport(page.getByRole('button', { name: '테넌트 정지' }), PHONE_WIDTH);
  });
});
