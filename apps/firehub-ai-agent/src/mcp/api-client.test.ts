import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nock from 'nock';
import { FireHubApiClient, parseProactiveExecutionId } from './api-client.js';
import { EMBED_BATCH_SIZE, EMBED_MAX_TEXT_LENGTH } from './api-client/request-limits.js';
import { INPUT_VALIDATION_FAILED_MARKER } from '../constants.js';

const BASE_URL = 'http://localhost:8080/api/v1';
const TOKEN = 'test-token';
const USER_ID = 42;
const TENANT_ID = 7;

describe('FireHubApiClient', () => {
  let client: FireHubApiClient;

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID, TENANT_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  // --- Header verification ---
  it('should send Authorization and X-On-Behalf-Of headers', async () => {
    const scope = nock(BASE_URL, {
      reqheaders: {
        authorization: `Internal ${TOKEN}`,
        'x-on-behalf-of': String(USER_ID),
        'x-on-behalf-of-tenant': String(TENANT_ID),
      },
    })
      .get('/dataset-categories')
      .reply(200, []);

    await client.listCategories();
    expect(scope.isDone()).toBe(true);
  });

  it('tenantId 를 생략하면 테넌트 헤더를 붙이지 않는다 (단일 멤버십 스크립트용 폴백)', async () => {
    const scriptClient = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
    const scope = nock(BASE_URL, {
      badheaders: ['x-on-behalf-of-tenant'],
    })
      .get('/dataset-categories')
      .reply(200, []);

    await scriptClient.listCategories();
    expect(scope.isDone()).toBe(true);
  });

  // --- Ontology ---
  it('getOntologyById 는 GET /ontology/{id} 로 스키마를 조회한다', async () => {
    const mock = { domain: '화재조사 보고서', entities: [], relations: [] };
    nock(BASE_URL).get('/ontology/7').reply(200, mock);
    const result = await client.getOntologyById(7);
    expect(result.domain).toBe('화재조사 보고서');
  });

  it('getOntologyGraphAccess 는 GET /ontology/{id}/graph-access 를 캐시 없이 매번 묻는다', async () => {
    const scope = nock(BASE_URL)
      .get('/ontology/7/graph-access')
      .reply(200, { graphReadable: true })
      .get('/ontology/7/graph-access')
      .reply(200, { graphReadable: false });
    expect(await client.getOntologyGraphAccess(7)).toEqual({ graphReadable: true });
    // 등급 변경이 바로 반영돼야 한다 — getOntologyById 처럼 캐시하면 30초 늦는다.
    expect(await client.getOntologyGraphAccess(7)).toEqual({ graphReadable: false });
    expect(scope.isDone()).toBe(true);
  });

  it('hasDelegatedUser 는 userId 가 양의 정수일 때만 true 다', () => {
    expect(client.hasDelegatedUser).toBe(true);
    expect(new FireHubApiClient(BASE_URL, TOKEN, Number.NaN, TENANT_ID).hasDelegatedUser).toBe(false);
    expect(new FireHubApiClient(BASE_URL, TOKEN, 0, TENANT_ID).hasDelegatedUser).toBe(false);
  });

  it('recordGraphIngest 는 이력 POST 를 보낸다', async () => {
    const scope = nock(BASE_URL).post('/datasets/42/graph-ingests', (body) =>
      body.schemaVersionAtIngest === 1 && body.status === 'SUCCESS' && body.nodeCount === 20).reply(201, { id: 7 });
    await client.recordGraphIngest(42, { schemaVersionAtIngest: 1, chunkCount: 10, nodeCount: 20, edgeCount: 15, extractionFailures: 0, status: 'SUCCESS' });
    expect(scope.isDone()).toBe(true);
  });

  // --- 임베딩 위임 ---
  it('embed 는 POST /admin/embedding/embed 로 위임하고 embeddings 배열만 반환한다', async () => {
    const scope = nock(BASE_URL)
      .post('/admin/embedding/embed', (body) =>
        Array.isArray(body.texts) && body.texts[0] === '스프링클러' && body.texts[1] === '스프링클러 설비')
      .reply(200, {
        model: 'bge-m3',
        dimension: 1024,
        embeddings: [[1, 0, 0], [0.9, 0.1, 0]],
      });

    const vectors = await client.embed(['스프링클러', '스프링클러 설비']);
    expect(vectors).toEqual([[1, 0, 0], [0.9, 0.1, 0]]);
    expect(scope.isDone()).toBe(true);
  });

  it('embed 는 EMBED_BATCH_SIZE(256)씩 나눠 순서대로 호출하고 결과를 입력 순서대로 이어 붙인다 (WD-600)', async () => {
    // 600개 → 256·256·88 세 번. 각 벡터는 [원래 인덱스] 로 만들어 순서 보존을 검증한다.
    const texts = Array.from({ length: 600 }, (_, i) => `e${i}`);
    const seenSizes: number[] = [];
    const scope = nock(BASE_URL)
      .post('/admin/embedding/embed')
      .times(3)
      .reply(200, (_uri, body) => {
        const batch = (body as { texts: string[] }).texts;
        seenSizes.push(batch.length);
        return {
          model: 'bge-m3',
          dimension: 1,
          embeddings: batch.map((t) => [Number(t.slice(1))]),
        };
      });

    const vectors = await client.embed(texts);
    expect(seenSizes).toEqual([256, 256, 88]);
    expect(vectors).toHaveLength(600);
    expect(vectors.map((v) => v[0])).toEqual(texts.map((_, i) => i));
    expect(scope.isDone()).toBe(true);
  });

  it('embed 는 정확히 256개면 한 번만 호출한다 (WD-600 경계값)', async () => {
    const texts = Array.from({ length: EMBED_BATCH_SIZE }, (_, i) => `e${i}`);
    const scope = nock(BASE_URL)
      .post('/admin/embedding/embed', (body) => body.texts.length === EMBED_BATCH_SIZE)
      .reply(200, { model: 'm', dimension: 1, embeddings: texts.map(() => [0]) });

    const vectors = await client.embed(texts);
    expect(vectors).toHaveLength(EMBED_BATCH_SIZE);
    expect(scope.isDone()).toBe(true);
  });

  it('embed 는 빈 입력이면 api 를 호출하지 않고 빈 배열을 돌려준다', async () => {
    // 인터셉터를 걸어 두고 소비되지 않았음을 확인한다 — 호출이 나갔다면 isDone() 이 true 가 된다.
    const scope = nock(BASE_URL).post('/admin/embedding/embed').reply(200, { embeddings: [] });
    await expect(client.embed([])).resolves.toEqual([]);
    expect(scope.isDone()).toBe(false);
  });

  it('embed 는 중간 배치가 실패하면 부분 결과 없이 예외를 던지고 이후 배치를 보내지 않는다 (WD-600)', async () => {
    const texts = Array.from({ length: 600 }, (_, i) => `e${i}`);
    const first = nock(BASE_URL)
      .post('/admin/embedding/embed')
      .reply(200, { model: 'm', dimension: 1, embeddings: Array.from({ length: 256 }, () => [0]) });
    const second = nock(BASE_URL)
      .post('/admin/embedding/embed')
      .reply(400, { status: 400, message: '입력값이 올바르지 않습니다.' });
    const third = nock(BASE_URL).post('/admin/embedding/embed').reply(200, { embeddings: [] });

    await expect(client.embed(texts)).rejects.toBeTruthy();
    expect(first.isDone()).toBe(true);
    expect(second.isDone()).toBe(true);
    expect(third.isDone()).toBe(false);
  });

  it('embed 는 2,000자를 넘는 항목을 api 항목 상한으로 잘라 보내고 순서·개수를 유지한다 (WD-600)', async () => {
    // 긴 엔티티 이름 하나 때문에 graphrag_ingest 전체가 400 으로 실패하지 않게 한다.
    const texts = ['짧음', 'x'.repeat(2500), '끝'];
    const scope = nock(BASE_URL)
      .post('/admin/embedding/embed', (body) =>
        body.texts.length === 3 &&
        body.texts[0] === '짧음' &&
        body.texts[1] === 'x'.repeat(EMBED_MAX_TEXT_LENGTH) &&
        body.texts[2] === '끝')
      .reply(200, { model: 'm', dimension: 1, embeddings: [[1], [2], [3]] });

    await expect(client.embed(texts)).resolves.toEqual([[1], [2], [3]]);
    expect(scope.isDone()).toBe(true);
  });

  it('embed 는 배치 응답 벡터 수가 요청과 다르면 예외를 던진다 (WD-600)', async () => {
    // 벡터를 밀어 맞추면 엉뚱한 이름끼리 병합된다 — 명확히 실패시킨다.
    nock(BASE_URL)
      .post('/admin/embedding/embed')
      .reply(200, { model: 'm', dimension: 1, embeddings: [[1]] });

    await expect(client.embed(['a', 'b'])).rejects.toThrow(/임베딩 응답 개수가 요청과 다릅니다\(요청 2개, 응답 1개/);
  });

  // --- Categories ---
  it('should list categories via GET /dataset-categories', async () => {
    const mockData = [{ id: 1, name: 'Cat1' }];
    nock(BASE_URL).get('/dataset-categories').reply(200, mockData);

    const result = await client.listCategories();
    expect(result).toEqual(mockData);
  });

  // --- Datasets ---
  it('should create dataset via POST /datasets', async () => {
    const body = {
      name: 'Test Dataset',
      tableName: 'test_table',
      columns: [{ columnName: 'col1', displayName: 'Col 1', dataType: 'TEXT' }],
    };
    const mockResp = { id: 1, ...body };

    nock(BASE_URL)
      .post('/datasets', (reqBody: Record<string, unknown>) => {
        return reqBody.name === body.name && reqBody.tableName === body.tableName;
      })
      .reply(201, mockResp);

    const result = await client.createDataset(body);
    expect(result).toEqual(mockResp);
  });

  // --- Pipelines ---
  it('should create pipeline via POST /pipelines', async () => {
    const body = {
      name: 'Test Pipeline',
      steps: [{ name: 'step1', scriptType: 'SQL', scriptContent: 'SELECT 1' }],
    };
    const mockResp = { id: 1, ...body };

    nock(BASE_URL)
      .post('/pipelines', (reqBody: Record<string, unknown>) => reqBody.name === body.name)
      .reply(201, mockResp);

    const result = await client.createPipeline(body);
    expect(result).toEqual(mockResp);
  });

  it('should update pipeline via PUT /pipelines/:id', async () => {
    nock(BASE_URL)
      .put('/pipelines/5', (reqBody: Record<string, unknown>) => reqBody.name === 'Updated')
      .reply(200);

    const result = await client.updatePipeline(5, { name: 'Updated' });
    expect(result).toEqual({ success: true });
  });

  it('should delete pipeline via DELETE /pipelines/:id', async () => {
    nock(BASE_URL).delete('/pipelines/3').reply(204);

    const result = await client.deletePipeline(3);
    expect(result).toEqual({ success: true });
  });

  // --- Dataset deletion ---
  describe('deleteDataset', () => {
    it('calls DELETE /datasets/:id', async () => {
      nock(BASE_URL).delete('/datasets/42').reply(204);

      const result = await client.deleteDataset(42);
      expect(result).toEqual({ success: true });
    });
  });

  // --- Dataset column add/drop ---
  describe('addDatasetColumn / dropDatasetColumn', () => {
    it('POSTs /datasets/:id/columns', async () => {
      nock(BASE_URL)
        .post('/datasets/42/columns')
        .reply(201, {
          id: 99,
          columnName: 'lat',
          displayName: '위도',
          dataType: 'DECIMAL',
          isNullable: true,
          isIndexed: false,
          columnOrder: 5,
          isPrimaryKey: false,
        });
      const result = await client.addDatasetColumn(42, {
        columnName: 'lat',
        displayName: '위도',
        dataType: 'DECIMAL',
        isNullable: true,
      });
      expect(result.id).toBe(99);
      expect(result.columnName).toBe('lat');
    });

    it('DELETEs /datasets/:id/columns/:columnId', async () => {
      nock(BASE_URL).delete('/datasets/42/columns/99').reply(204);
      await expect(client.dropDatasetColumn(42, 99)).resolves.toEqual({ success: true });
    });
  });

  // --- Dataset references ---
  describe('getDatasetReferences', () => {
    it('getDatasetReferences calls GET /datasets/{id}/references', async () => {
      nock(BASE_URL)
        .get('/datasets/42/references')
        .reply(200, {
          datasetId: 42,
          pipelines: [{ id: 1, name: 'daily_import' }],
          dashboards: [],
          proactiveJobs: [],
          totalCount: 1,
        });

      const result = await client.getDatasetReferences(42);
      expect(result.totalCount).toBe(1);
      expect(result.pipelines[0].name).toBe('daily_import');
    });
  });

  // --- Triggers ---
  it('should create trigger via POST /pipelines/:id/triggers', async () => {
    const body = {
      name: 'Daily Run',
      triggerType: 'SCHEDULE',
      config: { cronExpression: '0 0 9 * * ?' },
    };
    const mockResp = { id: 10, ...body };

    nock(BASE_URL)
      .post(
        '/pipelines/1/triggers',
        (reqBody: Record<string, unknown>) => reqBody.name === body.name,
      )
      .reply(201, mockResp);

    const result = await client.createTrigger(1, body);
    expect(result).toEqual(mockResp);
  });

  // --- API Connections ---
  it('should create API connection via POST /api-connections', async () => {
    const body = {
      name: 'Test API',
      authType: 'BEARER',
      authConfig: { token: 'abc123' },
      baseUrl: 'https://api.test.com',
    };
    const mockResp = { id: 1, ...body };

    nock(BASE_URL)
      .post('/api-connections', (reqBody: Record<string, unknown>) => reqBody.name === body.name)
      .reply(201, mockResp);

    const result = await client.createApiConnection(body);
    expect(result).toEqual(mockResp);
  });

  it('should delete API connection via DELETE /api-connections/:id', async () => {
    nock(BASE_URL).delete('/api-connections/7').reply(204);

    const result = await client.deleteApiConnection(7);
    expect(result).toEqual({ success: true });
  });

  it('should create API connection with baseUrl and healthCheckPath', async () => {
    const body = {
      name: 'Make.com API',
      authType: 'BEARER',
      authConfig: { token: 'tok123' },
      baseUrl: 'https://api.make.com/v2',
      healthCheckPath: '/health',
    };
    const mockResp = { id: 2, ...body };

    nock(BASE_URL)
      .post('/api-connections', (reqBody: Record<string, unknown>) =>
        reqBody.baseUrl === body.baseUrl && reqBody.healthCheckPath === body.healthCheckPath,
      )
      .reply(201, mockResp);

    const result = await client.createApiConnection(body);
    expect(result).toEqual(mockResp);
  });

  // --- testApiConnection ---
  it('should test API connection via POST /api-connections/:id/test', async () => {
    const mockResp = { ok: true, status: 200, latencyMs: 142, errorMessage: null };

    nock(BASE_URL).post('/api-connections/3/test').reply(200, mockResp);

    const result = await client.testApiConnection(3);
    expect(result).toEqual(mockResp);
  });

  it('should handle DOWN status in testApiConnection', async () => {
    const mockResp = { ok: false, status: 401, latencyMs: 50, errorMessage: 'Unauthorized' };

    nock(BASE_URL).post('/api-connections/5/test').reply(200, mockResp);

    const result = await client.testApiConnection(5);
    expect(result.ok).toBe(false);
    expect(result.errorMessage).toBe('Unauthorized');
  });

  // --- listSelectableConnections ---
  it('should list selectable connections via GET /api-connections/selectable', async () => {
    const mockResp = [
      { id: 1, name: 'Make.com API', authType: 'BEARER', baseUrl: 'https://api.make.com/v2' },
      { id: 2, name: '공공데이터포털', authType: 'API_KEY', baseUrl: 'https://api.odcloud.kr/api' },
    ];

    nock(BASE_URL).get('/api-connections/selectable').reply(200, mockResp);

    const result = await client.listSelectableConnections();
    expect(result).toEqual(mockResp);
    expect(result[0].baseUrl).toBe('https://api.make.com/v2');
  });

  // --- Preview API Call ---
  it('should preview API call via POST /pipelines/api-call/preview', async () => {
    const body = {
      customUrl: 'https://api.example.com/data',
      method: 'GET',
      dataPath: '$.items',
    };
    const mockResp = { preview: [{ name: 'item1' }] };

    nock(BASE_URL)
      .post('/pipelines/api-call/preview', {
        url: 'https://api.example.com/data',
        method: 'GET',
        dataPath: '$.items',
      })
      .reply(200, mockResp);

    const result = await client.previewApiCall(body);
    expect(result).toEqual(mockResp);
  });

  // --- Error handling ---
  it('should throw Error on 4xx/5xx responses', async () => {
    nock(BASE_URL).get('/dataset-categories').reply(404, { message: 'Not found' });

    await expect(client.listCategories()).rejects.toThrow('API 오류 (404)');
  });

  // --- executeQuery ---
  it('should execute SQL query via POST /datasets/:id/query', async () => {
    const mockResp = { columns: ['id'], rows: [[1]], rowCount: 1 };
    nock(BASE_URL)
      .post(
        '/datasets/1/query',
        (body: Record<string, unknown>) =>
          body.sql === 'SELECT * FROM data."test"' && body.maxRows === 100,
      )
      .reply(200, mockResp);

    const result = await client.executeQuery(1, 'SELECT * FROM data."test"', 100);
    expect(result).toEqual(mockResp);
  });

  // --- addRowsBatch ---
  it('should add rows batch via POST /datasets/:id/data/rows/batch', async () => {
    const rows = [{ name: 'a' }, { name: 'b' }];
    const mockResp = { insertedCount: 2 };
    nock(BASE_URL)
      .post(
        '/datasets/1/data/rows/batch',
        (body: Record<string, unknown>) => Array.isArray(body.rows) && body.rows.length === 2,
      )
      .reply(201, mockResp);

    const result = await client.addRowsBatch(1, rows);
    expect(result).toEqual(mockResp);
  });

  // --- replaceDatasetData ---
  it('should replace dataset data via POST /datasets/:id/data/replace', async () => {
    const rows = [{ col1: 'val1' }];
    const mockResp = { insertedCount: 1 };
    nock(BASE_URL)
      .post(
        '/datasets/1/data/replace',
        (body: Record<string, unknown>) => Array.isArray(body.rows) && body.rows.length === 1,
      )
      .reply(201, mockResp);

    const result = await client.replaceDatasetData(1, rows);
    expect(result).toEqual(mockResp);
  });

  // --- truncateDataset ---
  it('should truncate dataset via POST /datasets/:id/data/truncate', async () => {
    const mockResp = { deletedCount: 50 };
    nock(BASE_URL).post('/datasets/1/data/truncate').reply(200, mockResp);

    const result = await client.truncateDataset(1);
    expect(result).toEqual(mockResp);
  });

  // --- Data import (multipart) ---
  describe('data import multipart endpoints', () => {
    // 공통: fileId -> /files/{id} 정보 + /files/{id}/content 다운로드 모킹
    function mockFileDownload(fileId: number, originalName: string, content = 'a,b\n1,2') {
      nock(BASE_URL)
        .get(`/files/${fileId}`)
        .reply(200, {
          id: fileId,
          originalName,
          mimeType: 'text/csv',
          fileSize: content.length,
          fileCategory: 'CSV',
        });
      nock(BASE_URL).get(`/files/${fileId}/content`).reply(200, Buffer.from(content));
    }

    it('previewImport POSTs multipart to /datasets/:id/imports/preview', async () => {
      mockFileDownload(11, 'sales.csv');

      const mockResp = {
        fileHeaders: ['a', 'b'],
        sampleRows: [{ a: '1', b: '2' }],
        suggestedMappings: [
          { fileColumn: 'a', datasetColumn: 'a', matchType: 'EXACT', confidence: 1.0 },
        ],
        totalRows: 1,
      };
      nock(BASE_URL)
        .post('/datasets/7/imports/preview', (body) => {
          // multipart body 는 문자열로 들어오며, file 파트와 원본 파일명이 포함되어야 한다
          return typeof body === 'string' && body.includes('name="file"') && body.includes('sales.csv');
        })
        .reply(200, mockResp);

      const result = await client.previewImport(7, 11, { delimiter: ',', hasHeader: true });
      expect(result).toEqual(mockResp);
    });

    // WD-253: 엑셀 시트 선택 — sheetName 이 있으면 multipart 필드로 보내고, 없거나 빈 값이면 아예 보내지 않는다
    // (보내지 않아야 백엔드가 첫 번째 보이는 시트를 기본으로 고른다).
    it('previewImport sends sheetName form field when given (WD-253)', async () => {
      mockFileDownload(21, 'book.xlsx');
      const mockResp = {
        fileHeaders: ['a'],
        sampleRows: [],
        suggestedMappings: [],
        totalRows: 0,
        sheetName: 'Sheet2',
        sheets: [
          { name: 'Sheet1', hidden: true },
          { name: 'Sheet2', hidden: false },
        ],
      };
      let captured = '';
      nock(BASE_URL)
        .post('/datasets/7/imports/preview', (body) => {
          captured = typeof body === 'string' ? body : '';
          return true;
        })
        .reply(200, mockResp);

      const result = await client.previewImport(7, 21, { sheetName: 'Sheet2' });
      expect(captured).toMatch(/name="sheetName"\r\n\r\nSheet2\r\n/);
      expect(result.sheetName).toBe('Sheet2');
      expect(result.sheets).toEqual(mockResp.sheets);
    });

    it.each([
      ['omitted', undefined],
      ['empty', ''],
      ['blank', '   '],
    ])('previewImport does not send sheetName when %s (WD-253)', async (_label, sheetName) => {
      mockFileDownload(22, 'book.xlsx');
      let captured = '';
      nock(BASE_URL)
        .post('/datasets/7/imports/preview', (body) => {
          captured = typeof body === 'string' ? body : '';
          return true;
        })
        .reply(200, { fileHeaders: [], sampleRows: [], suggestedMappings: [], totalRows: 0 });

      await client.previewImport(
        7,
        22,
        sheetName === undefined ? { hasHeader: true } : { sheetName },
      );
      expect(captured).toContain('name="file"');
      expect(captured).not.toContain('name="sheetName"');
    });

    it('validateImport and startImport also send sheetName (WD-253)', async () => {
      mockFileDownload(23, 'book.xlsx');
      mockFileDownload(23, 'book.xlsx');
      const bodies: string[] = [];
      const capture = (body: unknown) => {
        bodies.push(typeof body === 'string' ? body : '');
        return true;
      };
      nock(BASE_URL)
        .post('/datasets/7/imports/validate', capture)
        .reply(200, { totalRows: 1, validRows: 1, errorRows: 0, errors: [] });
      nock(BASE_URL)
        .post('/datasets/7/imports', capture)
        .reply(201, { jobId: 'job-x', status: 'PENDING' });

      const mappings = [{ fileColumn: 'a', datasetColumn: 'col_a' }];
      await client.validateImport(7, 23, mappings, { sheetName: 'Sheet2' });
      await client.startImport(7, 23, { mappings, parseOptions: { sheetName: 'Sheet2' } });
      expect(bodies).toHaveLength(2);
      for (const b of bodies) expect(b).toMatch(/name="sheetName"\r\n\r\nSheet2\r\n/);
    });

    it('validateImport POSTs multipart with mappings JSON to /datasets/:id/imports/validate', async () => {
      mockFileDownload(12, 'data.csv');

      const mockResp = { totalRows: 3, validRows: 2, errorRows: 1, errors: [] };
      nock(BASE_URL)
        .post('/datasets/7/imports/validate', (body) => {
          return (
            typeof body === 'string' &&
            body.includes('name="mappings"') &&
            body.includes('fileColumn') &&
            body.includes('datasetColumn')
          );
        })
        .reply(200, mockResp);

      const result = await client.validateImport(7, 12, [
        { fileColumn: 'a', datasetColumn: 'col_a' },
      ]);
      expect(result).toEqual(mockResp);
    });

    it('startImport POSTs multipart with importMode to /datasets/:id/imports', async () => {
      mockFileDownload(13, 'load.csv');

      const mockResp = { jobId: 'job-abc', status: 'QUEUED' };
      nock(BASE_URL)
        .post('/datasets/7/imports', (body) => {
          return (
            typeof body === 'string' &&
            body.includes('name="importMode"') &&
            body.includes('REPLACE')
          );
        })
        .reply(201, mockResp);

      const result = await client.startImport(7, 13, {
        mappings: [{ fileColumn: 'a', datasetColumn: 'col_a' }],
        importMode: 'REPLACE',
      });
      expect(result).toEqual(mockResp);
    });

    it('getImportJobStatus calls GET /jobs/:jobId/status (WD-254)', async () => {
      const mockResp = {
        jobId: 'be5b2a44-ad66-4bfc-b8cd-ff06cf8c67e7',
        jobType: 'IMPORT',
        stage: 'COMPLETED',
        progress: 100,
        message: 'Completed',
        metadata: { totalRows: 3, successRows: 3, errorRows: 0 },
        errorMessage: null,
        createdAt: '2026-10-25T07:12:38',
        updatedAt: '2026-10-25T07:12:39',
        userId: 3,
      };
      nock(BASE_URL).get('/jobs/be5b2a44-ad66-4bfc-b8cd-ff06cf8c67e7/status').reply(200, mockResp);

      const result = await client.getImportJobStatus('be5b2a44-ad66-4bfc-b8cd-ff06cf8c67e7');
      expect(result).toEqual(mockResp);
    });

    it('getImportStatus calls GET /datasets/:id/imports/:importId', async () => {
      const mockResp = {
        id: 99,
        datasetId: 7,
        fileName: 'load.csv',
        fileSize: 1024,
        fileType: 'CSV',
        status: 'SUCCESS',
        totalRows: 10,
        successRows: 10,
        errorRows: 0,
        errorDetails: null,
        errorMessage: null,
        importedBy: 'alice',
        startedAt: '2026-04-11T10:00:00',
        completedAt: '2026-04-11T10:00:05',
        createdAt: '2026-04-11T10:00:00',
      };
      nock(BASE_URL).get('/datasets/7/imports/99').reply(200, mockResp);

      const result = await client.getImportStatus(7, 99);
      expect(result).toEqual(mockResp);
    });
  });

  // --- Session permissions (Task 9) ---
  describe('getSessionPermissions', () => {
    it('should GET /auth/me/permissions with Internal auth headers and return codes', async () => {
      const codes = ['dataset:read', 'dataset:delete'];
      const scope = nock(BASE_URL, {
        reqheaders: {
          authorization: `Internal ${TOKEN}`,
          'x-on-behalf-of': String(USER_ID),
        },
      })
        .get('/auth/me/permissions')
        .reply(200, codes);

      const result = await client.getSessionPermissions();
      expect(result).toEqual(codes);
      expect(scope.isDone()).toBe(true);
    });

    it('should propagate error on 500 so caller can fail-closed to []', async () => {
      nock(BASE_URL).get('/auth/me/permissions').reply(500, { message: 'boom' });

      await expect(client.getSessionPermissions()).rejects.toThrow(/API 오류 \(500\)/);
    });

    it('timeoutMs 를 넘기면 응답이 늦을 때 요청을 끊고 reject 한다 (WD-63)', async () => {
      nock(BASE_URL).get('/auth/me/permissions').delay(500).reply(200, ['dataset:read']);

      await expect(client.getSessionPermissions(50)).rejects.toThrow();
    });
  });

  // --- FILE(오브젝트) 데이터셋 ---
  describe('FILE object dataset endpoints', () => {
    // 서버 목록 기본이 폴더 모드(WD-761)라, 에이전트는 recursive=true 로 데이터셋 전체 평면 목록을 받아야 한다.
    it('listDatasetObjects: GET /datasets/{id}/objects 를 token·size·recursive 쿼리와 함께 호출한다', async () => {
      const mockResp = {
        objects: [{ key: 'pfx/a.csv', name: 'a.csv', size: 12, lastModified: '2026-07-01T00:00:00Z' }],
        nextToken: 'pfx/a.csv',
        hasMore: true,
      };
      const scope = nock(BASE_URL)
        .get('/datasets/7/objects')
        .query({ token: 'tok', size: '100', recursive: 'true' })
        .reply(200, mockResp);

      const result = await client.listDatasetObjects(7, 'tok', 100);
      expect(result).toEqual(mockResp);
      expect(scope.isDone()).toBe(true);
    });

    it('listDatasetObjects: 인자 생략 시 recursive=true 만 넘긴다', async () => {
      // query 가 정확히 일치해야 nock 이 응답한다 — recursive 가 빠지면(폴더 모드 회귀) 매칭되지 않아 실패한다.
      const scope = nock(BASE_URL)
        .get('/datasets/7/objects')
        .query({ recursive: 'true' })
        .reply(200, { objects: [], nextToken: null, hasMore: false });

      await client.listDatasetObjects(7);
      expect(scope.isDone()).toBe(true);
    });

    it('getDatasetObjectUrl: GET /datasets/{id}/objects/url 를 key 쿼리와 함께 호출한다', async () => {
      const mockResp = { url: 'https://minio.example/firehub-files/pfx/a.csv?sig=x', expiresInSeconds: 300 };
      const scope = nock(BASE_URL)
        .get('/datasets/7/objects/url')
        .query({ key: 'pfx/a.csv' })
        .reply(200, mockResp);

      const result = await client.getDatasetObjectUrl(7, 'pfx/a.csv');
      expect(result).toEqual(mockResp);
      expect(scope.isDone()).toBe(true);
    });
  });

  // --- Error message format ---
  it('should format error message as "API 오류 (status): message"', async () => {
    // WD-754: 목록 호출은 늘 includeTemp=true 를 싣는다(dataset-api 참고).
    nock(BASE_URL)
      .get('/datasets')
      .query({ includeTemp: 'true' })
      .reply(500, { message: 'Internal Server Error' });

    await expect(client.listDatasets()).rejects.toThrow(/API 오류 \(500\): Internal Server Error/);
  });

  // (#423) 인터셉터가 순수 Error로만 재던지면서 error.response(status 포함)를 유실해,
  // 호출부가 "404=아직 없음(정상)" 같은 상태코드 분기 판별을 못 하던 결함의 회귀 가드.
  it('should preserve HTTP status on the thrown error for callers to branch on', async () => {
    nock(BASE_URL).get('/datasets/10/mapping').reply(404, { message: 'not found' });

    await client.getDatasetMapping(10).catch((err: unknown) => {
      expect((err as { status?: number }).status).toBe(404);
      expect((err as { response?: { status?: number } }).response?.status).toBe(404);
    });
  });

  // 한 턴 안에서 여러 GraphRAG 도구가 같은 온톨로지를 각자 해소하는 탓에 이 조회는 반복된다.
  // 반복 왕복을 없애되, 인스턴스(= 고정된 userId/tenantId) 밖으로는 절대 새지 않아야 한다.
  describe('getOntologyById 메모이제이션', () => {
    const ontology = { domain: 'fire', schemaVersion: 1, entities: [], relations: [] };

    it('같은 id 를 다시 물으면 HTTP 왕복을 반복하지 않는다', async () => {
      const scope = nock(BASE_URL).get('/ontology/5').once().reply(200, ontology);

      const first = await client.getOntologyById(5);
      const second = await client.getOntologyById(5);

      expect(second).toEqual(first);
      expect(scope.isDone()).toBe(true); // 인터셉터가 정확히 한 번만 소비됐다 = 왕복 1회.
    });

    it('동시 호출도 한 번의 왕복으로 합쳐진다(결과가 아니라 Promise 를 캐시한다)', async () => {
      const scope = nock(BASE_URL).get('/ontology/6').once().reply(200, ontology);

      const [a, b] = await Promise.all([client.getOntologyById(6), client.getOntologyById(6)]);

      expect(a).toEqual(b);
      expect(scope.isDone()).toBe(true);
    });

    it('다른 id 는 따로 조회한다', async () => {
      nock(BASE_URL).get('/ontology/7').once().reply(200, { ...ontology, domain: 'a' });
      nock(BASE_URL).get('/ontology/8').once().reply(200, { ...ontology, domain: 'b' });

      expect((await client.getOntologyById(7)).domain).toBe('a');
      expect((await client.getOntologyById(8)).domain).toBe('b');
    });

    // 실패를 캐시에 남기면 일시적 오류가 TTL 동안 고정돼 재시도가 무의미해진다.
    it('실패는 캐시하지 않는다 — 다음 호출이 다시 왕복한다', async () => {
      nock(BASE_URL).get('/ontology/9').once().reply(500);
      await expect(client.getOntologyById(9)).rejects.toThrow();

      const retry = nock(BASE_URL).get('/ontology/9').once().reply(200, ontology);
      await expect(client.getOntologyById(9)).resolves.toEqual(ontology);
      expect(retry.isDone()).toBe(true);
    });

    // WD-1657: 적재 마무리 맞추기는 캐시(30초)에 가려지지 않은 최신 스키마가 필요하다. 우회 조회는 캐시를 읽지 않되
    // 새 결과를 캐시에 넣어 같은 턴의 뒤 읽기가 낡은 값을 보지 않게 한다.
    it('getOntologyById bypassCache 는 캐시를 거치지 않고 다시 요청하고, 뒤 일반 조회는 새 값을 본다', async () => {
      const first = nock(BASE_URL).get('/ontology/7').once().reply(200, { ...ontology, schemaVersion: 1 });
      const second = nock(BASE_URL).get('/ontology/7').once().reply(200, { ...ontology, schemaVersion: 2 });

      expect((await client.getOntologyById(7)).schemaVersion).toBe(1);
      expect((await client.getOntologyById(7, { bypassCache: true })).schemaVersion).toBe(2);
      // 요청 없이 캐시에서 — 세 번째 nock 이 없으므로 왕복하면 실패한다.
      expect((await client.getOntologyById(7)).schemaVersion).toBe(2);

      expect(first.isDone()).toBe(true);
      expect(second.isDone()).toBe(true);
    });

    // 캐시는 인스턴스 단위여야 한다 — 모듈 단위로 끌어올리는 순간 크로스테넌트 캐시가 된다.
    it('다른 인스턴스는 캐시를 공유하지 않는다', async () => {
      nock(BASE_URL).get('/ontology/10').once().reply(200, { ...ontology, domain: 'mine' });
      await client.getOntologyById(10);

      const other = new FireHubApiClient(BASE_URL, TOKEN, 99, 100);
      const scope = nock(BASE_URL).get('/ontology/10').once().reply(200, { ...ontology, domain: 'theirs' });
      expect((await other.getOntologyById(10)).domain).toBe('theirs');
      expect(scope.isDone()).toBe(true); // 남의 인스턴스는 제 몫의 왕복을 했다.
    });
  });

  // WD-640: smart-job-manager 재시도 금지 규칙이 서버 문구·`— {...}` 모양 대신 이 표식을 본다.
  // 판정은 서버가 Bean Validation 400 에만 싣는 code(VALIDATION_FAILED)로만 한다 — 모양이 같은 다른 400 은 섞이지 않는다.
  describe('입력 검증 실패 표식 (WD-640)', () => {
    /** api GlobalExceptionHandler.VALIDATION_FAILED_CODE 와 같은 값. */
    const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';

    /** 오류를 던지는 요청을 보내 메시지만 돌려준다. */
    async function errorMessage(id: number, status: number, body: object): Promise<string> {
      nock(BASE_URL).get(`/datasets/${id}`).reply(status, body);
      const err = (await client.getDataset(id).catch((e: unknown) => e)) as Error;
      return err.message;
    }

    it('400 + code VALIDATION_FAILED → 메시지에 표식을 붙인다', async () => {
      const message = await errorMessage(11, 400, {
        status: 400,
        code: VALIDATION_FAILED_CODE,
        message: '입력값이 올바르지 않습니다.',
        errors: { name: '필수 입력값입니다.' },
      });
      expect(message).toBe(
        `API 오류 (400): ${INPUT_VALIDATION_FAILED_MARKER} 입력값이 올바르지 않습니다. — {"name":"필수 입력값입니다."}`,
      );
    });

    it('모양이 같은 code 없는 400(임포트 행 오류·필수 파라미터 누락)에는 표식을 붙이지 않는다', async () => {
      const message = await errorMessage(12, 400, {
        status: 400,
        message: '검증 실패',
        errors: { error_0: '3행: 날짜 형식 오류' },
      });
      expect(message).not.toContain(INPUT_VALIDATION_FAILED_MARKER);
    });

    it('다른 코드가 있는 400(기계용 details)에는 표식을 붙이지 않는다', async () => {
      const message = await errorMessage(13, 400, {
        status: 400,
        code: 'SOME_CODE',
        message: '안 됩니다',
        errors: { userId: '5' },
      });
      expect(message).not.toContain(INPUT_VALIDATION_FAILED_MARKER);
    });

    it('400 이 아니면 검증 실패 코드가 있어도 표식을 붙이지 않는다', async () => {
      const message = await errorMessage(14, 409, { status: 409, code: VALIDATION_FAILED_CODE, message: '충돌' });
      expect(message).not.toContain(INPUT_VALIDATION_FAILED_MARKER);
    });
  });

  // S3: 정책 차단 구조 보존 + 대행 목적 헤더.
  describe('POLICY_BLOCKED (S3)', () => {
    it('403 POLICY_BLOCKED 응답을 policyBlocked 정보가 붙은 오류로 던진다', async () => {
      nock(BASE_URL)
        .get('/datasets/5')
        .reply(403, {
          status: 403,
          code: 'POLICY_BLOCKED',
          message: "'민감' 등급 데이터는 현재 AI 공급자로 보낼 수 없습니다",
          errors: { action: 'AI', levelName: '민감', policyKey: 'ai_policy' },
        });
      await expect(client.getDataset(5)).rejects.toMatchObject({
        status: 403,
        policyBlocked: {
          action: 'AI',
          levelName: '민감',
          policyKey: 'ai_policy',
          message: "'민감' 등급 데이터는 현재 AI 공급자로 보낼 수 없습니다",
        },
      });
    });

    it('다른 403(code 없음)에는 policyBlocked 를 붙이지 않는다', async () => {
      nock(BASE_URL).get('/datasets/6').reply(403, { status: 403, message: '권한 없음' });
      const err = await client.getDataset(6).catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 403 });
      expect((err as { policyBlocked?: unknown }).policyBlocked).toBeUndefined();
    });

    it('withPurpose("share") 는 X-AI-Purpose 헤더를 싣고, 원 클라이언트는 싣지 않는다', async () => {
      const shared = nock(BASE_URL, {
        reqheaders: {
          'x-ai-purpose': 'share',
          'x-on-behalf-of': String(USER_ID),
          'x-on-behalf-of-tenant': String(TENANT_ID),
        },
      })
        .get('/dataset-categories')
        .reply(200, []);
      const shareClient = client.withPurpose('share');
      await shareClient.listCategories();
      expect(shared.isDone()).toBe(true);
      const plain = nock(BASE_URL, { badheaders: ['x-ai-purpose'] }).get('/dataset-categories').reply(200, []);
      await client.listCategories();
      expect(plain.isDone()).toBe(true);
    });

    // WD-198: 스마트 작업 실행 중의 호출은 실행 id 헤더를 싣는다 — api 가 읽은 데이터셋 등급을 리포트에 남긴다.
    it('proactiveExecutionId 가 양의 정수면 X-Proactive-Execution-Id 를 싣고 withPurpose 도 잇는다, 아니면 싣지 않는다', async () => {
      const runClient = new FireHubApiClient(BASE_URL, TOKEN, USER_ID, TENANT_ID, {
        purpose: 'share',
        proactiveExecutionId: 42,
      });
      const scope = nock(BASE_URL, { reqheaders: { 'x-proactive-execution-id': '42' } })
        .get('/dataset-categories')
        .twice()
        .reply(200, []);
      await runClient.listCategories();
      await runClient.withPurpose('share').listCategories();
      expect(scope.isDone()).toBe(true);
      for (const bad of [0, -1, 1.5, undefined]) {
        const c = new FireHubApiClient(BASE_URL, TOKEN, USER_ID, TENANT_ID, { proactiveExecutionId: bad });
        const plain = nock(BASE_URL, { badheaders: ['x-proactive-execution-id'] })
          .get('/dataset-categories')
          .reply(200, []);
        await c.listCategories();
        expect(plain.isDone()).toBe(true);
      }
      // 실행 id 없는 원 클라이언트(채팅)는 싣지 않는다
      const chat = nock(BASE_URL, { badheaders: ['x-proactive-execution-id'] }).get('/dataset-categories').reply(200, []);
      await client.listCategories();
      expect(chat.isDone()).toBe(true);
    });

    it('parseProactiveExecutionId 는 양의 정수(숫자·숫자 문자열)만 받는다', () => {
      expect(parseProactiveExecutionId(5)).toBe(5);
      expect(parseProactiveExecutionId('12')).toBe(12);
      for (const bad of [0, -3, 1.2, '0', '-1', '1.5', 'abc', '', undefined, null, '99999999999999999999']) {
        expect(parseProactiveExecutionId(bad)).toBeUndefined();
      }
    });

    it('생성자 purpose "none" 은 X-AI-Purpose: none 을 싣는다(그래프 뷰어·HITL)', async () => {
      const noneClient = new FireHubApiClient(BASE_URL, TOKEN, USER_ID, TENANT_ID, { purpose: 'none' });
      const scope = nock(BASE_URL, { reqheaders: { 'x-ai-purpose': 'none' } })
        .get('/dataset-categories')
        .reply(200, []);
      await noneClient.listCategories();
      expect(scope.isDone()).toBe(true);
    });

    it('createOntology 는 sourceDatasetIds 를 바디에 싣는다', async () => {
      const scope = nock(BASE_URL)
        .post('/ontologies', (b) => Array.isArray(b.sourceDatasetIds) && b.sourceDatasetIds[0] === 3)
        .reply(201, '9');
      await client.createOntology({ domain: 'd', entities: [], relations: [], status: 'draft', sourceDatasetIds: [3] });
      expect(scope.isDone()).toBe(true);
    });
  });
});
