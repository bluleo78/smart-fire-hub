import axios from 'axios';
import { ArrowLeft,Clock, Code, Database, Globe, Link, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { RequiredMark } from '@/components/RequiredMark';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCreateTrigger } from '@/hooks/queries/usePipelines';
import { useInvalidFlag } from '@/hooks/useInvalidFlag';
import { cronInputError } from '@/lib/cron-frequency';
import { focusFirstInvalidInteger } from '@/lib/focus-invalid-integer';
import { hasVisibleText } from '@/lib/text-rules';
import { iGa } from '@/lib/utils';
import type { ErrorResponse } from '@/types/auth';
import type { TriggerResponse,TriggerType } from '@/types/pipeline';

import { flushPendingAllowedIp } from './allowedIps';
import ApiTriggerForm from './ApiTriggerForm';
import { clearChangedConfigErrors } from './configErrors';
import DatasetChangeTriggerForm from './DatasetChangeTriggerForm';
import { useFocusFirstInvalidOnBlocked } from './focusFirstInvalidField';
import PipelineChainForm from './PipelineChainForm';
import ScheduleTriggerForm from './ScheduleTriggerForm';
import WebhookTriggerForm from './WebhookTriggerForm';

const TRIGGER_TYPES: { type: TriggerType; label: string; description: string; icon: React.ReactNode }[] = [
  { type: 'SCHEDULE', label: '스케줄', description: 'Cron 표현식으로 주기적 실행', icon: <Clock className="h-6 w-6" /> },
  { type: 'API', label: 'API', description: '외부 API 호출로 실행', icon: <Code className="h-6 w-6" /> },
  { type: 'PIPELINE_CHAIN', label: '파이프라인 연쇄', description: '선행 파이프라인 완료 시 실행', icon: <Link className="h-6 w-6" /> },
  { type: 'WEBHOOK', label: '웹훅', description: 'HTTP POST 수신 시 실행', icon: <Globe className="h-6 w-6" /> },
  { type: 'DATASET_CHANGE', label: '데이터셋 변경', description: '데이터셋 변경 감지 시 실행', icon: <Database className="h-6 w-6" /> },
];

function getDefaultConfig(type: TriggerType): Record<string, unknown> {
  switch (type) {
    case 'SCHEDULE':
      return { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' };
    case 'API':
      return { allowedIps: [] };
    case 'PIPELINE_CHAIN':
      return { upstreamPipelineId: null, condition: 'SUCCESS' };
    case 'WEBHOOK':
      return { secret: '' };
    case 'DATASET_CHANGE':
      return { datasetIds: [], pollingIntervalSeconds: 60, debounceSeconds: 60 };
  }
}

interface AddTriggerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pipelineId: number;
}

