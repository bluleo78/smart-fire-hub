// 온톨로지 시각화 계약 타입 — firehub-api /api/v1/ontology(/graph) 응답과 1:1.
// id(S2): ontology_entity_property.id — 요소 단위 편집 API가 대상을 지목하는 주소.
// 이름으로 지목하면 리네임과 동시 수정이 서로를 덮어쓴다. 신규 삽입 대상 등 id 없는 경우도
// 있어 옵셔널이다(백엔드 OntologyResponse.Property의 4-인자 하위호환 생성자 참고).
export interface Property { id?: number; name: string; description: string; dataType: 'text' | 'number' | 'date' | null; unit: string | null; }
export interface EntityTypeDef { id?: number; type: string; description: string; naming: string; resolution: 'embedding' | 'exact'; properties: Property[]; }
// id/subjectTypeId/objectTypeId(S2): 저장은 FK 기반이며 요소 단위 편집 API는 이 id들로 대화한다.
// subject/object는 사람이 읽는 타입 "이름"을 계속 담는다 — 시각화·챗 등 이름 기반 소비자가 많다.
export interface Triple { id?: number; subject: string; relation: string; object: string; description: string; subjectTypeId?: number; objectTypeId?: number; }
export interface OntologySchema { domain: string; schemaVersion: number; entities: EntityTypeDef[]; relations: Triple[]; }

// 온톨로지 생명주기 상태. draft=미완성 초안, active=운영 중, archived=은퇴(신규 바인딩 불가, 기존 적재 보존).
export type OntologyStatus = 'draft' | 'active' | 'archived';

// 상태별 한글 라벨. OntologySelect(배지)와 OntologyManageDialog(테이블)가 공유한다 — 두 곳에 각각
// 정의하면 라벨을 바꿀 때 한쪽만 고쳐 화면마다 다른 문구가 뜨는 회귀가 나기 쉽다.
// active를 배지로 보여줄지 말지는 소비하는 컴포넌트의 판단이라 이 맵에는 넣지 않는다.
export const ONTOLOGY_STATUS_LABEL: Record<OntologyStatus, string> = {
  draft: '초안',
  active: '활성',
  archived: '은퇴',
};

// schemaVersion: 적재 당시 온톨로지 schema_version(5-4). 스탬프 도입 이전 레거시 노드는 null —
// "값 없음"과 "구버전"을 UI가 혼동하지 않도록 별도 상태로 다룬다(NodeDetailDrawer 참조).
export interface GraphNode {
  key: string; type: string; name: string; sourceChunkCount: number;
  schemaVersion: number | null;
  // 이 노드가 실제로 적재된 온톨로지 id(#678). 스탬프 도입 이전 레거시 노드는 null —
  // NodeDetailDrawer가 "구버전" 판정 기준(schemaVersionByOntologyId)을 찾을 키로 쓴다.
  ontologyId: number | null;
  // 표(데이터셋) 투영 노드의 출처 데이터셋 id(WD-382). 문서 노드는 청크로 출처를 가져 없다(응답에서 빠짐).
  sourceDatasetIds?: number[];
  // 노드에 적재된 사용자 속성(예: 피해액) — 정체성·출처 예약 키는 서버가 뺀다(WD-382). 없으면 응답에서 빠짐.
  properties?: Record<string, string | number>;
  // (WD-1668) 같은 key 로 합쳐진 다른 표기들 — 노드 상세의 「다른 표기」 줄에 보인다. 없으면 응답에서 빠진다.
  aliases?: string[];
}
export interface GraphEdge { subjectKey: string; type: string; objectKey: string; }
export interface GraphData { nodes: GraphNode[]; edges: GraphEdge[]; }

// 표 데이터셋의 변경이 그래프에 반영되는 상태(GET /api/v1/ontology/{id}/graph-syncs, WD-1833).
export type GraphSyncState = 'SYNCING' | 'FAILED' | 'SYNCED';
export interface GraphSyncStatus {
  datasetId: number;
  datasetName: string;
  state: GraphSyncState;
  // 마지막으로 반영을 마친 시각 — 한 번도 반영하지 못했으면 null. 이 값이 바뀌면 그래프를 다시 받는다.
  lastSyncedAt: string | null;
  lastError: string | null;
  rowCount: number | null;
  progressRows: number;
  attemptCount: number;
  nextAttemptAt: string;
  // 「다시 시도」를 할 권한(dataset:write)이 있는지.
  canRetry: boolean;
}

// 다중 온톨로지 목록(GET /api/v1/ontologies). 관리 다이얼로그가 쓰는 카운트·수정일을 포함한다.
export interface OntologySummary {
  id: number;
  domain: string;
  schemaVersion: number;
  status: OntologyStatus;
  entityCount: number;
  datasetCount: number;
  updatedAt: string;
}

