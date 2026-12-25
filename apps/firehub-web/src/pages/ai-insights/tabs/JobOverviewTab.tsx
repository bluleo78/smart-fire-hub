import { CalendarClock, ChevronDown, Sparkles } from 'lucide-react';
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { type UseFormReturn, useWatch } from 'react-hook-form';
import { Link } from 'react-router-dom';

import { proactiveApi, type ProactiveJob, type ReportTemplateSummary, type TemplateSection, type TriggerType } from '@/api/proactive';
import { PendingButton } from '@/components/PendingButton';
import { RequiredMark } from '@/components/RequiredMark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { linkedAriaProps } from '@/components/ui/form-field-aria';
import { InlineBanner } from '@/components/ui/inline-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { DelayedStatus } from '@/components/ui/table-empty';
import { Textarea } from '@/components/ui/textarea';
import { useCronPreview } from '@/hooks/queries/useCronPreview';
import { useAuth } from '@/hooks/useAuth';
import { useIsMounted } from '@/hooks/useIsMounted';
import { offlineListMessage, type OfflinePausedState } from '@/hooks/useOnlineStatus';
import { extractApiError, isRetryableLoadError } from '@/lib/api-error';
import { cronTooFrequentMessage } from '@/lib/cron-frequency';
import { cronToLabel } from '@/lib/cron-label';
import { getExecutionDisplayStatus, isDeliveryFailed } from '@/lib/error-classifier';
import { getStatusBadgeVariant, getStatusLabel, parseUtcDate } from '@/lib/formatters';
import { formatInstantInZone, formatNextRunWithZone, isUnscheduledJob } from '@/lib/next-run';
import { classifyProactiveTemplateGenerationError } from '@/lib/proactive-template-generation-error';
import { hasVisibleText } from '@/lib/text-rules';
import { describeTimezone, TIMEZONE_OPTIONS } from '@/lib/timezone-data';
import {
  channelTypeLabel,
  CRON_REQUIRED_MESSAGE,
  goalTemplateName,
  MAX_JOB_PROMPT_LENGTH,
  NON_DELIVERING_CHANNELS,
  type ProactiveJobFormValues,
  UNSUPPORTED_DELIVERY_CHANNELS,
} from '@/lib/validations/proactive-job';

import { isAnomalyTrigger } from '../anomaly-trigger';
import ChannelRecipientEditor from '../components/ChannelRecipientEditor';
import { DeliveryFailedBadge } from '../components/DeliveryFailedBadge';
import type { EmailDraft } from '../components/EmailTagInput';
import { SectionPreview } from '../components/SectionPreview';
import { hasNoDeliverableChannel, hasUnsupportedChannel, resolveChannelList } from '../default-channels';

type CreationMode = 'manual' | 'goal';

const CRON_PRESETS = [
  { label: '매시간', value: '0 * * * *' },
  { label: '매 30분', value: '*/30 * * * *' },
  { label: '매일 오전 8시', value: '0 8 * * *' },
  { label: '매일 오전 9시', value: '0 9 * * *' },
  { label: '매일 오후 6시', value: '0 18 * * *' },
  { label: '매주 월요일 오전 9시', value: '0 9 * * 1' },
  { label: '매주 금요일 오전 9시', value: '0 9 * * 5' },
  { label: '매월 1일 오전 9시', value: '0 9 1 * *' },
  { label: '직접 입력', value: '__custom__' },
];

interface JobOverviewTabProps {
  job: ProactiveJob | undefined;
  /**
   * 검증 스키마(resolverSchema)와 같은 기준 작업 — 폼 시드·주기 비교(cronUnchanged)가 쓰는 멈춘 값(baseJob).
   *
   * `triggerUnchanged`·`cronRequiredHint` 도 이것을 써야 「안 건드린 주기는 필수 아님」 판정과 안내가 어긋나지 않는다:
   * 최신 조회 값을 쓰면 편집 중 다른 곳이 트리거·주기를 바꾼 순간 안내가 제멋대로 뜨고 저장 버튼 판정과 갈린다(WD-1109 반려 2).
   * 표시용(읽기 카드·활성 여부)은 `job` 을 그대로 쓴다.
   */
  baseJob: ProactiveJob | undefined;
  isNew: boolean;
  isEditing: boolean;
  form: UseFormReturn<ProactiveJobFormValues>;
  templates: ReportTemplateSummary[];
  /**
   * 양식 목록 조회의 멈춤 판정(useOfflinePaused 결과, WD-1198) — offline·waiting 이면 목록을 못 받은 채라 고르기를 비활성으로 두고
   * (폼의 templateId 값은 그대로), offline 일 때만 연결 대기 안내를 보인다(온라인 대기는 곧 이어질 조회라 안내 없이 비활성만).
   */
  templatesPaused: OfflinePausedState;
  /**
   * 양식 목록 조회가 실패해 목록이 없는 상태(WD-1321 리뷰 후속) — 목록은 쪽을 모두 받아야 성공하므로(한 쪽만 실패해도 실패),
   * 실패한 채로 두면 고르기에 「기본」 하나만 남아 양식이 없는 것처럼 보인다. 있으면 고르기를 비활성으로 두고(값은 그대로)
   * 서버 사유와 「다시 시도」를 보인다. 목록을 받은 적이 있으면(재조회만 실패) 넘기지 않는다.
   */
  templatesLoadError?: { error: unknown; retrying: boolean; onRetry: () => void } | null;
  /** 사용자 입력으로 폼이 변경됐을 때 호출 — 이탈 가드용 dirty 마킹 (이슈 #59) */
  onChange?: () => void;
  /** 「직접 입력」 칸에 사용자가 넣은 값 — 고르지 않았으면 null(WD-962) */
  customCronValue: string | null;
  onCustomCronValueChange: (value: string | null) => void;
  /** 폼에 넣기 전의 치던 외부 이메일 — 탭이 바뀌어도 남게 페이지가 든다(WD-1926) */
  emailDraft: EmailDraft;
  onEmailDraftChange: (draft: EmailDraft) => void;
}

function ReadonlyCard({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    // min-w-0 + wrap-anywhere (WD-632, WD-648 유틸리티로 정리): 이 카드는 grid-cols-2 칸의 자식이라 기본 최소 폭이 내용 폭이다.
    // 공백 없는 긴 값(200자 작업명 등)이 칸을 늘려 카드 밖·화면 밖으로 뻗지 않도록, 칸 폭 안에서 전부 줄바꿈해 보인다(상세라 자르지 않음).
    <div className="min-w-0 space-y-1">
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">{label}</p>
      <div className="text-sm wrap-anywhere">{value}</div>
    </div>
  );
}

/** AI 생성(WD-455)이 실패해 고정 구성으로 대신했을 때 보여 주는 안내. */
const AI_FALLBACK_NOTICE = 'AI 생성에 실패해 기본 구성(4개 섹션)으로 만들었습니다.';

/**
 * 고정 4개 섹션 구성(요약·상세 분석·주요 지표·권고사항). WD-455 부터는 AI 생성(POST /proactive/templates/generate)이 실패했을 때의
 * 대체 구성이다 — AI 를 쓸 수 없는 테넌트(자격증명 미설정 등)에서도 목표 기반 작업을 만들 수 있게 남겨 둔다.
 */
