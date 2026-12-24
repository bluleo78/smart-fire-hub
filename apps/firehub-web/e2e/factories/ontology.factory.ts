/**
 * 온톨로지 시각화 모킹 데이터 팩토리
 * src/types/ontology.ts 타입 기반으로 테스트용 스키마/그래프 객체를 생성한다.
 * 스키마는 firehub-ai-agent의 CORE_ONTOLOGY(화재조사 도메인, 6엔티티/6트리플)와 동일한 구조로 맞춘다.
 */

import type {
  EntityTypeDef,
  EntityTypeDeletion,
  EntityTypeMutation,
  GraphData,
  GraphNode,
  GraphSyncStatus,
  OntologyMappingUsage,
  OntologySchema,
  Property,
  PropertyMutation,
  RelationMutation,
  Triple,
  VersionOnly,
} from '@/types/ontology';

/** CORE_ONTOLOGY 엔티티 정의(6타입) — Incident/Damage는 exact, 나머지는 embedding 해소 정책.
 * Damage에 데이터 프로퍼티(피해액) 1개를 부여해 편집 라운드트립 시 미편집 properties 보존을 검증할 수 있게 한다.
 * id(S2): 실서버 GET 응답은 ontology_entity_type.id를 항상 채워 보낸다 — 요소 단위 편집 화면(아웃라인·
 * 인스펙터)이 이 id로 대상을 지목하므로 모킹도 실서버와 같은 모양을 유지해야 한다. */
