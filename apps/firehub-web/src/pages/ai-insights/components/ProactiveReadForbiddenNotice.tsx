import { type RefObject, useEffect, useRef } from 'react';

import { RestrictedNotice } from '@/components/ui/restricted-notice';
import { isFocusDropped } from '@/lib/focus-lost';

/**
 * ProactiveReadForbiddenNotice — 스마트 작업 조회 권한(proactive:read)이 없어 조회가 403 일 때 보이는 자물쇠 안내 (WD-137).
 *
 * 조회 실패를 「리포트 없음」·「찾을 수 없습니다」·「잠시 후 다시 시도」로 그리면 사용자는 권한 문제인 줄 모른다 —
 * 다시 시도해도 같으므로 재시도 대신 권한 안내를 보인다(WD-122·WD-126 선례). 읽기 제한이라 RestrictedNotice 를 쓰고,
 * 여러 화면이 같은 문구를 쓰므로 쓰기 안내(ProactiveWriteNotice)처럼 여기 한 곳에 둔다.
 */
interface ProactiveReadForbiddenNoticeProps {
  /** 안내의 주어 — 화면이 보여 주려던 대상 */
  subject: '스마트 작업' | '리포트 양식' | '리포트' | '실행 결과' | '실행 이력';
  testId: string;
  /**
   * 「다시 시도」를 눌렀는지 담은 ref(WD-1250). 마운트 때 ref.current 가 true 이고 초점이 body 로 떨어져 있으면
   * 안내로 옮긴다 — 눌렀던 버튼이 403 으로 사라진 경우(WCAG 2.4.3). 누르지 않은 재조회의 403 은 초점을 가져가지 않는다.
   * 렌더 중 ref 를 읽지 않도록 ref 객체째 받고 마운트 effect 에서만 읽는다. 주지 않으면(기본) 다른 사용처는 그대로다.
   */
  focusOnMountIfDroppedRef?: RefObject<boolean>;
}

/** 주어별 목적격 조사 — 받침 유무로 「을/를」이 갈린다. */
const OBJECT_PARTICLE: Record<ProactiveReadForbiddenNoticeProps['subject'], string> = {
  '스마트 작업': '을',
  '리포트 양식': '을',
  리포트: '를',
  '실행 결과': '를',
  '실행 이력': '을',
};

export function ProactiveReadForbiddenNotice({ subject, testId, focusOnMountIfDroppedRef }: ProactiveReadForbiddenNoticeProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  // 마운트 한 번만 본다 — 사용자가 이미 다른 곳에 둔 초점은 빼앗지 않는다
  useEffect(() => {
    if (focusOnMountIfDroppedRef?.current && isFocusDropped()) wrapperRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={wrapperRef}
      tabIndex={focusOnMountIfDroppedRef ? -1 : undefined}
      className="flex justify-center py-12 focus-visible:outline-none"
    >
      <RestrictedNotice
        message={`${subject}${OBJECT_PARTICLE[subject]} 보려면 스마트 작업 조회 권한이 필요합니다. 관리자에게 권한을 요청하세요.`}
        className="max-w-md"
        data-testid={testId}
      />
    </div>
  );
}
