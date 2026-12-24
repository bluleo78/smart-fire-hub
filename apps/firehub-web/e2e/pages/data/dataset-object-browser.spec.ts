/**
 * FILE 데이터셋 오브젝트 탭 — 실제 브라우저가 필요한 것만 남긴 E2E (WD-761·WD-776, WD-1436 에서 줄임)
 *
 * - @wiring: 폴더 들어가기·경로 표시로 올라오기 대표 흐름 1건
 * - @input: 폴더(webkitdirectory) 선택 업로드, 「다시 불러오기」 버튼의 초점 유지와 오프라인을 거친 초점 이동·「더 보기」 초점(WD-1917)
 * 요청 파라미터·검색·업로드 본문·파일별 실패·재조회 실패·다운로드 정책은 pages/data/tabs/DatasetObjectsTab.test.tsx(vitest)로 옮겼다.
 *
 * 서버(firehub-api)는 모킹한다 — 실제 서버 없이 API 계약(GET /objects?path=&q=&token=, POST upload-urls {path, files})만 따른다.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

import type { ObjectItem, ObjectListResponse } from '../../../src/api/objects';
import { createCategories, createFileDatasetDetail } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';

const DATASET_ID = 7;
const PREFIX = 'equip/';

/** 파일 한 건 — name 은 데이터셋 prefix 를 뺀 전체 상대 경로(모든 모드 공통 계약), key 는 prefix 를 붙인 전체 키. */
function file(name: string, size = 2048): ObjectItem {
  return { key: `${PREFIX}${name}`, name, size, lastModified: '2026-07-20T00:00:00Z' };
}

/** 폴더 모드 한 페이지 응답 — folders 의 path 는 상대 경로 + 끝 '/', name 은 마지막 세그먼트. */
function folderPage(folders: string[], objects: ObjectItem[], extra: Partial<ObjectListResponse> = {}): ObjectListResponse {
  return {
    folders: folders.map((p) => ({ path: p, name: p.replace(/\/$/, '').split('/').pop()! })),
    objects,
    nextToken: null,
    hasMore: false,
    truncated: false,
    ...extra,
  };
}

/** 모킹 폴더 트리 — 키는 서버에 넘어오는 ?path= 값(루트는 ''). */
const TREE: Record<string, ObjectListResponse> = {
  '': folderPage(['제품/', '문서/'], [file('readme.txt', 100)]),
  제품: folderPage(['제품/Tibero7/'], [file('제품/개요.pdf')]),
  '제품/Tibero7': folderPage([], [file('제품/Tibero7/설치.pdf', 1048576)]),
  문서: folderPage([], []),
};

interface ObjectsMock {
  /** 목록 GET 요청의 쿼리 파라미터를 순서대로 기록 */
  requests: URLSearchParams[];
}

/**
 * FILE 데이터셋 상세 + 오브젝트 목록을 모킹한다.
 * @param search - q 가 있을 때의 응답(검색 모드). 없으면 빈 결과.
 * @param tree - 폴더 모드 응답(path → 응답). 트리에 없는 폴더는 빈 폴더.
 */