function createEntityTypeDefs(): EntityTypeDef[] {
  return [
    { id: 1, type: 'Incident', description: '사건/이벤트 (예: 발생한 화재)', naming: '문서마다 고유', resolution: 'exact', properties: [] },
    { id: 2, type: 'Building', description: '물리적 장소/건물', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
    { id: 3, type: 'Cause', description: '발화·발생 원인', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
    {
      id: 4,
      type: 'Damage',
      description: '피해 내역',
      naming: '본문 표기 보존',
      resolution: 'exact',
      properties: [{ id: 1, name: '피해액', description: '추정 재산 피해액(원)', dataType: 'number', unit: '원' }],
    },
    { id: 5, type: 'Equipment', description: '소방 설비/장비', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
    { id: 6, type: 'Regulation', description: '관련 법규/기준', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
  ];
}

/** CORE_ONTOLOGY 관계 정의(6트리플). id/subjectTypeId/objectTypeId(S2): 위 엔티티 id와 짝지어 둔다. */
function createTriples(): Triple[] {
  return [
    { id: 1, subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '사건이 발생한 장소', subjectTypeId: 1, objectTypeId: 2 },
    { id: 2, subject: 'Incident', relation: 'CAUSED_BY', object: 'Cause', description: '사건의 발화·발생 원인', subjectTypeId: 1, objectTypeId: 3 },
    { id: 3, subject: 'Incident', relation: 'RESULTED_IN', object: 'Damage', description: '사건이 초래한 피해', subjectTypeId: 1, objectTypeId: 4 },
    { id: 4, subject: 'Building', relation: 'HAS_EQUIPMENT', object: 'Equipment', description: '건물이 보유한 설비', subjectTypeId: 2, objectTypeId: 5 },
    { id: 5, subject: 'Incident', relation: 'VIOLATED', object: 'Regulation', description: '사건에서 위반된 규정', subjectTypeId: 1, objectTypeId: 6 },
    { id: 6, subject: 'Equipment', relation: 'GOVERNED_BY', object: 'Regulation', description: '설비를 규율하는 규정', subjectTypeId: 5, objectTypeId: 6 },
  ];
}

/** 온톨로지 스키마(GET /api/v1/ontology) 응답 객체 생성 */
export function createOntologySchema(overrides?: Partial<OntologySchema>): OntologySchema {
  return {
    domain: '화재조사 보고서',
    schemaVersion: 1,
    entities: createEntityTypeDefs(),
    relations: createTriples(),
    ...overrides,
  };
}

/**
 * (WD-1355) 실제 운영 크기에 가까운 대형 스키마 — 클릭 INP 측정용.
 * 기본 팩토리(6타입)는 인스펙터·캔버스가 너무 가벼워 클릭 비용이 드러나지 않으므로, 타입을 늘리고 타입마다
 * 속성을 채운다. 앞 6개는 기본 CORE 타입(Incident id=1 포함)을 그대로 두어 기존 id 가정이 유지되고,
 * 나머지는 id 7부터 이어 붙인다. 관계는 기본 6트리플을 유지하고, 마지막 기본 타입(id 6)부터 id 7, 8, … typeCount 를 거쳐
 * 다시 id 1 로 돌아오는 고리를 더해 캔버스 간선도 늘린다.
 * typeCount 는 기본 타입 수(6)보다 작게 줄 수 없다 — 더 작으면 6 으로 올린다(기본 타입은 지우지 않는다). 6 이면 고리는 6→1 한 간선이다.
 */
export function createLargeOntologySchema(typeCount = 24, propsPerType = 10): OntologySchema {
  const base = createOntologySchema();
  // 기본 타입은 지우지 않으므로 그보다 작은 typeCount 는 기본 타입 수로 올린다.
  const count = Math.max(typeCount, base.entities.length);
  const dataTypes: Array<Property['dataType']> = ['text', 'number', 'date'];
  const makeProps = (typeId: number): Property[] =>
    Array.from({ length: propsPerType }, (_, i) => ({
      id: typeId * 100 + i,
      name: `속성${i + 1}`,
      description: `타입 ${typeId} 의 ${i + 1}번째 속성 설명`,
      dataType: dataTypes[i % dataTypes.length],
      unit: i % 3 === 1 ? '원' : null,
    }));
  // 기본 타입은 속성이 비었거나 1개뿐이라, propsPerType 만큼 채워 넣는다(Damage 의 기존 속성은 덮어쓴다).
  const entities: EntityTypeDef[] = base.entities.map((e) => ({ ...e, properties: makeProps(e.id ?? 0) }));
  for (let id = entities.length + 1; id <= count; id++) {
    entities.push({
      id,
      type: `Type${id}`,
      description: `대형 스키마용 타입 ${id}`,
      naming: '본문 표기 보존',
      resolution: id % 2 === 0 ? 'embedding' : 'exact',
      properties: makeProps(id),
    });
  }
  const relations: Triple[] = [...base.relations];
  // 고리: 마지막 기본 타입(id 6) → 7 → … → count → 1.
  for (let i = base.entities.length; i <= count; i++) {
    const next = i === count ? 1 : i + 1;
    relations.push({
      id: relations.length + 1,
      subject: entities[i - 1].type,
      relation: `LINKS_TO_${i}`,
      object: entities[next - 1].type,
      description: `타입 ${i} 에서 ${next} 로 이어지는 관계`,
      subjectTypeId: i,
      objectTypeId: next,
    });
  }
  return { ...base, entities, relations };
}

/**
 * 두 번째 온톨로지(id=2, createOntologySummaries 기본값) 스키마.
 *
 * entities를 비워 두는 것이 핵심이다: 픽스처가 id=2도 모킹해야 하는데(#677 이후 타입 필터가
 * active 온톨로지를 합쳐 본다) 타입을 채우면 합집합이 늘어 기존 count(6) 단언들이 전부 깨진다.
 * 여러 온톨로지의 타입을 실제로 합치는 동작은 ontology.spec.ts의 전용 테스트가 따로 검증한다.
 */
export function createSecondOntologySchema(): OntologySchema {
  return createOntologySchema({ domain: '건축물 대장', entities: [], relations: [] });
}

/** 인스턴스 그래프 노드 키 상수 — 스펙에서 특정 노드를 재참조할 때 사용 */
export const ONTOLOGY_GRAPH_NODE_KEYS = {
  incident1: 'incident-1',
  incident2: 'incident-2',
  building: 'building-1',
  cause: 'cause-1',
  damage: 'damage-1',
  equipment: 'equipment-1',
  regulation: 'regulation-1',
} as const;

/** 인스턴스 그래프(GET /api/v1/ontology/graph) 응답 객체 생성 — Incident 2개 + 나머지 타입 각 1개, 총 7노드 */
export function createOntologyGraph(overrides?: Partial<GraphData>): GraphData {
  // schemaVersion: incident1=1(현재 스키마와 동일 — 정상 표시), incident2=null(스탬프 도입 이전
  // 레거시 노드 — 표시 안 함), 나머지는 1(구버전 표시 테스트는 schema override로 별도 구성).
  // ontologyId: incident1을 제외한 모두 id=1(기본 스펙의 유일한 active 온톨로지)에 적재된 것으로
  // 취급한다. incident2는 schemaVersion과 마찬가지로 스탬프 도입 이전 레거시 노드라 ontologyId도 null.
  const nodes: GraphNode[] = [
    { key: ONTOLOGY_GRAPH_NODE_KEYS.incident1, type: 'Incident', name: '강남구 오피스텔 화재(2026-03-02)', sourceChunkCount: 5, schemaVersion: 1, ontologyId: 1 },
    { key: ONTOLOGY_GRAPH_NODE_KEYS.incident2, type: 'Incident', name: '송파구 아파트 화재(2026-04-11)', sourceChunkCount: 3, schemaVersion: null, ontologyId: null },
    { key: ONTOLOGY_GRAPH_NODE_KEYS.building, type: 'Building', name: '강남타워', sourceChunkCount: 4, schemaVersion: 1, ontologyId: 1 },
    { key: ONTOLOGY_GRAPH_NODE_KEYS.cause, type: 'Cause', name: '전기적 요인(누전)', sourceChunkCount: 2, schemaVersion: 1, ontologyId: 1 },
    { key: ONTOLOGY_GRAPH_NODE_KEYS.damage, type: 'Damage', name: '재산피해 약 3200만원', sourceChunkCount: 2, schemaVersion: 1, ontologyId: 1 },
    { key: ONTOLOGY_GRAPH_NODE_KEYS.equipment, type: 'Equipment', name: '스프링클러설비', sourceChunkCount: 3, schemaVersion: 1, ontologyId: 1 },
    { key: ONTOLOGY_GRAPH_NODE_KEYS.regulation, type: 'Regulation', name: '소방시설법 제9조', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
  ];
  const edges = [
    { subjectKey: ONTOLOGY_GRAPH_NODE_KEYS.incident1, type: 'OCCURRED_AT', objectKey: ONTOLOGY_GRAPH_NODE_KEYS.building },
    { subjectKey: ONTOLOGY_GRAPH_NODE_KEYS.incident1, type: 'CAUSED_BY', objectKey: ONTOLOGY_GRAPH_NODE_KEYS.cause },
    { subjectKey: ONTOLOGY_GRAPH_NODE_KEYS.incident1, type: 'RESULTED_IN', objectKey: ONTOLOGY_GRAPH_NODE_KEYS.damage },
    { subjectKey: ONTOLOGY_GRAPH_NODE_KEYS.building, type: 'HAS_EQUIPMENT', objectKey: ONTOLOGY_GRAPH_NODE_KEYS.equipment },
    { subjectKey: ONTOLOGY_GRAPH_NODE_KEYS.incident1, type: 'VIOLATED', objectKey: ONTOLOGY_GRAPH_NODE_KEYS.regulation },
    { subjectKey: ONTOLOGY_GRAPH_NODE_KEYS.incident2, type: 'OCCURRED_AT', objectKey: ONTOLOGY_GRAPH_NODE_KEYS.building },
  ];
  return { nodes, edges, ...overrides };
}

/**
 * (WD-378) 대형 인스턴스 그래프 — 운영 지식그래프와 같은 타입 비율·관계 모양을 축소/확대해 만든다.
 *
 * scale=1이면 운영 신고 규모(노드 3,071 = Incident 1530·Damage 765·Building 306·Equipment 190·
 * Cause 153·Regulation 127, 관계 약 5,100)이고, 회귀 테스트는 scale을 낮춰 수 초 안에 돌게 한다.
 * 관계는 CORE_ONTOLOGY 트리플(OCCURRED_AT·CAUSED_BY·RESULTED_IN·HAS_EQUIPMENT·GOVERNED_BY)을 따라
 * 타입을 가로질러 건다 — 같은 타입끼리만 이어진 그래프는 묶기 레이아웃이 일을 거의 안 해 부하가 재현되지 않는다.
 * 원인(Cause) 선택은 고정 시드 LCG로 섞어, 실행마다 같은 그래프가 나오게(측정 재현성) 한다.
 */
export function createLargeOntologyGraph(scale = 1): GraphData {
  const counts: Array<[string, number]> = [
    ['Incident', 1530],
    ['Damage', 765],
    ['Building', 306],
    ['Equipment', 190],
    ['Cause', 153],
    ['Regulation', 127],
  ];
  const keysByType = new Map<string, string[]>();
  const nodes: GraphNode[] = [];
  for (const [type, base] of counts) {
    const n = Math.max(1, Math.round(base * scale));
    const keys: string[] = [];
    for (let i = 0; i < n; i++) {
      const key = `${type.toLowerCase()}:${i}`;
      keys.push(key);
      nodes.push({ key, type, name: `${type} ${i}`, sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 });
    }
    keysByType.set(type, keys);
  }
  const k = (type: string) => keysByType.get(type) ?? [];
  let seed = 378;
  const rand = (len: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % len;
  };
  const edges: GraphData['edges'] = [];
  k('Incident').forEach((key, i) => {
    edges.push({ subjectKey: key, type: 'RESULTED_IN', objectKey: k('Damage')[i % k('Damage').length] });
    edges.push({ subjectKey: key, type: 'OCCURRED_AT', objectKey: k('Building')[i % k('Building').length] });
    edges.push({ subjectKey: key, type: 'CAUSED_BY', objectKey: k('Cause')[rand(k('Cause').length)] });
  });
  k('Building').forEach((key, i) =>
    edges.push({ subjectKey: key, type: 'HAS_EQUIPMENT', objectKey: k('Equipment')[i % k('Equipment').length] }),
  );
  k('Equipment').forEach((key, i) =>
    edges.push({ subjectKey: key, type: 'GOVERNED_BY', objectKey: k('Regulation')[i % k('Regulation').length] }),
  );
  return { nodes, edges };
}

// 요소 단위 편집(S2) 뮤테이션 응답 모킹 — EntityInspector(Task 4)의 PATCH/POST/DELETE 엔드포인트가
// 돌려주는 형태(src/types/ontology.ts 참고). schemaVersion 기본값 2는 createOntologySchema()의
// 초기 스키마 버전(1)에서 한 번 증가한 값 — useOntologyElementMutations의 낙관적 갱신 로직이
// "내가 유발한 증가분(prev+1)"과 일치해야 재조회 없이 캐시가 직접 갱신된다.
export function createEntityTypeMutation(entityType: EntityTypeDef, schemaVersion = 2): EntityTypeMutation {
  return { schemaVersion, entityType };
}

export function createPropertyMutation(property: Property, schemaVersion = 2): PropertyMutation {
  return { schemaVersion, property };
}

export function createEntityTypeDeletion(deletedRelationIds: number[] = [], schemaVersion = 2, deletedNodeCount = 0): EntityTypeDeletion {
  return { schemaVersion, deletedRelationIds, deletedNodeCount };
}

// RelationInspector(Task 5)의 POST/PATCH /relations 엔드포인트가 돌려주는 형태.
export function createRelationMutation(relation: Triple, schemaVersion = 2): RelationMutation {
  return { schemaVersion, relation };
}

export function createVersionOnly(schemaVersion = 2): VersionOnly {
  return { schemaVersion };
}

/**
 * WD-129: 요소별 데이터셋 매핑 사용처(GET /ontology/{id}/mapping-usage). 기본값은 "아무 매핑도 쓰지 않음"(사용처 있는 요소만 담긴다) —
 * 삭제 확인 창이 평소처럼 열리고 확인 버튼이 활성이다. 테스트는 필요한 요소 id 만 덮어쓴다(키는 요소 id 문자열).
 */
export function createMappingUsage(overrides: Partial<OntologyMappingUsage> = {}): OntologyMappingUsage {
  return { entityTypes: {}, properties: {}, relations: {}, ...overrides };
}

/** 표 데이터셋의 그래프 반영 상태(GET /api/v1/ontology/{id}/graph-syncs 항목) — 기본은 오래전에 반영을 마친 SYNCED */
export function createGraphSyncStatus(overrides?: Partial<GraphSyncStatus>): GraphSyncStatus {
  return {
    datasetId: 11,
    datasetName: '화재 출동 내역',
    state: 'SYNCED',
    lastSyncedAt: '2026-01-01T09:00:00',
    lastError: null,
    rowCount: 100,
    progressRows: 100,
    attemptCount: 0,
    nextAttemptAt: '2026-01-01T09:00:00',
    canRetry: true,
    ...overrides,
  };
}
