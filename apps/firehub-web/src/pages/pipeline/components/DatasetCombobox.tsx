import { Check, ChevronsUpDown, Lock, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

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
import { keepOpenOnImeEscape } from '@/hooks/useOverlayEscape';
import { cn } from '@/lib/utils';

interface DatasetOption {
  id: number;
  name: string;
  tableName: string;
}

interface SingleProps {
  mode: 'single';
  datasets: DatasetOption[];
  value: number | null;
  onChange: (value: number | null) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 트리거 버튼의 id. 호출처의 `<Label htmlFor>` 과 짝을 이룬다 (#432). */
  id?: string;
  /** `datasets` 로드 완료 여부 — 숨김 판정 조건(아래 hiddenIds 참고). 필수로 둬 호출처가 빠뜨리지 못하게 한다. */
  datasetsLoaded: boolean;
  /** 호출처 폼 오류 상태를 트리거 버튼에 알린다 (WCAG 3.3.1). true 면 aria-invalid 가 렌더된다. */
  'aria-invalid'?: boolean;
  /** 트리거 버튼이 참조할 설명·오류 메시지 요소의 id (WCAG 3.3.1). */
  'aria-describedby'?: string;
  /** 칸 라벨 글 — 팝업·검색 칸 이름(「<label> 검색」)에 쓴다(WD-1256). 없으면 「데이터셋」. */
  label?: string;
}

interface MultiProps {
  mode: 'multi';
  datasets: DatasetOption[];
  value: number[];
  onChange: (value: number[]) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 트리거 버튼의 id. 호출처의 `<Label htmlFor>` 과 짝을 이룬다 (#432). */
  id?: string;
  /** `datasets` 로드 완료 여부 — 숨김 판정 조건(아래 hiddenIds 참고). 필수로 둬 호출처가 빠뜨리지 못하게 한다. */
  datasetsLoaded: boolean;
  /** 호출처 폼 오류 상태를 트리거 버튼에 알린다 (WCAG 3.3.1). true 면 aria-invalid 가 렌더된다. */
  'aria-invalid'?: boolean;
  /** 트리거 버튼이 참조할 설명·오류 메시지 요소의 id (WCAG 3.3.1). */
  'aria-describedby'?: string;
  /**
   * 칸 라벨 글(예: '입력 데이터셋') — 선택 목록 이름에 붙여, 한 화면에 다중 칸이 둘이어도 목록이 어느 칸 것인지 구분되게 한다(WD-1231 리뷰 후속).
   */
  label?: string;
}

type DatasetComboboxProps = SingleProps | MultiProps;

/**
 * 숨김 참조 잠금 표시 — 조회자가 볼 수 없는 데이터셋(보안 등급)은 이름 대신 "열람 권한 없음"만 보인다(스펙 §5-4).
 * 대시보드 위젯 잠금 상태는 WD-143 부터 문구가 다르다(「원본 데이터를 볼 수 없음」) — 위젯은 권한 부족과 원본 삭제를 구분할 수 없지만,
 * 여기는 FK 로 연결된 데이터셋이 존재함을 알아 "권한 없음"으로 단정할 수 있다.
 * 존재는 알리되 이름은 숨긴다: 값이 있는데 아무것도 안 보이면 사용자가 설정이 빠졌다고 오해해 덮어쓴다. 오류색·토스트 없음.
 */
export function RestrictedLabel({ count = 1 }: { count?: number }) {
  return (
    <>
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      열람 권한 없음{count > 1 ? ` ${count}개` : ''}
    </>
  );
}

export default function DatasetCombobox(props: DatasetComboboxProps) {
  // id 는 single/multi 두 분기 모두의 트리거 버튼에 전달해야 한다 —
  // single 분기가 early-return 이라 한쪽만 걸면 조용히 절반만 연결된다 (#432).
  const {
    mode,
    datasets,
    placeholder = '데이터셋 선택',
    disabled = false,
    id,
    datasetsLoaded,
    'aria-invalid': ariaInvalid,
    'aria-describedby': ariaDescribedBy,
  } = props;
  const [open, setOpen] = useState(false);
  // multi 칩 해제 뒤 초점 이동용 — 훅이라 single 분기의 early-return 보다 앞에 둔다.
  // 해제 버튼은 칩이 사라지면 함께 사라지므로, 지운 뒤 렌더가 끝난 다음에 초점을 옮겨야 body 로 떨어지지 않는다.
  const listRef = useRef<HTMLUListElement>(null);
  // 선택 목록 id — 트리거 aria-describedby 에 이어 콤보박스가 어떤 데이터셋을 골랐는지 함께 읽히게 한다(WD-1231 리뷰 후속)
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 해제 뒤 옮길 초점 — 지운 id 와 초점 후보(다음 칩 id, 이전 칩 id). null 이면 대기 중인 이동 없음.
  // 인덱스가 아니라 id 로 기억한다: 칩 순서는 후보(datasets) 순서라 호출처가 후보를 다시 만들면 자리가 바뀔 수 있다.
  const pendingFocus = useRef<{ removedId: number; candidateIds: (number | undefined)[] } | null>(null);
  const currentValue = props.value;

  useEffect(() => {
    const pending = pendingFocus.current;
    if (pending === null) return;
    pendingFocus.current = null;
    const list = listRef.current;
    // 호출처가 해제를 받아들이지 않았으면(지운 칩의 버튼이 그대로) 초점을 옮기지 않는다 — 엉뚱한 때 초점이 튀지 않게.
    if (list?.querySelector(`button[data-dataset-id="${pending.removedId}"]`)) return;
    const next = pending.candidateIds
      .map((cid) => list?.querySelector<HTMLButtonElement>(`button[data-dataset-id="${cid}"]`))
      .find((b) => b != null);
    // 후보 버튼이 없으면(칩이 모두 사라짐 등) 트리거로 보낸다.
    (next ?? triggerRef.current)?.focus();
  }, [currentValue]);

  // WD-1256: 팝업(dialog)·검색 칸 이름 — 한 화면의 다른 칸과 구분되도록 칸 라벨을 따른다(단일·다중 공통)
  const searchName = `${props.label ?? '데이터셋'} 검색`;

  if (mode === 'single') {
    const { value, onChange } = props;
    const selected = datasets.find((d) => d.id === value) ?? null;
    // 숨김 = 값은 있는데 (로드가 끝난) 볼 수 있는 목록에 없다. 로딩 중엔 판정하지 않는다(잠금 표시 깜빡임 방지).
    const hidden = datasetsLoaded && value != null && !selected;

    const handleSelect = (id: number) => {
      if (value === id) {
        onChange(null);
      } else {
        onChange(id);
      }
      setOpen(false);
    };

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            aria-invalid={ariaInvalid}
            aria-describedby={ariaDescribedBy}
            className="w-full justify-between font-normal"
          >
            {hidden ? (
              <span className="flex items-center gap-1 text-muted-foreground" data-testid="dataset-restricted">
                <RestrictedLabel />
              </span>
            ) : (
              <span className={cn('truncate', !selected && 'text-muted-foreground')}>
                {selected ? `${selected.name} (${selected.tableName})` : placeholder}
              </span>
            )}
            <ChevronsUpDown className=" h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-full p-0" align="start" aria-label={searchName} onEscapeKeyDown={keepOpenOnImeEscape}>
          <Command label={searchName}>
            <CommandInput placeholder="데이터셋 검색..." />
            <CommandList>
              <CommandEmpty>데이터셋을 찾을 수 없습니다.</CommandEmpty>
              <CommandGroup>
                {datasets.map((ds) => (
                  <CommandItem
                    key={ds.id}
                    value={`${ds.name} ${ds.tableName}`}
                    onSelect={() => handleSelect(ds.id)}
                  >
                    <Check
                      className={cn(
                        'h-4 w-4',
                        value === ds.id ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                    {ds.name} ({ds.tableName})
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    );
  }

  // Multi mode
  const { value, onChange, label } = props;

  const selectedDatasets = datasets.filter((d) => value.includes(d.id));
  // 볼 수 없는 선택값 개수 — 이름을 모르므로 id 별 칩 대신 잠금 칩 하나로 합산한다. 로딩 중엔 0(깜빡임 방지).
  // 다른 칩 제거·추가는 value 기준 filter/append 라 이 id 들을 떨어뜨리지 않는다(왕복 보존).
  // 개수는 모두 중복 없는 id 로 센다 — 같은 id 가 두 번 들어와도 요약 「N개 선택됨」과 잠금 칩 개수가 부풀거나
  // 서로 어긋나지 않게(WD-1231 리뷰 후속). 두 개수가 같은 목록에서 나오도록 한 번만 만든다.
  const uniqueIds = [...new Set(value)];
  const hiddenCount = datasetsLoaded ? uniqueIds.filter((v) => !datasets.some((d) => d.id === v)).length : 0;

  const handleToggle = (id: number) => {
    if (value.includes(id)) {
      onChange(value.filter((v) => v !== id));
    } else {
      onChange([...value, id]);
    }
    // Keep popover open in multi mode
    // 목록에서 고르는 조작은 칩 해제가 아니다 — 남아 있을지 모를 해제 초점 이동을 버린다.
    pendingFocus.current = null;
  };

  /**
   * 칩의 「선택 해제」 — 값에서 해당 id 만 뺀다(숨김 id 등 다른 값은 그대로).
   * 해제 버튼이 사라지므로 초점을 다음 칩 → 이전 칩 → 트리거 순으로 넘긴다(키보드 사용자가 맥락을 잃지 않게).
   */
  const handleRemove = (id: number, index: number) => {
    // 끝 칩이면 다음/이전 id 가 undefined — effect 에서 버튼을 못 찾아 자연히 건너뛴다.
    pendingFocus.current = {
      removedId: id,
      candidateIds: [selectedDatasets[index + 1]?.id, selectedDatasets[index - 1]?.id],
    };
    onChange(value.filter((v) => v !== id));
  };

  // 선택(보이는 칩 + 숨김)이 하나라도 그려지는지 — 목록 렌더 조건(숨김 판정은 로드 뒤에만)
  const hasSelection = selectedDatasets.length > 0 || hiddenCount > 0;
  // 트리거 요약은 값 개수로 정한다 — 목록 로드 전에도 값이 있으면 「선택 안 됨」처럼 보이지 않게
  const hasValue = value.length > 0;
  const selectedCount = uniqueIds.length;
  // 칩 이름 요소 id — 트리거 설명이 칩 이름들을 직접 가리킨다. 목록(<ul>)을 가리키면 설명 계산이 목록의
  // aria-label 만 읽어 칩 이름이 빠지고, 같은 글을 숨김 요소로 따로 두면 화면 글이 두 벌이 된다(WD-1231 리뷰 후속).
  const chipNameId = (dsId: number) => `${listId}-name-${dsId}`;
  const restrictedChipId = `${listId}-restricted`;
  // 트리거 설명: 호출처 오류 문구 + 고른 데이터셋 이름들 + 잠금 칩 — 「N개 선택됨」만으로는 무엇을 골랐는지 알 수 없다
  const triggerDescribedBy =
    [
      ariaDescribedBy,
      ...selectedDatasets.map((d) => chipNameId(d.id)),
      hiddenCount > 0 ? restrictedChipId : undefined,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    // 트리거(콤보박스)와 선택 목록을 형제로 둔다. 예전엔 칩·해제 버튼이 role=combobox 버튼 안에 중첩돼
    // 해제 버튼이 보조기기에 따로 노출되지 않고 콤보박스 값에 칩 글이 뭉쳐 읽혔다 (WD-1231).
    <div className="space-y-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            id={id}
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            aria-invalid={ariaInvalid}
            aria-describedby={triggerDescribedBy}
            className="w-full justify-between font-normal"
          >
            {/* 칩 이름은 아래 목록이 맡는다 — 콤보박스 값은 요약만 */}
            <span className={cn('min-w-0 truncate', !hasValue && 'text-muted-foreground')}>
              {hasValue ? `데이터셋 ${selectedCount}개 선택됨` : placeholder}
            </span>
            <ChevronsUpDown className=" h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-full p-0" align="start" aria-label={searchName} onEscapeKeyDown={keepOpenOnImeEscape}>
          <Command label={searchName}>
            <CommandInput placeholder="데이터셋 검색..." />
            <CommandList>
              <CommandEmpty>데이터셋을 찾을 수 없습니다.</CommandEmpty>
              <CommandGroup>
                {datasets.map((ds) => (
                  <CommandItem
                    key={ds.id}
                    value={`${ds.name} ${ds.tableName}`}
                    onSelect={() => handleToggle(ds.id)}
                  >
                    <Check
                      className={cn(
                        'h-4 w-4',
                        value.includes(ds.id) ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                    {ds.name} ({ds.tableName})
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {/* 선택 목록 — 선택(또는 잠금)이 있을 때만 그린다. 칩마다 진짜 <button> 이라 Tab 으로 닿는다. */}
      {hasSelection && (
        // role="list" 를 명시한다 — Tailwind 기본 list-style:none 이면 Safari VoiceOver 가 목록 역할을 떨군다.
        <ul
          ref={listRef}
          id={listId}
          role="list"
          // 칸 라벨을 붙인 이름 — 한 화면의 다중 칸 둘이 같은 「선택한 데이터셋」으로 읽히지 않게
          aria-label={label ? `선택한 데이터셋 — ${label}` : '선택한 데이터셋'}
          data-testid="dataset-selected-list"
          className="flex flex-wrap gap-1"
        >
          {selectedDatasets.map((ds, index) => (
            <li key={ds.id}>
              <Badge variant="secondary" className="flex items-center gap-1">
                {/* 트리거 aria-describedby 가 이 이름만 가리킨다(해제 버튼 이름은 빼고) */}
                <span id={chipNameId(ds.id)}>{ds.name}</span>
                {/* readOnly(disabled)에서는 해제 불가 — 버튼 자체를 그리지 않는다 */}
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`${ds.name} 선택 해제`}
                    data-dataset-id={ds.id}
                    // Tab 으로 닿는 버튼이라 초점 링을 보이고(WCAG 2.4.7), 12px 아이콘에 padding 을 둬 누를 영역을 넓힌다
                    className="-my-0.5 cursor-pointer rounded-full p-0.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => handleRemove(ds.id, index)}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </Badge>
            </li>
          ))}
          {/* 숨김 선택값 잠금 칩 — 제거(X) 버튼 없음: 무엇을 지우는지 모르는 채 지우는 조작을 막는다 */}
          {hiddenCount > 0 && (
            <li>
              <Badge
                id={restrictedChipId}
                variant="outline"
                className="flex items-center gap-1 text-muted-foreground"
                data-testid="dataset-restricted"
              >
                <RestrictedLabel count={hiddenCount} />
              </Badge>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
