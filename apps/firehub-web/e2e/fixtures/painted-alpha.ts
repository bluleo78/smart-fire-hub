import type { Locator } from '@playwright/test';

/** 요소의 계산된 배경색을 투명한 1px 캔버스에 칠해 본 알파(0~255) — oklch·rgb 등 표기와 상관없이 불투명한지 잰다. */
export async function paintedAlpha(target: Locator): Promise<number> {
  return target.evaluate((el) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    // 해석 못 하는 색은 대입이 무시돼 기본값 검정(불투명)이 남는다 — 거짓 통과하지 않게 투명에서 시작한다(WD-1735)
    ctx.fillStyle = 'transparent';
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  });
}
