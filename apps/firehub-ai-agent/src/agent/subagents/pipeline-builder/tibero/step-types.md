# 파이프라인 스텝 타입 상세 스펙

> **Tibero 테넌트**: PYTHON 스텝은 입력 표를 `genia_db`(아래 2절)로 읽는다. SQL·API_CALL·AI_CLASSIFY 는 PG 와 같다.

## 1. SQL 스텝

**용도**: SQL 쿼리로 데이터 변환/집계

**필수 필드**:
- scriptType: "SQL"
- scriptContent: SQL 쿼리 (SELECT 문 권장)

**자동 적재 규칙**:
- SELECT 문을 작성하면 결과가 자동으로 출력 데이터셋에 INSERT됨
- INSERT INTO를 직접 작성할 필요 없음 (작성하면 오히려 오류 발생 가능)
- 출력 컬럼은 SELECT 절의 컬럼과 출력 데이터셋의 컬럼이 자동 매칭됨

**스텝 참조 문법**: {{#N}}
- N은 1부터 시작하는 스텝 순서 번호
- 실행 시 해당 스텝의 출력 테이블명으로 치환됨
- 예: `SELECT * FROM {{#1}} WHERE amount > 1000`
- 명시적 테이블은: `genia_t5.tablename` 형식(`get_data_schema` 의 `schema` 로 한정, 따옴표 없이)

**loadStrategy**:
- REPLACE (기본): 기존 데이터 삭제 후 새 데이터 삽입
- APPEND: 기존 데이터에 추가
- MERGE: 출력 데이터셋 PK 기준 upsert (SQL 스텝 전용, 출력 데이터셋에 PK가 있어야 함)

**예시**:
```json
{
  "name": "monthly_agg",
  "scriptType": "SQL",
  "scriptContent": "SELECT TRUNC(order_date, 'MM') AS mon, SUM(amount) AS total FROM genia_t5.sales GROUP BY TRUNC(order_date, 'MM') ORDER BY 1",
  "outputDatasetId": 15,
  "dependsOnStepNames": [],
  "loadStrategy": "REPLACE"
}
```

## 2. PYTHON 스텝

**용도**: Python으로 복잡한 데이터 처리 (API 호출, 데이터 가공 등)

**필수 필드**:
- scriptType: "PYTHON"
- scriptContent: Python 코드

**자동 적재 규칙**:
- stdout에 JSON 배열을 출력하면 자동으로 출력 데이터셋에 적재
- `print(json.dumps([{"col1": "val1", ...}]))` 형식
- stderr는 로그용: `print("진행 중...", file=sys.stderr)`

**pythonConfig.outputColumns**:
- 출력 데이터셋 없이 temp 데이터셋을 자동 생성하려면 정의
- `{ outputColumns: [{ name: "col_name", type: "TEXT" }] }`
- 지원 타입: TEXT, INTEGER, DECIMAL, BOOLEAN, DATE, TIMESTAMP
- stdout JSON의 키 이름이 outputColumns의 name과 일치해야 함

**환경변수** (자동 제공):
- Tibero 테넌트에는 DB 접속용 환경변수가 없다. 입력은 아래 `genia_db` 로 읽는다.

**입력 조회 — `genia_db` (Tibero 테넌트, 설치 없이 `import genia_db`)**:
- DB 접속용 환경변수·PG 드라이버는 이 테넌트에서 쓸 수 없다. 입력 데이터는 조회 도우미로만 읽는다.
- `genia_db.query(sql)` → 결과 전체를 `list[dict]` 로 돌려준다.
- `genia_db.iter_query(sql)` → 행(dict)을 한 줄씩 돌려주는 반복자. 큰 표를 메모리에 다 올리지 않고 읽을 때 쓴다. **동시에 열 수 있는 반복자는 3개까지**이고, 열었으면 끝까지 다 읽거나 `close()`(또는 `contextlib.closing`)로 닫는다. 반복하면서 행마다 느린 처리(행마다 외부 API 호출 등)를 하면 스트림이 시간 초과로 끊겨 `QueryError` 가 나므로, 오래 걸리는 처리는 `query()` 로 먼저 다 받아 두고 하거나 반복자는 지체 없이 읽어 낸다.
- 실패(문법 오류·권한 오류·연결 끊김 등)는 `genia_db.QueryError` 로 나온다. 잡아서 삼키지 말고 그대로 실패시켜 사용자에게 원인이 보이게 한다.
- SQL 은 **Tibero SQL 의 SELECT/WITH 한 문장**(읽기 전용)이다. 표는 SQL 스텝과 같이 스키마로 한정한다: `FROM genia_t5.sales` (`get_data_schema` 의 `schema` 값, 따옴표 없이).
- 이번 실행의 보안 등급보다 높은 표는 권한이 주어지지 않아 조회하면 권한 오류가 난다. 우회하지 말고 그대로 사용자에게 보고한다.
- 결과 출력은 PG 와 같다: 가공한 결과를 stdout 에 JSON 배열(객체 배열)로 `print(json.dumps(result, ensure_ascii=False, default=str))` 한다(날짜·숫자 타입은 `default=str` 로 문자열이 되므로 outputColumns 타입과 맞는지 확인).
- 예: `import json, genia_db` / `rows = genia_db.query("SELECT region, SUM(amount) AS total FROM genia_t5.sales GROUP BY region")` / `print(json.dumps(rows, ensure_ascii=False, default=str))`

- ⚠️ 금지(저장·실행 시 차단됨): 셸 실행(`subprocess`/`os.system`/`os.popen`), 동적 코드 실행(`eval`/`exec`/`__import__`/`importlib`/`ctypes`). 데이터 가공은 pandas/numpy 로 한다.

**⚠️ 이전 스텝 temp 출력 참조 불가 (refs #654)**: PYTHON scriptContent에는 SQL의 `{{#N}}` 같은 치환이 적용되지 않고, `dependsOnStepNames` → 입력 자동 resolve도 구현되어 있지 않다(AI_CLASSIFY 전용). PYTHON 스텝이 조회할 수 있는 것은 **`inputDatasetIds`로 명시 지정된 영구(TABLE) 데이터셋**뿐이며, 조회할 실제 테이블명을 하드코딩해야 한다. 이전 스텝(SQL/PYTHON 무관)의 `outputDatasetId` 미지정 temp 출력에만 의존하는 PYTHON 스텝 설계는 현재 지원하지 않는다 — 아래 예시는 모두 체인의 **첫 스텝**(외부 API 호출)이거나 영구 데이터셋을 조회하는 경우이며, "이전 스텝 temp 출력을 이어받는 PYTHON" 예시는 의도적으로 없다. 자세한 대안은 `rules.md`의 "PYTHON 입력 데이터셋 (제약)" 절 참조.

**예시**:
```json
{
  "name": "fetch_exchange_rate",
  "scriptType": "PYTHON",
  "scriptContent": "import json, urllib.request\nurl = 'https://api.example.com/rates'\ndata = json.loads(urllib.request.urlopen(url).read())\nresult = [{'currency': k, 'rate': v} for k, v in data['rates'].items()]\nprint(json.dumps(result))",
  "pythonConfig": {
    "outputColumns": [
      { "name": "currency", "type": "TEXT" },
      { "name": "rate", "type": "DECIMAL" }
    ]
  }
}
```

## 3. API_CALL 스텝


**용도**: 외부 REST API를 호출하여 데이터 수집

**필수 필드**:
- scriptType: "API_CALL"
- apiConfig: API 호출 설정 객체

**apiConfig 핵심 필드**:
- path: apiConnectionId가 있을 때 사용. baseUrl 뒤에 결합됨 (예: `/v1/users`, `/15085601/v1/uddi`)
- customUrl: apiConnectionId 없이 호출할 때의 full URL (예: `https://api.example.com/data`)
- method: GET/POST
- dataPath: JSONPath로 데이터 배열 추출 (예: "$.data", "$.items")
- fieldMappings: 소스 필드 → 대상 컬럼 매핑 (선택)

**URL 조합 규칙**:
- apiConnectionId 있음 → `baseUrl(연결에 저장) + path` 로 최종 URL 조합. `path`는 `/`로 시작해야 함.
- apiConnectionId 없음 → `customUrl`을 그대로 사용.

**인증**:
- apiConnectionId: 저장된 API 연결 참조 (권장 — 인증 정보 암호화 저장)
- 또는 inlineAuth: 직접 인증 정보 (일회성)
  - 모양: `{ authType, ... }` — API_KEY `{ placement, headerName/paramName, apiKey }`, BEARER `{ token }`, BASIC `{ username, password }` (아이디·비밀번호)
  - customUrl·연결 baseUrl 에 사용자 정보(`아이디:비밀번호@`)를 넣지 않는다 — 아이디·비밀번호는 BASIC 으로 보낸다. 조회한 연결의 baseUrl 이 `아이디:****@` 처럼 가려져 있으면 실제 URL 이 아니므로 customUrl 로 옮겨 쓰지 않는다. 쿼리 값이 `?access_token=****` 처럼 가려진 것도 customUrl/url 에 복사하지 말고 연결(apiConnectionId)을 쓴다

**페이지네이션**:
- pagination: { type: "OFFSET", pageSize: N(1~10000 정수), offsetParam, limitParam, totalPath }

**예시 1 — 저장된 연결 사용 (apiConnectionId + path)**:
```json
{
  "name": "fetch_users",
  "scriptType": "API_CALL",
  "apiConfig": {
    "path": "/v1/users",
    "method": "GET",
    "dataPath": "$.data",
    "fieldMappings": [
      { "sourceField": "id", "targetColumn": "user_id" },
      { "sourceField": "name", "targetColumn": "user_name" },
      { "sourceField": "email", "targetColumn": "email" }
    ],
    "pagination": {
      "type": "OFFSET",
      "pageSize": 100,
      "offsetParam": "offset",
      "limitParam": "limit",
      "totalPath": "$.total"
    }
  },
  "apiConnectionId": 1
}
```

**예시 2 — 저장된 연결 없이 인라인 URL 사용 (customUrl)**:
```json
{
  "name": "fetch_public_data",
  "scriptType": "API_CALL",
  "apiConfig": {
    "customUrl": "https://api.example.com/public/data",
    "method": "GET",
    "dataPath": "$.items"
  }
}
```

## 4. AI_CLASSIFY 스텝


**용도**: LLM으로 데이터 분류/변환/추출

**필수 필드**:
- scriptType: "AI_CLASSIFY"
- aiConfig: AI 처리 설정

**aiConfig 핵심 필드**:
- prompt: 처리 지시 (어떤 컬럼을 읽고 어떤 결과를 생성할지)
- outputColumns: 출력 컬럼 스키마 [{ name, type }]
  - source_id(INTEGER)는 자동 추가됨 (입력 row 추적용)
- inputColumns: LLM에 전달할 컬럼 필터 (미지정 시 전체, 토큰 절감용)
- batchSize: 배치 크기 (1~100, 기본 20)
- onError: CONTINUE(기본) / RETRY_BATCH / FAIL_STEP

**예시**:
```json
{
  "name": "classify_sentiment",
  "scriptType": "AI_CLASSIFY",
  "aiConfig": {
    "prompt": "각 행의 review 컬럼을 읽고 감성을 분류하세요. positive/negative/neutral 중 하나를 label로 반환하세요.",
    "outputColumns": [
      { "name": "label", "type": "TEXT" },
      { "name": "confidence", "type": "DECIMAL" }
    ],
    "inputColumns": ["review"],
    "batchSize": 20,
    "onError": "CONTINUE"
  },
  "dependsOnStepNames": ["fetch_reviews"]
}
```
