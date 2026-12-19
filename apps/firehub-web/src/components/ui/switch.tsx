"use client"

import { Switch as SwitchPrimitive } from "radix-ui"
import * as React from "react"

import { cn } from "@/lib/utils"

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  return (
    // 루트는 클릭·포커스를 받는 히트 상자로만 둔다(WD-891): 항상 32×32 이고 배경은 투명 — 시각 알약은
    // 아래 안쪽 [data-slot=switch-track] 이 담당해, 알약 크기(32×18)는 그대로 두고 히트 영역만 넓힌다.
    // data-size 는 루트에만 붙으므로 안쪽 요소는 group-data-[size=…]/switch 로 읽는다 — 루트 크기는 두 값이
    // 같으므로 size 마다 나누지 않고 h-8 w-8 하나로 둔다(모든 크기의 히트 상자가 32×32).
    // WD-1136: 루트에는 border 를 두지 않는다 — 투명 테두리도 고대비(forced-colors)가 시스템 색으로 그려 초점 없는 스위치 둘레에 32×32 원이 보였다(border-box 라 빼도 크기·알약 위치는 그대로).
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch inline-flex shrink-0 items-center justify-center rounded-full bg-transparent transition-all outline-none disabled:cursor-not-allowed disabled:opacity-50 h-8 w-8",
        className
      )}
      {...props}
    >
      {/* 시각 알약(track) — 상태색·테두리·그림자·알약 크기를 루트에서 옮겨 왔다. data-state 도 루트의 그룹에서 읽는다.
          WD-924: 키보드 포커스 링도 루트(32×32 원)가 아니라 알약에 그린다 — 루트의 focus-visible 을 group-focus-visible/switch 로 읽어 알약 모양 링이 되게 한다.
          WD-1630: 켜진 알약(bg-primary)은 링(ring-ring)과 같은 인디고라 간격 없이는 알약이 두꺼워진 것처럼만 보인다 — ring-offset-1 + 배경색 간격으로 링을 알약에서 띄운다(다크는 테마 토큰이라 배경색을 따른다).
          링 바깥 끝은 간격 1px + 링 2px = 3px 로 WD-924 의 3px 링과 같은 공간에 둔다 — 넓히면 overflow-hidden 부모 가장자리에 붙은 스위치에서 링이 잘리고,
          고대비 outline(2px, offset 1px)의 바깥 끝과도 어긋난다(WD-1630 리뷰 후속). */}
      <span
        data-slot="switch-track"
        className={cn(
          "flex shrink-0 items-center rounded-full border border-transparent shadow-xs transition-all group-focus-visible/switch:border-ring group-focus-visible/switch:ring-ring group-focus-visible/switch:ring-2 group-focus-visible/switch:ring-offset-1 group-focus-visible/switch:ring-offset-background group-data-[size=default]/switch:h-[1.15rem] group-data-[size=default]/switch:w-8 group-data-[size=sm]/switch:h-3.5 group-data-[size=sm]/switch:w-6 group-data-[state=checked]/switch:bg-primary group-data-[state=unchecked]/switch:bg-input dark:group-data-[state=unchecked]/switch:bg-input/80"
        )}
      >
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className={cn(
            "bg-background dark:data-[state=unchecked]:bg-foreground dark:data-[state=checked]:bg-primary-foreground pointer-events-none block rounded-full ring-0 transition-transform group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=unchecked]:translate-x-0"
          )}
        />
      </span>
    </SwitchPrimitive.Root>
  )
}

export { Switch }
