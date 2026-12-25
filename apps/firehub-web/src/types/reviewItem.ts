/** 범용 AI 검수 인박스 — graph_review_item API 타입. */
export type ReviewItemStatus = 'pending' | 'approved' | 'rejected';
export type ReviewItemType = 'synonym_merge' | 'property_normalization' | 'entity_extraction' | 'relation_extraction';

/** 동의어 병합 항목 payload. */
export interface SynonymPayload {
  entityType: string;
  nameA: string;
  nameB: string;
}

/** 속성 정규화 항목 payload. */
export interface PropertyPayload {
  entityKey: string;
  entityType: string;
  propertyName: string;
  dataType: 'text' | 'number' | 'date';
  rawText: string;
  /** 추출된 그대로의 엔티티 이름(원래 표기) — 옛 항목에는 없다(entityKey 의 정규화 이름으로 대체 표시). */
  entityName?: string;
  /** 숫자 속성의 단위(예: 만원) — 정정값을 어떤 단위로 넣을지 알린다. 단위가 없는 속성·옛 항목에는 없다(WD-1900). */
  unit?: string;
  sourceChunkIds?: number[];
}

/** 저신뢰 엔티티가 끌린 보류 관계(승인 시 함께 적재). */
export interface EntityRelationRef {
  relType: string;
  direction: 'out' | 'in';
  otherKey: string;
}

/** 저신뢰 엔티티 검수 항목 payload. */
export interface EntityPayload {
  entityType: string;
  name: string;
  properties?: Record<string, number | string>;
  sourceChunkIds?: number[];
  relations?: EntityRelationRef[];
}

/** 저신뢰 관계 검수 항목 payload. */
export interface RelationPayload {
  subjectKey: string;
  relType: string;
  objectKey: string;
  subjectName: string;
  objectName: string;
  sourceChunkIds?: number[];
}

/**
 * 속성 정의(이름·타입·단위) — 응답의 지금 정의이자, 승인할 때 사람이 본 정의로 되돌려 보내는 모양(WD-1927).
 */
export type PropertyDefinition = { name: string; dataType: PropertyPayload['dataType']; unit?: string };

export interface ReviewItemResponse {
  id: number;
  itemType: ReviewItemType;
  status: ReviewItemStatus;
  datasetId: number | null;
  /** 출처 데이터셋 이름 — 데이터셋이 없거나 삭제돼 조회되지 않으면 null. */
  datasetName: string | null;
  signalType: string | null;
  signalScore: number | null;
  reason: string | null;
  payload: SynonymPayload | PropertyPayload | EntityPayload | RelationPayload | Record<string, unknown>;
  decidedBy: number | null;
  decidedAt: string | null;
  createdAt: string | null;
  /** (WD-1668) 승인한 엔티티가 이름이 다른 기존 노드에 합쳐졌을 때 그 노드 이름 — 아니면 응답에서 빠진다. */
  mergedIntoName?: string;
  /** (WD-1695) 승인할 수 없는 이유(그래프에 대상 노드 없음·지식 모델 정의 삭제) — 처리 가능하면 응답에서 빠진다. */
  blockedReason?: string;
  /** (WD-1920) 속성 항목이 가리키는 속성의 지금 정의 — payload 는 등록 때 값이다. 지금 정의를 찾지 못하면(삭제·온톨로지 미연결) 빠진다. */
  currentProperty?: PropertyDefinition;
}

export interface EvidenceChunk {
  chunkId: number;
  content: string;
}
