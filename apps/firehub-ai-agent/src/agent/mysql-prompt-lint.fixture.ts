/**
 * MySQL 프롬프트 검사용 테스트 픽스처(WD-1513).
 *
 * <p>MySQL 테넌트에게 가는 프롬프트(메인·opencode·Proactive)와 도구 설명에 PostgreSQL 전용 문법이 예시나 규칙으로
 * 남아 있는지 줄 단위로 찾는다. 남아 있으면 모델이 그 문법을 따라 써서 MySQL 에서 SQL 이 실패한다
 * (예: `x::int` → 1064, `data."t"` → 큰따옴표는 api 가 실행 전에 거부, `DATE_TRUNC(` → 함수 없음).
 * Tibero 픽스처(tibero-prompt-lint.fixture.ts)와 달리 `LIMIT` 는 MySQL 문법이라 금지하지 않는다.
 *
 * <p><b>예외는 「덮는 줄」 하나만.</b> MySQL 은 서브에이전트 문서를 PG 사본 그대로 쓰므로(subagent-loader 불변) MYSQL_SQL_GUIDE 는
 * "PG 예시는 이 규칙이 덮는다·쓰지 않는다" 고 밝히며 PG 문법 이름을 일부러 담는다. 그런 안내 문장만 검사에서 뺀다 —
 * 「쓰지 않는다·쓰지 말·금지·대신·덮는다」 가 들어간 줄. 넓히면 예시 코드 블록까지 빠져 검사가 아무것도 잡지 못한다
 * (같은 검사가 PG 프롬프트에서는 걸리는지 테스트로 확인한다). 그래서 MySQL 전용 문구에서 진짜 PG 예시는 잡히고,
 * 지침이 PG 예시를 덮는다고 말하는 줄은 허용된다.
 *
 * <p>파일명이 `*.test.ts` 가 아닌 이유: vitest 가 테스트 파일로 수집하면 "테스트 없음" 으로 실패한다.
 */

/** MySQL 프롬프트에 예시·규칙으로 나오면 안 되는 PostgreSQL 전용 문법(태스크 브리프 고정 목록). */
export const MYSQL_PG_ONLY_PATTERNS: readonly RegExp[] = [
  /::[A-Za-z]/,
  /DATE_TRUNC\(/,
  /\bILIKE\b/,
  /data\."/,
  // 큰따옴표 식별자 예시: FROM/JOIN/AS 뒤나 "tableName" 표기 — MySQL 테넌트에서 큰따옴표는 모두 거부된다.
  /\b(?:FROM|JOIN|AS)\s+"[^"]+"/i,
  /"tableName"/,
  // 큰따옴표 문자열 예시(`= "서울"`, `LIKE "a%"`): 이 테넌트의 api 는 큰따옴표를 문자열이든 식별자든 모두 거부한다(MysqlSqlGuard) —
  // 예시로 보이면 모델이 따라 써서 실행 전에 실패한다. 문자열은 작은따옴표, 식별자는 백틱이다.
  // HTML 속성(`lang="ko"`)은 연산자 앞에 공백이 없으므로 걸리지 않는다 — SQL 비교는 `col = "x"` 처럼 공백을 둔다.
  /\s(?:=|<>|!=|LIKE|IN\s*\()\s*"[^"]*"/i,
];

/** PG 문법을 쓰지 말라고(또는 덮는다고) 안내하는 줄 — 금지어를 일부러 담으므로 검사에서 뺀다. */
const OVERRIDE_OR_PROHIBITION_LINE = /쓰지 않는다|쓰지 말|금지|대신|덮는다/;

/**
 * 텍스트에서 PG 전용 문법이 남은 줄을 찾아 "패턴 :: 줄" 목록으로 돌려준다(없으면 빈 배열).
 * 실패 메시지에 줄이 그대로 보여 어디를 고칠지 바로 알 수 있게 한다.
 */
export function findMysqlPgSyntax(text: string): string[] {
  const hits: string[] = [];
  for (const line of text.split('\n')) {
    if (OVERRIDE_OR_PROHIBITION_LINE.test(line)) continue;
    for (const re of MYSQL_PG_ONLY_PATTERNS) {
      if (re.test(line)) hits.push(`${re} :: ${line.trim()}`);
    }
  }
  return hits;
}

/** MySQL 프롬프트가 분석 SQL 핵심 규칙(백틱 식별자·LIMIT·CAST·DATE_FORMAT)을 담고 있는가. */
export function hasMysqlCoreRules(text: string): boolean {
  return text.includes('백틱') && /LIMIT \d/.test(text) && text.includes('CAST(') && text.includes('DATE_FORMAT(');
}
