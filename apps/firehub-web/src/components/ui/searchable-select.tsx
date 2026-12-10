import { Check, ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';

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
import { cn } from '@/lib/utils';

/**
 * 단일 선택 검색 가능 콤보박스 (#104).
 * - 옵션이 많아 native select에서 키보드 첫글자 jump만으로 탐색이 어려운 경우 사용
 * - cmdk 기반 fuzzy 검색 (포함/대소문자 무시)
 * - 옵션 수가 5개 미만인 경우는 기존 native/shadcn Select 유지 권장
 */
export interface SearchableSelectOption {
  value: string;
  label: string;
  /**
   * 검색에 함께 쓸 낱말(WD-1404) — 보이는 라벨을 가공한 경우(숨은 글자를 \uXXXX 로 보이는 등) 원래 값으로도 찾을 수 있게 cmdk 에 넘긴다.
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
  /**
   * 팝업(PopoverContent)에 덧붙일 className(WD-1404) — 기본은 트리거 폭인데, 좁은 칸에서 긴 항목이 잘리지 않게 넓히는 데 쓴다.
   * cn(tailwind-merge) 으로 기본값 뒤에 붙으므로 뒤에 오는 폭 클래스가 이긴다.
   */
  contentClassName?: string;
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
  contentClassName,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  // WD-1256: 팝업(role=dialog)과 cmdk 검색 칸(aria-labelledby ← Command label)에 같은 한국어 이름을 준다
  const searchName = `${label ?? placeholder} 검색`;

  // 현재 선택된 옵션의 라벨 — 트리거 버튼에 표시
  const selectedLabel = options.find((o) => o.value === value)?.label;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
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
        className={cn('w-(--radix-popover-trigger-width) p-0', contentClassName)}
        align="start"
        aria-label={searchName}
      >
        {/* WD-1404: 열 때 지금 고른 항목을 강조해 시작한다(cmdk 기본은 첫 항목) — 고른 값이 없으면 기본 동작 */}
        <Command label={searchName} defaultValue={selectedLabel}>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {allowClear && (
                <CommandItem
                  value={clearLabel}
                  onSelect={() => {
                    onChange(undefined);
                    setOpen(false);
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
              {options.map((opt) => (
                <CommandItem
                  key={opt.value}
                  value={opt.label}
                  keywords={opt.keywords}
                  onSelect={() => {
                    // WD-1404: 이미 고른 값을 다시 고르면 닫기만 한다 — Radix Select(onValueChange)처럼 값이 바뀔 때만 알린다.
                    // 호출부가 바뀜에 기대는 부수효과(첫 쪽으로 되돌리기 등)를 같은 값 재선택에서 일으키지 않게.
                    if (opt.value !== value) onChange(opt.value);
                    setOpen(false);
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
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
