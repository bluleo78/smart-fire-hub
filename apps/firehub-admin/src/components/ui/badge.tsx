// 출처: apps/firehub-web/src/components/ui/badge.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-full border border-transparent px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        // WD-1648: 기본형 포커스 링은 배경색 1px 간격 + 2px 링 — 이유는 button.tsx 기본형 주석과 같다.
        default:
          "bg-primary text-primary-foreground [a&]:hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        secondary:
          "bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90",
        destructive:
          "bg-destructive text-white [a&]:hover:bg-destructive/90 focus-visible:ring-destructive dark:bg-destructive/60",
        outline:
          "border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        ghost: "[a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        link: "text-primary underline-offset-4 [a&]:hover:underline",
        success:
          "bg-success/10 text-success border-success/20 [a&]:hover:bg-success/15",
        warning:
          "bg-warning/10 text-warning border-warning/20 [a&]:hover:bg-warning/15",
        info:
          "bg-info/10 text-info border-info/20 [a&]:hover:bg-info/15",
        // WD-15: 실패·오류 상태 배지 — success/warning/info 와 같은 옅은 틴트로 무게를 맞춘다(꽉 찬 destructive 는 버튼용).
        danger:
          "bg-destructive/10 text-destructive border-destructive/20 [a&]:hover:bg-destructive/15",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
