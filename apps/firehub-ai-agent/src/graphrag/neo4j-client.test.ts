import { GraphReadableOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

// 주의: './neo4j-client' 자체를 부분 목킹(vi.mock + importOriginal)하면
// readWholeGraph 내부에서 같은 모듈의 getSession()을 호출할 때 ESM 바인딩이
// 모듈 내부 지역 참조를 그대로 사용하므로 목킹이 가로채지 못한다.
// 대신 실제 I/O 경계인 'neo4j-driver' 패키지를 목킹해 getDriver/getSession을
// 실제로 거치면서 세션만 가짜로 대체한다.
// #308: 드라이버를 통째로 가짜 객체로 대체하면 Integer 판별(isInt) 같은 실제 타입 의미가 사라져
// "저장 타입이 무엇인가"에 달린 결함을 목이 통과시켜 버린다. driver()만 가짜 세션으로 갈아끼우고
// int/isInt 등 값 헬퍼는 실제 구현을 그대로 쓴다.
const runMock = vi.fn();
const closeMock = vi.fn();
vi.mock('neo4j-driver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('neo4j-driver')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      driver: () => ({ session: () => ({ run: runMock, close: closeMock }) }),
    },
  };
});

import neo4j from 'neo4j-driver';
import { readWholeGraph, warmUpGraphRead } from './neo4j-client.js';

// 실제 neo4j Integer — INTEGER로 저장된 속성이 드라이버에서 돌아오는 형태.
const int = (n: number) => neo4j.int(n);
const rec = (obj: Record<string, unknown>) => ({ get: (k: string) => obj[k] });
// 드라이버가 던지는 실제 Neo4jError — 재시도 판정(Neo4jError.isRetriable)이 코드로 갈린다. GQL 상태 인자는 판정과 무관한 자리값.
const neo4jError = (message: string, code: string) => new neo4j.Neo4jError(message, code, '50N42', 'test');

