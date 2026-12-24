import type {
  CreateOntologyRequest,
  GraphData,
  GraphSyncStatus,
  OntologySchema,
  OntologyStatus,
  OntologySummary,
} from '@/types/ontology';

import { client } from './client';

// 온톨로지 시각화/편집/생명주기 API.
export const ontologyApi = {
  // bare GET /ontology(id 없는 기본 온톨로지 조회)의 프론트 래퍼는 M-2(S2 최종 리뷰)로 제거했다 —
  // by-id 이관(useOntologyById) 이후 프론트 호출부가 하나도 남지 않았다. 백엔드 엔드포인트 자체는
  // ai-agent와 문서 파이프라인이 계속 쓰므로 건드리지 않는다.
  // 한 온톨로지에 적재된 인스턴스 그래프. id 는 필수다 — 무스코프 GET /ontology/graph 는 제거됐다:
  // Neo4j 에는 RLS 가 없어 전체를 내려주면 다른 테넌트의 그래프까지 응답에 실려 나갔다.
  getGraph: (ontologyId: number) => client.get<GraphData>(`/ontology/${ontologyId}/graph`),
  // 이 온톨로지에 묶인 표 데이터셋들의 반영 상태 — 가벼운 응답이라 그래프 대신 이것을 폴링한다(WD-1834).
  listGraphSyncs: (ontologyId: number) => client.get<GraphSyncStatus[]>(`/ontology/${ontologyId}/graph-syncs`),
  // 실패한 반영을 다시 돌린다. 응답은 그 데이터셋의 새 상태(보통 SYNCING)다.
  retryGraphSync: (datasetId: number) => client.post<GraphSyncStatus>(`/datasets/${datasetId}/graph-sync/retry`),
  // 목록. status 미지정 시 서버 기본값(active만)이 적용된다. 관리 화면은 'all'을 넘긴다.
  listOntologies: (status?: OntologyStatus | 'all') =>
    client.get<OntologySummary[]>('/ontologies', { params: status ? { status } : undefined }),
  getOntologyById: (id: number) => client.get<OntologySchema>(`/ontology/${id}`),
  // 신규 생성 — 생성된 온톨로지 id를 201로 반환한다.
  createOntology: (req: CreateOntologyRequest) => client.post<number>('/ontologies', req),
  // 요소 단위 편집(S2)은 ontologyElementApi(ontology-element.ts)가 전담한다 — 전체 스키마를
  // 왕복시키던 id 스코프 full-document PUT(updateOntologyById)은 Task 6에서 제거했다.
  // 상태 전이(활성화/은퇴/복귀) — 스키마 편집과 분리된 전용 경로. 본문 없이 상태만 보내므로
  // 호출부가 대상 온톨로지 스키마를 미리 조회할 필요가 없고, schema_version도 올라가지 않는다.
  updateOntologyStatus: (id: number, status: OntologyStatus) =>
    client.patch<void>(`/ontology/${id}/status`, { status }),
  // 삭제 — 참조 중(데이터셋이 바인딩/매핑돼 있음)이면 409. id 무관하게 균일한 규칙이다(#678 — "기본
  // 온톨로지" 특별 취급 없음).
  deleteOntology: (id: number) => client.delete<void>(`/ontology/${id}`),
};
