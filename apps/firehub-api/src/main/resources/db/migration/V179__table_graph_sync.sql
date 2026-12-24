-- V179: 표 데이터 자동 그래프 반영 작업 표 (WD-1833) — Tibero V179(DDL·RLS)·V179.1(시드)과 짝(MigrationParityTest).
--
-- 왜: 활성 매핑이 있는 표 데이터셋의 행이 바뀌면 그래프를 자동으로 맞춘다. 쓰는 곳이 이 표에 "반영할 일"만 적고 전용 워커가 처리한다.
-- graph_sync_job 을 함께 쓰지 않는 이유: 그쪽은 온톨로지 FK·한 건씩 도는 워커라 큰 표가 타입 편집 반영을 막는다.
--
-- 열(데이터셋마다 한 행):
--   status             — PENDING(대기) · RUNNING(워커나 채팅이 쥠) · DONE(반영 끝)
--   generation         — 세대. 등록할 때마다 +1. claimed_generation 은 집을 때의 값 — 끝낼 때 다르면 다시 돈다.
--   claim_token        — 실행 식별자. 토큰이 맞는 실행만 심장박동·끝내기를 할 수 있다(죽은 워커의 늦은 완료가 새 실행을 덮지 않게).
--   heartbeat_at       — 마지막 심장박동. 오래 끊기면 회수한다.
--   first_requested_at — 이번 대기 묶음의 첫 요청 시각(디바운스 상한 30초의 기준).
--   row_count          — 마지막으로 센 표 행 수(null=모름). 큰 표를 한 줄로만 보내는 데 쓴다.
--   last_error         — 마지막 실패 내용. 있으면 화면 상태가 실패다.
--   last_changed_by    — 기록용. 권한 판단에 쓰지 않는다.
--
-- RLS 는 V102 표준 형태. FORCE ROW LEVEL SECURITY 금지. app_tenant 권한은 V83 의 ALTER DEFAULT PRIVILEGES 가 부여한다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS table_graph_sync (
  id                 bigserial    PRIMARY KEY,
  tenant_id          bigint       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint REFERENCES tenant(id) ON DELETE CASCADE,
  dataset_id         bigint       NOT NULL REFERENCES dataset(id) ON DELETE CASCADE,
  status             varchar(16)  NOT NULL DEFAULT 'PENDING',
  generation         bigint       NOT NULL DEFAULT 1,
  claimed_generation bigint,
  claim_token        varchar(64),
  heartbeat_at       timestamptz,
  attempt_count      int          NOT NULL DEFAULT 0,
  first_requested_at timestamptz  NOT NULL DEFAULT now(),
  next_attempt_at    timestamptz  NOT NULL DEFAULT now(),
  row_count          bigint,
  progress_rows      bigint       NOT NULL DEFAULT 0,
  last_error         text,
  last_error_at      timestamptz,
  last_synced_at     timestamptz,
  last_changed_by    bigint,
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT uk_table_graph_sync_dataset UNIQUE (tenant_id, dataset_id),
  CONSTRAINT chk_table_graph_sync_status CHECK (status IN ('PENDING','RUNNING','DONE'))
);

ALTER TABLE table_graph_sync ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS table_graph_sync_tenant_isolation ON table_graph_sync;
CREATE POLICY table_graph_sync_tenant_isolation ON table_graph_sync
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 워커가 테넌트별로 집을 작업(상태·다음 시도 시각)을 찾는 인덱스.
CREATE INDEX IF NOT EXISTS idx_table_graph_sync_pick ON table_graph_sync (tenant_id, status, next_attempt_at);
-- dataset_id FK(CASCADE 삭제)가 자식 행을 찾는 인덱스.
CREATE INDEX IF NOT EXISTS idx_table_graph_sync_dataset ON table_graph_sync (dataset_id);

-- 배포 뒤 한 번씩 반영: 이미 활성 매핑이 있는 데이터셋을 즉시 대기로 넣는다. Flyway 는 소유자 계정이라 RLS 를 받지 않고 모든 테넌트를
-- 보므로 tenant_id 를 데이터셋에서 명시한다. 다시 돌려도 안전하다.
INSERT INTO table_graph_sync (tenant_id, dataset_id, first_requested_at, next_attempt_at)
SELECT d.tenant_id, d.id, now(), now()
  FROM dataset_mapping m
  JOIN dataset d ON d.id = m.dataset_id
 WHERE m.status = 'active'
ON CONFLICT (tenant_id, dataset_id) DO NOTHING;
