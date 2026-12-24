import { describe, it, expect, vi, afterEach } from 'vitest';
import { ingestDataset, IngestDeps } from './ingest.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { PropertyPruneError } from './property-cleanup.js';
import { entityKey } from './resolver.js';
import { withCauseProperties } from './__fixtures__/ontology.js';

// 이름 문자열을 그대로 결정적 벡터로 만드는 mock embed. 동일 이름은 항상 동일 벡터 →
// 코사인 1.0으로 자기 자신과만 병합되고, 서로 다른 이름은 병합되지 않는다(순수 오케스트레이션 검증 목적).
const mockEmbed = vi.fn(async (texts: string[]) => texts.map((t) => {
  let h = 0;
  for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) % 1000;
  return [h, 1000 - h, 1];
}));

describe('ingestDataset', () => {
  it('2단계(수집→전역 해소→적재)로 오케스트레이션하고 distinct canonical 카운트를 반환한다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 2, relations: 1 });
    const deps: IngestDeps = {
      listChunks: vi.fn().mockResolvedValue([
        { chunkId: 10, content: 'c1' }, { chunkId: 11, content: 'c2' },
      ]),
      // 두 청크 모두 같은 이름의 엔티티(A, B)를 추출 → 청크 간 중복.
      extract: vi.fn().mockResolvedValue({
        entities: [{ type: 'Incident', name: 'A' }, { type: 'Cause', name: 'B' }],
        relations: [{ subject: 'A', type: 'CAUSED_BY', object: 'B' }],
      }),
      load,
      embed: mockEmbed,
    };
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);

    expect(deps.extract).toHaveBeenCalledTimes(2);
    // load는 청크별로 호출되며, remap된 그래프와 현재 온톨로지 schemaVersion, ontologyId를 받는다(5-4, #678).
    // 출처에는 데이터셋과 지금 묶음 전체가 함께 실린다(WD-1864).
    for (const chunkId of [10, 11]) {
      expect(load).toHaveBeenCalledWith(
        expect.anything(), { datasetId: 7, chunkId, datasetChunkIds: [10, 11] }, CORE_ONTOLOGY.schemaVersion, 99,
      );
    }
    expect(mockEmbed).toHaveBeenCalled();

    // 청크 간 동일 엔티티(A, B)가 중복 추출되었으므로 distinct canonical 엔티티는 2개, 관계는 1개.
    expect(summary).toEqual({ datasetId: 7, chunks: 2, entities: 2, relations: 1, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 } });
  });

  // WD-1672: 전역 해소의 canonical 재작성(applyCanonicalMap)을 거쳐도 relationId 가 load 로 전달돼야 한다.
  it('load 가 받는 그래프의 관계에 relationId 가 실려 있다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 2, relations: 1 });
    const deps: IngestDeps = {
      listChunks: vi.fn().mockResolvedValue([{ chunkId: 10, content: 'c1' }]),
      extract: vi.fn().mockResolvedValue({
        entities: [{ type: 'Incident', name: 'A' }, { type: 'Cause', name: 'B' }],
        relations: [{ subject: 'A', type: 'CAUSED_BY', object: 'B' }],
      }),
      load,
      embed: mockEmbed,
    };
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    const graph = load.mock.calls[0][0];
    expect(graph.relations).toHaveLength(1);
    expect(graph.relations[0].relationId).toBe(2); // CORE_ONTOLOGY 의 Incident-CAUSED_BY->Cause
  });

  // #678: mergeGraph가 ontologyId를 SET하려면 ingestDataset이 deps.load에 4번째 인자로 전달해야 한다.
  it('ingestDataset은 load에 ontologyId를 전달한다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 1, relations: 0 });
    const deps: IngestDeps = {
      listChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'c1' }]),
      extract: vi.fn().mockResolvedValue({ entities: [{ type: 'Incident', name: 'A' }], relations: [] }),
      load,
      embed: mockEmbed,
    };
    await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);

    expect(load).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), 99);
  });

  it('추출 결과가 비어있는 청크가 있어도 계속 진행한다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const deps: IngestDeps = {
      listChunks: vi.fn().mockResolvedValue([
        { chunkId: 1, content: 'empty' }, { chunkId: 2, content: 'c2' },
      ]),
      extract: vi.fn()
        .mockResolvedValueOnce({ entities: [], relations: [] })
        .mockResolvedValueOnce({ entities: [{ type: 'Incident', name: 'X' }], relations: [] }),
      load,
      embed: mockEmbed,
    };
    const summary = await ingestDataset(deps, 8, CORE_ONTOLOGY, 99);
    expect(summary.entities).toBe(1);
    expect(summary.chunks).toBe(2);
  });

  it('IngestDeps.link 가 주어지면 buildCanonicalMap 에 전달된다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 1, relations: 0 });
    const link = vi.fn().mockResolvedValue({ same: false, rationale: '' });
    const deps: IngestDeps = {
      listChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'c1' }]),
      extract: vi.fn().mockResolvedValue({
        entities: [
          { type: 'Cause', name: '전기적 요인' },
          { type: 'Cause', name: '분전반의 누전' },
        ],
        relations: [],
      }),
      load,
      // 두 이름이 코사인 0.5~0.78 구간에 들어오도록 고정 벡터.
      embed: vi.fn(async (texts: string[]) => texts.map((t) =>
        (t === '전기적 요인' ? [1, 0, 0] : [0.6, 0.6, 0]))),
      link,
    };
    await ingestDataset(deps, 9, CORE_ONTOLOGY, 99);

    expect(link).toHaveBeenCalledWith('전기적 요인', '분전반의 누전', 'Cause');
  });

  it('deps.lookupDecision/recordPending을 buildCanonicalMap에 전달한다', async () => {
    const lookupDecision = vi.fn().mockResolvedValue(undefined);
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const link = vi.fn().mockResolvedValue({ same: false, rationale: '' });
    const deps: IngestDeps = {
      listChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'x' }]),
      extract: vi.fn().mockResolvedValue({ entities: [], relations: [] }),
      load: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
      embed: vi.fn().mockResolvedValue([]),
      link,
      lookupDecision,
      recordPending,
    };
    await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);
    // 근접쌍이 없는(엔티티 0개) 케이스라 lookupDecision/recordPending이 호출되지 않을 수 있다 —
    // 이 테스트는 buildCanonicalMap 호출 자체에 deps가 실려가는지(타입 오류 없이 통과하는지)만 확인한다.
    expect(deps.load).toHaveBeenCalled();
  });

  it('정규화 실패 후보를 canonical key로 바인딩해 recordPropertyReview를 호출한다', async () => {
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const deps: IngestDeps = {
      listChunks: async () => [{ chunkId: 7, content: 'c' }],
      extract: async () => ({
        entities: [{ type: 'Incident', name: '창고 화재' }],
        relations: [],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: '창고 화재', propertyName: '피해액', dataType: 'number', rawText: '수천만원대' },
        ],
      }),
      load: async () => ({ nodes: 1, relations: 0 }),
      embed: async (texts: string[]) => texts.map(() => [1, 0, 0]),
      recordPropertyReview,
    };
    await ingestDataset(deps, 42, CORE_ONTOLOGY, 99);

    // Incident는 exact 정책 → canonical=자기자신. 최종 key = entityKey(typeId, '창고 화재').
    const expectedKey = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), '창고 화재');
    // 마지막 인자 = 추출된 원래 표기(entityName, WD-1643) — 검수 화면 표시용.
    expect(recordPropertyReview).toHaveBeenCalledWith(42, 7, expectedKey, 'Incident', '피해액', 'number', '수천만원대', '창고 화재', undefined, undefined);
  });

  it('후보의 추출 원래 표기(entityName)를 마지막 인자로 넘기되 entityKey 인자는 정규화 키 그대로다 (WD-1643)', async () => {
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const deps: IngestDeps = {
      listChunks: async () => [{ chunkId: 3, content: 'c' }],
      extract: async () => ({
        entities: [{ type: 'Incident', name: 'Fire Station A' }],
        relations: [],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: 'Fire Station A', propertyName: '피해액', dataType: 'number', rawText: '수천만원대' },
        ],
      }),
      load: async () => ({ nodes: 1, relations: 0 }),
      embed: async (texts: string[]) => texts.map(() => [1, 0, 0]),
      recordPropertyReview,
    };
    await ingestDataset(deps, 42, CORE_ONTOLOGY, 99);

    const expectedKey = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'Fire Station A');
    expect(recordPropertyReview).toHaveBeenCalledTimes(1);
    const args = recordPropertyReview.mock.calls[0];
    // 8번째(index 7) 인자가 원래 표기, entityKey(index 2)는 기존과 동일한 정규화 키여야 한다.
    expect(args[7]).toBe('Fire Station A');
    expect(args[2]).toBe(expectedKey);
    expect(args[2]).not.toBe('Fire Station A');
  });

  it('후보의 단위(unit)를 recordPropertyReview 의 마지막 인자로 넘긴다 (WD-1900)', async () => {
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const deps: IngestDeps = {
      listChunks: async () => [{ chunkId: 3, content: 'c' }],
      extract: async () => ({
        entities: [{ type: 'Incident', name: '창고 화재' }],
        relations: [],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: '창고 화재', propertyName: '피해액', dataType: 'number', rawText: '수천만원대', unit: '만원' },
        ],
      }),
      load: async () => ({ nodes: 1, relations: 0 }),
      embed: async (texts: string[]) => texts.map(() => [1, 0, 0]),
      recordPropertyReview,
    };
    await ingestDataset(deps, 42, CORE_ONTOLOGY, 99);

    expect(recordPropertyReview.mock.calls[0][8]).toBe('만원');
  });

  it('후보의 속성 id(propertyId)를 recordPropertyReview 의 열 번째 인자로 넘긴다 (WD-1920)', async () => {
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const deps: IngestDeps = {
      listChunks: async () => [{ chunkId: 3, content: 'c' }],
      extract: async () => ({
        entities: [{ type: 'Incident', name: '창고 화재' }],
        relations: [],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: '창고 화재', propertyName: '피해액', dataType: 'number', rawText: '수천만원대', propertyId: 8 },
        ],
      }),
      load: async () => ({ nodes: 1, relations: 0 }),
      embed: async (texts: string[]) => texts.map(() => [1, 0, 0]),
      recordPropertyReview,
    };
    await ingestDataset(deps, 42, CORE_ONTOLOGY, 99);

    expect(recordPropertyReview.mock.calls[0][9]).toBe(8);
  });

  it('임베딩 클러스터링으로 canonical 이름이 원본과 달라져도(리매핑) recordPropertyReview는 canonical key로 호출된다', async () => {
    // Equipment는 'embedding' 정책 타입 — 표기가 달라도 유사도로 병합될 수 있다.
    // 이 테스트만을 위해 Equipment에 number 속성을 임시로 추가한 온톨로지(CORE_ONTOLOGY 확장)를 사용한다.
    const testOntology = {
      ...CORE_ONTOLOGY,
      entities: CORE_ONTOLOGY.entities.map((e) => (e.type === 'Equipment'
        ? { ...e, properties: [{ name: '설치연도', description: '설비 설치 연도', dataType: 'number' as const }] }
        : e)),
    };
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const shortName = '펌프';
    const longName = '소화펌프 설비A'; // 더 긴 이름 → pickCanonicalName 규칙상 canonical로 선택됨.
    const deps: IngestDeps = {
      listChunks: async () => [{ chunkId: 5, content: 'c' }],
      extract: async () => ({
        entities: [{ type: 'Equipment', name: shortName }, { type: 'Equipment', name: longName }],
        relations: [],
        // 후보는 정규화 실패 당시의 원본(로컬, 짧은) 이름을 담고 있다.
        propertyReviewCandidates: [
          { entityType: 'Equipment', entityName: shortName, propertyName: '설치연도', dataType: 'number', rawText: '약 10년전' },
        ],
      }),
      load: async () => ({ nodes: 2, relations: 0 }),
      // 두 이름 모두 동일 벡터를 반환 → 코사인 1.0(≥0.78) → 하나의 클러스터로 병합.
      embed: async (texts: string[]) => texts.map(() => [1, 0, 0]),
      recordPropertyReview,
    };
    await ingestDataset(deps, 42, testOntology, 99);

    const canonicalKey = entityKey(entityTypeId(testOntology, 'Equipment'), longName);
    const localKey = entityKey(entityTypeId(testOntology, 'Equipment'), shortName);

    // 판별 포인트: finalKey(canonical, 긴 이름 기준)로 호출되어야 하고, localKey(원본 짧은 이름)로는 호출되면 안 된다.
    // entityName 은 리매핑 전 추출 원래 표기(짧은 이름) 그대로 전달된다(WD-1643).
    expect(recordPropertyReview).toHaveBeenCalledWith(42, 5, canonicalKey, 'Equipment', '설치연도', 'number', '약 10년전', shortName, undefined, undefined);
    expect(recordPropertyReview).not.toHaveBeenCalledWith(42, 5, localKey, 'Equipment', '설치연도', 'number', '약 10년전', shortName, undefined, undefined);
  });

  it('recordPropertyReview 미주입 시 후보가 있어도 에러 없이 넘어간다(하위호환)', async () => {
    const deps: IngestDeps = {
      listChunks: async () => [{ chunkId: 1, content: 'c' }],
      extract: async () => ({ entities: [{ type: 'Incident', name: 'x' }], relations: [],
        propertyReviewCandidates: [{ entityType: 'Incident', entityName: 'x', propertyName: '피해액', dataType: 'number', rawText: '?' }] }),
      load: async () => ({ nodes: 1, relations: 0 }),
      embed: async (t: string[]) => t.map(() => [1, 0, 0]),
    };
    await expect(ingestDataset(deps, 1, CORE_ONTOLOGY, 99)).resolves.toBeDefined();
  });

  it('동의어 근접쌍 등록 시 datasetId와 두 이름 청크의 합집합(dedup)을 recordPending에 전달한다', async () => {
    // Cause는 embedding 정책 타입 — 근접쌍(코사인 0.5~0.78) + link same:true 경로로 recordPending이 호출된다.
    // 두 이름을 서로 다른 청크에서 추출시켜, 합집합이 양쪽 chunkId를 모두 포함하는지(=인덱스 정렬 운반)를 판별한다.
    const recordPending = vi.fn().mockResolvedValue(undefined);
    const link = vi.fn().mockResolvedValue({ same: true, rationale: '동의어로 보임' });
    const lookupDecision = vi.fn().mockResolvedValue(undefined);
    let call = 0;
    const deps: IngestDeps = {
      // 청크 10: '전기적 요인' / 청크 20: '분전반의 누전' — 이름이 청크별로 분리됨.
      listChunks: async () => [{ chunkId: 10, content: 'c10' }, { chunkId: 20, content: 'c20' }],
      extract: async () => {
        call += 1;
        return call === 1
          ? { entities: [{ type: 'Cause', name: '전기적 요인' }], relations: [] }
          : { entities: [{ type: 'Cause', name: '분전반의 누전' }], relations: [] };
      },
      load: async () => ({ nodes: 1, relations: 0 }),
      // 근접쌍 벡터: 코사인 ≈0.707 (∈[0.5,0.78)).
      embed: async (texts: string[]) => texts.map((t) => (t === '전기적 요인' ? [1, 0, 0] : [0.6, 0.6, 0])),
      link,
      lookupDecision,
      recordPending,
    };
    await ingestDataset(deps, 99, CORE_ONTOLOGY, 99);

    // 판별 포인트: datasetId=99, 그리고 sourceChunkIds가 양쪽 청크(10,20)를 모두 포함해야 한다.
    expect(recordPending).toHaveBeenCalledTimes(1);
    const args = recordPending.mock.calls[0];
    expect(args[5]).toBe(99); // datasetId
    expect([...args[6]].sort((a: number, b: number) => a - b)).toEqual([10, 20]); // sourceChunkIds 합집합
  });
});

