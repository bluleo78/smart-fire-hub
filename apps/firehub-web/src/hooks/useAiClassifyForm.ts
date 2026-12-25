import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { aiClassifyCredentialApi } from '../api/settings';
import type { AgentType } from '../lib/ai-credential';
import { extractApiError, isEditConflict, OVERWRITE_CONFLICT_MESSAGE } from '../lib/api-error';
import type { AiClassifyCredentialResponse } from '../types/settings';
import type { AiCredentialEndpoints, UseAiCredentialFormResult } from './useAiCredentialForm';
import { useAiCredentialForm } from './useAiCredentialForm';

/** 서버 `AiCredentialService.MSG_CLASSIFY_MODEL_REQUIRED` 와 같은 문구 — 화면이 먼저 막는다. */
export const CLASSIFY_MODEL_REQUIRED = '분류 모델을 선택하세요';

export interface UseAiClassifyFormResult {
  /**
   * 분류 자격증명 폼(채팅과 같은 상태 기계). `setAgentType` 은 모델도 함께 다루도록 감싼 것이다 —
   * 다른 유형으로 가면 모델을 비우고, 저장된 유형으로 돌아오면 저장된 모델·payload 를 복원한다(#724).
   */
  cred: UseAiCredentialFormResult;
  /** 탭이 한 번이라도 열렸는가 — 열리기 전에는 조회하지 않는다. */
  activated: boolean;
  activate: () => void;
  /** 폼을 보여줄 상태인가 — 서버에 설정이 있거나, 미설정에서 "분류 전용 설정하기"를 눌렀다. */
  editing: boolean;
  startEditing: () => void;
  /**
   * 미설정 편집을 접는다(로컬 입력 폐기). 서버 상태는 바뀌지 않는다.
   *
   * <b>저장 후 재조회가 실패한 상태(`cred.staleNotice !== null`)에서는 아무것도 하지 않는다</b> —
   * 그때는 분류 전용 설정이 실제로 저장돼 쓰이는 중인데 `cred.configured` 만 아직 false 라, 접으면
   * "AI 에이전트 설정을 사용 중입니다." 배너가 떠서 거짓말이 된다(`save()` 주석과 같은 이유).
   * 되돌릴 로컬 입력도 없다(방금 쓴 값이 서버 값이다). 화면도 이때는 "취소"를 내주지 않는다.
   */
  cancelEditing: () => void;
  /**
   * 폼을 접지 않고 로컬 편집(유형·payload·비밀 입력·모델)만 저장값으로 되돌린다(#724) — 설정된
   * 상태의 "되돌리기" 버튼용. 네트워크 호출은 없다.
   *
   * `cancelEditing` 과 같은 이유로 <b>저장 후 재조회가 실패한 상태에서는 아무것도 하지 않는다</b> —
   * 그때는 서버가 확정한 값을 모르므로 화면을 그대로 둔다(화면도 버튼을 잠근다).
   */
  revert: () => void;
  model: string;
  setModel: (value: string) => void;
  modelError: string | null;
  hasUnsavedInput: boolean;
  isSaving: boolean;
  isClearing: boolean;
  save: () => Promise<boolean>;
  /** "분류 전용 설정 해제" — DELETE 후 서버 상태로 다시 시드한다. 그사이 바뀌었으면 지우지 않고 충돌 창을 연다. */
  clear: () => Promise<void>;
  /** 충돌 창 「다시 불러오기」(WD-2011) — 최신 값(모델 포함)으로 바꾸고 내 편집을 버린다. */
  handleConflictReload: () => Promise<void>;
  /** 충돌 창 「덮어쓰기」·「그래도 해제」 — 거부된 일을 기준 없이 다시 한다. */
  handleConflictOverwrite: () => Promise<void>;
}

/**
 * AI 분류 전용 공급자(#707) 탭 상태. **페이지(`SettingsPage`)가 소유한다** — Radix `TabsContent`
 * 가 비활성 탭을 언마운트하므로 탭이 상태를 가지면 탭 전환이 미저장 편집을 죽인다.
 *
 * 자격증명 부분은 `useAiCredentialForm` 을 분류 엔드포인트로 그대로 쓰고, 문서 밖의 모델만 여기서
 * 들고 있다: 조회 응답(`onResponse`)에서 받아 두고, PUT 때 `{...자격증명, model}` 로 싣는다.
 */
