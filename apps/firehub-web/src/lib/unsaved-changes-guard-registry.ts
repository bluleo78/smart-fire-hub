/**
 * unsaved-changes-guard-registry
 *
 * 이슈 #562: `useUnsavedChangesGuard`의 popstate(브라우저 뒤로/앞으로) 가드는
 * 페이지 컴포넌트의 `useEffect` 안에서 `window.addEventListener('popstate', ...)`로
 * 구현돼 있었다. 하지만 `BrowserRouter`(react-router-dom)도 앱 부팅 시점(레이아웃
 * 이펙트)에 자기 자신의 popstate 리스너를 이미 등록해두고, 이 리스너는 라우트가
 * 바뀌어도 절대 해제되지 않는다. 반면 페이지 훅의 리스너는 항상 그보다 한참 뒤(해당
 * 페이지가 마운트되는 시점)에 등록되므로, DOM 이벤트 디스패치 순서상 **항상** 라우터가
 * 먼저 반응해 페이지를 언마운트해버리고, 그 정리(cleanup)가 같은 디스패치 도중
 * 동기적으로 실행되어 훅의 리스너가 아예 호출되지 못한 채 스킵된다(DOM 스펙상 디스패치
 * 도중 제거된 리스너는 호출되지 않는다). 즉, "페이지 훅 안에서 popstate를 가로챈다"는
 * 접근 자체가 등록 순서상 구조적으로 라우터를 이길 수 없다.
 *
 * 해결: 라우터보다 먼저 등록되고 앱 생명주기 내내 유지되는 **단일 전역 리스너**를
 * `main.tsx`에서 `installPopstateGuardInterceptor()`로 1회 설치한다(React 트리
 * 구성보다 먼저 실행되므로 항상 라우터의 리스너보다 먼저 등록된다). 현재 마운트된
 * 페이지의 dirty 가드는 이 레지스트리에 자신을 등록해두고, 전역 리스너가 dirty를
 * 감지하면(화면이 남는 이동이라고 가드가 답하면 그대로 넘긴다, WD-1883) `event.stopImmediatePropagation()`으로 라우터(및 이후 모든 리스너)가
 * 이 popstate를 아예 보지 못하게 막은 뒤, 브라우저가 이미 옮겨버린 주소를
 * `pushState`로 원복하고 다이얼로그를 띄운다. 라우터가 이벤트를 못 봤으므로 페이지는
 * 언마운트되지 않고, URL과 렌더 화면이 어긋나는 일도 없다.
 */

/** 이 화면을 떠나는 동작(로그아웃·워크스페이스 전환). 요청과 하드 이동을 스스로 하고, 실패 안내도 스스로 한다. (WD-1800) */
export type LeaveAction = () => Promise<unknown>;

/** 현재 마운트된 페이지가 등록하는 가드 진입점 */
export interface ActiveGuardEntry {
  /** 현재 dirty 상태 여부(최신 값을 매번 조회) */
  isDirty: () => boolean;
  /** popstate로 이동하기 직전의 경로(pushState로 되돌릴 대상) */
  restorePath: () => string;
  /** 가로채기 성공 시 호출 — 다이얼로그 오픈 등 후속 처리 */
  onIntercepted: () => void;
  /** popstate 가 옮긴 주소가 이탈인지 (WD-1883). false 면 가로채지 않는다. 없으면 늘 가로챈다. */
  isLeavingPop?: (url: URL) => boolean;
  /**
   * 「떠나는 중」 표시를 쓰고 끈다 (WD-1160). true: 어느 가드에서 「이탈」이 확정돼 이 가드도 끈다 —
   * 다음 화면이 로딩되는 동안(WD-651 창) 남은 dirty 가드가 두 번째 확인·beforeunload 를 띄우지 않게 하기 위함이다.
   * false: 확정한 이동이 일어나지 않았을 때(WD-673) 가드를 다시 켠다.
   */
  setLeaving?: (leaving: boolean) => void;
  /**
   * 프로그램 이동(`navigate()` — AI 도구 호출 등)을 가로챈다 (WD-1776). `<a>` 클릭·popstate 를 거치지 않는 이동이라
   * 가드가 직접 물어야 한다. true: 가드가 맡아 확인 창이 열려 있다(호출자는 이동하지 않는다). false: 이탈이 아니다.
   */
  interceptNavigation?: (to: string, state?: unknown) => boolean;
  /** 이동 대신 실행할 동작을 맡는다 (WD-1800). true: 가드가 맡아 확인 창이 열려 있다. */
  interceptAction?: (action: LeaveAction) => boolean;
}