// ── 저신뢰 엔티티 보류 + lookup 3분기 + 관계 수집 (엔티티 검수 슬라이스, Task 2) ──
import { ResolvedGraph } from './resolver.js';
import { ExtractedEntity, ExtractedRelation, ExtractionResult } from './ontology.js';

// recordPendingEntity에 전달되는 item 형태 — IngestDeps 선언에서 그대로 파생(중복 정의 방지).
type PendingItem = Parameters<NonNullable<IngestDeps['recordPendingEntity']>>[0];

// 각 이름이 서로 다른 벡터를 갖도록(임베딩 클러스터 병합 방지 — 이 테스트는 confidence 필터만 검증).
function orthogonalEmbed(texts: string[]): Promise<number[][]> {
  return Promise.resolve(texts.map((_, i) => texts.map((_, j) => (i === j ? 1 : 0))));
}
// chunkId별 추출 결과를 주입하는 extract mock.
function extractFrom(map: Record<string, { entities: ExtractedEntity[]; relations?: ExtractedRelation[] }>) {
  return (text: string) => Promise.resolve({ entities: map[text]?.entities ?? [], relations: map[text]?.relations ?? [] });
}

function baseDeps(over: Partial<IngestDeps>, loads: ResolvedGraph[], pending: PendingItem[]): IngestDeps {
  return {
    listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }]),
    extract: extractFrom({}),
    load: (g) => { loads.push(g); return Promise.resolve({ nodes: g.entities.length, relations: g.relations.length }); },
    embed: orthogonalEmbed,
    recordPendingEntity: (item) => { pending.push(item); return Promise.resolve(); },
    ...over,
  };
}

