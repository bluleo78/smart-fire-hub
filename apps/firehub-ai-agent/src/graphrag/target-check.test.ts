// target-check 단위 테스트 — Neo4j 세션을 모킹해 존재 확인·묶음 동작을 검증한다.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { VerifiedOntologyId } from './verified-ontology-id.js';
import type { Ontology } from './ontology.js';

const runMock = vi.fn();
const closeMock = vi.fn().mockResolvedValue(undefined);
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({ run: runMock, close: closeMock }) }));

import { checkTargets } from './target-check.js';
import { OntologyNotBoundError } from './ontology-source.js';

const ont = (id: number, ...types: string[]): { ontology: Ontology; ontologyId: VerifiedOntologyId } => ({
  ontology: { domain: 'd', schemaVersion: 1, entities: types.map((t, i) => ({ id: id * 10 + i + 1, type: t })) as never, relations: [] },
  ontologyId: id as VerifiedOntologyId,
});

// run 이 주어진 노드(키 → 타입 스탬프) 중 요청에 있는 것만, 칸 이름(key·type)을 구분해 돌려주게 한다.
function graphNodes(types: Record<string, string | null>) {
  runMock.mockImplementation(async (_c: string, p: { keys?: string[] }) => ({
    // 병합 표 질의에는 keys 가 없다 — 병합 기록이 없는 그래프로 답한다.
    records: (p.keys ?? []).filter((k) => k in types).map((k) => ({ get: (col: string) => (col === 'key' ? k : types[k]) })),
  }));
}
// 노드 존재만 보는 시험용 — 타입 스탬프는 비워 둔다.
function existingKeys(...present: string[]) {
  graphNodes(Object.fromEntries(present.map((k) => [k, null])));
}