// 여러 가드가 동시에 마운트될 수 있다(WD-1142) — 단일 칸이면 나중 등록이 앞 가드를 덮어쓰고, 그 해제가 앞 가드까지 지워
// dirty 폼이 있어도 떠나기 확인이 사라진다. Set 이라 등록 순서가 유지된다.
const activeGuards = new Set<ActiveGuardEntry>();
// 사용자가 다이얼로그에서 "이탈"을 확정해 실제로 뒤로가기를 재실행할 때,
// 다음 popstate 1회는 dirty 여부와 무관하게 그냥 통과시키기 위한 1회성 플래그.
let bypassNextPop = false;
let installed = false;

/**
 * 현재 페이지의 dirty 가드를 등록한다. 여럿이 동시에 있을 수 있다(WD-1142). 언마운트 시 반환된 함수로 해제해야 한다.
 */
export function registerActiveGuard(entry: ActiveGuardEntry): () => void {
  activeGuards.add(entry);
  return () => {
    activeGuards.delete(entry);
  };
}

// E2E 빌드 전용 시험 훅 (WD-1174 리뷰 후속) — 실제 화면은 페이지당 가드가 하나라 「다른 등록 가드가 dirty」인 상황을
// 브라우저 시험에서 만들 수 없다. 번들된 모듈을 시험에서 불러올 수 없으므로(preview 모드) 등록 함수만 window 에 노출한다.
// E2E 빌드에서만 켠다 — 평소 개발 세션·운영 빌드에는 남기지 않는다(운영·일반 dev 는 __E2E__ 가 false 라 이 블록이 빠진다, vite.config.ts).
if (__E2E__ && typeof window !== 'undefined') {
  (window as unknown as { __unsavedGuardRegistry?: { registerActiveGuard: typeof registerActiveGuard } }).__unsavedGuardRegistry = {
    registerActiveGuard,
  };
}

/**
 * 이동 한 번에 확인을 물을 가드 하나를 고른다 (WD-1160).
 * 정책: dirty 가드가 여럿이어도 확인은 한 번, 가장 나중에 등록된(Set 뒤쪽) dirty 가드가 묻는다.
 * 「이탈」을 확정하면 이동하므로 다른 dirty 폼도 함께 버려진다(markAllGuardsLeaving 으로 모두 떠남 처리한다).
 * popstate 인터셉터와 훅의 click 캡처가 같은 규칙을 쓰도록 여기 한 곳에 둔다.
 *
 * 훅은 마운트당 한 번만 등록하므로 등록 순서 = 이펙트 실행 순서다.
 * - 마운트 시점이 다른 가드끼리는 마운트 순서다.
 * - React 는 이펙트를 자식부터 돌려, 같은 커밋에 부모·자식이 함께 마운트되면 부모가 나중에 등록돼 부모가 묻는다.
 *   (확정하면 모두 버려지므로 무방하고, 실제 호출처는 페이지당 하나라 중첩은 없다.)
 *
 * 고를 가드가 없으면 undefined(가로채지 않음).
 */
export function pickInterceptingGuard(): ActiveGuardEntry | undefined {
  return [...activeGuards].reverse().find((g) => g.isDirty());
}

/**
 * 프로그램 이동을 지금의 가드에게 넘긴다 (WD-1776). click·popstate 와 같은 규칙(pickInterceptingGuard)으로 하나를 고른다.
 * true: 확인 창이 열려 있으니 이동하지 않는다. false: 막을 가드가 없거나 이탈이 아니니 호출자가 이동한다.
 */
export function interceptGuardedNavigation(to: string, state?: unknown): boolean {
  return pickInterceptingGuard()?.interceptNavigation?.(to, state) ?? false;
}

// (WD-1800) 진행 중인 이탈 동작들. 값은 사용자가 「이탈」을 확정했는지다 — 물을 것이 없어 바로 시작한 동작은 false (WD-1821).
// 겹칠 수 있어(느린 전환 중에 로그아웃) 하나로 묶지 않는다 — 먼저 실패한 전환이 로그아웃의 이동 앞에서 가드를 켜면 안 된다.
const runningLeaveActions = new Map<object, boolean>();

