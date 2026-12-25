import type { LucideIcon } from 'lucide-react';
import {
  BarChart3,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  Database,
  FileText,
  GitBranch,
  Home,
  LayoutDashboard,
  Menu,
  Network,
  Plug,
  Search,
  Settings,
  Shield,
  Tag,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { toast } from 'sonner';

import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import { useActiveNavIntoView } from '../../hooks/useActiveNavIntoView';
import { useAuth } from '../../hooks/useAuth';
import { useBranding } from '../../hooks/useBranding';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useNotificationStream } from '../../hooks/useNotificationStream';
import { useRouteChangeFocus } from '../../hooks/useRouteChangeFocus';
import { useScrollRestoration } from '../../hooks/useScrollRestoration';
import { OfflineChunkError } from '../../lib/chunk-load-error';
import { focusMainContent, MAIN_CONTENT_ID, returnFocusWhenLost } from '../../lib/focus-lost';
import { FOCUS_RING, FOCUS_RING_INSET } from '../../lib/focus-ring';
import { retryableLazy } from '../../lib/retryable-lazy';
import { subscribeLeaveConfirmed } from '../../lib/unsaved-changes-guard-registry';
import { cn } from '../../lib/utils';
import type { AIMode } from '../../types/ai';
import { AIProvider, useAI } from '../ai/AIProvider';
import { AIStatusChip } from '../ai/AIStatusChip';
import { isModifiedClick } from '../ai/useAppLinkClick';
import { BrandLogo } from '../BrandLogo';
import { ChunkLoadBoundary } from '../ChunkLoadBoundary';
import { Button } from '../ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui/collapsible';
import { Separator } from '../ui/separator';
import { Skeleton } from '../ui/skeleton';
import {
  Tooltip,
  TooltipProvider,
  TooltipTrigger,
} from '../ui/tooltip';
import { KeyboardShortcutsHelp } from './KeyboardShortcutsHelp';
import { isSidebarTooltipEscape } from './sidebar-tooltip-escape';
import { SidebarTooltipContent } from './SidebarTooltipContent';
import { TenantSwitcher } from './TenantSwitcher';
import { UserNav } from './UserNav';

// AI 세 화면은 지연 청크다. 못 받으면 새 lazy 로 갈아 끼워 다시 받을 수 있게 retryableLazy 를 쓴다(WD-2007)
const aiSidePanel = retryableLazy(() =>
  import('../ai/AISidePanel').then((mod) => ({ default: mod.AISidePanel }))
);
// NOTE: floating 모드는 UI에서 일시 숨김 (유용성 부족). 코드·파일은 보존.
const aiFullScreen = retryableLazy(() =>
  import('../ai/AIFullScreen').then((mod) => ({ default: mod.AIFullScreen }))
);
const aiNativeMode = retryableLazy(() =>
  import('../ai/AINativeMode').then((mod) => ({ default: mod.AINativeMode }))
);
/** 모드별 AI 화면 — floating 은 UI 에서 숨겨 화면이 없다 */
const aiScreens = { side: aiSidePanel, fullscreen: aiFullScreen, native: aiNativeMode, floating: null };

/** AI 화면 청크 실패 안내 — 오프라인이라 시작하지 않은 것은 연결 뒤 다시 열 수 있고, 그 밖에는 새로고침해야 한다(WD-2007) */
function toastAIChunkError(error: unknown) {
  toast.error(
    error instanceof OfflineChunkError
      ? '인터넷 연결이 없어 AI 창을 열지 못했습니다. 연결된 뒤 다시 열어 주세요.'
      : 'AI 창을 열지 못했습니다. 페이지를 새로고침해 주세요.'
  );
}

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /**
   * 이 메뉴를 보이게 하는 권한 코드 — 라우트 가드(AdminOrPermissionRoute)와 같은 코드다(WD-121).
   * 없으면 모든 인증 사용자에게 보인다. 메뉴와 라우트가 다른 기준을 쓰면 「보이는데 누르면 막히는」 메뉴가 생긴다.
   */
  permission?: string;
}

/**
 * 메뉴 경로 별칭 — 메뉴 href 와 다른 경로를 쓰는 하위 화면을 해당 메뉴에 귀속시킨다.
 *
 * "리포트" 메뉴는 /ai-insights/reports 로 옮겼지만 양식 상세 편집기는 기존
 * /ai-insights/templates/:id 경로를 그대로 쓴다. 별칭이 없으면 양식 편집 중에
 * 사이드바에서 아무 항목도 활성으로 보이지 않는다.
 */
const NAV_ALIAS_PATHS: Record<string, string[]> = {
  '/ai-insights/reports': ['/ai-insights/templates'],
};

const navItems: NavItem[] = [
  { label: '홈', href: '/', icon: Home },
];

const dataNavItems: NavItem[] = [
  { label: '데이터셋', href: '/data/datasets', icon: Database },
  { label: '카테고리', href: '/data/categories', icon: Tag },
];

const analyticsNavItems: NavItem[] = [
  { label: '쿼리', href: '/analytics/queries', icon: Search },
  { label: '차트', href: '/analytics/charts', icon: BarChart3 },
  { label: '대시보드', href: '/analytics/dashboards', icon: LayoutDashboard },
];

const automationNavItems: NavItem[] = [
  // 서버 GET /pipelines 가 pipeline:read 를 요구한다 — 없는 비 ADMIN 에게는 쓸 수 없는 메뉴라 숨긴다(WD-1307).
  { label: '파이프라인', href: '/pipelines', icon: GitBranch, permission: 'pipeline:read' },
  { label: 'API 연결', href: '/admin/api-connections', icon: Plug, permission: 'apiconnection:read' },
];

const aiInsightsNavItems: NavItem[] = [
  { label: '스마트 작업', href: '/ai-insights/jobs', icon: Zap },
  { label: '리포트', href: '/ai-insights/reports', icon: FileText },
];

