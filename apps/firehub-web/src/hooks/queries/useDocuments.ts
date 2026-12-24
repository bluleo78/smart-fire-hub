import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';

import { documentsApi } from '../../api/documents';
import type { DocumentFileResponse, DocumentSearchRequest } from '../../types/document';

/** 진행중(비종료) 상태 — 폴링 지속 판단에 사용 */
const NON_TERMINAL = new Set(['PENDING', 'PARSING', 'EMBEDDING']);

/**
 * 문서 목록. 인제스션이 비동기이므로 비종료 문서가 하나라도 있으면 3초 폴링,
 * 모두 종료(COMPLETED/FAILED)면 폴링 중단 — 무한 폴링 방지.
 */
export function useDocuments(datasetId: number) {
  return useQuery({
    queryKey: ['datasets', datasetId, 'documents'],
    queryFn: () => documentsApi.listDocuments(datasetId).then((r) => r.data),
    enabled: !!datasetId,
    refetchInterval: (query) => {
      const data = query.state.data;
      const hasPending = data?.some((d: DocumentFileResponse) => NON_TERMINAL.has(d.status));
      return hasPending ? 3000 : false;
    },
  });
}

/** 업로드·삭제 mutation 키의 접두 — 뒤에 datasetId 가 붙는다. 진행 중인 요청을 캐시에서 찾는 데 쓰며 조회 키와 겹치지 않는다 (WD-1898) */
const UPLOAD_DOCUMENT_MUTATION_KEY = 'upload-document';
const DELETE_DOCUMENT_MUTATION_KEY = 'delete-document';

/**
 * 그 접두의 진행 중인 요청들 중 이 데이터셋 것의 variables (WD-1898).
 * useMutation 의 isPending 은 그 화면이 언마운트되면 사라지고 마지막 호출만 가리키므로, 남아 있는 mutation 캐시에서 읽는다.
 * datasetId 는 필터가 아니라 렌더 중에 거른다 — useMutationState 는 필터가 바뀌어도 캐시에 다음 변화가 있을 때까지
 * 옛 결과를 돌려주므로, 필터에 넣으면 다른 데이터셋으로 옮긴 직후의 화면이 앞 데이터셋의 요청 때문에 잠긴다.
 */
function usePendingDocumentVariables(prefix: string, datasetId: number): unknown[] {
  const pending = useMutationState({
    filters: { mutationKey: [prefix], status: 'pending' },
    select: (mutation) => ({ datasetId: mutation.options.mutationKey?.[1] as number, variables: mutation.state.variables }),
  });
  return pending.filter((item) => item.datasetId === datasetId).map((item) => item.variables);
}

/** 그 데이터셋에 업로드 중인 문서가 있는가 (WD-1898) */
export function useIsUploadingDocument(datasetId: number): boolean {
  return usePendingDocumentVariables(UPLOAD_DOCUMENT_MUTATION_KEY, datasetId).length > 0;
}

/** 그 데이터셋에서 삭제 요청이 진행 중인 문서 id 들 (WD-1898) */
export function usePendingDocumentDeletes(datasetId: number): Set<number> {
  return new Set(usePendingDocumentVariables(DELETE_DOCUMENT_MUTATION_KEY, datasetId) as number[]);
}

export function useUploadDocument(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation<DocumentFileResponse, unknown, File>({
    mutationKey: [UPLOAD_DOCUMENT_MUTATION_KEY, datasetId],
    // 오프라인이어도 멈추지 않고 바로 실패시킨다 — 기본값이면 pending 인 채 잠금이 탭을 옮겨도 남고, 연결되면 뒤늦게 나간다 (WD-1898)
    networkMode: 'always',
    mutationFn: (file) => documentsApi.uploadDocument(datasetId, file).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'documents'] });
    },
  });
}

export function useDeleteDocument(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation<void, unknown, number>({
    mutationKey: [DELETE_DOCUMENT_MUTATION_KEY, datasetId],
    // 업로드와 같은 까닭 — 삭제가 뒤늦게 나가면 문서가 말없이 사라진다 (WD-1898)
    networkMode: 'always',
    mutationFn: (documentId) => documentsApi.deleteDocument(datasetId, documentId).then((r) => r.data),
    onSuccess: (_data, documentId) => {
      const queryKey = ['datasets', datasetId, 'documents'];
      // 지운 문서는 재조회를 기다리지 않고 바로 뺀다 — 남아 있으면 또 눌러 실패 알림이 뜬다 (WD-1898)
      // 삭제 전에 출발한 목록 조회는 먼저 끊는다. 탭을 떠나 쿼리가 비활성이면 invalidateQueries 가 그 조회를 취소하지 않아,
      // 늦게 온 옛 목록이 캐시를 덮고 무효화 표시까지 지운다 — staleTime 안에 돌아오면 지운 문서가 보인다.
      // 취소의 되돌리기(조회 시작 전 값)는 바로 일어나므로, 뒤의 setQueryData 보다 앞에 둬야 한다 (WD-1898)
      void queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<DocumentFileResponse[]>(queryKey, (documents) => documents?.filter((d) => d.id !== documentId));
      queryClient.invalidateQueries({ queryKey });
    },
  });
}

/** 의미검색 — 결과를 캐시하지 않고 mutation으로 on-demand 실행. */
export function useSearchDocuments() {
  return useMutation({
    mutationFn: (request: DocumentSearchRequest) =>
      documentsApi.searchDocuments(request).then((r) => r.data),
  });
}