/**
 * (WD-1800) 이탈 동작이 끝난 뒤 가드를 다시 켜기까지 기다리는 시간(ms).
 * 성공은 물론 거절(세션 만료·비밀번호 변경 필요)도 이미 하드 이동을 걸었을 수 있어, 그 이동의 beforeunload 가 지나가게 둔다.
 * 그 뒤에도 문서가 살아 있으면(전환 거부, 이동 중지, 뒤로 가기 복원) 화면에 남은 것이다.
 */
export const LEAVE_ACTION_SETTLE_MS = 1000;

/**
 * 막을 폼 가드나 동작을 맡는 차단 조건이 있으면 확인 창에 맡기고, 없으면 바로 실행한다(거절은 삼킨다 — 안내는 동작의 몫). (WD-1800·WD-1821)
 * 폼 가드를 먼저 봐 확인 창은 하나만 뜬다. 이미 「이탈」을 확정한 동작이 진행 중이면 같은 이탈이라 묻지 않는다.
 */
export function runGuardedAction(action: LeaveAction): void {
  const confirmed = isLeaveActionConfirmed();
  if (!confirmed) {
    if (pickInterceptingGuard()?.interceptAction?.(action)) return;
    for (const [isBlocking, interceptAction] of leaveBlockers) {
      if (interceptAction && isBlocking() && interceptAction(action)) return;
    }
  }
  startLeaveAction(action, confirmed);
}

/**
 * 「이탈」 확정 뒤 가드가 부른다 (WD-1800). 끝나고 LEAVE_ACTION_SETTLE_MS 까지 isLeaveActionConfirmed() 는 true 다.
 * 모든 가드가 이 값을 보므로 가드마다 끄고 켤 것이 없다 — 그때도 이 화면이 남아 있으면 저절로 다시 막는다(성공·거절·동기 throw 모두).
 */
export function runConfirmedLeaveAction(action: LeaveAction): void {
  startLeaveAction(action, true);
}

function startLeaveAction(action: LeaveAction, confirmed: boolean): void {
  const token = {};
  runningLeaveActions.set(token, confirmed);
  const settle = () => void setTimeout(() => runningLeaveActions.delete(token), LEAVE_ACTION_SETTLE_MS);
  void (async () => action())().then(settle, settle);
}

/** 「이탈」을 확정한 동작이 진행 중인지 (WD-1800) — 앱 안 이동·다른 동작도 다시 묻지 않는다. */
export function isLeaveActionConfirmed(): boolean {
  return [...runningLeaveActions.values()].some(Boolean);
}

/**
 * 이탈 동작이 진행 중인지 — 묻지 않고 바로 시작한 것도 든다 (WD-1821). 브라우저 확인(beforeunload)은 이 값으로 끈다:
 * 요청을 기다리는 동안 폼을 고치거나 답변이 시작돼도 세션이 바뀐 뒤에 묻지 않게 한다. 앱 안 이동은 사용자가 버리기로 한 적이 없어 계속 묻는다.
 */
export function isLeaveActionRunning(): boolean {
  return runningLeaveActions.size > 0;
}

// (WD-1786) 「이탈」 확정을 듣는 곳 — 가드(폼) 밖에서 화면 배치를 바꿔야 하는 레이아웃이 구독한다.
type LeaveConfirmedListener = (to?: string) => boolean | void;
const leaveConfirmedListeners = new Set<LeaveConfirmedListener>();

/**
 * 「이탈」 확정을 구독한다 (WD-1786). markAllGuardsLeaving 마다 한 번 불리고, 되돌림(rearm)에는 불리지 않는다.
 * to 는 확정한 목적지다 — 뒤로 가기처럼 모르면 undefined (WD-1875).
 * true 를 돌려주면 「연 요소가 있던 화면을 치웠으니 확인 창이 초점을 되돌리지 말라」는 뜻이다 (WD-1875).
 * 확인 창을 띄운 때·「취소」한 때에는 불리지 않으므로, 구독자는 「정말 떠난다」가 정해진 뒤에만 움직인다. 반환 함수로 해제한다.
 */
