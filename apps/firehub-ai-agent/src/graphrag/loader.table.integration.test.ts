// loadTableGraph 통합 테스트 — 실 Neo4j에 sourceDatasetIds 누적·멱등을 검증한다.
// 공유 dev/test Neo4j 보호: ZZTEST_ 접두 노드만 생성하고 그 스코프만 정리한다(blanket 삭제 금지).
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { isInt } from 'neo4j-driver';
import { loadGraph, loadTableGraph } from './loader.js';
import { setEntityProperty } from './property-mutation.js';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { ResolvedGraph } from './resolver.js';

const CLEANUP = "MATCH (n:Entity) WHERE n.name STARTS WITH 'ZZTEST_' DETACH DELETE n";

async function clean() {
  const s = getSession();
  try { await s.run(CLEANUP); } finally { await s.close(); }
}
async function countScoped(): Promise<number> {
  const s = getSession();
  try {
    const r = await s.run("MATCH (n:Entity) WHERE n.name STARTS WITH 'ZZTEST_' RETURN count(n) AS c");
    return r.records[0].get('c').toNumber();
  } finally { await s.close(); }
}

const graph: ResolvedGraph = {
  entities: [
    { key: '10:zztest_a', type: 'Incident', name: 'ZZTEST_A' },
    { key: '11:zztest_b', type: 'Building', name: 'ZZTEST_B' },
  ],
  relations: [{ subjectKey: '10:zztest_a', type: 'OCCURRED_AT', objectKey: '11:zztest_b' }],
};

