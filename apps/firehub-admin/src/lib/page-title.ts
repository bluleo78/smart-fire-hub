import { matchPath } from 'react-router-dom';

/**
 * 운영자 콘솔 라우트 → 문서 제목(document.title) 매핑 (WD-1553, WCAG 2.4.2 Page Titled).
 *
 * SPA 라 index.html 의 <title> 하나뿐이면 모든 화면의 탭 제목이 같아 지금 어느 화면인지 구분할 수 없다.
 * 사용자 콘솔(firehub-web)의 WD-580 구조를 따라, 경로별 화면 이름을 이 한 곳에 모아 둔다.
 *
 * - 패턴은 App.tsx 의 <Route path> 와 1:1 로 맞춘다. 표에 없는 경로는 catch-all(404)과 같이 404 제목이 된다.
 *   App.tsx 에 라우트를 추가하고 여기에 빠뜨리면 page-title.test.ts 의 동기화 가드가 실패한다.
 * - 먼저 맞는 항목이 이기므로 고정 경로(/tenants/new)를 :id 패턴보다 앞에 둔다.
 */

/** 404 화면 제목 */
export const NOT_FOUND_TITLE = '페이지를 찾을 수 없음';

/** 화면 권한이 없을 때 ProtectedRoute 가 그리는 권한 안내를 제목형으로 줄인 것 */
export const FORBIDDEN_TITLE = '접근 권한 없음';

/** 제목에 붙는 브랜드명 — 운영자 콘솔임을 사용자 콘솔 탭과 구분하기 위해 접두를 둔다 */
export const ADMIN_BRAND = '운영자 콘솔 · Smart Fire Hub';

/** 제목 구분자 — 「화면 이름 · 브랜드명」 */
const TITLE_SEPARATOR = ' · ';

/** [경로 패턴, 화면 이름] 목록. matchPath 는 기본 end:true 라 깊이가 다른 경로끼리 섞이지 않는다. */
const ROUTE_TITLES: ReadonlyArray<readonly [string, string]> = [
  ['/login', '로그인'],
  ['/signup', '첫 운영자 계정'],
  // 홈은 /tenants 로 리다이렉트되므로 이동 직전 한 틱에 404 제목이 스치지 않게 같은 이름을 쓴다
  ['/', '테넌트'],
  ['/tenants', '테넌트'],
  ['/tenants/new', '테넌트 생성'],
  ['/tenants/:id', '테넌트'],
  ['/accounts', '계정'],
  ['/audit-logs', '감사 로그'],
];

/** 경로의 화면 이름을 구한다. 등록되지 않은 경로는 404 제목. */
export function resolvePageLabel(pathname: string): string {
  for (const [pattern, label] of ROUTE_TITLES) {
    if (matchPath(pattern, pathname)) return label;
  }
  return NOT_FOUND_TITLE;
}

/** 화면 이름(null 이면 브랜드명만)과 브랜드명으로 제목을 조립한다 — 경로 기반·덮어쓰기 제목이 같은 형식을 쓰게 한 곳에 둔다. */
export function composePageTitle(label: string | null, brand: string = ADMIN_BRAND): string {
  return label ? `${label}${TITLE_SEPARATOR}${brand}` : brand;
}

/**
 * 상세 화면 제목의 화면 이름을 「리소스 이름 · 섹션 이름」으로 조립한다.
 * 어느 리소스인지 구분되도록 이름을 맨 앞에 두고, 이름이 비면 섹션 이름만 쓴다. 긴 이름은 자르지 않는다.
 */
export function composeDetailLabel(name: string | null | undefined, section: string): string {
  return composePageTitle(name?.trim() || null, section);
}
