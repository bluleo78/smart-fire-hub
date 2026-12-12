import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import './index.css'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { toast } from 'sonner'

import App from './App.tsx'
import { isEmptyResponseError, isForbiddenError, isTooManyRequestsError, isUnauthorizedError, isUserSwitchedError, ListLimitExceededError } from './lib/api-error'
import { installScrollbarAutoHide } from './lib/scrollbar-autohide'
import { installPopstateGuardInterceptor } from './lib/unsaved-changes-guard-registry'

// 스크롤 중 스크롤바 강조. React 트리와 무관한 document 레벨 부수효과이므로 부트 시 1회만 설치한다
// (AppLayout 안에 두면 로그인/회원가입 등 레이아웃 밖 화면이 빠지고, StrictMode 이중 마운트도 겪는다).
installScrollbarAutoHide();

// 이슈 #562: useUnsavedChangesGuard의 popstate(브라우저 뒤로/앞으로) 가로채기는 반드시
// BrowserRouter가 자신의 popstate 리스너를 등록하기 전에 먼저 설치돼야 한다(등록 순서가
// 이벤트 디스패치 순서를 결정하므로). React 트리 렌더보다 먼저, 앱 부팅 시 1회 설치한다.
installPopstateGuardInterceptor();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 권한 부족(403)은 다시 시도해도 같다 — 재시도 없이 바로 권한 안내를 보이게 한다 (WD-122·WD-126).
      // 요청이 너무 많음(429, 동시 실행 상한)도 곧바로 다시 하면 같은 상한에 걸리고 부하만 더한다 — 재시도 없이 화면 안내로 넘긴다(WD-686).
      // 성공 응답인데 본문이 없음(WD-693)도 곧바로 다시 받아도 같기 쉬워 재시도 없이 화면 안내(「다시 시도」)로 넘긴다.
      // 인증 만료 401 도 다시 시도하지 않는다 (WD-1082) — 인터셉터는 401 을 받으면 refresh 로 한 번 갱신해
      // 원래 요청을 스스로 다시 보내므로, 조회에 401 이 도달한 것은 refresh 까지 실패했거나(세션 만료)
      // 갱신 뒤 재발송도 401 이거나 테넌트 강등이라 첫 401 을 그대로 reject 한 경우다. 셋 다 재시도해도
      // 결과가 같다. 재시도는 1초 뒤 다시 401 → refresh 401 을 만들어 만료 이동을 한 번 더 일으키고,
      // 떠나기 확인을 취소한 사용자에게 확인 창을 다시 띄웠다.
      // 다른 사용자 전환(UserSwitchedError, 그것을 감싼 TokenRefreshError)도 재시도하지 않는다 (WD-1122) —
      // 이미 홈으로 하드 이동 중이고, 재시도는 같은 거절만 되풀이하며 이동을 한 번 더 건다.
      // 목록 상한 초과(ListLimitExceededError)도 다시 읽으면 같은 상한까지 쪽을 또 읽을 뿐이라 재시도하지 않는다 (WD-1321).
      // 그 밖은 1회 재시도.
      retry: (failureCount, error) =>
        !(error instanceof ListLimitExceededError) &&
        !isForbiddenError(error) &&
        !isTooManyRequestsError(error) &&
        !isEmptyResponseError(error) &&
        !isUnauthorizedError(error) &&
        !isUserSwitchedError(error) &&
        failureCount < 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

/** 앱 트리 — 처음 띄울 때와 E2E 의 다시 띄우기(아래)가 같은 트리를 쓴다. */
const appTree = (
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>
)

const rootElement = document.getElementById('root')!
let root = createRoot(rootElement)
root.render(appTree)

