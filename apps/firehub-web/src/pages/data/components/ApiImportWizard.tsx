import { Loader2,Play, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { client } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useCreateApiImport } from '@/hooks/queries/useDatasets';
import { usePipelinePermissions } from '@/hooks/queries/usePipelines';
import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import { handleApiError } from '@/lib/api-error';
import { httpUrlError } from '@/lib/http-url';
import type { DatasetColumnResponse } from '@/types/dataset';

import { useStillHere } from '../../../hooks/useStillHere';
import ApiCallPreview from '../../pipeline/components/ApiCallPreview';

interface ApiImportWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  datasetId: number;
  datasetName: string;
  datasetColumns: DatasetColumnResponse[];
}

interface InlineAuth {
  authType: string;
  placement?: string;
  headerName?: string;
  paramName?: string;
  apiKey?: string;
  token?: string;
}

interface KvPair {
  key: string;
  value: string;
}

interface FieldMapping {
  sourceField: string;
  targetColumn: string;
  dataType: string;
}

interface PreviewResult {
  success: boolean;
  rawJson: string | null;
  rows: Array<Record<string, unknown>>;
  columns: string[];
  totalColumns?: number;
  hiddenColumns?: number;
  totalExtractedRows: number;
  errorMessage: string | null;
  resolvedUrl: string | null;
}

function kvPairsToRecord(pairs: KvPair[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const { key, value } of pairs) {
    if (key.trim()) result[key.trim()] = value;
  }
  return result;
}

const STEPS = ['API 설정', '응답 매핑', '미리보기', '실행 옵션'];

