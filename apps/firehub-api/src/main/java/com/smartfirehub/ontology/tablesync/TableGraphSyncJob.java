package com.smartfirehub.ontology.tablesync;

/**
 * 집은 작업 한 건(WD-1833).
 *
 * @param claimToken 이 실행의 식별자 — 심장박동·끝내기에 그대로 넘긴다
 * @param attemptCount 마지막 성공·다시 시도 이후의 실패 횟수
 * @param rowCount 마지막으로 센 표 행 수(모르면 null)
 */
public record TableGraphSyncJob(
    long id, long datasetId, String claimToken, int attemptCount, Long rowCount) {}
