-- V184: refresh_token 에 회전 기록(replay_key_hash, successor_issued_at)을 더한다 (WD-2055).
--
-- 왜: 브라우저가 갱신(refresh) 응답을 받기 전에 새로고침하면 새 쿠키를 잃고 옛 토큰으로 다시 갱신해 로그아웃됐다.
--     회전 유예(5초) 안에 같은 재전송 키로 옛 토큰이 다시 오면 같은 후속 토큰을 다시 만들어 주기 위해,
--     회전할 때 그 키의 해시와 후속 토큰 발급 시각을 옛 토큰 행에 적어 둔다.
--
-- 동작: 키 원문은 남기지 않고 SHA-256 hex(64자)만 저장한다. 둘 중 하나라도 NULL 이면 재전송하지 않는다
--       (키 없이 회전한 행, 마이그레이션 이전 행).
--
-- Tibero 짝: db/migration-tibero/V184 (MigrationParityTest).
ALTER TABLE refresh_token
    ADD COLUMN IF NOT EXISTS replay_key_hash VARCHAR(64);

ALTER TABLE refresh_token
    ADD COLUMN IF NOT EXISTS successor_issued_at TIMESTAMP;

COMMENT ON COLUMN refresh_token.replay_key_hash
    IS '회전 때 받은 재전송 키의 SHA-256 hex. NULL 은 재전송하지 않는다.';

COMMENT ON COLUMN refresh_token.successor_issued_at
    IS '회전으로 만든 후속 토큰의 발급 시각(UTC). 같은 후속 토큰을 다시 만드는 데 쓴다.';
