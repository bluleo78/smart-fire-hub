"use client"

import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { useDialogFocusRestore } from "@/components/ui/use-dialog-focus-restore"
import { ModalBackdropInert } from "@/components/ui/use-modal-backdrop-inert"
import { keepOpenOnImeEscape } from "@/hooks/useOverlayEscape"
import { scrollportRange } from "@/lib/scroll-into-view-nearest"
import { cn } from "@/lib/utils"

/**
 * WD-1388 리뷰 후속: Root 의 modal 값을 Content 로 넘기는 컨텍스트.
 * aria-modal 을 Root modal 과 묶어, 비모달(modal={false}) 대화상자에 aria-modal="true" 가 붙지 않게 한다
 * (호출처 주석 약속에 기대지 않고, CommandDialog 처럼 안쪽 Content 에 값을 넘길 길이 없는 래퍼도 따라오게).
 */
const DialogModalContext = React.createContext(true)

function Dialog({
  modal = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return (
    <DialogModalContext.Provider value={modal}>
      <DialogPrimitive.Root data-slot="dialog" modal={modal} {...props} />
    </DialogModalContext.Provider>
  )
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50 duration-200",
        className
      )}
      {...props}
    />
  )
}

// 초점 보정(WD-1120)이 공유하는 선택자 — 클래스 문자열(Tailwind 스캐너가 리터럴로 읽어야 함)과는 별개로 DOM 조회용만 상수로 둔다.
/** Content 의 직계 첫 자식 헤더(sticky 로 고정되는 그 헤더). */
const HEADER_SELECTOR = ":scope > [data-slot=dialog-header]:first-child"
/** 닫기 X 버튼. */
const CLOSE_SELECTOR = "[data-slot=dialog-close]"
/** 고정 헤더 아래로 초점 요소를 되돌릴 때 더하는 여유(px). */
const FOCUS_SCROLL_MARGIN_PX = 8

/**
 * el 의 박스가 container 의 스크롤포트(테두리·스크롤바 제외) 세로 범위와 겹치지 않으면 true — 화면 밖(스크롤해야 보이는 자리)이라는 뜻이다.
 * 기준은 scrollIntoViewNearest 와 같은 scrollportRange 를 쓴다. 가로는 보지 않는다: 대화상자 안의 가로 이탈은 이번 문제(첫 탭 대상이 폴드 아래)와 무관하다.
 */
function isOutsideScrollport(el: Element, container: HTMLElement): boolean {
  const a = el.getBoundingClientRect()
  const { start, end } = scrollportRange(container, "y")
  return a.bottom <= start || a.top >= end
}

/** Content 가 실제로 세로 스크롤하는지 — 스크롤이 없으면 초점 요소가 영역 밖에 있을 수 없어 보정할 일이 없다. */
function isScrollable(el: HTMLElement): boolean {
  return el.scrollHeight > el.clientHeight
}

/**
 * target 이 Content 안쪽 스크롤 영역(target 과 content 사이 — 둘 다 제외 — 의 가장 가까운 세로 스크롤 조상)에 잘려 그 영역 밖 자리에 있으면 true.
 * overflow-y 가 auto·scroll·overlay 이고 실제로 넘치는 것만 스크롤 영역으로 센다(overflow-hidden 은 사용자가 스크롤할 수 없어 세지 않는다 — useWindowedRows 의 판정과 같다).
 * target 자신은 세지 않는다 — 스크롤 영역 자체(예: Metadata 상자, tabIndex 0)에 초점이 가면 그 상자의 위치는 Content 스크롤이 정하므로 보정 대상이다.
 */
