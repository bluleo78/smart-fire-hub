import type { AiClassifyConfig, PipelineDetailResponse, PythonStepConfig } from '@/types/pipeline';

import { wouldCreateCycle } from '../utils/cycle-detection';
import {
  type CanvasSize,
  DEFAULT_NODE_HEIGHT,
  DEFAULT_NODE_WIDTH,
  getLayoutedElements,
  NODE_GAP,
} from '../utils/dagre-layout';
import { firstFocusableErrorField } from './errorFieldOrder';

const generateId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

// === 공개 타입 ===

export interface EditorStep {
  tempId: string;
  /**
   * 서버에 저장된 스텝 id(WD-108). 상세 응답에서 불러온 스텝에만 있고 새로 추가한 스텝은 없다.
   * 저장 시 그대로 보내 서버가 같은 스텝을 제자리 갱신하게 하고(과거 실행 기록 유지), 실행 상세에서 스텝 기록을 찾는 키로 쓴다.
   */
  id?: number;
  name: string;
  description: string;
  scriptType: 'SQL' | 'PYTHON' | 'API_CALL' | 'AI_CLASSIFY';
  scriptContent: string;
  /**
   * 서버가 원문을 가린 스텝인지(WD-1306) — 편집기는 스크립트 대신 안내를 보이고, 저장 때 scriptContent 를 null 로 보내 저장된 원문을 유지시킨다.
   * 가린 스텝의 scriptContent 는 빈 문자열이라 빈 스크립트 검증에서도 제외한다.
   */
  scriptMasked?: boolean;
  /** 저장할 출력 — null 이면 「자동 생성」(실행기가 임시 데이터셋을 만들고 SELECT 열이 바뀌면 다시 만든다) */
  outputDatasetId: number | null;
  /**
   * 자동 생성 스텝의 현재 임시 데이터셋 id(WD-222) — 표시 전용(뒤 스텝의 입력 후보 「[스텝N]」). 저장 요청에는 보내지 않는다.
   * outputDatasetId 에 넣으면 저장이 임시 데이터셋을 명시 출력으로 고정해, 열을 바꿔도 임시 데이터셋이 다시 만들어지지 않았다.
   */
  autoOutputDatasetId?: number | null;
  inputDatasetIds: number[];
  dependsOnTempIds: string[];
  position: { x: number; y: number };
  loadStrategy: string;
  apiConfig?: Record<string, unknown>;
  aiConfig?: AiClassifyConfig;
  pythonConfig?: PythonStepConfig;
  apiConnectionId?: number | null;
  /**
   * 화면 전용(WD-2005) — 재조회한 서버 설정이 화면과 다를 때 오른다(기준은 inheritTempIds). 저장 요청에는 싣지 않는다.
   * 오르면 API 호출 패널이 다시 마운트되고, 숫자 칸에 맡겨 둔 옛 무효 원문을 더는 읽지 않는다(integerDraftStepPrefix).
   */
  configVersion?: number;
}

export interface ValidationError {
  stepTempId: string;
  field: string;
  message: string;
}

/**
 * 저장 검증 실패 후 포커스를 옮길 칸(WD-560). 스텝 설정 패널이 그 칸이 렌더된 뒤 소비하고 지운다.
 * field 는 검증 오류 키 그대로이며 하위 설정 칸도 포함한다 — 오류가 여럿이면 화면 순서의 첫 칸(errorFieldOrder, WD-633).
 * 저장을 시도할 때마다 새 객체라, 하위 설정의 접힌 절은 이 객체가 바뀌면 오류가 남은 절을 다시 편다.
 */
export interface FocusRequest {
  stepTempId: string;
  field: string;
}

