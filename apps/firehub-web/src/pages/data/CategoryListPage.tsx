import { zodResolver } from '@hookform/resolvers/zod';
import { Plus } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import { EditConflictDialog } from '@/components/EditConflictDialog';
import { PageHeading } from '@/components/PageHeading';
import { PendingSubmitButton } from '@/components/PendingSubmitButton';

import { categoriesApi } from '../../api/datasets';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { FormField } from '../../components/ui/form-field';
import { Input } from '../../components/ui/input';
import { SearchInput } from '../../components/ui/search-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { TableEmptyRow, TableErrorRow } from '../../components/ui/table-empty';
import { TableSkeletonRows } from '../../components/ui/table-skeleton';
import { LIST_SYNC_INTERVAL_MS } from '../../hooks/queries/listSync';
import {
  useCategories,
  useCreateCategory,
  useDatasetPermissions,
  useDeleteCategory,
  useUpdateCategory,
} from '../../hooks/queries/useDatasets';
import { useCloseGeneration } from '../../hooks/useCloseGeneration';
import { useConflictReload } from '../../hooks/useConflictReload';
import { hasVisibleRows, useListRetryFocus } from '../../hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { guardFormSubmit, useSubmitGuard } from '../../hooks/useSubmitGuard';
import { useWindowedRows, VIRTUALIZE_THRESHOLD } from '../../hooks/useWindowedRows';
import { handleApiError, handleLateApiError, isConflictError, isEditConflict, listLoadErrorProps } from '../../lib/api-error';
import { hasVisibleText } from '../../lib/text-rules';
import { cn, iGa } from '../../lib/utils';
import type { CategoryResponse } from '../../types/dataset';
import { CategoryRow, type CategoryRowProps } from './components/CategoryRow';
import { WindowSpacerRow } from './components/WindowSpacerRow';

/**
 * 카테고리 목록 정렬 옵션
 * - CategoryResponse 스키마는 id/name/description 만 제공하므로 정렬 키도 그 범위 내로 한정한다.
 * - 생성일/항목수 등은 백엔드 스키마 변경(parentId, displayOrder, createdAt 노출)이 필요하므로 후속 작업으로 분리.
 *   id 기반 정렬은 "생성순(autoincrement)"의 근사치로 사용한다.
 */
type SortKey = 'name-asc' | 'name-desc' | 'id-asc' | 'id-desc';

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'name-asc', label: '이름 (오름차순)' },
  { value: 'name-desc', label: '이름 (내림차순)' },
  { value: 'id-asc', label: '생성순 (오래된 순)' },
  { value: 'id-desc', label: '생성순 (최신 순)' },
];

/**
 * 카테고리 이름 중복(409) 시 이름 칸에 보이는 인라인 오류 문구 — 생성·수정 공통.
 * 카테고리 409 응답에는 code 가 없어 공용 applyDuplicateNameError(code DUPLICATE_NAME 필요)를 쓰지 못한다 —
 * 서버가 code 를 보내게 되면 그 헬퍼로 바꾼다.
 */
const DUPLICATE_NAME_MESSAGE = '이미 사용 중인 카테고리 이름입니다.';

/**
 * 409 가 돌아왔을 때 이름 칸이 아직 보낸 이름 그대로인가 (WD-905 리뷰 후속).
 * 요청이 도는 사이 이름을 고쳤거나(다른 이름이 중복으로 찍힘) 수정 폼이 다른 카테고리로 다시 채워졌으면
 * 지금 칸의 이름은 중복이 아니다 — 그때는 칸에 오류를 붙이지 않고(버튼이 잠기지 않게) 토스트로만 알린다.
 * 스키마가 이름을 trim 해서 보내므로 칸 값도 trim 해 견준다.
 */
const isSameSubmittedName = (currentName: string, submittedName: string) => currentName.trim() === submittedName;

const categorySchema = z.object({
  // trim() 없이 min(1)만 검사하면 공백만 있는 값(length >= 1)도 통과해
  // "생성" 버튼이 활성화되는 문제(#659)가 있어, trim() 후 길이를 검사하고
  // 제출 값도 trim된 문자열이 되도록 한다.
  name: z
    .string()
    .trim()
    // (WD-2067) trim 이 남기는 보이지 않는 글자(U+200B 등)만인 이름도 빈 이름으로 막는다 — 서버 판정과 같다
    .refine(hasVisibleText, '카테고리 이름을 입력해주세요.')
    .max(50, '카테고리 이름은 50자 이하여야 합니다.'),
  description: z.string().max(255, '설명은 255자 이하여야 합니다.').optional(),
});

