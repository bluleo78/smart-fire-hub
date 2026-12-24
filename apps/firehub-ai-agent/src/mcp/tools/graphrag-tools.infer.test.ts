// graphrag_infer_mapping 툴 단위 테스트 — apiClient 모킹 + inferMapping 스텁으로 가드/저장 흐름 검증.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../graphrag/neo4j-client.js', () => ({ bootstrapConstraints: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../graphrag/loader.js', () => ({
  loadGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
  loadTableGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
}));
// inferMapping을 스텁 — LLM 없이 결과를 제어한다. (기본: 엔티티 1개 통과)
const inferMock = vi.fn();
vi.mock('../../graphrag/mapping-inference.js', () => ({ inferMapping: (...a: unknown[]) => inferMock(...a) }));

import { registerGraphragTools } from './graphrag-tools.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const safeTool = (name: string, _d: string, _s: unknown, handler: (a: any) => Promise<any>) => ({ name, handler });
const jsonResult = (data: unknown) => data;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findTool(apiClient: any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools = registerGraphragTools(apiClient, safeTool as any, jsonResult as any) as any[];
  return tools.find((t) => t.name === 'graphrag_infer_mapping')!;
}

const ontologyWire = {
  domain: 'd', schemaVersion: 1,
  entities: [{ type: 'Building', description: '', naming: '', resolution: 'exact', properties: [], id: 10 }],
  relations: [],
};

