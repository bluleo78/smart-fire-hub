import type { Page } from '@playwright/test';

/** 바깥에서 풀 때까지 기다리게 하는 문 */
export function createGate() {
  let release: () => void = () => {};
  const opened = new Promise<void>((resolve) => { release = resolve; });
  return { opened, release };
}

/**
 * 상태를 바꾸는 POST 와 그 뒤 재조회 GET 을 상태를 들고 흉내 낸다 (WD-1975).
 * POST 가 204 면 다음 GET 이 바뀐 값을 준다. 처리 중·재조회 중의 초점과 연타를 볼 수 있게 POST·GET 을 각각 붙잡을 수 있다.
 */
export async function mockStatusToggle<T>(
  page: Page,
  options: {
    /** 재조회 GET 의 경로 */
    getPath: string;
    /** 상태를 바꾸는 POST 경로 — 마지막 조각이 동작 이름(activate 등)이다 */
    actionPath: RegExp;
    initial: T;
    /** 동작이 성공한 뒤의 값 */
    apply: (current: T, action: string) => T;
    /** GET 응답 본문 */
    toBody: (current: T) => unknown;
  },
) {
  let current = options.initial;
  let postStatus = 204;
  let getStatus = 200;
  let postGate: Promise<void> | null = null;
  let getGate: Promise<void> | null = null;
  let heldGets = 0;
  const posts: string[] = [];

  await page.route(
    (url) => url.pathname === options.getPath,
    async (route) => {
      if (getGate) {
        heldGets += 1;
        await getGate;
      }
      if (getStatus !== 200) {
        await route.fulfill({ status: getStatus, json: { status: getStatus, error: 'Error' } });
        return;
      }
      await route.fulfill({ json: options.toBody(current) });
    },
  );
  await page.route(
    (url) => options.actionPath.test(url.pathname),
    async (route) => {
      const action = new URL(route.request().url()).pathname.split('/').at(-1)!;
      posts.push(action);
      await postGate;
      if (postStatus !== 204) {
        await route.fulfill({ status: postStatus, json: { status: postStatus, error: 'Internal Server Error' } });
        return;
      }
      current = options.apply(current, action);
      await route.fulfill({ status: 204 });
    },
  );

  return {
    /** 받은 POST 의 동작 이름을 순서대로 */
    posts,
    /** 붙잡힌 GET 수 */
    heldGets: () => heldGets,
    setPostStatus: (status: number) => {
      postStatus = status;
    },
    /** 지금부터 GET 이 줄 상태 코드 — 200 이 아니면 실패 응답을 준다 */
    setGetStatus: (status: number) => {
      getStatus = status;
    },
    /** 지금부터 POST 응답을 붙잡는다. 돌려준 함수를 부르면 풀린다 */
    holdPost: () => {
      const gate = createGate();
      postGate = gate.opened;
      return gate.release;
    },
    /** 지금부터 GET 응답을 붙잡는다. 돌려준 함수를 부르면 풀린다 */
    holdGet: () => {
      const gate = createGate();
      getGate = gate.opened;
      return gate.release;
    },
  };
}
