import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';
import { isSameLocationPath } from '../lib/location-path';
import {
  type ActiveGuardEntry,
  bypassNextPopstateGuard,
  isLeaveActionConfirmed,
  isLeaveActionRunning,
  type LeaveAction,
  markAllGuardsLeaving,
  pickInterceptingGuard,
  registerActiveGuard,
  runConfirmedLeaveAction,
} from '../lib/unsaved-changes-guard-registry';

/**
 * (WD-673) popstate 경로 「이탈」의 history.back() 이 실제로 이동했는지 기다리는 시간(ms).
 * 이 안에 popstate 가 오지 않으면 뒤로 가기가 아무 일도 하지 않은 것으로 보고 가드를 다시 켠다.
 * history.back() 의 popstate 는 보통 수 ms 안에 오므로 넉넉히 잡았다. 너무 늦게 온 popstate 는 다시 확인 창을 띄울 뿐
 * (입력 유실 없음)이라, 짧게 잡아 생기는 위험보다 가드가 꺼진 채 남는 위험을 더 무겁게 봤다.
 */
export const BACK_NOOP_REARM_MS = 1000;

/** 확인 창에서 「이탈」을 고르면 갈 곳(state 는 navigate 에 그대로 넘긴다, WD-1776) 또는 실행할 동작(WD-1800). */
type PendingTarget = { to: string; state?: unknown } | { action: LeaveAction };

/**
 * useUnsavedChangesGuard
 * - 폼이 dirty 상태일 때 SPA 라우터 이동(사이드바 클릭 등)·브라우저 탭 닫기·새로고침을 가로채
 *   사용자가 작업한 변경값이 무경고로 유실되는 것을 방지한다.
 * - 본 프로젝트는 `BrowserRouter` (legacy router) 를 사용해 react-router v7의 `useBlocker`를 쓸 수 없다.
 *   대신 다음 두 가지로 가드를 구현한다:
 *   1. document 레벨 click capture 핸들러로 `<a>` 클릭(사이드바·메뉴 등 SPA 링크)을 가로채
 *      AlertDialog 노출 후 사용자 결정에 따라 navigate 호출.
 *   2. `popstate`(브라우저 뒤로/앞으로) 가로채기 — `unsaved-changes-guard-registry`의 전역
 *      인터셉터에 현재 페이지를 등록해두면, 해당 인터셉터가 라우터보다 먼저 popstate를 받아
 *      dirty이고 이탈일 때(WD-1883) 라우터로 전파되지 않도록 막고 URL을 원복한 뒤 다이얼로그를 띄운다.
 *      (이슈 #562: 페이지 훅 안에서 직접 `window.addEventListener('popstate', ...)`로 가로채면
 *      등록 순서상 항상 `BrowserRouter`의 리스너보다 나중이라 라우터가 먼저 페이지를 언마운트해버려
 *      가로채기가 원천적으로 불가능했다 — 그래서 앱 부팅 시점에 설치되는 전역 리스너로 옮겼다.)
 *   3. `beforeunload`로 브라우저 수준 새로고침/탭 닫기 가드.
 *   4. (WD-1776) 프로그램 이동 — AI 도구 호출처럼 화면 밖에서 `navigate()` 하는 곳은 `useGuardedNavigate()` 를 쓰면
 *      등록된 가드의 `interceptNavigation` 이 같은 확인 창을 띄운다.
 *   5. (WD-1800) 로그아웃·워크스페이스 전환 — `runGuardedAction()` 으로 시작하면 `interceptAction` 이 같은 확인 창을 띄운다.
 * - 이슈 #86: 관리자 설정 페이지(이메일 탭 등)에서 dirty 상태 이탈 시 가드 부재로 입력값 유실.
 *
 * 사용법:
 *   const { dialog, requestNavigate } = useUnsavedChangesGuard(isDirty);
 *   // isDirty 대신 판정 함수(() => boolean)를 넘기면 이동 시도·beforeunload 때에만 불러 판정한다 (WD-642).
 *   // 두 번째 인자(선택) { onStay } 는 확인창에서 「취소」/Esc 로 남기를 고른 때 한 번, { onLeave } 는 「이탈」을 확정한 때 한 번 불린다 (WD-662·WD-1166).
 *   // { interceptSamePathSearch: true } — 같은 pathname 안에서 검색만 바뀌는 링크도 이탈로 본다(옵션을 켠 페이지만, 해시 링크는 통과) (WD-1377 리뷰 1).
 *   // 함수를 넘기면 검색이 바뀌는 이동마다 갈 주소로 불러, true 를 돌려준 것만 이탈로 본다 (WD-1802).
 *   // 함수를 넘긴 화면만 뒤로·앞으로 가기도 같은 판정으로 묻는다. 나머지는 늘 묻는다 (WD-1883).
 *   // { interceptSamePath: true } — 지금과 같은 주소로 다시 가는 이동도 이탈로 본다(해시 링크 클릭은 통과) (WD-1942).
 *   return <>{...page UI}{dialog}</>;
 *
 * - (이슈 #634) 위 (2)의 document click 캡처는 클릭 경로에 `<a href>`가 있을 때만 동작한다.
 *   페이지 내 "뒤로가기" 버튼처럼 `<button onClick={() => navigate(...)}>`로 프로그래매틱하게
 *   이동하는 경로는 `<a>` 요소가 없어 가드를 우회한다. 이런 인페이지 이동 버튼은 `navigate()`를
 *   직접 호출하지 말고 이 훅이 반환하는 `requestNavigate(to)`를 통해서만 이동해야 한다 —
 *   dirty 상태면 다이얼로그를 띄우고, 아니면 즉시 navigate 한다.
 *   (WD-1166) requestNavigate 는 boolean 을 돌려준다 — 먼저 막을 가드가 있는지 보고, 없으면(깨끗해졌거나 「이탈」 확정 직후라
 *   떠나는 중이면, 창이 열려 있어도) 바로 이동하고 false. 막을 가드가 있으면 true: 이동하지 않았고 확인 창이 열려 있다(새로 열었거나
 *   이미 열려 있어 그 대상을 그대로 둔 경우, 취소하면 onStay·「이탈」하면 onLeave 가 불린다).
 *   (참고) 이미 열린 창은 이 훅의 창만 본다 — 같은 화면의 다른 가드 창이 열려 있으면 그 창의 대상은 보호하지 않는다(WD-1160 이후 동작).
 */
