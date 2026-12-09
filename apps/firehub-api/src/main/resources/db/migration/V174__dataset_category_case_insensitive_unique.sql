-- V174: 데이터셋 카테고리 이름을 대소문자 무시로 유일하게 만든다 (WD-1314).
--
-- 왜 필요한가: 카테고리 이름 중복 금지는 대소문자를 무시하는 규칙인데(WD-241), 서버가 목록을 읽어 비교한 뒤 넣는 방식이라
-- 동시에 들어온 Abc·ABC 같은 변형은 모두 통과했다. 태그에 쓴 V155 와 같은 방식으로 DB 가 마지막 방어선이 되게 한다.
--
-- 병합 기준은 서비스의 중복 규칙(JooqDatasetCategoryRepository 의 lower(trim(name)))과 같다 — 앞뒤 공백만 다른 예전 행(" Abc"·"abc")도 한 행으로 합친다.
-- 새 이름은 서비스가 항상 trim 해 저장하므로 인덱스는 lower(name) 그대로 둔다.
--
-- 1) 이미 생긴 변형을 가리키는 데이터셋은 테넌트별로 가장 먼저 만든 행(id 가 가장 작은 행)으로 옮긴다 — FK 위반 방지.
-- 2) 변형 행은 지우고 가장 먼저 만든 행만 남긴다 — 사용자가 처음 고른 표기를 지킨다.
-- 3) (tenant_id, lower(name)) 유일 인덱스로 이후 동시 요청도 DB 에서 하나만 들어가게 한다.
UPDATE dataset d
SET category_id = (
    SELECT MIN(k.id)
    FROM dataset_category k, dataset_category c
    WHERE c.id = d.category_id
      AND k.tenant_id = c.tenant_id
      AND lower(trim(k.name)) = lower(trim(c.name)))
WHERE d.category_id IN (
    SELECT c.id
    FROM dataset_category c
    WHERE EXISTS (
        SELECT 1 FROM dataset_category k
        WHERE k.tenant_id = c.tenant_id
          AND lower(trim(k.name)) = lower(trim(c.name))
          AND k.id < c.id));

DELETE FROM dataset_category c
WHERE EXISTS (
    SELECT 1 FROM dataset_category k
    WHERE k.tenant_id = c.tenant_id
      AND lower(trim(k.name)) = lower(trim(c.name))
      AND k.id < c.id);

CREATE UNIQUE INDEX uq_dataset_category_tenant_lower_name ON dataset_category (tenant_id, lower(name));
