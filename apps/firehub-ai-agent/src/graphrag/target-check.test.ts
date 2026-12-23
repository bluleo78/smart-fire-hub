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
  runMock.mockImplementation(async (_c: string, p: { keys: string[] }) => ({
    records: p.keys.filter((k) => k in types).map((k) => ({ get: (col: string) => (col === 'key' ? k : types[k]) })),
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
    existingKeys();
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