describe('checkTargets', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('keys 중 그래프에 없는 키를 missingKeys 로 돌려준다', async () => {
    existingKeys('1:a');
    const resolve = vi.fn().mockResolvedValue(ont(1, 'T'));
    const r = await checkTargets([{ ref: 'r1', datasetId: 5, keys: ['1:a', '1:b'] }], resolve);
    expect(r).toEqual([{ ref: 'r1', missingKeys: ['1:b'], missingNames: [], missingTypes: [] }]);
  });

  it('온톨로지에 없는 타입은 missingTypes 로 보고하고 이름은 확인하지 않는다', async () => {
    existingKeys();
    const resolve = vi.fn().mockResolvedValue(ont(1, 'T'));
    const r = await checkTargets([{ ref: 'r', datasetId: 5, typedNames: [{ entityType: 'Ghost', name: 'x' }] }], resolve);
    expect(r[0]).toEqual({ ref: 'r', missingKeys: [], missingNames: [], missingTypes: ['Ghost'] });
    expect(runMock).not.toHaveBeenCalled();
  });

  it('이름 노드가 없으면 missingNames 로 돌려준다', async () => {
    existingKeys();
    const resolve = vi.fn().mockResolvedValue(ont(1, 'T'));
    const r = await checkTargets([{ ref: 'r', datasetId: 5, typedNames: [{ entityType: 'T', name: '가평 물류창고' }] }], resolve);
    expect(r[0].missingNames).toEqual(['가평 물류창고']);
  });

  it('nameA·nameB 가 정규화 후 같은 키면 노드 하나만 확인하고 이름도 하나', async () => {
    existingKeys();
    const resolve = vi.fn().mockResolvedValue(ont(1, 'T'));
    const r = await checkTargets([{ ref: 'r', datasetId: 5, typedNames: [
      { entityType: 'T', name: 'Abc' }, { entityType: 'T', name: ' abc ' },
    ] }], resolve);
    expect(r[0].missingNames).toEqual(['Abc']);
    expect(runMock.mock.calls[0][1].keys).toHaveLength(1);
  });

  it('데이터셋별 한 번 해소하고 온톨로지별 Cypher 한 번 — 각자 자기 온톨로지로 판정한다', async () => {
    existingKeys('1:a', '1:c', '2:a');
    const resolve = vi.fn().mockImplementation(async (d: number) => (d === 5 ? ont(1, 'T') : ont(2, 'T')));
    await checkTargets([
      { ref: 'a', datasetId: 5, keys: ['1:a'] },
      { ref: 'b', datasetId: 6, keys: ['2:a'] },
      { ref: 'c', datasetId: 5, keys: ['1:c'] },
    ], resolve);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(runMock).toHaveBeenCalledTimes(2);
    // 온톨로지별로 자기 키만, 자기 ontologyId(INTEGER 바인딩)로 조회한다.
    const calls = runMock.mock.calls.map(([, p]) => ({ keys: [...p.keys].sort(), id: p.ontologyId.toNumber() }));
    expect(calls).toContainEqual({ keys: ['1:a', '1:c'], id: 1 });
    expect(calls).toContainEqual({ keys: ['2:a'], id: 2 });
  });

  it('해소가 OntologyNotBoundError 면 그 항목만 결과에서 빠진다', async () => {
    existingKeys();
    const resolve = vi.fn().mockImplementation(async (d: number) => {
      if (d === 5) throw new OntologyNotBoundError('미연결');
      return ont(2, 'T');
    });
    const r = await checkTargets([
      { ref: 'a', datasetId: 5, keys: ['1:a'] },
      { ref: 'b', datasetId: 6, keys: ['2:a'] },
    ], resolve);
    expect(r.map((x) => x.ref)).toEqual(['b']);
  });

  it('해소가 다른 오류(삭제된 데이터셋 404 등)여도 그 항목만 빠지고 나머지는 판정된다', async () => {
    existingKeys();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resolve = vi.fn().mockImplementation(async (d: number) => {
      if (d === 7) throw Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } });
      return ont(2, 'T');
    });
    const r = await checkTargets([
      { ref: 'a', datasetId: 7, keys: ['1:a'] },
      { ref: 'b', datasetId: 6, keys: ['2:a'] },
    ], resolve);
    expect(r.map((x) => x.ref)).toEqual(['b']);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('checkTargets 이미 합쳐진 이름(WD-1888)', () => {
  const resolve = () => vi.fn().mockResolvedValue(ont(1, 'T'));
  const item = (ref: string, a: string, b: string) => ({
    ref, datasetId: 5, typedNames: [{ entityType: 'T', name: a }, { entityType: 'T', name: b }],
  });
  // 존재 확인에는 노드 하나(nodeKey)를, 병합 표 질의에는 존치 노드(keeperKey)의 aliases 를 돌려준다.
  function mergedGraph(nodeKey: string, keeperKey: string, aliases: string[]) {
    runMock.mockImplementation(async (cypher: string) => {
      const cols: Record<string, unknown> = cypher.includes('AS aliases')
        ? { key: keeperKey, aliases } : { key: nodeKey, type: 'T' };
      return { records: [{ get: (col: string) => cols[col] }] };
    });
  }

  beforeEach(() => { vi.clearAllMocks(); });

  it('이미 한 노드로 합쳐진 두 이름은 없는 이름으로 보고하지 않는다', async () => {
    mergedGraph('11:b', '11:b', ['A']);
    const r = await checkTargets([item('r1', 'A', 'B'), item('r2', 'A', 'B')], resolve());
    expect(r.map((x) => x.missingNames)).toEqual([[], []]);
    expect(runMock).toHaveBeenCalledTimes(2); // 존재 확인 1번 + 병합 표는 온톨로지마다 한 번
  });

  it('합쳐진 이름이 다시 자기 노드가 됐으면 남은 없는 이름을 보고한다', async () => {
    // '11:a'·'11:b' 가 '11:c' 로 합쳐진 뒤 '11:a' 가 다시 생긴 상태.
    mergedGraph('11:a', '11:c', ['A', 'B']);
    const r = await checkTargets([item('r', 'A', 'B')], resolve());
    expect(r[0].missingNames).toEqual(['B']);
  });

  it('한쪽 이름만 다른 노드로 합쳐졌으면 그대로 없는 이름으로 보고한다', async () => {
    mergedGraph('11:b', '11:b', ['A']);
    const r = await checkTargets([item('r', 'A', 'C')], resolve());
    expect(r[0].missingNames).toEqual(['A', 'C']);
  });

  it('이름이 모두 있으면 병합 표를 읽지 않는다', async () => {
    graphNodes({ '11:a': 'T', '11:b': 'T' });
    const r = await checkTargets([item('r', 'A', 'B')], resolve());
    expect(r[0].missingNames).toEqual([]);
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it('병합 표를 읽지 못하면 경고를 남기고 없는 이름으로 보고한다', async () => {
    runMock.mockImplementation(async (cypher: string) => {
      if (cypher.includes('AS aliases')) throw new Error('neo4j down');
      return { records: [] };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await checkTargets([item('r', 'A', 'B')], resolve());
    expect(r[0].missingNames).toEqual(['A', 'B']);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('병합 표 읽기가 2초를 넘기면 기다리지 않고 다른 항목의 판정까지 돌려준다', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 병합 표 질의만 끝나지 않는 그래프.
      runMock.mockImplementation((cypher: string) =>
        (cypher.includes('AS aliases') ? new Promise(() => {}) : Promise.resolve({ records: [] })));
      const checking = checkTargets([item('slow', 'A', 'B'), { ref: 'other', datasetId: 5, keys: ['11:z'] }], resolve());
      await vi.advanceTimersByTimeAsync(2_000);
      const r = await checking;
      expect(r.map((x) => [x.ref, x.missingKeys, x.missingNames])).toEqual([['slow', [], ['A', 'B']], ['other', ['11:z'], []]]);
      expect(warn).toHaveBeenCalledTimes(1);
      // Neo4j 쪽 질의도 끊게 제한을 함께 보낸다.
      expect(runMock.mock.calls.find(([c]) => c.includes('AS aliases'))?.[2]).toEqual({ timeout: 2_000 });
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });
});

describe('checkTargets 관계 조합(WD-1797)', () => {
  const nodeTypes: Record<string, string | null> = { '11:a': 'A', '12:b': 'B', '13:c': 'C', '21:a': 'A', '22:b': 'B' };
  // 온톨로지: 타입 A·B·C, 관계는 A-NEAR-C 하나.
  const rel = (id: number, ...relations: Array<[string, string]>): { ontology: Ontology; ontologyId: VerifiedOntologyId } => ({
    ontology: {
      ...ont(id, 'A', 'B', 'C').ontology,
      relations: relations.map(([subject, object]) => ({ subject, relation: 'NEAR', object, description: 'd' })),
    },
    ontologyId: id as VerifiedOntologyId,
  });
  const onlyAC = () => vi.fn().mockResolvedValue(rel(1, ['A', 'C']));
  const item = (subjectKey: string, objectKey: string, datasetId = 5) => ({
    ref: `${subjectKey}>${objectKey}@${datasetId}`, datasetId, keys: [subjectKey, objectKey],
    relation: { subjectKey, relType: 'NEAR', objectKey },
  });

  beforeEach(() => { vi.clearAllMocks(); graphNodes(nodeTypes); });

  it('허용되지 않는 조합이면 두 끝점의 타입을 disallowedRelation 으로 돌려준다', async () => {
    const r = await checkTargets([item('11:a', '12:b')], onlyAC());
    expect(r[0].disallowedRelation).toEqual({ subjectType: 'A', objectType: 'B' });
    // mock 은 질의와 상관없이 타입을 돌려주므로, 질의가 타입을 실제로 읽는지 따로 지킨다.
    expect(runMock.mock.calls[0][0]).toContain('n.type AS type');
    expect(r[0].missingKeys).toEqual([]);
  });

  it('허용되는 조합이면 칸이 없다', async () => {
    const r = await checkTargets([item('11:a', '13:c')], onlyAC());
    expect(r[0]).not.toHaveProperty('disallowedRelation');
  });

  it('방향이 반대면 허용되지 않는다', async () => {
    const r = await checkTargets([item('13:c', '11:a')], onlyAC());
    expect(r[0].disallowedRelation).toEqual({ subjectType: 'C', objectType: 'A' });
  });

  it('타입 이름을 바꾸고 노드에 옛 이름이 남아 있어도 막지 않는다(WD-1813)', async () => {
    graphNodes({ ...nodeTypes, '13:c': '옛C' });
    const r = await checkTargets([item('11:a', '13:c')], onlyAC());
    expect(r[0]).not.toHaveProperty('disallowedRelation');
  });

  it('허용되지 않는 조합에는 지금 타입 이름을 돌려준다(WD-1813)', async () => {
    graphNodes({ ...nodeTypes, '12:b': '옛B' });
    const r = await checkTargets([item('11:a', '12:b')], onlyAC());
    expect(r[0].disallowedRelation).toEqual({ subjectType: 'A', objectType: 'B' });
  });

  it('지운 타입의 노드는 막는다(WD-1813)', async () => {
    // id 19 는 온톨로지에 없고, 저장된 이름 C 의 타입(id 13)은 있다 — 같은 이름이어도 다른 타입이다.
    graphNodes({ ...nodeTypes, '19:x': 'C' });
    const r = await checkTargets([item('11:a', '19:x')], onlyAC());
    expect(r[0].disallowedRelation).toEqual({ subjectType: 'A', objectType: 'C' });
  });

  it('타입 스탬프가 없는 노드는 막지 않고 없는 노드로도 보지 않는다', async () => {
    graphNodes({ ...nodeTypes, '12:b': null });
    const r = await checkTargets([item('11:a', '12:b')], onlyAC());
    expect(r[0]).not.toHaveProperty('disallowedRelation');
    expect(r[0].missingKeys).toEqual([]);
  });

  it('노드가 없으면 missingKeys 만 보고한다', async () => {
    graphNodes({ '11:a': 'A' });
    const r = await checkTargets([item('11:a', '12:b')], onlyAC());
    expect(r[0].missingKeys).toEqual(['12:b']);
    expect(r[0]).not.toHaveProperty('disallowedRelation');
  });

  it('keys 없이 relation 만 오면 없는 끝점을 missingKeys 로 보고하지 않는다', async () => {
    graphNodes({ '11:a': 'A' });
    const r = await checkTargets(
      [{ ref: 'r', datasetId: 5, relation: { subjectKey: '11:a', relType: 'NEAR', objectKey: '12:b' } }], onlyAC(),
    );
    expect(r[0]).toEqual({ ref: 'r', missingKeys: [], missingNames: [], missingTypes: [] });
  });

  it('주어와 목적어가 같은 노드여도 조합을 판정한다', async () => {
    const r = await checkTargets([item('11:a', '11:a')], onlyAC());
    expect(r[0].disallowedRelation).toEqual({ subjectType: 'A', objectType: 'A' });
  });

  it('항목마다 자기 데이터셋의 온톨로지로 판정한다', async () => {
    const resolve = vi.fn().mockImplementation(async (d: number) => (d === 5 ? rel(1, ['A', 'B']) : rel(2)));
    const r = await checkTargets([item('11:a', '12:b', 5), item('21:a', '22:b', 6)], resolve);
    expect(r[0]).not.toHaveProperty('disallowedRelation');
    expect(r[1].disallowedRelation).toEqual({ subjectType: 'A', objectType: 'B' });
  });

  it('relation 을 주지 않은 항목은 조합을 보지 않고, 조회는 온톨로지마다 한 번이다', async () => {
    const r = await checkTargets(
      [{ ref: 'plain', datasetId: 5, keys: ['11:a', '12:b'] }, item('11:a', '12:b')], onlyAC(),
    );
    expect(r[0]).not.toHaveProperty('disallowedRelation');
    expect(runMock).toHaveBeenCalledTimes(1);
  });
});

describe('checkTargets 합쳐 없앤 key(WD-1913)', () => {
  // 온톨로지: 타입 A·B·C, 관계는 A-NEAR-C 하나.
  const nearAC = () => vi.fn().mockResolvedValue({
    ontology: { ...ont(1, 'A', 'B', 'C').ontology, relations: [{ subject: 'A', relation: 'NEAR', object: 'C', description: 'd' }] },
    ontologyId: 1 as VerifiedOntologyId,
  });
  // nodes: 지금 있는 노드(key → 타입), aliases: 존치 key → 그 노드에 남은 옛 이름.
  function graphWithMerges(nodes: Record<string, string>, aliases: Record<string, string[]>) {
    runMock.mockImplementation(async (cypher: string, p: { keys?: string[] }) => {
      const rows: Array<Record<string, unknown>> = cypher.includes('AS aliases')
        ? Object.entries(aliases).map(([key, names]) => ({ key, aliases: names }))
        : (p.keys ?? []).filter((k) => k in nodes).map((k) => ({ key: k, type: nodes[k] }));
      return { records: rows.map((row) => ({ get: (col: string) => row[col] })) };
    });
  }
  const keysItem = (...keys: string[]) => ({ ref: 'r', datasetId: 5, keys });
  const relItem = (subjectKey: string, objectKey: string) => ({
    ...keysItem(subjectKey, objectKey), relation: { subjectKey, relType: 'NEAR', objectKey },
  });
  const plain = { ref: 'r', missingKeys: [], missingNames: [], missingTypes: [] };
  const aliasReads = () => runMock.mock.calls.filter(([c]) => c.includes('AS aliases'));

  beforeEach(() => { vi.clearAllMocks(); });

  it('합쳐 없앤 key 는 missingKeys 로 보고하지 않는다', async () => {
    graphWithMerges({ '11:b': 'A' }, { '11:b': ['A'] });
    const r = await checkTargets([keysItem('11:a')], nearAC());
    expect(r).toEqual([plain]);
  });

  it('병합이 이어져도 끝 노드로 본다', async () => {
    graphWithMerges({ '11:c': 'A' }, { '11:b': ['A'], '11:c': ['B'] });
    const r = await checkTargets([keysItem('11:a')], nearAC());
    expect(r).toEqual([plain]);
  });

  it('병합으로 두 key 가 한 노드가 되면 collapsedKeys 를 돌려주고 disallowedRelation 은 없다', async () => {
    // A-NEAR-A 는 허용되지 않는 조합이지만, 합쳐진 관계는 조합을 말하지 않는다.
    graphWithMerges({ '11:b': 'A' }, { '11:b': ['A'] });
    const r = await checkTargets([relItem('11:a', '11:b')], nearAC());
    expect(r).toEqual([{ ...plain, collapsedKeys: true }]);
  });

  it('relation 없이 keys 만 와도 한 노드로 모이면 collapsedKeys 를 돌려준다', async () => {
    graphWithMerges({ '11:c': 'A' }, { '11:c': ['A', 'B'] });
    const r = await checkTargets([keysItem('11:a', '11:b')], nearAC());
    expect(r).toEqual([{ ...plain, collapsedKeys: true }]);
  });

  it('한쪽만 합쳐졌으면 돌린 노드의 타입으로 관계 조합을 판정한다 — 허용', async () => {
    graphWithMerges({ '11:b': 'A', '13:c': 'C' }, { '11:b': ['A'] });
    const r = await checkTargets([relItem('11:a', '13:c')], nearAC());
    expect(r).toEqual([plain]);
  });

  it('한쪽만 합쳐졌으면 돌린 노드의 타입으로 관계 조합을 판정한다 — 불허', async () => {
    graphWithMerges({ '11:a': 'A', '12:y': 'B' }, { '12:y': ['x'] });
    const r = await checkTargets([relItem('11:a', '12:x')], nearAC());
    expect(r).toEqual([{ ...plain, disallowedRelation: { subjectType: 'A', objectType: 'B' } }]);
  });

  it('양 끝이 각각 다른 노드로 합쳐졌으면 둘 다 돌려 판정한다', async () => {
    graphWithMerges({ '12:y': 'B', '13:z': 'C' }, { '12:y': ['x'], '13:z': ['w'] });
    const r = await checkTargets([relItem('12:x', '13:w')], nearAC());
    expect(r).toEqual([{ ...plain, disallowedRelation: { subjectType: 'B', objectType: 'C' } }]);
  });

  it('병합 기록에 없는 key 는 그대로 missingKeys', async () => {
    graphWithMerges({ '11:b': 'A' }, { '11:b': ['A'] });
    const r = await checkTargets([keysItem('11:z', '11:b')], nearAC());
    expect(r).toEqual([{ ...plain, missingKeys: ['11:z'] }]);
  });

  it('돌린 key 의 노드도 없으면 돌리기 전 key 를 missingKeys 로 보고한다', async () => {
    graphWithMerges({}, { '11:b': ['A'] });
    const r = await checkTargets([keysItem('11:a')], nearAC());
    expect(r).toEqual([{ ...plain, missingKeys: ['11:a'] }]);
  });

  it('key 가 모두 있으면 병합 기록을 읽지 않는다', async () => {
    graphWithMerges({ '11:a': 'A', '13:c': 'C' }, {});
    await checkTargets([relItem('11:a', '13:c')], nearAC());
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it('같은 온톨로지의 병합 기록은 key 판정과 이름 판정이 한 번 읽어 나눠 쓴다', async () => {
    graphWithMerges({ '11:b': 'A' }, { '11:b': ['A'] });
    const r = await checkTargets([
      keysItem('11:a'),
      { ref: 'n', datasetId: 5, typedNames: [{ entityType: 'A', name: 'A' }, { entityType: 'A', name: 'B' }] },
    ], nearAC());
    expect(r.map((x) => [x.missingKeys, x.missingNames])).toEqual([[[], []], [[], []]]);
    expect(aliasReads()).toHaveLength(1);
  });

  it('병합 기록을 읽지 못하면 경고를 남기고 missingKeys 로 보고한다', async () => {
    runMock.mockImplementation(async (cypher: string) => {
      if (cypher.includes('AS aliases')) throw new Error('neo4j down');
      return { records: [] };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await checkTargets([keysItem('11:a')], nearAC());
    expect(r).toEqual([{ ...plain, missingKeys: ['11:a'] }]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('온톨로지가 여럿이어도 병합 기록 기다림은 겹쳐 2초 안에 끝난다', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      runMock.mockImplementation((cypher: string) =>
        (cypher.includes('AS aliases') ? new Promise(() => {}) : Promise.resolve({ records: [] })));
      let done = false;
      // 한 온톨로지는 key 판정, 다른 온톨로지는 이름 판정 때문에 기록을 읽는다.
      const checking = checkTargets([
        { ref: 'k', datasetId: 5, keys: ['11:a'] },
        { ref: 'n', datasetId: 6, typedNames: [{ entityType: 'T', name: 'A' }, { entityType: 'T', name: 'B' }] },
      ], vi.fn().mockImplementation(async (d: number) => (d === 5 ? ont(1, 'T') : ont(2, 'T'))));
      void checking.then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(done).toBe(true);
      expect(aliasReads()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it('원래부터 같은 key 둘은 collapsedKeys 가 아니다', async () => {
    graphWithMerges({ '11:b': 'A' }, { '11:b': ['A'] });
    const r = await checkTargets([keysItem('11:a', '11:a')], nearAC());
    expect(r).toEqual([plain]);
  });

  it('원래 자기 관계는 합쳐진 뒤에도 collapsedKeys 없이 존치 노드의 타입으로 조합을 판정한다', async () => {
    graphWithMerges({ '11:b': 'A' }, { '11:b': ['A'] });
    const r = await checkTargets([relItem('11:a', '11:a')], nearAC());
    expect(r).toEqual([{ ...plain, disallowedRelation: { subjectType: 'A', objectType: 'A' } }]);
  });

  it('collapsedKeys 가 없는 결과에는 칸이 없다', async () => {
    graphWithMerges({ '11:b': 'A', '13:c': 'C' }, { '11:b': ['A'] });
    const r = await checkTargets([relItem('11:a', '13:c')], nearAC());
    expect(r[0]).not.toHaveProperty('collapsedKeys');
  });
});
