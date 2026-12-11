import type { Page } from '@playwright/test';

import {
  createCronPreview,
  DEFAULT_CRON_PREVIEW_TIMES,
  JOB_CRON_PREVIEW_PATH,
  TRIGGER_CRON_PREVIEW_PATH,
} from '../factories/cron-preview.factory';
import { mockApi, type MockApiCapture } from './api-mock';

// 상수·팩토리는 factories 로 옮겼다 — 기존 spec 이 이 fixture 에서 import 하므로 다시 내보낸다.
export { createCronPreview, DEFAULT_CRON_PREVIEW_TIMES, JOB_CRON_PREVIEW_PATH, TRIGGER_CRON_PREVIEW_PATH };

/**
 * cron 미리보기 API 모킹 (WD-391).
 * - 트리거 편집 창 「다음 5회」와 스마트 작업 편집 창 「다음 실행」은 이제 서버가 계산한 값을 그대로 보인다.
 *   화면이 이 API 를 부르므로, 편집 창을 여는 spec 은 기본 응답을 모킹해 두어야 백엔드 없이 미리보기가 그려진다.
 * - 라우트는 나중에 등록한 것이 이기므로, 기본 모킹 뒤에 테스트 본문에서 다시 불러 응답(서머타임 시각·오류)을 덮어쓸 수 있다.
 */

/**
 * 미리보기 엔드포인트를 모킹하고 요청(쿼리 파라미터)을 캡처한다.
 * @param path - TRIGGER_CRON_PREVIEW_PATH 또는 JOB_CRON_PREVIEW_PATH
 * @param nextFireTimes - 돌려줄 다음 발화 시각(UTC ISO)
 * @param error - 지정하면 그 상태·문구의 오류 응답을 돌려준다(서버 400 문구 표시 검증용)
 */
export async function mockCronPreview(
  page: Page,
  path: string,
  nextFireTimes: string[] = DEFAULT_CRON_PREVIEW_TIMES,
  error?: { status: number; message: string },
): Promise<MockApiCapture> {
  const body = error
    ? { status: error.status, error: 'Bad Request', message: error.message }
    : createCronPreview(nextFireTimes);
  return mockApi(page, 'GET', path, body, { capture: true, status: error?.status ?? 200 });
}
