import { describe, it, expect } from 'vitest';
import {
  isEntityType, isRelationType, isAllowedTriple, buildExtractionPrompt, CORE_ONTOLOGY,
  entityResolutionPolicy, serializeOntology, deserializeOntology, SerializedOntology,
  findRelation, relationIdOf, findRelationById,
} from './ontology.js';

describe('ontology', () => {
  it('유효 엔티티/관계 타입을 인식한다(전달된 ontology 기준)', () => {
    expect(isEntityType(CORE_ONTOLOGY, 'Incident')).toBe(true);
    expect(isEntityType(CORE_ONTOLOGY, 'Person')).toBe(false);
    expect(isRelationType(CORE_ONTOLOGY, 'CAUSED_BY')).toBe(true);
    expect(isRelationType(CORE_ONTOLOGY, 'KNOWS')).toBe(false);
  });
  it('DB 편집으로 추가된 타입도 ontology 인자에 있으면 통과한다(D.2: 하드코딩 상수에 더 이상 안 갇힘)', () => {
    const extended = {
      ...CORE_ONTOLOGY,
      entities: [...CORE_ONTOLOGY.entities, { id: 999, type: 'Witness', description: '목격자', naming: '본문 표기 보존', resolution: 'embedding' as const }],
      relations: [...CORE_ONTOLOGY.relations, { subject: 'Incident', relation: 'TESTIFIED_BY', object: 'Witness', description: '사건을 증언한 목격자' }],
    };
    expect(isEntityType(extended, 'Witness')).toBe(true);
    expect(isRelationType(extended, 'TESTIFIED_BY')).toBe(true);
    // 번들 CORE_ONTOLOGY 기준으로는 여전히 미정의(고정 상수가 아니라 인자 기준임을 교차 검증)
    expect(isEntityType(CORE_ONTOLOGY, 'Witness')).toBe(false);
  });
  it('허용된 트리플만 통과시킨다', () => {
    expect(isAllowedTriple(CORE_ONTOLOGY, 'Incident', 'CAUSED_BY', 'Cause')).toBe(true);
    expect(isAllowedTriple(CORE_ONTOLOGY, 'Building', 'HAS_EQUIPMENT', 'Equipment')).toBe(true);
    // 방향/조합이 온톨로지에 없으면 거부
    expect(isAllowedTriple(CORE_ONTOLOGY, 'Cause', 'CAUSED_BY', 'Incident')).toBe(false);
    expect(isAllowedTriple(CORE_ONTOLOGY, 'Building', 'CAUSED_BY', 'Cause')).toBe(false);
  });
  it('허용 트리플은 온톨로지 관계 정의에서 파생된다', () => {
    // CORE_ONTOLOGY.relations의 모든 관계는 isAllowedTriple로 허용되어야 한다(단일 소스).
    for (const r of CORE_ONTOLOGY.relations) {
      expect(isAllowedTriple(CORE_ONTOLOGY, r.subject, r.relation, r.object)).toBe(true);
    }
  });
  it('추출 프롬프트는 온톨로지 정의에서 생성된다(도메인 하드코딩 없음)', () => {
    const prompt = buildExtractionPrompt();
    // 도메인·모든 엔티티 타입·모든 관계 방향·고유 명명 규칙이 프롬프트에 반영되어야 한다.
    expect(prompt).toContain(CORE_ONTOLOGY.domain);
    for (const e of CORE_ONTOLOGY.entities) expect(prompt).toContain(e.type);
    for (const r of CORE_ONTOLOGY.relations) {
      expect(prompt).toContain(`${r.subject} -${r.relation}-> ${r.object}`);
    }
    expect(prompt).toContain('문서마다 고유해야 한다'); // Incident 고유 명명 규칙
  });
  it('다른 온톨로지를 주면 그 도메인으로 프롬프트가 바뀐다(도메인 무관 검증)', () => {
    const custom = { ...CORE_ONTOLOGY, domain: '의료 기록' };
    expect(buildExtractionPrompt(custom)).toContain('의료 기록');
    expect(buildExtractionPrompt(custom)).not.toContain('화재조사 보고서');
  });
  it('엔티티 타입별 해소(resolution) 정책 — 수치/고유 엔티티는 exact, 표기변형 엔티티는 embedding', () => {
    expect(entityResolutionPolicy(CORE_ONTOLOGY, 'Damage')).toBe('exact');
    expect(entityResolutionPolicy(CORE_ONTOLOGY, 'Incident')).toBe('exact');
    expect(entityResolutionPolicy(CORE_ONTOLOGY, 'Building')).toBe('embedding');
  });
});

