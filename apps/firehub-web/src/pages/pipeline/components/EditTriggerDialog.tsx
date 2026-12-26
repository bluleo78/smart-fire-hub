import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { pipelinesApi } from '@/api/pipelines';
import { EditConflictDialog } from '@/components/EditConflictDialog';
import { RequiredMark } from '@/components/RequiredMark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAllPipelines, useUpdateTrigger } from '@/hooks/queries/usePipelines';
import { useConflictReload } from '@/hooks/useConflictReload';
import { useInvalidFlag } from '@/hooks/useInvalidFlag';
import { handleApiError, isEditConflict, isNotFoundError } from '@/lib/api-error';
import { cronInputError } from '@/lib/cron-frequency';
import { focusFirstInvalidInteger } from '@/lib/focus-invalid-integer';
import { hasVisibleText } from '@/lib/text-rules';
import { iGa } from '@/lib/utils';
import type { TriggerResponse } from '@/types/pipeline';

import { flushPendingAllowedIp, withoutBlankAllowedIps } from './allowedIps';
import ApiTriggerForm from './ApiTriggerForm';
import { clearChangedConfigErrors } from './configErrors';
import DatasetChangeTriggerForm from './DatasetChangeTriggerForm';
import { focusFirstInvalidField, useFocusFirstInvalidOnBlocked } from './focusFirstInvalidField';
import PipelineChainForm from './PipelineChainForm';
import ScheduleTriggerForm from './ScheduleTriggerForm';
import WebhookTriggerForm from './WebhookTriggerForm';

const TRIGGER_TYPE_LABELS: Record<string, string> = {
  SCHEDULE: '스케줄',
  API: 'API',
  PIPELINE_CHAIN: '파이프라인 연쇄',
  WEBHOOK: '웹훅',
  DATASET_CHANGE: '데이터셋 변경',
};

interface EditTriggerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pipelineId: number;
  trigger: TriggerResponse;
  /** 창이 닫힌 뒤 포커스를 돌려줄 곳을 호출처가 정한다(WD-407) — ⋯ 메뉴 항목으로 열면 돌려받을 트리거 요소가 없다. */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 편집 창에 올릴 config — API 유형은 공백뿐인 allowedIps 원소를 걸러서 올린다 (WD-882).
 * 서버가 그런 원소를 무시하므로(TriggerService.isBlankEntry, WD-868) 화면에도 칩으로 보이지 않고 저장 때도 빠진다.
 */
function editableConfig(trigger: TriggerResponse): Record<string, unknown> {
  return trigger.triggerType === 'API' ? withoutBlankAllowedIps(trigger.config) : trigger.config;
}

