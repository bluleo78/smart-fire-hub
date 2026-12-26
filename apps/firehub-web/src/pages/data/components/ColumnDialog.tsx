import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { type FieldPath, useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { datasetsApi } from '../../../api/datasets';
import { EditConflictDialog } from '../../../components/EditConflictDialog';
import { PendingButton } from '../../../components/PendingButton';
import { PendingSubmitButton } from '../../../components/PendingSubmitButton';
import { RequiredMark } from '../../../components/RequiredMark';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import { linkedAriaProps } from '../../../components/ui/form-field-aria';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import {
  datasetDetailKey,
  useAddColumn,
  useColumnSavePending,
  useOnColumnSaved,
  useUpdateColumn,
} from '../../../hooks/queries/useDatasets';
import { useDataStoreFeatures } from '../../../hooks/queries/useDataStoreCapabilities';
import { useCloseGeneration } from '../../../hooks/useCloseGeneration';
import { useConflictReload } from '../../../hooks/useConflictReload';
import { useIsMounted } from '../../../hooks/useIsMounted';
import { offlineMessage } from '../../../hooks/useOnlineStatus';
import { guardFormSubmit, useSubmitGuard } from '../../../hooks/useSubmitGuard';
import { handleApiError, isEditConflict, isGoneError } from '../../../lib/api-error';
import { toColumnEditBase } from '../../../lib/column-edit-base';
import type { AddColumnFormData, UpdateColumnFormData } from '../../../lib/validations/dataset';
import {
  FIELD_NAME_DUPLICATE_MESSAGE,
  FIELD_NAME_MESSAGES,
  makeDatasetColumnSchema,
  makeUpdateColumnSchema,
  reservedColumnNameError,
} from '../../../lib/validations/dataset';
import type { ColumnEditBase, DatasetColumnResponse } from '../../../types/dataset';
import { toastColumnFailure } from '../column-failure-toast';
import { ColumnTypeSelect } from './ColumnTypeSelect';

interface ColumnDialogProps {
  mode: 'add' | 'edit';
  datasetId: number;
  column?: DatasetColumnResponse | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasData?: boolean;
  /** 데이터셋의 현재 필드 목록 — 필드명 중복을 서버 왕복 전에 막는 데 쓴다 (WD-99). */
  existingColumns?: Pick<DatasetColumnResponse, 'id' | 'columnName'>[];
}

const DEFAULT_VALUES: AddColumnFormData = {
  columnName: '',
  displayName: '',
  dataType: 'TEXT',
  maxLength: undefined,
  isNullable: true,
  isIndexed: false,
  isPrimaryKey: false,
  description: '',
};

/** 필드 값으로 폼을 채울 값 */
const toFormValues = (column: DatasetColumnResponse): AddColumnFormData => ({
  columnName: column.columnName,
  displayName: column.displayName || '',
  dataType: column.dataType as AddColumnFormData['dataType'],
  maxLength: column.maxLength ?? undefined,
  isNullable: column.isNullable,
  isIndexed: column.isIndexed,
  isPrimaryKey: column.isPrimaryKey,
  description: column.description || '',
});

/**
 * next 를 새 기준으로 하되 고친 칸(edited)만 prev 의 값을 남긴다 (WD-1953).
 * 타입을 고쳤으면 길이도 남긴다 — VARCHAR 가 아니게 되면 길이 칸이 사라져, 그사이 남이 바꾼 길이를 못 본 채 지우게 된다
 */
const keepBaseFields = (next: ColumnEditBase, prev: ColumnEditBase, edited: string[]): ColumnEditBase => ({
  ...next,
  ...Object.fromEntries(
    Object.entries(prev).filter(
      ([key]) => edited.includes(key) || (key === 'maxLength' && edited.includes('dataType')),
    ),
  ),
});

/** 저장은 됐지만 새 필드 값을 아직 받지 못해 수정이 잠긴 까닭 (WD-1870) */
const RELOAD_MESSAGE = {
  offline: offlineMessage('저장한 뒤의 필드 정보를'),
  loading: '저장한 뒤의 필드 정보를 불러오는 중입니다.',
  gone: '이 데이터셋은 삭제되었거나 볼 수 없게 되어 필드를 수정할 수 없습니다.',
  failed: '저장한 뒤의 필드 정보를 불러오지 못했습니다. 다시 불러와야 수정할 수 있습니다.',
};

export function ColumnDialog({
  mode,
  datasetId,
  column,
  open,
  onOpenChange,
  hasData = false,
  existingColumns = [],
}: ColumnDialogProps) {
  const title = mode === 'add' ? '필드 추가' : '필드 수정';
  const submitLabel = mode === 'add' ? '추가' : '수정';
  const submittingLabel = mode === 'add' ? '추가 중...' : '수정 중...';

  // 저장소 GEOMETRY 지원 여부 — 조회 전·실패 시 지원으로 취급한다. (WD-80)
  // VARCHAR 길이 상한도 저장소를 따른다(WD-636, PG 10000·Tibero 4000 — 조회 전·실패 시 10000).
  const { geometrySupported, maxVarcharLength } = useDataStoreFeatures();
  const addColumn = useAddColumn(datasetId);
  const updateColumn = useUpdateColumn();
  const queryClient = useQueryClient();

  // 다른 필드의 창을 거쳐 다시 연 창도 앞 저장과 재조회가 끝날 때까지 잠근다 — 추가 창은 필드가 없어 늘 풀려 있다 (WD-1870)
  const { pending: waitingForSave, reload, refetch } = useColumnSavePending(datasetId, column?.id);

  // PostgreSQL은 GEOMETRY ↔ 다른 타입 간 CAST를 지원하지 않아 백엔드가 항상 거부한다.
  // edit 모드에서는 애초에 성공할 수 없는 선택을 UI 단에서 막는다 (#539).
  const isCurrentColumnGeometry = mode === 'edit' && column?.dataType === 'GEOMETRY';

  // 데이터가 있는 데이터셋에 NOT NULL 필드를 추가하면 기존 행이 채울 값이 없어 서버가 항상 거부한다 (WD-99).
  // 실패할 선택을 미리 막도록 추가 모드에서는 「NULL 허용」을 켠 채 잠근다(수정 모드의 데이터 보유 잠금과 같은 판정 = 행 수).
  const isNullableLockedForData = mode === 'add' && hasData;

  // 수정 모드에서 데이터가 있으면 필드명·최대 길이가 잠기고, 타입은 GEOMETRY 컬럼일 때도 잠긴다.
  // disabled 와 aria-required 가 같은 변수에서 나오도록 한 곳에 둔다 — 잠긴 칸은 입력할 수 없으므로 필수로 알리지 않는다(WD-964)
  const nameLocked = mode === 'edit' && hasData;
  const maxLengthLocked = mode === 'edit' && hasData;
  const typeLocked = mode === 'edit' && (hasData || isCurrentColumnGeometry);

  // 저장소 상한·길이 잠금이 바뀔 때만 스키마를 다시 만든다(WD-636) — 추가 규칙은 생성 폼 컬럼과 같고 이름 안내만 「필드명」이다.
  const schema = useMemo(
    () =>
      mode === 'add'
        ? makeDatasetColumnSchema(maxVarcharLength, FIELD_NAME_MESSAGES)
        : makeUpdateColumnSchema(maxVarcharLength, {
            lengthLocked: maxLengthLocked,
            nameMessages: FIELD_NAME_MESSAGES,
          }),
    [mode, maxVarcharLength, maxLengthLocked],
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const validate = zodResolver(schema) as any;
  const form = useForm<AddColumnFormData>({
    // 길이 칸은 VARCHAR 일 때만 보인다 — 숨은 칸에 남은 NaN·범위 밖 값이 검증에 걸리면 안내 없이 제출이 막히므로
    // 검증·전송에서는 없는 값으로 본다. 폼 값은 그대로 둬 VARCHAR 로 돌아오면 친 길이가 남는다 (WD-1923)
    // 잠긴 길이 칸도 고칠 수 없으므로 같게 본다 — 서버는 없는 길이를 「안 바꿈」으로 받는다 (WD-1923)
    resolver: (values, context, options) =>
      validate(
        values.dataType === 'VARCHAR' && !maxLengthLocked ? values : { ...values, maxLength: undefined },
        context,
        options,
      ),
    defaultValues: DEFAULT_VALUES,
  });

  // keepDirtyValues 가 고친 칸을 알려면 dirtyFields 를 렌더에서 읽어 구독해야 한다 (WD-1870)
  const { isSubmitting, dirtyFields } = form.formState;
  void dirtyFields;
  const pending = isSubmitting || waitingForSave;

  // 화면 표시·전송에 쓰는 NULL 허용 값 — 잠금 상태면 폼 값과 무관하게 켠 상태다(잠금 전 값이 남아 있어도 실패할 요청을 만들지 않는다).
  const isNullable = isNullableLockedForData || form.watch('isNullable');

  // 늦게 끝난 저장을 가리는 데 쓴다 — 제출 뒤 창이 닫힌 적이 있는지, 창 컴포넌트가 아직 붙어 있는지 (WD-1870)
  const closeGeneration = useCloseGeneration(open);
  const isMounted = useIsMounted();
  // 보내고 응답을 기다리는 폼 값 — 기다리는 요청이 없으면 null (WD-1870)
  const sentRef = useRef<AddColumnFormData | null>(null);
  // 열려 있는 이 창에 필드 값을 이미 채웠는지 — 채운 뒤 필드 값이 바뀌면 사용자가 고친 칸은 지킨다 (WD-1870)
  const filledRef = useRef(false);
  // 저장할 때 expected 로 보낼 「이 창에서 본 값」. 앞 저장의 재조회를 기다리는 동안은 화면 값이 옛 값이라 방금 저장한 값이
  // 기준이다 — 옛 값이면 내 저장과 충돌하고, 재조회 값이면 그 틈에 남이 바꾼 값을 알림 없이 덮는다 (WD-1953)
  const baseRef = useRef<ColumnEditBase | null>(null);
  // 이 창이든 설명 칸이든 내 저장이 바꾼 칸은 본 값이다
  useOnColumnSaved(datasetId, column?.id, (changes) => {
    if (baseRef.current) baseRef.current = { ...baseRef.current, ...changes };
  });
  // 마지막 수정 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 띄운다 (WD-1953)
  const [editConflict, setEditConflict] = useState(false);
  const { fetchLatest } = useConflictReload(editConflict);
  // 덮어쓰기가 칸 검사에 걸려 충돌 창이 닫힐 때 포커스를 보낼 칸 (WD-1953)
  const focusOnConflictCloseRef = useRef<FieldPath<AddColumnFormData> | null>(null);

  // Populate form when editing an existing column
  useEffect(() => {
    // 저장 중에 다시 연 창은 보낸 값을 그대로 보인다. isSubmitting 을 의존성에 넣지 않는 까닭: 실패로 끝날 때
    // effect 가 다시 돌아 입력을 지운다 (WD-1870)
    const keepEdits = open && filledRef.current;
    filledRef.current = open;
    if (sentRef.current) {
      // 저장 중에 닫으면 다시 연 창에서 친 글을 버리고 보낸 값으로 되돌린다. form.reset 은 isSubmitting 까지 풀어
      // 저장 중 잠금이 사라져 보이므로 값만 되돌린다 (WD-1870)
      if (!open) {
        for (const [name, value] of Object.entries(sentRef.current)) {
          form.setValue(name as FieldPath<AddColumnFormData>, value, { shouldDirty: true });
        }
        form.clearErrors();
      }
      return;
    }
    if (mode === 'edit' && column && open) {
      const values = toFormValues(column);
      // 충돌 비교 기준(WD-1953) — 새로 채우면 채운 값, 열린 채 바뀌면 고친 칸만 앞 기준을 남긴다.
      // dirtyFields 는 아래 reset 전에 읽어야 한다. 고치지 않은 칸이 false 로 남아 있을 수 있어 값까지 본다
      const dirty: Partial<Record<string, unknown>> = form.formState.dirtyFields;
      const edited = Object.keys(dirty).filter((key) => dirty[key]);
      const shown = toColumnEditBase(column);
      baseRef.current = keepEdits && baseRef.current ? keepBaseFields(shown, baseRef.current, edited) : shown;
      // 고친 칸의 값을 남길 때는 그 칸의 오류도 남긴다 — 틀린 값만 남고 까닭이 사라지지 않게. 제출한 적이 있다는 상태도
      // 남겨야 바르게 고치는 즉시 오류가 사라진다 (WD-1870)
      form.reset(values, { keepDirtyValues: keepEdits, keepErrors: keepEdits, keepIsSubmitted: keepEdits });
    } else if (mode === 'add' && !open) {
      form.reset(DEFAULT_VALUES);
    }
  }, [column, open, mode, form]);

  // 창을 연 사이 데이터가 들어와 길이 칸이 잠기면 친 길이를 저장된 값으로 되돌린다 — 잠긴 길이는 보내지 않으므로
  // 그대로 두면 바뀌지 않은 길이가 바뀐 것처럼 보인 채 「수정되었습니다」로 끝난다. 위 채우기 effect 뒤에 있어야 한다 (WD-1923)
  useEffect(() => {
    if (open && maxLengthLocked) form.resetField('maxLength');
  }, [column, open, maxLengthLocked, form]);

  /** 덮어쓰기가 칸 검사에 걸리면 충돌 창을 닫는다 — 열어 두면 칸 오류가 뒤에 가려 반응이 없어 보인다 (WD-1953) */
  const closeConflictForField = (field: FieldPath<AddColumnFormData>) => {
    focusOnConflictCloseRef.current = field;
    setEditConflict(false);
  };

  /**
   * 이름 칸 사전 검사에 걸린 저장을 칸 오류로 돌리고 초점을 그 칸으로 보낸다 (WD-2108).
   * force 면 충돌 창이 닫히면서 초점을 옮기므로(onCloseAutoFocus) 여기서는 옮기지 않는다
   */
  const rejectName = (type: string, message: string, force: boolean) => {
    if (force) closeConflictForField('columnName');
    form.setError('columnName', { type, message }, { shouldFocus: !force });
  };

  /** 저장 처리. force 면 expected 를 빼고 보낸다 — 충돌 창의 「내 변경으로 덮어쓰기」(WD-1953) */
  const onSubmit = async (data: AddColumnFormData | UpdateColumnFormData, force: boolean) => {
    // 버튼은 aria-disabled 라 Enter 제출이 여기까지 온다 — 앞 저장이 끝나기 전에는 보내지 않는다 (WD-1870)
    if (waitingForSave) return;
    // 이름 칸 사전 검사 (WD-99) — 예약어 → 중복 순서(서버 validateNewColumnName 과 같은 우선순위). 수정 모드는 이름을 바꿀 때만
    // 본다(기존 이름을 그대로 두는 수정까지 막지 않는다).
    const nameChanged = mode === 'add' || data.columnName !== column?.columnName;
    const reservedError = nameChanged ? reservedColumnNameError(data.columnName) : undefined;
    if (reservedError) {
      rejectName('reserved', reservedError, force);
      return;
    }
    // 같은 데이터셋의 다른 필드와 같은 이름이면 서버의 일반 무결성 오류까지 가지 않고 이름 칸에서 막는다.
    // 수정 모드는 자기 자신을 빼고 비교한다(이름을 그대로 두는 수정은 중복이 아니다).
    const isDuplicateName = existingColumns.some(
      (c) => c.columnName === data.columnName && c.id !== column?.id,
    );
    if (isDuplicateName) {
      rejectName('duplicate', FIELD_NAME_DUPLICATE_MESSAGE, force);
      return;
    }
    // 요청을 보내기 전의 닫힘 세대를 잡는다 (WD-1870)
    const request = closeGeneration.capture();
    // 그사이 닫혔거나 다른 필드의 창으로 바뀌었는지 — 그렇다면 알림에 필드 이름을 넣어 어느 저장인지 알린다 (WD-1870)
    const hasLeft = () => request.isStale() || !isMounted();
    // 저장 중에 다시 연 창에서 새로 고쳤는지 — 그 입력은 아직 보내지 않은 것이라 저장이 끝나도 창과 함께 남긴다 (WD-1870)
    const sentValues = { ...form.getValues() };
    const editedAfterReopen = () => request.isReopened() && JSON.stringify(form.getValues()) !== JSON.stringify(sentValues);
    try {
      sentRef.current = sentValues;
      if (mode === 'add') {
        await addColumn.mutateAsync({
          columnName: data.columnName,
          displayName: data.displayName || undefined,
          dataType: data.dataType,
          maxLength: data.maxLength || undefined,
          isNullable,
          isIndexed: data.isIndexed,
          isPrimaryKey: data.isPrimaryKey ?? false,
          description: data.description || undefined,
        });
      } else {
        if (!column) return;
        // 설명 칸과 같은 훅으로 저장한다 — 재조회 전에 설명 칸을 열어도 고친 설명이 들어 있게 (WD-1803)
        // 서버는 없는 값을 「안 바꿈」, 빈 문자열을 「비우기」로 받는다 — 값이 있던 칸을 비웠으면 빈 문자열을 보내고,
        // 원래 비어 있던 칸은 넣지 않는다 (WD-1870)
        // 기본 키는 이 창에 칸이 없다 — 넣으면 「기본 키 일괄 설정」이나 다른 사람이 바꾼 값을 옛 값으로 되돌린다 (WD-1923)
        await updateColumn.mutateAsync({
          datasetId,
          columnId: column.id,
          data: {
            columnName: data.columnName,
            displayName: data.displayName || (column.displayName ? '' : undefined),
            dataType: data.dataType,
            maxLength: data.maxLength ?? undefined,
            isNullable: data.isNullable,
            isIndexed: data.isIndexed,
            description: data.description || (column.description ? '' : undefined),
            expected: force ? undefined : (baseRef.current ?? toColumnEditBase(column)),
          },
        });
      }
      toast.success(`${hasLeft() ? `「${data.columnName}」 ` : ''}필드가 ${submitLabel}되었습니다.`);
      // 덮어쓰기가 성공했으면 충돌 창을 닫는다
      setEditConflict(false);
      if (editedAfterReopen()) {
        // 저장된 값을 새 기준으로 잡아 그 뒤에 고친 칸만 dirty 로 남긴다 — 옛 값으로 되돌린 칸도 재조회 값에 덮이지 않게 (WD-1870)
        const edits = form.getValues();
        form.reset(sentValues);
        form.reset(edits, { keepDefaultValues: true });
        return;
      }
      if (mode === 'add') form.reset(DEFAULT_VALUES);
      // 다른 필드의 창으로 바뀌어 사라진 창은 닫지 않는다 — 열림 상태는 부모가 함께 쓴다 (WD-1870)
      if (isMounted()) onOpenChange(false);
    } catch (error) {
      // 닫혀 있는 채 실패한 추가는 다음에 빈 폼으로 연다 — 다시 열어 둔 창의 입력은 남긴다 (WD-1870)
      if (mode === 'add' && request.isStale() && !request.isReopened()) form.reset(DEFAULT_VALUES);
      if (!hasLeft()) {
        // 편집 충돌은 토스트 대신 충돌 창으로 고르게 한다 (WD-1953)
        if (mode === 'edit' && isEditConflict(error)) {
          focusOnConflictCloseRef.current = null;
          setEditConflict(true);
          return;
        }
        handleApiError(error, `${title}에 실패했습니다.`);
      } else {
        // 요청한 창을 닫은 적이 있거나 떠났다(같은 필드의 창을 다시 열어 둔 경우도 여기다) — 어느 필드가 왜 실패했는지
        // 알림에 담는다 (WD-1870)
        // 실패한 이름 바꾸기는 표에 옛 이름이 남아 있으므로 수정은 원래 이름으로 알린다 (WD-1870)
        toastColumnFailure(error, column?.columnName ?? data.columnName, title);
      }
    } finally {
      sentRef.current = null;
    }
  };

  // 기본 저장과 충돌 창의 「덮어쓰기」가 같은 잠금을 쓴다 — 한쪽이 진행 중일 때 다른 쪽이 PUT 을 또 보내지 않게 (WD-1953)
  const guardSubmit = useSubmitGuard();
  // 누를 때 감싼다 — 저장 핸들러가 ref 를 읽어, 렌더 중에 넘기면 react-hooks/refs 에 걸린다
  const submitColumn = (force: boolean, event?: FormEvent<HTMLFormElement>) =>
    guardFormSubmit(
      guardSubmit,
      form.handleSubmit,
      (data) => onSubmit(data, force),
      // 덮어쓰기를 누른 때의 입력이 검증에 걸리면(저장 중에 고쳤거나 재조회 값이 규칙에 안 맞는 경우) 첫 오류 칸을 보인다
      (errors) => {
        if (force) closeConflictForField(Object.keys(errors)[0] as FieldPath<AddColumnFormData>);
      },
    )(event);

  /**
   * 충돌 창의 「다시 불러오기」(WD-1953) — 최신 값으로 입력값과 기준을 함께 바꾸고(내 변경은 버린다) 수정 창은 열어 둔다.
   * 그사이 필드가 지워졌으면 안내하고 수정 창까지 닫는다.
   */
  const handleReloadLatest = async () => {
    if (!column) return;
    try {
      const detail = await fetchLatest(datasetDetailKey(datasetId), () =>
        datasetsApi.getDatasetById(datasetId).then((r) => r.data),
      );
      // 그사이 충돌 창이 닫혔다
      if (!detail) return;
      setEditConflict(false);
      const latest = detail.columns.find((c) => c.id === column.id);
      if (!latest) {
        toast.error('필드를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
        onOpenChange(false);
        return;
      }
      baseRef.current = toColumnEditBase(latest);
      form.reset(toFormValues(latest));
      toast.info('최신 내용을 불러왔습니다.');
    } catch (error) {
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
      // 직접 조회는 상세 쿼리를 오류 상태로 만들지 않아 404/403 이면 상세를 다시 읽는다. 기다려서 충돌 창을 잠가 둔다
      if (isGoneError(error)) await queryClient.refetchQueries({ queryKey: datasetDetailKey(datasetId), exact: true });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* WD-1123: max-h/overflow 는 공용 DialogContent(100dvh-4rem + overflow-y-auto)에 맡겨 모바일 주소창 변동에도 화면 안에 들어오게 한다. */}
      <DialogContent className="overscroll-contain">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">데이터셋 컬럼을 추가하거나 수정합니다.</DialogDescription>
        </DialogHeader>
        {/* noValidate(WD-636): 길이 칸 min/max 를 브라우저가 먼저 막아 zod 의 한국어 인라인 오류가 가려지지 않게 한다. */}
        <form onSubmit={(event) => submitColumn(false, event)} noValidate className="space-y-4">
          {reload && (
            // 재조회가 실패하면 잠금이 스스로 풀리지 않는다 — 까닭을 알리고 여기서 다시 읽게 한다 (WD-1870)
            <InlineBanner
              actions={
                // 연결이 없으면 다시 연결될 때 저절로 받고, 지워진 데이터셋은 다시 받아도 같다
                (reload === 'failed' || reload === 'loading') && (
                  <PendingButton
                    type="button"
                    size="sm"
                    variant="outline"
                    pending={reload === 'loading'}
                    onClick={() =>
                      void refetch().then((result) => {
                        if (result.isError) toast.error('필드 정보를 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.');
                      })
                    }
                  >
                    다시 불러오기
                  </PendingButton>
                )
              }
            >
              {RELOAD_MESSAGE[reload]}
            </InlineBanner>
          )}

          {mode === 'edit' && hasData && (
            <InlineBanner>
              데이터가 있는 경우 필드명, 데이터 타입, 길이는 변경할 수 없습니다.
            </InlineBanner>
          )}

          {isNullableLockedForData && (
            <InlineBanner>
              데이터가 있는 데이터셋에는 NULL 허용을 끈 필드를 추가할 수 없습니다.
            </InlineBanner>
          )}

          {isCurrentColumnGeometry && (
            <InlineBanner>
              지오메트리(좌표) 타입은 다른 타입으로 변환할 수 없습니다. 컬럼을 삭제 후 다시 추가하세요.
            </InlineBanner>
          )}

          {/* 칸 오류는 linkedAriaProps 로 입력에 잇고 role=alert 로 알린다(WD-2108). 공용 FormField 는 잠긴 칸의 별표·aria-required 규칙(WD-964)을
              담지 못해 쓰지 않는다 */}
          <div className="space-y-2">
            <Label htmlFor="columnName"><span>필드명 <RequiredMark /></span></Label>
            <Input
              id="columnName"
              {...linkedAriaProps({ error: form.formState.errors.columnName ? 'columnName-error' : undefined })}
              aria-required={nameLocked ? undefined : 'true'}
              {...form.register('columnName')}
              placeholder="예: user_id"
              disabled={nameLocked}
            />
            {form.formState.errors.columnName && (
              <p id="columnName-error" role="alert" className="text-sm text-destructive">
                {form.formState.errors.columnName.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="displayName">표시명</Label>
            <Input
              id="displayName"
              {...linkedAriaProps({ error: form.formState.errors.displayName ? 'displayName-error' : undefined })}
              {...form.register('displayName')}
              placeholder="예: 사용자 ID"
            />
            {form.formState.errors.displayName && (
              <p id="displayName-error" role="alert" className="text-sm text-destructive">
                {form.formState.errors.displayName.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="dataType"><span>데이터 타입 <RequiredMark /></span></Label>
            <ColumnTypeSelect
              id="dataType"
              required={!typeLocked}
              value={form.watch('dataType')}
              onChange={(value) => form.setValue('dataType', value as AddColumnFormData['dataType'], { shouldDirty: true })}
              disabled={typeLocked}
              // 현재 타입이 GEOMETRY가 아닐 때만 GEOMETRY로의 변환을 막는다.
              // (현재 타입이 GEOMETRY면 위 disabled로 select 자체가 잠긴다)
              disabledOptions={mode === 'edit' && !isCurrentColumnGeometry ? ['GEOMETRY'] : undefined}
              // 저장소가 GEOMETRY 를 지원하지 않으면(Tibero) 목록에서 숨긴다. 조회 전·실패 시엔 그대로 둔다. (WD-80)
              hiddenOptions={geometrySupported ? undefined : ['GEOMETRY']}
            />
            {form.formState.errors.dataType && (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.dataType.message}
              </p>
            )}
          </div>

          {form.watch('dataType') === 'VARCHAR' && (
            <div className="space-y-2">
              <Label htmlFor="maxLength"><span>최대 길이 <RequiredMark /></span></Label>
              <Input
                id="maxLength"
                {...linkedAriaProps({ error: form.formState.errors.maxLength ? 'maxLength-error' : undefined })}
                aria-required={maxLengthLocked ? undefined : 'true'}
                type="number"
                min={1}
                max={maxVarcharLength}
                {...form.register('maxLength', { valueAsNumber: true })}
                placeholder="예: 255"
                disabled={maxLengthLocked}
              />
              {form.formState.errors.maxLength && (
                <p id="maxLength-error" role="alert" className="text-sm text-destructive">
                  {form.formState.errors.maxLength.message}
                </p>
              )}
            </div>
          )}

          {/*
            기본 키(PK) 토글은 단일 컬럼 편집 다이얼로그에서 제거되었다 (#117).
            컬럼별 토글은 데이터 보유 시 복합 PK 의 중간 상태가 unique 하지 않을 수 있어
            UX 적으로 혼란을 유발하므로, "기본 키 일괄 설정" 다이얼로그(PrimaryKeysDialog)
            에서만 변경하도록 일원화한다.
          */}

          <div className="flex items-center space-x-2">
            <Checkbox
              id="isNullable"
              checked={isNullable}
              onCheckedChange={(checked) =>
                form.setValue('isNullable', checked as boolean, { shouldDirty: true })
              }
              // 수정 모드: NULL 허용 토글은 데이터 존재 여부와 무관하게 허용한다 (#117).
              // NOT NULL 로 조이려는데 NULL 데이터가 존재하면 백엔드가 거부하고,
              // ColumnDialog 의 onSubmit 이 토스트로 안내한다. (PK 컬럼은 제외)
              // 추가 모드: 데이터가 있으면 켠 채로 잠근다 (WD-99, 위 isNullableLockedForData).
              disabled={
                isNullableLockedForData || (mode === 'edit' && (column?.isPrimaryKey ?? false))
              }
            />
            <Label htmlFor="isNullable" className="text-sm font-normal cursor-pointer">
              NULL 허용
            </Label>
          </div>

          <div className="flex items-center space-x-2">
            <Checkbox
              id="isIndexed"
              checked={form.watch('isIndexed')}
              onCheckedChange={(checked) =>
                form.setValue('isIndexed', checked as boolean, { shouldDirty: true })
              }
            />
            <Label htmlFor="isIndexed" className="text-sm font-normal cursor-pointer">
              인덱스 생성
            </Label>
          </div>

          <div className="space-y-2">
            <Label htmlFor="description">설명</Label>
            <Input
              id="description"
              {...linkedAriaProps({ error: form.formState.errors.description ? 'description-error' : undefined })}
              maxLength={255}
              {...form.register('description')}
              placeholder="필드 설명"
            />
            {form.formState.errors.description && (
              <p id="description-error" role="alert" className="text-sm text-destructive">
                {form.formState.errors.description.message}
              </p>
            )}
          </div>

          <div className="flex gap-2">
            <PendingSubmitButton className="flex-1" pending={pending}>
              {pending && !reload ? submittingLabel : submitLabel}
            </PendingSubmitButton>
            {mode === 'edit' && (
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                취소
              </Button>
            )}
          </div>
        </form>
      </DialogContent>

      {/* 편집 충돌 안내 창(WD-1953) — 저장이 409 EDIT_CONFLICT 로 거부되면 수정 창 위에 뜬다 */}
      <EditConflictDialog
        open={open && editConflict}
        onOpenChange={(next) => {
          if (!next) setEditConflict(false);
        }}
        resourceLabel="필드"
        onReload={handleReloadLatest}
        onOverwrite={() => submitColumn(true)}
        pending={pending}
        onCloseAutoFocus={(event) => {
          // 덮어쓰기가 칸 검사에 걸려 닫힐 때만 기본 복귀(「수정」 버튼) 대신 그 칸으로 보낸다
          const field = focusOnConflictCloseRef.current;
          if (!field) return;
          focusOnConflictCloseRef.current = null;
          event.preventDefault();
          form.setFocus(field);
        }}
      />
    </Dialog>
  );
}
