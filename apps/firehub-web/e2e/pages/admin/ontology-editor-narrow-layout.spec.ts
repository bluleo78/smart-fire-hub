import type { Page } from '@playwright/test';

import { createDraftOntologySummary } from '../../factories/mapping.factory';
import { createMappingUsage, createOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit'; // WD-903: 첫 진입 직후 클릭은 대상이 보일 때까지 먼저 기다린다
import { waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * 지식 모델 편집기 — 좁은 본문에서의 목록·편집 패널 배치 (WD-130).
 *
 * 결함: 목록(ModelOutline)과 편집 패널(인스펙터)이 창 폭 xl(1280px) 미만에서 통째로 숨어(#403),
 * 1024px 노트북·태블릿에서는 「첫 타입 만들기」가 수정 모드만 켜고 아무것도 열지 않았고 타입을 편집할
 * 수단도 없었다. 반대로 넓은 창에서 AI 챗 패널을 열어 본문만 좁아지면 두 패널이 그대로 나와 캔버스를
 * 짓눌렀다(기준이 창 폭이라).
 * 수정: 기준을 지식 모델 본문 컨테이너 폭(@container/kg-body)으로 바꾸고, 856px(목록 256 + 캔버스 최소
 * 280 + 편집 320) 미만이면 목록은 접기 막대로, 편집 패널은 선택·생성 폼이 있을 때만 붙게 했다.
 * WD-1961 부터 편집 패널의 「선택·생성 폼이 있을 때만」 규칙과 ✕ 는 넓은 본문에도 같다.
 *
 * 폭 단언은 bounding box로 한다 — toBeVisible()은 overflow-hidden 조상에 잘려 화면 밖으로 밀린
 * 요소도 통과시키므로, "편집 패널이 본문 안에 있고 캔버스가 280px 이상"을 동시에 숫자로 확인해야
 * 짓눌림·잘림 회귀를 잡는다.
 */

/** 요소의 화면상 상자 — 없으면 테스트를 실패시킨다(null 단언을 매번 반복하지 않게). */
async function box(page: Page, testId: string) {
  const b = await page.getByTestId(testId).boundingBox();
  expect(b, `${testId} 상자`).not.toBeNull();
  return b!;
}

/** 본문(<main>)의 오른쪽 끝 x — 편집 패널이 이 밖으로 밀려 잘리지 않았는지 보는 기준. */
async function mainRight(page: Page) {
  const b = await page.locator('main').boundingBox();
  return b!.x + b!.width;
}

/**
 * 캔버스 영역의 "보이는" 폭 — 캔버스 래퍼(min-w-[280px]가 걸린 요소)를 재되, 오른쪽 끝을 캔버스+편집
 * 패널 영역(overflow-hidden)과 <main>의 오른쪽 끝으로 자른다. 래퍼 자체의 폭은 min-w 때문에 폭이 모자라도
 * 280 그대로 남고 넘친 부분은 잘려 숨을 뿐이라, 래퍼 폭만 재면 "≥ 280"이 구조적으로 항상 참이 된다.
 * schema-graph는 래퍼의 p-3 안쪽이라 24px 작다. 빈 초안처럼 schema-graph가 없는 경우도 같은 기준으로 잰다.
 */
async function canvasWidth(page: Page) {
  return page
    .getByTestId('instance-graph-panel')
    .locator(':scope > div')
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      const panel = el.parentElement!.getBoundingClientRect();
      const main = document.querySelector('main')!.getBoundingClientRect();
      return Math.round(Math.min(r.right, panel.right, main.right) - Math.max(r.left, panel.left, main.left));
    });
}

/** 타입이 하나도 없는 초안 하나만 있는 상태 — 선택기 폴백으로 곧바로 이 초안이 열린다. */
async function mockEmptyDraft(page: Page): Promise<void> {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockApi(page, 'GET', '/api/v1/ontologies', [createDraftOntologySummary()]);
  await mockApi(
    page,
    'GET',
    '/api/v1/ontology/3',
    createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] }),
  );
  await mockApi(page, 'GET', '/api/v1/ontology/3/mapping-usage', createMappingUsage());
}

/** 1024px 창에서 수정 모드를 켜고 접힌 목록을 펼친다 — 「타입 추가」가 보이는 좁은 본문의 시작 상태(WD-2051). */
async function openNarrowOutline(page: Page): Promise<void> {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await page.setViewportSize({ width: 1024, height: 800 });
  await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
  await page.getByRole('button', { name: '수정 모드' }).click();
  await page.getByRole('button', { name: '목록 펼치기' }).click();
  await expect(page.getByTestId('model-outline')).toBeVisible();
}

