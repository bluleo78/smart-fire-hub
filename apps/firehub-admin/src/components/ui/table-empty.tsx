// 출처: apps/firehub-web/src/components/ui/table-empty.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
// WD-1270: 웹 WD-985 의 「검색 초기화 뒤 초점 복원」(SearchResetProps·ResetButton)만 따라잡았다 — 그 외 웹 전용 기능은 가져오지 않는다.
// WD-1272: 「필터 초기화」 버튼(FilterResetProps)은 콘솔에만 있다 — 웹 원본에는 없다.
import { SearchX } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useState } from 'react';

import { Button } from './button';
import { TableCell,TableRow } from './table';

/**
 * 라이브 리전 안 문구를 보조기술에 드러내기까지의 지연(ms) (WD-815, 웹과 동일).
 * 빈 status 영역이 접근성 트리에 먼저 반영될 시간을 줘야 「내용과 함께 생성된 영역」으로 취급돼 낭독이 빠지는 일이 없다.
 * 화면에는 문구가 처음부터 보인다(지연은 낭독에만).
 */
export const ANNOUNCE_DELAY_MS = 100;

/**
 * 빈 상태 안내 문구를 role="status" 라이브 리전 안에 두어 스크린리더가 낭독하게 하는 컴포넌트 (WD-1269, WCAG 4.1.3).
 *
 * [WD-815] 내용과 함께 마운트된 status 영역은 낭독되지 않을 수 있어, 지연 동안은 aria-hidden 노드로 두고
 * 지연 뒤 key 가 다른 숨기지 않은 노드로 갈아 끼운다. 보조기술에는 빈 영역에 문구 노드가 추가된 것으로 보여 낭독되고,
 * 화면에서는 한 커밋에 바뀌어 깜빡이지 않는다.
 * - announceKey 가 바뀌면 문구가 같아도 새 노드로 갈아 끼워 다시 낭독한다(필터만 바뀌고 0건 문구가 그대로인 경우).
 * - status 는 분기 밖 같은 자리에 하나만 둔다 — 검색어 유무가 바뀌어도 같은 영역이라 다시 마운트되지 않는다.
 * - 지연 뒤 노드를 갈아 끼우므로 children 은 평문 문구만 둔다 — 링크·버튼처럼 초점을 받는 내용은 status 밖(emptyAction 등)에 둔다.
 * 웹 원본처럼 내보내, 이후 웹 변경을 옮길 때 같은 이름으로 가져다 쓴다.
 */
export function DelayedStatus({
  children,
  announceKey,
  className,
  role = 'status',
}: {
  children: ReactNode;
  /** 바뀌면 문구가 같아도 새 노드로 갈아 끼워 다시 낭독한다 */
  announceKey?: string;
  className?: string;
  /** 라이브 리전 역할 — 기본 status(정중한 안내), 조회 실패처럼 바로 알려야 하면 alert (WD-1351, 웹 WD-930) */
  role?: 'status' | 'alert';
}) {
  // 지연 뒤 숨긴 노드를 낭독되는 노드로 갈아 끼우기 위한 플래그
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), ANNOUNCE_DELAY_MS);
    // 지연 전에 언마운트되면 setState 가 일어나지 않도록 정리
    return () => clearTimeout(t);
  }, []);

  return (
    <div role={role} aria-live={role === 'alert' ? 'assertive' : 'polite'} aria-atomic="true">
      {/* announceKey 가 바뀌어도 새 노드가 들어와 같은 문구를 다시 낭독한다 */}
      <div
        key={ready ? `announced:${announceKey ?? ''}` : 'pending'}
        className={className}
        aria-hidden={ready ? undefined : true}
      >
        {children}
      </div>
    </div>
  );
}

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

/**
 * 「필터 초기화」 버튼과 그 뒤 초점 대상도 같은 이유로 함께 넘긴다 (WD-1272).
 * 화면마다 emptyAction 으로 버튼을 직접 그리면 초점 복원을 빠뜨리기 쉬워(테넌트·감사 로그가 그랬다),
 * 빈 행이 버튼을 그리고 누른 뒤 초점을 filterResetFocusRef 로 옮긴다.
 */
export type FilterResetProps =
  | { onResetFilters?: undefined; filterResetFocusRef?: undefined }
  | {
      /** 필터 전체 초기화 콜백 — 제공 시 메시지 아래에 "필터 초기화" 버튼 노출 */
      onResetFilters: (() => void) | undefined;
      /** 「필터 초기화」 뒤 초점을 받을 필터 컨트롤의 ref */
      filterResetFocusRef: RefObject<HTMLElement | null>;
    };

type TableEmptyRowProps = SearchResetProps & FilterResetProps & {
  colSpan: number;
  /** 데이터가 절대값 0건일 때 노출할 메시지 (기본: "데이터가 없습니다.") */
  message?: string;
  /** 검색어가 있을 때 우선적으로 노출할 검색어 — 있으면 검색 결과 빈 상태 UI 사용 */
  searchKeyword?: string;
  /** 진짜 데이터 0건 상태에서 노출할 추가 CTA (예: "새 데이터셋 만들기") */
  emptyAction?: ReactNode;
  /**
   * 바뀌면 문구가 같아도 다시 낭독한다 (WD-1269) — 고정 message 를 쓰면서 0건인 채 필터·검색 조건만 바뀌는 호출부가 넘긴다.
   * (searchKeyword 를 쓰면 문구 자체가 바뀌어 낭독되므로 필요 없다)
   */
  announceKey?: string;
};

/** 초기화 버튼 — 먼저 검색어(또는 필터)를 되돌린 뒤, 그다음 초점을 입력으로 옮긴다(WD-1270·WD-1272). 이 행이 사라져도 초점이 body 로 떨어지지 않게 한다 */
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
 * - 그 외에는 기본 메시지 (+ "필터 초기화" 버튼 + emptyAction CTA)
 */
export function TableEmptyRow({
  colSpan,
  message = '데이터가 없습니다.',
  searchKeyword,
  onResetSearch,
  resetFocusRef,
  onResetFilters,
  filterResetFocusRef,
  emptyAction,
  announceKey,
}: TableEmptyRowProps) {
  const isSearchEmpty = !!searchKeyword;

  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="text-center text-muted-foreground py-12">
        <div className="flex flex-col items-center gap-3">
          {/* WD-1269: status 는 분기 밖 같은 자리에 하나만 둔다 — 검색어 유무가 바뀌어도 같은 영역이다. 아이콘·버튼은 status 밖 */}
          {isSearchEmpty && <SearchX className="h-8 w-8 text-muted-foreground/60" aria-hidden="true" />}
          <DelayedStatus announceKey={announceKey} className={isSearchEmpty ? 'space-y-1' : undefined}>
            {isSearchEmpty ? (
              <>
                <p className="text-sm">
                  <span className="font-medium text-foreground">'{searchKeyword}'</span>
                  <span>에 대한 결과가 없습니다.</span>
                </p>
                <p className="text-xs">다른 키워드로 검색해 보세요.</p>
              </>
            ) : (
              <p className="text-sm">{message}</p>
            )}
          </DelayedStatus>
          {isSearchEmpty && onResetSearch && (
            <ResetButton label="검색 초기화" onReset={onResetSearch} focusRef={resetFocusRef} />
          )}
          {!isSearchEmpty && onResetFilters && (
            <ResetButton label="필터 초기화" onReset={onResetFilters} focusRef={filterResetFocusRef} />
          )}
          {!isSearchEmpty && emptyAction}
        </div>
      </TableCell>
    </TableRow>
  );
}
