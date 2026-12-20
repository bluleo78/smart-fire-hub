import { AlertTriangle } from 'lucide-react';

import { InlineBanner } from '@/components/ui/inline-banner';

interface Props {
  // 이 관계로 Neo4j 에 적재돼 함께 삭제될 간선 수. 0 이면 안내를 그리지 않고, null 이면 수를 알 수 없는 것(불러오는 중·오류·
  // 읽기 제한)이라 「확인하지 못했습니다」 로 알린다.
  loadedEdgeCount: number | null;
}

/**
 * WD-1674: 관계 삭제 확인 창 안의 「적재된 관계(간선)도 함께 삭제됩니다」 안내 상자.
 * 서버가 관계 삭제 때 적재된 간선도 지우는데 되돌릴 수 없으므로 확정 전에 미리 알린다. DeleteTypeConfirm 의 적재 노드 상자
 * (WD-1646)와 같은 InlineBanner destructive 모양이다. 표시만 하는 컴포넌트 — 조회 장애가 삭제를 막지 않도록 버튼과는 무관하다.
 */
export default function RelationEdgeImpact({ loadedEdgeCount }: Props) {
  if (loadedEdgeCount === 0) return null;
  // 수를 모르면(null) 문구가 둘 다 「확인하지 못했습니다」 쪽으로 같이 바뀐다 — 판정을 한 번만 한다.
  const unknown = loadedEdgeCount == null;
  return (
    <InlineBanner
      variant="destructive"
      icon={<AlertTriangle />}
      title={
        <span className="text-destructive">
          {unknown
            ? '적재된 관계를 확인하지 못했습니다'
            : `적재된 관계 ${loadedEdgeCount}개도 함께 삭제됩니다`}
        </span>
      }
      // break-keep: 한국어 문구가 어절 중간에서 잘리지 않게 한다.
      className="break-keep"
      data-testid="delete-relation-edge-impact"
    >
      {unknown
        ? '적재된 관계가 있다면 함께 삭제됩니다.'
        : '그래프 탐색에서 이 관계의 간선이 사라집니다.'}
    </InlineBanner>
  );
}
