// 사용자 없이 내부 토큰 + 테넌트 헤더로 부르는 라우트(표 투영 실행·데이터셋 정리)가 함께 쓰는 검증.
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod/v4';
import { ON_BEHALF_OF_TENANT_HEADER } from '../constants.js';
import { isValidTenantId } from '../agent/tenant-paths.js';

/** 테넌트 헤더가 없거나 성립하지 않으면 400. 통과하면 res.locals.tenantId 에 담는다. */
export function requireTenant(req: Request, res: Response, next: NextFunction): void {
  const tenantId = Number(req.headers[ON_BEHALF_OF_TENANT_HEADER.toLowerCase()]);
  if (!isValidTenantId(tenantId)) {
    res.status(400).json({ error: `${ON_BEHALF_OF_TENANT_HEADER} 헤더가 필요합니다.` });
    return;
  }
  res.locals.tenantId = tenantId;
  next();
}

/** 본문 검증 — 실패하면 400 을 보내고 undefined. */
export function parseBody<T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) return parsed.data;
  res.status(400).json({ error: '요청 본문이 올바르지 않습니다.', details: z.prettifyError(parsed.error) });
  return undefined;
}
