import { ExternalLink } from 'lucide-react';
import { useEffect } from 'react';

import { useAI } from '../AIProvider';
import { NAVIGABLE_ROUTES, resolveNavigationPath } from './routes';
import type { WidgetProps } from './types';

interface NavigateToInput {
  type: string;
  id?: number;
  label: string;
}

/**
 * 페이지 이동 위젯 — 이번 답변에서 온 호출만 한 번 저절로 이동하고, 지난 대화의 것은 눌러야 이동한다.
 *
 * 「답변 중에 처음 그려짐」만으로는 새 호출을 가릴 수 없다 — 지난 대화의 위젯도 답변 중에 처음 마운트될 수 있다 (WD-1788).
 * 그래서 SSE 로 받은 input 객체의 자동 이동 권한을 꺼냈을 때만 이동한다. 권한은 꺼내면 사라지므로
 * 응답 확정 등으로 다시 마운트돼도 사용자가 「취소」한 이동이 되살아나지 않는다 (WD-1776).
 *
 * 답변이 위젯보다 먼저 끝나도 권한이 있으면 이동한다. 권한을 버리는 때는 useAIChat 의 discardAutoNavigate·
 * discardAutoNavigateAfterReply 를 본다 (WD-1809).
 */
export default function NavigateToWidget({ input, onNavigate }: WidgetProps<NavigateToInput>) {
  const { type, id, label } = input;
  const route = NAVIGABLE_ROUTES.find(r => r.type === type);
  const path = resolveNavigationPath(type, id);
  const { claimAutoNavigate } = useAI();

  useEffect(() => {
    // 권한이 없으면 지난 호출이거나, 이미 처리했거나, 권한이 버려진 호출이다. 답변을 받는 중인지는 보지 않는다 (WD-1809)
    if (!path || !onNavigate) return;
    if (claimAutoNavigate(input)) onNavigate(path);
  }, [input, path, onNavigate, claimAutoNavigate]);

  if (!path) return null;

  return (
    <div className="my-1 flex items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
      <span>{route?.icon || '🔗'}</span>
      <span className="text-muted-foreground">
        {route?.label || type}
      </span>
      <button
        onClick={() => onNavigate?.(path)}
        className="flex items-center gap-1 font-medium text-primary hover:underline"
      >
        {label}
        <ExternalLink className="h-3 w-3" />
      </button>
      <span className="text-xs text-muted-foreground">페이지로 이동</span>
    </div>
  );
}
