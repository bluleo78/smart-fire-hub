import { AlertTriangle, FileText } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { PendingButton } from '../../../components/PendingButton';
import { Button } from '../../../components/ui/button';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { useDeleteDocument, useDocuments, useUploadDocument } from '../../../hooks/queries/useDocuments';
import { useBinding, useOntologyById } from '../../../hooks/queries/useMapping';
import { offlineMessage, useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { useRemovedItemFocus } from '../../../hooks/useRemovedItemFocus';
import { extractApiError, handleApiError, isRetryableLoadError } from '../../../lib/api-error';
import type { DatasetDetailResponse } from '../../../types/dataset';
import { DocumentList } from '../components/DocumentList';
import { DocumentSearchPanel } from '../components/DocumentSearchPanel';
import { FileUploadZone } from '../components/FileUploadZone';
import { OntologyBindingCard } from '../components/OntologyBindingCard';
import { OntologyChangeControl } from '../components/OntologyChangeControl';

interface DatasetDocumentsTabProps {
  dataset: DatasetDetailResponse;
  datasetId: number;
}

/** 업로드 허용 확장자 — 텍스트 추출 가능한 문서 형식. */
const ACCEPT = '.pdf,.docx,.doc,.txt,.md';

/**
 * DOCUMENT 데이터셋 전용 탭. 문서 업로드/목록/삭제를 제공한다.
 * (의미검색 패널은 후속 태스크에서 추가.)
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function DatasetDocumentsTab({ dataset: _dataset, datasetId }: DatasetDocumentsTabProps) {
  const { data: documents, isLoading } = useDocuments(datasetId);
  const upload = useUploadDocument(datasetId);
  const remove = useDeleteDocument(datasetId);
  // 업로드(POST 문서)는 data:import, 삭제(DELETE 문서)는 dataset:write 로 서버 권한이 다르다 — 각각 따로 연다 (WD-139).
  const { canImportData, canWriteDataset } = useDatasetPermissions();
  // 온톨로지 바인딩 — 미바인딩 데이터셋은 GraphRAG 적재(graphrag_ingest)가 거부되므로(#678),
  // TABLE 데이터셋의 매핑 탭(DatasetMappingTab)과 같은 패턴으로 이 탭에서도 먼저 연결을 유도한다.
  const { data: binding, error: bindingError, isError, isPaused, isFetching, fetchStatus, refetch: refetchBinding } = useBinding(datasetId);
  // 조회 실패는 「연결 없음」이 아니라 「모름」이다 — 카드를 보이면 이미 연결된 데이터셋을 다시 연결하게 만든다 (WD-1886)
  const bindingUnknown = binding === undefined;
  const ontologyId = binding?.ontologyId ?? null;
  // 받아 둔 「없음」도 다시 읽기가 실패하면 믿을 수 없다(그 사이 연결됐을 수 있다). 받아 둔 「연결됨」은 그대로 보인다 (WD-1886)
  const bindingUnverified = bindingUnknown || (ontologyId === null && isError);
  // 다시 읽는 동안에는 쿼리의 error 가 비므로, 이 화면에서 끝난 조회의 마지막 오류를 들고 안내와 까닭에 쓴다.
  // 탭을 다시 열면 캐시에 지난 실패가 남아 있어도 새 조회가 끝난 뒤에(오프라인으로 멈춘 것도 끝난 것이 아니다) 담는다 — 누르지 않았는데 「다시 시도 중…」이 보이지 않게 (WD-1886)
  const [lastBindingError, setLastBindingError] = useState<Error | null>(null);
  if (bindingError && fetchStatus === 'idle' && bindingError !== lastBindingError) setLastBindingError(bindingError);
  // 403·404 처럼 다시 해도 같은 실패에는 「다시 시도」를 두지 않고 까닭만 보인다 (WD-1886)
  const canRetryBinding = isRetryableLoadError(lastBindingError);
  // 오프라인으로 멈춘 조회는 실패도 「다시 시도 중」도 아니다 — 연결되면 저절로 다시 읽으므로 버튼 대신 연결 대기 안내를 보인다 (WD-1886)
  const isOnline = useOnlineStatus();
  const bindingOffline = isPaused && !isOnline;
  const showBindingBanner = bindingUnverified && (bindingOffline || lastBindingError !== null);
  const { data: ontology } = useOntologyById(ontologyId);
  // 「다시 시도」가 성공해 배너째 버튼이 사라지면 초점을 연결 영역에 둔다 — body 로 떨어지지 않게 (WD-1886)
  const bindingAreaRef = useRef<HTMLDivElement>(null);
  const bindingBannerFocus = useRemovedItemFocus({ selector: 'button', fallbackFocusRef: bindingAreaRef });
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  // uploadKey가 바뀌면 FileUploadZone을 리마운트하여 내부 selectedFile 상태를 초기화한다.
  const [uploadKey, setUploadKey] = useState(0);

  // 결과 알림은 mutate 콜백이 아니라 mutateAsync 로 띄운다 — 처리 중에 다른 데이터셋·탭으로 옮겨 이 탭이 내려가면
  // mutate 에 넘긴 콜백은 불리지 않아 실패를 모르고 지나간다 (WD-1886)
  const handleUpload = async () => {
    if (!pendingFile) return;
    try {
      await upload.mutateAsync(pendingFile);
      toast.success('업로드를 시작했습니다. 처리에는 시간이 걸릴 수 있습니다.');
      // 성공했을 때만 선택을 비운다 — 실패하면 고른 파일을 남겨 「업로드」를 다시 누를 수 있게 한다 (WD-1901)
      setPendingFile(null);
      setUploadKey((k) => k + 1);
    } catch (err) {
      // 백엔드 ErrorResponse.message(중복 등 구체적 사유)를 우선 표시하고, 없으면 폴백 메시지 사용
      handleApiError(err, '업로드에 실패했습니다.');
    }
  };

  const handleDelete = async (documentId: number) => {
    if (!window.confirm('이 문서를 삭제하시겠습니까? 관련 임베딩도 함께 삭제됩니다.')) return;
    try {
      await remove.mutateAsync(documentId);
      toast.success('문서를 삭제했습니다.');
    } catch (err) {
      // 백엔드 ErrorResponse.message를 우선 표시하고, 없으면 폴백 메시지 사용
      handleApiError(err, '삭제에 실패했습니다.');
    }
  };

  return (
    <div className="space-y-6">
      {/* 온톨로지 연결 — 미바인딩이면 GraphRAG 적재(graphrag_ingest)가 거부되므로(#678),
          업로드 전에 먼저 연결하도록 문서 업로드 섹션보다 위에 배치한다. */}
      {/* 연결 영역 — 배너가 사라질 때 초점을 받는 자리라 늘 마운트해 두고, 비어 있으면 간격을 만들지 않게 숨긴다.
          초점이 왔을 때 낭독기가 어디인지 읽도록 이름을 붙인다 (WD-1886) */}
      <div
        ref={bindingAreaRef}
        tabIndex={-1}
        role="group"
        aria-label="온톨로지 연결"
        className="outline-none empty:hidden"
        data-testid="ontology-binding-area"
      >
        {/* 조회에 실패했거나 오프라인으로 멈췄으면 까닭을, 처음 읽는 중이거나 다시 열어 새로 확인하는 중이면 아무것도 보이지 않는다 (WD-1886) */}
        {showBindingBanner ? (
          <InlineBanner
            variant="warning"
            icon={<AlertTriangle />}
            title="온톨로지 연결을 불러오지 못했습니다"
            data-testid="ontology-binding-error"
            {...bindingBannerFocus}
            actions={
              bindingOffline || !canRetryBinding ? undefined : (
                <PendingButton variant="outline" size="sm" pending={isFetching} onClick={() => void refetchBinding()}>
                  {isFetching ? '다시 시도 중…' : '다시 시도'}
                </PendingButton>
              )
            }
          >
            <p>{bindingOffline ? offlineMessage('온톨로지 연결을') : extractApiError(lastBindingError, canRetryBinding ? '잠시 후 다시 시도해 주세요.' : '이 데이터셋의 온톨로지 연결을 볼 수 없습니다.')}</p>
            {canWriteDataset && (bindingOffline || canRetryBinding) && <p>불러올 때까지 온톨로지를 연결하거나 바꿀 수 없습니다.</p>}
          </InlineBanner>
        ) : bindingUnverified ? null : ontologyId == null ? (
          <OntologyBindingCard datasetId={datasetId} />
        ) : (
          // 이미 연결된 데이터셋은 이 줄 뒤의 「변경」으로 다른 활성 온톨로지로 다시 연결할 수 있다(WD-1694).
          // 문서 탭에는 저장하지 않은 편집이 없어 dirty 를 넘기지 않는다. 권한 판정은 컨트롤 안에서 한다.
          <div className="flex items-center text-sm text-muted-foreground" data-testid="ontology-bound-status">
            연결된 온톨로지: {ontology?.domain ?? `#${ontologyId}`}
            <OntologyChangeControl datasetId={datasetId} ontologyId={ontologyId} ontologyDomain={ontology?.domain ?? `#${ontologyId}`} />
          </div>
        )}
      </div>

      {canImportData && (
      <section>
        <h2 className="text-lg font-semibold mb-3">문서 업로드</h2>
        <FileUploadZone
          key={uploadKey}
          onFileSelect={setPendingFile}
          accept={ACCEPT}
          disabled={upload.isPending}
          rejectionMessage="PDF, Word, 텍스트 문서만 지원합니다."
          promptText="PDF, Word, 텍스트 문서를 드래그하세요"
        />
        <div className="mt-3">
          <Button type="button" disabled={!pendingFile || upload.isPending} onClick={() => void handleUpload()}>
            {upload.isPending ? '업로드 중...' : '업로드'}
          </Button>
        </div>
      </section>
      )}

      <section data-testid="document-list-section">
        <h2 className="text-lg font-semibold mb-3">문서 목록</h2>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">불러오는 중...</p>
        ) : !documents || documents.length === 0 ? (
          /* 빈 상태: 아이콘 + 제목 + 안내 문구 — 다른 탭의 Empty State 패턴과 시각적 일관성 유지 */
          <div className="flex flex-col items-center py-8 text-center" data-testid="documents-empty-state">
            <FileText className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="text-sm font-medium">업로드된 문서가 없습니다</p>
            {/* 업로드 영역이 없는(data:import 없는) 사용자에게 없는 행동을 안내하지 않는다 (WD-139) */}
            {canImportData && (
              <p className="text-xs text-muted-foreground mt-1">위의 업로드 영역에서 PDF, Word, 텍스트 파일을 추가하세요</p>
            )}
          </div>
        ) : (
          <DocumentList
            documents={documents}
            onDelete={canWriteDataset ? (id) => void handleDelete(id) : undefined}
            deletingId={remove.isPending ? (remove.variables ?? null) : null}
          />
        )}
      </section>

      <DocumentSearchPanel datasetId={datasetId} />
    </div>
  );
}
