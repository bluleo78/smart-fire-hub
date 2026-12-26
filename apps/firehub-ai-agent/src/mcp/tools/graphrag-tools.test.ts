// graphrag_query / graphrag_ingest MCP 도구 단위 테스트.
import { VerifiedOntologyId } from '../../graphrag/verified-ontology-id.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../graphrag/retriever.js', () => ({
  retrieve: vi.fn().mockResolvedValue({
    nodes: [{ key: 'Incident:x', type: 'Incident', name: 'X' }],
    relations: [{ subject: 'X', type: 'CAUSED_BY', object: 'Y' }],
    sourceChunks: [{ chunkId: 1, fileName: 'r.md', content: '...' }],
  }),
}));

// graphrag_ingest 핸들러가 의존하는 모듈들 — best-effort 기록 로직만 검증하려는 목적이므로
// 실제 추출/적재 파이프라인은 스텁하고 ingestDataset 만 결과를 제어한다.
vi.mock('../../graphrag/ingest.js', () => ({ ingestDataset: vi.fn() }));
vi.mock('../../graphrag/property-cleanup.js', () => ({
  removeUnreadProperties: vi.fn(), removeVanishedProperties: vi.fn(),
}));
vi.mock('../../graphrag/ontology-source.js', () => ({
  // ingest 는 이제 바인딩 기반으로 온톨로지를 해소한다(폴백 없음). 이 테스트는 적재 이력 기록만
  // 검증하므로 해소 결과는 최소 형태로 고정한다.
  resolveDatasetOntology: vi.fn().mockResolvedValue({
    ontology: { domain: 'fire', schemaVersion: 1, entities: [], relations: [] },
    ontologyId: 42,
  }),
  // id 기반 해소 — 쓰기·스키마 도구(describe·project_table·infer_mapping)의 소유권 확인 겸 온톨로지 로딩. 판정 없음.
  // apiClient 를 실제와 같은 지점에서 호출한다: 그래야 "api 가 거부하면 Neo4j 를 조회하지 않는다"를
  // 테스트가 apiClient 목만으로 조종할 수 있다. 역직렬화는 생략하고 응답을 그대로 흘린다 —
  // vi.mock 팩토리는 호이스팅돼 모듈 import 를 참조할 수 없고, 이 테스트들이 보는 것은
  // entities/relations 필드뿐이라 형태가 같다.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  resolveOntologyById: vi.fn(async (apiClient: any, ontologyId: number) => ({
    ontology: await apiClient.getOntologyById(ontologyId),
    ontologyId,
  })),
  // 읽기 지점(graphrag_query·structured_query) 전용 해소 — 위와 같고 그래프 읽기 판정(WD-28)을 싣는다.
  // 기본값은 "읽기 가능" — 제한·판정 실패 TC 는 mockResolvedValueOnce 로 'restricted'/'unavailable' 을 넣는다.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  resolveReadableOntologyById: vi.fn(async (apiClient: any, ontologyId: number) => ({
    ontology: await apiClient.getOntologyById(ontologyId),
    ontologyId,
    readable: ontologyId,
  })),
}));
vi.mock('../../graphrag/neo4j-client.js', () => ({ bootstrapConstraints: vi.fn() }));
// 적재 마무리 맞추기(WD-1657)의 Neo4j 쓰기는 스텁 — 이 파일은 배선만 본다.
vi.mock('../../graphrag/entity-type-nodes.js', () => ({
  reconcileIngestedNodes: vi.fn().mockResolvedValue({ deleted: 0, renamed: 0 }),
}));
// 간선 맞추기(WD-1672)도 스텁 — Neo4j 를 건드리지 않고 배선(검증된 온톨로지 id·간선 목록)만 본다.
vi.mock('../../graphrag/relation-reconcile.js', () => ({
  reconcileIngestedEdges: vi.fn().mockResolvedValue({ edgesDeleted: 0, edgesRenamed: 0 }),
}));
vi.mock('../../graphrag/extractor.js', () => ({ extractGraph: vi.fn() }));
vi.mock('../../graphrag/llm-completer.js', () => ({ createCompleter: vi.fn(() => vi.fn()) }));
vi.mock('../../graphrag/loader.js', () => ({ loadGraph: vi.fn() }));
// 문서 적재가 읽는 병합 표(WD-1909) — Neo4j 를 타지 않게 빈 표를 준다.
vi.mock('../../graphrag/merge-redirects.js', async (importActual) => ({
  ...(await importActual<typeof import('../../graphrag/merge-redirects.js')>()),
  loadNamedMergeRedirects: vi.fn(async () => ({ redirects: new Map(), names: new Map() })),
}));