// POST /api/v1/ontologies — 신규 생성. 챗은 'draft'로, UI 생성 폼도 'draft'로 만든 뒤 사람이 활성화한다.
export interface CreateOntologyRequest {
  domain: string;
  entities: EntityTypeDef[];
  relations: Triple[];
  status: OntologyStatus;
}

// 요소 단위 편집(S2) 응답 계약. 전체 스키마를 왕복시키는 PUT과 달리 요소 하나만 오간다.
// 모든 뮤테이션이 새 schemaVersion을 싣는다 — 클라이언트는 이 값을 "내가 유발한 증가분"과
// 비교해 남의 변경을 감지한다(409 낙관적 잠금의 대체).
export interface ElementMutationBase { schemaVersion: number }
export interface EntityTypeMutation extends ElementMutationBase { entityType: EntityTypeDef }
// deletedRelationIds: FK CASCADE로 함께 사라진 관계들. DB cascade는 조용하므로 서버가 삭제 직전에
// 조회해 담아 준다 — 클라이언트가 낙관적 갱신에서 무엇을 지워야 할지 알 수 있게.
export interface EntityTypeDeletion extends ElementMutationBase { deletedRelationIds: number[]; deletedNodeCount?: number | null }
export interface PropertyMutation extends ElementMutationBase { property: Property }
export interface RelationMutation extends ElementMutationBase { relation: Triple }
export type VersionOnly = ElementMutationBase;

/**
 * 도메인 수정 요청. expected(WD-1716)는 화면이 편집을 시작할 때 본 서버 값이다 — 서버가 지금 값과 다르면
 * 409 EDIT_CONFLICT 로 막아 남의 변경을 모르고 덮어쓰지 않게 한다. 없으면 예전처럼 그냥 저장한다(덮어쓰기 재전송).
 */
export interface PatchOntologyRequest { domain: string; expected?: { domain?: string } }
export interface CreateEntityTypeRequest {
  type: string; description: string; naming: string; resolution: 'embedding' | 'exact';
}
// PATCH 의미론: null은 "변경 없음"이다. 빈 문자열과 구분된다.
// WD-1671: expected = 그 칸에서 마지막으로 본 서버 값(기준값). 이번 요청이 바꾸는 칸 중 기준값이 있는 칸만 서버가
// 지금 값과 비교해 다르면 409 EDIT_CONFLICT 다. 없으면(「내 변경으로 덮어쓰기」 재전송·AI 도구) 비교하지 않는다.
export interface UpdateEntityTypeRequest {
  type?: string | null; description?: string | null; naming?: string | null;
  resolution?: 'embedding' | 'exact' | null;
  expected?: { type?: string; description?: string; naming?: string; resolution?: string };
}
export interface CreatePropertyRequest {
  name: string; description: string; dataType: 'text' | 'number' | 'date'; unit: string | null;
}
// unit은 3-값이다: null="변경 없음", ""="단위 지우기"(서버가 NULL로 정규화), 그 외="설정".
export interface UpdatePropertyRequest {
  name?: string | null; description?: string | null;
  dataType?: 'text' | 'number' | 'date' | null; unit?: string | null;
  expected?: { name?: string; description?: string; dataType?: string; unit?: string };
}
// 끝점은 타입 id로 지목한다 — 이름으로 보내면 리네임과 경합할 때 어느 타입인지 알 수 없다.
export interface CreateRelationRequest {
  subjectTypeId: number; relation: string; objectTypeId: number; description: string;
}
// 끝점은 수정 대상이 아니다. 끝점이 바뀌면 다른 관계이므로 삭제 후 재생성이다.
export interface UpdateRelationRequest {
  relation?: string | null; description?: string | null;
  expected?: { relation?: string; description?: string };
}

// WD-129: 요소별 데이터셋 매핑 사용처(GET /ontology/{id}/mapping-usage). 매핑 spec 은 요소를 이름으로 참조하지만
// 서버가 현재 스키마로 이름→id 를 풀어 준다 — id 키라서 리네임 직후에도 캐시가 어긋나지 않는다.
// 사용처가 있는 요소만 담긴다. 조회자가 볼 수 없는 데이터셋(보안 등급)은 존재 은닉을 위해 id·이름 없이 hiddenCount 로만 온다.
export interface MappingUsageDataset { datasetId: number; datasetName: string }
export interface ElementMappingUsage { datasets: MappingUsageDataset[]; hiddenCount: number }
export interface OntologyMappingUsage {
  // 요소 id(JSON 객체 키라 문자열) → 사용처
  entityTypes: Record<string, ElementMappingUsage>;
  properties: Record<string, ElementMappingUsage>;
  relations: Record<string, ElementMappingUsage>;
}
