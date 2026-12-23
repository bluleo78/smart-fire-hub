import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';

/**
 * 떠나기 가드를 실제로 쓰는 시험용 폼 화면 (WD-1800) — 메모 칸은 비제어라 화면이 남아 있어야 입력값도 남는다.
 * 확인 창·beforeunload 단언은 screenAssertions 의 findGuardDialog·unloadBlocked 를 쓴다.
 */
export function GuardedScreen({ dirty }: { dirty: boolean }) {
  const { dialog } = useUnsavedChangesGuard(dirty);
  return (
    <>
      <input aria-label="메모" />
      {dialog}
    </>
  );
}
