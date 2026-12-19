// 노드의 aliases 를 Cypher 에서 안전하게 읽는 식 (WD-1668).
// 왜: 예전엔 aliases 가 예약어가 아니어서 사용자 속성으로 문자열 등 리스트가 아닌 값이 남아 있을 수 있다.
// 그대로 `coalesce(n.aliases, []) + x` 하면 타입 에러로 적재·승인이 통째로 실패하므로,
// 문자열 리스트가 아니면 빈 리스트로 본다(값이 null 이어도 빈 리스트).
export function safeAliasesCypher(nodeVar: string): string {
  return `coalesce(CASE WHEN ${nodeVar}.aliases IS :: LIST<STRING NOT NULL> THEN ${nodeVar}.aliases ELSE [] END, [])`;
}

// 문자열이 아닌 항목을 걸러 문자열 리스트로 만든다 — 리스트가 아니면 빈 리스트(옛 비리스트 aliases 방어, WD-1668).
export function toStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
}

// n.aliases 에 다른 표기를 한 번만 모으는 SET 대입문 (WD-1668) — loader.ts·entity-add.ts 가 같은 규칙을 쓴다.
// aliasExpr 은 공백을 접은 표기(이미 trim 됨)라 `alias = n.name` 은 `alias = trim(n.name)` 에 포함된다.
// 처음 이름과 같거나(공백만 다른 옛 이름 포함)·입력 원본 이름이 처음 이름과 같거나·이미 모은 표기면 건너뛴다.
export function appendAliasCypher(nodeVar: string, aliasExpr: string, nameExpr: string): string {
  return `${nodeVar}.aliases = CASE
         WHEN ${aliasExpr} = trim(${nodeVar}.name) OR ${nameExpr} = ${nodeVar}.name OR ${aliasExpr} IN ${safeAliasesCypher(nodeVar)} THEN ${nodeVar}.aliases
         ELSE ${safeAliasesCypher(nodeVar)} + ${aliasExpr} END`;
}
