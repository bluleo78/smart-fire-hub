import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nock from 'nock';
import { FireHubApiClient } from '../api-client.js';

const BASE_URL = 'http://localhost:8080/api/v1';
const TOKEN = 'test-token';
const USER_ID = 1;

describe('datasetApi (via FireHubApiClient)', () => {
  let client: FireHubApiClient;

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  // WD-754: 서버 목록 기본값이 임시(TEMP) 숨김으로 바뀌어도 AI 도구 결과가 바뀌지 않게 includeTemp=true 를 늘 싣는다.
  it('listDatasets calls GET /datasets with params and includeTemp=true', async () => {
    const mock = { content: [], totalElements: 0 };
    const scope = nock(BASE_URL)
      .get('/datasets')
      .query({ page: '0', size: '10', includeTemp: 'true' })
      .reply(200, mock);
    const result = await client.listDatasets({ page: 0, size: 10 });
    expect(scope.isDone()).toBe(true);
    expect(result).toEqual(mock);
  });

  it('listDatasets lets the caller turn includeTemp off explicitly', async () => {
    const mock = { content: [], totalElements: 0 };
    const scope = nock(BASE_URL).get('/datasets').query({ includeTemp: 'false' }).reply(200, mock);
    const result = await client.listDatasets({ includeTemp: false });
    expect(scope.isDone()).toBe(true);
    expect(result).toEqual(mock);
  });

  it('updateDataset 는 null 과 편집 기준(expectedUpdatedAt)을 본문에 그대로 싣는다 (WD-2109)', async () => {
    const body = {
      name: '새 이름',
      description: null,
      categoryId: null,
      expectedUpdatedAt: '2026-12-26T10:00:00.123456',
    };
    const mock = { id: 3, name: body.name };
    const scope = nock(BASE_URL).put('/datasets/3', body).reply(200, mock);
    const result = await client.updateDataset(3, body);
    expect(scope.isDone()).toBe(true);
    expect(result).toEqual(mock);
  });

  // WD-1833: 그래프 반영 임대 3개 — 경로·본문과, 걸린 호출이 도구를 붙들지 않게 하는 제한 시간.
  describe('그래프 반영 임대', () => {
    /** 실제로 나간 요청의 제한 시간을 잡는다. */
    function timeouts(): (number | undefined)[] {
      const seen: (number | undefined)[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (client as any).client.interceptors.request.use((config: { timeout?: number }) => {
        seen.push(config.timeout);
        return config;
      });
      return seen;
    }

    it('acquireGraphSyncLease', async () => {
      const seen = timeouts();
      const scope = nock(BASE_URL).post('/datasets/9/graph-sync/lease').reply(200, { token: 't1' });
      await expect(client.acquireGraphSyncLease(9)).resolves.toEqual({ token: 't1' });
      expect(scope.isDone()).toBe(true);
      expect(seen).toEqual([10_000]);
    });

    it('heartbeatGraphSyncLease', async () => {
      const seen = timeouts();
      const scope = nock(BASE_URL).post('/datasets/9/graph-sync/lease/t1/heartbeat', { rowsDone: 40 }).reply(204);
      await client.heartbeatGraphSyncLease(9, 't1', 40);
      expect(scope.isDone()).toBe(true);
      expect(seen).toEqual([10_000]);
    });

    it('finishGraphSyncLease', async () => {
      const seen = timeouts();
      const scope = nock(BASE_URL)
        .post('/datasets/9/graph-sync/lease/t1/finish', { outcome: 'FAILED', error: '문구' }).reply(204);
      await client.finishGraphSyncLease(9, 't1', { outcome: 'FAILED', error: '문구' });
      expect(scope.isDone()).toBe(true);
      expect(seen).toEqual([10_000]);
    });
  });

  it('getDataset calls GET /datasets/:id', async () => {
    const mock = { id: 1, name: '테스트 데이터셋' };
    nock(BASE_URL).get('/datasets/1').reply(200, mock);
    const result = await client.getDataset(1);
    expect(result).toEqual(mock);
  });

  it('updateDataset calls PUT /datasets/:id', async () => {
    const body = { name: '수정된 데이터셋' };
    const mock = { id: 1, ...body };
    nock(BASE_URL).put('/datasets/1', body).reply(200, mock);
    const result = await client.updateDataset(1, body);
    expect(result).toEqual(mock);
  });

  it('queryDatasetData calls GET /datasets/:id/data with params', async () => {
    const mock = { content: [], totalElements: 0 };
    nock(BASE_URL).get('/datasets/1/data').query({ page: '0', size: '20' }).reply(200, mock);
    const result = await client.queryDatasetData(1, { page: 0, size: 20 });
    expect(result).toEqual(mock);
  });

  it('createDataset calls POST /datasets', async () => {
    const body = {
      name: '화재 데이터셋',
      tableName: 'fire_data',
      columns: [{ columnName: 'id', displayName: 'ID', dataType: 'INTEGER' }],
    };
    const mock = { id: 10, ...body };
    nock(BASE_URL).post('/datasets', body).reply(201, mock);
    const result = await client.createDataset(body);
    expect(result).toEqual(mock);
  });

  it('deleteDataset calls DELETE /datasets/:id', async () => {
    nock(BASE_URL).delete('/datasets/5').reply(204);
    const result = await client.deleteDataset(5);
    expect(result).toEqual({ success: true });
  });

  it('listDatasets without params still sends includeTemp=true', async () => {
    const mock = { content: [], totalElements: 0 };
    const scope = nock(BASE_URL).get('/datasets').query({ includeTemp: 'true' }).reply(200, mock);
    const result = await client.listDatasets();
    expect(scope.isDone()).toBe(true);
    expect(result).toEqual(mock);
  });

  // 지식그래프 구축 파이프라인 — 바인딩/활성화 경로가 없으면 infer_mapping·project_table 이
  // 서로를 막아 에이전트 단독으로 완결할 수 없다. 엔드포인트 계약을 고정한다.
  describe('지식그래프 구축 엔드포인트', () => {
    it('bindDatasetOntology calls PUT /datasets/:id/ontology with ontologyId body', async () => {
      // WD-184: 200 + 본문(매핑 삭제 여부·이전 모델)을 그대로 돌려준다.
      const body = {
        datasetId: 7, ontologyId: 3, mappingRemoved: true, previousOntologyId: 2, previousOntologyName: '건물',
      };
      const scope = nock(BASE_URL).put('/datasets/7/ontology', { ontologyId: 3 }).reply(200, body);
      const result = await client.bindDatasetOntology(7, 3);
      expect(scope.isDone()).toBe(true);
      expect(result).toEqual(body);
    });

    it('activateDatasetMapping calls POST /datasets/:id/mapping/activate', async () => {
      nock(BASE_URL)
        .post('/datasets/7/mapping/activate')
        .reply(200, { datasetId: 7, ontologyId: 3, spec: { entities: [], relations: [] }, status: 'active' });
      const result = await client.activateDatasetMapping(7);
      expect(result).toEqual({ datasetId: 7, ontologyId: 3, status: 'active' });
    });

    it('activateDatasetMapping 은 conformance 위반(400)을 전파한다', async () => {
      nock(BASE_URL).post('/datasets/7/mapping/activate').reply(400, { message: 'conformance 위반' });
      await expect(client.activateDatasetMapping(7)).rejects.toThrow();
    });

    // WD-1887: 매핑 저장 충돌 검사 — 읽은 updatedAt 이 파사드를 거쳐 오고, 저장 기준은 spec 과 한 본문에 실린다.
    it('getDatasetMapping 은 updatedAt 을 서버 문자열 그대로 넘긴다', async () => {
      const mapping = {
        datasetId: 7, ontologyId: 3, spec: { entities: [], relations: [] }, status: 'draft',
        updatedAt: '2026-12-24T01:02:03.123456',
      };
      nock(BASE_URL).get('/datasets/7/mapping').reply(200, mapping);
      const result = await client.getDatasetMapping(7);
      expect(result.updatedAt).toBe('2026-12-24T01:02:03.123456');
    });

    it.each([
      { expectedUpdatedAt: '2026-12-24T01:02:03.123456' },
      { expectedAbsent: true as const },
    ])('saveDatasetMapping 은 spec 과 기준 %o 을 한 본문으로 PUT 한다', async (base) => {
      const spec = { entities: [], relations: [] };
      const scope = nock(BASE_URL).put('/datasets/7/mapping', { ...spec, ...base }).reply(200, {});
      await client.saveDatasetMapping(7, spec, base);
      expect(scope.isDone()).toBe(true);
    });

    it('saveDatasetMapping 은 기준이 없으면 spec 만 PUT 한다', async () => {
      const spec = { entities: [], relations: [] };
      const scope = nock(BASE_URL)
        .put('/datasets/7/mapping', (body) => JSON.stringify(body) === JSON.stringify(spec))
        .reply(200, {});
      await client.saveDatasetMapping(7, spec);
      expect(scope.isDone()).toBe(true);
    });

    it('listOntologies calls GET /ontologies', async () => {
      const mock = [{ id: 1, domain: 'fire', schemaVersion: 3 }];
      nock(BASE_URL).get('/ontologies').reply(200, mock);
      const result = await client.listOntologies();
      expect(result).toEqual(mock);
    });

    it('listGraphIngests calls GET /datasets/:id/graph-ingests', async () => {
      const mock = [{ id: 1, datasetId: 7, ingestedAt: '2026-01-01T00:00:00', schemaVersionAtIngest: 2, chunkCount: 1, nodeCount: 2, edgeCount: 3, extractionFailures: 0, status: 'SUCCESS' }];
      nock(BASE_URL).get('/datasets/7/graph-ingests').reply(200, mock);
      expect(await client.listGraphIngests(7)).toEqual(mock);
    });

    it('listStaleGraphIngests calls GET /graph-ingests/stale', async () => {
      const mock = [{ datasetId: 7, latestIngestedAt: '2026-01-01T00:00:00', schemaVersionAtIngest: 2, currentSchemaVersion: 3 }];
      nock(BASE_URL).get('/graph-ingests/stale').reply(200, mock);
      expect(await client.listStaleGraphIngests()).toEqual(mock);
    });
  });
});
