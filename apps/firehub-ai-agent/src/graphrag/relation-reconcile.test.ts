// relation-reconcile 단위 테스트 — 세션을 목으로 두고 Cypher 발송·묶음 실패 처리만 본다(Cypher 동작은 integration 테스트).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import neo4j from 'neo4j-driver';

const run = vi.fn();
const close = vi.fn();
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({
  run, executeWrite: (work: (tx: unknown) => unknown) => work({ run }), close,
}) }));

// 묶음 실패는 console.warn 으로 남긴다 — 테스트 출력을 어지럽히지 않게 막고, 남기는지도 확인한다.
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

const { reconcileRelation, reconcileIngestedEdges, collectWrittenEdge, RELATION_RECONCILE_BATCH } = await import('./relation-reconcile.js');
import type { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 7 as VerifiedOntologyId;
const counted = (field: string, n: number) => ({ records: [{ get: (k: string) => (k === field ? n : undefined) }] });
const TARGET = { relationId: 10, oldName: '담당', subjectTypeId: 1, objectTypeId: 2 };
const none = { domain: 't', schemaVersion: 1, entities: [], relations: [] } as never;
const renamedTo = (relation: string) => ({ domain: 't', schemaVersion: 1, entities: [], relations: [{ id: 10, relation, subject: 'S', object: 'O', description: '' }] }) as never;

// id 를 싣지 않은 응답(구버전 api 등) — deserializeOntology 가 relation id 를 undefined 로 만든다.
const noIds = { domain: 't', schemaVersion: 1, entities: [], relations: [{ relation: '담당', subject: 'S', object: 'O', description: '' }] } as never;

describe('reconcileIngestedEdges 단위', () => {
  beforeEach(() => { run.mockReset(); close.mockReset(); warn.mockClear(); });

  it('빈 입력은 Cypher 를 보내지 않고 {0,0}', async () => {
    expect(await reconcileIngestedEdges(OID, [], none)).toEqual({ edgesDeleted: 0, edgesRenamed: 0 });
    expect(run).not.toHaveBeenCalled();
  });

  // 관계가 있는데 id 가 하나도 없는 온톨로지는 믿을 수 없다 — 살아 있는 관계를 "정의 없음"으로 보고 간선을 지우면 되돌릴 수 없다.
  it('relation id 가 하나도 없는 온톨로지면 아무것도 지우지·바꾸지 않고 failed 로 알린다', async () => {
    const edges = [{ subjectKey: '1:a', type: '담당', objectKey: '2:b', relationId: 10 }];
    expect(await reconcileIngestedEdges(OID, edges, noIds)).toEqual({ edgesDeleted: 0, edgesRenamed: 0, failed: true });
    expect(run).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('relationId 없는 항목뿐이면 Cypher 를 보내지 않는다', async () => {
    expect(await reconcileIngestedEdges(OID, [{ subjectKey: 'a', type: 'T', objectKey: 'b' }], none))
      .toEqual({ edgesDeleted: 0, edgesRenamed: 0 });
    expect(run).not.toHaveBeenCalled();
  });

  it('지울 항목이 묶음 크기를 넘으면 나눠 보내고 relationId 는 INTEGER 로 바인딩한다', async () => {
    run.mockImplementation((_q: string, p: { items: unknown[] }) => Promise.resolve(counted('deleted', p.items.length)));
    const edges = Array.from({ length: RELATION_RECONCILE_BATCH + 1 }, (_, i) => ({ subjectKey: `1:a${i}`, type: 'T', objectKey: `2:b${i}`, relationId: 10 }));
    const out = await reconcileIngestedEdges(OID, edges, none);
    expect(out).toEqual({ edgesDeleted: RELATION_RECONCILE_BATCH + 1, edgesRenamed: 0 });
    expect(run).toHaveBeenCalledTimes(2);
    const first = (run.mock.calls[0][1] as { items: { relationId: unknown }[] }).items[0];
    expect(neo4j.isInt(first.relationId)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('묶음이 실패하면 던지지 않고 그때까지의 건수에 failed 를 싣는다', async () => {
    run.mockResolvedValueOnce(counted('deleted', 1000)).mockRejectedValueOnce(new Error('neo4j down'));
    const edges = Array.from({ length: RELATION_RECONCILE_BATCH + 1 }, (_, i) => ({ subjectKey: `1:a${i}`, type: 'T', objectKey: `2:b${i}`, relationId: 10 }));
    const out = await reconcileIngestedEdges(OID, edges, none);
    expect(out).toEqual({ edgesDeleted: 1000, edgesRenamed: 0, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('reconcileRelation 단위', () => {
  beforeEach(() => { run.mockReset(); close.mockReset(); warn.mockClear(); });

  it('relation id 가 하나도 없는 온톨로지면 아무것도 지우지·바꾸지 않고 failed 로 알린다', async () => {
    expect(await reconcileRelation(OID, TARGET, noIds)).toEqual({ deleted: 0, renamed: 0, failed: true });
    expect(run).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('삭제 묶음이 실패하면 던지지 않고 그때까지의 건수에 failed 를 싣는다', async () => {
    run.mockResolvedValueOnce(counted('deleted', 2)).mockRejectedValueOnce(new Error('neo4j down'));
    expect(await reconcileRelation(OID, TARGET, none, 2)).toEqual({ deleted: 2, renamed: 0, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('삭제는 relationId·ontologyId 를 INTEGER 로, 접두는 문자열로 바인딩하고 batchSize 만큼 LIMIT 한다', async () => {
    run.mockResolvedValue(counted('deleted', 0));
    expect(await reconcileRelation(OID, TARGET, none, 5)).toEqual({ deleted: 0, renamed: 0 });
    expect(run).toHaveBeenCalledTimes(1); // 0 건이면 반복하지 않는다.
    const p = run.mock.calls[0][1] as Record<string, unknown>;
    expect(neo4j.isInt(p.relationId)).toBe(true);
    expect(neo4j.isInt(p.ontologyId)).toBe(true);
    expect(neo4j.isInt(p.batchSize)).toBe(true);
    expect(p).toMatchObject({ oldName: '담당', subjectPrefix: '1:', objectPrefix: '2:' });
    expect(run.mock.calls[0][0]).toContain('x.ontologyId = $ontologyId');
  });

  it('건수가 batchSize 미만이 될 때까지 반복한다 — 무한 루프 방지로 반복 상한이 있다', async () => {
    run.mockResolvedValueOnce(counted('deleted', 2)).mockResolvedValueOnce(counted('deleted', 2)).mockResolvedValueOnce(counted('deleted', 1));
    expect(await reconcileRelation(OID, TARGET, none, 2)).toEqual({ deleted: 5, renamed: 0 });
    expect(run).toHaveBeenCalledTimes(3);
    // 계속 batchSize 만큼 처리된다고 보고하는 비정상 응답 — 상한에서 멈추고 failed 로 알린다.
    run.mockReset(); close.mockReset();
    run.mockResolvedValue(counted('deleted', 2));
    const out = await reconcileRelation(OID, TARGET, none, 2);
    expect(out.failed).toBe(true);
    expect(run.mock.calls.length).toBeLessThan(100_000);
  });

  it('이름 바꾸기는 새 이름 충돌 삭제를 먼저 끝낸 뒤 이름을 바꾼다', async () => {
    run.mockImplementation((q: string) => Promise.resolve(q.includes('DELETE') ? counted('deleted', 0) : counted('renamed', 0)));
    expect(await reconcileRelation(OID, TARGET, renamedTo('관리'))).toEqual({ deleted: 0, renamed: 0 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0][0]).toContain('DELETE');
    expect(run.mock.calls[1][0]).toContain('SET x.type = $newName');
    expect(run.mock.calls[1][1]).toMatchObject({ newName: '관리' });
  });
});

describe('collectWrittenEdge 단위', () => {
  it('키 subject|type|object 로 중복을 없애고 먼저 온 항목을 남기며, relationId 는 있을 때만 싣는다', () => {
    const map = new Map<string, import('./relation-reconcile.js').WrittenEdge>();
    collectWrittenEdge(map, { subjectKey: '1:a', type: '담당', objectKey: '2:b', relationId: 10 });
    collectWrittenEdge(map, { subjectKey: '1:a', type: '담당', objectKey: '2:b', relationId: 11 }); // 중복 — 무시
    collectWrittenEdge(map, { subjectKey: '1:a', type: '관리', objectKey: '2:b', confidence: 0.9 }); // id 없음 — 키 자체가 없다
    expect(map.size).toBe(2);
    expect(map.get('1:a|담당|2:b')).toEqual({ subjectKey: '1:a', type: '담당', objectKey: '2:b', relationId: 10 });
    expect(map.get('1:a|관리|2:b')).toStrictEqual({ subjectKey: '1:a', type: '관리', objectKey: '2:b' });
  });
});