import { retrieve } from '../../graphrag/retriever.js';
import { registerGraphragTools } from './graphrag-tools.js';
import { ingestDataset } from '../../graphrag/ingest.js';
import { removeUnreadProperties, removeVanishedProperties } from '../../graphrag/property-cleanup.js';
import { reconcileIngestedNodes } from '../../graphrag/entity-type-nodes.js';
import { reconcileIngestedEdges } from '../../graphrag/relation-reconcile.js';
import { loadGraph } from '../../graphrag/loader.js';
import { loadNamedMergeRedirects } from '../../graphrag/merge-redirects.js';
import { resolveDatasetOntology, resolveReadableOntologyById } from '../../graphrag/ontology-source.js';
import { createCompleter } from '../../graphrag/llm-completer.js';
import { FireHubApiClient } from '../api-client.js';
import { createFireHubMcpServer } from '../firehub-mcp-server.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';

/**
 * FireHubApiClient 모킹 헬퍼(dataset-tools.test.ts 와 동일한 관례).
 * 프로토타입의 모든 메서드를 vi.fn() 으로 대체하여, 실제 MCP 서버(zod 스키마 검증 포함)를
 * 통해 도구를 호출해도 HTTP 요청 없이 동작하게 한다.
 */
/** S3: 적재·추론 도구는 등록 시 withPurpose('share') 를 부른다 — 평범한 객체 목에 자기 자신을 돌려주는 withPurpose 를 단다. */
function withSelfPurpose(client: FireHubApiClient): void {
  (client as unknown as { withPurpose: () => FireHubApiClient }).withPurpose = () => client;
}

function createMockClient(): FireHubApiClient {
  const client = Object.create(FireHubApiClient.prototype);
  const methodNames = Object.getOwnPropertyNames(FireHubApiClient.prototype).filter(
    (name) => name !== 'constructor',
  );
  for (const name of methodNames) {
    client[name] = vi.fn().mockResolvedValue({ mocked: true });
  }
  // S3: withPurpose 는 Promise 가 아니라 클라이언트를 돌려줘야 한다(GraphRAG 도구가 등록 시 share 클라이언트를 만든다).
  client.withPurpose = vi.fn(() => client);
  return client as FireHubApiClient;
}

// Ruling #30 — opencode 테넌트의 GraphRAG completion 이 tenant provider(baseUrl/apiKey/model)
// 로 가려면 registerGraphragTools 가 credentials 의 model 필드까지 createCompleter 로 넘겨야
// 한다. createCompleter 의 credentials 파라미터 자체에는 model 이 없으므로(순수 자격증명 타입),
// 별도 top-level model 옵션으로 전달돼야 한다 — 빠뜨리면 OpenAICompatCompletionProvider 가
// model: '' 을 보내 상류가 400 을 반환한다.
describe('registerGraphragTools — credentials.model 전달', () => {
  it('credentials.model 을 createCompleter 의 model 옵션으로 넘긴다', () => {
    const apiClient = {} as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    const safeTool = (() => undefined) as unknown as SafeToolFn;
    const jsonResult = (() => ({ content: [] })) as unknown as JsonResultFn;

    registerGraphragTools(apiClient, safeTool, jsonResult, {
      agentType: 'opencode',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-tenant',
      providerId: 'openai',
      model: 'openai/gpt-4o',
    });

    expect(createCompleter).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'openai/gpt-4o' }),
    );
  });

  it('credentials 가 없으면 model 도 undefined 로 넘긴다', () => {
    const apiClient = {} as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    const safeTool = (() => undefined) as unknown as SafeToolFn;
    const jsonResult = (() => ({ content: [] })) as unknown as JsonResultFn;

    registerGraphragTools(apiClient, safeTool, jsonResult);

    expect(createCompleter).toHaveBeenCalledWith(
      expect.objectContaining({ model: undefined }),
    );
  });
});

