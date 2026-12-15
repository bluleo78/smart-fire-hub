// 출처: apps/firehub-web/src/components/FilterSelect.tsx 에서 복사(WD-1559). 공유 패키지로 추출하지 않는 것이 확정 결정이다(P7-c2a, R-2).
import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * 가벼운 단일 선택 필터(WD-1414).
 * - Radix Select 는 모달형이라 열 때마다 body 에 pointer-events:none 을 걸고 팝업·aria-hidden 처리를 해
 *   화면 요소 전체의 스타일을 다시 계산한다 — 저사양(4x) 운영 빌드에서 옵션 3개짜리도 열기에 200ms 를 넘겼다.
 *   Popover 는 비모달이라 그 전역 처리가 없어, 옵션이 적은 필터(목록 위 필터 줄)에 쓴다.
 * - Select 와 같은 접근성 의미를 지킨다: 트리거 role=combobox(aria-haspopup·aria-controls=listbox), 목록 role=listbox, 항목 role=option(aria-selected),
 *   ↑↓·Home·End·첫 글자(typeahead)로 이동, Enter·Space 로 선택, Esc 로 닫기(Radix Popover 기본), Tab 은 목록을 닫고 트리거로 초점을 돌려줌(키 핸들러).
 * - 같은 값을 다시 눌러도 onValueChange 는 부르지 않는다(Select 와 같게).
 * - 옵션이 많은 선택(검색 필요)은 SearchableSelect 를 쓴다.
 */
export interface FilterSelectOption {
  value: string;
  label: string;
  /** 같은 group 값이 이어지면 첫 항목 앞에 그룹 제목을 한 번 그린다 */
  group?: string;
}

interface FilterSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: FilterSelectOption[];
  /** 트리거(칸)의 이름 — 스크린리더가 필터 의도를 알게 한다 */
  'aria-label': string;
  /** 고른 값이 없을 때 보일 문구(보통 options 의 「전체 …」 항목이 대신해 쓰지 않는다) */
  placeholder?: string;
  /** 트리거에 붙일 title(긴 라벨이 잘릴 때 전체 라벨을 보인다) */
  title?: string;
  className?: string;
  /**
   * 트리거 버튼 ref — admin 전용 추가(WD-1559). 「필터 초기화」 뒤 초점을 필터 칸으로 돌려주는 곳(WD-1272)이 쓴다.
   * 기존 Select 트리거가 ref 를 받던 것을 이어 가려는 것이며, 없으면 동작은 web 원본과 같다.
   */
  triggerRef?: React.Ref<HTMLButtonElement>;
}

