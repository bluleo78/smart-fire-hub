import { Pencil, Trash2 } from 'lucide-react';
import { memo } from 'react';

import { TruncatedText } from '@/components/ui/truncated-text';

import { Button } from '../../../components/ui/button';
import { DeleteConfirmDialog } from '../../../components/ui/delete-confirm-dialog';
import { TableCell, TableRow } from '../../../components/ui/table';
import type { CategoryResponse } from '../../../types/dataset';

export interface CategoryRowProps {
  category: CategoryResponse;
  /** 편집 버튼 노출(dataset:write) */
  canWrite: boolean;
  /** 삭제 버튼 노출(dataset:delete) */
  canDelete: boolean;
  onEdit: (category: CategoryResponse) => void;
  onDelete: (id: number, name: string) => void;
  /** 가상화 중 전체 목록 안 위치(0부터) — aria-rowindex·data-index 에 쓴다. 가상화하지 않으면 비워 지금과 같은 DOM 을 둔다(WD-1987) */
  windowIndex?: number;
  /** 가상화 중 실제 행 높이를 재는 ref 콜백(참조가 바뀌지 않아 memo 를 깨지 않는다, WD-1987) */
  measureRow?: (el: Element | null) => void;
}

/**
 * 카테고리 목록의 한 행 (WD-1987)
 * - memo: 추가·수정 창의 열기·입력 같은 페이지 상태가 바뀔 때 모든 행이 다시 그려져 화면이 멈추지 않게 한다.
 *   부모는 콜백을 안정된 참조로 넘겨야 한다.
 */
export const CategoryRow = memo(function CategoryRow({
  category,
  canWrite,
  canDelete,
  onEdit,
  onDelete,
  windowIndex,
  measureRow,
}: CategoryRowProps) {
  return (
    <TableRow
      // WD-1987: 가상화 중에만 행 번호(머리 행이 1이라 +2)·실제 높이 측정을 붙인다
      data-index={windowIndex}
      aria-rowindex={windowIndex === undefined ? undefined : windowIndex + 2}
      ref={measureRow}
    >
      {/* WD-559·WD-634: 긴 값은 표 컨테이너 비례 상한(cqw)으로 말줄임 — 이유는 TruncatedText 설명 */}
      <TableCell className="font-medium">
        <TruncatedText value={category.name} className="max-w-[min(20rem,calc((100cqw_-_var(--k))_*_0.32))]" />
      </TableCell>
      <TableCell>
        <TruncatedText value={category.description} className="max-w-[min(40rem,calc((100cqw_-_var(--k))_*_0.68))]" />
      </TableCell>
      {/* 편집·삭제 둘 다 없으면 「작업」 칸을 뺀다 — 머리글과 같은 기준 */}
      {(canWrite || canDelete) && (
        <TableCell>
          <div className="flex gap-2">
            {/* 편집 버튼(PUT, dataset:write) — 아이콘만 있으므로 스크린 리더를 위해 aria-label 필수 */}
            {canWrite && (
              <Button
                variant="outline"
                size="sm"
                aria-label={`${category.name} 편집`}
                onClick={() => onEdit(category)}
              >
                <Pencil className="h-4 w-4" />
              </Button>
            )}
            {canDelete && (
              <DeleteConfirmDialog
                entityName="카테고리"
                itemName={category.name}
                onConfirm={() => onDelete(category.id, category.name)}
                trigger={
                  /* 삭제 버튼(DELETE, dataset:delete) — 아이콘만 있으므로 스크린 리더를 위해 aria-label 필수 */
                  <Button variant="outline" size="sm" aria-label={`${category.name} 삭제`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                }
              />
            )}
          </div>
        </TableCell>
      )}
    </TableRow>
  );
});
