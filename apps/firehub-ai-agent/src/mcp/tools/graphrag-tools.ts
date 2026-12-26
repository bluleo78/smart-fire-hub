// GraphRAG 적재/질의 MCP 도구. register 규약: (apiClient, safeTool, jsonResult) => Tool[]
import { z } from 'zod/v4';
import type { FireHubApiClient } from '../api-client.js';
import type { PropertyDefinition, ReviewItem } from '../api-client/review-api.js';
import type { SafeToolFn, JsonResultFn, GraphragCredentials } from '../firehub-mcp-server.js';
import { policyBlockedOf } from '../policy-blocked.js';
import { stripEdgeSpace } from './text-rules.js';
import { searchDisabledResult } from '../api-client/platform-db-api.js';
import { ingestDataset } from '../../graphrag/ingest.js';
import { extractGraph } from '../../graphrag/extractor.js';
import { createCompleter } from '../../graphrag/llm-completer.js';
import { loadGraph, type ChunkSource } from '../../graphrag/loader.js';
import { loadNamedMergeRedirects } from '../../graphrag/merge-redirects.js';
import { removeUnreadProperties, removeVanishedProperties } from '../../graphrag/property-cleanup.js';
import { SKIPPED_LONG_NAMES_NOTICE } from '../../graphrag/long-names.js';
import type { ResolvedGraph } from '../../graphrag/resolver.js';
import { bootstrapConstraints } from '../../graphrag/neo4j-client.js';
import { retrieve } from '../../graphrag/retriever.js';
import { projectTableDataset, DataPage } from '../../graphrag/table-projection.js';
import { reconcileDepsFor, tableProjectionDeps } from '../../graphrag/table-projection-deps.js';
import { ProjectionLease } from '../../graphrag/table-projection-lease.js';
import {
  failureMessage, judgeProjection, tableProjectionRuns, type ProjectionOutcome,
} from '../../graphrag/table-projection-run.js';
import type { VerifiedOntologyId } from '../../graphrag/verified-ontology-id.js';
import { deserializeOntology } from '../../graphrag/ontology.js';
import { profileColumns } from '../../graphrag/column-profiler.js';
import { inferMapping } from '../../graphrag/mapping-inference.js';
import { inferOntology, DatasetEvidence, RESERVED_PROPERTY_NAMES } from '../../graphrag/ontology-inference.js';
// 추출 시점 온톨로지는 api(DB 소유)에서 fetch한다. 데이터셋 바인딩이 없으면 예외가 던져진다(폴백 없음).
import { resolveDatasetOntology, resolveOntologyById, resolveReadableOntologyById } from '../../graphrag/ontology-source.js';
// 그래프 읽기 게이트(WD-28) — ontology-source 와 별 모듈이라 도구 테스트가 해소만 목으로 바꿔도 게이트는 실코드로 돈다.
import { requireGraphReadable } from '../../graphrag/graph-read-gate.js';
import { structuredQuery, Filter, Operator } from '../../graphrag/structured-query.js';
import { link as semanticLink } from '../../graphrag/semantic-link.js';
import { isEditConflictError, isReviewPropertyChangedError } from '../api-errors.js';

/**
 * MCP 도구가 LLM에 노출하는 itemType 짧은 이름 ↔ 백엔드 DB의 실제 item_type 값 매핑.
 *
 * 왜 필요한가: 백엔드(ReviewItemService)는 item_type 컬럼에 'synonym_merge' 같은 긴 이름을 쓰지만,
 * 도구 스키마는 LLM 프롬프트를 짧게 유지하려 'synonym' 같은 짧은 이름을 쓴다. 이 매핑이 없으면
 * ① listReviewItems(status, itemType) 필터가 itemType 을 그대로 서버에 보내 항상 매칭 실패(빈 배열)로
 *    조용히 새고(#427이 의존하는 findPendingPropertyReview도 이 경로를 탄다),
 * ② 서버가 돌려주는 item.itemType(긴 이름)이 summarizeReviewItem 의 switch(짧은 이름) 어디에도 안 걸려
 *    모든 항목이 "알 수 없는 항목 타입"으로 표시되며,
 * ③ graphrag_approve_review_item 의 property 타입 판별(target.itemType === 'property')도 항상 거짓이 돼
 *    정정값(correctedValue) 필수/금지 가드가 뒤집힌다.
 */
const ITEM_TYPE_TO_DB: Record<string, string> = {
  synonym: 'synonym_merge', property: 'property_normalization',
  entity: 'entity_extraction', relation: 'relation_extraction',
};
const ITEM_TYPE_FROM_DB: Record<string, string> = Object.fromEntries(
  Object.entries(ITEM_TYPE_TO_DB).map(([short, db]) => [db, short]),
);
/**
 * api 가 404 로 답한 오류인가. api-client 인터셉터가 던지는 에러는 status를 직접 실어 보낸다(#423).
 * response.status는 과거 형태/직접 axios 에러 호환을 위한 폴백.
 */
function isNotFound(err: unknown): boolean {
  const e = err as { status?: number; response?: { status?: number } } | undefined;
  return (e?.status ?? e?.response?.status) === 404;
}
/** LLM이 쓰는 짧은 itemType을 서버 필터 파라미터용 긴 이름으로 변환(모르는 값은 그대로 통과). */
function toDbItemType(itemType?: string): string | undefined {
  return itemType == null ? itemType : (ITEM_TYPE_TO_DB[itemType] ?? itemType);
}
/** 서버가 돌려준 항목의 itemType(긴 이름)을 LLM이 아는 짧은 이름으로 되돌린다(모르는 값은 그대로 통과). */
function normalizeReviewItem<T extends { itemType: string }>(item: T): T {
  return { ...item, itemType: ITEM_TYPE_FROM_DB[item.itemType] ?? item.itemType };
}

/**
 * 속성 항목의 이름·타입·단위를 지금 지식 모델의 값으로 바꾼 payload(WD-1920). 승인은 지금 정의로 저장하므로 등록 때 이름을 보이면
 * 사용자가 확인한 것과 다른 속성에 저장되는 것처럼 보인다. 서버가 지금 정의를 싣지 않았으면 payload 그대로다.
 */
function currentPayload(item: Pick<ReviewItem, 'payload' | 'currentProperty'>): Record<string, unknown> {
  const p = item.payload ?? {};
  const cur = item.currentProperty;
  // 단위가 없어졌으면 등록 때 단위가 남지 않게 undefined 로 덮는다.
  return cur ? { ...p, propertyName: cur.name, dataType: cur.dataType, unit: cur.unit } : p;
}

/**
 * 검수 항목을 타입별로 정규화한다.
 *
 * 왜 payload 를 그대로 흘리지 않는가: payload 는 itemType 마다 필드가 다른 자유 JSON 이라,
 * 그대로 넘기면 모델이 타입별 필드명을 추측하거나(환각) 프롬프트에 하드코딩하게 된다.
 * 사람이 읽을 수 있는 한 줄 summary 로 환원해 넘긴다.
 */
export function summarizeReviewItem(item: {
  id: number; itemType: string; status: string; datasetId: number | null;
  signalScore: number | null; reason: string | null; payload: Record<string, unknown>; createdAt?: string;
  blockedReason?: string; currentProperty?: ReviewItem['currentProperty'];
}): Record<string, unknown> {
  const p = currentPayload(item);
  const s = (k: string) => (p[k] == null ? '' : String(p[k]));
  // 속성 단위(WD-1900) — number 속성의 정정값 기준이므로 number 일 때만 보인다.
  // 타입은 api 처럼 대소문자 구분 없이 본다 — 옛 항목의 단위를 빠뜨리면 보인 정의가 어긋나 승인이 막힌다(WD-1927).
  const unit = item.itemType === 'property' && s('dataType').toLowerCase() === 'number' ? s('unit') : '';
  let summary: string;
  switch (item.itemType) {
    case 'synonym':
      summary = `동의어 병합 후보: ${s('entityType')} "${s('nameA')}" ↔ "${s('nameB')}"`;
      break;
    case 'property':
      summary = `속성 정규화 실패: ${s('entityType')} ${s('propertyName')}(${s('dataType')}${unit ? `, 단위 ${unit}` : ''}) 원문 "${s('rawText')}"`;
      break;
    case 'entity':
      summary = `저신뢰 엔티티: ${s('entityType')} "${s('name')}"`;
      break;
    case 'relation':
      summary = `저신뢰 관계: "${s('subjectName')}" -[${s('relType')}]-> "${s('objectName')}"`;
      break;
    default:
      summary = `알 수 없는 항목 타입: ${item.itemType}`;
  }
  return {
    id: item.id, itemType: item.itemType, status: item.status, datasetId: item.datasetId,
    confidence: item.signalScore, reason: item.reason, createdAt: item.createdAt, summary,
    // 속성 항목 승인은 정정값이 필요하므로 원문을 별도 필드로도 노출한다.
    // property 는 승인 때 shownProperty 로 그대로 옮겨 보낼 속성 정의다(WD-1927).
    ...(item.itemType === 'property'
      ? {
        rawText: s('rawText'),
        property: {
          name: s('propertyName'), dataType: s('dataType'), ...(unit ? { unit } : {}),
        } satisfies PropertyDefinition,
      }
      : {}),
    ...(unit ? { unit } : {}),
    // 처리 불가 사유 — 그대로 싣는다. 모델은 도구 설명대로 사유에 따라 엔티티 항목 먼저 승인·온톨로지 연결 먼저·다시 적재·거부 중 하나를 권한다(WD-1695 리뷰 후속).
    ...(item.blockedReason ? { blockedReason: item.blockedReason } : {}),
  };
}

