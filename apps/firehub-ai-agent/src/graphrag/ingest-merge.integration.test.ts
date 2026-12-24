// ingest-merge.integration.test.ts — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
// 문서 적재가 합친 이름으로 없앤 노드를 되살리지 않는지 본다(WD-1909) — extract·embed 만 가짜다.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, edgeCount, makeNode, nodeExists, nodeProps } from './__fixtures__/neo4j.js';
import { ingestDataset, type IngestDeps } from './ingest.js';
import { loadGraph } from './loader.js';
import { loadNamedMergeRedirects } from './merge-redirects.js';
import { entityKey } from './resolver.js';
import type { ExtractionResult } from './ontology.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { MERGE_ONTOLOGY } from './__fixtures__/merge-ontology.js';

const OID = 900085 as VerifiedOntologyId;
const OLD = 'ZZTEST_한국전력';
const NEW = 'ZZTEST_한국전력공사';
const FACILITY = 'ZZTEST_변전소';
const FACILITY_KEY = entityKey(3, FACILITY);

// 존치 노드를 심는다 — 병합이 남기는 모양(aliases 에 없앤 이름) 그대로.
async function keeper(typeId: number, type: string): Promise<string> {
  const key = await makeNode(entityKey(typeId, NEW), NEW, type, OID);
  const session = getSession();
  try { await session.run('MATCH (n:Entity {key:$key}) SET n.aliases = [$alias]', { key, alias: OLD }); }
  finally { await session.close(); }
  return key;
}

function org(type: string, name: string, properties?: Record<string, number>): ExtractionResult {
  return {
    entities: [{ type, name, ...(properties ? { properties } : {}) }, { type: 'Facility', name: FACILITY }],
    relations: [{ subject: name, type: 'MANAGES', object: FACILITY }],
  };
}

// 청크마다 정해 둔 추출 결과를 돌려주고, similar 에 든 이름끼리는 같은 벡터(클러스터), 나머지는 직교 벡터를 준다.
async function ingest(
  extractions: ExtractionResult[], similar: string[] = [], loadRedirects = () => loadNamedMergeRedirects(OID),
): Promise<void> {
  let i = 0;
  const seen: string[] = [];
  const deps: IngestDeps = {
    listChunks: async () => extractions.map((_, n) => ({ chunkId: 501 + n, content: `c${n}` })),
    extract: async () => extractions[i++],
    embed: async (texts) => texts.map((t) => {
      const id = similar.includes(t) ? 'similar' : t;
      if (!seen.includes(id)) seen.push(id);
      return Array.from({ length: 8 }, (_, d) => (d === seen.indexOf(id) ? 1 : 0));
    }),
    load: loadGraph,
    loadRedirects,
  };
  await ingestDataset(deps, 7, MERGE_ONTOLOGY, OID);
}

