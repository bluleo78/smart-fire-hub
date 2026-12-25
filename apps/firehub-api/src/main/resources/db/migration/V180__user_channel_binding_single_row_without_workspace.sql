-- V180: 워크스페이스 없는 채널 연결(KAKAO·EMAIL)을 (테넌트, 사용자, 채널)당 한 행으로 만든다 (WD-2024).
--
-- 왜 필요한가: uk_user_channel 은 workspace_id 가 NULL 인 행을 서로 다른 값으로 보아, 만료 표시·재연결이 upsert 될 때마다 새 행이 쌓였다.
-- 원래의 ACTIVE 행이 남아 설정은 「연결됨」인데 발송은 계속 실패했다.
--
-- 정리 기준: (tenant_id, user_id, channel_type)마다 ACTIVE 우선 → created_at 최신 → id 최신인 한 행만 남긴다.
-- 그 밖의 행(workspace_id 가 있는 Slack)은 건드리지 않는다.
-- 정리 뒤 부분 유일 색인으로 DB 가 규칙을 지킨다.
DELETE FROM user_channel_binding b
WHERE b.workspace_id IS NULL
  AND EXISTS (
    SELECT 1 FROM user_channel_binding k
    WHERE k.workspace_id IS NULL
      AND k.tenant_id = b.tenant_id
      AND k.user_id = b.user_id
      AND k.channel_type = b.channel_type
      AND (
        (k.status = 'ACTIVE' AND b.status <> 'ACTIVE')
        OR (
          (CASE WHEN k.status = 'ACTIVE' THEN 1 ELSE 0 END)
            = (CASE WHEN b.status = 'ACTIVE' THEN 1 ELSE 0 END)
          AND (k.created_at > b.created_at
            OR (k.created_at = b.created_at AND k.id > b.id)))));

CREATE UNIQUE INDEX IF NOT EXISTS uk_user_channel_no_workspace
    ON user_channel_binding (tenant_id, user_id, channel_type) WHERE workspace_id IS NULL;