export interface PipelineEditorState {
  name: string;
  description: string;
  isActive: boolean;
  pipelineId: number | null;
  steps: EditorStep[];
  selectedStepId: string | null;
  isDirty: boolean;
  validationErrors: ValidationError[];
  /**
   * 지금 화면 내용의 기준 버전 — 그 내용을 불러온(또는 저장한) 시점의 서버 updatedAt(WD-353 낙관적 잠금).
   * 저장할 때 expectedUpdatedAt 으로 보내 그 사이 다른 곳에서 저장됐으면 409 로 막는다.
   * 상세 재조회 값(pipelineData.updatedAt)을 그대로 쓰면 안 된다: 미저장 변경이 있을 때 재조회는 화면을 바꾸지 않으므로
   * 기준만 최신으로 넘어가 다른 탭의 저장을 조용히 덮어쓴다. 그래서 화면 내용과 함께 바뀌도록 편집기 상태에 둔다.
   * 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다). null 이면 비교하지 않는다(새 파이프라인).
   */
  baseUpdatedAt: string | null;
  /**
   * 저장 검증 실패 후 포커스를 옮겨 달라는 요청(WD-560). 선택 필드라 기존 상태 리터럴·스냅샷은 그대로 둔다.
   * 타이밍(rAF 재시도) 대신 상태로 두어, 패널이 대상 필드를 실제로 렌더한 뒤(지연 로드되는 스크립트 편집기 포함) 소비한다.
   */
  focusRequest?: FocusRequest | null;
  /**
   * 캔버스가 마지막으로 알린 화면 크기(WD-1969) — 배치가 줄 수를 고르는 기준. undefined 는 아직 모름.
   * 선택 필드라 기존 상태 리터럴·스냅샷은 그대로 둔다. 스냅샷 복원·재조회 반영에서도 지금 값을 지킨다.
   */
  canvasSize?: CanvasSize | null;
  /** 서버 상세를 불러왔지만 아직 배치하지 않았다(WD-1969) — 캔버스 크기를 알게 되면 리듀서가 한 번 배치한다 */
  layoutPending?: boolean;
  /**
   * 스텝을 한꺼번에 다시 놓은 횟수(WD-1969) — 늘면 캔버스가 새 배치에 화면을 맞춘다. 스텝이 한꺼번에 옮겨지면 보던 자리가 뜻을 잃고
   * 늘어난 줄이 화면 밖에 남기 때문이다. canvasSize 처럼 편집 내용이 아니라서 스냅샷 복원·재조회 반영에서도 지금 값을 잇는다.
   */
  layoutCount?: number;
}

/** 화면에 놓여 있던 배치 — 스텝(자리·연결)과 그때의 배치 횟수(WD-1969) */
export type ShownLayout = Pick<PipelineEditorState, 'steps' | 'layoutCount'>;

// === 액션 타입 ===

export type EditorAction =
  | { type: 'SET_META'; payload: Partial<Pick<PipelineEditorState, 'name' | 'description' | 'isActive'>> }
  | { type: 'ADD_STEP'; payload: { position: { x: number; y: number } } }
  | { type: 'REMOVE_STEP'; payload: { tempId: string } }
  | { type: 'UPDATE_STEP'; payload: { tempId: string; changes: Partial<EditorStep> } }
  | { type: 'SELECT_STEP'; payload: { tempId: string | null } }
  | { type: 'ADD_EDGE'; payload: { sourceTempId: string; targetTempId: string } }
  | { type: 'REMOVE_EDGE'; payload: { sourceTempId: string; targetTempId: string } }
  | { type: 'ADD_STEP_AFTER'; payload: { sourceTempId: string } }
  | {
      type: 'INSERT_STEP_BETWEEN';
      // fromKeyboard — 키보드로 「스텝 삽입」을 눌렀을 때만 true(WD-1374). 리듀서는 보지 않고, 편집기 페이지가
      // 이 삽입에서는 캔버스가 새 노드로 초점을 옮기므로 이름 입력 초점을 건너뛰게 하는 표지다
      payload: { sourceTempId: string; targetTempId: string; fromKeyboard?: boolean };
    }
  | { type: 'UPDATE_NODE_POSITION'; payload: { tempId: string; position: { x: number; y: number } } }
  | { type: 'AUTO_LAYOUT' }
  // 캔버스가 잰 화면 크기(WD-1969) — 자리·변경 표시는 바꾸지 않고, 대기 중인 첫 배치만 하게 한다
  | { type: 'SET_CANVAS_SIZE'; payload: CanvasSize }
  | { type: 'LOAD_FROM_API'; payload: PipelineDetailResponse }
  // updatedAt: 저장 응답의 새 버전(WD-353) — 재조회를 기다리지 않고 다음 저장의 기준으로 쓴다
  | { type: 'MARK_SAVED'; payload?: { pipelineId?: number; updatedAt?: string | null } }
  // 취소 기준(마지막으로 서버와 일치했던 상태)으로 무조건 되돌린다 — 편집 취소용 (#742)
  | { type: 'RESTORE_SNAPSHOT'; payload: PipelineEditorState }
  // 서버에서 다시 불러온 상태를 반영하되, 미저장 변경이 있으면 무시한다 — 재조회용 (#742)
  | { type: 'SYNC_FROM_SERVER'; payload: PipelineEditorState }
  | { type: 'SET_VALIDATION_ERRORS'; payload: ValidationError[] }
  // 현재 검증 오류 기준으로 오류 스텝을 선택하고 첫 오류 필드 포커스를 요청한다(WD-560)
  | { type: 'REQUEST_ERROR_FOCUS' }
  // 패널이 포커스 요청을 처리한 뒤 지운다(WD-560)
  | { type: 'CLEAR_FOCUS_REQUEST' };

