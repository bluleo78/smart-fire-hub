import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateDetailMocks } from '../../fixtures/ai-insight.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

test('CodeMirror에서 잘못된 JSON을 입력하면 오류를 표시하고 빌더 전환을 막는다', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const template = createTemplate({ id: 1540, builtin: false });
  await mockProactivePermissions(page);
  await setupTemplateDetailMocks(page, template.id, template);
  await page.goto(`/ai-insights/templates/${template.id}`);

  await page.getByRole('button', { name: '편집' }).click();
  await page.getByRole('tab', { name: 'JSON' }).click();
  const editor = page.getByRole('textbox', { name: '양식 JSON 편집' });

  await editor.click();
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('{\n  "sections": [],\n}');

  const alert = page.getByRole('tabpanel').getByRole('alert');
  const message = 'JSON 형식이 올바르지 않습니다. 3번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.';
  await expect(alert).toHaveText(message);
  await expect(editor).toBeFocused();

  await page.getByRole('tab', { name: '빌더' }).click();
  await expect(page.locator('[data-sonner-toast]')).toHaveText(message);
  await expect(page.getByRole('tab', { name: 'JSON', selected: true })).toBeVisible();
  await expect(alert).toBeVisible();
});
