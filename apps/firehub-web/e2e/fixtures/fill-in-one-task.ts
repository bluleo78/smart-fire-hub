import type { ElementHandle, Locator, Page } from '@playwright/test';

/**
 * 여러 입력 칸의 값을 한 작업(한 evaluate) 안에서 차례로 바꾼다 — 바꾸기 사이에 React 렌더가 끼지 않게 해,
 * 핸들러가 렌더 시점 값(옛 상태)으로 앞선 변경을 덮어쓰지 않는지 보는 시험용(clickInOneTask 와 같은 쓰임, WD-1252).
 *
 * - React 는 input 의 value 세터를 가로채므로 원본(HTMLInputElement.prototype) 세터로 넣고 input 이벤트를 보낸다.
 * - 못 찾는 칸이 있으면 elementHandle 이 시간 초과로 던진다. 만든 핸들은 끝나면(실패해도) dispose 한다.
 */
export async function fillInOneTask(page: Page, entries: [Locator, string][]) {
  const settled = await Promise.allSettled(entries.map(([target]) => target.elementHandle()));
  const handles = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value as ElementHandle] : []));
  try {
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw (failed as PromiseRejectedResult).reason;
    await page.evaluate(
      ({ els, values }) => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        els.forEach((el, i) => {
          setValue?.call(el as HTMLInputElement, values[i]);
          (el as HTMLInputElement).dispatchEvent(new Event('input', { bubbles: true }));
        });
      },
      { els: handles, values: entries.map(([, value]) => value) },
    );
  } finally {
    await Promise.all(handles.map((h) => h.dispose()));
  }
}
