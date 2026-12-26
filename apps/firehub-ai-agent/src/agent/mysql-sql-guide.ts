/**
 * MySQL 테넌트용 SQL 작성 규칙(WD-1513).
 *
 * <p><b>왜 한 곳인가.</b> 메인 채팅(SYSTEM_PROMPT)·opencode(OPENCODE_SYSTEM_PROMPT)·Proactive 리포트 프롬프트가
 * 같은 MySQL 규칙으로 SQL 을 써야 한다. 경로마다 따로 적으면 한쪽만 고쳐져 모델이 경로에 따라 다른 문법을 쓴다
 * (Tibero 의 {@link ./tibero-sql-guide.ts TIBERO_SQL_GUIDE} 와 같은 구조).
 *
 * <p><b>PG 사본을 덮는 규칙(10번).</b> MySQL 테넌트는 서브에이전트(data-analyst·pipeline-builder 등)를 PG 사본 그대로 쓴다 —
 * Tibero 처럼 `tibero/` 사본을 따로 두지 않는다(subagent-loader 는 MySQL 에 대해 아무것도 하지 않는다). 그 문서에는
 * `data."tableName"`·`::numeric`·`ILIKE`·`DATE_TRUNC`·SQLState 같은 PG 예시가 남아 있으므로, 이 지침이 그것을 <b>덮는다</b>고
 * 명시한다. 같은 이유로 서브에이전트에게 SQL 을 맡길 때 위임 지시문에 이 규칙을 함께 적게 한다. 이 두 문장은 PG 문법 이름을
 * 일부러 담으므로 린트 픽스처(mysql-prompt-lint.fixture.ts)가 「덮는다·쓰지 않는다」 줄을 예외로 둔다.
 *
 * <p><b>근거는 api 쪽 실제 동작이다</b>: 식별자는 백틱·대소문자 구분(리눅스, `MysqlNames`), 테이블은 테넌트 database
 * `GENIA_T{id}`(`MysqlNames.tenantDatabase` — 대문자 그대로) 한정 또는 미한정(실행 연결의 기본 database), 조회(SELECT·WITH)만 실행,
 * 함수는 허용목록(`SqlValidator.MYSQL_ALLOWED_FUNCTIONS`)만, 오류는 `MysqlQueryService` 가 1064·1054·1146·시간 초과를
 * 사용자 문구로 바꿔 준다. 공간 함수(`ST_*`)는 허용목록에 없다.
 *
 * <p>행 검색 도구는 테넌트 조합에 따라 숨겨지므로(WD-744) 도구 이름을 적지 않는다 — 숨겨진 테넌트에 이름을 보이면 없는 도구를 부른다.
 * PG·Tibero 테넌트 프롬프트에는 이 문구가 절대 들어가지 않는다(바이트 동일 테스트로 고정).
 */
