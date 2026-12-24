// 문서 적재가 검수로 합친 이름을 존치 노드로 돌려 쓰는지(WD-1909) — Neo4j 없이 검수 큐·결정 조회·적재 호출만 본다.
import { describe, it, expect, vi } from 'vitest';
import { ingestDataset, type IngestDeps } from './ingest.js';
import { entityKey } from './resolver.js';
import type { ExtractionResult } from './ontology.js';
import type { NamedMergeRedirects } from './merge-redirects.js';
import { MERGE_ONTOLOGY } from './__fixtures__/merge-ontology.js';

const OLD = '한국전력';
const NEW = '한국전력공사';
const FACILITY = '변전소';
const OLD_KEY = entityKey(1, OLD);
const KEPT_KEY = entityKey(1, NEW);
const FACILITY_KEY = entityKey(3, FACILITY);

const MERGE: NamedMergeRedirects = {
  redirects: new Map([[OLD_KEY, KEPT_KEY]]),
  names: new Map([[KEPT_KEY, NEW]]),
};

// 이름마다 직교 벡터 — 클러스터링이 끼지 않게 한다.
function orthogonalEmbed() {
  const seen: string[] = [];
  return async (texts: string[]) => texts.map((t) => {
    if (!seen.includes(t)) seen.push(t);
    return Array.from({ length: 8 }, (_, i) => (i === seen.indexOf(t) ? 1 : 0));
  });
}

// 없앤 이름 조직 → 시설 관계 한 건. confidence 는 조직·관계에 따로 준다.
function doc(name: string, entityConfidence?: number, relationConfidence?: number): ExtractionResult {
  return {
    entities: [
      { type: 'Organization', name, ...(entityConfidence !== undefined ? { confidence: entityConfidence } : {}) },
      { type: 'Facility', name: FACILITY },
    ],
    relations: [{
      subject: name, type: 'MANAGES', object: FACILITY,
      ...(relationConfidence !== undefined ? { confidence: relationConfidence } : {}),
    }],
  };
}

function makeDeps(extractions: ExtractionResult[], over: Partial<IngestDeps> = {}) {
  const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
  let i = 0;
  const deps: IngestDeps = {
    listChunks: async () => extractions.map((_, n) => ({ chunkId: n + 1, content: `c${n}` })),
    extract: async () => extractions[i++],
    load,
    embed: orthogonalEmbed(),
    loadRedirects: async () => MERGE,
    ...over,
  };
  return { deps, load };
}

const run = (deps: IngestDeps) => ingestDataset(deps, 7, MERGE_ONTOLOGY, 99);

