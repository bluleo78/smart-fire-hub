import { zodResolver } from '@hookform/resolvers/zod';
import { Copy, Loader2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Controller,useForm } from 'react-hook-form';
import { z } from 'zod';

import { PendingSubmitButton } from '../../../components/PendingSubmitButton';
import { RequiredMark } from '../../../components/RequiredMark';
import { Button } from '../../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import { FormField } from '../../../components/ui/form-field';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Switch } from '../../../components/ui/switch';
import { Textarea } from '../../../components/ui/textarea';
import { useCloneDataset } from '../../../hooks/queries/useDatasets';
import { useStillHere } from '../../../hooks/useStillHere';
import { useGuardedSubmit } from '../../../hooks/useSubmitGuard';
import { handleApiError } from '../../../lib/api-error';
import { cloneName } from '../../../lib/clone-name';
import {
  DATASET_NAME_MAX_LENGTH,
  datasetDescriptionSchema,
  datasetNameSchema,
  MAX_TABLE_NAME_LENGTH,
  TABLE_NAME_MAX_MESSAGE,
  tableNameRegex,
} from '../../../lib/validations/dataset';
import { MAX_DESCRIPTION_LENGTH } from '../../../lib/validations/description';
import type { DatasetDetailResponse } from '../../../types/dataset';
import { notifyFailureAfterLeaving } from '../notifyFailureAfterLeaving';

interface CloneDatasetDialogProps {
  dataset: DatasetDetailResponse;
  /**
   * 복제에 성공하면 사본과 제출한 창을 아직 보고 있는지를 넘긴다 — 안내와 이동은 미저장 편집을 지키는(WD-1802)
   * 페이지가 정한다 (WD-1862)
   */
  onCloned: (clone: DatasetDetailResponse, stillViewing: boolean) => void;
}

const cloneSchema = z.object({
  name: datasetNameSchema,
  tableName: z
    .string()
    .min(1, '테이블 이름을 입력하세요.')
    // 형식·길이 상한은 새 데이터셋 생성과 같은 규칙(lib/validations/dataset)을 쓴다.
    .max(MAX_TABLE_NAME_LENGTH, TABLE_NAME_MAX_MESSAGE)
    .regex(tableNameRegex, '영소문자로 시작하며 영소문자, 숫자, _만 허용됩니다.'),
  description: datasetDescriptionSchema,
  includeData: z.boolean(),
  includeTags: z.boolean(),
});

type CloneFormData = z.infer<typeof cloneSchema>;

/** 복제 폼의 기본값 — 창을 열 때마다 지금 데이터셋으로 다시 채운다 (WD-1862) */
function cloneDefaults(dataset: DatasetDetailResponse): CloneFormData {
  return {
    // 원래 이름이 길어도 기본 사본 이름·테이블명이 각 상한을 넘지 않게 원래 이름 끝을 잘라 맞춘다 (WD-523).
    name: cloneName(dataset.name, '_copy', DATASET_NAME_MAX_LENGTH, ''),
    tableName: cloneName(dataset.tableName, '_copy', MAX_TABLE_NAME_LENGTH, ''),
    description: dataset.description || '',
    includeData: false,
    includeTags: true,
  };
}

/**
 * 「복제」 버튼과 복제 창. 열림 상태와 폼을 여기서 가져, 페이지가 key 로 데이터셋마다 새로 만들면
 * 앞 데이터셋의 창·친 값·늦은 응답이 다음 데이터셋에 닿지 않는다 (WD-1862)
 */
