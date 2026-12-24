import { Router, type Response } from 'express';
import { z } from 'zod/v4';
import { internalAuth, requireDelegation, type Delegation } from '../middleware/auth.js';
import { authedJsonBody } from '../http/json-body.js';
import { isValidTenantId } from '../agent/tenant-paths.js';
import { readWholeGraph } from '../graphrag/neo4j-client.js';
import { alignGraphToOntology } from '../graphrag/graph-read-align.js';
// 그래프 읽기 제한(WD-28) 코드·문구 정본 — api·web 과 같은 값을 쓴다.
import {
  GRAPH_READ_CHECK_FAILED_CODE,
  GRAPH_READ_CHECK_FAILED_MESSAGE,
  GRAPH_READ_RESTRICTED_CODE,
  GRAPH_READ_RESTRICTED_MESSAGE,
} from '../graphrag/graph-read-gate.js';
import { mergeEntities } from '../graphrag/synonym-merge.js';
import { setEntityProperty } from '../graphrag/property-mutation.js';
import { findPropertyId, isPropertyGone } from '../graphrag/corrected-property-ids.js';
import { syncEntityTypeNodes } from '../graphrag/entity-type-nodes.js';
import { reconcileRelation } from '../graphrag/relation-reconcile.js';
import { addEntity, AddEntityInput } from '../graphrag/entity-add.js';
import { addRelation } from '../graphrag/relation-add.js';
import { EntityType, RelationType } from '../graphrag/ontology.js';
import { GraphMutationRejectedError, GraphTargetMissingError, MAX_CHECK_TARGET_LENGTH, OntologyConformanceError } from '../graphrag/graph-mutation-guard.js';
import { checkTargets } from '../graphrag/target-check.js';
import { OntologyNotBoundError, resolveDatasetOntology, resolveOntologyById, resolveReadableOntologyById } from '../graphrag/ontology-source.js';
import { FireHubApiClient } from '../mcp/api-client.js';

/**
 * resolveDatasetOntology(apiClient, datasetId) 호출부 공통 참고 — entityType 문자열 → typeId 변환에 쓸,
 * datasetId 에 **바인딩된** 온톨로지를 로드한다. resolver.ts 의 entityKey 는 `<entity_type_id>:<name>` 이고,
 * 적재는 바인딩된 온톨로지의 typeId 를 쓰므로, 다른 온톨로지로 변환하면 데이터셋의 키와 어긋난다.
 *
 * datasetId 는 필수다 — "기본 온톨로지" 폴백은 없다(#678). GET /api/v1/ontology 자체가
 * firehub-api 에서 제거되어, 예전의 폴백 경로는 어차피 네트워크 계층에서 항상 실패했다.
 *
 * ontology 뿐 아니라 ontologyId 도 그대로 반환한다 — add-entity/add-relation 이 Neo4j 노드/엣지에
 * ontologyId 를 스탬프해야 "구버전" 판정(loader.ts 와 동일 관용구)이 가능하다(#678).
 */

// 온톨로지 시각화용 읽기 전용 + HITL 승인 병합 라우터. 온톨로지 스키마는 api DB 소유로 이관됨(이 라우트 제거).
// 5-6: 엔티티 타입 리네임은 이제 순수 DB 연산(entity_type_id 보존)이라 Neo4j 마이그레이션 라우트가
// 불필요해져 제거했다(5-5의 POST /graph/rename-type — resolver.ts entityKey 참조).
const router = Router();

/**
 * `requireDelegation` 이 확정한 주체로, 그 사용자·테넌트를 대행해 api 를 역호출하는 클라이언트를
 * 만든다. 검증과 400 응답은 미들웨어가 끝냈으므로 여기서는 널을 돌려주지 않는다.
 */
function delegationClient(res: Response): FireHubApiClient {
  const { userId, tenantId } = res.locals.delegation as Delegation;
  const apiBaseUrl = process.env.API_BASE_URL || 'http://localhost:8080/api/v1';
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN || '';
  // S3: 그래프 렌더·HITL 승인은 사람이 직접 보는 경로이고 LLM 을 거치지 않는다 — purpose 'none' 으로 api 가 AI 경로로
  // 판정하지 않게 한다. 빠뜨리면 외부 호스팅 테넌트에서 민감 등급 데이터셋이 그래프 뷰어·승인에서 막힌다.
  return new FireHubApiClient(apiBaseUrl, internalToken, userId, tenantId, { purpose: 'none' });
}