// 지식그래프 — 관리(admin) 하위에서 최상위 그룹으로 승격. 인증 사용자면 접근 가능(읽기 전용).
// 그래프 탐색=인스턴스 그래프 뷰, 지식 모델=스키마(엔티티 타입·관계) 뷰.
const knowledgeGraphNavItems: NavItem[] = [
  { label: '그래프 탐색', href: '/knowledge-graph/explore', icon: Network },
  { label: '지식 모델', href: '/knowledge-graph/model', icon: Boxes },
  { label: 'AI 검수', href: '/knowledge-graph/review', icon: CheckCircle2 },
];

const adminNavItems: NavItem[] = [
  { label: '사용자 관리', href: '/admin/users', icon: Users, permission: 'user:read' },
  { label: '역할 관리', href: '/admin/roles', icon: Shield, permission: 'role:read' },
  { label: '감사 로그', href: '/admin/audit-logs', icon: FileText, permission: 'audit:read' },
  { label: '설정', href: '/admin/settings', icon: Settings, permission: 'security:settings' },
];

function PageSkeleton() {
  return (
    <div className="space-y-6 p-6">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}

function NavItemLink({
  item,
  active,
  collapsed,
  onClick,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onClick: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  const Icon = item.icon;

  const link = (
    <Link
      to={item.href}
      onClick={onClick}
      // 현재 페이지를 보조기술에도 알리고(WCAG SC 4.1.2), 동시에 사이드바를 활성 항목으로
      // 스크롤할 때의 안정적인 셀렉터가 된다(클래스명은 스타일 변경에 취약하다).
      aria-current={active ? 'page' : undefined}
      // 접힌 상태에서는 라벨 텍스트가 없고 이름이 툴팁에만 있는데, 툴팁은 열리기 전엔 DOM 에 없어
      // 보조기술이 읽지 못한다(WD-533). 그래서 접힌 때만 aria-label 로 이름을 준다.
      // 펼친 상태는 보이는 텍스트가 이름이므로 달지 않는다(이름 중복·변경 방지).
      aria-label={collapsed ? item.label : undefined}
      className={cn(
        'flex items-center rounded-md text-[13px] font-medium transition-colors',
        // WD-1588: Tab 초점 때 브라우저 기본 1px 윤곽 대신 디자인 시스템 3px 링. 사이드바 스크롤 영역에 바깥 링이 잘리지 않도록 inset
        FOCUS_RING_INSET,
        active
          ? 'bg-accent text-accent-foreground [&_svg]:text-primary nav-active-indicator'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground hover:scale-[1.02]',
        // WD-899: 펼친 분기는 min-h-8 로 클릭 영역 높이를 최소 32px 보장(글자·아이콘 크기는 그대로, §2.12)
        collapsed ? 'justify-center px-2 py-2.5 mx-1' : 'min-h-8 gap-3 px-3 py-1.5'
      )}
    >
      <Icon className={cn('shrink-0', collapsed ? 'h-5 w-5' : 'h-4 w-4')} />
      {!collapsed && <span>{item.label}</span>}
    </Link>
  );

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{link}</TooltipTrigger>
        <SidebarTooltipContent>
          {item.label}
        </SidebarTooltipContent>
      </Tooltip>
    );
  }

  return link;
}