// E2E 전용 — 페이지를 새로 열지 않고 React 앱만 처음부터 다시 띄운다(WD-1431, 원본 WP df37ba913·d6bce8ee6·0b5cf2647).
// 테스트마다 page.goto 로 문서를 새로 열면 번들 해석·첫 렌더 비용이 드니, 같은 워커의 다음 테스트는 문서를 두고 트리만 내렸다 올린다.
// `__E2E__` 로 막아 운영 번들에서는 이 블록과 리셋 모듈 청크가 통째로 빠진다(import.meta.env.PROD 는 preview E2E 번들도 true 라 쓸 수 없다).
// E2E fixture 가 init script 로 __E2E_REUSE_APP__ 를 켤 때만 생긴다.
// installScrollbarAutoHide·installPopstateGuardInterceptor 는 문서당 한 번(BrowserRouter 보다 먼저)이라 다시 부르지 않는다.
if (__E2E__ && window.__E2E_REUSE_APP__) {
  // 시트·뷰어는 닫힐 때 자기 히스토리 항목을 history.go(-1)(비동기)로 걷는다 — 언마운트 정리나 그 뒤 타이머가 부르면
  // 다시 띄우기의 replaceState 뒤에 popstate 가 도착해 새 테스트를 앞 테스트의 주소로 되돌린다. 주소를 통째로 바꾸므로
  // 걷을 항목도 없다 — 내리기부터 주소 바꾸기까지는 이동을 막는다.
  const { go, back } = window.history
  let mounted = true
  // 앞 테스트가 끝날 때 fixture 가 먼저 부른다 — 언마운트 정리가 보내는 요청이 앞 테스트의 목에 닿게 다음 테스트가 라우트를 깔기 전에 내린다.
  // 다시 띄우기에서 다시 불러도 한 번만 내린다.
  window.__e2eUnmount = () => {
    if (!mounted) return
    mounted = false
    window.history.go = () => {}
    window.history.back = () => {}
    // 고정 id 토스트(sonner)가 다음 테스트로 남지 않게 내리기 전에 닫는다.
    toast.dismiss()
    root.unmount()
  }
  // 다시 띄웠으면 true, #root 가 문서에서 떨어졌으면(앞 테스트가 setContent·document.write 로 문서를 덮음, 원본 WP-1516) 손대지 않고
  // false — fixture 가 문서를 실제로 새로 연다.
  window.__e2eRemount = async (path, storage) => {
    if (!rootElement.isConnected) return false
    window.__e2eUnmount!()
    // 리셋이 도중에 던져도 history.go/back 을 막힌 채 두지 않는다 — 던진 오류는 그대로 내보내 fixture 가 이번 테스트를
    // 더럽힘으로 표시하고 문서를 실제로 새로 열게 한다(false 는 「문서 덮음 — 컨텍스트는 둔다」라 쓰지 않는다, WD-1431).
    try {
      const { resetAppStateForE2E } = await import('./lib/e2e-reuse')
      await resetAppStateForE2E(queryClient)
      // storage 가 있으면 새 테스트의 시작이다 — 저장소를 비우고 시작 값을 넣는다. null 이면 같은 테스트 안의 다시 열기(새로고침과 같다)라 둔다.
      if (storage) {
        window.localStorage.clear()
        window.sessionStorage.clear()
        for (const [key, value] of Object.entries(storage.local)) window.localStorage.setItem(key, value)
        for (const [key, value] of Object.entries(storage.session)) window.sessionStorage.setItem(key, value)
      }
      // 모달·스크롤 잠금이 body·html 에 남긴 흔적을 지운다(언마운트 정리가 비동기로 늦게 도는 경우 대비).
      document.body.removeAttribute('style')
      document.body.removeAttribute('data-scroll-locked')
      const html = document.documentElement
      html.removeAttribute('style')
      for (const attr of Array.from(html.attributes)) if (attr.name.startsWith('data-')) html.removeAttribute(attr.name)
      for (const el of Array.from(document.body.children)) if (el !== rootElement && el.tagName !== 'SCRIPT') el.remove()
      window.history.replaceState(null, '', path)
    } finally {
      window.history.go = go
      window.history.back = back
    }
    window.scrollTo(0, 0)
    root = createRoot(rootElement)
    root.render(appTree)
    mounted = true
    return true
  }
}
