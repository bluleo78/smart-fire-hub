-- V176: 그래프 반영 작업 테이블 (WD-1670) — Tibero V176 과 짝(MigrationParityTest).
--
-- 왜: 엔티티 타입을 지우거나 이름을 바꿀 때 Neo4j 노드를 같은 요청 안에서 동기로 고치면, 노드가 수만 개일 때 요청이 오래 걸리고
-- 그래프 저장소가 잠깐 내려가 있으면 타입 편집 자체가 실패하거나 둘이 어긋난다. 그래서 타입 편집은 PG 트랜잭션에서 이 테이블에 "반영할 일"만
-- 적고(notification_outbox·vector_outbox 와 같은 아웃박스), 커밋 뒤 워커(GraphSyncJobWorker)가 ai-agent 를 불러 그래프를 맞춘다.
--
-- 열:
--   ontology_id          — 대상 온톨로지. FK ON DELETE CASCADE(온톨로지가 지워지면 대기 작업도 함께 지운다).
--   entity_type_id       — 대상 타입 id. FK 를 두지 않는다 — 삭제된 타입의 노드 정리도 이 행이 맡기 때문이다.
--   status               — PENDING(대기) · RUNNING(워커가 집음) · DONE(반영 끝). 타입마다 행 하나(유일키)라 DONE 행도 남겨 둔다.
--   attempt_count        — 연속 실패 횟수. 다음 시도 시각은 next_attempt_at 에 지수 물러남으로 적는다.
--   last_error·last_error_at — 마지막 실패 내용(운영 확인용).
--   claimed_at·claimed_by — RUNNING lease(집은 시각·워커 id). lease 가 지난 RUNNING 은 워커가 PENDING 으로 회수한다.
--   generation           — 세대. 편집(enqueue)할 때마다 +1.
--   claimed_generation   — 워커가 집을 때의 generation. 끝낼 때 지금 generation 과 다르면 실행 중 다시 편집된 것이라 PENDING 으로 되돌려 다시 돌린다.
--   requested_by_user_id — 요청 사용자. 워커에는 SecurityContext 가 없어 ai-agent 호출 신원을 여기서 만든다.
--
-- 유일키 (tenant_id, ontology_id, entity_type_id): 같은 타입을 다시 편집하면 새 행이 아니라 그 행을 PENDING 으로 되돌린다.
-- RLS 는 V102 표준 형태 (a). FORCE ROW LEVEL SECURITY 금지. app_tenant 권한은 V83 의 ALTER DEFAULT PRIVILEGES 가 부여한다.
-- 워커는 TenantScopedRunner.forEachActiveTenant 로 테넌트마다 폴링한다.
--
-- Tibero 짝: db/migration-tibero/V176 (MigrationParityTest).
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS graph_sync_job (
  id                   bigserial    PRIMARY KEY,
  tenant_id            bigint       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint REFERENCES tenant(id) ON DELETE CASCADE,
  ontology_id          bigint       NOT NULL REFERENCES ontology(id) ON DELETE CASCADE,
  entity_type_id       bigint       NOT NULL,
  status               varchar(16)  NOT NULL DEFAULT 'PENDING',
  attempt_count        int          NOT NULL DEFAULT 0,
  next_attempt_at      timestamptz  NOT NULL DEFAULT now(),
  last_error           text,
  last_error_at        timestamptz,
  claimed_at           timestamptz,
  claimed_by           varchar(64),
  claimed_generation   bigint,
  generation           bigint       NOT NULL DEFAULT 1,
  requested_by_user_id bigint,
  created_at           timestamptz  NOT NULL DEFAULT now(),
  updated_at           timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT uk_graph_sync_job_type UNIQUE (tenant_id, ontology_id, entity_type_id),
  CONSTRAINT chk_graph_sync_job_status CHECK (status IN ('PENDING','RUNNING','DONE'))
);

ALTER TABLE graph_sync_job ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS graph_sync_job_tenant_isolation ON graph_sync_job;
CREATE POLICY graph_sync_job_tenant_isolation ON graph_sync_job
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 워커가 테넌트별로 집을 작업(상태·다음 시도 시각)을 찾는 인덱스.
CREATE INDEX IF NOT EXISTS idx_graph_sync_job_pick ON graph_sync_job (tenant_id, status, next_attempt_at);
-- ontology_id FK(CASCADE 삭제) 가 자식 행을 찾는 인덱스.
CREATE INDEX IF NOT EXISTS idx_graph_sync_job_ontology ON graph_sync_job (ontology_id);
