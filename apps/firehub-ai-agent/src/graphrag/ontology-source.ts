// 추출 시점 온톨로지 소스 — 데이터셋에 바인딩된 온톨로지를 api(DB 소유)에서 fetch한다.
// "기본 온톨로지" 폴백은 존재하지 않는다: 바인딩이 없으면 이 함수는 명확히 실패하고, 호출부가
// 그 실패를 그대로 사용자에게 전달해 "먼저 온톨로지를 연결하라"고 안내해야 한다(#678).
import type { FireHubApiClient } from '../mcp/api-client.js';
import { Ontology, deserializeOntology, type SerializedOntology } from './ontology.js';
import type { GraphReadVerdict } from './graph-read-gate.js';
import { GraphReadableOntologyId, VerifiedOntologyId } from './verified-ontology-id.js';

/**
 * 데이터셋이 온톨로지에 연결(바인딩)되어 있지 않은 상태(WD-807).
 *
 * <p>해소 함수는 적재(채팅 graphrag_ingest)·평가(run-eval)·검수 승인(그래프 변경 라우트)이 함께 쓰므로 변경 전용 거절 타입
 * (GraphMutationRejectedError)이 아니라 이 중립 타입을 던진다. 그래프 변경 라우트는 이 타입을 따로 골라 409 + 사유로
 * 돌린다 — 일반 Error 였을 때는 502 가 되어 firehub-api 가 「잠시 후 다시 시도해 주세요」로 바꿨고, 몇 번을 다시 해도
 * 같은 실패인데 검수자는 원인(미연결)과 조치(온톨로지 연결)를 알 수 없었다.
 */
export class OntologyNotBoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OntologyNotBoundError';
  }
}

/** 해소 결과 — 테넌트 경계(RLS)를 통과한 온톨로지. 쓰기·스키마 경로가 쓴다. */
export interface ResolvedOntology {
  ontology: Ontology;
  /** 테넌트 경계를 통과한 id. */
  ontologyId: VerifiedOntologyId;
}

/** 읽기 지점용 해소 결과 — 테넌트 경계에 더해 그래프 읽기 판정(WD-28) 결과를 싣는다. */
export interface ResolvedReadableOntology extends ResolvedOntology {
  /** 판정 통과 시 읽기 브랜드 id, 아니면 'restricted'(권한 없음)·'unavailable'(판정 조회 실패). */
  readable: GraphReadVerdict;
}

/** 쓰기·스키마 경로 해소가 api 클라이언트에서 쓰는 최소 표면 — 테넌트 경계 왕복만. 판정 API 는 일부러 뺐다. */
type ResolverClient = Pick<FireHubApiClient, 'getOntologyById'>;

/** 읽기 지점 해소의 표면 — 테넌트 경계 왕복 + 그래프 읽기 판정. */
type ReadableResolverClient = ResolverClient & Pick<FireHubApiClient, 'getOntologyGraphAccess' | 'hasDelegatedUser'>;

/**
 * id 로 온톨로지를 해소한다 — **그리고 그것이 요청자 테넌트의 것인지 확인한다.**
 *
 * 이 왕복이 그래프 경로의 유일한 테넌트 경계다. Neo4j 는 전 테넌트가 공유하는 단일 DB 라
 * RLS 가 없고 노드에 tenant_id 도 없으므로, "이 ontologyId 를 써도 되는가"는 RLS 가 걸린
 * firehub-api 의 ontology 테이블만 답할 수 있다. api 클라이언트가 위임(delegation) 바인딩돼 있어
 * 남의 온톨로지는 보이지 않고, 없는 것과 똑같이 예외가 된다 — 호출부는 그 예외를 잡지 말고
 * 그대로 올려 Neo4j 를 조회조차 하지 않아야 한다.
 *
 * 쓰기·스키마 경로(적재·표 투영·추론·describe·검수 반영)용이라 읽기 판정(WD-28)은 하지 않는다 — 읽기 제한·판정 장애가
 * 쓰기를 막으면 안 된다(스펙 §6). 그래프를 읽는 지점은 resolveReadableOntologyById 를 쓴다.
 */
export async function resolveOntologyById(
  apiClient: ResolverClient, ontologyId: number,
  /** bypassCache: 클라이언트의 온톨로지 캐시를 건너뛰고 지금 것을 읽는다(임대를 얻은 뒤의 표 투영, WD-1833). */
  opts?: { bypassCache?: boolean },
): Promise<ResolvedOntology> {
  const ontology = deserializeOntology(
    await (opts ? apiClient.getOntologyById(ontologyId, opts) : apiClient.getOntologyById(ontologyId)));
  // 위 왕복이 RLS 경계다 — 남의 온톨로지면 여기까지 오지 못하고 예외가 난다.
  // 브랜드는 이 파일에서만 만든다(여기와 아래 previousOntologyIds·ontologyIdsFromSystem·ontologyFromSystemRun) — 그래프를 만지는 함수들은 이 경로를 거칠 수밖에 없다
  // (근거는 verified-ontology-id.ts — 크로스테넌트 논거의 정본).
  return { ontology, ontologyId: ontologyId as VerifiedOntologyId };
}