describe('graphrag_query 도구', () => {
  // retrieve 목은 모듈 레벨이라 테스트 간 호출 기록이 누적된다 — "호출되지 않았다" 단언이
  // 앞 테스트의 호출을 보고 실패한다. 구현(mockResolvedValue)은 clearAllMocks 로 지워지지 않는다.
  beforeEach(() => vi.clearAllMocks());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;

  it('retrieve 결과를 jsonResult로 반환한다', async () => {
    const apiClient = {
      searchDocuments: vi.fn(),
      getOntologyById: vi.fn().mockResolvedValue({ domain: 'd', schemaVersion: 1, entities: [], relations: [] }),
    } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const query = tools.find((t) => t.name === 'graphrag_query');
    const out = await query.handler({ ontologyId: 9, query: '원인?' });
    const payload = JSON.parse(out.content[0].text);
    expect(payload.subgraph.nodes[0].name).toBe('X');
    expect(payload.sourceChunks[0].fileName).toBe('r.md');
    // 스코프 인자가 실제로 retriever 까지 전달돼야 한다 — 도구가 ontologyId 를 받기만 하고
    // 흘려버리면 Cypher 술어가 있어도 전역 조회가 된다.
    expect(vi.mocked(retrieve)).toHaveBeenCalledWith(expect.anything(), 9, '원인?', expect.anything());
  });

  // WD-495: 검색이 꺼진 설치본이면 retriever 가 시드 검색을 건너뛰고 searchDisabled 를 준다 —
  // 빈 서브그래프 대신 안내문을 오류 아닌 결과로 돌려줘 모델이 「찾지 못했다」로 답하거나 재시도하지 않게 한다.
  it('retrieve 가 searchDisabled 를 주면 검색 꺼짐 안내문을 돌려준다', async () => {
    vi.mocked(retrieve).mockResolvedValueOnce({ nodes: [], relations: [], sourceChunks: [], searchDisabled: true });
    const apiClient = {
      searchDocuments: vi.fn(),
      getPlatformDbCapabilities: vi.fn(),
      getOntologyById: vi.fn().mockResolvedValue({ domain: 'd', schemaVersion: 1, entities: [], relations: [] }),
    } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const query = tools.find((t) => t.name === 'graphrag_query');
    const out = await query.handler({ ontologyId: 9, query: '원인?' });
    expect(out.isError).toBeFalsy();
    expect(out.content[0].text).toBe('이 설치본에서는 검색 기능(벡터·키워드)이 꺼져 있어 쓸 수 없습니다.');
  });

  // 소유권 확인은 firehub-api 왕복(RLS)이 전담한다 — Neo4j 에는 RLS 가 없으므로 이 호출이
  // 빠지면 남의 온톨로지 id 를 그대로 받아 그래프를 읽는 IDOR 이 된다. api 가 거부하면(남의 것
  // 또는 없는 것) 그 예외가 그대로 올라가 Neo4j 를 조회조차 하지 않아야 한다.
  it('온톨로지 소유권 확인에 실패하면 그래프를 조회하지 않는다', async () => {
    const apiClient = {
      searchDocuments: vi.fn(),
      getOntologyById: vi.fn().mockRejectedValue(new Error('존재하지 않는 지식 모델입니다: 999')),
    } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const query = tools.find((t) => t.name === 'graphrag_query');

    await expect(query.handler({ ontologyId: 999, query: '원인?' })).rejects.toThrow('존재하지 않는 지식 모델');
    expect(vi.mocked(retrieve)).not.toHaveBeenCalled();
  });

  // WD-28: 출처 데이터셋 중 하나라도 못 보는 사용자에게는 그래프 읽기 자체를 거부한다 — 시드 검색조차 하지 않는다.
  it('읽기 제한 온톨로지면 스펙 문구로 거부하고 그래프를 조회하지 않는다', async () => {
    vi.mocked(resolveReadableOntologyById).mockResolvedValueOnce({
      ontology: { domain: 'd', schemaVersion: 1, entities: [], relations: [] },
      ontologyId: 9,
      readable: 'restricted',
    } as never);
    const apiClient = { searchDocuments: vi.fn(), getOntologyById: vi.fn() } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const query = tools.find((t) => t.name === 'graphrag_query');

    await expect(query.handler({ ontologyId: 9, query: '원인?' })).rejects.toThrow(
      '이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 조회할 수 없습니다.',
    );
    expect(resolveReadableOntologyById).toHaveBeenCalledWith(apiClient, 9);
    expect(vi.mocked(retrieve)).not.toHaveBeenCalled();
    expect(apiClient.searchDocuments).not.toHaveBeenCalled();
  });

  // 판정 조회 자체가 실패하면 읽기는 막되 "권한 없음"이 아니라 재시도 안내로 거부한다.
  it('판정 조회가 실패하면 재시도 안내 문구로 거부하고 그래프를 조회하지 않는다', async () => {
    vi.mocked(resolveReadableOntologyById).mockResolvedValueOnce({
      ontology: { domain: 'd', schemaVersion: 1, entities: [], relations: [] },
      ontologyId: 9,
      readable: 'unavailable',
    } as never);
    const apiClient = { searchDocuments: vi.fn(), getOntologyById: vi.fn() } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const query = tools.find((t) => t.name === 'graphrag_query');

    await expect(query.handler({ ontologyId: 9, query: '원인?' })).rejects.toThrow(
      '지식그래프 열람 권한을 확인하지 못했습니다. 잠시 후 다시 시도하세요.',
    );
    expect(vi.mocked(retrieve)).not.toHaveBeenCalled();
    expect(apiClient.searchDocuments).not.toHaveBeenCalled();
  });
});

