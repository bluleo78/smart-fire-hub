import { AlertTriangle } from 'lucide-react';
import type { Ref } from 'react';

import { PendingButton } from '@/components/PendingButton';
import { InlineBanner } from '@/components/ui/inline-banner';

/**
 * 받아 둔 값을 보이는 채 재조회만 실패했을 때의 배너 (WD-1393 목록 배너에서 뽑음, WD-1975).
 * 화면을 오류 안내로 바꾸면 보던 내용과 키보드 초점이 함께 사라지므로, 값은 두고 「최신이 아닐 수 있음」만 알린다.
 */
export function StaleDataBanner({
  message,
  retryPending,
  onRetry,
  retryRef,
}: {
  /** 무엇을 왜 못 불러왔는지 한 문장 — 뒤에 「최신이 아닐 수 있습니다」가 붙는다 */
  message: string;
  /** 재조회가 진행 중이거나 오프라인으로 멈춰 재시도를 받지 않는지 */
  retryPending: boolean;
  /** 비우면 「다시 시도」를 두지 않는다 — 다시 해도 같은 403 용 */
  onRetry?: () => void;
  /** 배너가 사라질 때 「다시 시도」에 있던 초점을 옮기는 ref */
  retryRef: Ref<HTMLButtonElement>;
}) {
  return (
    <InlineBanner
      variant="warning"
      icon={<AlertTriangle />}
      title={`${message} 보이는 내용이 최신이 아닐 수 있습니다.`}
      actions={
        onRetry && (
          <PendingButton ref={retryRef} size="sm" variant="outline" pending={retryPending} onClick={onRetry}>
            다시 시도
          </PendingButton>
        )
      }
    />
  );
}
