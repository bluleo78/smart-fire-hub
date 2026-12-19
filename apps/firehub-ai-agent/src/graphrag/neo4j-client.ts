// Neo4j 드라이버 싱글턴 + 세션 팩토리 + 제약 부트스트랩.
import { GraphReadableOntologyId } from './verified-ontology-id.js';
import neo4j, { Driver, Session } from 'neo4j-driver';
import { setTimeout as sleep } from 'node:timers/promises';
import { RESERVED_NODE_KEYS } from './reserved-node-keys.js';
import { safeAliasesCypher, toStringList } from './aliases-cypher.js';

let driver: Driver | null = null;

// env로 드라이버를 1회 생성해 재사용한다.
export function getDriver(): Driver {
  if (!driver) {
    const uri = process.env.NEO4J_URI ?? 'bolt://localhost:7687';
    const user = process.env.NEO4J_USER ?? 'neo4j';
    const password = process.env.NEO4J_PASSWORD ?? 'firehub-graph-dev';
    driver = neo4j.driver(uri, neo4j.auth.basic(user, password));
  }
  return driver;
}

export function getSession(): Session {
  return getDriver().session();
}

// Entity.key 유일성 제약 — MERGE 멱등성과 조회 성능의 기반.
// ontologyId 인덱스 — 모든 그래프 읽기가 이 속성으로 스코프되면서(readWholeGraph, retriever,
// structuredQuery) 필수가 됐다. 없으면 매 조회가 전 테넌트 :Entity 라벨 스캔이라, 노드 50개인
// 테넌트도 전체 노드 수에 비례한 비용을 낸다(스코프 도입 전에는 스캔이 곧 출력이라 무의미했다).
//
// 복합 (ontologyId, type) 인 이유: structuredQuery 가 `n.ontologyId = $x AND n.type = $t` 로 거는데,
// ontologyId 단일 인덱스면 그 온톨로지의 **전 노드**를 seek 한 뒤 타입을 메모리에서 거른다.
// 복합 인덱스는 접두(ontologyId 단독) 조회도 그대로 커버하므로 단일 인덱스를 대체한다 — 둘 다
// 둘 이유가 없다.
export async function bootstrapConstraints(): Promise<void> {
  const session = getSession();
  try {
    await session.run(
      'CREATE CONSTRAINT entity_key IF NOT EXISTS FOR (n:Entity) REQUIRE n.key IS UNIQUE',
    );
    await session.run(
      'CREATE INDEX entity_ontology_type IF NOT EXISTS FOR (n:Entity) ON (n.ontologyId, n.type)',
    );
  } finally {
    await session.close();
  }
}

export async function closeDriver(): Promise<void> {
  if (driver) {
    await driver.close();
    driver = null;
  }
}

// ── 온톨로지 시각화용 전체 그래프 읽기 (읽기 전용) ──
// 시각화 노드/엣지 형태. sourceChunkIds 배열 대신 개수만 노출(뷰에 충분·페이로드 축소).
// schemaVersion: 적재 당시 온톨로지 스키마 버전(5-4). 스탬프 도입 이전에 적재된 레거시 노드는
// 속성 자체가 없어 undefined — "값 없음"과 "구버전(0)"을 혼동하지 않도록 optional로 둔다.
export interface GraphNode {
  key: string; type: string; name: string; sourceChunkCount: number;
  schemaVersion?: number;
  // 이 노드가 실제로 적재된 온톨로지 id. 스탬프 도입(#678) 이전 레거시 노드는 없어 undefined.
  // schema_version은 온톨로지별 독립 카운터라, ontologyId 없이는 "구버전" 판정이 불가능하다.
  ontologyId?: number;
  // 표(데이터셋) 투영 노드의 출처 데이터셋 id(WD-382). 문서 노드는 청크(sourceChunkCount)로 출처를 갖고 이 값이 없다 —
  // 표 노드는 청크가 늘 0개라, 이 값이 없으면 화면이 「출처 0」처럼 근거 없는 노드로 보였다.
  sourceDatasetIds?: number[];
  // 같은 key 로 합쳐진 다른 표기들(WD-1668) — name 은 처음 이름을 지키고 나머지는 여기 모인다. 없거나 비면 생략.
  aliases?: string[];
  // 노드에 적재된 사용자 속성(예: 피해액) — 정체성·출처 예약 키는 뺀다(WD-382). 없으면 생략.
  properties?: Record<string, string | number>;
}
export interface GraphEdge { subjectKey: string; type: string; objectKey: string; }
export interface WholeGraph { nodes: GraphNode[]; edges: GraphEdge[]; }

