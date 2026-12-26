/**
 * 온톨로지(지식그래프) API MSW 핸들러(WD-1435 Task 3) — E2E `setupOntologyMocks`·`mockOntologyGraph` 와
 * 같은 응답 모양을 MSW 로 옮긴 것. 데이터는 E2E 팩토리를 그대로 써서 두 계층의 응답이 어긋나지 않게 한다.
 * (admin.fixture 는 playwright 를 런타임에 import 하므로 쓰지 않는다.)
 *
 * 사용법 — 온톨로지 화면 시험(Task 3·4)이 `renderScreen(..., { handlers })` 에 넘긴다.
 *   - 기본값만 쓰면 목록 2건(id 1·2, 둘 다 active) + id 1 스키마(6타입) + id 2 빈 스키마 + 그래프 7노드.
 *   - 한 시험만 다르게 만들려면 옵션으로 소스를 바꾸거나, 이 배열 <b>앞에</b> 자기 핸들러를 둔다
 *     (배열 앞쪽이 이긴다 — `handlers: [http.get(...), ...ontologyHandlers()]`).
 *   - 소스는 값 또는 <b>호출 시점마다 평가되는 함수</b>다. 함수가 `ONTOLOGY_FAIL` 을 돌려주면 그 요청만 500 으로 떨어진다
 *     (실패 뒤 회복 같은 시나리오는 함수 안에서 호출 횟수·플래그를 본다).
 *   - `record` 를 주면 목록·스키마·그래프 요청을 기록한다 — 「요청이 나가지 않았다/몇 번 나갔다」 단언용.
 */
import { http, type HttpHandler, HttpResponse } from 'msw';

import type {
  GraphData,
  GraphSyncStatus,
  OntologyMappingUsage,
  OntologySchema,
  OntologySummary,
} from '@/types/ontology';

import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import {
  createMappingUsage,
  createOntologyGraph,
  createOntologySchema,
  createSecondOntologySchema,
} from '../../../e2e/factories/ontology.factory';

const API = '/api/v1';

/** 소스 함수가 이 값을 돌려주면 해당 GET 이 500 으로 떨어진다(E2E `SETTINGS_FETCH_ERROR` 와 같은 규약). */
export const ONTOLOGY_FAIL = 'fail' as const;

/** 값 또는 호출 시점마다 평가되는 함수 — 함수는 ONTOLOGY_FAIL 로 실패를 흉내 낼 수 있다. */
export type OntologySource<T, A extends unknown[] = []> = T | ((...args: A) => T | typeof ONTOLOGY_FAIL);

/** 그래프 응답으로 403·500 등 오류 본문과 상태를 직접 줄 때 쓴다. */
export type OntologyErrorResponse = { status: number; body: unknown };

/** 요청 기록 — `record` 옵션에 빈 객체를 넘기면 핸들러가 채운다. */
export type OntologyRecord = {
  /** GET /ontologies 호출 횟수 */
  listCalls?: number;
  /** GET /ontology/{id} 로 조회한 id 목록(순서대로) */
  schemaIds?: number[];
  /** GET /ontology/{id}/graph 가 받은 pathname 목록(순서대로) */
  graphPaths?: string[];
  /** GET /ontology/{id}/graph-syncs 호출 횟수 */
  graphSyncCalls?: number;
};

export type OntologyHandlersOptions = {
  /** GET /ontologies — 기본 createOntologySummaries()(active 2건) */
  summaries?: OntologySource<OntologySummary[]>;
  /** GET /ontology/{id} — id 별 스키마. 없는 id 는 404. 기본 {1: 6타입, 2: 빈 스키마} */
  schemas?: Record<number, OntologySchema>;
  /** GET /ontology/{id}/graph — 고정 그래프 또는 id 를 받는 함수 또는 오류 응답. 기본 createOntologyGraph() */
  graph?: GraphData | OntologyErrorResponse | ((ontologyId: number) => GraphData | OntologyErrorResponse | typeof ONTOLOGY_FAIL);
  /** GET /ontology/{id}/mapping-usage — 기본 「사용처 없음」 */
  mappingUsage?: OntologyMappingUsage;
  /** GET /ontology/{id}/graph-syncs — 표 데이터셋의 반영 상태. 기본 [] (배너 없음) */
  graphSyncs?: OntologySource<GraphSyncStatus[], [number]>;
  /** 요청 기록 */
  record?: OntologyRecord;
};

const isErrorResponse = (v: unknown): v is OntologyErrorResponse =>
  typeof v === 'object' && v !== null && 'status' in v && 'body' in v;

/**
 * 온톨로지 읽기 API 전체 핸들러 — 목록·스키마(by id)·그래프(by id)·매핑 사용처.
 * 쓰기(POST/PATCH/DELETE)는 시험마다 캡처 모양이 달라 여기 두지 않는다 — 각 시험이 앞에 얹는다.
 */
export function ontologyHandlers(opts: OntologyHandlersOptions = {}): HttpHandler[] {
  const schemas = opts.schemas ?? { 1: createOntologySchema(), 2: createSecondOntologySchema() };
  const record = opts.record;
  const failure = () => HttpResponse.json({ message: '조회 실패' }, { status: 500 });
  return [
    http.get(`${API}/ontologies`, () => {
      if (record) record.listCalls = (record.listCalls ?? 0) + 1;
      const source = opts.summaries ?? createOntologySummaries();
      const body = typeof source === 'function' ? source() : source;
      return body === ONTOLOGY_FAIL ? failure() : HttpResponse.json(body);
    }),
    // 그래프·반영 상태·사용처 경로가 `/ontology/:id` 보다 구체적이라 따로 정의한다(MSW 는 경로 전체가 맞아야 매칭된다).
    http.get(`${API}/ontology/:id/graph`, ({ request, params }) => {
      const url = new URL(request.url);
      if (record) (record.graphPaths ??= []).push(url.pathname);
      const source = opts.graph ?? createOntologyGraph();
      const body = typeof source === 'function' ? source(Number(params.id)) : source;
      if (body === ONTOLOGY_FAIL) return failure();
      if (isErrorResponse(body)) return HttpResponse.json(body.body as object, { status: body.status });
      return HttpResponse.json(body);
    }),
    http.get(`${API}/ontology/:id/graph-syncs`, ({ params }) => {
      if (record) record.graphSyncCalls = (record.graphSyncCalls ?? 0) + 1;
      const source = opts.graphSyncs ?? [];
      const body = typeof source === 'function' ? source(Number(params.id)) : source;
      return body === ONTOLOGY_FAIL ? failure() : HttpResponse.json(body);
    }),
    http.get(`${API}/ontology/:id/mapping-usage`, () => HttpResponse.json(opts.mappingUsage ?? createMappingUsage())),
    http.get(`${API}/ontology/:id`, ({ params }) => {
      const id = Number(params.id);
      if (record) (record.schemaIds ??= []).push(id);
      const schema = schemas[id];
      return schema ? HttpResponse.json(schema) : HttpResponse.json({ message: '지식 모델을 찾을 수 없습니다.' }, { status: 404 });
    }),
  ];
}
