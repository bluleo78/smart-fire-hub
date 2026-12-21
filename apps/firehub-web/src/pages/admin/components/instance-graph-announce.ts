// (WD-1682) 그래프 탐색 결과 안내의 «마지막 판정값» 보관 모듈 — InstanceGraph 의 안내 effect 가
// «값이 바뀔 때만 안내한다»고 판정하는 기준(마지막 낭독 키 + 그 시점의 graph 참조)을 여기서 관리한다.
//
// [왜 컴포넌트 로컬 ref 가 아니라 모듈 스코프인가] OntologyPage 는 온톨로지 전환 시 새 쿼리 키가
// 캐시(staleTime)에 없으면 로딩 중 <InstanceGraph> 를 unmount 했다가 새 그래프와 함께 재마운트 한다
// (OntologyPage.renderInstanceTab). 로컬 ref 는 재마운트마다 리셋되어 첫 effect 가 «마운트 첫 실행»
// 스킵에 걸리고, 완전히 다른 그래프가 도착해도 아무 안내도 없다 — 반면 캐시에 남아 재마운트 없이 이어지는
// warm 전환은 안내되는 «캐시 유무로 동작이 갈리는» 미기록 미충족이 된다. 판정값이 재마운트를 넘어 이어지면
// mount 스킵은 «이력 없는 첫 진입»과 «같은 키·같은 graph 재실행»(StrictMode 이중 실행·net zero)으로만 남고,
// 스펙의 발동 범위(«그래프 데이터가 바뀌어 — 온톨로지 전환 등 — 안내»)가 cold 전환에서도 충족된다.
//
// [동시에 두 InstanceGraph 가 뜨는 곳이 없는가] 없다 — InstanceGraph 는 OntologyPage 의 그래프 탐색 탭
// 본문 한 곳에서만 렌더되고 탭은 서로 배타적이며, 직접 렌더하는 InstanceGraph.test 는 별도 vitest 파일
// (파일마다 모듈 격리)이라 이 상태를 공유하지 않는다. 그래서 모듈 스코프를 써도 두 인스턴스가 판정값을
// 서로 침범하지 않는다.
//
// [왜 컴포넌트 파일(.tsx)이 아닌가] react-refresh/only-export-components 는 컴포넌트가 아닌 export 가
// 섞이면 fast refresh 가 깨진다고 경고한다 — type-filter-panel-root.ts·instance-graph-stylesheet.ts 와
// 같은 방식으로 별도 모듈에 둔다.

import type { GraphData } from '@/types/ontology';

/** 마지막으로 실제로 판정·기록한 안내 키와 그 시점의 graph 참조 — «바뀌었나» 비교의 양쪽 값 */
export type AnnounceJudgement = { key: string; graph: GraphData };

// 모듈 스코프의 마지막 판정값 — 재마운트에도 없어지지 않는다(위 «왜» 참고). null 은 «판정 이력 없음».
let lastJudgement: AnnounceJudgement | null = null;

/** 마지막 판정값 읽기 — 안내 effect 는 이 값과 자기 키·graph 를 비교해 갱신 여부를 판정한다 */
export const readLastJudgement = (): AnnounceJudgement | null => lastJudgement;

/** 판정값 기록 — 이력 없는 첫 마운트(안내 없이 이력만 남길 때)와 디바운스 낭독이 실제로 일어날 때만 부른다 */
export const rememberJudgement = (judgement: AnnounceJudgement): void => {
  lastJudgement = judgement;
};

/**
 * 판정 이력 초기화 — 테스트 격리용 헬퍼.
 * 같은 vitest 파일 안에서는 모듈이 공유되어 앞 시트가 남긴 판정값이 뒤 시트의 «판정 이력 없는 첫 마운트»
 * 조건(마운트 직후 안내 없음)을 오염시킨다. 파일마다 모듈은 격리되므로 파일 사이 오염은 없고,
 * announce 시트(ontology-explore-result-announce.test.tsx)가 beforeEach 로 이 값을 비워 시트마다
 * 「앱 첫 진입」과 같은 출발선에서 시작한다.
 */
export const resetJudgementForTest = (): void => {
  lastJudgement = null;
};
