import { useCallback, useReducer, useRef } from 'react';

import { pipelinesApi } from '@/api/pipelines';
import { pipelineDetailKey } from '@/hooks/queries/usePipelines';
import { useConflictReload } from '@/hooks/useConflictReload';
import type { PipelineDetailResponse } from '@/types/pipeline';

import type { PipelineEditorState } from './pipelineEditorReducer';
import { buildStateFromDetail, initialState, pipelineEditorReducer } from './pipelineEditorReducer';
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

  const handleSaved = useCallback((saved: PipelineEditorState) => {
    baselineRef.current = saved;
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

  const cancelEdit = useCallback(() => {
    if (baselineRef.current) {
      dispatch({ type: 'RESTORE_SNAPSHOT', payload: baselineRef.current });
    }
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
    cancelEdit,
    isSaving,
    saveError,
  };
}
