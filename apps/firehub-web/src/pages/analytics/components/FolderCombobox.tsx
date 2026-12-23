import { defaultFilter } from 'cmdk';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { keepOpenOnImeEscape } from '@/hooks/useOverlayEscape';
import { hasVisibleText } from '@/lib/text-rules';
import { cn } from '@/lib/utils';

/**
 * 폴더 이름 최대 길이 — 서버 쿼리 DTO 의 `@Size(max=100)` 과 같다(WD-889).
 * 서버는 저장값(앞뒤 공백을 자른 뒤) 기준으로 검증하므로 여기서도 자른 값의 길이로 판정한다.
 */
const MAX_FOLDER_NAME_LENGTH = 100;

/** 「폴더 없음」 항목의 cmdk 값 — 폴더 이름 항목 값(FOLDER_PREFIX 접두)과 겹치지 않게 접두 없이 따로 둔다 */
const NONE_ITEM_VALUE = '__none__';
/** 「새 폴더」 항목의 cmdk 값 */
const NEW_ITEM_VALUE = '__new__';
/** 기존 폴더 항목의 cmdk 값 접두 — 폴더 이름이 `__none__` 같아도 특수 항목과 겹치지 않게 한다 */
const FOLDER_PREFIX = 'folder:';

const NONE_LABEL = '폴더 없음';
const PLACEHOLDER = '폴더 선택 (선택사항)';

/**
 * cmdk 거르기 — 항목 value 는 고유 키라 그대로 검색 문구로 쓰지 않고 보이는 이름으로 바꿔 판정한다.
 * 검색어는 앞뒤 공백을 자른 값으로 비교해 공백만 친 경우 전부 보이게 한다.
 * 새 폴더 항목은 forceMount 로 항상 보이지만 cmdk 가 점수로 그룹을 정렬·첫 항목을 강조하므로 0 을 준다 —
 * 1 을 주면 「분기」 를 쳤을 때 기존 「분기 보고」 보다 새 폴더 「분기」 가 위에서 강조돼 Enter 로 비슷한 폴더가 새로 생긴다.
 */
function filterFolderItem(itemValue: string, query: string): number {
  const q = query.trim();
  if (q === '') return 1;
  if (itemValue === NONE_ITEM_VALUE) return defaultFilter(NONE_LABEL, q);
  if (itemValue.startsWith(FOLDER_PREFIX)) return defaultFilter(itemValue.slice(FOLDER_PREFIX.length), q);
  return 0;
}

interface FolderComboboxProps {
  /** 트리거 Button 의 id — 외부 `<Label htmlFor>` 가 접근 이름을 준다 */
  id?: string;
  /** 지금 폴더 이름. `''` 면 「폴더 없음」 */
  value: string;
  /** `''` = 폴더 없음, 그 밖에는 기존/새 폴더 이름(새 폴더는 앞뒤 공백을 자른 값) */
  onChange: (value: string) => void;
  /** 이미 있는 폴더 이름들 */
  folders: string[];
}

/**
 * 쿼리 폴더 선택 콤보박스 (WD-1517).
 * 왜: 기존 Select 는 이미 있는 폴더만 보여 첫 폴더를 만들 수 없었다. 검색으로 기존 폴더를 거르고,
 * 목록에 없는 이름을 치면 「새 폴더 「이름」」 항목으로 바로 만들 수 있게 한다.
 * 다른 화면에 영향이 없도록 공용 SearchableSelect 를 건드리지 않고 폴더 전용으로 둔다.
 */
export function FolderCombobox({ id, value, onChange, folders }: FolderComboboxProps) {
  const [open, setOpen] = useState(false);
  // 검색 칸 값을 직접 쥔다 — 팝업이 닫힐 때 비우기 위해(PopoverContent 는 닫히면 사라진다)
  const [search, setSearch] = useState('');

  // 저장값은 앞뒤 공백을 자른 이름이므로 후보 판정도 자른 값으로 한다
  const trimmed = search.trim();
  const tooLong = trimmed.length > MAX_FOLDER_NAME_LENGTH;
  // 새 폴더 항목: 보이는 글자가 있고(폭 없는 문자만이면 서버가 400 으로 거절한다), 기존 폴더와 정확히 같지 않고, 길이 상한 이내일 때만
  const showNewItem = hasVisibleText(trimmed) && !tooLong && !folders.includes(trimmed);

  // 팝업 열림 변경 — 닫힐 때 검색어를 비워 다시 열면 처음 목록이 보이게 한다
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch('');
  };

  // 항목을 고르면 값을 알리고 닫는다(닫히면 Radix Popover 가 초점을 트리거로 되돌린다)
  const select = (next: string) => {
    onChange(next);
    handleOpenChange(false);
  };

  return (
    // modal — 저장 대화상자(Dialog)의 스크롤 잠금이 body 로 포털된 목록의 휠·터치 스크롤을 삼키지 않게 한다(SessionSwitcher 와 같다)
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full min-w-0 justify-between font-normal"
        >
          {/* 값이 목록에 없는 새 폴더여도 value 를 그대로 보인다. 긴 이름은 한 줄로 자른다 */}
          <span className={cn('truncate', !value && 'text-muted-foreground')}>{value || PLACEHOLDER}</span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start" onEscapeKeyDown={keepOpenOnImeEscape}>
        {/* 열 때 지금 고른 항목을 강조한다(없으면 첫 항목) — 새 폴더 값은 목록에 없어 기본 동작 */}
        <Command
          label="폴더 검색"
          filter={filterFolderItem}
          defaultValue={value ? `${FOLDER_PREFIX}${value}` : NONE_ITEM_VALUE}
        >
          <CommandInput
            placeholder="폴더 검색 또는 새 폴더 이름 입력"
            value={search}
            onValueChange={setSearch}
          />
          {/* 100자 초과 안내 — listbox(option·group 만 허용) 밖, 검색 칸과 목록 사이에 둔다 */}
          {tooLong && (
            <div role="status" className="px-3 py-2 text-sm text-destructive">
              폴더 이름은 {MAX_FOLDER_NAME_LENGTH}자까지
            </div>
          )}
          <CommandList>
            <CommandGroup>
              <CommandItem value={NONE_ITEM_VALUE} onSelect={() => select('')}>
                <Check className={cn('h-4 w-4', value === '' ? 'opacity-100' : 'opacity-0')} />
                <span className="text-muted-foreground">{NONE_LABEL}</span>
              </CommandItem>
              {folders.map((name) => (
                <CommandItem key={name} value={`${FOLDER_PREFIX}${name}`} onSelect={() => select(name)}>
                  <Check className={cn('h-4 w-4', value === name ? 'opacity-100' : 'opacity-0')} />
                  {name}
                </CommandItem>
              ))}
            </CommandGroup>
            {/* 새 폴더 항목은 별도 그룹으로 둔다 — cmdk 는 거르기를 통과한 항목이 하나도 없는 그룹을 통째로 숨기는데,
                forceMount 항목은 통과 수에 세지 않아 같은 그룹에 두면 기존 항목이 다 걸러질 때 함께 숨겨진다 */}
            {showNewItem && (
              <CommandGroup forceMount>
                <CommandItem forceMount value={NEW_ITEM_VALUE} onSelect={() => select(trimmed)}>
                  <Check className="h-4 w-4 opacity-0" />
                  {`새 폴더 「${trimmed}」`}
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