/**
 * 데이터셋이 그래프에 썼던 온톨로지 중 지금 것을 뺀 「앞 온톨로지」(WD-1880). 목록이 없으면 빈 배열.
 * 테넌트 경계는 api 가 RLS 로 읽은 목록(graph_ontology_source)이라는 것이다 — 시작 요청·임대 응답의 graphOntologyIds 만 넣는다.
 * 지금 온톨로지는 반드시 뺀다 — 남으면 「쓴 것 없음」으로 정리해 방금 쓴 그래프를 지운다.
 */
export function previousOntologyIds(
  ids: readonly number[] | undefined, current: VerifiedOntologyId,
): VerifiedOntologyId[] {
  return [...new Set(ids ?? [])].filter((id) => id !== current).map((id) => id as VerifiedOntologyId);
}

/**
 * 삭제한 표 데이터셋을 정리할 온톨로지(WD-2041). 데이터셋과 연결 행이 이미 지워져 ai-agent 가 되읽을 것이 없다.
 * 테넌트 경계는 previousOntologyIds 와 같다 — api 워커가 RLS 로 읽은 출처 목록(graph_ontology_source)만 넣는다.
 * 내부 토큰 끝점(/agent/graph/dataset-cleanups)만 부른다. 같은 id 는 한 번만 남긴다.
 */
export function ontologyIdsFromSystem(ids: readonly number[]): VerifiedOntologyId[] {
  return [...new Set(ids)].map((id) => id as VerifiedOntologyId);
}

/** 자동 반영 실행이 받은 온톨로지 문서를 쓸 수 없는 상태 — 끝점이 400 으로 돌린다(WD-1833). */
export class SystemOntologyRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SystemOntologyRejectedError';
  }
}

/** api 가 자동 반영 실행에 실어 보내는 문서 — 온톨로지 응답에 온톨로지 id 를 더한 것. */
export type SystemOntologyDocument = SerializedOntology & { id?: number };

/**
 * 자동 반영 실행(WD-1833) 전용 해소 — 사용자 없이 도는 실행이라 ai-agent 가 되읽지 않고, api 가 **테넌트 범위에서 읽어**
 * 보낸 문서를 그대로 쓴다. 테넌트 경계는 그 api 의 읽기(RLS)이며, 이 함수는 내부 토큰 끝점(/agent/graph/table-projections)만
 * 부른다. 문서 id 가 매핑의 온톨로지와 다르면(또는 없으면) 다른 온톨로지의 정의로 쓰게 되므로 거절한다.
 */
export function ontologyFromSystemRun(doc: SystemOntologyDocument, expectedId: number): ResolvedOntology {
  if (doc.id !== expectedId) {
    throw new SystemOntologyRejectedError(
      `온톨로지 문서의 id(${String(doc.id)})가 매핑의 온톨로지(${expectedId})와 다릅니다.`,
    );
  }
  try {
    return { ontology: deserializeOntology(doc), ontologyId: expectedId as VerifiedOntologyId };
  } catch (e) {
    throw new SystemOntologyRejectedError(`온톨로지 문서를 해석할 수 없습니다: ${(e as Error).message}`);
  }
}

/**
 * 그래프 **읽기** 지점 전용 해소(WD-28) — 테넌트 경계(resolveOntologyById)를 거친 뒤 읽기 판정을 묻는다.
 * 쓰는 곳은 /agent/graph, graphrag_query, graphrag_structured_query, run-eval 뿐이다. 판정 결과는 throw 하지 않고
 * 값으로 돌려준다 — 라우트는 403/502 로, MCP 도구는 requireGraphReadable 로 각자 응답 형태를 정한다.
 * 테넌트 경계 실패(getOntologyById 예외)는 그대로 전파한다.
 */
export async function resolveReadableOntologyById(
  apiClient: ReadableResolverClient,
  ontologyId: number,
): Promise<ResolvedReadableOntology> {
  const resolved = await resolveOntologyById(apiClient, ontologyId);
  return { ...resolved, readable: await judgeGraphReadable(apiClient, resolved.ontologyId) };
}

