-- V174.1: Tibero 전용 — 데이터셋 카테고리 이름 대소문자 무시 유일 인덱스 생성(WD-1314). V174(병합 DML) 뒤에 돈다.
-- (PG 는 V174 한 파일에 병합과 인덱스가 같이 있다 — Tibero 는 DML·DDL 을 한 파일에 섞지 않는 규칙이라 쪼갰다: ADR 0001 「Tibero 마이그레이션 작성 규칙」.)
-- PG 짝 마이그레이션은 없다 — MigrationParityTest.TIBERO_ONLY 에 올려 둔다.
--
-- 멱등 블록(V156 과 같은 방식) — Tibero DDL 은 암묵 커밋이라 중간에 실패해도 다시 돌려 안전하다. 인덱스가 이미 있으면 건너뛴다.
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM USER_INDEXES WHERE INDEX_NAME = 'UQ_DATASET_CATEGORY_TENANT_LOWER_NAME';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX uq_dataset_category_tenant_lower_name ON dataset_category (tenant_id, LOWER(name))';
  END IF;
END;
/
