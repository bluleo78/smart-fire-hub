import { useSyncExternalStore } from 'react';

/**
 * `--background` CSS 변수의 실제 계산값을 Cytoscape 호환 색으로 읽어오는 훅 (#507).
 *
 * 무엇: `getComputedStyle(document.documentElement)`로 현재 테마의 `--background`
 *       (예: `oklch(0.13 0.015 280)`) 값을 읽고, `toCytoscapeColor`로 `rgb()` 문자열로
 *       변환해 반환한다.
 * 왜: Cytoscape는 캔버스(2D context)에 직접 그리므로 스타일시트가 CSS 변수(`var(--background)`)를
 *     읽지 못해 리터럴 색이 필요했다(#377). 리터럴을 고정 상수로 박아 두면 테마 컬러
 *     (indigo/ocean/sunset)마다 다른 실제 `--background` 값과 어긋나, 엣지 라벨 배경 박스가
 *     캔버스 배경과 다른 색의 사각형 얼룩으로 보인다(#507 최초 결함).
 *     **회귀(#507 크로스체크)**: 최초 수정은 `--background`의 원시 문자열(`oklch(...)`)을
 *     그대로 반환했는데, Cytoscape의 색상 파서(`colorname2tuple || hex2tuple || rgb2tuple ||
 *     hsl2tuple`)는 OKLCH 문법을 모른다 — 파싱 실패로 라벨 배경이 다시 (이번엔 검정에 가까운
 *     값으로) 실제 배경과 어긋났다. 그래서 훅이 반환하기 전에 직접 변환한다.
 * 어떻게 변경을 감지하는가: 다크/라이트 전환(next-themes)과 테마 컬러 전환(useThemeColor)은
 *   모두 `document.documentElement`의 class를 바꾸는 방식으로 구현돼 있다. 두 훅(각각 다른
 *   컨텍스트/모듈)에 개별적으로 의존해 재계산 타이밍을 맞추는 대신, `useSyncExternalStore` +
 *   `MutationObserver`로 `class` 속성 변화를 직접 구독한다 — DOM이라는 외부 소스를 구독하는
 *   React 표준 패턴이며, effect 안에서 setState를 직접 호출하지 않아도 되고(react-hooks
 *   set-state-in-effect 회피) React 컴포넌트 트리에서의 effect 실행 순서(부모의 class 갱신이
 *   자식의 읽기보다 먼저 일어난다는 보장)에도 기대지 않는다.
 */
export function useCanvasBackground(): string {
  return useSyncExternalStore(subscribe, readComputedBackground, () => '');
}

// documentElement의 class 속성 변화를 구독한다 — 콜백이 곧 "값이 바뀌었을 수 있다"는 신호다.
function subscribe(onStoreChange: () => void): () => void {
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

// 마지막으로 변환한 원문과 결과 — getSnapshot 은 렌더마다(그리고 tearing 검사로 한 번 더) 불리므로,
// 원문이 같으면 파싱·색 변환을 다시 하지 않는다.
let lastRaw: string | null = null;
let lastColor = '';

// SSR/테스트 환경(window 없음)에서는 빈 문자열을 반환해 호출부가 리터럴 폴백을 쓰도록 한다.
function readComputedBackground(): string {
  if (typeof window === 'undefined') return '';
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
  if (raw !== lastRaw) {
    lastRaw = raw;
    lastColor = toCytoscapeColor(raw);
  }
  return lastColor;
}

// CSS 숫자 토큰(부호·소수·앞자리 0 생략 `.003`·지수 허용) — cytoscape 3.34 의 number 정규식과 같다.
// oklch 항과 cytoscape 통과 판정이 함께 쓴다. 단위(%, 각도)는 쓰는 쪽에서 붙인다.
const NUM = '(?:[-+]?(?:(?:\\d+|\\d*\\.\\d+)(?:[Ee][+-]?\\d+)?))';
// 항별 허용 단위: L·C 는 숫자 또는 퍼센트, H 는 숫자 또는 각도 단위(deg·rad·grad·turn) (CSS Color 4). 모두 `none` 허용.
// 끝의 `/ 알파` 는 선택(알파는 읽기만 하고 버린다).
const OKLCH_LC_TERM = `(${NUM}%?|none)`;
const OKLCH_H_TERM = `(${NUM}(?:deg|rad|grad|turn)?|none)`;
const OKLCH_PATTERN = new RegExp(
  `^oklch\\(\\s*${OKLCH_LC_TERM}\\s+${OKLCH_LC_TERM}\\s+${OKLCH_H_TERM}(?:\\s*/\\s*(?:${NUM}%?|none))?\\s*\\)$`,
  'i',
);
// oklch 가 아닐 때 그대로 넘겨도 되는 값 — cytoscape 3.34 색 파서(hex3·hex6·rgba·hsla 정규식)를 그대로 옮겼다.
// 왜 그대로 옮기나: 이보다 조금이라도 느슨하면(4·8자리 hex, 공백 구분·괄호 안 여백 rgb, 퍼센트 알파 등)
// cytoscape 가 거부해 기본값 #000 — 이 결함의 검은 상자 — 이 다시 나온다. 색 이름은 cytoscape 표와
// 일치시키기 어려워 받지 않는다(그 경우 graphChrome 리터럴 폴백 — 검정보다 낫다).
const CYTOSCAPE_NATIVE_PATTERN = new RegExp(
  '^(?:' +
    '#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}' +
    `|rgba?\\(${NUM}%?\\s*,\\s*${NUM}%?\\s*,\\s*${NUM}%?(?:\\s*,\\s*${NUM})?\\)` +
    `|hsla?\\(${NUM}\\s*,\\s*${NUM}%\\s*,\\s*${NUM}%(?:\\s*,\\s*${NUM})?\\)` +
    ')$',
);

// 색상각 단위를 도(°)로 바꾸는 배율(CSS Values 4). 단위가 없으면 도로 본다.
const HUE_UNIT_TO_DEG: Record<string, number> = { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 };

// 항 하나를 숫자로 바꾼다: none → 0, 퍼센트면 percentScale(100% 에 해당하는 값)로 환산, 그 외는 그대로.
function parseTerm(term: string, percentScale: number): number {
  if (/^none$/i.test(term)) return 0;
  if (term.endsWith('%')) return (parseFloat(term) / 100) * percentScale;
  return parseFloat(term);
}

// 색상각 항을 도(°)로 읽는다 — rad·grad·turn 은 배율로 환산한다(압축기가 turn 으로 다시 쓸 수 있다).
// 퍼센트는 정규식이 이미 막았으므로 단위 접미사만 본다.
function parseHue(term: string): number {
  if (/^none$/i.test(term)) return 0;
  const unit = /[a-z]+$/i.exec(term)?.[0].toLowerCase() ?? 'deg';
  return parseFloat(term) * HUE_UNIT_TO_DEG[unit];
}

// 선형 sRGB 채널(0~1) → 감마 보정 sRGB(0~255), 범위 밖 값은 클램프
function toChannel(v: number): number {
  const clamped = Math.min(1, Math.max(0, v));
  const gamma = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, gamma)) * 255);
}