describe('serializeOntology', () => {
  it('domain·entities·relations를 평문 형태로 직렬화한다', () => {
    const s = serializeOntology(CORE_ONTOLOGY);
    expect(s.domain).toBe('화재조사 보고서');
    expect(s.entities).toHaveLength(6);
    expect(s.entities[0]).toEqual({
      id: 1, type: 'Incident', description: expect.any(String), naming: expect.any(String), resolution: 'exact',
      properties: [expect.objectContaining({ name: '피해액', dataType: 'number', unit: '원' })],
    });
    expect(s.relations).toHaveLength(6);
    expect(s.relations[0]).toEqual({ id: 1, subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: expect.any(String) });
  });
});

describe('ontology 파라미터화 + 직렬화 왕복', () => {
  // wire 왕복(serialize→deserialize) 후 프롬프트가 원본과 바이트 동일해야 한다(소스 플립의 핵심 불변식).
  it('deserializeOntology 왕복 후 buildExtractionPrompt 가 바이트 동일하다', () => {
    const roundTripped = deserializeOntology(serializeOntology(CORE_ONTOLOGY));
    expect(buildExtractionPrompt(roundTripped)).toBe(buildExtractionPrompt(CORE_ONTOLOGY));
  });

  it('resolution 정책이 ontology 인자 기준으로 정확하다', () => {
    expect(entityResolutionPolicy(CORE_ONTOLOGY, 'Incident')).toBe('exact');
    expect(entityResolutionPolicy(CORE_ONTOLOGY, 'Building')).toBe('embedding');
  });

  it('isAllowedTriple 이 ontology 인자 기준으로 허용/차단한다', () => {
    expect(isAllowedTriple(CORE_ONTOLOGY, 'Incident', 'OCCURRED_AT', 'Building')).toBe(true);
    expect(isAllowedTriple(CORE_ONTOLOGY, 'Building', 'OCCURRED_AT', 'Incident')).toBe(false);
  });
});

