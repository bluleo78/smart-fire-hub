import { Archive, ArrowLeft, Boxes, Database, FileText, Shuffle } from 'lucide-react';
import { useState } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';

export interface DatasetTypeSelection {
  storageType: 'TABLE' | 'DOCUMENT' | 'FILE';
  originType: 'SOURCE' | 'DERIVED';
}

interface DatasetTypeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 선택 완료 시 호출 — 생성 폼으로 이동하는 콜백 */
  onSelect: (selection: DatasetTypeSelection) => void;
}

/** 데이터셋 생성 1단계: 저장 방식(테이블/문서) → (테이블 한정) 출처(원본/파생) 선택 */
export function DatasetTypeModal({ open, onOpenChange, onSelect }: DatasetTypeModalProps) {
  // step 1: 저장 방식 선택, step 2: 출처 선택(테이블만)
  const [step, setStep] = useState<1 | 2>(1);

  // 열릴 때(open false→true) 단계를 1로 되돌린다.
  // 닫을 때 초기화하면 닫힘 애니메이션(~200ms) 동안 내용이 남아 1단계 제목·카드가 비친다(WD-1379).
  // useEffect 대신 렌더 중 상태 보정을 쓰는 이유: effect 는 첫 프레임을 옛 단계로 그린 뒤 고치므로 깜빡임이 생긴다.
  // 부모가 open 을 직접 바꾸는 경로도 이 비교로 함께 처리된다.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setStep(1);
  }

  // 1단계 선택 처리
  const handleStorage = (storageType: 'TABLE' | 'DOCUMENT' | 'FILE') => {
    if (storageType === 'DOCUMENT' || storageType === 'FILE') {
      // 문서·파일은 출처 단계 없이 SOURCE로 즉시 완료
      onSelect({ storageType, originType: 'SOURCE' });
      onOpenChange(false);
    } else {
      setStep(2);
    }
  };

  // 2단계(테이블 출처) 선택 처리
  const handleOrigin = (originType: 'SOURCE' | 'DERIVED') => {
    onSelect({ storageType: 'TABLE', originType });
    onOpenChange(false);
  };

  // 닫힐 때는 단계를 건드리지 않고 부모에게만 알린다 — 닫힘 애니메이션 동안 마지막 단계 문구가 남게(WD-1379)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{step === 1 ? '어떤 데이터셋을 만드시나요?' : '출처를 선택하세요'}</DialogTitle>
          {/* WD-1368: 설명이 없으면 Radix 가 존재하지 않는 ID 를 aria-describedby 로 가리키고 콘솔에 Missing Description 경고를 낸다.
              화면은 그대로 두고(sr-only) 단계마다 스크린리더용 설명을 연결한다. */}
          <DialogDescription className="sr-only">
            {step === 1
              ? '만들 데이터셋의 저장 방식을 테이블·문서·파일 중에서 고릅니다.'
              : '테이블 데이터셋이 직접 수집한 원본인지, 다른 데이터를 가공한 파생인지 고릅니다.'}
          </DialogDescription>
        </DialogHeader>

        {step === 1 ? (
          // WD-2135: break-keep 으로 한글이 낱말 중간(「데이/터」)에서 끊기지 않게 하고, 3열에 글 폭이 남도록 좌우 여백을 줄인다.
          // 휴대폰 폭(sm 미만)은 3열이 너무 좁아 카드를 세로로 쌓는다.
          <div className="grid grid-cols-1 gap-4 py-2 break-keep sm:grid-cols-3">
            <button
              type="button"
              onClick={() => handleStorage('TABLE')}
              className="flex flex-col items-center gap-2 rounded-lg border-2 border-border px-3 py-4 text-center transition-colors sm:py-6 hover:border-primary hover:bg-accent"
            >
              <Database className="h-8 w-8 text-primary" />
              <span className="font-semibold">테이블</span>
              <span className="text-xs text-muted-foreground">행·열 구조 데이터<br />CSV, DB, API 등</span>
            </button>
            <button
              type="button"
              onClick={() => handleStorage('DOCUMENT')}
              className="flex flex-col items-center gap-2 rounded-lg border-2 border-border px-3 py-4 text-center transition-colors sm:py-6 hover:border-primary hover:bg-accent"
            >
              <FileText className="h-8 w-8 text-primary" />
              <span className="font-semibold">문서</span>
              <span className="text-xs text-muted-foreground">PDF, Word,<br />텍스트 파일 등</span>
            </button>
            <button
              type="button"
              onClick={() => handleStorage('FILE')}
              className="flex flex-col items-center gap-2 rounded-lg border-2 border-border px-3 py-4 text-center transition-colors sm:py-6 hover:border-primary hover:bg-accent"
            >
              <Boxes className="h-8 w-8 text-primary" />
              <span className="font-semibold">파일</span>
              <span className="text-xs text-muted-foreground">대량 이미지·파일<br />오브젝트 스토리지</span>
            </button>
          </div>
        ) : (
          // WD-881: 1단계와 같은 lucide 아이콘 체계를 쓴다 — 이모지는 OS마다 모양이 다르고 색 토큰·스크린리더 제어가 불가능하다.
          <div className="py-2">
            <div className="grid grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => handleOrigin('SOURCE')}
                className="flex flex-col items-center gap-2 rounded-lg border-2 border-border p-6 text-center transition-colors hover:border-primary hover:bg-accent"
              >
                <Archive className="h-8 w-8 text-primary" aria-hidden="true" />
                <span className="font-semibold">원본</span>
                <span className="text-xs text-muted-foreground">직접 수집</span>
              </button>
              <button
                type="button"
                onClick={() => handleOrigin('DERIVED')}
                className="flex flex-col items-center gap-2 rounded-lg border-2 border-border p-6 text-center transition-colors hover:border-primary hover:bg-accent"
              >
                <Shuffle className="h-8 w-8 text-primary" aria-hidden="true" />
                <span className="font-semibold">파생</span>
                <span className="text-xs text-muted-foreground">가공/집계</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => setStep(1)}
              className="mt-4 flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" /> 이전
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
