import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import type { Dispatch } from 'react';
import { useCallback } from 'react';
import { toast } from 'sonner';

import { datasetsApi } from '@/api/datasets';
import { ALL_DATASETS_QUERY_KEY, datasetDetailKey } from '@/hooks/queries/useDatasets';
import { httpUrlError } from '@/lib/http-url';
import { fetchQueryForSave } from '@/lib/query-client';
import { hasVisibleText } from '@/lib/text-rules';
import { iGa } from '@/lib/utils';
import { editorPipelineSchema } from '@/lib/validations/pipeline';
import type { DatasetResponse } from '@/types/dataset';

import { normalizeLoadStrategy } from '../utils/load-strategy';
import type { EditorAction, PipelineEditorState, ValidationError } from './pipelineEditorReducer';
import {
  AI_OUTPUT_COLUMNS_FIELD,
  AI_PROMPT_FIELD,
  API_CUSTOM_URL_FIELD,
  API_PAGE_SIZE_FIELD,
  API_PATH_FIELD,
  API_PATH_REQUIRED_MESSAGE,
  apiPageSizeError,
  KV_ROWS_KEYS,
  validateAiOutputColumns,
  validateApiFieldMappings,
  validateKvRows,
  validatePythonOutputColumns,
} from './stepColumnValidation';

/**
 * API_CALL 스텝의 지정 출력 데이터셋 컬럼 이름을 가져온다(WD-154 — 대상 컬럼 존재 검사용).
 * 알 수 없으면 null 을 돌려 존재 검사를 건너뛴다 — 최종 판정은 서버가 한다:
 * - 편집기 데이터셋 목록(조회자가 볼 수 있는 전체)이 로드됐는데 그 id 가 없으면 볼 수 없는 출력이다. 상세를 조회하지 않는다(어차피 404).
 * - 조회 실패(권한·네트워크)도 저장을 막지 않는다. 오프라인이면 기다리지 않고 건너뛰어, 저장 요청이 실패를 알린다(WD-1901).
 * 쿼리 키는 useDataset 과 같아 스텝 설정 패널이 이미 불러온 상세를 그대로 쓴다.
 */
async function loadOutputColumns(queryClient: QueryClient, datasetId: number): Promise<string[] | null> {
  const visible = queryClient.getQueryData<DatasetResponse[]>(ALL_DATASETS_QUERY_KEY);
  if (visible && !visible.some((d) => d.id === datasetId)) return null;
  try {
    const detail = await fetchQueryForSave(queryClient, {
      queryKey: datasetDetailKey(datasetId),
      queryFn: () => datasetsApi.getDatasetById(datasetId).then((r) => r.data),
      staleTime: 30_000,
      retry: false,
    });
    return detail.columns.map((c) => c.columnName);
  } catch {
    return null;
  }
}

/**
 * 파이프라인 이름이 비었을 때의 안내 문구(WD-812) — 저장 시 토스트와 편집기 머리글의 이름 칸 안내가
 * 같은 문장을 쓰도록 한 곳에 둔다(한쪽만 고쳐져 어긋나는 것을 막는다).
 */
export const PIPELINE_NAME_REQUIRED_MESSAGE = '파이프라인 이름을 입력하세요.';

/**
 * 파이프라인 이름이 비었는지(보이는 글자가 없으면 빈 것 — WD-2072) 판정한다(WD-1090) — 저장 검증과 편집기 머리글의 안내·저장 버튼 상태가
 * 같은 규칙을 쓰도록 한 곳에 둔다. 규칙이 갈리면 안내와 버튼이 다시 어긋난다.
 */
export function isPipelineNameBlank(name: string): boolean {
  // trim 은 폭 없는 문자를 남겨, 서버가 거절할 이름이 통과한다 — 서버와 같은 「보이는 글자」 기준으로 본다(WD-2072)
  return !hasVisibleText(name);
}

/**
 * 편집기 저장 전 검증. 출력 데이터셋 컬럼을 조회해야 하는 검사(WD-154)가 있어 비동기다 — usePipelineSave 가 await 한다.
 * 오류가 있으면 SET_VALIDATION_ERRORS 로 스텝별 오류(DAG 노드 배지·스텝 설정 패널 인라인 문구)를 채우고 false 를 돌려준다.
 */
