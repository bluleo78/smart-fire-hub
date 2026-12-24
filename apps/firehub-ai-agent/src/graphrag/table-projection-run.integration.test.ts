// 표 투영 실행(WD-1833) — 실 Neo4j 통합. VITEST_INTEGRATION=1 에서만. api 역할은 메모리 배열이 대신한다.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, nodeExists } from './__fixtures__/neo4j.js';
import { TableProjectionRuns, type ProjectionReply } from './table-projection-run.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId, serializeOntology } from './ontology.js';

// 다른 통합 시험·개발 데이터와 겹치지 않는 번호 — 정리는 「이 온톨로지의 이 데이터셋 출처」 전부가 대상이다.
const OID = 900183;
const DATASET = 901836;
const mapping = {
  status: 'active', ontologyId: OID,
  spec: { entities: [{ entityType: 'Cause', nameColumn: 'cause', properties: [] }], relations: [] },
};
const ontology = { id: OID, ...serializeOntology(CORE_ONTOLOGY) };
const keyOf = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Cause'), `ZZTEST_${name}`);
const runs = new TableProjectionRuns();

// 한 쪽에 한 행씩 주며 실행을 끝까지 몬다.
async function drive(names: string[]): Promise<ProjectionReply> {
  const started = await runs.start(1, { datasetId: DATASET, mapping, ontology });
  let reply = started.reply;
  while (reply.state === 'need' || reply.state === 'working') {
    if (reply.state === 'working') {
      reply = await runs.next(1, started.runId);
    } else if (reply.need === 'rows') {
      const { page } = reply;
      const rows = names.slice(page, page + 1).map((n) => ({ id: page + 1, cause: `ZZTEST_${n}` }));
      reply = await runs.next(1, started.runId, { kind: 'rows', page, rows, hasMore: page + 1 < names.length });
    } else if (reply.need === 'mapping') {
      reply = await runs.next(1, started.runId, { kind: 'mapping', mapping });
    } else {
      reply = await runs.next(1, started.runId, { kind: 'ontology', ontology });
    }
  }
  runs.cancel(1, started.runId);
  return reply;
}

describe('표 투영 실행 (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('행을 쓰고, 사라진 행의 노드를 지우고, 빈 표면 모두 지운다', async () => {
    expect(await drive(['누전', '방화'])).toMatchObject({ state: 'done', outcome: 'SUCCESS', rowsDone: 2 });
    expect(await nodeExists(keyOf('누전'))).toBe(true);
    expect(await nodeExists(keyOf('방화'))).toBe(true);

    expect(await drive(['누전'])).toMatchObject({
      state: 'done', outcome: 'SUCCESS', summary: { cleanup: { nodesDeleted: 1 } },
    });
    expect(await nodeExists(keyOf('방화'))).toBe(false);

    expect(await drive([])).toMatchObject({ state: 'done', outcome: 'SUCCESS', summary: { cleanup: { nodesDeleted: 1 } } });
    expect(await nodeExists(keyOf('누전'))).toBe(false);
  });
});