function NavSection({
  label,
  items,
  isActive,
  collapsed,
  onClick,
  open,
  onOpenChange,
}: {
  label: string;
  items: NavItem[];
  isActive: (href: string) => boolean;
  collapsed: boolean;
  onClick: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // 권한으로 항목이 모두 걸러진 그룹은 제목·구분선만 덩그러니 남으므로 접힘·펼침 모두 그리지 않는다(WD-1307).
  if (items.length === 0) return null;

  if (collapsed) {
    return (
      <>
        <Separator className="my-3 mx-auto w-6" />
        <div className="space-y-1">
          {items.map((item) => (
            <NavItemLink
              key={item.href}
              item={item}
              active={isActive(item.href)}
              collapsed={collapsed}
              onClick={onClick}
            />
          ))}
        </div>
      </>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="mt-4">
      {/* WD-899: min-h-8 로 그룹 머리글 클릭 영역 높이를 최소 32px 로 보장(§2.12) */}
      {/* WD-1588: 3px 초점 링(사이드바 안에서 잘리지 않도록 inset, 링 모서리를 메뉴 링크와 같게 rounded-md) */}
      <CollapsibleTrigger
        className={cn(
          'flex min-h-8 w-full items-center justify-between rounded-md px-3 py-1.5 text-xs font-semibold tracking-wider text-muted-foreground hover:text-foreground transition-colors cursor-pointer',
          FOCUS_RING_INSET
        )}
      >
        <span>{label}</span>
        {open ? (
          <ChevronDown className="h-3 w-3" />
        ) : (
          <ChevronRight className="h-3 w-3" />
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden space-y-1">
        {items.map((item) => (
          <NavItemLink
            key={item.href}
            item={item}
            active={isActive(item.href)}
            collapsed={collapsed}
            onClick={onClick}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function AppLayoutInner() {
  useNotificationStream();
  // 실제 스크롤 컨테이너는 window가 아니라 이 <main>이라 라우터/브라우저의 기본 스크롤 복원이
  // 전혀 걸리지 않는다 — 직접 리셋·복원해야 이전 페이지의 스크롤 위치가 이월되지 않는다.
  const mainRef = useRef<HTMLElement>(null);
  const {
    isOpen: aiOpen,
    mode: aiMode,
    setMode: setAIMode,
    closeAI,
    revealPage,
    openFocusOriginRef: aiOpenFocusOriginRef,
  } = useAI();
  const showFullscreen = aiOpen && aiMode === 'fullscreen';
  const showNative = aiOpen && aiMode === 'native';
  // 본문(main)이 보이는지 — AI native·전체 화면 모드에서는 그 화면이 본문 자리를 대신하고, 본문은 지우지 않고 숨긴다(WD-1786).
  // 숨긴 채 남겨야 저장하지 않은 편집·스크롤·그림이 돌아왔을 때 그대로다.
  const showMain = !showNative && !showFullscreen;
  // 숨은 동안에는 스크롤 위치를 기록·복원하지 않는다(WD-1786)
  useScrollRestoration(mainRef, !showMain);
  // 화면 이동 뒤 포커스가 body 로 떨어지지 않게 새 화면 제목으로 옮긴다(WD-1542)
  useRouteChangeFocus(mainRef);
  // 사이드바 nav는 항목 18개가 856px인데 가시 영역은 614px이라 242px가 항상 잘려 있다.
  // 잘린 쪽에 있는 메뉴(예: 관리 > 설정)로 진입하면 활성 항목이 화면 밖(실측 top=872, nav 하단=670)에
  // 있고 nav.scrollTop은 0이라, **지금 어느 메뉴에 있는지 화면에 아무 단서가 없었다.**
  const navRef = useRef<HTMLElement>(null);
  useActiveNavIntoView(navRef);
  const { isAdmin } = useAuth();
  // 메뉴 노출(WD-121): ADMIN 은 전체, 그 밖에는 항목별 권한 코드를 가진 것만 — 라우트 가드와 같은 판정이다.
  // 「관리」 그룹은 보이는 항목이 하나라도 있을 때만 그린다(아래 visibleAdminNavItems.length 조건).
  const { permissions } = useMyPermissions();
  const canSeeNavItem = (item: NavItem) => !item.permission || isAdmin || permissions.has(item.permission);
  const visibleAdminNavItems = adminNavItems.filter(canSeeNavItem);
  const visibleAutomationNavItems = automationNavItems.filter(canSeeNavItem);
  const { brandName } = useBranding(); // 런타임 브랜드명 (사이드바 표시)
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // 서랍 모드(WD-508) — lg(1024px) 미만에서 사이드바는 화면 밖으로 밀려나는 서랍이다. CSS 이동(-translate-x-full)만으로는
  // 닫힌 서랍의 링크 24개가 Tab 순서·화면 읽기에 그대로 남아, 첫 Tab 부터 보이지 않는 곳으로 포커스가 갔다.
  // 그래서 닫힌 서랍은 inert 로 빼고, 열린 서랍은 대화상자(role=dialog·aria-modal)로 두고 뒤 본문을 inert 로 막아 포커스를 가둔다.
  // matchMedia 가 없는 환경(SSR·matchMedia 를 두지 않는 시험 환경)은 데스크톱으로 본다 — 사이드바가 늘 보이는 기존 배치 그대로.
  const isDesktop = useMediaQuery('(min-width: 1024px)', true);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  // 모바일(lg 미만) AI 사이드 패널은 화면 전체를 덮는 모달 대화상자다(WD-606). 열려 있는 동안 그 뒤의 사이드바·메뉴 버튼·
  // AI 상태 칩·본문을 inert 로 막아 Tab 이 가려진 페이지 링크로 새지 않게 한다. 패널은 이 본문 열 안에 있어 열 전체를 막을 수 없다.
  const aiOverlayOpen = !isDesktop && aiOpen && aiMode === 'side';

  /*
   * 한 번에 모달 하나(WD-649) — 메뉴 서랍이 열린 채 Ctrl/Cmd+K 로 AI 오버레이가 열리면 서랍(본문 열을 inert 로 막음)과
   * 오버레이(서랍 aside 를 inert 로 막음)가 서로를 막아, 본문 열 안에 있는 오버레이 입력창까지 inert 가 되어 입력할 수 없었다.
   * 그래서 오버레이가 열리면 서랍을 닫는다. effect 가 아니라 렌더 중에 고쳐, 서랍이 열린 채로는 한 번도 커밋되지 않게 한다 —
   * 그래야 같은 커밋의 입력창 포커스(ChatInput effect)가 inert 에 막히지 않는다. 포커스는 AI 입력창으로 가므로
   * 서랍 닫기의 「메뉴 열기 버튼으로 포커스 돌려주기」(restoreFocusRef)는 켜지 않는다.
   */
  if (aiOverlayOpen && sidebarOpen) setSidebarOpen(false);
  /** 메뉴 서랍·AI 가 옮겨 간 화면을 가리지 않게 비킨다. AI 가 가리는지(모드·화면 폭)는 revealPage 가 판단한다(WD-1875) */
  const uncoverPage = useCallback(
    (to?: string) => {
      setSidebarOpen(false);
      return revealPage(to);
    },
    [revealPage],
  );
  // 이탈 확인에서 「이탈」을 확정한 때 비킨다(WD-1786·WD-1874·WD-1875) — 확인 창을 띄운 때·「취소」에는 그대로다.
  // 서랍은 가드가 링크 클릭을 먼저 막아 handleNavClick 이 닫지 못했다.
  // 확정 알림은 확인 창의 이동(setTimeout 0)보다 먼저 와서, 새 화면은 보이는 본문에서 맨 위로 시작한다.
  useEffect(() => subscribeLeaveConfirmed(uncoverPage), [uncoverPage]);
  const drawerOpen = !isDesktop && sidebarOpen;
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem('sidebar-collapsed') === 'true';
  });
  /**
   * 자리 칸(본문 왼쪽 여백)이 따르는 접힘 상태 (WD-1555).
   * 왜: aside 를 lg 에서 fixed 로 띄우고 폭만 200ms 애니메이션하면, 본문은 자리 칸 폭이 바뀌는 순간 딱 한 번만 재배치된다.
   * 자리 칸이 collapsed 를 바로 따르면 본문이 전환 시작 시점에 52/240 으로 튀어 사이드바와 틈·겹침이 생기므로,
   * 사이드바 전환이 끝난 뒤(아래 effect)에 맞춘다. 초기값 = collapsed 초기값이라 새로고침 때는 전환이 없다.
   */
  const [dataOpen, setDataOpen] = useState(true);
  const [analyticsOpen, setAnalyticsOpen] = useState(true);
  const [automationOpen, setAutomationOpen] = useState(true);
  const [aiInsightsOpen, setAiInsightsOpen] = useState(true);
  const [knowledgeGraphOpen, setKnowledgeGraphOpen] = useState(true);
  const [adminOpen, setAdminOpen] = useState(true);

  /** 토글 버튼이 unmount 되어 포커스가 body 로 떨어지지 않게, 다음 effect 에서 새 토글 버튼으로 옮긴다(WD-1541) */
  const restoreToggleFocusRef = useRef(false);

  const toggleCollapsed = (e?: React.MouseEvent<HTMLButtonElement>) => {
    // onClick 시그니처상 이벤트를 받지만 복원은 아래 effect 에서 하므로 읽기만 하고 쓰지 않는다(TS6133·no-unused-vars 대응)
    void e;
    restoreToggleFocusRef.current = true;
    setCollapsed((prev) => {
      localStorage.setItem('sidebar-collapsed', String(!prev));
      return !prev;
    });
  };

  // 접기·펼치기 전환으로 토글 버튼이 unmount 되면 포커스가 body 로 강등된다(WD-1541, WCAG 2.4.3).
  // 새 상태의 토글 버튼(data-sidebar-toggle)으로 포커스를 옮겨 키보드 사용자의 탐색 위치를 지킨다.
  useEffect(() => {
    if (!restoreToggleFocusRef.current) return;
    restoreToggleFocusRef.current = false;
    asideRef.current?.querySelector<HTMLElement>('[data-sidebar-toggle]')?.focus();
  }, [collapsed]);

  const isActive = (href: string) => {
    if (href === '/') return location.pathname === '/';
    if (location.pathname.startsWith(href)) return true;
    // 메뉴 경로와 다른 경로를 쓰는 하위 화면도 해당 메뉴를 활성으로 표시한다
    return (NAV_ALIAS_PATHS[href] ?? []).some((alias) => location.pathname.startsWith(alias));
  };

  // 사용자가 직접 닫았을 때(Esc·바깥 누름) 「메뉴 열기」 버튼으로 포커스를 돌려줄지 — 닫는 순간에는 본문 열이 아직 inert 라
  // focus() 가 먹지 않으므로, 닫힌 뒤 렌더(아래 effect)에서 돌려준다. inert 가 된 서랍 안의 포커스가 body 로 사라지지 않게 한다.
  const restoreFocusRef = useRef(false);

  /** 서랍을 닫고 포커스를 메뉴 버튼으로 돌려준다(WD-508). 메뉴 항목을 눌러 이동할 때는 쓰지 않는다 — 새 화면으로 가기 때문. */
  const closeDrawer = () => {
    restoreFocusRef.current = true;
    setSidebarOpen(false);
  };

  // 서랍이 열리면 서랍 안 첫 항목으로 포커스를 옮기고, 열려 있는 동안 Esc 로 닫는다. 닫히면 필요할 때 포커스를 돌려준다(WD-508).
  useEffect(() => {
    if (!drawerOpen) {
      if (restoreFocusRef.current) {
        restoreFocusRef.current = false;
        menuButtonRef.current?.focus();
      }
      return;
    }
    asideRef.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 위 겹(Radix 대화상자 등)이 이미 쓴 Escape 로는 서랍을 닫지 않는다 — 한 번 누름은 한 겹만(WD-1736). 툴팁이 쓴 것은 예외
      if (e.defaultPrevented && !isSidebarTooltipEscape(e)) return;
      e.preventDefault();
      restoreFocusRef.current = true;
      setSidebarOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  /** 서랍의 사용자 메뉴(「프로필」·「알림 채널」)로 바로 옮긴 때 — 새 화면을 드러내고 초점이 갈 자리를 정한다(WD-1875) */
  const handleUserMenuNavigate = (path: string) => {
    if (drawerOpen) {
      // 같은 화면이면 옮길 제목이 없으니, 닫히는 메뉴가 초점을 놓은 뒤 메뉴 버튼으로 돌려준다
      if (path === location.pathname) {
        if (menuButtonRef.current) returnFocusWhenLost(menuButtonRef.current);
      } else if (document.activeElement instanceof HTMLElement) {
        // 닫히는 메뉴는 사라지는 동작이 끝날 때까지 초점을 쥔다. 그대로 두면 useRouteChangeFocus 가 초점을 잃지 않은 것으로 보고
        // 그만두고, 메뉴가 초점을 돌릴 자리는 닫힌 서랍(inert) 안이라 body 로 떨어진다 — 미리 놓아 새 화면 제목이 받게 한다
        document.activeElement.blur();
      }
    }
    uncoverPage(path);
  };

  const handleNavClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    setSidebarOpen(false);
    // 좁은 화면의 수정키 클릭(새 탭 등)은 이 화면이 옮겨 가지 않으므로 AI 를 그대로 둔다(WD-1875)
    if (!isDesktop && isModifiedClick(e)) return;
    revealPage(e.currentTarget.pathname);
  };

  /*
   * 서랍에서 연 AI 오버레이의 포커스 복귀 지점(WD-649). AIProvider 는 열림 순간의 포커스 위치를 복귀 지점(openFocusOriginRef)으로
   * 기록하고, AISidePanel 은 닫힐 때 그곳으로 포커스를 돌려준다. 서랍 안 항목에서 Ctrl/Cmd+K 로 열었다면 그 항목은 위에서 닫은 서랍(inert)
   * 안이라 돌려줄 수 없으므로, 복귀 지점을 서랍을 여는 「메뉴 열기」 버튼으로 바꿔 둔다 — 닫을 때는 AISidePanel 의 기존 복귀가 그대로 처리한다.
   * passive effect 라 같은 커밋의 입력창 열림 포커스(ChatInput — 원래 복귀 지점과 비교해 포커스를 가져간다)보다 뒤에 돈다.
   */
  useEffect(() => {
    if (!aiOverlayOpen) return;
    const opener = aiOpenFocusOriginRef.current;
    if (opener && asideRef.current?.contains(opener)) aiOpenFocusOriginRef.current = menuButtonRef.current;
  }, [aiOverlayOpen, aiOpenFocusOriginRef]);

  /*
   * AI 화면 청크를 못 받은 때(WD-2007) — 보던 화면은 두고 AI 화면만 물린다. 경계(ChunkLoadBoundary) 밖으로 나가면
   * PageErrorBoundary 가 메뉴·본문·미저장 편집까지 오류 화면으로 바꾼다.
   */
  // 사이드 패널은 닫혀 있어도 늘 마운트돼 있어, 실패한 뒤에는 자리를 비워 두었다가 열 때 새 경계로 다시 받는다.
  // isLoaded() 는 상태가 아니라 바뀌어도 다시 그리지 않지만, 쓰이는 때(열림·닫힘)가 늘 렌더를 일으킨다
  const [sidePanelFailed, setSidePanelFailed] = useState(false);
  const showSidePanelSlot = aiMode === 'side' && (!sidePanelFailed || aiOpen || aiSidePanel.isLoaded());

  /**
   * 직전까지 떠 있던 AI 화면 — 다음 화면을 못 받으면 여기로 돌아간다. 닫혀 있었으면 null.
   * layout effect 의 정리 함수에서 적는 이유: 이미 거절된 lazy 는 모드를 바꾼 바로 그 커밋에서 실패하는데,
   * 정리 함수는 그 커밋의 componentDidCatch 보다 먼저 돈다.
   */
  const previousAIModeRef = useRef<AIMode | null>(null);
  useLayoutEffect(() => {
    if (!aiOpen) {
      previousAIModeRef.current = null;
      return;
    }
    return () => {
      previousAIModeRef.current = aiScreens[aiMode]?.isLoaded() ? aiMode : null;
    };
  }, [aiOpen, aiMode]);

  /** AI 를 닫고 열었던 자리(칩 등)로 초점을 돌려준다 — 패널이 뜨지 못해 AISidePanel 의 복귀가 돌지 않는다 */
  const closeAIAfterChunkError = () => {
    const opener = aiOpenFocusOriginRef.current;
    closeAI();
    if (opener instanceof HTMLElement && opener !== document.body) returnFocusWhenLost(opener);
  };

  /** 열려던 AI 화면을 못 받음 — 알리고, 직전에 떠 있던 AI 화면이 있으면 그 대화로 돌아가고 없으면 닫는다 */
  const handleAIScreenChunkError = (screen: 'side' | 'fullscreen' | 'native', error: unknown) => {
    console.error('[AppLayout] AI 화면 청크를 받지 못했습니다', error);
    aiScreens[screen].reset();
    if (screen === 'side') {
      setSidePanelFailed(true);
      // 닫혀 있을 때(첫 진입의 미리 받기)는 알리지 않고, 열 때 다시 받는다
      if (!aiOpen) return;
    }
    toastAIChunkError(error);
    const previous = previousAIModeRef.current;
    if (previous) setAIMode(previous);
    else closeAIAfterChunkError();
  };

  // 건너뛰기 링크(WD-530)는 본문이 보일 때만 그린다 — 모바일(lg 미만) AI 사이드 패널은 fixed inset-0 덮개라 본문을 가리고,
  // 열린 모바일 서랍(WD-508)에서는 포커스 가둠을 깨지 않게 뺀다.
  const showSkipLink = showMain && !aiOverlayOpen && !drawerOpen;

  /**
   * 「본문으로 건너뛰기」 링크 활성화(WD-530, WCAG 2.4.1 Bypass Blocks) — 사이드바 컨트롤 17~24개를 매 화면 Tab 으로 지나야
   * 본문에 닿던 문제를 막는다. 링크는 셸의 첫 포커스 요소라 첫 Tab 에 닿고, 평소엔 sr-only 로 숨었다가 포커스되면 왼쪽 위에 뜬다.
   *
   * 기본 해시 이동 대신 본문(main)에 직접 포커스를 준다.
   * 해시 이동은 URL 에 #main-content 를 남겨 BrowserRouter 위치·스크롤 복원(useScrollRestoration)과 엉키고,
   * 스크롤 컨테이너가 window 가 아니라 main 이라 포커스가 확실히 옮겨진다는 보장도 없다. href 는 의미·JS 실패 대비로 둔다.
   *
   * main 에 tabindex=-1 을 처음부터 두지 않고 건너뛰기로 붙인다 — 처음부터 두면 본문 빈 곳을 마우스로 누를 때마다
   * main 이 포커스를 가져가 activeElement 가 body 에서 바뀌고(단축키·포커스 복원 로직이 엉킬 수 있다), 그럴 이유가 없다.
   * 떼는 시점은 blur 가 아니라 포커스가 떠난 main 을 마우스로 누를 때(releaseMainFocusTarget)다 — blur 에 떼면 대화상자를
   * 열고 닫을 때 Radix 가 돌려줄 포커스 자리(main)가 사라져 포커스가 body 로 떨어진다(WD-968, DatasetListPage 표와 같은 방식).
   * 키보드만 쓰면 이 tabindex=-1 이 세션 내내(페이지 이동에도) 남을 수 있으나, -1 은 Tab 순서에 들지 않고 마우스로 본문을
   * 누르면 떼어지므로 무해하다.
   * 수정키·가운데 클릭(새 탭 등 브라우저 기본 동작)은 가로채지 않는다. 키보드 Enter 는 button 0 으로 들어와 그대로 처리된다.
   */
  const handleSkipToContent = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const main = mainRef.current;
    if (!main) return;
    e.preventDefault();
    // tabindex 가 없을 때만 -1 을 붙이고 초점을 준다(WD-1039)
    focusMainContent(main);
  };

  /**
   * main 의 임시 tabindex=-1 을 뗀다(WD-968) — 포커스가 main 을 떠난 뒤 사용자가 본문을 마우스로 누르면 호출된다.
   * 포커스가 아직 main 자신에 있으면 떼지 않는다(떼면 포커스가 흔들린다). 마우스를 누르기 전까지는 tabindex 를 남겨
   * 대화상자 닫힘 같은 포커스 복귀 자리를 지키고, 누른 뒤에는 빈 곳 클릭이 main 에 포커스를 주지 않던 원래 동작으로 돌아간다.
   *
   * 실제 DOM 상 main 안에서 난 누름만 처리한다 — React 합성 이벤트는 포털(Radix 대화상자 등)을 거쳐 부모 트리로 버블링되므로,
   * main 안 페이지가 띄운 대화상자 안 클릭이 여기 닿아 tabindex 를 떼고 닫힐 때 포커스가 body 로 떨어지는 걸 막는다.
   * 캡처 단계(onPointerDownCapture)에 달아 전파를 막는 자식(xyflow 캔버스 등)이 있어도 놓치지 않는다(캡처도 포털을 거치므로 검사는 필요).
   * mousedown 이 아니라 pointerdown 인 까닭(WD-968 리뷰 후속): Radix 트리거(선택 상자·메뉴)는 pointerdown 에서 preventDefault 해
   * 뒤따르는 mousedown 이 오지 않는다 — mousedown 으로는 본문 안 Radix 트리거를 눌러도 tabindex 가 남았다. 터치·펜 누름도 함께 잡는다.
   */
  const releaseMainFocusTarget = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (document.activeElement !== e.currentTarget) e.currentTarget.removeAttribute('tabindex');
  };

  return (
    /*
     * 셸 높이는 dvh — 100vh는 모바일 브라우저에서 주소창을 포함한 높이라 하단이 잘리고
     * 스크롤 범위가 실제와 어긋난다. 셸이 dvh를 쓰려면 안쪽 페이지가 vh 매직넘버로 자기 높이를
     * 재계산하지 않아야 한다(그러면 dvh < vh인 순간 페이지가 셸을 넘어 이중 스크롤이 된다).
     * 데이터 탭의 calc(100vh - 300px)를 flex로 걷어낸 뒤에야 이 줄이 안전해졌다.
     *
     * 인쇄(WD-424): 화면 높이(h-dvh)·overflow-hidden 을 풀어 본문이 한 화면 높이에서 잘리지 않고 여러 쪽으로 이어지게 하고,
     * 사이드바·상단 칩·AI 패널 같은 앱 테두리는 아래 각 지점에서 print:hidden 으로 숨겨 페이지 내용만 인쇄되게 한다.
     */
    <div className="flex h-dvh overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* 본문으로 건너뛰기(WD-530, WCAG 2.4.1) — 포커스될 때만 보이고 인쇄에서는 숨긴다.
          모바일(lg 미만)은 메뉴 버튼(top-3 left-3)을 덮지 않게 상단 줄 아래(top-14)에 띄운다. */}
      {showSkipLink && (
        <a
          href={`#${MAIN_CONTENT_ID}`}
          onClick={handleSkipToContent}
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 max-lg:focus:top-14 focus:left-3 focus:z-[60] focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring print:hidden"
        >
          본문으로 건너뛰기
        </a>
      )}

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={closeDrawer}
        />
      )}

      {/* Sidebar — 인쇄에서는 숨긴다(WD-424). 예전 lg:static 사이드바는 넓은 인쇄 폭에서 메뉴·사용자 정보째 찍히고 본문을 오른쪽으로 밀었다.
          지금은 모든 폭에서 fixed 라 본문을 밀지 않고(WD-1555), 인쇄에서는 print:hidden 으로 사이드바와 자리 칸을 함께 숨긴다 */}
      <aside
        ref={asideRef}
        // 닫힌 서랍은 포커스·접근성 트리에서 뺀다. 열린 서랍은 메뉴 대화상자다(WD-508). 데스크톱(lg 이상)은 늘 보이는 사이드바라 둘 다 아니다.
        inert={(!isDesktop && !sidebarOpen) || aiOverlayOpen}
        role={drawerOpen ? 'dialog' : undefined}
        aria-modal={drawerOpen ? true : undefined}
        aria-label={drawerOpen ? '메뉴' : undefined}
        className={cn(
          'fixed inset-y-0 left-0 z-50 border-r bg-background transition-[width,transform] duration-200 lg:motion-reduce:transition-none',
          // lg 에서도 fixed 를 유지한다 — 플렉스 행에 두면 폭 전환 매 프레임 본문이 재배치된다(WD-1555). 본문 자리는 아래 자리 칸이 잡는다
          'lg:translate-x-0 print:hidden',
          collapsed ? 'lg:w-[52px]' : 'lg:w-60',
          sidebarOpen ? 'translate-x-0 w-60' : '-translate-x-full'
        )}
      >
        <TooltipProvider delayDuration={0}>
          <div className="flex h-full flex-col">
            {/* Sidebar header */}
            <div
              className={cn(
                'flex h-14 shrink-0 items-center border-b',
                collapsed ? 'justify-center px-1' : 'justify-between px-4'
              )}
            >
              {collapsed ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={toggleCollapsed}
                      // 전환 뒤 이 버튼으로 포커스를 되돌릴 표식(WD-1541)
                      data-sidebar-toggle
                      // 로고 이미지뿐이라 이름이 없다 — 툴팁은 DOM 에 없을 때가 있어 aria-label 로 명시(WD-533)
                      aria-label="메뉴 펼치기"
                      className="h-8 w-8"
                    >
                      <BrandLogo className="h-5 w-5" />
                    </Button>
                  </TooltipTrigger>
                  <SidebarTooltipContent>
                    메뉴 펼치기
                  </SidebarTooltipContent>
                </Tooltip>
              ) : (
                <>
                  {/* WD-899: 브랜드 링크 클릭 영역 높이를 min-h-8 로 최소 32px 보장(§2.12) */}
                  {/* WD-1588: 3px 초점 링(머리 영역은 px-4 여백이 있어 바깥 링이 잘리지 않는다) */}
                  <Link
                    to="/"
                    className={cn('flex min-h-8 items-center gap-2 rounded-md text-base font-semibold', FOCUS_RING)}
                    onClick={handleNavClick}
                  >
                    <BrandLogo className="h-5 w-5 shrink-0" />
                    <span className="truncate">{brandName}</span>
                  </Link>
                  <Button
                    variant="ghost"
                    size="icon"
                    // WD-899: 접기 버튼 클릭 영역을 28→32px 로 키운다(아이콘은 h-4 w-4 유지, §2.12)
                    className="h-8 w-8 shrink-0 hidden lg:flex text-muted-foreground hover:text-foreground"
                    aria-label="사이드바 접기"
                    // 전환 뒤 이 버튼으로 포커스를 되돌릴 표식(WD-1541)
                    data-sidebar-toggle
                    onClick={toggleCollapsed}
                  >
                    <ChevronsLeft className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>

            {/* Navigation */}
            <nav ref={navRef} className="flex-1 overflow-y-auto overscroll-contain py-2">
              <div className="space-y-1">
                {navItems.map((item) => (
                  <NavItemLink
                    key={item.href}
                    item={item}
                    active={isActive(item.href)}
                    collapsed={collapsed}
                    onClick={handleNavClick}
                  />
                ))}
              </div>

              <NavSection
                label="데이터"
                items={dataNavItems}
                isActive={isActive}
                collapsed={collapsed}
                onClick={handleNavClick}
                open={dataOpen}
                onOpenChange={setDataOpen}
              />

              {/* 지식그래프 — 데이터 다음 배치(데이터에서 파생된 지식 자산). admin 게이팅 없이 모든 인증 사용자에게 노출. */}
              <NavSection
                label="지식그래프"
                items={knowledgeGraphNavItems}
                isActive={isActive}
                collapsed={collapsed}
                onClick={handleNavClick}
                open={knowledgeGraphOpen}
                onOpenChange={setKnowledgeGraphOpen}
              />

              <NavSection
                label="분석"
                items={analyticsNavItems}
                isActive={isActive}
                collapsed={collapsed}
                onClick={handleNavClick}
                open={analyticsOpen}
                onOpenChange={setAnalyticsOpen}
              />

              <NavSection
                label="자동화"
                items={visibleAutomationNavItems}
                isActive={isActive}
                collapsed={collapsed}
                onClick={handleNavClick}
                open={automationOpen}
                onOpenChange={setAutomationOpen}
              />

              <NavSection
                label="AI 인사이트"
                items={aiInsightsNavItems}
                isActive={isActive}
                collapsed={collapsed}
                onClick={handleNavClick}
                open={aiInsightsOpen}
                onOpenChange={setAiInsightsOpen}
              />

              {visibleAdminNavItems.length > 0 && (
                <NavSection
                  label="관리"
                  items={visibleAdminNavItems}
                  isActive={isActive}
                  collapsed={collapsed}
                  onClick={handleNavClick}
                  open={adminOpen}
                  onOpenChange={setAdminOpen}
                />
              )}
            </nav>

            {/* Bottom anchor: TenantSwitcher + UserNav.
                둘을 같은 border-t 블록에 넣는다 — TenantSwitcher 는 조건에 따라 null 을
                반환하므로 별도 래퍼를 두면 빈 테두리 상자만 남을 수 있다. */}
            <div className="shrink-0 border-t">
              <TenantSwitcher collapsed={collapsed} />
              <UserNav collapsed={collapsed} onNavigate={handleUserMenuNavigate} />
            </div>
          </div>
        </TooltipProvider>
      </aside>

      {/* 사이드바 자리 칸 — fixed 가 된 aside 대신 lg 이상에서 본문 왼쪽 여백을 잡는다(WD-1555). 인쇄에서는 aside 와 함께 숨긴다.
          폭은 aside 전환(200ms)이 끝나는 순간 한 번만 바뀐다: 길이 0·지연 200ms 전환이라 그동안 옛 폭을 그대로 들고 있다가
          끝에 새 폭으로 건너뛴다 — 본문이 매 프레임 다시 배치되지 않는다. aside 와 같은 스타일 갱신에서 시작해 둘이 함께 끝나고,
          도중에 되돌리면(연타) 브라우저가 진행 중인 전환을 거둬 마지막 값만 남는다. 첫 렌더·새로고침에는 전환이 없어 바로 저장된 폭이다.
          동작 줄이기에서는 aside 처럼 지연도 없애 같은 프레임에 바뀐다. */}
      <div
        aria-hidden="true"
        data-testid="sidebar-spacer"
        className={cn(
          'hidden shrink-0 transition-[width] delay-200 duration-0 lg:block lg:motion-reduce:delay-0 print:hidden',
          collapsed ? 'w-[52px]' : 'w-60'
        )}
      />

      {/* Main content */}
      {/* 서랍이 열려 있는 동안 본문을 inert 로 막아 Tab 이 서랍 밖으로 새지 않게 한다(WD-508) — 「메뉴 닫기」 버튼도 서랍에 가려 있어 닫기는 Esc·바깥 누름이다 */}
      <div className="flex flex-1 flex-col min-w-0 min-h-0 print:block" inert={drawerOpen}>
        {/* Mobile-only hamburger — 인쇄 폭이 좁으면(lg 미만) 찍히므로 인쇄에서 숨긴다(WD-424) */}
        <Button
          variant="ghost"
          size="icon"
          ref={menuButtonRef}
          inert={aiOverlayOpen}
          className="fixed top-3 left-3 z-40 lg:hidden print:hidden"
          aria-label={sidebarOpen ? '메뉴 닫기' : '메뉴 열기'}
          onClick={() => setSidebarOpen(!sidebarOpen)}
        >
          {sidebarOpen ? (
            <X className="h-5 w-5" />
          ) : (
            <Menu className="h-5 w-5" />
          )}
        </Button>

        {/* 모바일 상단 줄(WD-397) — 메뉴 버튼·AI 상태 칩·알림 종은 position:fixed 로 떠 있어, 배경이 없으면 스크롤된 본문이
            그 밑을 지나며 글자·버튼이 겹치고 겹친 자리를 누르면 엉뚱한 요소가 눌렸다. 이 줄이 그 높이(h-12=48px)를 흐름 안에서
            실제로 차지하고 불투명 배경·아래 선을 가져, 본문(main)은 이 줄 아래에서 시작하고 스크롤된다.
            고정 요소가 없는 lg 이상에서는 그리지 않는다. */}
        <div
          className="h-12 shrink-0 border-b bg-background lg:hidden print:hidden"
          data-testid="mobile-topbar"
          aria-hidden="true"
        />

        {/* Page content + AI panel */}
        {/* 인쇄(WD-424): 블록으로 풀어 본문(main)이 종이 전체 폭을 쓴다 */}
        <div className="relative flex flex-1 min-h-0 bg-gradient-main print:block">
          {/* AI Status Chip — 전체 뷰포트 가로 중앙. 인쇄에서는 AI 칩·알림 종을 숨긴다(WD-424) */}
          {/* WD-899: 칩이 32px 로 커져 top-2(8px)면 40px 에서 본문(pt-10)과 맞닿는다 — top-1.5(6px)로 올려 38px 에 끝나게 2px 여백을 둔다 */}
          <div
            className="fixed top-1.5 left-0 right-0 z-30 flex justify-center pointer-events-none print:hidden"
            inert={aiOverlayOpen}
          >
            <div className="pointer-events-auto">
              <AIStatusChip />
            </div>
          </div>

          {/* 모바일은 위에 상단 줄(h-12)이 따로 자리를 차지하므로 위 여백을 줄인다(lg 이상은 고정 칩 자리 pt-10 그대로).
              인쇄(WD-424): 칩 자리 여백·스크롤 상자를 없애 본문이 종이 왼쪽 위에서 시작하고 스크롤 밖 내용까지 모두 찍히게 한다.
              건너뛰기 링크의 대상(WD-530) — 프로그램 포커스 때 윤곽선은 끈다(handleSkipToContent 참고).
              AI 전체 화면·네이티브에서도 늘 그리고 hidden·inert 로 숨긴다(WD-1786) — 언마운트하면 저장하지 않은 편집이 사라진다. */}
          <main
            ref={mainRef}
            id={MAIN_CONTENT_ID}
            hidden={!showMain}
            inert={!showMain || aiOverlayOpen}
            onPointerDownCapture={releaseMainFocusTarget}
            className="flex-1 p-6 pt-10 max-lg:pt-2 overflow-auto min-w-0 focus:outline-none print:p-0 print:overflow-visible"
          >
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
          </main>
          {/* 청크를 못 받으면 handleAIScreenChunkError 가 모드를 바꾸거나 닫아 경계째 언마운트한다 — 다음에 열면 새 경계가 다시 받는다(WD-2007) */}
          {showNative && (
            <ChunkLoadBoundary onChunkError={(error) => handleAIScreenChunkError('native', error)}>
              <Suspense fallback={<div className="flex-1 bg-background" />}>
                <aiNativeMode.Component />
              </Suspense>
            </ChunkLoadBoundary>
          )}
          {showFullscreen && (
            <ChunkLoadBoundary onChunkError={(error) => handleAIScreenChunkError('fullscreen', error)}>
              <Suspense fallback={<div className="flex-1 bg-background" />}>
                <aiFullScreen.Component />
              </Suspense>
            </ChunkLoadBoundary>
          )}

          {/* Side panel mode
               모바일에서는 AISidePanel이 fixed overlay로 렌더링되므로
               Suspense fallback도 lg 이상에서만 너비를 차지하도록 처리.
               fallback은 패널이 **열려 있을 때만** 자리를 잡는다(#729) — 패널은 기본이 닫힘(폭 0)인데
               fallback이 열림 여부와 무관하게 320px를 차지하면, lazy 청크가 도착하기 전까지 본문이
               320px 좁게 그려졌다가 도착 순간 넓어지는 레이아웃 시프트가 모든 라우트 첫 로드에서 생긴다.
               열린 상태의 자리 폭은 AISidePanel의 기본 폭(DEFAULT_WIDTH=380px)과 맞춰 교체 시 움직이지 않게 한다. */}
          {/* 인쇄에서는 AI 사이드 패널을 숨긴다(WD-424) — 패널 컴포넌트를 고치지 않도록 감싸는 상자에서 숨긴다.
              contents 라 화면 배치(flex 자식)는 그대로다. */}
          {showSidePanelSlot && (
            <div className="contents print:hidden">
              <ChunkLoadBoundary onChunkError={(error) => handleAIScreenChunkError('side', error)}>
                <Suspense
                  fallback={
                    aiOpen ? <div className="hidden lg:block lg:w-[380px] shrink-0 border-l bg-background" /> : null
                  }
                >
                  <aiSidePanel.Component />
                </Suspense>
              </ChunkLoadBoundary>
            </div>
          )}
        </div>

      </div>

      {/* 전역 키보드 단축키 안내 다이얼로그 (#100) — "?" 키로 토글 */}
      <KeyboardShortcutsHelp />
    </div>
  );
}

export function AppLayout() {
  return (
    <AIProvider>
      <AppLayoutInner />
    </AIProvider>
  );
}
