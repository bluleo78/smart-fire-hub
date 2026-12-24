import { describe, it, expect } from 'vitest';
import { normalizeName, entityKey, entityKeyTypeId, entityTypeNameOfKey, findRelationByKeys, resolveExtraction } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId, type ExtractedEntity } from './ontology.js';

// 5-6: entityKey는 이제 typeId(entity_type_id) 기반이다. 테스트는 CORE_ONTOLOGY의 고정 id를
// entityTypeId(ontology, type)로 조회해 사용 — 매직넘버 대신 실제 온톨로지 정의와 동기화된다.
const buildingId = entityTypeId(CORE_ONTOLOGY, 'Building');
const incidentId = entityTypeId(CORE_ONTOLOGY, 'Incident');

describe('resolver', () => {
  it('정규화는 공백/대소문자 변형을 하나로 만든다', () => {
    expect(normalizeName('  중앙로   상가 ')).toBe('중앙로 상가');
    expect(entityKey(buildingId, '중앙로  상가')).toBe(entityKey(buildingId, '중앙로 상가'));
  });
  it('정규화 변형 엔티티를 하나로 병합하고 관계를 키로 재작성한다', () => {
    const g = resolveExtraction({
      entities: [
        { type: 'Building', name: '중앙로 상가' },
        { type: 'Building', name: '중앙로  상가' },   // 공백 변형 → 병합
        { type: 'Incident', name: '2026-001' },
      ],
      relations: [
        { subject: '2026-001', type: 'OCCURRED_AT', object: '중앙로  상가' },
      ],
    }, CORE_ONTOLOGY);
    expect(g.entities).toHaveLength(2); // Building 1 + Incident 1
    expect(g.relations).toEqual([
      { subjectKey: entityKey(incidentId, '2026-001'), type: 'OCCURRED_AT', objectKey: entityKey(buildingId, '중앙로 상가'), relationId: 1 },
    ]);
  });
  // WD-1672: 간선에 온톨로지 관계 id 를 싣는다 — 관계 리네임 때 id 로 간선을 찾아 맞추기 위함.
  it('온톨로지에 id 있는 관계면 relationId 를 싣는다', () => {
    const ontology = { ...CORE_ONTOLOGY, relations: CORE_ONTOLOGY.relations.map((r) => (r.relation === 'OCCURRED_AT' ? { ...r, id: 77 } : r)) };
    const g = resolveExtraction({
      entities: [{ type: 'Incident', name: 'A' }, { type: 'Building', name: 'B' }],
      relations: [{ subject: 'A', type: 'OCCURRED_AT', object: 'B' }],
    }, ontology);
    expect(g.relations[0].relationId).toBe(77);
  });
  it('관계 정의에 id 가 없으면 relationId 키 자체가 없다', () => {
    const ontology = { ...CORE_ONTOLOGY, relations: CORE_ONTOLOGY.relations.map(({ id: _id, ...r }) => r) };
    const g = resolveExtraction({
      entities: [{ type: 'Incident', name: 'A' }, { type: 'Building', name: 'B' }],
      relations: [{ subject: 'A', type: 'OCCURRED_AT', object: 'B' }],
    }, ontology);
    expect('relationId' in g.relations[0]).toBe(false);
  });

  it('속성값을 ResolvedEntity 로 전달', () => {
    const g = resolveExtraction({
      entities: [{ type: 'Incident', name: 'X', properties: { 피해액: 120_000_000 } }], relations: [],
    }, CORE_ONTOLOGY);
    expect(g.entities[0].properties).toEqual({ 피해액: 120_000_000 });
  });
});

describe('resolveExtraction confidence 집계', () => {
  it('대표 엔티티에 confidence/reason을 싣고 같은 key 중복은 max로 집계한다', () => {
    const g = resolveExtraction({
      entities: [
        { type: 'Cause', name: '누전', confidence: 0.4, reason: '추론' },
        { type: 'Cause', name: '누전', confidence: 0.9, reason: '명시' },
      ],
      relations: [],
    }, CORE_ONTOLOGY);
    expect(g.entities).toHaveLength(1);
    expect(g.entities[0].confidence).toBe(0.9);
    expect(g.entities[0].reason).toBe('명시');
  });
});

