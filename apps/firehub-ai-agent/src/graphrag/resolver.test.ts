import { describe, it, expect } from 'vitest';
import { normalizeName, entityKey, entityKeyTypeId, resolveExtraction } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';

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
      { subjectKey: entityKey(incidentId, '2026-001'), type: 'OCCURRED_AT', objectKey: entityKey(buildingId, '중앙로 상가') },
    ]);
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
