# 허용 목록 고아 데이터셋 복구 런북 (WD-1410)

허용 목록이 필수인 보안 등급(`allowlist_required`)의 데이터셋을 **실제로 열람할 수 있는 사람이 0명**이 된 상태(이하 고아 데이터셋)를 찾고 되살리는 절차.

## 1. 왜 생기는가

허용 목록 항목 제거·역할 삭제·역할 등급 낮추기는 서버가 「열람자가 0명이 되는가」를 판정해 막는다. 그러나 아래 경로는 허용 목록을 건드리지 않고 열람자만 줄이므로 막지 않는다. 항목은 남아 있어도 그 항목으로는 아무도 볼 수 없게 된다.

- 사용자의 역할을 바꾸거나 떼어 내 등급 자격(rank)이 데이터셋 등급보다 낮아진 경우
- 항목 역할의 구성원이 테넌트에서 제거(멤버십이 ACTIVE 아님)되어 역할이 빈 경우
- 항목 사용자·구성원의 계정이 비활성화된 경우

열람 규칙: 사용자 rank >= 데이터셋 등급 rank 이고, (허용 목록 필수가 아니거나, 본인 항목이거나, 보유 역할이 항목이거나, (등급의 「ADMIN 우회」 켜짐 이고 시스템 ADMIN 역할 보유)). 사용자 rank 는 활성 계정 + ACTIVE 멤버십 + 이 테넌트 `user_role` 역할의 등급 rank 최댓값이다.

## 2. 고아 데이터셋 찾기

허용 목록 필수 등급 데이터셋 중, 허용 목록 항목(사용자 항목·역할 항목)으로 열람 조건을 통과하는 ACTIVE 사용자가 0명인 것을 돌려준다. 「ADMIN 우회」는 일부러 계산하지 않는다 — 우회가 꺼지면 열람자가 사라지는 데이터셋(복구 단계 1 이 임시로 열어 주는 대상)을 찾기 위해서다.

아래 SQL 은 PostgreSQL 기준이다(Tibero 는 사용자 테이블명·불리언 열 표현이 달라 그대로 쓸 수 없다).

```sql
-- 주의: 이 SQL 은 서버 판정(DatasetViewerService / DatasetAccessPolicy.canView)의 복사본이다. 열람 규칙이 바뀌면 이 SQL 도 함께 고친다.
SELECT d.tenant_id,
       d.id   AS dataset_id,
       d.name AS dataset_name,
       sl.name AS level_name
FROM dataset d
JOIN security_level sl ON sl.id = d.security_level_id
WHERE sl.allowlist_required
  AND NOT EXISTS (
    SELECT 1
    FROM "user" u
    JOIN membership m
      ON m.user_id = u.id AND m.tenant_id = d.tenant_id AND m.status = 'ACTIVE'
    WHERE u.is_active
      -- 사용자 rank = 이 테넌트 역할이 가진 등급 rank 의 최댓값
      AND (SELECT MAX(rsl.rank)
             FROM user_role ur
             JOIN role r ON r.id = ur.role_id
             JOIN security_level rsl ON rsl.id = r.max_security_level_id
            WHERE ur.user_id = u.id AND ur.tenant_id = d.tenant_id) >= sl.rank
      -- 본인 항목이거나 보유 역할이 항목
      AND EXISTS (
        SELECT 1
        FROM dataset_access_grant g
        WHERE g.dataset_id = d.id
          AND (g.user_id = u.id
               OR g.role_id IN (SELECT ur2.role_id
                                  FROM user_role ur2
                                 WHERE ur2.user_id = u.id AND ur2.tenant_id = d.tenant_id))
      )
  )
ORDER BY d.tenant_id, d.id;
```

운영 DB 는 테이블에 RLS 가 걸려 있어 일반 앱 계정으로는 현재 테넌트 행만 보인다. 전 테넌트를 보려면 RLS 를 우회하는 관리 계정으로 접속하거나 테넌트별로 트랜잭션 안에서 `SET LOCAL app.tenant_id = '<테넌트 id>'`(또는 `SELECT set_config('app.tenant_id', '<테넌트 id>', true)`)를 설정한 뒤 조회한다. `SET LOCAL` 은 그 트랜잭션이 끝나면 풀려 세션 전체에 테넌트 설정이 남지 않는다 — 일반 `SET` 으로 걸어 두면 같은 연결(특히 커넥션 풀)에서 이어지는 다른 조회가 엉뚱한 테넌트 범위로 돌 수 있다.

```sql
BEGIN;
SET LOCAL app.tenant_id = '<테넌트 id>';
-- 위 2번 절 SELECT 실행
COMMIT;
```

## 3. 복구 3단계

고아 데이터셋은 허용 목록이 비어 있는 것과 같아 일반 사용자는 열 수 없다. 시스템 ADMIN 의 우회를 임시로 켜서 허용 목록을 고친다.

1. 테넌트 ADMIN 이 관리자 설정의 「데이터 보안」 탭에서 해당 등급의 「ADMIN 우회」를 켠다. (그 등급의 허용 목록 필요가 켜져 있어야 하고, ADMIN 역할의 등급 자격이 데이터셋 등급 이상이어야 한다.)
2. ADMIN 이 고아 데이터셋을 열어 「보안」 탭에서 허용 목록에 실제 열람 가능한 사용자(활성·ACTIVE 멤버·등급 충족)나 구성원이 있는 역할을 추가한다.
3. 「ADMIN 우회」를 다시 끈다. 2번 절 SQL 을 다시 돌려 해당 데이터셋이 사라졌는지 확인한다.

우회를 켜 둔 동안은 그 등급의 다른 데이터셋도 ADMIN 에게 열리므로, 단계 2 를 마치면 바로 끈다.
