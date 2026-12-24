// 출처: apps/firehub-web/src/components/ui/sonner.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
// 단, style 의 종류별 글자색 네 줄(--success-text 등)은 콘솔에만 있다(WD-1907).
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          // richColors 의 sonner 기본 글자색은 라이트 배경에서 대비가 4.5:1 에 못 미친다(경고 약 3.08).
          // 배경은 그대로 두고 종류별 글자색만 콘솔 색 토큰(라이트·다크가 따로 정해져 있다)으로 덮어쓴다(WD-1907).
          "--success-text": "var(--success)",
          "--info-text": "var(--info)",
          "--warning-text": "var(--warning)",
          "--error-text": "var(--destructive)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
