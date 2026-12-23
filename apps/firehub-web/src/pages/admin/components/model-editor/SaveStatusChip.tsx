import { AlertCircle, Check, Loader2 } from 'lucide-react';
import type { MouseEvent } from 'react';

import { Button } from '@/components/ui/button';
import type { SaveState } from '@/hooks/queries/useOntologyElement';

interface Props {
  state: SaveState;
  /** 다시 보내면 될 실패를 모두 다시 보낸다(WD-1734). 보낼 것이 없는 오류(404·고르지 않은 충돌 등)면 넘어오지 않고,
   * state==='error' 가 아니면 넘어와도 버튼을 그리지 않는다. */
  onRetry?: () => void;
  /** 「재시도」를 마우스로 누르기 시작할 때 — 화면이 초점 이동을 막아야 할 때 쓴다(WD-1734 캔버스 이름 입력) */
  onRetryMouseDown?: (event: MouseEvent) => void;
}

// 상태별 스크린리더 낭독 문구 — 시각 칩 문구와 동일하게 맞춘다.
const STATUS_MESSAGE: Record<SaveState, string> = {
  idle: '',
  saving: '저장 중',
  saved: '저장됨',
  deleted: '삭제됨',
  error: '저장 실패',
};

// 자동 저장 상태 칩 — 필드별 인라인 표시자 대신 툴바 한 곳에서 저장 상태를 보여준다(사용자 명시 선택).
// (리뷰 IMP-2) 라이브 리전은 idle을 포함해 항상 마운트해 둔다 — 리전이 "생기는 시점"과 "내용이 채워지는
// 시점"이 같으면(예: state가 이미 'saving'/'error'인 채로 컴포넌트가 처음 마운트되면) 대부분의
// 스크린리더가 최초 내용을 낭독하지 않는다. idle일 때 빈 문자열로 먼저 자리를 잡아 두면 이후 saveState가
// 바뀔 때마다 "이미 마운트된 리전의 내용 변경"이 되어 안정적으로 낭독된다.
// (리뷰 IMP-5 → Task 4) onRetry를 되살렸다 — 이제 훅이 실제 뮤테이션과 retry()를 노출하므로
// 더 이상 배선할 곳 없는 죽은 prop이 아니다.
export default function SaveStatusChip({ state, onRetry, onRetryMouseDown }: Props) {
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only" data-testid="save-status-live-region">
        {STATUS_MESSAGE[state]}
      </div>
      {/* idle(아직 아무 것도 편집하지 않음)은 시각적으로는 아무 것도 그리지 않는다 —
          편집을 시작하기 전까지 툴바에 잡음을 더하지 않기 위해. */}
      {state === 'saving' && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="save-status-chip" data-state={state}>
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          저장 중…
        </div>
      )}
      {state === 'error' && (
        <div className="flex items-center gap-1.5 text-xs text-destructive" data-testid="save-status-chip" data-state={state}>
          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
          저장 실패
          {onRetry && (
            <Button
              variant="ghost"
              size="sm"
              className="px-1.5 text-xs text-destructive underline-offset-2 hover:underline"
              onMouseDown={onRetryMouseDown}
              onClick={onRetry}
              data-testid="save-status-retry"
            >
              재시도
            </Button>
          )}
        </div>
      )}
      {/* WD-1730: 삭제 완료는 저장 완료와 같은 모양이고 문구만 다르다 */}
      {(state === 'saved' || state === 'deleted') && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="save-status-chip" data-state={state}>
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          {STATUS_MESSAGE[state]}
        </div>
      )}
    </>
  );
}