describe('graphrag_ingest 도구 — 적재 이력 best-effort 기록', () => {
  // 앞 describe 의 읽기 도구 호출 기록이 남아 있으면 "읽기 해소 미호출" 단언이 오탐한다.
  beforeEach(() => vi.clearAllMocks());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;

  const ontology = { domain: 'd', schemaVersion: 3, entities: [], relations: [] };
  // resolveDatasetOntology 는 RLS 경계를 통과한 id(VerifiedOntologyId)만 돌려준다 —
  // 목도 같은 계약을 지켜야 타입이 맞는다.
  const TEST_ONTOLOGY_ID = 42 as VerifiedOntologyId;

  it('추출 실패가 0건이면 status=SUCCESS 로 recordGraphIngest 를 호출한다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    vi.mocked(ingestDataset).mockResolvedValue({ datasetId: 1, chunks: 10, entities: 20, relations: 15, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 } });
    const recordGraphIngest = vi.fn().mockResolvedValue(undefined);
    const apiClient = { recordGraphIngest } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');
    const out = await ingest.handler({ datasetId: 1 });

    expect(recordGraphIngest).toHaveBeenCalledWith(1, {
      schemaVersionAtIngest: 3, chunkCount: 10, nodeCount: 20, edgeCount: 15,
      extractionFailures: 0, status: 'SUCCESS',
    });
    const payload = JSON.parse(out.content[0].text);
    expect(payload.chunks).toBe(10);
    // 바인딩 해소 경로가 실제로 타는지 못박는다(resolveDatasetOntology 는 미바인딩이면 예외를 던진다 — 폴백 없음).
    expect(payload.ontologyId).toBe(42);
    // 배선이 args.datasetId 에 묶여 있는지(하드코딩된 다른 값이 아닌지) 확인한다.
    expect(resolveDatasetOntology).toHaveBeenCalledWith(apiClient, 1);
    // 적재는 쓰기 경로다 — 그래프 읽기 판정(WD-28)을 하는 읽기 전용 해소를 타면 안 된다(판정 장애가 적재를 막는다).
    expect(resolveReadableOntologyById).not.toHaveBeenCalled();
  });

  it('추출 실패가 있으면 status=PARTIAL 로 recordGraphIngest 를 호출한다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    vi.mocked(ingestDataset).mockResolvedValue({
      datasetId: 1, chunks: 10, entities: 20, relations: 15, extractionFailures: 2, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 },
    });
    const recordGraphIngest = vi.fn().mockResolvedValue(undefined);
    const apiClient = { recordGraphIngest } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');
    await ingest.handler({ datasetId: 1 });

    expect(recordGraphIngest).toHaveBeenCalledWith(1, expect.objectContaining({
      extractionFailures: 2, status: 'PARTIAL',
    }));
  });

  // WD-1657: 마무리 맞추기가 실패하면 그래프가 스키마와 어긋난 채 남을 수 있어 이력을 PARTIAL 로 남긴다.
  it('마무리 맞추기가 실패하면(reconciled.failed) 추출 실패가 없어도 status=PARTIAL 로 기록한다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    vi.mocked(ingestDataset).mockResolvedValue({
      datasetId: 1, chunks: 10, entities: 20, relations: 15, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0, failed: true },
    });
    const recordGraphIngest = vi.fn().mockResolvedValue(undefined);
    const apiClient = { recordGraphIngest } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    await tools.find((t) => t.name === 'graphrag_ingest').handler({ datasetId: 1 });

    expect(recordGraphIngest).toHaveBeenCalledWith(1, expect.objectContaining({ extractionFailures: 0, status: 'PARTIAL' }));
  });

  it('recordGraphIngest 가 실패해도 도구는 jsonResult(summary) 를 정상 반환한다(best-effort)', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    vi.mocked(ingestDataset).mockResolvedValue({ datasetId: 1, chunks: 5, entities: 3, relations: 2, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 } });
    const recordGraphIngest = vi.fn().mockRejectedValue(new Error('api down'));
    const apiClient = { recordGraphIngest } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');

    const out = await ingest.handler({ datasetId: 1 });
    const payload = JSON.parse(out.content[0].text);
    expect(payload.chunks).toBe(5);
    expect(recordGraphIngest).toHaveBeenCalled();
  });
});

