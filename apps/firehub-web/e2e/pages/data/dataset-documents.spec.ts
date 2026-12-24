import type { Locator } from '@playwright/test';

import { createDocuments } from '../../factories/document.factory';
import { createBinding, createOntologySummaries } from '../../factories/mapping.factory';
import { createOntologySchema } from '../../factories/ontology.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { simulateOverlongCompositionEnd } from '../../fixtures/base.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { setupDocumentDatasetMocks } from '../../fixtures/document.fixture';

const DATASET_ID = 1;

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test.describe('문서 데이터셋 상세', () => {
  test('DOCUMENT 데이터셋은 문서 탭을 보이고 필드/데이터 탭을 숨긴다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(2));

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    await expect(page.getByRole('tab', { name: '문서' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '필드' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '데이터' })).toHaveCount(0);
    await expect(page.getByText('document_1.pdf')).toBeVisible();
  });

  test('연결 「다시 시도」를 키보드로 눌러 성공하면 초점이 연결 영역에 남는다 (WD-1886)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
    await mockApi(page, 'GET', `/api/v1/datasets/${DATASET_ID}/mapping`, { message: '매핑이 없습니다' }, { status: 404 });
    const bindingPath = `/api/v1/datasets/${DATASET_ID}/ontology`;
    await mockApi(page, 'GET', bindingPath, { message: '연결 조회 실패' }, { status: 500 });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const retry = page.getByTestId('ontology-binding-error').getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible();
    // 앱은 실패를 자동으로 다시 시도하므로, 배너가 보인 뒤에 성공 응답으로 바꾼다(나중에 등록한 mock 이 이긴다)
    await mockApi(page, 'GET', bindingPath, createBinding(1));
    await retry.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('ontology-bound-status')).toBeVisible();
    // 누른 버튼이 배너와 함께 사라져도 초점이 body 로 떨어지지 않는다
    await expect(page.getByTestId('ontology-binding-area')).toBeFocused();
  });

  test('검색어는 서버 상한(1,000자)을 넘겨 입력할 수 없다 (WD-600)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 서버는 1,001자 이상 query 를 400 으로 거절한다 — 입력란이 같은 상한(maxlength)으로 먼저 막아 요청이 400 이 되지 않게 한다.
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await expect(input).toHaveAttribute('maxlength', '1000');
    // 실제 입력처럼 텍스트를 넣으면(insertText) 브라우저가 1,000자에서 자른다.
    await input.click();
    await page.keyboard.insertText('가'.repeat(1001));
    await expect(input).toHaveValue('가'.repeat(1000));
    await page.getByRole('button', { name: '검색' }).click();

    const req = await capture.waitForRequest();
    expect((req.payload as { query: string }).query).toHaveLength(1000);
  });

  test('한글 조합이 maxLength 를 넘겨 끝나도 1,000자로 잘라 검색한다 (WD-1131)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    // 조합이 끝날 때 maxlength 를 지키지 않는 브라우저를 흉내 낸다.
    await simulateOverlongCompositionEnd(input, '가'.repeat(1200));
    await expect(input).toHaveValue('가'.repeat(1000));
    await page.getByRole('button', { name: '검색' }).click();

    const req = await capture.waitForRequest();
    expect((req.payload as { query: string }).query).toHaveLength(1000);
  });
});

/**
 * WD-1143: 문서 검색 칸의 한글 조합 처리.
 * 조합 중에는 값을 자르지 않고(조합 문자가 깨지지 않게), 조합 중 Enter(음절 확정)로는 검색하지 않는다.
 */
