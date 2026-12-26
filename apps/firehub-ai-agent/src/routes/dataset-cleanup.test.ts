// 삭제한 표 데이터셋 정리 끝점(WD-2041) — 인증·헤더·본문 검증. 정리 동작은 graphrag/dataset-cleanup.test.ts 가 본다.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

vi.mock('../graphrag/dataset-cleanup.js', () => ({ cleanupDeletedDataset: vi.fn() }));

import { createApp } from '../app.js';
import { ON_BEHALF_OF_TENANT_HEADER } from '../constants.js';
import { cleanupDeletedDataset } from '../graphrag/dataset-cleanup.js';

const TOKEN = 'cleanup-test-token';
const PATH = '/agent/graph/dataset-cleanups';
const body = { datasetId: 70, ontologyIds: [5, 7] };
const app = createApp();

// 인증·테넌트 헤더를 실은 요청.
const call = (tenant: number | null = 3) => {
  const req = request(app).post(PATH).set('Authorization', `Internal ${TOKEN}`);
  return tenant === null ? req : req.set(ON_BEHALF_OF_TENANT_HEADER, String(tenant));
};

describe('데이터셋 정리 끝점', () => {
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.INTERNAL_SERVICE_TOKEN;
    process.env.INTERNAL_SERVICE_TOKEN = TOKEN;
    vi.mocked(cleanupDeletedDataset).mockReset();
  });
  afterEach(() => { process.env.INTERNAL_SERVICE_TOKEN = previous; });

  it('내부 토큰이 없으면 401', async () => {
    await request(app).post(PATH).send(body).expect(401);
    expect(cleanupDeletedDataset).not.toHaveBeenCalled();
  });

  it('테넌트 헤더가 없으면 400', async () => {
    await call(null).send(body).expect(400);
    expect(cleanupDeletedDataset).not.toHaveBeenCalled();
  });

  it('온톨로지 목록이 비었거나 번호가 양의 정수가 아니면 400', async () => {
    for (const bad of [
      { datasetId: 70, ontologyIds: [] }, { datasetId: 70 }, { ontologyIds: [5] },
      { datasetId: 0, ontologyIds: [5] }, { datasetId: 70, ontologyIds: ['5'] }, { datasetId: 70, ontologyIds: [1.5] },
      { ...body, deletedDatasetIds: [0] }, { ...body, deletedDatasetIds: ['71'] },
    ]) {
      await call().send(bad).expect(400);
    }
    expect(cleanupDeletedDataset).not.toHaveBeenCalled();
  });

  it('정리 결과를 200 으로 돌려준다', async () => {
    const results = [{ ontologyId: 5, clean: true }, { ontologyId: 7, clean: false }];
    vi.mocked(cleanupDeletedDataset).mockResolvedValue(results);

    const res = await call().send(body).expect(200);

    expect(res.body).toEqual({ results });
    expect(cleanupDeletedDataset).toHaveBeenCalledWith(3, 70, [5, 7], []);

    // 함께 삭제한 데이터셋을 주면 그대로 넘긴다.
    await call().send({ ...body, deletedDatasetIds: [71] }).expect(200);
    expect(cleanupDeletedDataset).toHaveBeenLastCalledWith(3, 70, [5, 7], [71]);
  });
});