export function useAiClassifyForm(): UseAiClassifyFormResult {
  const [activated, setActivated] = useState(false);
  const [editingUnconfigured, setEditingUnconfigured] = useState(false);
  const [model, setModelState] = useState('');
  const [savedModel, setSavedModel] = useState('');
  const [modelError, setModelError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  // put 이 읽을 최신 모델 — ref 로 들고 있어 api 어댑터를 모델 입력마다 다시 만들지 않는다.
  // (다시 만들면 useAiCredentialForm 의 load/save/probe 콜백이 키 입력마다 새로 생긴다.)
  // 커밋 직후(레이아웃 단계) 갱신하므로 이후의 저장 클릭은 항상 화면에 보이는 모델을 싣는다.
  const modelRef = useRef(model);
  useLayoutEffect(() => {
    modelRef.current = model;
  }, [model]);

  // 저장 중일 때만 누른 때의 모델을 담는다(WD-2034) — 그 밖에는 null 이다.
  const submittedModelRef = useRef<string | null>(null);

  // 서버가 확정한 모델로 다시 시드한다 — 최초 조회·저장 후 재조회·해제 후 재조회 모두 이 경로다.
  // 저장을 누른 뒤 모델을 고쳤으면 입력(과 모델 오류)은 두고 저장값만 옮긴다 — 지우면 저장되지 않은 값이 저장된 것처럼 보인다(WD-2034).
  // 자격증명이 내 유형·접속 대상을 남겼을 때(`keptMine`)도 둔다 — 모델은 그 유형·공급자의 것이라 남의 모델과 섞이면 안 된다.
  // 훅이 이 콜백의 예외를 "조회 실패"로 보고하므로, 대입 말고 아무것도 하지 않는다.
  const onResponse = useCallback((data: AiClassifyCredentialResponse, keptMine: boolean) => {
    setSavedModel(data.model ?? '');
    if (keptMine) return;
    if (submittedModelRef.current !== null && submittedModelRef.current !== modelRef.current) return;
    setModelState(data.model ?? '');
    setModelError(null);
  }, []);

  // 모델을 ref 로 읽으므로 어댑터는 한 번만 만든다.
  const api = useMemo<AiCredentialEndpoints<AiClassifyCredentialResponse>>(
    () => ({
      get: () => aiClassifyCredentialApi.get(),
      put: async (data) => {
        const sent = modelRef.current;
        const response = await aiClassifyCredentialApi.put({ ...data, model: sent });
        // 저장 기준을 바로 옮긴다 — 재조회를 기다리는 동안 유형을 바꿨다 돌아오면 저장 전 모델이 되살아난다(WD-2034).
        setSavedModel(sent);
        return response;
      },
      probe: (data) => aiClassifyCredentialApi.probe(data),
    }),
    [],
  );

  const base = useAiCredentialForm<AiClassifyCredentialResponse>({
    api,
    enabled: activated,
    onResponse,
    loadErrorMessage: 'AI 분류 설정을 불러오지 못했습니다.',
  });
  const {
    agentType,
    setAgentType: baseSetAgentType,
    reset: baseReset,
    restoreSubmitted,
    reload,
    save: baseSave,
    refresh,
    baseline,
    openConflict,
    setConflictOpen,
    conflictAction,
    handleConflictReload: baseConflictReload,
    staleNotice,
    savedAgentType,
  } = base;

  // 유형을 바꾸면 모델도 비운다 — 유형마다 모델 형식이 달라(opencode 는 공급자/모델) 옛 값이 새
  // 유형에서 형식 위반이 된다.
  //
  // 단, <b>저장된 유형으로 돌아올 때</b>는 비우지 않고 저장값 전체(유형·payload·모델)를 복원한다
  // (#724). 저장된 유형에서는 저장된 모델이 곧 유효한 형식이고, 비워 두면 "다른 유형에 어떤 칸이
  // 있나" 눌러 본 것만으로 폼이 dirty 로 남아 원래 모델을 기억해 다시 골라야 한다. payload 까지
  // 되돌리는 이유: base 의 setAgentType 은 돌아올 때도 payload 를 비우므로(opencode 의 공급자·
  // 기본 URL), 모델만 복원하면 여전히 저장값과 다른 화면이 된다. 그래서 base 의 `reset` 을 쓴다 —
  // 그 안에서 모델 목록 세대도 함께 무효화된다(#721).
  // 저장 후 재조회 실패 상태(`staleNotice`)는 예외다 — 서버가 확정한 값을 모르므로
  // 복원하지 않고 비우기만 한다.
  const setAgentType = useCallback(
    (next: AgentType) => {
      if (next === agentType) {
        baseSetAgentType(next);
        return;
      }
      // 모델 입력 자체가 새로 시작하므로 옛 모델 오류도 함께 지운다 — 남기면 사용자가 건드리지도
      // 않은 새 입력칸 아래 "분류 모델을 선택하세요" 가 떠 있게 된다.
      setModelError(null);
      // 저장 중 보낸 유형으로 돌아오면 저장 전 값이 아니라 보낸 값으로 복원한다 — 저장 전 모델이 변경으로 남으면 다음 저장이
      // 방금 저장한 모델을 되돌린다(WD-2034).
      if (submittedModelRef.current !== null && restoreSubmitted(next)) {
        setModelState(submittedModelRef.current);
        return;
      }
      if (next === savedAgentType && staleNotice === null) {
        baseReset();
        setModelState(savedModel);
        return;
      }
      setModelState('');
      baseSetAgentType(next);
    },
    [agentType, baseSetAgentType, baseReset, restoreSubmitted, savedAgentType, savedModel, staleNotice],
  );
  // base 는 매 렌더 새 객체라 메모할 이유가 없다 — setAgentType 만 감싼 사본을 넘긴다.
  const cred: UseAiCredentialFormResult = { ...base, setAgentType };

  const editing = base.configured || editingUnconfigured;
  const hasUnsavedInput = editing && (base.hasUnsavedInput || model !== savedModel);

  const setModel = useCallback((value: string) => {
    setModelState(value);
    setModelError(null);
  }, []);

  const runSave = useCallback(async (overwrite: boolean): Promise<boolean> => {
    if (model.trim() === '') {
      // 덮어쓰기 중이면 충돌 창이 칸 오류를 가리지 않게 닫는다
      setConflictOpen(false);
      setModelError(CLASSIFY_MODEL_REQUIRED);
      return false;
    }
    setIsSaving(true);
    submittedModelRef.current = model;
    try {
      // 저장 성공 시 editingUnconfigured 를 접지 않는다 — 접으면 저장 직후 재조회가 실패했을 때
      // (base.configured 가 아직 false) 폼이 사라지고 "AI 에이전트 설정을 사용 중입니다." 배너가
      // 뜬다. 분류 전용 설정은 실제로 쓰였으므로 거짓말이 된다. 재조회가 성공하면
      // base.configured 가 true 가 되어 editing 이 그대로 유지되고, 접는 일은 clear()/
      // cancelEditing() 만 한다.
      // 기다리는 동안 모델을 고쳤으면 거부된 것은 옛 모델이다 — 충돌 창으로 덮어쓰기를 권하지 않게 한다(WD-2011).
      const isModelEdited = () => modelRef.current !== model;
      return await baseSave({ ...(overwrite && { overwrite }), isStale: isModelEdited, isModelEdited });
    } finally {
      submittedModelRef.current = null;
      setIsSaving(false);
    }
  }, [model, baseSave, setConflictOpen]);

  const save = useCallback(() => runSave(false), [runSave]);

  // `force` 는 충돌 창의 「그래도 해제」다 — 기준 없이 지운다. 평소 해제는 기준을 보내 그사이 바뀐 설정과 비밀을 지킨다(WD-2011).
  const runClear = useCallback(async (force: boolean) => {
    setIsClearing(true);
    try {
      await aiClassifyCredentialApi.delete(force ? undefined : baseline);
      toast.success('분류 전용 설정을 해제했습니다.');
      setEditingUnconfigured(false);
      if (force) {
        // 창을 띄운 채 조용히 다시 읽고 닫는다 — 로딩 표시를 거치면 창이 닫힐 때 포커스를 둘 요약 버튼이 아직 없다.
        await refresh().catch(() => reload());
        setConflictOpen(false);
      } else {
        setConflictOpen(false);
        await reload();
      }
    } catch (err) {
      if (isEditConflict(err)) {
        if (force) toast.error(OVERWRITE_CONFLICT_MESSAGE);
        openConflict('clear');
        return;
      }
      toast.error(extractApiError(err, '설정 해제에 실패했습니다.'));
    } finally {
      setIsClearing(false);
    }
  }, [baseline, refresh, reload, openConflict, setConflictOpen]);

  const clear = useCallback(() => runClear(false), [runClear]);

  const handleConflictOverwrite = useCallback(async () => {
    if (conflictAction === 'clear') await runClear(true);
    else await runSave(true);
  }, [conflictAction, runClear, runSave]);

  // 최신 값이 미설정(남이 해제)이면 편집 폼을 접고 요약으로 돌아간다 — 조회가 성공했을 때만.
  const handleConflictReload = useCallback(
    () => baseConflictReload(async () => () => setEditingUnconfigured(false)),
    [baseConflictReload],
  );

  const cancelEditing = useCallback(() => {
    // 저장은 됐는데 재조회가 실패한 상태면 아무것도 하지 않는다 — 접으면 실제로 쓰이는 분류 전용
    // 설정을 "미설정"으로 그리게 되고, 서버가 확정한 값을 몰라 되돌릴 기준도 없다.
    if (staleNotice !== null) return;
    baseReset();
    setModelState(savedModel);
    setModelError(null);
    setEditingUnconfigured(false);
  }, [baseReset, savedModel, staleNotice]);

  // 설정된 상태의 "되돌리기"(#724) — cancelEditing 에서 "폼 접기"만 뺀 것이다.
  const revert = useCallback(() => {
    // 재조회 실패 상태에서는 하지 않는다(cancelEditing 주석과 같은 이유).
    if (staleNotice !== null) return;
    baseReset();
    setModelState(savedModel);
    setModelError(null);
  }, [baseReset, savedModel, staleNotice]);

  // 훅 호출은 반환 객체 리터럴 안에 두지 않는다(rules-of-hooks).
  const activate = useCallback(() => setActivated(true), []);
  const startEditing = useCallback(() => setEditingUnconfigured(true), []);

  return {
    cred,
    activated,
    activate,
    editing,
    startEditing,
    cancelEditing,
    revert,
    model,
    setModel,
    modelError,
    hasUnsavedInput,
    isSaving,
    isClearing,
    save,
    clear,
    handleConflictReload,
    handleConflictOverwrite,
  };
}
