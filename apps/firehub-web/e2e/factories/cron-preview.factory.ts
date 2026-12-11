import type { CronPreviewResponse } from '../../src/types/common';

/**
 * cron 미리보기 응답·경로 팩토리 (WD-391, WD-1429).
 * playwright 를 import 하지 않아 E2E fixture 와 vitest MSW 기본 핸들러가 같은 값을 쓴다.
 */

/** 파이프라인 트리거 미리보기 경로 — 권한 trigger:read */
export const TRIGGER_CRON_PREVIEW_PATH = '/api/v1/triggers/cron-preview';
/** 스마트 작업 미리보기 경로 — 권한 proactive:read */
export const JOB_CRON_PREVIEW_PATH = '/api/v1/proactive/jobs/cron-preview';

/** 기본 미리보기 시각 — 서울 09:00(UTC 00:00) 5일치 */
export const DEFAULT_CRON_PREVIEW_TIMES = [
  '2026-01-02T00:00:00Z',
  '2026-01-03T00:00:00Z',
  '2026-01-04T00:00:00Z',
  '2026-01-05T00:00:00Z',
  '2026-01-06T00:00:00Z',
];

/** 미리보기 응답 객체 생성 — CronPreviewResponse 타입으로 서버 계약과 맞춘다. */
export function createCronPreview(
  nextFireTimes: string[] = DEFAULT_CRON_PREVIEW_TIMES,
  overrides?: Partial<CronPreviewResponse>,
): CronPreviewResponse {
  return { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', nextFireTimes, ...overrides };
}
