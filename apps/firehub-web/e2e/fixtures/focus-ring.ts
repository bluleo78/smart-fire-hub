import type { Page } from '@playwright/test';

/**
 * CodeMirror 편집기 초점 링 계산 스타일을 읽는 E2E 도우미 (WD-1591)
 * - happy-dom 은 계산 스타일을 재지 못해 초점 링 시험은 E2E 로 한다.
 * - --ring 은 oklch 일 수 있어 임시 요소에 color 로 넣어 계산색(rgb)을 얻는다 — box-shadow 계산값도 같은 형식이라 바로 비교된다.
 * @param ringOn 링을 그리는 요소 — 'editor' 는 .cm-editor 자신, 'wrapper' 는 그 부모(래퍼 focus-within 방식)
 */
export async function readFocusRing(page: Page, ringOn: 'editor' | 'wrapper') {
  return page.evaluate((ringOn) => {
    const editor = document.querySelector('.cm-editor') as HTMLElement;
    const host = ringOn === 'editor' ? editor : (editor.parentElement as HTMLElement);
    const probe = document.createElement('span');
    probe.style.color = 'var(--ring)';
    document.body.appendChild(probe);
    const ring = getComputedStyle(probe).color;
    probe.remove();
    const hostStyle = getComputedStyle(host);
    return {
      outlineStyle: getComputedStyle(editor).outlineStyle,
      boxShadow: hostStyle.boxShadow,
      borderColor: hostStyle.borderTopColor,
      ring,
    };
  }, ringOn);
}