function generateAutoTemplate(question: string): TemplateSection[] {
  return [
    {
      key: 'summary',
      label: '요약',
      type: 'text',
      required: true,
      instruction: `"${question}"에 대한 핵심 발견사항을 요약하세요.`,
    },
    {
      key: 'analysis',
      label: '상세 분석',
      type: 'text',
      instruction: `"${question}"에 대해 데이터를 기반으로 상세 분석하세요.`,
    },
    {
      key: 'metrics',
      label: '주요 지표',
      type: 'cards',
      instruction: '관련 핵심 지표를 카드로 표시하세요.',
    },
    {
      key: 'recommendation',
      label: '권고사항',
      type: 'recommendation',
      instruction: '분석 결과를 바탕으로 구체적 조치를 제안하세요.',
    },
  ];
}

export default function JobOverviewTab({
  job, baseJob, isNew, isEditing, form, templates, templatesPaused, templatesLoadError, onChange, customCronValue, onCustomCronValueChange,
  emailDraft, onEmailDraftChange,
}: JobOverviewTabProps) {
  const { register, watch, setValue, getValues, formState: { errors } } = form;
  const { isAdmin } = useAuth();
  // 접근성: 그룹 라벨↔위젯 연결용 id 접두사 (#432).
  // 기존 하드코딩 id(job-name, mode-manual 등)는 E2E 계약이라 그대로 둔다.
  const baseId = useId();
  // dirty 마킹 헬퍼 — onChange가 없으면 no-op (이슈 #59)
  const markDirty = useCallback(() => onChange?.(), [onChange]);
  // 작업 이름·분석 프롬프트·실행 주기(직접 입력)는 입력할 때마다 그 칸만 검증한다(WD-500, WD-962). 폼 mode 가 onSubmit 이라,
  // 공백만 넣거나 너무 잦은 cron 을 넣으면 「생성/저장」이 isValid 로 꺼져 제출이 없고 errors 도 안 채워져 칸 아래 문구가 안 보였다.
  // 전역 mode 는 다른 칸 동작을 바꾸므로 두지 않고, 포커스 이탈(onBlur)에는 걸지 않는다 — 손대지 않은 빈 새 작업 폼에서
  // 칸만 지나쳐도 빨간 문구가 뜨지 않게.
  const markAndValidate = (field: 'name' | 'prompt' | 'cronExpression') => {
    markDirty();
    void form.trigger(field);
  };
  // 프롬프트를 친 횟수 — 모드 전환의 비동기 검사가 끝났을 때 그 사이 사용자가 쳤는지 가린다(WD-963 리뷰).
  const promptEdits = useRef(0);
  // 생성이 자동으로 채운 작업 이름 — 사용자가 이름 칸에 손대지 않은 동안만 다시 생성한 질문을 따른다(WD-1942)
  const autoNameRef = useRef<string | null>(null);
  const validatedField = (field: 'name' | 'prompt') => ({
    onChange: () => {
      if (field === 'prompt') promptEdits.current += 1;
      // 고쳤다가 같은 글자로 되돌려도 직접 쓴 이름이다(WD-1942)
      if (field === 'name') autoNameRef.current = null;
      markAndValidate(field);
    },
  });
  // 새 작업 폼에서 「만들기」가 꺼진 이유를 칸 아래에 안내하려고 이름·프롬프트 값을 구독한다(WD-812).
  // watch() 대신 useWatch 를 쓴다 — React Compiler 린트가 watch() 를 막는다. 안내에는 「비었는가」만 필요하므로
  // compute 로 불리언만 구독해, 값이 비었다↔찼다로 바뀔 때만 다시 그린다.
  const nameEmpty = useWatch({ control: form.control, name: 'name', compute: (v) => !hasVisibleText(v) });
  const promptEmpty = useWatch({ control: form.control, name: 'prompt', compute: (v) => !hasVisibleText(v) });
  // 안내는 새 작업에서만, 칸이 비어 있고 오류 문구가 없을 때만 보인다 — 오류 문구(공백만 입력 등)와 겹치지 않게 한다.
  const showPromptHint = isNew && promptEmpty && !errors.prompt;
  const channels = watch('config.channels');
  const cronExpression = watch('cronExpression');
  const timezone = watch('timezone');

  // 「다음 실행」은 서버가 스케줄러와 같은 서머타임 규칙으로 계산한 값을 쓴다(WD-391) — 화면이 따로 계산하면 전환일에
  // 실제 실행과 달랐다. 이상 감지 전용(ANOMALY)·너무 잦은 주기(폼 검증이 이미 안내)일 때는 묻지 않는다.
  const cronForPreview = cronExpression && cronExpression !== '__custom__' ? cronExpression : '';
  const nextRunPreview = useCronPreview('proactive', cronForPreview, timezone, {
    count: 1,
    // 읽기 전용 화면에는 이 안내가 없으므로 편집·생성 중에만 묻는다
    enabled:
      (isEditing || isNew) &&
      watch('triggerType') !== 'ANOMALY' &&
      !cronTooFrequentMessage(cronForPreview),
  });

  // Goal-based mode state
  const [creationMode, setCreationMode] = useState<CreationMode>('manual');
  const [businessQuestion, setBusinessQuestion] = useState('');
  const [autoSections, setAutoSections] = useState<TemplateSection[] | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  // 목표 모드는 프롬프트가 「리포트 양식 자동 생성」으로 채워진다 — 채워지기 전까지 질문 칸 아래에 안내한다.
  // 생성 중에는 이미 누른 뒤라 「누르면 만들 수 있습니다」가 맞지 않으므로 감춘다(WD-812).
  const isGoalNew = isNew && creationMode === 'goal';
  const showGoalHint = isGoalNew && promptEmpty && !isGenerating;
  // 이름 안내는 목표 모드에서 프롬프트가 채워지기 전·생성 중에 감춘다(WD-812) — 목표 모드에서는 이름만 써도
  // 「만들기」가 켜지지 않고 「리포트 양식 자동 생성」이 이름도 채워 주므로, 이름 안내가 「이름만 쓰면 된다」는 오해를 부른다.
  // 생성 중(목표 안내도 감춤)에도 이름 안내가 되살아나지 않게 showGoalHint 가 아니라 모드·생성 상태로 판단한다.
  const showNameHint = isNew && nameEmpty && !errors.name && !(isGoalNew && (promptEmpty || isGenerating));
  const [previewOpen, setPreviewOpen] = useState(true);
  // 고정 구성으로 대신했을 때 서버 사유와 가능한 조치를 함께 안내한다(WD-1539).
  const [generationError, setGenerationError] = useState<ReturnType<typeof classifyProactiveTemplateGenerationError> | null>(null);
  // 생성 요청 차례 번호 — 응답을 기다리는 동안 질문을 고치거나 모드를 바꾸면 늦게 온 응답을 버린다(이전 질문의 구성이 되살아나지 않게).
  const generationSeqRef = useRef(0);
  // 폼 객체는 페이지가 이어 쓴다 — 개요 탭이 내려간 뒤(다른 작업으로 이동 등) 늦은 응답이 새 화면의 칸을 덮지 않게 확인한다(WD-1942)
  const isMounted = useIsMounted();

  /** 진행 중인 생성 응답을 무효로 하고 미리보기·안내를 비운다. 질문 수정·모드 전환 때 부른다. */
  const discardGenerated = useCallback(() => {
    generationSeqRef.current += 1;
    setIsGenerating(false);
    setAutoSections(null);
    setGenerationError(null);
  }, []);

  /** 생성이 폼에 채운 구성·프롬프트를 비운다 — 프롬프트가 비면 「만들기」가 막혀, 화면에서 사라진 구성으로 작업이 만들어지지 않는다(WD-297, WD-1936). */
  const clearGeneratedFields = useCallback(() => {
    setValue('generatedSections', null);
    setValue('prompt', '', { shouldValidate: true });
  }, [setValue]);

  const handleGenerateTemplate = useCallback(async () => {
    const question = businessQuestion.trim();
    // WD-1114: 폭 없는 문자만인 질문은 빈 질문 — 프롬프트·자동 이름에 실리면 폼이 곧바로 막힌다
    if (!hasVisibleText(question)) return;
    const seq = ++generationSeqRef.current;
    setIsGenerating(true);
    setAutoSections(null);
    setGenerationError(null);
    // 다시 생성하는 동안 앞 구성으로 만들 수 없게 비운다 — 끝나면 아래에서 새 값으로 채운다(WD-1936)
    clearGeneratedFields();

    // AI 로 질문에 맞는 섹션 구성을 만든다(WD-455). 서버가 양식 섹션 검사(WD-298)를 통과한 구성만 돌려주므로 그대로 저장할 수 있다.
    // 실패(AI 미설정·타임아웃·규칙 위반 등)하면 고정 4개 구성으로 대신하고 그 사실을 알린다 — 목표 기반 작업 생성 자체는 막지 않는다.
    let sections: TemplateSection[];
    let failure: typeof generationError = null;
    try {
      const { data } = await proactiveApi.generateTemplate(question);
      if (!Array.isArray(data?.sections) || data.sections.length === 0) throw new Error('empty sections');
      sections = data.sections;
    } catch (error) {
      sections = generateAutoTemplate(question);
      failure = classifyProactiveTemplateGenerationError(error);
    }
    // 기다리는 동안 질문을 고쳤거나 모드를 바꿨거나 이 폼을 떠났으면 이 응답은 버린다.
    if (!isMounted() || seq !== generationSeqRef.current) return;

    setAutoSections(sections);
    setGenerationError(failure);
    // 미리보기 구성을 폼에 둬 「생성」 때 리포트 양식으로 저장·연결되게 한다(WD-297) — 전에는 미리보기에만 쓰고 버려 「기본 형식」이 됐다.
    setValue('generatedSections', sections);
    setIsGenerating(false);
    setPreviewOpen(true);

    // Auto-fill form fields
    // shouldValidate: true — 모드 전환 시 prompt를 비워 폼을 invalid 상태로 만들어두므로(#523),
    // 템플릿 생성으로 prompt가 채워진 뒤에는 즉시 재검증해 "생성" 버튼이 다시 활성화되도록 한다.
    setValue('prompt', businessQuestion.trim(), { shouldValidate: true });
    // 공백만 든 이름도 비었다고 보고 자동 이름을 채운다(WD-500) — 스키마가 trim 후 거부하므로 그대로 두면 생성이 막힌다.
    // 손대지 않은 자동 이름도 새 질문의 이름으로 바꾼다(WD-1942)
    const currentName = watch('name');
    if (!hasVisibleText(currentName) || currentName === autoNameRef.current) {
      // Generate a name from the question (first 30 chars)
      const autoName = businessQuestion.trim().slice(0, 30) + (businessQuestion.trim().length > 30 ? '...' : '');
      // shouldValidate: true — 위 prompt 검증 시점엔 이름이 비어 폼이 invalid 로 판정되므로, 이름을 채운 뒤 다시 검증해야
      // 자동 채운 이름만으로도 "생성"이 활성화된다(WD-297).
      setValue('name', autoName, { shouldValidate: true });
      autoNameRef.current = autoName;
    }
    // Clear template selection since we're using auto-generated structure
    setValue('templateId', null);
  }, [businessQuestion, clearGeneratedFields, isMounted, setValue, watch]);

  // 「직접 입력」 칸에 사용자가 넣은 값(customCronValue)으로 칸을 유지한다(WD-962). 값이 프리셋과 같은지로만 칸을 보이면
  // `0 9 * * 1,3` 을 치다 `0 9 * * 1`(프리셋)이 되는 순간 칸이 사라져 초점이 풀린다.
  // 불리언이 아니라 값을 들고 있어, 충돌 재조회 등으로 폼 값이 바뀌면 기억이 저절로 어긋나 풀린다.
  const customCronSelected = customCronValue !== null && customCronValue === cronExpression;

  // 저장된 주기가 없던 작업은 칸이 비어 있어도 검증 전엔 오류가 없어 「저장」만 꺼진다 — 이유를 바로 보인다.
  // 방금 「직접 입력」을 고른 빈 칸은 아직 안내하지 않는다.
  // 단, 트리거를 저장된 그대로 두면 주기 없는 수정도 저장되므로(WD-995) 트리거를 바꾼 때만 안내한다.
  // 기준은 resolverSchema 와 같은 baseJob 이다 — 최신 조회 값을 쓰면 편집 중 다른 곳이 트리거를 바꾼 순간
  // 안내가 제멋대로 뜨고 저장 버튼 판정과 갈린다(WD-1109 반려 2).
  const triggerUnchanged = (watch('triggerType') ?? 'SCHEDULE') === (baseJob?.triggerType ?? 'SCHEDULE');
  const cronRequiredHint =
    !isNew && !baseJob?.cronExpression && !cronExpression && !customCronSelected && !triggerUnchanged
      ? CRON_REQUIRED_MESSAGE
      : undefined;

  // 칸 아래에 보일 cron 문구 — 지금 값이 너무 잦으면 검증 전(편집 진입·트리거 되돌림)에도 바로 보이고, 그 밖의 오류는 검증 결과를 쓴다.
  const cronError = cronTooFrequentMessage(cronForPreview) ?? errors.cronExpression?.message ?? cronRequiredHint;

  // 「직접 입력」을 막 골라 칸이 빈 동안에도 「만들기/저장」은 꺼진다 — 빨간 오류 대신(막 연 칸, WD-500) 회색 안내로 이유를 보인다
  // (WD-962 리뷰 후속). 치다가 지우면 검증 오류(cronError)가 대신 뜨므로 오류가 없을 때만 보인다.
  // 문구는 이 칸의 사실만 말한다 — 「입력하면 만들 수 있다」고 하면 이름·프롬프트가 빈 때 틀린 약속이 된다.
  const cronEmptyHint =
    customCronSelected && !cronExpression && !cronError
      ? `Cron 표현식이 비어 있어 ${isNew ? '만들' : '저장할'} 수 없습니다.`
      : undefined;

  const cronPreset =
    customCronSelected || !CRON_PRESETS.some((p) => p.value !== '__custom__' && p.value === cronExpression)
      ? '__custom__'
      : cronExpression;
  // cron 오류는 직접 입력 칸과 함께만 보인다 — 프리셋을 고른 직후 검증이 끝나기 전의 낡은 오류가, 이을 칸도 없이
  // 프리셋 옆에 남지 않게(WD-963 리뷰). 프리셋 값은 너무 잦지 않고 빈 주기는 「직접 입력」이라 칸 없이 생길 오류는 없다.
  const shownCronError = cronPreset === '__custom__' ? cronError : undefined;

  const nextRunInfo = useMemo(() => {
    const nextDate = nextRunPreview.times[0];
    if (!nextDate) return null;
    // 상세·목록과 같은 규칙(WD-1077): 약어는 다음 실행 시각 기준(WD-417, 서머타임), 표에 없으면 UTC 오프셋.
    return formatNextRunWithZone(nextDate, timezone);
  }, [nextRunPreview.times, timezone]);

  if (!isEditing && !isNew && job) {
    // Read-only view
    const config = job.config ?? {};
    // WD-1485: 채널이 없으면 서버 기본값(채팅)을 보여주고 기본값임을 안내한다
    const { channels: channelList, isDefault: isDefaultChannel } = resolveChannelList(config);

    return (
      <div className="space-y-6 pt-4">
        {/* 기본 정보 */}
        <div className="rounded-lg border p-4 space-y-4">
          {/* WD-811 — 섹션 제목이 본문 14px 와 같아 위계가 없어 데이터셋 상세와 같은 h2 20px 로 통일 */}
          <h2 className="text-xl leading-7 font-semibold">기본 정보</h2>
          <div className="grid grid-cols-2 gap-4">
            <ReadonlyCard label="작업명" value={job.name} />
            <ReadonlyCard
              label="리포트 양식"
              // 템플릿 미지정(또는 템플릿 삭제로 NULL이 된 경우)은 "없음"이 아니라
              // 실제 동작인 "기본 형식"으로 명시한다 (#364)
              value={job.templateName ?? <span className="text-muted-foreground">기본 형식</span>}
            />
            <ReadonlyCard
              label="생성일"
              // 작업 시간대+약어로 보인다(WD-1101) — 브라우저 시간대면 다른 날·시각으로 읽힌다
              value={formatInstantInZone(job.createdAt, job.timezone)}
            />
            <ReadonlyCard
              label="활성 여부"
              value={
                <Badge variant={job.enabled ? 'default' : 'secondary'}>
                  {job.enabled ? '활성' : '비활성'}
                </Badge>
              }
            />
            <ReadonlyCard
              label="트리거 유형"
              value={
                <Badge variant="outline">
                  {job.triggerType === 'ANOMALY' ? '이상 탐지' : job.triggerType === 'BOTH' ? '스케줄 + 이상 탐지' : '스케줄'}
                </Badge>
              }
            />
          </div>
        </div>

        {/* 실행 주기 */}
        <div className="rounded-lg border p-4 space-y-4">
          {/* 같은 h2 20px 섹션 제목 (WD-811) */}
          <h2 className="text-xl leading-7 font-semibold">실행 주기</h2>
          <div className="grid grid-cols-2 gap-4">
            <ReadonlyCard label="스케줄" value={cronToLabel(job.cronExpression, job.triggerType)} />
            <ReadonlyCard label="타임존" value={job.timezone} />
            {isUnscheduledJob(job) ? (
              /* 이상 탐지 전용은 정기 예약 대상이 아니다(WD-993) — 배포 전 예약으로 nextExecuteAt 에 남은 값이
                 있어도 지난 시각을 「다음 실행」으로 보여 주면 정기 실행 중인 줄로 읽힌다. 목록과 같은 '-' 로 둔다.
                 꺼진 작업·주기 없는 작업도 같다(WD-1320) — 목록과 같은 isUnscheduledJob 기준이며 발화하지 않으므로 남은 값을 보이지 않는다. */
              <ReadonlyCard label="다음 실행" value="-" />
            ) : job.nextExecuteAt ? (
              /* 작업 시간대 기준 + 약어로 보인다(WD-1077) — formatDate 는 브라우저 시간대·이름 없이 보여
                 바로 위 「타임존」 카드·편집 미리보기와 같은 실행이 다른 시각처럼 보였다. 약어는 그 시각 기준(서머타임 반영). */
              <ReadonlyCard label="다음 실행" value={formatNextRunWithZone(parseUtcDate(job.nextExecuteAt), job.timezone)} />
            ) : (
              /* 활성 + cron 이 있는데 다음 실행 시각이 없으면 스케줄러 미등록 상태다 (#354).
                 목록과 같은 신호를 상세에도 노출해, '활성' 배지만 보고 도는 줄 아는 상황을 막는다.
                 꺼진 작업·주기 없는 작업·ANOMALY 는 위 갈래에서 이미 걸러져 여기까지 오지 않는다(WD-993·WD-1320). */
              <ReadonlyCard
                label="다음 실행"
                value={
                  <span className="text-destructive font-medium" data-testid="schedule-unregistered">
                    미등록 — 스케줄러에 등록되지 않아 실행되지 않습니다
                  </span>
                }
              />
            )}
            {job.lastExecutedAt && (
              /* 작업 시간대 기준 + 약어로 보인다(WD-1097) — 같은 카드의 「타임존」·「다음 실행」(WD-1077)과 같은 기준이어야 한다.
                 formatDate 는 브라우저 시간대·이름 없이 보여 UTC 브라우저에선 KST 작업의 실행이 다른 날·시각으로 읽혔다. */
              <ReadonlyCard
                label="마지막 실행"
                value={formatInstantInZone(job.lastExecutedAt, job.timezone)}
              />
            )}
          </div>
        </div>

        {/* 프롬프트 */}
        <div className="rounded-lg border p-4 space-y-2">
          {/* 같은 h2 20px 섹션 제목 (WD-811) */}
          <h2 className="text-xl leading-7 font-semibold">분석 프롬프트</h2>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{job.prompt}</p>
        </div>

        {/* 전달 채널 */}
        <div className="rounded-lg border p-4 space-y-3">
          {/* 같은 h2 20px 섹션 제목 (WD-811) */}
          <h2 className="text-xl leading-7 font-semibold">전달 채널</h2>
          {channelList.length === 0 ? (
            <p className="text-sm text-muted-foreground">설정된 채널이 없습니다.</p>
          ) : (
            <div className="space-y-2">
              {channelList.map((ch, idx) => {
                if (typeof ch === 'string') {
                  return (
                    <div key={idx} className="flex items-center gap-2">
                      <Badge variant="outline">{channelTypeLabel(ch)}</Badge>
                      {/* WD-994 리뷰 후속: 구 형식 문자열 'WEBHOOK' 도 객체 형식처럼 「전달 안 됨」을 알린다 */}
                      {NON_DELIVERING_CHANNELS.has(ch) && <span className="text-xs text-muted-foreground">전달 안 됨</span>}
                    </div>
                  );
                }
                const c = ch as { type?: string; recipientUserIds?: unknown[]; recipientEmails?: unknown[] };
                // WD-994: 웹훅·Slack·카카오도 한글 라벨로 보인다
                const label = channelTypeLabel(c.type);
                const isNonDelivering = c.type !== undefined && NON_DELIVERING_CHANNELS.has(c.type);
                const userCount = c.recipientUserIds?.length ?? 0;
                const emailCount = c.recipientEmails?.length ?? 0;
                return (
                  <div key={idx} className="flex items-center gap-2">
                    <Badge variant="outline">{label}</Badge>
                    {/* WD-994·WD-1492: 웹훅·Slack·카카오는 서버가 발송하지 않으므로 수신자 요약·「본인에게만 전달」 대신 「전달 안 됨」으로 알린다 */}
                    {isNonDelivering ? (
                      <span className="text-xs text-muted-foreground">전달 안 됨</span>
                    ) : (
                      <>
                        {userCount > 0 && <span className="text-xs text-muted-foreground">사용자 {userCount}명</span>}
                        {emailCount > 0 && <span className="text-xs text-muted-foreground">외부 이메일 {emailCount}건</span>}
                        {userCount === 0 && emailCount === 0 && (
                          <span className="text-xs text-muted-foreground">본인에게만 전달</span>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
              {isDefaultChannel && (
                <p className="text-xs text-muted-foreground">채널 미설정 — 기본값</p>
              )}
            </div>
          )}
        </div>

        {/* 마지막 실행 상태 */}
        {job.lastExecution && (() => {
          // 의도된 건너뜀(서버는 FAILED 로 남김)은 실행 상세와 같게 회색 「건너뜀」 뱃지 + 중립 톤 사유로 보인다 (WD-191)
          const displayStatus = getExecutionDisplayStatus(job.lastExecution.status, job.lastExecution.errorMessage);
          const isSkipped = displayStatus === 'SKIPPED';
          // 발송 실패(WD-1508): isDeliveryFailed 참고 — 상태 뱃지는 「완료」 그대로, 사유 글자만 빨강 대신 주황이다.
          const deliveryFailed = isDeliveryFailed(job.lastExecution);
          const reasonTone = isSkipped
            ? 'text-muted-foreground'
            : deliveryFailed
              ? 'text-caution'
              : 'text-destructive';
          return (
            <div className="rounded-lg border p-4 space-y-2">
              {/* 같은 h2 20px 섹션 제목 (WD-811) */}
              <h2 className="text-xl leading-7 font-semibold">마지막 실행 상태</h2>
              {/* flex-wrap + break-words: 모바일(390px)에서 긴 사유가 칸 밖으로 뻗지 않고 줄바꿈되게 한다 */}
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={getStatusBadgeVariant(displayStatus)}>
                  {getStatusLabel(displayStatus)}
                </Badge>
                {deliveryFailed && <DeliveryFailedBadge />}
                {job.lastExecution.errorMessage && (
                  <span
                    className={`min-w-0 break-words text-sm ${reasonTone}`}
                    data-testid="last-execution-reason"
                  >
                    {job.lastExecution.errorMessage}
                  </span>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    );
  }

  // Edit / Create mode
  return (
    <div className="space-y-6 pt-4 max-w-2xl">
      {/* 작성 모드 선택 (신규 생성 시에만) */}
      {isNew && (
        <div className="space-y-3">
          {/* 라디오 그룹 전체의 제목이라 단일 입력이 없다 — span 으로 두고
              role=radiogroup 루트에 aria-labelledby 로 이름을 연결한다 (#432) */}
          <span id={`${baseId}-creation-mode-label`} className="block text-sm leading-none font-medium">
            작성 모드
          </span>
          <RadioGroup
            aria-labelledby={`${baseId}-creation-mode-label`}
            value={creationMode}
            onValueChange={(v) => {
              setCreationMode(v as CreationMode);
              // 모드 전환 시 이전 모드에서 입력된 prompt를 초기화한다.
              // prompt textarea는 조건부 렌더링으로만 숨겨질 뿐 RHF 상태(unregister 안 됨)에는
              // 값이 그대로 남아있어, 초기화하지 않으면 "목표 기반" 모드에서 비즈니스 질문/템플릿
              // 생성 없이도 이전 "직접 설정" 모드의 stale한 prompt가 그대로 제출되는 문제가 있었다 (#523).
              // WD-963: trigger 로 isValid 를 맞추되(#523), 손대지 않은 칸의 오류(role=alert)는 바로 지운다 — 그 사이 친 값의 오류는 남긴다.
              setValue('prompt', '');
              const editsAtSwitch = promptEdits.current;
              void form.trigger('prompt').then(() => {
                // 그 사이 치지 않았고 값도 그대로 비었으면 손대지 않은 빈 칸이라 오류만 지운다. 쳤거나 값이 바뀌었으면(생성 채움 등)
                // 빈 값 기준의 이 검사가 늦게 끝나 낡은 「필수」 오류를 덮어썼을 수 있어, 지금 값으로 다시 검사한다(WD-963 리뷰 — 경합).
                if (promptEdits.current === editsAtSwitch && !getValues('prompt')) form.clearErrors('prompt');
                else void form.trigger('prompt');
              });
              // 목표 기반 구성도 같은 이유로 비운다 — 「직접 설정」으로 돌아가 만든 작업에 양식이 몰래 붙지 않게(WD-297).
              setValue('generatedSections', null);
              discardGenerated();
              markDirty();
            }}
            className="flex gap-4"
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="manual" id="mode-manual" />
              <Label htmlFor="mode-manual" className="font-normal cursor-pointer">
                직접 설정
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="goal" id="mode-goal" />
              <Label htmlFor="mode-goal" className="font-normal cursor-pointer">
                목표 기반
              </Label>
            </div>
          </RadioGroup>
          <p className="text-xs text-muted-foreground">
            {creationMode === 'manual'
              ? '리포트 양식과 프롬프트를 직접 구성합니다.'
              : 'AI가 비즈니스 질문에 맞는 리포트 섹션 구성을 만듭니다. 작업을 생성하면 이 구성이 리포트 양식으로 함께 저장됩니다.'}
          </p>
        </div>
      )}

      {/* 목표 기반 모드 UI — WD-755: 영역 면은 알파 없는 단색 bg-muted(/30 은 카드와 갈리지 않는다) */}
      {isNew && creationMode === 'goal' && (
        <div className="space-y-4 rounded-lg border p-4 bg-muted">
          <div className="space-y-2">
            <Label htmlFor="business-question">비즈니스 질문</Label>
            <Textarea
              id="business-question"
              rows={3}
              placeholder="예: 이번 달 매출 하락의 원인을 분석하고 싶습니다"
              aria-describedby={showGoalHint ? 'business-question-hint' : undefined}
              // 질문이 그대로 분석 프롬프트가 되므로 같은 상한을 둔다 — 넘으면 생성 버튼이 안내 없이 비활성화된다(WD-425)
              maxLength={MAX_JOB_PROMPT_LENGTH}
              value={businessQuestion}
              onChange={(e) => {
                setBusinessQuestion(e.target.value);
                // 만든 뒤 질문을 고치면 이전 질문의 구성·프롬프트가 양식으로 저장되지 않게 비운다 — 다시 「리포트 양식 자동 생성」을 눌러야 한다(WD-297).
                // 생성 중에 고쳐도 늦게 온 응답이 이전 질문의 구성을 채우지 않게 함께 무효로 한다(WD-455).
                if (autoSections || isGenerating) {
                  discardGenerated();
                  clearGeneratedFields();
                }
              }}
            />
            {showGoalHint && (
              <p id="business-question-hint" className="text-xs text-muted-foreground">
                비즈니스 질문을 쓰고 「리포트 양식 자동 생성」을 누르면 만들 수 있습니다.
              </p>
            )}
          </div>

          {!generationError && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleGenerateTemplate}
              disabled={!hasVisibleText(businessQuestion) || isGenerating}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isGenerating ? '생성 중...' : '리포트 양식 자동 생성'}
            </Button>
          )}

          {/* 생성 중 스켈레톤 */}
          {isGenerating && (
            <div className="space-y-3">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-3/4" />
            </div>
          )}

          {/* 기본 구성으로 작업을 만들 수 있게 두고, 실패 원인에 맞는 조치만 제공한다(WD-1539). */}
          {generationError && (
            <InlineBanner
              variant="warning"
              title={AI_FALLBACK_NOTICE}
              actions={generationError.retryable && (
                <Button type="button" variant="outline" size="sm" onClick={handleGenerateTemplate}>
                  다시 생성
                </Button>
              )}
            >
              <p className="break-words">{generationError.message}</p>
              {/* 관리자용 설정 화면에서 AI 자격증명을 편집할 수 있다. */}
              {generationError.credentialSetupRequired && isAdmin && (
                <p className="mt-1">
                  <Link to="/admin/settings" className="text-primary underline underline-offset-4">
                    관리자 설정
                  </Link>
                  에서 AI 자격증명을 등록하세요.
                </p>
              )}
              {generationError.credentialSetupRequired && !isAdmin && (
                <p className="mt-1">관리자에게 AI 자격증명 설정을 요청하세요.</p>
              )}
              {!generationError.credentialSetupRequired && !generationError.retryable && (
                <p className="mt-1">기본 구성으로 작업을 만들거나 질문을 수정해 새 양식을 생성할 수 있습니다.</p>
              )}
            </InlineBanner>
          )}

          {/* 생성된 템플릿 프리뷰 */}
          {autoSections && !isGenerating && (
            <Collapsible open={previewOpen} onOpenChange={setPreviewOpen}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-1.5 px-2 -ml-2">
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${previewOpen ? '' : '-rotate-90'}`}
                  />
                  자동 생성된 리포트 양식 ({autoSections.length}개 섹션)
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="rounded-lg border p-3 mt-2 bg-background">
                  <SectionPreview sections={autoSections} />
                </div>
                {/* 생성 때 무엇이 저장되는지 미리 알린다(WD-297) — 양식 목록에서 나중에 고칠 수 있다. */}
                <p className="mt-2 text-xs text-muted-foreground">
                  작업을 생성하면 이 구성이 리포트 양식 「{goalTemplateName(watch('name') ?? '')}」(으)로 저장되어 연결됩니다.
                </p>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      )}

      {/* 작업명 */}
      <div className="space-y-2">
        {/* WD-928: 별표는 aria-hidden 으로 숨겨 이름이 "작업 이름"으로 읽히게 하고, 필수는 aria-required 로 알린다.
            native required 는 브라우저 기본 검증 말풍선이 폼 검증(zod)과 겹쳐 쓰지 않는다.
            바깥 span 은 Label 의 flex gap 이 별표 앞에 끼지 않게 한다. FormField 는 별표 색·간격과 문구 크기가 달라 쓰지 않는다. */}
        <Label htmlFor="job-name">
          <span>
            작업 이름 <RequiredMark />
          </span>
        </Label>
        <Input
          id="job-name"
          aria-required="true"
          placeholder="일일 파이프라인 리포트"
          maxLength={200}
          // WD-963: 오류·안내 문구를 칸에 이어 스크린리더가 초점이 갈 때 이유를 읽게 한다(register 는 aria 를 돌려주지 않아 덮어쓰지 않는다)
          {...linkedAriaProps({
            error: errors.name ? 'job-name-error' : undefined,
            hint: showNameHint ? 'job-name-hint' : undefined,
          })}
          {...register('name', validatedField('name'))}
        />
        {errors.name && (
          <p id="job-name-error" role="alert" className="text-xs text-destructive">{errors.name.message}</p>
        )}
        {showNameHint && (
          <p id="job-name-hint" className="text-xs text-muted-foreground">
            작업 이름을 입력하면 만들 수 있습니다.
          </p>
        )}
      </div>

      {/* 수동 모드 전용 필드 (템플릿, 프롬프트) */}
      {(creationMode === 'manual' || !isNew) && (
        <>
          {/* 템플릿 */}
          <div className="space-y-2">
            <Label htmlFor="job-template">리포트 양식 (선택)</Label>
            <Select
              value={watch('templateId') ? String(watch('templateId')) : 'none'}
              onValueChange={(v) => {
                markDirty();
                setValue('templateId', v === 'none' ? null : Number(v));
              }}
              // 목록을 못 받고 멈춘 동안은 「기본」 하나뿐이라 양식이 없는 것처럼 보인다 — 비활성으로 둔다(값은 그대로, WD-1198)
              // 조회가 실패해 목록이 없을 때도 같은 까닭으로 비활성(WD-1321 리뷰 후속)
              disabled={templatesPaused.offline || templatesPaused.waiting || !!templatesLoadError}
            >
              {/* 긴 양식 이름(최대 200자)이 칸을 폼 밖으로 늘리지 않게 폼 폭에서 멈추고 「…」로 자른다(WD-1991).
                  공용 칸의 값은 flex 라 text-overflow 가 듣지 않아 여기서 block 으로 바꾼다 */}
              <SelectTrigger
                id="job-template"
                // 잘리면 이름 끝의 「(복사본 2)」 같은 구분이 안 보여, 마우스를 올려 전체 이름을 볼 수 있게 한다
                title={templates.find((t) => t.id === watch('templateId'))?.name}
                className="max-w-full *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"
              >
                <SelectValue placeholder="리포트 양식 선택 (없으면 기본)" />
              </SelectTrigger>
              {/* 펼친 목록도 긴 이름만큼 넓어져 화면 밖으로 나가지 않게 폼 폭(max-w-2xl)·화면 폭 중 좁은 쪽에서 멈춘다.
                  고르기 전에 이름을 끝까지 읽을 수 있도록 목록에서는 자르지 않고 줄바꿈한다(WD-1991) */}
              <SelectContent className="max-w-[min(42rem,calc(100vw-1.25rem))]">
                <SelectItem value="none">기본 (선택 안 함)</SelectItem>
                {templates.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)} className="wrap-anywhere">
                    {t.name}{t.builtin && ' (기본)'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* 실제 오프라인일 때만 연결 대기 안내 — 연결되면 자동 재조회로 사라지고 Select 가 풀린다 (WD-1198) */}
            {templatesPaused.offline && (
              <div data-testid="job-template-offline" className="text-xs text-muted-foreground">
                <DelayedStatus>{offlineListMessage('리포트 양식')}</DelayedStatus>
              </div>
            )}
            {/* 조회 실패 — 서버 사유와 「다시 시도」(다시 해도 같은 실패면 버튼 없이 사유만, isRetryableLoadError) (WD-1321 리뷰 후속) */}
            {templatesLoadError && !templatesPaused.offline && (
              <div data-testid="job-template-error" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                <DelayedStatus role="alert">
                  리포트 양식을 불러오지 못했습니다 — {extractApiError(templatesLoadError.error, '잠시 후 다시 시도해 주세요.')}
                </DelayedStatus>
                {isRetryableLoadError(templatesLoadError.error) && (
                  <PendingButton
                    pending={templatesLoadError.retrying}
                    variant="outline"
                    size="sm"
                    onClick={templatesLoadError.onRetry}
                  >
                    다시 시도
                  </PendingButton>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* 트리거 유형 */}
      <div className="space-y-2">
        <Label htmlFor="job-trigger-type">트리거 유형</Label>
        <Select
          value={watch('triggerType') ?? 'SCHEDULE'}
          onValueChange={(v) => {
            markDirty();
            const triggerType = v as TriggerType;
            setValue('triggerType', triggerType);
            // cron 규칙(필수·너무 잦음)은 트리거 유형에 따라 달라진다 — 바꾼 즉시 cron 오류를 맞춰야
            // 이상 탐지를 다녀와도 낡은 오류가 남지 않는다(WD-962 리뷰 후속). 단, cron 이 비어 있으면 다시 검사하지 않고
            // 오류만 지운다 — 검사하면 막 연 빈 「직접 입력」 칸에 빨간 「필수」가 떠서(WD-500) 회색 안내(cronEmptyHint)가,
            // 저장된 주기가 없던 작업이면 cronRequiredHint 가 대신 이유를 보인다.
            if (getValues('cronExpression')) void form.trigger('cronExpression');
            else form.clearErrors('cronExpression');
            // 트리거 유형을 이상 탐지(ANOMALY/BOTH)로 바꿔도 여기서는 config.anomaly.enabled를
            // 건드리지 않아, 모니터링 탭을 방문하지 않고 저장하면 상단 배지는 "활성"인데
            // 실제로는 폴러 대상에서 제외돼 영원히 발화하지 않는 모순 상태가 됐다 (#655).
            // 트리거 유형 선택 시점에 anomaly.enabled를 함께 켜서 폼 상태를 동기화한다.
            // 짝(WD-1470): 반대로 SCHEDULE 로 되돌릴 때 enabled 를 끄지 않으면 저장 payload 가
            // 「스케줄 작업인데 이상 탐지 켜짐」 모순이 된다(서버도 SCHEDULE 저장 시 끈다). 아래 SCHEDULE 분기가 짝이다.
            if (isAnomalyTrigger(triggerType)) {
              const currentAnomaly = getValues('config.anomaly');
              setValue(
                'config.anomaly',
                {
                  enabled: true,
                  metrics: currentAnomaly?.metrics ?? [],
                  sensitivity: currentAnomaly?.sensitivity ?? 'medium',
                  cooldownMinutes: currentAnomaly?.cooldownMinutes ?? 30,
                },
                { shouldValidate: true },
              );
            } else if (triggerType === 'SCHEDULE') {
              // 스케줄로 되돌리면 이상 탐지만 끈다 — 메트릭·민감도·쿨다운은 남겨, 다시 이상 탐지로 바꿀 때 설정을 잃지 않게 한다.
              // 설정이 아예 없던 작업은 만들 것이 없으므로 건드리지 않는다.
              const currentAnomaly = getValues('config.anomaly');
              if (currentAnomaly) {
                setValue('config.anomaly', { ...currentAnomaly, enabled: false }, { shouldValidate: true });
              }
            }
          }}
        >
          <SelectTrigger id="job-trigger-type">
            <SelectValue placeholder="트리거 유형 선택" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="SCHEDULE">스케줄 (정기 실행)</SelectItem>
            <SelectItem value="ANOMALY">이상 탐지 (이벤트 기반)</SelectItem>
            <SelectItem value="BOTH">스케줄 + 이상 탐지</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {watch('triggerType') === 'ANOMALY'
            ? '이상 탐지 시에만 실행됩니다. 모니터링 탭에서 메트릭을 설정하세요.'
            : watch('triggerType') === 'BOTH'
              ? '정기 스케줄과 이상 탐지 모두에 의해 실행됩니다.'
              : '설정된 스케줄에 따라 정기적으로 실행됩니다.'}
        </p>
      </div>

      {/* 프롬프트 — 수동 모드에서만 직접 편집, 목표 모드에서는 자동 채워짐 */}
      {(creationMode === 'manual' || !isNew) && (
        <div className="space-y-2">
          {/* WD-928: 작업 이름 칸과 같은 방식(별표 aria-hidden + aria-required) — 이유는 위 작업명 주석 참고 */}
          <Label htmlFor="job-prompt">
            <span>
              분석 프롬프트 <RequiredMark />
            </span>
          </Label>
          <Textarea
            id="job-prompt"
            aria-required="true"
            rows={4}
            // WD-963: Textarea 는 aria-invalid 테두리 스타일이 없어(shadcn ui 는 고치지 않는다) 사용처에서 작업 이름 칸과 같은 빨간 테두리를 준다
            className="aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40"
            placeholder="어제 파이프라인 실행 결과를 분석하고 주요 이슈를 알려주세요."
            // 서버 상한과 같은 길이까지만 입력받는다 — 넘으면 저장이 400 으로 거부된다(WD-425)
            maxLength={MAX_JOB_PROMPT_LENGTH}
            // WD-963: 작업 이름 칸과 같이 오류·안내 문구를 칸에 잇는다
            {...linkedAriaProps({
              error: errors.prompt ? 'job-prompt-error' : undefined,
              hint: showPromptHint ? 'job-prompt-hint' : undefined,
            })}
            {...register('prompt', validatedField('prompt'))}
          />
          {errors.prompt && (
            <p id="job-prompt-error" role="alert" className="text-xs text-destructive">{errors.prompt.message}</p>
          )}
          {showPromptHint && (
            <p id="job-prompt-hint" className="text-xs text-muted-foreground">
              분석 프롬프트를 입력하면 만들 수 있습니다.
            </p>
          )}
        </div>
      )}

      {/* 실행 주기 — ANOMALY 전용 트리거에서는 불필요 (#38) */}
      {watch('triggerType') !== 'ANOMALY' && (
        <div className="space-y-2">
          <Label htmlFor="job-cron-preset">실행 주기</Label>
          <Select
            value={cronPreset}
            onValueChange={(v) => {
              markDirty();
              onCustomCronValueChange(v === '__custom__' ? '' : null);
              // __custom__ 선택 시 cronExpression을 빈 값으로 설정해 커스텀 입력 필드를 표시 (#43)
              if (v === '__custom__') setValue('cronExpression', '');
              // 프리셋은 값이 바뀌므로 바로 검증해야 이전 값 때문에 꺼진 「만들기/저장」이 켜진다. 직접 입력은 빈 칸을 막 연 것뿐이라 검증하지 않는다
              else setValue('cronExpression', v, { shouldValidate: true });
            }}
          >
            <SelectTrigger id="job-cron-preset">
              <SelectValue placeholder="실행 주기 선택" />
            </SelectTrigger>
            <SelectContent>
              {CRON_PRESETS.map((p) => (
                <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {cronPreset === '__custom__' && (
            <div className="space-y-1">
              <Input
                id="job-cron-custom"
                placeholder="0 9 * * *"
                className="font-mono text-sm"
                // WD-963: 보이는 라벨이 없어 placeholder 만으로는 이름이 안정적이지 않다 — 이름과 필수, 오류·설명·빈 칸 안내를 잇는다
                aria-label="실행 주기 직접 입력 (Cron 표현식)"
                aria-required="true"
                {...linkedAriaProps({
                  error: shownCronError ? 'job-cron-error' : undefined,
                  desc: 'job-cron-custom-desc',
                  hint: cronEmptyHint ? 'job-cron-empty-hint' : undefined,
                })}
                {...register('cronExpression', {
                  onChange: (e) => {
                    // 처음부터 사용자 정의 값이던 편집도 치기 시작하면 「직접 입력」으로 고정한다
                    onCustomCronValueChange(e.target.value);
                    markAndValidate('cronExpression');
                  },
                })}
              />
              <p id="job-cron-custom-desc" className="text-xs text-muted-foreground">Cron 표현식 (분 시 일 월 요일)</p>
              {/* WD-963: cron 오류 — 직접 입력 칸의 aria-describedby 로 읽힌다(글이 있을 때만 잇는다).
                  role=alert 대신 polite: 치는 동안 문구가 글자마다 바뀌어 끼어들고, 편집 진입 때 이미 있는 오류를 곧바로 외치지 않게 한다.
                  live 영역은 칸이 보이는 동안 늘 그려 두고 글만 바꾼다 — 문구와 함께 처음 그려진 live 영역은 스크린리더가
                  바뀜으로 보지 않아 처음 생긴 오류를 읽지 않을 수 있다(WD-963 리뷰). 비었을 때는 sr-only 로 자리를 차지하지 않는다.
                  이름·프롬프트 오류는 한 문구라 role=alert 그대로. */}
              <p id="job-cron-error" aria-live="polite" className={shownCronError ? 'text-xs text-destructive' : 'sr-only'}>
                {shownCronError}
              </p>
            </div>
          )}
          {cronEmptyHint && <p id="job-cron-empty-hint" className="text-xs text-muted-foreground">{cronEmptyHint}</p>}
        </div>
      )}

      {/* 타임존 — ANOMALY 전용 트리거에서는 불필요 (#38) */}
      {watch('triggerType') !== 'ANOMALY' && (
        <div className="space-y-2">
          <Label htmlFor="job-timezone">타임존</Label>
          <Select
            value={timezone}
            onValueChange={(v) => {
              markDirty();
              setValue('timezone', v);
            }}
          >
            <SelectTrigger id="job-timezone">
              <SelectValue placeholder="타임존 선택" />
            </SelectTrigger>
            <SelectContent>
              {/* 이름표는 지금 시각 기준 약어·시차다(WD-417) — 연중 고정 값이면 서머타임 기간에 한 시간 틀렸다. */}
              {TIMEZONE_OPTIONS.map((tz) => {
                const { abbr, offset } = describeTimezone(tz.value, new Date());
                return (
                  <SelectItem key={tz.value} value={tz.value}>
                    {tz.value} ({abbr}, {offset})
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* 다음 실행 시간 — ANOMALY 전용 트리거에서는 불필요 (#38). 아이콘 슬롯은 다른 InlineBanner 처럼 lucide 아이콘을 쓴다 (글자 이모지는 규격·색 토큰이 어긋남, WD-1363) */}
      {watch('triggerType') !== 'ANOMALY' && nextRunInfo && (
        <InlineBanner variant="info" icon={<CalendarClock />}>
          다음 실행: <strong>{nextRunInfo}</strong>
        </InlineBanner>
      )}
      {/* 서버 계산 대기(입력 디바운스 포함)·실패 안내 (WD-391) */}
      {watch('triggerType') !== 'ANOMALY' && nextRunPreview.isLoading && (
        <p role="status" className="text-xs text-muted-foreground">
          다음 실행 시각을 계산하는 중…
        </p>
      )}
      {watch('triggerType') !== 'ANOMALY' && nextRunPreview.error && (
        <InlineBanner variant="warning">
          다음 실행을 계산할 수 없습니다: {nextRunPreview.error}
        </InlineBanner>
      )}

      <Separator />

      {/* 전달 채널 */}
      <div className="space-y-2">
        {/* 채널 편집기는 체크박스 여러 개의 묶음이라 대응하는 단일 입력이 없다 —
            각 채널 체크박스가 자체 라벨을 갖고 있으므로 여기는 섹션 제목 span 으로 둔다 (#432) */}
        <span className="block text-sm leading-none font-medium">전달 채널 및 수신자</span>
        {/* WD-1492: 저장된 채널에 채팅·이메일이 하나도 없으면 서버는 어디로도 보내지 않는데, 저장하면 채팅 보정(WD-1488)으로
            채팅이 붙는다 — 그 사실을 미리 알린다. 안내일 뿐이라 저장 버튼은 막지 않는다(막기는 기존 미지원 채널 검증이 맡음). */}
        {/* 저장값에 Slack·카카오가 있으면 기존 저장 막기(WD-805)가 해제할 때까지 저장을 거절하므로 그 사실을 문구에 덧붙인다 */}
        {!isNew && job && hasNoDeliverableChannel(job.config) && (
          <InlineBanner variant="warning">
            저장된 전달 채널 없음 — 저장하면 채팅으로 전달
            {hasUnsupportedChannel(job.config) && ' Slack·카카오는 해제해야 저장됩니다.'}
          </InlineBanner>
        )}
        <ChannelRecipientEditor
          channels={channels}
          emailDraft={emailDraft}
          onEmailDraftChange={(draft) => {
            // 폼에 넣기 전의 글자도 잃으면 안 되는 입력이라 미저장으로 잡는다(WD-1926)
            markDirty();
            onEmailDraftChange(draft);
          }}
          onChange={(updated) => {
            markDirty();
            // 미지원 채널(Slack·카카오)이 남아 있던 경우에만 바로 다시 검증해, 해제하면 저장 버튼이 풀리게 한다 —
            // 수신자 편집마다 폼 전체를 검증하지 않으려고 조건을 둔다. 이유 문구는 그 채널 카드가 보인다 (WD-805)
            setValue('config.channels', updated, {
              shouldValidate: channels.some((c) => UNSUPPORTED_DELIVERY_CHANNELS.has(c.type)),
            });
          }}
        />
      </div>

      {/* 활성 여부 (편집 모드에서만) */}
      {!isNew && job && (
        <div className="flex items-center gap-3">
          <Switch
            id="job-enabled"
            checked={job.enabled}
            disabled
          />
          <Label htmlFor="job-enabled" className="text-muted-foreground">
            활성 여부 (목록에서 변경)
          </Label>
        </div>
      )}
    </div>
  );
}