test.describe('문서 검색 한글 조합 (WD-1143)', { tag: '@input' }, () => {
  /** 조합 이벤트를 흉내 내는 헬퍼 — IME spec 과 같은 방식(native setter + input/composition 이벤트) */
  const fire = (
    input: Locator,
    steps: Array<
      ['start' | 'end' | 'set' | 'enter' | 'safariEnter' | 'plainEnter' | 'keyup' | 'imeKeyup' | 'repeatEnter', string?]
    >,
  ) =>
    input.evaluate((el: HTMLInputElement, s) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      for (const [kind, v] of s) {
        if (kind === 'start') {
          el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        } else if (kind === 'end') {
          el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: v ?? '' }));
        } else if (kind === 'set') {
          setter.call(el, v ?? '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (kind === 'safariEnter') {
          // Safari 순서: compositionend 뒤에 keyCode 229 / isComposing=false 인 Enter 가 도착한다
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false, bubbles: true }),
          );
        } else if (kind === 'keyup') {
          // 실제 브라우저는 확정 Enter 를 뗄 때 keyup 을 보낸다 — 훅은 이때 뒤따르는 Enter 거르기를 끝낸다
          el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
        } else if (kind === 'imeKeyup') {
          // IME 가 확정 Enter 의 keyup 을 key 'Process'·keyCode 229(물리 키 정보 없음)로 보내는 경우
          el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Process', keyCode: 229, bubbles: true }));
        } else if (kind === 'repeatEnter') {
          // Enter 를 누르고 있을 때 오는 자동 반복 keydown
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, repeat: true, bubbles: true }),
          );
        } else if (kind === 'plainEnter') {
          // 조합 확정 직후 같은 차례에 따라오는 일반 Enter(keyCode 13)
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true }),
          );
        } else {
          // 조합 중 Enter: 브라우저는 isComposing=true / keyCode 229 로 보낸다
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true }),
          );
        }
      }
    }, steps);

  test('조합 중 Enter 는 compositionend 에 검색 1번으로 이어지고 같은 차례 일반 Enter 는 중복 검색하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    // 조합 중 Enter 는 보류되고, 조합이 끝나는 순간 칸 값으로 한 번 검색한다(같은 차례 일반 Enter 는 건너뛴다)
    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방'], ['plainEnter'], ['keyup']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    expect((capture.requests[0].payload as { query: string }).query).toBe('소방');

    // 구별되는 검색어로 다시 Enter — 앞 같은 차례 일반 Enter 가 중복 검색을 냈다면 ['소방','소방','소방2'] 가 되어 실패한다
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('macOS Chrome 처럼 뒤따르는 일반 Enter 가 다음 task 로 와도 중복 검색하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 첫 검색 응답이 반영돼 버튼이 다시 켜진 뒤(다른 task) 같은 누름의 Enter keydown·keyup 이 따로 도착한다
    await expect(page.getByRole('button', { name: '검색' })).toBeEnabled();
    await fire(input, [['plainEnter']]);
    await fire(input, [['keyup']]);
    // 구별되는 검색어로 새로 누른 Enter 는 검색된다 — 뒤따른 Enter 가 중복 검색했다면 ['소방','소방','소방2']
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('확정 Enter 의 keyup 이 Process/229 로 와도 다음 Enter 한 번에 검색한다 (WD-1159 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    // 뒤따르는 일반 Enter 없이(그것이 거르기를 써 버리지 않게) 확정 Enter 의 keyup 만 Process/229 로 온다
    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방'], ['imeKeyup']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 거르기가 남아 있으면 이 Enter 가 먹혀 ['소방'] 에 머문다
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('확정 뒤 Enter 를 누르고 있어도 자동 반복으로 다시 검색하지 않는다 (WD-1159 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방'], ['plainEnter']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 실제 자동 반복은 첫 검색 응답이 온 뒤에도 이어진다 — 요청 중 막기(isPending)가 아니라 반복 거르기로 막히는지 보려고 응답을 기다린 뒤 보낸다
    await expect(page.getByRole('button', { name: '검색' })).toBeEnabled();
    await fire(input, [['repeatEnter']]);
    await expect(page.getByRole('button', { name: '검색' })).toBeEnabled();
    await fire(input, [['repeatEnter'], ['keyup']]);
    // 구별되는 검색어로 새 Enter — 자동 반복이 검색했다면 ['소방','소방',…,'소방2']
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('Safari 순서(compositionend 뒤 keyCode 229 Enter)도 검색 1번으로 처리한다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방'], ['end', '소방'], ['safariEnter']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 구별되는 검색어로 다시 Enter — 앞에서 중복 검색이 따라왔다면 순서가 어긋나 실패한다
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('빈 값으로 조합 Enter 는 검색하지 않는다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['enter'], ['end', ''], ['keyup']]);
    // 이어서 값을 넣고 Enter 해 요청이 1건 오면, 앞의 빈 값 Enter 로는 요청이 없었음이 확정된다
    await input.fill('소방');
    await input.press('Enter');
    await expect.poll(() => capture.requests.length).toBe(1);
    expect((capture.requests[0].payload as { query: string }).query).toBe('소방');
  });

  test('조합 중에는 상한을 넘는 값을 자르지 않고 조합이 끝나면 1,000자로 자른다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '가'.repeat(1001)]]);
    await expect(input).toHaveValue('가'.repeat(1001));

    await fire(input, [['end', '가']]);
    await expect(input).toHaveValue('가'.repeat(1000));
  });

  test('조합이 끝난 뒤 칸 표시값 길이와 보낸 검색어 길이가 같다(1,000자)', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '가'.repeat(1001)], ['enter'], ['end', '가'], ['keyup']]);
    await expect(input).toHaveValue('가'.repeat(1000));
    await expect.poll(() => capture.requests.length).toBe(1);
    const query = (capture.requests[0].payload as { query: string }).query;
    expect(query).toHaveLength(1000);
    expect(query).toBe(await input.inputValue());
  });

  test('조합 중 포커스를 잃어 compositionend 가 없어도 다시 포커스해 Enter 하면 검색한다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방']]);
    // compositionend 없이 포커스만 잃는다
    await input.evaluate((el: HTMLInputElement) => el.blur());
    await input.focus();
    await input.press('Enter');

    const req = await capture.waitForRequest();
    expect((req.payload as { query: string }).query).toBe('소방');
    expect(capture.requests).toHaveLength(1);
  });

  test('조합 중 상한을 넘은 값으로 검색 버튼을 눌러도 정확히 1,000자로 보낸다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '가'.repeat(1001)]]);
    // Playwright click 은 칸을 blur 해 onBlur 자르기가 먼저 일어난다 — 포커스를 옮기지 않도록 DOM click 을 직접 보낸다
    await page
      .getByRole('button', { name: '검색', exact: true })
      .evaluate((el) => (el as HTMLButtonElement).click());

    await expect.poll(() => capture.requests.length).toBe(1);
    const query = (capture.requests[0].payload as { query: string }).query;
    expect(query).toHaveLength(1000);
    expect(query).toBe('가'.repeat(1000));
  });
});
