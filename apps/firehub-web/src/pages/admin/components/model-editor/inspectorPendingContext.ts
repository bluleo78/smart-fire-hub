import { createContext } from 'react';

/**
 * 인스펙터가 아직 이전 선택을 보이는 중인가(WD-1742) — OntologyPage 의 inspectorPending 을 그대로 내린다.
 * props 로 내리면 memo 로 감싼 인스펙터 본문(ModelInspectorContent)이 선택 클릭의 긴급 렌더에서 다시 그려진다(WD-1355).
 * context 로 두면 이 값을 읽는 폼만 다시 그려진다(속성 행은 memo 라 그대로다).
 */
export const InspectorPendingContext = createContext(false);