export function subscribeLeaveConfirmed(listener: LeaveConfirmedListener): () => void {
  leaveConfirmedListeners.add(listener);
  return () => {
    leaveConfirmedListeners.delete(listener);
  };
}

// (WD-1160) 떠남 표시를 건 차례 번호 — 되돌림 함수가 자기보다 새 확정이 없을 때만 동작하도록 구분한다.
let leavingSeq = 0;

/**
 * 「이탈」 확정 시 등록된 모든 가드를 떠나는 중으로 돌린다 (WD-1160) — 확인 한 번이 다른 dirty 폼도 버리는 정책과
 * 코드를 맞춘다. 안 그러면 다음 화면 로딩 중(WD-651 창) 다른 dirty 가드가 살아 있어 Back 이 두 번째 확인을 띄우고,
 * 강제 새로고침에 beforeunload 가 뜨며 hasActiveLeaveGuard() 도 true 로 남는다.
 * 확정한 이동이 일어나지 않았을 때(WD-673) 부르라고 모든 가드를 다시 켜는 함수를 돌려준다.
 * 이후 재무장은 각 가드의 기존 규칙(location 정착·폼이 깨끗해짐)이 맡는다.
 * onSkipFocusRestore 는 구독자가 확인 창의 초점 복귀를 막으라고 하면 불린다 (WD-1875).
 */
export function markAllGuardsLeaving(to?: string, onSkipFocusRestore?: () => void): () => void {
  const marked = [...activeGuards];
  for (const g of marked) g.setLeaving?.(true);
  const seq = ++leavingSeq;
  // (WD-1786) 가드 표시를 마친 뒤 알린다 — 구독자가 화면을 바꿔도 남은 가드가 다시 묻지 않는다.
  for (const listener of leaveConfirmedListeners) {
    if (listener(to)) onSkipFocusRestore?.();
  }
  return () => {
    // 그 뒤 새 「이탈」 확정(더 큰 번호)이 있었으면 이 되돌림은 오래된 것이다 — 언마운트된 가드의 대기 타이머가 늦게 돌아
    // 다른 가드가 방금 건 떠남 표시를 다시 끄면(두 번째 확인·beforeunload) 안 되므로 아무것도 하지 않는다. (bypassSeq 와 같은 방식)
    if (leavingSeq !== seq) return;
    for (const g of marked) g.setLeaving?.(false);
  };
}

/**
 * 떠나기를 막는 다중 진입점 집합 (WD-1122).
 * activeGuards 는 페이지 가드 집합이고 이것은 그와 따로 사는 차단 조건이다. 스트리밍·업로드 중 beforeunload 만 거는
 * 곳(useAIChat)처럼 페이지 가드와 따로 사는 차단 조건은 여기에 함수로 등록한다 — 여러 개가 동시에 있어도 된다.
 */
const leaveBlockers = new Map<() => boolean, ((action: LeaveAction) => boolean) | undefined>();

/**
 * 떠나기를 막는 조건을 등록한다 (WD-1122). isBlocking 은 호출 시점의 최신 값을 돌려줘야 한다.
 * 반환 함수로 해제한다(같은 함수를 두 번 등록해도 Map 키라 하나로 취급되니, 호출마다 새 함수를 넘긴다).
 * interceptAction 을 주면 막고 있는 동안의 로그아웃·전환을 맡는다 — true: 확인 창이 맡아 열려 있다. (WD-1821)
 *
 * <p>규칙: `beforeunload` 리스너를 직접 거는 모든 곳은 같은 조건을 이 함수(또는 useUnsavedChangesGuard 의 registerActiveGuard)로도
 * 등록해야 한다. 안 그러면 client.ts 의 만료·사용자 바뀜 이동이 그 확인 창을 모른 채 같은 화면의 배경 요청마다 이동을 되풀이해
 * 확인 창을 계속 띄운다. 이 규칙은 `leave-blocker-rule.test.ts` 가 소스를 훑어 지킨다(WD-1122).
 */
export function registerLeaveBlocker(
  isBlocking: () => boolean,
  interceptAction?: (action: LeaveAction) => boolean,
): () => void {
  leaveBlockers.set(isBlocking, interceptAction);
  return () => {
    leaveBlockers.delete(isBlocking);
  };
}

