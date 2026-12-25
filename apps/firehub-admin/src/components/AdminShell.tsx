import { CircleUser, Flame } from 'lucide-react';
import { Suspense, useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';

import { PageSkeleton } from '@/components/PageSkeleton';
import { PageTitleOverride } from '@/components/PageTitleSync';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/hooks/useAuth';
// 본문(main)의 id 는 포커스 잃음 판정(isFocusLost)과 같은 값을 써야 하므로 lib 에서 가져온다(WD-1390 리뷰 후속).
import { focusMainContent, MAIN_CONTENT_ID } from '@/lib/focus-lost';
import { FORBIDDEN_TITLE } from '@/lib/page-title';
import { cn } from '@/lib/utils';

/** 메뉴 링크를 끌어올 때 링크 옆에 남기는 여유(px) — nav 의 p-1 과 같아 초점 윤곽선이 잘리지 않는다. */
const NAV_REVEAL_GAP = 4;

/**
 * 좁은 화면에서 가로로 스크롤되는 메뉴 안에 링크를 다 보이게 한다(WD-1997).
 * scrollIntoView 를 쓰지 않는 까닭: 페이지 세로 스크롤까지 움직여, 화면을 옮길 때 본문 위치가 튄다.
 */
function revealInNav(nav: HTMLElement, link: Element) {
  const navBox = nav.getBoundingClientRect();
  const linkBox = link.getBoundingClientRect();
  // 다 보여도 경계에 여유보다 가까이 붙어 있으면 초점 윤곽선이 잘리므로, 여유까지 들어오게 옮긴다.
  const hiddenRight = linkBox.right + NAV_REVEAL_GAP - navBox.right;
  const hiddenLeft = navBox.left - (linkBox.left - NAV_REVEAL_GAP);
  if (hiddenRight > 0) nav.scrollLeft += hiddenRight;
  else if (hiddenLeft > 0) nav.scrollLeft -= hiddenLeft;
}

/**
 * 운영자 콘솔 셸 — 사이드바가 아니라 상단 바다(D-5).
 *
 * 목적지가 셋(테넌트·계정·감사 로그)뿐이라 240px 사이드바는 링크 몇 개와 여백이 되고, 그 하단의 테넌트 스위처는
 * 운영자 토큰에 테넌트가 없어 **구조적으로 렌더될 수 없다**. 두 앱을 나란히 열었을 때
 * 셸 형태가 다르다는 것 자체가 평면 칩보다 강한 구분 신호이기도 하다.
 */
export function AdminShell() {
  const { me, logout, hasPermission } = useAuth();
  const mainRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // 화면을 열거나 옮길 때 지금 화면의 메뉴가 가려져 있지 않게 한다(WD-1997) — 320px 에서 /audit-logs 를 바로 열면 활성 메뉴가 잘린 채 시작했다.
  // 창을 줄이거나 기기를 돌려 메뉴 영역이 좁아져도 가려지므로 크기가 바뀔 때도 다시 본다. 관찰을 시작할 때 한 번 불려 처음 맞춤도 겸한다.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => {
      // 키보드로 메뉴를 옮겨 다니는 중이면 초점 링크가 먼저다 — 지금 화면의 메뉴로 되돌리면 초점이 화면 밖으로 밀린다.
      const link = nav.querySelector(':focus-visible') ?? nav.querySelector('[aria-current="page"]');
      if (link) revealInNav(nav, link);
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, [pathname]);

  /**
   * 「본문으로 건너뛰기」 링크 활성화(WD-1390, WCAG 2.4.1 Bypass Blocks) — 상단 바(로고·nav·계정 메뉴)를
   * 매 화면 Tab 으로 지나지 않고 본문으로 바로 가게 한다.
   *
   * 기본 해시 이동 대신 main 에 직접 포커스를 준다 — 해시 이동은 URL 에 #main-content 를 남겨
   * 라우터 위치와 엉키고 포커스가 확실히 옮겨진다는 보장도 없다. href 는 의미·JS 실패 대비로 둔다.
   *
   * main 의 tabindex=-1 은 처음부터 두지 않고 건너뛰기 때만 붙인다 — 처음부터 두면 본문 빈 곳을
   * 마우스로 누를 때마다 main 이 포커스를 가져간다. -1 은 Tab 순서에는 들지 않지만, 남아 있는 동안 대화상자가 닫히며
   * 포커스를 main 으로 돌려줄 수 있다 — 그래서 main 자체에 있는 포커스는 lib/focus-lost 의 isFocusLost 가 「잃음」으로 보고
   * 대화상자 복귀(use-dialog-focus-restore)·목록 재시도 초점(useListRetryFocus)이 보정한다(WD-1390 리뷰 후속, 웹 WD-980).
   * 수정키·가운데 클릭(새 탭 등 브라우저 기본 동작)은 가로채지 않는다. 키보드 Enter 는 button 0 이다.
   *
   * 웹 앱 셸(firehub-web `AppLayout.tsx` 의 handleSkipToContent·releaseMainFocusTarget, WD-530·968·1039)과 같은 방식이다 —
   * 두 앱은 코드를 공유하지 않으므로 한쪽 포커스 동작을 고치면 다른 쪽도 함께 본다.
   */
  const handleSkipToContent = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const main = mainRef.current;
    if (!main) return;
    e.preventDefault();
    focusMainContent(main);
  };

  /**
   * main 의 임시 tabindex=-1 을 뗀다(WD-1390) — 포커스가 main 을 떠난 뒤 사용자가 본문을 마우스로 누르면 호출된다.
   * 포커스가 아직 main 자신에 있으면 떼지 않는다(포커스가 흔들린다). 떼는 시점이 blur 가 아니라 pointerdown 인 까닭:
   * blur 에 떼면 대화상자를 열고 닫을 때 Radix 가 돌려줄 포커스 자리(main)가 사라지고,
   * Radix 트리거는 pointerdown 에서 preventDefault 해 뒤따르는 mousedown 이 오지 않는다.
   * 포털(대화상자 등)의 합성 이벤트도 부모 트리로 버블링되므로 실제 DOM 상 main 안에서 난 누름만 처리한다.
   */
  const releaseMainFocusTarget = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (document.activeElement !== e.currentTarget) e.currentTarget.removeAttribute('tabindex');
  };

  const destinations = [
    { to: '/tenants', label: '테넌트', permission: 'platform:tenant:read' },
    // 전역 계정 비활성화(#784). D-5: 목적지가 5개를 넘기 전까지는 상단 바를 유지한다.
    { to: '/accounts', label: '계정', permission: 'platform:member:read' },
    // 플랫폼 감사 로그(WD-4). 목적지 3개 — D-5 상단 바 유지 한도(5개) 안이다.
    { to: '/audit-logs', label: '감사 로그', permission: 'platform:member:read' },
  ].filter((d) => hasPermission(d.permission));

  // 계정 버튼의 접근 이름과, 좁은 화면에서 펼친 메뉴에 보이는 이름이 같은 값을 쓴다(WD-1997).
  const accountName = me?.name ?? me?.username ?? '';

  /**
   * 좁은 화면에서 메뉴가 가로 스크롤될 때 키보드 초점을 받은 링크를 다 보이게 끌어온다(WD-1997).
   * Chromium 은 일부만 보이는 요소에 초점이 가면 스크롤하지 않아 링크와 초점 윤곽선이 잘린 채 남는다.
   * 마우스 누름의 초점은 건드리지 않는다 — 누르는 도중 링크가 움직이면 클릭이 빗나간다.
   */
  const revealFocusedLink = (e: React.FocusEvent<HTMLAnchorElement>) => {
    if (navRef.current && e.currentTarget.matches(':focus-visible')) {
      revealInNav(navRef.current, e.currentTarget);
    }
  };

  return (
    <div className="min-h-screen">
      {/* 본문으로 건너뛰기(WD-1390) — 셸의 첫 포커스 요소. 평소 sr-only, 포커스되면 왼쪽 위에 뜬다.
          권한 없음 안내 화면에서도 main 이 있으므로 항상 그린다. */}
      <a
        href={`#${MAIN_CONTENT_ID}`}
        onClick={handleSkipToContent}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        본문으로 건너뛰기
      </a>
      {/* 768px 미만에서는 한 줄로 압축한다(WD-1997) — 그대로 두면 390px 에서 헤더가 넘치고 메뉴 글자가 세로로 쌓인다.
          서비스 이름·계정 이름은 sr-only 로 남겨 접근 이름을 유지하고, 목적지는 3개뿐이라 햄버거로 숨기지 않는다.
          더 좁으면(320px) 페이지 대신 메뉴 영역만 가로로 스크롤한다. */}
      <header className="flex h-14 items-center gap-2 border-b px-4 md:gap-6 md:px-6">
        <div className="flex items-center gap-2 max-md:shrink-0">
          <Flame className="h-5 w-5" aria-hidden />
          <span className="font-semibold max-md:sr-only">Smart Fire Hub</span>
          {/* 평면 칩: 항상 헤더에 있고 색을 쓰지 않는다(D-4). 경고가 아니라 "어느 앱인가"의 답이다. */}
          <Badge variant="outline">운영자 콘솔</Badge>
        </div>

        {/* 압축용 클래스는 max-md 로 한정한다 — 데스크톱에 걸리면 긴 계정 이름에서 메뉴가 줄지 못해 계정 버튼 밑에 깔린다.
            p-1 은 스크롤 영역이 링크의 초점 윤곽선을 자르지 않게 두는 여유다 */}
        <nav
          ref={navRef}
          className="flex items-center gap-1 max-md:min-w-0 max-md:gap-0 max-md:overflow-x-auto max-md:p-1"
          aria-label="주요 메뉴"
        >
          {destinations.map((d) => (
            <NavLink
              key={d.to}
              to={d.to}
              onFocus={revealFocusedLink}
              // NavLink 는 활성 시 aria-current="page" 를 **기본으로** 붙인다.
              // aria-current prop 을 넘기면 그 기본이 지워지므로 넘기지 않는다.
              className={({ isActive }) =>
                cn(
                  'rounded-md px-3 py-1.5 text-sm transition-colors hover:bg-accent hover:text-accent-foreground max-md:shrink-0 max-md:whitespace-nowrap max-md:px-2',
                  isActive && 'bg-accent text-accent-foreground',
                )
              }
            >
              {d.label}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto max-md:shrink-0">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm">
                {/* 아이콘을 span 으로 감싼다 — 버튼 바로 아래 svg 가 있으면 숨겨도 has-[>svg] 가 걸려 데스크톱 여백이 줄어든다. */}
                <span className="md:hidden">
                  <CircleUser aria-hidden />
                </span>
                <span className="max-md:sr-only">{accountName}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {/* 버튼이 아이콘만 남는 폭에서는 누구로 들어와 있는지 여기서 보인다. 긴 이메일은 줄바꿈한다. */}
              <DropdownMenuLabel className="max-w-64 break-all md:hidden">{accountName}</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => void logout()}>로그아웃</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <main
        id={MAIN_CONTENT_ID}
        ref={mainRef}
        onPointerDownCapture={releaseMainFocusTarget}
        // 건너뛰기로 주는 프로그램 포커스라 본문 전체를 두르는 윤곽선은 끈다(웹 AppLayout 과 같음)
        className="mx-auto max-w-5xl p-6 pt-10 focus:outline-none"
      >
        {destinations.length === 0 ? (
          <>
            {/* 메뉴가 하나도 없으면 Outlet 이 그려지지 않아 ProtectedRoute 의 덮어쓰기가 닿지 않으므로 여기서도 단다 */}
            <PageTitleOverride label={FORBIDDEN_TITLE} />
            <p className="text-sm text-muted-foreground">
              이 콘솔에서 접근 가능한 메뉴가 없습니다. 플랫폼 관리자에게 권한을 요청하세요.
            </p>
          </>
        ) : (
          // 이 경계가 셸(헤더·nav·계정 메뉴) **안**에 있어야 한다 — 페이지 전환마다
          // lazy 컴포넌트가 로드되는 동안 셸은 그대로 두고 <main> 안쪽만 스켈레톤으로
          // 바뀌게 하려는 것이다. `App.tsx` 에서 `<Routes>` 전체를 감싸면 이 셸까지
          // 스켈레톤으로 대체된다.
          <Suspense fallback={<PageSkeleton />}>
            <Outlet />
          </Suspense>
        )}
      </main>
    </div>
  );
}
