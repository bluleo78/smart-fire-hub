// table-cleanup.test.ts — 정리 모듈의 순수 함수와, 지우기 전에 노드를 붙잡는 순서(그래프는 모킹 — 실동작은 *.integration.test.ts).
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 트랜잭션 안의 질의와 밖의 질의를 갈라 본다 — 잠금 질의는 반드시 지우기와 같은 트랜잭션이어야 한다.
const txRun = vi.fn();
const sessionRun = vi.fn();
const executeWrite = vi.fn((work: (tx: unknown) => unknown) => work({ run: txRun }));
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({
  run: sessionRun, executeWrite, close: vi.fn().mockResolvedValue(undefined),
}) }));

import { LOCK_AND_READ } from './property-cleanup.js';
import { ontologyIdsFromSystem } from './ontology-source.js';
import { edgeIdsOf, removeStale } from './table-cleanup.js';

describe('edgeIdsOf', () => {
  it('relationId 가 없으면 「주어|타입|목적어」 하나다', () => {
    expect(edgeIdsOf({ subjectKey: '1:a', type: '원인', objectKey: '2:b' })).toEqual(['1:a|원인|2:b']);
  });

  it('relationId 가 있으면 타입 이름이 바뀌어도 같은 간선으로 볼 이름을 더한다', () => {
    expect(edgeIdsOf({ subjectKey: '1:a', type: '원인', objectKey: '2:b', relationId: 5 }))
      .toEqual(['1:a|원인|2:b', '1:a|#5|2:b']);
  });
});

describe('removeStale 의 노드 붙잡기(WD-2041)', () => {
  const [ontologyId] = ontologyIdsFromSystem([1]);
  const staleOf = (...keys: string[]) => ({ nodes: keys.map((key) => ({ key, revision: '' })), edges: [], properties: [] });
  const record = (values: Record<string, unknown>) => ({ get: (name: string) => values[name] });
  // 잠근 뒤 읽히는 노드 속성 — 없는 key 는 락을 기다리는 사이 지워진 노드라 null 로 돌아온다.
  let nodes: Record<string, Record<string, unknown>>;
  // 트랜잭션 안에서 돈 질의를 순서대로 — 잠금 질의인지와 받은 key 목록.
  const steps = () => txRun.mock.calls.map(([cypher, params]) => cypher === LOCK_AND_READ
    ? { lock: params.keys } : { remove: params.items.map((item: { key: string }) => item.key) });

  beforeEach(() => {
    vi.clearAllMocks();
    nodes = {};
    txRun.mockImplementation(async (cypher: string, params: { keys: string[]; items: unknown[] }) => ({
      records: cypher === LOCK_AND_READ
        ? params.keys.map((key) => record({ key: nodes[key] ? key : null, type: 'Site', props: nodes[key] ?? null }))
        : [record({ deleted: params.items.length, detached: 0, kept: 0, changed: 0 })],
    }));
  });

  it('같은 트랜잭션에서 key 순으로 먼저 잠그고, 가릴 수 없는 노드는 지울 목록에서 빼 nodesHeld 로 센다', async () => {
    nodes = {
      a: { sourceDatasetIds: [42] },
      held: { sourceDatasetIds: [42, 50], aliases: ['지운 표의 이름'] },
      b: { sourceDatasetIds: [42, 50] },
    };

    const counts = await removeStale(ontologyId, 42, staleOf('held', 'b', 'gone', 'a'), undefined, undefined, []);

    expect(steps()).toEqual([{ lock: ['a', 'b', 'gone', 'held'] }, { remove: ['b', 'gone', 'a'] }]);
    expect(executeWrite).toHaveBeenCalledTimes(1);
    expect(sessionRun).not.toHaveBeenCalled();
    expect(counts).toMatchObject({ nodesDeleted: 3, nodesHeld: 1 });
  });

  it('남은 출처가 함께 지운 데이터셋뿐이면 붙잡지 않고, 붙잡은 것이 없으면 nodesHeld 를 싣지 않는다', async () => {
    nodes = { shared: { sourceDatasetIds: [42, 43], aliases: ['이름'] } };

    const counts = await removeStale(ontologyId, 42, staleOf('shared'), undefined, undefined, [43]);

    expect(steps()).toEqual([{ lock: ['shared'] }, { remove: ['shared'] }]);
    expect(counts).not.toHaveProperty('nodesHeld');
  });

  it('묶음마다 제 트랜잭션에서 잠그고, 붙잡은 수를 더한다', async () => {
    const heldNode = { sourceDatasetIds: [42, 50], aliases: ['이름'] };
    nodes = { a: heldNode, b: heldNode };

    const counts = await removeStale(ontologyId, 42, staleOf('a', 'b'), 1, undefined, []);

    expect(steps()).toEqual([{ lock: ['a'] }, { remove: [] }, { lock: ['b'] }, { remove: [] }]);
    expect(executeWrite).toHaveBeenCalledTimes(2);
    expect(counts.nodesHeld).toBe(2);
  });

  it('데이터셋 삭제가 아닌 정리(함께 지운 목록 없음)는 잠금 질의도 붙잡기도 하지 않는다', async () => {
    nodes = { a: { sourceDatasetIds: [42, 50], aliases: ['이름'] } };

    const counts = await removeStale(ontologyId, 42, staleOf('a'));

    expect(steps()).toEqual([{ remove: ['a'] }]);
    expect(counts).not.toHaveProperty('nodesHeld');
  });
});