describe('ingestDataset 저신뢰 보류', () => {
  it('전원 고신뢰면 아무것도 보류하지 않고 그래프가 이전과 동일하다(판별)', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '누전', confidence: 0.9 },
        { type: 'Cause', name: '과부하', confidence: 0.8 },
      ], relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하' }] } }),
    }, loads, pending);
    // CAUSED_BY는 CORE_ONTOLOGY에서 Incident->Cause만 허용 트리플이지만, 이 mock 경로는
    // extractor를 거치지 않고 resolveExtraction에 직접 주입되며 resolveExtraction은 허용 트리플을
    // 검사하지 않고 두 끝점 이름이 해소되는지만 확인하므로 관계가 그대로 유지된다.
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    const loadedKeys = loads.flatMap((g) => g.entities.map((e) => e.name));
    expect(loadedKeys).toEqual(expect.arrayContaining(['누전', '과부하']));
    // 관계도 그대로 적재되어야 "그래프가 이전과 완전히 동일"이 성립한다(관계 드롭 회귀 방지).
    expect(loads.flatMap((g) => g.relations)).toHaveLength(1);
    expect(pending).toHaveLength(0);
  });

  it('저신뢰 엔티티는 적재에서 제외되고 큐에 등록된다', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      lookupEntityDecision: () => Promise.resolve(undefined),
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '노후배선', confidence: 0.3, reason: '추론' },
      ] } }),
    }, loads, pending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(loads.flatMap((g) => g.entities)).toHaveLength(0);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ entityType: 'Cause', name: '노후배선', confidence: 0.3, reason: '추론', datasetId: 122 });
    expect(pending[0].sourceChunkIds).toEqual([1]);
  });

  // WD-1922: 검수 대기 중 속성 이름이 바뀌어도 승인이 지금 이름을 찾도록 정의 id 를 함께 싣는다.
  const withPropertyIds = (ids: { 피해액?: number }) => withCauseProperties([
    { name: '피해액', description: '', dataType: 'number', ...(ids.피해액 ? { id: ids.피해액 } : {}) },
    { name: '용도', description: '', dataType: 'text' },
  ]);
  const pendingWithProperties = async (ids: { 피해액?: number }) => {
    const pending: PendingItem[] = [];
    const deps = baseDeps({
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '노후배선', confidence: 0.3, properties: { 피해액: '100', 용도: '주거' } },
      ] } }),
    }, [], pending);
    await ingestDataset(deps, 122, withPropertyIds(ids), 99);
    return pending[0];
  };

  it('검수 항목에 id 를 아는 속성의 propertyIds 만 싣는다 (WD-1922)', async () => {
    const item = await pendingWithProperties({ 피해액: 7 });
    expect(Object.keys(item.properties ?? {})).toEqual(['피해액', '용도']);
    expect(item.propertyIds).toEqual({ 피해액: 7 });
  });

  it('id 를 아는 속성이 없으면 propertyIds 키 자체가 없다 (WD-1922)', async () => {
    const item = await pendingWithProperties({});
    expect(item.properties).toBeDefined();
    expect('propertyIds' in item).toBe(false);
  });

  it('집계 confidence=max — 다른 청크의 고신뢰 mention이 flag를 해제한다(오름차순 0.4→0.9)', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
      lookupEntityDecision: () => Promise.resolve(undefined),
      extract: extractFrom({
        c1: { entities: [{ type: 'Cause', name: '누전', confidence: 0.4 }] },
        c2: { entities: [{ type: 'Cause', name: '누전', confidence: 0.9 }] },
      }),
    }, loads, pending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(loads.flatMap((g) => g.entities).some((e) => e.name === '누전')).toBe(true);
    expect(pending).toHaveLength(0);
  });

  // Task 1 리뷰 갭 보완: "max"와 "마지막 값 우선(last-write-wins)"을 구분하기 위해
  // 내림차순(chunk1=0.9 → chunk2=0.4) 순서에서도 여전히 적재되는지(=max가 유지되는지) 검증한다.
  it('집계 confidence=max — 내림차순(0.9→0.4)에서도 max 유지로 적재된다(last-write-wins 아님을 증명)', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
      lookupEntityDecision: () => Promise.resolve(undefined),
      extract: extractFrom({
        c1: { entities: [{ type: 'Cause', name: '누전', confidence: 0.9 }] },
        c2: { entities: [{ type: 'Cause', name: '누전', confidence: 0.4 }] },
      }),
    }, loads, pending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(loads.flatMap((g) => g.entities).some((e) => e.name === '누전')).toBe(true);
    expect(pending).toHaveLength(0);
  });

  it('lookup 3분기 — approved는 적재, rejected는 조용히 보류, none은 큐', async () => {
    for (const [decision, expectLoaded, expectQueued] of [
      ['approved', true, false], ['rejected', false, false], [undefined, false, true],
    ] as const) {
      const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
      const deps = baseDeps({
        lookupEntityDecision: () => Promise.resolve(decision),
        extract: extractFrom({ c1: { entities: [{ type: 'Cause', name: '노후배선', confidence: 0.3 }] } }),
      }, loads, pending);
      await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
      expect(loads.flatMap((g) => g.entities).some((e) => e.name === '노후배선')).toBe(expectLoaded);
      expect(pending.length > 0).toBe(expectQueued);
    }
  });

  it('보류 엔티티가 끌린 관계는 적재에서 제외되고 payload.relations에 수집된다', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      lookupEntityDecision: () => Promise.resolve(undefined),
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '노후배선', confidence: 0.3 },   // 보류
        { type: 'Cause', name: '과부하', confidence: 0.9 },     // 적재
      ], relations: [{ subject: '노후배선', type: 'CAUSED_BY', object: '과부하' }] } }),
    }, loads, pending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    // 관계는 보류 끝점을 포함하므로 적재 안 됨.
    expect(loads.flatMap((g) => g.relations)).toHaveLength(0);
    expect(pending).toHaveLength(1);
    expect(pending[0].relations).toEqual([{ relType: 'CAUSED_BY', direction: 'out', otherKey: expect.stringContaining('과부하') }]);
  });
});

// ── 저신뢰 관계 보류 + lookup 3분기 + 끝점 우선 (관계 검수 슬라이스, Task 2) ──
// recordPendingRelation에 전달되는 item 형태 — IngestDeps 선언에서 그대로 파생(중복 정의 방지).
type RelPendingItem = Parameters<NonNullable<IngestDeps['recordPendingRelation']>>[0];

