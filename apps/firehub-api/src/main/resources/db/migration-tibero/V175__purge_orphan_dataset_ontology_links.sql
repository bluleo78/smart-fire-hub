-- V175: 남은 온톨로지 연결·매핑 고아 행을 정리한다 (WD-1329) — PG V175 와 짝(MigrationParityTest). 실서버 미검증 표준 SQL.
-- DML 만 있어 파일을 나눌 필요가 없다(ADR 0001).
DELETE FROM dataset_mapping m WHERE NOT EXISTS (SELECT 1 FROM dataset d WHERE d.id = m.dataset_id);
DELETE FROM dataset_ontology b WHERE NOT EXISTS (SELECT 1 FROM dataset d WHERE d.id = b.dataset_id);
