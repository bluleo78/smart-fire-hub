-- V177: graph_sync_job 에 작업 종류·관계 칸을 더한다 (WD-1673) — Tibero V177 과 짝(MigrationParityTest).
--
-- 왜: WD-1670 은 엔티티 타입 편집만 이 아웃박스로 넘겼다. 관계 수정(이름 변경)·삭제도 Neo4j 간선을 고쳐야 해서 같은 큐에 얹는다.
-- 그래서 행의 종류(kind)를 구분하고, 대상 id 열을 종류 공용 이름(target_id)으로 바꾼다.
--
-- 열:
--   kind            — ENTITY_TYPE(기존) | RELATION. 기존 행은 기본값 ENTITY_TYPE 이 된다.
--   target_id       — (구 entity_type_id) 종류별 대상 id. 엔티티 타입 id 또는 관계 id. FK 없음(삭제된 대상의 정리도 이 행이 맡는다).
--   old_name        — 관계 행만(관계 이름 열과 같은 text — 한도 이전에 저장된 긴 이름도 담아야 편집이 롤백되지 않는다). 편집 시점의 옛 관계 이름. 관계가 이미 사라졌어도 ai-agent 가 옛 간선을 찾도록 함께 적는다.
--   subject_type_id·object_type_id — 관계 행만. 옛 끝점 타입 id(같은 이유).
--
-- 유일키는 (tenant_id, ontology_id, kind, target_id) 로 바꾼다 — 같은 숫자 id 의 타입과 관계가 서로 다른 행이어야 한다.
-- 다시 돌려도 안전하게(Flyway 중간 실패 대비) 열 이름 변경은 존재 확인 뒤에, 제약은 DROP IF EXISTS 뒤 ADD 로 쓴다.
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'graph_sync_job' AND column_name = 'entity_type_id') THEN
    ALTER TABLE graph_sync_job RENAME COLUMN entity_type_id TO target_id;
  END IF;
END $$;

ALTER TABLE graph_sync_job ADD COLUMN IF NOT EXISTS kind varchar(16) NOT NULL DEFAULT 'ENTITY_TYPE';
ALTER TABLE graph_sync_job ADD COLUMN IF NOT EXISTS old_name text;
ALTER TABLE graph_sync_job ADD COLUMN IF NOT EXISTS subject_type_id bigint;
ALTER TABLE graph_sync_job ADD COLUMN IF NOT EXISTS object_type_id bigint;

ALTER TABLE graph_sync_job DROP CONSTRAINT IF EXISTS chk_graph_sync_job_kind;
ALTER TABLE graph_sync_job ADD CONSTRAINT chk_graph_sync_job_kind CHECK (kind IN ('ENTITY_TYPE','RELATION'));

ALTER TABLE graph_sync_job DROP CONSTRAINT IF EXISTS uk_graph_sync_job_type;
ALTER TABLE graph_sync_job DROP CONSTRAINT IF EXISTS uk_graph_sync_job_target;
ALTER TABLE graph_sync_job ADD CONSTRAINT uk_graph_sync_job_target UNIQUE (tenant_id, ontology_id, kind, target_id);
