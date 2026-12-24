// 표 자동 반영 투영 실행 끝점(WD-1833) — firehub-api 워커 전용. 사용자 없이 내부 토큰 + 테넌트 헤더로 부른다.
// POST 시작 → POST :runId/next 로 답하며 몰고 감 → DELETE 로 버림. 실행 동작은 graphrag/table-projection-run.ts.
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod/v4';
import { internalAuth } from '../middleware/auth.js';
import { authedJsonBody, TABLE_PROJECTION_BODY_LIMIT } from '../http/json-body.js';
import { ON_BEHALF_OF_TENANT_HEADER } from '../constants.js';
import { isValidTenantId } from '../agent/tenant-paths.js';
import { SystemOntologyRejectedError } from '../graphrag/ontology-source.js';
import {
  AnswerMismatchError, RunNotFoundError, tableProjectionRuns, type ProjectionAnswer, type ProjectionInput,
} from '../graphrag/table-projection-run.js';

const router = Router();
const BASE = '/graph/table-projections';

// 검증은 모양만 본다 — looseObject 라 모르는 필드도 남겨, 시작 때와 삭제 직전의 매핑 비교가 같은 값을 견준다.
const mappingSchema = z.object({
  spec: z.looseObject({
    entities: z.array(z.looseObject({ entityType: z.string(), nameColumn: z.string() })),
    // api 는 관계가 없는 매핑을 null 로 저장해 그대로 보낸다(투영은 ?? [] 로 읽는다). 값은 바꾸지 않는다 —
    // 시작 때와 삭제 직전의 spec 을 그대로 비교한다.
    relations: z.array(z.looseObject({ subjectRef: z.number(), relation: z.string(), objectRef: z.number() })).nullish(),
  }),
  status: z.string(),
  ontologyId: z.number().int().positive(),
});
// id 는 여기서 필수로 두지 않는다 — 없거나 다르면 ontologyFromSystemRun 이 까닭을 담아 거절한다.
const ontologySchema = z.looseObject({
  id: z.number().optional(),
  domain: z.string(),
  schemaVersion: z.number(),
  entities: z.array(z.looseObject({ type: z.string() })),
  relations: z.array(z.looseObject({ subject: z.string(), relation: z.string(), object: z.string() })),
});
const startSchema = z.object({
  datasetId: z.number().int().positive(),
  // 활성 매핑만 반영한다(채팅 도구의 active 게이트와 같다).
  mapping: mappingSchema.extend({ status: z.literal('active') }),
  ontology: ontologySchema,
  // 이 데이터셋이 그래프에 썼던 온톨로지(WD-1880) — 앞 온톨로지 정리에 쓴다.
  graphOntologyIds: z.array(z.number().int().positive()).optional(),
});
const nextSchema = z.object({
  answer: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('rows'),
      page: z.number().int().nonnegative(),
      rows: z.array(z.record(z.string(), z.unknown())),
      hasMore: z.boolean(),
    }),
    z.object({ kind: z.literal('mapping'), mapping: mappingSchema.nullable() }),
    z.object({ kind: z.literal('ontology'), ontology: ontologySchema }),
  ]).optional(),
});

/** 테넌트 헤더가 없거나 성립하지 않으면 400. 실행은 테넌트 안에서만 보인다. */
function requireTenant(req: Request, res: Response, next: NextFunction): void {
  const tenantId = Number(req.headers[ON_BEHALF_OF_TENANT_HEADER.toLowerCase()]);
  if (!isValidTenantId(tenantId)) {
    res.status(400).json({ error: `${ON_BEHALF_OF_TENANT_HEADER} 헤더가 필요합니다.` });
    return;
  }
  res.locals.tenantId = tenantId;
  next();
}

/** 본문 검증 — 실패하면 400 을 보내고 undefined. */
function parseBody<T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) return parsed.data;
  res.status(400).json({ error: '요청 본문이 올바르지 않습니다.', details: z.prettifyError(parsed.error) });
  return undefined;
}

/** 실행의 거절을 상태 코드로 바꾼다. 그 밖의 오류는 최종 에러 핸들러(500)로 넘긴다. */
function respondError(res: Response, next: NextFunction, err: unknown): void {
  const status = err instanceof SystemOntologyRejectedError ? 400
    : err instanceof RunNotFoundError ? 404
    : err instanceof AnswerMismatchError ? 409
    : undefined;
  if (status === undefined) next(err);
  else res.status(status).json({ error: (err as Error).message });
}

const projectionBody = authedJsonBody({ limit: TABLE_PROJECTION_BODY_LIMIT, afterAuth: [requireTenant] });

router.post(BASE, ...projectionBody, async (req, res, next) => {
  const body = parseBody(startSchema, req, res);
  if (!body) return;
  try {
    // zod 의 looseObject 타입은 도메인 타입보다 느슨하다 — 모양은 위에서 확인했고 세부는 실행이 본다.
    res.json(await tableProjectionRuns.start(res.locals.tenantId, body as unknown as ProjectionInput));
  } catch (err) {
    respondError(res, next, err);
  }
});

router.post(`${BASE}/:runId/next`, ...projectionBody, async (req, res, next) => {
  const body = parseBody(nextSchema, req, res);
  if (!body) return;
  try {
    res.json(await tableProjectionRuns.next(res.locals.tenantId, String(req.params.runId), body.answer as unknown as ProjectionAnswer | undefined));
  } catch (err) {
    respondError(res, next, err);
  }
});

router.delete(`${BASE}/:runId`, internalAuth, requireTenant, (req, res) => {
  tableProjectionRuns.cancel(res.locals.tenantId, String(req.params.runId));
  res.status(204).end();
});

export default router;
