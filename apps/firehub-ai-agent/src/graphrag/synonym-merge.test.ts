// synonym-merge 단위 테스트 — Neo4j 세션을 모킹해 keeper 판정과 Cypher 호출을 검증한다.
import { VerifiedOntologyId } from './verified-ontology-id.js';
import neo4j from 'neo4j-driver';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const runMock = vi.fn();
const closeMock = vi.fn().mockResolvedValue(undefined);

// executeWrite 는 콜백에 같은 run 을 가진 트랜잭션을 건넨다 — 교착 재시도를 받는 경로인지도 이 호출로 확인한다(WD-1832).
const executeWriteMock = vi.fn((work: (tx: { run: typeof runMock }) => unknown) => work({ run: runMock }));

vi.mock('./neo4j-client.js', () => ({
  getSession: () => ({ run: runMock, executeWrite: executeWriteMock, close: closeMock }),
}));

import { mergeEntities } from './synonym-merge.js';
import { entityKey } from './resolver.js';
import { pickCanonicalName } from './semantic-resolver.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { GraphTargetMissingError } from './graph-mutation-guard.js';

// 테스트용 온톨로지 id — 모든 쓰기는 이 스코프 안에서만 일어나야 한다.
const TEST_ONTOLOGY_ID = 9 as VerifiedOntologyId;
// 쿼리 파라미터로 실리는 형태(INTEGER 바인딩, #308). 단언에서 재사용한다.
const SCOPE = neo4j.int(TEST_ONTOLOGY_ID);


// 5-6: entityKey는 typeId 기반 — CORE_ONTOLOGY의 고정 id를 조회해 사용한다.
const causeId = entityTypeId(CORE_ONTOLOGY, 'Cause');

