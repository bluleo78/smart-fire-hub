/**
 * 차트 SVG 엘리먼트를 SVG/PNG 파일로 내보내는 유틸리티.
 *
 * 왜 필요한가?
 * - recharts/nivo는 차트를 <svg>로 렌더하지만, 사용자에게 노출되는 다운로드 버튼이 없었다.
 *   분석가가 차트를 보고서·메일에 첨부하려면 OS 캡처 도구로 직접 화면을 잘라야 했다.
 *   (이슈 #74)
 *
 * 동작 방식:
 * - SVG 추출: 차트 컨테이너에서 본 차트 그림 영역의 <svg>(findChartSvg)를 찾아 XMLSerializer로 직렬화 후 Blob 다운로드.
 *   게이지처럼 본 면 위에 겹친 오버레이 svg(바늘·값 글자)는 함께 합쳐 담는다(WD-1381).
 * - PNG 변환: 직렬화된 SVG를 data URL로 만들어 Image에 로드하고 Canvas에 그린 뒤 toBlob.
 *   computed style을 inline 스타일로 복사하지 않으면 외부 CSS(Tailwind 토큰 등)가 누락되므로
 *   주요 stroke/fill/font 속성을 수동으로 inline 처리한다.
 */
import { downloadBlob } from './download';

/** 범례 wrapper 셀렉터 — svg 제외 판정과 성공 토스트의 범례 한계 안내가 같은 기준을 쓰도록 한 곳에 둔다 (WD-1378). */
const LEGEND_SELECTOR = '.recharts-legend-wrapper';

/** 컨테이너에 범례가 화면에 있는지. 범례는 내보낸 파일에 포함되지 않아 안내 문구 여부에 쓴다. */
export function hasChartLegend(container: HTMLElement | null): boolean {
  return !!container?.querySelector(LEGEND_SELECTOR);
}

/**
 * 컨테이너에서 「본 차트 그리기 면」 svg 를 찾는다. 없으면 null (WD-1378).
 *
 * 왜 이렇게 판정하나: 표(정렬 아이콘)·지도(컨트롤)·누락 컬럼 안내(경고 아이콘)에도 작은 아이콘 svg 가 있어
 * 「첫 svg」 폴백을 쓰면 20px 아이콘이 성공 토스트와 함께 내려갔다. 아이콘 클래스 블랙리스트는 라이브러리가
 * 늘면 새므로 쓰지 않고, 15개 차트 뷰(recharts·nivo·직접 그린 박스플롯/캔들)가 모두 두르는
 * ChartDrawingArea([data-chart-drawing]) 안의 svg 만 인정한다. 그 안에서도 범례 아이콘(.recharts-legend-wrapper,
 * 파이는 본 차트보다 앞에 놓임)은 제외하고, 게이지처럼 오버레이 svg 가 섞인 경우 recharts 면을 우선한다.
 */
export function findChartSvg(container: HTMLElement | null): SVGSVGElement | null {
  if (!container) return null;
  const candidates = Array.from(
    container.querySelectorAll<SVGSVGElement>('[data-chart-drawing] svg'),
  ).filter((el) => !el.closest(LEGEND_SELECTOR));
  return candidates.find((el) => el.classList.contains('recharts-surface')) ?? candidates[0] ?? null;
}

/**
 * 본 면(base) 위에 겹쳐 그려진 「오버레이 svg」를 찾는다 (WD-1381).
 *
 * 왜 필요한가: 게이지는 색 호를 recharts 면(svg.recharts-surface)에 그리고, 바늘·가운데 점·값·범위 글자는
 * 그 위에 position:absolute 로 겹친 별도 svg 에 그린다. 본 면만 직렬화하면 파일에 호만 있고 바늘·숫자가 없는데도
 * 성공 토스트가 떴다. 그래서 같은 그리기 영역([data-chart-drawing]) 안에서 본 면 위에 겹친 svg 를 같이 담는다.
 *
 * 판정(표·지도·안내의 인라인 아이콘 svg 가 끼어들지 않게 좁게 잡는다):
 * - 같은 [data-chart-drawing] 안의 svg 이고, 범례 wrapper 밖이다.
 * - 본 면의 조상·자손이 아니고 본 면 자신도 아니다(본 면 안에 중첩된 svg 는 이미 본 면에 담긴다).
 * - 다른 svg 안에 중첩되지 않은 최상위 svg 다.
 * - computed position 이 absolute(본 면 위에 겹쳐 그린 것)이고 화면 면적이 0 보다 크다.
 */
