import type { EulerLayoutRequest, EulerLayoutResult } from './eulerLayoutCompute';
import type { GroupedLayoutRequest, GroupedLayoutResult } from './groupedLayoutCompute';

/**
 * (WD-1698) 배치 워커 메시지 규약 — 클라이언트(eulerLayoutClient)와 워커(eulerLayout.worker)가 이 한 곳의 정의를 쓴다.
 * 배치 종류(kind)마다 요청·결과 모양을 둔다. 둘은 같이 배포되므로 하위 호환 없이 kind 를 늘 보낸다.
 */
export type LayoutKinds = {
  euler: { req: EulerLayoutRequest; result: EulerLayoutResult };
  grouped: { req: GroupedLayoutRequest; result: GroupedLayoutResult };
};
export type LayoutKind = keyof LayoutKinds;

/** 요청 본문 — kind 와 그 kind 의 req 가 짝을 이루는 구별 합집합. */
export type WorkerRequestBody = { [K in LayoutKind]: { kind: K; req: LayoutKinds[K]['req'] } }[LayoutKind];
/** 메인 → 워커 메시지 — 응답을 짝짓는 요청 번호를 붙인다. */
export type WorkerRequest = WorkerRequestBody & { id: number };
/** 워커가 돌려주는 결과(종류별 결과의 합집합). */
export type WorkerResult = LayoutKinds[LayoutKind]['result'];
/** 워커 → 메인 메시지 — 같은 id 로 결과 또는 오류 문자열을 돌려준다. */
export type WorkerResponse = { id: number; result?: WorkerResult; error?: string };
