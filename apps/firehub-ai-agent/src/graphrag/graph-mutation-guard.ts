// HITL 승인 적재가 "아무 것도 반영하지 못한 채 성공"으로 보고되는 무음 유실을 막는 공용 가드(#310).
//
// 왜 필요한가: Cypher `MATCH (a), (b) MERGE ...`는 MATCH가 0행이면 에러 없이 통째로 no-op이다.
// 검수 승인 경로는 그 결과를 확인하지 않고 status='approved'로 바꿔버려, 검수자에게는 성공 토스트가 뜨지만
// 그래프에는 아무 것도 없고 항목은 인박스에서 사라져 되돌릴 방법이 없었다.
// 따라서 각 mutation은 "MATCH가 대상을 바인딩했는가"를 RETURN count(...)로 확인하고,
// 0이면 GraphTargetMissingError를 던져 상위(라우트 → firehub-api → UI)로 실패를 전파한다.
import { isEntityType, type Ontology } from './ontology.js';

/**
 * 승인 요청을 "지금 이 요청 그대로는 그래프에 반영할 수 없다"고 거절하는 상태의 상위 타입.
 * 진짜 장애(502)와 달리 사람이 고칠 수 있는 4xx이므로, 라우트가 이 계열만 409 + 사유(message)로 매핑해
 * firehub-api → 검수 UI 토스트까지 한국어 사유가 그대로 전달된다(#310, #311).
 */
export class GraphMutationRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphMutationRejectedError';
  }
}

/**
 * 그래프 변경 대상 노드가 Neo4j에 없어 승인 적재를 반영할 수 없는 상태.
 * 일반 장애(502)와 구분해야 하므로 별도 타입으로 둔다 — 라우트가 이 타입만 409로 매핑한다.
 */
export class GraphTargetMissingError extends GraphMutationRejectedError {
  constructor(message: string) {
    super(message);
    this.name = 'GraphTargetMissingError';
  }
}

/**
 * 요청이 온톨로지 스키마(관계 타입·허용 트리플)를 위반해 그래프에 반영할 수 없는 상태(#319).
 *
 * <p>지식그래프는 온톨로지를 기준으로 질의·투영되므로, 스키마에 없는 엣지는 만들어져도 질의에서 누락되거나
 * 예상치 못한 결과를 만든다(데이터셋 매핑의 conformance 검증과 같은 원칙). 대상 부재(GraphTargetMissingError)와
 * 마찬가지로 "사람이 고칠 수 있는 요청 문제"이므로 409 + 한국어 사유로 검수 UI까지 전달한다.
 */
export class OntologyConformanceError extends GraphMutationRejectedError {
  constructor(message: string) {
    super(message);
    this.name = 'OntologyConformanceError';
  }
}

/**
 * 관계의 양 끝이 검수 병합으로 한 엔티티가 돼 적재할 뜻이 없어진 상태(WD-1913).
 *
 * <p>그대로 적재하면 자기 자신을 가리키는 간선이 생긴다. 다시 시도해도 같으므로 409 + 거부 안내로 돌린다.
 */
export class RelationCollapsedError extends GraphMutationRejectedError {
  constructor() {
    super('주어와 목적어가 검수에서 한 엔티티로 합쳐져 관계를 적재하지 않습니다. 거부로 정리해 주세요.');
    this.name = 'RelationCollapsedError';
  }
}

/**
 * 엔티티 이름 상한(`String.length`, 공백을 접은 저장 표기 기준). 정확히 이 길이까지는 적재한다.
 * firehub-api ReviewItemService.ENTITY_NAME_MAX 와 같은 값이어야 한다. 대상 확인 상한은 아래 MAX_CHECK_TARGET_LENGTH 로 따로 둔다.
 */
export const MAX_ENTITY_NAME_LENGTH = 500;

/**
 * 대상 확인(check-targets)이 받는 노드 키·이름 상한. 적재 상한과 나눠 잡는다(WD-1731) — 상한 도입 전에 적재된
 * 500자 초과 노드도 존재 확인은 돼야 한다. 등록된 검수 항목의 값은 dedupe_key(VARCHAR(512))에 담기고
 * 정규화로 늘어나도 4096 을 넘지 못한다.
 * firehub-api 의 확인 요청 상한은 이 값 이하여야 한다(api 값이 더 크면 check-targets 묶음 전체가 400).
 */
