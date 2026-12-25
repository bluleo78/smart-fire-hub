import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';

/**
 * 데이터 탭 SQL 편집기 「실행」의 초점 유지 E2E (WD-2008).
 * @input — happy-dom 은 네이티브 disabled 버튼에도 초점을 그대로 둬 초점 유지 단언이 거짓 통과한다. 키 반복도 실제 브라우저에서만 잰다.
 */

const DATASET_ID = 1;

/** 끝나는 길마다 화면이 달라(결과 줄·오류 칸) 성공과 실패를 따로 본다 */
const RESPONSES = [
  {
    name: '성공',
    status: 200,
    body: { queryType: 'UPDATE', columns: [], rows: [], affectedRows: 3, executionTimeMs: 5, error: null },
    shown: '3행이 영향 받았습니다.',
  },
  { name: '실패', status: 500, body: { message: '서버 오류로 실행하지 못했습니다.' }, shown: '서버 오류로 실행하지 못했습니다.' },
];

for (const { name, status, body, shown } of RESPONSES) {
  test(`키보드로 SQL 「실행」을 누르면 실행 중·${name} 뒤에도 초점이 남고, 누르고 있는 Enter 는 다시 실행하지 않는다 (WD-2008)`, { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // SQL 버튼은 쓰기 권한이 있을 때만 보인다(WD-139)
    await grantDatasetPermissions(page);
    await setupDatasetDetailMocks(page, DATASET_ID);
    // 실행 응답을 붙들어 「실행 중」 상태를 만든다
    const held = await holdApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/query`, status, body);
    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: 'SQL' }).click();
    const editor = page.getByRole('textbox', { name: '데이터셋 SQL 쿼리 편집' });
    await editor.click();
    await page.keyboard.type('UPDATE incidents SET status = 1');
    // 자동완성 목록이 열려 있으면 닫는다
    await page.keyboard.press('Escape');

    const runButton = page.getByRole('button', { name: '실행', exact: true });
    await expect(runButton).toBeEnabled();
    await runButton.focus();
    await page.keyboard.down('Enter');
    await expect(runButton).toHaveAttribute('aria-disabled', 'true');
    await expect(runButton).toBeFocused();

    held.release();
    await expect(page.getByText(shown)).toBeVisible();
    await expect(runButton).not.toHaveAttribute('aria-disabled');
    await expect(runButton).toBeFocused();
    // 떼지 않은 채 다시 down 하면 repeat 키 입력이 된다
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(runButton).not.toHaveAttribute('aria-disabled');
    await expectSingleHeldRequest(() => held.requests.length);
  });
}