/**
 * 그래프 변경 실패를 상태코드로 나눠 응답한다(#310).
 * - GraphMutationRejectedError 계열: "지금 이 요청으로는 반영 불가"인 상태 → 409 + 사용자용 사유.
 *   대상 노드 부재(GraphTargetMissingError, #310)와 정정값 형식 위반(PropertyValueInvalidError, #311)이 여기 해당한다.
 *   데이터셋의 온톨로지 미연결(OntologyNotBoundError, WD-807)·온톨로지 위반(OntologyConformanceError)도 같다.
 *   firehub-api는 code 없는 거절의 사유를 그대로 ErrorResponse.message로 올려 검수 UI 토스트에 노출한다. code 가 있으면
 *   목록 「처리 불가」와 같은 사유로 바꾸고, 못 얻으면 위반은 이 사유를 그대로 쓴다(WD-1814). 항목은 pending으로 남는다.
 * - 그 외: 진짜 장애 → 502(무로그 502 금지 #308 — 항상 로그를 남긴다).
 */
function respondMutationError(res: import('express').Response, opLabel: string, fallback: string, e: unknown): void {
  if (e instanceof GraphMutationRejectedError || e instanceof OntologyNotBoundError) {
    // 사람이 고칠 거절은 예상된 결과라 장애 경보와 섞이지 않게 warn + 사유만 남긴다(스택 없음) — 같은 항목을 여러 번
    // 눌러도 error 스택이 쌓이지 않게.
    console.warn(`[graph] ${opLabel} 거절: ${e.message}`);
    // 대상 노드 부재(WD-1695)와 온톨로지 위반(WD-1814)만 code 로 구분한다 — api 가 이 code 로 사용자 문구를 새로 짓는다.
    // 나머지 거절은 code 없이 message 가 그대로 사용자에게 간다.
    let code: string | undefined;
    if (e instanceof GraphTargetMissingError) code = 'GRAPH_TARGET_MISSING';
    else if (e instanceof OntologyConformanceError) code = 'ONTOLOGY_CONFORMANCE';
    res.status(409).json({
      error: 'graph mutation rejected',
      message: e.message,
      ...(code ? { code } : {}),
    });
    return;
  }
  console.error(`[graph] ${opLabel} 실패:`, e);
  res.status(502).json({ error: fallback });
}