// === 초기 상태 ===

export const initialState: PipelineEditorState = {
  name: '',
  description: '',
  isActive: true,
  pipelineId: null,
  steps: [],
  selectedStepId: null,
  isDirty: false,
  validationErrors: [],
  baseUpdatedAt: null,
};

// === 헬퍼 ===

export function createDefaultStep(position: { x: number; y: number }): EditorStep {
  return {
    tempId: generateId(),
    name: '',
    description: '',
    scriptType: 'SQL',
    scriptContent: '',
    outputDatasetId: null,
    inputDatasetIds: [],
    dependsOnTempIds: [],
    position,
    loadStrategy: 'REPLACE',
  };
}

export function applyAutoLayout(state: PipelineEditorState): PipelineEditorState {
  if (state.steps.length === 0) return state.layoutPending ? { ...state, layoutPending: false } : state;

  const nodes = state.steps.map((step) => ({
    id: step.tempId,
    type: 'step' as const,
    position: step.position,
    data: {},
  }));

  const edges = state.steps.flatMap((step) =>
    step.dependsOnTempIds.map((depTempId) => ({
      id: `${depTempId}-${step.tempId}`,
      source: depTempId,
      target: step.tempId,
    })),
  );

  // 노드 크기는 기본값 그대로(undefined), 캔버스 크기를 넘겨 이름이 읽히는 줄 수를 고르게 한다(WD-1969)
  const { nodes: layoutedNodes } = getLayoutedElements(nodes, edges, 'LR', undefined, undefined, state.canvasSize);

  return {
    ...state,
    layoutPending: false,
    layoutCount: (state.layoutCount ?? 0) + 1,
    steps: state.steps.map((step) => {
      const layouted = layoutedNodes.find((n) => n.id === step.tempId);
      return layouted ? { ...step, position: layouted.position } : step;
    }),
  };
}

const isBlank = (v: unknown) => v == null || (typeof v === 'string' && v.trim() === '');

/**
 * 옛 `apiConfig.url` 을 편집기가 읽는 `customUrl` 로 옮긴다 — 예전 API 가져오기 마법사가 `url` 로 저장했다(WD-925).
 * 우선순위는 문자열 값에서 서버 ApiCallExecutor.resolveTargetUrl 과 같다: 연결이 있으면 그대로, 비지 않은 customUrl 이 url 보다 먼저.
 */
function normalizeLegacyApiUrl(
  apiConfig: Record<string, unknown> | undefined,
  apiConnectionId: number | null | undefined,
): Record<string, unknown> | undefined {
  if (!apiConfig || apiConnectionId != null || !('url' in apiConfig)) return apiConfig;
  const { url, ...rest } = apiConfig;
  if (typeof url === 'string' && !isBlank(url) && isBlank(rest.customUrl)) {
    rest.customUrl = url;
  }
  return rest;
}

/**
 * 서버 상세 응답을 편집기 상태로 변환한다 (의존 관계는 스텝 이름 → tempId 로 다시 잇는다).
 * 배치는 여기서 하지 않고 layoutPending 으로 남긴다 — 캔버스 크기를 알아야 줄 수를 정할 수 있고, dagre 를 한 번만 돌리기 위해서다(WD-1969).
 * LOAD_FROM_API 와, 취소 기준 스냅샷을 만드는 usePipelineEditor 가 함께 쓴다 (#742).
 */