describe('ingestDataset 저신뢰 관계 보류', () => {
  function relDeps(over: Partial<IngestDeps>, loads: ResolvedGraph[], relPending: RelPendingItem[]): IngestDeps {
    return {
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }]),
      extract: extractFrom({}),
      load: (g) => { loads.push(g); return Promise.resolve({ nodes: g.entities.length, relations: g.relations.length }); },
      embed: orthogonalEmbed,
      recordPendingRelation: (item) => { relPending.push(item); return Promise.resolve(); },
      ...over,
    };
  }
  const ENT = (name: string) => ({ type: 'Cause', name, confidence: 0.9 }); // 끝점은 항상 고신뢰(적재)

  it('전원 고신뢰 관계면 아무것도 보류하지 않고 엣지가 이전과 동일하다(판별)', async () => {
    const loads: ResolvedGraph[] = []; const relPending: RelPendingItem[] = [];
    const deps = relDeps({ extract: extractFrom({ c1: { entities: [ENT('누전'), ENT('과부하')],
      relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: 0.9 }] } }) }, loads, relPending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(loads.flatMap((g) => g.relations)).toHaveLength(1);
    expect(relPending).toHaveLength(0);
  });

  it('저신뢰 관계(양 끝점 고신뢰)는 엣지 적재에서 제외되고 큐에 등록된다', async () => {
    const loads: ResolvedGraph[] = []; const relPending: RelPendingItem[] = [];
    const deps = relDeps({ lookupRelationDecision: () => Promise.resolve(undefined),
      extract: extractFrom({ c1: { entities: [ENT('누전'), ENT('과부하')],
        relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: 0.3, reason: '추론' }] } }) }, loads, relPending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(loads.flatMap((g) => g.entities).length).toBe(2);       // 끝점 엔티티는 적재
    expect(loads.flatMap((g) => g.relations)).toHaveLength(0);     // 저신뢰 엣지는 미적재
    expect(relPending).toHaveLength(1);
    expect(relPending[0]).toMatchObject({ relType: 'CAUSED_BY', confidence: 0.3, reason: '추론', datasetId: 122 });
    expect(relPending[0].subjectName).toBe('누전');
    expect(relPending[0].objectName).toBe('과부하');
    expect(relPending[0].sourceChunkIds).toEqual([1]);
  });

  it('집계 max — 다른 청크 고신뢰 mention이 관계 flag를 해제한다(오름/내림차순)', async () => {
    for (const [c1conf, c2conf] of [[0.4, 0.9], [0.9, 0.4]] as const) {
      const loads: ResolvedGraph[] = []; const relPending: RelPendingItem[] = [];
      const deps = relDeps({
        listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
        lookupRelationDecision: () => Promise.resolve(undefined),
        extract: extractFrom({
          c1: { entities: [ENT('누전'), ENT('과부하')], relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: c1conf }] },
          c2: { entities: [ENT('누전'), ENT('과부하')], relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: c2conf }] },
        }),
      }, loads, relPending);
      await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
      expect(loads.flatMap((g) => g.relations).length > 0).toBe(true);
      expect(relPending).toHaveLength(0);
    }
  });

  it('lookup 3분기 — approved 적재/rejected 조용히 보류/none 보류+큐', async () => {
    for (const [decision, loaded, queued] of [['approved', true, false], ['rejected', false, false], [undefined, false, true]] as const) {
      const loads: ResolvedGraph[] = []; const relPending: RelPendingItem[] = [];
      const deps = relDeps({ lookupRelationDecision: () => Promise.resolve(decision),
        extract: extractFrom({ c1: { entities: [ENT('누전'), ENT('과부하')],
          relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: 0.3 }] } }) }, loads, relPending);
      await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
      expect(loads.flatMap((g) => g.relations).length > 0).toBe(loaded);
      expect(relPending.length > 0).toBe(queued);
    }
  });

  it('끝점 우선 — 끝점 엔티티가 보류된 저신뢰 관계는 relation 큐에 안 들어간다', async () => {
    const loads: ResolvedGraph[] = []; const relPending: RelPendingItem[] = []; const entPending: PendingItem[] = [];
    const deps = relDeps({
      lookupEntityDecision: () => Promise.resolve(undefined),
      lookupRelationDecision: () => Promise.resolve(undefined),
      recordPendingEntity: (item) => { entPending.push(item); return Promise.resolve(); },
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '노후배선', confidence: 0.3 },   // 끝점 엔티티 보류(슬라이스1)
        { type: 'Cause', name: '과부하', confidence: 0.9 },
      ], relations: [{ subject: '노후배선', type: 'CAUSED_BY', object: '과부하', confidence: 0.3 }] } }),
    }, loads, relPending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    // 관계는 끝점(노후배선)이 엔티티-보류라 슬라이스1이 지배 → relation 큐 X(엔티티 payload에 수집됨).
    expect(relPending).toHaveLength(0);
    expect(entPending).toHaveLength(1);
    expect(entPending[0].relations.length).toBe(1);
  });
});

describe('ingestDataset 검수 대기 기록의 타입 id·relationId (WD-1672)', () => {
  it('엔티티 대기 페이로드에 entityTypeId 가, 딸린 정의된 관계에 relationId 가 실린다(주어/목적어 방향 모두)', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      lookupEntityDecision: () => Promise.resolve(undefined),
      extract: extractFrom({ c1: { entities: [
        { type: 'Incident', name: '본관화재', confidence: 0.3 },   // 보류 — 관계의 주어
        { type: 'Building', name: '본관', confidence: 0.3 },        // 보류 — 관계의 목적어
      ], relations: [{ subject: '본관화재', type: 'OCCURRED_AT', object: '본관', confidence: 0.9 }] } }),
    }, loads, pending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    const inc = pending.find((p) => p.entityType === 'Incident')!;
    const bld = pending.find((p) => p.entityType === 'Building')!;
    expect(inc.entityTypeId).toBe(entityTypeId(CORE_ONTOLOGY, 'Incident'));
    expect(bld.entityTypeId).toBe(entityTypeId(CORE_ONTOLOGY, 'Building'));
    expect(inc.relations).toEqual([expect.objectContaining({ direction: 'out', relType: 'OCCURRED_AT', relationId: 1 })]);
    expect(bld.relations).toEqual([expect.objectContaining({ direction: 'in', relType: 'OCCURRED_AT', relationId: 1 })]);
  });

  it('정의 없는 관계는 relationId 키 자체가 없다(엔티티 페이로드)', async () => {
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const deps = baseDeps({
      lookupEntityDecision: () => Promise.resolve(undefined),
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '노후배선', confidence: 0.3 },
        { type: 'Cause', name: '과부하', confidence: 0.9 },
      ], relations: [{ subject: '노후배선', type: 'CAUSED_BY', object: '과부하', confidence: 0.9 }] } }),
    }, loads, pending);
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(pending[0].entityTypeId).toBe(entityTypeId(CORE_ONTOLOGY, 'Cause'));
    expect(pending[0].relations).toHaveLength(1);
    expect('relationId' in pending[0].relations[0]).toBe(false);
  });

  it('관계 대기 페이로드에 relationId 가 실린다', async () => {
    const loads: ResolvedGraph[] = []; const relPending: RelPendingItem[] = [];
    const deps: IngestDeps = {
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }]),
      extract: extractFrom({ c1: { entities: [
        { type: 'Incident', name: '본관화재', confidence: 0.9 }, { type: 'Building', name: '본관', confidence: 0.9 },
      ], relations: [{ subject: '본관화재', type: 'OCCURRED_AT', object: '본관', confidence: 0.3 }] } }),
      load: (g) => { loads.push(g); return Promise.resolve({ nodes: g.entities.length, relations: g.relations.length }); },
      embed: orthogonalEmbed,
      lookupRelationDecision: () => Promise.resolve(undefined),
      recordPendingRelation: (item) => { relPending.push(item); return Promise.resolve(); },
    };
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(relPending).toHaveLength(1);
    expect(relPending[0].relationId).toBe(1);
  });

  it('정의 없는 관계의 관계 대기 페이로드에는 relationId 키가 없다', async () => {
    const relPending: RelPendingItem[] = [];
    const deps: IngestDeps = {
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }]),
      extract: extractFrom({ c1: { entities: [
        { type: 'Cause', name: '누전', confidence: 0.9 }, { type: 'Cause', name: '과부하', confidence: 0.9 },
      ], relations: [{ subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: 0.3 }] } }),
      load: (g) => Promise.resolve({ nodes: g.entities.length, relations: g.relations.length }),
      embed: orthogonalEmbed,
      lookupRelationDecision: () => Promise.resolve(undefined),
      recordPendingRelation: (item) => { relPending.push(item); return Promise.resolve(); },
    };
    await ingestDataset(deps, 122, CORE_ONTOLOGY, 99);
    expect(relPending).toHaveLength(1);
    expect('relationId' in relPending[0]).toBe(false);
  });
});

