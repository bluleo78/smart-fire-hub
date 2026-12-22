/// <reference lib="webworker" />
import { computeEulerLayout } from './eulerLayoutCompute';
import { computeGroupedLayout } from './groupedLayoutCompute';
import type { WorkerRequest, WorkerResponse } from './layoutWorkerProtocol';

// 메인 스레드에서 {id, kind, req} 를 받아 배치를 계산하고 같은 id 로 결과를 돌려준다(규약은 layoutWorkerProtocol.ts).
// kind 가 'grouped' 면 타입 묶기 fcose, 'euler' 면 평탄 euler.
// 왜: 요청 번호로 응답을 구분해 낡은 결과를 클라이언트가 버릴 수 있게 한다. 예외는 error 문자열로 알려 동기 배치로 대체하게 한다.
self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  let reply: WorkerResponse;
  try {
    reply = { id: msg.id, result: msg.kind === 'grouped' ? computeGroupedLayout(msg.req) : computeEulerLayout(msg.req) };
  } catch (e) {
    reply = { id: msg.id, error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(reply);
};
