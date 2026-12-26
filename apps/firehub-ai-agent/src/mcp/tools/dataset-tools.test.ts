import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFireHubMcpServer } from '../firehub-mcp-server.js';
import { FireHubApiClient } from '../api-client.js';

/**
 * FireHubApiClient 모킹 헬퍼.
 * 프로토타입의 모든 메서드를 vi.fn() 으로 대체하여 실제 HTTP 호출 없이
 * MCP 도구가 API 클라이언트에 올바른 인수로 호출되는지 검증할 수 있게 한다.
 */
function createMockClient(): FireHubApiClient {
  const client = Object.create(FireHubApiClient.prototype);
  const methodNames = Object.getOwnPropertyNames(FireHubApiClient.prototype).filter(
    (name) => name !== 'constructor',
  );
  for (const name of methodNames) {
    client[name] = vi.fn().mockResolvedValue({ mocked: true });
  }
  return client as FireHubApiClient;
}

/** 등록된 MCP 도구를 이름으로 찾아 핸들러를 호출한다. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function invokeTool(server: any, toolName: string, args: Record<string, unknown> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const instance = server.instance as any;
  const entry = instance._registeredTools[toolName];
  if (!entry) throw new Error(`Tool ${toolName} not found in registered tools`);
  return entry.handler(args, {});
}

describe('Dataset MCP Tools', () => {
  let client: FireHubApiClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let server: any;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = createMockClient();
    server = createFireHubMcpServer(client);
  });

  describe('delete_dataset', () => {
    it('calls apiClient.deleteDataset with the provided id and includes name/deletedAt (#571)', async () => {
      // #571: rules.md가 삭제 요약에 이름·시각을 반드시 포함하도록 요구하므로,
      // 삭제 전 조회한 이름과 서버 처리 시각(ISO 8601)이 응답에 담겨야 한다.
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-09T04:41:00.000Z'));

      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 42,
        name: '테스트화재신고',
      });
      (client.deleteDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });

      const result = await invokeTool(server, 'delete_dataset', { id: 42 });

      // 올바른 id로 API 클라이언트가 호출되었는지 확인
      expect(client.getDataset).toHaveBeenCalledWith(42);
      expect(client.deleteDataset).toHaveBeenCalledWith(42);
      expect(result.isError).toBeFalsy();

      // 응답은 success + 삭제된 datasetId + datasetName + deletedAt(ISO 8601) 을 포함해야 한다
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed).toEqual({
        success: true,
        datasetId: 42,
        datasetName: '테스트화재신고',
        deletedAt: '2026-09-09T04:41:00.000Z',
        // WD-68: 약한 모델이 ISO 를 직접 변환하다 틀리므로 같은 순간의 KST 표기를 병기한다
        deletedAtKst: '2026-09-09 13:41',
      });

      vi.useRealTimers();
    });

    it('falls back to datasetName: null when the dataset lookup has no name', async () => {
      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 7 });
      (client.deleteDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });

      const result = await invokeTool(server, 'delete_dataset', { id: 7 });

      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.datasetName).toBeNull();
      expect(typeof parsed.deletedAt).toBe('string');
      expect(parsed.deletedAtKst).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    });


    it('returns isError on API failure', async () => {
      (client.deleteDataset as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('API 오류 (404): 데이터셋을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'),
      );

      const result = await invokeTool(server, 'delete_dataset', { id: 999 });

      // safeTool 래퍼가 에러를 isError 응답으로 변환해야 한다
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('데이터셋을 찾을 수 없습니다');
    });
  });

  describe('add_dataset_column', () => {
    it('calls apiClient.addDatasetColumn with column payload extracted from args', async () => {
      const mockResp = {
        id: 99,
        columnName: 'lat',
        displayName: '위도',
        dataType: 'DECIMAL',
        isNullable: true,
        isIndexed: false,
        columnOrder: 5,
        isPrimaryKey: false,
      };
      (client.addDatasetColumn as ReturnType<typeof vi.fn>).mockResolvedValue(mockResp);

      const result = await invokeTool(server, 'add_dataset_column', {
        datasetId: 42,
        columnName: 'lat',
        displayName: '위도',
        dataType: 'DECIMAL',
        isNullable: true,
      });

      // datasetId는 추출되고 나머지는 column payload로 전달된다
      expect(client.addDatasetColumn).toHaveBeenCalledWith(42, {
        columnName: 'lat',
        displayName: '위도',
        dataType: 'DECIMAL',
        isNullable: true,
      });
      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.id).toBe(99);
    });

    it('returns isError on API failure', async () => {
      (client.addDatasetColumn as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('API 오류 (400): Invalid column name'),
      );

      const result = await invokeTool(server, 'add_dataset_column', {
        datasetId: 42,
        columnName: 'Bad Name',
        displayName: 'X',
        dataType: 'TEXT',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Invalid column name');
    });

    it('rejects unsupported dataType at the MCP schema layer before hitting the API (#597)', () => {
      // #597: dataType이 자유 문자열(z.string())이면 MONEY 같은 값도 그대로
      // 백엔드로 전달되어 opaque한 409 DB 제약조건 오류로만 걸러졌다.
      // z.enum으로 강제한 뒤에는 MCP 스키마 레벨에서 즉시 검증 실패해야 한다.
      const entry = (server.instance as { _registeredTools: Record<string, { inputSchema: { safeParse: (v: unknown) => { success: boolean } } }> })
        ._registeredTools['add_dataset_column'];

      const invalid = entry.inputSchema.safeParse({
        datasetId: 42,
        columnName: 'geum_aek',
        displayName: '금액',
        dataType: 'MONEY',
      });
      expect(invalid.success).toBe(false);

      const valid = entry.inputSchema.safeParse({
        datasetId: 42,
        columnName: 'geum_aek',
        displayName: '금액',
        dataType: 'DECIMAL',
      });
      expect(valid.success).toBe(true);
    });
  });

  describe('drop_dataset_column', () => {
    it('calls apiClient.dropDatasetColumn with datasetId and columnId', async () => {
      (client.dropDatasetColumn as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });

      const result = await invokeTool(server, 'drop_dataset_column', {
        datasetId: 42,
        columnId: 99,
      });

      expect(client.dropDatasetColumn).toHaveBeenCalledWith(42, 99);
      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed).toEqual({ success: true });
    });

    it('returns isError on API failure', async () => {
      (client.dropDatasetColumn as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('API 오류 (404): Column not found'),
      );

      const result = await invokeTool(server, 'drop_dataset_column', {
        datasetId: 42,
        columnId: 999,
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Column not found');
    });
  });

  describe('get_dataset_references', () => {
    it('calls apiClient.getDatasetReferences with the provided id', async () => {
      const mockResp = {
        datasetId: 42,
        pipelines: [{ id: 1, name: 'daily_import' }],
        dashboards: [{ id: 2, name: 'ops_overview' }],
        proactiveJobs: [],
        // WD-2081: 저장 쿼리·차트는 볼 수 있는 것만 이름, 나머지는 개수
        savedQueries: [{ id: 5, name: '월별 화재 집계' }],
        hiddenSavedQueryCount: 1,
        charts: [{ id: 6, name: '화재 추이' }],
        hiddenChartCount: 2,
        // #600: DATASET_CHANGE 트리거는 FK가 아니라 config.datasetIds 로만 연결되므로
        // pipelines 참조와 별개로 반드시 응답에 포함되어야 한다.
        triggers: [{ id: 3, name: 'watch_dataset_42', pipelineId: 1, pipelineName: 'daily_import' }],
        totalCount: 8,
        // WD-1819: 함께 지워질 AI 검수 대기 항목 수 — totalCount 에는 더하지 않는 별도 값
        pendingReviewItemCount: 4,
      };
      (client.getDatasetReferences as ReturnType<typeof vi.fn>).mockResolvedValue(mockResp);

      const result = await invokeTool(server, 'get_dataset_references', { id: 42 });

      // 올바른 id로 API 클라이언트가 호출되었는지 확인
      expect(client.getDatasetReferences).toHaveBeenCalledWith(42);
      expect(result.isError).toBeFalsy();

      // 응답은 DatasetReferencesResponse 형태 그대로 반환되어야 한다
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.totalCount).toBe(8);
      expect(parsed.savedQueries[0].name).toBe('월별 화재 집계');
      expect(parsed.hiddenSavedQueryCount).toBe(1);
      expect(parsed.charts[0].name).toBe('화재 추이');
      expect(parsed.hiddenChartCount).toBe(2);
      expect(parsed.pendingReviewItemCount).toBe(4);
      expect(parsed.pipelines[0].name).toBe('daily_import');
      expect(parsed.dashboards[0].name).toBe('ops_overview');
      expect(parsed.triggers[0].name).toBe('watch_dataset_42');
      expect(parsed.triggers[0].pipelineName).toBe('daily_import');
    });

    // WD-1819: 모델이 새 필드를 고지 대상으로 알 수 있게 도구 설명에 이름이 있어야 한다
    it('도구 설명이 pendingReviewItemCount 고지를 안내한다', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entry = (server.instance as any)._registeredTools['get_dataset_references'];
      expect(entry.description).toContain('pendingReviewItemCount');
    });

    // WD-2081: 저장 쿼리·차트도 삭제 전 고지 대상임을 설명에서 알 수 있어야 한다
    it('도구 설명이 저장 쿼리·차트와 볼 수 없는 항목 수 고지를 안내한다', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entry = (server.instance as any)._registeredTools['get_dataset_references'];
      for (const word of ['저장 쿼리', '차트', 'hiddenSavedQueryCount', 'hiddenChartCount']) {
        expect(entry.description).toContain(word);
      }
    });

    it('returns isError on API failure', async () => {
      (client.getDatasetReferences as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('API 오류 (404): 데이터셋을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'),
      );

      const result = await invokeTool(server, 'get_dataset_references', { id: 999 });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('데이터셋을 찾을 수 없습니다');
    });
  });

  describe('get_dataset', () => {
    it('calls apiClient.getDataset with id', async () => {
      const mockData = { id: 1, name: '화재 데이터셋' };
      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue(mockData);
      const result = await invokeTool(server, 'get_dataset', { id: 1 });
      expect(client.getDataset).toHaveBeenCalledWith(1);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.getDataset as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not found'));
      const result = await invokeTool(server, 'get_dataset', { id: 999 });
      expect(result.isError).toBe(true);
    });
  });

  describe('update_dataset', () => {
    /** getDataset 이 돌려주는 현재 상태 — 생략한 칸을 채우는 기준이다(WD-2109). */
    const current = {
      id: 2,
      name: '옛 이름',
      description: '옛 설명',
      category: { id: 7, name: '분류' },
      updatedAt: '2026-12-26T10:00:00.123456',
    };
    const kept = {
      name: '옛 이름',
      description: '옛 설명',
      categoryId: 7,
      expectedUpdatedAt: '2026-12-26T10:00:00.123456',
    };
    const getDataset = () => client.getDataset as ReturnType<typeof vi.fn>;
    const updateDataset = () => client.updateDataset as ReturnType<typeof vi.fn>;

    beforeEach(() => {
      getDataset().mockResolvedValue(current);
    });

    it.each([
      ['이름만', { name: '새 이름' }, { name: '새 이름' }],
      ['설명만', { description: '새 설명' }, { description: '새 설명' }],
      ['카테고리만', { categoryId: 9 }, { categoryId: 9 }],
      ['설명 비우기', { description: '' }, { description: '' }],
      // null 은 생략과 달라 현재 카테고리로 되채우지 않는다
      ['카테고리 비우기', { categoryId: null }, { categoryId: null }],
    ])('%s 보내면 나머지 칸은 현재 값으로 채운다', async (_label, input, changed) => {
      const result = await invokeTool(server, 'update_dataset', { id: 2, ...input });
      expect(result.isError).toBeFalsy();
      expect(getDataset()).toHaveBeenCalledWith(2);
      expect(updateDataset()).toHaveBeenCalledWith(2, { ...kept, ...changed });
    });

    it('설명·카테고리가 없는 데이터셋은 null 을 그대로 보낸다', async () => {
      getDataset().mockResolvedValue({ ...current, description: null, category: null });
      const result = await invokeTool(server, 'update_dataset', { id: 2, name: '새 이름' });
      expect(result.isError).toBeFalsy();
      expect(updateDataset()).toHaveBeenCalledWith(2, {
        ...kept,
        name: '새 이름',
        description: null,
        categoryId: null,
      });
    });

    it('응답에 updatedAt 이 없으면 expectedUpdatedAt 칸 없이 보낸다', async () => {
      getDataset().mockResolvedValue({ ...current, updatedAt: undefined });
      await invokeTool(server, 'update_dataset', { id: 2, name: '새 이름' });
      expect(updateDataset().mock.calls[0][1]).not.toHaveProperty('expectedUpdatedAt');
    });

    it('세 칸을 모두 보내면 조회하지 않고 그대로 보낸다', async () => {
      const data = { name: '새 이름', description: '새 설명', categoryId: 9 };
      const result = await invokeTool(server, 'update_dataset', { id: 2, ...data });
      expect(result.isError).toBeFalsy();
      expect(getDataset()).not.toHaveBeenCalled();
      expect(updateDataset()).toHaveBeenCalledWith(2, data);
    });

    it('입력 스키마가 categoryId 의 null 을 받는다', () => {
      // invokeTool 은 처리기를 바로 불러 스키마를 거치지 않으므로 따로 본다
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const schema = (server.instance as any)._registeredTools.update_dataset.inputSchema;
      expect(schema.safeParse({ id: 2, categoryId: null }).success).toBe(true);
    });

    it('바꿀 칸이 없으면 조회·수정 없이 오류다', async () => {
      const result = await invokeTool(server, 'update_dataset', { id: 2 });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('수정할 내용이 없습니다');
      expect(getDataset()).not.toHaveBeenCalled();
      expect(updateDataset()).not.toHaveBeenCalled();
    });

    it('현재 값 조회에 실패하면 수정하지 않는다', async () => {
      getDataset().mockRejectedValue(new Error('조회 실패'));
      const result = await invokeTool(server, 'update_dataset', { id: 2, name: '새 이름' });
      expect(result.isError).toBe(true);
      expect(updateDataset()).not.toHaveBeenCalled();
    });

    it('조회 응답에 이름이 없으면 수정하지 않는다', async () => {
      getDataset().mockResolvedValue({});
      const result = await invokeTool(server, 'update_dataset', { id: 2, description: '새 설명' });
      expect(result.isError).toBe(true);
      expect(updateDataset()).not.toHaveBeenCalled();
    });

    it('편집 충돌은 다시 조회·확인하라는 안내로 바꾼다', async () => {
      updateDataset().mockRejectedValue(
        Object.assign(new Error('conflict'), {
          status: 409,
          response: { data: { code: 'EDIT_CONFLICT' } },
        }),
      );
      const result = await invokeTool(server, 'update_dataset', { id: 2, name: '새 이름' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('먼저 변경되어 수정하지 않았습니다');
    });

    it('편집 충돌이 아닌 409 는 원래 오류를 그대로 알린다', async () => {
      updateDataset().mockRejectedValue(
        Object.assign(new Error('이미 있는 이름'), {
          status: 409,
          response: { data: { code: 'DUPLICATE' } },
        }),
      );
      const result = await invokeTool(server, 'update_dataset', { id: 2, name: '새 이름' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('이미 있는 이름');
      expect(result.content[0].text).not.toContain('먼저 변경되어');
    });
  });

  describe('list_datasets (디스커버리)', () => {
    it('search·storageType 인자를 apiClient.listDatasets 에 그대로 전달한다', async () => {
      const args = { search: '화재', storageType: 'DOCUMENT', size: 10 };
      const result = await invokeTool(server, 'list_datasets', args);
      expect(client.listDatasets).toHaveBeenCalledWith(args);
      expect(result.isError).toBeFalsy();
    });

    it('storageType/originType 스키마가 정형/비정형 라우팅 값을 허용한다', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entry = (server.instance as any)._registeredTools['list_datasets'];
      const shape = entry.inputSchema.shape as Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
      expect(shape.storageType.safeParse('DOCUMENT').success).toBe(true);
      expect(shape.storageType.safeParse('TABLE').success).toBe(true);
      expect(shape.storageType.safeParse('FILE').success).toBe(true);
      expect(shape.storageType.safeParse('INVALID').success).toBe(false);
      expect(shape.originType.safeParse('SOURCE').success).toBe(true);
      expect(shape.originType.safeParse('DERIVED').success).toBe(true);
      expect(shape.originType.safeParse('INVALID').success).toBe(false);
    });
  });

  describe('search_dataset_rows', () => {
    it('POST 본문을 그대로 넘기고 결과를 JSON 으로 반환한다', async () => {
      const resp = { indexStatus: { status: 'IDLE', indexedRows: 3, totalRows: 3 }, degraded: false, hits: [] };
      (client.searchDatasetRows as ReturnType<typeof vi.fn>).mockResolvedValue(resp);

      const result = await invokeTool(server, 'search_dataset_rows', {
        datasetId: 7,
        query: '배관 누수',
        mode: 'HYBRID',
        filters: [{ column: 'status', op: 'eq', value: '미처리' }],
        limit: 5,
      });

      expect(client.searchDatasetRows).toHaveBeenCalledWith(7, {
        query: '배관 누수',
        mode: 'HYBRID',
        filters: [{ column: 'status', op: 'eq', value: '미처리' }],
        limit: 5,
      });
      expect(JSON.parse(result.content[0].text).indexStatus.status).toBe('IDLE');
    });

    it('잘못된 mode·연산자·limit 은 스키마에서 거부한다', () => {
      const entry = (server.instance as { _registeredTools: Record<string, { inputSchema: { safeParse: (v: unknown) => { success: boolean } } }> })
        ._registeredTools['search_dataset_rows'];
      expect(entry.inputSchema.safeParse({ datasetId: 1, query: 'x', mode: 'FUZZY' }).success).toBe(false);
      expect(entry.inputSchema.safeParse({ datasetId: 1, query: 'x', filters: [{ column: 'a', op: 'like', value: 'x' }] }).success).toBe(false);
      expect(entry.inputSchema.safeParse({ datasetId: 1, query: 'x', limit: 101 }).success).toBe(false);
      expect(entry.inputSchema.safeParse({ datasetId: 1, query: '' }).success).toBe(false);
    });
  });

  describe('get_dataset searchIndex 병합', () => {
    it('TABLE 데이터셋이면 검색 색인 상태를 searchIndex 로 붙인다', async () => {
      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 3, name: 'd', storageType: 'TABLE' });
      (client.getDatasetSearchIndex as ReturnType<typeof vi.fn>).mockResolvedValue({ enabled: true, fields: ['content'], status: 'IDLE' });

      const result = await invokeTool(server, 'get_dataset', { id: 3 });

      expect(client.getDatasetSearchIndex).toHaveBeenCalledWith(3);
      expect(JSON.parse(result.content[0].text).searchIndex).toEqual({ enabled: true, fields: ['content'], status: 'IDLE' });
    });

    it('색인 조회가 실패해도 데이터셋 상세는 반환한다(searchIndex=null)', async () => {
      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 3, name: 'd', storageType: 'TABLE' });
      (client.getDatasetSearchIndex as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('400'));

      const result = await invokeTool(server, 'get_dataset', { id: 3 });

      expect(result.isError).toBeFalsy();
      expect(JSON.parse(result.content[0].text)).toMatchObject({ id: 3, searchIndex: null });
    });

    it.each(['DOCUMENT', 'FILE'])('%s 데이터셋은 색인 조회를 호출하지 않고 searchIndex=null 이다', async (storageType) => {
      // 행 검색은 TABLE 전용이라 다른 저장 방식에 조회하면 매번 400 이 난다 — 아예 부르지 않는다.
      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 4, name: 'doc', storageType });
      (client.getDatasetSearchIndex as ReturnType<typeof vi.fn>).mockClear();

      const result = await invokeTool(server, 'get_dataset', { id: 4 });

      expect(client.getDatasetSearchIndex).not.toHaveBeenCalled();
      expect(JSON.parse(result.content[0].text)).toMatchObject({ id: 4, searchIndex: null });
    });

    it('Tibero 저장소면 TABLE 데이터셋이어도 색인 조회를 호출하지 않고 searchIndex=null 이다', async () => {
      // Tibero 는 행 검색을 지원하지 않아 색인 조회가 매번 422 다 — 실패할 요청을 보내지 않는다(WD-79).
      const tiberoServer = createFireHubMcpServer(client, { dbDialect: 'TIBERO' });
      (client.getDataset as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 5, name: 't', storageType: 'TABLE' });
      (client.getDatasetSearchIndex as ReturnType<typeof vi.fn>).mockClear();

      const result = await invokeTool(tiberoServer, 'get_dataset', { id: 5 });

      expect(client.getDatasetSearchIndex).not.toHaveBeenCalled();
      expect(JSON.parse(result.content[0].text)).toMatchObject({ id: 5, searchIndex: null });
    });
  });

  // --- tool registration ---
  it('dataset tools are registered in the MCP server', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const registeredTools = Object.keys((server.instance as any)._registeredTools);
    expect(registeredTools).toContain('list_datasets');
    expect(registeredTools).toContain('get_dataset');
    expect(registeredTools).toContain('query_dataset_data');
    expect(registeredTools).toContain('create_dataset');
    expect(registeredTools).toContain('update_dataset');
    expect(registeredTools).toContain('delete_dataset');
    expect(registeredTools).toContain('add_dataset_column');
    expect(registeredTools).toContain('drop_dataset_column');
    expect(registeredTools).toContain('get_dataset_references');
    expect(registeredTools).toContain('search_dataset_rows');
  });
});