type CategoryFormData = z.infer<typeof categorySchema>;

/**
 * 카테고리 행 목록 (WD-1987) — 행이 30개를 넘으면 스크롤 화면 근처 행만 그리고 위아래·사이를 빈 줄로 채운다.
 * 가상화 상태(보이는 범위)가 바뀌면 이 컴포넌트만 다시 그려지고, 이미 그린 행은 memo 로 건너뛴다.
 */
function CategoryRowsWindow({
  categories,
  tbody,
  pinnedIds,
  canWrite,
  canDelete,
  colSpan,
  onEdit,
  onDelete,
}: {
  categories: CategoryResponse[];
  /** 표의 열 수 — 빈 줄이 전체 폭을 덮는다 */
  colSpan: number;
  tbody: HTMLTableSectionElement | null;
  /** 수정 창을 연(마지막으로 연) 행 — 화면 밖이어도 그려 둔다(닫을 때 초점이 그 행의 편집 버튼으로 돌아가야 한다) */
  pinnedIds: readonly number[];
  canWrite: boolean;
  canDelete: boolean;
  onEdit: CategoryRowProps['onEdit'];
  onDelete: CategoryRowProps['onDelete'];
}) {
  // 행 키를 카테고리 id 로 — 정렬·검색으로 순서가 바뀌어도 잰 높이·초점 유지가 그 행을 따라간다
  const getItemKey = useCallback((i: number) => categories[i]?.id ?? i, [categories]);
  const windowed = useWindowedRows(categories.length, tbody, getItemKey, pinnedIds);
  return (
    <>
      {windowed.padTop > 0 && <WindowSpacerRow height={windowed.padTop} colSpan={colSpan} />}
      {windowed.items.flatMap(({ index, gapBefore }) => {
        const category = categories[index];
        return [
          // 초점·고정 행을 범위 밖에 남긴 경우에만 그 사이 높이를 채운다
          gapBefore > 0 && <WindowSpacerRow key={`gap-${category.id}`} height={gapBefore} colSpan={colSpan} />,
          <CategoryRow
            key={category.id}
            category={category}
            canWrite={canWrite}
            canDelete={canDelete}
            onEdit={onEdit}
            onDelete={onDelete}
            // 가상화 중에만 행 번호·실제 높이 측정을 붙인다(30행 이하는 지금과 같은 DOM)
            windowIndex={windowed.virtual ? index : undefined}
            measureRow={windowed.virtual ? windowed.measureRow : undefined}
          />,
        ];
      })}
      {windowed.padBottom > 0 && <WindowSpacerRow height={windowed.padBottom} colSpan={colSpan} />}
    </>
  );
}