describe('문서 적재의 병합 돌려 쓰기 (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('없앤 이름만 나오는 문서의 관계·sourceChunkIds 가 존치 노드에 붙는다', async () => {
    const kept = await keeper(1, 'Organization');

    await ingest([org('Organization', OLD)]);

    expect(await nodeExists(entityKey(1, OLD))).toBe(false);
    expect((await nodeProps(kept)).name).toBe(NEW);
    expect((await nodeProps(kept)).sourceChunkIds).toHaveLength(1);
    expect(await edgeCount(kept, FACILITY_KEY)).toBe(1);
  });

  it('두 이름이 함께 나와도 노드·간선이 하나다', async () => {
    const kept = await keeper(1, 'Organization');

    await ingest([org('Organization', OLD), org('Organization', NEW)]);

    expect(await nodeExists(entityKey(1, OLD))).toBe(false);
    expect((await nodeProps(kept)).sourceChunkIds).toHaveLength(2);
    expect(await edgeCount(kept, FACILITY_KEY)).toBe(1);
  });

  it('없앤 이름과만 비슷한 변형 표기도 존치 노드에 붙는다', async () => {
    const kept = await keeper(1, 'Organization');
    const variant = 'ZZTEST_한국전력(KEPCO) 본사';

    await ingest([org('Organization', OLD), org('Organization', variant)], [OLD, variant]);

    expect(await nodeExists(entityKey(1, OLD))).toBe(false);
    expect(await nodeExists(entityKey(1, variant))).toBe(false);
    expect((await nodeProps(kept)).name).toBe(NEW);
    expect((await nodeProps(kept)).sourceChunkIds).toHaveLength(2);
  });

  it('비슷한 새 이름과 클러스터가 되어도 없앤 노드는 생기지 않는다', async () => {
    const kept = await keeper(1, 'Organization');
    // 대표 이름은 가장 긴 것이라, 없앤 이름보다 짧아야 돌리지 않으면 없앤 이름이 대표가 된다.
    const similar = 'ZZTEST_한전';

    await ingest([org('Organization', OLD), org('Organization', similar)], [OLD, NEW, similar]);

    expect(await nodeExists(entityKey(1, OLD))).toBe(false);
    expect(await nodeExists(entityKey(1, similar))).toBe(false);
    expect((await nodeProps(kept)).sourceChunkIds).toHaveLength(2);
    expect(await edgeCount(kept, FACILITY_KEY)).toBe(1);
  });

  // 수집 쪽이 빈 표를 읽은 뒤 병합이 승인된 상황 — 적재 트랜잭션이 다시 읽어 돌려야 한다.
  it('추출 뒤에 승인된 병합도 적재할 때 따른다', async () => {
    const kept = await keeper(1, 'Organization');

    await ingest([org('Organization', OLD)], [], async () => ({ redirects: new Map(), names: new Map() }));

    expect(await nodeExists(entityKey(1, OLD))).toBe(false);
    expect((await nodeProps(kept)).sourceChunkIds).toHaveLength(1);
    expect(await edgeCount(kept, FACILITY_KEY)).toBe(1);
  });

  it('exact 타입의 없앤 이름은 속성까지 존치 노드에 적재한다', async () => {
    const kept = await keeper(2, 'Agency');

    await ingest([org('Agency', OLD, { 인원: 12 })]);

    expect(await nodeExists(entityKey(2, OLD))).toBe(false);
    const props = await nodeProps(kept);
    expect(Number(props.인원)).toBe(12);
    expect(props.sourceChunkIds).toHaveLength(1);
    expect(await edgeCount(kept, FACILITY_KEY)).toBe(1);
  });

  it('임베딩 타입의 없앤 이름만 나오는 문서의 속성이 존치 노드에 붙는다', async () => {
    const kept = await keeper(1, 'Organization');

    await ingest([org('Organization', OLD, { 인원: 12 })]);

    expect(Number((await nodeProps(kept)).인원)).toBe(12);
  });

  it.each([[1, 'Organization'], [2, 'Agency']])(
    '없앤 이름과 존치 이름이 다른 청크에서 말한 속성이 모두 남는다(타입 %i %s)',
    async (typeId, type) => {
      const kept = await keeper(typeId, type);

      await ingest([org(type, OLD, { 인원: 12 }), org(type, NEW, { 예산: 5 })]);

      const props = await nodeProps(kept);
      expect(Number(props.인원)).toBe(12);
      expect(Number(props.예산)).toBe(5);
    },
  );

  it('없앤 이름 없이 존치 이름과 더 긴 표기가 나와도 속성·관계·근거가 존치 노드에 붙는다(WD-1915)', async () => {
    const longer = 'ZZTEST_한국전력공사 (KEPCO) 본사';
    const kept = await keeper(1, 'Organization');

    await ingest([org('Organization', NEW, { 인원: 12 }), org('Organization', longer, { 예산: 5 })], [NEW, longer]);

    expect(await nodeExists(entityKey(1, longer))).toBe(false);
    const props = await nodeProps(kept);
    expect(props.name).toBe(NEW);
    expect(Number(props.인원)).toBe(12);
    expect(Number(props.예산)).toBe(5);
    expect(props.sourceChunkIds).toHaveLength(2);
    expect(await edgeCount(kept, FACILITY_KEY)).toBe(1);
    // 접힌 긴 표기가 말한 값의 출처도 존치 노드에 남는다(WD-1864).
    expect([...props.propertySources as string[]].sort()).toEqual(['c:7:501:인원', 'c:7:502:예산']);
  });

  // 출처가 없앤 key 로 적히면 다음 적재의 정리가 살아 있는 값을 지우거나 옛 값을 남긴다(WD-1864).
  it.each([
    ['적재 전에 승인된 병합', undefined],
    ['추출 뒤에 승인된 병합', async () => ({ redirects: new Map(), names: new Map() })],
  ])('%s — 없앤 이름·존치 이름이 말한 값의 출처가 모두 존치 노드에 남는다', async (_label, loadRedirects) => {
    const kept = await keeper(1, 'Organization');

    await ingest([org('Organization', OLD, { 인원: 12 }), org('Organization', NEW, { 인원: 12, 예산: 5 })], [], loadRedirects);

    expect(await nodeExists(entityKey(1, OLD))).toBe(false);
    expect([...(await nodeProps(kept)).propertySources as string[]].sort())
      .toEqual(['c:7:501:인원', 'c:7:502:예산', 'c:7:502:인원']);
  });

  it('합친 적 없는 임베딩 타입 이름의 속성도 저장한다', async () => {
    await ingest([org('Organization', 'ZZTEST_새조직', { 인원: 3 })]);

    expect(Number((await nodeProps(entityKey(1, 'ZZTEST_새조직'))).인원)).toBe(3);
  });

  it('합친 적 없는 이름은 새 노드가 된다', async () => {
    await keeper(1, 'Organization');

    await ingest([org('Organization', 'ZZTEST_새조직')]);

    expect(await nodeExists(entityKey(1, 'ZZTEST_새조직'))).toBe(true);
  });
});
