"use client"

import * as React from "react"
import { CircleIcon } from "lucide-react"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/** Radix 로빙 포커스가 처리하는 화살표 키 4개 (이 외의 키는 보정하지 않는다) */
const ARROW_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]

function RadioGroup({
  className,
  onKeyDown,
  onFocus,
  onValueChange,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  /**
   * 화살표 키를 눌렀다 바로 뗄 때 선택이 따라오지 않는 결함 보정 (WD-1632).
   *
   * 원인: Radix 라디오는 포커스를 받을 때 document 수준 "화살표 눌림" 플래그가 켜져 있어야 스스로
   * 선택한다. 그런데 로빙 포커스는 setTimeout 안에서 포커스를 옮기고 플래그는 keyup 에서 꺼지므로,
   * keyup 이 그 timeout 보다 먼저 오면(빠른 입력·자동화) 포커스만 옮겨지고 선택은 남는다.
   *
   * 보정: 화살표 keydown 부터 Radix 의 포커스 이동 timeout 이 끝날 때까지 "화살표 대기" 를 켜 두고,
   * 그 사이 이 그룹의 라디오가 포커스를 받았는데 Radix 가 선택하지 않았으면 click() 으로 선택시킨다.
   * 포커스 이벤트는 Radix 가 실제로 옮겼을 때만 오므로 보조키·방향 안 맞는 화살표·비활성 항목은 저절로 빠진다.
   */
  const arrowPendingRef = React.useRef(false)
  // 대기 중 Radix 가 이미 onValueChange 를 불렀는지 — aria-checked 만 보면 부모가 값을 늦게 반영할 때
  // (확인 대화상자·비동기·거절) 두 번 부르게 된다.
  const changedRef = React.useRef(false)

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (!ARROW_KEYS.includes(event.key)) return
    arrowPendingRef.current = true
    changedRef.current = false
    // Item 의 keydown(포커스 이동 timeout 예약)이 이 Root 핸들러보다 먼저 돌아, 이 timeout 은 포커스 이동 뒤에 돈다.
    setTimeout(() => {
      arrowPendingRef.current = false
    })
  }

  const handleFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    onFocus?.(event)
    const el = event.target
    if (!arrowPendingRef.current || changedRef.current) return
    if (el.getAttribute("role") !== "radio" || el.getAttribute("aria-checked") === "true") return
    el.click()
  }

  const handleValueChange = (value: string) => {
    changedRef.current = true
    onValueChange?.(value)
  }

  return (
    <RadioGroupPrimitive.Root
      data-slot="radio-group"
      className={cn("grid gap-2", className)}
      {...props}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onValueChange={handleValueChange}
    />
  )
}

function RadioGroupItem({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={cn(
        "border-input text-primary focus-visible:border-ring focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive aspect-square size-4 shrink-0 rounded-full border shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="relative flex items-center justify-center"
      >
        <CircleIcon className="fill-primary absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2" />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  )
}

export { RadioGroup, RadioGroupItem }