export function findOverlaySvgs(base: SVGSVGElement): SVGSVGElement[] {
  const area = base.closest('[data-chart-drawing]');
  if (!area) return [];
  return Array.from(area.querySelectorAll<SVGSVGElement>('svg')).filter((el) => {
    if (base.contains(el) || el.contains(base)) return false; // contains 는 자기 자신도 포함한다
    if (el.closest(LEGEND_SELECTOR)) return false;
    if (el.parentElement?.closest('svg')) return false;
    if (window.getComputedStyle(el).position !== 'absolute') return false;
    const rect = el.getBoundingClientRect();
    return rect.width * rect.height > 0;
  });
}

/** 직렬화 시 보존할 핵심 시각 속성만 복사 (전체 복사 시 결과 파일이 비대해짐) */
const COPY_PROPS = [
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'font-size',
  'font-family',
  'font-weight',
  'text-anchor',
];

/**
 * svg 를 복제하고 자손의 computed style 일부를 inline 으로 복사한다 → 외부 CSS(Tailwind 토큰 등) 누락 방지.
 * 본 면과 오버레이가 같은 규칙을 쓰도록 한 곳에 둔다.
 */
function cloneWithInlineStyles(svg: SVGSVGElement): SVGSVGElement {
  const clone = svg.cloneNode(true) as SVGSVGElement;

  // 원본 svg와 clone 모두 동일 트리 순서이므로 동시 순회로 computed style 복사.
  const originals = svg.querySelectorAll<SVGElement>('*');
  const clones = clone.querySelectorAll<SVGElement>('*');
  originals.forEach((node, idx) => {
    const target = clones[idx];
    if (!target) return;
    const computed = window.getComputedStyle(node);
    const styles: string[] = [];
    COPY_PROPS.forEach((prop) => {
      const value = computed.getPropertyValue(prop);
      if (value) styles.push(`${prop}: ${value}`);
    });
    if (styles.length > 0) {
      const existing = target.getAttribute('style') ?? '';
      target.setAttribute('style', `${existing};${styles.join(';')}`);
    }
  });
  return clone;
}

/** 중첩 svg(본 면·오버레이 공통)의 배치용 인라인 스타일 — x·y·width·height 속성으로 대신하므로 지운다 */
const NESTED_SVG_LAYOUT_PROPS = ['position', 'top', 'left', 'right', 'bottom', 'width', 'height', 'pointer-events'];

/**
 * SVG 엘리먼트를 자체 완결형 문자열로 직렬화한다.
 * - viewBox/width/height 보장, computed style 일부를 inline 처리
 * - 본 면 위에 겹친 오버레이 svg(게이지의 바늘·값·범위 글자, WD-1381)가 있으면 바깥 svg(합집합 크기) 안에
 *   중첩 svg 로 담는다. 중첩 svg 의 x·y 는 화면 좌표 차이 — 화면과 같은 위치로 합친다.
 * - 오버레이가 없으면 예전과 같은 최상위 svg 하나(중첩 없음)다.
 * @returns 마크업과 PNG 캔버스 크기에 쓸 폭·높이(오버레이가 있으면 합집합)
 */