// 한 온톨로지의 지식그래프(Neo4j). 읽기 실패 시 502(상위 프록시가 그대로 전파).
//
// ontologyId 는 필수 쿼리 파라미터다 — 선택 인자로 두면 무스코프 전체 조회 경로가 그대로 살아남아,
// 내부 호출자 누구나 전 테넌트 그래프를 읽을 수 있다.
//
// 소유권 검증은 변형 라우트 네 개와 **똑같이** 여기서 한다: requireDelegation 으로 주체를 확정하고,
// 그 주체를 대행해 RLS 걸린 ontology 테이블을 되읽는다(resolveReadableOntologyById). 예전에는 "호출부인
// firehub-api 가 이미 확인했다"며 값을 그대로 믿었는데, 내부 토큰은 만능 자격증명이라 그 말은
// "ai-agent 쪽에는 검증 지점이 없다"와 같았다 — 내부망에 닿는 누구나 전 테넌트 그래프를 읽을 수 있었다.
// api 쪽 확인이 사라진 것은 아니고(OntologyService#getGraph), 두 겹이 된 것이다.
router.get('/graph', internalAuth, requireDelegation, async (req, res) => {
  const ontologyId = Number(req.query.ontologyId);
  // 양수 정수 판정은 isValidTenantId 를 그대로 재사용한다 — 이름은 테넌트지만 그 술어의 주석이
  // "복제하고 주석으로 같은 강도로 맞춰라" 방식은 이미 한 번 어긋났다고 못박고 있고, auth.ts 가
  // userId 에도 같은 술어를 쓴다. 쿼리 파라미터 검증은 이 리포에서 zod 가 아니라 이 관용구다
  // (chat.ts 의 tenantId 가드와 동일 — `Number('')` 이 0 으로 통과하는 구멍도 함께 막힌다).
  if (!isValidTenantId(ontologyId)) {
    res.status(400).json({ error: 'ontologyId is required' });
    return;
  }
  try {
    // 이 왕복이 테넌트 경계 + 그래프 읽기 판정(WD-28)이다 — 남의 온톨로지면 RLS 때문에 "없는 것"과 같아져
    // 예외가 나고, Neo4j 는 조회조차 하지 않는다. api(OntologyService#getGraph)도 먼저 판정하지만, 내부 토큰은
    // 만능 자격증명이라 여기서도 대행 사용자 기준으로 다시 판정한다(이중 방어). 판정을 통과한 값만
    // GraphReadableOntologyId 라 readWholeGraph 에 들어간다.
    const { ontology, readable } = await resolveReadableOntologyById(delegationClient(res), ontologyId);
    if (readable === 'restricted') {
      // 502 catch-all 보다 먼저 응답한다 — api 의 프록시가 본문의 code 를 보고 web 에 같은 403 을 전달한다.
      res.status(403).json({
        code: GRAPH_READ_RESTRICTED_CODE,
        error: 'graph read restricted',
        message: GRAPH_READ_RESTRICTED_MESSAGE,
      });
      return;
    }
    if (readable === 'unavailable') {
      // 판정 조회 자체가 실패했다 — 읽기는 막되(fail-closed) 403 이 아니라 502 로 알린다. api 프록시는 이를 일반
      // 장애(502)로 전달하므로 web 은 자물쇠 안내가 아니라 재시도 가능한 오류를 보여 준다(권한 문제로 오해 금지).
      res.status(502).json({
        code: GRAPH_READ_CHECK_FAILED_CODE,
        error: 'graph read check failed',
        message: GRAPH_READ_CHECK_FAILED_MESSAGE,
      });
      return;
    }
    // 타입 편집의 그래프 반영은 아웃박스 워커가 뒤에서 한다(WD-1661) — 그 사이 지운 타입 노드·옛 이름이
    // 탐색에 보이지 않게 읽는 시점에 지금 온톨로지로 맞춘다(WD-1669).
    res.json(alignGraphToOntology(await readWholeGraph(readable), ontology));
  } catch (e) {
    // 무로그 502 금지(#308) — 로그가 없으면 원인 추적이 불가능하다.
    console.error('[graph] readWholeGraph 실패:', e);
    res.status(502).json({ error: 'graph read failed' });
  }
});

const checkTargetsBodySchema = z.object({
  items: z.array(z.object({
    // 항목 수(50)만 막으면 항목 하나에 큰 배열을 실어 Neo4j IN 질의를 키울 수 있다 — 항목 안 배열·문자열도 묶는다.
    // 실제 호출(firehub-api)은 항목마다 키 2개·이름 2개 이하다.
    ref: z.string().min(1).max(100),
    datasetId: z.number().int().positive(),
    keys: z.array(z.string().max(MAX_CHECK_TARGET_LENGTH)).max(10).optional(),
    typedNames: z.array(z.object({ entityType: z.string().min(1).max(500), name: z.string().min(1).max(MAX_CHECK_TARGET_LENGTH) })).max(10).optional(),
    // 관계 항목만 싣는다 — 끝점 타입 조합까지 판정한다(WD-1797). 스키마에 없는 칸은 zod 가 버린다.
    relation: z.object({
      subjectKey: z.string().min(1).max(MAX_CHECK_TARGET_LENGTH),
      relType: z.string().min(1).max(MAX_CHECK_TARGET_LENGTH),
      objectKey: z.string().min(1).max(MAX_CHECK_TARGET_LENGTH),
    }).optional(),
  })).max(50),
});

// 검수 목록의 「처리 불가」 판정용 일괄 대상 확인(WD-1695) — firehub-api 가 50건씩 부른다. 읽기 전용이며
// 변형 라우트와 같은 대행·온톨로지 해소를 거친다. 데이터셋 해소 실패(온톨로지 미연결 등)한 항목은 결과에서 빠진다.
router.post('/graph/check-targets', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  const parsed = checkTargetsBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const apiClient = delegationClient(res);
    const results = await checkTargets(parsed.data.items, (datasetId) => resolveDatasetOntology(apiClient, datasetId));
    res.json({ results });
  } catch (e) {
    console.error('[graph] check-targets 실패:', e);
    res.status(502).json({ error: 'target check failed' });
  }
});

