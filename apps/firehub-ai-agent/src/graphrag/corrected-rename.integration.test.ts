// 속성 이름 변경 뒤 정정값 옮기기(moveRenamedCorrections) — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만. (WD-1912)
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import neo4j from 'neo4j-driver';
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import { closeDriver, getSession } from './neo4j-client.js';
import { cleanupMarked, nodeProps } from './__fixtures__/neo4j.js';
import { moveRenamedCorrections } from './corrected-rename.js';
import type { Ontology } from './ontology.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

// 다른 통합 시험·개발 데이터와 겹치지 않는 번호를 쓴다.
const OID = 901912 as VerifiedOntologyId;
const OTHER_OID = 901913 as VerifiedOntologyId;

// 타입 1 의 속성 5·6 이 A→B, B→A 로 맞바뀐 지금 온톨로지.
const ontology: Ontology = {
  domain: '시험', schemaVersion: 2, relations: [],
  entities: [{
    id: 1, type: 'Incident', description: '', naming: '', resolution: 'exact',
    properties: [
      { id: 5, name: 'B', description: '', dataType: 'number' },
      { id: 6, name: 'A', description: '', dataType: 'text' },
    ],
  }],
};

const keyOf = (name: string) => `1:zztest_${name}`;
async function seed(name: string, props: Record<string, unknown>, oid: number = OID) {
  const session = getSession();
  try {
    await session.run('MERGE (n:Entity {key:$key}) SET n += $props, n.name=$name, n.type=$type, n.ontologyId=$oid',
      { key: keyOf(name), name: `ZZTEST_${name}`, type: 'Incident', oid: neo4j.int(oid), props });
  } finally { await session.close(); }
}
const swapped = { A: 1, B: '글', correctedProperties: ['A', 'B'], correctedPropertyIds: ['5:A', '6:B'] };

describe('moveRenamedCorrections (실 Neo4j)', () => {
  beforeAll(async () => { await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('정정값과 두 목록을 지금 이름으로 옮기고, 다시 돌리면 0 이다. 남의 온톨로지 노드는 그대로다', async () => {
    await seed('a', swapped);
    await seed('other', swapped, OTHER_OID);

    expect(await moveRenamedCorrections(OID, ontology)).toBe(1);

    const props = await nodeProps(keyOf('a'));
    expect(props).toMatchObject({ B: 1, A: '글', correctedProperties: ['B', 'A'], correctedPropertyIds: ['5:B', '6:A'] });
    expect(props).not.toHaveProperty('_renameLock');
    expect(await nodeProps(keyOf('other'))).toMatchObject(swapped);
    expect(await moveRenamedCorrections(OID, ontology)).toBe(0);
  });

  it('옮기면 옛 이름의 값은 없어지고, 목록이 비면 속성을 남기지 않는다', async () => {
    await seed('a', { A: 7, correctedProperties: ['A'], correctedPropertyIds: ['5:A'] });
    // 값이 없는 정정은 이름이 바뀌었으면 목록에서 빠진다.
    await seed('empty', { correctedProperties: ['A'], correctedPropertyIds: ['5:A'] });

    expect(await moveRenamedCorrections(OID, ontology)).toBe(2);

    expect(await nodeProps(keyOf('a'))).not.toHaveProperty('A');
    expect((await nodeProps(keyOf('a'))).B).toBe(7);
    const empty = await nodeProps(keyOf('empty'));
    expect(empty).not.toHaveProperty('correctedProperties');
    expect(empty).not.toHaveProperty('correctedPropertyIds');
  });

  it('문자열 목록이 아닌 옛 값이 있어도 깨지지 않고 건드리지 않는다', async () => {
    await seed('text', { A: 1, correctedProperties: 'A' });
    await seed('refs', { A: 1, correctedProperties: ['A'], correctedPropertyIds: 'x' });

    // refs 만 문자열인 노드는 항목 없는 정정이다 — 같은 이름(A = 속성 6)의 항목을 채운다.
    expect(await moveRenamedCorrections(OID, ontology)).toBe(1);

    expect(await nodeProps(keyOf('text'))).toMatchObject({ A: 1, correctedProperties: 'A' });
    expect(await nodeProps(keyOf('refs'))).toMatchObject({ A: 1, correctedPropertyIds: ['6:A'] });
  });

  it('묶음마다 커밋하고 onBatch 를 부른다. onBatch 가 던지면 다음 묶음은 쓰지 않는다', async () => {
    for (const name of ['1', '2', '3']) await seed(name, swapped);
    const stop = vi.fn(() => { throw new Error('취소'); });
    await expect(moveRenamedCorrections(OID, ontology, stop, 1)).rejects.toThrow('취소');
    expect(stop).toHaveBeenCalledTimes(1);

    const onBatch = vi.fn();
    expect(await moveRenamedCorrections(OID, ontology, onBatch, 1)).toBe(2);
    expect(onBatch).toHaveBeenCalledTimes(2);
    for (const name of ['1', '2', '3']) expect(await nodeProps(keyOf(name))).toMatchObject({ B: 1, A: '글' });
  });
});
