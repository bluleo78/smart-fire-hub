-- V181.2: Tibero 전용 — 한 Slack 계정의 ACTIVE 연결을 하나로 막는 유일 색인(WD-2017). V181.1(기존 연결 정리 DML) 뒤에 돈다.
-- PG 짝 없음(PG V181 안의 부분 색인) — MigrationParityTest.TIBERO_ONLY 에 올려 둔다.
--
-- 부분 색인이 없어 CASE 함수 색인을 쓴다(V180.1 과 같은 방식) — 조건 밖의 행은 키가 모두 NULL 이라 색인되지 않는다.
-- 멱등 블록 — Tibero DDL 은 암묵 커밋이라 다시 돌려도 안전하게 색인이 있으면 건너뛴다. 실서버 미검증.
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM USER_INDEXES WHERE INDEX_NAME = 'UK_SLACK_ACTIVE_EXTERNAL_USER';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX uk_slack_active_external_user ON user_channel_binding (CASE WHEN channel_type = ''SLACK'' AND status = ''ACTIVE'' AND workspace_id IS NOT NULL AND external_user_id IS NOT NULL THEN workspace_id END, CASE WHEN channel_type = ''SLACK'' AND status = ''ACTIVE'' AND workspace_id IS NOT NULL AND external_user_id IS NOT NULL THEN external_user_id END)';
  END IF;
END;
/