/**
 * 떠나기 확인이 걸릴 수 있는 상태인지 (WD-1122) — 페이지 dirty 가드 또는 등록된 차단 조건 중 하나라도 참이면 true.
 * client.ts 의 만료 표식이 같은 화면의 배경 요청에 로그인 이동(=beforeunload 확인 창)을 되풀이할지 가르는 데 쓴다.
 */
export function hasActiveLeaveGuard(): boolean {
  // 이탈 동작이 진행 중이면 어떤 조건도 브라우저 확인을 띄우지 않는다 (WD-1800·WD-1821)
  if (isLeaveActionRunning()) return false;
  // 페이지 가드가 등록됐고 dirty 인지(WD-1122)
  if ([...activeGuards].some((g) => g.isDirty())) return true;
  for (const isBlocking of leaveBlockers.keys()) {
    if (isBlocking()) return true;
  }
  return false;
}

// (WD-673) 우회 표시를 건 차례 번호 — 취소 함수가 자기가 건 표시일 때만 지우도록 구분한다.
let bypassSeq = 0;

/**
 * 다이얼로그의 "이탈" 확정 후 재시도하는 뒤로가기 1회는 가드를 우회하도록 표시한다.
 * (WD-673) 그 뒤로가기가 아무 데도 가지 않으면(되돌아갈 기록이 없는 드문 경우) popstate 가 오지 않아 표시가 남고,
 * 나중에 사용자가 dirty 상태에서 누른 진짜 뒤로가기가 확인 없이 통과된다. 그래서 표시를 거두는 취소 함수를 돌려준다 —
 * 아직 이 호출의 표시가 소비되지 않았을 때만 지우고, 이미 소비됐거나 그 뒤 새 표시가 걸렸으면 아무것도 하지 않는다.
 */
export function bypassNextPopstateGuard(): () => void {
  bypassNextPop = true;
  const seq = ++bypassSeq;
  return () => {
    if (bypassSeq === seq) bypassNextPop = false;
  };
}

/**
 * E2E 앱 이어 쓰기 전용(WD-1431) — 앞 테스트가 남긴 우회 표시·가드·차단 조건·「이탈」 구독(WD-1786)을 비운다.
 * installed 와 popstate 리스너는 그대로 둔다 — 문서당 한 번, BrowserRouter 보다 먼저 등록돼야 하므로 다시 설치하지 않는다.
 */
export function resetGuardRegistryForTest(): void {
  bypassNextPop = false;
  runningLeaveActions.clear();
  activeGuards.clear();
  leaveBlockers.clear();
  leaveConfirmedListeners.clear();
}

/**
 * 전역 popstate 인터셉터를 설치한다. 앱 부팅 시(React 렌더 이전) 1회만 호출해야
 * `BrowserRouter`가 자신의 리스너를 등록하기 전에 우리 리스너가 먼저 등록되도록
 * 보장할 수 있다. 여러 번 호출해도 안전하다(idempotent).
 */
export function installPopstateGuardInterceptor(): void {
  if (installed) return;
  installed = true;

  window.addEventListener('popstate', (event) => {
    if (bypassNextPop) {
      bypassNextPop = false;
      return;
    }
    // dirty 인 가드 중 나중에 등록된 것 하나만 쓴다(WD-1142·WD-1160, pickInterceptingGuard 참고). 없으면 가로채지 않는다.
    const guard = pickInterceptingGuard();
    if (!guard) return;
    // popstate 때 주소는 이미 갈 곳이다 — 화면이 남는 이동이면 라우터에 그대로 넘긴다 (WD-1883).
    if (guard.isLeavingPop?.(new URL(window.location.href)) === false) return;

    // 라우터를 포함한 이후 모든 popstate 리스너가 이 이벤트를 아예 보지 못하게 막는다.
    // → 라우터의 location이 갱신되지 않으므로 현재 페이지가 언마운트되지 않는다.
    event.stopImmediatePropagation();

    // 브라우저는 이미 실제 히스토리 이동을 완료한 상태(popstate는 취소 불가능)이므로,
    // 주소창만 원래 경로로 되돌린다. 라우터는 이 pushState를 모르지만 애초에 이 popstate를
    // 못 봤으므로 라우터 내부 location 상태와도 어긋나지 않는다.
    window.history.pushState(null, '', guard.restorePath());
    guard.onIntercepted();
  });
}