describe('ingestDataset — 합친 이름 돌려 쓰기', () => {
  it('저신뢰 엔티티 큐의 name 은 존치 name 이다', async () => {
    const recordPendingEntity = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc(OLD, 0.3)], { recordPendingEntity });

    await run(deps);

    expect(recordPendingEntity).toHaveBeenCalledTimes(1);
    expect(recordPendingEntity.mock.calls[0][0]).toMatchObject({ name: NEW, sourceChunkIds: [1] });
  });

  it('저신뢰 관계 큐의 key·name 은 존치 것이다', async () => {
    const recordPendingRelation = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc(OLD, undefined, 0.3)], { recordPendingRelation });

    await run(deps);

    expect(recordPendingRelation).toHaveBeenCalledTimes(1);
    expect(recordPendingRelation.mock.calls[0][0]).toMatchObject({
      subjectKey: KEPT_KEY, subjectName: NEW, objectKey: FACILITY_KEY, objectName: FACILITY,
    });
  });

  it('속성 검수의 entityKey 는 존치 key, entityName 은 추출 표기 그대로다', async () => {
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const extraction = {
      ...doc(OLD),
      propertyReviewCandidates: [
        { entityType: 'Organization', entityName: OLD, propertyName: '인원', dataType: 'number' as const, rawText: '다수' },
      ],
    };
    const { deps } = makeDeps([extraction], { recordPropertyReview });

    await run(deps);

    expect(recordPropertyReview).toHaveBeenCalledWith(7, 1, KEPT_KEY, 'Organization', '인원', 'number', '다수', OLD);
  });

  it.each(['approved', 'rejected'] as const)(
    '존치 이름 결정이 없으면 원래 이름의 %s 결정을 따른다',
    async (decision) => {
      const lookupEntityDecision = vi.fn(async (_t: string, name: string) => (name === OLD ? decision : undefined));
      const recordPendingEntity = vi.fn().mockResolvedValue(undefined);
      const { deps, load } = makeDeps([doc(OLD, 0.3)], { lookupEntityDecision, recordPendingEntity });

      await run(deps);

      expect(lookupEntityDecision.mock.calls.map((c) => c[1])).toEqual([NEW, OLD]);
      expect(recordPendingEntity).not.toHaveBeenCalled();
      const keys = load.mock.calls[0][0].entities.map((e: { key: string }) => e.key);
      expect(keys.includes(KEPT_KEY)).toBe(decision === 'approved');
    },
  );

  it('존치 이름 조회가 실패하면 원래 이름의 승인을 따르지 않고 보류한다', async () => {
    const lookupEntityDecision = vi.fn(async (_t: string, name: string) => {
      if (name === NEW) throw new Error('500');
      return 'approved' as const;
    });
    const recordPendingEntity = vi.fn().mockResolvedValue(undefined);
    const { deps, load } = makeDeps([doc(OLD, 0.3)], { lookupEntityDecision, recordPendingEntity });

    await run(deps);

    expect(recordPendingEntity).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0].entities.map((e: { key: string }) => e.key)).not.toContain(KEPT_KEY);
  });

  it('존치 이름 결정이 있으면 원래 이름은 조회하지 않는다', async () => {
    const lookupEntityDecision = vi.fn().mockResolvedValue('rejected');
    const { deps } = makeDeps([doc(OLD, 0.3)], { lookupEntityDecision });

    await run(deps);

    expect(lookupEntityDecision).toHaveBeenCalledTimes(1);
  });

  it('원래 이름이 여럿이면 approved 가 하나라도 있으면 따른다', async () => {
    const OLD2 = '한전';
    const merge: NamedMergeRedirects = {
      redirects: new Map([[OLD_KEY, KEPT_KEY], [entityKey(1, OLD2), KEPT_KEY]]),
      names: MERGE.names,
    };
    const lookupEntityDecision = vi.fn(async (_t: string, name: string) =>
      name === OLD ? 'rejected' as const : name === OLD2 ? 'approved' as const : undefined);
    const { deps, load } = makeDeps([doc(OLD, 0.3), doc(OLD2, 0.3)], {
      lookupEntityDecision, loadRedirects: async () => merge,
    });

    await run(deps);

    expect(load.mock.calls[0][0].entities.map((e: { key: string }) => e.key)).toContain(KEPT_KEY);
  });

  it('합친 적 없는 이름은 결정을 한 번만 조회한다', async () => {
    const lookupEntityDecision = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc('새 조직', 0.3)], { lookupEntityDecision });

    await run(deps);

    expect(lookupEntityDecision).toHaveBeenCalledTimes(1);
  });

  it.each(['approved', 'rejected'] as const)(
    '존치 key 관계 결정이 없으면 원래 key 의 %s 결정을 따른다',
    async (decision) => {
      const lookupRelationDecision = vi.fn(async (s: string) => (s === OLD_KEY ? decision : undefined));
      const recordPendingRelation = vi.fn().mockResolvedValue(undefined);
      const { deps, load } = makeDeps([doc(OLD, undefined, 0.3)], { lookupRelationDecision, recordPendingRelation });

      await run(deps);

      expect(lookupRelationDecision.mock.calls).toEqual([
        [KEPT_KEY, 'MANAGES', FACILITY_KEY], [OLD_KEY, 'MANAGES', FACILITY_KEY],
      ]);
      expect(recordPendingRelation).not.toHaveBeenCalled();
      expect(load.mock.calls[0][0].relations).toHaveLength(decision === 'approved' ? 1 : 0);
    },
  );

  it('한 청크에서 두 이름이 같은 관계를 말하면 간선 하나가 되고 높은 신뢰도를 따른다', async () => {
    const recordPendingRelation = vi.fn().mockResolvedValue(undefined);
    const a = doc(OLD, undefined, 0.3);
    const b = doc(NEW, undefined, 0.9);
    const both = { entities: [a.entities[0], ...b.entities], relations: [...a.relations, ...b.relations] };
    const { deps, load } = makeDeps([both], { recordPendingRelation });

    const summary = await run(deps);

    expect(load.mock.calls[0][0].relations).toEqual([
      { subjectKey: KEPT_KEY, type: 'MANAGES', objectKey: FACILITY_KEY, relationId: 1 },
    ]);
    expect(recordPendingRelation).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ entities: 2, relations: 1 });
  });

  // 존치 이름을 못 쓰는 옛 노드 — 전역 해소가 이름으로 key 를 다시 만들어도 없앤 노드가 생기면 안 된다.
  it.each([
    ['name 이 없는', new Map<string, string>()],
    ['name 이 key 와 안 맞는', new Map([[KEPT_KEY, '다른 이름']])],
  ])('존치 노드가 %s 옛 노드여도 존치 key 로 적재한다', async (_label, names) => {
    const { deps, load } = makeDeps([doc(OLD)], {
      loadRedirects: async () => ({ redirects: MERGE.redirects, names }),
    });

    await run(deps);

    const graph = load.mock.calls[0][0];
    expect(graph.entities.map((e: { key: string }) => e.key).sort()).toEqual([KEPT_KEY, FACILITY_KEY].sort());
    expect(graph.relations).toMatchObject([{ subjectKey: KEPT_KEY, objectKey: FACILITY_KEY }]);
  });

  it('loadRedirects 는 마지막 extract 뒤, 첫 load 전에 한 번 부른다', async () => {
    const order: string[] = [];
    const { deps } = makeDeps([], {
      listChunks: async () => [{ chunkId: 1, content: 'a' }, { chunkId: 2, content: 'b' }],
      extract: async () => { order.push('extract'); return doc(OLD); },
      loadRedirects: async () => { order.push('redirects'); return MERGE; },
      load: async () => { order.push('load'); return { nodes: 0, relations: 0 }; },
    });

    await run(deps);

    expect(order).toEqual(['extract', 'extract', 'redirects', 'load', 'load']);
  });

  it('loadRedirects 가 실패하면 적재하지 않고 reject 한다', async () => {
    const { deps, load } = makeDeps([doc(OLD)], {
      loadRedirects: async () => { throw new Error('neo4j down'); },
    });

    await expect(run(deps)).rejects.toThrow('neo4j down');
    expect(load).not.toHaveBeenCalled();
  });
});
