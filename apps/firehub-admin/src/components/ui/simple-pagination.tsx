// 출처: apps/firehub-web/src/components/ui/simple-pagination.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { type ReactNode, useId } from 'react';

import { Button } from './button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './select';
import { DelayedStatus } from './table-empty';

interface SimplePaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  totalElements?: number;
  pageSize?: number;
  /** 페이지 사이즈 변경 콜백. 있으면 사이즈 selector 표시. */
  onPageSizeChange?: (size: number) => void;
  /** 페이지 사이즈 옵션 (기본 10/20/50/100) */
  pageSizeOptions?: number[];
  /**
   * 건수를 낭독 리전(role=status)으로 알릴지(기본 true, WD-1554). keepPreviousData 로 이전 응답을 들고 있는 동안
   * (isPlaceholderData) false 를 넘기면, 쪽이 먼저 0 으로 돌아가 바뀐 「이전 응답의 건수」를 새 결과처럼 낭독하지 않는다.
   */
  announce?: boolean;
}

/**
 * 페이지 번호 버튼에 표시할 항목 계산.
 * - 현재 페이지 ±2 표시
 * - 양 끝과 거리가 멀면 "..." 생략 기호 삽입
 * - 페이지 인덱스는 0-based 내부값, 화면 표기는 1-based
 */
function computePageItems(current: number, total: number): (number | 'ellipsis-l' | 'ellipsis-r')[] {
  // 페이지가 7개 이하면 전부 표시
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i);
  }

  const items: (number | 'ellipsis-l' | 'ellipsis-r')[] = [];
  const left = Math.max(1, current - 2);
  const right = Math.min(total - 2, current + 2);

  // 항상 첫 페이지 표시
  items.push(0);

  // 좌측 ellipsis
  if (left > 1) {
    items.push('ellipsis-l');
  }

  // 중간 페이지
  for (let i = left; i <= right; i++) {
    items.push(i);
  }

  // 우측 ellipsis
  if (right < total - 2) {
    items.push('ellipsis-r');
  }

  // 항상 마지막 페이지 표시
  items.push(total - 1);

  return items;
}

/**
 * 공통 페이지네이션 컴포넌트.
 * - 처음/이전/페이지번호/다음/마지막 버튼 제공
 * - 페이지 번호: 현재 ±2 + 양 끝 + "..." 생략 패턴
 * - onPageSizeChange 전달 시 페이지 사이즈 selector 함께 표시
 * - totalPages <= 1 이고 사이즈 selector 도 없으면 렌더링 생략
 * - 건수 문구는 role=status 낭독 리전(DelayedStatus)에 담되, 0건·범위 밖 쪽이면 리전 밖 일반 문구로 그린다
 *   (0건은 표의 빈 안내와 겹쳐 두 번 읽히고, 범위 밖 쪽은 어긋난 건수가 낭독되기 때문 — WD-931, 관리 콘솔 WD-1554)
 */