/**
 * 구조적 질의가 빈 결과를 반환했을 때, 요청된 entityType+property 조합에 대해
 * 정규화 실패로 검수 대기(pending) 중인 항목이 있는지 확인한다(#427).
 *
 * 왜 필요한가: normalizePropertyChecked 가 값 파싱에 실패하면 속성이 엔티티에 기록되지 않고
 * graph_review_item 에만 쌓인다 — 그래프 관점에서는 "그런 값이 없다"와 구별 불가능한 빈 결과가
 * 나온다. 조회 실패를 삼키지 않고 호출부(LLM)가 "데이터 없음"과 "정규화 실패로 보류 중"을
 * 구분해 답할 수 있도록 신호를 함께 반환한다.
 *
 * 검수 목록 조회 자체가 실패해도(네트워크 등) 주 조회 결과를 막지 않는다 — 부가 신호이므로
 * 실패 시 pendingReview 를 생략하고 조용히 넘어간다.
 */
async function findPendingPropertyReview(
  apiClient: Pick<FireHubApiClient, 'listReviewItems'>,
  entityType: string,
  propertyNames: string[],
): Promise<{ count: number; properties: string[] } | undefined> {
  try {
    const pending = await apiClient.listReviewItems('pending', toDbItemType('property'));
    // 질의는 지금 속성 이름으로 온다 — 등록 뒤 이름이 바뀐 항목도 찾게 지금 이름으로 견준다(WD-1920).
    const matched = pending.map(currentPayload).filter(
      (p) => p.entityType === entityType && propertyNames.includes(String(p.propertyName ?? '')),
    );
    if (matched.length === 0) return undefined;
    const properties = [...new Set(matched.map((p) => String(p.propertyName ?? '')))];
    return { count: matched.length, properties };
  } catch {
    return undefined;
  }
}

/** 매핑이 active 가 아니다 — 임대를 얻은 뒤라면 실패가 아니라 「다시 볼 것」으로 닫는다. */
class InactiveMappingError extends Error {}

type TableColumn = { columnName: string; dataType: string; isPrimaryKey: boolean };

/**
 * TABLE 데이터셋의 행을 페이지네이션으로 표본 추출한다(200행/페이지, cap행 상한).
 * 컬럼 메타는 첫 페이지에서만 수집한다(이후 페이지에도 같은 값이 반복되므로 중복 불필요).
 * graphrag_infer_mapping 과 collectDatasetEvidence(graphrag_infer_ontology 용)가 동일한 루프를
 * 각자 갖고 있어 드리프트 위험이 있었다 — 이 헬퍼로 통합한다.
 */
async function sampleTableRows(
  apiClient: Pick<FireHubApiClient, 'queryDatasetData'>,
  datasetId: number,
  cap: number,
): Promise<{ columns: TableColumn[]; rows: Record<string, unknown>[] }> {
  const columns: TableColumn[] = [];
  const rows: Record<string, unknown>[] = [];
  let page = 0;
  while (rows.length < cap) {
    const resp = (await apiClient.queryDatasetData(datasetId, { page, size: 200, includeTotalCount: true })) as {
      columns: TableColumn[]; rows: Record<string, unknown>[]; totalPages: number;
    };
    if (page === 0) columns.push(...resp.columns);
    rows.push(...resp.rows);
    page += 1;
    if (page >= resp.totalPages || resp.rows.length === 0) break;
  }
  return { columns, rows };
}

/**
 * 속성 승인 인자가 빠졌거나 승인하는 사이 정의가 바뀌었을 때(WD-1935)의 공통 안내 — 지금 정의를 알려 주는 대신 목록을 다시 조회해 사용자에게 보이게 한다.
 * 정의를 알려 주면 모델이 사용자 확인 없이 shownProperty 로 옮겨 적을 수 있다(WD-1927 리뷰 후속).
 */
const SHOW_PROPERTY_FIRST = 'graphrag_list_review_items 로 항목을 다시 조회해 property 를 사용자에게 보이고, '
  + '정정값을 확인받은 뒤 correctedValue 와 그 property 를 shownProperty 로 함께 넘기세요.';

// 데이터셋 1건에서 온톨로지 추론용 근거를 모은다.
// TABLE 은 컬럼 프로파일(infer_mapping 과 동일 표본 규모), DOCUMENT 는 청크 표본,
// FILE 등은 근거로 쓸 수 없어 { skipReason } 을 돌려 호출부가 skipped 에 기록하게 한다.
const EVIDENCE_ROW_CAP = 600;        // 표 표본 행 상한(infer_mapping 과 동일)
const EVIDENCE_CHUNKS_PER_DATASET = 40; // 문서 데이터셋당 청크 표본 상한
const EVIDENCE_CHUNK_CHARS = 1500;   // 청크 1건 본문 절단 길이

async function collectDatasetEvidence(
  apiClient: FireHubApiClient,
  datasetId: number,
): Promise<DatasetEvidence | { skipReason: string }> {
  const meta = (await apiClient.getDataset(datasetId)) as { name?: string; storageType?: string };
  const name = meta?.name ?? `dataset:${datasetId}`;
  const storageType = meta?.storageType;

  if (storageType === 'TABLE') {
    const { columns, rows: sampleRows } = await sampleTableRows(apiClient, datasetId, EVIDENCE_ROW_CAP);
    // 행이 0건이면 컬럼만 있어도 근거가 없는 것과 같다 — profileColumns가 total=0일 때 nullRatio=0을
    // 돌려줘 "null비율=0.00"이라는 사실과 다른 값이 프롬프트에 실리므로, DOCUMENT와 대칭으로 여기서 스킵한다.
    if (sampleRows.length === 0) {
      return { skipReason: '표에 행이 없습니다(적재 전이거나 빈 테이블)' };
    }
    const profiles = profileColumns(columns, sampleRows);
    // 매핑 가능한 컬럼이 하나도 없으면 근거가 없는 것과 같다 — 아래 DOCUMENT 와 같은 이유로 스킵한다.
    if (profiles.every((p) => p.ontologyDataType === null)) {
      return { skipReason: '지식 모델 속성으로 쓸 수 있는 컬럼이 없습니다' };
    }
    return { datasetId, name, kind: 'table', profiles };
  }

  if (storageType === 'DOCUMENT') {
    // listDocumentChunks 는 청크 **전체**를 반환한다. 그대로 넣으면 컨텍스트가 터지므로
    // 균등 간격으로 표본을 뽑는다(앞부분 편중 방지) + 청크당 본문도 절단한다.
    // 인덱스를 직접 계산하는 이유: i % step 방식은 상한을 살짝 넘는 구간에서 표본이 급감한다
    // (41건/상한40 -> step=2 -> 21건만). 여기서는 항상 min(len, cap) 건을 고르게 뽑는다.
    const all = await apiClient.listDocumentChunks(datasetId);
    const take = Math.min(all.length, EVIDENCE_CHUNKS_PER_DATASET);
    const chunks = Array.from({ length: take }, (_, i) =>
      all[Math.floor((i * all.length) / take)].content.slice(0, EVIDENCE_CHUNK_CHARS),
    ).filter((c) => c.trim() !== '');
    // 청크가 0건이거나 전부 공백이면 근거가 없다. 여기서 스킵하지 않으면 evidence 에 빈 블록이
    // 실려 "근거 있음"으로 통과하고, LLM 이 도메인 지식만으로 지어낸 온톨로지가 데이터 기반인 것처럼
    // basedOn 에 실려 나간다 — 이 도구의 존재 이유가 무너지는 지점이다.
    if (chunks.length === 0) {
      return { skipReason: '문서 청크가 없습니다(적재 전이거나 본문이 비어 있음)' };
    }
    return { datasetId, name, kind: 'document', chunks };
  }

  return { skipReason: `근거로 쓸 수 없는 storageType: ${storageType ?? '알 수 없음'}` };
}

/**
 * 새 온톨로지 도메인명이 아직 살아있는 온톨로지와 겹치지 않는지 확인한다.
 * archived 는 이름을 선점하지 않으므로(V79 부분 유니크 인덱스가 archived 제외) 중복 판정에서 뺀다.
 * 백엔드도 409로 막지만, 여기서 먼저 걸러야 에이전트가 같은 턴에 정정할 수 있다.
 * onClashSuffix 는 겹칠 때 안내 문구 중 도구별로 달라지는 뒷부분("이름을 바꾸세요" vs
 * "삭제 후 재시도" 등)만 넘긴다 — graphrag_propose_ontology 와 graphrag_infer_ontology 가
 * 앞부분(겹침 사실 + bind_ontology 안내)은 공유하되 뒷부분 안내는 서로 다르기 때문이다.
 */
async function assertDomainAvailable(
  apiClient: Pick<FireHubApiClient, 'listOntologies'>,
  domain: string,
  onClashSuffix: string,
): Promise<void> {
  const existing = await apiClient.listOntologies('all');
  const clash = existing.find((o) => o.domain === domain && o.status !== 'archived');
  if (clash) {
    throw new Error(
      `이미 "${domain}" 도메인의 지식 모델이 있습니다(id=${clash.id}, ${clash.status}). `
        + `기존 것을 쓰려면 graphrag_bind_ontology 를, ${onClashSuffix}`,
    );
  }
}

/**
 * 항상 draft 상태로 온톨로지를 생성한다 — status 는 인자로 받지 않는다.
 * 모델이 status 를 고르게 두면 사람 검토를 건너뛰고 바로 운영에 들어갈 수 있어, 이 불변식을
 * graphrag_propose_ontology 와 graphrag_infer_ontology 두 도구가 각자 지키게 두지 않고 여기 모은다.
 */
async function createDraftOntology(
  apiClient: Pick<FireHubApiClient, 'createOntology'>,
  domain: string,
  entities: unknown[],
  relations: unknown[],
  sourceDatasetIds: number[] = [],
): Promise<{ ontologyId: number; domain: string; status: 'draft'; entityCount: number; relationCount: number }> {
  // sourceDatasetIds(S3, WD-31⑤): 추론 근거 데이터셋 — api 가 공유 정책으로 다시 판정하고 출처로 기록한다.
  const ontologyId = await apiClient.createOntology({ domain, entities, relations, status: 'draft', sourceDatasetIds });
  return { ontologyId, domain, status: 'draft', entityCount: entities.length, relationCount: relations.length };
}