test.describe('지식 모델 편집기 — 좁은 본문 배치 (WD-130)', { tag: '@layout' }, () => {
  test('1024px 창의 빈 초안에서 「첫 타입 만들기」가 생성 폼을 실제로 열고, 저장하면 올바른 요청이 나간다', async ({
    authenticatedPage: page,
  }) => {
    await mockEmptyDraft(page);
    await page.setViewportSize({ width: 1024, height: 800 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '첫 타입 만들기' }));

    await page.getByRole('button', { name: '첫 타입 만들기' }).click();

    // 핵심 완료 기준 — 수정 모드만 켜지는 게 아니라 생성 폼이 화면 안에 실제로 보인다.
    await expect(page.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    const inspector = await box(page, 'model-inspector');
    expect(inspector.width).toBeGreaterThanOrEqual(300);
    expect(inspector.x + inspector.width).toBeLessThanOrEqual((await mainRight(page)) + 1);
    // 목록은 접기 막대로 접혀 있다(편집 패널과 한 번에 하나만).
    await expect(page.getByTestId('model-outline-rail')).toBeVisible();
    await expect(page.getByTestId('model-outline')).toBeHidden();
    expect(await canvasWidth(page)).toBeGreaterThanOrEqual(280);

    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/ontology/3/entity-types',
      {
        schemaVersion: 2,
        entityType: { id: 1, type: 'Building', description: '', naming: '', resolution: 'embedding', properties: [] },
      },
      { capture: true },
    );
    await page.getByLabel('타입 이름').fill('Building');
    // exact — 빈 상태 CTA(「첫 타입 만들기」)가 아직 떠 있어 부분 일치면 strict mode 충돌이 난다.
    await page.getByRole('button', { name: '타입 만들기', exact: true }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toEqual({ type: 'Building', description: '', naming: '', resolution: 'embedding' });
  });

  test('1024px 창에서 목록은 접기 막대로 접히고, 펼치기·타입 선택·편집 패널 닫기가 동작한다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 1024, height: 800 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    // 선택 전: 목록은 얇은 막대, 편집 패널은 붙지 않는다 — 캔버스가 넓게 남는다.
    const rail = await box(page, 'model-outline-rail');
    expect(rail.width).toBeLessThanOrEqual(48);
    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    expect(await canvasWidth(page)).toBeGreaterThanOrEqual(280);

    // ▸ 목록 펼치기 — 목록이 겹치지 않고 붙어 캔버스를 밀어낸다(캔버스는 여전히 280px 이상).
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await expect(page.getByTestId('model-outline-rail')).toBeHidden();
    const outline = await box(page, 'model-outline');
    const canvasPanel = await box(page, 'instance-graph-panel');
    // 겹침이 아니라 밀어냄 — 캔버스 영역은 목록 오른쪽 끝에서 시작한다.
    expect(canvasPanel.x).toBeGreaterThanOrEqual(outline.x + outline.width - 1);
    expect(await canvasWidth(page)).toBeGreaterThanOrEqual(280);
    // 펼친 목록을 접으면 다시 막대로 — 포커스는 막대의 펼치기 버튼으로 돌아온다(숨은 버튼에 갇히지 않는다).
    await page.getByRole('button', { name: '목록 접기' }).click();
    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByRole('button', { name: '목록 펼치기' })).toBeFocused();

    // 다시 펼쳐 타입(Building, id=2)을 고르면 목록이 접히고 편집 패널이 붙는다.
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await page.getByTestId('outline-entity-2').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByTestId('model-outline-rail')).toBeVisible();
    const inspector = await box(page, 'model-inspector');
    expect(inspector.width).toBeGreaterThanOrEqual(300);
    expect(inspector.x + inspector.width).toBeLessThanOrEqual((await mainRight(page)) + 1);
    expect(await canvasWidth(page)).toBeGreaterThanOrEqual(280);

    // ✕ 편집 패널 닫기 — 패널이 사라지고 선택도 풀린다(캔버스에 선택 표시가 남지 않는다).
    await page.getByRole('button', { name: '편집 패널 닫기' }).click();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    // WD-1961: 고른 목록 항목은 접혀 있으므로 초점은 「목록 펼치기」 막대로 간다(body 로 떨어지지 않는다).
    await expect(page.getByRole('button', { name: '목록 펼치기' })).toBeFocused();
    const selectedCount = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologySchemaCy?: { $(sel: string): { length: number } } })
        .__ontologySchemaCy;
      return cy ? cy.$(':selected').length : -1;
    });
    expect(selectedCount).toBe(0);
  });

  // WD-1355: 편집 패널은 긴급 값으로 붙고 본문(인스펙터)은 지연 값으로 그려진다. 좁은 본문에서 첫 선택·생성 폼 열기 직후
  // 지연 렌더를 기다리는 동안 「선택하세요」·「찾을 수 없습니다」 같은 글이 보이면, 방금 고른 사용자에게 모순된 안내가 된다.
  // 클릭과 같은 작업에서 마이크로태스크를 흘린 뒤(긴급 커밋 직후, 지연 렌더 전) 한 번 보고, 새 내용이 그려질 때까지 프레임마다
  // 본문에 글이 보인 적이 있는지 기록한다 — 패널은 붙어 있되 본문은 비어 있어야 한다(WD-1961 에서 안내 문구 자체는 없어졌다).
  for (const scenario of [
    { name: '타입 선택', trigger: '[data-testid="outline-entity-2"]', ready: 'entity-inspector' },
    { name: '타입 추가(생성 폼)', trigger: 'button[aria-label="타입 추가"]', ready: 'entity-inspector-create' },
  ]) {
    test(`1024px 창에서 ${scenario.name} 직후 새 내용이 그려지기 전 편집 패널 본문에 다른 글이 비치지 않는다 (WD-1355)`, async ({
      authenticatedPage: page,
    }) => {
      await setupAdminAuth(page);
      await setupOntologyMocks(page);
      await page.setViewportSize({ width: 1024, height: 800 });
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
      await page.getByRole('button', { name: '수정 모드' }).click();
      await page.getByRole('button', { name: '목록 펼치기' }).click();
      await expect(page.getByTestId('model-outline')).toBeVisible();

      const result = await page.evaluate(
        async ({ trigger, ready }) => {
          // 새 내용이 아직 없는데 본문에 보이는 글이 있는가 — innerText 라 CSS 로 숨긴 글은 세지 않는다.
          const strayText = () =>
            !document.querySelector(`[data-testid="${ready}"]`) &&
            (document.querySelector<HTMLElement>('[data-testid="model-inspector-content"]')?.innerText.trim() ?? '') !== '';
          document.querySelector<HTMLElement>(trigger)?.click();
          await Promise.resolve();
          await Promise.resolve();
          const panel = document.querySelector<HTMLElement>('[data-testid="model-inspector"]');
          const afterClick = { panelVisible: panel?.checkVisibility() ?? false, strayText: strayText() };
          // 새 내용이 그려질 때까지 프레임마다 확인한다(최대 5초).
          let everStray = afterClick.strayText;
          const deadline = performance.now() + 5000;
          await new Promise<void>((resolve) => {
            const check = () => {
              if (strayText()) everStray = true;
              if (document.querySelector(`[data-testid="${ready}"]`) || performance.now() > deadline) {
                resolve();
                return;
              }
              requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
          });
          return { afterClick, everStray, ready: document.querySelector(`[data-testid="${ready}"]`) != null };
        },
        { trigger: scenario.trigger, ready: scenario.ready },
      );
      // 클릭 직후 패널은 이미 붙었지만(긴급) 본문은 비어 있고, 새 내용이 그려질 때까지도 다른 글이 보인 적이 없다.
      expect(result).toEqual({ afterClick: { panelVisible: true, strayText: false }, everStray: false, ready: true });
    });
  }

  // WD-1384: 좁은 본문에서 생성 폼을 열면 목록이 접히며 「타입 추가」가 display:none 이 된다 — 폼을 취소하면
  // 숨은 버튼에 초점을 되돌릴 수 없으므로, 이 spec 이 쓰는 진입(펼친 목록에서 폼 열기 → 자동 접힘)을 그대로
  // 밟은 뒤 접기 막대의 「목록 펼치기」로 초점이 돌아가는지 본다(없으면 body 로 떨어진다).
  test('1024px 창에서 타입 생성 폼을 취소하면 초점이 「목록 펼치기」 막대로 돌아간다 (WD-1384)', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 1024, height: 800 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();
    // 좁은 본문 진입 — 목록은 접혀 있어 「타입 추가」를 누르려면 먼저 펼쳐야 한다(이 spec 공통 패턴).
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();

    await page.getByRole('button', { name: '타입 추가' }).click();
    // 생성 폼이 열리면 목록은 다시 접힌다 — 복귀 대상 「타입 추가」는 이 시점에 이미 숨어 있다.
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await expect(page.getByTestId('model-outline-rail')).toBeVisible();
    await expect(page.getByTestId('model-outline')).toBeHidden();

    const cancel = page.getByRole('button', { name: '취소' });
    await cancel.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('entity-inspector-create')).toBeHidden();
    await expect(page.getByRole('button', { name: '목록 펼치기' })).toBeFocused();
  });

  // 좁은 본문은 폼을 열며 목록이 접혀 누른 버튼이 숨는다 — 그래도 첫 칸으로 가야 한다(WD-2051).
  test('1024px 창에서 「타입 추가」로 폼을 열면 초점이 「타입 이름」으로 간다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openNarrowOutline(page);

    await page.getByRole('button', { name: '타입 추가' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByLabel('타입 이름')).toBeFocused();
  });

  // Safari 는 마우스로 누른 버튼에 초점을 주지 않아 body 에서 시작한다 — 접힌 목록이 그 초점을 막대로 옮겨도 첫 칸으로 가야 한다(WD-2051).
  test('1024px 창에서 초점 없이 「타입 추가」를 눌러도 초점이 「타입 이름」으로 간다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openNarrowOutline(page);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.querySelector<HTMLElement>('button[aria-label="타입 추가"]')!.click();
    });

    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByLabel('타입 이름')).toBeFocused();
  });

  // 타입이 없으면 폼 대신 안내 문구만 나온다 — 초점이 버튼이나 「목록 펼치기」 막대에 남으면 화면 낭독기가 그 문구를 읽지 않는다(WD-2051 리뷰 후속).
  for (const width of [1440, 1024]) {
    test(`${width}px 창의 타입 없는 모델에서 키보드로 「관계 추가」를 누르면 초점이 안내 문구로 가고, 이어서 타입 폼을 열 수 있다 (WD-2051)`, { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await mockEmptyDraft(page);
      await page.setViewportSize({ width, height: 800 });
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
      await page.getByRole('button', { name: '수정 모드' }).click();
      if (width === 1024) await page.getByRole('button', { name: '목록 펼치기' }).click();

      await page.getByRole('button', { name: '관계 추가' }).focus();
      await page.keyboard.press('Enter');

      await expect(page.getByTestId('relation-inspector-create')).toBeVisible();
      await expect(page.getByText('관계를 만들려면 먼저 타입을 하나 이상 정의하세요.')).toBeFocused();

      // 안내대로 「첫 타입 만들기」를 누르면 관계 안내가 타입 폼으로 바뀌어야 한다.
      await page.getByRole('button', { name: '첫 타입 만들기' }).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByLabel('타입 이름')).toBeFocused();
      await expect(page.getByTestId('relation-inspector-create')).toHaveCount(0);
    });
  }

  // 600px 는 캔버스 자리를 편집 패널이 대신 차지해(본문 640px 미만) 누른 버튼까지 숨고 초점이 body 로 떨어진다(WD-2051).
  for (const width of [1024, 600]) {
    test(`${width}px 창의 빈 초안에서 키보드로 「첫 타입 만들기」를 누르면 초점이 「타입 이름」으로 간다 (WD-2051)`, { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await mockEmptyDraft(page);
      await page.setViewportSize({ width, height: 800 });
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '첫 타입 만들기' }));

      await page.getByRole('button', { name: '첫 타입 만들기' }).focus();
      await page.keyboard.press('Enter');

      await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
      await expect(page.getByLabel('타입 이름')).toBeFocused();
    });
  }

  test('1440px 창(넓은 본문)에서는 지금처럼 목록·캔버스·편집 패널 3칸이 함께 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    // 선택 전에는 편집 패널이 없고 목록·캔버스만 보인다(WD-1961).
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await expect(page.getByTestId('model-inspector')).toBeHidden();

    // 타입을 고르면 3칸이 된다. 목록은 그대로 펼쳐져 있다(좁을 때의 "하나만" 규칙이 넓을 때 새지 않는다).
    await page.getByTestId('outline-entity-2').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await expect(page.getByTestId('model-inspector')).toBeVisible();
    // 좁을 때만 쓰는 조작(접기 막대·접기)은 넓을 때 나타나지 않는다. ✕ 는 모든 폭에 있다.
    await expect(page.getByTestId('model-outline-rail')).toBeHidden();
    await expect(page.getByRole('button', { name: '목록 접기' })).toBeHidden();
    await expect(page.getByRole('button', { name: '편집 패널 닫기' })).toBeVisible();
    expect((await box(page, 'model-outline')).width).toBe(256);
    expect((await box(page, 'model-inspector')).width).toBe(320);
    expect(await canvasWidth(page)).toBeGreaterThan(280);
  });

  // 창 폭이 아니라 본문 폭이 기준임을 증명한다 — 같은 1440px 창에서 AI 챗 패널(380px)만 열어 본문을
  // 좁히면 접힌 배치로 바뀌어야 한다. 창 폭(xl) 기준이었다면 여기서도 3칸이 나와 캔버스가 짓눌렸다.
  test('1440px 창이라도 AI 챗 패널을 열어 본문이 좁아지면 접힌 배치가 된다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    // 열기 전: 넓은 배치(목록 패널 보임) — 대조군. 본문 폭도 기록해 둔다.
    await expect(page.getByTestId('model-outline')).toBeVisible();
    const mainBefore = (await page.locator('main').boundingBox())!.width;

    await page.getByText('AI 어시스턴트').first().click();
    await expect(page.getByTestId('ai-side-panel')).toBeVisible();
    // 창 폭은 그대로이고 본문만 좁아졌다 — 이 조건에서 배치가 바뀌는 것이 곧 컨테이너 기준의 증거다.
    expect(page.viewportSize()!.width).toBe(1440);
    // 패널은 폭 전환 애니메이션으로 열리므로 한 번 재지 않고 다 열릴 때까지 기다린다.
    await expect
      .poll(async () => (await page.locator('main').boundingBox())!.width)
      .toBeLessThan(mainBefore - 300);

    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByTestId('model-outline-rail')).toBeVisible();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    expect(await canvasWidth(page)).toBeGreaterThanOrEqual(280);

    // 타입을 고르면 편집 패널이 본문 안에 붙고, 캔버스는 280px 이상을 지킨다(짓눌리거나 잘리지 않는다).
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await page.getByTestId('outline-entity-2').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    const inspector = await box(page, 'model-inspector');
    expect(inspector.x + inspector.width).toBeLessThanOrEqual((await mainRight(page)) + 1);
    expect(await canvasWidth(page)).toBeGreaterThanOrEqual(280);
  });

  // 본문이 640px(접기 막대 40 + 캔버스 280 + 편집 320)보다도 좁으면 편집 패널을 캔버스 옆에 붙일 폭이 없다 —
  // 그때는 편집 패널이 캔버스 자리를 대신 차지하고(겹치는 서랍 아님), ✕로 닫으면 캔버스가 돌아온다.
  // 1024px 창 + AI 챗 패널이면 본문이 356px 안팎이 된다.
  test('본문이 640px보다 좁으면(1024px 창 + AI 챗) 편집 패널이 캔버스 자리를 대신하고 닫으면 캔버스가 돌아온다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
    await page.setViewportSize({ width: 1024, height: 800 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();
    await page.getByText('AI 어시스턴트').first().click();
    await expect(page.getByTestId('ai-side-panel')).toBeVisible();
    await waitForSchemaCanvas(page);
    await expect.poll(async () => (await page.locator('main').boundingBox())!.width).toBeLessThan(500);

    // 선택 전: 접기 막대 + 캔버스만.
    await expect(page.getByTestId('model-outline-rail')).toBeVisible();
    await expect(page.getByTestId('schema-graph')).toBeVisible();

    // 캔버스에서 타입을 고르면 편집 패널이 캔버스 자리를 차지한다 — 본문 밖으로 잘리지 않는다.
    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes('[label = "Building"]')
        .emit('tap');
    });
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    await expect(page.getByTestId('schema-graph')).toBeHidden();
    const inspector = await box(page, 'model-inspector');
    expect(inspector.x + inspector.width).toBeLessThanOrEqual((await mainRight(page)) + 1);
    expect(inspector.width).toBeGreaterThanOrEqual(250);

    await page.getByRole('button', { name: '편집 패널 닫기' }).click();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    await expect(page.getByTestId('schema-graph')).toBeVisible();
  });
});