export function buildStateFromDetail(detail: PipelineDetailResponse): PipelineEditorState {
  const tempIdMap = new Map<string, string>();
  const steps: EditorStep[] = detail.steps.map((step) => {
    const tempId = generateId();
    tempIdMap.set(step.name, tempId);
    return {
      tempId,
      id: step.id,
      name: step.name,
      description: step.description ?? '',
      scriptType: step.scriptType as EditorStep['scriptType'],
      scriptContent: step.scriptContent ?? '',
      scriptMasked: step.scriptMasked,
      // 자동 생성 스텝은 응답의 outputDatasetId 가 임시 데이터셋 id 다(화면 표시용 해석값) — 편집 상태에서는 「자동 생성」(null)으로 두고
      // 그 id 는 표시용으로만 따로 보관한다(WD-222).
      outputDatasetId: step.outputAutoGenerated ? null : step.outputDatasetId,
      autoOutputDatasetId: step.outputAutoGenerated ? step.outputDatasetId : null,
      inputDatasetIds: step.inputDatasetIds,
      dependsOnTempIds: [],
      position: { x: 0, y: 0 },
      loadStrategy: step.loadStrategy ?? 'REPLACE',
      apiConfig: normalizeLegacyApiUrl(step.apiConfig ?? undefined, step.apiConnectionId),
      // 응답의 null(가린 설정, WD-1313)은 편집기 상태에서 undefined 로 맞춘다 — apiConfig 와 같은 정규화.
      aiConfig: (step.aiConfig ?? undefined) as AiClassifyConfig | undefined,
      pythonConfig: step.pythonConfig ?? undefined,
      apiConnectionId: step.apiConnectionId ?? undefined,
    };
  });

  for (const step of steps) {
    const originalStep = detail.steps.find((s) => tempIdMap.get(s.name) === step.tempId);
    if (originalStep) {
      step.dependsOnTempIds = originalStep.dependsOnStepNames
        .map((name) => tempIdMap.get(name))
        .filter((id): id is string => id !== undefined);
    }
  }

  const newState: PipelineEditorState = {
    name: detail.name,
    description: detail.description ?? '',
    isActive: detail.isActive,
    pipelineId: detail.id,
    steps,
    selectedStepId: null,
    isDirty: false,
    validationErrors: [],
    baseUpdatedAt: detail.updatedAt,
    layoutPending: true,
  };

  return newState;
}

// === 리듀서 ===

/**
 * 처리되지 않은 오류 포커스 요청이 가리키는 오류가 사라졌으면 요청을 버린다(WD-560).
 * UPDATE_STEP·REMOVE_STEP·SET_META·편집 취소 등 오류를 지우는 액션이 여럿이라, 액션마다 지우는 대신
 * 결과 상태 기준으로 한곳에서 판단한다 — 남은 요청이 나중에 그 스텝을 열 때 뜬금없이 포커스를 옮기지 않게 한다.
 */
function dropStaleFocusRequest(state: PipelineEditorState): PipelineEditorState {
  const req = state.focusRequest;
  if (!req) return state;
  const stillErrored = state.validationErrors.some(
    (e) => e.stepTempId === req.stepTempId && e.field === req.field,
  );
  return stillErrored ? state : { ...state, focusRequest: null };
}

export function pipelineEditorReducer(
  state: PipelineEditorState,
  action: EditorAction,
): PipelineEditorState {
  let next = reduceEditorAction(state, action);
  // 캔버스 크기는 편집 내용이 아니라 지금 화면 값이다 — 상태를 통째로 바꾸는 액션(불러오기·되돌리기)에서도 지킨다(WD-1969)
  if (action.type !== 'SET_CANVAS_SIZE' && next.canvasSize !== state.canvasSize) {
    next = { ...next, canvasSize: state.canvasSize };
  }
  // 배치 횟수도 화면 값이라 줄어들지 않게 한다. 새로 불러온 상태(없음)는 지금 값을 잇고, 옛 배치 때의 자리로 되돌아가면
  // (삽입·자동 정렬 뒤 취소) 그것도 한꺼번에 옮겨지는 것이므로 하나 늘려 화면을 맞춘다
  if (state.layoutCount !== undefined && next.layoutCount !== state.layoutCount) {
    if (next.layoutCount === undefined) next = { ...next, layoutCount: state.layoutCount };
    else if (next.layoutCount < state.layoutCount) next = { ...next, layoutCount: state.layoutCount + 1 };
  }
  // 배치를 기다리는 상태이고 캔버스 크기를 알면 그 자리에서 배치한다(WD-1969) — 상세를 반영하는 액션이 여럿이라 한곳에서 판단한다
  if (next.layoutPending && next.canvasSize !== undefined) next = applyAutoLayout(next);
  return dropStaleFocusRequest(next);
}

