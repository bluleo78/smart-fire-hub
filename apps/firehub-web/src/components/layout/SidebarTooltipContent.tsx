import type { ComponentProps } from 'react';

import { TooltipContent } from '../ui/tooltip';
import { markSidebarTooltipEscape } from './sidebar-tooltip-escape';

/**
 * 사이드바(모바일 서랍) 안의 툴팁 — 오른쪽에 띄우고, 자기가 쓴 Escape 를 표시해 서랍도 그 누름에 닫히게 한다(WD-1736).
 * 사이드바 안에서는 TooltipContent 대신 이것을 쓴다(표시하지 않으면 접힌 서랍이 Escape 두 번에 닫힌다).
 */
export function SidebarTooltipContent(props: ComponentProps<typeof TooltipContent>) {
  return <TooltipContent side="right" sideOffset={8} onEscapeKeyDown={markSidebarTooltipEscape} {...props} />;
}
