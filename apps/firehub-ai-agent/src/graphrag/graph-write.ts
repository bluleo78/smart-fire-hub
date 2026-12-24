// 그래프 쓰기 트랜잭션 공통 실행기 — 겹친 쓰기로 난 일시 실패를 다시 한다(WD-1832).
import { Neo4jError, type ManagedTransaction, type Session } from 'neo4j-driver';
import { affectedCount, type CountableResult } from './graph-mutation-guard.js';

/**
 * 쓴 대상이 락을 기다리는 사이에 지워졌음을 work 가 알아챘을 때 던진다. Neo4j 는 지워진 노드에 SET 해도 대개 오류 없이 넘어가
 * 쓴 것이 조용히 사라진다 — 쓴 뒤 늘 있는 속성(노드 key, 관계 type)을 다시 읽어 null 이면 지워진 것이다.
 */
export class WriteTargetGoneError extends Error {}

/** 쓰는 질의의 RETURN 에 넣어 지워진 대상을 세는 식 — prop 은 늘 있는 속성(n.key, x.type)이다. count(x) 는 지워진 관계도 센다. */
export const goneCountCypher = (prop: string) => `sum(CASE WHEN ${prop} IS NULL THEN 1 ELSE 0 END) AS gone`;

/** goneCountCypher 로 센 것이 있으면 처음부터 다시 하도록 던진다. what 은 오류 문구에 넣을 대상 이름이다. */
export function assertNoneGone(result: CountableResult, what: '노드' | '관계'): void {
  if (affectedCount(result, 'gone') > 0) throw new WriteTargetGoneError(`쓰던 ${what}가 다른 그래프 쓰기로 지워졌습니다.`);
}

// 같은 상황에서 지워진 대상의 라벨 등을 읽을 때 Neo4j 가 내는 오류 코드.
const TARGET_GONE_CODE = 'Neo.ClientError.Statement.EntityNotFound';
// 처음 한 번을 포함한 시도 수. 다시 하면 지워진 것은 처음부터 안 보이므로 보통 두 번째에 끝난다.
const MAX_ATTEMPTS = 3;

/**
 * work 를 쓰기 트랜잭션으로 돌린다. 교착은 드라이버의 executeWrite 가 다시 하지만, 기다리던 대상이 지워진 경우는 다시 하지
 * 않아 여기서 처음부터 다시 한다. work 는 여러 번 불릴 수 있으니 바깥 상태를 바꾸지 않아야 한다.
 */
export async function writeGraph<T>(session: Session, work: (tx: ManagedTransaction) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await session.executeWrite(work);
    } catch (err) {
      const gone = err instanceof WriteTargetGoneError || (err instanceof Neo4jError && err.code === TARGET_GONE_CODE);
      if (!gone || attempt >= MAX_ATTEMPTS) throw err;
    }
  }
}