// Neo4j 수치 속성 → JS number. INTEGER면 Integer 객체(.toNumber), FLOAT면 이미 JS number로 돌아온다.
// #308: 쓰기측이 plain number를 바인딩해 FLOAT(1.0)로 적재된 기존 데이터가 존재하므로, 쓰기측을 고쳐도
// 읽기측 방어가 없으면 과거 노드 하나 때문에 그래프 전체 조회가 TypeError로 실패한다.
function toJsNumber(v: unknown): number {
  return neo4j.isInt(v) ? v.toNumber() : Number(v);
}

// 노드의 출처 데이터셋·사용자 속성을 화면용으로 정리한다(WD-382). 값이 없으면 키 자체를 넣지 않는다 — 노드 수만큼
// 빈 배열·객체를 실어 그래프 전체 응답을 키우지 않으려는 것이다. 속성 값은 loader 가 문자열·수만 쓴다.
function provenanceAndProperties(
  sourceDatasetIds: unknown,
  props: unknown,
): Pick<GraphNode, 'sourceDatasetIds' | 'properties'> {
  const out: Pick<GraphNode, 'sourceDatasetIds' | 'properties'> = {};
  if (Array.isArray(sourceDatasetIds) && sourceDatasetIds.length > 0) {
    out.sourceDatasetIds = sourceDatasetIds.map(toJsNumber);
  }
  if (props && typeof props === 'object') {
    const entries = Object.entries(props as Record<string, unknown>)
      .filter(([k, v]) => !RESERVED_NODE_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number' || neo4j.isInt(v)))
      .map(([k, v]) => [k, typeof v === 'string' ? v : toJsNumber(v)] as const);
    if (entries.length > 0) out.properties = Object.fromEntries(entries);
  }
  return out;
}

// readWholeGraph 와 워밍업(warmUpGraphRead)이 공유하는 쿼리 문자열.
// 워밍업이 글자 하나라도 다른 쿼리를 돌리면 Neo4j 쿼리 계획 캐시가 맞지 않아 데우는 의미가 없다.
const GRAPH_NODES_QUERY =
  'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId ' +
  'RETURN n.key AS key, n.type AS type, n.name AS name, ' +
  'size(coalesce(n.sourceChunkIds, [])) AS sourceChunkCount, n.schemaVersion AS schemaVersion, ' +
  'n.ontologyId AS ontologyId, n.sourceDatasetIds AS sourceDatasetIds, ' + safeAliasesCypher('n') + ' AS aliases, properties(n) AS props';
const GRAPH_EDGES_QUERY =
  'MATCH (a:Entity)-[r:REL]->(b:Entity) ' +
  'WHERE a.ontologyId = $ontologyId AND b.ontologyId = $ontologyId ' +
  'RETURN a.key AS subjectKey, r.type AS type, b.key AS objectKey';

// 한 온톨로지의 지식그래프를 1회 읽어 노드/엣지로 반환한다.
// 고립 노드(관계 없는 Entity)도 포함되도록 노드·엣지를 별도 쿼리로 읽는다.
//
// ontologyId 는 필수다. Neo4j 는 전 테넌트가 공유하는 단일 DB 라 RLS 가 없고 노드에 tenantId 도 없다 —
// 스코프 축은 loader 가 스탬프하는 ontologyId 뿐이고, 그 온톨로지가 요청자 테넌트의 것인지는 호출부인
// firehub-api 가 RLS 걸린 ontology 테이블로 검증한다(근거는 OntologyService.getGraph 참고).
// 따라서 이 술어를 빼면 그 검증이 통째로 무의미해진다.
// 읽기 판정(WD-28) → GraphReadableOntologyId(verified-ontology-id.ts) 참고.
export async function readWholeGraph(ontologyId: GraphReadableOntologyId): Promise<WholeGraph> {
  const session = getSession();
  // 적재측이 neo4j.int() 로 INTEGER 를 썼으므로(#308 의 교훈) 조회측도 INTEGER 로 바인딩한다.
  const params = { ontologyId: neo4j.int(ontologyId) };
  try {
    const nodeRes = await session.run(GRAPH_NODES_QUERY, params);
    // 엣지는 양끝이 모두 스코프 안일 때만 — 한쪽만 걸면 남의 노드 key 가 엣지를 타고 노출된다.
    // (엣지 자신의 ontologyId 가 아니라 끝점 기준으로 판정한다: 레거시 엣지엔 그 속성이 없을 수 있고,
    //  프론트가 쓰던 filterGraphByNode 와 같은 규칙이라 화면 의미도 바뀌지 않는다.)
    const edgeRes = await session.run(GRAPH_EDGES_QUERY, params);
    const nodes: GraphNode[] = nodeRes.records.map((r) => {
      const schemaVersion = r.get('schemaVersion');
      const ontologyId = r.get('ontologyId');
      // aliases 는 문자열만 남긴다 — 옛 비리스트 속성은 Cypher 가 빈 리스트로 주지만 JS 에서도 방어한다(WD-1668).
      const aliases = toStringList(r.get('aliases'));
      return {
        key: r.get('key'), type: r.get('type'), name: r.get('name'),
        sourceChunkCount: r.get('sourceChunkCount').toNumber(), // neo4j Integer → JS number
        // 레거시 노드는 속성이 없어 schemaVersion이 null → undefined로 정규화(0/구버전과 구분).
        ...(schemaVersion != null ? { schemaVersion: toJsNumber(schemaVersion) } : {}),
        ...(ontologyId != null ? { ontologyId: toJsNumber(ontologyId) } : {}),
        // aliases 는 있을 때만(sourceDatasetIds 와 같은 꼴) — 노드 수만큼 빈 배열을 싣지 않는다.
        ...(aliases.length > 0 ? { aliases } : {}),
        ...provenanceAndProperties(r.get('sourceDatasetIds'), r.get('props')),
      };
    });
    const edges: GraphEdge[] = edgeRes.records.map((r) => ({
      subjectKey: r.get('subjectKey'), type: r.get('type'), objectKey: r.get('objectKey'),
    }));
    return { nodes, edges };
  } finally {
    await session.close();
  }
}

// WD-1634: 기동 직후 첫 그래프 조회 워밍업. 갓 뜬 Neo4j 는 첫 쿼리(계획 컴파일·연결 수립)가 ≈1초 걸려
// 사용자의 첫 조회가 느렸다. readWholeGraph 와 같은 쿼리를 존재하지 않는 ontologyId(-1)로 돌려 데운다.
// GraphReadableOntologyId 를 만들지 않고 리터럴 -1 만 쓰므로 테넌트 경계를 우회하지 않으며 읽히는 데이터도 없다.
// 실패(Neo4j 미기동·인증 오류)는 기동을 막을 이유가 없어 로그만 남기고 삼킨다.
//
// ai-agent 와 Neo4j 가 함께 재시작되면 ai-agent 가 listen 할 때 Neo4j(Bolt)가 아직 연결을 받지 않는 일이 흔하다 —
// 한 번만 시도하면 그때 실패하고 끝나 첫 사용자 조회가 그대로 느리므로, 정해진 횟수·간격으로 다시 시도한다
// (기본 120회 x 0.5초). 간격이 길면 Neo4j 가 열린 직후 다음 시도 전에 들어온 첫 사용자 조회가 차가운 쿼리를 맞으므로
// (WD-1634 라이브 검증: 2초 간격에서 첫 조회 0.70초) 짧게 둔다 — 연결 거부는 즉시 실패해 시도 비용이 작다. 다시 해도 같은 영구 오류(인증 실패 등)는
// 드라이버의 Neo4jError.isRetriable(연결 불가·세션 만료·일시 오류만 true)로 걸러 바로 포기한다.
//
// 총 시간 상한(WD-1634 리뷰 후속): 호스트에 닿지 않으면(패킷 유실) 연결 거부가 아니라 시도마다 드라이버 연결 timeout(기본 30초)을
// 기다리므로 횟수만으로는 최악 약 1시간을 돈다. 그래서 경과 시간이 maxTotalMs(기본 1분)를 넘으면 다음 시도를 하지 않는다 —
// 최악은 상한 + 시도 하나의 연결 timeout(약 1분 30초)이다. 시도 하나를 중간에 끊지 않는 것은 세션 run 을 취소할 수 없어서다.
// signal: 프로세스 종료(SIGTERM) 때 루프를 멈추는 데 쓴다(index.ts) — 끝나는 중에 새 연결을 열지 않게.
export async function warmUpGraphRead({
  maxRetries = 120,
  retryDelayMs = 500,
  maxTotalMs = 60_000,
  signal,
}: { maxRetries?: number; retryDelayMs?: number; maxTotalMs?: number; signal?: AbortSignal } = {}): Promise<void> {
  const startedAt = Date.now();
  const params = { ontologyId: neo4j.int(-1) };
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) return; // 종료 중이면 조용히 멈춘다(실패가 아니다)
    let session: Session | undefined;
    try {
      session = getSession();
      await session.run(GRAPH_NODES_QUERY, params);
      await session.run(GRAPH_EDGES_QUERY, params);
      console.log(`[graph] 워밍업 완료 ${Date.now() - startedAt}ms`);
      return;
    } catch (err) {
      if (signal?.aborted) return;
      const outOfBudget = attempt >= maxRetries || Date.now() - startedAt >= maxTotalMs;
      if (outOfBudget || !neo4j.Neo4jError.isRetriable(err)) {
        console.warn('[graph] 워밍업 실패(무시):', err instanceof Error ? err.message : String(err));
        return;
      }
    } finally {
      try { await session?.close(); } catch { /* 닫기 실패도 무시 */ }
    }
    // 재시도 간격 대기 — signal 이 중단되면 바로 깨어나(AbortError 는 삼킨다) 다음 바퀴 첫 줄에서 멈춘다.
    await sleep(retryDelayMs, undefined, { signal }).catch(() => {});
  }
}
