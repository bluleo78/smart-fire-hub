import { Lock, Trash2,X } from 'lucide-react';
import { lazy, memo, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';

const ApiCallStepConfig = lazy(() => import('./ApiCallStepConfig'));
const AiClassifyStepConfig = lazy(() => import('./AiClassifyStepConfig'));
const PythonOutputColumns = lazy(() => import('./PythonOutputColumns'));
import { RequiredMark } from '@/components/RequiredMark';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchableSelect } from '@/components/ui/searchable-select';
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
import { Textarea } from '@/components/ui/textarea';
import { useDataset } from '@/hooks/queries/useDatasets';
import { IntegerDraftContext, integerDraftStepPrefix, scopeIntegerDrafts, useIntegerDraftStore } from '@/hooks/useIntegerDrafts';
import { focusWhenLost } from '@/lib/focus-lost';
import { formatDate } from '@/lib/formatters';
import { SYSTEM_COLUMN_NAMES } from '@/lib/validations/dataset';
import { MAX_DESCRIPTION_LENGTH } from '@/lib/validations/description';
import type { PipelineStepResponse } from '@/types/pipeline';

import { useErrorFieldFocus } from '../hooks/useErrorFieldFocus';
import type { EditorAction, EditorStep,PipelineEditorState } from '../hooks/usePipelineEditor';
import { isPipelineNameBlank } from '../hooks/usePipelineValidation';
import { isConfigMasked } from '../utils/config-mask';
import { normalizeLoadStrategy } from '../utils/load-strategy';
import { isUnnamedStep, stepDisplayName } from '../utils/step-display-name';
import { collectAncestorTempIds, collectDescendantTempIds } from '../utils/step-graph';
import { upstreamStepOptions } from '../utils/upstream-step-options';
import DatasetCombobox from './DatasetCombobox';
import { IncrementalProcessingSection } from './IncrementalProcessingSection';
import { preloadScriptEditor } from './script-editor-loader';
// 타입만 가져온다 — 편집기 청크는 아래 lazy 로 계속 지연 로드된다
import type { ScriptEditorHandle } from './ScriptEditor';
import { areStepConfigPanelPropsEqual } from './step-config-panel-props';

// 같은 import 를 미리 받기에도 쓴다 — 첫 스텝 선택 때 편집기 청크를 기다리지 않게 한다(WD-1292)
const ScriptEditor = lazy(preloadScriptEditor);

/**
 * 스텝의 출력 데이터셋 id — 자동 생성 스텝은 임시 데이터셋(autoOutputDatasetId)을 보여 준다
 * (WD-222 — 저장 출력은 null 이지만 표시는 유지). 입력 후보(WD-1089)에서 앞·뒤·자기 스텝 출력을 가를 때 쓴다.
 */
function stepOutputId(s: Pick<EditorStep, 'outputDatasetId' | 'autoOutputDatasetId'>): number | null {
  return s.outputDatasetId ?? s.autoOutputDatasetId ?? null;
}

interface DatasetOption {
  id: number;
  name: string;
  tableName: string;
  /** 데이터셋 출처 — TEMP(러너가 스텝마다 자동 생성한 임시 데이터셋)는 출력 선택 목록에서 뺀다(WD-224). 입력 목록은 그대로 쓴다. */
  originType?: 'SOURCE' | 'DERIVED' | 'TEMP';
}

// 로드 전략별 도움말 — 삼항식 대신 매핑으로 두어 MERGE 추가 시 분기가 늘어나지 않게 한다.
const LOAD_STRATEGY_HELP: Record<string, string> = {
  REPLACE: '출력 테이블을 비운 후 새로 생성합니다',
  APPEND: '기존 데이터에 새 데이터를 추가합니다',
  MERGE: '출력 데이터셋 PK가 같은 행은 덮어쓰고, 없는 행은 추가합니다',
};

