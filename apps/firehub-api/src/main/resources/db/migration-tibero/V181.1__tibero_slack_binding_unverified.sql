-- V181.1: Tibero 전용 — 확인 없이 만든 Slack 연결을 UNVERIFIED 로 내린다(WD-2017). PG 는 V181 한 파일에 있다
-- (Tibero 는 DML·DDL 을 한 파일에 섞지 않는 규칙이라 나눴다: ADR 0001). PG 짝 없음 — MigrationParityTest.TIBERO_ONLY 에 올려 둔다.
-- V181(UNVERIFIED 를 허용하는 CHECK) 뒤, V181.2(유일 색인) 앞에서 돈다. Flyway 는 소유자 세션이라 모든 테넌트를 본다. 다시 돌려도 안전하다.
UPDATE user_channel_binding
   SET status = 'UNVERIFIED', updated_at = SYS_EXTRACT_UTC(SYSTIMESTAMP)
 WHERE channel_type = 'SLACK' AND status IN ('ACTIVE', 'TOKEN_EXPIRED');
