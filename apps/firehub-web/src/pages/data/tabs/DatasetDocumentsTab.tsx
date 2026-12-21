import { FileText } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { useDeleteDocument, useDocuments, useUploadDocument } from '../../../hooks/queries/useDocuments';
import { useBinding, useOntologyById } from '../../../hooks/queries/useMapping';
import { extractApiError } from '../../../lib/api-error';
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
  const { data: binding, isLoading: bindingLoading } = useBinding(datasetId);
  const ontologyId = binding?.ontologyId ?? null;
  const { data: ontology } = useOntologyById(ontologyId);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  // uploadKey가 바뀌면 FileUploadZone을 리마운트하여 내부 selectedFile 상태를 초기화한다.
  const [uploadKey, setUploadKey] = useState(0);

  const handleUpload = () => {
    if (!pendingFile) return;
    upload.mutate(pendingFile, {
      onSuccess: () => {
        toast.success('업로드를 시작했습니다. 처리에는 시간이 걸릴 수 있습니다.');
        setPendingFile(null);
        setUploadKey((k) => k + 1);
      },
      onError: (err) => {
        // 백엔드 ErrorResponse.message(중복 등 구체적 사유)를 우선 표시하고, 없으면 폴백 메시지 사용
        toast.error(extractApiError(err, '업로드에 실패했습니다.'));
        // 실패 후에도 파일 선택 상태를 초기화하여 재시도 UX 개선
        setPendingFile(null);
        setUploadKey((k) => k + 1);
      },
    });
  };

  const handleDelete = (documentId: number) => {
    if (!window.confirm('이 문서를 삭제하시겠습니까? 관련 임베딩도 함께 삭제됩니다.')) return;
    remove.mutate(documentId, {
      onSuccess: () => toast.success('문서를 삭제했습니다.'),
      // 백엔드 ErrorResponse.message를 우선 표시하고, 없으면 폴백 메시지 사용
      onError: (err) => toast.error(extractApiError(err, '삭제에 실패했습니다.')),
    });
  };

  return (
    <div className="space-y-6">
      {/* 온톨로지 연결 — 미바인딩이면 GraphRAG 적재(graphrag_ingest)가 거부되므로(#678),
          업로드 전에 먼저 연결하도록 문서 업로드 섹션보다 위에 배치한다. */}
      {bindingLoading ? null : ontologyId == null ? (
        <OntologyBindingCard datasetId={datasetId} />
      ) : (
        // 이미 연결된 데이터셋은 이 줄 뒤의 「변경」으로 다른 활성 온톨로지로 다시 연결할 수 있다(WD-1694).
        // 문서 탭에는 저장하지 않은 편집이 없어 dirty 를 넘기지 않는다. 권한 판정은 컨트롤 안에서 한다.
        <div className="flex items-center text-sm text-muted-foreground" data-testid="ontology-bound-status">
          연결된 온톨로지: {ontology?.domain ?? `#${ontologyId}`}
          <OntologyChangeControl datasetId={datasetId} ontologyId={ontologyId} ontologyDomain={ontology?.domain ?? `#${ontologyId}`} />
        </div>
      )}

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
          <Button type="button" disabled={!pendingFile || upload.isPending} onClick={handleUpload}>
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
            onDelete={canWriteDataset ? handleDelete : undefined}
            deletingId={remove.isPending ? (remove.variables ?? null) : null}
          />
        )}
      </section>

      <DocumentSearchPanel datasetId={datasetId} />
    </div>
  );
}
