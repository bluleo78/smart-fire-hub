import { FileText } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import {
  useDeleteDocument,
  useDocuments,
  useIsUploadingDocument,
  usePendingDocumentDeletes,
  useUploadDocument,
} from '../../../hooks/queries/useDocuments';
import { useBinding, useOntologyById } from '../../../hooks/queries/useMapping';
import { offlineListMessage, offlineMessage } from '../../../hooks/useOnlineStatus';
import { useRemovedItemFocus } from '../../../hooks/useRemovedItemFocus';
import { extractApiError, isUserSwitchedError } from '../../../lib/api-error';
import type { DatasetDetailResponse } from '../../../types/dataset';
import type { DocumentFileResponse } from '../../../types/document';
import { DocumentList } from '../components/DocumentList';
import { DocumentSearchPanel } from '../components/DocumentSearchPanel';
import { FileUploadZone } from '../components/FileUploadZone';
import { OntologyBindingCard } from '../components/OntologyBindingCard';
import { OntologyChangeControl } from '../components/OntologyChangeControl';
import { LoadProblemBanner } from './LoadProblemBanner';
import { useLoadProblem } from './useLoadProblem';

interface DatasetDocumentsTabProps {
  dataset: DatasetDetailResponse;
  datasetId: number;
}

/** 업로드 허용 확장자 — 텍스트 추출 가능한 문서 형식. */
const ACCEPT = '.pdf,.docx,.doc,.txt,.md';

/** 실패 알림 — 탭을 떠난 뒤에도 어느 파일인지 알도록 이름이 든 문구에 서버 사유를 붙인다 (WD-1898) */
function toastFailure(error: unknown, message: string) {
  // 다른 사용자 감지(WD-1122) — 화면이 곧 다시 열리므로 알리지 않는다
  if (isUserSwitchedError(error)) return;
  const reason = extractApiError(error, '');
  toast.error(reason ? `${message} — 사유: ${reason}` : `${message}.`);
}