export function serializeChartSvg(svg: SVGSVGElement): { markup: string; width: number; height: number } {
  const clone = cloneWithInlineStyles(svg);
  const rect = svg.getBoundingClientRect();
  const overlays = findOverlaySvgs(svg);

  if (overlays.length === 0) {
    // width/height/viewBox 보강
    if (!clone.getAttribute('width')) clone.setAttribute('width', String(rect.width));
    if (!clone.getAttribute('height')) clone.setAttribute('height', String(rect.height));
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    }
    return { markup: new XMLSerializer().serializeToString(clone), width: rect.width, height: rect.height };
  }

  // 본 면·오버레이 화면 좌표의 합집합 — 바깥 svg 크기와 중첩 svg 의 상대 위치 기준
  const overlayRects = overlays.map((o) => o.getBoundingClientRect());
  const all = [rect, ...overlayRects];
  const left = Math.min(...all.map((r) => r.left));
  const top = Math.min(...all.map((r) => r.top));
  const width = Math.max(...all.map((r) => r.right)) - left;
  const height = Math.max(...all.map((r) => r.bottom)) - top;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const outer = document.createElementNS(SVG_NS, 'svg');
  // xmlns 속성은 직접 달지 않는다 — SVG 네임스페이스 요소라 직렬화기가 한 번 붙이고, 직접 달면 일부 구현이 중복으로 내보낸다
  outer.setAttribute('width', String(width));
  outer.setAttribute('height', String(height));
  outer.setAttribute('viewBox', `0 0 ${width} ${height}`);

  // 중첩 svg 로 놓는다 — 크기는 화면에서 잰 값으로 고정하고 viewBox 가 없으면 화면 크기 기준으로 둔다
  const place = (el: SVGSVGElement, r: DOMRect) => {
    NESTED_SVG_LAYOUT_PROPS.forEach((prop) => el.style.removeProperty(prop));
    if (el.getAttribute('style') === '') el.removeAttribute('style');
    el.setAttribute('x', String(r.left - left));
    el.setAttribute('y', String(r.top - top));
    el.setAttribute('width', String(r.width));
    el.setAttribute('height', String(r.height));
    if (!el.getAttribute('viewBox')) el.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
    outer.appendChild(el);
  };
  place(clone, rect);
  overlays.forEach((o, i) => place(cloneWithInlineStyles(o), overlayRects[i]));

  return { markup: new XMLSerializer().serializeToString(outer), width, height };
}

/** 차트 SVG를 .svg 파일로 다운로드. */
export function exportChartAsSvg(svg: SVGSVGElement, filename: string): void {
  const { markup } = serializeChartSvg(svg);
  const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
  downloadBlob(filename.endsWith('.svg') ? filename : `${filename}.svg`, blob);
}

/**
 * 차트 SVG를 PNG로 변환해 다운로드.
 * @param scale 캔버스 픽셀 배율(고해상도 출력용, 기본 2배)
 */
export async function exportChartAsPng(
  svg: SVGSVGElement,
  filename: string,
  scale = 2
): Promise<void> {
  // 오버레이(게이지 바늘·값)를 합친 마크업과 그 합집합 크기 — 캔버스가 합친 그림 전체를 담는다 (WD-1381)
  const { markup: serialized, width: measuredW, height: measuredH } = serializeChartSvg(svg);
  const width = measuredW || 800;
  const height = measuredH || 400;

  // base64 인코딩으로 data URL 생성 (한글 등 멀티바이트 안전 — TextEncoder 사용)
  const bytes = new TextEncoder().encode(serialized);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const base64 = window.btoa(binary);
  const dataUrl = `data:image/svg+xml;base64,${base64}`;

  // SVG → Image → Canvas → PNG Blob
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG → Image 로드 실패'));
    img.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context를 가져올 수 없습니다.');

  // 차트 배경이 투명하면 PNG에서 검게 보일 수 있어 흰색으로 채움
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, width, height);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!blob) throw new Error('PNG Blob 변환 실패');
  downloadBlob(filename.endsWith('.png') ? filename : `${filename}.png`, blob);
}

/** 파일명용 안전 문자열로 변환 (공백·특수문자 → 언더스코어). */
export function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'chart';
}