describe('온톨로지 속성', () => {
  it('CORE_ONTOLOGY 의 Incident 는 피해액(number,원) 속성을 가진다', () => {
    const inc = CORE_ONTOLOGY.entities.find((e) => e.type === 'Incident')!;
    expect(inc.properties).toEqual([
      expect.objectContaining({ name: '피해액', dataType: 'number', unit: '원' }),
    ]);
  });

  it('deserializeOntology 는 wire properties 를 매핑한다', () => {
    const wire: SerializedOntology = {
      domain: 'd',
      schemaVersion: 2,
      entities: [{ id: 1, type: 'Incident', description: 'x', naming: 'y', resolution: 'exact',
        properties: [{ name: '피해액', description: 'z', dataType: 'number', unit: '원' }] }],
      relations: [],
    };
    const ont = deserializeOntology(wire);
    expect(ont.entities[0].properties).toEqual([
      { name: '피해액', description: 'z', dataType: 'number', unit: '원' },
    ]);
  });

  // WD-1912: 정정 승인이 속성 id 를 노드에 남기려면 역직렬화가 id 를 버리면 안 된다.
  it('deserializeOntology 는 속성 id 를 보존한다', () => {
    const wire: SerializedOntology = {
      domain: 'd',
      schemaVersion: 2,
      entities: [{ id: 1, type: 'Incident', description: 'x', naming: 'y', resolution: 'exact',
        properties: [{ id: 5, name: '피해액', description: 'z', dataType: 'number' }] }],
      relations: [],
    };
    expect(deserializeOntology(wire).entities[0].properties?.[0].id).toBe(5);
  });

  it('buildExtractionPrompt 는 속성 있는 타입엔 속성 줄을, 없는 타입엔 없음(회귀)', () => {
    const prompt = buildExtractionPrompt(CORE_ONTOLOGY);
    expect(prompt).toContain('피해액');       // Incident 속성 렌더
    // Building 은 속성 없음 → 속성 헤더가 Building 블록에 붙지 않음(느슨한 회귀 확인)
    expect(prompt).toMatch(/Building:[^\n]*\n\s+· 명명:/);
  });

  // WD-1844: 숫자로 답하면 JSON 을 읽을 때 표기(2.0·1.10)를 잃으므로 프롬프트가 글자로 답하게 시켜야 한다.
  it('추출 프롬프트는 모든 속성 값은 따옴표 붙인 글자로, 글자 속성은 문서 표기 그대로 답하라고 시킨다 (WD-1844)', () => {
    const prompt = buildExtractionPrompt(CORE_ONTOLOGY);
    expect(prompt).toContain('속성(properties) 값은 숫자·날짜라도 모두 큰따옴표로 감싼 문자열로 쓰고, 문서에 값을 정할 근거가 없는 속성만 뺀다(예: 피해액이 "조사 중"이면 뺀다). 속성 설명이 분류·계산처럼 값을 정하는 방법을 따로 정하면 그것을 따른다.');
    expect(prompt).toContain('글자(text) 속성은 속성 설명이 따로 정하지 않으면 문서에 적힌 표기 그대로 쓴다. 예: 문서에 2.0 으로 적혀 있으면 2 나 2.0 이 아니라 "2.0" 으로 쓴다.');
  });

  // WD-1844 리뷰 후속: 글자로 답하게 하면 단위·지수까지 붙어 와("12.5m"·"1.5e8") 정규화에 실패하므로 숫자만 쓰게 시켜야 한다.
  it('추출 프롬프트는 숫자 속성을 금액 표기가 아니면 단위·지수 없이 숫자만 답하라고 시킨다 (WD-1844)', () => {
    const prompt = buildExtractionPrompt(CORE_ONTOLOGY);
    expect(prompt).toContain('숫자(number) 속성은 원·억·만 금액 표기가 아니면 속성에 적힌 단위에 맞춘 값(적힌 단위가 없으면 문서의 값)을 단위·지수 없이 숫자만 쓴다. 예: 3명 은 "3", 1.5e8 은 "150000000". 적힌 단위로 맞출 수 없으면 문서에 적힌 표기 그대로 쓴다.');
  });

  it('deserializeOntology 는 schemaVersion 을 매핑하고, CORE_ONTOLOGY 는 1', () => {
    expect(CORE_ONTOLOGY.schemaVersion).toBe(1);
    const ont = deserializeOntology({ domain: 'd', schemaVersion: 5, entities: [], relations: [] } as SerializedOntology);
    expect(ont.schemaVersion).toBe(5);
  });
});

describe('관계 정의 id (WD-1672)', () => {
  it('serializeOntology 가 번들 관계 id 를 선언 순서(1~6)대로 싣는다', () => {
    const s = serializeOntology(CORE_ONTOLOGY);
    expect(s.relations.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('deserializeOntology 가 api 응답 형태의 relation id 를 보존한다', () => {
    const wire = serializeOntology(CORE_ONTOLOGY);
    wire.relations = [{ subject: 'Incident', relation: 'CAUSED_BY', object: 'Cause', description: '원인', id: 42 }];
    const result = deserializeOntology(wire);
    expect(findRelationById(result, 42)).toEqual(result.relations[0]);
    expect(findRelationById(result, 42)?.relation).toBe('CAUSED_BY');
    expect(findRelationById(result, 43)).toBeUndefined();
  });

  it('id 없는 relation 도 역직렬화를 통과하고 id 는 undefined 다', () => {
    const wire = serializeOntology(CORE_ONTOLOGY);
    wire.relations = [{ subject: 'Incident', relation: 'CAUSED_BY', object: 'Cause', description: '원인' }];
    const result = deserializeOntology(wire);
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0].id).toBeUndefined();
  });

  it('relationIdOf/findRelation 는 트리플로 정의·id 를 찾고 없으면 undefined 다', () => {
    expect(relationIdOf(CORE_ONTOLOGY, 'Incident', 'OCCURRED_AT', 'Building')).toBe(1);
    expect(findRelation(CORE_ONTOLOGY, 'Incident', 'OCCURRED_AT', 'Building')?.description).toBe('사건이 발생한 장소');
    expect(relationIdOf(CORE_ONTOLOGY, 'Building', 'OCCURRED_AT', 'Incident')).toBeUndefined();
    expect(findRelation(CORE_ONTOLOGY, 'Building', 'OCCURRED_AT', 'Incident')).toBeUndefined();
  });
});
