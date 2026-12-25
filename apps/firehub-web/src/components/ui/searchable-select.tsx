import { defaultFilter } from 'cmdk';
import { Check, ChevronsUpDown } from 'lucide-react';
import { type Ref, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { keepOpenOnImeEscape } from '@/hooks/useOverlayEscape';
import { cn } from '@/lib/utils';

/**
 * 단일 선택 검색 가능 콤보박스 (#104).
 * - 옵션이 많아 native select에서 키보드 첫글자 jump만으로 탐색이 어려운 경우 사용
 * - cmdk 기반 fuzzy 검색 (포함/대소문자 무시)
 * - 옵션 수가 5개 미만인 경우는 기존 native/shadcn Select 유지 권장
 */
export interface SearchableSelectOption {
  /** 옵션 값 — 목록 안에서 고유해야 한다(cmdk 항목 값·React key 로 쓰여, 겹치면 함께 강조된다) */
  value: string;
  label: string;
  /**
   * 검색에 함께 쓸 낱말(WD-1404) — 보이는 라벨을 가공한 경우(숨은 글자를 \uXXXX 로 보이는 등) 원래 값으로도 찾을 수 있게 검색 판정(searchOptions)에 쓴다.
   */
  keywords?: string[];
}

interface SearchableSelectProps {
  value?: string;
  onChange: (value: string | undefined) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  // 선택 해제(none) 옵션을 표시할지 여부 — true면 첫 항목으로 "선택 안 함" 노출
  allowClear?: boolean;
  clearLabel?: string;
  id?: string;
  className?: string;
  /**
   * 트리거(칸)의 이름 — 보이는 라벨 문구(예: 「카테고리」). 팝업(dialog)과 검색 칸 이름을 「<label> 검색」으로 만든다(WD-1256).
   * 없으면 placeholder 로 대신한다.
   */
  label?: string;
  /**
   * 트리거 Button 의 접근 이름(WD-1404) — 칸에 보이는 문구가 선택값뿐이라 「무엇을 고르는 칸인지」가 스크린리더에 안 읽히는 경우에 쓴다.
   * 없으면 aria-label 을 붙이지 않아 기존 화면(보이는 라벨·선택값으로 이름이 정해지는 곳)은 그대로다.
   */
  'aria-label'?: string;
  /** 트리거 Button 의 ref(WD-1968) — 제출 오류 때 호출부가 이 칸으로 초점을 옮긴다 */
  triggerRef?: Ref<HTMLButtonElement>;
  /** 트리거 Button 에 그대로 넘긴다(WD-1968) — 폼 오류 때 빨간 테두리(Button 의 aria-invalid 스타일) */
  'aria-invalid'?: boolean;
  /** 트리거 Button 에 그대로 넘긴다(WD-1968) — 오류 문구의 id 연결 */
  'aria-describedby'?: string;
  /**
   * 팝업(PopoverContent)에 덧붙일 className(WD-1404) — 기본은 트리거 폭인데, 좁은 칸에서 긴 항목이 잘리지 않게 넓히는 데 쓴다.
   * cn(tailwind-merge) 으로 기본값 뒤에 붙으므로 뒤에 오는 폭 클래스가 이긴다.
   */
  contentClassName?: string;
  /**
   * 검색 칸 값이 바뀔 때마다 알린다(WD-1413) — 호출부가 입력한 검색어로 서버에서 옵션을 다시 불러오는 「서버 검색」용.
   * 팝업이 닫혀 검색 칸이 비워질 때도 `''` 로 알린다. 안 주면 옵션을 라벨·keywords 로만 걸러낸다.
   * 서버 결과도 이 컴포넌트가 라벨·keywords 로 한 번 더 걸러내고 정렬한다(호출부가 keywords 를 알아서 맞춘다).
   */
  onSearchChange?: (search: string) => void;
  /** 검색 칸 입력 길이 상한(WD-1413 리뷰) — 서버 검색어가 서버 상한을 넘어 400 이 되지 않게 호출부가 건다. 안 주면 제한 없음 */
  searchMaxLength?: number;
  /** true 면 일치 항목이 없을 때 emptyText 대신 loadingText 를 보인다(WD-1413) — 서버 검색 중에 「항목 없음」으로 오해하지 않게 */
  loading?: boolean;
  /** loading 일 때 빈 목록 자리에 보일 문구(기본 「검색 중...」) */
  loadingText?: string;
  /**
   * true 면 옵션을 불러오지 못한 것(WD-1413 리뷰) — 빈 목록 문구(emptyText) 대신 errorText 와 「다시 시도」를 보인다.
   * 서버 검색 실패가 「항목 없음」처럼 보이지 않게. loading 이 함께 true 면(다시 불러오는 중) loadingText 가 먼저다.
   */
  error?: boolean;
  /** error 일 때 보일 문구(기본 「목록을 불러오지 못했습니다.」) */
  errorText?: string;
  /** error 일 때 「다시 시도」를 누르면 부른다 — 없으면 버튼을 그리지 않는다 */
  onRetry?: () => void;
}

/**
 * 「선택 안 함」 항목의 cmdk 값(WD-1404 리뷰 후속) — 옵션 값(고유 id)과 겹치지 않게 따로 둔다.
 */
const CLEAR_ITEM_VALUE = '__searchable-select-clear__';

/**
 * 검색어에 맞는 옵션을 잘 맞는 순서로 돌려준다(점수가 같으면 원래 순서). 검색어가 없으면 원래 목록 그대로.
 * 판정은 cmdk 의 것 — 라벨이 주 문구, keywords 는 보조 낱말.
 * 왜 cmdk 에 맡기지 않나(WD-1968 리뷰 후속): cmdk 는 DOM 노드를 직접 옮겨 정렬해, 검색어를 지워도 순서가 돌아오지 않는다.
 */
function searchOptions(options: SearchableSelectOption[], search: string) {
  if (!search) return options;
  return options
    .map((option) => ({ option, score: defaultFilter(option.label, search, option.keywords?.map((k) => k.trim())) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ option }) => option);
}

export function SearchableSelect({
  value,
  onChange,
  options,
  placeholder = '선택',
  searchPlaceholder = '검색...',
  emptyText = '항목이 없습니다.',
  disabled = false,
  allowClear = false,
  clearLabel = '선택 안 함',
  id,
  className,
  label,
  'aria-label': ariaLabel,
  triggerRef,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  contentClassName,
  onSearchChange,
  searchMaxLength,
  loading = false,
  loadingText = '검색 중...',
  error = false,
  errorText = '목록을 불러오지 못했습니다.',
  onRetry,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  // WD-1413: 검색 칸 값을 직접 쥔다 — 닫을 때 비우고 호출부에 알리기 위해(PopoverContent 는 닫히면 사라져 cmdk 내부 값만으로는 알 수 없다)
  const [search, setSearch] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  // WD-1462: 「다시 시도」 후 초점을 되돌릴 검색 칸 — 검색 칸은 loading 으로 바뀌어도 남아 있다
  const inputRef = useRef<HTMLInputElement>(null);

  // 「다시 시도」 — 다시 불러오기를 시작하고 초점을 검색 칸으로 옮긴다.
  // 왜: loading 으로 바뀌면 버튼이 언마운트돼 초점이 body 로 빠져, 키보드 사용자가 팝업 안에서 이어 쓸 수 없다.
  const handleRetry = () => {
    onRetry?.();
    inputRef.current?.focus();
  };

  // 검색어를 다 지웠을 때 고른 값을 다시 강조한다 — 그대로 두면 첫 항목(해제 항목)이 강조돼 Enter 가 선택을 지운다.
  // cmdk 가 검색어가 바뀔 때마다 첫 항목을 고르므로 그 렌더가 끝난 뒤(setTimeout)에 되돌린다.
  // 되돌리기는 cmdk 의 마우스 올림 경로(pointermove)로 한다 — value prop 으로 쥐면 검색 칸의 aria-activedescendant 가 따라오지 않는다.
  const restoreHighlight = (selected: string) => {
    setTimeout(() => {
      if (inputRef.current?.value !== '') return;
      const item = listRef.current?.querySelector(`[cmdk-item][data-value="${CSS.escape(selected)}"]`);
      item?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      item?.scrollIntoView({ block: 'nearest' });
    });
  };

  // 검색 칸 입력 — 내부 값을 갱신하고 호출부에 알린다
  const handleSearchChange = (next: string) => {
    if (!next && search && options.some((o) => o.value === value)) restoreHighlight(value!.trim());
    setSearch(next);
    onSearchChange?.(next);
  };

  // 팝업 열림 상태 변경 — 닫힐 때 검색어를 비워 다시 열면 처음 목록이 보이게 하고, 비워졌음을 호출부에 알린다
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next && search !== '') handleSearchChange('');
  };
  // WD-1256: 팝업(role=dialog)과 cmdk 검색 칸(aria-labelledby ← Command label)에 같은 한국어 이름을 준다
  const searchName = `${label ?? placeholder} 검색`;

  // 현재 선택된 옵션의 라벨 — 트리거 버튼에 표시
  const selectedLabel = options.find((o) => o.value === value)?.label;

  // WD-1968: 해제 항목은 검색 대상이 아니다 — 검색어가 있으면 숨긴다. 남겨 두면 첫 항목이 돼 Enter 가 선택을 지우고,
  // 일치 옵션이 없어도 emptyText 가 안 보인다.
  const showClear = allowClear && !search;
  const visibleOptions = searchOptions(options, search);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          // WD-1968: 닫힌 칸에서 방향키 위·아래로 연다 — shadcn(Radix) Select 와 같은 조작. 페이지가 스크롤되지 않게 기본 동작은 막는다
          onKeyDown={(e) => {
            if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
            e.preventDefault();
            handleOpenChange(true);
          }}
          disabled={disabled}
          className={cn('w-full min-w-0 justify-between font-normal', className)}
        >
          {/* WD-1404: 긴 라벨이 칸 밖으로 넘치지 않게 한 줄로 자른다(Button 의 min-w-0 과 함께 줄어들 수 있어야 동작) */}
          <span className={cn('truncate', !selectedLabel && 'text-muted-foreground')}>
            {selectedLabel ?? placeholder}
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        // 띄어쓰기 없는 긴 이름이 팝업 밖으로 잘리지 않게 줄을 바꾼다(WD-1968, 상속 속성이라 항목에 적용된다)
        className={cn('w-(--radix-popover-trigger-width) p-0 wrap-anywhere', contentClassName)}
        align="start"
        aria-label={searchName}
        onEscapeKeyDown={keepOpenOnImeEscape}
      >
        {/* WD-1404: 열 때 지금 고른 항목을 강조해 시작한다(cmdk 기본은 첫 항목) — 고른 값이 없으면 기본 동작.
            리뷰 후속: 항목 value 를 고유 옵션 값으로 둬, 라벨이 같거나 앞뒤 공백이 있어도 고른 항목 하나만 강조된다.
            걸러내기·정렬은 위 searchOptions 가 한다 */}
        <Command label={searchName} defaultValue={value?.trim() /* cmdk 가 항목 value 를 trim 하므로 맞춘다 */} shouldFilter={false}>
          <CommandInput ref={inputRef} placeholder={searchPlaceholder} value={search} onValueChange={handleSearchChange} maxLength={searchMaxLength} />
          {/* WD-1413 리뷰 후속: 불러오기 실패 알림(role=alert)과 「다시 시도」 버튼은 listbox(option·group 만 허용) 밖 — 검색 칸과
              목록 사이에 둔다. 목록 안에 두면 화면 읽기 프로그램이 건너뛰거나 키보드 순서가 어색해진다.
              남은 항목(「전체」 등)이 있어도 알리고, 빈 목록 문구로 덮지 않는다 */}
          {error && !loading && (
            <div role="alert" className="py-4 text-center text-sm">
              <p className="text-destructive">{errorText}</p>
              {onRetry && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={handleRetry}
                  // cmdk 루트가 Enter 를 가로채 선택된 항목을 고르고 버튼 기본 동작(click)을 막는다(WD-1462).
                  // 화살표·Home·End 도 보이지 않는 강조 항목을 옮긴다. 그래서 키가 cmdk 까지 올라가지 않게 막되,
                  // Tab(초점 이동)·Escape(팝업 닫기)는 필요하므로 통과시킨다.
                  onKeyDown={(e) => {
                    if (e.key !== 'Tab' && e.key !== 'Escape') e.stopPropagation();
                  }}
                >
                  다시 시도
                </Button>
              )}
            </div>
          )}
          <CommandList ref={listRef}>
            {!(error && !loading) && <CommandEmpty>{loading ? loadingText : emptyText}</CommandEmpty>}
            {/* 보일 항목이 없으면 그룹째 빼 빈 안내 아래에 여백이 남지 않게 한다 */}
            {(showClear || visibleOptions.length > 0) && <CommandGroup>
              {showClear && (
                <CommandItem
                  value={CLEAR_ITEM_VALUE}
                  onSelect={() => {
                    // 리뷰 후속: 이미 비어 있으면 닫기만 한다 — 옵션 재선택과 같이 값이 바뀔 때만 알린다
                    if (value !== undefined) onChange(undefined);
                    handleOpenChange(false);
                  }}
                >
                  <Check
                    className={cn(
                      'h-4 w-4',
                      value === undefined ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                  <span className="text-muted-foreground">{clearLabel}</span>
                </CommandItem>
              )}
              {visibleOptions.map((opt) => (
                <CommandItem
                  key={opt.value}
                  value={opt.value}
                  onSelect={() => {
                    // WD-1404: 이미 고른 값을 다시 고르면 닫기만 한다 — Radix Select(onValueChange)처럼 값이 바뀔 때만 알린다.
                    // 호출부가 바뀜에 기대는 부수효과(첫 쪽으로 되돌리기 등)를 같은 값 재선택에서 일으키지 않게.
                    if (opt.value !== value) onChange(opt.value);
                    handleOpenChange(false);
                  }}
                >
                  <Check
                    className={cn(
                      'h-4 w-4',
                      value === opt.value ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                  {opt.label}
                </CommandItem>
              ))}
            </CommandGroup>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