/**
 * 새로 불러온 스텝(tempId 가 새로 만들어져 있다)마다 known 의 같은 스텝을 찾는다 — 못 찾은 스텝은 담지 않는다.
 * 서버 id 로 잇고, 안 되면 이름으로 잇는다(방금 저장한 새 스텝은 아직 id 가 없다). 저장이 이름의 앞뒤 공백을 떼므로 떼고 견준다(WD-1969).
 */
function matchSteps(incoming: EditorStep[], known: EditorStep[]): Map<string, EditorStep> {
  const incomingIds = new Set(incoming.map((s) => s.id));
  const byId = new Map<number, EditorStep>();
  // id 로 이어질 스텝은 이름 후보에서 뺀다 — 이름을 서로 바꾼 경우 두 스텝이 한 스텝에 이어지지 않게
  const byName = new Map<string, EditorStep>();
  for (const step of known) {
    if (step.id !== undefined && incomingIds.has(step.id)) byId.set(step.id, step);
    else byName.set(step.name.trim(), step);
  }
  const matches = new Map<string, EditorStep>();
  for (const step of incoming) {
    const match = (step.id !== undefined ? byId.get(step.id) : undefined) ?? byName.get(step.name.trim());
    if (match) matches.set(step.tempId, match);
  }
  return matches;
}

/**
 * 같은 파이프라인을 다시 불러온 상태(incoming)의 같은 스텝에 화면(current)의 tempId 를 물려준다(WD-2005).
 * 캔버스 노드 id 가 tempId 라, 새 id 를 쓰면 카드가 모두 새로 만들어져 카드에 있던 키보드 초점이 body 로 빠진다.
 * 이름으로도 잇기 때문에 물려받을 tempId 를 다른 스텝이 이미 쓰고 있을 수 있다(같은 이름 둘, 지운 스텝의 이름 재사용) — 그때는 자기 것을 둔다.
 */
function inheritTempIds(incoming: PipelineEditorState, current: PipelineEditorState): PipelineEditorState {
  if (incoming.pipelineId !== current.pipelineId) return incoming;
  const matches = matchSteps(incoming.steps, current.steps);
  const used = new Set(incoming.steps.map((s) => s.tempId));
  const renamed = new Map<string, string>();
  for (const step of incoming.steps) {
    const tempId = matches.get(step.tempId)?.tempId;
    if (tempId === undefined || used.has(tempId)) continue;
    used.add(tempId);
    renamed.set(step.tempId, tempId);
  }
  const rename = (tempId: string) => renamed.get(tempId) ?? tempId;
  return {
    ...incoming,
    steps: incoming.steps.map((step) => {
      const match = matches.get(step.tempId);
      const next = { ...step, tempId: rename(step.tempId), dependsOnTempIds: step.dependsOnTempIds.map(rename) };
      if (!match) return next;
      // 화면이 서버 설정을 다시 읽어야 하는지 — API 호출 패널이 마운트 때 기준으로 삼는 값 전부를 견줘, 하나라도 다를 때만 번호를 올린다.
      // 설정 내용(헤더·쿼리 행), 연결(테스트 호출 결과), 출력 자동 여부(자동 채움 매핑 — 남은 패널은 서버의 변화를 사용자의 변경으로 안다).
      // AI 분류 설정도 견준다 — 그 패널은 다시 마운트하지 않지만, 닫혀 있던 스텝의 숫자 칸이 옛 무효 원문으로 새 값을 가리지 않게 한다.
      // 마운트 때 값을 붙드는 상태를 패널에 더하면 여기도 살펴야 한다. 연결 없음은 화면 편집이 null, 상세 변환이 undefined 다.
      const changed =
        JSON.stringify(step.apiConfig) !== JSON.stringify(match.apiConfig) ||
        JSON.stringify(step.aiConfig) !== JSON.stringify(match.aiConfig) ||
        (step.apiConnectionId ?? null) !== (match.apiConnectionId ?? null) ||
        (step.outputDatasetId == null) !== (match.outputDatasetId == null);
      return { ...next, configVersion: (match.configVersion ?? 0) + (changed ? 1 : 0) };
    }),
  };
}