describe('readWholeGraph', () => {
  afterEach(() => vi.clearAllMocks());

  it('노드/엣지를 매핑하고 sourceChunkCount를 number로 변환한다', async () => {
    runMock
      .mockResolvedValueOnce({ records: [
        rec({ key: 'incident:a', type: 'Incident', name: '화재A', sourceChunkCount: int(3) }),
        rec({ key: 'building:b', type: 'Building', name: '상가', sourceChunkCount: int(1) }),
        rec({ key: 'regulation:c', type: 'Regulation', name: '규정', sourceChunkCount: int(0) }), // 고립 노드
      ] })
      .mockResolvedValueOnce({ records: [
        rec({ subjectKey: 'incident:a', type: 'OCCURRED_AT', objectKey: 'building:b' }),
      ] });

    const g = await readWholeGraph(5 as GraphReadableOntologyId);
    expect(g.nodes).toHaveLength(3);
    expect(g.nodes[0]).toEqual({ key: 'incident:a', type: 'Incident', name: '화재A', sourceChunkCount: 3 });
    expect(g.nodes[2].sourceChunkCount).toBe(0); // 고립 노드도 포함
    expect(g.edges).toEqual([{ subjectKey: 'incident:a', type: 'OCCURRED_AT', objectKey: 'building:b' }]);
    expect(closeMock).toHaveBeenCalled(); // 세션 정리
  });

  // WD-382: 표 투영 노드는 출처 데이터셋 id 와 적재된 사용자 속성을 함께 돌려준다. 정체성·출처 예약 키는 속성에서 빼고,
  // 값이 없으면 필드를 생략한다(문서 노드 응답 모양은 그대로).
  it('출처 데이터셋 id·사용자 속성을 돌려주고 예약 키는 속성에서 뺀다', async () => {
    runMock
      .mockResolvedValueOnce({ records: [
        rec({
          key: 'incident:t', type: 'Incident', name: '표 화재', sourceChunkCount: int(0),
          sourceDatasetIds: [int(999), int(7)],
          props: {
            key: 'incident:t', type: 'Incident', name: '표 화재', sourceDatasetIds: [int(999)],
            schemaVersion: int(1), ontologyId: int(5), 피해액: int(9077284), 원인: '누전', 면적: 12.5,
          },
        }),
        rec({ key: 'incident:d', type: 'Incident', name: '문서 화재', sourceChunkCount: int(2), sourceDatasetIds: null,
          props: { key: 'incident:d', type: 'Incident', name: '문서 화재', sourceChunkIds: ['c1', 'c2'] } }),
      ] })
      .mockResolvedValueOnce({ records: [] });

    const g = await readWholeGraph(5 as GraphReadableOntologyId);
    expect(g.nodes[0].sourceDatasetIds).toEqual([999, 7]);
    expect(g.nodes[0].properties).toEqual({ 피해액: 9077284, 원인: '누전', 면적: 12.5 });
    // 문서 노드: 출처 데이터셋·사용자 속성이 없으면 필드 자체가 없다
    expect(g.nodes[1]).toEqual({ key: 'incident:d', type: 'Incident', name: '문서 화재', sourceChunkCount: 2 });
    // 그래프 조회가 두 값을 함께 읽는다
    expect(runMock.mock.calls[0][0]).toContain('n.sourceDatasetIds AS sourceDatasetIds');
    expect(runMock.mock.calls[0][0]).toContain('properties(n) AS props');
  });

  // WD-1668: aliases 는 있을 때만 배열로 싣고(sourceDatasetIds 와 같은 꼴), props 에 섞여 와도 properties 로는 새지 않는다.
  it('aliases 가 있으면 배열로 싣고 없거나 비면 키를 생략하며 properties 에는 넣지 않는다 (WD-1668)', async () => {
    runMock
      .mockResolvedValueOnce({ records: [
        rec({ key: 'incident:a', type: 'Incident', name: '화재원인', sourceChunkCount: int(1), aliases: ['발화원인', '발화 원인'],
          props: { key: 'incident:a', name: '화재원인', aliases: ['발화원인', '발화 원인'] } }),
        rec({ key: 'incident:b', type: 'Incident', name: '없음', sourceChunkCount: int(1), aliases: null, props: { key: 'incident:b' } }),
        rec({ key: 'incident:c', type: 'Incident', name: '빈목록', sourceChunkCount: int(1), aliases: [] }),
      ] })
      .mockResolvedValueOnce({ records: [] });

    const g = await readWholeGraph(5 as GraphReadableOntologyId);
    expect(g.nodes[0].aliases).toEqual(['발화원인', '발화 원인']);
    expect(g.nodes[0]).not.toHaveProperty('properties');
    expect('aliases' in g.nodes[1]).toBe(false);
    expect('aliases' in g.nodes[2]).toBe(false);
    // 비리스트 옛 aliases 속성도 에러 없이 빈 리스트로 읽는 식인지(WD-1668).
    expect(runMock.mock.calls[0][0]).toContain('IS :: LIST<STRING NOT NULL> THEN n.aliases ELSE [] END, []) AS aliases');
  });

  // 5-4: schemaVersion이 있는 노드는 number로 변환해 포함하고, 스탬프 도입 이전 레거시 노드(속성
  // 없음 → null)는 필드 자체를 생략한다 — "0/구버전"과 "값 없음"을 UI가 혼동하지 않게 하는 계약.
  it('schemaVersion이 있으면 number로 포함하고, 없으면(레거시 노드) 필드를 생략한다', async () => {
    runMock
      .mockResolvedValueOnce({ records: [
        rec({ key: 'incident:a', type: 'Incident', name: '화재A', sourceChunkCount: int(1), schemaVersion: int(3) }),
        rec({ key: 'legacy:b', type: 'Building', name: '레거시', sourceChunkCount: int(1), schemaVersion: null }),
      ] })
      .mockResolvedValueOnce({ records: [] });

    const g = await readWholeGraph(5 as GraphReadableOntologyId);
    expect(g.nodes[0].schemaVersion).toBe(3);
    expect(g.nodes[1]).not.toHaveProperty('schemaVersion');
  });

  // #308 회귀 가드: 쓰기측 버그로 FLOAT(1.0)로 적재된 기존 노드는 드라이버가 plain JS number로 돌려준다.
  // 이때 .toNumber()를 호출하면 TypeError로 readWholeGraph 전체가 throw돼 그래프 조회가 502가 됐다.
  // 위 테스트들이 int()만 흘려보내 이 경로를 놓쳤으므로, 실제 저장 타입(FLOAT)을 반영한 케이스를 둔다.
  it('schemaVersion이 FLOAT(plain number)로 저장돼 있어도 throw 없이 number로 반환한다', async () => {
    runMock
      .mockResolvedValueOnce({ records: [
        rec({ key: 'incident:a', type: 'Incident', name: '화재A', sourceChunkCount: int(1), schemaVersion: 1 }),
      ] })
      .mockResolvedValueOnce({ records: [] });

    const g = await readWholeGraph(5 as GraphReadableOntologyId);
    expect(g.nodes[0].schemaVersion).toBe(1);
  });

  // #678: schema_version은 온톨로지별 독립 카운터라, 어느 온톨로지의 버전인지(ontologyId)를 함께
  // 읽지 않으면 "구버전" 판정이 불가능하다 — schemaVersion과 동일한 계약(레거시 노드는 필드 생략).
  it('ontologyId가 있으면 number로 포함하고, 없으면(레거시 노드) 필드를 생략한다', async () => {
    runMock
      .mockResolvedValueOnce({ records: [
        rec({ key: 'incident:a', type: 'Incident', name: '화재A', sourceChunkCount: int(1), schemaVersion: int(3), ontologyId: int(5) }),
        rec({ key: 'legacy:b', type: 'Building', name: '레거시', sourceChunkCount: int(1), schemaVersion: null, ontologyId: null }),
      ] })
      .mockResolvedValueOnce({ records: [] });

    const g = await readWholeGraph(5 as GraphReadableOntologyId);
    expect(g.nodes[0].ontologyId).toBe(5);
    expect(g.nodes[1]).not.toHaveProperty('ontologyId');
  });

  // 테넌트 격리의 실질 경계 — Neo4j 는 단일 공유 DB 라 RLS 가 없고, 노드에 tenantId 도 없다.
  // 유일하게 신뢰할 수 있는 스코프 축이 loader 가 스탬프하는 ontologyId 이고, 그 온톨로지가
  // 요청자 테넌트 소유인지는 firehub-api 가 RLS 걸린 ontology 테이블로 이미 검증한다.
  // 따라서 여기서 술어가 빠지면 그 위의 모든 검증이 무의미해진다 — 쿼리 자체를 단언한다.
  it('노드·엣지 쿼리 모두 ontologyId 로 스코프하고 INTEGER 로 바인딩한다', async () => {
    runMock.mockResolvedValue({ records: [] });

    await readWholeGraph(7 as GraphReadableOntologyId);

    const [nodeCypher, nodeParams] = runMock.mock.calls[0];
    expect(nodeCypher).toContain('n.ontologyId = $ontologyId');
    const [edgeCypher, edgeParams] = runMock.mock.calls[1];
    // 엣지는 양끝이 모두 스코프 안일 때만 — 한쪽만 걸면 남의 노드가 엣지를 타고 딸려 나온다.
    expect(edgeCypher).toContain('a.ontologyId = $ontologyId');
    expect(edgeCypher).toContain('b.ontologyId = $ontologyId');
    // #308 과 같은 함정: plain number 를 넘기면 FLOAT 로 직렬화된다. 적재측이 neo4j.int() 로
    // INTEGER 를 썼으므로 조회측도 INTEGER 여야 타입 의미가 어긋나지 않는다.
    expect(neo4j.isInt(nodeParams.ontologyId)).toBe(true);
    expect(nodeParams.ontologyId.toNumber()).toBe(7);
    expect(neo4j.isInt(edgeParams.ontologyId)).toBe(true);
  });
});

