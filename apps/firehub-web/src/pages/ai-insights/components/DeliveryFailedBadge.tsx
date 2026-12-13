import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * 「보내지 못함」 뱃지 (WD-1508) — 리포트는 만들었지만 어느 채널에도 전달하지 못한 실행에 붙는다.
 * 실행 이력·실행 상세·작업 개요 세 화면이 같은 모양을 쓰도록 한 곳에 둔다. 판정은 isDeliveryFailed 참고.
 * 빨강이 아닌 주황(caution 토큰)인 것은 리포트 자체는 열람 가능해서다. 다크 모드는 토큰이 처리한다.
 */
export function DeliveryFailedBadge({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={cn('border-caution text-caution', className)}>
      보내지 못함
    </Badge>
  );
}
