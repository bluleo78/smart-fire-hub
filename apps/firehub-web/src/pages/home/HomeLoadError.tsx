import { Loader2 } from 'lucide-react';

import { PendingButton } from '../../components/PendingButton';

/**
 * 홈 카드의 조회 실패 안내 — 실패를 「없습니다」·0 개로 그리면 데이터가 사라졌다고 오해하므로(WD-333),
 * 무엇을 불러오지 못했는지와 「다시 시도」를 그 자리에 보인다.
 */
export function HomeLoadError({
  message,
  onRetry,
  className,
  retrying = false,
}: {
  message: string;
  onRetry: () => void;
  className?: string;
  /** 재조회 진행 중 — 버튼을 잠그고 「다시 시도 중…」으로 바꿔 눌렸음을 알린다(WD-1337) */
  retrying?: boolean;
}) {
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-2 text-sm ${className ?? ''}`}>
      <span className="text-destructive">{message}</span>
      {/* 높이를 덮어쓰지 않는다 — size="sm"(h-8)이 최소 클릭 영역 32px 를 지킨다.
          진행 중 잠금은 disabled 가 아니라 aria-disabled(PendingButton) — 누른 버튼의 포커스를 지킨다 */}
      <PendingButton variant="outline" size="sm" className="text-xs px-2" pending={retrying} onClick={onRetry}>
        {retrying && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
        {retrying ? '다시 시도 중…' : '다시 시도'}
      </PendingButton>
    </div>
  );
}
