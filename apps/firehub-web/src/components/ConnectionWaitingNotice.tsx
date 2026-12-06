import { DelayedStatus } from '@/components/ui/table-empty';
import { cn } from '@/lib/utils';

/**
 * 연결 대기 안내 칸(점선 테두리 + role=status) — 오프라인으로 조회가 멈춘 자리에 끝없는 골격 대신 보인다(WD-1198·WD-1234).
 * DelayedStatus 로 감싸 짧은 끊김에는 바로 낭독되지 않게 한다(늦추는 것은 낭독뿐이고 문구·칸은 처음부터 보인다).
 * 연결되면 TanStack Query 가 자동 재조회하므로 호출처의 분기가 풀리며 저절로 사라진다.
 */
export function ConnectionWaitingNotice({
  message,
  className,
  'data-testid': testId,
}: {
  message: string;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <div
      data-testid={testId}
      className={cn('rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground', className)}
    >
      <DelayedStatus>{message}</DelayedStatus>
    </div>
  );
}