/**
 * 새로 불러온 스텝이 모두 known 에 있고 연결도 같으면 그 자리(와 그때의 배치 횟수)를 입히고 배치를 건너뛴다(WD-1969) — 재조회와 편집 취소가 함께 쓴다.
 * 모르는 스텝이 있거나 연결이 다르면 그대로 돌려줘 새로 배치하게 한다 — 연결이 바뀌었는데 옛 자리를 지키면 연결선이 거꾸로 그려진다.
 * 스텝이 지워지기만 했으면 남은 자리를 지킨다(보던 화면이 움직이지 않게).
 */
export function withKnownPositions(state: PipelineEditorState, known: ShownLayout): PipelineEditorState {
  const matches = matchSteps(state.steps, known.steps);
  const isSame = (step: EditorStep) => {
    const match = matches.get(step.tempId);
    return (
      match !== undefined &&
      step.dependsOnTempIds.length === match.dependsOnTempIds.length &&
      step.dependsOnTempIds.every((dep) => match.dependsOnTempIds.includes(matches.get(dep)?.tempId ?? ''))
    );
  };
  if (!state.steps.every(isSame)) return state;
  return {
    ...state,
    layoutPending: false,
    layoutCount: known.layoutCount,
    steps: state.steps.map((step) => ({ ...step, position: matches.get(step.tempId)!.position })),
  };
}

/**
 * 같은 파이프라인을 다시 불러왔으면 지금 자리를 지킨다(WD-1969).
 * 배치가 캔버스 크기에 따라 달라지므로, 창 크기를 바꾼 뒤 저장·실행 완료의 재조회가 다시 배치하면 보던 화면이 까닭 없이 바뀐다.
 */
function keepCurrentPositions(current: PipelineEditorState, incoming: PipelineEditorState): PipelineEditorState {
  if (current.layoutPending || current.pipelineId !== incoming.pipelineId) return incoming;
  return withKnownPositions(incoming, current);
}

/** 새 스텝과 이미 있는 스텝이 이만큼(px)은 세로로 떨어져야 빈 자리로 본다 */
const MIN_FREE_GAP = 20;

/**
 * x 열에서 y 와 가장 가까운 빈 자리를 찾는다(WD-1969) — 여러 줄 배치에서는 바로 오른쪽 열에 이미 스텝이 있을 수 있다.
 * 막는 스텝의 바로 아래·위만 후보로 본다. 거리가 같으면 아래를 고른다.
 */
function findFreePosition(steps: EditorStep[], x: number, y: number): { x: number; y: number } {
  const columnYs = steps.filter((s) => Math.abs(s.position.x - x) < DEFAULT_NODE_WIDTH).map((s) => s.position.y);
  const isFree = (candidate: number) =>
    columnYs.every((other) => Math.abs(other - candidate) >= DEFAULT_NODE_HEIGHT + MIN_FREE_GAP);
  const step = DEFAULT_NODE_HEIGHT + NODE_GAP;
  const candidates = [y, ...columnYs.map((other) => other + step), ...columnYs.map((other) => other - step)];
  // 가장 아래 스텝의 아래는 늘 비어 있으므로 빈 자리가 꼭 있다
  const freeYs = candidates.filter(isFree).sort((a, b) => Math.abs(a - y) - Math.abs(b - y) || b - a);
  return { x, y: freeYs[0] };
}