describe('resolveExtraction 관계 confidence 집계', () => {
  it('관계 confidence/reason을 싣고 같은 엣지 중복은 max로 집계한다', () => {
    const g = resolveExtraction({
      entities: [{ type: 'Cause', name: '누전' }, { type: 'Cause', name: '과부하' }],
      relations: [
        { subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: 0.4, reason: '추론' },
        { subject: '누전', type: 'CAUSED_BY', object: '과부하', confidence: 0.9, reason: '명시' },
      ],
    }, CORE_ONTOLOGY);
    expect(g.relations).toHaveLength(1);
    expect(g.relations[0].confidence).toBe(0.9);
    expect(g.relations[0].reason).toBe('명시');
  });
});

// WD-1657: key 에서 타입 id 를 되읽는 정본 — 적재 마무리 맞추기가 이 값으로 지운 타입·바뀐 이름을 가린다.
describe('entityKeyTypeId', () => {
  it('<정수>: 접두어에서 타입 id 를 읽는다', () => {
    expect(entityKeyTypeId('12:abc')).toBe(12);
    expect(entityKeyTypeId('12:a:b')).toBe(12);
    expect(entityKeyTypeId(entityKey(3, '가'))).toBe(3);
  });

  it('옛 형식·접두어 없는 key 는 undefined', () => {
    expect(entityKeyTypeId('Vehicle:x')).toBeUndefined();
    expect(entityKeyTypeId('x')).toBeUndefined();
  });
});

describe('key → 타입·관계 정의 조회', () => {
  it('entityTypeNameOfKey 는 key 의 타입 id 로 타입 이름을 찾고, 못 읽거나 없는 id 면 undefined', () => {
    expect(entityTypeNameOfKey(CORE_ONTOLOGY, entityKey(buildingId, '중앙로'))).toBe('Building');
    expect(entityTypeNameOfKey(CORE_ONTOLOGY, 'Vehicle:x')).toBeUndefined(); // 옛 형식
    expect(entityTypeNameOfKey(CORE_ONTOLOGY, '99999:x')).toBeUndefined();   // 온톨로지에 없는 타입 id
  });
  it('findRelationByKeys 는 주어·목적어 key 의 타입으로 정의를 찾고, 방향이 틀리거나 끝점을 못 풀면 undefined', () => {
    const incident = entityKey(incidentId, 'A'), building = entityKey(buildingId, 'B');
    const def = findRelationByKeys(CORE_ONTOLOGY, incident, 'OCCURRED_AT', building);
    expect(def).toMatchObject({ subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building' });
    expect(findRelationByKeys(CORE_ONTOLOGY, building, 'OCCURRED_AT', incident)).toBeUndefined(); // 방향 반대
    expect(findRelationByKeys(CORE_ONTOLOGY, 'x', 'OCCURRED_AT', building)).toBeUndefined();     // 주어 key 못 읽음
    expect(findRelationByKeys(CORE_ONTOLOGY, incident, 'OCCURRED_AT', '99999:z')).toBeUndefined(); // 목적어 타입 없음
  });
});

describe('resolveExtraction 같은 key 의 속성 (WD-1864)', () => {
  it('앞 언급의 값이 우선이고 앞에 없는 속성은 뒤 언급에서 채우며, 추출 원본은 고치지 않는다', () => {
    const entities: ExtractedEntity[] = [
      { type: 'Incident' as const, name: 'A' },
      { type: 'Incident' as const, name: 'A', properties: { 발생일: '2024-01-05' } },
      { type: 'Incident' as const, name: 'a', properties: { 발생일: '2025-01-01', 피해액: 100 } },
    ];
    const before = JSON.stringify(entities);
    const graph = resolveExtraction({ entities, relations: [] }, CORE_ONTOLOGY);
    expect(graph.entities).toHaveLength(1);
    expect(graph.entities[0].properties).toEqual({ 발생일: '2024-01-05', 피해액: 100 });
    expect(JSON.stringify(entities)).toBe(before);
  });
});