export function SimplePagination({
  page,
  totalPages,
  onPageChange,
  totalElements,
  pageSize,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50, 100],
  announce = true,
}: SimplePaginationProps) {
  // 보이는 라벨 「페이지당」을 콤보박스 접근 이름에 그대로 연결한다(WD-1066, WCAG 2.5.3 Label in Name)
  const sizeLabelId = useId();

  // 보여줄 게 아무것도 없으면 숨김 (단, 사이즈 selector 가 있으면 한 페이지여도 표시)
  if (totalPages <= 1 && !onPageSizeChange) return null;

  const showCount = totalElements !== undefined && pageSize !== undefined;
  const showSizeSelector = onPageSizeChange !== undefined && pageSize !== undefined;
  const items = totalPages > 0 ? computePageItems(page, totalPages) : [];
  const isFirst = page === 0;
  const isLast = page >= totalPages - 1;

  // 건수 문구: 범위 안이면 "총 N건 중 a-b", 아니면 "총 N건".
  // 범위 밖 페이지(낡은 북마크 ?page=999)면 「9991-15」처럼 깨진 범위가 나오므로 범위를 숨긴다(WD-146)
  let countNode: ReactNode = null;
  if (showCount) {
    const start = page * pageSize!;
    const inRange = totalElements! > 0 && start < totalElements!;
    const countText = inRange
      ? `총 ${totalElements}건 중 ${start + 1}-${Math.min(start + pageSize!, totalElements!)}`
      : `총 ${totalElements}건`;
    const className = 'text-sm text-muted-foreground';
    // [WD-931] 범위 안일 때만 낭독 리전을 쓴다. 재조회로 언마운트됐다 다시 마운트돼도 낭독되도록
    // 지연 뒤 노드를 갈아 끼우는 DelayedStatus(WD-815)로 그린다.
    // 나머지는 role 없는 일반 문구로 그리며 근거가 분기마다 다르다:
    //  - 0건: 표의 빈 안내(TableEmptyRow, role=status)가 이미 낭독되므로 「총 0건」까지 읽히면 겹친다.
    //  - 범위 밖 쪽: 건수가 화면 상태와 어긋나 있어 그대로 낭독하면 틀린 건수를 알리게 된다.
    countNode = inRange && announce ? (
      <DelayedStatus announceKey={countText} className={className}>
        {countText}
      </DelayedStatus>
    ) : (
      <p className={className}>{countText}</p>
    );
  }

  // 좌측 정보 영역: 건수 문구 + 페이지 사이즈 selector
  const leftInfo = (
    <div className="flex items-center gap-3">
      {countNode}
      {showSizeSelector && (
        <div className="flex items-center gap-2">
          <span id={sizeLabelId} className="text-sm text-muted-foreground">페이지당</span>
          <Select
            value={String(pageSize)}
            onValueChange={(v) => onPageSizeChange!(Number(v))}
          >
            <SelectTrigger className="h-8 w-[80px]" aria-labelledby={sizeLabelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {pageSizeOptions.map((opt) => (
                <SelectItem key={opt} value={String(opt)}>
                  {opt}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );

  // 페이지가 1개 이하면 좌측 정보만 표시 (사이즈 selector 노출 목적)
  if (totalPages <= 1) {
    return <div className="flex items-center justify-between">{leftInfo}<div /></div>;
  }

  // 페이지 네비게이션 버튼들 (aria 명시를 위해 <nav> 사용)
  // 버튼 폭 합계가 표시 페이지 수에 비례해 커지므로 320px 같은 좁은 뷰포트에서 가로로 넘친다
  // (WCAG SC 1.4.10 Reflow). max-sm 한정으로만 줄바꿈시켜 sm 이상 데스크톱 한 줄 표현은 그대로 둔다.
  const nav = (
    <nav
      className="flex items-center gap-1 max-sm:flex-wrap max-sm:justify-center"
      aria-label="페이지네이션"
    >
      <Button
        variant="outline"
        size="sm"
        onClick={() => onPageChange(0)}
        disabled={isFirst}
        aria-label="처음 페이지"
      >
        <ChevronsLeft className="h-4 w-4" />
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => onPageChange(Math.max(0, page - 1))}
        disabled={isFirst}
        aria-label="이전 페이지"
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      {items.map((item, idx) => {
        if (item === 'ellipsis-l' || item === 'ellipsis-r') {
          return (
            <span
              key={`${item}-${idx}`}
              className="px-2 text-sm text-muted-foreground select-none"
              aria-hidden="true"
            >
              ...
            </span>
          );
        }
        const active = item === page;
        return (
          <Button
            key={item}
            variant={active ? 'default' : 'outline'}
            size="sm"
            onClick={() => onPageChange(item)}
            aria-label={`${item + 1} 페이지`}
            aria-current={active ? 'page' : undefined}
            className="min-w-[36px]"
          >
            {item + 1}
          </Button>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
        disabled={isLast}
        aria-label="다음 페이지"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => onPageChange(totalPages - 1)}
        disabled={isLast}
        aria-label="마지막 페이지"
      >
        <ChevronsRight className="h-4 w-4" />
      </Button>
    </nav>
  );

  // 좌측 정보 + 우측 네비게이션
  if (showCount || showSizeSelector) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        {leftInfo}
        {nav}
      </div>
    );
  }

  // 카운트/사이즈 정보 없이 네비게이션만 (중앙 정렬)
  return <div className="flex items-center justify-center">{nav}</div>;
}