async function setupFileDataset(
  page: Page,
  options: {
    search?: (q: string, token: string | null) => ObjectListResponse;
    tree?: Record<string, ObjectListResponse | ((token: string | null) => ObjectListResponse)>;
  } = {},
): Promise<ObjectsMock> {
  const tree = options.tree ?? TREE;
  await mockApi(
    page,
    'GET',
    `/api/v1/datasets/${DATASET_ID}`,
    createFileDatasetDetail({ id: DATASET_ID, name: '장비 학습 데이터', originType: 'SOURCE', exportAllowed: true }),
  );
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

  const requests: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/objects`,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      requests.push(params);
      const q = params.get('q');
      const token = params.get('token');
      let body: ObjectListResponse;
      if (q) {
        body = options.search ? options.search(q, token) : folderPage([], []);
      } else {
        const entry = tree[params.get('path') ?? ''];
        body = typeof entry === 'function' ? entry(token) : (entry ?? folderPage([], []));
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  return { requests };
}

/** 현재 URL 의 쿼리 값 — ?path= 가 인코딩돼 있어 문자열 비교 대신 디코드한 값을 본다. */
function queryOf(page: Page, name: string): string | null {
  return new URL(page.url()).searchParams.get(name);
}

/** 목록 영역(폴더·파일 행) — 경로 표시의 같은 이름 버튼과 구분한다. */
function objectList(page: Page) {
  return page.getByTestId('object-list');
}

/** 경로 표시(전체 › 제품 › …) */
function breadcrumb(page: Page) {
  return page.getByRole('navigation', { name: '폴더 경로' });
}

/** upload-urls 요청 본문 — 올릴 폴더(path, 루트면 없음)와 파일 상대 경로들 */
type UploadBody = { path?: string; files: { filename: string }[] };

/**
 * upload-urls 와 MinIO PUT 을 모킹하고 요청 본문·PUT URL 을 모은다. 대상 키는 서버 계약대로 prefix + path/ + filename,
 * PUT URL 은 묶음 안 순서(put/<i>)다.
 * @param rejectReason - 파일 이름을 받아 서버가 그 파일만 거부할 사유를 준다(WD-776 — 그 자리는 key·uploadUrl 없이 error 만). 없으면 모두 발급.
 * @param putStatus - n 번째(0부터) MinIO PUT 의 응답 상태 — 기본 200.
 */
async function mockUploadUrls(
  page: Page,
  options: { rejectReason?: (filename: string) => string | undefined; putStatus?: (n: number) => number } = {},
) {
  const payloads: UploadBody[] = [];
  const puts: string[] = [];
  await page.route(
    (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/objects/upload-urls`,
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON() as UploadBody;
      payloads.push(body);
      const base = body.path ? `${body.path}/` : '';
      const targets = body.files.map((f, i) => {
        const error = options.rejectReason?.(f.filename);
        return error ? { error } : { key: `${PREFIX}${base}${f.filename}`, uploadUrl: `https://minio.example.com/put/${i}` };
      });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ targets, expiresInSeconds: 900 }),
      });
    },
  );
  await page.route('https://minio.example.com/**', (route) => {
    const status = options.putStatus?.(puts.length) ?? 200;
    puts.push(route.request().url());
    return route.fulfill({ status, body: '' });
  });
  return { payloads, puts };
}

/** 업로드 드롭존 — 누르면 파일 선택, 안에 파일 인풋이 있다. 문구 앞에 올라갈 폴더가 붙을 수 있다. */
function dropzone(page: Page) {
  return page.getByRole('button', { name: /파일·폴더를 드래그하거나 클릭하여 업로드/ });
}

/** 드롭존의 파일 인풋으로 파일을 고른다(= 업로드 시작). */
function chooseFiles(page: Page, files: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) {
  return dropzone(page).locator('input[type="file"]').setInputFiles(files);
}