describe('graphrag_ingest 도구 — 적재 마무리 맞추기 배선(WD-1657)', () => {
  beforeEach(() => vi.clearAllMocks());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;
  const ontology = { domain: 'd', schemaVersion: 3, entities: [], relations: [] };

  it('반환 JSON 에 reconciled 가 있고, 재조회는 캐시 우회로 하며, 맞추기는 검증된 온톨로지 id 로 부른다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: 42 as VerifiedOntologyId });
    // ingestDataset 은 목이다 — 넘겨받은 reconcile deps 를 실제로 불러 배선을 드러낸다.
    vi.mocked(ingestDataset).mockImplementation(async (deps, datasetId) => {
      const fresh = await deps.reconcile!.refetchOntology();
      const nodes = await deps.reconcile!.reconcile(['1:가'], fresh);
      const edges = await deps.reconcile!.reconcileEdges!([{ subjectKey: '1:가', type: '담당', objectKey: '2:나', relationId: 7 }], fresh);
      return { datasetId, chunks: 1, entities: 1, relations: 0, reconciled: { ...nodes, ...edges } };
    });
    vi.mocked(reconcileIngestedNodes).mockResolvedValueOnce({ deleted: 2, renamed: 1 });
    vi.mocked(reconcileIngestedEdges).mockResolvedValueOnce({ edgesDeleted: 3, edgesRenamed: 4 });
    const recordGraphIngest = vi.fn().mockResolvedValue(undefined);
    const getOntologyById = vi.fn().mockResolvedValue({ domain: 'd', schemaVersion: 4, entities: [], relations: [] });
    const apiClient = { recordGraphIngest, getOntologyById } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const out = await tools.find((t) => t.name === 'graphrag_ingest').handler({ datasetId: 1 });

    expect(getOntologyById).toHaveBeenCalledWith(42, { bypassCache: true });
    // 문서 적재는 진행 알림(onBatch)을 넘기지 않는다.
    expect(reconcileIngestedNodes).toHaveBeenCalledWith(42, ['1:가'], expect.objectContaining({ schemaVersion: 4 }), undefined);
    expect(reconcileIngestedEdges).toHaveBeenCalledWith(
      42, [{ subjectKey: '1:가', type: '담당', objectKey: '2:나', relationId: 7 }], expect.objectContaining({ schemaVersion: 4 }), undefined,
    );
    expect(JSON.parse(out.content[0].text).reconciled).toEqual({ deleted: 2, renamed: 1, edgesDeleted: 3, edgesRenamed: 4 });
  });

  // WD-1912: 추출 도중 속성 이름이 바뀌었을 수 있다 — 처음 읽은 온톨로지로 정정값을 옮기면 되돌리게 된다.
  it('묶음을 적재할 때마다 새로 읽은 온톨로지를 넘기고, 못 읽으면 온톨로지 없이 적재한다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: 42 as VerifiedOntologyId });
    vi.mocked(ingestDataset).mockImplementation(async (deps, datasetId) => {
      for (const chunkId of [1, 2]) {
        await deps.load({ entities: [], relations: [] }, { datasetId, chunkId, datasetChunkIds: [1, 2] }, 3, 42);
      }
      return { datasetId, chunks: 2, entities: 0, relations: 0, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 } };
    });
    const getOntologyById = vi.fn()
      .mockResolvedValueOnce({ domain: 'd', schemaVersion: 4, entities: [], relations: [] })
      .mockRejectedValueOnce(new Error('api down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const apiClient = { getOntologyById, recordGraphIngest: vi.fn().mockResolvedValue(undefined) } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    await tools.find((t) => t.name === 'graphrag_ingest').handler({ datasetId: 1 });

    expect(getOntologyById).toHaveBeenCalledWith(42, { bypassCache: true });
    // 노드에 찍는 버전은 추출에 쓴 온톨로지의 것 그대로다.
    expect(vi.mocked(loadGraph).mock.calls.map((c) => [c[2], c[3], c[4]?.schemaVersion])).toEqual([[3, 42, 4], [3, 42, undefined]]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  // WD-1900: entityName·unit 은 선택 인자라 이 배선에서 빠져도 타입 오류가 나지 않는다 — 인자 전체를 본다.
  it('정규화 실패 속성을 등록할 때 엔티티 이름·단위·속성 id 까지 api 로 넘긴다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: 42 as VerifiedOntologyId });
    vi.mocked(ingestDataset).mockImplementation(async (deps, datasetId) => {
      await deps.recordPropertyReview!(datasetId, 7, '3:창고 화재', 'Incident', '피해액', 'number', '3천', '창고 화재', '만원', 8);
      return { datasetId, chunks: 1, entities: 1, relations: 0, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 } };
    });
    const recordPropertyReview = vi.fn().mockResolvedValue(undefined);
    const apiClient = { recordPropertyReview, recordGraphIngest: vi.fn().mockResolvedValue(undefined) } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    await tools.find((t) => t.name === 'graphrag_ingest').handler({ datasetId: 1 });

    expect(recordPropertyReview).toHaveBeenCalledWith(1, 7, '3:창고 화재', 'Incident', '피해액', 'number', '3천', '창고 화재', '만원', 8);
  });
});