const mergeBodySchema = z.object({
  entityType: z.string().min(1),
  nameA: z.string().min(1),
  nameB: z.string().min(1),
  // 바인딩된 온톨로지로 typeId 를 변환하는 데 필수다 — 이유는 상단 resolveDatasetOntology 주석 참고.
  datasetId: z.number(),
});

// HITL 승인된 근접쌍 동기 병합 — firehub-api(SynonymMergeClient)가 승인 시 호출한다.
// entityKey가 typeId 기반(5-6)이라 entityType 문자열→typeId 변환에 온톨로지가 필요하다.
// 사용자 세션이 없는 서비스 간 호출이라, on-behalf-of는 시스템 사용자(id=1)로 고정한다
// (다른 백엔드 트리거 스크립트들과 동일한 관례 — migrate-entity-keys-to-id.ts, run-eval.ts 참고).
router.post('/graph/merge-entities', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  // api 의 30초 대기는 요청을 보낼 때부터이므로, 병합 제한 시간도 온톨로지 해소 전부터 센다(WD-1888).
  const startedAt = Date.now();
  const parsed = mergeBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const apiClient = delegationClient(res);
    const { ontology, ontologyId } = await resolveDatasetOntology(apiClient, parsed.data.datasetId);
    await mergeEntities(ontology, ontologyId, parsed.data.entityType as EntityType, parsed.data.nameA, parsed.data.nameB, startedAt);
    res.status(204).send();
  } catch (e) {
    respondMutationError(res, 'merge-entities', 'entity merge failed', e);
  }
});

const setPropertyBodySchema = z.object({
  entityKey: z.string().min(1),
  propertyName: z.string().min(1),
  dataType: z.enum(['text', 'number', 'date']),
  value: z.string(),
  // 다른 세 변형 라우트와 같은 이유로 필수다 — 여기서는 typeId 변환이 아니라 **스코프**가 목적이다.
  // entityKey 는 추측 가능한 문자열이라, 이 값 없이는 남의 온톨로지 노드를 덮어쓰는 것을 막을 수 없다.
  datasetId: z.number(),
});

// HITL 승인된 속성 정정값을 Neo4j 노드에 write — firehub-api(GraphMutationClient)가 승인 시 호출.
// 예전에는 이 라우트만 requireDelegation 없이 entityKey 를 그대로 받아 write 했다 — 내부 토큰만 있으면
// 임의 키의 노드 속성을 고칠 수 있었다. 이제 datasetId→온톨로지 해소(RLS 경계)를 거쳐 스코프된 write 만 한다.
router.post('/graph/set-property', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  const parsed = setPropertyBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const apiClient = delegationClient(res);
    const { ontology, ontologyId } = await resolveDatasetOntology(apiClient, parsed.data.datasetId);
    // 검수 항목의 속성 이름이 그 사이 바뀌었거나 삭제됐으면 쓰지 않는다 — 옛 이름의 속성이 노드에 되살아난다(WD-1920).
    if (isPropertyGone(ontology, parsed.data.entityKey, parsed.data.propertyName)) {
      throw new GraphMutationRejectedError(
        `지식 모델에 「${parsed.data.propertyName}」 속성이 없어 정정할 수 없습니다. 잠시 후 다시 승인해 주세요.`);
    }
    // 지금 온톨로지의 속성 id 를 함께 남긴다 — 나중에 속성 이름이 바뀌어도 정정값이 따라가게(WD-1912).
    await setEntityProperty(ontologyId, parsed.data.entityKey, parsed.data.propertyName,
      parsed.data.dataType, parsed.data.value,
      findPropertyId(ontology, parsed.data.entityKey, parsed.data.propertyName), ontology);
    res.status(204).send();
  } catch (e) {
    respondMutationError(res, 'set-property', 'set property failed', e);
  }
});

const typeNodesBodySchema = z.object({
  ontologyId: z.number().int().positive(),
  entityTypeId: z.number().int().positive(),
});

/** api 역호출이 404(온톨로지 없음·대행 사용자에게 안 보임)로 끝났는가 — axios 오류의 response.status 로 판정한다. */
function isUpstreamNotFound(e: unknown): boolean {
  return (e as { response?: { status?: number } } | null)?.response?.status === 404;
}