export const MAX_CHECK_TARGET_LENGTH = 4096;

/**
 * 엔티티 이름이 상한을 넘어 그래프에 반영할 수 없는 상태(WD-1724).
 *
 * <p>이름은 노드 key 와 화면 라벨이 되므로 한없이 긴 이름은 그래프 탐색 화면을 깨뜨린다. 사람이 고칠 수 있는
 * 요청 문제라 409 + 사유로 돌린다. 사유에는 이름 자체를 싣지 않고 길이만 싣는다 — 긴 이름이 토스트를 채우지 않게.
 */
export class EntityNameTooLongError extends GraphMutationRejectedError {
  constructor(length: number) {
    super(`엔티티 이름이 너무 깁니다(${length}자, 최대 ${MAX_ENTITY_NAME_LENGTH}자). 항목을 거부해 주세요.`);
    this.name = 'EntityNameTooLongError';
  }
}

/** 엔티티 이름이 상한 이내인지 확인하고, 넘으면 EntityNameTooLongError 를 던진다. */
export function assertEntityNameLength(name: string): void {
  if (name.length > MAX_ENTITY_NAME_LENGTH) {
    throw new EntityNameTooLongError(name.length);
  }
}

/**
 * 엔티티 타입이 지금 온톨로지에 정의돼 있는지 확인하고, 없으면 사유가 담긴 OntologyConformanceError 를 던진다(WD-429).
 *
 * <p>검수 항목(동의어·엔티티)은 타입을 "이름 문자열"로 들고 대기한다. 대기 중에 지식 모델에서 그 타입 이름을 바꾸거나
 * 삭제했거나, 처음부터 온톨로지에 없는 타입으로 등록된 항목은 승인 때 타입 id 를 찾지 못한다. 예전에는
 * entityTypeId() 의 일반 Error 가 그대로 올라가 라우트가 502 로 돌려 「잠시 후 다시 시도해 주세요」로 번역됐다 —
 * 몇 번을 다시 해도 같은 실패인데 일시 장애처럼 보여 검수자가 원인(타입이 없음)을 알 수 없었다.
 * 사람이 고칠 수 있는 요청 문제이므로 409 + 한국어 사유로 검수 UI 까지 전달한다.
 */
export function assertEntityTypeDefined(ontology: Ontology, type: string): void {
  if (!isEntityType(ontology, type)) {
    throw new OntologyConformanceError(
      `지식 모델에 '${type}' 타입이 없습니다(이름이 바뀌었거나 삭제됨). 항목을 거부하거나 타입을 확인해 주세요.`,
    );
  }
}

/** session.run() 결과 중 이 가드가 쓰는 최소 형태(테스트에서 세션을 모킹하기 쉽도록 구조적 타입). */
export interface CountableResult {
  records: { get(key: string): unknown }[];
}

/**
 * `RETURN count(x) AS <field>` 결과에서 반영 건수를 읽는다.
 *
 * count 집계는 MATCH가 0행이어도 "0을 담은 1행"을 반드시 돌려주므로, 행 자체가 없거나 필드가 없다면
 * 그건 대상 부재가 아니라 쿼리/필드명이 틀린 코딩 오류다. 이 경우를 0으로 뭉뚱그리면
 * "엔티티가 그래프에 없습니다"라는 그럴듯하지만 틀린 진단이 사용자에게 나가므로, 일반 Error로 구분해 던진다
 * (라우트에서 502 + 로그로 떨어져 원인 추적이 가능해진다).
 */
export function affectedCount(result: CountableResult, field: string): number {
  const row = result.records[0];
  if (!row) {
    throw new Error(`그래프 변경 결과에 집계 행이 없습니다(field=${field}) — Cypher RETURN 절을 확인하세요.`);
  }
  const value = row.get(field);
  if (value === null || value === undefined) {
    throw new Error(`그래프 변경 결과에 집계 필드가 없습니다(field=${field}) — Cypher RETURN 별칭을 확인하세요.`);
  }
  // neo4j-driver는 기본적으로 Integer 객체를 돌려주지만, 테스트 모킹 등에서는 plain number가 올 수 있다.
  if (typeof value === 'number') return value;
  return (value as { toNumber(): number }).toNumber();
}