describe('graphrag_ingest 도구 — 적재 실패 시 FAILED 이력(WD-1664)', () => {
  beforeEach(() => vi.clearAllMocks());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;
  const ontology = { domain: 'd', schemaVersion: 3, entities: [], relations: [] };
  const TEST_ONTOLOGY_ID = 42 as VerifiedOntologyId;

  it('적재가 도중에 던지면 쓴 진행분으로 FAILED 이력을 남기고 원래 오류를 다시 던진다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    const err = new Error('neo4j down');
    vi.mocked(ingestDataset).mockImplementationOnce(async (deps) => {
      // 청크 2개를 성공적으로 적재한 뒤 던진다 — 이 2회 load 의 진행분이 이력에 남아야 한다.
      await deps.load({ entities: [{ key: 'a' }, { key: 'b' }], relations: [{ subjectKey: 'a', type: 'R', objectKey: 'b' }] } as never,
        { datasetId: 900, chunkId: 1, datasetChunkIds: [1, 2] }, 3, 42);
      await deps.load({ entities: [{ key: 'a' }], relations: [] } as never, { datasetId: 900, chunkId: 2, datasetChunkIds: [1, 2] }, 3, 42);
      throw err;
    });
    // FAILED 이력은 share 목적 클라이언트로 가야 한다(S3) — 채팅 클라이언트의 기록은 거절해 잘못된 경로를 잡는다.
    const recordGraphIngest = vi.fn().mockResolvedValue(undefined);
    const share = { recordGraphIngest } as unknown as FireHubApiClient;
    const chatRecord = vi.fn().mockRejectedValue(new Error('chat 클라이언트로 기록하면 안 된다'));
    const apiClient = { recordGraphIngest: chatRecord, withPurpose: () => share } as unknown as FireHubApiClient;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');

    await expect(ingest.handler({ datasetId: 1 })).rejects.toBe(err);
    expect(chatRecord).not.toHaveBeenCalled();
    expect(recordGraphIngest).toHaveBeenCalledTimes(1);
    expect(recordGraphIngest).toHaveBeenCalledWith(1, {
      schemaVersionAtIngest: 3, chunkCount: 2, nodeCount: 2, edgeCount: 1,
      extractionFailures: 0, status: 'FAILED',
    });
    // 진행분 집계용 감싸기가 실제 적재(loadGraph)로 위임했는지 확인한다.
    expect(vi.mocked(loadGraph)).toHaveBeenCalledTimes(2);
  });

  it('첫 load 전에 실패하면 0 진행분으로 FAILED 이력을 남긴다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    const err = new Error('청크 조회 실패');
    vi.mocked(ingestDataset).mockRejectedValueOnce(err);
    const recordGraphIngest = vi.fn().mockResolvedValue(undefined);
    const apiClient = { recordGraphIngest } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');

    await expect(ingest.handler({ datasetId: 1 })).rejects.toBe(err);
    expect(recordGraphIngest).toHaveBeenCalledWith(1, {
      schemaVersionAtIngest: 3, chunkCount: 0, nodeCount: 0, edgeCount: 0,
      extractionFailures: 0, status: 'FAILED',
    });
  });

  it('FAILED 이력 기록이 실패해도 원래 적재 오류를 던진다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: TEST_ONTOLOGY_ID });
    const err = new Error('neo4j down');
    vi.mocked(ingestDataset).mockRejectedValueOnce(err);
    const recordGraphIngest = vi.fn().mockRejectedValue(new Error('api down'));
    // 기록 실패 경고는 남되 테스트 출력을 어지럽히지 않게 가로채 확인한다.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const apiClient = { recordGraphIngest } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');

    await expect(ingest.handler({ datasetId: 1 })).rejects.toBe(err);
    expect(recordGraphIngest).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('graphrag_ingest 도구 — share 목적 클라이언트로 읽기(S3, WD-39)', () => {
  beforeEach(() => vi.clearAllMocks());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;
  const ontology = { domain: 'd', schemaVersion: 3, entities: [], relations: [] };

  // §4.3: 적재 결과는 공유 그래프로 간다 — 온톨로지 해소·청크 읽기·임베딩·이력 기록이 share 목적이어야 api 가 SHARE 판정을
  // 더한다. 채팅 클라이언트(withPurpose 미적용)로 되돌리면 SHARE 판정이 빠져 공유 불허 문서가 그래프로 새므로(fail-open),
  // 채팅 쪽 데이터 메서드는 reject 하고 share 목은 별도 객체로 둬 어느 쪽으로 갔는지 구분한다.
  it('온톨로지 해소·청크 읽기·임베딩·이력 기록을 share 클라이언트로만 한다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: 42 as VerifiedOntologyId });
    // ingestDataset 은 목이다 — 넘겨받은 deps 의 읽기 함수를 실제로 불러 배선이 어느 클라이언트를 향하는지 드러낸다.
    vi.mocked(ingestDataset).mockImplementation(async (deps, datasetId) => {
      await deps.listChunks(datasetId);
      await deps.embed(['a']);
      return { datasetId, chunks: 1, entities: 0, relations: 0, reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 } };
    });
    const share = {
      listDocumentChunks: vi.fn().mockResolvedValue([]),
      embed: vi.fn().mockResolvedValue([[0.1]]),
      recordGraphIngest: vi.fn().mockResolvedValue(undefined),
    };
    const chatReject = () => vi.fn().mockRejectedValue(new Error('채팅 클라이언트로 읽으면 안 된다'));
    const chat = {
      listDocumentChunks: chatReject(),
      embed: chatReject(),
      recordGraphIngest: chatReject(),
      withPurpose: vi.fn().mockReturnValue(share),
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(chat as unknown as FireHubApiClient, safeTool, jsonResult);
    const ingest = tools.find((t) => t.name === 'graphrag_ingest');
    const out = await ingest.handler({ datasetId: 7 });

    expect(chat.withPurpose).toHaveBeenCalledWith('share');
    expect(resolveDatasetOntology).toHaveBeenCalledWith(share, 7);
    expect(share.listDocumentChunks).toHaveBeenCalledWith(7);
    expect(share.embed).toHaveBeenCalledWith(['a']);
    expect(share.recordGraphIngest).toHaveBeenCalledWith(7, expect.objectContaining({ status: 'SUCCESS' }));
    expect(JSON.parse(out.content[0].text).chunks).toBe(1);
    expect(chat.listDocumentChunks).not.toHaveBeenCalled();
    expect(chat.embed).not.toHaveBeenCalled();
    expect(chat.recordGraphIngest).not.toHaveBeenCalled();
  });
});

