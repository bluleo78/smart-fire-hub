import type { AIMode } from '../../types/ai';

/**
 * 앱 안에서 화면을 옮긴 뒤, AI 가 그 화면을 가리고 있으면 비킨다(WD-1841·WD-1874).
 * AI 가 닫혀 있으면 가리는 것이 없어 저장해 둔 모드를 건드리지 않는다. 전체 화면·네이티브는 사이드로 바꾸고,
 * 좁은 화면(1024px 미만)은 사이드도 본문을 덮으므로 AI 를 닫는다. 닫았으면 true 를 돌려준다(WD-1875).
 */
export function revealPageBehindAI(ai: {
  isOpen: boolean;
  mode: AIMode;
  isDesktop: boolean;
  setMode: (mode: AIMode) => void;
  closeAI: () => void;
}): boolean {
  if (!ai.isOpen) return false;
  if (ai.mode === 'fullscreen' || ai.mode === 'native') ai.setMode('side');
  if (ai.isDesktop) return false;
  ai.closeAI();
  return true;
}