// api-client.ts 인터셉터가 실제로 던지는 404 에러 형태.
// (#423) 순수 axios AxiosError가 아니라 인터셉터가 감싼 Error + status 프로퍼티이며
// .response는 원본 AxiosError.response를 그대로 보존한다 — 이 shape과 어긋나면
// graphrag_infer_mapping의 404 판별(err.status)이 실제로 통과하는지 테스트가 못 잡는다.
function notFound() {
  return Object.assign(new Error('API 오류 (404): Request failed with status code 404'), {
    status: 404,
    response: { status: 404 },
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function baseClient(overrides: Partial<any> = {}) {
  return {
    getDatasetMapping: vi.fn().mockRejectedValue(notFound()), // 기본: 매핑 없음(404)
    getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 900, ontologyId: 5 }),
    getOntologyById: vi.fn().mockResolvedValue(ontologyWire),
    queryDatasetData: vi.fn().mockResolvedValue({
      columns: [{ columnName: 'c', dataType: 'VARCHAR', isPrimaryKey: false }],
      rows: [{ c: 'A' }], totalPages: 1,
    }),
    saveDatasetMapping: vi.fn().mockResolvedValue(undefined),
    // S3: 적재·추론 도구는 등록 시 withPurpose('share') 클라이언트를 만든다 — 목은 자기 자신을 돌려준다.
    withPurpose: vi.fn(function (this: unknown) {
      return this;
    }),
    ...overrides,
  };
}

describe('graphrag_infer_mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 기본 추론 결과: 엔티티 1개 통과.
    inferMock.mockResolvedValue({
      spec: { entities: [{ entityType: 'Building', nameColumn: 'c', properties: [] }], relations: [] },
      dropped: [], confidences: [],
    });
  });

  it('매핑이 없으면(404) 추론해 draft로 저장한다', async () => {
    const client = baseClient();
    const out = await findTool(client).handler({ datasetId: 900 });
    expect(client.getOntologyById).toHaveBeenCalledWith(5);
    expect(client.saveDatasetMapping).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('draft');
    expect(out.entityCount).toBe(1);
  });

  // S3: 매핑 추론은 표본 행을 LLM 에 실어 공유 저장소(매핑)를 만든다 — 데이터 읽기는 share 클라이언트로만.
  it('표본 행은 withPurpose("share") 클라이언트로 읽는다', async () => {
    const share = baseClient();
    const client = baseClient({
      queryDatasetData: vi.fn().mockRejectedValue(new Error('채팅 클라이언트로 읽음')),
      withPurpose: vi.fn().mockReturnValue(share),
    });
    await findTool(client).handler({ datasetId: 900 });
    expect(client.withPurpose).toHaveBeenCalledWith('share');
    expect(share.queryDatasetData).toHaveBeenCalled();
    expect(client.queryDatasetData).not.toHaveBeenCalled();
    expect(share.saveDatasetMapping).toHaveBeenCalledTimes(1);
  });

  it('draft 매핑이 있으면 덮어쓴다', async () => {
    const client = baseClient({ getDatasetMapping: vi.fn().mockResolvedValue({ status: 'draft', ontologyId: 5, spec: {} }) });
    await findTool(client).handler({ datasetId: 900 });
    expect(client.saveDatasetMapping).toHaveBeenCalledTimes(1);
  });

  it('active 매핑 + force 없음 → 거부(저장 안 함)', async () => {
    const client = baseClient({ getDatasetMapping: vi.fn().mockResolvedValue({ status: 'active', ontologyId: 5, spec: {} }) });
    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toThrow();
    expect(client.saveDatasetMapping).not.toHaveBeenCalled();
  });

  it('active 매핑 + force:true → 덮어쓰고 forcedOverActive 표시', async () => {
    const client = baseClient({ getDatasetMapping: vi.fn().mockResolvedValue({ status: 'active', ontologyId: 5, spec: {} }) });
    const out = await findTool(client).handler({ datasetId: 900, force: true });
    expect(client.saveDatasetMapping).toHaveBeenCalledTimes(1);
    expect(out.forcedOverActive).toBe(true);
  });

  it('온톨로지 미바인딩(ontologyId=null) → 거부', async () => {
    const client = baseClient({ getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 900, ontologyId: null }) });
    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toThrow();
    expect(client.saveDatasetMapping).not.toHaveBeenCalled();
  });

  it('추론 결과가 비면 저장하지 않고 에러', async () => {
    inferMock.mockResolvedValue({ spec: { entities: [], relations: [] }, dropped: [], confidences: [] });
    const client = baseClient();
    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toThrow();
    expect(client.saveDatasetMapping).not.toHaveBeenCalled();
  });

  // WD-1887: 추론하는 동안 남이 매핑을 고치면 덮지 않도록, 추론 전에 읽은 값을 저장의 기준으로 싣는다.
  describe('추론 전에 읽은 매핑을 저장 기준으로 싣는다(WD-1887)', () => {
    // 서버 문자열 그대로(마이크로초 포함) 되돌려야 한다 — Date 로 바꾸면 잘려 늘 409 가 난다.
    const UPDATED_AT = '2026-12-24T01:02:03.123456';
    const mappingOf = (status: string, extra: Record<string, unknown> = { updatedAt: UPDATED_AT }) =>
      vi.fn().mockResolvedValue({ status, ontologyId: 5, spec: {}, ...extra });
    // api-client 인터셉터가 던지는 409 형태 — status + 원본 .response(본문 code).
    const conflict = (code: string) =>
      Object.assign(new Error('API 오류 (409): 서버 문구'), { status: 409, response: { status: 409, data: { code } } });
    const savedBase = (client: ReturnType<typeof baseClient>) => client.saveDatasetMapping.mock.calls[0][2];

    it('매핑이 없었으면(404) expectedAbsent 를 보낸다', async () => {
      const client = baseClient();
      await findTool(client).handler({ datasetId: 900 });
      expect(savedBase(client)).toEqual({ expectedAbsent: true });
    });

    it('draft 매핑의 updatedAt 을 expectedUpdatedAt 으로 그대로 보낸다', async () => {
      const client = baseClient({ getDatasetMapping: mappingOf('draft') });
      await findTool(client).handler({ datasetId: 900 });
      expect(savedBase(client)).toEqual({ expectedUpdatedAt: UPDATED_AT });
    });

    it('active + force 도 expectedUpdatedAt 을 보낸다', async () => {
      const client = baseClient({ getDatasetMapping: mappingOf('active') });
      await findTool(client).handler({ datasetId: 900, force: true });
      expect(savedBase(client)).toEqual({ expectedUpdatedAt: UPDATED_AT });
    });

    it('응답에 updatedAt 이 없으면(옛 서버) 기준을 보내지 않는다', async () => {
      const client = baseClient({ getDatasetMapping: mappingOf('draft', {}) });
      await findTool(client).handler({ datasetId: 900 });
      expect(client.saveDatasetMapping).toHaveBeenCalledTimes(1);
      expect(savedBase(client)).toBeUndefined();
    });

    it('저장이 409 EDIT_CONFLICT 면 덮어써도 되는지 묻고 다시 추론하라고 알린다', async () => {
      const client = baseClient({ saveDatasetMapping: vi.fn().mockRejectedValue(conflict('EDIT_CONFLICT')) });
      await expect(findTool(client).handler({ datasetId: 900 })).rejects.toThrow(
        '추론하는 동안 다른 곳에서 매핑이 변경되어 저장하지 않았습니다. 데이터셋의 「매핑」 탭에서 지금 매핑을 확인하도록 사용자에게 안내하고, 덮어써도 되는지 물은 뒤 다시 추론하세요.',
      );
    });

    it('그 밖의 409 는 원래 오류 그대로 전파한다', async () => {
      const other = conflict('DUPLICATE_NAME');
      const client = baseClient({ saveDatasetMapping: vi.fn().mockRejectedValue(other) });
      await expect(findTool(client).handler({ datasetId: 900 })).rejects.toBe(other);
    });
  });

  it('getDatasetMapping이 404가 아닌 에러면 그대로 전파', async () => {
    const boom = Object.assign(new Error('500'), { status: 500, response: { status: 500 } });
    const client = baseClient({ getDatasetMapping: vi.fn().mockRejectedValue(boom) });
    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toThrow('500');
    expect(client.saveDatasetMapping).not.toHaveBeenCalled();
  });
});