export default function CategoryListPage() {
  // WD-985: 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<CategoryResponse | null>(null);
  // 검색어/정렬 상태 — 클라이언트 사이드에서만 적용 (백엔드 변경 없음)
  // 검색어는 SearchInput 이 입력이 멈춘 뒤(debounceMs) 넘겨준 값이라 여기서 다시 늦추지 않는다 (WD-815)
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('name-asc');

  // WD-1600: 머무는 동안 다른 세션의 생성·삭제가 목록에 반영되도록 주기 재조회한다
  const {
    data: categories,
    isLoading,
    isPending,
    isError,
    isFetching,
    isPaused,
    error,
    errorUpdatedAt,
    refetch,
  } = useCategories({ refetchInterval: LIST_SYNC_INTERVAL_MS });
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 「카테고리가 없습니다」 대신 연결 대기로 그린다(WD-971)
  const { waiting, offline } = useOfflinePaused({ data: categories, isPaused });

  // 「다시 시도」 포커스(WD-1035): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다. 403 은 버튼을 두지 않는다
  const { tableProps, retryAction, staleBanner } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    data: categories,
    error,
    errorUpdatedAt,
    refetch,
  });

  // 필터·검색 빈 상태 문구가 같은 기준을 쓰게 한 곳에서 다듬는다
  const trimmedSearch = search.trim();

  /**
   * 검색·정렬을 클라이언트에서 적용한 결과 목록.
   * - 검색은 이름·설명 부분일치 (대소문자 무시).
   * - 정렬은 SORT_OPTIONS 정의에 따른 안정적 비교 (이름은 localeCompare로 한국어 자모 정렬).
   * - useMemo: categories/검색어/정렬키 변경 시에만 재계산하여 행 렌더 비용 최소화.
   */
  const visibleCategories = useMemo(() => {
    if (!categories) return [];
    const keyword = trimmedSearch.toLowerCase();
    const filtered = keyword
      ? categories.filter((c) => {
          const name = c.name.toLowerCase();
          const desc = (c.description ?? '').toLowerCase();
          return name.includes(keyword) || desc.includes(keyword);
        })
      : categories;
    // slice() 로 원본 보존 후 정렬 — TanStack Query 캐시 객체를 직접 변형하지 않기 위함
    const sorted = filtered.slice();
    switch (sortKey) {
      case 'name-asc':
        sorted.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
        break;
      case 'name-desc':
        sorted.sort((a, b) => b.name.localeCompare(a.name, 'ko'));
        break;
      case 'id-asc':
        sorted.sort((a, b) => a.id - b.id);
        break;
      case 'id-desc':
        sorted.sort((a, b) => b.id - a.id);
        break;
    }
    return sorted;
  }, [categories, trimmedSearch, sortKey]);

  // 검색이 적용된 상태에서 결과가 0건일 때만 별도 안내를 노출 (전체 빈 상태와 구분)
  const isFiltering = trimmedSearch.length > 0;
  const hasResults = visibleCategories.length > 0;
  // tbody 가 그릴 갈래 — 아래 tbody 와 aria-rowcount·aria-rowindex·table-fixed 가 이 값 하나를 함께 쓴다(WD-1987).
  // 'rows' 가 아닌데 전체 행 수를 알리면 보조기술이 없는 행을 센다
  const bodyState: 'loading' | 'offline' | 'error' | 'rows' | 'empty' =
    isLoading || waiting
      ? 'loading'
      : offline
        ? 'offline'
        : isError && !hasVisibleRows(categories)
          ? 'error'
          : hasResults
            ? 'rows'
            : 'empty';
  // 가상화 중(30행 초과) — 행 수 이하 화면은 DOM·열 폭을 지금과 똑같이 둔다
  const virtualRows = bodyState === 'rows' && visibleCategories.length > VIRTUALIZE_THRESHOLD;
  // tbody 요소를 상태로 둔다(callback ref) — 행 목록이 tbody 와 같은 커밋에 마운트돼도 요소가 생기면 훅의 effect 가 다시 돌게 (WD-1987)
  const [tbodyEl, setTbodyEl] = useState<HTMLTableSectionElement | null>(null);
  // 로딩이 끝났는데 보일 행이 없을 때만 개수 낭독을 멈춘다 — 로딩 중(스켈레톤)에는 빈 상태 안내가 없으므로 (WD-815)
  // 연결 대기 스켈레톤(waiting)도 로딩처럼 취급하고, 오프라인 안내 행은 빈 상태 안내처럼 개수 낭독을 멈춘다(WD-971)
  const countSilenced = !isLoading && !waiting && !hasResults;
  const totalCount = categories?.length ?? 0;
  // WD-1035: 받은 목록이 없으면(첫 로딩·연결 대기·조회 실패) 「0개」 가 거짓 정보가 되므로 개수 노드를 그리지 않는다(영역은 남겨 둔다).
  // 재조회 실패여도 받아 둔 목록이 있으면 그 개수는 그대로 보인다.
  const countHidden = !categories;
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  // 마지막 수정 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 띄운다 (WD-1953)
  const [editConflict, setEditConflict] = useState(false);
  const { fetchLatest } = useConflictReload(editConflict);
  // 저장 응답이 수정 창을 닫은(다른 카테고리를 연) 뒤에 왔는지 가른다
  const { capture: captureEditClose } = useCloseGeneration(editingCategory !== null);
  // 덮어쓰기가 칸 오류(이름 중복·검증)로 막혀 충돌 창이 닫힐 때 포커스를 보낼 칸
  const focusOnConflictCloseRef = useRef<keyof CategoryFormData | null>(null);
  // 늦게 끝난 저장이 「지금」 열린 수정 창을 알 수 있게 둔다 — 저장 핸들러의 editingCategory 는 누를 때의 값이다 (WD-1953)
  const editingRef = useRef<CategoryResponse | null>(null);
  useEffect(() => {
    editingRef.current = editingCategory;
  }, [editingCategory]);
  const deleteCategory = useDeleteCategory();
  // 쓰기 진입점 노출 — 서버 DatasetCategoryController 가 생성·수정은 dataset:write, 삭제는 dataset:delete 를 요구한다(WD-144).
  // 조회 전용 사용자가 누르고 나서야 403 을 받지 않게 같은 코드로 나눠 숨긴다. 권한 조회 중에는 둘 다 false 라 그리지 않는다.
  const { canWriteDataset: canWriteCategory, canDeleteDataset: canDeleteCategory } = useDatasetPermissions();
  // 편집·삭제 둘 다 없으면 빈 칸만 남는 「작업」 열을 통째로 뺀다(데이터셋 필드 탭 WD-139 와 같다)
  const showActions = canWriteCategory || canDeleteCategory;
  const columnCount = showActions ? 3 : 2;

  // mode: 'onChange' — 입력 즉시 isValid 상태가 반영되어 저장 버튼 비활성화 동작에 사용
  const createForm = useForm<CategoryFormData>({
    resolver: zodResolver(categorySchema),
    mode: 'onChange',
  });

  // (WD-809) 생성 버튼이 꺼진 이유 안내 — 이름에 보이는 글자가 없어(WD-2067, 스키마와 같은 판정) 비어 있고 아직 오류 문구가 없을 때만 보인다.
  // 오류 문구와 겹치지 않게 하고, #49 의 비활성 동작은 그대로 두면서 이유를 문구로 알린다.
  // watch() 대신 useWatch 를 쓰고(React Compiler 린트 경고 회피) compute 로 「비었는가」만 구독해,
  // 글자마다가 아니라 빈 상태가 바뀔 때만 다시 그린다(WD-812 와 같은 방식).
  const createNameEmpty = useWatch({
    control: createForm.control,
    name: 'name',
    compute: (v) => !hasVisibleText(v),
  });
  const showCreateNameHint = createNameEmpty && !createForm.formState.errors.name;

  // (WD-905 리뷰 후속) 409 로 붙인 서버 이름 오류가 남아 있는가.
  // resolver 폼에서 setError 가 내린 isValid=false 는 다음 스키마 검사(다른 칸 입력)에서 true 로 돌아오지만,
  // 이름 칸 오류는 이름을 고칠 때만 지워진다. 그래서 설명만 고쳐도 버튼이 다시 켜져 같은 이름으로 또 보내게 된다 —
  // 서버 이름 오류가 남아 있는 동안은 버튼을 끈다(이름을 고치면 onChange 재검증이 오류를 지워 다시 켜진다).
  const createNameServerError = createForm.formState.errors.name?.type === 'server';

  // mode: 'onChange' — 수정 폼도 동일하게 실시간 유효성 반영
  const editForm = useForm<CategoryFormData>({
    resolver: zodResolver(categorySchema),
    mode: 'onChange',
  });
  // keepDirtyValues 가 고친 칸을 알려면 dirtyFields 를 렌더에서 읽어 구독해야 한다 (WD-1953)
  const { dirtyFields: editDirtyFields } = editForm.formState;
  void editDirtyFields;
  // (WD-2067 리뷰 후속) 보이지 않는 글자만으로 이미 저장된 이름을 열면 칸이 비어 보이고 「수정」이 꺼진다 —
  // 만들기 창과 같은 방식으로, 아직 오류 문구가 없을 때만 이유를 안내한다.
  const editNameEmpty = useWatch({
    control: editForm.control,
    name: 'name',
    compute: (v) => !hasVisibleText(v),
  });
  const showEditNameHint = editNameEmpty && !editForm.formState.errors.name;
  // 수정 폼도 같은 이유로 서버 이름 오류가 남아 있으면 「수정」을 끈다 (WD-905 리뷰 후속)
  const editNameServerError = editForm.formState.errors.name?.type === 'server';

  /**
   * 카테고리 생성 핸들러
   * - 409 Conflict(중복 이름) 오류 시 이름 칸 인라인 오류로 안내한다.
   * - 그 외 오류는 범용 에러 핸들러로 처리한다.
   */
  const handleCreate = async (data: CategoryFormData) => {
    try {
      await createCategory.mutateAsync(data);
      toast.success('카테고리가 생성되었습니다.');
      setIsCreateOpen(false);
      createForm.reset();
    } catch (error) {
      if (isConflictError(error) && isSameSubmittedName(createForm.getValues('name'), data.name)) {
        // 토스트 대신 이름 칸 인라인 오류로 알리고 칸에 포커스한다(재입력 유도)
        createForm.setError('name', { type: 'server', message: DUPLICATE_NAME_MESSAGE }, { shouldFocus: true });
      } else {
        handleApiError(error, '카테고리 생성에 실패했습니다.');
      }
    }
  };

  /** 덮어쓰기가 칸 오류로 막히면 충돌 창을 닫는다 — 열어 두면 칸 오류가 뒤에 가려 반응이 없어 보인다 (WD-1953) */
  const closeConflictForField = (field: keyof CategoryFormData) => {
    focusOnConflictCloseRef.current = field;
    setEditConflict(false);
  };

  /**
   * 저장 중에 닫고 같은 카테고리를 다시 연 창에 저장 결과를 반영한다(WD-1953) — 그 창의 기준은 옛 값이라 그대로 두면
   * 다음 저장이 내 저장과 충돌한다. 기준을 저장한 값으로 올리고, 고치지 않은 칸만 저장한 값으로 채운다.
   */
  const adoptSaved = (id: number, saved: CategoryFormData) => {
    const open = editingRef.current;
    if (open?.id !== id) return;
    setEditingCategory({ ...open, name: saved.name, description: saved.description ?? null });
    editForm.reset(
      { name: saved.name, description: saved.description ?? '' },
      { keepDirtyValues: true, keepErrors: true },
    );
  };

  /**
   * 카테고리 수정 핸들러. force 면 expected 를 빼고 보낸다 — 충돌 창의 「내 변경으로 덮어쓰기」(WD-1953).
   * - 편집 충돌(409 EDIT_CONFLICT)은 충돌 창으로 고르게 한다. 이름 중복 409 에는 code 가 없어 먼저 가른다.
   * - 409 Conflict(중복 이름) 오류 시 이름 칸 인라인 오류로 안내한다.
   * - 수정 창을 떠난 뒤 온 오류는 어느 카테고리인지 알 수 있게 이름을 넣은 토스트로, 그 외 오류는 범용 에러 핸들러(토스트)로 알린다.
   */
  const handleUpdate = async (data: CategoryFormData, force: boolean) => {
    if (!editingCategory) return;
    const { isStale } = captureEditClose();
    // 창을 열 때의 사본이라 그 뒤 목록이 재조회돼도 화면에서 본 값 그대로다
    const { id, name, description } = editingCategory;
    try {
      await updateCategory.mutateAsync({ id, data: force ? data : { ...data, expected: { name, description } } });
      toast.success('카테고리가 수정되었습니다.');
      // 그사이 닫았거나 다른 카테고리를 열었으면 지금 창은 닫지 않는다 — 같은 카테고리를 다시 연 창만 기준을 맞춘다
      if (isStale()) {
        adoptSaved(id, data);
        return;
      }
      setEditConflict(false);
      // 폼은 여기서 되돌리지 않는다 — 열 때마다 새로 채우고, 지금 되돌리면 닫히는 동안 옛 이름과 안내가 깜빡인다 (WD-2067)
      setEditingCategory(null);
    } catch (error) {
      if (isStale()) {
        // 실패한 이름 바꾸기는 표에 옛 이름이 남아 있으므로 원래 이름으로 알린다
        handleLateApiError(error, `「${name}」 카테고리 수정에 실패했습니다`);
        return;
      }
      if (isEditConflict(error)) {
        focusOnConflictCloseRef.current = null;
        setEditConflict(true);
        return;
      }
      if (isConflictError(error) && isSameSubmittedName(editForm.getValues('name'), data.name)) {
        // 덮어쓰기가 막힌 것이면 충돌 창을 닫아야 칸 오류가 보인다 — 포커스는 창이 닫힐 때 옮긴다
        if (force) closeConflictForField('name');
        // 토스트 대신 이름 칸 인라인 오류로 알리고 칸에 포커스한다(재입력 유도)
        editForm.setError('name', { type: 'server', message: DUPLICATE_NAME_MESSAGE }, { shouldFocus: !force });
        return;
      }
      handleApiError(error, '카테고리 수정에 실패했습니다.');
    }
  };

  // 기본 저장과 충돌 창의 「덮어쓰기」가 같은 잠금을 쓴다 — 한쪽이 진행 중일 때 다른 쪽이 PUT 을 또 보내지 않게
  const guardEditSubmit = useSubmitGuard();
  // 누를 때 감싼다 — 저장 핸들러가 ref 를 읽어, 렌더 중에 넘기면 react-hooks/refs 에 걸린다
  const saveEdit = (force: boolean, event?: FormEvent<HTMLFormElement>) =>
    guardFormSubmit(
      guardEditSubmit,
      editForm.handleSubmit,
      (data) => handleUpdate(data, force),
      // 덮어쓰기를 누른 때의 입력이 검증에 걸리면(저장 중에 고친 경우) 첫 오류 칸을 보인다
      (errors) => {
        if (force) closeConflictForField(Object.keys(errors)[0] as keyof CategoryFormData);
      },
    )(event);

  /**
   * 충돌 창의 「다시 불러오기」(WD-1953) — 최신 값으로 입력값과 기준을 함께 바꾸고(내 변경은 버린다) 수정 창은 열어 둔다.
   * 그사이 카테고리가 지워졌으면 안내하고 수정 창까지 닫는다.
   */
  const handleReloadLatest = async () => {
    if (!editingCategory) return;
    try {
      const list = await fetchLatest(['categories'], () => categoriesApi.getCategories().then((r) => r.data));
      // 그사이 충돌 창이 닫혔다
      if (!list) return;
      setEditConflict(false);
      const latest = list.find((c) => c.id === editingCategory.id);
      if (!latest) {
        toast.error('카테고리를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
        setEditingCategory(null);
        return;
      }
      openEditDialog(latest);
      toast.info('최신 내용을 불러왔습니다.');
    } catch (error) {
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
    }
  };

  // 행(CategoryRow, memo)에 넘기는 두 콜백은 참조를 고정한다 (WD-1987) — 뮤테이션 결과·폼 객체는 렌더마다 바뀔 수 있어
  // 안정된 함수(mutateAsync·reset)만 의존한다
  const { mutateAsync: deleteCategoryAsync } = deleteCategory;
  const handleDelete = useCallback(
    async (id: number, name: string) => {
      try {
        await deleteCategoryAsync(id);
        toast.success(`카테고리 "${name}"${iGa(name)} 삭제되었습니다.`);
      } catch (error) {
        handleApiError(error, '카테고리 삭제에 실패했습니다.');
      }
    },
    [deleteCategoryAsync],
  );

  // 마지막으로 수정 창을 연 행은 화면 밖이어도 그려 둔다 (WD-1987) — 창을 닫는 렌더에서 바로 풀면, 창이 초점을 편집 버튼에
  // 돌려주기 전에 그 행이 DOM 에서 빠질 수 있어 다음 수정 창을 열 때까지 유지한다(더 그리는 행은 하나다)
  const [pinnedEditId, setPinnedEditId] = useState<number | null>(null);
  const pinnedRowIds = useMemo(() => (pinnedEditId === null ? [] : [pinnedEditId]), [pinnedEditId]);

  const { reset: resetEditForm } = editForm;
  const openEditDialog = useCallback(
    (category: CategoryResponse) => {
      setEditingCategory(category);
      setPinnedEditId(category.id);
      resetEditForm({
        // 보이지 않는 글자만인 이름은 빈 칸으로 연다 — 비어 보이는 칸에 이어 입력하면 그 글자가 새 이름에 섞여 저장된다 (WD-2067)
        name: hasVisibleText(category.name) ? category.name : '',
        description: category.description || '',
      });
    },
    [resetEditForm],
  );

  // WD-904: 헤더 버튼과 빈 목록 CTA 가 같은 동작(폼 초기화 후 만들기 창 열기)을 하도록 한 함수로 묶는다
  const openCreateDialog = () => {
    createForm.reset();
    setIsCreateOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeading>카테고리 관리</PageHeading>
        {canWriteCategory && (
          <Button onClick={openCreateDialog}>
            <Plus className="h-4 w-4" />
            새 카테고리
          </Button>
        )}
      </div>

      {/* 검색·정렬 툴바 — 클라이언트 사이드 필터/정렬 (백엔드 호출 없음) */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* WD-815: 0건 안내(TableEmptyRow)와 개수 영역이 라이브 리전이라, 글자마다 다시 읽히지 않게 입력이 멈춘 뒤 거른다 */}
        <SearchInput
          placeholder="이름 또는 설명으로 검색..."
          inputRef={searchInputRef}
          aria-label="카테고리 검색"
          debounceMs={300}
          value={search}
          onChange={setSearch}
        />
        <div className="flex items-center gap-2">
          {/* 0건이면 표 안 status 가 안내를 읽으므로 개수는 aria-hidden 노드로 바꿔 두 번 읽히지 않게 한다(이 화면만 개수 라이브 리전이 있다).
              aria-live 값을 껐다 켜면 켜지는 렌더의 변화가 빠질 수 있어 영역은 늘 polite 로 두고 key 로 노드를 갈아 끼운다 (WD-815) */}
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {!countHidden && (
              <span key={countSilenced ? 'silenced' : 'announced'} aria-hidden={countSilenced ? true : undefined}>
                {isFiltering ? `${visibleCategories.length} / ${totalCount}` : `${totalCount}개`}
              </span>
            )}
          </span>
          <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
            <SelectTrigger className="w-[180px]" aria-label="정렬 기준">
              <SelectValue placeholder="정렬" />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
      {/* WD-634: 긴 값 상한 = (표 폭 100cqw − --k) × 몫. --k = 짧은 칸 선언 폭(작업) + 긴 값 칸 여백
          WD-650: 작업 열은 쓰기·삭제 권한이 있을 때만 그리므로, 없을 때 그 폭(7.5rem)을 빼면 긴 값이 쓸 폭이 그만큼 줄어 필요 이상으로 잘린다.
          Tailwind 는 소스의 문자열 그대로만 클래스를 만들므로 두 값을 온전한 클래스 문자열로 둔다. */}
      <div
        className={`@container ${showActions ? '[--k:calc(7.5rem_+_2rem)]' : '[--k:2rem]'} rounded-md border`}
      >
        <Table
          {...tableProps}
          // WD-1987: 가상화 중에는 DOM 에 일부 행만 있으므로 전체 행 수(머리 행 포함)를 보조기술에 알리고,
          // 스크롤로 긴 이름·설명 행이 들고 날 때 열 폭이 흔들리지 않게 고정 레이아웃으로 둔다
          aria-rowcount={virtualRows ? visibleCategories.length + 1 : undefined}
          // 훅이 준 className(초점 복귀 윤곽)을 덮지 않게 합친다
          className={cn(tableProps.className, virtualRows && 'table-fixed')}
        >
          <TableHeader>
            <TableRow aria-rowindex={virtualRows ? 1 : undefined}>
              {/* WD-1987: 고정 레이아웃의 이름 열 폭 = 이름 글자 상한(--k 를 뺀 폭의 0.32) + 칸 여백 1rem.
                  표 전체의 32% 로 잡으면 「작업」 열 몫까지 가져가 설명이 상한보다 먼저 잘린다 */}
              <TableHead className={virtualRows ? 'w-[calc((100cqw_-_var(--k))_*_0.32_+_1rem)]' : undefined}>이름</TableHead>
              <TableHead>설명</TableHead>
              {showActions && <TableHead className="w-[7.5rem]">작업</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody ref={setTbodyEl}>
            {bodyState === 'loading' ? (
              <TableSkeletonRows columns={columnCount} rows={3} />
            ) : bodyState === 'offline' ? (
              // 실패가 아닌 중립 대기 상태라 role=status(polite)로 알린다. 연결되면 자동 재조회하므로 버튼은 두지 않는다(WD-971).
              <TableEmptyRow colSpan={columnCount} message={offlineListMessage('카테고리')} />
            ) : bodyState === 'error' ? (
              // 목록 조회 실패 — 0건 안내로 오해되지 않게 실패 안내를 보인다. 보이는 행이 있는 재조회 실패는 이 분기를 지나 유지한다 (WD-1035·WD-1422).
              // 캐시된 빈 목록([])도 보이는 행이 없으므로 오류 행 — 훅 showRetry 와 같은 보이는 행 기준이라 빈 목록 재조회 실패에 「다시 시도」가 보인다 (WD-1422)
              <TableErrorRow
                colSpan={columnCount}
                {...listLoadErrorProps(error, '카테고리')}
                action={retryAction}
              />
            ) : bodyState === 'rows' ? (
              // WD-1987: 행 목록은 따로 그린다 — 스크롤로 보이는 범위가 바뀔 때 페이지 전체가 다시 그려지지 않게.
              // 인쇄도 화면 근처 행만 나온다(30행 초과일 때) — 데이터셋 목록과 같은 제약.
              <CategoryRowsWindow
                categories={visibleCategories}
                tbody={tbodyEl}
                pinnedIds={pinnedRowIds}
                canWrite={canWriteCategory}
                canDelete={canDeleteCategory}
                colSpan={columnCount}
                onEdit={openEditDialog}
                onDelete={handleDelete}
              />
            ) : (
              <TableEmptyRow
                colSpan={columnCount}
                resetFocusRef={searchInputRef}
                // WD-904: 다른 목록과 같은 공용 빈 상태 — 검색 중엔 다듬은 검색어 문구·「검색 초기화」(공백만이면 검색 아님),
                // 실제 0건엔 message 와 쓰기 권한(WD-144)일 때만 만들기 CTA. 검색어 문구가 바뀌면 다시 낭독되므로 announceKey 는 두지 않는다.
                message="카테고리가 없습니다."
                searchKeyword={isFiltering ? trimmedSearch : undefined}
                onResetSearch={isFiltering ? () => setSearch('') : undefined}
                emptyAction={
                  canWriteCategory ? (
                    <Button size="sm" variant="outline" onClick={openCreateDialog}>
                      <Plus className="h-4 w-4" />
                      새 카테고리 만들기
                    </Button>
                  ) : undefined
                }
              />
            )}
          </TableBody>
        </Table>
      </div>

      {/* Create Dialog */}
      <Dialog open={isCreateOpen} onOpenChange={(open) => { if (!open) setIsCreateOpen(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>새 카테고리</DialogTitle>
            <DialogDescription className="sr-only">새 데이터셋 카테고리를 생성합니다.</DialogDescription>
          </DialogHeader>
          <form onSubmit={createForm.handleSubmit(handleCreate)} className="space-y-4">
            <FormField
              label="이름"
              htmlFor="create-name"
              required
              hint={showCreateNameHint ? '이름을 입력하면 만들 수 있습니다.' : undefined}
              error={createForm.formState.errors.name?.message}
            >
              <Input
                id="create-name"
                {...createForm.register('name')}
                placeholder="카테고리 이름"
              />
            </FormField>
            {/* WD-1340: 스키마의 255자 초과 메시지를 칸 아래에 보여 버튼이 꺼진 이유를 알린다 */}
            <FormField
              label="설명"
              htmlFor="create-description"
              error={createForm.formState.errors.description?.message}
            >
              <Input
                id="create-description"
                {...createForm.register('description')}
                placeholder="카테고리 설명 (선택사항)"
              />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>
                취소
              </Button>
              {/* isValid: 필수 필드(이름)가 비어 있으면 버튼 비활성화(#49 유지). 이유는 이름 칸의 안내 문구로 보인다 (WD-809)
                  서버 이름 중복 오류가 남아 있어도 끈다 — 이름을 고쳐야 다시 보낼 수 있다 (WD-905)
                  설명 255자 초과도 끈다 — 이유는 설명 칸 문구(WD-1340) */}
              <Button
                type="submit"
                disabled={createCategory.isPending || !createForm.formState.isValid || createNameServerError}
              >
                만들기
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={!!editingCategory} onOpenChange={(open) => { if (!open) setEditingCategory(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>카테고리 수정</DialogTitle>
            <DialogDescription className="sr-only">데이터셋 카테고리 정보를 수정합니다.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => saveEdit(false, event)} className="space-y-4">
            <FormField
              label="이름"
              htmlFor="edit-name"
              required
              hint={showEditNameHint ? '이름을 입력하면 수정할 수 있습니다.' : undefined}
              error={editForm.formState.errors.name?.message}
            >
              <Input
                id="edit-name"
                {...editForm.register('name')}
                placeholder="카테고리 이름"
              />
            </FormField>
            {/* WD-1340: 스키마의 255자 초과 메시지를 칸 아래에 보여 버튼이 꺼진 이유를 알린다 */}
            <FormField
              label="설명"
              htmlFor="edit-description"
              error={editForm.formState.errors.description?.message}
            >
              <Input
                id="edit-description"
                {...editForm.register('description')}
                placeholder="카테고리 설명 (선택사항)"
              />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditingCategory(null)}>
                취소
              </Button>
              {/* isValid: 필수 필드(이름)가 비어 있으면 수정 버튼 비활성화. 서버 이름 중복 오류가 남아 있어도 끈다 (WD-905)
                  설명 255자 초과도 끈다 — 이유는 설명 칸 문구(WD-1340) */}
              {/* 저장 중은 aria-disabled 로 잠근다 — disabled 면 초점이 body 로 떨어져 충돌 창을 닫은 뒤 돌아올 자리가 없다 (WD-1953) */}
              <PendingSubmitButton
                pending={updateCategory.isPending}
                disabled={!editForm.formState.isValid || editNameServerError}
              >
                수정
              </PendingSubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>

        {/* 편집 충돌 안내 창(WD-1953) — 저장이 409 EDIT_CONFLICT 로 거부되면 수정 창 위에 뜬다 */}
        <EditConflictDialog
          open={editConflict}
          onOpenChange={(next) => {
            if (!next) setEditConflict(false);
          }}
          resourceLabel="카테고리"
          onReload={handleReloadLatest}
          onOverwrite={() => saveEdit(true)}
          pending={updateCategory.isPending}
          onCloseAutoFocus={(event) => {
            // 덮어쓰기가 칸 오류로 막혀 닫힐 때만 기본 복귀(「수정」 버튼) 대신 그 칸으로 보낸다
            const field = focusOnConflictCloseRef.current;
            if (!field) return;
            focusOnConflictCloseRef.current = null;
            event.preventDefault();
            editForm.setFocus(field);
          }}
        />
      </Dialog>
    </div>
  );
}
