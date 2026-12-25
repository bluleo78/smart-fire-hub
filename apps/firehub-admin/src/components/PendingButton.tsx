import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';
import { ARIA_DISABLED_CLASS } from '@/lib/ariaDisabled';
import { preventEnterRepeat } from '@/lib/key-repeat';
import { cn } from '@/lib/utils';

/**
 * 처리 중에 키보드 초점을 지킨 채 막는 버튼 (WD-1975).
 * disabled 는 초점을 body 로 떨어뜨리므로 aria-disabled 와 클릭 가드로 막는다. 초점이 남으면 길게 누른 Enter 가 처리가 끝날 때마다
 * 다시 눌리므로 반복 입력도 막는다. 넷 중 하나를 빠뜨리지 않게 한곳에 둔다.
 */
export function PendingButton({
  pending,
  onClick,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'aria-disabled' | 'onKeyDown'> & {
  /** 처리 중이라 누름을 받지 않는지 */
  pending: boolean;
}) {
  return (
    <Button
      {...props}
      className={cn(ARIA_DISABLED_CLASS, className)}
      aria-disabled={pending || undefined}
      onKeyDown={preventEnterRepeat}
      onClick={(event) => {
        if (!pending) onClick?.(event);
      }}
    />
  );
}
