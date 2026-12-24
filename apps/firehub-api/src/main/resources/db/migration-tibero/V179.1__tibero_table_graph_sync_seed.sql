-- V179.1: Tibero 전용 — 이미 활성 매핑이 있는 데이터셋을 작업 표에 즉시 대기로 넣는다(WD-1833). PG 는 V179 한 파일에 표와 시드가 같이 있다
-- (Tibero 는 DML·DDL 을 한 파일에 섞지 않는 규칙이라 나눴다: ADR 0001). PG 짝 없음 — MigrationParityTest.TIBERO_ONLY 에 올려 둔다.
-- Flyway 는 소유자 세션이라 정책이 거르지 않고 모든 테넌트를 본다(FH_TENANT_POLICY). NOT EXISTS 라 다시 돌려도 안전하다. 실서버 미검증 표준 SQL.
INSERT INTO table_graph_sync (tenant_id, dataset_id, first_requested_at, next_attempt_at)
SELECT d.tenant_id, d.id, SYS_EXTRACT_UTC(SYSTIMESTAMP), SYS_EXTRACT_UTC(SYSTIMESTAMP)
  FROM dataset_mapping m
  JOIN dataset d ON d.id = m.dataset_id
 WHERE m.status = 'active'
   AND NOT EXISTS (SELECT 1 FROM table_graph_sync s WHERE s.dataset_id = d.id);