describe('graphrag_describe_ontology / graphrag_structured_query — ontologyId 필수화', () => {
  // 실제 MCP 서버(createFireHubMcpServer)를 통해 등록해야 zod 스키마 검증이 실제로 걸린다.
  // (이 파일 상단의 registerGraphragTools 직접 호출 + safeTool 스텁 조합은 zod 검증을 우회한다 —
  // 검증은 tool()이 아니라 McpServer.validateToolInput 에서 일어나기 때문이다.)
  let client: FireHubApiClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let server: any;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = createMockClient();
    server = createFireHubMcpServer(client);
  });

  it('graphrag_describe_ontology 스키마는 ontologyId 없이는 거부하고 있으면 통과한다', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (server.instance as any)._registeredTools['graphrag_describe_ontology'];
    expect(entry.inputSchema.safeParse({}).success).toBe(false);
    expect(entry.inputSchema.safeParse({ ontologyId: 7 }).success).toBe(true);
  });

  it('graphrag_structured_query 스키마는 ontologyId 없이는 거부하고 있으면 통과한다', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (server.instance as any)._registeredTools['graphrag_structured_query'];
    expect(entry.inputSchema.safeParse({ entityType: 'Incident', filters: [] }).success).toBe(false);
    expect(entry.inputSchema.safeParse({ ontologyId: 7, entityType: 'Incident', filters: [] }).success).toBe(true);
  });

  it('graphrag_describe_ontology 는 지정된 ontologyId 로 조회하고 응답에 source 필드가 없다', async () => {
    const ontology = {
      domain: 'fire', schemaVersion: 2,
      entities: [{ id: 1, type: 'Incident', description: '사건', properties: [] }],
      relations: [],
    };
    (client.getOntologyById as ReturnType<typeof vi.fn>).mockResolvedValue(ontology);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (server.instance as any)._registeredTools['graphrag_describe_ontology'];
    const out = await entry.handler({ ontologyId: 7 }, {});
    const payload = JSON.parse(out.content[0].text);

    expect(client.getOntologyById).toHaveBeenCalledWith(7);
    expect(payload.domain).toBe('fire');
    expect(payload).not.toHaveProperty('source');
  });

  it('graphrag_structured_query 의 "필터 불가" 에러 메시지는 온톨로지 id를 명시하고 "기본 온톨로지"를 언급하지 않는다', async () => {
    const ontology = {
      domain: 'fire', schemaVersion: 2,
      entities: [{ id: 1, type: 'Incident', description: '사건', properties: [] }],
      relations: [],
    };
    (client.getOntologyById as ReturnType<typeof vi.fn>).mockResolvedValue(ontology);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (server.instance as any)._registeredTools['graphrag_structured_query'];
    const out = await entry.handler(
      { ontologyId: 7, entityType: 'Incident', filters: [{ property: '없는속성', operator: 'eq', value: 1 }] },
      {},
    );

    expect(out.isError).toBe(true);
    const message = out.content.map((c: { text: string }) => c.text).join('');
    expect(message).toContain('지식 모델 id=7');
    expect(message).not.toContain('기본 온톨로지');
  });
});