export function CloneDatasetDialog({ dataset, onCloned }: CloneDatasetDialogProps) {
  const [open, setOpen] = useState(false);
  // 실패한 뒤 아직 창을 닫지 않았는가 — 창을 닫은 사이 실패했으면 다음에 열 때 친 값을 남겨 고쳐서 다시 보내게 한다 (WD-1862)
  const keepDraftRef = useRef(false);
  const changeOpen = (next: boolean) => {
    if (!next) keepDraftRef.current = false;
    setOpen(next);
  };
  const cloneDataset = useCloneDataset();
  const captureHere = useStillHere();

  // 접근성: 라벨↔컨트롤 연결용 id 접두사 (#432).
  // 다이얼로그는 같은 폼이 여러 번 마운트될 수 있어 하드코딩 id 는 실제로 충돌한다.
  const baseId = useId();

  const form = useForm<CloneFormData>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(cloneSchema) as any,
    defaultValues: cloneDefaults(dataset),
  });

  const openDialog = () => {
    // 응답을 기다리는 중이면 진행 중인 폼을 그대로 보인다 — 비우면 같은 복제를 또 보낼 수 있다 (WD-1862)
    if (!form.formState.isSubmitting && !keepDraftRef.current) form.reset(cloneDefaults(dataset));
    changeOpen(true);
  };

  const onSubmit = async (data: CloneFormData) => {
    // 응답이 왔을 때 아직 원본을 보고 있는지 가린다 (WD-1862)
    const stillHere = captureHere();
    try {
      const result = await cloneDataset.mutateAsync({
        datasetId: dataset.id,
        data: {
          name: data.name,
          tableName: data.tableName,
          description: data.description || undefined,
          includeData: data.includeData,
          includeTags: data.includeTags,
        },
      });
      changeOpen(false);
      onCloned(result, stillHere());
    } catch (error) {
      keepDraftRef.current = true;
      // 원본을 떠났으면 다른 화면 위의 토스트가 그곳의 복제 실패로 읽히지 않게 원본 이름을 적는다 (WD-1894)
      if (!stillHere()) {
        notifyFailureAfterLeaving(error, `데이터셋 「${dataset.name}」 복제에 실패했습니다`);
        return;
      }
      handleApiError(error, '데이터셋 복제에 실패했습니다.');
    }
  };

  const submitForm = useGuardedSubmit(form.handleSubmit, onSubmit);

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <Button variant="outline" size="sm" className="gap-1 text-xs" onClick={openDialog}>
        <Copy className="h-3 w-3" />
        복제
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>데이터셋 복제</DialogTitle>
          <DialogDescription className="sr-only">현재 데이터셋을 새 이름으로 복제합니다.</DialogDescription>
        </DialogHeader>

        {/* Source info */}
        <div className="rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          원본: <span className="font-medium text-foreground">{dataset.name}</span>{' '}
          ({dataset.columns.length}열, {(dataset.rowCount ?? 0).toLocaleString()}행)
        </div>

        <form onSubmit={submitForm} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-name`}><span>데이터셋 이름 <RequiredMark /></span></Label>
            {/* 오류 문구를 aria-describedby/aria-invalid 로 입력에 연결한다 (#432, §J). */}
            <Input
              id={`${baseId}-name`}
              // 필수 칸은 aria-required 로 알린다(WD-964)
              aria-required="true"
              aria-invalid={!!form.formState.errors.name}
              aria-describedby={
                form.formState.errors.name ? `${baseId}-name-error` : undefined
              }
              {...form.register('name')}
            />
            {form.formState.errors.name && (
              <p id={`${baseId}-name-error`} className="text-sm text-destructive">
                {form.formState.errors.name.message}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-tableName`}><span>테이블 이름 <RequiredMark /></span></Label>
            <Input
              id={`${baseId}-tableName`}
              aria-required="true"
              aria-invalid={!!form.formState.errors.tableName}
              // 도움말은 항상, 오류 문구는 있을 때만 연결한다.
              aria-describedby={
                form.formState.errors.tableName
                  ? `${baseId}-tableName-help ${baseId}-tableName-error`
                  : `${baseId}-tableName-help`
              }
              {...form.register('tableName')}
            />
            <p id={`${baseId}-tableName-help`} className="text-xs text-muted-foreground">
              &#9432; 영소문자, 숫자, _ 만 허용
            </p>
            {form.formState.errors.tableName && (
              <p id={`${baseId}-tableName-error`} className="text-sm text-destructive">
                {form.formState.errors.tableName.message}
              </p>
            )}
          </div>

          {/* 원본에 상한 이전의 긴 설명이 있으면 maxLength 가 자르지 않으므로 zod 문구를 FormField 로 안내한다 */}
          <FormField
            label="설명"
            htmlFor={`${baseId}-description`}
            className="space-y-1.5"
            error={form.formState.errors.description?.message}
          >
            <Textarea
              id={`${baseId}-description`}
              {...form.register('description')}
              rows={3}
              maxLength={MAX_DESCRIPTION_LENGTH}
              aria-invalid={!!form.formState.errors.description}
              aria-describedby={form.formState.errors.description ? `${baseId}-description-error` : undefined}
            />
          </FormField>

          <div className="space-y-3">
            <Controller
              name="includeData"
              control={form.control}
              render={({ field }) => (
                <div className="flex items-center justify-between">
                  <div>
                    <Label htmlFor={`${baseId}-includeData`} className="text-sm">
                      데이터 포함
                    </Label>
                    {/* 설명 문구를 aria-describedby 로 스위치에 연결한다 (#432, §J). */}
                    <p id={`${baseId}-includeData-help`} className="text-xs text-muted-foreground">
                      {(dataset.rowCount ?? 0).toLocaleString()}행의 데이터를 복제
                    </p>
                  </div>
                  <Switch
                    id={`${baseId}-includeData`}
                    aria-describedby={`${baseId}-includeData-help`}
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </div>
              )}
            />

            <Controller
              name="includeTags"
              control={form.control}
              render={({ field }) => (
                <div className="flex items-center justify-between">
                  <div>
                    <Label htmlFor={`${baseId}-includeTags`} className="text-sm">
                      태그 포함
                    </Label>
                    {dataset.tags.length > 0 && (
                      <p id={`${baseId}-includeTags-help`} className="text-xs text-muted-foreground">
                        {dataset.tags.join(', ')}
                      </p>
                    )}
                  </div>
                  {/* 태그 목록은 조건부라 없을 때는 describedby 를 걸지 않는다. */}
                  <Switch
                    id={`${baseId}-includeTags`}
                    aria-describedby={
                      dataset.tags.length > 0 ? `${baseId}-includeTags-help` : undefined
                    }
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </div>
              )}
            />
          </div>

          <PendingSubmitButton className="w-full" pending={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                복제 중...
              </>
            ) : (
              '복제'
            )}
          </PendingSubmitButton>
        </form>
      </DialogContent>
    </Dialog>
  );
}