/**
 * DOCUMENT 데이터셋 전용 탭. 문서 업로드/목록/삭제를 제공한다.
 * (의미검색 패널은 후속 태스크에서 추가.)
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function DatasetDocumentsTab({ dataset: _dataset, datasetId }: DatasetDocumentsTabProps) {
  const documentsQuery = useDocuments(datasetId);
  const { data: documents } = documentsQuery;
  // 조회 실패는 「문서 없음」이 아니라 「모름」이다. 받아 둔 0건도 다시 읽기가 실패하거나 멈추면 확인하지 못한 것이라 믿을 수 없다(그 사이 올라갔을 수 있다).
  // 받아 둔 문서가 있으면 그대로 보인다 (WD-1897)
  const documentsUnverified = documents === undefined || (documents.length === 0 && (documentsQuery.isError || documentsQuery.isPaused));
  const documentsProblem = useLoadProblem(documentsQuery, documentsUnverified);
  // 「다시 시도」가 성공해 배너째 버튼이 사라지면 초점을 목록 영역에 둔다 (WD-1897)
  const listSectionRef = useRef<HTMLElement>(null);
  const listHeadingId = useId();
  const documentsBannerFocus = useRemovedItemFocus({ selector: 'button', fallbackFocusRef: listSectionRef });
  const upload = useUploadDocument(datasetId);
  const remove = useDeleteDocument(datasetId);
  // 진행 표시는 isPending 이 아니라 mutation 캐시에서 읽는다 — 탭을 떠났다 돌아와도, 삭제를 잇달아 해도 남는다 (WD-1898)
  const uploading = useIsUploadingDocument(datasetId);
  const deletingIds = usePendingDocumentDeletes(datasetId);
  // 업로드(POST 문서)는 data:import, 삭제(DELETE 문서)는 dataset:write 로 서버 권한이 다르다 — 각각 따로 연다 (WD-139).
  const { canImportData, canWriteDataset } = useDatasetPermissions();
  // 온톨로지 바인딩 — 미바인딩 데이터셋은 GraphRAG 적재(graphrag_ingest)가 거부되므로(#678),
  // TABLE 데이터셋의 매핑 탭(DatasetMappingTab)과 같은 패턴으로 이 탭에서도 먼저 연결을 유도한다.
  const bindingQuery = useBinding(datasetId);
  const { data: binding, isError } = bindingQuery;
  // 조회 실패는 「연결 없음」이 아니라 「모름」이다 — 카드를 보이면 이미 연결된 데이터셋을 다시 연결하게 만든다 (WD-1886)
  const ontologyId = binding?.ontologyId ?? null;
  // 받아 둔 「없음」도 다시 읽기가 실패하면 믿을 수 없다(그 사이 연결됐을 수 있다). 받아 둔 「연결됨」은 그대로 보인다 (WD-1886)
  const bindingUnverified = binding === undefined || (ontologyId === null && isError);
  const bindingProblem = useLoadProblem(bindingQuery, bindingUnverified);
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
    const { name } = pendingFile;
    try {
      await upload.mutateAsync(pendingFile);
      toast.success(`「${name}」 업로드를 시작했습니다. 처리에는 시간이 걸릴 수 있습니다.`);
      // 성공했을 때만 선택을 비운다 — 실패하면 고른 파일을 남겨 「업로드」를 다시 누를 수 있게 한다 (WD-1901)
      setPendingFile(null);
      setUploadKey((k) => k + 1);
    } catch (err) {
      // 백엔드 ErrorResponse.message(중복 등 구체적 사유)를 함께 보인다
      toastFailure(err, `「${name}」 업로드에 실패했습니다`);
    }
  };

  const handleDelete = async ({ id, originalName }: DocumentFileResponse) => {
    if (!window.confirm('이 문서를 삭제하시겠습니까? 관련 임베딩도 함께 삭제됩니다.')) return;
    try {
      await remove.mutateAsync(id);
      toast.success(`「${originalName}」 문서를 삭제했습니다.`);
    } catch (err) {
      toastFailure(err, `「${originalName}」 문서 삭제에 실패했습니다`);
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
        {bindingProblem ? (
          <LoadProblemBanner
            problem={bindingProblem}
            title="온톨로지 연결을 불러오지 못했습니다"
            offlineText={offlineMessage('온톨로지 연결을')}
            deniedText="이 데이터셋의 온톨로지 연결을 볼 수 없습니다."
            focusProps={bindingBannerFocus}
            data-testid="ontology-binding-error"
          >
            {canWriteDataset && (bindingProblem.offline || bindingProblem.canRetry) && <p>불러올 때까지 온톨로지를 연결하거나 바꿀 수 없습니다.</p>}
          </LoadProblemBanner>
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
          disabled={uploading}
          rejectionMessage="PDF, Word, 텍스트 문서만 지원합니다."
          promptText="PDF, Word, 텍스트 문서를 드래그하세요"
        />
        <div className="mt-3">
          <Button type="button" disabled={!pendingFile || uploading} onClick={() => void handleUpload()}>
            {uploading ? '업로드 중...' : '업로드'}
          </Button>
        </div>
      </section>
      )}

      {/* 배너가 사라질 때 초점을 받는 자리 — 낭독기가 어디인지 읽도록 제목을 이름으로 붙인다 (WD-1897) */}
      <section ref={listSectionRef} tabIndex={-1} aria-labelledby={listHeadingId} className="outline-none" data-testid="document-list-section">
        <h2 id={listHeadingId} className="text-lg font-semibold mb-3">문서 목록</h2>
        {documentsProblem ? (
          <LoadProblemBanner
            problem={documentsProblem}
            title="문서 목록을 불러오지 못했습니다"
            offlineText={offlineListMessage('문서')}
            deniedText="이 데이터셋의 문서 목록을 볼 수 없습니다."
            focusProps={documentsBannerFocus}
            data-testid="documents-error"
          />
        ) : documentsUnverified ? (
          // 처음 읽는 중이거나, 받아 둔 값을 믿을 수 없어 새로 확인하는 중 — 빈 상태를 먼저 보이지 않는다
          <p className="text-sm text-muted-foreground">불러오는 중...</p>
        ) : documents.length === 0 ? (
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
            onDelete={canWriteDataset ? (document) => void handleDelete(document) : undefined}
            deletingIds={deletingIds}
          />
        )}
      </section>

      <DocumentSearchPanel datasetId={datasetId} />
    </div>
  );
}