export function FilterSelect({
  value,
  onValueChange,
  options,
  'aria-label': ariaLabel,
  placeholder,
  title,
  className,
  triggerRef,
}: FilterSelectProps) {
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);
  const idBase = useId();
  const listId = `${idBase}-list`;
  /** 탭 정지 칸 — 고른 항목, 없으면 첫 항목 */
  const tabStopValue = (selected ?? options[0])?.value;
  const typeahead = useRef({ buffer: '', timer: 0 });

  // typeahead 버퍼·타이머 정리: 닫을 때 비워 다음에 열었을 때 이전 글자가 이어붙지 않게 하고(예: 'a' 뒤 재오픈 후 'l' 이 'al' 로 찾아짐),
  // 언마운트 때 타이머를 지워 사라진 컴포넌트에서 콜백이 돌지 않게 한다
  useEffect(() => {
    const ta = typeahead.current;
    if (!open) {
      window.clearTimeout(ta.timer);
      ta.buffer = '';
    }
    return () => window.clearTimeout(ta.timer);
  }, [open]);

  /** 같은 group 이 이어진 옵션을 묶는다 — group 없는 옵션은 각자 묶음 없이(제목 없이) 그린다 */
  const segments: { group?: string; items: FilterSelectOption[] }[] = [];
  for (const opt of options) {
    const last = segments[segments.length - 1];
    if (opt.group !== undefined && last && last.group === opt.group) last.items.push(opt);
    else segments.push({ group: opt.group, items: [opt] });
  }

  /** 목록의 선택 가능한 항목 버튼들 — 화살표 이동 대상 */
  const optionButtons = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);

  /** 열릴 때 고른 항목(없으면 첫 항목)에 초점을 둔다 — Select 와 같은 키보드 시작점 */
  const focusInitial = (e: Event) => {
    e.preventDefault();
    // 탭 정지 칸(고른 항목, 없으면 첫 항목)과 같은 규칙을 다시 쓰지 않고 그려진 결과를 따른다
    const target = optionButtons().find((b) => b.tabIndex === 0);
    // 첫 프레임엔 팝오버가 아직 제자리(화면 밖일 수 있음)에 없어 focus() 의 기본 스크롤이 페이지를 튀게 한다 — 스크롤 없이 초점만 주고,
    // 자리가 잡힌 다음 프레임에 필요한 만큼만(nearest) 보이게 한다
    target?.focus({ preventScroll: true });
    requestAnimationFrame(() => target?.scrollIntoView({ block: 'nearest' }));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Tab: 포털로 뜬 목록에서 Tab 이 문서 끝으로 빠져 닫히지 않으므로 직접 닫는다 — 초점은 트리거로 돌아간다(Select 와 같게)
    if (e.key === 'Tab') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    const buttons = optionButtons();
    const idx = buttons.findIndex((b) => b === document.activeElement);
    // 첫 글자 이동(typeahead): 이어 친 글자를 0.5초 동안 모아 그 글자로 시작하는 다음 항목으로 옮긴다 — Select 와 같은 키보드 탐색
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ta = typeahead.current;
      window.clearTimeout(ta.timer);
      ta.buffer += e.key.toLowerCase();
      ta.timer = window.setTimeout(() => (ta.buffer = ''), 500);
      const ordered = [...buttons.slice(idx + 1), ...buttons.slice(0, idx + 1)];
      // 같은 글자를 거듭 누르면("aa") 그 글자로 시작하는 항목을 차례로 돈다 — Select 와 같게
      const needle = ta.buffer.split('').every((c) => c === ta.buffer[0]) ? ta.buffer[0] : ta.buffer;
      const hit = ordered.find((b) => (b.textContent ?? '').trim().toLowerCase().startsWith(needle));
      if (hit) {
        e.preventDefault();
        hit.focus();
      }
      return;
    }
    let next: number | null = null;
    if (e.key === 'ArrowDown') next = Math.min(buttons.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    if (next === null) return;
    e.preventDefault();
    buttons[next]?.focus();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="listbox"
          // 목록은 열렸을 때만 DOM 에 있으므로, 닫혔을 때 없는 id 를 가리키지 않게 한다.
          aria-controls={open ? listId : undefined}
          // 닫힌 트리거에서 ↑↓ 로도 연다 — Select 와 같은 키보드 진입
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
            }
          }}
          className={cn(
            'border-input focus-visible:border-ring focus-visible:ring-ring dark:bg-input/30 dark:hover:bg-input/50 flex h-9 w-fit items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50',
            className,
          )}
        >
          {/* title·data-slot 은 Select 의 SelectValue 와 같게 둔다 — 긴 라벨이 잘릴 때 전체 라벨을 보이고 기존 선택자와 호환 */}
          <span
            data-slot="select-value"
            title={title}
            className={cn('line-clamp-1', !selected && 'text-muted-foreground')}
          >
            {selected?.label ?? placeholder}
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-80 w-auto min-w-(--radix-popover-trigger-width) overflow-y-auto p-1"
        // Radix 기본 role=dialog 는 이름이 없어 스크린리더에 빈 대화상자로 읽힌다 — 의미는 안쪽 listbox 가 갖는다
        role="presentation"
        onOpenAutoFocus={focusInitial}
      >
        <div id={listId} ref={listRef} role="listbox" aria-label={ariaLabel} onKeyDown={onKeyDown}>
          {segments.map((seg, si) => {
            const items = seg.items.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  // 탭 정지는 한 칸만 둔다(고른 항목, 없으면 첫 항목) — 이동은 화살표 키, Tab 은 위 키 핸들러가 닫는다
                  tabIndex={opt.value === tabStopValue ? 0 : -1}
                  onClick={() => {
                    // 같은 값을 다시 누르면 값이 안 바뀌므로 알리지 않는다 — Radix Select 와 같게(알리면 쪽이 1쪽으로 돌아간다). 닫기는 늘 한다
                    if (opt.value !== value) onValueChange(opt.value);
                    setOpen(false);
                  }}
                  className="focus:bg-accent focus:text-accent-foreground hover:bg-accent relative flex w-full cursor-default items-center rounded-sm py-1.5 pr-8 pl-2 text-left text-sm outline-hidden select-none"
                >
                  {opt.label}
                  {isSelected && <Check className="absolute right-2 size-4" aria-hidden />}
                </button>
              );
            });
            // 그룹이 있으면 role=group + 제목(aria-labelledby)으로 묶어 Select 의 SelectGroup 과 같은 의미를 준다
            if (seg.group === undefined) return <div key={si} role="presentation">{items}</div>;
            const labelId = `${idBase}-g${si}`;
            return (
              <div key={si} role="group" aria-labelledby={labelId}>
                <div id={labelId} className="text-muted-foreground px-2 py-1.5 text-xs">
                  {seg.group}
                </div>
                {items}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