describe('ingestDataset 적재 마무리 맞추기(WD-1657)', () => {
  const rec0 = { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 };
  // 시작 버전보다 올라간 온톨로지 — 적재 도중 UI 에서 온톨로지가 바뀐 상황.
  const bumped = { ...CORE_ONTOLOGY, schemaVersion: CORE_ONTOLOGY.schemaVersion + 1 };

  it('reconcile 을 안 주면 요약의 reconciled 는 모두 0', async () => {
    const deps = baseDeps({ extract: extractFrom({ c1: { entities: [{ type: 'Incident', name: 'A' }] } }), listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }]) }, [], []);
    const summary = await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);
    expect(summary.reconciled).toEqual(rec0);
  });

  it('버전이 올라가면 적재된 key 집합(보류 key 제외)으로 맞추고 결과를 요약에 싣는다', async () => {
    const reconcile = vi.fn().mockResolvedValue({ deleted: 1, renamed: 2 });
    const reconcileEdges = vi.fn().mockResolvedValue({ edgesDeleted: 0, edgesRenamed: 0 });
    const refetchOntology = vi.fn().mockResolvedValue(bumped);
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }]),
      extract: extractFrom({ c1: { entities: [
        { type: 'Incident', name: 'A', confidence: 0.9 },
        { type: 'Cause', name: 'B', confidence: 0.2 }, // 저신뢰 → 보류
      ] } }),
      reconcile: { refetchOntology, reconcile, reconcileEdges },
    }, [], []);
    const summary = await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);

    const keyA = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'A');
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledWith([keyA], bumped);
    expect(summary.reconciled).toEqual({ deleted: 1, renamed: 2, edgesDeleted: 0, edgesRenamed: 0 });
  });

  // WD-1672: 쓴 간선(보류로 걸러진 것 제외)이 relationId 와 함께 reconcileEdges 로 전달된다.
  it('버전이 올라가면 적재된 간선만 WrittenEdge 로 맞추고 요약에 간선 건수를 싣는다', async () => {
    const reconcileEdges = vi.fn().mockResolvedValue({ edgesDeleted: 1, edgesRenamed: 0 });
    const reconcile = vi.fn().mockResolvedValue({ deleted: 0, renamed: 0 });
    const loads: ResolvedGraph[] = [];
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
      extract: extractFrom({
        c1: { entities: [{ type: 'Incident', name: 'A', confidence: 0.9 }, { type: 'Cause', name: 'B', confidence: 0.9 }],
          relations: [{ subject: 'A', type: 'CAUSED_BY', object: 'B', confidence: 0.9 }] },
        // 같은 간선이 다른 청크에서 또 나와도 한 번만 맞춘다. C 는 저신뢰라 보류 → C 끝점 간선은 제외.
        c2: { entities: [{ type: 'Incident', name: 'A', confidence: 0.9 }, { type: 'Cause', name: 'B', confidence: 0.9 }, { type: 'Cause', name: 'C', confidence: 0.2 }],
          relations: [{ subject: 'A', type: 'CAUSED_BY', object: 'B', confidence: 0.9 }, { subject: 'A', type: 'CAUSED_BY', object: 'C', confidence: 0.9 }] },
      }),
      reconcile: { refetchOntology: vi.fn().mockResolvedValue(bumped), reconcile, reconcileEdges },
    }, loads, []);
    const summary = await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);

    const a = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'A');
    const b = entityKey(entityTypeId(CORE_ONTOLOGY, 'Cause'), 'B');
    expect(reconcileEdges).toHaveBeenCalledTimes(1);
    expect(reconcileEdges).toHaveBeenCalledWith([{ subjectKey: a, type: 'CAUSED_BY', objectKey: b, relationId: 2 }], bumped);
    expect(summary.relations).toBe(1); // 기존 요약 수치는 그대로
    expect(summary.reconciled).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 1, edgesRenamed: 0 });
  });

  it('온톨로지 재조회는 마지막 load 뒤에 일어난다', async () => {
    const order: string[] = [];
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
      extract: extractFrom({ c1: { entities: [{ type: 'Incident', name: 'A' }] }, c2: { entities: [{ type: 'Incident', name: 'B' }] } }),
      load: () => { order.push('load'); return Promise.resolve({ nodes: 0, relations: 0 }); },
      reconcile: {
        refetchOntology: () => { order.push('refetch'); return Promise.resolve(CORE_ONTOLOGY); },
        reconcile: vi.fn(),
      },
    }, [], []);
    await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);
    expect(order).toEqual(['load', 'load', 'refetch']);
  });

  it('온톨로지 재조회가 실패해도 요약을 돌려준다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = baseDeps({
      extract: extractFrom({ c1: { entities: [{ type: 'Incident', name: 'A' }] } }),
      reconcile: { refetchOntology: vi.fn().mockRejectedValue(new Error('api down')), reconcile: vi.fn() },
    }, [], []);
    const summary = await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);
    expect(summary).toMatchObject({ datasetId: 1, chunks: 1, entities: 1 });
    expect(summary.reconciled).toEqual({ ...rec0, failed: true });
    warn.mockRestore();
  });

  // WD-1657: 쓰기가 도중에 실패해도 이미 쓴 노드는 남으므로, 맞춘 뒤 원래 오류를 던진다.
  it('load 가 도중에 실패하면 앞 청크와 실패한 청크의 key 로 맞춘 뒤 원래 오류를 던진다', async () => {
    const boom = new Error('neo4j write failed');
    let calls = 0;
    const reconcile = vi.fn().mockResolvedValue({ deleted: 1, renamed: 0 });
    const reconcileEdges = vi.fn().mockResolvedValue({ edgesDeleted: 0, edgesRenamed: 0 });
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
      extract: extractFrom({
        c1: { entities: [{ type: 'Incident', name: 'A' }] },
        c2: { entities: [{ type: 'Incident', name: 'A' }, { type: 'Cause', name: 'B' }], relations: [{ subject: 'A', type: 'CAUSED_BY', object: 'B' }] },
      }),
      load: () => { calls += 1; return calls === 2 ? Promise.reject(boom) : Promise.resolve({ nodes: 0, relations: 0 }); },
      reconcile: { refetchOntology: vi.fn().mockResolvedValue(bumped), reconcile, reconcileEdges },
    }, [], []);

    await expect(ingestDataset(deps, 1, CORE_ONTOLOGY, 99)).rejects.toBe(boom);
    const incident = entityTypeId(CORE_ONTOLOGY, 'Incident');
    const cause = entityTypeId(CORE_ONTOLOGY, 'Cause');
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect([...reconcile.mock.calls[0][0]].sort()).toEqual([entityKey(incident, 'A'), entityKey(cause, 'B')].sort());
    // WD-1672: 실패한 청크가 쓰려던 간선까지 포함해(load 전에 모은다) 간선도 맞춘다.
    expect(reconcileEdges).toHaveBeenCalledTimes(1);
    expect(reconcileEdges.mock.calls[0][0]).toEqual([
      { subjectKey: entityKey(incident, 'A'), type: 'CAUSED_BY', objectKey: entityKey(cause, 'B'), relationId: 2 },
    ]);
  });
});

