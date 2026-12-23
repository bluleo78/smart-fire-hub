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
 * 자동 이동을 이미 판정한 도구 호출(input 객체).
 * 응답이 확정되면 스트리밍 버블이 확정 버블로 바뀌며 위젯이 다시 마운트되는데, 표시를 인스턴스에 두면 초기화되어
 * 사용자가 「취소」한 이동이 다음 스트리밍 때 되살아난다 (WD-1776). input 은 턴·응답 확정 뒤에도 같은 객체다.
 */
const consumedInputs = new WeakSet<object>();

/** 페이지 이동 위젯 — 스트리밍 중에만 자동 이동, 히스토리 로드 시에는 클릭으로만 이동 */
export default function NavigateToWidget({ input, onNavigate }: WidgetProps<NavigateToInput>) {
  const { type, id, label } = input;
  const route = NAVIGABLE_ROUTES.find(r => r.type === type);
  const path = resolveNavigationPath(type, id);
  const { isStreaming } = useAI();

  useEffect(() => {
    if (!path || !onNavigate || consumedInputs.has(input)) return;
    // 처음 본 호출은 이동 여부와 관계없이 처리한 것으로 남긴다 — 히스토리 위젯이 다음 메시지 때 이동하지 않는다.
    consumedInputs.add(input);
    if (isStreaming) onNavigate(path);
  }, [input, path, onNavigate, isStreaming]);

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
