import React, { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';

import { useDeleteColumn, usePendingColumnOrder, useReorderColumns } from '../../../hooks/queries/useDatasets';
import { useIsMounted } from '../../../hooks/useIsMounted';
import { handleApiError } from '../../../lib/api-error';
import { applyColumnOrder } from '../../../lib/column-order';
import type { DatasetColumnResponse,DatasetDetailResponse } from '../../../types/dataset';
import { toastColumnFailure } from '../column-failure-toast';

interface UseColumnManagerOptions {
  dataset: DatasetDetailResponse;
  datasetId: number;
}

interface UseColumnManagerReturn {
  localColumns: DatasetColumnResponse[];
  expandedColumnId: number | null;
  selectedColumn: DatasetColumnResponse | null;
  editingColumnId: number | null;
  addColumnOpen: boolean;
  setAddColumnOpen: (open: boolean) => void;
  editColumnOpen: boolean;
  setEditColumnOpen: (open: boolean) => void;
  deleteColumnOpen: boolean;
  setDeleteColumnOpen: (open: boolean) => void;
  // 함수형 갱신을 받는다 — 설명 칸이 「지금 편집 중인 게 나일 때만」 닫을 수 있게 (WD-1771)
  setEditingColumnId: React.Dispatch<React.SetStateAction<number | null>>;
  isReorderPending: boolean;
  handlers: {
    moveColumn: (index: number, direction: 'up' | 'down') => void;
    deleteColumn: () => void;
    editClick: (column: DatasetColumnResponse) => void;
    deleteClick: (column: DatasetColumnResponse) => void;
    toggleExpand: (colId: number) => void;
  };
}

export function useColumnManager({
  dataset,
  datasetId,
}: UseColumnManagerOptions): UseColumnManagerReturn {
  const [addColumnOpen, setAddColumnOpen] = React.useState(false);
  const [editColumnOpen, setEditColumnOpen] = React.useState(false);
  const [deleteColumnOpen, setDeleteColumnOpen] = React.useState(false);
  const [selectedColumn, setSelectedColumn] = React.useState<DatasetColumnResponse | null>(null);
  const [expandedColumnId, setExpandedColumnId] = React.useState<number | null>(null);
  const [editingColumnId, setEditingColumnId] = React.useState<number | null>(null);

  const hasData = (dataset.rowCount ?? 0) > 0;
  // 0건이 되면 펼침을 지운다 (WD-1837) — 펼치기 버튼이 꺼져 닫을 수 없고, 데이터가 다시 생길 때 저절로 열리지도 않아야 한다.
  // effect 가 아니라 렌더 중에 지운다: effect 는 옛 패널을 한 번 더 그린 뒤에 돈다.
  if (!hasData && expandedColumnId !== null) setExpandedColumnId(null);
  const deleteColumn = useDeleteColumn(datasetId);
  const reorderColumns = useReorderColumns(datasetId);

  // 순서 저장이 끝날 때까지 보여 줄 필드 순서(id) — 목록째 들지 않고 순서만 들어, 그사이 설명이 저장돼도 옮긴 순서와 새 설명이 함께 보인다.
  // 끝나면 성공했을 땐 상세 캐시가 이미 새 순서이고(useReorderColumns), 실패했을 땐 서버 순서로 돌아간다 (WD-1789)
  // 저장 중인 순서는 이 화면의 mutation 이 아니라 mutation 캐시에서 읽는다 — 탭을 옮겼다 와도 바꾼 순서와 잠금이 남는다 (WD-1816)
  const pendingOrder = usePendingColumnOrder(datasetId);
  const localColumns = React.useMemo(
    () => (pendingOrder ? applyColumnOrder(dataset.columns, pendingOrder) : dataset.columns),
    [dataset.columns, pendingOrder],
  );

  const moveColumn = useCallback(
    (index: number, direction: 'up' | 'down') => {
      const newIndex = direction === 'up' ? index - 1 : index + 1;
      if (newIndex < 0 || newIndex >= localColumns.length) return;

      const order = localColumns.map((c) => c.id);
      [order[index], order[newIndex]] = [order[newIndex], order[index]];

      // 실패 알림과 재조회는 useReorderColumns 가 맡는다 (WD-1816)
      reorderColumns.mutate(order);
    },
    [localColumns, reorderColumns]
  );

  // 지금 고른 필드 — 늦게 끝난 삭제가 그사이 다른 필드를 골랐는지 견주는 데 쓴다 (WD-1870)
  const selectedIdRef = useRef<number | null>(null);
  const selectedId = selectedColumn?.id ?? null;
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const isMounted = useIsMounted();
  const deleteColumnHandler = useCallback(async () => {
    if (!selectedColumn) return;
    const { id, columnName } = selectedColumn;
    // 응답을 기다리는 사이 다른 필드를 골랐으면 열린 창·선택은 그 필드의 것이다. 탭·데이터셋을 떠난 경우도 무엇이
    // 지워졌는지 보이지 않으므로 알림에 이름을 넣는다 (WD-1870)
    const movedOn = () => !isMounted() || selectedIdRef.current !== id;
    try {
      await deleteColumn.mutateAsync(id);
      if (movedOn()) {
        toast.success(`「${columnName}」 필드가 삭제되었습니다.`);
        return;
      }
      toast.success('필드가 삭제되었습니다.');
      setDeleteColumnOpen(false);
      // 삭제 중에 같은 필드의 수정 창을 다시 열어 뒀으면 함께 닫는다 — 대상 없는 빈 창이 남지 않게 (WD-1870)
      setEditColumnOpen(false);
      setSelectedColumn(null);
    } catch (error) {
      if (movedOn()) toastColumnFailure(error, columnName, '필드 삭제');
      else handleApiError(error, '필드 삭제에 실패했습니다.');
    }
  }, [selectedColumn, deleteColumn, isMounted]);

  const editClick = useCallback((col: DatasetColumnResponse) => {
    setSelectedColumn(col);
    setEditColumnOpen(true);
  }, []);

  const deleteClick = useCallback((col: DatasetColumnResponse) => {
    setSelectedColumn(col);
    setDeleteColumnOpen(true);
  }, []);

  const toggleExpand = useCallback(
    (colId: number) => {
      if (!hasData) return;
      setExpandedColumnId((prev) => (prev === colId ? null : colId));
    },
    [hasData]
  );

  return {
    localColumns,
    expandedColumnId,
    selectedColumn,
    editingColumnId,
    addColumnOpen,
    setAddColumnOpen,
    editColumnOpen,
    setEditColumnOpen,
    deleteColumnOpen,
    setDeleteColumnOpen,
    setEditingColumnId,
    isReorderPending: pendingOrder !== null,
    handlers: {
      moveColumn,
      deleteColumn: deleteColumnHandler,
      editClick,
      deleteClick,
      toggleExpand,
    },
  };
}
