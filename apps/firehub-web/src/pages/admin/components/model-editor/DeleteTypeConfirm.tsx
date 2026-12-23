import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { InlineBanner } from '@/components/ui/inline-banner';
import type { ElementMappingUsage, EntityTypeDef, Triple } from '@/types/ontology';

import MappingUsageWarning from './MappingUsageWarning';

interface CommonProps {
  entity: EntityTypeDef;
  // 이 타입을 끝점으로 쓰는 관계 — 삭제 시 FK CASCADE로 서버가 함께 지운다. 삭제 전에 몇 개가,
  // 어떤 이름으로 함께 사라지는지 사용자에게 미리 보여줘야 한다(브리프 필수 항목).
  affectedRelations: Triple[];
  // WD-129: 이 타입을 쓰는 데이터셋 매핑. 하나라도 있으면 삭제할 수 없다(서버가 409 로 거부한다) — 확정 전에 안내하고
  // 확인 버튼을 막는다. 사용처가 없거나 아직 모르면 null 이고 막지 않는다(최종 판정은 서버).
  mappingUsage: ElementMappingUsage | null;
  onConfirm: () => void;
  // WD-1646: 이 타입으로 Neo4j 에 적재돼 함께 삭제될 노드 수(이미 받은 인스턴스 그래프에서 센 값). 0 이면 안내를 생략하고,
  // null 이면 그래프를 받지 못한 것(불러오는 중·오류·읽기 제한)이라 「확인하지 못했습니다」 로 알린다 — 안내는 정보일 뿐이라
  // 조회 장애가 삭제를 막지 않는다(삭제 버튼은 그대로 활성).
  loadedNodeCount: number | null;
  // 삭제 확정 시 트리거(entity-delete-trigger) 자신이 EntityInspector와 함께 사라진다(삭제 성공
  // → onDeleted → 선택 해제 → 인스펙터가 다른 내용으로 교체) — 공유 dialog.tsx의 기본 포커스
  // 복귀(트리거로 되돌리기)가 겨냥할 대상이 DOM에서 없어진다(#328류, M-2 Task 6 리뷰). 그 자리에
  // 계속 남아 있는 대체 대상(ModelOutline의 "타입 추가" 버튼)을 대신 지정한다 — DatasetMappingTab의
  // entityAddRef/relationAddRef와 같은 패턴. 트리거 없는 사용처는 애초에 트리거가 없으므로 이
  // 안전망이 사실상 유일한 복귀 경로다.
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
}

// 클릭으로 여는 기존 사용처(EntityInspector의 "타입 삭제" 버튼)는 trigger를 넘긴다. 트리거 없이
// 여는 사용처(OntologyPage — 캔버스 Delete 키, S3 Task 4)는 open/onOpenChange로 제어한다. 둘 다
// Radix AlertDialog.Root가 그대로 지원한다 — open이 undefined면 내부적으로 비제어(트리거 클릭이
// 곧 열림)로 동작하므로 기존 사용처는 변경 없이 그대로 동작한다. 판별 유니온(리뷰 M-5)으로 두
// 방식 중 하나를 반드시 고르게 강제한다 — 평범한 optional 두 개였다면 "trigger도 open도 안 넘긴"
// 채로 컴파일이 통과해 영영 열 수 없는 다이얼로그가 조용히 렌더될 수 있었다.
// (WD-1741) trigger 형도 onOpenChange 로 열림·닫힘만 알릴 수 있다(DeleteConfirmDialog 의 WD-1334 와 같은 모양) — 열 때 사용처를 다시 묻는 용도.
type Props = CommonProps & ({ trigger: ReactNode; open?: never; onOpenChange?: (open: boolean) => void } | { trigger?: never; open: boolean; onOpenChange: (open: boolean) => void });

// 엔티티 타입 삭제 확인 — src/components/ui/delete-confirm-dialog.tsx(범용)는 고정 문구만 지원해
// "함께 지워질 관계 목록"처럼 항목별 커스텀 본문을 넣을 수 없다. 범용화는 후속 백로그
// (DeleteConfirmDialog 일반화)로 남겨두고, 이 화면 전용으로 별도 컴포넌트를 둔다(YAGNI).
export default function DeleteTypeConfirm({
  entity,
  affectedRelations,
  mappingUsage,
  loadedNodeCount,
  onConfirm,
  trigger,
  open,
  onOpenChange,
  restoreFocusRef,
}: Props) {
  const blockedByMapping = mappingUsage != null;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent restoreFocusRef={restoreFocusRef}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{entity.type} 타입 삭제</AlertDialogTitle>
          <AlertDialogDescription asChild>
            {/* WD-1187: 공백 없는 긴 이름(최대 100자)이 대화상자 폭을 넘지 않게 이름을 담는 요소에만 wrap-anywhere(WD-648 규약). */}
            <div className="space-y-2 text-left">
              <p className="wrap-anywhere">&quot;{entity.type}&quot; 타입을 삭제하면 되돌릴 수 없습니다.</p>
              <MappingUsageWarning subject="이 타입은" usage={mappingUsage} />
              {affectedRelations.length > 0 && (
                <div data-testid="delete-type-affected-relations">
                  <p className="font-medium text-foreground">
                    함께 삭제되는 관계 {affectedRelations.length}개
                  </p>
                  <ul className="list-disc pl-4">
                    {affectedRelations.map((r) => (
                      <li key={r.id} className="wrap-anywhere">
                        {r.subject} → {r.relation} → {r.object}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {/* WD-1646: 서버가 타입 삭제 때 적재 노드(와 그 노드의 관계)도 지운다 — 되돌릴 수 없으므로 미리 알린다. */}
              {loadedNodeCount !== 0 && (
                <InlineBanner
                  variant="destructive"
                  icon={<AlertTriangle />}
                  title={
                    <span className="text-destructive">
                      {loadedNodeCount == null
                        ? '적재된 노드를 확인하지 못했습니다'
                        : `적재된 노드 ${loadedNodeCount}개도 함께 삭제됩니다`}
                    </span>
                  }
                  className="break-keep"
                  data-testid="delete-type-node-impact"
                >
                  {loadedNodeCount == null
                    ? '이 타입으로 적재된 노드가 있다면 함께 삭제됩니다.'
                    : '그래프 탐색에서 이 타입의 노드와 그 노드에 이어진 관계가 사라집니다.'}
                </InlineBanner>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={onConfirm}
            disabled={blockedByMapping}
            data-testid="entity-delete-confirm"
          >
            삭제
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