/**
 * CSS 색 문자열을 Cytoscape가 파싱 가능한 값으로 바꾼다 (#507 회귀 수정, WD-1703 확장).
 *
 * 왜 DOM(`el.style.color` + `getComputedStyle`)이나 canvas(`ctx.fillStyle`) 정규화 대신
 * 직접 계산하는가: 그 방식들은 브라우저의 OKLCH CSS 파서 지원 여부에 기대는데, 이 값은
 * 매 리렌더/테마 전환마다 읽어야 하므로 환경(구형 브라우저·jsdom 단위 테스트)에 따라 달라지면
 * 안 된다. CSS Color 4 스펙의 OKLab → 선형 sRGB 변환 행렬(Björn Ottosson)을 그대로
 * 구현해 환경 독립적으로 계산한다.
 *
 * WD-1703: 운영 빌드의 CSS 압축기가 `--background` 를 `oklch(97.5% .003 264)`(L 퍼센트·앞자리 0
 * 생략)로 다시 써서 기존 3-숫자 정규식이 매칭에 실패했고, 원문이 그대로 cytoscape 로 가
 * 라벨 배경이 검게 나왔다. 그래서 퍼센트 L·C, 각도 단위, `none`, 대문자, `/ 알파` 까지 받는다
 * (배경은 불투명이라 알파는 버린다). L 은 [0,1], C 는 0 이상으로 자른다(CSS Color 4 가 파싱 때 하는 것과 같다).
 * oklch 가 아니면: cytoscape 파서가 받는 형식(#rgb·#rrggbb·쉼표 rgb(a)·hsl(a))만 통과시키고, 그 밖
 * (색 이름·color-mix·lab·var 등)은 '' 를 돌려 호출부가 graphChrome 리터럴 폴백을 쓰게 한다.
 */
export function toCytoscapeColor(raw: string): string {
  const value = raw.trim();
  const match = value.match(OKLCH_PATTERN);
  if (!match) return CYTOSCAPE_NATIVE_PATTERN.test(value) ? value : '';

  const l = Math.min(1, Math.max(0, parseTerm(match[1], 1))); // L: 100% = 1, [0,1] 로 자름
  const c = Math.max(0, parseTerm(match[2], 0.4)); // C: 100% = 0.4 (CSS Color 4), 음수는 0
  const hRad = (parseHue(match[3]) * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  // OKLab → LMS (비선형)
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
  const lc = l_ ** 3;
  const mc = m_ ** 3;
  const sc = s_ ** 3;

  // LMS → 선형 sRGB
  const linearR = 4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc;
  const linearG = -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc;
  const linearB = -0.0041960863 * lc - 0.7034186147 * mc + 1.7076147010 * sc;

  return `rgb(${toChannel(linearR)}, ${toChannel(linearG)}, ${toChannel(linearB)})`;
}