/**
 * 그래프 읽기 판정(WD-28). 브랜드 GraphReadableOntologyId 를 만드는 **유일한** 곳이다.
 * - 대행 사용자가 없으면 판정할 주체가 없으므로 묻지 않고 'restricted'. (실경로에서는 FireHubApiClient 가 X-On-Behalf-Of 를
 *   항상 싣고, 그것이 없으면 api 가 인증 자체를 세우지 않아 getOntologyById 가 먼저 실패한다 — 그래도 명시한다.)
 * - `graphReadable === true` 만 통과 — api 가 답했는데 false·필드 없음·형식 이상이면 'restricted'(fail-closed).
 * - 판정 조회 자체의 실패(네트워크·5xx·타임아웃·404)는 'unavailable' — 읽기는 막되 "권한 없음"과 구분해,
 *   사용자가 일시 장애를 권한 문제로 오해하지 않고 재시도할 수 있게 한다. 로그를 남긴다(무로그 실패 금지, #308).
 */
async function judgeGraphReadable(
  apiClient: ReadableResolverClient,
  ontologyId: VerifiedOntologyId,
): Promise<GraphReadVerdict> {
  if (apiClient.hasDelegatedUser !== true) return 'restricted';
  try {
    const access = await apiClient.getOntologyGraphAccess(ontologyId);
    return access?.graphReadable === true ? (ontologyId as GraphReadableOntologyId) : 'restricted';
  } catch (e) {
    console.error(`[graphrag] 그래프 읽기 판정 조회 실패(ontologyId=${ontologyId}) — 읽기를 막는다:`, e);
    return 'unavailable';
  }
}

/**
 * 미연결 안내에 쓸 데이터셋 지칭 문구를 만든다(WD-1677) — 번호만으로는 검수 UI 토스트에서 어느 데이터셋인지 알기 어려워
 * 이름을 부가 조회해 「이름」 데이터셋(번호 N) 으로 가리킨다. 이름은 부가 정보라 조회 실패·빈 이름이면
 * 「데이터셋 N」으로 폴백한다 — 이름 조회 때문에 409 안내(OntologyNotBoundError)가 깨지면 안 된다.
 */
async function describeDataset(
  apiClient: Partial<Pick<FireHubApiClient, 'getDataset'>>,
  datasetId: number,
): Promise<string> {
  try {
    // getDataset 응답은 타입이 느슨하므로 필요한 name 만 좁혀 읽는다.
    const dataset = (await apiClient.getDataset?.(datasetId)) as { name?: unknown } | undefined;
    const name = typeof dataset?.name === 'string' ? dataset.name.trim() : '';
    if (name) return `「${name}」 데이터셋(번호 ${datasetId})`;
  } catch (e) {
    console.warn(`[graphrag] 미연결 안내용 데이터셋 이름 조회 실패(datasetId=${datasetId}) — 번호로 폴백한다:`, e);
  }
  return `데이터셋 ${datasetId}`;
}

/**
 * 데이터셋에 바인딩된 온톨로지를 해소한다.
 *
 * 바인딩 조회 자체가 실패하면(네트워크 오류 등) 그대로 전파한다 — 조용히 진행하면 어떤 온톨로지로
 * 적재/조회했는지 알 수 없는 상태가 되고, 그 실수는 그래프가 이미 잘못 적재된 뒤에야 드러난다.
 * 바인딩이 없으면(ontologyId === null) 사용자에게 그대로 보여줄 수 있는 OntologyNotBoundError 를 던진다 —
 * 그래프 변경 라우트가 이 타입을 409 + 사유로 돌려 검수 UI 에 조치 안내가 보인다(WD-807).
 *
 * 쓰기·스키마 경로용이라 그래프 읽기 판정(WD-28)은 하지 않는다 — 읽기 지점은 resolveReadableOntologyById 를 쓴다.
 */
export async function resolveDatasetOntology(
  apiClient: ResolverClient & Pick<FireHubApiClient, 'getDatasetOntology'> & Partial<Pick<FireHubApiClient, 'getDataset'>>,
  datasetId: number,
): Promise<ResolvedOntology> {
  const { ontologyId } = await apiClient.getDatasetOntology(datasetId);
  if (ontologyId == null) {
    // 문구는 검수 UI 토스트(사람)에도 그대로 보이므로 내부 도구 이름을 넣지 않는다 — 채팅 에이전트는 dataset-manager
    // 프롬프트의 연결 절차(graphrag_bind_ontology)를 따로 안다.
    throw new OntologyNotBoundError(
      `${await describeDataset(apiClient, datasetId)}은(는) 지식 모델에 연결되어 있지 않습니다. `
        + '데이터셋 상세 화면의 「지식 모델 연결」에서 먼저 지식 모델을 연결하세요.',
    );
  }
  return resolveOntologyById(apiClient, ontologyId);
}