export function usePipelineValidation(
  state: PipelineEditorState,
  dispatch: Dispatch<EditorAction>,
): () => Promise<boolean> {
  const queryClient = useQueryClient();
  return useCallback(async (): Promise<boolean> => {
    const errors: ValidationError[] = [];

    if (isPipelineNameBlank(state.name)) {
      toast.error(PIPELINE_NAME_REQUIRED_MESSAGE);
      return false;
    }

    if (state.steps.length === 0) {
      toast.error('최소 1개의 스텝을 정의하세요.');
      return false;
    }

    const nameCount = new Map<string, string[]>();
    for (const step of state.steps) {
      const result = editorPipelineSchema.shape.steps.element.safeParse({
        name: step.name,
        description: step.description,
        scriptType: step.scriptType,
        scriptContent: step.scriptContent,
        scriptMasked: step.scriptMasked,
        outputDatasetId: step.outputDatasetId,
        inputDatasetIds: step.inputDatasetIds,
        // 레거시 소문자 저장값(append 등)이 enum 검증에 막히지 않게 표준 이름으로 검증한다(저장 payload 와 같은 규칙, WD-1316 리뷰)
        loadStrategy: normalizeLoadStrategy(step.loadStrategy, step.scriptType),
        apiConfig: step.apiConfig,
        apiConnectionId: step.apiConnectionId,
      });

      // API_CALL 스텝 URL 검증
      // apiConnectionId가 null(직접 입력 모드)이면 customUrl, 아니면 path를 사용한다.
      // 빈값이면 서버로 요청하지 않고 클라이언트에서 즉시 차단한다 (이슈 #44).
      // 직접 입력 모드의 값은 전체 URL 이므로 http/https 형식도 함께 본다(WD-909) — 연결 모드의 path 는 URL 이 아니라 검사하지 않는다.
      // 설정을 가린 스텝(WD-1313)은 설정이 비어 있는 게 정상이라 설정 검증을 건너뛴다
      if (step.scriptType === 'API_CALL' && !step.scriptMasked) {
        const cfg = step.apiConfig as Record<string, unknown> | undefined;
        const connectionId = step.apiConnectionId ?? null;
        const urlValue =
          connectionId !== null
            ? (cfg?.['path'] as string | undefined) ?? ''
            : (cfg?.['customUrl'] as string | undefined) ?? '';
        if (!urlValue.trim()) {
          errors.push({
            stepTempId: step.tempId,
            field: connectionId !== null ? API_PATH_FIELD : API_CUSTOM_URL_FIELD,
            // 연결 모드는 「추가 경로」 칸이라 그 칸 이름의 문구를, 직접 입력은 기존 URL 문구를 쓴다(WD-1465)
            message: connectionId !== null ? API_PATH_REQUIRED_MESSAGE : 'URL을 입력하세요',
          });
        } else if (connectionId === null) {
          const formatMessage = httpUrlError(urlValue);
          if (formatMessage) {
            errors.push({ stepTempId: step.tempId, field: API_CUSTOM_URL_FIELD, message: formatMessage });
          }
        }

        // 응답 필드 매핑 행 검증(WD-154) — 빈 행·한쪽만 채운 행·대상 컬럼 형식/예약어/중복·출력 데이터셋에 없는 컬럼.
        // 빈 행을 조용히 버리지 않는다(채우려던 행일 수 있다) — 행 아래에 안내하고 저장을 막는다.
        const mappings = cfg?.['fieldMappings'];
        const outputColumns =
          step.outputDatasetId != null && Array.isArray(mappings) && mappings.length > 0
            ? await loadOutputColumns(queryClient, step.outputDatasetId)
            : null;
        for (const e of validateApiFieldMappings(mappings, step.outputDatasetId == null, outputColumns)) {
          errors.push({ stepTempId: step.tempId, ...e });
        }

        // 헤더·쿼리 파라미터 행(WD-359) — 같은 이름·이름 없는 행은 객체 설정으로 바꿀 때 조용히 버려지므로 행 아래에 안내하고 저장을 막는다
        for (const section of ['headers', 'queryParams'] as const) {
          for (const e of validateKvRows(section, cfg?.[KV_ROWS_KEYS[section]])) {
            errors.push({ stepTempId: step.tempId, ...e });
          }
        }

        // 페이지 크기(WD-362) — 0 이하·소수·상한 초과는 실행기가 외부 API 를 끝없이(최대 1만 번) 다시 호출하게 하므로 저장을 막는다
        const pageSizeMessage = apiPageSizeError(cfg?.['pagination']);
        if (pageSizeMessage) {
          errors.push({ stepTempId: step.tempId, field: API_PAGE_SIZE_FIELD, message: pageSizeMessage });
        }
      }

      // AI_CLASSIFY specific validation
      if (step.scriptType === 'AI_CLASSIFY' && !step.scriptMasked) {
        const cfg = step.aiConfig;
        if (!cfg || !cfg.prompt || !(cfg.prompt as string).trim()) {
          errors.push({ stepTempId: step.tempId, field: AI_PROMPT_FIELD, message: '프롬프트를 입력하세요' });
        }
        if (!cfg || !cfg.outputColumns || (cfg.outputColumns as unknown[]).length === 0) {
          errors.push({ stepTempId: step.tempId, field: AI_OUTPUT_COLUMNS_FIELD, message: '출력 컬럼을 최소 1개 정의하세요' });
        }
        // 출력 컬럼 이름 검증(WD-154) — 빈 이름·형식·중복(자동 생성 출력이면 예약어도). 실행 시점 영어 원문 오류 대신 행 아래에 안내한다.
        for (const e of validateAiOutputColumns(cfg?.outputColumns, step.outputDatasetId == null)) {
          errors.push({ stepTempId: step.tempId, ...e });
        }
      }

      // PYTHON 스텝 출력 컬럼 이름 검증(WD-352) — 컬럼 정의는 출력을 자동 생성할 때만 쓰이고 편집기도 그때만 보이므로 그때만 검사한다.
      // 이 이름으로 TEMP 를 만드니 빈 이름·형식·길이·중복·예약어를 행 아래에 안내하고 저장을 막는다. 예전에는 빈 이름만 막아
      // 나머지는 실행 시점에 영어 원문 오류(`Invalid name: my col. …`)로 실패했다.
      if (step.scriptType === 'PYTHON' && step.outputDatasetId == null) {
        for (const e of validatePythonOutputColumns(step.pythonConfig?.outputColumns)) {
          errors.push({ stepTempId: step.tempId, ...e });
        }
      }

      if (!result.success) {
        for (const issue of result.error.issues) {
          errors.push({
            stepTempId: step.tempId,
            field: issue.path.join('.'),
            message: issue.message,
          });
        }
      }

      // 이름 없는 스텝(보이는 글자 없음)은 중복 검사에서 뺀다 — 「이름을 입력하세요」 대신 안 보이는 이름의 중복 안내가 뜨지 않게(WD-2072)
      const trimmed = step.name.trim();
      if (hasVisibleText(step.name)) {
        const existing = nameCount.get(trimmed) ?? [];
        existing.push(step.tempId);
        nameCount.set(trimmed, existing);
      }
    }

    for (const [name, tempIds] of nameCount) {
      if (tempIds.length > 1) {
        for (const tempId of tempIds) {
          errors.push({
            stepTempId: tempId,
            field: 'name',
            message: `스텝 이름 "${name}"${iGa(name)} 중복됩니다`,
          });
        }
      }
    }

    if (errors.length > 0) {
      dispatch({ type: 'SET_VALIDATION_ERRORS', payload: errors });
      // 오류 스텝 선택·첫 오류 필드 포커스 요청(WD-560). 선택 판단은 리듀서가 최신 상태로 한다 —
      // 여기 state 는 await(출력 컬럼 조회) 이전 값이라 그 사이 사용자가 바꾼 선택을 모른다.
      // 실제 포커스는 스텝 설정 패널이 대상 필드를 렌더한 뒤 처리한다(타이밍 의존 없음).
      dispatch({ type: 'REQUEST_ERROR_FOCUS' });
      toast.error('입력 오류를 확인하세요.');
      return false;
    }

    return true;
  }, [state, dispatch, queryClient]);
}
