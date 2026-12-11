/**
 * E2E 대기 상한의 단일 출처(WD-1411 리뷰 후속).
 *
 * 왜 따로 두나: playwright.config.ts 의 expect 기본 타임아웃과 mockApi 의 요청 캡처 대기·`expect.poll` 상한이
 * 같은 값이어야 한다 — 따로 적으면 expect 만 20초로 늘고 일부 대기는 10초에 남아, 부하에서 그 대기만 먼저 깨진다.
 * 의존이 없는 순수 상수라 설정 파일이 가져다 써도 가볍다.
 */

/** expect(단언·expect.poll·요청 캡처 대기)의 상한(ms). 부하에서 첫 렌더가 5초를 넘기던 문제(WD-1411)로 20초다. */
export const EXPECT_TIMEOUT_MS = 20_000;

/** 테스트 하나의 상한(ms). expect 상한의 3배 — 첫 단언이 상한까지 기다려도 뒤 단언이 남은 시간을 쓸 수 있게 한다. */
export const TEST_TIMEOUT_MS = EXPECT_TIMEOUT_MS * 3;
