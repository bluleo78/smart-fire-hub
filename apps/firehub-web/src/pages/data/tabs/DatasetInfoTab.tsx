import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { Clock,Columns, Database, Pencil, Tag } from 'lucide-react';
import React, { useCallback, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { datasetsApi } from '../../../api/datasets';
import { EditConflictDialog } from '../../../components/EditConflictDialog';
import { PendingButton } from '../../../components/PendingButton';
import { PendingSubmitButton } from '../../../components/PendingSubmitButton';
import { RequiredMark } from '../../../components/RequiredMark';
import { Badge } from '../../../components/ui/badge';
import { Card } from '../../../components/ui/card';
import { FormField } from '../../../components/ui/form-field';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { datasetDetailKey, useDatasetPermissions, useUpdateDataset } from '../../../hooks/queries/useDatasets';
import { useConflictReload } from '../../../hooks/useConflictReload';
import { useEditModeFocus } from '../../../hooks/useEditModeFocus';
import { useStillHere } from '../../../hooks/useStillHere';
import { guardFormSubmit, useSubmitGuard } from '../../../hooks/useSubmitGuard';
import { isEditConflict, isGoneError } from '../../../lib/api-error';
import { formatDate, formatRelativeTime, getOriginTypeLabel, getStorageTypeLabel } from '../../../lib/formatters';
import type { UpdateDatasetFormData } from '../../../lib/validations/dataset';
import { updateDatasetSchema } from '../../../lib/validations/dataset';
import { MAX_DESCRIPTION_LENGTH } from '../../../lib/validations/description';
import type { ErrorResponse } from '../../../types/auth';
import type { CategoryResponse,DatasetDetailResponse } from '../../../types/dataset';
import { notifyFailureAfterLeaving } from '../notifyFailureAfterLeaving';

interface DatasetInfoTabProps {
  dataset: DatasetDetailResponse;
  categories: CategoryResponse[];
  datasetId: number;
  // 인라인 편집 폼의 미저장 변경 여부를 부모(DatasetDetailPage)에 보고한다 (#635).
  // 매핑 탭의 onDirtyChange와 동일한 콜백 패턴 — 부모가 useUnsavedChangesGuard에 합류시킨다.
  onDirtyChange?: (dirty: boolean) => void;
}

/** 데이터셋 상세를 「기본 정보」 편집 폼 값으로 옮긴다 (WD-1911) */
function toFormValues(dataset: DatasetDetailResponse): UpdateDatasetFormData {
  return {
    name: dataset.name,
    description: dataset.description || '',
    categoryId: dataset.category?.id,
  };
}

export const DatasetInfoTab = React.memo(function DatasetInfoTab({
  dataset,
  categories,
  datasetId,
  onDirtyChange,
}: DatasetInfoTabProps) {
  // 폼을 채운 데이터셋을 붙든다 — 고치는 중·저장 중 상세가 다시 조회돼도 쓰던 글과 저장 기준이 그대로여야 한다(WD-1911)
  const [editBase, setEditBase] = React.useState<DatasetDetailResponse | null>(null);
  const isEditing = editBase !== null;
  // 「수정」·「취소」·「저장」으로 폼과 보기가 바뀔 때 포커스를 첫 칸·「수정」 버튼으로 옮긴다(WD-415)
  const { editButtonRef, editRegionRef } = useEditModeFocus(isEditing);
  const updateDataset = useUpdateDataset(datasetId);
  // 기본 정보 수정(PUT /datasets/{id})은 dataset:write — 없으면 「수정」을 숨겨 조회 전용으로 보인다 (WD-139)
  const { canWriteDataset } = useDatasetPermissions();
  const queryClient = useQueryClient();
  // 정보 저장이 편집 충돌(409 EDIT_CONFLICT)로 거부됐는가(WD-575) — 참이면 EditConflictDialog 를 띄운다
  const [editConflict, setEditConflict] = React.useState(false);
  const { fetchLatest } = useConflictReload(editConflict);
  // 저장 응답이 왔을 때 저장을 누른 화면을 아직 보고 있는지 가린다(WD-1894)
  const captureHere = useStillHere();

  const infoForm = useForm<UpdateDatasetFormData>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(updateDatasetSchema) as any,
    // dataset 이 아니라 붙든 editBase 를 따른다 — dataset 을 따르면 재조회 때마다 쓰던 글이 지워진다(WD-1911)
    values: toFormValues(editBase ?? dataset),
  });
  // 저장 중에 더 친 글은 저장에 실리지 않고 편집이 닫히며 사라지므로 입력을 잠근다(WD-1911).
  // 폼의 isSubmitting 은 쓰지 않는다 — 폼 values 가 바뀌면 제출 중에도 false 로 돌아가, 저장 뒤 재조회가 끝나기 전에 「수정」이 풀린다
  const [saving, setSaving] = React.useState(false);

  // 편집 모드에서 실제로 값이 바뀐 경우에만 dirty로 간주한다 — 뷰 모드(isEditing=false)는
  // react-hook-form의 formState.isDirty와 무관하게 항상 안전(#635).
  const isInfoDirty = isEditing && infoForm.formState.isDirty;

  // 아직 고친 것이 없으면 새로 조회된 값과 기준으로 옮긴다 — 캐시로 연 화면에서 곧바로 「수정」을 누르면 옛 값에 묶여 충돌한다(WD-1911)
  if (editBase && editBase !== dataset && !isInfoDirty && !saving) setEditBase(dataset);

  // dirty 변화를 부모로 실시간 보고 — DatasetMappingTab의 onDirtyChange와 동일한 패턴(#502 참고).
  // 부모는 이 값을 mappingDirty와 OR 합산해 useUnsavedChangesGuard에 전달한다.
  useEffect(() => {
    onDirtyChange?.(isInfoDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onDirtyChange는 부모의 setState라 항상 안정적 참조
  }, [isInfoDirty]);

  // 탭 전환 등으로 unmount될 때도 false로 정리해 부모 쪽 가드가 남지 않게 한다.
  useEffect(() => {
    return () => onDirtyChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 최초 마운트 시점의 onDirtyChange로 충분(부모 setState는 안정적)
  }, []);

  /**
   * 정보 저장. 편집 기준 버전(expectedUpdatedAt)을 함께 보내 그사이 다른 곳에서 저장됐으면 서버가 409 로 거부한다(WD-575) — 예전엔 옛 화면에서
   * 설명만 고쳐 저장해도 옛 이름이 다시 써져 먼저 바꾼 이름이 경고 없이 사라졌다.
   * 기준은 폼 내용을 채운 데이터셋(editBase)의 updatedAt 이다 — 그사이 재조회된 값을 쓰면 남의 변경을 충돌 없이 덮는다(WD-1911).
   * overwrite 는 충돌 안내의 「내 변경으로 덮어쓰기」다(기준을 뺀다).
   */
  const onInfoSubmit = useCallback(
    async (data: UpdateDatasetFormData, overwrite = false) => {
      const stillHere = captureHere();
      setSaving(true);
      try {
        await updateDataset.mutateAsync({
          name: data.name,
          description: data.description || undefined,
          categoryId: data.categoryId || undefined,
          // 서버 문자열 그대로 보낸다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다)
          ...(overwrite ? {} : { expectedUpdatedAt: editBase?.updatedAt }),
        });
        setEditConflict(false);
        // 떠난 뒤에는 다른 화면 위에 뜨므로 어느 데이터셋인지 적는다. 저장에 성공했으니 새 이름이다(WD-1894)
        toast.success(stillHere() ? '데이터셋 정보가 업데이트되었습니다.' : `데이터셋 「${data.name}」 정보가 업데이트되었습니다.`);
        setEditBase(null);
        // 새 값을 받기 전에 다시 열면 옛 기준이라 내 저장과 충돌한다 — 상세 재조회가 끝날 때까지 기다려 그동안 「수정」을 잠근다(WD-1911).
        // cancelRefetch: false 면 저장 훅이 시작한 조회에 합류해 요청이 늘지 않는다. 조회 실패는 던지지 않는다.
        await queryClient.refetchQueries({ queryKey: datasetDetailKey(datasetId), exact: true, type: 'active' }, { cancelRefetch: false });
      } catch (error) {
        // 떠난 뒤의 실패는 충돌 창을 띄울 곳이 없어 어느 데이터셋의 저장이 실패했는지 토스트로 알린다(WD-1894).
        // 이름은 고치던 값이 아니라 저장돼 있던 이름이다. 충돌의 서버 문구는 「이 데이터셋… 다시 불러온 뒤」라 다른 화면 위에서 맞지 않아 바꾼다.
        if (!stillHere()) {
          // 「저장되지 않았습니다」는 서버가 거부한 것이 분명한 충돌에만 적는다 — 응답을 못 받은 실패는 저장됐을 수도 있다.
          const target = `데이터셋 「${dataset.name}」 정보`;
          if (isEditConflict(error)) {
            notifyFailureAfterLeaving(error, `${target}가 저장되지 않았습니다`, '그사이 다른 곳에서 먼저 변경되었습니다.');
          } else {
            notifyFailureAfterLeaving(error, `${target} 저장에 실패했습니다`);
          }
          return;
        }
        // 편집 충돌은 토스트 대신 안내 창으로 — 다시 불러올지 덮어쓸지 고른다(WD-575)
        if (isEditConflict(error)) {
          setEditConflict(true);
          return;
        }
        if (axios.isAxiosError(error) && error.response?.data) {
          const errData = error.response.data as ErrorResponse;
          toast.error(errData.message || '업데이트에 실패했습니다.');
        } else {
          toast.error('업데이트에 실패했습니다.');
        }
      } finally {
        setSaving(false);
      }
    },
    [updateDataset, editBase, dataset.name, captureHere, queryClient, datasetId]
  );

  // 기본 저장과 충돌 창의 「덮어쓰기」가 같은 잠금을 쓴다(WD-683) — 한쪽이 진행 중일 때 다른 쪽이 PUT 을 또 보내지 않게
  const guardInfoSubmit = useSubmitGuard();
  const submitInfo = guardFormSubmit(guardInfoSubmit, infoForm.handleSubmit, onInfoSubmit);
  const overwriteInfo = guardFormSubmit(guardInfoSubmit, infoForm.handleSubmit, (data) => onInfoSubmit(data, true));

  /**
   * 편집 충돌의 「다시 불러오기」(WD-575) — 최신 데이터셋을 서버에서 새로 받고 내 변경은 버린다. 폼은 다음 「수정」 때 새 값으로 채운다.
   * 편집 모드는 닫는다 — 최신 내용을 보기 화면에서 확인한 뒤 다시 「수정」하게 한다.
   * 조회 중 충돌 창을 닫았으면 늦은 응답·실패를 버린다(WD-1740).
   */
  const handleReloadLatest = useCallback(async () => {
    try {
      const latest = await fetchLatest(datasetDetailKey(datasetId), () =>
        datasetsApi.getDatasetById(datasetId).then((r) => r.data),
      );
      // 그사이 충돌 창이 닫혔다(WD-1740)
      if (!latest) return;
      setEditConflict(false);
      setEditBase(null);
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.data) {
        const errData = error.response.data as ErrorResponse;
        toast.error(errData.message || '최신 내용을 불러오지 못했습니다.');
      } else {
        toast.error('최신 내용을 불러오지 못했습니다.');
      }
      // 직접 조회는 상세 쿼리를 오류 상태로 만들지 않아 404/403 이면 상세를 다시 읽는다. 기다려서 충돌 창을 잠가 둬 덮어쓰기를 막는다(WD-1740)
      if (isGoneError(error)) {
        await queryClient.refetchQueries({ queryKey: datasetDetailKey(datasetId), exact: true });
      }
    }
  }, [queryClient, fetchLatest, datasetId]);

  return (
    <div className="max-w-4xl space-y-6">
      {/* Top Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* DOCUMENT 유형은 행/컬럼 개념이 없으므로 해당 카드 숨김 (#286) */}
        {dataset.storageType !== 'DOCUMENT' && (
          <>
            {/* Row Count */}
            <Card className="p-4">
              <Database size={20} className="text-muted-foreground mb-2" />
              <p className="text-2xl font-semibold font-mono tabular-nums">{dataset.rowCount != null ? dataset.rowCount.toLocaleString() : '-'}</p>
              <p className="text-sm text-muted-foreground">행</p>
            </Card>

            {/* Column Count */}
            <Card className="p-4">
              <Columns size={20} className="text-muted-foreground mb-2" />
              <p className="text-2xl font-semibold font-mono tabular-nums">{dataset.columns.length}</p>
              <p className="text-sm text-muted-foreground">개 컬럼</p>
            </Card>
          </>
        )}

        {/* Type */}
        <Card className="p-4">
          <Tag size={20} className="text-muted-foreground mb-2" />
          <div className="my-1 flex gap-1">
            {/* 이슈 #107: 영문 enum 노출 금지 — 저장 방식/출처를 한글 라벨 두 배지로 표시 */}
            <Badge variant="secondary">{getStorageTypeLabel(dataset.storageType)}</Badge>
            <Badge variant="secondary">{getOriginTypeLabel(dataset.originType)}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">유형</p>
        </Card>

        {/* Last Modified */}
        <Card className="p-4">
          <Clock size={20} className="text-muted-foreground mb-2" />
          <p className="text-2xl font-semibold font-mono tabular-nums">
            {formatRelativeTime(dataset.updatedAt || dataset.createdAt)}
          </p>
          <p className="text-sm text-muted-foreground">최근 수정</p>
        </Card>
      </div>

      {/* Bottom Detail Section */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl leading-7 font-semibold">기본 정보</h2>
          {!isEditing && dataset.originType !== 'TEMP' && canWriteDataset && (
            <PendingButton
              ref={editButtonRef}
              pending={saving}
              variant="outline"
              size="sm"
              onClick={() => {
                infoForm.reset(toFormValues(dataset));
                setEditBase(dataset);
              }}
            >
              <Pencil className="h-4 w-4" />
              수정
            </PendingButton>
          )}
        </div>
        {dataset.originType === 'TEMP' && (
          <p className="text-sm text-muted-foreground mb-4 p-3 rounded-md bg-muted">
            파이프라인에서 자동 생성된 임시 데이터셋입니다.
          </p>
        )}

        {isEditing ? (
          <form
            ref={(el) => {
              editRegionRef.current = el;
            }}
            onSubmit={submitInfo}
            className="space-y-4"
          >
            <div className="space-y-2">
              <Label htmlFor="name"><span>데이터셋 이름 <RequiredMark /></span></Label>
              {/* 필수 칸은 별표 글자 대신 aria-required 로 알린다(WD-964) */}
              {/* disabled 는 브라우저가 초점을 떼어 가 저장 실패 뒤 이어 쓰기 어렵다 — readOnly 로 잠근다(WD-1911) */}
              <Input
                id="name"
                aria-required="true"
                readOnly={saving}
                className="read-only:opacity-50"
                {...infoForm.register('name')}
              />
              {infoForm.formState.errors.name && (
                <p className="text-sm text-destructive">
                  {infoForm.formState.errors.name.message}
                </p>
              )}
            </div>

            {/* 예전에 저장된 상한 초과 설명은 maxLength 가 자르지 않으므로 zod 문구를 FormField 로 안내한다(WD-520) */}
            <FormField label="설명" htmlFor="description" error={infoForm.formState.errors.description?.message}>
              <Input
                id="description"
                maxLength={MAX_DESCRIPTION_LENGTH}
                aria-invalid={!!infoForm.formState.errors.description}
                aria-describedby={infoForm.formState.errors.description ? 'description-error' : undefined}
                readOnly={saving}
                className="read-only:opacity-50"
                {...infoForm.register('description')}
              />
            </FormField>

            <div className="space-y-2">
              <Label htmlFor="categoryId">카테고리</Label>
              <Select
                value={infoForm.watch('categoryId')?.toString() || '__none__'}
                onValueChange={(value) => {
                  // setValue 는 기본으로 dirty 를 세지 않아, 카테고리만 바꾸면 이탈 확인이 뜨지 않는다(WD-1911)
                  infoForm.setValue('categoryId', value === '__none__' ? undefined : Number(value), { shouldDirty: true });
                }}
                disabled={saving}
              >
                <SelectTrigger id="categoryId">
                  <SelectValue placeholder="카테고리 선택" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">없음</SelectItem>
                  {categories.map((cat) => (
                    <SelectItem key={cat.id} value={cat.id.toString()}>
                      {cat.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex gap-2">
              <PendingSubmitButton pending={saving}>
                저장
              </PendingSubmitButton>
              {/* 저장 중엔 취소를 잠근다(WD-1894) — 닫고 다시 연 편집은 늦게 끝난 저장이 닫아 쓰던 글이 사라진다 */}
              <PendingButton
                variant="outline"
                pending={saving}
                onClick={() => setEditBase(null)}
              >
                취소
              </PendingButton>
            </div>
          </form>
        ) : (
          <dl className="grid grid-cols-2 md:grid-cols-3 gap-4 [&_dd]:wrap-anywhere">
            {/* 띄어쓰기 없는 긴 값도 칸 안에서 줄바꿈한다(WD-656) */}
            <div>
              <dt className="text-sm text-muted-foreground">이름</dt>
              <dd className="text-sm font-medium">{dataset.name}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">설명</dt>
              <dd className="text-sm">{dataset.description || '-'}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">카테고리</dt>
              <dd className="text-sm">{dataset.category?.name || '-'}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">테이블명</dt>
              <dd className="text-sm font-mono">{dataset.tableName}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">데이터셋 타입</dt>
              <dd className="flex gap-1">
                {/* 저장 방식/출처를 분리하여 두 배지로 표시 */}
                <Badge variant="secondary">{getStorageTypeLabel(dataset.storageType)}</Badge>
                <Badge variant={dataset.originType === 'SOURCE' ? 'default' : 'secondary'}>
                  {getOriginTypeLabel(dataset.originType)}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">생성자</dt>
              <dd className="text-sm">{dataset.createdBy}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">생성일</dt>
              <dd className="text-sm">{formatDate(dataset.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">수정일</dt>
              <dd className="text-sm">{formatDate(dataset.updatedAt)}</dd>
            </div>
            {dataset.updatedBy && (
              <div>
                <dt className="text-sm text-muted-foreground">수정자</dt>
                <dd className="text-sm">{dataset.updatedBy}</dd>
              </div>
            )}
          </dl>
        )}
      </Card>

      {/* 정보 저장 편집 충돌 안내(WD-575) — 다시 불러오기는 최신 정보로 되돌리고, 덮어쓰기는 기준 없이 다시 저장한다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={setEditConflict}
        resourceLabel="데이터셋"
        pending={saving}
        onReload={handleReloadLatest}
        onOverwrite={() => overwriteInfo()}
      />
    </div>
  );
});