/**
 * 적재 진행분 집계기 — load 가 성공(resolve)한 그래프만 센다.
 * 왜 필요한가: 적재·투영이 도중에 던질 때 FAILED 이력에 "어디까지 썼는지"(노드·엣지 수)를 남기려면,
 * 요약(summary)이 만들어지기 전에도 쓴 분량을 알아야 한다. load 성공 직후에만 track 하므로
 * 실패한 load(부분 반영 여부 불명)는 세지 않는다. 노드·엣지는 중복 제거(distinct) 수다.
 */
function createLoadTracker() {
  const nodeKeys = new Set<string>();
  const edgeKeys = new Set<string>();
  let loads = 0;
  return {
    track(graph: ResolvedGraph): void {
      loads += 1;
      for (const e of graph.entities) nodeKeys.add(e.key);
      for (const r of graph.relations) edgeKeys.add(`${r.subjectKey}|${r.type}|${r.objectKey}`);
    },
    /** load 함수를 감싸, 성공(resolve)한 호출의 그래프만 진행분으로 센다 — 실패한 load 는 일부만 썼을 수 있어 세지 않는다. */
    wrap<A extends [ResolvedGraph, ...unknown[]], R>(load: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
      return async (...args: A) => {
        const loaded = await load(...args);
        this.track(args[0]);
        return loaded;
      };
    },
    get loadCount() { return loads; },
    get nodeCount() { return nodeKeys.size; },
    get edgeCount() { return edgeKeys.size; },
  };
}

/**
 * 적재·투영 이력(SUCCESS·PARTIAL·FAILED)을 best-effort 로 기록한다.
 * 왜 자체 try/catch 인가: 이력 기록이 실패해도 적재 결과 반환이나, 실패 경로에서 원래 적재 오류를 다시 던지는 것을 가리면 안 된다.
 * what 은 경고 문구에 들어갈 기록 종류(예: '적재', '표 투영', '적재 실패')다.
 */
async function recordIngestBestEffort(
  client: Pick<FireHubApiClient, 'recordGraphIngest'>,
  datasetId: number,
  body: Parameters<FireHubApiClient['recordGraphIngest']>[1],
  what: string,
): Promise<void> {
  try {
    await client.recordGraphIngest(datasetId, body);
  } catch (e) {
    console.warn(`[graphrag] ${what} 이력 기록 실패(무시하고 계속):`, e);
  }
}

/**
 * GraphRAG 관련 MCP 도구를 등록한다.
 * 엔티티/관계 추출 등의 LLM 호출은 CompletionProvider(Agent SDK)에 위임한다 — 채팅 경로와 동일한
 * 인증 규칙을 쓰기 위함이다. credentials 는 채팅 요청이 관리자 설정(DB)에서 받아온 값이 그대로
 * 흘러온 것이며, 없으면 호출 시점에 명확히 실패한다(#708 — 프로세스 환경/키체인 폴백 없음).
 *
 * opencode 테넌트(Ruling #30)는 `credentials.model` 도 함께 온다 — createCompleter 의
 * `credentials` 인자에는 `model` 이 없으므로(그 타입은 순수 자격증명만 다룬다) 별도 `model`
 * 옵션으로 넘겨야 한다. 빠뜨리면 OpenAICompatCompletionProvider 가 `model: ''` 를 보내 상류가
 * 400 을 반환한다.
 */
