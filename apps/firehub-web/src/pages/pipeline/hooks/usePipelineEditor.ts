import { useCallback, useReducer, useRef } from 'react';

import { pipelinesApi } from '@/api/pipelines';
import { pipelineDetailKey } from '@/hooks/queries/usePipelines';
import { useConflictReload } from '@/hooks/useConflictReload';
import type { PipelineDetailResponse } from '@/types/pipeline';

import type { EditorStep, PipelineEditorState } from './pipelineEditorReducer';
import { buildStateFromDetail, initialState, pipelineEditorReducer, withKnownPositions } from './pipelineEditorReducer';
import { usePipelineSave } from './usePipelineSave';
import { usePipelineValidation } from './usePipelineValidation';

// Re-export types so existing consumers don't need to change their imports
export type { EditorAction,EditorStep, PipelineEditorState, ValidationError } from './pipelineEditorReducer';

export function usePipelineEditor(pipelineId?: number) {
  const [state, dispatch] = useReducer(pipelineEditorReducer, initialState);

  /**
   * 편집 취소 시 되돌아갈 기준 — "마지막으로 서버와 일치했던 편집기 상태" (#742).
   * 예전엔 최초 로드 응답만 담아, 저장 후 수정→취소하면 최초 로드 값으로 돌아가고
   * 이어진 저장이 앞서 저장한 변경을 조용히 덮어썼다. 이제 저장 성공과 서버 재조회 때마다 갱신한다.
   */
  const baselineRef = useRef<PipelineEditorState | null>(null);

  /**
   * 수정 시작 때의 스텝 자리(서버 스텝 id → 좌표, WD-1969). 취소 기준 스냅샷은 배치 전 상태일 수 있어
   * 자리를 따로 기억한다 — 보기 모드에서 자동 정렬·이동한 자리도 취소 뒤 남는다.
   * 저장·「다시 불러오기」 뒤에는 비운다(그때의 내용이 새 기준이다).
   */
  const editStartPositionsRef = useRef<Map<number, EditorStep['position']> | null>(null);

  const handleSaved = useCallback((saved: PipelineEditorState) => {
    baselineRef.current = saved;
    editStartPositionsRef.current = null;
  }, []);

  const validate = usePipelineValidation(state, dispatch);
  // saveError: 서버가 저장을 거절한 사유 — 페이지의 헤더 아래 영구 안내(WD-1503)로 그대로 통과시킨다
  const { save, overwrite, editConflict, dismissEditConflict, isSaving, saveError } = usePipelineSave({
    state,
    validate,
    pipelineId,
    dispatch,
    onSaved: handleSaved,
  });
  const { fetchLatest } = useConflictReload(editConflict);

  /**
   * 서버에서 (다시) 불러온 상세를 반영한다.
   * - 취소 기준은 항상 최신 서버 상태로 갱신한다(편집 중에 재조회가 와도 취소하면 최신 값으로 돌아감).
   * - 화면(편집기 상태)은 미저장 변경이 없을 때만 바꾼다 — 편집 중인 입력은 재조회가 덮지 않는다.
   *   (예: 실행 완료 후 증분 스텝 상세 재조회 #733, 저장 후 재조회)
   */
  const loadFromApi = useCallback((detail: PipelineDetailResponse) => {
    const snapshot = buildStateFromDetail(detail);
    baselineRef.current = snapshot;
    dispatch({ type: 'SYNC_FROM_SERVER', payload: snapshot });
  }, []);

  /** 수정 모드에 들어갈 때 부른다 — 취소가 돌아갈 스텝 자리를 기억한다(WD-1969) */
  const beginEdit = useCallback(() => {
    // 배치 대기 중(개요 캔버스가 아직 뜨지 않음)이면 스텝이 모두 (0,0) 이라 기억하지 않는다 —
    // 취소가 스냅샷을 그대로 복원하고 리듀서가 배치한다
    if (state.layoutPending) {
      editStartPositionsRef.current = null;
      return;
    }
    const positions = new Map<number, EditorStep['position']>();
    for (const step of state.steps) {
      if (step.id !== undefined) positions.set(step.id, step.position);
    }
    editStartPositionsRef.current = positions;
  }, [state.steps, state.layoutPending]);

  const cancelEdit = useCallback(() => {
    const baseline = baselineRef.current;
    if (!baseline) return;
    const positions = editStartPositionsRef.current;
    // 기준의 모든 스텝에 기억한 자리가 있으면 그 자리로, 하나라도 없으면(편집 중 재조회로 스텝이 늘어남) 스냅샷 그대로 두어
    // 겹치지 않게 리듀서가 배치하게 한다
    const payload = withKnownPositions(baseline, (step) =>
      step.id === undefined ? undefined : positions?.get(step.id),
    );
    dispatch({ type: 'RESTORE_SNAPSHOT', payload });
  }, []);

  /**
   * 편집 충돌의 「다시 불러오기」(WD-353) — 최신 상세를 서버에서 새로 받아 화면을 그것으로 바꾸고 내 변경을 버린다.
   * SYNC_FROM_SERVER 는 미저장 변경이 있으면 무시하므로 쓸 수 없다 — 무조건 바꾸는 RESTORE_SNAPSHOT 으로 반영한다.
   * 캐시도 갱신해 상세 헤더(수정자·수정 시각)가 함께 최신이 된다.
   * 반영했으면 true. 조회 중 충돌 창을 닫았으면 화면·취소 기준·캐시를 바꾸지 않고 false(WD-1740).
   */
  const reloadLatest = useCallback(async () => {
    if (!pipelineId) return false;
    const detail = await fetchLatest(pipelineDetailKey(pipelineId), () =>
      pipelinesApi.getPipelineById(pipelineId).then((r) => r.data),
    );
    if (!detail) return false;
    const snapshot = buildStateFromDetail(detail);
    baselineRef.current = snapshot;
    editStartPositionsRef.current = null;
    dispatch({ type: 'RESTORE_SNAPSHOT', payload: snapshot });
    dismissEditConflict();
    return true;
  }, [pipelineId, fetchLatest, dismissEditConflict]);

  return {
    state,
    dispatch,
    save,
    overwrite,
    reloadLatest,
    editConflict,
    dismissEditConflict,
    loadFromApi,
    beginEdit,
    cancelEdit,
    isSaving,
    saveError,
  };
}