describe('graphrag_ingest 도구 — 사라진 근거 검수 항목 정리 배선(WD-1764)', () => {
  beforeEach(() => vi.clearAllMocks());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;

  it('share 클라이언트로 정리를 부르고, 호출이 실패해도 이력은 SUCCESS 이며 결과에 까닭이 실린다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(resolveDatasetOntology).mockResolvedValue({
      ontology: { domain: 'fire', schemaVersion: 1, entities: [], relations: [] },
      ontologyId: 42 as VerifiedOntologyId,
    });
    // 배선부터 이력까지 보려고 이 테스트만 실제 적재 오케스트레이션을 쓴다(청크 0개라 LLM·Neo4j 를 타지 않는다).
    const actual = await vi.importActual<typeof import('../../graphrag/ingest.js')>('../../graphrag/ingest.js');
    vi.mocked(ingestDataset).mockImplementationOnce(actual.ingestDataset);
    const share = {
      listDocumentChunks: vi.fn().mockResolvedValue([]),
      cleanupLostEvidence: vi.fn().mockRejectedValue(new Error('500')),
      recordGraphIngest: vi.fn().mockResolvedValue(undefined),
      getOntologyById: vi.fn().mockResolvedValue({ domain: 'fire', schemaVersion: 1, entities: [], relations: [] }),
    };
    const apiClient = { withPurpose: () => share } as unknown as FireHubApiClient;
    const tools = registerGraphragTools(apiClient, safeTool, jsonResult) as unknown as Array<{
      name: string; handler: (args: unknown) => Promise<{ content: { text: string }[] }>;
    }>;

    const out = await tools.find((t) => t.name === 'graphrag_ingest')!.handler({ datasetId: 1 });

    expect(share.cleanupLostEvidence).toHaveBeenCalledWith(1, []);
    // 병합 표는 데이터셋에 바인딩된 온톨로지의 것을 읽는다(WD-1909).
    expect(loadNamedMergeRedirects).toHaveBeenCalledWith(42);
    expect(share.recordGraphIngest).toHaveBeenCalledWith(1, expect.objectContaining({ status: 'SUCCESS' }));
    expect(JSON.parse(out.content[0].text).reviewCleanup).toEqual({ removed: 0, skippedReason: '정리 요청에 실패했습니다' });
    warn.mockRestore();
  });
});

// 옛 속성값 정리 배선 (WD-1864).
describe('graphrag_ingest 도구 — 옛 속성값 정리 배선(WD-1864)', () => {
  beforeEach(() => vi.clearAllMocks());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonResult = ((data: any) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })) as unknown as JsonResultFn;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safeTool = ((_n: string, _d: string, _s: any, handler: any) => ({ name: _n, handler })) as unknown as SafeToolFn;
  const ontology = { domain: 'd', schemaVersion: 3, entities: [], relations: [] };

  it('검증된 온톨로지 id 와 요청 데이터셋으로 지우고, 결과에 propertyCleanup.removed 가 나온다', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValue({ ontology, ontologyId: 42 as VerifiedOntologyId });
    vi.mocked(removeUnreadProperties).mockResolvedValue(2);
    vi.mocked(removeVanishedProperties).mockResolvedValue(3);
    const items = [{ entityKey: '1:가', propertyName: '발생일', chunkId: 11, dataType: 'date' as const }];
    // ingestDataset 은 목이다 — 넘겨받은 정리 deps 를 실제로 불러 배선을 드러낸다.
    vi.mocked(ingestDataset).mockImplementation(async (deps, datasetId) => {
      const removed = await deps.propertyCleanup!.removeUnread(items) + await deps.propertyCleanup!.removeVanished([11, 12]);
      return {
        datasetId, chunks: 2, entities: 1, relations: 0, propertyCleanup: { removed },
        reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 },
      };
    });
    const apiClient = { recordGraphIngest: vi.fn().mockResolvedValue(undefined) } as unknown as FireHubApiClient;
    withSelfPurpose(apiClient);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools: any[] = registerGraphragTools(apiClient, safeTool, jsonResult);
    const out = await tools.find((t) => t.name === 'graphrag_ingest').handler({ datasetId: 7 });

    expect(removeUnreadProperties).toHaveBeenCalledWith(42, 7, items);
    expect(removeVanishedProperties).toHaveBeenCalledWith(42, 7, [11, 12]);
    expect(JSON.parse(out.content[0].text).propertyCleanup).toEqual({ removed: 5 });
  });
});
