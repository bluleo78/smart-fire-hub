import { type ReactNode } from 'react';

import { eulReul } from '../../lib/utils';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './alert-dialog';
import { OnceAlertDialogAction } from './once-alert-dialog-action';

interface CommonProps {
  entityName: string;
  itemName: string;
  onConfirm: () => void;
  // 트리거 없이 여는 사용처(#420 — OntologyPage 캔버스 Delete 키)를 위한 포커스 복귀 대상.
  // DeleteTypeConfirm.tsx의 restoreFocusRef와 동일한 이유: 삭제 성공 시 트리거 자신이 사라질 수
  // 있어 AlertDialogContent의 기본 "트리거로 복귀"가 불가능하다.
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  // (#647) 이름만으로는 항목을 구분할 수 없는 화면(예: 이름 중복이 가능한 API 연결)에서 ID/URL
  // 등 추가 식별 정보를 함께 보여줘 오삭제를 방지한다. 지정하지 않으면 기존과 동일하게 이름만 표시.
  extraDetail?: string;
  // (WD-86) 확인 문구 아래에 덧붙일 블록 — 예: 함께 삭제되는 항목 안내 상자. Description(<p>) 밖에 두므로 목록 등
  // 블록 요소를 넣을 수 있다. 창 내용 안에서 렌더되므로 열려 있을 때만 마운트되고(닫힘 애니메이션 동안은 유지) 닫히면
  // 언마운트된다 — 열 때만 조회하는 안내를 그대로 넣을 수 있다. 지정하지 않으면 기존과 동일.
  details?: ReactNode;
  // (WD-86) 확인 버튼 비활성화 — 안내 내용을 아직 불러오는 중에 사용자가 내용을 보기 전에 확정하지 못하게 한다.
  confirmDisabled?: boolean;
}

// 클릭으로 여는 기존 사용처(예: RelationInspector의 "관계 삭제" 버튼)는 trigger를 넘긴다. 트리거
// 없이 여는 사용처(OntologyPage — 캔버스/아웃라인 Delete 키, #420)는 open/onOpenChange로 제어한다.
// DeleteTypeConfirm.tsx와 동일한 판별 유니온(리뷰 M-5)을 재사용해 "trigger도 open도 안 넘긴" 채
// 컴파일이 통과하는 것을 막는다.
// (WD-1334) trigger 형은 열림 상태를 내부에 맡기되 onOpenChange 로 열림·닫힘만 알릴 수 있다 — 열 때마다 details 를 새로 마운트하려는 사용처용.
type DeleteConfirmDialogProps = CommonProps &
  ({ trigger: ReactNode; open?: never; onOpenChange?: (open: boolean) => void } | { trigger?: never; open: boolean; onOpenChange: (open: boolean) => void });

/**
 * 삭제 확인 버튼 — 창이 한 번 열린 동안 확인(onConfirm)을 한 번만 부른다 (WD-507).
 * 가드는 공용 OnceAlertDialogAction 에 있다(WD-522 — 공용 창을 쓰지 않는 확인 창도 같은 가드를 쓰게 뺐다).
 */
function ConfirmDeleteAction({ onConfirm, confirmDisabled }: { onConfirm: () => void; confirmDisabled?: boolean }) {
  return (
    <OnceAlertDialogAction variant="destructive" onClick={() => onConfirm()} disabled={confirmDisabled}>
      삭제
    </OnceAlertDialogAction>
  );
}

export function DeleteConfirmDialog({
  entityName,
  itemName,
  onConfirm,
  trigger,
  open,
  onOpenChange,
  restoreFocusRef,
  extraDetail,
  details,
  confirmDisabled,
}: DeleteConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {trigger && (
        <AlertDialogTrigger asChild onClick={(e) => e.stopPropagation()}>
          {trigger}
        </AlertDialogTrigger>
      )}
      {/* (WD-943) 창은 포털로 body 에 그려지지만 React 이벤트는 React 트리를 따라 올라가므로, 배경(overlay)을 누른 click 이
          이 컴포넌트를 품은 행·메뉴 항목의 onClick(상세 이동·대화 선택)까지 번진다. Content 에서만 막으면 배경 click 은 못 막는다.
          shadcn 프리미티브(alert-dialog.tsx)는 직접 고치지 않는 규칙이라 사용처마다 막지 않고 이 합성 부품 안에서 한 번에 막는다.
          display: contents 라 상자를 만들지 않아 레이아웃은 그대로이고, click 만 멈춘다(pointerdown·keydown 은 그대로 통과). */}
      <span className="contents" onClick={(e) => e.stopPropagation()}>
        <AlertDialogContent restoreFocusRef={restoreFocusRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>{entityName} 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              &quot;{itemName}&quot; {entityName}{eulReul(entityName)} 정말 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.
              {/* (#647) 이름이 같은 다른 항목과 헷갈리지 않도록 ID/URL 등 보조 식별 정보를 함께 노출.
                  Radix Description은 <p>로 렌더링되어 block 요소를 중첩할 수 없으므로 같은 문단 안에 이어 붙인다. */}
              {extraDetail && <> ({extraDetail})</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {details}
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            {/* WD-5: 이 컴포넌트는 정의상 "되돌릴 수 없는 삭제" 확인이다(제목·문구 고정). 디자인 시스템 04 §D 에 따라
                확인 버튼은 항상 destructive — 호출처 prop 으로 열지 않는다(한 곳만 빠져도 같은 결함이 재발한다). */}
            {/* key: 열린 채로 대상만 바뀌는 제어형 사용처(OntologyPage)에서도 항목이 바뀌면 가드를 새로 시작한다 (WD-507) */}
            <ConfirmDeleteAction key={itemName} onConfirm={onConfirm} confirmDisabled={confirmDisabled} />
          </AlertDialogFooter>
        </AlertDialogContent>
      </span>
    </AlertDialog>
  );
}