// 엔티티 타입의 노드를 지금 온톨로지에 맞춘다(WD-1669) — 타입이 지워졌으면 노드 삭제, 이름이 바뀌었으면 type 갱신.
// firehub-api 아웃박스 워커(WD-1670)가 DB 커밋 뒤에 부른다. 요청에 이름을 싣지 않고 **실행 때의** 온톨로지로
// 정하므로, 이벤트 순서가 뒤바뀌거나 같은 요청이 중복돼도 결과가 같다(멱등). 쓰기 경로라
// resolveOntologyById(테넌트 경계만, 그래프 읽기 판정 없음)로 해소한다. 이 해소가 돌려주는 ontology 가 곧 "지금" 기준이다.
router.post('/graph/sync-type-nodes', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  const parsed = typeNodesBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const { ontologyId, ontology } = await resolveOntologyById(delegationClient(res), parsed.data.ontologyId);
    res.json(await syncEntityTypeNodes(ontologyId, parsed.data.entityTypeId, ontology));
  } catch (e) {
    // 온톨로지가 지워졌거나 대행 사용자에게 안 보이면 api 가 404 를 준다. 이를 일반 502 로 두면 아웃박스 워커가 끝없이 재시도하므로
    // (되돌릴 수 없는 상태) 404 로 구분해 돌려준다 — 워커가 "대상 없음"을 알아보고 작업을 끝낼 수 있게(WD-1670).
    if (isUpstreamNotFound(e)) {
      console.warn(`[graph] sync-type-nodes 대상 온톨로지 없음(ontologyId=${parsed.data.ontologyId})`);
      res.status(404).json({ error: 'ontology not found' });
      return;
    }
    respondMutationError(res, 'sync-type-nodes', 'sync type nodes failed', e);
  }
});

// 관계 삭제·이름 바꾸기 때 그 관계의 간선을 지금 온톨로지에 맞춘다(WD-1672) — firehub-api 가 호출.
// oldName·타입 id 는 relationId 없는 옛 간선을 트리플로 찾는 폴백용이다(관계는 이미 api 에서 지워졌거나 이름이 바뀌어 있다).
const reconcileRelationBodySchema = z.object({
  ontologyId: z.number().int().positive(),
  relationId: z.number().int().positive(),
  oldName: z.string().min(1),
  subjectTypeId: z.number().int().positive(),
  objectTypeId: z.number().int().positive(),
});

// 쓰기 경로라 resolveOntologyById(테넌트 경계만, 그래프 읽기 판정 없음)로 해소한다. 삭제/이름 바꾸기 판정은 "지금" 온톨로지로
// 해야 하는데, 해소가 돌려준 온톨로지가 곧 지금 것이다 — delegationClient 가 요청마다 새 FireHubApiClient 를 만들고 온톨로지
// 캐시는 인스턴스별이라, 이 요청의 첫 getOntologyById 는 항상 api 에서 새로 읽는다(캐시가 요청 사이에 공유되지 않는다).
router.post('/graph/reconcile-relation', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  const parsed = reconcileRelationBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const { ontology: current, ontologyId } = await resolveOntologyById(delegationClient(res), parsed.data.ontologyId);
    const { relationId, oldName, subjectTypeId, objectTypeId } = parsed.data;
    // failed(묶음 도중 실패)도 그대로 돌려준다 — 호출자(api)가 알 수 있게.
    res.json(await reconcileRelation(ontologyId, { relationId, oldName, subjectTypeId, objectTypeId }, current));
  } catch (e) {
    respondMutationError(res, 'reconcile-relation', 'reconcile relation failed', e);
  }
});

const addEntityBodySchema = z.object({
  entityType: z.string().min(1),
  // 이름 상한은 여기(zod) 두지 않고 addEntity 의 가드가 맡는다(WD-1724) — 400 은 firehub-api 가 「서비스 버전 불일치」
  // 문구로 바꾸므로, 검수자에게 사유가 전달되는 409 로 거절해야 한다.
  name: z.string().min(1),
  properties: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
  sourceChunkIds: z.array(z.number()).default([]),
  relations: z.array(z.object({
    relType: z.string().min(1),
    direction: z.enum(['out', 'in']),
    otherKey: z.string().min(1),
    // api 가 관계 id 로 지금 이름을 찾은 때만 온다 — 그 사이 또 바뀌었는지 본다(WD-1922).
    relationId: z.number().optional(),
  })).default([]),
  // properties 중 api 가 속성 id 로 지금 이름을 찾은 것(이름 → id) — 그 사이 또 바뀌었으면 거절한다(WD-1922).
  resolvedPropertyIds: z.record(z.string(), z.number()).optional(),
  // 바인딩된 온톨로지로 typeId 를 변환하는 데 필수다 — 이유는 상단 resolveDatasetOntology 주석 참고.
  datasetId: z.number(),
});