function reduceEditorAction(
  state: PipelineEditorState,
  action: EditorAction,
): PipelineEditorState {
  switch (action.type) {
    case 'SET_META':
      return { ...state, ...action.payload, isDirty: true, validationErrors: [] };

    case 'ADD_STEP': {
      const { x, y } = action.payload.position;
      const newStep = createDefaultStep(findFreePosition(state.steps, x, y));
      return {
        ...state,
        steps: [...state.steps, newStep],
        selectedStepId: newStep.tempId,
        isDirty: true,
        validationErrors: [],
      };
    }

    case 'REMOVE_STEP': {
      const { tempId } = action.payload;
      const removedIndex = state.steps.findIndex((s) => s.tempId === tempId);
      // 대상 스텝이 없으면(이미 지워졌거나 무효가 된 삭제 요청) 아무것도 바꾸지 않는다.
      // 그대로 진행하면 removedNum=0 이 되어 모든 {{#N}} 참조가 한 칸씩 내려가 버린다 (WD-954).
      if (removedIndex === -1) return state;
      const removedDeps = state.steps[removedIndex].dependsOnTempIds;
      const removedNum = removedIndex + 1;

      const remainingSteps = state.steps
        .filter((s) => s.tempId !== tempId)
        .map((s) => {
          // Fix dependsOnTempIds
          let updated = s;
          if (s.dependsOnTempIds.includes(tempId)) {
            const newDeps = s.dependsOnTempIds
              .filter((id) => id !== tempId)
              .concat(removedDeps.filter((id) => !s.dependsOnTempIds.includes(id)));
            updated = { ...updated, dependsOnTempIds: newDeps };
          }
          // Renumber {{#N}} in scriptContent
          if (updated.scriptContent) {
            let content = updated.scriptContent;
            // Replace deleted step reference with comment
            content = content.replace(
              new RegExp(`\\{\\{#${removedNum}\\}\\}`, 'g'),
              `/* 삭제된 스텝 #${removedNum} */`,
            );
            // Decrement references to steps after the removed one
            content = content.replace(/\{\{#(\d+)\}\}/g, (_match, num) => {
              const n = parseInt(num, 10);
              if (n > removedNum) return `{{#${n - 1}}}`;
              return `{{#${n}}}`;
            });
            updated = { ...updated, scriptContent: content };
          }
          return updated;
        });

      return {
        ...state,
        steps: remainingSteps,
        selectedStepId: state.selectedStepId === tempId ? null : state.selectedStepId,
        isDirty: true,
        validationErrors: [],
      };
    }

    case 'UPDATE_STEP':
      return {
        ...state,
        steps: state.steps.map((s) =>
          s.tempId === action.payload.tempId
            ? { ...s, ...action.payload.changes }
            : s,
        ),
        isDirty: true,
        validationErrors: state.validationErrors.filter(
          (e) => e.stepTempId !== action.payload.tempId,
        ),
      };

    case 'SELECT_STEP':
      // 사용자가 다른 스텝을 고르면 처리되지 않은 오류 포커스 요청은 버린다 — 나중에 그 스텝을 열 때 뜬금없이 포커스가 튀지 않게(WD-560)
      return { ...state, selectedStepId: action.payload.tempId, focusRequest: null };

    case 'ADD_EDGE': {
      const { sourceTempId, targetTempId } = action.payload;
      const currentEdges = state.steps.flatMap((s) =>
        s.dependsOnTempIds.map((dep) => ({ source: dep, target: s.tempId })),
      );
      if (wouldCreateCycle(currentEdges, sourceTempId, targetTempId)) {
        return state;
      }
      return {
        ...state,
        steps: state.steps.map((s) =>
          s.tempId === targetTempId &&
          !s.dependsOnTempIds.includes(sourceTempId)
            ? { ...s, dependsOnTempIds: [...s.dependsOnTempIds, sourceTempId] }
            : s,
        ),
        isDirty: true,
      };
    }

    case 'REMOVE_EDGE':
      return {
        ...state,
        steps: state.steps.map((s) =>
          s.tempId === action.payload.targetTempId
            ? {
                ...s,
                dependsOnTempIds: s.dependsOnTempIds.filter(
                  (id) => id !== action.payload.sourceTempId,
                ),
              }
            : s,
        ),
        isDirty: true,
      };

    case 'ADD_STEP_AFTER': {
      const { sourceTempId } = action.payload;
      const sourceStep = state.steps.find((s) => s.tempId === sourceTempId);
      if (!sourceStep) return state;
      const newStep = createDefaultStep(
        findFreePosition(state.steps, sourceStep.position.x + 320, sourceStep.position.y),
      );
      newStep.dependsOnTempIds = [sourceTempId];
      return {
        ...state,
        steps: [...state.steps, newStep],
        selectedStepId: newStep.tempId,
        isDirty: true,
        validationErrors: [],
      };
    }

    case 'INSERT_STEP_BETWEEN': {
      const { sourceTempId, targetTempId } = action.payload;
      const source = state.steps.find((s) => s.tempId === sourceTempId);
      const target = state.steps.find((s) => s.tempId === targetTempId);
      if (!source || !target) return state;
      const newStep = createDefaultStep({
        x: (source.position.x + target.position.x) / 2,
        y: (source.position.y + target.position.y) / 2,
      });
      newStep.dependsOnTempIds = [sourceTempId];
      const updatedSteps = state.steps.map((s) => {
        if (s.tempId === targetTempId) {
          return {
            ...s,
            dependsOnTempIds: s.dependsOnTempIds
              .filter((id) => id !== sourceTempId)
              .concat(newStep.tempId),
          };
        }
        return s;
      });
      const newState: PipelineEditorState = {
        ...state,
        steps: [...updatedSteps, newStep],
        selectedStepId: newStep.tempId,
        isDirty: true,
        validationErrors: [],
      };
      return applyAutoLayout(newState);
    }

    case 'UPDATE_NODE_POSITION':
      return {
        ...state,
        steps: state.steps.map((s) =>
          s.tempId === action.payload.tempId
            ? { ...s, position: action.payload.position }
            : s,
        ),
      };

    case 'AUTO_LAYOUT':
      return applyAutoLayout(state);

    case 'LOAD_FROM_API':
      return buildStateFromDetail(action.payload);

    case 'SET_CANVAS_SIZE': {
      const { width, height } = action.payload;
      // 같은 크기면 같은 참조를 돌려 다시 그리지 않는다
      if (state.canvasSize?.width === width && state.canvasSize.height === height) return state;
      return { ...state, canvasSize: { width, height } };
    }

    case 'MARK_SAVED':
      return {
        ...state,
        isDirty: false,
        validationErrors: [],
        pipelineId: action.payload?.pipelineId ?? state.pipelineId,
        // 응답에 버전이 없으면(update 가 아닌 create 등) 기존 값을 둔다 — create 는 상세 이동 후 재조회가 채운다
        baseUpdatedAt:
          action.payload && 'updatedAt' in action.payload
            ? (action.payload.updatedAt ?? null)
            : state.baseUpdatedAt,
      };

    case 'RESTORE_SNAPSHOT':
      // 편집 취소 — 스냅샷 내용을 복원하고 선택·검증 오류는 비운다(기존 취소 동작과 동일). 같은 스텝의 tempId 는 화면 것을 지킨다(WD-2005)
      return {
        ...inheritTempIds(action.payload, state),
        selectedStepId: null,
        isDirty: false,
        validationErrors: [],
      };

    case 'SYNC_FROM_SERVER': {
      // 미저장 변경이 있으면 서버 재조회가 사용자의 편집을 덮지 않는다.
      // 판단을 리듀서에서 하는 이유: 렌더 시점의 isDirty 로 판단하면 그 사이 입력된 변경을 덮을 수 있다.
      if (state.isDirty) return state;
      // 화면의 tempId 를 물려줘 카드가 다시 만들어지지 않게 한다(WD-2005). 선택한 스텝이 사라졌으면 선택을 비운다
      const incoming = inheritTempIds(action.payload, state);
      const selectedStepId = incoming.steps.find((s) => s.tempId === state.selectedStepId)?.tempId ?? null;
      return {
        ...keepCurrentPositions(state, incoming),
        selectedStepId,
        isDirty: false,
        validationErrors: [],
      };
    }

    case 'SET_VALIDATION_ERRORS':
      return { ...state, validationErrors: action.payload };

    case 'REQUEST_ERROR_FOCUS': {
      // 리듀서 안에서 판단해 비동기 검증(await) 동안 사용자가 바꾼 선택도 최신 값으로 본다.
      // 지금 선택한 스텝에 오류가 있으면 그대로 두고, 없으면 스텝 순서상 첫 오류 스텝을 선택한다
      // (중복 이름 오류는 오류 목록 끝에 붙으므로 목록 순서가 아니라 스텝 순서로 고른다).
      const erroredIds = new Set(state.validationErrors.map((e) => e.stepTempId));
      const targetId =
        state.selectedStepId && erroredIds.has(state.selectedStepId)
          ? state.selectedStepId
          : (state.steps.find((s) => erroredIds.has(s.tempId))?.tempId ?? null);
      if (!targetId) return state;
      const targetFields = new Set(
        state.validationErrors.filter((e) => e.stepTempId === targetId).map((e) => e.field),
      );
      // 화면 위→아래 순서의 첫 오류 칸(하위 설정 칸 포함, WD-633). 포커스할 칸이 없는 오류뿐이면 선택만 바꾼다
      const field = firstFocusableErrorField(targetFields);
      return {
        ...state,
        selectedStepId: targetId,
        focusRequest: field ? { stepTempId: targetId, field } : null,
      };
    }

    case 'CLEAR_FOCUS_REQUEST':
      return state.focusRequest ? { ...state, focusRequest: null } : state;

    default:
      return state;
  }
}
