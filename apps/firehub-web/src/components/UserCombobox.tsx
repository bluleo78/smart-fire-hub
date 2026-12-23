import { Check, ChevronsUpDown, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { RecipientResponse } from '@/api/proactive';
import { Badge } from '@/components/ui/badge';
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
import { useRecipientsByIds,useRecipientSearch } from '@/hooks/queries/useProactiveMessages';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { keepOpenOnImeEscape } from '@/hooks/useOverlayEscape';
import { cn } from '@/lib/utils';

interface UserComboboxProps {
  selectedUserIds: number[];
  onChange: (userIds: number[]) => void;
  placeholder?: string;
  disabled?: boolean;
  /**
   * 트리거(role=combobox)의 접근 이름(WD-512).
   * combobox 역할은 자식 텍스트(placeholder)로 이름이 계산되지 않아 스크린리더가 「이름 없는 버튼」으로 읽는다.
   * 화면에 보이는 라벨이 있으면 그 문구를 넘긴다. 없거나 빈 문자열이면 placeholder(기본 「사용자 검색...」).
   */
  'aria-label'?: string;
}

export default function UserCombobox({
  selectedUserIds,
  onChange,
  placeholder = '사용자 검색...',
  disabled = false,
  'aria-label': ariaLabel,
}: UserComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounceValue(search, 300);
  // 선택된 사용자 정보를 캐시하여 검색 결과가 바뀌어도 Badge 유지.
  // useState로 관리해 렌더 단계에서 ref를 변경하는 패턴을 제거한다.
  const [userCache, setUserCache] = useState<Map<number, RecipientResponse>>(new Map());

  const { data: users = [] } = useRecipientSearch(debouncedSearch);

  // 검색 결과가 바뀌면 캐시에 새 사용자를 병합 (effect로 격리하여 렌더 단계 ref 변이를 방지)
  useEffect(() => {
    if (users.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUserCache((prev) => {
      const next = new Map(prev);
      for (const u of users) next.set(u.userId, u);
      return next;
    });
  }, [users]);

  // 마운트 시(또는 selectedUserIds 변경 시) 캐시에 없는 ID를 하이드레이션한다 (#555).
  // 저장된 selectedUserIds는 검색을 거치지 않고 복원되므로, userCache(검색 결과로만 채워짐)에는
  // 없는 상태로 마운트된다 — 이 상태에서는 배지가 빈 채로 렌더링되어 수신자가 사라진 것처럼 보인다.
  const missingIds = useMemo(
    () => selectedUserIds.filter((id) => !userCache.has(id)),
    [selectedUserIds, userCache],
  );
  const {
    data: hydratedUsers,
    isSuccess: hydrated,
    isFetching: hydrating,
  } = useRecipientsByIds(missingIds);

  // 조회를 마쳤는데도 이름을 찾지 못한 id — 정지·제거되었거나 이 워크스페이스에 없는 사용자다(WD-172).
  // 서버는 이런 사람에게 리포트를 보내지 않지만, 저장된 목록에는 남아 있으므로 칩으로 보여 줘야 관리자가 뺄 수 있다.
  // (이름은 보여 주지 않는다 — 수신자 조회가 이 워크스페이스 ACTIVE 멤버만 돌려주는 것은 다른 워크스페이스 사용자 정보 노출을 막기 위해서다.)
  const unreachableIds = useMemo(
    () =>
      hydrated && !hydrating
        ? missingIds.filter((id) => !(hydratedUsers ?? []).some((u) => u.userId === id))
        : [],
    [hydrated, hydrating, missingIds, hydratedUsers],
  );

  useEffect(() => {
    if (!hydratedUsers || hydratedUsers.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUserCache((prev) => {
      const next = new Map(prev);
      for (const u of hydratedUsers) next.set(u.userId, u);
      return next;
    });
  }, [hydratedUsers]);

  const handleToggle = useCallback((userId: number) => {
    if (selectedUserIds.includes(userId)) {
      onChange(selectedUserIds.filter((id) => id !== userId));
    } else {
      onChange([...selectedUserIds, userId]);
    }
  }, [selectedUserIds, onChange]);

  const handleRemove = (userId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    onChange(selectedUserIds.filter((id) => id !== userId));
  };

  const selectedUsers = selectedUserIds
    .map((id) => userCache.get(id))
    .filter((u): u is RecipientResponse => u != null);

  // WD-1256: 트리거 이름 + ' 검색' — 팝업(dialog)과 검색 칸에 같은 이름을 준다
  const searchName = `${ariaLabel || placeholder} 검색`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          // role=combobox 는 내용으로 이름이 계산되지 않으므로 aria-label 로 이름을 준다(WD-512)
          aria-label={ariaLabel || placeholder}
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal h-auto min-h-9"
        >
          <div className="flex flex-wrap gap-1 flex-1 text-left">
            {selectedUsers.length === 0 && unreachableIds.length === 0 ? (
              <span className="text-muted-foreground">{placeholder}</span>
            ) : (
              selectedUsers.map((u) => (
                <Badge key={u.userId} variant="secondary" className="flex items-center gap-1">
                  {u.name}
                  <span
                    role="button"
                    tabIndex={0}
                    // 아이콘(×)뿐인 칩 빼기 버튼 — 누구를 빼는지 이름으로 알린다(WD-512, 아래 받을 수 없는 사용자 칩과 같은 방식)
                    aria-label={`${u.name} 빼기`}
                    className="cursor-pointer rounded-full hover:bg-muted"
                    onClick={(e) => handleRemove(u.userId, e)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onChange(selectedUserIds.filter((id) => id !== u.userId));
                      }
                    }}
                  >
                    <X className="h-3 w-3" />
                  </span>
                </Badge>
              ))
            )}
            {unreachableIds.map((id) => (
              <Badge
                key={`unreachable-${id}`}
                variant="outline"
                className="flex items-center gap-1 text-muted-foreground"
                title="정지·제거되었거나 이 워크스페이스에 없는 사용자입니다. 리포트를 받지 않습니다."
              >
                받을 수 없는 사용자
                <span
                  role="button"
                  tabIndex={0}
                  aria-label="받을 수 없는 사용자 빼기"
                  className="cursor-pointer rounded-full hover:bg-muted"
                  onClick={(e) => handleRemove(id, e)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onChange(selectedUserIds.filter((sid) => sid !== id));
                    }
                  }}
                >
                  <X className="h-3 w-3" />
                </span>
              </Badge>
            ))}
          </div>
          <ChevronsUpDown className=" h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      {/* WD-1256: role=dialog 와 검색 칸(cmdk label → aria-labelledby)에 한국어 이름을 준다 */}
      <PopoverContent
        className="w-full p-0"
        align="start"
        aria-label={searchName}
        onEscapeKeyDown={keepOpenOnImeEscape}
      >
        <Command shouldFilter={false} label={searchName}>
          <CommandInput
            placeholder="이름 또는 이메일로 검색..."
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            {debouncedSearch.length === 0 ? (
              <CommandEmpty>검색어를 입력하세요</CommandEmpty>
            ) : users.length === 0 ? (
              <CommandEmpty>사용자를 찾을 수 없습니다.</CommandEmpty>
            ) : (
              <CommandGroup>
                {users.map((u) => (
                  <CommandItem
                    key={u.userId}
                    value={String(u.userId)}
                    onSelect={() => handleToggle(u.userId)}
                  >
                    <Check
                      className={cn(
                        'h-4 w-4',
                        selectedUserIds.includes(u.userId) ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                    <div>
                      <span className="font-medium">{u.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{u.email}</span>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
