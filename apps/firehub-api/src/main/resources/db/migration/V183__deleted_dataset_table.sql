-- V183: 지운 데이터셋의 테이블 이름·등급 기록 (WD-2043) — Tibero V183 과 짝(MigrationParityTest).
--
-- 왜: 파이프라인 SQL 스텝이 읽던 데이터셋을 지우면 카탈로그에 남는 것이 없어 "못 보는 데이터셋"과 "없는 테이블"을 가를 수 없다.
-- 데이터셋을 지우는 트랜잭션에서 (테이블 이름, 당시 등급)을 남겨, 없어진 테이블을 읽는 SQL 을 그 등급으로 판정한다.
--
-- 열:
--   table_name        — 지운 데이터셋의 data 스키마 테이블 이름(dataset.table_name 과 같은 타입). 같은 이름이 여러 번 지워지면 행도 여럿.
--   security_level_id — 지울 때의 보안 등급. 그 등급이 뒤에 지워지면 NULL(등급 삭제를 막지 않는다 — NULL 은 테넌트 관리자만 본다).
--
-- 이 마이그레이션 전에 이미 지워진 데이터셋은 채우지 않는다 — 당시 등급을 알 수 없고, 기록이 없는 이름은 테넌트 관리자만 본다.
--
-- RLS 는 V102 표준 형태. FORCE ROW LEVEL SECURITY 금지. app_tenant 권한은 V83 의 ALTER DEFAULT PRIVILEGES 가 부여한다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS deleted_dataset_table (
  id                bigserial    PRIMARY KEY,
  tenant_id         bigint       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint REFERENCES tenant(id) ON DELETE CASCADE,
  table_name        varchar(100) NOT NULL,
  security_level_id bigint       REFERENCES security_level(id) ON DELETE SET NULL,
  deleted_at        timestamptz  NOT NULL DEFAULT now()
);

ALTER TABLE deleted_dataset_table ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deleted_dataset_table_tenant_isolation ON deleted_dataset_table;
CREATE POLICY deleted_dataset_table_tenant_isolation ON deleted_dataset_table
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 테이블 이름으로 기록을 찾는 조회용.
CREATE INDEX IF NOT EXISTS idx_deleted_dataset_table_name ON deleted_dataset_table (tenant_id, table_name);
-- 등급 삭제 때 FK(SET NULL)가 자식 행을 찾는 인덱스.
CREATE INDEX IF NOT EXISTS idx_deleted_dataset_table_level ON deleted_dataset_table (security_level_id);
