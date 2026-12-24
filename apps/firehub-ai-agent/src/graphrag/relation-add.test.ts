// relation-add 단위 테스트 — Neo4j 세션을 모킹해 "반영 건수 확인" 가드(#310)와
// 온톨로지 스키마 준수 검증(#319)을 검증한다.
// 핵심: 반영 판정 기준은 "MATCH가 양 끝점을 바인딩했는가"이지 "엣지가 새로 생겼는가"가 아니다.
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import neo4j from 'neo4j-driver';

const runMock = vi.fn();
const closeMock = vi.fn().mockResolvedValue(undefined);
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({
  run: runMock, executeWrite: (work: (tx: unknown) => unknown) => work({ run: runMock }), close: closeMock,
}) }));

import { addRelation } from './relation-add.js';
import { GraphTargetMissingError, OntologyConformanceError, RelationCollapsedError } from './graph-mutation-guard.js';
import { CORE_ONTOLOGY } from './ontology.js';
import { renamedOntology } from './__fixtures__/ontology.js';

// `RETURN count(x) AS merged, … AS gone` 결과 모킹(gone 은 지워진 간선 수) — 실제 드라이버는 Integer를 주지만 plain number도 허용된다.
function mergedCount(n: number) {
  return { records: [{ get: (k: string) => (k === 'merged' ? n : k === 'gone' ? 0 : undefined) }] };
}
// 끝점 타입 조회 결과 모킹. null을 주면 "타입 스탬프가 없는 노드"를 재현한다.
function endpoints(subjectType: string | null, objectType: string | null) {
  return { records: [{ get: (k: string) => (k === 'subjectType' ? subjectType : objectType) }] };
}
// 병합 기록(존치 노드의 aliases) 조회 결과 모킹. 인자가 없으면 병합이 없는 그래프다.
function mergeRecords(...nodes: { key: string; name: string; aliases: string[] }[]) {
  return { records: nodes.map((n) => ({ get: (k: string) => n[k as keyof typeof n] })) };
}
// 병합 기록 · 끝점 조회 · 엣지 MERGE 응답을 분기(호출 순서가 아니라 Cypher 내용 기준이라 코드 변경에 견고).
function mockGraph(endpointResult: unknown, mergeResult: unknown = mergedCount(1), redirectResult: unknown = mergeRecords()) {
  runMock.mockImplementation(async (cypher: string) => {
    if (cypher.includes('AS aliases')) return redirectResult;
    return cypher.includes('AS subjectType') ? endpointResult : mergeResult;
  });
}
// MERGE 문장에 바인딩된 파라미터(없으면 undefined).
const mergeParams = () => runMock.mock.calls.find(([cypher]) => cypher.includes('MERGE'))?.[1];

// CORE_ONTOLOGY 허용 트리플: Incident -CAUSED_BY-> Cause.
const INCIDENT_KEY = '1:2026-001';
const CAUSE_KEY = '3:누전';