export function AddTriggerDialog({ open, onOpenChange, pipelineId }: AddTriggerDialogProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [selectedType, setSelectedType] = useState<TriggerType | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [createdTrigger, setCreatedTrigger] = useState<TriggerResponse | null>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  // IP 칸에 입력만 하고 아직 목록에 넣지 않은 값(WD-1193) — validate 가 제출 전에 그 값을 봐야 하므로
  // ApiTriggerForm 의 지역 상태에서 부모로 올렸다.
  const [pendingIp, setPendingIp] = useState('');

  // 제출이 검증 오류로 막히면 대화상자 안 첫 오류 칸으로 포커스(WD-1225) — 스크린리더가 칸과 오류 문구를 읽게
  const { contentRef, notifyBlocked } = useFocusFirstInvalidOnBlocked();

  const createTrigger = useCreateTrigger(pipelineId);

  const handleSelectType = (type: TriggerType) => {
    setSelectedType(type);
    setConfig(getDefaultConfig(type));
    setName('');
    setDescription('');
    // 유형을 새로 고르면 이전 유형의 pending IP 도 같이 비운다 — 다른 유형 폼에 낯선 값이 남지 않게
    setPendingIp('');
    setValidationErrors({});
    setStep(2);
  };

  const handleBack = () => {
    setStep(1);
    setSelectedType(null);
    setCreatedTrigger(null);
  };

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

  // IP 칸 입력이 바뀌면 pendingIp 를 갱신하고, 이전 제출 시점의 stale 한 allowedIps 검증 오류를 지운다(WD-1193).
  // 사용자가 값을 고쳐 다시 제출하면 오류가 사라진 채 새 값이 실려야 한다(#638 과 같은 규칙).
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
    if (selectedType === 'SCHEDULE') {
      const c = config as { cron: string };
      if (!c.cron?.trim()) {
        errors.cron = 'Cron 표현식을 입력하세요';
      } else {
        // 형식·1분보다 잦은 주기(WD-366)를 공용 검사로 — 서버도 같은 규칙으로 거부한다
        const cronError = cronInputError(c.cron);
        if (cronError) errors.cron = cronError;
      }
    }
    if (selectedType === 'PIPELINE_CHAIN') {
      const c = config as { upstreamPipelineId: number | null };
      if (!c.upstreamPipelineId) errors.upstreamPipelineId = '선행 파이프라인을 선택하세요';
    }
    if (selectedType === 'API') {
      // 칸에만 있는 pending IP 도 제출 규칙(flushPendingAllowedIp)으로 검사한다 — 형식 오류면 만들기를 막고
      // 같은 문구를 errors.allowedIps 로 보여 준다(WD-1193). 형식 판정은 추가 버튼과 같지만(ipFormatError), 이미 목록에 있는
      // 값은 추가 버튼(「이미 추가된 IP입니다」)과 달리 오류 없이 조용히 버린다 — 저장될 목록이 같아 제출을 막을 까닭이 없다.
      const { error } = flushPendingAllowedIp(config, pendingIp);
      if (error) errors.allowedIps = error;
    }
    if (selectedType === 'DATASET_CHANGE') {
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

  const handleSubmit = async () => {
    if (!selectedType || !validate()) return;
    // 칸에만 남은 IP 를 allowedIps 에 반영한 config 로 요청한다 — 입력만 해도 제출에 실린다(WD-1193).
    // validate() 가 같은 값으로 오류를 걸렀으므로 여기서는 config 만 쓴다.
    const { config: finalConfig } = flushPendingAllowedIp(config, pendingIp);
    try {
      const result = await createTrigger.mutateAsync({
        name: name.trim(),
        triggerType: selectedType,
        description: description.trim() || undefined,
        config: finalConfig,
      });
      setCreatedTrigger(result);
      toast.success(`트리거 "${name}"${iGa(name)} 생성되었습니다.`);
      // API 타입: 다이얼로그 유지 → one-time 토큰 표시
      // WEBHOOK 타입: 다이얼로그 유지 → webhookId 기반 URL 표시
      if (selectedType === 'WEBHOOK') {
        // 생성된 트리거의 webhookId를 config에 반영해 WebhookTriggerForm의 URL 표시 UI를 활성화
        const webhookId = result.config?.webhookId as string | undefined;
        if (webhookId) {
          // 서버가 알려 준 시크릿 설정 여부도 함께 반영한다(WD-220) — 응답에는 암호문이 없다.
          const hasSecret = result.config?.hasSecret as boolean | undefined;
          // WD-1192: 만든 뒤에는 입력한 시크릿을 화면 상태에서 지운다 — 설정 여부는 hasSecret 으로만 보이고(수정 창과 같다),
          // 공백뿐이던 값의 ••• 가 「시크릿 없음」 옆에 남거나 평문 시크릿이 비활성 칸에 계속 남지 않게.
          setConfig((prev) => ({ ...prev, webhookId, hasSecret, secret: '' }));
        }
      } else if (selectedType === 'API') {
        // 성공한 뒤에만 반영·비운다(WD-1193): setConfig 로 flush 결과를 되돌려야 칩이 보이고 칸이 비며,
        // 요청이 실패하면(catch) pendingIp 가 그대로 남아 값을 고쳐 재시도할 수 있다.
        setConfig(finalConfig);
        setPendingIp('');
      } else {
        handleClose();
      }
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.data) {
        const errData = error.response.data as ErrorResponse;
        toast.error(errData.message || '트리거 생성에 실패했습니다.');
      } else {
        toast.error('트리거 생성에 실패했습니다.');
      }
    }
  };

  const handleClose = () => {
    onOpenChange(false);
    // Reset state after close animation
    setTimeout(() => {
      setStep(1);
      setSelectedType(null);
      setName('');
      setDescription('');
      setConfig({});
      // 닫을 때 pending IP 도 비운다 — 다음 열람이 이전 입력값을 물려받지 않게(WD-1193)
      setPendingIp('');
      setCreatedTrigger(null);
      setValidationErrors({});
    }, 200);
  };

  const typeInfo = TRIGGER_TYPES.find((t) => t.type === selectedType);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      {/* WD-1123: vh 는 모바일 주소창을 포함한 높이라 가려지므로 dvh(보이는 높이)로 맞춘다. */}
      <DialogContent ref={contentRef} className="max-h-[85dvh] overflow-y-auto overscroll-contain">
        <DialogHeader>
          <DialogTitle>
            {step === 1 ? '새 트리거' : `새 트리거 - ${typeInfo?.label}`}
          </DialogTitle>
          <DialogDescription className="sr-only">파이프라인에 새 트리거를 추가합니다.</DialogDescription>
        </DialogHeader>

        {step === 1 ? (
          <div className="grid gap-3">
            {TRIGGER_TYPES.map((t) => (
              <button
                key={t.type}
                type="button"
                className="flex items-center gap-4 p-4 rounded-lg border hover:bg-muted/50 transition-colors text-left"
                onClick={() => handleSelectType(t.type)}
              >
                <div className="shrink-0 text-muted-foreground">{t.icon}</div>
                <div>
                  <div className="font-medium text-sm">{t.label}</div>
                  <div className="text-xs text-muted-foreground">{t.description}</div>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mb-2"
              onClick={handleBack}
              disabled={!!createdTrigger}
            >
              <ArrowLeft className="h-4 w-4" />
              유형 선택으로 돌아가기
            </Button>

            <div className="space-y-1.5">
              {/* 별표는 aria-hidden(RequiredMark), 필수는 입력의 aria-required 로 알린다 — 접근 이름이 「이름」이 되도록 (WD-964) */}
              <Label htmlFor="trigger-name">
                <span>
                  이름 <RequiredMark className="text-destructive" />
                </span>
              </Label>
              <Input
                id="trigger-name"
                aria-required="true"
                aria-invalid={!!validationErrors.name}
                aria-describedby={validationErrors.name ? 'trigger-name-error' : undefined}
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="트리거 이름"
                className={validationErrors.name ? 'border-destructive' : undefined}
                disabled={!!createdTrigger}
              />
              {validationErrors.name && (
                <p id="trigger-name-error" className="text-sm text-destructive">{validationErrors.name}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="trigger-desc">설명</Label>
              <Textarea
                id="trigger-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="트리거 설명 (선택)"
                rows={2}
                disabled={!!createdTrigger}
              />
            </div>

            {selectedType === 'SCHEDULE' && (
              <ScheduleTriggerForm
                config={config as { cron: string; timezone: string; concurrencyPolicy: 'SKIP' | 'ALLOW' }}
                onChange={handleConfigChange}
                errors={validationErrors}
              />
            )}
            {selectedType === 'API' && (
              <ApiTriggerForm
                config={config as { allowedIps: string[] }}
                onChange={handleConfigChange}
                // pending IP 상태·검증 오류를 부모가 소유한다 — validate·제출 반영이 같은 값을 보게(WD-1193)
                ipInput={pendingIp}
                onIpInputChange={handleIpInputChange}
                errors={validationErrors}
                generatedToken={createdTrigger?.config?.rawToken as string | undefined}
                // 생성 중(createTrigger.isPending)·생성 완료(createdTrigger) 동안 IP 제한 칸·「추가」·칩 삭제를 잠금 —
                // 응답 전에 더한 값도, 토큰 화면에서 바꾼 값도 서버에 저장되지 않으므로 편집이 가능하면 착각을 부른다 (WD-1201)
                readOnly={!!createdTrigger || createTrigger.isPending}
              />
            )}
            {selectedType === 'PIPELINE_CHAIN' && (
              <PipelineChainForm
                pipelineId={pipelineId}
                config={config as { upstreamPipelineId: number | null; condition: 'SUCCESS' | 'FAILURE' | 'ANY' }}
                onChange={handleConfigChange}
                errors={validationErrors}
              />
            )}
            {selectedType === 'WEBHOOK' && (
              <WebhookTriggerForm
                config={config as { webhookId?: string; secret?: string; hasSecret?: boolean }}
                onChange={handleConfigChange}
                // 생성 완료(createdTrigger 존재) 후 시크릿 키 입력란을 읽기 전용으로 전환한다.
                // 이름/설명 필드와 동일하게 EditTriggerDialog의 isEditMode 패턴을 따른다 (#656).
                isEditMode={!!createdTrigger}
              />
            )}
            {selectedType === 'DATASET_CHANGE' && (
              <DatasetChangeTriggerForm
                config={config as { datasetIds: number[]; pollingIntervalSeconds: number; debounceSeconds: number }}
                onChange={handleConfigChange}
                errors={validationErrors}
                onValidityChange={setNumberValid}
              />
            )}

            {createdTrigger ? (
              <Button type="button" className="w-full" onClick={handleClose}>
                닫기
              </Button>
            ) : (
              <Button
                type="button"
                className="w-full"
                onClick={handleSubmit}
                disabled={createTrigger.isPending}
              >
                {createTrigger.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    만드는 중...
                  </>
                ) : (
                  '만들기'
                )}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
