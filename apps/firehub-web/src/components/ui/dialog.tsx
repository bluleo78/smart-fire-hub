"use client"

import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { useDialogFocusRestore } from "@/components/ui/use-dialog-focus-restore"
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

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onOpenAutoFocus,
  onCloseAutoFocus,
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

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        // WD-1388: ARIA APG Dialog 패턴은 모달에 aria-modal="true" 를 요구하는데 Radix Content 는 달지 않는다(배경은 hideOthers 로만 숨김).
        // Root 의 modal 값(DialogModalContext)을 따른다 — 비모달이면 달지 않는다. {...props} 앞에 둬 호출처가 덮어쓸 수 있다.
        // 대화상자 밖으로 포털되는 Select 목록·토스트 영역은 Chromium 접근성 트리에서 그대로 보인다(라이브 확인, PR #1930).
        aria-modal={modal ? "true" : undefined}
        {...focusRestore}
        // grid-cols-[minmax(0,1fr)] wrap-break-word: 긴 이름이 창을 넓히지 않게 하는 AlertDialogContent 와 같은 처리 — 근거·감수한 점은 alert-dialog.tsx 주석 (WD-632, WD-648)
        // 일반 Dialog 에서 break-word 상속은 예전과 다른 새 동작이다(WD-660): 기존 pre-wrap 블록은 일부러 감기게 만든 것이고(break-words·break-all·wrapLongLines), whitespace-pre 블록은 영향이 없다.
        // WD-1110: 높이 제한 + 세로 스크롤 — 내용이 길면 대화상자가 뷰포트를 벗어나 제목·닫기 버튼이 화면 밖이 되고, Radix 가 <body> 에 overflow: hidden 을 걸어 문서 스크롤도 막힌다.
        // overflow-y-auto 는 CSS 규칙상 가로 축도 auto 로 계산돼, 가로로 넘치는 내용이 생겨도 상자 밖으로 새지 않고 상자 안에서 가로 스크롤한다.
        // 스크롤하는 동안 제목·닫기 X 를 화면에 고정하는 구조 변경은 WD-1120 으로 넘겼다(공용 38개 호출처를 함께 손봐야 한다).
        className={cn(
          "grid-cols-[minmax(0,1fr)] wrap-break-word bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] max-h-[calc(100dvh-4rem)] overflow-y-auto translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 outline-none sm:max-w-lg",
          // WD-9: 닫기 X(아이콘 우측 16~32px, 클릭 상자 8~40px — WD-901)가 있을 때만 후손 헤더에 X 폭만큼 우측 여백을 준다 — 긴 제목이 X 와 겹치지 않게.
          // 헤더 자체에 박지 않는 이유: X 가 없는 다이얼로그(ReportModal 툴바 헤더 등)까지 여백이 생긴다.
          showCloseButton && "[&_[data-slot=dialog-header]]:pr-6",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          // WD-901: 클릭 영역을 아이콘 상자(16×16)에서 32×32 로 넓힌다(최소 클릭 대상).
          // top-4 right-4 → top-2 right-2 + size-8 + 중앙 정렬이라 아이콘 중심은 전과 같은 24px 에 남아 아이콘 위치·크기가 안 변한다(포커스 링·hover 모양만 32px 상자에 rounded-md 로 그려진다).
          // 링은 focus-visible 에만 — 다른 포커스 대상이 없는 창은 Radix 가 열 때 X 에 첫 포커스를 주므로, focus 로 그리면 마우스로 열어도 링이 늘 보인다(WD-901 리뷰 후속).
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="ring-offset-background focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">닫기</span>
          </DialogPrimitive.Close>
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