describe('loadTableGraph (integration)', () => {
  beforeEach(async () => { await bootstrapConstraints(); await clean(); });
  afterAll(async () => { await clean(); await closeDriver(); });

  it('두 번 적재해도 노드 수가 불변이고 sourceDatasetIds가 누적된다', async () => {
    await loadTableGraph(graph, 501, 1, 9 as VerifiedOntologyId);
    expect(await countScoped()).toBe(2);
    await loadTableGraph(graph, 502, 1, 9 as VerifiedOntologyId); // 다른 데이터셋 재적재 → 멱등 + provenance 누적
    expect(await countScoped()).toBe(2);

    const s = getSession();
    try {
      const r = await s.run("MATCH (n:Entity {key:'10:zztest_a'}) RETURN n.sourceDatasetIds AS ids");
      // neo4j-driver는 JS number 파라미터를 Integer로 자동 승격하지 않아(코드상 $datasetId가
      // plain number로 전달됨) 저장된 배열 원소가 Integer 객체가 아닌 plain number로 돌아올 수 있다.
      // 두 형태 모두 허용해 드라이버 표현 방식에 테스트가 결합되지 않게 한다.
      const ids: number[] = r.records[0].get('ids').map((x: unknown) => (isInt(x) ? x.toNumber() : (x as number)));
      expect(ids.sort()).toEqual([501, 502]);
    } finally { await s.close(); }
  });

  // WD-1668: 같은 key 의 다른 표기가 한 배치에 와도 처음 이름이 남고, 다른 표기는 aliases 에 한 번만 남는다.
  it('같은 key 의 다른 표기가 한 배치에 와도 처음 이름이 남는다 (WD-1668)', async () => {
    const key = '10:zztest_표a';
    const batch: ResolvedGraph = {
      entities: [
        { key, type: 'Incident', name: 'ZZTEST_표A' },
        { key, type: 'Incident', name: 'ZZTEST_표a' },
        { key, type: 'Incident', name: 'ZZTEST_표a' },
      ],
      relations: [],
    };
    await loadTableGraph(batch, 601, 1, 9 as VerifiedOntologyId);
    const read = async () => {
      const s = getSession();
      try {
        const r = await s.run('MATCH (n:Entity {key:$key}) RETURN n.name AS name, n.aliases AS aliases', { key });
        return { name: r.records[0].get('name'), aliases: r.records[0].get('aliases') };
      } finally { await s.close(); }
    };
    expect(await read()).toEqual({ name: 'ZZTEST_표A', aliases: ['ZZTEST_표a'] });
    // 뒤 공백만 다른 표기 — 공백을 접으면 처음 이름과 같으니 aliases 는 그대로.
    await loadTableGraph({ entities: [{ key, type: 'Incident', name: 'ZZTEST_표A ' }], relations: [] }, 601, 1, 9 as VerifiedOntologyId);
    expect(await read()).toEqual({ name: 'ZZTEST_표A', aliases: ['ZZTEST_표a'] });
  });

  // 문서 경로(loadGraph)도 같은 mergeGraph 를 쓴다 — 다른 표기 하나가 aliases 에 들어가는지 확인.
  it('문서 적재(loadGraph)도 처음 이름을 지키고 다른 표기를 aliases 에 남긴다 (WD-1668)', async () => {
    const key = '10:zztest_문서a';
    await loadGraph({ entities: [{ key, type: 'Incident', name: 'ZZTEST_문서A' }], relations: [] }, { datasetId: 1, chunkId: 701, datasetChunkIds: [701] }, 1, 9 as VerifiedOntologyId);
    await loadGraph({ entities: [{ key, type: 'Incident', name: 'ZZTEST_문서a' }], relations: [] }, { datasetId: 1, chunkId: 702, datasetChunkIds: [702] }, 1, 9 as VerifiedOntologyId);
    const s = getSession();
    try {
      const r = await s.run('MATCH (n:Entity {key:$key}) RETURN n.name AS name, n.aliases AS aliases', { key });
      expect(r.records[0].get('name')).toBe('ZZTEST_문서A');
      expect(r.records[0].get('aliases')).toEqual(['ZZTEST_문서a']);
    } finally { await s.close(); }
  });
  // WD-1668: 표 셀 값은 앞뒤 공백이 남은 채 오므로, 노드 name 도 공백을 정리해 저장해야 공백만 다른 다음 표기가 aliases 로 새지 않는다.
  it('앞뒤 공백이 붙은 이름은 정리해 저장하고 공백만 다른 표기는 aliases 에 넣지 않는다 (WD-1668)', async () => {
    const key = '10:zztest_공백';
    const load = (name: string) => loadTableGraph({ entities: [{ key, type: 'Incident', name }], relations: [] }, 801, 1, 9 as VerifiedOntologyId);
    await load('ZZTEST_공백 ');
    await load('ZZTEST_공백');
    const s = getSession();
    try {
      const r = await s.run('MATCH (n:Entity {key:$key}) RETURN n.name AS name, n.aliases AS aliases', { key });
      expect(r.records[0].get('name')).toBe('ZZTEST_공백');
      expect(r.records[0].get('aliases')).toBeNull();
    } finally { await s.close(); }
  });

  // 옛 데이터: 사용자 속성 aliases 가 문자열로 남아 있을 수 있다 — 적재가 에러 없이 리스트로 바꿔 새 표기를 담아야 한다.
  it('리스트가 아닌 옛 aliases 속성이 있어도 에러 없이 새 표기를 리스트로 남긴다 (WD-1668)', async () => {
    const key = '10:zztest_옛속성';
    await loadTableGraph({ entities: [{ key, type: 'Incident', name: 'ZZTEST_옛속성A' }], relations: [] }, 802, 1, 9 as VerifiedOntologyId);
    const s = getSession();
    try {
      await s.run("MATCH (n:Entity {key:$key}) SET n.aliases = 'x'", { key });
      await loadTableGraph({ entities: [{ key, type: 'Incident', name: 'ZZTEST_옛속성a' }], relations: [] }, 802, 1, 9 as VerifiedOntologyId);
      const r = await s.run('MATCH (n:Entity {key:$key}) RETURN n.name AS name, n.aliases AS aliases', { key });
      expect(r.records[0].get('name')).toBe('ZZTEST_옛속성A');
      expect(r.records[0].get('aliases')).toEqual(['ZZTEST_옛속성a']);
    } finally { await s.close(); }
  });

  // WD-1672: 간선 relationId 는 INTEGER 로 저장되고, relationId 없는 재적재가 기존 값을 지우지 않는다.
  it('간선에 relationId 를 INTEGER 로 쓰고, 없이 다시 적재해도 기존 값을 유지한다', async () => {
    const withId: ResolvedGraph = { ...graph, relations: [{ ...graph.relations[0], relationId: 41 }] };
    await loadTableGraph(withId, 601, 1, 9 as VerifiedOntologyId);
    const read = async () => {
      const s = getSession();
      try {
        const r = await s.run("MATCH (a:Entity {key:'10:zztest_a'})-[x:REL]->() RETURN x.relationId AS id, valueType(x.relationId) AS t");
        return { id: r.records[0].get('id'), t: r.records[0].get('t') as string };
      } finally { await s.close(); }
    };
    const first = await read();
    expect(isInt(first.id)).toBe(true);
    expect(first.id.toNumber()).toBe(41);
    expect(first.t).toMatch(/^INTEGER/); // valueType 은 'INTEGER NOT NULL' 로 돌려준다(FLOAT 이면 불일치)

    await loadTableGraph(graph, 602, 1, 9 as VerifiedOntologyId); // relationId 없이 재적재
    const second = await read();
    expect(second.id.toNumber()).toBe(41);
  });

  // WD-1832: 검수로 정정한 속성은 노드에 이름을 표시해 두고, 표를 다시 투영해도 표 값으로 되돌리지 않는다.
  const CORRECTED_KEY = '10:zztest_정정';
  const corrected = (properties: Record<string, number | string>): ResolvedGraph => ({
    entities: [{ key: CORRECTED_KEY, type: 'Incident', name: 'ZZTEST_정정', properties }],
    relations: [],
  });
  const readCorrected = async () => {
    const s = getSession();
    try {
      const r = await s.run('MATCH (n:Entity {key:$key}) RETURN properties(n) AS p', { key: CORRECTED_KEY });
      return r.records[0].get('p') as Record<string, unknown>;
    } finally { await s.close(); }
  };

  it('속성을 정정하면 correctedProperties 에 이름이 남고 같은 속성은 한 번만 남는다 (WD-1832)', async () => {
    await loadTableGraph(corrected({ 피해액: 100 }), 901, 1, 9 as VerifiedOntologyId);
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '피해액', 'number', '200');
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '피해액', 'number', '300');
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '원인', 'text', '누전');
    expect((await readCorrected()).correctedProperties).toEqual(['피해액', '원인']);
  });

  it('정정한 속성은 표를 다시 적재해도 그대로고, 정정하지 않은 속성은 새 값으로 바뀐다 (WD-1832)', async () => {
    await loadTableGraph(corrected({ 피해액: 100, 원인: '방화', 층수: 3 }), 901, 1, 9 as VerifiedOntologyId);
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '피해액', 'number', '200');
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '원인', 'text', '누전');

    await loadTableGraph(corrected({ 피해액: 100, 원인: '방화', 층수: 5 }), 901, 1, 9 as VerifiedOntologyId);

    const p = await readCorrected();
    expect(Number(p.피해액)).toBe(200);
    expect(p.원인).toBe('누전');
    expect(Number(p.층수)).toBe(5);
  });

  it('같은 key 가 한 묶음에 두 번 와도 정정한 속성은 그대로다 (WD-1832)', async () => {
    await loadTableGraph(corrected({ 피해액: 100 }), 901, 1, 9 as VerifiedOntologyId);
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '피해액', 'number', '200');

    const twice: ResolvedGraph = {
      entities: [...corrected({ 피해액: 100 }).entities, ...corrected({ 피해액: 101, 층수: 7 }).entities],
      relations: [],
    };
    await loadTableGraph(twice, 901, 1, 9 as VerifiedOntologyId);

    const p = await readCorrected();
    expect(Number(p.피해액)).toBe(200);
    expect(Number(p.층수)).toBe(7);
  });

  it('문서 적재(loadGraph)는 정정한 속성도 지금처럼 덮어쓴다 (WD-1832)', async () => {
    await loadTableGraph(corrected({ 피해액: 100 }), 901, 1, 9 as VerifiedOntologyId);
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '피해액', 'number', '200');
    await loadGraph(corrected({ 피해액: 100 }), { datasetId: 1, chunkId: 902, datasetChunkIds: [902] }, 1, 9 as VerifiedOntologyId);
    expect(Number((await readCorrected()).피해액)).toBe(100);
  });

  // 덮인 값은 더는 정정값이 아니다 — 표시를 남기면 문서 값이 정정으로 굳어 표를 다시 투영해도 바뀌지 않는다.
  it('문서 적재가 다른 값으로 덮은 속성만 정정 표시에서 빠지고, 다음 표 적재가 그 속성을 바꾼다 (WD-1832)', async () => {
    await loadTableGraph(corrected({ 피해액: 100, 원인: '방화', 층수: 3 }), 901, 1, 9 as VerifiedOntologyId);
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '피해액', 'number', '200');
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '원인', 'text', '누전');
    await setEntityProperty(9 as VerifiedOntologyId, CORRECTED_KEY, '층수', 'number', '4');

    // 피해액은 다른 값, 원인은 정정값과 같은 값, 층수는 문서에 없다.
    await loadGraph(corrected({ 피해액: 150, 원인: '누전' }), { datasetId: 1, chunkId: 902, datasetChunkIds: [902] }, 1, 9 as VerifiedOntologyId);
    expect((await readCorrected()).correctedProperties).toEqual(['원인', '층수']);

    await loadTableGraph(corrected({ 피해액: 100, 원인: '방화', 층수: 3 }), 901, 1, 9 as VerifiedOntologyId);
    const p = await readCorrected();
    expect(Number(p.피해액)).toBe(100);
    expect(p.원인).toBe('누전');
    expect(Number(p.층수)).toBe(4);
  });
});
