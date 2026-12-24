// 온톨로지 시험 픽스처 — Neo4j 클라이언트를 끌어오지 않도록 neo4j.ts 와 따로 둔다.
import { CORE_ONTOLOGY, Ontology } from '../ontology.js';

/**
 * 타입 이름을 바꾼 CORE_ONTOLOGY(지금 이름 → 새 이름). api 응답처럼 엔티티와 관계 양쪽에 새 이름이 들어가고 id 는 그대로다.
 * 두 이름을 서로 맞바꿀 수도 있게 한 번에 여러 개를 받는다.
 */
export function renamedOntology(names: Record<string, string>): Ontology {
  const rename = (t: string) => names[t] ?? t;
  return {
    ...CORE_ONTOLOGY,
    entities: CORE_ONTOLOGY.entities.map((e) => ({ ...e, type: rename(e.type) })),
    relations: CORE_ONTOLOGY.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
  };
}

/** Cause 타입의 속성 정의를 바꾼 CORE_ONTOLOGY — 승인 적재(addEntity)는 정의에 있는 속성만 쓴다(WD-1922). */
export function withCauseProperties(properties: Ontology['entities'][number]['properties']): Ontology {
  return { ...CORE_ONTOLOGY, entities: CORE_ONTOLOGY.entities.map((e) => (e.type === 'Cause' ? { ...e, properties } : e)) };
}

export const CAUSE_PROPERTIES_ONTOLOGY: Ontology = withCauseProperties([
  { name: '피해액', description: '', dataType: 'number' },
  { name: '설명', description: '', dataType: 'text' },
]);