describe('mergeEntities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runMock.mockResolvedValue({ records: [] });
  });

  it('canonical(가장 긴 이름) 기준으로 keeper를 삼아 나머지를 삭제한다 — chunk 수와 무관', async () => {
    const keyA = entityKey(causeId, '누전'); // chunk 3개(더 많음)지만 이름이 짧다 — keeper가 되면 안 됨(C1 회귀 가드).
    const keyB = entityKey(causeId, '분전반 누전'); // chunk 1개(더 적음)지만 이름이 더 길다 — pickCanonicalName 규칙상 keeper.
    // 1번째 run: 노드 조회. A가 3개, B가 1개.
    runMock.mockResolvedValueOnce({
      records: [
        { get: (k: string) => (k === 'key' ? keyA : k === 'name' ? '누전' : k === 'aliases' ? [] : k === 'sourceDatasetIds' ? [] : [1, 2, 3]) },
        { get: (k: string) => (k === 'key' ? keyB : k === 'name' ? '분전반 누전' : k === 'aliases' ? [] : k === 'sourceDatasetIds' ? [] : [4]) },
      ],
    });
    // out/in 관계 조회는 빈 결과.
    runMock.mockResolvedValue({ records: [] });

    await mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전', '분전반 누전');

    // keeper는 chunk 수가 아니라 canonical(가장 긴) 이름 — 여기서는 B(분전반 누전).
    const setCall = runMock.mock.calls.find(([cypher]) => cypher.includes('SET k.sourceChunkIds'));
    // ontologyId 술어 바인딩까지 함께 단언한다 — 스코프가 빠지면 이 단언이 깨진다.
    // 검수 정정을 옮기려고 loser 도 같은 질의에서 읽으며, 두 노드 모두 ontologyId 술어로 건다(WD-1832).
    // aliases: loser 이름이 keeper 의 다른 표기로 남는다(WD-1668).
    // 출처(sourceChunkIds·sourceDatasetIds)는 파라미터로 넘기지 않는다 — 락을 잡은 뒤의 값으로 Cypher 가 합친다(WD-1832).
    expect(setCall?.[1]).toEqual({
      keeperKey: keyB, loserKey: keyA, ontologyId: SCOPE, reserved: expect.arrayContaining(['key', 'name']),
      aliases: ['누전'], mergeRevision: expect.any(String),
      sources: null, // 속성이 없으면 출처 목록을 만들지 않는다(WD-1864).
    });
    expect(setCall?.[0]).toContain('k.ontologyId = $ontologyId AND l.ontologyId = $ontologyId');
    expect(setCall?.[0]).toContain('k.aliases = $aliases');
    const deleteCall = runMock.mock.calls.find(([cypher]) => cypher.includes('DETACH DELETE'));
    expect(deleteCall?.[0]).toContain('l.ontologyId = $ontologyId'); // 삭제는 반드시 스코프 안에서만.
    expect(deleteCall?.[1]).toEqual({ loserKey: keyA, ontologyId: SCOPE });
  });

  // WD-1832: 교착 재시도를 받으려면 읽기부터 삭제까지가 executeWrite 하나 안이어야 한다.
  it('락을 먼저 잡는 질의로 시작해 executeWrite 하나에서 병합한다', async () => {
    runMock.mockImplementation(async (cypher: string) => (cypher.includes('RETURN n.key')
      ? { records: ['누전', '분전반 누전'].map((name) => (
        { get: (k: string) => (k === 'key' ? entityKey(causeId, name) : k === 'name' ? name : []) })) }
      : { records: [] }));

    await mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전', '분전반 누전');

    expect(executeWriteMock).toHaveBeenCalledTimes(1);
    expect(runMock.mock.calls[0][0]).toContain('SET n._mergeLock = true');
  });

  // api 는 30초 뒤 실패로 보고 항목을 대기로 남긴다 — 그 뒤에 커밋되면 다시 승인할 수 없는 항목이 된다(WD-1832).
  it('25초를 넘기면 트랜잭션 안에서 던져 병합을 되돌린다', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    runMock.mockImplementation(async (cypher: string) => {
      if (!cypher.includes('RETURN n.key')) return { records: [] };
      now = 25_001; // 락을 기다린 시간
      return { records: ['누전', '분전반 누전'].map((name) => (
        { get: (k: string) => (k === 'key' ? entityKey(causeId, name) : k === 'name' ? name : []) })) };
    });

    await expect(mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전', '분전반 누전')).rejects.toThrow('시간이 넘어');
    clock.mockRestore();
  });

  it('둘 중 하나가 그래프에 없으면 병합하지 않고 실패를 던진다(#310 무음 유실 방지)', async () => {
    const keyA = entityKey(causeId, '전기적 요인');
    runMock.mockResolvedValueOnce({
      records: [{ get: (k: string) => (k === 'key' ? keyA : [1]) }],
    });

    // 예전에는 조용히 return해 호출측이 승인 성공으로 처리했고, 병합 결정이 유실됐다.
    await expect(mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '전기적 요인', '분전반의 누전'))
      .rejects.toThrow(GraphTargetMissingError);

    expect(runMock).toHaveBeenCalledTimes(2); // 노드 조회와 병합 표 읽기(WD-1888)만, 그래프 변경 호출 없음.
    expect(runMock.mock.calls[1][0]).toContain('AS aliases');
  });

  // 정규화 후 두 이름의 key가 같은 경우 — 재배선/삭제는 불필요하지만 "대상이 아예 없음"과는 구별해야 한다(#316).
  it('같은 키인데 그 노드가 그래프에 없으면 성공이 아니라 실패로 전파한다(#316)', async () => {
    runMock.mockResolvedValueOnce({ records: [{ get: (k: string) => (k === 'matched' ? 0 : undefined) }] });

    // 대소문자·공백만 다른 두 표기 → 정규화 후 같은 key.
    await expect(mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전 ', '누전'))
      .rejects.toThrow(GraphTargetMissingError);
    expect(closeMock).toHaveBeenCalled(); // 조기 반환 경로도 세션을 닫아야 한다.
  });

  it('같은 키이고 노드가 존재하면 그래프를 건드리지 않고 성공한다(no-op 병합)', async () => {
    runMock.mockResolvedValueOnce({ records: [{ get: (k: string) => (k === 'matched' ? 1 : undefined) }] });

    await expect(mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전 ', '누전')).resolves.toBeUndefined();
    expect(runMock).toHaveBeenCalledTimes(1); // 존재 확인 1회만 — 변경 쿼리 없음.
    expect(runMock.mock.calls[0][0]).toContain('RETURN count(n) AS matched');
  });

  it('pickCanonicalName의 타이브레이크(길이 동률 시 사전순)를 그대로 따른다', async () => {
    const nameA = '전기적 요인';
    const nameB = '분전반의 누전';
    const keyA = entityKey(causeId, nameA);
    const keyB = entityKey(causeId, nameB);
    const expectedKeeper = entityKey(causeId, pickCanonicalName([nameA, nameB]));
    runMock.mockResolvedValueOnce({
      records: [
        { get: (k: string) => (k === 'key' ? keyA : k === 'name' ? nameA : k === 'aliases' ? [] : [1]) },
        { get: (k: string) => (k === 'key' ? keyB : k === 'name' ? nameB : k === 'aliases' ? [] : [1]) },
      ],
    });
    runMock.mockResolvedValue({ records: [] });

    await mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', nameA, nameB);

    const setCall = runMock.mock.calls.find(([cypher]) => cypher.includes('SET k.sourceChunkIds'));
    expect(setCall?.[1].keeperKey).toBe(expectedKeeper);
  });

  it('관계가 존재하면 out/in 방향 모두 keeper로 재배선한 뒤 loser를 삭제한다 (I1: 지금까지 빈 결과만 테스트되어 reconnectRelations가 실행된 적이 없었음)', async () => {
    const keyA = entityKey(causeId, '누전'); // loser
    const keyB = entityKey(causeId, '분전반 누전'); // keeper(가장 긴 이름)
    // 상대 노드는 CORE_ONTOLOGY에 없는 임의 typeId — mergeEntities는 상대 노드 key를 그대로 통과시킬 뿐
    // entityTypeId로 재검증하지 않으므로, 구분되는 값이기만 하면 된다.
    const otherOutKey = entityKey(999, '화재');
    const otherInKey = entityKey(998, '스파크');
    const RELATION_ID = neo4j.int(7);

    // cypher 내용에 따라 응답을 분기 — 호출 순서에 의존하지 않아 코드 변경에도 견고하다.
    runMock.mockImplementation(async (cypher: string) => {
      if (cypher.includes('RETURN n.key')) {
        // 노드 조회: A, B 모두 존재.
        return {
          records: [
            { get: (k: string) => (k === 'key' ? keyA : k === 'name' ? '누전' : k === 'aliases' ? [] : [1]) },
            { get: (k: string) => (k === 'key' ? keyB : k === 'name' ? '분전반 누전' : k === 'aliases' ? [] : [2]) },
          ],
        };
      }
      if (cypher.includes('MATCH (l:Entity {key: $loserKey})-[r:REL]->(o:Entity)')) {
        // loser의 out 관계: 정상 관계 1개 + 자기참조(상대가 keeper 자신) 관계 1개.
        // 실제 Neo4j라면 WHERE o.key <> $keeperKey로 후자는 애초에 반환되지 않지만,
        // 모킹 레이어에서는 그 필터가 동작하지 않으므로 JS 방어 필터를 직접 검증한다.
        return {
          records: [
            {
              get: (k: string) => {
                if (k === 'type') return 'CAUSES';
                if (k === 'otherKey') return otherOutKey;
                if (k === 'relationId') return RELATION_ID; // WD-1672: 원래 간선의 relationId — 새 간선에 복사돼야 한다.
                if (k === 'sourceDatasetIds') return [5]; // WD-1832: 표 출처도 새 간선에 합쳐야 한다.
                return [10, 20];
              },
            },
            {
              get: (k: string) => {
                if (k === 'type') return 'SELF_REF';
                if (k === 'otherKey') return keyB; // keeper 자신 — 재배선 대상이면 안 됨.
                if (k === 'relationId') return null;
                if (k === 'sourceDatasetIds') return [];
                return [999];
              },
            },
          ],
        };
      }
      if (cypher.includes('MATCH (o:Entity)-[r:REL]->(l:Entity {key: $loserKey})')) {
        // loser의 in 관계: otherInKey -[:TRIGGERS]-> loser.
        return {
          records: [
            {
              get: (k: string) => {
                if (k === 'type') return 'TRIGGERS';
                if (k === 'otherKey') return otherInKey;
                if (k === 'relationId') return null; // 옛 간선 — relationId 없음.
                if (k === 'sourceDatasetIds') return [];
                return [30];
              },
            },
          ],
        };
      }
      // 재배선 질의는 지워진 관계 수(gone)를 돌려받는다(WD-1832).
      if (cypher.includes('UNWIND $rels')) return { records: [{ get: () => 0 }] };
      return { records: [] };
    });

    await mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전', '분전반 누전');

    const calls = runMock.mock.calls;
    const outMergeCall = calls.find(([cypher]) => cypher.includes('MERGE (k)-[x:REL {type: rel.type}]->(o)'));
    // 새 간선이 이미 가진 relationId 는 지키고(coalesce 첫 인자), 없을 때만 원래 값을 채운다.
    expect(outMergeCall?.[0]).toContain('SET x.relationId = coalesce(x.relationId, rel.relationId)');
    // 두 이름 사이(otherKey === keeperKey)의 관계는 재배선 대상에서 빠져야 한다.
    expect(outMergeCall?.[1]).toEqual({
      keeperKey: keyB, ontologyId: SCOPE,
      rels: [{ otherKey: otherOutKey, type: 'CAUSES', sourceChunkIds: [10, 20], sourceDatasetIds: [5], relationId: RELATION_ID }],
    });
    const inMergeCall = calls.find(([cypher]) => cypher.includes('MERGE (o)-[x:REL {type: rel.type}]->(k)'));
    expect(inMergeCall?.[1]).toEqual({
      keeperKey: keyB, ontologyId: SCOPE,
      rels: [{ otherKey: otherInKey, type: 'TRIGGERS', sourceChunkIds: [30], sourceDatasetIds: [], relationId: null }],
    });

    // 재배선(MERGE)이 DETACH DELETE보다 먼저 실행되어야 한다 — 삭제 후 재배선하면 관계가 유실된다.
    const outMergeIdx = calls.indexOf(outMergeCall!);
    const inMergeIdx = calls.indexOf(inMergeCall!);
    const deleteIdx = calls.findIndex(([cypher]) => cypher.includes('DETACH DELETE'));
    expect(outMergeIdx).toBeGreaterThanOrEqual(0);
    expect(inMergeIdx).toBeGreaterThan(outMergeIdx);
    expect(deleteIdx).toBeGreaterThan(inMergeIdx);

    const deleteCall = calls[deleteIdx];
    expect(deleteCall[1]).toEqual({ loserKey: keyA, ontologyId: SCOPE });
  });
  // WD-1668: loser 의 이름·aliases 가 keeper aliases 로 모이고, keeper 자신의 이름·중복은 빠지며, 비면 null(속성 제거).
  it('loser 이름과 aliases 를 keeper aliases 로 모으되 중복·keeper 이름은 뺀다 (WD-1668)', async () => {
    const keyA = entityKey(causeId, '누전'); // loser
    const keyB = entityKey(causeId, '분전반 누전'); // keeper
    runMock.mockImplementation(async (cypher: string) => {
      if (cypher.includes('RETURN n.key')) {
        return { records: [
          { get: (k: string) => (k === 'key' ? keyA : k === 'name' ? ' 누전 ' : k === 'aliases' ? ['누 전', '분전반 누전'] : [1]) },
          { get: (k: string) => (k === 'key' ? keyB : k === 'name' ? '분전반 누전' : k === 'aliases' ? ['누 전'] : [2]) },
        ] };
      }
      return { records: [] };
    });

    await mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전', '분전반 누전');

    const setCall = runMock.mock.calls.find(([cypher]) => cypher.includes('SET k.sourceChunkIds'));
    // keeper 기존 '누 전' 유지, loser 이름은 공백 정리('누전'), loser aliases 의 '누 전'(중복)·keeper 이름은 제외.
    expect(setCall?.[1].aliases).toEqual(['누 전', '누전']);
  });

  it('모을 표기가 없으면 aliases 를 null 로 써서 속성을 만들지 않는다 (WD-1668)', async () => {
    const keyA = entityKey(causeId, '누전');
    const keyB = entityKey(causeId, '분전반 누전');
    runMock.mockImplementation(async (cypher: string) => {
      if (cypher.includes('RETURN n.key')) {
        // loser 저장 이름이 keeper 이름과 같다고 꾸민다 — 모을 것이 없다.
        return { records: [
          { get: (k: string) => (k === 'key' ? keyA : k === 'name' ? '분전반 누전' : k === 'aliases' ? [] : [1]) },
          { get: (k: string) => (k === 'key' ? keyB : k === 'name' ? '분전반 누전' : k === 'aliases' ? [] : [2]) },
        ] };
      }
      return { records: [] };
    });
    await mergeEntities(CORE_ONTOLOGY, TEST_ONTOLOGY_ID, 'Cause', '누전', '분전반 누전');
    const setCall = runMock.mock.calls.find(([cypher]) => cypher.includes('SET k.sourceChunkIds'));
    expect(setCall?.[1].aliases).toBeNull();
  });
});