export function EditTriggerDialog({ open, onOpenChange, pipelineId, trigger, onCloseAutoFocus }: EditTriggerDialogProps) {
  const [name, setName] = useState(trigger.name);
  const [description, setDescription] = useState(trigger.description ?? '');
  const [config, setConfig] = useState<Record<string, unknown>>(() => editableConfig(trigger));
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  // IP 칸에 입력만 하고 아직 목록에 넣지 않은 값(WD-1193) — validate 가 저장 전에 그 값을 봐야 하므로
  // ApiTriggerForm 의 지역 상태에서 부모(이 창)로 올렸다. AddTriggerDialog 의 pendingIp 와 같은 역할.
  const [pendingIp, setPendingIp] = useState('');
  // 제출이 검증 오류로 막히면 대화상자 안 첫 오류 칸으로 포커스(WD-1225) — 스크린리더가 칸과 오류 문구를 읽게
  const { contentRef, notifyBlocked } = useFocusFirstInvalidOnBlocked();

  // 편집 기준 버전(WD-576) — 이 창의 입력값을 불러온 트리거의 updatedAt. 입력값과 함께만 바뀐다(창을 열 때·「다시 불러오기」).
  // 저장 때 expectedUpdatedAt 으로 보내, 그 사이 다른 사람이 먼저 저장했으면 서버가 409 EDIT_CONFLICT 로 거부한다 —
  // 예전엔 옛 화면에서 이름만 바꿔 저장해도 그 화면이 들고 있던 옛 cron 이 함께 저장돼 남의 변경이 경고 없이 사라졌다.
  // 없으면(옛 서버·옛 행) null — 비교 없이 저장된다.
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(trigger.updatedAt ?? null);
  // 마지막 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 띄운다(WD-576)
  const [editConflict, setEditConflict] = useState(false);
  // 「내 변경으로 덮어쓰기」가 입력 검증에 막혀 충돌 창을 닫는 중인가 — 참이면 닫힘 포커스를 첫 오류 칸으로 보낸다(WD-1225 리뷰 후속)
  const focusInvalidOnConflictCloseRef = useRef(false);
  const [isReloading, setIsReloading] = useState(false);
  const { capture } = useConflictReload(editConflict);

  const queryClient = useQueryClient();
  const updateTrigger = useUpdateTrigger(pipelineId);
  // 선행 파이프라인 존재 확인용(WD-218) — PipelineChainForm 과 같은 쿼리라 react-query 가 한 번만 받는다. 연쇄가 아니면 쓰지 않는다.
  const { data: allPipelines, isError: pipelinesError } = useAllPipelines();

  /**
   * 서버에서 읽은 트리거 값으로 입력값과 편집 기준 버전을 함께 바꾼다 — 둘이 어긋나면 낡은 입력이 새 기준으로 통과한다(WD-576).
   * 다른 트리거로 바뀔 때의 초기화와 「다시 불러오기」가 같은 함수를 써서, 필드가 늘어도 한 곳만 고치면 된다.
   */
  function applyTrigger(latest: TriggerResponse) {
    setName(latest.name);
    setDescription(latest.description ?? '');
    setConfig(editableConfig(latest));
    // 칸에만 남은 pending IP 도 버린다 — 트리거가 바뀌거나 「다시 불러오기」를 하면 남의·낡은 입력이 남지 않아야 한다(WD-1193)
    setPendingIp('');
    setValidationErrors({});
    setBaseUpdatedAt(latest.updatedAt ?? null);
  }

  // Reset when trigger changes (render-time state adjustment)
  const [prevTrigger, setPrevTrigger] = useState(trigger);
  if (prevTrigger !== trigger) {
    setPrevTrigger(trigger);
    applyTrigger(trigger);
    setEditConflict(false);
  }

  // 이름 입력값이 바뀌면 이전 제출 시점의 stale한 name 검증 오류를 지운다 (#638).
  const handleNameChange = (value: string) => {
    setName(value);
    if (validationErrors.name) {
      setValidationErrors((prev) => {
        const next = { ...prev };
        delete next.name;
        return next;
      });
    }
  };

  // config(Cron, 선행 파이프라인, 데이터셋 등) 필드가 바뀔 때, 값이 바뀐 칸의 stale 한 검증 오류만 지운다.
  // validate()는 제출 시에만 호출되므로 고친 칸의 오류가 남던 문제(#638)를 막되,
  // 고치지 않은 다른 칸의 오류까지 지워지던 문제(WD-1232)도 막는다.
  const handleConfigChange = (newConfig: Record<string, unknown>) => {
    setConfig(newConfig);
    setValidationErrors((prev) => clearChangedConfigErrors(prev, config, newConfig));
  };

  // IP 칸 입력이 바뀌면 pendingIp 를 갱신하고, 이전 저장 시점의 stale 한 allowedIps 검증 오류를 지운다(WD-1193).
  // 사용자가 값을 고쳐 다시 저장하면 오류가 사라진 채 새 값이 실려야 한다(#638 과 같은 규칙).
  const handleIpInputChange = (value: string) => {
    setPendingIp(value);
    setValidationErrors((prev) => {
      if (!prev.allowedIps) return prev;
      const next = { ...prev };
      delete next.allowedIps;
      return next;
    });
  };

  // 숫자 칸(폴링 주기·디바운스)이 표기 오류인 채인가 — 마지막 올바른 값이 말없이 저장되지 않게 제출을 막는다 (WD-906 후속)
  const [numberInvalid, setNumberValid] = useInvalidFlag();

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    // 서버와 같은 「보이는 글자」 기준 — 폭 없는 문자·NBSP 만인 이름도 빈 이름으로 막는다(WD-2072)
    if (!hasVisibleText(name)) {
      errors.name = '트리거 이름을 입력하세요';
    }
    if (trigger.triggerType === 'SCHEDULE') {
      const c = config as { cron: string };
      // AddTriggerDialog와 동일하게 형식까지 검증한다 (#641) —
      // 빈 값만 체크하면 문법적으로 잘못된 Cron이 그대로 저장되어 스케줄러가 실행할 수 없다.
      if (!c.cron?.trim()) {
        errors.cron = 'Cron 표현식을 입력하세요';
      } else {
        // 형식·1분보다 잦은 주기(WD-366)를 공용 검사로 — 서버도 같은 규칙으로 거부한다
        const cronError = cronInputError(c.cron);
        if (cronError) errors.cron = cronError;
      }
    }
    if (trigger.triggerType === 'PIPELINE_CHAIN') {
      const c = config as { upstreamPipelineId: number | null };
      if (!c.upstreamPipelineId) {
        errors.upstreamPipelineId = '선행 파이프라인을 선택하세요';
      } else if (
        !pipelinesError &&
        allPipelines !== undefined &&
        !allPipelines.some((p) => p.id === c.upstreamPipelineId)
      ) {
        // 지워진 선행 id 를 그대로 저장하면 영원히 발화하지 않는다(WD-218). 목록을 못 받았으면 막지 않고 서버 검증(400)에 맡긴다.
        errors.upstreamPipelineId = '선행 파이프라인이 삭제되었습니다. 다른 파이프라인을 고르세요';
      }
    }
    if (trigger.triggerType === 'API') {
      // 칸에만 있는 pending IP 도 제출 규칙(flushPendingAllowedIp)으로 검사한다 — 형식 오류면 저장을 막고
      // 같은 문구를 errors.allowedIps 로 보여 준다(WD-1193). 형식 판정은 추가 버튼과 같지만(ipFormatError), 이미 목록에 있는
      // 값은 추가 버튼(「이미 추가된 IP입니다」)과 달리 오류 없이 조용히 버린다 — 저장될 목록이 같아 제출을 막을 까닭이 없다.
      const { error } = flushPendingAllowedIp(config, pendingIp);
      if (error) errors.allowedIps = error;
    }
    if (trigger.triggerType === 'DATASET_CHANGE') {
      const c = config as { datasetIds: number[]; pollingIntervalSeconds: number; debounceSeconds: number };
      if (!c.datasetIds?.length) errors.datasetIds = '감시 대상 데이터셋을 선택하세요';
      // 폴링 주기 범위 검증: 최솟값 30초, 최댓값 3600초
      if (c.pollingIntervalSeconds < 30 || c.pollingIntervalSeconds > 3600)
        errors.pollingIntervalSeconds = '폴링 주기는 30~3600초 사이여야 합니다';
      // 디바운스 시간 범위 검증: 0초 이상 3600초 이하
      if (c.debounceSeconds < 0 || c.debounceSeconds > 3600)
        errors.debounceSeconds = '디바운스 시간은 0~3600초 사이여야 합니다';
    }
    setValidationErrors(errors);
    const ok = Object.keys(errors).length === 0;
    if (!ok) notifyBlocked();
    // 숫자 칸 오류가 보이는 채로는 저장하지 않는다. 이름·cron 같은 다른 오류도 함께 보이게 위에서 먼저 모았고,
    // 다른 오류가 없을 때만 여기서 숫자 칸으로 초점을 옮긴다 — 다른 오류가 있으면 notifyBlocked 가 DOM 순서 첫 오류 칸(표기 오류 숫자 칸도 aria-invalid)으로 옮긴다(WD-1225).
    if (numberInvalid) {
      if (ok) focusFirstInvalidInteger();
      return false;
    }
    return ok;
  };

  /**
   * 저장한다. force 면 편집 기준 버전을 빼고 보낸다 — 충돌 창의 「내 변경으로 덮어쓰기」(WD-576).
   */
  const persist = async (force: boolean) => {
    if (!validate()) {
      // 덮어쓰기 중 입력 검증에 걸리면 충돌 창을 닫는다 — 모달이 남아 있으면 편집 창의 오류 문구를 볼 수도 고칠 수도 없다(WD-576).
      // 닫히는 충돌 창이 포커스를 「저장」 버튼으로 되돌리면 첫 오류 칸 포커스가 덮이므로, 닫힘 포커스에서 오류 칸으로 다시 보낸다(WD-1225 리뷰 후속).
      if (force) focusInvalidOnConflictCloseRef.current = true;
      setEditConflict(false);
      return;
    }
    // 칸에만 남은 IP 를 allowedIps 에 반영한 config 로 요청한다 — 입력만 해도 제출에 실린다(WD-1193).
    // validate() 가 같은 값으로 오류를 걸렀으므로 여기서는 config 만 쓴다.
    const { config: finalConfig } = flushPendingAllowedIp(config, pendingIp);
    try {
      await updateTrigger.mutateAsync({
        triggerId: trigger.id,
        data: {
          name: name.trim(),
          // 빈 설명도 빈 문자열로 보내야 서버가 "지움"으로 처리한다(WD-113) — undefined 면 키가 빠져 "바꾸지 않음"이 된다.
          description: description.trim(),
          config: finalConfig,
          // 편집 기준 버전(WD-576) — 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다
          ...(force || !baseUpdatedAt ? {} : { expectedUpdatedAt: baseUpdatedAt }),
        },
      });
      // 성공한 뒤에만 반영·비운다(WD-1193): config 에 flush 결과를 되돌려 칩이 보이고 칸이 비며,
      // 요청이 실패하면(catch) pendingIp 가 그대로 남아 값을 고쳐 재시도할 수 있다.
      setConfig(finalConfig);
      setPendingIp('');
      setEditConflict(false);
      toast.success(`트리거 "${name}"${iGa(name)} 수정되었습니다.`);
      onOpenChange(false);
    } catch (error) {
      // 편집 충돌은 토스트 대신 안내 창으로 — 사용자가 다시 불러올지 덮어쓸지 고른다(WD-576, 파이프라인 WD-353 과 같은 흐름)
      if (isEditConflict(error)) {
        // 새 충돌 창 — 앞 회차의 닫힘 포커스 표시가 남아 있으면 지운다(닫힘 포커스가 안 일어난 채 언마운트된 경우)
        focusInvalidOnConflictCloseRef.current = false;
        setEditConflict(true);
        return;
      }
      handleApiError(error, '트리거 수정에 실패했습니다.');
    }
  };

  const handleSubmit = () => persist(false);

  /**
   * 충돌 창의 「다시 불러오기」(WD-576) — 이 트리거 한 건을 새로 받아 최신 값으로 입력값·기준 버전을 바꾼다(내 변경은 버린다).
   * 창은 닫지 않는다 — 최신 값을 보고 이어서 고칠 수 있게. 뒤에 보이는 트리거 목록도 최신 값으로 다시 받게 한다.
   * 그 사이 트리거가 지워졌으면(404) 안내하고 편집 창을 닫는다.
   * 조회 중 충돌 창을 닫았으면 늦은 응답·실패를 버린다(WD-1740) — 이 조회는 캐시를 쓰지 않으므로 닫힘만 확인한다.
   */
  const handleReloadLatest = async () => {
    setIsReloading(true);
    const { isDismissed } = capture();
    try {
      const { data: latest } = await pipelinesApi.getTrigger(pipelineId, trigger.id);
      if (isDismissed()) return;
      setEditConflict(false);
      applyTrigger(latest);
      void queryClient.invalidateQueries({ queryKey: ['triggers', pipelineId] });
      toast.info('최신 내용을 불러왔습니다.');
    } catch (error) {
      if (isDismissed()) return;
      if (isNotFoundError(error)) {
        setEditConflict(false);
        toast.error('트리거를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
        void queryClient.invalidateQueries({ queryKey: ['triggers', pipelineId] });
        onOpenChange(false);
        return;
      }
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
    } finally {
      setIsReloading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* WD-1123: vh 는 모바일 주소창을 포함한 높이라 가려지므로 dvh(보이는 높이)로 맞춘다. */}
      <DialogContent ref={contentRef} className="max-h-[85dvh] overflow-y-auto overscroll-contain" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            트리거 편집
            <Badge variant="outline">{TRIGGER_TYPE_LABELS[trigger.triggerType]}</Badge>
          </DialogTitle>
          <DialogDescription className="sr-only">파이프라인 트리거 설정을 수정합니다.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            {/* 별표는 aria-hidden(RequiredMark), 필수는 입력의 aria-required 로 알린다 (WD-964) */}
            <Label htmlFor="edit-trigger-name">
              <span>
                이름 <RequiredMark className="text-destructive" />
              </span>
            </Label>
            <Input
              id="edit-trigger-name"
              aria-required="true"
              aria-invalid={!!validationErrors.name}
              aria-describedby={validationErrors.name ? 'edit-trigger-name-error' : undefined}
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="트리거 이름"
              className={validationErrors.name ? 'border-destructive' : undefined}
            />
            {validationErrors.name && (
              <p id="edit-trigger-name-error" className="text-sm text-destructive">{validationErrors.name}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-trigger-desc">설명</Label>
            <Textarea
              id="edit-trigger-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="트리거 설명 (선택)"
              rows={2}
            />
          </div>

          {trigger.triggerType === 'SCHEDULE' && (
            <ScheduleTriggerForm
              config={config as { cron: string; timezone: string; concurrencyPolicy: 'SKIP' | 'ALLOW' }}
              onChange={handleConfigChange}
              errors={validationErrors}
            />
          )}
          {trigger.triggerType === 'API' && (
            <ApiTriggerForm
              config={config as { allowedIps: string[] }}
              onChange={handleConfigChange}
              // pending IP 상태·검증 오류를 부모가 소유한다 — validate·제출 반영이 같은 값을 보게(WD-1193)
              ipInput={pendingIp}
              onIpInputChange={handleIpInputChange}
              errors={validationErrors}
              isEditMode
            />
          )}
          {trigger.triggerType === 'PIPELINE_CHAIN' && (
            <PipelineChainForm
              pipelineId={pipelineId}
              config={config as { upstreamPipelineId: number | null; condition: 'SUCCESS' | 'FAILURE' | 'ANY' }}
              onChange={handleConfigChange}
              errors={validationErrors}
            />
          )}
          {trigger.triggerType === 'WEBHOOK' && (
            <WebhookTriggerForm
              config={config as { webhookId?: string; secret?: string; hasSecret?: boolean }}
              onChange={handleConfigChange}
              isEditMode
            />
          )}
          {trigger.triggerType === 'DATASET_CHANGE' && (
            <DatasetChangeTriggerForm
              config={config as { datasetIds: number[]; pollingIntervalSeconds: number; debounceSeconds: number }}
              onChange={handleConfigChange}
              errors={validationErrors}
              onValidityChange={setNumberValid}
            />
          )}

          <Button
            type="button"
            className="w-full"
            onClick={handleSubmit}
            disabled={updateTrigger.isPending || isReloading}
          >
            {updateTrigger.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                저장 중...
              </>
            ) : (
              '저장'
            )}
          </Button>
        </div>
      </DialogContent>

      {/* 편집 충돌 안내 창(WD-576) — 저장이 409 EDIT_CONFLICT 로 거부되면 편집 창 위에 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={(next) => {
          if (!next) setEditConflict(false);
        }}
        resourceLabel="트리거"
        onReload={handleReloadLatest}
        onOverwrite={() => persist(true)}
        pending={updateTrigger.isPending || isReloading}
        onCloseAutoFocus={(event) => {
          // 덮어쓰기가 검증에 막혀 닫힐 때만 — 기본 동작(여는 데 쓴 「저장」으로 복귀)을 막고 첫 오류 칸으로 포커스를 보낸다.
          // 그 밖(다시 불러오기·취소)은 기본 복귀 그대로다.
          if (!focusInvalidOnConflictCloseRef.current) return;
          focusInvalidOnConflictCloseRef.current = false;
          // 오류 표시(aria-invalid)가 있는 칸을 찾았을 때만 기본 복귀를 막는다 — 못 찾으면 「저장」 복귀를 남겨 포커스가 body 로 떨어지지 않게
          if (focusFirstInvalidField(contentRef.current)) event.preventDefault();
        }}
      />
    </Dialog>
  );
}
