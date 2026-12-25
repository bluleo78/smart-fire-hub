/**
 * 작업 상세의 탭 주소와 그리로 옮기는 이동 — 상세·목록의 토스트 버튼이 함께 쓴다 (WD-1799).
 * 컴포넌트 파일 밖에 둔 것은 react-refresh 규칙 때문이다.
 */
import { useCallback } from 'react';
import { matchPath, useNavigate } from 'react-router-dom';

import { useGuardedNavigate } from '@/hooks/useGuardedNavigate';
import { parseRouteId } from '@/lib/route-id';
import { resolveTabParam } from '@/lib/tab-param';

import { navLocationKey } from './nav-location';

// 상세 페이지가 ?tab= 으로 받아들이는 탭 목록 — 렌더마다 배열을 새로 만들지 않도록 모듈 상수로 둔다 (WD-871)
export const NEW_JOB_TABS = ['overview', 'monitoring'] as const;
export const JOB_TABS = [...NEW_JOB_TABS, 'executions'] as const;
export type JobTab = (typeof JOB_TABS)[number];

/** 작업 상세의 경로 — 탭 주소 만들기와 「지금 그 작업에 있는가」 비교가 같은 값을 쓴다 (WD-1779) */
export function jobPath(jobId: number): string {
  return `/ai-insights/jobs/${jobId}`;
}

/** 작업 상세의 탭 주소 — 화면을 떠난 뒤에도 그 작업으로 갈 수 있게 절대 경로로 만든다 (WD-1779) */
export function jobTabUrl(jobId: number, tab: JobTab): string {
  return `${jobPath(jobId)}?tab=${tab}`;
}

/** 지금 브라우저 주소의 탭 — 렌더 때 값이 옛 것일 수 있는 이벤트 처리기에서 쓴다 (WD-1768·WD-1779) */
export function tabInUrl<T extends string>(tabs: readonly T[]) {
  return resolveTabParam(new URLSearchParams(window.location.search).get('tab'), tabs, 'overview' as T);
}

/**
 * 지금 브라우저 주소가 그 작업의 상세인가 — 화면이 사라진 뒤에도 물을 수 있게 렌더 값이 아니라 주소를 본다.
 * 화면 라우트와 같은 규칙(matchPath·parseRouteId)으로 견줘 끝에 / 가 붙은 주소도 같은 작업이다.
 * 아래 토스트 이동은 이것을 쓰지 않는다 — 주소 글자가 다르면 저장 중 판정(movedAway)이 「떠남」으로 읽으므로 확인을 거쳐 옮긴다 (WD-1895)
 */
export function isAtJob(jobId: number): boolean {
  return parseRouteId(matchPath('/ai-insights/jobs/:id', navLocationKey())?.params.id) === jobId;
}

/**
 * 지금 브라우저가 그 작업의 그 탭에 있는가 — 토스트 버튼은 띄운 뒤 탭·작업·화면이 바뀐 다음에도 눌리므로
 * 렌더 때 값이 아니라 누르는 순간의 주소를 본다 (WD-1779)
 */
function isAtJobTab(jobId: number, tab: JobTab): boolean {
  return navLocationKey() === jobPath(jobId) && tabInUrl(JOB_TABS) === tab;
}

/**
 * 누른 토스트가 포커스를 놓게 해 되돌리기(sonner)를 화면을 옮기기 전에 끝낸다 — 나중에 되돌리면 그사이 사용자나 화면이
 * 옮긴 포커스를 옛 자리로 가져간다. macOS WebKit 은 누른 버튼 대신 감싼 토스트에 포커스를 주므로 버튼이 아니라
 * 지금 포커스를 가진 요소를 놓는다 (WD-1779)
 */
function releaseToastFocus() {
  const focused = document.activeElement as HTMLElement | null;
  // 스크린리더처럼 포커스를 토스트로 옮기지 않고 누르면 되돌릴 것이 없다 — 다른 곳의 포커스를 body 로 떨어뜨리지 않는다
  if (focused?.closest('[data-sonner-toaster]')) focused.blur();
}

/** 고른 탭에 초점을 준다 */
export function focusSelectedTab(tabList: HTMLElement | null) {
  tabList?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
}

/**
 * 고르지 않은 탭에 남은 포커스를 고른 탭으로 옮긴다 — 남으면 화살표 키가 탭을 건너뛴다.
 * 탭 목록 밖에 있는 포커스는 사용자가 옮긴 것일 수 있어 건드리지 않는다 (WD-1779)
 */
export function moveStrandedTabFocus(tabList: HTMLElement | null) {
  const focused = document.activeElement;
  if (!tabList?.contains(focused) || focused?.getAttribute('aria-selected') === 'true') return;
  focusSelectedTab(tabList);
}

/**
 * 작업의 그 탭을 여는 이동 — 토스트 버튼은 띄운 화면이 사라진 뒤에도 눌리므로 누르는 순간의 주소로 판단하고,
 * 지금 화면의 미저장 편집은 확인 없이 버리지 않는다 (WD-1799).
 * 돌려주는 함수의 참조는 navigate 만큼 안정적이다 — 목록의 memo 행이 이 함수로 다시 그려지지 않는다.
 */
export function useOpenJobTab(): (jobId: number, tab: JobTab, opts?: { startEditing?: boolean }) => void {
  const guardedNavigate = useGuardedNavigate();
  const navigate = useNavigate();

  return useCallback(
    (jobId: number, tab: JobTab, opts?: { startEditing?: boolean }) => {
      // 이동·확인 창보다 먼저 토스트의 포커스를 놓아, 「취소」하면 편집하던 칸으로 돌아간다
      releaseToastFocus();
      const startEditing = opts?.startEditing === true;
      const atTab = isAtJobTab(jobId, tab);
      // 이미 그 자리면 이력을 쌓지 않아 뒤로 가기 한 번이 앞 화면으로 간다 (WD-1779)
      if (atTab && !startEditing) {
        // 탭이 바뀌지 않아 상세의 effect 가 돌지 않는다 — 토스트가 옛 탭으로 되돌린 포커스를 여기서 옮긴다
        moveStrandedTabFocus(document.activeElement?.closest<HTMLElement>('[role="tablist"]') ?? null);
        return;
      }
      const url = jobTabUrl(jobId, tab);
      // 편집 시작은 이동 state 로 넘긴다 — 다시 마운트된 페이지에는 옛 화면의 setState 가 닿지 않는다 (WD-1779)
      const state = startEditing ? { startEditing: true } : undefined;
      // 같은 작업 화면 안의 이동은 폼이 남으므로 묻지 않는다
      if (navLocationKey() === jobPath(jobId)) {
        navigate(url, { state, replace: atTab });
        return;
      }
      guardedNavigate(url, state);
    },
    [guardedNavigate, navigate],
  );
}
