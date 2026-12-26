-- V185: 스텝 실행이 다룬 데이터셋 기록 (WD-2065) — Tibero V185 와 짝(MigrationParityTest).
--
-- 왜: 옛 실행의 원문 오류·로그를 지금 스텝 정의로 판정하면 스텝을 고치는 것만으로 공개 여부가 바뀐다. 그 실행이 실제로 다룬
-- 데이터셋을 남겨 두고 그것으로 판정한다.
--
-- 열:
--   dataset_id        — 다룬 데이터셋. FK 를 걸지 않는다 — 데이터셋이 지워진 뒤에도 남아야 한다.
--   table_name        — 기록 때의 data 스키마 테이블 이름(dataset.table_name 과 같은 타입). 지워진 뒤 삭제 기록(V183)을 찾는 열쇠다.
--   security_level_id — 기록 때의 보안 등급. 그 등급이 뒤에 지워지면 NULL(등급 삭제를 막지 않는다 — NULL 은 테넌트 관리자만 본다).
--   superseded        — 그 데이터셋(자동 생성 임시 데이터셋)이 그 뒤 다시 채워지며 시스템에 의해 열람 범위가 넓어졌다. 기록한 내용은
--                       이미 없으므로 지워진 데이터셋처럼 판정한다(지금 등급·목록 판정도 함께 통과해야 보인다).
--
-- 이 마이그레이션 전의 실행은 채우지 않는다 — 당시 무엇을 다뤘는지 알 수 없다.
--
-- RLS 는 V102 표준 형태. FORCE ROW LEVEL SECURITY 금지. app_tenant 권한은 V83 의 ALTER DEFAULT PRIVILEGES 가 부여한다.
-- 스텝 실행 FK 생성이 pipeline_step_execution 에 잠금을 걸므로 오래 기다리지 않고 실패하게 둔다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS pipeline_step_execution_dataset (
  tenant_id         bigint       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint REFERENCES tenant(id) ON DELETE CASCADE,
  step_execution_id bigint       NOT NULL CONSTRAINT step_exec_dataset_step_execution_id_fkey REFERENCES pipeline_step_execution(id) ON DELETE CASCADE,
  dataset_id        bigint       NOT NULL,
  table_name        varchar(100) NOT NULL,
  security_level_id bigint       CONSTRAINT step_exec_dataset_security_level_id_fkey REFERENCES security_level(id) ON DELETE SET NULL,
  superseded        boolean      NOT NULL DEFAULT false,
  CONSTRAINT pipeline_step_execution_dataset_pkey PRIMARY KEY (step_execution_id, dataset_id)
);

ALTER TABLE pipeline_step_execution_dataset ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pipeline_step_execution_dataset_tenant_isolation ON pipeline_step_execution_dataset;
CREATE POLICY pipeline_step_execution_dataset_tenant_isolation ON pipeline_step_execution_dataset
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 등급 삭제 때 FK(SET NULL)가 자식 행을 찾는 인덱스. 스텝 실행 쪽은 기본 키의 선두 열이 맡는다.
CREATE INDEX IF NOT EXISTS idx_step_exec_dataset_level ON pipeline_step_execution_dataset (security_level_id);
-- TEMP 가 넓어질 때 그 데이터셋의 앞선 기록을 찾아 superseded 로 바꾸는 인덱스.
CREATE INDEX IF NOT EXISTS idx_step_exec_dataset_dataset ON pipeline_step_execution_dataset (dataset_id);