export function registerGraphragTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
  credentials?: GraphragCredentials,
) {
  const complete = createCompleter({ credentials, model: credentials?.model });
  // S3 §4.3 GraphRAG 행: 적재·투영·추론은 결과가 공유 저장소(Neo4j·온톨로지)로 간다 — 이 도구들의 api 호출은 전부
  // share 목적으로 보내 api 가 AI 판정에 SHARE 판정을 더하게 한다. 목적은 판정을 좁히기만 하므로 넓게 쓰는 쪽이 안전하다.
  // 질의 도구(graphrag_query 등)는 결과가 채팅으로만 가므로 기본(채팅) 클라이언트를 쓴다.
  const shareClient = apiClient.withPurpose('share');
  // 적재·투영 마무리 맞추기(WD-1657)의 온톨로지 재조회 — 캐시를 우회해야(bypassCache) 적재 도중 바뀐 온톨로지를 본다.
  // 맞추기 연결 자체는 두 도구가 같은 reconcileDepsFor(table-projection-deps.ts)를 쓴다.
  const refetchOntologyFor = (ontologyId: VerifiedOntologyId) => () =>
    shareClient.getOntologyById(ontologyId, { bypassCache: true }).then(deserializeOntology);

  // 임대를 쥔 채 표를 투영하고 이력을 남긴다 — 쓰기 직전마다 임대를 확인한다(WD-1833).
  async function projectUnderLease(
    lease: ProjectionLease, datasetId: number, mapping: Awaited<ReturnType<FireHubApiClient['getDatasetMapping']>>,
  ) {
    // 표는 id=1이 아닌 온톨로지에 바인딩될 수 있어 by-id로 로드한다(폴백 없음).
    // resolveOntologyById 를 거치는 이유: 이 왕복이 소유권 확인(RLS 경계)이고, 그것만이
    // 적재에 쓸 VerifiedOntologyId 를 만든다 — getOntologyById 직접 호출로는 타입이 맞지 않는다.
    // 임대 전의 캐시(5분)에 옛 문서가 있을 수 있어 우회한다 — 자동 반영이 새 온톨로지로 쓴 그래프를 옛 것으로 되돌리지 않게(WD-1833).
    const { ontology, ontologyId } = await resolveOntologyById(shareClient, mapping.ontologyId, { bypassCache: true });
    // 도중 실패 시 FAILED 이력에 진행분을 남긴다 — load 성공분(노드·엣지)과 투영을 마친 쪽의 행 수(chunkCount).
    const tracker = createLoadTracker();
    let rowsDone = 0;
    // 표 투영 의존성(병합한 이름 돌려 쓰기·마무리 맞추기·사라진 것 정리)은 자동 반영과 같은 조립을 쓴다(WD-1833).
    const deps = tableProjectionDeps(ontologyId, datasetId, {
      fetchRows: async (id, page, size) =>
        await shareClient.queryDatasetData(id, { page, size, includeTotalCount: true }) as DataPage,
      // 투영 마무리 맞추기(WD-1657): 적재와 같은 방식으로 캐시 우회 재조회.
      refetchOntology: refetchOntologyFor(ontologyId),
      // 404 는 「매핑이 없어졌다」는 답이고, 그 밖의 오류는 확인을 못 한 것이라 그대로 던진다(정리 failed).
      readMapping: () => shareClient.getDatasetMapping(datasetId).catch((err: unknown) => {
        if (isNotFound(err)) return null;
        throw err;
      }),
    }, {
      assertActive: () => lease.assertHeld(),
      // 지우기 직전에는 심장박동을 새로 보내 임대를 확인한다.
      beforeDelete: () => lease.confirm(),
      progressed: (rows) => lease.progressed(rows),
    }, lease.graphOntologyIds);
    const summary = await projectTableDataset(
      {
        ...deps,
        load: tracker.wrap(deps.load),
        // 읽기만 하고 load 가 실패한 쪽의 행은 세지 않는다(WD-1664 리뷰 후속).
        onPageProjected: (rows) => {
          rowsDone += rows;
          deps.onPageProjected(rows);
        },
      },
      datasetId, ontology, ontologyId, mapping.spec,
    ).catch(async (err: unknown) => {
      // 투영 도중 실패 — FAILED 이력을 남기고 원래 오류를 그대로 다시 던진다(적재와 같은 이유).
      await recordIngestBestEffort(shareClient, datasetId, {
        schemaVersionAtIngest: ontology.schemaVersion,
        chunkCount: rowsDone, nodeCount: tracker.nodeCount, edgeCount: tracker.edgeCount,
        extractionFailures: 0, status: 'FAILED',
      }, '표 투영 실패');
      throw err;
    });
    // 투영 이력 best-effort 기록(chunkCount에는 처리 행 수를 담는다 — 표엔 청크 개념이 없음).
    await recordIngestBestEffort(shareClient, datasetId, {
      schemaVersionAtIngest: ontology.schemaVersion,
      chunkCount: summary.rowCount, nodeCount: summary.nodeCount, edgeCount: summary.edgeCount,
      // 마무리 맞추기 실패는 그래프가 스키마와 어긋난 채 남을 수 있어 PARTIAL(WD-1657).
      // 정리를 마치지 못한 것(WD-1832)도 사라진 노드가 남아 있을 수 있어 PARTIAL.
      extractionFailures: 0,
      status: judgeProjection(summary).outcome === 'SUCCESS' ? 'SUCCESS' : 'PARTIAL',
    }, '표 투영');
    return summary;
  }

  return [
    safeTool(
      'graphrag_ingest',
      `DOCUMENT 데이터셋의 청크에서 엔티티/관계를 추출해 지식 그래프(Neo4j)에 적재한다. 관리/구축 목적으로만 사용. ${SKIPPED_LONG_NAMES_NOTICE} `
        // WD-1764: 적재 뒤 검수 항목 정리 결과.
        + '결과의 reviewCleanup.removed 는 원문이 모두 사라져 대기 목록에서 정리한 검수 항목 수다. 정리하지 않았으면 skippedReason 에 까닭이 있으니 사용자에게 알린다. '
        // WD-1864: 다시 적재하며 지운 옛 속성값.
        + '결과의 propertyCleanup.removed 는 원문에서 읽지 못했거나 문서에서 없어져 그래프에서 지운 속성 수다. skippedReason 이 있으면 정리를 다 하지 못한 까닭이니 사용자에게 알린다.',
      { datasetId: z.number().describe('그래프로 적재할 DOCUMENT 데이터셋 ID') },
      async (args: { datasetId: number }) => {
        // Neo4j 제약조건(유니크 키 등)을 먼저 보장한 뒤 적재를 수행한다.
        await bootstrapConstraints();
        // 데이터셋에 바인딩된 온톨로지로 적재한다(미바인딩이면 예외 — 기본 온톨로지 폴백 없음).
        // ingest 당 1회 fetch → 청크 전반에 재사용.
        const resolved = await resolveDatasetOntology(shareClient, args.datasetId);
        const ontology = resolved.ontology;
        // 도중 실패 시 FAILED 이력에 쓴 진행분을 남기기 위해 load 성공분을 센다.
        const tracker = createLoadTracker();
        // 정정값을 옮길 때는 묶음마다 새로 읽은 온톨로지를 쓴다(WD-1912) — 추출이 길어 그사이 속성 이름이 바뀌면, 처음 읽은 것으로는
        // 이미 옮긴 정정값을 옛 이름으로 되돌린다. 못 읽으면 옮기지 않고 적재만 한다 —
        // 이때 새 이름에 쓴 값은 다음 옮기기가 옛 정정값으로 덮을 수 있지만, 일시 오류로 긴 적재를 버리는 것보다 낫다.
        const refetchOntology = refetchOntologyFor(resolved.ontologyId);
        const latestOntology = async () => {
          try { return await refetchOntology(); } catch (err) {
            console.warn('[graphrag] 온톨로지 재조회 실패 — 정정값을 옮기지 않고 적재합니다.', err instanceof Error ? err.message : err);
            return undefined;
          }
        };
        const summary = await ingestDataset(
          {
            listChunks: (id) => shareClient.listDocumentChunks(id),
            extract: (text) => extractGraph(text, { complete, ontology }),
            load: tracker.wrap(async (graph: ResolvedGraph, source: ChunkSource, schemaVersion: number) =>
              loadGraph(graph, source, schemaVersion, resolved.ontologyId, await latestOntology())),
            // 검수로 합친 이름은 존치 노드로 돌려 적재한다(WD-1909).
            loadRedirects: () => loadNamedMergeRedirects(resolved.ontologyId),
            // 데이터셋 전역 시맨틱 엔티티 해소(semantic-resolver.ts)용 임베딩 — firehub-api 활성 provider 에 위임.
            embed: (texts) => shareClient.embed(texts),
            // 임베딩 임계값 미달 근접쌍(코사인 0.5~0.78)을 LLM으로 재판단해 의미적 동의어를 추가 병합.
            link: (a, b, type) => semanticLink(complete, a, b, type),
            // HITL: 근접쌍 기존 결정 조회 + LLM "같다" 판정을 대기열에 등록.
            lookupDecision: (a, b, type) => shareClient.lookupSynonymDecision(type, a, b),
            recordPending: (a, b, type, similarity, rationale, datasetId, sourceChunkIds) =>
              shareClient.recordPendingSynonym(type, a, b, similarity, rationale, datasetId, sourceChunkIds),
            // 정규화 실패 속성 검수 등록(교정형).
            recordPropertyReview: (datasetId, chunkId, key, type, prop, dataType, raw, entityName, unit, propertyId) =>
              shareClient.recordPropertyReview(datasetId, chunkId, key, type, prop, dataType, raw, entityName, unit, propertyId),
            // 엔티티 추출 검수: 저신뢰 엔티티 기존 결정 조회 + 보류 엔티티(+관계) 큐 등록.
            lookupEntityDecision: (type, name) => shareClient.lookupEntityDecision(type, name),
            recordPendingEntity: (item) => shareClient.recordPendingEntity(item),
            // 관계 추출 검수: 저신뢰 관계 기존 결정 조회 + 보류 관계 큐 등록.
            lookupRelationDecision: (subjectKey, relType, objectKey) =>
              shareClient.lookupRelationDecision(subjectKey, relType, objectKey),
            recordPendingRelation: (item) => shareClient.recordPendingRelation(item),
            // 적재 마무리 맞추기(WD-1657): 쓰기가 끝난 뒤 캐시를 우회해 온톨로지를 다시 읽고, 바뀌었으면 적재 노드를 맞춘다.
            reconcile: reconcileDepsFor(resolved.ontologyId, refetchOntology),
            // 빠짐없이 성공하면 원문이 사라진 대기 항목을 정리한다(WD-1764). 이력 status 에는 반영하지 않는다.
            cleanupLostEvidence: (datasetId, chunkIds) => shareClient.cleanupLostEvidence(datasetId, chunkIds),
            // 읽지 못했거나 문서에서 빠져 출처가 없어진 옛 속성값을 지운다(WD-1864). 검증된 온톨로지 id 로만 한다.
            propertyCleanup: {
              removeUnread: (items) => removeUnreadProperties(resolved.ontologyId, args.datasetId, items),
              removeVanished: (chunkIds) => removeVanishedProperties(resolved.ontologyId, args.datasetId, chunkIds),
            },
          },
          args.datasetId,
          ontology,
          resolved.ontologyId,
        ).catch(async (err: unknown) => {
          // 적재 도중 실패 — 이력이 없으면 목록이 이전 성공 이력(오래된 것)을 "최신"으로 오인한다.
          // 쓴 진행분으로 FAILED 를 남기고, 호출부(LLM)가 실패를 알도록 원래 오류를 그대로 다시 던진다.
          await recordIngestBestEffort(shareClient, args.datasetId, {
            schemaVersionAtIngest: ontology.schemaVersion,
            chunkCount: tracker.loadCount, nodeCount: tracker.nodeCount, edgeCount: tracker.edgeCount,
            extractionFailures: 0, status: 'FAILED',
          }, '적재 실패');
          throw err;
        });
        // 적재 이력을 best-effort 로 기록한다(실패해도 적재 결과 반환에는 영향 없음).
        const failures = summary.extractionFailures ?? 0;
        await recordIngestBestEffort(shareClient, args.datasetId, {
          schemaVersionAtIngest: ontology.schemaVersion,
          chunkCount: summary.chunks, nodeCount: summary.entities, edgeCount: summary.relations,
          // 마무리 맞추기가 실패하면 그래프가 스키마와 어긋난 채 남을 수 있어 PARTIAL 로 남긴다(WD-1657).
          extractionFailures: failures, status: failures > 0 || summary.reconciled.failed ? 'PARTIAL' : 'SUCCESS',
        }, '적재');
        return jsonResult({ ...summary, ontologyId: resolved.ontologyId });
      },
    ),
    safeTool(
      'graphrag_project_table',
      `TABLE 데이터셋의 행을 승인된(active) 매핑에 따라 지식 그래프(Neo4j)에 결정적으로 투영한다. 관리/구축 목적으로만 사용. ${SKIPPED_LONG_NAMES_NOTICE} `
        // WD-1833: 자동 반영과의 관계.
        + '활성 매핑이면 표가 바뀔 때 자동으로 반영되고 사라진 행의 노드도 정리되므로 보통 다시 부를 필요 없다. status 가 already_running 이면 이번 호출은 투영하지 않은 것이다 — 다시 부르지 말고 자동 반영이 진행 중이라고 알린다. '
        // WD-1832: 사라진 것 정리 결과를 사용자에게 어떻게 알릴지.
        + '지금 연결된 온톨로지 안에서, 이번에 나오지 않은 이 데이터셋의 노드·관계는 정리한다(다른 출처가 있으면 출처만 뺀다). 예전에 연결했던 온톨로지에 남은 이 데이터셋의 노드·관계도 같은 방식으로 정리하며 그 수는 cleanup 에 합쳐진다. cleanup.nodesKept 는 다른 출처의 관계가 붙어 있어 지우지 않고 그대로 둔 노드 수이니 0 보다 크면 알린다. '
        + 'cleanup.propertiesCleared 는 비운 칸, 매핑에서 뺀 속성, 지식 모델에서 이름을 바꾸거나 뺀 속성의 옛 값을 지운 수다. cleanup.skipped 가 있으면 투영하는 동안 표(rows_changed)·매핑(mapping_changed)·온톨로지(ontology_changed)가 바뀌어 다시 반영해야 하는 것이다(정리는 하지 않았고, 지울 것이 없었을 수도 있다). cleanup.mergeSkipped 는 정리하는 동안 다른 이름이 합쳐져 건너뛴 노드·관계와 속성을 비울 노드 수다. 둘 중 하나라도 있으면 자동 반영이 이어서 정리한다고 알린다(다시 부르지 않는다). '
        + 'cleanup.failed 면 정리를 마치지 못했다고 알린다 — 일부는 이미 지워졌을 수 있고 이때의 정리 수 0 은 실제 값이 아니니 '
        + '「하나도 지우지 않았다」고 말하지 않는다. 자동 반영이 다시 시도해 이어 정리한다.',
      { datasetId: z.number().describe('투영할 TABLE 데이터셋 ID') },
      async (args: { datasetId: number }) => {
        // Neo4j 제약 보장 → 매핑 조회(active 게이트) → 반영 임대 → 매핑·온톨로지 로드 → 투영 → 임대 끝내기.
        await bootstrapConstraints();
        const readActiveMapping = async () => {
          const mapping = await shareClient.getDatasetMapping(args.datasetId);
          if (mapping.status !== 'active') {
            throw new InactiveMappingError(`매핑이 active 상태가 아닙니다(현재: ${mapping.status ?? '없음'}). 먼저 매핑을 활성화하세요.`);
          }
          return mapping;
        };
        await readActiveMapping();
        // 자동 반영(WD-1833)과 겹치지 않게 임대를 얻는다 — 60초 기다려도 도는 중이면 투영하지 않는다.
        const lease = await ProjectionLease.acquire(shareClient, args.datasetId);
        if (!lease) {
          return jsonResult({ status: 'already_running', message: '자동 반영이 진행 중입니다. 끝나면 그래프가 최신 상태가 됩니다.' });
        }
        // 임대를 얻은 뒤에는 어떤 길로 끝나든 finally 에서 한 번 닫는다.
        let outcome: ProjectionOutcome = 'FAILED';
        let failure: string | undefined;
        try {
          // 취소됐는데 아직 Neo4j 쓰기에 걸려 있는 자동 실행이 뒤늦게 옛 값을 덮지 않게, 멈춘 뒤에 투영한다.
          // 자동 실행은 ai-agent 서버 프로세스에 있다 — 도구가 같은 프로세스에서 도는 sdk 유형에서만 듣는다.
          // cli·cli-api·opencode 는 도구가 자식 프로세스(stdio-server)에서 돌아 실행이 보이지 않으므로 그 틈은 남는다.
          if (shareClient.tenantId !== undefined) {
            await lease.waitFor(tableProjectionRuns.stopDataset(shareClient.tenantId, args.datasetId));
          }
          // 임대를 기다리는 동안 매핑이 바뀌었을 수 있어 다시 읽은 것으로 투영한다.
          const latest = await readActiveMapping().catch((err: unknown) => {
            // 그사이 매핑이 없어진 것(404)도 초안으로 바뀐 것과 같게 실패로 남기지 않는다.
            if (isNotFound(err)) outcome = 'RETRY';
            throw err;
          });
          const summary = await projectUnderLease(lease, args.datasetId, latest);
          ({ outcome, reason: failure } = judgeProjection(summary));
          return jsonResult(summary);
        } catch (err) {
          // 그사이 매핑이 비활성이 됐으면 실패가 아니다 — 워커가 다시 보고 할 일이 없으면 끝낸다.
          if (err instanceof InactiveMappingError) outcome = 'RETRY';
          // 저장·표시되는 문구라 예외 원문은 싣지 않는다.
          else failure = failureMessage(err);
          throw err;
        } finally {
          // 임대를 잃었거나 멈춘 실행은 성공으로 닫지 않는다.
          if (lease.stoppedMessage) await lease.finish('FAILED', lease.stoppedMessage);
          else await lease.finish(outcome, outcome === 'FAILED' ? failure : undefined);
        }
      },
    ),
    safeTool(
      'graphrag_infer_mapping',
      'TABLE 데이터셋의 컬럼을 프로파일링하고 LLM으로 지식 모델(온톨로지) 매핑(MappingSpec)을 추론해 draft 매핑으로 저장한다. 관리/구축 목적으로만 사용.',
      {
        datasetId: z.number().describe('매핑을 추론할 TABLE 데이터셋 ID'),
        force: z.boolean().optional().describe('active 매핑이 있어도 덮어써 재추론(draft로 강등됨, 재활성화 필요)'),
      },
      async (args: { datasetId: number; force?: boolean }) => {
        // 1) 존재/활성 가드: 404=매핑없음(진행), draft=덮어씀, active=거부(force 아니면).
        //    getDatasetMapping은 매핑이 없으면 404로 throw하므로 catch해서 상태를 구분한다.
        //    여기서 읽은 updatedAt 이 저장의 기준이다(WD-1887) — 추론(LLM) 동안 남이 고친 매핑을 덮지 않는다. force 도 같다.
        let existing: { status: string; updatedAt?: string } | null = null;
        try {
          existing = await shareClient.getDatasetMapping(args.datasetId);
        } catch (err) {
          if (!isNotFound(err)) throw err; // 404만 "매핑 없음"으로 취급, 그 외 에러는 전파
        }
        if (existing?.status === 'active' && !args.force) {
          throw new Error(
            '활성(active) 매핑이 있습니다. 재추론하려면 force:true 를 지정하세요' +
              '(경고: 재활성화 전까지 그래프는 기존 매핑 기준으로 남습니다).',
          );
        }
        // 2) 온톨로지 바인딩 로드 — 미바인딩이면 백엔드 저장이 400이므로 사전 거부.
        const binding = await shareClient.getDatasetOntology(args.datasetId);
        if (binding.ontologyId == null) {
          throw new Error('데이터셋이 지식 모델에 바인딩되지 않았습니다. 먼저 지식 모델을 바인딩하세요.');
        }
        const { ontology } = await resolveOntologyById(shareClient, binding.ontologyId);
        // 3) 컬럼 메타 + 행 표본을 동일 data 쿼리로 확보(최대 3페이지, ≤600행).
        const SAMPLE_ROW_CAP = 600;
        const { columns, rows: sampleRows } = await sampleTableRows(shareClient, args.datasetId, SAMPLE_ROW_CAP);
        // 4) 프로파일 → 5) 추론(자체 conformance 필터로 부적합분 드롭).
        const profiles = profileColumns(columns, sampleRows);
        const result = await inferMapping({ complete }, ontology, profiles);
        // 6) 빈 결과 가드: 무용한 빈 draft를 저장하지 않고 표면화(조용히 저장 금지).
        if (result.spec.entities.length === 0) {
          throw new Error('추론 결과가 비었습니다(LLM 실패 또는 매핑 가능한 컬럼 없음). draft를 저장하지 않았습니다.');
        }
        // 7) draft 저장(PUT → status=draft).
        //    기준: 매핑이 없었으면 expectedAbsent, 있었으면 그 updatedAt. updatedAt 을 주지 않는 옛 서버면 기준 없이 보낸다.
        const base = !existing
          ? { expectedAbsent: true as const }
          : existing.updatedAt
            ? { expectedUpdatedAt: existing.updatedAt }
            : undefined;
        try {
          await shareClient.saveDatasetMapping(args.datasetId, result.spec, base);
        } catch (err) {
          // 편집 충돌은 에이전트가 할 일을 알 수 있게 풀어 쓴다(WD-1887). 매핑 내용을 읽는 도구가 없어 화면에서 보게 안내한다. 그 밖의 오류는 그대로.
          if (isEditConflictError(err)) {
            throw new Error(
              '추론하는 동안 다른 곳에서 매핑이 변경되어 저장하지 않았습니다. 데이터셋의 「매핑」 탭에서 지금 매핑을 확인하도록 사용자에게 안내하고, 덮어써도 되는지 물은 뒤 다시 추론하세요.',
            );
          }
          throw err;
        }
        // 8) 요약 반환. confidence/dropped는 휘발성(draft엔 저장 안 됨).
        return jsonResult({
          datasetId: args.datasetId,
          status: 'draft',
          entityCount: result.spec.entities.length,
          relationCount: result.spec.relations.length,
          dropped: result.dropped,
          confidences: result.confidences,
          forcedOverActive: existing?.status === 'active' && !!args.force,
        });
      },
    ),
    safeTool(
      'graphrag_list_ontologies',
      '등록된 지식 모델(온톨로지) 목록(id·도메인·스키마버전·상태)을 조회한다. 데이터셋에 온톨로지를 바인딩하기 전 대상 id를 고를 때 사용. '
        + 'status 를 생략하면 active만 반환된다(바인딩 후보 조회 시 기본값) — 사용자가 지칭한 이름이 active 목록에 없으면 '
        + 'status:"all" 로 재조회해 draft/archived 상태로 존재하는지 반드시 확인할 것. "존재하지 않는다"고 단정하기 전 필수 절차.',
      {
        status: z
          .enum(['active', 'draft', 'archived', 'all'])
          .optional()
          .describe('필터할 온톨로지 상태. 생략 시 active만 반환(서버 기본값). archived/draft 존재 여부 확인 시 "all" 사용.'),
      },
      async (args) => jsonResult({ ontologies: await apiClient.listOntologies(args.status) }),
    ),
    safeTool(
      'graphrag_propose_ontology',
      '새 도메인 지식 모델(온톨로지)을 **초안(draft)**으로 제안한다. 데이터셋에 맞는 기존 온톨로지가 없을 때만 사용. '
        + '초안은 바인딩·적재에 쓰이지 않으며, 사람이 "지식 모델" 화면에서 검토 후 활성화해야 한다. '
        + '기존 온톨로지 수정은 이 툴로 할 수 없다. 관리/구축 목적으로만 사용.',
      {
        domain: z.string().describe('온톨로지 도메인명(고유해야 함). 예: "건축물 안전점검"'),
        entities: z
          .array(
            z.object({
              type: z.string().describe('엔티티 타입명(영문 PascalCase 권장). 예: Inspection'),
              description: z.string().describe('이 타입이 무엇을 가리키는지'),
              naming: z.string().describe('이름 표기 규칙. 예: "본문에 등장한 표기를 그대로 사용한다."'),
              resolution: z
                .enum(['exact', 'embedding'])
                .describe('동일성 판정 방식. 표기가 흔들리면 embedding, 정확 일치면 exact'),
              properties: z
                .array(
                  z.object({
                    name: z.string().describe(`속성명(${RESERVED_PROPERTY_NAMES.join('/')}은 예약어라 불가)`),
                    description: z.string(),
                    dataType: z.enum(['text', 'number', 'date']),
                    unit: z.string().nullable().describe('단위(없으면 null). 예: "원", "㎡"'),
                  }),
                )
                .describe('속성 목록(없으면 빈 배열)'),
            }),
          )
          .describe('엔티티 타입 목록. 최소 1개 이상 제안할 것'),
        relations: z
          .array(
            z.object({
              subject: z.string().describe('주어 엔티티 타입명(entities에 있어야 함)'),
              relation: z.string().describe('관계명(영문 SCREAMING_SNAKE_CASE 권장). 예: OCCURRED_AT'),
              object: z.string().describe('목적어 엔티티 타입명(entities에 있어야 함)'),
              description: z.string(),
            }),
          )
          .describe('허용 관계(트리플) 목록. 없으면 빈 배열'),
      },
      async (args: {
        domain: string;
        entities: unknown[];
        relations: unknown[];
      }) => {
        // 서버가 앞뒤 공백을 걷어 저장하므로, 도메인은 한 번만 다듬어 중복 검사·생성·보고에 같은 값을 쓴다(WD-2070).
        const domain = stripEdgeSpace(args.domain);
        await assertDomainAvailable(apiClient, domain, '이름을 바꾸려면 다른 도메인명을 사용하세요.');

        const created = await createDraftOntology(apiClient, domain, args.entities, args.relations);
        return jsonResult({
          ...created,
          nextStep:
            '초안으로 저장했습니다. 사용자가 "지식 모델" 화면(/knowledge-graph/model)에서 내용을 검토하고 '
            + '활성화해야 데이터셋에 연결할 수 있습니다. 에이전트는 활성화할 수 없습니다.',
        });
      },
    ),
    safeTool(
      'graphrag_infer_ontology',
      '데이터셋(문서·표)의 실제 내용을 근거로 새 도메인 지식 모델(온톨로지)을 **초안(draft)**으로 유도한다. '
        + '맞는 기존 온톨로지가 없고 근거로 삼을 데이터셋이 있을 때 사용(근거가 없으면 graphrag_propose_ontology). '
        + '초안은 바인딩·적재에 쓰이지 않으며 사람이 "지식 모델" 화면에서 검토 후 활성화해야 한다. '
        + '기존 온톨로지 수정은 이 툴로 할 수 없다. 관리/구축 목적으로만 사용.',
      {
        domain: z.string().describe('온톨로지 도메인명(고유해야 함). 예: "건축물 안전점검"'),
        datasetIds: z
          .array(z.number())
          .min(1)
          .describe('근거로 삼을 데이터셋 ID 목록. 여러 개(문서+표 혼재)를 넘길수록 통합 개념이 잘 잡힌다'),
        hint: z.string().optional().describe('설계 방향 힌트(선택). 예: "점검 이력과 지적사항 중심"'),
      },
      async (args: { domain: string; datasetIds: number[]; hint?: string }) => {
        // 1) 도메인 충돌 사전 체크 — 다듬은 도메인을 이후 추론·생성·보고에도 그대로 쓴다(WD-2070).
        const domain = stripEdgeSpace(args.domain);
        await assertDomainAvailable(
          apiClient, domain,
          '다시 만들려면 "지식 모델" 화면에서 기존 것을 삭제한 뒤 재시도하거나 다른 도메인명을 사용하세요'
            + '(덮어쓰기는 지원하지 않습니다).',
        );

        // 2) 데이터셋별 근거 수집(FILE 등은 스킵하고 이유를 남긴다).
        // 중복 id는 정규화한다 — [3, 3]처럼 같은 데이터셋이 두 번 들어오면 프롬프트/basedOn에 같은
        // 블록이 중복되고, 무엇보다 evidence.length가 부풀어 아래 4)의 "단일 TABLE 경고"가
        // 조용히 안 걸린다(바로 그 실패 모드를 감지해야 하는 가드가 무경고로 지나감).
        const uniqueDatasetIds = [...new Set(args.datasetIds)];
        const evidence: DatasetEvidence[] = [];
        const skipped: { datasetId: number; reason: string }[] = [];
        // 데이터셋별 수집은 서로 독립이라 동시에 돈다 — 순차로 돌면 데이터셋 수만큼 HTTP 왕복이
        // 직렬로 쌓여, 여러 개를 넘기라고 안내하는 이 도구에서 LLM 호출 전 대기가 그대로 늘어난다.
        // allSettled 라 한 건이 실패해도 나머지는 진행하고, map 순서가 보존돼 basedOn/skipped 순서는 그대로다.
        // 근거 수집은 데이터를 LLM 에 실어 온톨로지(공유 저장소)를 만드는 경로라 share 목적으로 읽는다(S3).
        const settled = await Promise.allSettled(
          uniqueDatasetIds.map((id) => collectDatasetEvidence(shareClient, id)),
        );
        settled.forEach((result, i) => {
          const id = uniqueDatasetIds[i];
          if (result.status === 'rejected') {
            // 모델이 지어낸 id(404) 하나 때문에 여러 데이터셋짜리 요청 전체가 죽으면 안 된다 —
            // FILE 등 스킵 경로와 비대칭이었다. 조회 실패도 스킵 사유로 남기고 나머지는 계속 진행한다.
            // 정책 차단(S3)은 등급 이름과 함께 사유를 남긴다 — 사용자가 왜 빠졌는지 알 수 있게.
            const err = result.reason as Error;
            const blocked = policyBlockedOf(result.reason);
            skipped.push({
              datasetId: id,
              reason: blocked
                ? `정책 차단: '${blocked.levelName}' 등급(${blocked.policyKey}) — ${blocked.message}`
                : `근거 수집 실패: ${err?.message ?? String(result.reason)}`,
            });
            return;
          }
          if ('skipReason' in result.value) skipped.push({ datasetId: id, reason: result.value.skipReason });
          else evidence.push(result.value);
        });
        if (evidence.length === 0) {
          throw new Error('근거로 쓸 수 있는 데이터셋이 없습니다(문서 또는 표 데이터셋을 지정하세요).');
        }

        // 3) 추론 + 검증 필터.
        const result = await inferOntology({ complete }, domain, args.hint, evidence);
        if (result.entities.length === 0) {
          throw new Error(
            '추론 결과가 비었습니다(LLM 실패 또는 제안이 전부 검증에서 탈락). 지식 모델을 저장하지 않았습니다.',
          );
        }

        // 4) 단일 TABLE 가드 — 차단하지 않고 경고. 표 하나만 보면 컬럼을 그대로 옮긴
        //    온톨로지가 나와 매핑 레이어가 무의미해진다.
        const warnings: string[] = [];
        if (evidence.length === 1 && evidence[0].kind === 'table') {
          warnings.push(
            '표 데이터셋 하나만 근거로 삼았습니다. 컬럼 목록을 그대로 옮긴 지식 모델이 되기 쉬우니, '
              + '관련 데이터셋을 더 넘기거나 문서 데이터셋을 포함해 다시 시도하는 것을 권합니다.',
          );
        }

        // 5) draft 저장.
        // 출처는 실제로 근거가 된 데이터셋만 — 스킵·차단된 것은 빼야 api 의 출처 판정이 막지 않는다.
        const created = await createDraftOntology(
          apiClient, domain, result.entities, result.relations, evidence.map((e) => e.datasetId),
        );

        return jsonResult({
          ...created,
          basedOn: evidence.map((e) => ({ datasetId: e.datasetId, name: e.name, kind: e.kind })),
          skipped,
          dropped: result.dropped,
          warnings,
          nextStep:
            '초안으로 저장했습니다. 사용자가 "지식 모델" 화면(/knowledge-graph/model)에서 내용을 검토하고 '
            + '활성화해야 데이터셋에 연결할 수 있습니다. 에이전트는 활성화·수정할 수 없습니다.',
        });
      },
    ),
    safeTool(
      'graphrag_describe_ontology',
      '지식 모델(온톨로지)의 엔티티 타입·필터 가능 속성(이름/타입/단위)·허용 관계 트리플을 조회한다. '
        + 'graphrag_structured_query 의 entityType·property 인자를 정하기 전에 반드시 이 도구로 실제 스키마를 확인하라. '
        + '"기본 온톨로지"는 없다 — graphrag_list_ontologies 로 ontologyId를 먼저 확인하라 '
        + '(graphrag_query 도 이제 ontologyId 를 요구하므로 그것으로 id를 알아낼 수는 없다).',
      { ontologyId: z.number().describe('조회할 온톨로지 id(graphrag_list_ontologies로 확인)') },
      async (args: { ontologyId: number }) => {
        // 사용자가 준 id 다 — 소유권 확인을 겸하는 정본 진입점을 반드시 거친다
        // (getOntologyById 직접 호출은 그 확인을 건너뛴 것처럼 보인다).
        const { ontology } = await resolveOntologyById(apiClient, args.ontologyId);
        return jsonResult({
          domain: ontology.domain,
          schemaVersion: ontology.schemaVersion,
          entityTypes: ontology.entities.map((e) => ({
            type: e.type,
            description: e.description,
            // 필터 가능 속성 = structured_query 화이트리스트와 동일 출처(ontology.entities[].properties)
            filterableProperties: (e.properties ?? []).map((p) => ({
              name: p.name, dataType: p.dataType, unit: p.unit, description: p.description,
            })),
          })),
          relationTypes: ontology.relations.map((r) => ({
            subject: r.subject, relation: r.relation, object: r.object, description: r.description,
          })),
        });
      },
    ),
    safeTool(
      'graphrag_bind_ontology',
      '데이터셋을 지식 모델(온톨로지)에 바인딩한다. 표 데이터셋 매핑 추론·투영의 사전 조건. 관리/구축 목적으로만 사용. '
        + '같은 온톨로지로 다시 연결하면 아무것도 바뀌지 않지만, 다른 온톨로지로 바꾸면 이전 온톨로지 기준 매핑이 삭제되고'
        + '(결과의 mappingRemoved·notice), 표 데이터셋은 새 온톨로지로 반영할 때 이전 온톨로지 그래프에 있는 이 데이터셋의 노드·관계도 정리된다'
        + '(다른 출처에서도 나왔거나 검수로 승인한 것은 남는다). 함께 사라진 정정값과 합친 이름은 연결을 되돌려도 돌아오지 않는다 — 이미 매핑이 있는 데이터셋을 다른 온톨로지로 바꾸기 전에는 사용자 확인을 받을 것.',
      {
        datasetId: z.number().describe('바인딩할 데이터셋 ID'),
        ontologyId: z.number().describe('바인딩 대상 온톨로지 ID(graphrag_list_ontologies 로 확인)'),
      },
      async (args: { datasetId: number; ontologyId: number }) => {
        // 존재하지 않는 온톨로지에 바인딩해 뒤늦게 실패하지 않도록 사전 검증한다.
        // (백엔드도 검증하지만, 여기서 막으면 에이전트가 같은 턴에 목록으로 정정할 수 있다.)
        const ontologies = await apiClient.listOntologies();
        const target = ontologies.find((o) => o.id === args.ontologyId);
        if (!target) {
          throw new Error(
            `지식 모델 id=${args.ontologyId} 가 없습니다. 사용 가능: `
              + `${ontologies.map((o) => `${o.id}(${o.domain})`).join(', ') || '없음'}`,
          );
        }
        const bound = await apiClient.bindDatasetOntology(args.datasetId, args.ontologyId);
        // WD-184: 다른 온톨로지로 재연결하면 백엔드가 이전 온톨로지 기준 매핑을 지운다. 답에 그 사실을 실어야 에이전트가
        // "매핑이 그대로 있다"고 오해하지 않고 새 온톨로지 기준 매핑을 다시 만들도록 안내한다. 구버전 백엔드(204, 본문 없음)는 삭제 없음으로 본다.
        const mappingRemoved = bound?.mappingRemoved === true;
        const previousName = bound?.previousOntologyName ?? `id=${bound?.previousOntologyId ?? '?'}`;
        return jsonResult({
          datasetId: args.datasetId,
          ontologyId: args.ontologyId,
          domain: target.domain,
          bound: true,
          mappingRemoved,
          previousOntologyId: bound?.previousOntologyId ?? null,
          previousOntologyName: bound?.previousOntologyName ?? null,
          ...(mappingRemoved
            ? {
              notice: `이전 모델(${previousName}) 기준 매핑을 삭제했습니다. `
                + `새 모델(${target.domain}) 기준으로 매핑을 다시 만들어야 합니다(graphrag_infer_mapping 또는 데이터셋 "매핑" 탭). `
                + `새 모델로 반영하면 이전 모델 그래프에 있는 이 데이터셋의 노드·관계도 정리되며, 함께 사라진 정정값과 합친 이름은 연결을 되돌려도 돌아오지 않습니다.`,
            }
            : {}),
        });
      },
    ),
    safeTool(
      'graphrag_activate_mapping',
      'draft 상태의 표→그래프 매핑을 활성화(active)한다. 활성화 후에야 graphrag_project_table 로 투영할 수 있다. '
        + '활성 매핑이면 표가 바뀔 때 자동으로 반영되고 사라진 행의 노드도 정리되므로 보통 다시 부를 필요 없다. '
        + '활성 매핑은 그래프 적재 기준이므로 사용자 확인 후 실행할 것. 관리/구축 목적으로만 사용.',
      { datasetId: z.number().describe('매핑을 활성화할 TABLE 데이터셋 ID') },
      async (args: { datasetId: number }) => {
        // 이미 active 면 백엔드 상태 전이가 무의미하므로 조기 반환한다(중복 활성화 노이즈 방지).
        const existing = await apiClient.getDatasetMapping(args.datasetId);
        if (existing.status === 'active') {
          return jsonResult({ datasetId: args.datasetId, status: 'active', alreadyActive: true });
        }
        // conformance 재검증은 백엔드가 수행 — 위반 시 400 이 safeTool 로 표면화된다.
        const activated = await apiClient.activateDatasetMapping(args.datasetId);
        return jsonResult({ ...activated, alreadyActive: false });
      },
    ),
    safeTool(
      'graphrag_ingest_history',
      '지식 그래프 적재 현황을 조회한다. datasetId 를 주면 해당 데이터셋의 적재 이력(시점·노드/엣지 수·실패 수·상태), '
        + '상태 FAILED 는 도중에 실패한 실행이며 수치는 실패 전까지 실제로 쓴 분량이다. '
        + '생략하면 온톨로지 스키마가 올라가 재적재가 필요한(stale) 데이터셋 목록을 반환한다.',
      { datasetId: z.number().optional().describe('적재 이력을 볼 데이터셋 ID(생략 시 stale 목록)') },
      async (args: { datasetId?: number }) => {
        if (args.datasetId == null) {
          const stale = await apiClient.listStaleGraphIngests();
          return jsonResult({ mode: 'stale', staleDatasets: stale, count: stale.length });
        }
        const history = await apiClient.listGraphIngests(args.datasetId);
        return jsonResult({ mode: 'history', datasetId: args.datasetId, history, count: history.length });
      },
    ),
    safeTool(
      'graphrag_list_review_items',
      'AI 검수 인박스 항목을 조회한다(동의어 병합·속성 정규화·저신뢰 엔티티/관계). '
        + '각 항목은 타입별로 정규화된 summary 를 포함하므로 그대로 사용자에게 요약해 제시하라. '
        + '승인/거부는 항목마다 사용자 확인이 필요하다 — 목록을 보고 임의로 일괄 처리하지 말 것. '
        + 'blockedReason 이 있는 항목은 지금 승인할 수 없다. '
        // WD-1764 리뷰 후속: 같은 머리말이라도 근거가 사라진 엔티티는 승인할 수 없다 — 두 사유를 끝 문구로 가른다.
        + '「대기 중인 엔티티」로 시작하고 「원문이 바뀌었습니다. 문서를 다시 적재하세요」로 끝나는 사유는 그 엔티티 항목을 승인할 수 없으니 엔티티 승인도 거부도 권하지 말고 문서를 다시 적재하도록 안내하라. '
        + '「대기 중인 엔티티」로 시작하고 「항목을 먼저 승인하세요」로 끝나는 사유는 그 엔티티 항목을 먼저 승인하면 처리할 수 있으니 거부를 권하지 말고 엔티티 항목 승인을 먼저 제안하라. '
        // WD-1770: 온톨로지 미연결도 연결만 하면 처리되는 사유라, 아래의 "거부 권유" 대상에서 먼저 빼 둔다.
        + '「지식 모델에 연결되어 있지 않습니다」가 든 사유는 데이터셋에 지식 모델을 연결하면 처리할 수 있으니 거부를 권하지 말고 지식 모델 연결을 먼저 제안하라. '
        // WD-1764: 근거가 사라진 항목은 거부가 아니라 재적재가 해법이다.
        + '사유가 「원문이 바뀌어 근거가 없습니다」인 항목은 거부를 권하지 말고(거부 결정이 남아 같은 내용이 다시 나와도 검수에 뜨지 않는다) 문서를 다시 적재하도록 안내하라 — 적재가 빠짐없이 성공하면 자동으로 정리된다. '
        + '그 밖의 사유(그래프 대상 없음·지식 모델 정의 삭제·이름 길이 초과·병합으로 관계의 양 끝이 같아짐)는 승인을 제안하지 말고 거부를 권하라. 이 판정은 pending 앞 500건까지만 붙는다.',
      {
        status: z.enum(['pending', 'approved', 'rejected']).optional().describe('상태 필터(기본 pending)'),
        itemType: z.enum(['synonym', 'property', 'entity', 'relation']).optional().describe('항목 타입 필터'),
        limit: z.number().min(1).max(100).optional().describe('반환 최대 건수(기본 30)'),
      },
      async (args: { status?: string; itemType?: string; limit?: number }) => {
        const items = (await apiClient.listReviewItems(
          args.status, toDbItemType(args.itemType), { checkTargets: true },
        ))
          .map(normalizeReviewItem);
        const limit = args.limit ?? 30;
        return jsonResult({
          total: items.length,
          returned: Math.min(items.length, limit),
          // 절단 사실을 숨기면 모델이 "전부 처리했다"고 답하게 된다 — 명시적으로 알린다.
          truncated: items.length > limit,
          items: items.slice(0, limit).map(summarizeReviewItem),
        });
      },
    ),
    safeTool(
      'graphrag_review_evidence',
      '검수 항목이 유래한 원문 청크 스니펫을 조회한다. 승인/거부를 사용자에게 제안하기 전 근거로 인용하라.',
      { id: z.number().describe('검수 항목 ID') },
      async (args: { id: number }) => {
        const chunks = await apiClient.getReviewItemEvidence(args.id);
        return jsonResult({ id: args.id, evidence: chunks, empty: chunks.length === 0 });
      },
    ),
    safeTool(
      'graphrag_approve_review_item',
      '검수 항목을 승인해 지식 그래프에 실제로 반영한다(엔티티 병합·속성 설정·엔티티/관계 적재). '
        + '⚠️ 그래프 변경은 되돌릴 수 없으며 거부(reject)로 취소되지 않는다. '
        + '항목마다 사용자의 별도 확인을 받은 뒤 1건씩 호출하라 — 여러 건 일괄 승인 금지. '
        + 'itemType=property 항목은 정정값(correctedValue)과 사용자에게 보인 속성 정의(shownProperty)가 반드시 필요하다. '
        // WD-1927: 서버 409 — 옛 단위로 받은 정정값을 새 정의에 그대로 저장하지 않게 한다.
        + '속성 정의가 바뀌었다는 오류면 graphrag_list_review_items 를 다시 조회해 새 정의를 사용자에게 보이고 정정값을 다시 확인받은 뒤 호출하라.',
      {
        id: z.number().describe('승인할 검수 항목 ID'),
        correctedValue: z.string().optional().describe('속성 정규화 항목의 정정값(itemType=property 에서 필수). number 속성은 속성에 정한 단위 기준 숫자 — 단위가 만원이면 3천만원은 3000'),
        shownProperty: z.object({ name: z.string(), dataType: z.string(), unit: z.string().optional() }).optional()
          .describe('속성 정규화 항목에서 필수. graphrag_list_review_items 의 property 중 사용자에게 보여 확인받은 값을 그대로 옮긴다. '
            + '승인 직전에 목록을 다시 읽어 바뀐 값으로 채우지 않는다'),
      },
      async (args: { id: number; correctedValue?: string; shownProperty?: PropertyDefinition }) => {
        // 항목 타입을 **먼저 확정**한 뒤 인자 정합성을 본다.
        // 조건부로만 검사하면, correctedValue 를 들고 synonym 항목을 승인하는 경우
        // 백엔드가 그 값을 조용히 무시한 채 엔티티를 병합해 버린다(비가역 오적재).
        const pending = (await apiClient.listReviewItems('pending')).map(normalizeReviewItem);
        const target = pending.find((i) => i.id === args.id);
        if (!target) {
          throw new Error(
            `대기 중(pending) 검수 항목 ${args.id} 를 찾을 수 없습니다(이미 처리되었거나 존재하지 않음). `
              + 'graphrag_list_review_items 로 현재 목록을 다시 확인하세요.',
          );
        }
        const hasCorrected = args.correctedValue != null && args.correctedValue.trim() !== '';
        // 백엔드도 property+정정값 누락을 400 으로 막지만, 여기서 먼저 걸러야
        // 모델이 "무엇이 부족한지"를 같은 턴에 알고 사용자에게 정정값을 물을 수 있다.
        // 지금 속성 정의(이름·타입·단위)는 싣지 않고 원문만 남긴다 — 이유는 SHOW_PROPERTY_FIRST(WD-1927 리뷰 후속).
        if (target.itemType === 'property' && !hasCorrected) {
          throw new Error(
            `속성 정규화 승인에는 정정값(correctedValue)이 필요합니다. 원문: "${summarizeReviewItem(target).rawText ?? ''}". `
              + SHOW_PROPERTY_FIRST,
          );
        }
        if (target.itemType !== 'property' && hasCorrected) {
          throw new Error(
            `itemType=${target.itemType} 항목은 정정값(correctedValue)을 받지 않습니다`
              + '(백엔드가 값을 무시한 채 그대로 반영하므로 오적재 위험). 정정값 없이 다시 호출하세요.',
          );
        }
        // 방금 읽은 target 의 정의로 채우지 않는다 — 사용자가 보지 않은 정의가 실리면 서버 비교가 무의미해진다(WD-1927).
        // 같은 이유로 오류에도 지금 정의를 싣지 않고 목록을 다시 보게 한다.
        if (target.itemType === 'property' && !args.shownProperty) {
          throw new Error(
            `속성 정규화 승인에는 사용자에게 보인 속성 정의(shownProperty)가 필요합니다. ${SHOW_PROPERTY_FIRST}`,
          );
        }
        let decided;
        try {
          decided = await apiClient.approveReviewItem(
            args.id, args.correctedValue, target.itemType === 'property' ? args.shownProperty : undefined,
          );
        } catch (error) {
          // 서버 문구에는 지금 정의가 실려 있어 그대로 흘리지 않는다. cause 로도 달지 않는다(정의가 다시 실린다) — WD-1935.
          // 서버는 단위를 빠뜨리는 등 잘못 옮긴 shownProperty 도 같은 409 로 막으므로 두 까닭을 함께 알린다.
          if (isReviewPropertyChangedError(error)) {
            throw new Error(
              '확인하는 사이 속성 정의가 바뀌었거나 shownProperty 가 목록의 property 와 달라(단위 빠뜨림 포함) 저장하지 않았습니다. '
                + SHOW_PROPERTY_FIRST,
            );
          }
          throw error;
        }
        return jsonResult(summarizeReviewItem(normalizeReviewItem(decided)));
      },
    ),
    safeTool(
      'graphrag_reject_review_item',
      '검수 항목을 거부한다(그래프는 변경되지 않고 상태만 rejected). 항목마다 사용자 확인 후 1건씩 호출하라.',
      { id: z.number().describe('거부할 검수 항목 ID') },
      async (args: { id: number }) =>
        jsonResult(summarizeReviewItem(normalizeReviewItem(await apiClient.rejectReviewItem(args.id)))),
    ),
    safeTool(
      'graphrag_query',
      '엔티티 간 관계/연결/공통점/경로를 묻는 질문에 지식 그래프로 답한다. '
        + '반환된 subgraph 노드·관계와 sourceChunks의 fileName을 반드시 인용해 답하라. '
        + '"기본 온톨로지"는 없다 — graphrag_list_ontologies 로 ontologyId를 먼저 확인하라.',
      {
        ontologyId: z.number()
          .describe('탐색할 온톨로지 id(graphrag_list_ontologies 로 확인). 그래프 읽기는 온톨로지 단위다'),
        query: z.string().describe('관계·연결을 묻는 자연어 질문'),
        topK: z.number().min(1).max(20).optional().describe('시드 문서 검색 수(기본 8)'),
      },
      async (args: { ontologyId: number; query: string; topK?: number }) => {
        // 소유권 확인(RLS) + 그래프 읽기 판정(WD-28) — 제한·판정 실패면 시드 검색조차 하지 않고 거부한다(requireGraphReadable).
        // retrieve 는 판정을 통과한 GraphReadableOntologyId 만 받으므로 생인자(args.ontologyId)를 넘기면 컴파일되지 않는다.
        const { readable } = await resolveReadableOntologyById(apiClient, args.ontologyId);
        const ontologyId = requireGraphReadable(readable);
        // 벡터검색(searchDocuments)을 retriever의 deps 규약으로 어댑팅해 시드 청크를 확보하고,
        // 그 청크에서 유래한 엔티티를 1~2홉 확장한 서브그래프+출처를 조립한다.
        const result = await retrieve(
          {
            searchDocuments: (q, ids, k, mode) => apiClient.searchDocuments(q, ids, k, mode),
            // WD-495: 검색이 꺼진 설치본이면 retriever 가 시드 검색을 건너뛴다.
            getPlatformDbCapabilities: () => apiClient.getPlatformDbCapabilities(),
          },
          ontologyId, args.query, { topK: args.topK },
        );
        // 검색이 꺼져 시드를 못 잡은 경우는 빈 서브그래프 대신 안내문을 정상 결과로 돌려준다(isError 아님 — 재시도 방지).
        if (result.searchDisabled) {
          return searchDisabledResult(result.searchNotice);
        }
        // Neo4j 연결 불가 등은 retrieve에서 throw → safeTool이 isError로 감싸 폴백 메시지 제공.
        return jsonResult({
          subgraph: { nodes: result.nodes, relations: result.relations },
          sourceChunks: result.sourceChunks,
        });
      },
    ),
    safeTool(
      'graphrag_structured_query',
      '지식 그래프의 엔티티를 지식 모델(온톨로지) 속성값 술어로 필터·열거한다("~이상/이하/포함"). '
        + '반환된 entities(이름+속성값)를 인용해 답하라. 관계·경로 질문은 graphrag_query 를 쓸 것. '
        // WD-1863: 값은 속성에 정한 단위 기준이라(단위 만원이면 3500만원이 3500) 단위 없이 옮기면 다른 금액이 된다.
        + '숫자 속성의 값은 결과의 units 에 적힌 단위 기준이다 — 답할 때 그 단위를 붙여라(예: 값이 3500 이고 단위가 만원이면 3,500만원). '
        + '필터 가능한 entityType·property 는 온톨로지마다 다르므로 하드코딩하지 말고 '
        + 'graphrag_describe_ontology 로 확인한 값만 사용하라(정형 데이터셋 컬럼 조건은 SQL 경로가 정답). '
        + 'entities 가 빈 배열이고 pendingReview 필드가 함께 오면 "데이터 없음"이 아니라 '
        + '해당 속성의 정규화 실패로 검수 대기 중인 값이 있다는 뜻이다 — graphrag_list_review_items(itemType: "property") '
        + '로 확인한 뒤 "결과 없음"이 아니라 "데이터 불완전(검수 대기 N건)"으로 답하라.',
      {
        ontologyId: z.number()
          .describe('속성 화이트리스트 겸 조회 스코프로 쓸 온톨로지 id(graphrag_list_ontologies 로 확인)'),
        entityType: z.string().describe('필터할 엔티티 타입(graphrag_describe_ontology 의 entityTypes[].type)'),
        filters: z.array(z.object({
          property: z.string().describe('온톨로지에 정의된 속성명(graphrag_describe_ontology 의 filterableProperties[].name)'),
          operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'contains']).describe('비교 연산자'),
          value: z.union([z.number(), z.string()]).describe('비교값(number 속성은 속성에 정한 단위 기준 숫자 — 단위는 graphrag_describe_ontology 의 filterableProperties[].unit. 예: 3천만원은 단위가 만원이면 3000, 원이거나 없으면 30000000)'),
        })).describe('AND 로 결합되는 술어 목록'),
      },
      async (args: { ontologyId: number; entityType: string; filters: Array<{ property: string; operator: Operator; value: number | string }> }) => {
        // 질의 시점 온톨로지를 fetch 해 화이트리스트로 쓴다. 이 한 번의 왕복이 소유권 확인도 겸한다
        // (근거는 resolveOntologyById 주석) — 조회 스코프와 화이트리스트가 같은 온톨로지임이 보장된다.
        const { ontology, readable } = await resolveReadableOntologyById(apiClient, args.ontologyId);
        // 그래프 읽기 판정(WD-28) — 스키마 검증보다 먼저 거부해 제한·판정 실패를 바로 알린다.
        const ontologyId = requireGraphReadable(readable);
        // 도구 설명에 속성을 하드코딩하면 온톨로지가 바뀌어도 모델이 옛 속성만 알게 된다.
        // 대신 검증 실패 시 "지금 이 온톨로지에서 실제로 가능한 값"을 오류에 실어 1턴 내 자체 정정을 유도한다.
        const typeDef = ontology.entities.find((e) => e.type === args.entityType);
        if (!typeDef) {
          throw new Error(
            `알 수 없는 엔티티 타입: ${args.entityType}. 사용 가능: `
              + `${ontology.entities.map((e) => e.type).join(', ')}`,
          );
        }
        const allowed = (typeDef.properties ?? []).map((p) => `${p.name}(${p.dataType}${p.unit ? `, ${p.unit}` : ''})`);
        const unknown = args.filters.filter(
          (f) => !(typeDef.properties ?? []).some((p) => p.name === f.property),
        );
        if (unknown.length > 0) {
          throw new Error(
            `필터 불가 속성: ${unknown.map((f) => f.property).join(', ')}. `
              + `${args.entityType} 에서 필터 가능: ${allowed.join(', ') || '없음'} `
              + `(지식 모델 id=${args.ontologyId} 기준)`,
          );
        }
        const result = await structuredQuery(
          ontology, ontologyId, args.entityType, args.filters as Filter[],
        );
        // 빈 결과 = "조건에 맞는 데이터 없음"과 "정규화 실패로 검수 대기 중" 두 원인이 뒤섞일 수 있다(#427).
        // 검수 대기 항목이 있으면 pendingReview 로 신호를 실어 LLM 이 둘을 구분하게 한다.
        if (result.entities.length === 0) {
          const pendingReview = await findPendingPropertyReview(
            apiClient, args.entityType, args.filters.map((f) => f.property),
          );
          if (pendingReview) return jsonResult({ ...result, pendingReview });
        }
        // 결과에 함께 싣는 숫자 속성의 단위(속성명 → 단위, WD-1863) — 단위를 정하지 않은 속성은 넣지 않고, 하나도 없으면 키를 싣지 않는다.
        const units = Object.fromEntries(
          (typeDef.properties ?? []).flatMap((p) => (p.dataType === 'number' && p.unit ? [[p.name, p.unit]] : [])),
        );
        return jsonResult({ ...result, ...(Object.keys(units).length > 0 ? { units } : {}) });
      },
    ),
  ];
}
