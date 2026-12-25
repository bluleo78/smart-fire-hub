/**
 * 목록 행 렌더 계수기 — 행 재렌더 시험(*.rerender.test.tsx)이 vi.hoisted 안에서 동적 import 해 만든다.
 * 왜 dataTest.test-helpers 에 두지 않나: 그 모듈은 화면(DatasetListPage 등)을 import 해서, vi.mock 하는 행 모듈을
 * 계수기가 생기기 전에 끌어와 순환이 된다. 그래서 import 가 없는 작은 파일로 둔다.
 */
export function createRowRenderCounter() {
  const state = {
    /** 행 id 별 실제 행 렌더 횟수 */
    byId: {} as Record<number, number>,
    total: 0,
    /** 렌더 한 번을 센다 — 컴포넌트 안에서 바깥 변수를 직접 고치지 않게 함수로 감싼다 */
    record(id: number) {
      state.byId[id] = (state.byId[id] ?? 0) + 1;
      state.total += 1;
    },
    /** 지금까지의 행별 렌더 횟수 사본 — 전·후를 비교하려고 복사한다 */
    snapshot() {
      return { byId: { ...state.byId }, total: state.total };
    },
    /** 다음 시험을 위해 0 으로 되돌린다 */
    reset() {
      state.byId = {};
      state.total = 0;
    },
  };
  return state;
}

export type RowRenderCounter = ReturnType<typeof createRowRenderCounter>;
