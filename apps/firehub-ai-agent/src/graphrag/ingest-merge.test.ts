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

    expect(recordPropertyReview).toHaveBeenCalledWith(7, 1, KEPT_KEY, 'Organization', '인원', 'number', '다수', OLD, undefined, undefined);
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

// 리뷰 후속(WD-1909): 비슷한 이름은 추출 표기 그대로 묶은 뒤 돌리고, 옛 거절은 거절된 이름만 언급됐을 때만 따른다.
describe('ingestDataset — 합친 이름의 변형 표기', () => {
  const VARIANT = '한전 (KEPCO) 본사 조직';
  // 적힌 이름끼리는 같은 벡터, 나머지는 서로 직교 — 어느 쌍이 비슷한지 시험마다 정한다.
  function embedSame(...groups: string[][]) {
    const slots: string[] = [];
    return async (texts: string[]) => texts.map((t) => {
      const slot = groups.find((g) => g.includes(t))?.[0] ?? t;
      if (!slots.includes(slot)) slots.push(slot);
      return Array.from({ length: 8 }, (_, i) => (i === slots.indexOf(slot) ? 1 : 0));
    });
  }
  const decidePair = (x: string, y: string, decision: 'approved' | 'rejected') => async (a: string, b: string) =>
    [a, b].includes(x) && [a, b].includes(y) ? decision : undefined;
  const rejectPair = (x: string, y: string) => decidePair(x, y, 'rejected');
  const loadedKeys = (load: ReturnType<typeof vi.fn>) =>
    load.mock.calls.flatMap((c) => c[0].entities.map((e: { key: string }) => e.key));

  it('없앤 이름과만 비슷한 변형은 존치 노드로 간다(다른 청크·더 긴 이름)', async () => {
    const { deps, load } = makeDeps([doc(OLD), doc(VARIANT)], { embed: embedSame([OLD, VARIANT]) });
    await run(deps);
    expect(new Set(loadedKeys(load))).toEqual(new Set([KEPT_KEY, FACILITY_KEY]));
  });

  it('없앤 이름만 있어도 존치 이름과 비슷한 변형은 존치 노드로 간다', async () => {
    const { deps, load } = makeDeps([doc(OLD), doc(VARIANT)], { embed: embedSame([NEW, VARIANT]) });
    await run(deps);
    expect(new Set(loadedKeys(load))).toEqual(new Set([KEPT_KEY, FACILITY_KEY]));
  });

  it('존치 노드가 둘 걸리는 묶음은 서로 합치지 않는다', async () => {
    const OLD_B = '수자원';
    const NEW_B = '한국수자원공사';
    const keptB = entityKey(1, NEW_B);
    const merge: NamedMergeRedirects = {
      redirects: new Map([[OLD_KEY, KEPT_KEY], [entityKey(1, OLD_B), keptB]]),
      names: new Map([[KEPT_KEY, NEW], [keptB, NEW_B]]),
    };
    const { deps, load } = makeDeps([doc(OLD), doc(OLD_B), doc(VARIANT)], {
      embed: embedSame([OLD, OLD_B, VARIANT]), loadRedirects: async () => merge,
    });
    await run(deps);
    expect(new Set(loadedKeys(load))).toEqual(new Set([KEPT_KEY, keptB, entityKey(1, VARIANT), FACILITY_KEY]));
  });

  it('변형과 없앤 이름 사이의 관계는 자기 참조로 남지 않는다', async () => {
    const extraction: ExtractionResult = {
      entities: [{ type: 'Organization', name: OLD }, { type: 'Organization', name: VARIANT }],
      relations: [{ subject: VARIANT, type: 'MANAGES', object: OLD }],
    };
    const { deps, load } = makeDeps([extraction], { embed: embedSame([OLD, VARIANT]) });
    await run(deps);
    expect(load.mock.calls[0][0].relations).toEqual([]);
  });

  it('동의어 판정·검수 등록에는 없앤 이름이 나오지 않는다', async () => {
    // 코사인 0.6 — 근접쌍(LLM 판정·검수 등록) 구간.
    const embed = async (texts: string[]) => texts.map((t) => (t === VARIANT ? [0.6, 0.8] : [1, 0]));
    const link = vi.fn().mockResolvedValue({ same: true, rationale: 'r' });
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const extraction: ExtractionResult = {
      entities: [{ type: 'Organization', name: OLD }, { type: 'Organization', name: VARIANT }],
      relations: [],
    };
    const { deps } = makeDeps([extraction], { embed, link, recordPending });
    await run(deps);
    expect(recordPending).toHaveBeenCalledTimes(1);
    expect(recordPending.mock.calls[0].slice(0, 2).sort()).toEqual([NEW, VARIANT].sort());
    expect(link.mock.calls.flat()).not.toContain(OLD);
  });

  const onlyOldRejected = async (_t: string, name: string) => (name === OLD ? 'rejected' as const : undefined);

  it('거절된 옛 이름과 존치 이름이 함께 나온 저신뢰 엔티티는 검수에 올린다', async () => {
    const recordPendingEntity = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc(OLD, 0.3), doc(NEW, 0.3)], {
      lookupEntityDecision: onlyOldRejected, recordPendingEntity,
    });
    await run(deps);
    expect(recordPendingEntity).toHaveBeenCalledTimes(1);
    expect(recordPendingEntity.mock.calls[0][0]).toMatchObject({ name: NEW });
  });

  it('거절된 옛 이름과 존치 이름이 함께 나온 저신뢰 관계는 검수에 올린다', async () => {
    const recordPendingRelation = vi.fn().mockResolvedValue(undefined);
    const lookupRelationDecision = async (s: string) => (s === OLD_KEY ? 'rejected' as const : undefined);
    const { deps } = makeDeps([doc(OLD, undefined, 0.3), doc(NEW, undefined, 0.3)], {
      lookupRelationDecision, recordPendingRelation,
    });
    await run(deps);
    expect(recordPendingRelation).toHaveBeenCalledTimes(1);
  });

  it('합친 두 이름 사이의 저신뢰 관계는 검수에 올리지 않는다', async () => {
    const recordPendingRelation = vi.fn().mockResolvedValue(undefined);
    const extraction: ExtractionResult = {
      entities: [{ type: 'Organization', name: OLD }, { type: 'Organization', name: NEW }],
      relations: [{ subject: OLD, type: 'MANAGES', object: NEW, confidence: 0.3 }],
    };
    const { deps } = makeDeps([extraction], { recordPendingRelation });
    await run(deps);
    expect(recordPendingRelation).not.toHaveBeenCalled();
  });

  it('검수 큐의 속성은 존치 이름 쪽이 이긴다', async () => {
    const recordPendingEntity = vi.fn().mockResolvedValue(undefined);
    const extraction: ExtractionResult = {
      entities: [
        { type: 'Organization', name: NEW, confidence: 0.3, properties: { 인원: 10 } },
        { type: 'Organization', name: OLD, confidence: 0.3, properties: { 인원: 5 } },
      ],
      relations: [],
    };
    const { deps } = makeDeps([extraction], { recordPendingEntity });
    await run(deps);
    expect(recordPendingEntity.mock.calls[0][0].properties).toEqual({ 인원: 10 });
  });

  it('존치 이름과 다르다고 결정한 변형은 없앤 이름과 비슷해도 합치지 않는다', async () => {
    const lookupDecision = rejectPair(NEW, VARIANT);
    const { deps, load } = makeDeps([doc(OLD), doc(VARIANT)], { embed: embedSame([OLD, VARIANT]), lookupDecision });
    await run(deps);
    expect(loadedKeys(load)).toContain(entityKey(1, VARIANT));
  });

  // 조회 실패는 「결정 없음」으로 넘어가지만, 승인된 것이 빠진 회차일 수 있어 옛 값·검수 항목을 지우면 안 된다(WD-1864).
  const failOn = (...names: string[]) => async (...args: string[]) => {
    if (names.every((n) => args.includes(n))) throw new Error('api down');
    return undefined;
  };
  const near = async (texts: string[]) => texts.map((t) => (t === VARIANT ? [0.6, 0.8] : [1, 0]));
  it.each<[string, ExtractionResult[], Partial<IngestDeps>]>([
    ['존치 이름의 엔티티 결정', [doc(OLD, 0.3)], { lookupEntityDecision: failOn(NEW) }],
    ['없앤 이름의 엔티티 결정', [doc(OLD, 0.3)], { lookupEntityDecision: failOn(OLD) }],
    ['존치 이름과 변형의 동의어 결정', [doc(OLD), doc(VARIANT)],
      { embed: embedSame([OLD, VARIANT]), lookupDecision: failOn(NEW, VARIANT) }],
    ['없앤 이름과 변형의 동의어 결정', [doc(OLD), doc(VARIANT)],
      { embed: near, link: async () => ({ same: false, rationale: '' }), lookupDecision: failOn(OLD, VARIANT) }],
  ])('%s 조회에 실패한 회차에는 빠진 값과 검수 항목을 지우지 않는다', async (_label, extractions, over) => {
    const cleanupLostEvidence = vi.fn().mockResolvedValue({ removed: 0 });
    const removeVanished = vi.fn().mockResolvedValue(0);
    const { deps } = makeDeps(extractions, {
      ...over, cleanupLostEvidence, propertyCleanup: { removeUnread: async () => 0, removeVanished },
    });
    const summary = await run(deps);
    expect(removeVanished).not.toHaveBeenCalled();
    expect(cleanupLostEvidence).not.toHaveBeenCalled();
    expect(summary.propertyCleanup?.skippedReason).toBe('검수 결정 조회 1건에 실패해 정리하지 않았습니다');
  });

  it('읽지 못한 값은 존치 노드의 key 로 넘기고, 같은 묶음이 존치 이름으로 읽었으면 넘기지 않는다', async () => {
    const candidate = { entityType: 'Organization', entityName: OLD, propertyName: '인원', dataType: 'number' as const, rawText: '다수' };
    const readAsKept: ExtractionResult = {
      entities: [{ type: 'Organization', name: OLD }, { type: 'Organization', name: NEW, properties: { 인원: 10 } }],
      relations: [], propertyReviewCandidates: [candidate],
    };
    const removeUnread = vi.fn().mockResolvedValue(0);
    const { deps } = makeDeps([{ ...doc(OLD), propertyReviewCandidates: [candidate] }, readAsKept], {
      recordPropertyReview: async () => {}, propertyCleanup: { removeUnread, removeVanished: async () => 0 },
    });
    await run(deps);
    expect(removeUnread).toHaveBeenCalledWith([{ entityKey: KEPT_KEY, propertyName: '인원', chunkId: 1, dataType: 'number' }]);
  });

  it('이번 적재에서 존치 노드가 된 변형은 동의어 검수에 올리지 않는다', async () => {
    // 없앤 이름~변형은 같고, 존치 이름~변형은 근접쌍(0.6).
    const embed = async (texts: string[]) => texts.map((t) => (t === NEW ? [0.6, 0.8] : [1, 0]));
    const link = vi.fn().mockResolvedValue({ same: true, rationale: 'r' });
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc(OLD), doc(VARIANT)], { embed, link, recordPending });
    await run(deps);
    expect(recordPending).not.toHaveBeenCalled();
    expect(link.mock.calls.length).toBeLessThanOrEqual(1);
  });

  // 없앤 이름(OLD)과 접힌 변형(VARIANT)의 결정 — 둘 다 언급된 저신뢰 항목.
  it.each([
    ['둘 다 거절이면 조용히 보류한다', 'rejected', 'rejected', 0, false],
    ['옛 이름만 거절이면 검수에 올린다', 'rejected', undefined, 1, false],
    ['변형만 승인이면 적재한다', undefined, 'approved', 0, true],
  ] as const)('존치 노드로 접힌 변형의 엔티티 결정 — %s', async (_label, old, variant, queued, loaded) => {
    const recordPendingEntity = vi.fn().mockResolvedValue(undefined);
    const { deps, load } = makeDeps([doc(OLD, 0.3), doc(VARIANT, 0.3)], {
      embed: embedSame([OLD, VARIANT]), recordPendingEntity,
      lookupEntityDecision: async (_t, name) => (name === OLD ? old : name === VARIANT ? variant : undefined),
    });
    await run(deps);
    expect(recordPendingEntity).toHaveBeenCalledTimes(queued);
    expect(loadedKeys(load).includes(KEPT_KEY)).toBe(loaded);
  });

  it.each([
    ['둘 다 거절이면 조용히 보류한다', 'rejected', 'rejected', 0, 0],
    ['옛 이름만 거절이면 검수에 올린다', 'rejected', undefined, 1, 0],
    ['변형만 승인이면 적재한다', undefined, 'approved', 0, 2],
  ] as const)('존치 노드로 접힌 변형의 관계 결정 — %s', async (_label, old, variant, queued, loaded) => {
    const recordPendingRelation = vi.fn().mockResolvedValue(undefined);
    const { deps, load } = makeDeps([doc(OLD, undefined, 0.3), doc(VARIANT, undefined, 0.3)], {
      embed: embedSame([OLD, VARIANT]), recordPendingRelation,
      lookupRelationDecision: async (s) => (s === OLD_KEY ? old : s === entityKey(1, VARIANT) ? variant : undefined),
    });
    await run(deps);
    expect(recordPendingRelation).toHaveBeenCalledTimes(queued);
    expect(load.mock.calls.flatMap((c) => c[0].relations)).toHaveLength(loaded);
  });

  // 검수로 남긴 이름과 비슷한 더 긴 표기(WD-1915) — 없앤 이름이 문서에 없어도 남긴 노드로 가야 한다.
  const LONGER = '한국전력공사 (KEPCO) 본사';
  const LONGER_KEY = entityKey(1, LONGER);

  it.each([[NEW, LONGER], [LONGER, NEW]])(
    '없앤 이름 없이 %s 다음에 %s 가 나와도 존치 노드로 간다',
    async (first, second) => {
      const { deps, load } = makeDeps([doc(first), doc(second)], { embed: embedSame([NEW, LONGER]) });
      await run(deps);
      expect(new Set(loadedKeys(load))).toEqual(new Set([KEPT_KEY, FACILITY_KEY]));
      expect(load.mock.calls.flatMap((c) => c[0].relations.map((r: { subjectKey: string }) => r.subjectKey)))
        .toEqual([KEPT_KEY, KEPT_KEY]);
    },
  );

  it('존치 이름과 다르다고 결정한 더 긴 표기만 따로 남는다', async () => {
    const { deps, load } = makeDeps([doc(NEW), doc(LONGER), doc(VARIANT)], {
      embed: embedSame([NEW, LONGER, VARIANT]), lookupDecision: rejectPair(NEW, LONGER),
    });
    await run(deps);
    expect(new Set(loadedKeys(load))).toEqual(new Set([KEPT_KEY, LONGER_KEY, FACILITY_KEY]));
  });

  it('없앤 이름 없이 존치 노드 둘이 한 묶음이 되어도 서로 합치지 않는다', async () => {
    const NEW_B = '한국수자원공사';
    const keptB = entityKey(1, NEW_B);
    const merge: NamedMergeRedirects = {
      redirects: new Map([[OLD_KEY, KEPT_KEY], [entityKey(1, '수자원'), keptB]]),
      names: new Map([[KEPT_KEY, NEW], [keptB, NEW_B]]),
    };
    const { deps, load } = makeDeps([doc(NEW), doc(NEW_B), doc(LONGER)], {
      embed: embedSame([NEW, NEW_B, LONGER]), loadRedirects: async () => merge,
    });
    await run(deps);
    expect(new Set(loadedKeys(load))).toEqual(new Set([KEPT_KEY, keptB, LONGER_KEY, FACILITY_KEY]));
  });

  it('합친 적 없는 이름끼리는 가장 긴 이름으로 묶인다', async () => {
    const { deps, load } = makeDeps([doc('소방본부'), doc('소방본부 상황실')], {
      embed: embedSame(['소방본부', '소방본부 상황실']),
    });
    await run(deps);
    expect(new Set(loadedKeys(load))).toEqual(new Set([entityKey(1, '소방본부 상황실'), FACILITY_KEY]));
  });

  it('존치 이름만 다른 표기로 나오면 추출 표기를 그대로 적재에 넘긴다', async () => {
    const merge: NamedMergeRedirects = {
      redirects: new Map([[entityKey(1, 'KEPCO'), entityKey(1, 'KEPCO Corp')]]),
      names: new Map([[entityKey(1, 'KEPCO Corp'), 'KEPCO Corp']]),
    };
    const { deps, load } = makeDeps([doc('kepco corp')], { loadRedirects: async () => merge });
    await run(deps);
    expect(load.mock.calls[0][0].entities[0]).toMatchObject({ key: entityKey(1, 'KEPCO Corp'), name: 'kepco corp' });
  });

  it('한 청크에서 속성이 겹치면 존치 이름의 값이 남는다(WD-1915)', async () => {
    const extraction: ExtractionResult = {
      entities: [
        { type: 'Organization', name: NEW, properties: { 인원: 10 } },
        { type: 'Organization', name: LONGER, properties: { 인원: 5, 예산: 7 } },
      ],
      relations: [],
    };
    const { deps, load } = makeDeps([extraction], { embed: embedSame([NEW, LONGER]) });
    await run(deps);
    expect(load.mock.calls[0][0].entities).toHaveLength(1);
    expect(load.mock.calls[0][0].entities[0]).toMatchObject({ key: KEPT_KEY, name: NEW, properties: { 인원: 10, 예산: 7 } });
  });

  it('존치 이름과 더 긴 표기 사이의 관계는 자기 참조로 남지 않는다(WD-1915)', async () => {
    const extraction: ExtractionResult = {
      entities: [{ type: 'Organization', name: NEW }, { type: 'Organization', name: LONGER }],
      relations: [{ subject: LONGER, type: 'MANAGES', object: NEW }],
    };
    const { deps, load } = makeDeps([extraction], { embed: embedSame([NEW, LONGER]) });
    await run(deps);
    expect(load.mock.calls[0][0].relations).toEqual([]);
  });

  // 더 긴 표기와만 근접한(0.6) 다른 이름 — 존치 이름과는 직교한다. 검수는 노드가 있는 이름으로 올라가야 승인할 수 있다.
  const NEAR = '케이이피';
  const nearLonger = async (texts: string[]) => texts.map((t) =>
    (t === LONGER ? [1, 0, 0] : t === NEW ? [0.8, 0.6, 0] : t === NEAR ? [0.6, -0.8, 0] : [0, 0, 1]));

  it('존치 노드로 접힌 더 긴 표기의 동의어 검수는 존치 이름으로 올린다(WD-1915)', async () => {
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc(NEW), doc(LONGER), doc(NEAR)], {
      embed: nearLonger, link: vi.fn().mockResolvedValue({ same: true, rationale: 'r' }), recordPending,
    });
    await run(deps);
    expect(recordPending).toHaveBeenCalledTimes(1);
    expect(recordPending.mock.calls[0].slice(0, 2).sort()).toEqual([NEW, NEAR].sort());
    expect(recordPending.mock.calls[0][6]).toEqual([2, 3]);
  });

  it('존치 이름으로 이미 결정한 쌍은 더 긴 표기로 나와도 다시 올리지 않는다(WD-1915)', async () => {
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc(NEW), doc(LONGER), doc(NEAR)], {
      embed: nearLonger, link: vi.fn().mockResolvedValue({ same: true, rationale: 'r' }), recordPending,
      lookupDecision: rejectPair(NEW, NEAR),
    });
    await run(deps);
    expect(recordPending).not.toHaveBeenCalled();
  });

  // 남긴 노드 이름과 대소문자만 다른 표기로 나오는 문서용.
  const CORP_KEY = entityKey(1, 'KEPCO Corp');
  const CORP_MERGE: NamedMergeRedirects = {
    redirects: new Map([[entityKey(1, 'KEPCO'), CORP_KEY]]), names: new Map([[CORP_KEY, 'KEPCO Corp']]),
  };

  it.each([
    ['다른 청크', [doc('kepco corp'), doc('kepco co')]],
    ['같은 청크', [{ entities: [...doc('kepco corp').entities, ...doc('kepco co').entities], relations: [] }]],
  ])('존치 이름의 다른 표기가 비슷한 이름과 묶여도 추출 표기를 적재에 넘긴다 — %s(WD-1915)', async (_label, docs) => {
    const { deps, load } = makeDeps(docs as ExtractionResult[], {
      embed: embedSame(['kepco corp', 'kepco co']), loadRedirects: async () => CORP_MERGE,
    });
    await run(deps);
    // 적재(loader)가 이 이름을 aliases 에 모은다.
    expect(load.mock.calls[0][0].entities.find((e: { key: string }) => e.key === CORP_KEY)).toMatchObject({ name: 'kepco corp' });
    expect(new Set(loadedKeys(load))).toEqual(new Set([CORP_KEY, FACILITY_KEY]));
  });

  const embedBy = (vectors: Record<string, number[]>) => async (texts: string[]) => texts.map((t) => vectors[t] ?? [0, 0, 1]);
  const linkNames = async (a: string, b: string) => ({ same: true, rationale: `${a}/${b}` });
  const LONGER2 = '한국전력공사 (KEPCO) 나주 본사';

  it.each([
    ['이름을 바꾸지 않은 쌍을 우선한다', [NEW, LONGER, NEAR], [0.7, -0.0167, 0.714], 0.55, NEW, [1, 2, 3]],
    ['모두 바꾼 쌍이면 유사도가 높은 쪽을 남긴다', [NEW, LONGER, LONGER2, NEAR], [0.7, -0.714, 0], 0.7, LONGER, [2, 3, 4]],
  ])('같아진 검수 쌍의 유사도·판정 이유 — %s(WD-1915)', async (_label, names, near, similarity, judged, chunkIds) => {
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps(names.map((n) => doc(n)), {
      embed: embedBy({ [NEW]: [0.8, 0.6, 0], [LONGER]: [1, 0, 0], [LONGER2]: [0.98, 0.199, 0], [NEAR]: near }),
      link: linkNames, recordPending,
    });
    await run(deps);
    expect(recordPending).toHaveBeenCalledTimes(1);
    const args = recordPending.mock.calls[0];
    expect(args.slice(0, 2).sort()).toEqual([NEW, NEAR].sort());
    expect(args[3]).toBeCloseTo(similarity, 1);
    expect(args[4].split('/').sort()).toEqual([judged, NEAR].sort());
    expect([...args[6]].sort()).toEqual(chunkIds);
  });

  it('합친 적 없는 묶음에서 접힌 짧은 이름의 동의어 검수는 대표 이름으로 올린다(WD-1915)', async () => {
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc('소방본부'), doc('소방본부 상황실'), doc(NEAR)], {
      embed: embedBy({ 소방본부: [1, 0, 0], '소방본부 상황실': [0.8, 0.6, 0], [NEAR]: [0.6, -0.8, 0] }),
      link: linkNames, recordPending,
    });
    await run(deps);
    expect(recordPending).toHaveBeenCalledTimes(1);
    expect(recordPending.mock.calls[0].slice(0, 2).sort()).toEqual(['소방본부 상황실', NEAR].sort());
  });

  it('존치 이름이 다른 표기로 나와도 같은 노드 쌍의 동의어 검수는 한 건이다(WD-1915)', async () => {
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps([doc('kepco corp'), doc('kepco corporation'), doc(NEAR)], {
      embed: embedBy({ 'kepco corp': [0.8, 0.6, 0], 'kepco corporation': [1, 0, 0], [NEAR]: [0.7, -0.0167, 0.714] }),
      loadRedirects: async () => CORP_MERGE, link: linkNames, recordPending,
    });
    await run(deps);
    expect(recordPending).toHaveBeenCalledTimes(1);
    expect([...recordPending.mock.calls[0][6]].sort()).toEqual([1, 2, 3]);
  });

  // 승인했는데도 두 이름이 다른 노드면 올려 보낸다 — 새 항목이 될지는 api 가 데이터셋으로 가른다.
  it.each([['approved', 1], ['rejected', 0]] as const)(
    '대표 이름으로 이미 %s 한 쌍이 접힌 이름으로 나오면 검수 등록은 %i건이다(WD-1915)', async (decision, count) => {
      const LONG = '소방본부 상황실';
      const recordPending = vi.fn().mockResolvedValue(undefined);
      const { deps } = makeDeps([doc('소방본부'), doc(LONG), doc(NEAR)], {
        embed: embedBy({ 소방본부: [1, 0, 0], [LONG]: [0.8, 0.6, 0], [NEAR]: [0.6, -0.8, 0] }),
        lookupDecision: decidePair(LONG, NEAR, decision),
        link: linkNames, recordPending,
      });
      await run(deps);
      expect(recordPending).toHaveBeenCalledTimes(count);
    },
  );
});