interface PipelineInfo {
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

export interface StepConfigPanelProps {
  state: PipelineEditorState;
  /**
   * 선택된 스텝 id (WD-1292). 패널은 `state.selectedStepId` 대신 이 값으로 선택 스텝을 찾는다 —
   * 페이지가 지연값을 넘기면 캔버스 강조와 패널 갱신을 다른 렌더로 나눌 수 있고, memo 비교도 state 쪽 id 를 무시한다.
   */
  selectedStepId: string | null;
  dispatch: React.Dispatch<EditorAction>;
  readOnly: boolean;
  datasets: DatasetOption[];
  /**
   * `datasets`(조회자가 볼 수 있는 데이터셋 전체) 로드 완료 여부. 숨김 참조 판정(목록에 없는 id = 볼 수 없음)은 로드가 끝난 뒤에만 한다 —
   * 로딩 중에 판정하면 잠금 표시가 깜빡이고, MERGE 안내가 잠깐 잘못 바뀐다.
   */
  datasetsLoaded: boolean;
  pipelineInfo?: PipelineInfo;
  /** 증분 처리 컨트롤(예약/취소) 호출에 필요 — 신규 파이프라인(/pipelines/new)에서는 없다 */
  pipelineId?: number;
  /**
   * 서버에 저장된 스텝 목록 — 증분 처리 값(lastRunAt/fullRebuildPending/warnings/fullRebuildMode)은
   * 여기서 이름으로 매칭해 읽는다. 편집기 상태(EditorStep)의 id는 저장할 때마다 서버가
   * 스텝을 전부 삭제·재생성해 매번 바뀌므로 신뢰할 수 없다.
   */
  serverSteps?: PipelineStepResponse[];
  /** 이름 입력(#step-name) 콜백 ref — 「스텝 추가」 직후 편집기 페이지가 새 스텝 이름으로 포커스를 옮기는 데 쓴다(WD-545).
   *  객체 ref 가 아니라 콜백인 이유: 패널도 같은 입력에 자기 ref(WD-560)를 걸어야 하는데, prop 으로 받은 ref 객체를 고치면 안 된다. */
  nameInputRef?: (el: HTMLInputElement | null) => void;
}

/** 캔버스 스텝 노드의 선택자 — 닫기·삭제 뒤 초점 대상(WD-1044, WD-1051). tempId 에 따옴표 등이 있어도 깨지지 않게 escape 한다 */
const nodeSelector = (tempId: string) => `.react-flow__node[data-id="${CSS.escape(tempId)}"]`;

function StepConfigPanelInner({
  state,
  selectedStepId,
  dispatch,
  readOnly,
  datasets,
  datasetsLoaded,
  pipelineInfo,
  pipelineId,
  serverSteps,
  nameInputRef,
}: StepConfigPanelProps) {
  const step = selectedStepId
    ? state.steps.find((s) => s.tempId === selectedStepId) ?? null
    : null;
  const stepIndex = step ? state.steps.findIndex((s) => s.tempId === step.tempId) : -1;
  const stepNumber = stepIndex + 1;

  // 훅은 early return 이전에 호출되어야 한다 (rules-of-hooks). step이 없을 때는 fallback 값 사용.
  const insertTextRef = useRef<((text: string) => void) | null>(null);

  // 스텝 삭제 확인 다이얼로그 표시 여부 — 실수 삭제 방지 (rules-of-hooks: early return 이전 선언)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  // 「삭제」로 닫혔는지 — 그때는 공용 대화상자 복귀(사라진 트리거 대신 살아남은 조상 div 에 임시 tabindex 로 초점)를 막고
  // 이웃 노드로 보낸다(WD-1051). 「취소」로 닫히면 지금처럼 「스텝 삭제」 버튼으로 돌아간다.
  const deleteConfirmedRef = useRef(false);
  // WD-954: 저장 중에 열어 둔 삭제 창이 보기 모드로 바뀐 뒤에도 남아 스텝을 지우는 것을 막는다.
  // 렌더 중 이전 readOnly 와 비교해 상태를 조정한다(useEffect 로 하면 한 프레임 동안 창이 남고,
  // react-hooks 린트의 effect 내 setState 경고도 피한다). 보기 모드가 되는 순간 창을 닫아 이후 다시 수정해도 되살아나지 않는다.
  // 저장 중 잠금(WD-953) 뒤로는 저장 경로로 이 상황에 닿지 않아 방어용으로 남긴다.
  const [prevReadOnly, setPrevReadOnly] = useState(readOnly);
  // 선행 연결·끊김 알림(WD-1950) — sourceTempId·connected 는 알림이 말하는 연결 상태다 — 캔버스에서 그 연결을 다시 바꾸면 사실과 달라지므로 그리지 않는다.
  const [dependencyNotice, setDependencyNotice] = useState<{
    text: string;
    sourceTempId: string;
    connected: boolean;
  } | null>(null);
  if (prevReadOnly !== readOnly) {
    setPrevReadOnly(readOnly);
    if (readOnly) {
      setDeleteDialogOpen(false);
      // 저장·취소로 보기 모드가 되면 옛 알림을 남기지 않는다(WD-1950)
      setDependencyNotice(null);
    }
  }
  // 선택 스텝이 바뀌면 알림을 비운다 — 다른 스텝에 갔다 돌아와도 되살아나지 않는다(WD-1950)
  const [prevSelectedStepId, setPrevSelectedStepId] = useState(selectedStepId);
  if (prevSelectedStepId !== selectedStepId) {
    setPrevSelectedStepId(selectedStepId);
    setDependencyNotice(null);
  }

  // MERGE 로드 전략의 PK 안내에 필요 — 출력 데이터셋의 컬럼 정의를 조회한다.
  // (rules-of-hooks: early return 이전 선언, step이 없으면 id 0으로 비활성 조회)
  // 보안 등급: 조회자가 볼 수 없는 출력 데이터셋(서버가 이름만 null 로 주고 목록에도 없는 id). 숨김이면 상세 조회를 하지 않는다 —
  // 어차피 404 이고, 그 결과(hasPk=false)로 "PK 지정 필요" 같은 사실과 다른 안내가 뜬다(아래 MERGE 분기에서 따로 안내).
  const outputHidden =
    datasetsLoaded && step?.outputDatasetId != null && !datasets.some((d) => d.id === step.outputDatasetId);
  // AI 분류 컬럼 필터 기준(첫 입력)도 같은 규칙으로 숨김 판정
  const primaryInputId = step?.inputDatasetIds[0];
  const primaryInputHidden =
    datasetsLoaded && primaryInputId != null && !datasets.some((d) => d.id === primaryInputId);
  // WD-224: 현재 출력이 다른 스텝의 자동 생성 임시 데이터셋(TEMP)인가. 이 스텝 자신의 TEMP 는 편집기 상태에서 null(자동 생성)로 바뀌어 있으므로
  // 여기 걸리는 것은 다른 스텝·다른 파이프라인의 TEMP 뿐이다 — 서버가 저장을 거부하므로 무엇을 바꿔야 하는지 미리 알린다.
  const outputIsForeignTemp =
    step?.outputDatasetId != null &&
    datasets.some((d) => d.id === step.outputDatasetId && d.originType === 'TEMP');
  // 출력 선택 후보 — TEMP 는 소유 스텝이 실행마다 다시 채우므로 출력으로 고르면 서로의 결과를 덮어쓴다(WD-224). 입력 후보(inputDatasetOptions)는
  // 같은 datasets 를 그대로 쓴다(다른 스텝의 결과를 입력으로 읽는 것은 허용). 현재 값이 TEMP 면 트리거가 빈 칸이 되지 않게 그 항목만 남긴다.
  const outputDatasetOptions = useMemo(
    () =>
      datasets.filter(
        (d) => d.originType !== 'TEMP' || (step?.outputDatasetId != null && d.id === step.outputDatasetId),
      ),
    [datasets, step?.outputDatasetId],
  );
  const { data: outputDataset, isLoading: outputDatasetLoading } = useDataset(
    outputHidden ? 0 : (step?.outputDatasetId ?? 0),
  );
  const pkColumns = outputDataset?.columns.filter((c) => c.isPrimaryKey) ?? [];
  const hasPk = pkColumns.length > 0;
  const pkNames = pkColumns.map((c) => c.columnName);
  // MERGE는 SQL 스텝 + 출력 데이터셋이 지정된 경우에만 의미가 있다.
  // (PYTHON/API_CALL/AI_CLASSIFY나 SQL의 자동 임시 데이터셋은 useDataset 조회 자체가 비활성화되어
  //  hasPk가 항상 false로 떨어지므로, PK 안내 문구와 비활성화 이유가 이 조건 없이는 무의미하게 뜬다.)
  const mergeApplicable = step?.scriptType === 'SQL' && step?.outputDatasetId != null;
  // 조회가 아직 끝나지 않았으면(enabled=true인 최초 로딩) PK 유무를 알 수 없으므로
  // 안내 문구·비활성화 모두 판단을 보류한다 — 그렇지 않으면 로딩 중 잠깐 "PK 없음"으로 오판해 깜빡인다.
  const pkStatusPending = mergeApplicable && outputDatasetLoading;

  // 접근성: 라벨↔컨트롤 연결용 id 접두사 (#432). 기존 하드코딩 id(step-name 등)는 E2E 회귀를 피해 유지하고,
  // 새로 연결하는 것만 useId 로 만든다. (rules-of-hooks: early return 이전 선언)
  const baseId = useId();
  const scriptTypeId = `${baseId}-script-type`;
  const scriptLabelId = `${baseId}-script-label`;
  // DatasetCombobox 는 Popover 트리거 버튼(labelable)에 id 를 심어 라벨과 연결한다.
  const inputDatasetsId = `${baseId}-input-datasets`;
  const outputDatasetId = `${baseId}-output-dataset`;
  const outputDatasetHelpId = `${baseId}-output-dataset-help`;
  const outputDatasetRestrictedId = `${baseId}-output-dataset-restricted`;
  const outputDatasetErrorId = `${baseId}-output-dataset-error`;
  // 이름·스크립트 검증 오류 문구 id — 입력(래퍼)의 aria-describedby 가 가리켜 보조기기가 오류를 읽게 한다(WD-560)
  const nameErrorId = `${baseId}-name-error`;
  const scriptErrorId = `${baseId}-script-error`;

  // 저장 검증 실패 후 첫 오류 필드로 포커스(WD-560). 리듀서의 focusRequest 를 대상 필드가 렌더된 뒤 소비하고 지운다.
  // 스크립트 편집기는 지연 로드되므로 준비되면 넘겨주는 핸들을 state 로 받아, 준비 시점에 이 effect 가 다시 돈다.
  const [scriptEditorHandle, setScriptEditorHandle] = useState<ScriptEditorHandle | null>(null);
  const focusRequest = state.focusRequest;
  const selectedTempId = step?.tempId;
  // 숫자 칸 무효 원문 보관소를 「이 스텝·이 종류·이 설정 번호」 범위로 좁혀 스텝 설정에 내려 준다 (WD-906 후속).
  // 편집기가 들고 있으므로 스텝을 옮기거나 절을 접어 칸이 사라져도 원문·저장 차단이 남는다. (rules-of-hooks: early return 이전 선언)
  const parentIntegerDrafts = useIntegerDraftStore();
  const integerDraftPrefix = step ? integerDraftStepPrefix(step) : null;
  const stepIntegerDrafts = useMemo(
    () => (integerDraftPrefix ? scopeIntegerDrafts(parentIntegerDrafts, integerDraftPrefix) : null),
    [parentIntegerDrafts, integerDraftPrefix],
  );
  // 이 스텝의 요청일 때만 처리한다(WD-633).
  // 잠긴(readOnly) 동안에는 보류한다(WD-953) — 저장 전 검사가 도는 동안 패널이 잠겨 있어, 검증 실패로 요청이 생기는 순간 칸이
  // disabled 라 포커스가 먹지 않고 요청만 지워진다. 요청을 남겨 두면 잠금이 풀린 뒤 이 effect 가 다시 돌아 포커스한다.
  const focusField = !readOnly && focusRequest && focusRequest.stepTempId === selectedTempId ? focusRequest.field : null;
  const clearFocusRequest = () => dispatch({ type: 'CLEAR_FOCUS_REQUEST' });
  // 스크립트 편집기(CodeMirror)는 핸들로 포커스한다 — 지연 로드가 끝날 때까지 요청을 남겨 둔다
  useEffect(() => {
    if (focusField !== 'scriptContent' || !scriptEditorHandle) return;
    scriptEditorHandle.focus();
    dispatch({ type: 'CLEAR_FOCUS_REQUEST' });
  }, [focusField, scriptEditorHandle, dispatch]);
  // 나머지 칸(이름·출력 데이터셋·하위 설정 칸)은 data-error-field 로 표시한 요소를 패널 안에서 찾아 포커스한다(WD-633)
  const panelRootRef = useErrorFieldFocus<HTMLDivElement>(
    focusField === 'scriptContent' ? null : focusField,
    clearFocusRequest,
  );
  const outputDatasetForeignTempId = `${baseId}-output-dataset-foreign-temp`;
  const loadStrategyId = `${baseId}-load-strategy`;
  const loadStrategyHelpId = `${baseId}-load-strategy-help`;
  const loadStrategyMaskedId = `${baseId}-load-strategy-masked`;
  const dependenciesLabelId = `${baseId}-dependencies-label`;
  const addUpstreamId = `${baseId}-add-upstream`;
  // 「선행 스텝 추가」 후보(WD-1950) — 계산 규칙은 upstreamStepOptions (rules-of-hooks: early return 이전 선언)
  const upstreamOptions = useMemo(
    () => (selectedTempId ? upstreamStepOptions(state.steps, selectedTempId) : []),
    [state.steps, selectedTempId],
  );

  // WD-1074 — 스텝마다 datasets.find 하던 O(스텝×데이터셋)을 id→데이터셋 Map 한 번 조회로 줄인다.
  // 같은 id 가 중복되면 find 와 같이 첫 항목이 이기도록 먼저 들어간 것을 유지한다.
  const datasetById = useMemo(() => {
    const map = new Map<number, DatasetOption>();
    for (const d of datasets) if (!map.has(d.id)) map.set(d.id, d);
    return map;
  }, [datasets]);

  // WD-1074/WD-1089/WD-1139/WD-1164 — 입력 후보 순서: [조상 스텝 출력] → [일반 데이터셋] → [병렬 스텝 출력] → [자손 스텝 출력] → [이미 골라 둔 자기 출력].
  // 병렬 스텝 출력 = 조상도 자손도 아닌(아직 의존이 이어지지 않은 새 스텝 포함) 다른 스텝의 출력으로 「[스텝N·병렬]」 로 표시한다.
  // 자기 출력은 입력으로 쓰면 자기 참조라 후보에서 뺀다. 자손 스텝 출력은 이번 실행에선 늦게 채워지지만 이전 실행 결과를 읽는
  // 정당한 쓰임이 있어 지우지 않고 「·뒤」 표시로 끝에 둔다.
  // 「조상 스텝」은 목록 위치가 아니라 의존 그래프에서 이 스텝이 (간접으로라도) 의존하는 선행 스텝이다(WD-1139) — 「스텝 삽입」은
  // 새 스텝을 목록 끝에 붙이므로 위치로 끊으면 실제 선행이 라벨 없이 일반 목록에 묻히고, 목록 앞의 병렬 스텝이 조상으로 잘못 표시된다.
  const inputDatasetOptions = useMemo<DatasetOption[]>(() => {
    if (!step) return [];
    const selfIndex = stepNumber - 1;
    const prev: DatasetOption[] = [];
    const parallel: DatasetOption[] = [];
    const later: DatasetOption[] = [];
    const selfTail: DatasetOption[] = [];
    // 조상·자손·자기 출력은 일반 목록에서 중복으로 빠져야 하므로 id 를 모아 둔다.
    const used = new Set<number>();
    // index 번째 스텝의 출력을 접두(label)를 붙여 list 에 넣는다 — 출력이 없거나 이미 쓴 id·없는 데이터셋이면 건너뛴다.
    const pushStepOutput = (list: DatasetOption[], index: number, label: string) => {
      const id = stepOutputId(state.steps[index]);
      if (id == null || used.has(id)) return;
      const ds = datasetById.get(id);
      if (!ds) return;
      list.push({ ...ds, name: `${label} ${ds.name}` });
      used.add(id);
    };

    // 자손 스텝: 이 스텝을 (간접으로라도) 의존해 뒤에 실행되는 스텝.
    const descendantTempIds = collectDescendantTempIds(state.steps, step.tempId);
    // 조상 스텝: 이 스텝이 (간접으로라도) 의존하는 앞 스텝 — 목록 위치와 무관하게 의존 그래프로만 판정한다(같은 기준: otherSteps 도 이 헬퍼를 쓴다).
    const ancestorTempIds = collectAncestorTempIds(state.steps, step.tempId);

    // 1) 자기 출력을 가장 먼저 판정한다 — 뒤의 어떤 분류보다 먼저 used 에 넣어야, 같은 데이터셋을 앞 스텝이 써도
    //    「[스텝N]」으로 겹쳐 나오지 않고 자기 참조가 후보 전체에서 빠진다.
    //    이미 입력으로 골라 둔 경우에만 맨 끝에 「[이 스텝 출력]」으로 남긴다 — 선택된 값이 후보에서 사라지면
    //    DatasetCombobox 가 선택 칩을 못 그리고 숨은 수만 보여 사용자가 해제할 수 없기 때문이다.
    //    해제하면 후보에서 바로 사라져 다시 고를 수 없다 — 고르면 안 되는 값이라 한 방향 출구로 둔다.
    const selfOutputId = stepOutputId(step);
    if (selfOutputId != null) {
      used.add(selfOutputId);
      const ds = datasetById.get(selfOutputId);
      if (ds && step.inputDatasetIds.includes(selfOutputId)) {
        selfTail.push({ ...ds, name: `[이 스텝 출력] ${ds.name}` });
      } else if (!ds && datasetsLoaded && step.inputDatasetIds.includes(selfOutputId)) {
        // 자기 출력 데이터셋이 목록에 없으면(삭제됨 등) 칩이 안 그려져 자기 참조를 지울 수 없다(WD-1164) —
        // 목록에 없는 데이터셋은 outputHidden/hiddenCount 가 「열람 권한 없음」으로 다루는 것과 같은 상황이라, id·이름을 노출하지 않고
        // 같은 문구로 칩을 보여 해제(X)만 가능하게 한다. 이 id 는 후보(datasets)에 들어가므로 DatasetCombobox 의 hiddenCount(잠금 칩)에서는
        // 빠져 한 데이터셋이 두 칩으로 겹치지 않는다. 로딩 중에는 깜빡임을 막으려 만들지 않는다.
        selfTail.push({
          id: selfOutputId,
          name: '[이 스텝 출력] 열람 권한 없음',
          tableName: '',
        });
      }
    }

    // 2) 조상 스텝 출력: 「[스텝N]」 접두로 맨 앞에 모은다. 목록 인덱스 오름차순으로 훑어 목록 위치와 무관하게
    //    선행만 라벨을 받는다 — 「스텝 삽입」으로 목록 끝에 붙은 실제 선행도 여기에 온다.
    //    순환(잘못된 편집 상태)으로 조상이면서 자손인 스텝은 조상 그룹에서 빼 3) 의 「·뒤」 경고 그룹으로 보낸다(WD-1164).
    for (let index = 0; index < state.steps.length; index++) {
      const tempId = state.steps[index].tempId;
      if (index !== selfIndex && ancestorTempIds.has(tempId) && !descendantTempIds.has(tempId)) {
        pushStepOutput(prev, index, `[스텝${index + 1}]`);
      }
    }

    // 3) 자손 스텝 출력: 「[스텝N·뒤]」 접두로 일반 목록 뒤에 둔다. 조상에서 이미 나온 출력은 used 로 건너뛴다.
    //    목록상 뒤에 있지만 자손이 아닌 스텝(삽입으로 끝에 붙은 선행 등)은 여기 안 들어온다.
    for (let index = 0; index < state.steps.length; index++) {
      if (index !== selfIndex && descendantTempIds.has(state.steps[index].tempId)) {
        pushStepOutput(later, index, `[스텝${index + 1}·뒤]`);
      }
    }

    // 4) 병렬 스텝 출력: 조상도 자손도 아닌 다른 스텝(의존이 아직 없는 새 스텝 포함)의 출력은 「[스텝N·병렬]」 로
    //    일반 목록 뒤·「·뒤」 앞에 둔다(WD-1164). 조상·자손에서 이미 나온 출력은 used 로 건너뛴다.
    for (let index = 0; index < state.steps.length; index++) {
      const tempId = state.steps[index].tempId;
      if (index !== selfIndex && !ancestorTempIds.has(tempId) && !descendantTempIds.has(tempId)) {
        pushStepOutput(parallel, index, `[스텝${index + 1}·병렬]`);
      }
    }

    // 5) 위에서 쓴 id(자기·조상·병렬·자손 스텝 출력)를 뺀 일반 데이터셋 — 라벨이 붙은 id 가 남아 중복으로 안 나오게
    //    모든 push 가 끝난 뒤에 필터링해야 한다.
    const regular = datasets.filter((d) => !used.has(d.id));
    // 6) 조상 → 일반 → 병렬 → 자손 → 자기 출력 순으로 이어 붙인다 — 조상을 맨 앞에, 해제 출구인 자기 출력 칩을 맨 끝에 둔다.
    return [...prev, ...regular, ...parallel, ...later, ...selfTail];
  }, [step, state.steps, stepNumber, datasets, datasetById, datasetsLoaded]);

  // 이 스텝이 의존하는 스텝 중 영구 출력 데이터셋이 없는 (임시 출력) 스텝들
  const tempDependencySteps = useMemo(() => {
    if (!step) return [];
    return state.steps.filter(
      (s) => step.dependsOnTempIds.includes(s.tempId) && s.outputDatasetId === null,
    );
  }, [state.steps, step]);

  // 현재 스텝의 실제 선행(조상) 스텝만 — 스크립트 내 "스텝 참조" UI에서 사용.
  // 배열상 나머지 전부(자신 제외)가 아니라 dependsOnTempIds 체인을 재귀적으로 따라가
  // 실행 순서상 먼저 실행되는 스텝만 후보로 노출한다. 그렇지 않으면 "스텝 삽입"으로 생긴
  // 비선형 DAG에서 아직 산출물이 없는 후행 스텝을 {{#N}}으로 참조하는 설정이 저장까지는
  // 통과했다가 실행 시점에만 실패하게 된다 (#531).
  const otherSteps = useMemo(() => {
    if (!step) return [];
    // 조상 판정은 입력 후보(inputDatasetOptions)와 같은 collectAncestorTempIds 헬퍼로 얻는다 —
    // 두 UI(스텝 참조 버튼 vs 입력 후보)가 서로 다른 기준으로 선행을 그리지 않게 통일한다(WD-1139).
    const ancestorTempIds = collectAncestorTempIds(state.steps, step.tempId);
    // 순환(잘못된 편집 상태)으로 조상이면서 자손인 스텝은 선행으로 보지 않는다 — 입력 후보와 같은 규칙(WD-1164).
    const descendantTempIds = collectDescendantTempIds(state.steps, step.tempId);

    return state.steps
      .map((s, i) => ({ step: s, number: i + 1 }))
      .filter(({ step: s }) => ancestorTempIds.has(s.tempId) && !descendantTempIds.has(s.tempId));
  }, [state.steps, step]);

  if (!step) {
    return (
      /* 모바일: 전체 너비 + 상단 보더, 높이는 내용만큼(바깥 탭이 스크롤 — WD-456), lg+: 고정 400px 너비 + 좌측 보더 + 안쪽 스크롤.
         면은 카드 단계(bg-card) — 캔버스(바탕)와 선 하나로만 나뉘던 것을 면으로도 구분한다(WD-755). */
      <div className="w-full shrink-0 border-t flex flex-col bg-card lg:w-[400px] lg:h-full lg:border-l lg:border-t-0 lg:overflow-hidden">
        <div className="flex items-center px-4 py-3 border-b shrink-0">
          <span className="font-medium text-sm">파이프라인 정보</span>
        </div>
        <div className="lg:flex-1 lg:min-h-0">
          <ScrollArea className="lg:h-full">
            {/* WD-1965: 띄어쓰기 없는 긴 이름·설명(URL 등)이 패널 밖으로 잘리지 않도록 wrap-anywhere 를 본문 컨테이너에 둔다.
                 상속으로 이름·설명·생성자 글자까지 감기며, 띄어쓰기 있는 짧은 이름은 그대로 한 줄이다. break-all 은 낱말 중간을 끊으므로 쓰지 않는다. */}
            <div className="p-4 space-y-4 wrap-anywhere">
              {/* Name — 헤더의 Input이 단일 편집 진입점. 우측 패널은 읽기 전용으로만 표시하여
                  Ctrl+A 등으로 두 Input이 동시에 dispatch하는 중복 문자열 버그(#32) 방지. */}
              <div className="space-y-1.5">
                {/*
                  읽기 전용 표시라 대응하는 입력 요소가 없다 — Label 컴포넌트 대신 span 으로 둔다 (#432).
                  className 은 shadcn Label 기본 스타일을 그대로 옮겨 시각 결과를 유지한다.
                */}
                <span className="flex items-center gap-2 text-sm leading-none font-medium select-none">
                  이름
                </span>
                <p className="text-sm">{isPipelineNameBlank(state.name) ? '-' : state.name}</p>
              </div>

              <Separator />

              {/* Description */}
              <div className="space-y-1.5">
                {/*
                  읽기 전용일 때는 짝이 될 입력 요소가 없으므로 Label 대신 span 으로 둔다 (#442).
                  Label 을 남기면 htmlFor 가 가리키는 id 가 DOM 에 없어(dangling) 스크린리더가
                  이름을 연결하지 못하고 라벨 클릭도 무동작이다. 라벨과 짝 요소를 한 삼항 안에
                  묶어 두 분기가 따로 갈라지지 않게 한다. 위 "이름" 이 이미 같은 형태다.
                */}
                {readOnly ? (
                  <>
                    <span className="flex items-center gap-2 text-sm leading-none font-medium select-none">
                      설명
                    </span>
                    <p className="text-sm whitespace-pre-wrap">{state.description || '-'}</p>
                  </>
                ) : (
                  <>
                    <Label htmlFor="pipeline-description">설명</Label>
                    <Textarea
                      id="pipeline-description"
                      value={state.description}
                      onChange={(e) =>
                        dispatch({ type: 'SET_META', payload: { description: e.target.value } })
                      }
                      placeholder="파이프라인 설명을 입력하세요"
                      rows={4}
                      maxLength={MAX_DESCRIPTION_LENGTH}
                    />
                  </>
                )}
              </div>

              <Separator />

              {/* Active toggle */}
              <div className="flex items-center gap-3">
                <Switch
                  id="pipeline-active-side"
                  checked={state.isActive}
                  onCheckedChange={(active) =>
                    dispatch({ type: 'SET_META', payload: { isActive: active } })
                  }
                  disabled={readOnly}
                />
                <Label htmlFor="pipeline-active-side">파이프라인 활성화</Label>
              </div>

              {/* Metadata */}
              {pipelineInfo && (
                <>
                  <Separator />
                  <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                    <div className="text-muted-foreground">생성자</div>
                    <div>{pipelineInfo.createdBy ?? '-'}</div>
                    <div className="text-muted-foreground">생성일</div>
                    <div>{formatDate(pipelineInfo.createdAt ?? null)}</div>
                    <div className="text-muted-foreground">수정자</div>
                    <div>{pipelineInfo.updatedBy ?? '-'}</div>
                    <div className="text-muted-foreground">수정일</div>
                    <div>{formatDate(pipelineInfo.updatedAt ?? null)}</div>
                  </div>
                </>
              )}
            </div>
          </ScrollArea>
        </div>
      </div>
    );
  }

  const stepErrors = state.validationErrors.filter((e) => e.stepTempId === step.tempId);
  const getFieldError = (field: string) => stepErrors.find((e) => e.field === field)?.message;

  // 저장 시 이름을 trim해서 보내므로(usePipelineSave) 같은 방식으로 맞춰 매칭한다.
  // 매칭되는 서버 스텝이 없으면 저장 전 신규 스텝이거나 저장하지 않은 이름 변경이다.
  const serverStep = serverSteps?.find((s) => s.name === step.name.trim());
  const isIncrementalSql =
    step.scriptType === 'SQL' && /\{\{\s*last_run_at\s*\}\}/.test(step.scriptContent ?? '');

  // 닫기 버튼으로 패널을 닫는다. 버튼이 패널과 함께 사라지면 초점이 BODY 로 떨어져(WCAG 2.4.3)
  // 키보드 사용자가 Tab 을 처음부터 다시 눌러야 하므로, 닫은 스텝의 캔버스 노드로 초점을 돌려준다 (WD-1044).
  const handleClose = () => {
    const closedId = step.tempId;
    dispatch({ type: 'SELECT_STEP', payload: { tempId: null } });
    focusWhenLost(nodeSelector(closedId));
  };

  const handleUpdateStep = (changes: Partial<EditorStep>) => {
    dispatch({ type: 'UPDATE_STEP', payload: { tempId: step.tempId, changes } });
  };

  // 삭제 버튼 클릭 시: 즉시 삭제하지 않고 확인 다이얼로그를 표시한다.
  const handleDeleteClick = () => {
    setDeleteDialogOpen(true);
  };

  // 삭제 확인 다이얼로그에서 "삭제" 클릭 시: 실제 스텝을 제거한다.
  // 보기 모드면 아무것도 지우지 않는다 — 저장이 끝나 창이 닫히는 애니메이션 동안에도 내용이 남아
  // 그 틈의 클릭·Enter 가 여기로 들어올 수 있어, 창을 숨기는 것만으로는 막지 못한다(WD-954).
  const handleConfirmDelete = () => {
    if (readOnly) return;
    // 지우기 전에 초점을 받을 이웃을 정한다 — 지운 뒤에는 배열에서 위치를 알 수 없다(WD-1051).
    // 순서: 바로 다음 스텝 → 바로 앞 스텝 → 남은 스텝이 없으면 캔버스 「스텝 추가」.
    // 확인 창이 닫히며 초점이 갈 곳을 잃으므로(아래 onCloseAutoFocus 가 공용 복귀를 막음) 키보드·마우스 모두 같게 옮긴다.
    deleteConfirmedRef.current = true;
    const neighbor = state.steps[stepIndex + 1] ?? state.steps[stepIndex - 1];
    const targetSelector = neighbor
      ? nodeSelector(neighbor.tempId)
      : '[data-canvas-add-step]';
    dispatch({ type: 'REMOVE_STEP', payload: { tempId: step.tempId } });
    dispatch({ type: 'SELECT_STEP', payload: { tempId: null } });
    // 노드·버튼이 늦게 그려져도 기한까지 다시 찾고, 사용자가 이미 다른 곳을 잡았으면 빼앗지 않는다(WD-1051)
    focusWhenLost(targetSelector);
  };

  // 연결·끊김을 알린다(WD-1950)
  const announceDependency = (sourceTempId: string, sourceName: string, connected: boolean) => {
    const text = `「${sourceName}」 ${connected ? '연결됨' : '연결 끊김'}`;
    setDependencyNotice({ text, sourceTempId, connected });
  };
  const noticeIsCurrent =
    dependencyNotice != null &&
    step.dependsOnTempIds.includes(dependencyNotice.sourceTempId) === dependencyNotice.connected;

  // 고른 스텝을 이 스텝의 선행으로 잇는다(WD-1950) — 캔버스에서 점을 끌어 잇는 것과 같은 ADD_EDGE
  const handleAddUpstream = (sourceTempId: string | undefined) => {
    if (!sourceTempId) return;
    const index = state.steps.findIndex((s) => s.tempId === sourceTempId);
    if (index < 0) return;
    dispatch({ type: 'ADD_EDGE', payload: { sourceTempId, targetTempId: step.tempId } });
    announceDependency(sourceTempId, stepDisplayName(state.steps[index].name, index), true);
  };

  // 선행 연결을 끊는다. 누른 버튼은 목록에서 사라지므로, 사라지기 전에 늘 있는 「선행 스텝 추가」 칸으로 초점을 옮긴다(WD-1950).
  // 마우스·터치(clickCount > 0)면 스크롤은 하지 않는다 — 모바일에서 여러 연결을 잇달아 끊을 때 보던 자리를 잃지 않게.
  const handleRemoveUpstream = (sourceTempId: string, sourceName: string, clickCount: number) => {
    dispatch({ type: 'REMOVE_EDGE', payload: { sourceTempId, targetTempId: step.tempId } });
    announceDependency(sourceTempId, sourceName, false);
    document.getElementById(addUpstreamId)?.focus({ preventScroll: clickCount > 0 });
  };

  const nameError = getFieldError('name');
  const scriptContentError = getFieldError('scriptContent');
  const outputDatasetIdError = getFieldError('outputDatasetId');
  // WD-1306: 가린 스텝은 원문을 못 본 채 판정 근거(유형·출력·입력)를 바꿀 수 없다 — 유형을 바꾸면 서버가 원문을 되채우지 않아 옛 스크립트가
  // 버려지고, 출력·입력을 바꾸면 서버가 저장을 거부한다(원문 노출 우회 방지). 유형·출력·입력 선택이 같은 규칙으로 잠기게 한 곳에서 정한다.
  // 로드 전략 잠금은 아래 loadStrategyMasked 가 따로 정한다(WD-1316).
  const lockedByMask = readOnly || !!step.scriptMasked;
  // WD-1316: 로드 전략은 스크립트를 가린 SQL·PYTHON 스텝만 잠근다 — 서버도 그 스텝만 변경을 거부한다(검증 문구가 원문·숨긴 출력의 단서를
  // 주므로). 설정을 가린 API_CALL·AI_CLASSIFY 스텝은 로드 전략 검증에 단서가 없어 서버가 받아 주므로 여기서도 막지 않는다.
  const loadStrategyMasked = !readOnly && !!step.scriptMasked && !isConfigMasked(step);
  // 레거시 소문자 저장값(append 등)도 선택·도움말이 맞게 보이도록 표준 이름으로 본다(저장·검증과 같은 규칙, WD-1316 리뷰)
  const loadStrategyDisplay = normalizeLoadStrategy(step.loadStrategy, step.scriptType);

  return (
    /* 모바일: 전체 너비 + 상단 보더, 높이는 내용만큼(바깥 탭이 스크롤 — WD-456), lg+: 고정 400px 너비 + 좌측 보더 + 안쪽 스크롤 */
    // 패널 루트 — E2E 가 구조에 기대지 않고 잡는다(WD-917)
    <div
      ref={panelRootRef}
      data-testid="step-config-panel"
      className="w-full shrink-0 border-t flex flex-col bg-card lg:w-[400px] lg:h-full lg:border-l lg:border-t-0 lg:overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b shrink-0">
        {/* 이름이 없으면(공백뿐 포함) 「스텝 #n」만 — 캔버스와 같은 판정(WD-1059) */}
        <span className="font-medium text-sm truncate" data-testid="step-config-panel-title">
          스텝 #{stepNumber}
          {!isUnnamedStep(step.name) && `: ${step.name}`}
        </span>
        {/* 아이콘만 있는 버튼 — aria-label 로 접근 이름(WCAG 4.1.2, WD-917) */}
        <Button variant="ghost" size="icon-sm" className="shrink-0" onClick={handleClose} aria-label="스텝 설정 패널 닫기">
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Scrollable content - lg+ 에서는 남은 높이 안에서 스크롤, 모바일은 내용만큼 펼치고 바깥 탭이 스크롤(WD-456) */}
      <div className="lg:flex-1 lg:min-h-0">
        <ScrollArea className="lg:h-full">
          <div className="p-4 space-y-4 overflow-hidden">

          {/* Name */}
          <div className="space-y-1.5">
            {/* 이름은 저장이 거절되는 필수 칸 — 별표는 aria-hidden(RequiredMark), 필수는 입력의 aria-required 로 알린다.
                별표를 라벨 글자로 두면 접근 이름이 "이름 *" 로 읽혀 WD-964 가 깨진다 (WD-812 머리글 이름 칸과 같게) */}
            <Label htmlFor="step-name">
              <span>
                이름 <RequiredMark className="text-destructive" />
              </span>
            </Label>
            <Input
              id="step-name"
              ref={nameInputRef}
              data-error-field="name"
              placeholder="스텝 이름"
              value={step.name}
              disabled={readOnly}
              /* 보기 모드(readOnly)에서는 잠긴 칸이라 필수로 알리지 않는다 — 겉모양 별표만 남긴다(WD-964). native required 는 쓰지 않는다(WD-908·928) */
              aria-required={readOnly ? undefined : 'true'}
              className={nameError ? 'border-destructive' : undefined}
              /* 오류가 있을 때만 오류 상태·문구를 연결한다 — 빨간 테두리만으로는 스크린리더가 알 수 없다(WD-560) */
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
              onChange={(e) => handleUpdateStep({ name: e.target.value })}
            />
            {/* role="alert" 없음 — 이유는 InlineFieldError 참고(WD-633) */}
            {nameError && (
              <p id={nameErrorId} className="text-sm text-destructive">{nameError}</p>
            )}
          </div>

          <Separator />

          {/* Description */}
          <div className="space-y-1.5">
            <Label htmlFor="step-description">설명</Label>
            <Textarea
              id="step-description"
              rows={2}
              value={step.description}
              disabled={readOnly}
              onChange={(e) => handleUpdateStep({ description: e.target.value })}
            />
          </div>

          <Separator />

          {/* Script type */}
          <div className="space-y-1.5">
            <Label htmlFor={scriptTypeId}>스크립트 타입</Label>
            <Select
              value={step.scriptType}
              disabled={lockedByMask}
              onValueChange={(value) =>
                handleUpdateStep({ scriptType: value as EditorStep['scriptType'] })
              }
            >
              <SelectTrigger id={scriptTypeId} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* 스크립트 타입 레이블을 한국어 친화적으로 일관 적용 (#9) */}
                <SelectItem value="SQL">SQL</SelectItem>
                <SelectItem value="PYTHON">Python</SelectItem>
                <SelectItem value="API_CALL">API 호출</SelectItem>
                <SelectItem value="AI_CLASSIFY">AI 분류</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Script content or API Config or AI Classify Config */}
          {/* WD-1313: 서버가 설정(apiConfig/aiConfig)을 가린 API_CALL·AI_CLASSIFY 스텝은 편집기 대신 SQL 가림과 같은 안내만 보인다 */}
          {isConfigMasked(step) ? (
            <>
              <Separator />
              <p role="note" className="rounded-md border border-dashed bg-muted px-3 py-4 text-sm text-muted-foreground">
                이 스텝은 열람 권한이 없는 데이터셋을 다뤄 설정을 숨겼습니다
              </p>
            </>
          ) : step.scriptType === 'API_CALL' ? (
            <>
              <Separator />
              <Suspense fallback={<Skeleton className="h-[200px]" />}>
                {/*
                 * 스텝이 바뀌거나 재조회한 서버 설정이 달라질 때 ApiCallStepConfig를 재마운트한다 —
                 * 재조회는 tempId 를 지키므로(WD-2005) 설정 변화는 configVersion 으로 알린다.
                 * 재마운트 없이는 useState 지연 초기화(lazy initializer)가 마운트 시 1회만 실행되어
                 * headerPairs/queryParamPairs가 이전 스텝의 값으로 고정되는 stale 상태가 발생한다.
                 */}
                <IntegerDraftContext.Provider value={stepIntegerDrafts}>
                  <ApiCallStepConfig
                    key={`${step.tempId}:${step.configVersion ?? 0}`}
                    apiConfig={(step.apiConfig ?? {}) as Record<string, unknown>}
                    apiConnectionId={step.apiConnectionId ?? null}
                    onChange={(config) => handleUpdateStep({ apiConfig: config })}
                    onConnectionChange={(id) => handleUpdateStep({ apiConnectionId: id })}
                    readOnly={readOnly}
                    // 출력 데이터셋 미지정 = 자동 생성(TEMP) — 자동 채움이 시스템 예약어를 피해 만들도록(WD-1464)
                    autoOutput={step.outputDatasetId == null}
                    fieldError={getFieldError}
                    errorFields={stepErrors.map((e) => e.field)}
                    errorFocusRequest={state.focusRequest}
                  />
                </IntegerDraftContext.Provider>
              </Suspense>
            </>
          ) : step.scriptType === 'AI_CLASSIFY' ? (
            <>
              <Separator />
              <Suspense fallback={<Skeleton className="h-[200px]" />}>
                {/* WD-906: 스텝마다 재마운트해 덜 친 숫자와 오류가 다른 AI 분류 스텝으로 넘어가지 않게 한다 */}
                <IntegerDraftContext.Provider value={stepIntegerDrafts}>
                  <AiClassifyStepConfig
                    key={step.tempId}
                    aiConfig={step.aiConfig ?? { prompt: '', outputColumns: [] }}
                    inputDatasetIds={step.inputDatasetIds}
                    onChange={(config) => handleUpdateStep({ aiConfig: config })}
                    readOnly={readOnly}
                    primaryInputHidden={primaryInputHidden}
                    fieldError={getFieldError}
                  />
                </IntegerDraftContext.Provider>
              </Suspense>
            </>
          ) : (
            <>
              <Separator />
              <div className="space-y-1.5">
                {/*
                  CodeMirror(ScriptEditor)는 id 를 받을 수 있는 폼 컨트롤이 아니라 htmlFor 대상이 못 된다.
                  라벨에 id 를 주고 에디터 래퍼에 role="group" + aria-labelledby 로 이름을 준다 (#432).
                  className 은 shadcn Label 기본 스타일을 그대로 옮겨 시각 결과를 유지한다.
                */}
                <span
                  id={scriptLabelId}
                  className="flex items-center gap-2 text-sm leading-none font-medium select-none"
                >
                  스크립트
                  {/* 스크립트는 저장이 거절되는 필수 칸 — 별표는 aria-hidden(RequiredMark)이라 aria-labelledby 접근 이름에
                      남지 않고, 필수는 실제 입력 요소(.cm-content)의 aria-required 로 알린다(WD-1522).
                      가려진 스텝(scriptMasked)은 원문을 못 채우는 칸이라 표시를 뺀다. span 이라 여백은 flex gap-2 가 만든다 */}
                  {!step.scriptMasked && <RequiredMark className="text-destructive" />}
                </span>
                {/*
                  스텝 참조 버튼은 스크립트에 {{#N}} 을 삽입하는 편집 전용 컨트롤이다.
                  보기 모드(readOnly)에서 노출하면 읽기 전용 에디터에 화면만 바뀌는 유령 텍스트가 들어가
                  이후 수정·저장 시 함께 저장된다(#751). 주변 편집 전용 액션처럼 보기 모드에서는 숨긴다.
                */}
                {!readOnly && !step.scriptMasked && otherSteps.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-muted-foreground shrink-0">스텝 참조:</span>
                      {otherSteps.map(({ step: s, number }) => (
                        /* 띄어쓰기 없는 긴 스텝 이름은 버튼 안에서 줄바꿈하고, 여러 줄은 왼쪽에 맞춘다(WD-1965) */
                        <button
                          key={s.tempId}
                          type="button"
                          onClick={() => insertTextRef.current?.(`{{#${number}}}`)}
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-left text-xs wrap-anywhere font-mono font-semibold border transition-colors hover:bg-accent bg-ai-accent-subtle border-ai-accent/30 text-ai-accent"
                          title={`클릭하여 {{#${number}}} 삽입`}
                        >
                          {/* 이름이 없으면 캔버스와 같은 「스텝 #n」(WD-1059) */}
                          {`{{#${number}}}`} {stepDisplayName(s.name, number - 1)}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {'{{#N}}은 해당 스텝의 출력 데이터셋으로 치환됩니다. 명시적 데이터셋은 data."tableName" 형식을 사용하세요.'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {/* 시스템 컬럼 목록은 필드명 예약어와 같은 출처(백엔드 SYSTEM_COLUMNS 와 같아야 하는 상수)를 쓴다 */}
                      {`SELECT * 사용 시 결과에 시스템 컬럼(${SYSTEM_COLUMN_NAMES.join(', ')})이 포함될 수 있습니다. 이 컬럼들은 임시 데이터셋 저장 시 자동으로 별칭(예: id_1)이 붙습니다.`}
                    </p>
                  </div>
                )}
                {step.scriptMasked ? (
                  /* WD-1306: 열람 권한 없는 데이터셋을 다루는 스텝은 서버가 원문을 주지 않는다 — 편집기 대신 안내만 보인다 */
                  <p role="note" className="rounded-md border border-dashed bg-muted px-3 py-4 text-sm text-muted-foreground">
                    이 스텝은 열람 권한이 없는 데이터셋을 다뤄 스크립트를 숨겼습니다
                  </p>
                ) : (
                  <div role="group" aria-labelledby={scriptLabelId}>
                    <Suspense fallback={<Skeleton className="h-[200px]" />}>
                      <ScriptEditor
                        value={step.scriptContent}
                        onChange={(value) => handleUpdateStep({ scriptContent: value })}
                        language={step.scriptType}
                        readOnly={readOnly}
                        insertTextRef={insertTextRef}
                        /* 오류 상태·문구는 포커스를 받는 실제 입력 요소(.cm-content)에 단다(WD-560) */
                        invalid={!!scriptContentError}
                        describedBy={scriptContentError ? scriptErrorId : undefined}
                        /* 필수 여부도 실제 입력 요소의 aria-required 로 — 라벨 별표와 같은 자리를 지킨다.
                           이 편집기는 scriptMasked 가 아닌 분기에만 그려지므로 가림 여부는 여기서 따지지 않는다.
                           보기 모드(readOnly)에선 잠긴 칸이라 필수로 알리지 않고 겉모양 별표만 남긴다(WD-964·WD-1522) */
                        required={!readOnly}
                        onReady={setScriptEditorHandle}
                      />
                    </Suspense>
                  </div>
                )}
                {scriptContentError && (
                  /* role="alert" 없음 — 이유는 InlineFieldError 참고(WD-633) */
                  <p id={scriptErrorId} className="text-sm text-destructive">{scriptContentError}</p>
                )}
              </div>
            </>
          )}

          <Separator />

          {/* Output dataset */}
          <div className="space-y-1.5">
            <Label htmlFor={outputDatasetId}>출력 데이터셋</Label>
            <Select
              value={step.outputDatasetId?.toString() ?? '__auto__'}
              onValueChange={(value) =>
                handleUpdateStep({
                  outputDatasetId: value === '__auto__' ? null : Number(value),
                })
              }
              disabled={lockedByMask}
            >
              <SelectTrigger
                id={outputDatasetId}
                data-error-field="outputDatasetId"
                className="w-full"
                /* 자동 생성 안내문·검증 오류를 조건부로 연결한다 */
                aria-describedby={
                  [
                    step.outputDatasetId === null ? outputDatasetHelpId : null,
                    outputHidden ? outputDatasetRestrictedId : null,
                    outputIsForeignTemp ? outputDatasetForeignTempId : null,
                    outputDatasetIdError ? outputDatasetErrorId : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                aria-invalid={!!outputDatasetIdError}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/*
                  현재 값이 볼 수 없는 출력일 때만 잠금 항목을 둬 트리거가 빈 칸 대신 "열람 권한 없음"을 보이게 한다(이름·id 비노출).
                  선택 변경은 허용한다(다른 데이터셋·자동 생성으로 바꾸는 건 정당한 편집 — 서버는 새 id 만 판정). 바꾸면 이 항목은 사라진다.
                */}
                {outputHidden && (
                  <SelectItem value={String(step.outputDatasetId)}>
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      열람 권한 없음
                    </span>
                  </SelectItem>
                )}
                <SelectItem value="__auto__">자동 생성 (임시)</SelectItem>
                {outputDatasetOptions.map((ds) => (
                  <SelectItem key={ds.id} value={ds.id.toString()}>
                    {ds.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {step.outputDatasetId === null && (
              <p id={outputDatasetHelpId} className="text-xs text-muted-foreground">
                실행 시 스텝 결과에 맞는 임시 데이터셋이 자동 생성됩니다
              </p>
            )}
            {/* 출력 데이터셋을 지정한 Python 스텝은 PythonOutputColumns 안내가 안 보이므로 여기서 같은 규칙을 알린다(WD-210) */}
            {step.scriptType === 'PYTHON' && step.outputDatasetId !== null && (
              <p data-testid="python-stdout-json-help" className="text-xs text-muted-foreground">
                스크립트는 결과 JSON을 stdout에 한 번만 print 하세요. 디버그 출력은 sys.stderr로 보내야 합니다(stdout에
                다른 내용이 섞이면 스텝이 실패합니다).
              </p>
            )}
            {/* 바꾸면 되돌릴 방법이 편집기 「취소」뿐이라 미리 알린다 */}
            {outputHidden && (
              <p id={outputDatasetRestrictedId} className="text-xs text-muted-foreground">
                이 출력 데이터셋을 볼 수 있는 권한이 없습니다. 다른 데이터셋으로 바꾸면 다시 선택할 수 없습니다.
              </p>
            )}
            {outputIsForeignTemp && (
              <p
                id={outputDatasetForeignTempId}
                data-testid="output-foreign-temp-help"
                className="text-sm text-destructive"
              >
                다른 스텝이 자동으로 만든 임시 데이터셋은 출력으로 지정할 수 없습니다. 저장하려면 새 데이터셋으로 바꾸거나 「자동 생성」으로 두세요.
              </p>
            )}
            {outputDatasetIdError && (
              /* role="alert" 없음 — 이유는 InlineFieldError 참고(WD-633) */
              <p id={outputDatasetErrorId} className="text-sm text-destructive">{outputDatasetIdError}</p>
            )}
          </div>

          {/* Python output columns (only for PYTHON steps without an output dataset) */}
          {step.scriptType === 'PYTHON' && step.outputDatasetId === null && (
            <>
              <Separator />
              <Suspense fallback={<Skeleton className="h-[120px]" />}>
                <PythonOutputColumns
                  columns={step.pythonConfig?.outputColumns ?? []}
                  onChange={(cols) =>
                    handleUpdateStep({
                      pythonConfig: { ...step.pythonConfig, outputColumns: cols },
                    })
                  }
                  readOnly={readOnly}
                  fieldError={getFieldError}
                />
              </Suspense>
            </>
          )}

          <Separator />

          {/* Load strategy */}
          <div className="space-y-1.5">
            <Label htmlFor={loadStrategyId}>로드 전략</Label>
            <Select
              value={loadStrategyDisplay}
              disabled={readOnly || loadStrategyMasked}
              onValueChange={(value) => handleUpdateStep({ loadStrategy: value })}
            >
              <SelectTrigger
                id={loadStrategyId}
                className="w-full"
                aria-describedby={[
                  loadStrategyHelpId,
                  loadStrategyMasked ? loadStrategyMaskedId : null,
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="REPLACE">교체 (Replace)</SelectItem>
                <SelectItem value="APPEND">추가 (Append)</SelectItem>
                {/*
                  숨김 출력이면 PK 를 확인할 수 없다 — 이미 MERGE 로 저장된 스텝은 그 설정을 유지·재저장할 수 있게 비활성화하지 않고,
                  새로 MERGE 로 바꾸는 것만 막는다.
                */}
                <SelectItem
                  value="MERGE"
                  disabled={outputHidden ? loadStrategyDisplay !== 'MERGE' : !pkStatusPending && !hasPk}
                >
                  병합 (Merge)
                </SelectItem>
              </SelectContent>
            </Select>
            <p id={loadStrategyHelpId} className="text-xs text-muted-foreground">
              {LOAD_STRATEGY_HELP[loadStrategyDisplay] ?? LOAD_STRATEGY_HELP.REPLACE}
            </p>
            {/* WD-1316: 스크립트를 가린 스텝만 잠금 이유를 보인다(설정을 가린 스텝은 「설정을 숨겼습니다」 안내가 따로 있어 문구가 맞지 않는다) */}
            {loadStrategyMasked && (
              <p id={loadStrategyMaskedId} className="text-xs text-muted-foreground">
                원문을 볼 수 없는 스텝이라 로드 전략을 바꿀 수 없습니다
              </p>
            )}
            {loadStrategyDisplay === 'MERGE' && hasPk && (
              <p className="text-xs text-muted-foreground">PK: {pkNames.join(', ')}</p>
            )}
            {mergeApplicable && outputHidden && (
              <p className="text-xs text-muted-foreground">출력 데이터셋을 볼 수 없어 PK를 확인할 수 없습니다</p>
            )}
            {mergeApplicable && !outputHidden && !pkStatusPending && !hasPk && (
              <p className="text-xs text-muted-foreground">
                출력 데이터셋에 PK 컬럼을 지정해야 병합을 쓸 수 있습니다
              </p>
            )}
          </div>

          {/* 증분 처리 — {{last_run_at}} 책갈피를 쓰는 SQL 스텝에서만 노출 */}
          {isIncrementalSql && pipelineId != null && (
            <>
              <Separator />
              <IncrementalProcessingSection
                pipelineId={pipelineId}
                stepId={serverStep?.id}
                lastRunAt={serverStep?.lastRunAt ?? null}
                fullRebuildPending={serverStep?.fullRebuildPending ?? false}
                fullRebuildMode={serverStep?.fullRebuildMode ?? null}
                outputDatasetName={step.outputDatasetId != null ? outputDataset?.name : undefined}
                isDirty={state.isDirty}
              />
            </>
          )}

          {/* 저장 시 백엔드가 계산한 안내성 경고 — 저장을 막지 않는다 */}
          {serverStep && (serverStep.warnings ?? []).length > 0 && (
            <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-2 dark:bg-amber-950/30">
              {(serverStep.warnings ?? []).map((warning, i) => (
                <p key={i} className="text-xs text-amber-600">{warning}</p>
              ))}
            </div>
          )}

          {step.scriptType !== 'API_CALL' && (
            <>
              <Separator />

              {/* Input datasets */}
              <div className="space-y-1.5">
                <Label htmlFor={inputDatasetsId}>입력 데이터셋</Label>
                <DatasetCombobox
                  id={inputDatasetsId}
                  mode="multi"
                  label="입력 데이터셋"
                  datasets={inputDatasetOptions}
                  value={step.inputDatasetIds}
                  datasetsLoaded={datasetsLoaded}
                  disabled={lockedByMask}
                  onChange={(value) => handleUpdateStep({ inputDatasetIds: value })}
                />
                {tempDependencySteps.length > 0 && (
                  /* 띄어쓰기 없는 긴 스텝 이름도 패널 안에서 줄바꿈한다(WD-1965) */
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    이전 스텝의 출력 데이터셋이 실행 시 자동으로 입력됩니다:
                    {/* 이름 없는 의존 스텝도 빈칸이 아니라 캔버스와 같은 「스텝 #n」으로 적는다(WD-1059) */}
                    {' '}{tempDependencySteps.map((s) => stepDisplayName(s.name, state.steps.indexOf(s))).join(', ')}
                  </p>
                )}
              </div>
            </>
          )}

          <Separator />

          {/* 의존성 — 선행 스텝 목록. 수정 모드에서는 여기서 잇고(WD-1950) 끊는다(WD-346) */}
          <div className="relative space-y-1.5">
            {/* 연결·끊김 알림 — 화면에는 보이지 않고 보조기기만 읽는다. 늘 그려 둬야 바뀐 글자를 읽는다.
                첫 자식인 이유: 마지막에 두면 space-y 가 안내 문구 아래에 여백을 더한다 */}
            {/* key: 이름이 같은 두 스텝을 잇달아 바꿔 글자가 같아도 새 노드로 그려 다시 읽히게 한다 */}
            <div role="status" className="sr-only">
              {noticeIsCurrent && <span key={dependencyNotice.sourceTempId}>{dependencyNotice.text}</span>}
            </div>
            {/*
              읽기 전용 목록 제목이라 대응하는 입력 요소가 없다 — Label 컴포넌트 대신 span 으로 두고
              목록에 role="group" + aria-labelledby 로 이름을 준다 (#432).
              className 은 shadcn Label 기본 스타일을 그대로 옮겨 시각 결과를 유지한다.
            */}
            <span
              id={dependenciesLabelId}
              className="flex items-center gap-2 text-sm leading-none font-medium select-none"
            >
              의존성
            </span>
            <div className="space-y-1" role="group" aria-labelledby={dependenciesLabelId}>
              {step.dependsOnTempIds.length === 0 ? (
                <p className="text-sm text-muted-foreground">(없음)</p>
              ) : (
                step.dependsOnTempIds.map((depId) => {
                  // 순번이 필요해 findIndex 로 한 번만 찾는다 — 이름이 없으면 캔버스와 같이 「스텝 #n」(n = 편집기 안 순번)(WD-1059)
                  const depIndex = state.steps.findIndex((s) => s.tempId === depId);
                  const depStep = depIndex >= 0 ? state.steps[depIndex] : undefined;
                  // 화면 글자와 버튼 이름이 같은 대상을 가리키도록 한 번만 정한다
                  const depName = depStep ? stepDisplayName(depStep.name, depIndex) : '(알 수 없음)';
                  return (
                    <div key={depId} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">→ {depName}</span>
                      {/* 캔버스 연결선을 집기 어려운 모바일·키보드 사용자도 여기서 끊을 수 있다(WD-346) */}
                      {!readOnly && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="shrink-0 px-2 text-xs text-muted-foreground hover:text-destructive"
                          aria-label={`${depName} 연결 끊기`}
                          onClick={(e) => handleRemoveUpstream(depId, depName, e.detail)}
                        >
                          연결 끊기
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            {/* 키보드로도 선행을 이을 수 있는 칸(WD-1950). 고른 값을 남기지 않으므로 value 를 주지 않는다 */}
            {!readOnly && (
              <SearchableSelect
                id={addUpstreamId}
                aria-label="선행 스텝 추가"
                label="선행 스텝 추가"
                placeholder="선행 스텝 추가"
                searchPlaceholder="스텝 검색"
                emptyText="연결할 스텝 없음"
                options={upstreamOptions}
                // 긴 스텝 이름은 한 줄 말줄임(…)으로 보인다. 항목은 flex 라 맨 텍스트에 말줄임표가 안 붙어 block 으로 바꾸고 체크 아이콘을 글자 줄에 맞춘다
                contentClassName="[&_[cmdk-item]]:block [&_[cmdk-item]]:truncate [&_[cmdk-item]_svg]:mr-2 [&_[cmdk-item]_svg]:inline-block [&_[cmdk-item]_svg]:align-text-bottom"
                onChange={handleAddUpstream}
              />
            )}
            <p className="text-xs text-muted-foreground">
              {readOnly
                ? '앞 스텝의 출력이 이 스텝의 입력이 됩니다'
                : '캔버스에서 연결점 끌기로 연결, 연결선 선택 후 Delete 키로 끊기 가능'}
            </p>
          </div>

          {/* Delete button — 클릭 시 확인 다이얼로그 표시 후 삭제 (실수 삭제 방지) */}
          {!readOnly && (
            <>
              <Separator />
              <div className="pb-2">
                <Button
                  variant="destructive"
                  className="w-full"
                  onClick={handleDeleteClick}
                >
                  <Trash2 className="h-4 w-4" />
                  스텝 삭제
                </Button>
              </div>
            </>
          )}
          </div>
        </ScrollArea>
      </div>

      {/* 스텝 삭제 확인 다이얼로그 — 실수 삭제 방지 */}
      <AlertDialog
        open={deleteDialogOpen && !readOnly}
        onOpenChange={(open) => { if (!open) setDeleteDialogOpen(false); }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            // 「삭제」로 닫혔으면 공용 복귀를 막는다 — 초점은 handleConfirmDelete 의 focusWhenLost 가 이웃으로 옮긴다(WD-1051)
            if (!deleteConfirmedRef.current) return;
            deleteConfirmedRef.current = false;
            e.preventDefault();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>스텝 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              정말 이 스텝을 삭제하시겠습니까? 저장하기 전까지는 취소가 가능합니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleConfirmDelete}>
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** state 에서 selectedStepId 만 바뀐 렌더는 건너뛴다 — 비교 규칙은 areStepConfigPanelPropsEqual (WD-1292) */
export default memo(StepConfigPanelInner, areStepConfigPanelPropsEqual);
