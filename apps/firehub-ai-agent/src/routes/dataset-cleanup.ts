// 삭제한 표 데이터셋의 그래프 정리 끝점(WD-2041) — firehub-api 워커 전용. 사용자 없이 내부 토큰 + 테넌트 헤더로 부른다.
// 정리 동작은 graphrag/dataset-cleanup.ts.
import { Router } from 'express';
import { z } from 'zod/v4';
import { authedJsonBody } from '../http/json-body.js';
import { parseBody, requireTenant } from '../http/tenant-request.js';
import { cleanupDeletedDataset } from '../graphrag/dataset-cleanup.js';

const router = Router();

const cleanupSchema = z.object({
  datasetId: z.number().int().positive(),
  // api 가 RLS 로 읽은 출처 목록 — 비어 있으면 정리할 곳이 없으니 잘못된 요청이다.
  ontologyIds: z.array(z.number().int().positive()).min(1),
  // 함께 삭제돼 정리를 기다리는 다른 데이터셋 — 빠지면 없는 것으로 본다(모두 살아 있는 출처로 보아 덜 지우는 쪽이다).
  deletedDatasetIds: z.array(z.number().int().positive()).default([]),
});

router.post('/graph/dataset-cleanups', ...authedJsonBody({ afterAuth: [requireTenant] }), async (req, res, next) => {
  const body = parseBody(cleanupSchema, req, res);
  if (!body) return;
  try {
    const { datasetId, ontologyIds, deletedDatasetIds } = body;
    res.json({ results: await cleanupDeletedDataset(res.locals.tenantId, datasetId, ontologyIds, deletedDatasetIds) });
  } catch (err) {
    next(err);
  }
});

export default router;