test.describe('FILE 오브젝트 탭 — 폴더 탐색', () => {
  test('폴더를 눌러 들어가고 경로 표시로 올라온다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    const mock = await setupFileDataset(page);
    await page.goto(`/data/datasets/${DATASET_ID}?tab=objects`);

    // 루트: 폴더 행이 먼저, 그다음 파일 행. 폴더 행의 크기·수정일 칸은 「—」.
    const list = objectList(page);
    await expect(list.getByRole('button', { name: '제품' })).toBeVisible();
    await expect(list.getByRole('button', { name: '문서' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'readme.txt' })).toBeVisible();
    await expect(list.getByTestId('folder-row').first()).toContainText('—');
    const rowTexts = await list.locator('[data-testid="folder-row"], [data-testid="file-row"]').allInnerTexts();
    expect(rowTexts[0]).toContain('제품');
    expect(rowTexts[1]).toContain('문서');
    expect(rowTexts[2]).toContain('readme.txt');
    // 기본 요청은 폴더 모드 — path·q·recursive 를 싣지 않는다.
    expect(mock.requests[0].get('path')).toBeNull();
    expect(mock.requests[0].get('q')).toBeNull();
    expect(mock.requests[0].get('recursive')).toBeNull();
    // 루트에서는 경로 표시가 「전체」 하나뿐이고 그것이 현재 위치다.
    await expect(breadcrumb(page).getByRole('button', { name: '전체' })).toHaveAttribute('aria-current', 'page');

    // 폴더 들어가기 → URL ?path=제품(탭 쿼리 유지) + 서버에 path=제품 으로 묻는다.
    await list.getByRole('button', { name: '제품' }).click();
    await expect.poll(() => queryOf(page, 'path')).toBe('제품');
    expect(queryOf(page, 'tab')).toBe('objects');
    await expect.poll(() => mock.requests.some((r) => r.get('path') === '제품')).toBe(true);
    // 파일 이름은 폴더 안 이름(마지막 세그먼트)만, title 은 전체 키.
    const overview = list.getByRole('button', { name: '개요.pdf', exact: true });
    await expect(overview).toBeVisible();
    await expect(overview).toHaveAttribute('title', 'equip/제품/개요.pdf');
    await expect(list.getByText('제품/개요.pdf', { exact: true })).toHaveCount(0);
    await expect(breadcrumb(page).getByRole('button', { name: '제품' })).toHaveAttribute('aria-current', 'page');
    await expect(breadcrumb(page).getByRole('button', { name: '전체' })).not.toHaveAttribute('aria-current', 'page');

    // 한 단계 더 → 경로 표시 「전체 › 제품 › Tibero7」
    await list.getByRole('button', { name: 'Tibero7' }).click();
    await expect.poll(() => queryOf(page, 'path')).toBe('제품/Tibero7');
    await expect(list.getByRole('button', { name: '설치.pdf', exact: true })).toBeVisible();
    await expect(list.getByText('1.0 MB')).toBeVisible();
    await expect(breadcrumb(page).getByRole('button')).toHaveText(['전체', '제품', 'Tibero7']);
    await expect(breadcrumb(page).getByRole('button', { name: 'Tibero7' })).toHaveAttribute('aria-current', 'page');

    // 경로 표시의 중간 조각으로 올라온다.
    await breadcrumb(page).getByRole('button', { name: '제품' }).click();
    await expect.poll(() => queryOf(page, 'path')).toBe('제품');
    await expect(list.getByRole('button', { name: '개요.pdf', exact: true })).toBeVisible();

    // 「전체」로 루트에 돌아오면 ?path= 가 사라진다(탭 쿼리는 남는다).
    await breadcrumb(page).getByRole('button', { name: '전체' }).click();
    await expect(list.getByRole('button', { name: 'readme.txt' })).toBeVisible();
    expect(queryOf(page, 'path')).toBeNull();
    expect(queryOf(page, 'tab')).toBe('objects');
  });
});