describe('ingestDataset 긴 이름 건너뛰기(WD-1726)', () => {
  // 단언이 실패해도 console spy 가 다음 테스트로 새지 않게 되돌린다.
  afterEach(() => vi.restoreAllMocks());

  const long = '가'.repeat(501);
  const twoChunks = () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]);

  it('긴 이름 엔티티와 그 관계만 건너뛰고 나머지는 적재하며 수를 요약에 싣는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loads: ResolvedGraph[] = [];
    const chunk = {
      entities: [{ type: 'Building', name: long }, { type: 'Incident', name: '본관화재' }],
      relations: [{ subject: '본관화재', type: 'OCCURRED_AT', object: long }],
    };
    const deps = baseDeps({ listChunks: twoChunks, extract: extractFrom({ c1: chunk, c2: chunk }) }, loads, []);
    const summary = await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);

    expect(loads).toHaveLength(2);
    for (const g of loads) {
      expect(g.entities.map((e) => e.name)).toEqual(['본관화재']);
      expect(g.relations).toHaveLength(0);
    }
    expect(summary).toMatchObject({ entities: 1, relations: 0, skippedLongNames: { entities: 1, relations: 1 } });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('긴 이름이 유사 판정돼도 정상 이름이 자기 이름으로 적재되고 임베딩에 끼지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loads: ResolvedGraph[] = [];
    // 모든 이름에 같은 벡터 — 거르지 않으면 가장 긴 이름이 묶음의 대표 이름이 된다.
    const embed = vi.fn(async (texts: string[]) => texts.map(() => [1, 0, 0]));
    const deps = baseDeps({
      extract: extractFrom({ c1: { entities: [{ type: 'Cause', name: '누전' }, { type: 'Cause', name: long }] } }),
      embed,
    }, loads, []);
    await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);

    expect(loads.flatMap((g) => g.entities.map((e) => e.name))).toEqual(['누전']);
    expect(embed.mock.calls.flatMap((c) => c[0])).not.toContain(long);
  });

  it('저신뢰 긴 이름과 그 속성 후보는 검수에 등록하지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loads: ResolvedGraph[] = []; const pending: PendingItem[] = [];
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const deps = baseDeps({
      extract: async () => ({
        entities: [{ type: 'Incident', name: long, confidence: 0.3 }],
        relations: [],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: long, propertyName: '피해액', dataType: 'number' as const, rawText: '수천만원대' },
        ],
      }),
      recordPropertyReview,
    }, loads, pending);
    await ingestDataset(deps, 1, CORE_ONTOLOGY, 99);

    expect(pending).toHaveLength(0);
    expect(recordPropertyReview).not.toHaveBeenCalled();
  });
});

describe('ingestDataset 사라진 근거 검수 항목 정리(WD-1764)', () => {
  afterEach(() => vi.restoreAllMocks());

  const good: ExtractionResult = {
    entities: [{ type: 'Cause', name: '누전' }, { type: 'Cause', name: '과부하' }],
    relations: [],
  };
  // 근접쌍(코사인 ≈0.707) — link 판정 경로를 타게 한다.
  const nearEmbed = async (texts: string[]) => texts.map((_, i) => (i === 0 ? [1, 0, 0] : [0.6, 0.6, 0]));

  // 정리 호출까지 배선한 의존성. 기본은 모든 단계 성공.
  function cleanupDeps(over: Partial<IngestDeps> = {}) {
    const cleanup = vi.fn().mockResolvedValue({ removed: 2 });
    const deps: IngestDeps = {
      listChunks: () => Promise.resolve([{ chunkId: 11, content: 'c1' }, { chunkId: 12, content: 'c2' }]),
      extract: () => Promise.resolve(good),
      load: () => Promise.resolve({ nodes: 0, relations: 0 }),
      embed: orthogonalEmbed,
      cleanupLostEvidence: cleanup,
      ...over,
    };
    return { deps, cleanup };
  }

  async function expectSkipped(over: Partial<IngestDeps>, reason: string) {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, cleanup } = cleanupDeps(over);
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(cleanup).not.toHaveBeenCalled();
    expect(summary.reviewCleanup).toEqual({ removed: 0, skippedReason: reason });
  }

  it('모두 성공하면 처음 읽은 청크 id 로 등록·마무리 맞추기 뒤에 한 번 부르고 응답을 싣는다', async () => {
    const order: string[] = [];
    const { deps, cleanup } = cleanupDeps({
      // 저신뢰 엔티티·관계와 속성 후보로 등록 경로를 모두 지난다.
      extract: () => Promise.resolve({
        entities: [
          { type: 'Cause', name: '노후배선', confidence: 0.3 },
          { type: 'Incident', name: '본관화재' }, { type: 'Building', name: '본관' },
        ],
        relations: [{ subject: '본관화재', type: 'OCCURRED_AT', object: '본관', confidence: 0.3 }],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: '본관화재', propertyName: '피해액', dataType: 'number' as const, rawText: '수천만원대' },
        ],
      }),
      recordPropertyReview: async () => { order.push('property'); },
      recordPendingEntity: async () => { order.push('entity'); },
      recordPendingRelation: async () => { order.push('relation'); },
      reconcile: {
        refetchOntology: async () => { order.push('reconcile'); return CORE_ONTOLOGY; },
        reconcile: vi.fn(), reconcileEdges: vi.fn(),
      },
    });
    cleanup.mockImplementation(async () => { order.push('cleanup'); return { removed: 2 }; });
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledWith(7, [11, 12]);
    expect(order.at(-1)).toBe('cleanup');
    expect(order).toEqual(expect.arrayContaining(['property', 'entity', 'relation', 'reconcile']));
    expect(summary.reviewCleanup).toEqual({ removed: 2 });
  });

  it('뽑을 것이 없는 정상 묶음이 섞여도 부른다(extractionFailures 는 전처럼 센다)', async () => {
    const extract = vi.fn().mockResolvedValueOnce({ entities: [], relations: [] }).mockResolvedValueOnce(good);
    const { deps, cleanup } = cleanupDeps({ extract });
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(cleanup).toHaveBeenCalledWith(7, [11, 12]);
    expect(summary.extractionFailures).toBe(1);
  });

  it('청크가 0개여도 빈 목록으로 부른다', async () => {
    const { deps, cleanup } = cleanupDeps({ listChunks: () => Promise.resolve([]) });
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(cleanup).toHaveBeenCalledWith(7, []);
  });

  it('cleanupLostEvidence 가 없으면 요약에 reviewCleanup 키가 없다', async () => {
    const { deps } = cleanupDeps({ cleanupLostEvidence: undefined });
    expect(await ingestDataset(deps, 7, CORE_ONTOLOGY, 99)).not.toHaveProperty('reviewCleanup');
  });

  it('추출에 실패한 묶음이 있으면 부르지 않는다', async () => {
    await expectSkipped(
      { extract: () => Promise.resolve({ entities: [], relations: [], failed: true }) },
      '문장 묶음 2개의 추출에 실패해 정리하지 않았습니다',
    );
  });

  it('동의어 판정에 실패하면 부르지 않는다', async () => {
    await expectSkipped(
      { embed: nearEmbed, link: async () => ({ same: false, rationale: '', failed: true as const }) },
      '동의어 판정 1건에 실패해 정리하지 않았습니다',
    );
  });

  const reject = () => Promise.reject(new Error('api down'));
  it.each<[string, Partial<IngestDeps>]>([
    ['동의어', { embed: nearEmbed, link: async () => ({ same: true, rationale: 'x' }), recordPending: reject }],
    ['속성', {
      extract: () => Promise.resolve({
        entities: [{ type: 'Incident', name: 'A' }], relations: [],
        propertyReviewCandidates: [
          { entityType: 'Incident', entityName: 'A', propertyName: '피해액', dataType: 'number' as const, rawText: '?' },
        ],
      }),
      listChunks: () => Promise.resolve([{ chunkId: 11, content: 'c1' }]),
      recordPropertyReview: reject,
    }],
    ['엔티티', {
      extract: () => Promise.resolve({ entities: [{ type: 'Cause', name: '노후배선', confidence: 0.3 }], relations: [] }),
      recordPendingEntity: reject,
    }],
    ['관계', {
      extract: () => Promise.resolve({
        entities: [{ type: 'Incident', name: '본관화재' }, { type: 'Building', name: '본관' }],
        relations: [{ subject: '본관화재', type: 'OCCURRED_AT', object: '본관', confidence: 0.3 }],
      }),
      recordPendingRelation: reject,
    }],
  ])('%s 검수 등록이 거절되면 부르지 않는다', async (_label, over) => {
    await expectSkipped(over, '검수 항목 등록 1건에 실패해 정리하지 않았습니다');
  });

  const failedReconcile = { refetchOntology: () => Promise.reject(new Error('api down')), reconcile: vi.fn(), reconcileEdges: vi.fn() };

  it('마무리 맞추기에 실패하면 부르지 않는다', async () => {
    await expectSkipped({ reconcile: failedReconcile }, '적재 마무리에 실패해 정리하지 않았습니다');
  });

  it('까닭이 여럿이면 추출 → 판정 → 등록 → 마무리 순의 첫 번째만 싣는다', async () => {
    const lowConfidence = { entities: [{ type: 'Cause', name: '노후배선', confidence: 0.3 }, { type: 'Cause', name: '과부하' }], relations: [] };
    const all: Partial<IngestDeps> = {
      embed: nearEmbed,
      link: async () => ({ same: false, rationale: '', failed: true as const }),
      recordPendingEntity: reject,
      reconcile: failedReconcile,
    };
    const extract = vi.fn()
      .mockResolvedValueOnce({ ...lowConfidence, failed: true }).mockResolvedValueOnce(lowConfidence);
    await expectSkipped({ ...all, extract }, '문장 묶음 1개의 추출에 실패해 정리하지 않았습니다');
    await expectSkipped({ ...all, extract: () => Promise.resolve(lowConfidence) }, '동의어 판정 1건에 실패해 정리하지 않았습니다');
    await expectSkipped(
      { ...all, link: undefined, extract: () => Promise.resolve(lowConfidence) },
      '검수 항목 등록 1건에 실패해 정리하지 않았습니다',
    );
  });

  it('정리 요청이 실패해도 적재 결과는 정상으로 돌려준다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps } = cleanupDeps({ cleanupLostEvidence: () => Promise.reject(new Error('500')) });
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(summary).toMatchObject({ chunks: 2, entities: 2 });
    expect(summary.reviewCleanup).toEqual({ removed: 0, skippedReason: '정리 요청에 실패했습니다' });
  });

  it('load 가 실패하면 정리를 부르지 않고 원래 오류를 던진다', async () => {
    const boom = new Error('neo4j write failed');
    const { deps, cleanup } = cleanupDeps({ load: () => Promise.reject(boom) });
    await expect(ingestDataset(deps, 7, CORE_ONTOLOGY, 99)).rejects.toBe(boom);
    expect(cleanup).not.toHaveBeenCalled();
  });
});

