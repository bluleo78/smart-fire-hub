-- V184: refresh_token 에 회전 기록(replay_key_hash, successor_issued_at)을 더한다 (WD-2055) — PG V184 과 짝(MigrationParityTest).
--
-- 대상·이유는 PG V184 과 같다: 갱신 응답을 잃은 새로고침이 옛 토큰으로 다시 왔을 때 같은 후속 토큰을 돌려주기 위한 기록이다.
--
-- PG 와 다른 표기는 V173 짝과 같다: 열 주석은 만들지 않고, 열 추가는 USER_TAB_COLUMNS 를 확인하는 멱등 블록으로 쓴다
-- (Tibero DDL 은 암묵 커밋이라 중간 실패 뒤 다시 돌릴 때 이미 있는 열은 건너뛰어야 한다).
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM USER_TAB_COLUMNS
   WHERE TABLE_NAME = 'REFRESH_TOKEN' AND COLUMN_NAME = 'REPLAY_KEY_HASH';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE refresh_token ADD (replay_key_hash VARCHAR2(64))';
  END IF;

  SELECT COUNT(*) INTO n FROM USER_TAB_COLUMNS
   WHERE TABLE_NAME = 'REFRESH_TOKEN' AND COLUMN_NAME = 'SUCCESSOR_ISSUED_AT';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE refresh_token ADD (successor_issued_at TIMESTAMP)';
  END IF;
END;
/
