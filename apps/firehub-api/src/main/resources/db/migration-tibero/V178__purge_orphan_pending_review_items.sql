-- V178: 남은 고아 AI 검수 대기 항목을 정리한다 (WD-1819) — PG V178 과 짝(MigrationParityTest). 실서버 미검증 표준 SQL.
--
-- 왜: graph_review_item.dataset_id 에는 FK 가 없어, 데이터셋을 지워도 대기 항목이 남았다. 이 버전부터 삭제 트랜잭션이 함께 지운다.
-- 이 문장은 그 전에 남은 행을 지운다. 승인·거부 기록과 dataset_id 가 NULL 인 레거시 항목은 남긴다. 되돌릴 수 없는 삭제지만
-- 대상이 「없는 데이터셋을 가리키는 대기 행」뿐이라 정보 손실이 없다. 다시 실행해도 지울 행이 없어 멱등이다.
DELETE FROM graph_review_item r WHERE r.status = 'pending' AND r.dataset_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dataset d WHERE d.id = r.dataset_id);
