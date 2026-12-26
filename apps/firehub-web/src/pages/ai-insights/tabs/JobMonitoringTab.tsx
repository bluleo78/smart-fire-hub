import { Activity, AlertTriangle, Database, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { type UseFormReturn } from 'react-hook-form';

import type { AnomalyConfig, Sensitivity } from '@/api/proactive';
import { SYSTEM_METRICS } from '@/api/proactive';
import { IntegerTextInput } from '@/components/IntegerTextInput';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { linkedAriaProps } from '@/components/ui/form-field-aria';
import { InlineBanner } from '@/components/ui/inline-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAllDatasets } from '@/hooks/queries/useDatasets';
import { useAnomalyEvents } from '@/hooks/queries/useProactiveMessages';
import { useReportValidity } from '@/hooks/useReportValidity';
import { parseUtcDate } from '@/lib/formatters';
import {
  COOLDOWN_MIN_MESSAGE,
  MIN_COOLDOWN_MINUTES,
  MIN_POLLING_INTERVAL_SECONDS,
  POLLING_INTERVAL_MIN_MESSAGE,
  type ProactiveJobFormValues,
} from '@/lib/validations/proactive-job';

import { isAnomalyTrigger } from '../anomaly-trigger';
import { DEFAULT_POLLING_INTERVAL_SECONDS } from '../buildDefaultValues';

const SENSITIVITY_OPTIONS: { value: Sensitivity; label: string; description: string }[] = [
  { value: 'low', label: '낮음', description: '큰 변동만 감지' },
  { value: 'medium', label: '보통', description: '일반적인 변동 감지' },
  { value: 'high', label: '높음', description: '작은 변동도 감지' },
];

const DEFAULT_ANOMALY_CONFIG: AnomalyConfig = {
  enabled: false,
  metrics: [],
  sensitivity: 'medium',
  cooldownMinutes: 30,
};

/** 커스텀 메트릭 추가 모달의 폼 상태 */
interface CustomMetricForm {
  customName: string;
  customDatasetId: number | '';
  customQuery: string;
  customInterval: number;
}

const DEFAULT_CUSTOM_FORM: CustomMetricForm = {
  customName: '',
  customDatasetId: '',
  customQuery: '',
  customInterval: 600,
};

interface JobMonitoringTabProps {
  form: UseFormReturn<ProactiveJobFormValues>;
  isEditing: boolean;
  /** 이상 탐지 이력 조회용 작업 ID (신규 작업이면 0) */
  jobId?: number;
  /** 사용자 입력으로 폼이 변경됐을 때 호출 — 이탈 가드용 dirty 마킹 (이슈 #59) */
  onChange?: () => void;
  /** 숫자 칸(쿨다운·폴링 주기) 중 하나라도 유효하지 않으면 false — 상위가 저장을 막는 데 쓴다 (WD-906 후속) */
  onIntegerValidityChange?: (valid: boolean) => void;
  /** 커스텀 메트릭 창이 열려 있는가 — 열린 채 뒤로 가면 페이지가 이탈을 물어야 해 페이지가 든다(WD-1926) */
  customMetricOpen: boolean;
  onCustomMetricOpenChange: (open: boolean) => void;
}

/** 이상 탐지 이력 섹션 컴포넌트 */
function AnomalyHistorySection({ jobId }: { jobId: number }) {
  // jobId가 0(신규)이면 훅이 비활성화되므로 안전
  const { data: events = [], isLoading } = useAnomalyEvents(jobId);

  return (
    <div className="rounded-lg border p-4 space-y-4">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-5 w-5 text-warning" />
        {/* WD-811 — 섹션 제목을 데이터셋 상세와 같은 h2 20px 로 통일(본문 14px 와 위계 구분) */}
        <h2 className="text-xl leading-7 font-semibold">최근 이상 탐지</h2>
        {/* 감지 건수 배지 */}
        <Badge variant="secondary">{events.length}</Badge>
      </div>

      {isLoading ? (
        <div className="h-20 bg-muted animate-pulse rounded" />
      ) : events.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-6">
          감지된 이상이 없습니다
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>감지 시간</TableHead>
              <TableHead>메트릭</TableHead>
              <TableHead className="text-right">현재 값</TableHead>
              <TableHead className="text-right">평균</TableHead>
              <TableHead className="text-right">편차(σ)</TableHead>
              <TableHead>민감도</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event) => (
              <TableRow key={event.id}>
                <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                  {parseUtcDate(event.detectedAt).toLocaleString('ko-KR')}
                </TableCell>
                <TableCell className="text-sm font-medium">{event.metricName}</TableCell>
                <TableCell className="text-right text-sm">
                  {event.currentValue.toFixed(2)}
                </TableCell>
                <TableCell className="text-right text-sm text-muted-foreground">
                  {event.mean.toFixed(2)}
                </TableCell>
                <TableCell className="text-right text-sm">
                  <Badge
                    variant={Math.abs(event.deviation) >= 3 ? 'destructive' : 'outline'}
                    className="tabular-nums"
                  >
                    {event.deviation >= 0 ? '+' : ''}{event.deviation.toFixed(2)}σ
                  </Badge>
                </TableCell>
                <TableCell className="text-sm">
                  {SENSITIVITY_OPTIONS.find((s) => s.value === event.sensitivity)?.label ?? event.sensitivity}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export default function JobMonitoringTab({ form, isEditing, jobId = 0, onChange, onIntegerValidityChange, customMetricOpen, onCustomMetricOpenChange }: JobMonitoringTabProps) {
  const { watch, setValue } = form;
  const anomalyConfig: AnomalyConfig = (watch('config.anomaly') as AnomalyConfig | undefined) ?? DEFAULT_ANOMALY_CONFIG;

  // 트리거 유형 — 서버 폴러는 trigger_type IN ('ANOMALY','BOTH') 인 작업만 폴링한다(WD-1470).
  // SCHEDULE 작업에 옛 행의 config.anomaly.enabled=true 가 남아도 실제로는 감시되지 않으므로,
  // 읽기 화면은 enabled 만 보지 않고 트리거까지 만족할 때만 「활성」으로 본다.
  const triggerType = watch('triggerType');
  const anomalyTriggered = isAnomalyTrigger(triggerType);
  const anomalyOn = anomalyConfig.enabled && anomalyTriggered;

  // 접근성: 라벨↔입력 연결용 id 접두사 (#432).
  // 이 탭은 작업 상세/신규에서 재사용되므로 하드코딩 id 대신 useId()로 충돌을 막는다.
  // (이미 하드코딩 id 로 E2E 가 의존하는 sensitivity·cooldown·custom-* 은 그대로 둔다)
  const baseId = useId();

  // 숫자 칸(쿨다운·지표 행 폴링 주기) 유효성을 모아 하나라도 무효면 상위에 false 를 알려 저장을 막는다 (WD-906 후속).
  // 지표 행이 지워져 칸이 사라지면 칸이 스스로 유효로 되돌려 모음에서 빠진다.
  // 어느 칸이 틀렸는지도 화면이 쓴다: 표기가 틀린 동안 폼에는 마지막 숫자가 남아 있어, 그 값의 범위 문구까지 보이면 한 칸에
  // 오류가 둘이 된다(WD-2097 리뷰 후속).
  const [malformedFields, setMalformedFields] = useState<Record<string, boolean>>({});
  const setFieldValid = (id: string, valid: boolean) =>
    setMalformedFields((prev) => ({ ...prev, [id]: !valid }));
  useReportValidity(!Object.values(malformedFields).some(Boolean), onIntegerValidityChange);
  // 커스텀 메트릭 모달의 폴링 주기 칸이 표기 오류인가 — 「추가」 버튼을 막는다
  const [customIntervalValid, setCustomIntervalValid] = useState(true);

  // 시스템 메트릭 Select 리셋용 키 — 메트릭 추가 후 값을 초기화하기 위해 증가시킨다
  const [selectKey, setSelectKey] = useState(0);

  // 커스텀 메트릭 폼 상태
  const [customForm, setCustomForm] = useState<CustomMetricForm>(DEFAULT_CUSTOM_FORM);

  // 데이터셋 목록 — 커스텀 메트릭의 소스 선택에 사용
  // 서버 목록 상한(100)을 넘어도 전부 고를 수 있도록 전 페이지를 모은다 (#732)
  const { data: allDatasets } = useAllDatasets();
  const datasets = allDatasets ?? [];

  const updateAnomaly = (patch: Partial<AnomalyConfig>) => {
    // 이상 탐지 설정 변경 시 이탈 가드용 dirty 마킹 (이슈 #59)
    onChange?.();
    // shouldValidate — 없으면 저장 버튼의 isValid 가 옛 검사 결과에 머물러, 하한 미만 값을 고쳐도 버튼이 꺼진 채다(WD-2097)
    setValue('config.anomaly', { ...anomalyConfig, ...patch }, { shouldDirty: true, shouldValidate: true });
  };

  /**
   * 시스템 메트릭을 추가한다.
   * 추가 후 selectKey를 증가시켜 Select 컴포넌트를 리마운트하여 선택값을 초기화한다.
   * (Radix Select는 controlled value 없이 내부 상태를 유지하므로 key로 강제 리셋)
   */
  const addSystemMetric = (metricKey: string) => {
    const systemMetric = SYSTEM_METRICS.find((m) => m.key === metricKey);
    if (!systemMetric) return;
    if (anomalyConfig.metrics.some((m) => m.metricKey === metricKey)) return;

    updateAnomaly({
      metrics: [
        ...anomalyConfig.metrics,
        {
          id: crypto.randomUUID(),
          name: systemMetric.label,
          source: 'system' as const,
          metricKey: systemMetric.key,
          pollingInterval: DEFAULT_POLLING_INTERVAL_SECONDS,
        },
      ],
    });
    // Select를 리마운트하여 선택값 초기화
    setSelectKey((k) => k + 1);
  };

  /** 커스텀(데이터셋 기반) 메트릭을 추가한다 */
  const addCustomMetric = () => {
    if (!customForm.customName || !customForm.customDatasetId || !customForm.customQuery) return;

    updateAnomaly({
      metrics: [
        ...anomalyConfig.metrics,
        {
          id: crypto.randomUUID(),
          name: customForm.customName,
          source: 'dataset' as const,
          datasetId: Number(customForm.customDatasetId),
          query: customForm.customQuery,
          pollingInterval: customForm.customInterval,
        },
      ],
    });
    // 모달 닫기 및 폼 초기화
    onCustomMetricOpenChange(false);
    setCustomForm(DEFAULT_CUSTOM_FORM);
  };

  const removeMetric = (id: string) => {
    updateAnomaly({
      metrics: anomalyConfig.metrics.filter((m) => m.id !== id),
    });
  };

  const updateMetricInterval = (id: string, interval: number) => {
    updateAnomaly({
      metrics: anomalyConfig.metrics.map((m) =>
        m.id === id ? { ...m, pollingInterval: interval } : m,
      ),
    });
  };

  // 아직 추가되지 않은 시스템 메트릭 목록
  const availableSystemMetrics = SYSTEM_METRICS.filter(
    (sm) => !anomalyConfig.metrics.some((m) => m.metricKey === sm.key),
  );

  /* 이상 탐지가 켜져 있는데 메트릭이 하나도 없으면 폴러가 순회할 대상이 없어 영원히 발화하지 않는다 (#362).
     MetricPollerService는 anomaly.metrics를 순회할 뿐이라 빈 리스트면 enabled=true여도 no-op다.
     '활성' 배지만 보고 감시가 되고 있다고 믿는 조용한 오설정이므로, #354의 '미등록'과 같은 방식으로
     파생 신호(활성 + 메트릭 0개)를 그대로 노출한다. 저장 자체는 막지 않는다 —
     작업을 먼저 만들고 메트릭을 나중에 추가하는 흐름이 정당하고, 이미 저장된 행에는 차단이 아무 도움이 안 된다. */
  // 켜짐 + 메트릭 0개 + 폴러 대상 트리거(ANOMALY·BOTH) — 스케줄 작업은 폴러 대상이 아니라 「미동작」이 아니라 꺼진 것이다 (WD-1470).
  // 편집 폼도 같은 판정을 쓴다: 스케줄이면 위의 노란 「저장하면 꺼집니다」 안내가 이미 이유를 알리므로 빨간 경고를 겹쳐 띄우지 않는다(리뷰 후속).
  const anomalyIdle = anomalyOn && anomalyConfig.metrics.length === 0;

  // 하한보다 작은가 — 칸 아래 문구와 칸의 오류 표시(화면 낭독)가 같은 판정을 쓴다(WD-2097)
  const cooldownTooShort = !malformedFields.cooldown && anomalyConfig.cooldownMinutes < MIN_COOLDOWN_MINUTES;
  const customIntervalTooShort = customIntervalValid && customForm.customInterval < MIN_POLLING_INTERVAL_SECONDS;

  // Read-only view
  if (!isEditing) {
    return (
      <div className="space-y-6 pt-4">
        {/* 이상 탐지 상태 */}
        <div className="rounded-lg border p-4 space-y-4">
          <div className="flex items-center justify-between">
            {/* 같은 h2 20px 섹션 제목 (WD-811) */}
            <h2 className="text-xl leading-7 font-semibold flex items-center gap-2">
              <Activity className="h-5 w-5" />
              이상 탐지
            </h2>
            <Badge
              variant={anomalyIdle ? 'destructive' : anomalyOn ? 'default' : 'secondary'}
              data-testid={anomalyIdle ? 'anomaly-idle-badge' : undefined}
            >
              {anomalyIdle ? '미동작 — 메트릭 없음' : anomalyOn ? '활성' : '비활성'}
            </Badge>
          </div>

          {anomalyOn && (
            <>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">민감도</p>
                  <p className="text-sm">
                    {SENSITIVITY_OPTIONS.find((s) => s.value === anomalyConfig.sensitivity)?.label ?? anomalyConfig.sensitivity}
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">쿨다운</p>
                  <p className="text-sm">{anomalyConfig.cooldownMinutes}분</p>
                </div>
              </div>

              {/* 모니터링 메트릭 목록 */}
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">모니터링 메트릭</p>
                {anomalyConfig.metrics.length === 0 ? (
                  <p className="text-sm text-destructive" data-testid="anomaly-idle-hint">
                    설정된 메트릭이 없습니다. 감시할 대상이 없어 이상 탐지가 실행되지 않습니다 — 편집에서
                    메트릭을 추가하세요.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {anomalyConfig.metrics.map((metric) => (
                      <div key={metric.id} className="flex items-center gap-2 text-sm">
                        <Badge variant="outline">
                          {metric.source === 'system' ? '시스템' : '데이터셋'}
                        </Badge>
                        <span>{metric.name}</span>
                        <span className="text-muted-foreground">({metric.pollingInterval}초)</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* 이상 탐지 이력 — 저장된 작업(jobId > 0)일 때만 표시 */}
        {jobId > 0 && <AnomalyHistorySection jobId={jobId} />}
      </div>
    );
  }

  // Edit mode
  return (
    <div className="space-y-6 pt-4 max-w-2xl">
      {/* 이상 탐지 활성화 */}
      <div className="rounded-lg border p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label
              htmlFor={`${baseId}-anomaly-enabled`}
              className="text-sm font-semibold flex items-center gap-2"
            >
              <Activity className="h-4 w-4" />
              이상 탐지
            </Label>
            {/* 도움말 문구 — aria-describedby 로 Switch 에 연결한다 (§J) */}
            <p id={`${baseId}-anomaly-enabled-desc`} className="text-xs text-muted-foreground">
              메트릭 이상 발생 시 자동으로 분석을 실행합니다
            </p>
          </div>
          <Switch
            id={`${baseId}-anomaly-enabled`}
            aria-describedby={`${baseId}-anomaly-enabled-desc`}
            checked={anomalyConfig.enabled}
            onCheckedChange={(checked) => updateAnomaly({ enabled: checked })}
          />
        </div>

        {/* 토글은 그대로 두되(편집 흐름 보존), 트리거가 스케줄이면 켜도 저장 때 꺼진다는 것을 미리 알린다.
            서버 폴러는 trigger_type 만 보고 SCHEDULE 작업의 config.anomaly.enabled 는 저장 시 꺼진다 (WD-1470). */}
        {anomalyConfig.enabled && !anomalyTriggered && (
          <InlineBanner variant="warning" data-testid="anomaly-schedule-hint">
            트리거 유형이 스케줄이라 저장하면 이상 탐지는 꺼집니다 — 개요 탭에서 트리거 유형을 이상 탐지로 바꾸세요
          </InlineBanner>
        )}

        {anomalyConfig.enabled && (
          <div className="space-y-4 pt-2 border-t">
            {/* 민감도 */}
            <div className="space-y-2">
              <Label htmlFor="sensitivity">민감도</Label>
              <Select
                value={anomalyConfig.sensitivity}
                onValueChange={(v) => updateAnomaly({ sensitivity: v as Sensitivity })}
              >
                <SelectTrigger id="sensitivity">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SENSITIVITY_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label} - {opt.description}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* 쿨다운 */}
            <div className="space-y-2">
              <Label htmlFor="cooldown">쿨다운 (분)</Label>
              {/* WD-906: type="number" 는 `1e` 를 ""로 보고해 `|| 30` 이 입력을 말없이 기본값으로 바꿨다.
                  표기가 덜 된 값은 커밋하지 않고 칸 오류로 알린다. 범위(1분 이상) 안내는 아래에서 그대로 한다. */}
              <IntegerTextInput
                id="cooldown"
                value={anomalyConfig.cooldownMinutes}
                onValueChange={(n) => updateAnomaly({ cooldownMinutes: n })}
                onValidityChange={(v) => setFieldValid('cooldown', v)}
                {...linkedAriaProps({ error: cooldownTooShort ? `${baseId}-cooldown-error` : undefined })}
              />
              {/* 쿨다운 음수 입력 시 Zod 에러 메시지 표시 (#39) */}
              {cooldownTooShort && (
                <p id={`${baseId}-cooldown-error`} className="text-xs text-destructive">{COOLDOWN_MIN_MESSAGE}</p>
              )}
              <p className="text-xs text-muted-foreground">
                이상 탐지 후 동일 메트릭에 대해 재실행까지 대기하는 시간
              </p>
            </div>

            {/* 모니터링 메트릭 */}
            <div className="space-y-3">
              {/* 좁은 화면에서는 제목을 한 줄로 두고 추가 묶음이 다음 줄로 내려가게 한다 — 제목이 한 글자씩 세로로 눌리거나
                  버튼이 카드 밖으로 나가지 않게(WD-301). */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* 대응하는 단일 입력이 없는 그룹 제목이라 label 이 아니라 span 이다 (#432).
                    Label 기본 스타일(text-sm/leading-none/font-medium)을 그대로 재현한다. */}
                <span className="block shrink-0 whitespace-nowrap text-sm leading-none font-medium">모니터링 메트릭</span>
                {/* ml-auto — 줄바꿈돼 혼자 남아도 넓은 화면처럼 오른쪽에 붙어 있게 한다 */}
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {/* 시스템 메트릭 추가 Select
                      key를 addSystemMetric 호출마다 증가시켜 Radix Select를 리마운트하면
                      내부 선택 상태가 초기화되어 동일한 항목을 반복 선택할 수 있다 */}
                  {availableSystemMetrics.length > 0 && (
                    <Select key={selectKey} onValueChange={addSystemMetric}>
                      <SelectTrigger size="sm" className="w-[200px]">
                        <div className="flex items-center gap-1 text-xs">
                          <Plus className="h-3 w-3" />
                          시스템 메트릭 추가
                        </div>
                      </SelectTrigger>
                      {/* popper — SelectValue 없는 액션용 콤보라 기본 item-aligned 는 좌표를 못 구해 목록이
                          뷰포트 밖에 뜨고 페이지가 잠긴다(WD-1335). popper 는 트리거 기준으로 배치한다. */}
                      <SelectContent position="popper">
                        {availableSystemMetrics.map((sm) => (
                          <SelectItem key={sm.key} value={sm.key}>
                            {sm.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {/* 커스텀(데이터셋 기반) 메트릭 추가 버튼 */}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs gap-1"
                    onClick={() => onCustomMetricOpenChange(true)}
                  >
                    <Database className="h-3 w-3" />
                    커스텀 메트릭
                  </Button>
                </div>
              </div>

              {anomalyConfig.metrics.length === 0 ? (
                /* 저장은 막지 않되(#362), 이 상태로 저장하면 이상 탐지가 돌지 않는다는 사실을
                   저장 전에 알린다. 켜져 있을 때만 경고색으로 — 꺼진 상태의 빈 목록은 정상이다. */
                <div
                  className={`text-center py-6 text-sm border rounded-lg border-dashed ${
                    anomalyIdle ? 'text-destructive border-destructive/50' : 'text-muted-foreground'
                  }`}
                  data-testid={anomalyIdle ? 'anomaly-idle-form-hint' : undefined}
                >
                  {anomalyIdle
                    ? '메트릭이 없으면 이상 탐지가 실행되지 않습니다 — 모니터링할 메트릭을 추가하세요'
                    : '모니터링할 메트릭을 추가하세요'}
                </div>
              ) : (
                <div className="space-y-2">
                  {anomalyConfig.metrics.map((metric) => {
                    // 저장돼 있던 값도 편집을 열면 바로 알리도록 값에서 계산한다(WD-2097)
                    const fieldId = `metric-${metric.id}`;
                    const tooShort = !malformedFields[fieldId] && metric.pollingInterval < MIN_POLLING_INTERVAL_SECONDS;
                    const intervalErrorId = `${baseId}-metric-${metric.id}-interval-error`;
                    return (
                      // 좁은 화면에서는 폴링 주기·삭제가 다음 줄로 내려가 이름이 눌리거나 카드 밖으로 나가지 않게 한다(WD-301)
                      <div
                        key={metric.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-3"
                      >
                        <Badge variant="outline" className="shrink-0">
                          {metric.source === 'system' ? '시스템' : '데이터셋'}
                        </Badge>
                        {/* min-w-32 — 0 이면 줄이 바뀌기 전에 이름부터 한 글자 폭으로 눌린다(WD-2097 리뷰 후속) */}
                        <span className="text-sm font-medium flex-1 min-w-32 break-words">{metric.name}</span>
                        {/* 폴링 주기와 삭제는 한 묶음으로 줄바꿈한다 — 따로 두면 중간 폭에서 삭제 버튼만 다음 줄로 떨어진다(WD-2097 리뷰 후속) */}
                        <div className="flex items-center gap-3">
                          {/* items-start + 라벨·단위 h-8: 오류 문구가 칸 아래에 붙어도 "폴링 주기 [칸] 초" 는 칸 높이에 맞춰 한 줄로 읽힌다 */}
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-start gap-2">
                              {/* 반복 렌더되는 메트릭 행이므로 안정 키(metric.id)를 id 에 끼워
                                  행 간 id 충돌을 막는다 (#432). metric.id 는 crypto.randomUUID() 라 안정적. */}
                              <Label
                                htmlFor={`${baseId}-metric-${metric.id}-interval`}
                                className="inline-flex h-8 items-center text-xs text-muted-foreground shrink-0"
                              >
                                폴링 주기
                              </Label>
                              {/* WD-906: 덜 된 숫자를 300 으로 바꾸지 않는다 — 표기 오류는 칸이 보인다 */}
                              <IntegerTextInput
                                id={`${baseId}-metric-${metric.id}-interval`}
                                className="w-20 h-8 text-xs"
                                value={metric.pollingInterval}
                                onValueChange={(n) => updateMetricInterval(metric.id, n)}
                                onValidityChange={(v) => setFieldValid(fieldId, v)}
                                {...linkedAriaProps({ error: tooShort ? intervalErrorId : undefined })}
                              />
                              <span className="inline-flex h-8 items-center text-xs text-muted-foreground">초</span>
                            </div>
                            {/* 문구는 묶음 아래에 둔다 — 안에 두면 「초」가 칸에서 밀린다 */}
                            {tooShort && (
                              <p id={intervalErrorId} className="text-xs text-destructive">{POLLING_INTERVAL_MIN_MESSAGE}</p>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 shrink-0"
                            aria-label={`${metric.name} 메트릭 삭제`}
                            onClick={() => removeMetric(metric.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 이상 탐지 이력 — 편집 모드에서도 저장된 작업이면 표시 */}
      {jobId > 0 && <AnomalyHistorySection jobId={jobId} />}

      {/* 커스텀 메트릭 추가 모달 */}
      <Dialog open={customMetricOpen} onOpenChange={onCustomMetricOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Database className="h-5 w-5" />
              커스텀 메트릭 추가
            </DialogTitle>
            <DialogDescription className="sr-only">모니터링할 커스텀 데이터셋 메트릭을 추가합니다.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* 메트릭 이름 */}
            <div className="space-y-2">
              <Label htmlFor="custom-name">메트릭 이름</Label>
              <Input
                id="custom-name"
                placeholder="예: 신규 주문 건수"
                value={customForm.customName}
                onChange={(e) => setCustomForm((f) => ({ ...f, customName: e.target.value }))}
              />
            </div>

            {/* 데이터셋 선택 */}
            <div className="space-y-2">
              <Label htmlFor="custom-dataset">데이터셋</Label>
              <Select
                value={customForm.customDatasetId !== '' ? String(customForm.customDatasetId) : ''}
                onValueChange={(v) =>
                  setCustomForm((f) => ({ ...f, customDatasetId: Number(v) }))
                }
              >
                <SelectTrigger id="custom-dataset">
                  <SelectValue placeholder="데이터셋 선택" />
                </SelectTrigger>
                <SelectContent>
                  {datasets.map((ds) => (
                    <SelectItem key={ds.id} value={String(ds.id)}>
                      {ds.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* 집계 쿼리 */}
            <div className="space-y-2">
              <Label htmlFor="custom-query">집계 쿼리</Label>
              <Textarea
                id="custom-query"
                placeholder="SELECT COUNT(*) FROM table WHERE ..."
                rows={3}
                value={customForm.customQuery}
                onChange={(e) => setCustomForm((f) => ({ ...f, customQuery: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                단일 숫자 값을 반환하는 SQL 쿼리를 입력하세요
              </p>
            </div>

            {/* 폴링 주기 */}
            <div className="space-y-2">
              <Label htmlFor="custom-interval">폴링 주기 (초)</Label>
              {/* WD-906: 덜 된 숫자를 600 으로 바꾸지 않는다 */}
              <IntegerTextInput
                id="custom-interval"
                value={customForm.customInterval}
                onValueChange={(n) => setCustomForm((f) => ({ ...f, customInterval: n }))}
                onValidityChange={setCustomIntervalValid}
                {...linkedAriaProps({ error: customIntervalTooShort ? `${baseId}-custom-interval-error` : undefined })}
              />
              {/* 60초 미만 입력 시 에러 메시지 표시 (#44) */}
              {customIntervalTooShort && (
                <p id={`${baseId}-custom-interval-error`} className="text-xs text-destructive">{POLLING_INTERVAL_MIN_MESSAGE}</p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onCustomMetricOpenChange(false);
                setCustomForm(DEFAULT_CUSTOM_FORM);
              }}
            >
              취소
            </Button>
            <Button
              type="button"
              disabled={!customForm.customName || !customForm.customDatasetId || !customForm.customQuery || customIntervalTooShort || !customIntervalValid}
              onClick={addCustomMetric}
            >
              추가
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
