import { expect, type Locator } from '@playwright/test';

/*
 * 포커스 링 box-shadow 층 판정 도우미 (WD-1645, WD-1648).
 * 출처: apps/firehub-web/e2e/fixtures/keyboard-focus.ts 의 shadowLayerColor·isTransparentColor·expectVisibleRingGap
 * (WD-1630 리뷰 후속 보강 포함). admin 은 별도 패키지라 import 하지 못해 복사한다 — 원본을 고치면 양쪽을 함께 본다.
 */

// 알파 값: 숫자(지수 표기 포함)·백분율·none(CSS Color 4 — 알파 none 은 0 으로 그린다).
const ALPHA_VALUE = String.raw`([-+\d.eE]+%?|none)`;
/** oklch(… / a)·color(… / a)·rgb(… / a) 의 슬래시 뒤 알파 */
const SLASH_ALPHA = new RegExp(String.raw`\/\s*${ALPHA_VALUE}\s*\)$`);
/** rgb(a)·hsl(a)(x, y, z, a) 의 넷째 쉼표 값 알파 */
const COMMA_ALPHA = new RegExp(String.raw`^(?:rgba?|hsla?)\((?:[^,()]*,){3}\s*${ALPHA_VALUE}\s*\)$`);

/**
 * 계산된 색이 완전히 투명(알파 0)인지 본다.
 * 왜: 'transparent'·'rgba(0, 0, 0, 0)' 문자열만 보면 oklch(… / 0)·rgb(… / 0%) 같은 알파 0 값을 놓쳐,
 * 링 간격 색이 투명이어도 시험이 통과한다.
 * @param color - getComputedStyle 이 돌려준 색 문자열
 */
export function isTransparentColor(color: string): boolean {
  const c = color.trim();
  if (c === 'transparent') return true;
  const alpha = c.match(SLASH_ALPHA)?.[1] ?? c.match(COMMA_ALPHA)?.[1];
  if (alpha === undefined) return false;
  return alpha === 'none' || parseFloat(alpha) === 0;
}

/**
 * 계산된 box-shadow 에서 퍼짐(spread)이 주어진 값인 「색 0px 0px 0px 퍼짐」 층의 색을 돌려준다. 없으면 null.
 * 왜: Tailwind ring·ring-offset 은 box-shadow 층으로 그려져, 포커스 링 간격의 색처럼 층마다 색을 봐야 한다.
 * 층은 쉼표로 이어지지만 괄호 안 쉼표(oklch·rgba)는 나누지 않는다 — 최상위 쉼표에서만 자른다.
 */
export function shadowLayerColor(boxShadow: string, spread: string): string | null {
  const suffix = ` 0px 0px 0px ${spread}`;
  const layer = boxShadow
    .split(/,(?![^(]*\))/)
    .map((part) => part.trim())
    .find((part) => part.endsWith(suffix));
  return layer ? layer.slice(0, -suffix.length) : null;
}

/**
 * 링 간격이 보이는지 단언하고, 이어 쓸 수 있게 마지막으로 읽은 box-shadow 를 돌려준다.
 * Tailwind ring-offset 은 간격 층(퍼짐 = 간격 너비)과 그 바깥 링 층(퍼짐 = 간격 + 링)을 box-shadow 로 그린다.
 * 두 층이 모두 그려질 때까지(transition) 다시 읽은 뒤, 간격 색이 투명하지 않고 링 색과 달라야 간격이 보인다 —
 * 퍼짐 숫자만 보면 간격 색이 투명·링 색이어도 통과해 「링이 배경과 한 덩이로 보이는」 결함이 돌아온다.
 * @param el - 링을 그리는 요소(포커스된 상태)
 * @param gapSpread - 간격 층 퍼짐(예: '1px')
 * @param ringSpread - 링 층 퍼짐(예: '3px')
 * @param label - 실패 메시지 앞에 붙일 대상 이름
 */
export async function expectVisibleRingGap(el: Locator, gapSpread: string, ringSpread: string, label: string) {
  let shadow = '';
  let layers: { gap: string | null; ring: string | null } = { gap: null, ring: null };
  await expect
    .poll(
      async () => {
        shadow = await el.evaluate((node) => getComputedStyle(node).boxShadow);
        layers = { gap: shadowLayerColor(shadow, gapSpread), ring: shadowLayerColor(shadow, ringSpread) };
        return layers.gap !== null && layers.ring !== null;
      },
      { message: `${label}: ${gapSpread} 간격 층과 ${ringSpread} 링 층이 없다` },
    )
    .toBe(true);
  expect(isTransparentColor(layers.gap ?? ''), `${label}: 링 간격 색이 투명해 아래 링 층이 비쳐 간격이 보이지 않는다`).toBe(false);
  expect(layers.gap, `${label}: 링 간격 색이 링 색과 같아 간격이 보이지 않는다`).not.toBe(layers.ring);
  return shadow;
}