function isClippedByInnerScroller(target: HTMLElement, content: HTMLElement): boolean {
  for (let el = target.parentElement; el && el !== content; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el)
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && isScrollable(el)) {
      return isOutsideScrollport(target, el)
    }
  }
  return false
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onFocusCapture,
  onKeyDown,
  onEscapeKeyDown,
  restoreFocusRef,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  /** 트리거가 닫힘과 함께 사라지는 경우 포커스를 대신 받을 요소 (이슈 #328). */
  restoreFocusRef?: React.RefObject<HTMLElement | null>
}) {
  // 닫을 때 포커스를 트리거로 되돌린다 — 제어형(Trigger 없는) 다이얼로그에서 <body> 유실 방지.
  const focusRestore = useDialogFocusRestore({
    onOpenAutoFocus,
    onCloseAutoFocus,
    restoreFocusRef,
  })
  // WD-1388: Root 가 비모달이면 aria-modal 을 달지 않는다.
  const modal = React.useContext(DialogModalContext)

  // WD-1120: 열 때 Radix 의 focusFirst 는 첫 탭 대상에 preventScroll 로 초점을 준다.
  // 첫 탭 대상이 긴 본문 아래(폴드 밖)에 있으면 스크롤 없이 초점만 화면 밖에 머물러 키보드 사용자가 현재 위치를 잃는다.
  // 그래서 훅(트리거 캡처·소비자 handler)을 먼저 돌린 뒤, 다음 프레임에 초점이 화면 밖이면 대화상자 자체로 옮긴다
  // (대화상자는 tabIndex -1 이라 초점을 받을 수 있고, preventScroll 로 스크롤은 건드리지 않는다).
  // Content 가 스크롤하지 않으면 초점 요소가 영역 밖일 수 없으므로(전부 보인다) 보정할 일이 없다 — 그 확인(scrollHeight)도 rAF 안에서 한다.
  // 클릭 처리 안에서 읽으면 강제 레이아웃이 일어나므로 동기로 읽지 않는다(WD-1593, 4x 장기 작업).
  // 내부 autoFocus 창(#337)은 onOpenAutoFocus 가 오지 않아 이 보정을 타지 않는다 — 기존 동작 그대로다.
  // (focusRestore 가 매 렌더 새 객체라 useCallback 은 효과가 없어 일반 함수로 둔다.)
  const handleOpenAutoFocus = (event: Event) => {
    focusRestore.onOpenAutoFocus(event)
    // 소비자가 초점 목적지를 직접 정했으면 존중한다.
    if (event.defaultPrevented) return
    // currentTarget 은 dispatch 가 끝나면 null 이 되므로 동기적으로 잡아 둔다.
    const content =
      event.currentTarget instanceof HTMLElement
        ? event.currentTarget
        : event.target instanceof HTMLElement
          ? event.target
          : null
    if (!content) return
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (!content.isConnected || !active || active === content || !content.contains(active)) return
      if (!isScrollable(content)) return
      if (isOutsideScrollport(active, content)) content.focus({ preventScroll: true })
    })
  }

  // WD-1120: 고정(sticky) 헤더는 불투명이라, 아래로 스크롤한 뒤 Shift+Tab 으로 위쪽 입력칸에 초점이 가면
  // 브라우저가 그 칸을 스크롤포트 맨 위에 맞추는데 거기에 헤더가 있어 초점 요소가 가려진다(WCAG 2.4.11).
  // 헤더 높이는 대화상자마다 달라 고정 scroll-padding 으로 못 맞추므로, 초점이 들어온 뒤 실제 겹침을 재서 그만큼(+여유) 위로 되돌린다.
  // 브라우저의 초점 스크롤이 이 이벤트 뒤에 일어날 수 있어 다음 프레임에 잰다.
  // 헤더 자신(과 그 안 요소)·닫기 X 는 가려지지 않으므로 프레임을 예약하기 전에 동기로 걸러 낸다. 스크롤이 없으면 가려질 일도 없는데, 그 확인(scrollHeight)은 rAF 안에서 한다 —
  // 초점 이벤트 처리 안의 강제 레이아웃을 없앤다(WD-1593, 4x 장기 작업).
  // 안쪽 스크롤 영역에 잘려 안 보이는 요소는 보정하지 않는다 — 그 요소의 자리는 안쪽 영역의 스크롤이 정하므로, 헤더와 겹쳐 보여도 바깥을 움직이면 엉뚱하게 튄다(WD-1120 리뷰 후속).
  // 안쪽 영역 안에서 보이는 요소는 그대로 보정한다 — 안쪽 영역 윗부분이 헤더 밑에 깔리면 그 요소도 가려지기 때문이다.
  const handleFocusCapture = (event: React.FocusEvent<HTMLDivElement>) => {
    onFocusCapture?.(event)
    const content = event.currentTarget
    const target = event.target
    if (!(target instanceof HTMLElement) || target === content) return
    if (target.closest(CLOSE_SELECTOR)) return
    const header = content.querySelector<HTMLElement>(HEADER_SELECTOR)
    if (!header || header.contains(target)) return
    requestAnimationFrame(() => {
      if (!content.isConnected || !content.contains(target) || !isScrollable(content) || getComputedStyle(header).position !== "sticky") return
      const overlap = header.getBoundingClientRect().bottom - target.getBoundingClientRect().top
      // 조상 훑기(getComputedStyle)는 겹칠 때만 — 대부분의 초점 이동은 겹치지 않는다.
      if (overlap > 0 && !isClippedByInnerScroller(target, content)) content.scrollTop -= overlap + FOCUS_SCROLL_MARGIN_PX
    })
  }

  // WD-1120: 열 때 보정으로 초점이 Content 자체에 있으면 Shift+Tab 이 움직이지 않는다(Radix FocusScope 는 첫/끝 탭 대상에서만 순환).
  // 그래서 이 경우만 직접 가로채 Content 안 닫기 X 로 보낸다(탭 순서상 마지막 요소). 호출처 onKeyDown 은 먼저 부른다.
  // 닫기 X 가 없으면(showCloseButton=false) 건드리지 않고 브라우저·FocusScope 기본 동작에 맡긴다.
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    const content = event.currentTarget
    if (event.key !== "Tab" || !event.shiftKey || document.activeElement !== content) return
    const close = content.querySelector<HTMLElement>(CLOSE_SELECTOR)
    if (!close) return
    event.preventDefault()
    close.focus()
  }

  // WD-1767: 한글 조합을 취소하는 Escape 에는 닫지 않는다. Radix 가 document 캡처에서 닫아 입력 쪽에서는 막을 수 없고,
  // 여기서 막으면 이 컴포넌트를 쓰는 60여 개 창이 한 번에 해결된다. 호출처 처리기는 조합 여부와 관계없이 먼저 부른다.
  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    onEscapeKeyDown?.(event)
    keepOpenOnImeEscape(event)
  }

  return (
    <DialogPortal data-slot="dialog-portal">
      {/* WD-1387: 본문 안 aria-live 영역 때문에 Radix aria-hidden 이 main 을 못 숨기는 경우를 inert 로 보강한다(열린 동안만 마운트). */}
      <ModalBackdropInert />
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        // WD-1388: ARIA APG Dialog 패턴은 모달에 aria-modal="true" 를 요구하는데 Radix Content 는 달지 않는다(배경은 hideOthers 로만 숨김).
        // Root 의 modal 값(DialogModalContext)을 따른다 — 비모달이면 달지 않는다. {...props} 앞에 둬 호출처가 덮어쓸 수 있다.
        // 대화상자 밖으로 포털되는 Select 목록·토스트 영역은 Chromium 접근성 트리에서 그대로 보인다(라이브 확인, PR #1930).
        aria-modal={modal ? "true" : undefined}
        {...focusRestore}
        onOpenAutoFocus={handleOpenAutoFocus}
        onFocusCapture={handleFocusCapture}
        onKeyDown={handleKeyDown}
        onEscapeKeyDown={handleEscapeKeyDown}
        // grid-cols-[minmax(0,1fr)] wrap-break-word: 긴 이름이 창을 넓히지 않게 하는 AlertDialogContent 와 같은 처리 — 근거·감수한 점은 alert-dialog.tsx 주석 (WD-632, WD-648)
        // 일반 Dialog 에서 break-word 상속은 예전과 다른 새 동작이다(WD-660): 기존 pre-wrap 블록은 일부러 감기게 만든 것이고(break-words·break-all·wrapLongLines), whitespace-pre 블록은 영향이 없다.
        // WD-1110: 높이 제한 + 세로 스크롤 — 내용이 길면 대화상자가 뷰포트를 벗어나 제목·닫기 버튼이 화면 밖이 되고, Radix 가 <body> 에 overflow: hidden 을 걸어 문서 스크롤도 막힌다.
        // overflow-y-auto 는 CSS 규칙상 가로 축도 auto 로 계산돼, 가로로 넘치는 내용이 생겨도 상자 밖으로 새지 않고 상자 안에서 가로 스크롤한다.
        // grid → flex-col 로 자식에 flex-shrink 가 생겼다 — 직계 자식 중 overflow 를 가진 요소(스크롤 영역)는 대화상자가 max-h 에 닿으면 스크롤 대신 먼저 찌그러진다. 호출처 감사 결과 InlineChartWidget 의 SQL 보기 영역만 해당했는데, 그곳은 WD-1140 이 스스로 flex-col + 안쪽 flex-1·min-h-24·max-h-[60dvh] 로 낮은 화면에서 줄어들며 안쪽 스크롤하게 정해 shrink-0 을 두지 않는다(일괄 [&>*]:shrink-0 은 flex-col·flex-1 호출처의 안쪽 스크롤을 깨 쓰지 않는다).
        // 폭 방어(WD-632·648): 교차축은 stretch 라 grid-cols-[minmax(0,1fr)] 없이도 자식이 상자보다 넓어지지 않는다 — E2E 가 scrollWidth 로 확인한다.
        // WD-1120: 스크롤하는 동안에도 제목(후손 dialog-header)과 닫기 X 가 화면에 고정되도록 grid → flex-col 로 바꾸고 둘을 sticky 로 둔다.
        //  - flex-col 이어야 닫기 X 앵커(h-0 + 음수 마진)가 레이아웃을 밀지 않고 order-first 로 맨 위에 놓인다(grid 는 암묵 행이 생겨 안 맞는다).
        //  - 헤더는 top-0(sticky 기준은 패딩 안쪽이라 원래 자리 = 위 패딩 24px 아래)에 붙이고, 그 위 24px 띠는 배경 그림자로 가려 스크롤된 글자가 비치지 않게 한다.
        //  - 헤더 z-10 < 닫기 앵커 z-20 — X 가 헤더 배경 위에 그려진다.
        // WD-1120 리뷰 후속: 열 때 보정으로 Content 자체에 초점이 가면 outline-none 이라 초점이 보이지 않았다 — focus-visible 링(테두리 밖 box-shadow, 고정 헤더에 가리지 않는다)으로 보인다.
        //  링은 focus-visible 에만 — 닫기 X(WD-901)와 같이, 마우스로 열거나 본문 빈 곳을 눌러 Content 에 초점이 갈 때는 링을 그리지 않는다.
        //  투명 outline 을 함께 둔다 — 고대비(forced-colors) 모드는 box-shadow 링을 지우지만 outline 은 시스템 색으로 그린다.
        //  outline-solid 가 꼭 있어야 한다 — 같은 class 의 outline-none 이 Tailwind 4 에서 --tw-outline-style: none 을 두고
        //  focus-visible:outline-2 는 outline-style: var(--tw-outline-style) 만 쓰므로, 없으면 고대비에서도 outline 이 그려지지 않는다(WD-1120 리뷰).
        className={cn(
          "wrap-break-word bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 flex flex-col w-full max-w-[calc(100%-2rem)] max-h-[calc(100dvh-4rem)] overflow-y-auto translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-transparent sm:max-w-lg",
          // WD-9: 닫기 X(아이콘 우측 16~32px, 클릭 상자 8~40px — WD-901)가 있을 때만 후손 헤더에 X 폭만큼 우측 여백을 준다 — 긴 제목이 X 와 겹치지 않게.
          // 헤더 자체에 박지 않는 이유: X 가 없는 다이얼로그(ReportModal 툴바 헤더 등)까지 여백이 생긴다.
          showCloseButton && "[&_[data-slot=dialog-header]]:pr-6",
          // WD-1120: 제목 영역 sticky 고정 — 그림자(위로 1.5rem)가 헤더 위 패딩 띠를 배경색으로 덮는다.
          // 직계 첫 자식 헤더만 겨냥한다: 중첩·중간에 낀 헤더에 걸면 그림자가 바로 앞 내용을 가리고 위치도 어긋난다(form 안 헤더 등은 고정되지 않을 뿐 기존과 같다).
          // max-h-[40dvh] overflow-y-auto: 헤더가 뷰포트보다 커지면 고정된 헤더 때문에 본문에 닿을 수 없으므로 상한을 두고 넘치면 헤더 안에서 스크롤한다.
          // shrink-0: overflow 가 visible 이 아니면 flex 항목의 자동 최소 높이가 0 이라, 본문이 길어 max-h 에 닿으면 헤더가 찌그러져 제목이 사라진다 — 줄어들지 않게 막는다(상한은 40dvh 가 맡는다).
          "[&>[data-slot=dialog-header]:first-child]:sticky [&>[data-slot=dialog-header]:first-child]:top-0 [&>[data-slot=dialog-header]:first-child]:z-10 [&>[data-slot=dialog-header]:first-child]:bg-background [&>[data-slot=dialog-header]:first-child]:shadow-[0_-1.5rem_0_var(--background)] [&>[data-slot=dialog-header]:first-child]:max-h-[40dvh] [&>[data-slot=dialog-header]:first-child]:overflow-y-auto [&>[data-slot=dialog-header]:first-child]:shrink-0",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          // WD-1120: 닫기 X 를 sticky 앵커(높이 0)에 담는다 — 스크롤해도 테두리 안 8px 자리에 남는다.
          //  - DOM 은 자식 뒤(탭 순서·초점 동작 유지), order-first 로 시각상 맨 위.
          //  - sticky 오프셋은 스크롤 컨테이너의 패딩 안쪽(내용 상자) 기준이다(브라우저 실측) — -top-6 으로 p-6 위 패딩(24px)만큼 올려 테두리 안쪽 가장자리에 고정한다.
          //  - -mt-6 은 맨 처음 위치도 같은 가장자리로 올려(스크롤 전후 X 위치 동일), mb-2 는 높이 0 + gap-4(16px) - 24px + 8px 로 다음 요소를 원래 24px 자리에 둔다(레이아웃 불변).
          //  - X 의 right-[-1rem]: 앵커 오른쪽이 p-6 안쪽(24px)이라 테두리 기준 8px 로 맞춘다.
          <div
            data-slot="dialog-close-anchor"
            className="sticky -top-6 z-20 order-first -mt-6 mb-2 h-0 shrink-0"
          >
            {/* WD-901: 클릭 영역을 아이콘 상자(16×16)에서 32×32 로 넓힌다(최소 클릭 대상).
                top-2 right-2 + size-8 + 중앙 정렬이라 아이콘 중심은 24px 에 남는다.
                링은 focus-visible 에만 — Radix 가 열 때 X 에 첫 포커스를 주므로 focus 로 그리면 마우스로 열어도 링이 늘 보인다(WD-901 리뷰 후속). */}
            <DialogPrimitive.Close
              data-slot="dialog-close"
              className="ring-offset-background focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-2 -right-4 inline-flex size-8 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
            >
              <XIcon />
              <span className="sr-only">닫기</span>
            </DialogPrimitive.Close>
          </div>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      // heading-card (02-typography §2.1)
      className={cn("text-xl leading-7 font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
