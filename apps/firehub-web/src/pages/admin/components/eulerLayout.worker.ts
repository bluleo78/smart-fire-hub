/// <reference lib="webworker" />
import { computeEulerLayout, type EulerLayoutRequest } from './eulerLayoutCompute';

// 메인 스레드에서 {id, req} 를 받아 배치를 계산하고 같은 id 로 결과를 돌려준다.
// 왜: 요청 번호로 응답을 구분해 낡은 결과를 클라이언트가 버릴 수 있게 한다. 예외는 error 문자열로 알려 동기 배치로 대체하게 한다.
self.onmessage = (ev: MessageEvent<{ id: number; req: EulerLayoutRequest }>) => {
  const { id, req } = ev.data;
  try {
    self.postMessage({ id, result: computeEulerLayout(req) });
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
