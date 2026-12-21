package com.smartfirehub.ontology.sync;

/**
 * 워커가 집어 간 그래프 반영 작업 한 건(WD-1670, 종류 확장 WD-1673).
 *
 * <p><b>무엇을.</b> {@code graph_sync_job} 행 중 워커가 ai-agent 호출·결과 기록에 쓰는 값만 담는다. 상태·다음 시도 시각 같은 큐 내부
 * 열은 저장소가 관리하므로 싣지 않는다.
 *
 * @param id 작업 행 id — 완료·실패 기록의 키
 * @param ontologyId 대상 온톨로지
 * @param kind 작업 종류 — 엔티티 타입 또는 관계
 * @param targetId 대상 id — kind 가 ENTITY_TYPE 이면 엔티티 타입 id, RELATION 이면 관계 id(이미 삭제된 대상일 수 있다)
 * @param attemptCount 지금까지의 연속 실패 횟수 — 다음 물러남 계산에 쓴다
 * @param claimedGeneration 집을 때의 세대 — 끝낼 때 지금 세대와 비교해 실행 중 다시 편집됐는지 가른다(저장소가 한 문장에서 비교한다)
 * @param requestedByUserId 요청 사용자 — 워커에는 SecurityContext 가 없어 ai-agent 호출 신원을 여기서 만든다(null 가능)
 * @param lastError 마지막 실패 내용(없으면 null) — 로그용
 * @param oldName 관계 행만 — 편집 시점의 옛 관계 이름(그 밖에는 null)
 * @param subjectTypeId 관계 행만 — 옛 주어 끝점 타입 id(그 밖에는 null)
 * @param objectTypeId 관계 행만 — 옛 목적어 끝점 타입 id(그 밖에는 null)
 */
public record GraphSyncJob(
    long id,
    long ontologyId,
    GraphSyncKind kind,
    long targetId,
    int attemptCount,
    long claimedGeneration,
    Long requestedByUserId,
    String lastError,
    String oldName,
    Long subjectTypeId,
    Long objectTypeId) {}
