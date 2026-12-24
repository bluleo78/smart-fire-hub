// 검수로 정정한 속성의 id 를 노드에 남기는 예약 속성(correctedPropertyIds)의 항목 형식 (WD-1912).
// 왜: correctedProperties 는 속성 이름만 담아, 지식 모델에서 속성 이름을 바꾸면 정정 표시가 옛 이름에 남는다.
// 항목은 "<속성 id>:<이름>"이고 이름에 ':' 가 들어갈 수 있어 첫 ':' 에서 자른다. 정본은 correctedProperties 이며,
// 거기 없는 이름의 항목은 무시한다.
import type { Ontology } from './ontology.js';
import { entityKeyTypeId } from './resolver.js';

export function formatCorrectedRef(id: number, name: string): string {
  return `${id}:${name}`;
}

/** 항목을 id 와 이름으로 가른다 — id 가 양의 정수가 아니거나 ':' 가 없으면 undefined. */
export function parseCorrectedRef(ref: string): { id: number; name: string } | undefined {
  const match = /^(\d+):([\s\S]*)$/.exec(ref);
  if (!match || Number(match[1]) <= 0) return undefined;
  return { id: Number(match[1]), name: match[2] };
}

/** 항목 문자열 변수(refVar)에서 첫 ':' 뒤 이름을 내는 Cypher 식. */
export function correctedRefNameCypher(refVar: string): string {
  return `substring(${refVar}, size(split(${refVar}, ':')[0]) + 1)`;
}

/** entityKey 의 타입을 온톨로지에서 찾는다. 타입 id 가 없는 옛 키이거나 그 타입이 없으면 undefined. */
function entityTypeOfKey(ontology: Ontology, entityKey: string): Ontology['entities'][number] | undefined {
  const typeId = entityKeyTypeId(entityKey);
  return typeId === undefined ? undefined : ontology.entities.find((e) => e.id === typeId);
}

/** entityKey 의 타입에서 propertyName 속성의 id 를 찾는다. 타입·속성·id 중 하나라도 없으면 undefined. */
export function findPropertyId(ontology: Ontology, entityKey: string, propertyName: string): number | undefined {
  return entityTypeOfKey(ontology, entityKey)?.properties?.find((p) => p.name === propertyName)?.id;
}

/**
 * entityKey 의 타입은 찾았는데 그 이름의 속성이 지금 없는가(WD-1920) — 낡은 이름으로 쓰면 지식 모델에 없는 속성이 노드에 생긴다.
 * 타입을 못 찾으면(타입 id 가 없는 옛 키 포함) 판단할 근거가 없어 false 다. id 는 보지 않는다(번들 온톨로지에는 없다).
 */
export function isPropertyGone(ontology: Ontology, entityKey: string, propertyName: string): boolean {
  const type = entityTypeOfKey(ontology, entityKey);
  return type !== undefined && !type.properties?.some((p) => p.name === propertyName);
}
