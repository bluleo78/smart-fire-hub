-- V181: Slack 연결 본인 확인 (WD-2017) — Tibero V181(DDL·정책)·V181.1(DML)·V181.2(색인)와 짝(MigrationParityTest).
--
-- 왜: 지금은 남의 Slack 회원 ID 를 적어도 그대로 연결돼 그 사람 앞으로 알림이 가고 그 사람의 대화가 내 계정으로 처리된다. 그 Slack 계정으로 보낸
-- 6자리 코드를 넣어야 연결되게 하고, 확인 없이 만든 기존 연결은 UNVERIFIED 로 내려 다시 확인받는다.
--
-- slack_link_code — 진행 중인 확인 코드. (테넌트, 사용자, 워크스페이스)당 한 행이고 새 코드가 옛 코드를 덮는다.
--   code_hash       — 코드 원문은 저장하지 않는다(PasswordEncoder 해시).
--   failed_attempts — 확인 시도 횟수. 5 가 되면 그 코드는 쓸 수 없다.
-- slack_link_send — 코드를 보낸 기록. 요청한 사람·받는 Slack ID 각각의 1시간 발송 상한을 센다.
--
-- RLS 는 V102 표준 형태. FORCE ROW LEVEL SECURITY 금지. app_tenant 권한은 V83 의 ALTER DEFAULT PRIVILEGES 가 부여한다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS slack_link_code (
  id               bigserial    PRIMARY KEY,
  tenant_id        bigint       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint REFERENCES tenant(id) ON DELETE CASCADE,
  user_id          bigint       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workspace_id     bigint       NOT NULL REFERENCES slack_workspace(id) ON DELETE CASCADE,
  external_user_id varchar(255) NOT NULL,
  display_address  varchar(255),
  code_hash        varchar(100) NOT NULL,
  expires_at       timestamptz  NOT NULL,
  failed_attempts  int          NOT NULL DEFAULT 0,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT uk_slack_link_code UNIQUE (tenant_id, user_id, workspace_id)
);

CREATE TABLE IF NOT EXISTS slack_link_send (
  id               bigserial    PRIMARY KEY,
  tenant_id        bigint       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint REFERENCES tenant(id) ON DELETE CASCADE,
  user_id          bigint       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workspace_id     bigint       NOT NULL REFERENCES slack_workspace(id) ON DELETE CASCADE,
  external_user_id varchar(255) NOT NULL,
  sent_at          timestamptz  NOT NULL
);

-- 요청한 사람 기준·받는 Slack ID 기준 횟수 세기와 오래된 기록 정리.
CREATE INDEX IF NOT EXISTS idx_slack_link_send_requester ON slack_link_send (tenant_id, user_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_slack_link_send_recipient ON slack_link_send (tenant_id, workspace_id, external_user_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_slack_link_send_sent_at ON slack_link_send (tenant_id, sent_at);

ALTER TABLE slack_link_code ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slack_link_code_tenant_isolation ON slack_link_code;
CREATE POLICY slack_link_code_tenant_isolation ON slack_link_code
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

ALTER TABLE slack_link_send ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slack_link_send_tenant_isolation ON slack_link_send;
CREATE POLICY slack_link_send_tenant_isolation ON slack_link_send
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 연결 상태에 UNVERIFIED(본인 확인 전)를 더한다.
ALTER TABLE user_channel_binding DROP CONSTRAINT IF EXISTS chk_binding_status;
ALTER TABLE user_channel_binding ADD CONSTRAINT chk_binding_status
  CHECK (status IN ('ACTIVE','TOKEN_EXPIRED','REVOKED','UNVERIFIED'));

-- 확인 없이 만든 Slack 연결은 다시 확인받는다. 색인보다 먼저라 같은 Slack ID 의 ACTIVE 중복이 있어도 색인이 만들어진다.
UPDATE user_channel_binding
   SET status = 'UNVERIFIED', updated_at = now()
 WHERE channel_type = 'SLACK' AND status IN ('ACTIVE','TOKEN_EXPIRED');

-- 한 Slack 계정의 ACTIVE 연결은 하나뿐이다.
CREATE UNIQUE INDEX IF NOT EXISTS uk_slack_active_external_user
    ON user_channel_binding (workspace_id, external_user_id) WHERE channel_type = 'SLACK' AND status = 'ACTIVE';
