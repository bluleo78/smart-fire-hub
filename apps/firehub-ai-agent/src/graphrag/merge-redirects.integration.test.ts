// merge-redirects.integration.test.ts — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, makeNode } from './__fixtures__/neo4j.js';
import { loadMergeRedirects, loadNamedMergeRedirects, readNamedMergeRedirects } from './merge-redirects.js';
import { entityKey } from './resolver.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 900083 as VerifiedOntologyId;
const OTHER_OID = 900084 as VerifiedOntologyId;

// 노드를 심고 aliases 를 주어진 값 그대로(리스트가 아닌 옛 값 포함) 적는다.
async function node(name: string, ontologyId: VerifiedOntologyId, aliases: unknown): Promise<string> {
  const key = await makeNode(entityKey(1, name), name, 'Cause', ontologyId);
  const session = getSession();
  try { await session.run('MATCH (n:Entity {key:$key}) SET n.aliases = $aliases', { key, aliases }); }
  finally { await session.close(); }
  return key;
}

describe('loadMergeRedirects (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('key 가 노드 key 와 다른 alias 만 돌려준다(대소문자만 다른 표기는 제외)', async () => {
    const keeper = await node('ZZTEST_Big Leak', OID, ['ZZTEST_누전', 'zztest_big leak']);

    const redirects = await loadMergeRedirects(OID);

    expect([...redirects]).toEqual([[entityKey(1, 'ZZTEST_누전'), keeper]]);
  });

  it('존치 노드의 name 을 함께 돌려준다(트랜잭션으로도 읽는다)', async () => {
    const keeper = await node('ZZTEST_Big Leak', OID, ['ZZTEST_누전']);
    await node('ZZTEST_합친적없음', OID, []);

    const loaded = await loadNamedMergeRedirects(OID);

    expect([...loaded.redirects]).toEqual([[entityKey(1, 'ZZTEST_누전'), keeper]]);
    expect([...loaded.names]).toEqual([[keeper, 'ZZTEST_Big Leak']]);
    const session = getSession();
    try { expect(await session.executeRead((tx) => readNamedMergeRedirects(tx, OID))).toEqual(loaded); }
    finally { await session.close(); }
  });

  it('다른 온톨로지 노드는 넣지 않는다', async () => {
    await node('ZZTEST_남의것', OTHER_OID, ['ZZTEST_남의별칭']);

    expect((await loadMergeRedirects(OID)).size).toBe(0);
  });

  it('aliases 가 문자열 리스트가 아닌 옛 노드는 무시한다', async () => {
    await node('ZZTEST_옛문자열', OID, 'xyz');
    await node('ZZTEST_옛숫자', OID, [1, 2]);

    expect((await loadMergeRedirects(OID)).size).toBe(0);
  });
});
