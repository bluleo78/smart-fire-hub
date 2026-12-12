/**
 * 캔버스(Cytoscape) 가짜 모듈(WD-1435 Task 3) — happy-dom 에는 캔버스가 없어 실제 cytoscape 를 올릴 수 없다.
 * 어떤 호출에도 자기 자신을 돌려주는 Proxy 로 대체해, 화면 시험이 캔버스가 아닌 <b>DOM</b>(문구·필터 패널·대체 노드 목록·
 * data-node-count 속성 등)만 보게 한다. 캔버스 안 좌표·선택·드래그는 E2E 가 맡는다.
 *
 * vi.mock 은 파일 맨 위로 끌어올려지므로 시험 파일에서 이렇게 쓴다(동적 import 로 이 파일을 불러온다).
 *   vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
 *   vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
 *   (cytoscape-expand-collapse·cytoscape-fcose 도 같게)
 */
// 원시값 변환(`${cy.zoom()}`·`cy.width() * 2`)이 TypeError 로 시험을 깨지 않게 Symbol.toPrimitive·valueOf 는 0, toString 은 '' 를 낸다.
// then 은 undefined — 가짜가 Promise 처럼 await 되지 않게 한다.
const toZero = () => 0;
const toEmpty = () => '';
const fake: unknown = new Proxy(function () {}, {
  get: (_t, prop) => {
    if (prop === 'length') return 0;
    if (prop === 'then') return undefined;
    if (prop === Symbol.toPrimitive || prop === 'valueOf') return toZero;
    if (prop === 'toString') return toEmpty;
    return fake;
  },
  apply: () => fake,
});

/** `cytoscape` 본체 대체 — 호출하면 가짜 인스턴스, `use` 는 아무것도 안 한다. */
export const cytoscapeFakeModule = { default: Object.assign(() => fake, { use: () => {} }) };

/** 레이아웃·확장 플러그인 대체 — `cytoscape.use(plugin)` 에 넘겨질 빈 값. */
export const pluginFakeModule = { default: {} };