// HITL 승인된 저신뢰 엔티티를 Neo4j에 적재 — firehub-api(GraphMutationClient)가 승인 시 호출.
// entityKey가 typeId 기반이라 entityType→typeId 변환에 온톨로지가 필요(merge-entities와 동일 관례, 시스템유저 id=1).
router.post('/graph/add-entity', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  const parsed = addEntityBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const apiClient = delegationClient(res);
    // 승인 때 함께 붙는 관계는 "지금" 온톨로지와 대조해야 하는데, 해소가 돌려준 온톨로지가 곧 지금 것이다 —
    // delegationClient 가 요청마다 새 클라이언트를 만들고 온톨로지 캐시는 인스턴스별이라 이 요청의 첫 조회는 항상 api 에서 새로 읽는다.
    const { ontology, ontologyId } = await resolveDatasetOntology(apiClient, parsed.data.datasetId);
    const { mergedIntoName, skippedRelations } = await addEntity(ontology, ontologyId, {
      entityType: parsed.data.entityType as EntityType,
      name: parsed.data.name,
      properties: parsed.data.properties,
      resolvedPropertyIds: parsed.data.resolvedPropertyIds,
      sourceChunkIds: parsed.data.sourceChunkIds,
      datasetId: parsed.data.datasetId,
      relations: parsed.data.relations.map((r) => ({ ...r, relType: r.relType as RelationType })) as AddEntityInput['relations'],
    });
    // 200 + 처음 이름(WD-1668: 다른 표기로 기존 노드에 합쳐졌으면 알린다 — 아니면 null) + 건너뛴 관계 수(WD-1672: 정의가 지워진 관계는 건너뛰고
    // 엔티티만 적재했음을 호출자(api)가 알 수 있게 한다).
    res.status(200).json({ mergedIntoName, skippedRelations });
  } catch (e) {
    // 노드 MERGE는 MATCH 없이 항상 생성되므로 대상 부재(GraphTargetMissingError)는 여기서 나지 않는다(#310).
    // 다만 온톨로지 미연결(WD-807)·타입 없음(WD-429) 같은 거절은 다른 변경 라우트와 같이 409 + 사유로 돌려야
    // 검수 UI 가 「잠시 후 다시 시도」 대신 조치 안내를 보여 준다 — 그래서 공통 매핑을 쓴다.
    respondMutationError(res, 'add-entity', 'add entity failed', e);
  }
});

const addRelationBodySchema = z.object({
  subjectKey: z.string().min(1),
  relType: z.string().min(1),
  objectKey: z.string().min(1),
  sourceChunkIds: z.array(z.number()).default([]),
  // 바인딩된 온톨로지로 typeId 를 변환하는 데 필수다 — 이유는 상단 resolveDatasetOntology 주석 참고.
  datasetId: z.number(),
});

// HITL 승인된 저신뢰 관계를 Neo4j에 적재 — firehub-api(GraphMutationClient)가 승인 시 호출.
// 엣지 schemaVersion 스탬프를 위해 온톨로지를 로드한다(add-entity와 동일 관례).
router.post('/graph/add-relation', ...authedJsonBody({ afterAuth: [requireDelegation] }), async (req, res) => {
  const parsed = addRelationBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid request body', details: parsed.error.issues });
    return;
  }
  try {
    const apiClient = delegationClient(res);
    const { ontology, ontologyId } = await resolveDatasetOntology(apiClient, parsed.data.datasetId);
    // relType은 zod의 문자열 검사만 거친 값이므로 온톨로지 대조는 addRelation이 담당한다(#319).
    // 위반 시 OntologyConformanceError → respondMutationError가 409 + 한국어 사유로 매핑한다
    // (400이 아니라 409인 이유: firehub-api의 GraphMutationClient는 409만 사유 문구를 살려 올린다).
    await addRelation(ontology, ontologyId, parsed.data.subjectKey, parsed.data.relType as RelationType,
      parsed.data.objectKey, parsed.data.sourceChunkIds);
    res.status(204).send();
  } catch (e) {
    respondMutationError(res, 'add-relation', 'add relation failed', e);
  }
});

export default router;
