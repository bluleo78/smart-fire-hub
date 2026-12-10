-- V175: 데이터셋이 이미 지워진 뒤 남은 온톨로지 연결·매핑 고아 행을 정리한다 (WD-1329) — Tibero V175 와 짝(MigrationParityTest).
--
-- dataset_ontology·dataset_mapping 의 dataset_id 는 FK 가 없어 삭제 전에 남은 고아 행이 온톨로지 사용 개수에 잡힌다 — 한 번 지운다.
--
-- 테넌트: Flyway 는 테이블 소유자 계정으로 돌고, 두 테이블의 RLS 는 FORCE 가 아니다(V102 주석 참고) —
-- 그래서 이 DELETE 는 RLS 를 받지 않고 모든 테넌트의 고아 행을 본다. 별도 tenant 술어는 두지 않는다.
-- 데이터셋 id 는 전역 유일(BIGSERIAL)이라 존재 여부는 테넌트와 무관하게 dataset.id 로만 판정한다.
DELETE FROM dataset_mapping m WHERE NOT EXISTS (SELECT 1 FROM dataset d WHERE d.id = m.dataset_id);
DELETE FROM dataset_ontology b WHERE NOT EXISTS (SELECT 1 FROM dataset d WHERE d.id = b.dataset_id);
