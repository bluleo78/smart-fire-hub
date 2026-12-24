// 표 투영 의존성의 진행 알림(WD-1833 리뷰 후속) — Neo4j 세션은 목. 맞추기 묶음·후보 조회가 진행을 알리고, 취소면 뒤 쓰기를 막는다.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./neo4j-client.js', () => ({ getSession: vi.fn(), bootstrapConstraints: vi.fn() }));

import { getSession } from './neo4j-client.js';
import { RECONCILE_BATCH } from './entity-type-nodes.js';
import { RELATION_RECONCILE_BATCH } from './relation-reconcile.js';
import { tableProjectionDeps } from './table-projection-deps.js';
import { CORE_ONTOLOGY, entityTypeId, type Ontology } from './ontology.js';
import { entityKey } from './resolver.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 5 as VerifiedOntologyId;
// 관계 id 가 있어야 간선 맞추기가 지운다(id 를 믿을 수 없는 온톨로지면 건너뛴다).
const current: Ontology = {
  ...CORE_ONTOLOGY,
  relations: CORE_ONTOLOGY.relations.map((r, i) => ({ ...r, id: i + 1 })),
};
const keys = Array.from({ length: RECONCILE_BATCH + 1 }, (_, i) =>
  entityKey(entityTypeId(current, 'Incident'), `n${i}`),
);
// 정의가 없는 관계 id — 간선 삭제 대상.
const edges = Array.from({ length: RELATION_RECONCILE_BATCH + 1 }, (_, i) => ({
  subjectKey: `s${i}`,
  type: 'X',
  objectKey: `o${i}`,
  relationId: 999,
}));

let queries: number;
beforeEach(() => {
  queries = 0;
  const run = vi.fn(async (cypher: string) => {
    queries += 1;
    return { records: /AS (deleted|renamed)|count\(/.test(cypher) ? [{ get: () => 1 }] : [] };
  });
  vi.mocked(getSession).mockReturnValue({
    run,
    executeWrite: (work: (tx: unknown) => unknown) => work({ run }),
    close: vi.fn(),
  } as unknown as ReturnType<typeof getSession>);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function setup() {
  const state = { cancelled: false, progress: 0 };
  const assertActive = () => {
    if (state.cancelled) throw new Error('취소');
  };
  const deps = tableProjectionDeps(
    OID,
    7,
    {
      fetchRows: vi.fn(),
      refetchOntology: vi.fn(async () => current),
      readMapping: vi.fn(),
    },
    {
      assertActive,
      beforeDelete: assertActive,
      progressed: () => {
        state.progress += 1;
      },
    },
  );
  return { state, deps };
}

describe('tableProjectionDeps 진행 알림', () => {
  it('노드·간선 맞추기의 묶음마다 진행을 알린다', async () => {
    const { state, deps } = setup();
    await deps.reconcile.reconcile(keys, current);
    expect(state.progress).toBe(2);
    await deps.reconcile.reconcileEdges!(edges, current);
    expect(state.progress).toBe(4);
  });

  it('맞추기 묶음 사이에 취소되면 다음 묶음도, 뒤의 간선 맞추기도 그래프에 쓰지 않는다', async () => {
    const { state, deps } = setup();
    state.cancelled = true;
    // 첫 묶음 전 확인에서 막힌다 — 이미 취소된 실행.
    await expect(deps.reconcile.reconcileEdges!(edges, current)).rejects.toThrow('취소');
    await expect(deps.reconcile.reconcile(keys, current)).rejects.toThrow('취소');
    expect(queries).toBe(0);

    state.cancelled = false;
    const progressing = setup();
    const assertOnce = progressing.state;
    Object.defineProperty(assertOnce, 'progress', {
      set() {
        assertOnce.cancelled = true;
      },
      get: () => 0,
    });
    expect(await progressing.deps.reconcile.reconcile(keys, current)).toMatchObject({
      failed: true,
    });
    expect(queries).toBe(1);
    await expect(progressing.deps.reconcile.reconcileEdges!(edges, current)).rejects.toThrow(
      '취소',
    );
    expect(queries).toBe(1);
  });

  // 옛 이름이 없는 흔한 경우에는 다 채운 노드를 다시 묻지 않는다(노드·간선 조회 둘뿐).
  it('다 채운 노드만 있고 옛 이름이 없으면 속성 조회를 하지 않는다', async () => {
    const { deps } = setup();
    await deps.cleanup.findStale(
      { nodeKeys: new Set(), edgeIds: new Set() },
      [{ key: keys[0], names: [] }],
      new Map(),
    );
    expect(queries).toBe(2);
  });

  // 정정값 이름 옮기기(WD-1912)도 같은 확인·진행 알림을 탄다.
  it('정정값 옮기기는 묶음마다 진행을 알리고, 취소됐으면 그래프를 읽지도 않는다', async () => {
    // 속성 이름이 '옛이름' 에서 '새이름' 으로 바뀐 정정 노드 하나를 돌려주는 세션.
    const values: Record<string, unknown> = {
      key: keys[0], type: 'Cause', corrected: ['옛이름'], refs: ['1:옛이름'], sources: [], entries: [['옛이름', 'v']],
    };
    const run = vi.fn(async () => ({ records: [{ get: (name: string) => values[name] }] }));
    vi.mocked(getSession).mockReturnValue({
      run, executeWrite: (work: (tx: unknown) => unknown) => work({ run }), close: vi.fn(),
    } as unknown as ReturnType<typeof getSession>);
    const renamed: Ontology = {
      ...CORE_ONTOLOGY,
      entities: CORE_ONTOLOGY.entities.map((e) => ({
        ...e, properties: [{ id: 1, name: '새이름', description: '', dataType: 'text' as const }],
      })),
    };
    const { state, deps } = setup();
    await deps.moveRenamedCorrections(renamed);
    // 후보 조회, 락 잡고 다시 읽기, 쓰기
    expect(run).toHaveBeenCalledTimes(3);
    expect(state.progress).toBe(1);

    state.cancelled = true;
    await expect(deps.moveRenamedCorrections(renamed)).rejects.toThrow('취소');
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('후보를 찾는 노드 조회·간선 조회 뒤에도 진행을 알린다', async () => {
    const { state, deps } = setup();
    await deps.cleanup.findStale({ nodeKeys: new Set(), edgeIds: new Set() }, [], new Map());
    expect(state.progress).toBe(2);
  });
});