test.describe('FILE 오브젝트 탭 — 현재 폴더로 업로드', () => {
  // 업로드 드롭존·폴더 선택은 dataset:write 가 있을 때만 보인다(WD-139).
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
  });

  test('폴더를 올리면 현재 폴더 아래로 하위 상대 경로를 유지한다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupFileDataset(page);
    const { payloads } = await mockUploadUrls(page);

    // 실제 중첩 디렉터리를 webkitdirectory 인풋에 넘긴다 → 브라우저가 webkitRelativePath 를 채운다.
    const root = mkdtempSync(join(tmpdir(), 'fh-wd761-'));
    mkdirSync(join(root, 'site-A', '2026'), { recursive: true });
    writeFileSync(join(root, 'site-A', '2026', 'img.jpg'), 'a');
    writeFileSync(join(root, 'top.txt'), 'b');
    try {
      await page.goto(`/data/datasets/${DATASET_ID}?tab=objects&path=${encodeURIComponent('제품')}`);
      await expect(objectList(page).getByRole('button', { name: '개요.pdf', exact: true })).toBeVisible();

      await page.locator('input[webkitdirectory]').setInputFiles(root);

      await expect.poll(() => payloads.length).toBe(1);
      expect(payloads[0].path).toBe('제품');
      const names = payloads[0].files.map((f) => f.filename);
      // 선택한 폴더 이름이 최상위 세그먼트가 되므로 접미사로 본다 — 평면화되지 않았다.
      expect(names.some((n) => n.endsWith('site-A/2026/img.jpg'))).toBe(true);
      expect(names.some((n) => n.endsWith('top.txt'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * WD-1443 — 업로드 뒤 재조회가 실패했을 때 「다시 불러오기」 버튼의 초점 유지(실제 포커스라 happy-dom 으로 잴 수 없다).
 * WD-776 의 나머지(폴더 이름 보존·파일별 업로드 실패·재조회 실패 문구)는 vitest 로 옮겼다.
 */
test.describe('FILE 오브젝트 탭 — 재조회 실패 뒤 초점 (WD-1443)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
  });

  // 리뷰 후속(WD-1443): 「다시 불러오기」는 진행 중에도 disabled 가 아니라 aria-disabled 라 눌렀던 버튼이 초점을 지킨다
  test('「다시 불러오기」를 눌러 재조회가 진행·재실패하는 동안 버튼이 초점을 유지한다 (WD-1443)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupFileDataset(page, { tree: { '': folderPage([], []) } });
    await mockUploadUrls(page);
    let failList = false;
    let gate: (() => void) | null = null;
    let gated = false;
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/objects`,
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (!failList) return route.fallback();
        if (gated) await new Promise<void>((resolve) => { gate = resolve; });
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, message: '저장소 점검 중' }),
        });
      },
    );
    await page.goto(`/data/datasets/${DATASET_ID}?tab=objects`);
    await expect(page.getByText('오브젝트가 없습니다.')).toBeVisible();
    failList = true;
    await chooseFiles(page, { name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('n') });
    const retry = page.getByRole('button', { name: '다시 불러오기' });
    await expect(retry).toBeVisible({ timeout: 10_000 });

    gated = true;
    await retry.focus();
    await retry.click();
    // 진행 중: 같은 버튼이 aria-disabled 로 남고(disabled 아님) 초점을 지킨다
    const busy = page.getByRole('button', { name: '불러오는 중…' });
    await expect(busy).toHaveAttribute('aria-disabled', 'true');
    // Playwright 의 toBeDisabled 는 aria-disabled 도 비활성으로 보므로 네이티브 disabled 속성만 따로 본다
    await expect(busy).toHaveJSProperty('disabled', false);
    await expect(busy).toBeFocused();
    gated = false;
    await expect.poll(() => gate !== null).toBe(true);
    gate!();
    // 재실패 뒤에도 같은 버튼이 초점을 유지한다
    await expect(page.getByRole('button', { name: '다시 불러오기' })).toBeFocused({ timeout: 15_000 });
  });

  // 오프라인으로 멈추면 누른 버튼이 사라진다 — 초점이 body 로 떨어지지 않는지는 실제 브라우저에서만 잴 수 있다(WD-1917)
  test('오프라인에서 「다시 불러오기」를 누르면 초점이 연결 대기 안내로, 연결되면 목록으로 옮겨진다 (WD-1917)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    let mode: 'empty' | 'fail' | 'filled' = 'empty';
    await setupFileDataset(page, { tree: { '': () => (mode === 'filled' ? folderPage([], [file('new.txt')]) : folderPage([], [])) } });
    await mockUploadUrls(page);
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/objects`,
      (route) => {
        if (route.request().method() !== 'GET' || mode !== 'fail') return route.fallback();
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ status: 500 }) });
      },
    );
    await page.goto(`/data/datasets/${DATASET_ID}?tab=objects`);
    await expect(page.getByText('오브젝트가 없습니다.')).toBeVisible();
    mode = 'fail';
    await chooseFiles(page, { name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('n') });
    const retry = page.getByRole('button', { name: '다시 불러오기' });
    await expect(retry).toBeVisible({ timeout: 10_000 });

    await page.context().setOffline(true);
    await retry.click();
    const notice = page.getByTestId('objects-offline');
    await expect(notice).toBeVisible();
    await expect(notice.locator('..')).toBeFocused();

    mode = 'filled';
    await page.context().setOffline(false);
    await expect(objectList(page).getByRole('button', { name: 'new.txt' })).toBeVisible();
    await expect(objectList(page)).toBeFocused();
  });

  // 잠긴 동안 누른 버튼이 초점을 지키고, 마지막 쪽이라 버튼이 사라지면 목록이 초점을 받는다(WD-1917 리뷰 후속)
  test('오프라인에서 「더 보기」를 누르면 버튼이 초점을 지키고, 연결돼 마지막 쪽이 오면 목록으로 옮겨진다 (WD-1917)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupFileDataset(page, {
      tree: {
        '': (token) =>
          token === null ? folderPage([], [file('a.txt')], { hasMore: true, nextToken: 'a.txt' }) : folderPage([], [file('b.txt')]),
      },
    });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=objects`);
    const more = page.getByRole('button', { name: '더 보기' });
    await expect(more).toBeVisible();

    await page.context().setOffline(true);
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-disabled', 'true');
    await expect(more).toBeFocused();

    await page.context().setOffline(false);
    await expect(objectList(page).getByRole('button', { name: 'b.txt' })).toBeVisible();
    await expect(objectList(page)).toBeFocused();
  });
});