// 5-6: 엔티티 타입 리네임이 entity_type_id 보존 기반의 순수 DB 연산이 되어(entityKey가 typeId 기반)
// Neo4j 마이그레이션(renameEntityType)이 불필요해졌다 — 이 describe 블록 전체를 제거했다.

// WD-1634: 기동 직후 워밍업 — readWholeGraph 와 같은 쿼리 문자열을 돌려야 Neo4j 계획 캐시가 맞는다.
describe('warmUpGraphRead', () => {
  // runMock 은 테스트마다 초기화하고, 스파이는 끝나면 복원한다.
  beforeEach(() => {
    vi.clearAllMocks();
    runMock.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('readWholeGraph 와 같은 두 쿼리를 ontologyId -1 로 돌리고 세션을 닫는다', async () => {
    runMock.mockResolvedValue({ records: [] });
    await readWholeGraph(5 as GraphReadableOntologyId);
    const nodeQuery = runMock.mock.calls[0][0];
    const edgeQuery = runMock.mock.calls[1][0];
    vi.clearAllMocks();
    runMock.mockResolvedValue({ records: [] });

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await warmUpGraphRead();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('워밍업 완료');
    log.mockRestore();
    expect(runMock.mock.calls[0][0]).toBe(nodeQuery);
    expect(runMock.mock.calls[1][0]).toBe(edgeQuery);
    expect(runMock.mock.calls[0][1].ontologyId.toNumber()).toBe(-1);
    expect(runMock.mock.calls[1][1].ontologyId.toNumber()).toBe(-1);
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('재시도를 다 써도 실패하면 throw 하지 않고 warn 한 번만 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    runMock.mockRejectedValue(neo4jError('down', neo4j.error.SERVICE_UNAVAILABLE));

    await expect(warmUpGraphRead({ maxRetries: 1, retryDelayMs: 0 })).resolves.toBeUndefined();

    expect(runMock).toHaveBeenCalledTimes(2); // 첫 시도 + 재시도 1
    expect(closeMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('인증 실패 같은 영구 오류는 재시도하지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    runMock.mockRejectedValue(neo4jError('잘못된 자격증명', 'Neo.ClientError.Security.Unauthorized'));

    await warmUpGraphRead({ maxRetries: 5, retryDelayMs: 0 });

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('처음 실패해도(Neo4j 가 아직 안 떴음) 재시도해 데운다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    runMock
      .mockRejectedValueOnce(neo4jError('Bolt 아직 안 뜸', neo4j.error.SERVICE_UNAVAILABLE))
      .mockResolvedValue({ records: [] });

    await warmUpGraphRead({ maxRetries: 2, retryDelayMs: 0 });

    expect(runMock).toHaveBeenCalledTimes(3); // 실패 1 + 성공 시도의 노드·엣지 쿼리 2
    expect(closeMock).toHaveBeenCalledTimes(2); // 시도마다 세션을 닫는다
    expect(warn).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('총 시간 상한(maxTotalMs)을 넘기면 남은 횟수가 있어도 멈춘다 (WD-1634 리뷰 후속)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 시도마다 시계가 40초씩 흐른 것처럼 — 연결 timeout 을 기다린 시도를 흉내 낸다.
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    runMock.mockImplementation(async () => {
      now += 40_000;
      throw neo4jError('timeout', neo4j.error.SERVICE_UNAVAILABLE);
    });

    await warmUpGraphRead({ maxRetries: 100, retryDelayMs: 0, maxTotalMs: 60_000 });

    expect(runMock).toHaveBeenCalledTimes(2); // 40초 뒤 재시도 1 → 80초로 상한을 넘겨 멈춤
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('signal 이 중단되면 재시도 대기 중에 바로 멈추고 실패 로그를 남기지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const controller = new AbortController();
    runMock.mockRejectedValue(neo4jError('down', neo4j.error.SERVICE_UNAVAILABLE));

    const done = warmUpGraphRead({ maxRetries: 100, retryDelayMs: 60_000, signal: controller.signal });
    // 첫 시도가 실패해 60초 대기에 들어간 뒤 중단한다.
    await vi.waitFor(() => expect(runMock).toHaveBeenCalledTimes(1));
    controller.abort();
    await done;

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('이미 중단된 signal 이면 시도하지 않는다', async () => {
    const controller = new AbortController();
    controller.abort();

    await warmUpGraphRead({ signal: controller.signal });

    expect(runMock).not.toHaveBeenCalled();
  });
});
