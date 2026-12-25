import { AlertTriangle, Loader2 } from 'lucide-react';
import { useRef } from 'react';

import { PendingButton } from '../../../components/PendingButton';
import { Button } from '../../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { ignoreEnterRepeat } from '../../../lib/ignoreEnterRepeat';
import type { DatasetColumnResponse } from '../../../types/dataset';
import { useImportDialog } from '../hooks/useImportDialog';
import { FileUploadZone } from './FileUploadZone';
import { ImportMappingTable } from './ImportMappingTable';
import { ImportModeSelector } from './ImportModeSelector';
import { ImportProgressView } from './ImportProgressView';
import { ImportSamplePreview } from './ImportSamplePreview';
import { ImportSheetSelector } from './ImportSheetSelector';
import { ImportValidationSection } from './ImportValidationSection';

interface ImportMappingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  datasetId: number;
  datasetName: string;
  datasetColumns: DatasetColumnResponse[];
}

export function ImportMappingDialog(props: ImportMappingDialogProps) {
  const mappingStepRef = useRef<HTMLDivElement>(null);
  // 3단계로 넘어가면 2단계 내용이 통째로 사라진다. 초점이 그 안에 있는 채로 지우면 화면을 바꾸는 도중에 높이가 다시 계산돼
  // 낮은 화면에서 대화상자 스크롤이 위로 튀고 「확인」이 가려진다(WD-1152) — 먼저 대화상자 틀로 옮긴다.
  // 닫기 X 처럼 남는 자리의 초점은 건드리지 않는다 (WD-2012)
  const leaveMappingStep = () => {
    const content = mappingStepRef.current;
    if (content?.contains(document.activeElement)) {
      content.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    }
  };

  const {
    step,
    previewData,
    mappings,
    validationResult,
    showAllErrors,
    setShowAllErrors,
    importMode,
    setImportMode,
    importProgress,
    failedErrors,
    handlers,
    derived,
    status,
  } = useImportDialog(props);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/*
       * flex flex-col: 높이는 공용 DialogContent 의 max-h(100dvh-4rem) 로 제한하면서(WD-1123)
       * 내부를 flex 컬럼으로 구성해 스크롤 영역과 footer를 분리한다.
       * WD-1140: overflow-hidden 은 뺐다 — 안쪽 래퍼가 먼저 스크롤하고, 극단적으로 낮은 화면에서는 바깥이 마지막 수단으로 스크롤한다.
       */}
      <DialogContent className="flex flex-col">
        <DialogHeader>
          <DialogTitle>파일 임포트</DialogTitle>
          <DialogDescription className="sr-only">파일을 업로드하고 컬럼을 매핑하여 데이터셋에 가져옵니다.</DialogDescription>
        </DialogHeader>

        {step === 1 && (
          // WD-1123: 낮은 뷰포트에서 업로드 영역이 잘리지 않게 매핑 단계처럼 안쪽에서 스크롤한다.
          <div className="relative min-h-24 flex-1 space-y-4 overflow-y-auto">
            <FileUploadZone onFileSelect={handlers.fileSelect} disabled={status.isPreviewing} />
            {derived.isFileEmpty && (
              <InlineBanner icon={<AlertTriangle />} title="가져올 데이터를 찾지 못했습니다">
                파일이나 그 첫 행이 비어 있습니다. 첫 행에 열 이름이 있는 다른 파일을 골라 주세요.
              </InlineBanner>
            )}
            {status.isPreviewing && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>파일 분석 중...</span>
              </div>
            )}
          </div>
        )}

        {step === 2 && previewData && (
          // contents: 초점이 이 안에 있는지 보려고 묶기만 하고, 두 칸은 그대로 대화상자의 flex 자식으로 둔다 (WD-2012)
          <div ref={mappingStepRef} className="contents">
            {/*
             * flex-1 overflow-y-auto: 컨텐츠 영역이 남은 공간을 차지하며 세로 스크롤된다.
             * WD-1140: min-h-24 는 영역이 0 으로 찌그러지지 않게, relative 는 sr-only(absolute) 자식이 바깥 scrollHeight 를 부풀리지 않게,
             * overscroll-contain 없음은 끝에서 휠이 바깥으로 이어져 영역 밖 푸터에 닿게 한다.
             */}
            <div className="relative flex-1 overflow-y-auto min-h-24 space-y-6 min-w-0">
              {/*
               * 엑셀이면 어느 시트를 가져오는지 맨 위에 보여 준다(WD-253). 시트를 바꿔 미리보기를 다시 받는 동안에도
               * 아래 매핑 표를 언마운트하지 않는다 — 표가 다시 마운트되면 제목으로 포커스를 끌어가기 때문(#330).
               * 빈 시트는 예외다: 표가 없으므로, 빈 시트에서 내용 있는 시트로 바꾸면 처음 들어올 때처럼 제목이 포커스를 받는다 (WD-1995).
               */}
              <ImportSheetSelector
                sheets={previewData.sheets}
                sheetName={previewData.sheetName}
                // 검증 중에도 잠근다 — 검증 응답이 시트를 바꾼 뒤에 도착해 새 시트 화면에 이전 시트 결과가 섞이지 않게 한다.
                // 임포트를 올리는 중에도 잠근다 — 이미 보낸 요청과 다른 시트가 화면에 보이지 않게 한다 (WD-2012)
                disabled={status.isPreviewing || status.isValidating || status.isUploading}
                onSheetChange={handlers.sheetChange}
                // 빈 시트에는 초점을 받을 「컬럼 매핑」 제목이 없어 선택 상자가 대신 받는다 (WD-1995)
                focusOnMount={derived.isSheetEmpty}
              />

              {/* 빈 시트는 매핑할 것이 없어 시트 선택과 안내만 남긴다 (WD-1995) */}
              {derived.isSheetEmpty ? (
                <InlineBanner icon={<AlertTriangle />} title="이 시트에서 가져올 데이터를 찾지 못했습니다">
                  시트나 그 첫 행이 비어 있습니다. 다른 시트를 고르거나, 창을 닫고 첫 행에 열 이름이 있는 파일을 올려 주세요.
                </InlineBanner>
              ) : (
                <>
                  <ImportMappingTable
                    suggestedMappings={previewData.suggestedMappings}
                    mappings={mappings}
                    hasUnmappedRequired={derived.hasUnmappedRequired}
                    hasAnyMapping={derived.hasAnyMapping}
                    unmappedRequired={derived.unmappedRequired}
                    getAvailableDatasetColumns={derived.getAvailableDatasetColumns}
                    unmappableColumns={derived.unmappableColumns}
                    onMappingChange={handlers.mappingChange}
                    // 미리보기를 다시 받는 중에 고치면 응답이 와 새 추천 매핑으로 바뀌며 사라지고, 검증 중에 고치면 옛 매핑의 결과가
                    // 고친 매핑의 결과로 보이고, 올리는 중에 고치면 보낸 것과 어긋난다 (WD-2012)
                    disabled={status.isPreviewing || status.isValidating || status.isUploading}
                  />

                  <ImportModeSelector
                    importMode={importMode}
                    hasPrimaryKey={derived.hasPrimaryKey}
                    onModeChange={setImportMode}
                    // 모드는 검증 결과에 영향이 없어 올리는 중에만 잠근다 (WD-2012)
                    disabled={status.isUploading}
                  />

                  <ImportSamplePreview
                    previewData={previewData}
                    mappings={mappings}
                    datasetColumns={props.datasetColumns}
                  />

                  <ImportValidationSection
                    validationResult={validationResult}
                    showAllErrors={showAllErrors}
                    displayedErrors={derived.displayedErrors}
                    hasUnmappedRequired={derived.hasUnmappedRequired}
                    hasAnyMapping={derived.hasAnyMapping}
                    isValidating={status.isValidating}
                    isPreviewing={status.isPreviewing}
                    isUploading={status.isUploading}
                    onValidate={handlers.validate}
                    onShowAllErrors={setShowAllErrors}
                  />
                </>
              )}
            </div>

            {/*
             * sticky footer: 스크롤 영역 밖에 위치한다. 낮지 않은 화면에서는 스크롤 영역 밖 푸터라 늘 보이고,
             * 아주 낮은 화면은 바깥 스크롤(마지막 수단)으로 닿는다.
             * shrink-0: flex 컨테이너에서 footer가 축소되지 않도록 고정한다.
             */}
            <div className="shrink-0 flex justify-end gap-2 pt-4 border-t bg-background">
              <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={status.isUploading}>
                취소
              </Button>
              {/*
               * validRows가 0이면 임포트 불가 — 헤더만 있고 데이터 행이 없는 파일 방지 (#128)
               * !hasAnyMapping이면 임포트 불가 — 매핑된 컬럼이 0개인데 통과로 보이며 전부 NULL
               * 행이 생성되는 것을 방지 (#653). NOT NULL 컬럼이 없는 데이터셋에서는
               * hasUnmappedRequired만으로는 이 상태를 막지 못한다.
               * isPreviewing이면 임포트 불가 — 시트를 바꿔 미리보기를 다시 받는 동안 누르면 바뀌기 전 시트·매핑으로
               * 가져오기가 시작된다(WD-253).
               * 올리는 중과 유효 0행은 pending(aria-disabled)으로 잠근다 — 둘 다 초점이 이 버튼에 있는 채로 시작될 수 있어
               * (검증을 기다리며 옮겨 온 초점) disabled 로 잠그면 초점을 잃는다. 초점이 남으므로 Enter 자동 반복은 버린다 (WD-2012)
               */}
              <PendingButton
                pending={status.isUploading || validationResult?.validRows === 0}
                onClick={() => handlers.import(leaveMappingStep)}
                onKeyDown={ignoreEnterRepeat}
                disabled={derived.hasUnmappedRequired || !derived.hasAnyMapping || status.isPreviewing}
              >
                {status.isUploading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    임포트 중...
                  </>
                ) : (
                  '임포트'
                )}
              </PendingButton>
            </div>
          </div>
        )}

        {step === 3 && (
          // WD-1140/WD-1152: 3단계 바깥 칸은 스크롤하지 않는다 — 본문 스크롤과 푸터(확인/닫기)는 ImportProgressView 가 나눠 맡는다.
          // min-h-40(160px) ≥ 본문 최소 96px + 푸터 ~49px — ProgressShell(ImportProgressView)은 이 칸을 채우기만 하므로 최소 높이는 여기 한 곳에서만 지킨다(값을 바꾸면 그쪽 주석도 함께 고친다). 아주 낮은 화면(≈200px)에서 칸이 내용보다 작아져 푸터가 칸 밖으로 넘치지 않게 하고, 모자란 높이는 바깥 대화상자 스크롤(마지막 수단)이 받는다.
          <div data-testid="import-step3" className="flex min-h-40 flex-1 flex-col">
            <ImportProgressView progress={importProgress} onClose={handlers.close} failedErrors={failedErrors} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}