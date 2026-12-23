/**
 * reportLinks — HTML 리포트 문서 안 링크를 눌렀을 때의 판정·동작 (WD-1775)
 *
 * 왜: srcdoc 문서의 기준 주소는 바깥 앱 주소라, 외부·상대·SVG 링크와 `#` 목차까지 모두 iframe 자체를 옮겨
 * 리포트가 사라진다. target=_blank 는 sandbox 에 막혀 반응이 없다. sandbox 를 느슨하게 하지 않고 바깥 창이 대신 처리한다.
 */

/** 이름이 가리키는 요소 — id 가 먼저고 없으면 옛 앵커(a[name]) */
function findNamed(doc: Document, name: string): HTMLElement | undefined {
  return (
    doc.getElementById(name) ??
    Array.from(doc.querySelectorAll<HTMLElement>('a[name]')).find((a) => a.getAttribute('name') === name)
  );
}

/**
 * 주소의 `#` 뒤 이름이 가리키는 곳으로 간다. 맞는 곳이 없으면 아무 일도 하지 않는다 (WD-1775)
 * 브라우저의 문서 안 이동을 대신하므로 접힌 details 펼치기와 초점 옮기기도 한다.
 * 펼친 뒤 스크롤하기 전에 beforeScroll 을 부른다 — toggle 이벤트는 스크롤 뒤에 와서 높이를 맞추기에 늦다 (WD-1807)
 */
function goToFragment(doc: Document, fragment: string, beforeScroll?: () => void) {
  let decoded = fragment;
  try {
    // 한글 id 는 href 에 퍼센트 인코딩으로 적혀 있을 수 있다
    decoded = decodeURIComponent(fragment);
  } catch {
    // `#100%` 처럼 깨진 인코딩은 원문으로만 찾는다
  }
  const target = fragment === '' ? undefined : (findNamed(doc, fragment) ?? findNamed(doc, decoded));
  if (!target) {
    // 「top」 이라는 이름의 요소가 없을 때만 문서 맨 위를 뜻한다
    if (fragment === '' || fragment.toLowerCase() === 'top') doc.documentElement.scrollIntoView();
    return;
  }
  for (let d = target.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  beforeScroll?.();
  // 초점을 옮겨야 다음 Tab 이 목차가 아니라 옮겨 간 절에서 이어진다
  target.focus({ preventScroll: true });
  // 링크·버튼처럼 스스로 초점을 받는 대상에 tabindex=-1 을 달면 Tab 순서에서 빠진다 — 초점이 가지 않은 대상에만 단다
  if (doc.activeElement !== target && !target.hasAttribute('tabindex')) {
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }
  // scrollIntoView 는 같은 출처인 바깥 화면까지 스크롤한다 — 내용 높이 iframe(실행 상세)에서도 보인다
  target.scrollIntoView();
}

/** 링크 주소를 푼다. 빈 주소(이 문서 자신 — 풀면 앱 주소가 된다)와 풀 수 없는 주소는 null */
function resolveUrl(raw: string, base: string): URL | null {
  if (raw === '') return null;
  try {
    return new URL(raw, base);
  } catch {
    return null;
  }
}

/**
 * 리포트 문서의 click 리스너 — 누른 링크의 종류에 따라 새 탭·스크롤·차단 중 하나를 한다 (WD-1775)
 *
 * - `#이름`: 그 자리로 이동 / http(s): 바깥 창에서 noopener 새 탭 / mailto·tel: 바깥 창에서 메일·전화 앱 열기
 * - 그 밖(data:·javascript:·blob:·풀 수 없는 주소)은 막는다 — 바깥 창의 window.open 에 절대 넘기지 않는다
 *
 * beforeScroll: 목차 이동에서 접힌 details 를 펼친 뒤, 스크롤하기 전에 부른다 (WD-1807)
 */
export function handleReportLinkClick(e: MouseEvent, beforeScroll?: () => void): void {
  // 대상은 iframe 의 다른 realm 요소라 instanceof Element 가 거짓이다
  const link = (e.target as Element | null)?.closest?.('a, area');
  // SVG 링크는 .href 가 문자열이 아니므로 속성을 읽는다
  const raw = (link?.getAttribute('href') ?? link?.getAttribute('xlink:href'))?.trim();
  if (!link || raw === undefined) return;

  const doc = link.ownerDocument;
  const url = resolveUrl(raw, doc.baseURI);
  const isWeb = url !== null && (url.protocol === 'http:' || url.protocol === 'https:');
  // `#` 판정은 속성 원문으로 한다 — 풀면 앱 주소가 붙어 외부 링크와 구별되지 않는다
  const isFragment = raw.startsWith('#');
  // 보조키를 누른 클릭은 브라우저가 이미 새 탭·새 창으로 연다
  if (isWeb && !isFragment && (e.ctrlKey || e.metaKey || e.shiftKey)) return;

  // 이 아래는 모두 iframe 이 이동하지 않게 막고, 할 일이 있으면 바깥에서 대신 한다
  e.preventDefault();
  if (isFragment) goToFragment(doc, raw.slice(1), beforeScroll);
  // 메일·전화도 새 탭으로 연다 — sandbox 안에서는 앱 열기가 막히고, _self 로 열면 화면은 그대로여도 beforeunload 가 나
  // 저장하지 않은 편집이 있을 때 이탈 확인이 뜬다. 앱이 열리면 브라우저가 그 탭을 닫고, 기본 메일이 웹(Gmail 등)이면 거기서 열린다
  else if (isWeb || url?.protocol === 'mailto:' || url?.protocol === 'tel:') window.open(url.href, '_blank', 'noopener');
}
