-- V180.1: Tibero 전용 — 워크스페이스 없는 채널 연결의 유일 색인 생성(WD-2024). V180(중복 정리 DML) 뒤에 돈다.
-- (PG 는 V180 한 파일에 정리와 색인이 같이 있다 — Tibero 는 DML·DDL 을 한 파일에 섞지 않는 규칙이라 쪼갰다: ADR 0001 「Tibero 마이그레이션 작성 규칙」.)
-- PG 짝 마이그레이션은 없다 — MigrationParityTest.TIBERO_ONLY 에 올려 둔다.
--
-- 부분 색인이 없어 CASE 함수 색인을 쓴다(V155 의 uk_user_channel 과 같은 방식) — workspace_id 가 있는 행은 키가 모두 NULL 이라 색인되지 않는다.
-- 멱등 블록(V174.1 과 같은 방식) — Tibero DDL 은 암묵 커밋이라 중간에 실패해도 다시 돌려 안전하다. 색인이 이미 있으면 건너뛴다.
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM USER_INDEXES WHERE INDEX_NAME = 'UK_USER_CHANNEL_NO_WORKSPACE';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX uk_user_channel_no_workspace ON user_channel_binding (CASE WHEN workspace_id IS NULL THEN tenant_id END, CASE WHEN workspace_id IS NULL THEN user_id END, CASE WHEN workspace_id IS NULL THEN channel_type END)';
  END IF;
END;
/