export function ApiImportWizard({
  open,
  onOpenChange,
  datasetId,
  datasetName,
  datasetColumns,
}: ApiImportWizardProps) {
  const navigate = useNavigate();
  const captureHere = useStillHere();
  const createApiImport = useCreateApiImport(datasetId);
  // 「생성 후 즉시 실행」은 pipeline:execute, 「스케줄 설정」은 trigger:write 가 있을 때만 보이고 보낸다(WD-251) —
  // 서버가 직접 실행·트리거 생성과 같은 권한을 요구하므로, 없는 사용자에게 보이면 기본값(즉시 실행)만으로도 완료 시 403 이 된다.
  const { canExecutePipeline, canWriteTrigger } = usePipelinePermissions();

  // 접근성: 라벨↔컨트롤 연결용 id 접두사 (#432).
  // 위저드는 같은 폼이 스텝마다 다시 마운트되고 다이얼로그가 중첩될 수 있어
  // 하드코딩 id 를 쓰면 실제로 충돌한다 — useId 로 인스턴스마다 고유하게 만든다.
  const baseId = useId();

  const [step, setStep] = useState(0);

  // Step 1 state
  const [url, setUrl] = useState('');
  // 검사·요약·전송이 같은 값을 보도록 앞뒤 공백을 뗀 값 하나를 쓴다(WD-909).
  const trimmedUrl = url.trim();
  // 1단계 URL 칸 오류 — 토스트 대신 칸 아래에 보인다(WD-909)
  const [urlError, setUrlError] = useState<string | undefined>();
  const [method, setMethod] = useState('GET');
  const [authType, setAuthType] = useState('NONE');
  const [authPlacement, setAuthPlacement] = useState('header');
  const [authHeaderName, setAuthHeaderName] = useState('');
  const [authParamName, setAuthParamName] = useState('');
  const [authApiKey, setAuthApiKey] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [headers, setHeaders] = useState<KvPair[]>([]);
  const [queryParams, setQueryParams] = useState<KvPair[]>([]);
  const [body, setBody] = useState('');
  const [dataPath, setDataPath] = useState('');

  // Step 2 state
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);
  const [fieldMappings, setFieldMappings] = useState<FieldMapping[]>([]);

  // Step 4 state
  // 기본 이름에 데이터셋 이름을 넣지 않는다(WD-31④) — 파이프라인 목록은 데이터셋 등급 판정을 거치지 않아
  // 그 데이터셋을 볼 수 없는 사용자에게 이름이 새어 나간다. 데이터셋 id 만 쓴다.
  const defaultPipelineName = `API Import #${datasetId}`;
  const [pipelineName, setPipelineName] = useState(defaultPipelineName);
  const [loadStrategy, setLoadStrategy] = useState('REPLACE');
  const [executeImmediately, setExecuteImmediately] = useState(true);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [cronExpression, setCronExpression] = useState('0 0 * * *');
  const [scheduleName, setScheduleName] = useState('');

  const buildApiConfig = (): Record<string, unknown> => {
    const inlineAuth: InlineAuth = { authType };
    if (authType === 'API_KEY') {
      inlineAuth.placement = authPlacement;
      if (authPlacement === 'query') inlineAuth.paramName = authParamName;
      else inlineAuth.headerName = authHeaderName;
      inlineAuth.apiKey = authApiKey;
    } else if (authType === 'BEARER') {
      inlineAuth.token = authToken;
    }

    return {
      // 편집기·서버가 우선하는 키는 customUrl — 옛 url 키로 저장하면 편집기에서 URL 칸이 비어 보였다(WD-925)
      customUrl: trimmedUrl,
      method,
      headers: kvPairsToRecord(headers),
      queryParams: kvPairsToRecord(queryParams),
      body: method === 'POST' ? body : undefined,
      dataPath,
      fieldMappings,
      inlineAuth: authType !== 'NONE' ? inlineAuth : undefined,
    };
  };

  const handlePreview = async () => {
    if (!url) {
      toast.error('URL을 입력하세요.');
      return;
    }
    setPreviewLoading(true);
    setPreviewResult(null);
    try {
      const payload = {
        url: trimmedUrl,
        method,
        headers: kvPairsToRecord(headers),
        queryParams: kvPairsToRecord(queryParams),
        body: method === 'POST' ? body : undefined,
        dataPath,
        fieldMappings,
        inlineAuth:
          authType !== 'NONE'
            ? {
                authType,
                placement: authPlacement,
                headerName: authHeaderName,
                paramName: authParamName,
                apiKey: authApiKey,
                token: authToken,
              }
            : undefined,
        timeoutMs: 30000,
      };
      const { data } = await client.post<PreviewResult>('/pipelines/api-call/preview', payload);
      setPreviewResult(data);

      // 단일 객체 응답 시 columns가 비어있어도 rows[0]의 키로 자동 매핑 (#68)
      const effectiveColumns =
        data.columns.length > 0
          ? data.columns
          : data.rows.length > 0
            ? Object.keys(data.rows[0]).filter((k) => typeof k === 'string')
            : [];
      if (data.success && effectiveColumns.length > 0 && fieldMappings.every((m) => !m.sourceField)) {
        const autoMappings: FieldMapping[] = effectiveColumns.map((col) => ({
          sourceField: col,
          targetColumn: col,
          dataType: 'TEXT',
        }));
        setFieldMappings(autoMappings);
      }
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        '미리보기 호출에 실패했습니다';
      setPreviewResult({
        success: false,
        rawJson: null,
        rows: [],
        columns: [],
        totalExtractedRows: 0,
        errorMessage: message,
        resolvedUrl: null,
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleComplete = async () => {
    if (!url) {
      toast.error('URL을 입력하세요.');
      setStep(0);
      return;
    }

    const stillHere = captureHere();
    // mutate 의 콜백은 언마운트되면 불리지 않는다 — 도는 중에 데이터셋을 옮겨도 안내가 뜨게 mutateAsync 로 기다린다 (WD-1893)
    try {
      const data = await createApiImport.mutateAsync({
        pipelineName: pipelineName || defaultPipelineName,
        apiConfig: buildApiConfig(),
        loadStrategy,
        // 권한을 불러오는 중이거나 없으면 옵션을 끈 채로 보낸다 — 체크 상태 기본값(true)을 권한에서 초기화하지 않는 이유는
        // 권한이 비동기로 늦게 와서 권한 있는 사용자도 false 로 굳기 때문이다.
        executeImmediately: executeImmediately && canExecutePipeline,
        schedule: scheduleEnabled && canWriteTrigger
          ? { cronExpression, name: scheduleName || undefined }
          : null,
      });
      toast.success('API 임포트 파이프라인이 생성되었습니다.');
      // 창을 닫았거나 떠난 뒤에는 안내만 한다 — 닫기까지 부르면 그사이 다시 연 창이 닫히고 입력이 사라진다 (WD-1893)
      if (!stillHere()) return;
      onOpenChange(false);
      navigate(`/pipelines/${data.data.pipelineId}`);
    } catch (error) {
      // 서버가 스텝 설정을 거부한 이유(예: 「스텝 'API Data Collection': 비어 있는 매핑 행이 있습니다 — 채우거나 삭제하세요」,
      // WD-154 저장 시점 매핑 검증)를 그대로 보인다 — 고정 문구만 띄우면 무엇을 고쳐야 하는지 알 수 없다.
      handleApiError(error, 'API 임포트 생성에 실패했습니다.');
    }
  };

  const handleNext = () => {
    if (step === 0) {
      // 빈 값·형식 오류는 토스트 대신 URL 칸 아래에 보이고 그 칸으로 포커스를 옮긴다(WD-909)
      const error = trimmedUrl ? httpUrlError(trimmedUrl) : 'URL을 입력하세요.';
      if (error) {
        setUrlError(error);
        document.getElementById(`${baseId}-url`)?.focus();
        return;
      }
    }
    // 필드 매핑 0개 차단 (#54)
    if (step === 1 && fieldMappings.length === 0) {
      toast.error('최소 하나 이상의 필드 매핑을 추가하세요.');
      return;
    }
    setStep((s) => s + 1);
  };

  const handleBack = () => setStep((s) => s - 1);

  const addKv = (setter: React.Dispatch<React.SetStateAction<KvPair[]>>) =>
    setter((prev) => [...prev, { key: '', value: '' }]);

  const removeKv = (setter: React.Dispatch<React.SetStateAction<KvPair[]>>, i: number) =>
    setter((prev) => prev.filter((_, idx) => idx !== i));

  const updateKv = (
    setter: React.Dispatch<React.SetStateAction<KvPair[]>>,
    i: number,
    field: 'key' | 'value',
    val: string,
  ) => setter((prev) => prev.map((p, idx) => (idx === i ? { ...p, [field]: val } : p)));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* WD-1123: max-h/overflow 는 공용 DialogContent(100dvh-4rem + overflow-y-auto)에 맡겨 모바일 주소창 변동에도 화면 안에 들어오게 한다. */}
      <DialogContent className="overscroll-contain">
        <DialogHeader>
          <DialogTitle>API 가져오기 — {datasetName}</DialogTitle>
          <DialogDescription className="sr-only">외부 API를 통해 데이터셋에 데이터를 가져옵니다.</DialogDescription>
        </DialogHeader>

        {/* Step indicator */}
        <div className="flex items-center gap-1 mb-4">
          {STEPS.map((label, i) => (
            <div key={i} className="flex items-center gap-1">
              <div
                className={`flex items-center justify-center w-6 h-6 rounded-full text-xs font-medium ${
                  i === step
                    ? 'bg-primary text-primary-foreground'
                    : i < step
                    ? // #372: 완료 스텝 숫자는 text-primary 전경이므로 배경 틴트는 역할 계약 한도인 10%까지만
                      'bg-primary/10 text-primary'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                {i + 1}
              </div>
              {/* 좁은 화면에서는 4단계 이름이 한 줄에 다 들어가지 않아 「API 설/정」처럼 글자 중간에서 끊겼다(WD-375).
                  sm 미만에서는 지금 단계 이름만 한 줄로 보이고, 나머지 단계는 번호만 보인다. */}
              <span
                className={`text-xs whitespace-nowrap ${i === step ? 'font-medium' : 'hidden sm:inline text-muted-foreground'}`}
              >
                {label}
              </span>
              {i < STEPS.length - 1 && (
                <div className="w-4 h-px bg-border mx-1" />
              )}
            </div>
          ))}
        </div>

        {/* Step 1: API 설정 */}
        {step === 0 && (
          <div className="space-y-4">
            {/* FormField 가 * 표시·오류 문구·aria 연결을 맡는다(WD-909) */}
            <FormField label="URL" htmlFor={`${baseId}-url`} error={urlError} required>
              <Input
                id={`${baseId}-url`}
                // 예시 플레이스홀더 — 까닭은 공용 상수 설명(WD-887)
                placeholder={API_FULL_URL_PLACEHOLDER}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setUrlError(undefined);
                }}
              />
            </FormField>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${baseId}-method`}>HTTP 메서드</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger id={`${baseId}-method`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GET">GET</SelectItem>
                    <SelectItem value="POST">POST</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${baseId}-dataPath`}>데이터 경로 (JSONPath)</Label>
                <Input
                  id={`${baseId}-dataPath`}
                  placeholder="$.data.items"
                  value={dataPath}
                  onChange={(e) => setDataPath(e.target.value)}
                />
              </div>
            </div>

            {/* Auth */}
            <div className="space-y-2 border rounded-md p-3">
              <Label htmlFor={`${baseId}-authType`} className="text-sm font-medium">
                인증
              </Label>
              <Select value={authType} onValueChange={setAuthType}>
                <SelectTrigger id={`${baseId}-authType`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">없음</SelectItem>
                  <SelectItem value="API_KEY">API Key</SelectItem>
                  <SelectItem value="BEARER">Bearer Token</SelectItem>
                </SelectContent>
              </Select>

              {authType === 'API_KEY' && (
                <div className="space-y-2">
                  <Select value={authPlacement} onValueChange={setAuthPlacement}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="header">Header</SelectItem>
                      <SelectItem value="query">Query Parameter</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    placeholder={authPlacement === 'query' ? 'api_key' : 'X-API-Key'}
                    value={authPlacement === 'query' ? authParamName : authHeaderName}
                    onChange={(e) =>
                      authPlacement === 'query'
                        ? setAuthParamName(e.target.value)
                        : setAuthHeaderName(e.target.value)
                    }
                  />
                  <Input
                    type="password"
                    placeholder="API 키 값"
                    value={authApiKey}
                    onChange={(e) => setAuthApiKey(e.target.value)}
                  />
                </div>
              )}

              {authType === 'BEARER' && (
                <Input
                  type="password"
                  placeholder="Bearer 토큰"
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                />
              )}
            </div>

            {/* Headers */}
            {/*
              키/값 입력이 여러 행 반복되는 묶음이라 가리킬 단일 입력이 없다 —
              label 대신 span 으로 두고 group 컨테이너에 aria-labelledby 로 이름을 준다 (#432).
              Label 기본 스타일(flex/leading-none)을 보충해 시각 결과를 유지한다.
            */}
            <div className="space-y-2" role="group" aria-labelledby={`${baseId}-headers`}>
              <span
                id={`${baseId}-headers`}
                className="flex items-center gap-2 leading-none text-sm font-medium"
              >
                헤더
              </span>
              {headers.map((pair, i) => (
                <div key={i} className="flex gap-2 items-center">
                  <Input
                    className="h-8 text-xs"
                    placeholder="키"
                    value={pair.key}
                    onChange={(e) => updateKv(setHeaders, i, 'key', e.target.value)}
                  />
                  <Input
                    className="h-8 text-xs"
                    placeholder="값"
                    value={pair.value}
                    onChange={(e) => updateKv(setHeaders, i, 'value', e.target.value)}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() => removeKv(setHeaders, i)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => addKv(setHeaders)}>
                <Plus className="h-3 w-3" />
                헤더 추가
              </Button>
            </div>

            {/* Query Params */}
            {/* 헤더와 같은 이유로 그룹 제목 — span + role=group (#432). */}
            <div className="space-y-2" role="group" aria-labelledby={`${baseId}-queryParams`}>
              <span
                id={`${baseId}-queryParams`}
                className="flex items-center gap-2 leading-none text-sm font-medium"
              >
                쿼리 파라미터
              </span>
              {queryParams.map((pair, i) => (
                <div key={i} className="flex gap-2 items-center">
                  <Input
                    className="h-8 text-xs"
                    placeholder="파라미터명"
                    value={pair.key}
                    onChange={(e) => updateKv(setQueryParams, i, 'key', e.target.value)}
                  />
                  <Input
                    className="h-8 text-xs"
                    placeholder="값"
                    value={pair.value}
                    onChange={(e) => updateKv(setQueryParams, i, 'value', e.target.value)}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() => removeKv(setQueryParams, i)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => addKv(setQueryParams)}>
                <Plus className="h-3 w-3" />
                파라미터 추가
              </Button>
            </div>

            {/* Body (POST only) */}
            {method === 'POST' && (
              <div className="space-y-1.5">
                <Label htmlFor={`${baseId}-body`}>요청 바디 (JSON)</Label>
                <Textarea
                  id={`${baseId}-body`}
                  className="text-xs font-mono"
                  rows={4}
                  placeholder='{"key": "value"}'
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </div>
            )}
          </div>
        )}

        {/* Step 2: 응답 매핑 */}
        {step === 1 && (
          <div className="space-y-4">
            <Button
              variant="secondary"
              className="w-full"
              disabled={previewLoading}
              onClick={handlePreview}
            >
              {previewLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {previewLoading ? '호출 중...' : '테스트 호출'}
            </Button>

            {previewResult && <ApiCallPreview result={previewResult} />}

            {/* Field Mappings */}
            {/* 매핑 행 묶음의 그룹 제목 — 단일 컨트롤이 없으므로 span + role=group (#432). */}
            <div className="space-y-2" role="group" aria-labelledby={`${baseId}-fieldMappings`}>
              <span
                id={`${baseId}-fieldMappings`}
                className="flex items-center gap-2 leading-none text-sm font-medium"
              >
                필드 매핑
              </span>
              <p className="text-xs text-muted-foreground">
                테스트 호출 후 자동으로 채워집니다. 직접 수정할 수도 있습니다.
              </p>

              {fieldMappings.length > 0 && (
                <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-1 text-xs text-muted-foreground px-0.5">
                  <span>소스 필드</span>
                  <span>대상 컬럼</span>
                  <span>타입</span>
                  <span />
                </div>
              )}

              {fieldMappings.map((mapping, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto_auto] gap-1 items-center">
                  <Input
                    className="h-7 text-xs"
                    placeholder="sourceField"
                    value={mapping.sourceField}
                    onChange={(e) =>
                      setFieldMappings((prev) =>
                        prev.map((m, idx) =>
                          idx === i ? { ...m, sourceField: e.target.value } : m,
                        ),
                      )
                    }
                  />
                  <Select
                    value={
                      datasetColumns.find((c) => c.columnName === mapping.targetColumn)
                        ? mapping.targetColumn
                        : '__custom__'
                    }
                    onValueChange={(v) =>
                      setFieldMappings((prev) =>
                        prev.map((m, idx) =>
                          idx === i ? { ...m, targetColumn: v === '__custom__' ? '' : v } : m,
                        ),
                      )
                    }
                  >
                    <SelectTrigger size="sm" className="text-xs">
                      <SelectValue placeholder="컬럼 선택" />
                    </SelectTrigger>
                    <SelectContent>
                      {datasetColumns.map((col) => (
                        <SelectItem key={col.id} value={col.columnName}>
                          {col.columnName}
                        </SelectItem>
                      ))}
                      <SelectItem value="__custom__">직접 입력</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select
                    value={mapping.dataType}
                    onValueChange={(v) =>
                      setFieldMappings((prev) =>
                        prev.map((m, idx) => (idx === i ? { ...m, dataType: v } : m)),
                      )
                    }
                  >
                    <SelectTrigger size="sm" className="text-xs w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="TEXT">TEXT</SelectItem>
                      <SelectItem value="INTEGER">INTEGER</SelectItem>
                      <SelectItem value="DECIMAL">DECIMAL</SelectItem>
                      <SelectItem value="BOOLEAN">BOOLEAN</SelectItem>
                      <SelectItem value="DATE">DATE</SelectItem>
                      <SelectItem value="TIMESTAMP">TIMESTAMP</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    // WD-1023: 줄 삭제 휴지통은 icon-sm(32px)으로 최소 클릭 영역 확보
                    size="icon-sm"
                    className="shrink-0"
                    onClick={() =>
                      setFieldMappings((prev) => prev.filter((_, idx) => idx !== i))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}

              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={() =>
                  setFieldMappings((prev) => [
                    ...prev,
                    { sourceField: '', targetColumn: '', dataType: 'TEXT' },
                  ])
                }
              >
                <Plus className="h-3 w-3" />
                매핑 추가
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: 미리보기 */}
        {step === 2 && (
          <div className="space-y-4">
            <div className="rounded-md border p-4 space-y-3">
              <h3 className="text-sm font-medium">설정 요약</h3>
              <div className="space-y-1.5 text-sm">
                <div className="flex gap-2">
                  <span className="text-muted-foreground w-24 shrink-0">URL</span>
                  <span className="font-mono text-xs break-all">{trimmedUrl}</span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted-foreground w-24 shrink-0">메서드</span>
                  <span>{method}</span>
                </div>
                {dataPath && (
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">데이터 경로</span>
                    <span className="font-mono text-xs">{dataPath}</span>
                  </div>
                )}
                <div className="flex gap-2">
                  <span className="text-muted-foreground w-24 shrink-0">인증</span>
                  <span>{authType === 'NONE' ? '없음' : authType === 'API_KEY' ? 'API Key' : 'Bearer Token'}</span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted-foreground w-24 shrink-0">필드 매핑</span>
                  <span>{fieldMappings.length}개</span>
                </div>
              </div>
            </div>

            {previewResult ? (
              <ApiCallPreview result={previewResult} />
            ) : (
              <div className="text-center py-6">
                <p className="text-sm text-muted-foreground">
                  이전 단계에서 테스트 호출을 실행하면 미리보기 결과가 표시됩니다.
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-3"
                  disabled={previewLoading}
                  onClick={handlePreview}
                >
                  {previewLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  테스트 호출
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Step 4: 실행 옵션 */}
        {step === 3 && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${baseId}-pipelineName`}>파이프라인 이름</Label>
              <Input
                id={`${baseId}-pipelineName`}
                value={pipelineName}
                onChange={(e) => setPipelineName(e.target.value)}
                // 서버 상한(100자, WD-2072)과 같게 — 마지막 단계에서 완료를 누른 뒤에야 거절을 알지 않게
                maxLength={100}
                placeholder={defaultPipelineName}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${baseId}-loadStrategy`}>적재 전략</Label>
              <Select value={loadStrategy} onValueChange={setLoadStrategy}>
                <SelectTrigger id={`${baseId}-loadStrategy`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="REPLACE">교체 (REPLACE) — 기존 데이터 삭제 후 삽입</SelectItem>
                  <SelectItem value="APPEND">추가 (APPEND) — 기존 데이터에 추가</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {canExecutePipeline && (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="executeImmediately"
                  checked={executeImmediately}
                  onCheckedChange={(v) => setExecuteImmediately(!!v)}
                />
                <Label htmlFor="executeImmediately" className="cursor-pointer">
                  생성 후 즉시 실행
                </Label>
              </div>
            )}

            {canWriteTrigger && (
              <div className="border rounded-md p-3 space-y-3">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="scheduleEnabled"
                    checked={scheduleEnabled}
                    onCheckedChange={(v) => setScheduleEnabled(!!v)}
                  />
                  <Label htmlFor="scheduleEnabled" className="cursor-pointer">
                    스케줄 설정 (선택)
                  </Label>
                </div>

                {scheduleEnabled && (
                  <div className="space-y-2 pt-1">
                    <div className="space-y-1.5">
                      <Label htmlFor={`${baseId}-cron`} className="text-xs">
                        Cron 표현식
                      </Label>
                      {/* 예시 문구를 aria-describedby 로 입력에 연결한다 (#432, §J). */}
                      <Input
                        id={`${baseId}-cron`}
                        aria-describedby={`${baseId}-cron-help`}
                        placeholder="0 0 * * * (매일 자정)"
                        value={cronExpression}
                        onChange={(e) => setCronExpression(e.target.value)}
                        className="font-mono text-sm"
                      />
                      <p id={`${baseId}-cron-help`} className="text-xs text-muted-foreground">
                        예: <code>0 9 * * 1-5</code> — 평일 오전 9시
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`${baseId}-scheduleName`} className="text-xs">
                        스케줄 이름 (선택)
                      </Label>
                      <Input
                        id={`${baseId}-scheduleName`}
                        placeholder="매일 API 동기화"
                        value={scheduleName}
                        onChange={(e) => setScheduleName(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="flex justify-between sm:justify-between">
          <Button
            variant="outline"
            onClick={step === 0 ? () => onOpenChange(false) : handleBack}
            disabled={createApiImport.isPending}
          >
            {step === 0 ? '취소' : '이전'}
          </Button>
          <div className="flex gap-2">
            {step < STEPS.length - 1 ? (
              <Button onClick={handleNext}>다음</Button>
            ) : (
              <Button onClick={handleComplete} disabled={createApiImport.isPending}>
                {createApiImport.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                완료
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
