import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';

import { RadioGroup } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';

interface SegmentedRadioGroupProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  options: ReadonlyArray<{ value: V; label: string }>;
  'aria-label': string;
  className?: string;
}

/**
 * 분할 버튼 모양의 라디오 그룹 (WD-1580).
 *
 * 무엇을: 공용 래퍼 RadioGroup(Root)과 Radix 원시 Item 으로 role="radiogroup"/"radio"·aria-checked·방향키 이동을
 *         그대로 얻고, 모양만 분할 버튼(세그먼트 컨트롤)으로 보여 준다. Root 를 원시 요소로 되돌리면
 *         화살표 짧은 누름 선택 보정(WD-1632)이 빠진다(WD-1633).
 * 왜: 데이터셋 만들기 폼에서 저장 방식·출처를 선택 창 없이 그 자리에서 바꾸게 하기 위해.
 *     좁은 폭에서 꽉 채우기(w-full)는 호출부 className 으로 정한다.
 */
export function SegmentedRadioGroup<V extends string>({
  value,
  onValueChange,
  options,
  className,
  'aria-label': ariaLabel,
}: SegmentedRadioGroupProps<V>) {
  return (
    // 래퍼 기본 `grid gap-2` 를 inline-flex·gap-0 으로 덮어 세그먼트 모양을 유지한다(WD-1633).
    <RadioGroup
      aria-label={ariaLabel}
      value={value}
      onValueChange={(v) => onValueChange(v as V)}
      orientation="horizontal"
      loop
      className={cn('inline-flex gap-0 rounded-md border bg-muted p-0.5', className)}
    >
      {options.map((opt) => (
        <RadioGroupPrimitive.Item
          key={opt.value}
          value={opt.value}
          className={cn(
            'flex-1 h-8 px-3 rounded-sm text-sm whitespace-nowrap text-muted-foreground transition-colors outline-none',
            'data-[state=checked]:bg-background data-[state=checked]:shadow-xs data-[state=checked]:font-medium data-[state=checked]:text-foreground',
            'focus-visible:ring-ring focus-visible:ring-[3px] focus-visible:border-ring',
          )}
        >
          {opt.label}
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroup>
  );
}