export function useUnsavedChangesGuard(
  isDirty: boolean | (() => boolean),
  options?: {
    onStay?: () => void;
    onLeave?: () => void;
    // (WD-1377 리뷰 1) 켜면 같은 pathname 안에서 search 만 바뀌는 링크도 이탈로 본다 —
    // 래퍼가 검색까지 라우트 키로 다시 마운트하므로 확인 없이 넘기면 편집이 버려진다. 기본값 false(기존 동작 유지).
    // 검색이 바뀌어도 편집이 남는 이동이 섞인 페이지는 함수로 가른다 — 남는데 물으면 「이탈」 뒤에도 또 묻는다 (WD-1802).
    interceptSamePathSearch?: boolean | ((url: URL) => boolean);
    // (WD-1942) 켜면 같은 경로로 가는 링크·프로그램 이동을 모두 이탈로 본다 — 다시 들어올 때마다 새 초안을 시작하는 화면용.
    interceptSamePath?: boolean;
    // (WD-2063) 확인 창을 닫은 뒤 창을 연 요소가 사라졌을 때 초점을 둘 곳 — 다른 창과 자리를 바꾸며 열리는 화면용.
    restoreFocusRef?: RefObject<HTMLElement | null>;
  },
) {
  const navigate = useNavigate();
  const location = useLocation();

  // 가로챈 이동 후보 — 사용자가 '이탈' 확정하면 이 곳으로 navigate
  const [pending, setPending] = useState<PendingTarget | null>(null);
  // dialog 표시 여부
  const [open, setOpen] = useState(false);
  // 열림 여부를 동기적으로도 들고 있는다 (WD-642) — 저장 응답 시점의 열림 여부를 정확히 읽고(isDialogOpen, WD-662),
  // 「취소」 클릭이 onClick 과 Radix onOpenChange(false) 로 handleCancel 을 두 번 부르거나
  // 「이탈」 클릭 뒤 onOpenChange(false) 로 handleCancel 이 이어 불릴 때 이미 닫힌 뒤의 호출을 걸러 낸다.
  const openRef = useRef(false);
  /** 「이탈」로 덮던 화면을 치웠는지 — 그때는 닫힌 확인 창의 초점 복귀를 하지 않는다(WD-1875) */
  const skipFocusRestoreRef = useRef(false);
  const setOpenState = useCallback((next: boolean) => {
    openRef.current = next;
    setOpen(next);
  }, []);
  // 프로그램 이동(requestNavigate·interceptNavigation)의 확인 창 열기 — 항상 true(이동하지 않았고 창이 열려 있다).
  // (WD-1166) 이미 열린 창이 있으면 대상을 덮어쓰지 않는다 — popstate 로 열린 창(pending=null)을 덮으면 「이탈」이
  // 뒤로 가기가 아니라 이 요청의 대상으로 가고, 앞선 요청의 창이면 처음 대상이 바뀐다.
  const askBeforeLeaving = useCallback(
    (target: PendingTarget): boolean => {
      if (openRef.current) return true;
      setPending(target);
      setOpenState(true);
      return true;
    },
    [setOpenState],
  );

  // 최신 isDirty 값(또는 판정 함수)을 핸들러에서 참조하기 위한 ref
  // (렌더 중 ref 대입은 이 저장소의 react-hooks/refs 규칙이 오류로 막아 effect 로 갱신한다 — WD-642)
  const isDirtyRef = useRef(isDirty);
  // (WD-651) 「이탈」을 확정해 라우터가 이 페이지에서 떠나는 중인지 여부 — 이 동안만 가드를 끈다.
  // 확정 뒤 다음 화면(지연 로딩 청크)이 준비될 때까지 이 페이지가 마운트된 채 남는다. react-router v7 BrowserRouter 는
  // location 갱신을 startTransition 안에서 하므로, 그동안 이 페이지의 useLocation 은 옛 경로에 머물고
  // window.location 은 이미 새 경로다. 이 틈에 가드가 살아 있으면 브라우저 뒤로 가기를 전역 popstate 인터셉터가 잡아
  // 기록을 하나 더 넣고 다이얼로그를 열어(곧 언마운트돼 사라짐) 주소와 화면이 어긋난다.
  // 그래서 확정 즉시 가드를 끄고(언마운트를 기다리지 않음), 탐색이 이 페이지로 다시 정착해 커밋된 location 과
  // window.location 이 같아지면(settleLeaving) 또는 폼이 깨끗해지면 다시 켠다.
  const leavingRef = useRef(false);

  // 이 컴포넌트가 커밋한 라우터 location. `location`은 렌더 시점 스냅샷이라 이벤트 핸들러(popstate 인터셉터·click 캡처 등)는
  // ref 로 최신 값을 참조한다. 묻지 않고 넘긴 popstate 의 주소만 커밋 전에 먼저 적는다(isLeavingPop, WD-1883).
  const locationRef = useRef(location);
  // 이 페이지(커밋된 location)의 경로 — pathname + search + hash. restorePath·click 캡처·settleLeaving 이 함께 쓴다.
  const currentPath = useCallback(
    () => locationRef.current.pathname + locationRef.current.search + locationRef.current.hash,
    [],
  );

  // (WD-651) 커밋된 location 과 window.location 이 같아졌으면(이 페이지로 정착) 이탈 중 상태를 끝낸다 — leavingRef 설명 참고.
  // (WD-673) 한글·공백이 든 경로·쿼리는 한쪽이 원문, 다른 쪽이 퍼센트 인코딩(`+`/`%20` 포함)이면 문자열로는 영영 같지 않아
  // 가드가 다시 켜지지 않았다 — 표기 차이를 정규화해 비교한다(lib/location-path).
  const settleLeaving = useCallback(() => {
    if (!leavingRef.current) return;
    const { pathname, search, hash } = window.location;
    if (isSameLocationPath(currentPath(), pathname + search + hash)) leavingRef.current = false;
  }, [currentPath]);

  // (WD-673) popstate 경로 「이탈」의 뒤로 가기 대기(popstate 리스너·제한 시간 타이머) 정리 함수.
  // (WD-1160) 새 확정이 앞선 대기를 치울 때만 쓴다(clear 는 재무장하지 않는다). 언마운트 때는 부르지 않는다 — 대기는 window 수준이라
  // 컴포넌트가 필요 없고, 가장 흔한 언마운트가 바로 이 뒤로 가기가 일으킨 것이다(라우터가 popstate 디스패치 중 페이지를 언마운트해
  // 뒤에 등록된 우리 finish 보다 먼저 정리가 돈다). 그때 대기를 치우고 다른 가드를 다시 켜면 이동이 일어났는데도 영속 레이아웃의
  // 가드가 되살아난다. 그래서 대기를 그대로 살려 두면 스스로 끝난다 — popstate 가 오면 finish(재무장 없음), 제한 시간 안에 없으면
  // 우회 표시를 거두고 rearmAll.
  const pendingBackCleanupRef = useRef<{ clear: () => void } | null>(null);

  useEffect(() => {
    isDirtyRef.current = isDirty;
    // (WD-651) 폼이 깨끗해지면(같은 컴포넌트가 마운트된 채 새 대상으로 바뀐 경우 등) 가드를 다시 켠다.
    // boolean 으로 넘긴 경우만 여기서 처리한다. 판정 함수(WD-642)는 참조가 바뀌지 않으면 이 effect 가 폼 상태를
    // 따라가지 못하므로, 그 경우의 재무장은 guardActive 가 판정 시점에 맡는다(아래 guardActive 참고).
    if (isDirty === false) leavingRef.current = false;
  }, [isDirty]);
  // (WD-662) 남기 콜백도 최신 것을 ref 로 들고 있어, 페이지가 매 렌더 새 함수를 넘겨도 handleCancel 이 다시 만들어지지 않게 한다.
  const onStayRef = useRef(options?.onStay);
  useEffect(() => {
    onStayRef.current = options?.onStay;
  }, [options?.onStay]);
  // (WD-1166) 「이탈」 확정 콜백도 같은 방식으로 최신 것을 ref 로 든다 — 확인 창이 열려 있던 확정에서만 한 번 불린다.
  const onLeaveRef = useRef(options?.onLeave);
  useEffect(() => {
    onLeaveRef.current = options?.onLeave;
  }, [options?.onLeave]);
  // (WD-642) isDirty 로 함수를 넘기면 이동 시도·beforeunload 때에만 불러 판정한다 —
  // 매 렌더마다 폼 전체를 비교하지 않고, 필요한 순간에 최신 값으로 판단하게 한다.
  const readDirty = useCallback(() => {
    const value = isDirtyRef.current;
    return typeof value === 'function' ? value() : value;
  }, []);

  // 커밋된 location 을 ref 에 반영한다. (WD-651) 같은 요소에 새 location 이 커밋되면(같은 페이지로 push·새 id·리다이렉트) settleLeaving.
  useEffect(() => {
    locationRef.current = location;
    settleLeaving();
  }, [location, settleLeaving]);

  // (WD-651) 가드 세 곳(popstate 레지스트리·click 캡처·beforeunload)가 함께 쓰는 판정.
  // dirty 이면서 아직 「이탈」을 확정하지 않았을 때만 가로챈다. dirty 는 readDirty 로 읽어 판정 함수도 지원한다 (WD-642).
  // (WD-651·WD-642) 판정 시점에 폼이 깨끗하면 이탈 중 상태도 함께 끝낸다 — 판정 함수를 넘긴 경우엔 [isDirty] effect 가
  // 폼이 깨끗해진 것을 알 수 없으므로, 가드가 실제로 쓰이는 순간(이동 시도·beforeunload·popstate)에 재무장해 둔다.
  // 깨끗한 동안은 어차피 가로채지 않으므로 이 시점의 해제는 동작을 바꾸지 않고, 이후 다시 dirty 가 되면 곧바로 가드가 켜진다.
  const guardActive = useCallback(() => {
    if (!readDirty()) {
      leavingRef.current = false;
      return false;
    }
    // (WD-1800) 확정한 로그아웃·전환이 진행 중이면 그사이 popstate 로 이탈 상태가 풀렸거나 새로 열린 화면이어도 막지 않는다 —
    // 막으면 세션이 바뀐 뒤 브라우저 확인 창이 뜬다. 동작이 끝나고도 화면이 남으면 다시 막는다.
    return !leavingRef.current && !isLeaveActionConfirmed();
  }, [readDirty]);

  // (WD-1776) 옵션은 ref 로 든다 — isLeavingUrl 이 안정 콜백이어야 가드 항목이 다시 등록되지 않는다(WD-1160 순서 유지).
  const interceptSamePathSearchRef = useRef(options?.interceptSamePathSearch);
  useEffect(() => {
    interceptSamePathSearchRef.current = options?.interceptSamePathSearch;
  }, [options?.interceptSamePathSearch]);
  const interceptSamePathRef = useRef(options?.interceptSamePath);
  useEffect(() => {
    interceptSamePathRef.current = options?.interceptSamePath;
  }, [options?.interceptSamePath]);
  // 같은 origin 의 이 URL 로 가는 것이 이 페이지를 떠나는 것인가 — click 캡처·프로그램 이동·popstate(WD-1883)가 함께 쓴다.
  const isLeavingUrl = useCallback((url: URL) => {
    if (url.pathname !== locationRef.current.pathname) return true;
    // 해시 링크(본문으로 건너뛰기 등)는 화면을 다시 시작하지 않으므로 뺀다 (WD-1942)
    if (interceptSamePathRef.current && !url.hash) return true;
    // 옵션을 켠 페이지만 검색이 다른 같은 경로 이동을 이탈로 본다 —
    // 해시 이동(본문 건너뛰기 등)은 옵션을 켜도 통과시킨다(스크롤은 이탈이 아니다).
    if (url.search === locationRef.current.search) return false;
    const intercept = interceptSamePathSearchRef.current;
    return typeof intercept === 'function' ? intercept(url) : !!intercept;
  }, []);

  // (1) popstate 가로채기 — `unsaved-changes-guard-registry`의 전역 인터셉터(main.tsx에서 1회
  // 설치, 라우터보다 먼저 등록됨)에 현재 페이지를 "활성 가드"로 등록해둔다. 실제 popstate 처리는
  // 그 인터셉터가 담당하며, dirty이고 이탈일 때(isLeavingPop, WD-1883) 라우터로의 전파를 막고(stopImmediatePropagation) URL을
  // 원복한 뒤 `onIntercepted`로 이 다이얼로그를 연다. 원복 경로는 locationRef(currentPath)로
  // popstate 발생 시점의 최신 경로를 참조한다.
  // (WD-1160) 등록은 마운트당 한 번 — 항목이 쓰는 함수(guardActive·currentPath·setOpenState)는 모두 안정 콜백이라
  // 이펙트가 다시 돌지 않는다. 그래서 레지스트리 Set 순서 = 등록(이펙트) 순서가 유지되고(시점이 다른 가드는 마운트 순서, 같은 커밋의 부모·자식은 자식 먼저라 부모가 뒤), 이 항목을 ref 에 보관해
  // click 캡처가 「내가 고른 가드인가」를 비교한다. (이전 의존성 변화로 재등록되면 Set 끝으로 옮겨져 순서가 흔들렸다.)
  const entryRef = useRef<ActiveGuardEntry | null>(null);
  useEffect(() => {
    const entry: ActiveGuardEntry = {
      isDirty: guardActive,
      restorePath: currentPath,
      onIntercepted: () => {
        // 갈 곳(pending)은 popstate에서는 알 수 없으므로 확정 시 history.back()을 재실행해야 한다
        // (handleConfirm 참고). 단, 다이얼로그는 즉시 표시해 사용자에게 dirty 상태임을 알린다.
        setPending(null);
        setOpenState(true);
      },
      // (WD-1883) 함수를 넘긴 화면만 링크와 같은 판정 — 나머지는 지금처럼 늘 묻는다.
      isLeavingPop: (url) => {
        // 확인 창이 열려 있으면 늘 막는다 — 창을 둔 채 기록만 옮기면 「이탈」의 history.back() 이 다른 곳으로 간다.
        if (openRef.current || typeof interceptSamePathSearchRef.current !== 'function' || isLeavingUrl(url)) return true;
        // 라우터는 이 이동을 transition 으로 늦게 커밋한다 — 그 전에 온 다음 popstate 를 막을 때 옛 주소로 되돌리지 않게 먼저 적는다.
        locationRef.current = { ...locationRef.current, search: url.search, hash: url.hash };
        return false;
      },
      // (WD-1160) 다른 가드에서 「이탈」이 확정되면 이 가드도 떠나는 중으로 — 재무장은 settleLeaving·guardActive 가 맡는다.
      setLeaving: (leaving) => {
        leavingRef.current = leaving;
      },
      // (WD-1776) dirty·이탈 중 판정은 레지스트리의 pickInterceptingGuard(isDirty)가 이미 했다 — 여기서는 이탈인지만 본다.
      interceptNavigation: (to, state) => {
        // 같은 경로라도 state 를 넘기면 묻는다 — 화면이 그 값으로 폼을 다시 채워(스마트 작업 새 화면의 prefill) 입력이 덮인다.
        // 같은 주소도 묻는 화면은 해시가 붙어도 묻는다 — 라우터 이동이라 해시만 달라도 새 초안이 시작된다(WD-1942).
        if (state === undefined && !interceptSamePathRef.current && !isLeavingUrl(new URL(to, window.location.href))) return false;
        return askBeforeLeaving({ to, state });
      },
      // (WD-1800) 로그아웃·전환은 주소와 무관하게 늘 이 화면을 떠난다.
      interceptAction: (action) => askBeforeLeaving({ action }),
    };
    entryRef.current = entry;
    const unregister = registerActiveGuard(entry);
    return () => {
      unregister();
      entryRef.current = null;
    };
  }, [guardActive, currentPath, setOpenState, isLeavingUrl, askBeforeLeaving]);

  // (2) document click 캡처 — 사이드바/AppLayout 등 모든 <a href> 클릭을 가로챈다.
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      // 수정자 키(Cmd/Ctrl/Shift/Alt) 또는 우클릭은 새 탭 등 외부 의도이므로 그대로 둔다.
      if (e.defaultPrevented) return;
      if (e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

      // 클릭 경로에서 <a> 요소 탐색
      const path = e.composedPath();
      const anchor = path.find(
        (n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement && !!n.href,
      );
      if (!anchor) return;
      // target="_blank" 등 외부 이동은 가드하지 않음
      if (anchor.target && anchor.target !== '' && anchor.target !== '_self') return;
      // 다운로드 링크 무시
      if (anchor.hasAttribute('download')) return;

      // 절대 URL → 동일 origin인 경우만 SPA 이동으로 간주
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;

      const targetPath = url.pathname + url.search + url.hash;
      if (!isLeavingUrl(url)) return;
      // 가드 판정(dirty·이탈 중 여부)은 가로챌 링크 이동임이 확인된 뒤에만 한다 (WD-662·WD-651) — 판정 함수가 폼 전체를
      // 비교하므로 화면의 모든 클릭(버튼·입력 칸 등)마다 비교하지 않게 한다.
      // (WD-1160) 가드가 여럿이면 popstate 와 같은 규칙으로 고른 하나(나중에 등록된 dirty)만 묻는다 — 내 항목이 고른 가드면
      // dirty 이면서 이탈 중이 아님(isDirty 가 guardActive)이 이미 보장되므로 따로 guardActive 를 부르지 않는다.
      if (pickInterceptingGuard() !== entryRef.current) return;

      // 이동 가로채기
      e.preventDefault();
      e.stopPropagation();
      setPending({ to: targetPath });
      setOpenState(true);
    };

    // capture 단계에서 처리해 react-router의 Link onClick보다 먼저 동작하게 한다.
    document.addEventListener('click', handler, true);
    return () => document.removeEventListener('click', handler, true);
    // 경로는 locationRef 로 읽고 판정·열기는 안정 콜백(guardActive·setOpenState)이라 마운트당 한 번만 구독한다 (WD-651·WD-642).
    // (WD-1377 리뷰 1) 같은 pathname 검색 변경 옵션은 isLeavingUrl 이 ref 로 읽는다.
  }, [setOpenState, isLeavingUrl]);

  // (2-1) (WD-651) 같은 기록 항목으로 뒤로 가기하면 커밋된 location 이 바뀌지 않아 위 이펙트가 돌지 않으므로 popstate 에서 settleLeaving.
  // 이 리스너는 페이지 마운트 시점에 등록돼 항상 전역 인터셉터·라우터보다 나중에 실행된다(#562 참고) — 그래서 이 뒤로 가기
  // 자체는 이미 가드 없이 통과된 뒤에 재무장된다(먼저 실행됐다면 바로 이 뒤로 가기를 다시 가로챘을 것이다).
  useEffect(() => {
    window.addEventListener('popstate', settleLeaving);
    return () => window.removeEventListener('popstate', settleLeaving);
  }, [settleLeaving]);

  // (3) 브라우저 탭 닫기·새로고침 가드
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      // (WD-1821) 묻지 않고 시작한 로그아웃·전환을 기다리는 동안 고친 폼도 그 하드 이동은 막지 않는다.
      if (guardActive() && !isLeaveActionRunning()) e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [guardActive]);

  // (이슈 #634) 페이지 내 "뒤로가기" 등 프로그래매틱 이동 버튼용 헬퍼.
  // dirty면 <a> 클릭 가로채기와 동일하게 다이얼로그를 띄우고, 아니면 바로 navigate 한다.
  // 페이지는 navigate()를 직접 호출하는 대신 이 함수를 통해서만 이동해야 click 캡처의
  // <a> 탐지 사각지대를 우회하지 않는다.
  // (WD-1166) 반환값 — true: 이 호출로는 이동하지 않았고 확인 창이 열려 있다(취소하면 onStay 가 불린다).
  // false: 가로챌 가드가 없어(창이 열려 있어도) 바로 이동했다. 호출한 쪽이 「창이 열렸는가」를 isDialogOpen() 으로 따로 추측하지 않게 한다.
  // 이때 이 훅의 창이 열려 있었으면 조용히 닫힌다 — 앞서 true 를 받고 기억해 둔 상태는 false 를 받은 호출한 쪽이 스스로 지운다.
  const requestNavigate = useCallback(
    (to: string): boolean => {
      // (WD-1160) click·popstate 와 같은 규칙으로 막을 가드가 있는지 본다. navigate() 는 click 캡처·popstate 를 거치지 않아
      // 내 폼이 깨끗해도 다른 등록 가드(dirty)를 모르고 지나가면 그 폼의 변경이 조용히 유실된다.
      // 막을 가드가 없으면 바로 이동한다. (「이탈」 확정 직후에는 모든 가드가 떠나는 중이라 여기로 와 묻지 않고 이동한다.)
      // (WD-1166) 이 판정을 열림 여부보다 먼저 한다 — 창이 열려 있어도 그 사이 폼이 깨끗해졌다면 막을 것이 없고,
      // 이동하면 화면이 바뀌어 창도 사라지므로 대상을 유지(true)하지 않고 이동(false)한다.
      if (!pickInterceptingGuard()) {
        // (WD-1166 리뷰 후속) 이 훅의 창이 열린 채 깨끗해졌으면 이동 전에 창을 닫고 대상을 비운다 — 가드가 이동 뒤에도
        // 살아 있으면(레이아웃에 걸린 가드 등) 창이 남아, 「이탈」이 옛 대상으로 가거나 history.back() 을 다시 부른다.
        // 사용자가 고른 것이 아니므로 onStay·onLeave 는 부르지 않는다(반환값 false 설명 참고).
        if (openRef.current) {
          setOpenState(false);
          setPendingTo(null);
        }
        navigate(to);
        return false;
      }
      // 내 폼이 dirty 이든 다른 가드가 dirty 이든 호출한 쪽의 확인 창을 연다 — 문구(「저장하지 않은 변경사항이 있습니다」)가 어느 쪽이어도 참이고,
      // 호출한 화면이 자기 isDialogOpen()·onStay 로 판단하므로(남기·재제출 등) 다른 가드의 창에 넘기면 호출자가 열림·취소를 알 수 없다.
      // 확정하면 이 훅의 handleConfirm 이 이동하고 markAllGuardsLeaving 으로 다른 dirty 폼도 함께 버린다.
      return askBeforeLeaving({ to });
    },
    [navigate, askBeforeLeaving],
  );

  const handleCancel = useCallback(() => {
    const wasOpen = openRef.current;
    setOpenState(false);
    setPending(null);
    // (WD-662) 사용자가 남기를 골랐음을 페이지에 한 번 알린다(예: 확인창이 떠 있는 동안 끝난 저장의 결과 화면으로 이동).
    // 「취소」 클릭은 onClick 과 Radix onOpenChange(false) 로 두 번 들어오고, 「이탈」 뒤에도 onOpenChange(false) 가 이어지므로
    // 이미 닫힌 뒤의 호출은 wasOpen 으로 거른다.
    if (wasOpen) onStayRef.current?.();
  }, [setOpenState]);

  // 「취소」는 이 페이지에 남는 것이므로 leavingRef 를 건드리지 않는다(가드 유지).
  const handleConfirm = useCallback(() => {
    // (WD-1800) 창이 닫히는 동안 「이탈」을 한 번 더 누르면 갈 곳이 비어 뒤로 가기로 처리된다 — 처음 한 번만 받는다(onLeave 도 한 번, WD-1166).
    if (!openRef.current) return;
    const target = pending;
    setPending(null);
    setOpenState(false);
    onLeaveRef.current?.();
    if (target && 'action' in target) {
      // (WD-1800) 로그아웃·전환 — 진행하는 동안 모든 가드가 꺼지고, 끝나고도 화면에 남으면 다시 켜진다. 주소가 바뀌지 않아 leavingRef 는 쓰지 않는다.
      setTimeout(() => runConfirmedLeaveAction(target.action), 0);
      return;
    }
    // (WD-651) 이탈 확정 즉시 가드를 끈다(leavingRef 설명 참고). popstate 경로(history.back())여도 같다.
    // (WD-673) popstate 경로에서 history.back() 이 아무 일도 하지 않으면(되돌아갈 기록이 없는 드문 경우) 주소가 바뀌지 않아
    // settleLeaving 이 불리지 않는다 — 아래 else 분기가 제한 시간 안에 popstate 가 없으면 가드를 다시 켠다.
    // (WD-1160) 확인은 한 번이고 확정하면 다른 dirty 폼도 버려지므로, 같은 화면의 모든 가드를 함께 떠나는 중으로 돌린다.
    // 클릭·popstate 두 경로 모두 해당한다.
    leavingRef.current = true;
    const rearmAll = markAllGuardsLeaving(target?.to, () => {
      skipFocusRestoreRef.current = true;
    });
    if (target) {
      // 다이얼로그 닫힘 → 다음 tick에 navigate 호출 (애니메이션 충돌 방지)
      const { to, state } = target;
      setTimeout(() => navigate(to, { state }), 0);
    } else {
      // 갈 곳이 없는 경우 = popstate(뒤로/앞으로) 가로채기로 열린 다이얼로그.
      // 인터셉터가 이번 이동을 막아둔 상태이므로, 사용자가 "이탈"을 확정하면
      // 다음 popstate 1회는 가드를 우회하도록 표시한 뒤 실제 뒤로가기를 재실행한다.
      setTimeout(() => {
        pendingBackCleanupRef.current?.clear();
        const cancelBypass = bypassNextPopstateGuard();
        // (WD-673) 뒤로 가기가 실제로 일어났는지 popstate 한 번으로 확인한다. BACK_NOOP_REARM_MS 안에 오지 않으면
        // 아무 데도 가지 않은 것이므로 가드를 다시 켜고, 쓰이지 않은 우회 표시도 거둔다 — 남겨 두면 다음의 진짜 뒤로 가기가
        // 확인 없이 통과된다. popstate 가 오면(이동함) 기다림만 끝내고 재무장은 기존 settleLeaving 규칙에 맡긴다.
        // 다른 문서로 가는 뒤로 가기는 popstate 없이 문서가 바뀐다 — 그 문서가 늦게 떠 이 타이머가 먼저 돌아도, 새로고침 가드
        // (beforeunload)는 이미 가드가 꺼진 채 지나갔으므로 확인 창이 끼어들지 않는다.
        const finish = () => {
          window.clearTimeout(timer);
          window.removeEventListener('popstate', finish);
          pendingBackCleanupRef.current = null;
        };
        const timer = window.setTimeout(() => {
          finish();
          cancelBypass();
          leavingRef.current = false;
          // (WD-1160) 함께 끈 다른 가드도 다시 켠다.
          rearmAll();
        }, BACK_NOOP_REARM_MS);
        window.addEventListener('popstate', finish);
        // 새 확정이 앞선 대기를 치우는 clear 는 새 확정이 막 건 떠남 표시를 되돌리면 안 되므로 재무장하지 않는다.
        // 언마운트돼도 이 대기는 치우지 않는다(위 pendingBackCleanupRef 설명) — 타이머가 rearmAll 을 대신 부른다.
        pendingBackCleanupRef.current = {
          clear: () => {
            finish();
            cancelBypass();
          },
        };
        window.history.back();
      }, 0);
    }
  }, [navigate, pending, setOpenState]);

  // ESC 등 외부 dismiss는 취소로 처리
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) handleCancel();
    },
    [handleCancel],
  );

  const dialog = (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        restoreFocusRef={options?.restoreFocusRef}
        // 덮던 화면을 치운 「이탈」이면 살아남은 조상에 초점을 주지 않는다 — 새 화면 제목으로 옮길 수 있게(WD-1875)
        onCloseAutoFocus={(e) => {
          if (!skipFocusRestoreRef.current) return;
          skipFocusRestoreRef.current = false;
          e.preventDefault();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>저장하지 않은 변경사항</AlertDialogTitle>
          <AlertDialogDescription>
            저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={handleCancel}>취소</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirm}>이탈</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // (WD-662) 확인창이 지금 떠 있는가 — 동기 갱신되는 openRef 를 읽어, 렌더 사이(예: 저장 응답 시점)에도 정확하다.
  // 저장 후 어디로 갈지 같은 화면별 판단은 페이지가 이것과 onStay 로 직접 한다 (공용 훅은 일반 기능만 둔다).
  const isDialogOpen = useCallback(() => openRef.current, []);

  return { dialog, requestNavigate, isDialogOpen };
}

/**
 * dirty 상태를 외부로 보고하는 컴포넌트(예: SmtpSettingsTab)에서
 * 부모(SettingsPage)에 dirty 여부를 알릴 때 쓰는 시그니처.
 */
export type ReportDirty = (dirty: boolean) => void;


/**
 * 여러 자식의 dirty 상태를 합산하는 헬퍼 훅.
 * 각 자식이 makeReporter 로 받은 함수로 보고한 dirty 상태를 모아 OR-합으로 return.
 */
export function useDirtyAggregator() {
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  // 동일 key에 대해 동일 함수 참조를 유지하여 소비자의 보고 effect 가 매 렌더 재실행되는 것을 방지한다.
  const reportersRef = useRef<Record<string, ReportDirty>>({});

  const makeReporter = useCallback((key: string): ReportDirty => {
    const cached = reportersRef.current[key];
    if (cached) return cached;
    const reporter: ReportDirty = (dirty: boolean) => {
      setDirtyMap((prev) => {
        if ((prev[key] ?? false) === dirty) return prev;
        return { ...prev, [key]: dirty };
      });
    };
    reportersRef.current[key] = reporter;
    return reporter;
  }, []);

  const isAnyDirty = Object.values(dirtyMap).some(Boolean);
  return { isAnyDirty, makeReporter };
}