describe('addRelation', () => {
  beforeEach(() => {
    runMock.mockReset();
    closeMock.mockClear();
  });

  it('허용 트리플이고 양 끝점이 바인딩되면 엣지를 MERGE하고 성공한다', async () => {
    mockGraph(endpoints('Incident', 'Cause'));

    await addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18]);

    const mergeCall = runMock.mock.calls.find(([cypher]) => cypher.includes('MERGE'));
    // 반영 여부를 확인할 수 있도록 RETURN 절이 반드시 붙어 있어야 한다.
    expect(mergeCall?.[0]).toContain('RETURN count(x) AS merged');
    expect(mergeCall?.[1].subjectKey).toBe(INCIDENT_KEY);
    expect(mergeCall?.[1].objectKey).toBe(CAUSE_KEY);
    expect(mergeCall?.[1].sourceChunkIds).toEqual([18]);
  });

  it('ontologyId를 loader.ts와 동일하게 INTEGER로 바인딩하고 엣지에 스탬프한다(#678)', async () => {
    mockGraph(endpoints('Incident', 'Cause'));

    await addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18]);

    const mergeCall = runMock.mock.calls.find(([cypher]) => cypher.includes('MERGE'));
    expect(mergeCall?.[0]).toContain('x.ontologyId = $ontologyId');
    // neo4j.int()가 반환하는 Integer는 plain number가 아니라 low/high 필드를 가진 객체다.
    expect(neo4j.isInt(mergeCall?.[1].ontologyId)).toBe(true);
    expect(mergeCall?.[1].ontologyId.toNumber()).toBe(9);
  });

  // WD-1672: 트리플 정의가 있으면 relationId 를 INTEGER 로 SET 한다(Incident -CAUSED_BY-> Cause = 번들 id 2).
  it('트리플 정의가 있으면 relationId 를 INTEGER 로 바인딩하고 coalesce 로 SET 한다', async () => {
    mockGraph(endpoints('Incident', 'Cause'));

    await addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18]);

    const mergeCall = runMock.mock.calls.find(([cypher]) => cypher.includes('MERGE'));
    expect(mergeCall?.[0]).toContain('SET x.relationId = coalesce($relationId, x.relationId)');
    expect(neo4j.isInt(mergeCall?.[1].relationId)).toBe(true);
    expect(mergeCall?.[1].relationId.toNumber()).toBe(2);
  });

  it('끝점 타입 스탬프가 없으면 relationId 를 null 로 바인딩한다(기존 값을 덮지 않는다)', async () => {
    mockGraph(endpoints(null, null));

    await addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18]);

    const mergeCall = runMock.mock.calls.find(([cypher]) => cypher.includes('MERGE'));
    expect(mergeCall?.[1].relationId).toBeNull();
  });

  it('이미 같은 엣지가 있어도 성공한다 — 새로 생성된 엣지 수가 아니라 MATCH 바인딩 여부로 판정하기 때문', async () => {
    // MERGE가 기존 엣지를 재사용하면 relationshipsCreated는 0이지만 count(x)는 1이다.
    mockGraph(endpoints('Incident', 'Cause'), mergedCount(1));

    await expect(addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18])).resolves.toBeUndefined();
  });

  it('끝점이 없으면 GraphTargetMissingError를 던진다(#310 무음 유실 방지)', async () => {
    mockGraph({ records: [] });

    await expect(addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', '9:없는엔티티', [18]))
      .rejects.toThrow(GraphTargetMissingError);
    // 실패해도 세션은 반드시 닫혀야 한다(finally).
    expect(closeMock).toHaveBeenCalled();
    // 끝점이 없으면 MERGE 자체를 시도하지 않는다.
    expect(runMock.mock.calls.some(([cypher]) => cypher.includes('MERGE'))).toBe(false);
  });

  it('실패 메시지에 주어/목적어 키가 들어가 어느 끝점이 문제인지 알 수 있다', async () => {
    mockGraph({ records: [] });

    await expect(addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', '9:없는엔티티', [18]))
      .rejects.toThrow(/9:없는엔티티/);
  });

  it('MERGE 결과 집계 행 자체가 없으면 "대상 부재"가 아니라 코딩 오류로 구분해 던진다', async () => {
    // RETURN 별칭이 틀린 상황 — 이를 0으로 뭉뚱그리면 사용자에게 틀린 사유가 나간다.
    mockGraph(endpoints('Incident', 'Cause'), { records: [] });

    const err = await addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(GraphTargetMissingError);
  });

  // ── 검수에서 합친 노드(WD-1913) — 병합 전에 등록된 항목은 옛 key 를 쥐고 있다. ──
  const add = (subjectKey: string, objectKey: string) =>
    addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, subjectKey, 'CAUSED_BY', objectKey, [18]);

  it('합쳐 없앤 key 는 존치 key 로 돌려 적재한다', async () => {
    mockGraph(endpoints('Incident', 'Cause'), mergedCount(1),
      mergeRecords({ key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] }));

    await add(INCIDENT_KEY, '3:전기누전');

    expect(mergeParams()?.subjectKey).toBe(INCIDENT_KEY);
    expect(mergeParams()?.objectKey).toBe(CAUSE_KEY);
  });

  it('병합이 이어졌으면 끝까지 따라간다', async () => {
    // 전기누전 → 누전 → 누설전류 순으로 합쳐진 상태.
    mockGraph(endpoints('Incident', 'Cause'), mergedCount(1), mergeRecords(
      { key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] },
      { key: '3:누설전류', name: '누설전류', aliases: ['누전'] },
    ));

    await add(INCIDENT_KEY, '3:전기누전');

    expect(mergeParams()?.objectKey).toBe('3:누설전류');
  });

  it('병합으로 양 끝이 같아지면 RelationCollapsedError 이고 MERGE 하지 않는다', async () => {
    mockGraph(endpoints('Cause', 'Cause'), mergedCount(1),
      mergeRecords({ key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] }));

    await expect(add('3:전기누전', CAUSE_KEY)).rejects.toThrow(RelationCollapsedError);
    expect(mergeParams()).toBeUndefined();
  });

  it('원래부터 양 끝이 같은 관계는 RelationCollapsedError 가 아니다', async () => {
    // 타입 스탬프 없는 끝점이라 트리플 대조 없이 적재까지 간다.
    mockGraph(endpoints(null, null), mergedCount(1),
      mergeRecords({ key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] }));

    await add('3:전기누전', '3:전기누전');

    expect(mergeParams()?.subjectKey).toBe(CAUSE_KEY);
    expect(mergeParams()?.objectKey).toBe(CAUSE_KEY);
  });

  it('병합 기록을 읽은 뒤 커밋된 병합이면 다시 읽어 존치 노드에 적재한다', async () => {
    const merged = mergeRecords({ key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] });
    let reads = 0;
    runMock.mockImplementation(async (cypher: string, params: { objectKey?: string }) => {
      // 첫 조회 때는 병합이 아직 커밋 전이다.
      if (cypher.includes('AS aliases')) return reads++ === 0 ? mergeRecords() : merged;
      // 옛 노드는 그사이 지워졌다.
      if (cypher.includes('AS subjectType')) {
        return params.objectKey === CAUSE_KEY ? endpoints('Incident', 'Cause') : { records: [] };
      }
      return mergedCount(1);
    });

    await add(INCIDENT_KEY, '3:전기누전');

    expect(mergeParams()?.objectKey).toBe(CAUSE_KEY);
  });

  it('끝점을 읽은 뒤 병합이 노드를 지워 MERGE 가 0건이어도 다시 읽어 존치 노드에 적재한다', async () => {
    const merged = mergeRecords({ key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] });
    let reads = 0;
    runMock.mockImplementation(async (cypher: string, params: { objectKey?: string }) => {
      if (cypher.includes('AS aliases')) return reads++ === 0 ? mergeRecords() : merged;
      // 끝점 조회 때까지는 옛 노드가 있다.
      if (cypher.includes('AS subjectType')) return endpoints('Incident', 'Cause');
      return mergedCount(params.objectKey === CAUSE_KEY ? 1 : 0);
    });

    await add(INCIDENT_KEY, '3:전기누전');

    const targets = runMock.mock.calls.filter(([cypher]) => cypher.includes('MERGE')).map(([, p]) => p.objectKey);
    expect(targets).toEqual(['3:전기누전', CAUSE_KEY]);
  });

  it('양 끝이 각각 다른 노드로 합쳐졌으면 두 존치 노드를 잇는다', async () => {
    mockGraph(endpoints('Incident', 'Cause'), mergedCount(1), mergeRecords(
      { key: INCIDENT_KEY, name: '2026-001', aliases: ['1호 화재'] },
      { key: CAUSE_KEY, name: '누전', aliases: ['전기누전'] },
    ));

    await add('1:1호 화재', '3:전기누전');

    expect(mergeParams()?.subjectKey).toBe(INCIDENT_KEY);
    expect(mergeParams()?.objectKey).toBe(CAUSE_KEY);
  });

  // ── 온톨로지 스키마 준수(#319) ──
  it('온톨로지에 없는 관계 타입은 그래프를 건드리기 전에 거부한다(#319)', async () => {
    mockGraph(endpoints('Incident', 'Cause'));

    const rejected = addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'NOT_IN_ONTOLOGY', CAUSE_KEY, [18]);
    await expect(rejected).rejects.toThrow(OntologyConformanceError);
    // 승인하는 사이 이름이 바뀐 관계일 수 있어 거부 대신 다시 승인을 권한다(WD-1814)
    await expect(rejected).rejects.toThrow(/\(NOT_IN_ONTOLOGY\)\. 잠시 후 다시 승인해 보세요\.$/);
    expect(runMock).not.toHaveBeenCalled(); // 세션 조회조차 하지 않는다.
  });

  it('관계 타입은 있지만 허용되지 않은 (주어타입, 관계, 목적어타입) 조합이면 거부한다(#319)', async () => {
    // CAUSED_BY는 Incident -> Cause만 허용 — Building을 주어로 쓰면 스키마 위반이다.
    mockGraph(endpoints('Building', 'Cause'));

    await expect(addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, '2:본관', 'CAUSED_BY', CAUSE_KEY, [18]))
      .rejects.toThrow(/Building -CAUSED_BY-> Cause.*거부로 정리해 주세요\.$/); // 끝의 거부 안내는 WD-1814
    expect(runMock.mock.calls.some(([cypher]) => cypher.includes('MERGE'))).toBe(false);
  });

  // ── 타입 이름 변경(WD-1813) — 노드의 type 스탬프는 동기화 작업이 맞추기 전까지 옛 이름이다. ──
  it('타입 이름을 바꾸고 노드에 옛 이름이 남아 있어도 적재하고 relationId 를 쓴다(WD-1813)', async () => {
    mockGraph(endpoints('Incident', 'Cause'));

    await addRelation(renamedOntology({ Cause: 'Origin' }), 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18]);

    const mergeCall = runMock.mock.calls.find(([cypher]) => cypher.includes('MERGE'));
    expect(mergeCall?.[1].relationId.toNumber()).toBe(2);
  });

  it('허용되지 않는 조합의 사유에는 지금 타입 이름이 나온다(WD-1813)', async () => {
    mockGraph(endpoints('Building', 'Cause'));

    await expect(addRelation(renamedOntology({ Building: 'Place' }), 9 as VerifiedOntologyId, '2:본관', 'CAUSED_BY', CAUSE_KEY, [18]))
      .rejects.toThrow(/Place -CAUSED_BY-> Cause/);
    expect(runMock.mock.calls.some(([cypher]) => cypher.includes('MERGE'))).toBe(false);
  });

  it('끝점에 타입 스탬프가 없으면 트리플 대조를 건너뛰고 관계 타입 검증만으로 통과시킨다', async () => {
    // 구버전 적재 노드 등 — 여기서 막으면 정상 승인이 진단 불가능한 사유로 거부된다.
    mockGraph(endpoints(null, null));

    await expect(addRelation(CORE_ONTOLOGY, 9 as VerifiedOntologyId, INCIDENT_KEY, 'CAUSED_BY', CAUSE_KEY, [18])).resolves.toBeUndefined();
  });
});