// 출처가 없어진 옛 속성값 정리 배선 (WD-1864) — 무엇을 언제 지우라고 넘기는지 본다. 삭제 자체는 property-cleanup 통합 테스트.
describe('ingestDataset 옛 속성값 정리(WD-1864)', () => {
  afterEach(() => vi.restoreAllMocks());

  const incidentKey = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), name);
  const causeKey = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Cause'), name);
  const candidate = (entityName: string, propertyName = '발생일', entityType: 'Incident' | 'Cause' = 'Incident') =>
    ({ entityType, entityName, propertyName, dataType: 'date' as const, rawText: '작년겨울' });
  const readNothing: ExtractionResult = {
    entities: [{ type: 'Incident', name: 'A' }], relations: [], propertyReviewCandidates: [candidate('A')],
  };
  const item = (chunkId: number, name = 'A', propertyName = '발생일') =>
    ({ entityKey: incidentKey(name), propertyName, chunkId, dataType: 'date' });

  // 묶음 내용(c11·c12)별 추출 결과를 주입한다. 기본은 모든 단계 성공.
  function setup(byChunk: Record<string, ExtractionResult>, over: Partial<IngestDeps> = {}) {
    const removeUnread = vi.fn().mockResolvedValue(1);
    const removeVanished = vi.fn().mockResolvedValue(2);
    const deps: IngestDeps = {
      listChunks: () => Promise.resolve([{ chunkId: 11, content: 'c11' }, { chunkId: 12, content: 'c12' }]),
      extract: (text) => Promise.resolve(byChunk[text] ?? { entities: [], relations: [] }),
      load: () => Promise.resolve({ nodes: 0, relations: 0 }),
      embed: orthogonalEmbed,
      recordPropertyReview: () => Promise.resolve(),
      cleanupLostEvidence: () => Promise.resolve({ removed: 0 }),
      propertyCleanup: { removeUnread, removeVanished },
      ...over,
    };
    return { deps, removeUnread, removeVanished };
  }

  it('읽지 못한 값은 검수 등록에 성공한 것만 모든 묶음을 쓴 뒤에 한 번 넘긴다', async () => {
    const order: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, removeUnread } = setup({
      c11: readNothing,
      c12: {
        entities: [{ type: 'Incident', name: 'B' }], relations: [],
        propertyReviewCandidates: [candidate('B'), candidate('B', '신고일')],
      },
    }, {
      load: async () => { order.push('load'); return { nodes: 0, relations: 0 }; },
      // 신고일 등록만 실패. 거부한 적이 있어 서버가 조용히 넘긴 등록은 성공과 같이 그냥 끝난다.
      recordPropertyReview: async (_d, _c, _k, _t, propertyName) => {
        if (propertyName === '신고일') throw new Error('api down');
      },
    });
    removeUnread.mockImplementation(async () => { order.push('unread'); return 1; });
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);

    expect(removeUnread).toHaveBeenCalledTimes(1);
    expect(removeUnread).toHaveBeenCalledWith([item(11), item(12, 'B')]);
    expect(order).toEqual(['load', 'load', 'unread']);
  });

  it('검수 등록 의존성이 없으면 읽지 못한 값으로 넘기는 것이 없다', async () => {
    const { deps, removeUnread } = setup({ c11: readNothing }, { recordPropertyReview: undefined });
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeUnread).toHaveBeenCalledWith([]);
  });

  it('같은 묶음이 그 노드의 그 속성을 읽었으면 넘기지 않고, 다른 묶음·다른 속성은 넘긴다', async () => {
    const { deps, removeUnread } = setup({
      c11: {
        // 같은 이름이 두 번 — 첫 번째는 못 읽고 두 번째는 읽었다.
        entities: [{ type: 'Incident', name: 'A' }, { type: 'Incident', name: 'A', properties: { 발생일: '2024-01-05' } }],
        relations: [],
        propertyReviewCandidates: [candidate('A'), candidate('A', '신고일')],
      },
      c12: readNothing,
    });
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeUnread).toHaveBeenCalledWith([item(11, 'A', '신고일'), item(12)]);
  });

  it('다른 표기 둘이 한 노드로 합쳐졌고 하나라도 읽었으면 넘기지 않는다', async () => {
    const { deps, removeUnread } = setup({
      c11: {
        entities: [{ type: 'Cause', name: '전기 누전' }, { type: 'Cause', name: '누전', properties: { 발생일: '2024-01-05' } }],
        relations: [],
        propertyReviewCandidates: [candidate('전기 누전', '발생일', 'Cause')],
      },
    }, { embed: async (texts: string[]) => texts.map(() => [1, 0, 0]) });
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeUnread).toHaveBeenCalledWith([]);
    expect(causeKey('전기 누전')).not.toBe(causeKey('누전'));
  });

  it('같은 묶음에서 그 속성을 읽어 적재한 다른 노드와 값을 함께 넘긴다 — 지우기 전에 합쳐질 수 있다', async () => {
    const { deps, removeUnread } = setup({
      c11: {
        entities: [
          { type: 'Incident', name: 'A' }, { type: 'Incident', name: 'B', properties: { 발생일: '2024-01-05' } },
          { type: 'Incident', name: 'C', properties: { 신고일: '2024-01-06' } },
          // 신뢰도가 낮아 보류된 노드의 값은 그래프에 없다.
          { type: 'Incident', name: 'D', properties: { 발생일: '2024-01-07' }, confidence: 0.3 },
        ],
        relations: [], propertyReviewCandidates: [candidate('A')],
      },
    });
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeUnread).toHaveBeenCalledWith([{ ...item(11), readers: [{ entityKey: incidentKey('B'), value: '2024-01-05' }] }]);
  });

  it('정리 도중 실패하면 그 전에 지운 수를 까닭과 함께 싣는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, removeUnread } = setup({ c11: readNothing });
    removeUnread.mockRejectedValue(new PropertyPruneError(3, new Error('neo4j down')));
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    // 앞에서 지운 3건 + 빠진 값 2건
    expect(summary.propertyCleanup).toEqual({ removed: 5, skippedReason: '속성 정리에 실패했습니다' });
  });

  it('문서가 그대로면 지금 묶음 전부를 검수 항목 정리 뒤에 넘기고 지운 수를 합한다', async () => {
    const order: string[] = [];
    const { deps, removeVanished } = setup({}, {
      cleanupLostEvidence: async () => { order.push('review'); return { removed: 0 }; },
    });
    removeVanished.mockImplementation(async () => { order.push('vanished'); return 2; });
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeVanished).toHaveBeenCalledWith([11, 12]);
    expect(order).toEqual(['review', 'vanished']);
    expect(summary.propertyCleanup).toEqual({ removed: 3 });
  });

  const reject = () => Promise.reject(new Error('api down'));
  const nearEmbed = async (texts: string[]) => texts.map((_, i) => (i === 0 ? [1, 0, 0] : [0.6, 0.6, 0]));
  const twoCauses: ExtractionResult = { entities: [{ type: 'Cause', name: '누전' }, { type: 'Cause', name: '과부하' }], relations: [] };
  it.each<[string, Record<string, ExtractionResult>, Partial<IngestDeps>]>([
    ['추출 실패', { c11: readNothing, c12: { entities: [], relations: [], failed: true } }, {}],
    ['동의어 판정 실패', { c11: readNothing, c12: twoCauses },
      { embed: nearEmbed, link: async () => ({ same: false, rationale: '', failed: true as const }) }],
    ['검수 등록 실패', { c11: readNothing, c12: { entities: [{ type: 'Cause', name: '노후배선', confidence: 0.3 }], relations: [] } },
      { recordPendingEntity: reject }],
    ['마무리 실패', { c11: readNothing },
      { reconcile: { refetchOntology: reject, reconcile: vi.fn(), reconcileEdges: vi.fn() } }],
    ['서버가 준 까닭', { c11: readNothing },
      { cleanupLostEvidence: () => Promise.resolve({ removed: 0, skippedReason: '문서가 바뀌었습니다' }) }],
    ['정리 요청 실패', { c11: readNothing }, { cleanupLostEvidence: reject }],
  ])('%s 이면 읽지 못한 값만 지우고 같은 까닭을 싣는다', async (_label, byChunk, over) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, removeUnread, removeVanished } = setup(byChunk, over);
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeUnread).toHaveBeenCalledWith([item(11)]);
    expect(removeVanished).not.toHaveBeenCalled();
    expect(summary.reviewCleanup?.skippedReason).toBeTruthy();
    expect(summary.propertyCleanup).toEqual({ removed: 1, skippedReason: summary.reviewCleanup!.skippedReason });
  });

  // 조회에 실패하면 「결정 없음」으로 적재를 이어 가므로, 승인된 것이 빠진 회차일 수 있다 — 지우지 않는다.
  it.each<[string, Record<string, ExtractionResult>, Partial<IngestDeps>]>([
    ['엔티티', { c11: readNothing, c12: { entities: [{ type: 'Cause', name: '노후배선', confidence: 0.3 }], relations: [] } },
      { lookupEntityDecision: reject }],
    ['동의어', { c11: readNothing, c12: twoCauses },
      { embed: nearEmbed, link: async () => ({ same: false, rationale: '' }), lookupDecision: reject }],
  ])('%s 검수 결정 조회에 실패하면 검수 항목 정리와 빠진 값 지우기를 하지 않고 까닭을 싣는다', async (_label, byChunk, over) => {
    const cleanup = vi.fn().mockResolvedValue({ removed: 0 });
    const { deps, removeUnread, removeVanished } = setup(byChunk, { ...over, cleanupLostEvidence: cleanup });
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    const skippedReason = '검수 결정 조회 1건에 실패해 정리하지 않았습니다';
    expect(cleanup).not.toHaveBeenCalled();
    expect(removeVanished).not.toHaveBeenCalled();
    expect(removeUnread).toHaveBeenCalledWith([item(11)]);
    expect(summary.reviewCleanup).toEqual({ removed: 0, skippedReason });
    expect(summary.propertyCleanup).toEqual({ removed: 1, skippedReason });
  });

  it('검수 결정 조회가 성공하면 결정이 없어도 정리한다', async () => {
    const lookupEntityDecision = vi.fn().mockResolvedValue(undefined);
    const lookupDecision = vi.fn().mockResolvedValue(undefined);
    const { deps, removeVanished } = setup(
      { c11: twoCauses, c12: { entities: [{ type: 'Cause', name: '노후배선', confidence: 0.3 }], relations: [] } },
      {
        embed: async (texts: string[]) => texts.map((t) => (t === '누전' ? [1, 0, 0] : t === '과부하' ? [0.6, 0.6, 0] : [0, 0, 1])),
        link: async () => ({ same: false, rationale: '' }), lookupDecision, lookupEntityDecision,
      },
    );
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(lookupDecision).toHaveBeenCalled();
    expect(lookupEntityDecision).toHaveBeenCalled();
    expect(removeVanished).toHaveBeenCalledWith([11, 12]);
    expect(summary.reviewCleanup).toEqual({ removed: 0 });
  });

  it('검수 항목 정리 의존성이 없으면 문서가 그대로인지 확인할 수 없어 빠진 값을 지우지 않는다', async () => {
    const { deps, removeVanished } = setup({ c11: readNothing }, { cleanupLostEvidence: undefined });
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeVanished).not.toHaveBeenCalled();
    expect(summary.propertyCleanup).toEqual({ removed: 1 });
  });

  it('load 가 던지면 둘 다 부르지 않는다', async () => {
    const boom = new Error('neo4j write failed');
    const { deps, removeUnread, removeVanished } = setup({ c11: readNothing }, { load: () => Promise.reject(boom) });
    await expect(ingestDataset(deps, 7, CORE_ONTOLOGY, 99)).rejects.toBe(boom);
    expect(removeUnread).not.toHaveBeenCalled();
    expect(removeVanished).not.toHaveBeenCalled();
  });

  it.each(['removeUnread', 'removeVanished'] as const)('%s 가 던져도 적재 결과를 돌려주고 나머지는 지운다', async (failing) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, removeUnread, removeVanished } = setup({ c11: readNothing });
    ({ removeUnread, removeVanished })[failing].mockRejectedValue(new Error('neo4j down'));
    const summary = await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(removeVanished).toHaveBeenCalled();
    expect(summary.chunks).toBe(2);
    expect(summary.propertyCleanup).toEqual({
      removed: failing === 'removeUnread' ? 2 : 1, skippedReason: '속성 정리에 실패했습니다',
    });
  });

  it('의존성이 없으면 결과에 propertyCleanup 키가 없다', async () => {
    const { deps } = setup({ c11: readNothing }, { propertyCleanup: undefined });
    expect(await ingestDataset(deps, 7, CORE_ONTOLOGY, 99)).not.toHaveProperty('propertyCleanup');
  });
});

// 묶음마다 그 묶음이 읽은 속성만 그 묶음의 load 로 간다 (WD-1864) — load 가 속성 출처를 묶음에 적기 때문이다.
describe('ingestDataset 묶음별 속성(WD-1864)', () => {
  it.each([
    ['exact', 'Incident'],
    ['embedding', 'Cause'],
  ] as const)('%s 타입은 묶음 자신의 속성을 받는다', async (_policy, type) => {
    const loads: ResolvedGraph[] = [];
    const deps = baseDeps({
      listChunks: () => Promise.resolve([{ chunkId: 1, content: 'c1' }, { chunkId: 2, content: 'c2' }]),
      extract: extractFrom({
        c1: { entities: [{ type, name: 'A' }] },
        c2: { entities: [{ type, name: 'A', properties: { 발생일: '2024-01-05' } }] },
      }),
    }, loads, []);
    await ingestDataset(deps, 7, CORE_ONTOLOGY, 99);
    expect(loads.map((g) => g.entities[0].properties)).toEqual([undefined, { 발생일: '2024-01-05' }]);
  });
});
