// 출처: apps/firehub-web/src/components/ui/table-empty.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
// WD-1270: 웹 WD-985 의 「검색 초기화 뒤 초점 복원」(SearchResetProps·ResetButton)만 따라잡았다 — 그 외 웹 전용 기능은 가져오지 않는다.
import { SearchX } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import { Button } from './button';
import { TableCell,TableRow } from './table';

/**
 * 「검색 초기화」 버튼과 그 뒤 초점 대상은 함께 넘긴다 (WD-1270, 웹 WD-985 후속).
 * 초기화로 검색어가 사라지면 버튼이 든 빈 행이 함께 사라져 초점이 body 로 떨어지므로,
 * onResetSearch 를 넘기는 자리(값이 조건부로 undefined 여도)는 resetFocusRef 를 반드시 함께 넘기게 타입으로 묶는다
 * — 새 화면이 ref 를 빠뜨려 같은 초점 유실을 되풀이하지 않게.
 */
export type SearchResetProps =
  | { onResetSearch?: undefined; resetFocusRef?: undefined }
  | {
      /** 검색어 초기화 콜백 — 제공 시 "검색 초기화" 버튼 노출 */
      onResetSearch: (() => void) | undefined;
      /** 「검색 초기화」 뒤 초점을 받을 검색 입력의 ref. current 가 비어 있으면 초점이 body 로 떨어지니 꼭 붙인다. */
      resetFocusRef: RefObject<HTMLElement | null>;
    };

type TableEmptyRowProps = SearchResetProps & {
  colSpan: number;
  /** 데이터가 절대값 0건일 때 노출할 메시지 (기본: "데이터가 없습니다.") */
  message?: string;
  /** 검색어가 있을 때 우선적으로 노출할 검색어 — 있으면 검색 결과 빈 상태 UI 사용 */
  searchKeyword?: string;
  /** 진짜 데이터 0건 상태에서 노출할 추가 CTA (예: "새 데이터셋 만들기") */
  emptyAction?: ReactNode;
};

/** 초기화 버튼 — 먼저 검색어를 되돌린 뒤, 그다음 초점을 검색 입력으로 옮긴다(WD-1270). 이 행이 사라져도 초점이 body 로 떨어지지 않게 한다 */
function ResetButton({
  label,
  onReset,
  focusRef,
}: {
  label: string;
  onReset: () => void;
  focusRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        onReset();
        focusRef?.current?.focus();
      }}
    >
      {label}
    </Button>
  );
}

/**
 * 테이블 빈 상태 행.
 *
 * - searchKeyword가 있으면 검색 결과 0건 UI ("'<keyword>'에 대한 결과가 없습니다." + "검색 초기화" 버튼)
 * - 그 외에는 기본 메시지 (+ emptyAction CTA)
 */
export function TableEmptyRow({
  colSpan,
  message = '데이터가 없습니다.',
  searchKeyword,
  onResetSearch,
  resetFocusRef,
  emptyAction,
}: TableEmptyRowProps) {
  const isSearchEmpty = !!searchKeyword;

  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="text-center text-muted-foreground py-12">
        {isSearchEmpty ? (
          <div className="flex flex-col items-center gap-3">
            <SearchX className="h-8 w-8 text-muted-foreground/60" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm">
                <span className="font-medium text-foreground">'{searchKeyword}'</span>
                <span>에 대한 결과가 없습니다.</span>
              </p>
              <p className="text-xs">다른 키워드로 검색해 보세요.</p>
            </div>
            {onResetSearch && (
              <ResetButton label="검색 초기화" onReset={onResetSearch} focusRef={resetFocusRef} />
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <p className="text-sm">{message}</p>
            {emptyAction}
          </div>
        )}
      </TableCell>
    </TableRow>
  );
}
