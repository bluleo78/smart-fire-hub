// 데이터셋 매핑 계약 타입 — firehub-api /api/v1/datasets/{id}/mapping 응답과 1:1.
// 슬라이스 1(B)에서 정의된 MappingSpec JSONB 문서 구조를 그대로 미러링한다.

/** 컬럼 → 엔티티 속성 매핑 1건. */
export interface PropertyMapping { column: string; propertyName: string; }

/** 표의 한 행에서 만들어질 엔티티 1종. nameColumn 값이 노드 이름이 된다. */
export interface EntityMapping { entityType: string; nameColumn: string; properties: PropertyMapping[]; }

/**
 * 엔티티 간 관계 1건.
 * subjectRef/objectRef는 같은 spec의 entities 배열에 대한 **0-based 인덱스**다.
 * (이름이 아니라 인덱스이므로, UI에서 엔티티를 지우면 참조가 어긋난다 — lib/mapping-spec.ts 참조)
 */
export interface RelationMapping { subjectRef: number; relation: string; objectRef: number; }

/** 데이터셋당 1개 보관되는 매핑 문서. */
export interface MappingSpec { entities: EntityMapping[]; relations: RelationMapping[]; }

/** draft = 저장만 된 초안, active = 투영에 실제 사용되는 매핑. */
export type MappingStatus = 'draft' | 'active';

export interface MappingResponse {
  datasetId: number;
  ontologyId: number;
  spec: MappingSpec;
  status: MappingStatus;
  /** 매핑의 버전(WD-1887) — 오프셋 없는 마이크로초 문자열. 저장 때 글자 그대로 돌려보낸다(Date 로 바꾸면 마이크로초가 잘린다). */
  updatedAt: string;
}

/**
 * 저장 본문(WD-1887) — spec 에 화면이 보고 있던 버전(expectedUpdatedAt) 또는 「없음」(expectedAbsent)을 싣는다.
 * 서버의 매핑이 그와 다르면 409 EDIT_CONFLICT 로 거절된다.
 */
export type SaveMappingRequest = MappingSpec & { expectedUpdatedAt?: string; expectedAbsent?: true };

/** 데이터셋↔온톨로지 바인딩. ontologyId가 null이면 미바인딩(매핑 저장·활성화 불가). */
export interface DatasetOntologyResponse { datasetId: number; ontologyId: number | null; }

/**
 * 바인딩 설정(PUT) 본문(WD-1919) — 화면이 사용자에게 알린 연결(expectedOntologyId 또는 「없음」 expectedOntologyAbsent)과 매핑(expectedMappingUpdatedAt 또는
 * 「없음」 expectedMappingAbsent)을 싣는다. 서버의 것이 다르면 409 EDIT_CONFLICT 로 거절돼 알리지 않은 매핑이 지워지지 않는다.
 * 기준 칸이 없으면 견주지 않는다.
 */
export interface BindOntologyRequest {
  ontologyId: number;
  expectedOntologyId?: number;
  expectedOntologyAbsent?: true;
  expectedMappingUpdatedAt?: string;
  expectedMappingAbsent?: true;
}

/**
 * 바인딩 설정(PUT) 결과 — 백엔드 BindOntologyResponse 미러(WD-184).
 * 다른 모델로 다시 연결하면 백엔드가 이전 모델 기준 매핑을 지우고 mappingRemoved=true 로 알린다.
 * previousOntologyId/Name 은 직전 연결 모델(첫 연결이면 null)이다.
 */
export interface BindOntologyResponse {
  datasetId: number;
  ontologyId: number;
  mappingRemoved: boolean;
  previousOntologyId: number | null;
  previousOntologyName: string | null;
}
