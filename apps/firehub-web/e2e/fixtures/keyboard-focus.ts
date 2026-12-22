import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 키보드 초점 이동 도우미 (WD-927)
 * 페이지에서 Tab 만 눌러 대상에 초점이 닿을 때까지 이동한다 — 바로 앞 요소를 가정하지 않아,
 * 대상 앞에 초점을 받는 요소(필터·안내 등)가 늘어도 키보드 경로가 있는 한 시험이 깨지지 않는다.
 * 끝내 닿지 못하면 예외로 실패한다(키보드로 닿을 수 없다는 뜻).
 * @param page - 대상 페이지
 * @param target - 초점이 닿아야 할 요소
 * @param maxTabs - 최대 키 입력 횟수(사이드바 메뉴를 지나갈 여유)
 * @param key - 초점을 옮길 키(기본 'Tab', 거슬러 가려면 'Shift+Tab')
 */
export async function tabUntilFocused(page: Page, target: Locator, maxTabs = 60, key = 'Tab'): Promise<void> {
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press(key);
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`${key} ${maxTabs}번 안에 대상에 초점이 닿지 않았다`);
}

/**
 * 초점 표시에 관련된 계산 스타일을 읽는다 (WD-949)
 * 고대비 초점 시험이 outline·offset·box-shadow 와 :focus-visible 여부를 한 번에 단언하도록 모은다.
 * @param el - 스타일을 읽을 요소
 */
export async function readFocusStyle(el: Locator) {
  return el.evaluate((node) => {
    const cs = getComputedStyle(node);
    return {
      focusVisible: node.matches(':focus-visible'),
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      outlineOffset: cs.outlineOffset,
      outlineColor: cs.outlineColor,
      boxShadow: cs.boxShadow,
    };
  });
}

// 알파 값: 숫자(지수 표기 포함)·백분율·none(CSS Color 4 — 알파 none 은 0 으로 그린다).
const ALPHA_VALUE = String.raw`([-+\d.eE]+%?|none)`;
/** oklch(… / a)·color(… / a)·rgb(… / a) 의 슬래시 뒤 알파 */
const SLASH_ALPHA = new RegExp(String.raw`\/\s*${ALPHA_VALUE}\s*\)$`);
/** rgb(a)·hsl(a)(x, y, z, a) 의 넷째 쉼표 값 알파 */
const COMMA_ALPHA = new RegExp(String.raw`^(?:rgba?|hsla?)\((?:[^,()]*,){3}\s*${ALPHA_VALUE}\s*\)$`);

/**
 * 계산된 색이 완전히 투명(알파 0)인지 본다 (WD-1630 리뷰 후속)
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
 * 계산된 box-shadow 를 층으로 나눈다 (WD-1713 — shadowLayerColor·hasShadowSpread 공용)
 * 층은 쉼표로 이어지지만 괄호 안 쉼표(oklch·rgba)는 나누지 않는다.
 */
function splitShadowLayers(boxShadow: string): string[] {
  return boxShadow.split(/,(?![^(]*\))/).map((part) => part.trim());
}

/**
 * 계산된 box-shadow 에서 퍼짐(spread)이 주어진 값인 「색 0px 0px 0px 퍼짐」 층의 색을 돌려준다. 없으면 null.
 * 왜: Tailwind ring·ring-offset 은 box-shadow 층으로 그려져, 링 간격의 색(WD-1630)처럼 층마다 색을 봐야 할 때가 있다.
 * 층은 쉼표로 이어지지만 괄호 안 쉼표(oklch·rgba)는 나누지 않는다.
 */
export function shadowLayerColor(boxShadow: string, spread: string): string | null {
  const suffix = ` 0px 0px 0px ${spread}`;
  const layer = splitShadowLayers(boxShadow).find((part) => part.endsWith(suffix));
  return layer ? layer.slice(0, -suffix.length) : null;
}

/**
 * 계산된 box-shadow 에 퍼짐이 정확히 `spread` 인 「색 0px 0px 0px 퍼짐」 층이 있는지 본다 (WD-1713)
 * 왜: `toContain('3px')` 는 transition 중간값(2.93px 등)에도 맞아, 링이 다 그려지기 전에 기다림이 끝나 flaky 가 났다.
 * 각 층에서 끝의 inset 을 떼어 낸 뒤 접미 일치로 비교하므로 13px·30px 같은 다른 값은 맞지 않는다.
 * Chrome 계산값 꼴(색 앞, inset 뒤)만 지원한다.
 * @param boxShadow - getComputedStyle 이 돌려준 box-shadow
 * @param spread - 기대하는 퍼짐(예: '3px')
 * @param opts.inset - 기대하는 inset 여부(기본 false — 바깥 링)
 */
export function hasShadowSpread(boxShadow: string, spread: string, opts: { inset?: boolean } = {}): boolean {
  const wantInset = opts.inset ?? false;
  const suffix = ` 0px 0px 0px ${spread}`;
  return splitShadowLayers(boxShadow).some((layer) => {
    // Chrome 계산값은 inset 을 층 끝에 둔다
    const isInset = layer.endsWith(' inset');
    const body = isInset ? layer.slice(0, -' inset'.length) : layer;
    return isInset === wantInset && body.endsWith(suffix);
  });
}

/**
 * 링 간격이 보이는지 단언한다 (WD-1630)
 * Tailwind ring-offset 은 간격 층(퍼짐 = 간격 너비)과 그 바깥 링 층(퍼짐 = 간격 + 링)을 box-shadow 로 그린다.
 * 두 층이 모두 그려질 때까지(transition) 다시 읽은 뒤, 간격 색이 투명하지 않고 링 색과 달라야 간격이 보인다 —
 * 퍼짐 숫자만 보면 간격 색이 투명·링 색이어도 통과해 「링이 알약과 한 덩이로 보이는」 결함이 돌아온다.
 * @param el - 링을 그리는 요소(포커스된 상태)
 * @param gapSpread - 간격 층 퍼짐(예: '1px')
 * @param ringSpread - 링 층 퍼짐(예: '3px')
 * @param label - 실패 메시지 앞에 붙일 대상 이름
 */
export async function expectVisibleRingGap(el: Locator, gapSpread: string, ringSpread: string, label: string) {
  let layers: { gap: string | null; ring: string | null } = { gap: null, ring: null };
  await expect
    .poll(
      async () => {
        const { boxShadow } = await readFocusStyle(el);
        layers = { gap: shadowLayerColor(boxShadow, gapSpread), ring: shadowLayerColor(boxShadow, ringSpread) };
        return layers.gap !== null && layers.ring !== null;
      },
      { message: `${label}: ${gapSpread} 간격 층과 ${ringSpread} 링 층이 없다 (WD-924·WD-1630)` },
    )
    .toBe(true);
  expect(isTransparentColor(layers.gap ?? ''), `${label}: 링 간격 색이 투명해 아래 링 층이 비쳐 간격이 보이지 않는다 (WD-1630)`).toBe(false);
  expect(layers.gap, `${label}: 링 간격 색이 링 색과 같아 간격이 보이지 않는다 (WD-1630)`).not.toBe(layers.ring);
}