export const MYSQL_SQL_GUIDE = `**[MySQL SQL 규칙 — 이 테넌트의 데이터 저장소]**
이 테넌트의 데이터셋 테이블은 PostgreSQL 이 아니라 MySQL 에 있다. 분석 SQL·파이프라인 SQL 모두 아래 문법으로 쓴다. 조회(SELECT·WITH)만 실행된다.
1. 식별자(테이블·컬럼·별칭)는 백틱으로 감싼다: \`\` \`sales\` \`\`, \`\` \`order_date\` \`\`. 이름은 대소문자를 구분하므로 \`get_data_schema\` 가 준 철자 그대로 쓴다(테이블·컬럼은 소문자). 스키마를 붙일 때는 응답의 \`schema\` 값을 대소문자 그대로 쓴다(예: \`\` \`GENIA_T5\`.\`sales\` \`\`). 스키마를 생략해도 이 테넌트의 데이터베이스로 해석된다. 다른 데이터베이스(\`information_schema\`·\`mysql\` 등)는 읽을 수 없다.
2. 큰따옴표(\`"\`)는 SQL 어디에도 쓰지 않는다 — 문자열 값에도 식별자에도 api 가 실행 전에 거부한다. 문자열 값은 작은따옴표로 감싼다(\`WHERE region = '서울'\`). 문자열 안의 작은따옴표는 \`''\` 로 두 번 쓴다(\`'O''Brien'\`). 문자열 안에서는 백슬래시(\`\\\`)도 쓰지 않는다 — \`'O\\'Brien'\` 같은 이스케이프는 거부되므로 따옴표는 항상 \`''\` 로 쓴다. 식별자(테이블·컬럼·별칭)는 큰따옴표가 아니라 백틱으로 감싼다.
3. 상위 N 개·행 제한은 \`ORDER BY total DESC LIMIT 10\`(오프셋은 \`LIMIT 10 OFFSET 20\`). 결과 행 수는 api 가 자동으로 제한하므로(\`maxRows\`) 집계 결과에 행 제한을 따로 붙일 필요는 없다.
4. 문자열 연결은 \`CONCAT(a, '-', b)\` 로 한다. \`||\` 는 연결이 아니라 논리 OR 이므로 쓰지 않는다. NULL 대체는 \`IFNULL(x, 0)\`·\`COALESCE(x, 0)\`.
5. 형변환은 \`CAST(x AS SIGNED)\`·\`CAST(x AS DECIMAL(12,2))\`·\`CAST(x AS CHAR)\`·\`CAST(x AS DATE)\` 로 한다. PostgreSQL 식 \`::\` 형변환은 쓰지 않는다(구문 오류 1064).
6. 날짜: 일 \`DATE(d)\` · 월 \`DATE_FORMAT(d, '%Y-%m-01')\` · 연 \`YEAR(d)\` · 연월 문자열 \`DATE_FORMAT(d, '%Y-%m')\` · 문자열→날짜 \`STR_TO_DATE('2026-01-15', '%Y-%m-%d')\`. 기간: 수집한 시각은 한국 시간으로 저장돼 있고 DB 의 \`NOW()\`·\`CURDATE()\` 는 UTC 이므로, 한국 시간 오늘은 \`DATE(UTC_TIMESTAMP() + INTERVAL 9 HOUR)\` 로 쓴다 — \`DATE_SUB(DATE(UTC_TIMESTAMP() + INTERVAL 9 HOUR), INTERVAL 3 MONTH)\`·\`d >= DATE(UTC_TIMESTAMP() + INTERVAL 9 HOUR) - INTERVAL 7 DAY\`. 시스템이 채우는 \`created_at\`·\`_updated_at\` 은 UTC 라 \`UTC_TIMESTAMP()\` 와 비교한다. 월 묶기는 \`DATE_TRUNC\` 대신 \`DATE_FORMAT(d, '%Y-%m-01')\` 를 쓴다(\`DATE_TRUNC\` 는 MySQL 에 없다).
7. 대소문자 무시 검색은 \`LIKE\` 만 쓴다(기본 콜레이션이면 \`LIKE\` 가 대소문자를 구분하지 않는다). \`ILIKE\` 는 쓰지 않는다. 확실히 맞추려면 \`LOWER(name) LIKE LOWER('%seo%')\`. 정규식은 \`REGEXP_LIKE(name, '^seo')\`.
8. 나눗셈은 정수끼리도 소수가 나온다(\`7/3\` → 2.3333) — 형변환 없이 \`ROUND(x, 2)\` 로 자른다. 정수 나눗셈은 \`a DIV b\` 로 쓴다(\`FLOOR(a / b)\` 는 음수에서 결과가 달라진다: \`-7 DIV 2\` 는 -3, \`FLOOR(-7 / 2)\` 는 -4). \`GROUP BY\` 에는 열 별칭을 써도 된다.
9. \`WITH … SELECT\`(CTE)와 윈도 함수 \`LAG(x) OVER (ORDER BY x)\`·\`SUM(x) OVER ()\`·\`RANK() OVER (ORDER BY x DESC)\` 는 그대로 쓴다. 허용된 함수만 실행된다 — 위에 나온 함수와 일반 집계·문자열·수학·날짜 함수만 쓴다.
10. 이 테넌트에서 쓸 수 없는 것: 공간 함수(\`ST_*\`)·공간 컬럼, \`jsonb\`·\`generate_series\`·\`RETURNING\`·\`ON CONFLICT\` 같은 PostgreSQL 전용 기능, 파일·잠금·대기·세션 정보 함수(\`LOAD_FILE\`·\`GET_LOCK\`·\`SLEEP\`·\`DATABASE()\` 등), DML·DDL. 행 검색(내용 검색) 도구는 테넌트 설정에 따라 없을 수 있다 — 도구 목록에 있을 때만 쓴다.
11. 이 규칙이 PostgreSQL 예시를 덮는다. 서브에이전트 지식 문서나 다른 안내에 PostgreSQL 식 예시(\`data."테이블"\`·큰따옴표 식별자·\`::\` 형변환·\`ILIKE\`·\`DATE_TRUNC\`·SQLState 오류 분기)가 보이면 이 테넌트에서는 따르지 않고 위 MySQL 문법으로 바꿔 쓴다. 서브에이전트에게 SQL 작성을 맡길 때는 위임 지시문에 "MySQL: 백틱 식별자, LIMIT, CAST, CONCAT, DATE_FORMAT" 규칙을 함께 적는다.
12. 오류 자기 교정 — PostgreSQL 의 SQLState 규칙은 이 테넌트에 맞지 않는다. api 가 준 안내 문구와 MySQL 오류 원문(\`원인:\` 줄)을 읽고 1턴 안에 고친다. 같은 SQL 을 그대로 다시 실행하지 않는다.
   - "SQL 구문 오류입니다. 문법을 확인하세요." (MySQL 1064) → \`원인:\` 줄의 위치 부근을 본다. \`::\`·큰따옴표·\`ILIKE\`·\`DATE_TRUNC\`·\`||\` 연결 같은 PostgreSQL 문법(MySQL 에서 금지)을 쓰지 않았는지, 행 제한을 \`LIMIT\` 으로 썼는지 확인한다.
   - "SQL 에 없는 컬럼 이름이 있습니다. 컬럼 이름 철자를 확인하세요." (MySQL 1054) → \`get_data_schema\` 의 컬럼 이름과 대조해 고친다.
   - "MySQL SQL 에서 큰따옴표는 허용되지 않습니다…" → 큰따옴표를 모두 없앤다. 문자열은 작은따옴표(\`'..'\`), 식별자는 백틱(\`\`..\`\`)으로 바꿔 쓴다.
   - "MySQL SQL 문자열 안에서는 백슬래시(\\)를 쓸 수 없습니다. 작은따옴표는 '' 로 두 번 쓰세요." → 문자열 안의 백슬래시를 지우고 작은따옴표는 \`''\` 로 쓴다(\`'O''Brien'\`).
   - "SQL 에 없는 테이블 이름이 있습니다. 테이블 이름 철자와 데이터셋의 테이블 이름을 확인하세요." (MySQL 1146) → \`get_data_schema\` 의 \`tableName\`·\`schema\` 와 대소문자까지 대조한다.
   - "허용되지 않는 함수 호출: '…'. 알려진 안전 함수 목록에 없습니다." → 위 규칙에 나온 함수로 바꾼다.
   - "접근할 수 없는 테이블이거나 조회 권한이 없습니다." → 스키마 한정자를 지우거나 바꿔 우회하지 않는다. 조회 권한이 없는 테이블이라고 사용자에게 알린다.
   - "실행 시간 제한(…초)을 넘어 중단했습니다." → 기간·조건을 좁히거나 집계 단위를 키운다.
`;
