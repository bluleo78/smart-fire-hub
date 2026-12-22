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

// run 이 주어진 존재 키 중 요청에 있는 것만 돌려주게 한다.
function existingKeys(...present: string[]) {
  runMock.mockImplementation(async (_c: string, p: { keys: string[] }) => ({
    records: p.keys.filter((k) => present.includes(k)).map((k) => ({ get: () => k })),
  }));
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
