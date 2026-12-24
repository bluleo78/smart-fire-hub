// property-mutation 단위 테스트 — Neo4j 세션을 모킹해 예약키 거부와 타입 강제 write를 검증한다.
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const runMock = vi.fn();
const closeMock = vi.fn().mockResolvedValue(undefined);
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({
  run: runMock, executeWrite: (work: (tx: unknown) => unknown) => work({ run: runMock }), close: closeMock,
}) }));

import { coercePropertyValue, PropertyAlreadyCorrectedError, PropertyValueInvalidError, setEntityProperty } from './property-mutation.js';
import { GraphTargetMissingError } from './graph-mutation-guard.js';

// 테스트용 온톨로지 id — 모든 쓰기는 이 스코프 안에서만 일어나야 한다.
const TEST_ONTOLOGY_ID = 9 as VerifiedOntologyId;

// `RETURN count(n) AS updated` 결과 모킹 — 기본은 노드 1건을 찾은 정상 경로.
function updatedCount(n: number) {
  return { records: [{ get: (k: string) => (k === 'updated' ? n : undefined) }] };
}

// 병합 기록(존치 노드의 aliases) 조회 결과 모킹. 인자가 없으면 병합이 없는 그래프다.
function mergeRecords(...nodes: { key: string; name: string; aliases: string[] }[]) {
  return { records: nodes.map((n) => ({ get: (k: string) => n[k as keyof typeof n] })) };
}
// 병합 기록 · 속성 SET 응답을 분기(호출 순서가 아니라 Cypher 내용 기준).
// conflict: 존치 노드에 이미 다른 정정값이 있는 그래프.
function mockGraph(updated = 1, redirectResult: unknown = mergeRecords(), conflict = false) {
  runMock.mockImplementation(async (cypher: string) => {
    if (cypher.includes('AS aliases')) return redirectResult;
    if (cypher.includes('AS conflict')) return { records: [{ get: () => conflict }] };
    return updatedCount(updated);
  });
}
// SET 문장 호출(없으면 undefined).
const setCall = () => runMock.mock.calls.find(([cypher]) => cypher.includes('SET n += $props'));

describe('setEntityProperty', () => {
  beforeEach(() => { runMock.mockReset(); mockGraph(); });

  it('number 타입은 숫자로 강제해 SET한다', async () => {
    await setEntityProperty(TEST_ONTOLOGY_ID, '3:화재', '피해액', 'number', '30000000');
    const params = setCall()?.[1];
    expect(params.key).toBe('3:화재');
    expect(params.props['피해액']).toBe(30000000);
  });

  it('date 타입은 YYYY-MM-DD 문자열로 SET한다', async () => {
    await setEntityProperty(TEST_ONTOLOGY_ID, '3:화재', '발생일', 'date', '2026-01-15');
    expect(setCall()?.[1].props['발생일']).toBe('2026-01-15');
  });

  it('date 타입에 형식을 벗어난 정정값이 오면 그래프를 건드리지 않고 거절한다(#311)', async () => {
    await expect(setEntityProperty(TEST_ONTOLOGY_ID, '3:화재', '발생일', 'date', '작년겨울'))
      .rejects.toThrow(PropertyValueInvalidError);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('예약 속성명은 거부한다(노드 정체성 보호)', async () => {
    await expect(setEntityProperty(TEST_ONTOLOGY_ID, '3:화재', 'key', 'text', 'x')).rejects.toThrow();
    expect(runMock).not.toHaveBeenCalled();
  });

  it('ontologyId 속성명도 예약어라 거부한다(#678 — 구버전 판정 스탬프 보호)', async () => {
    await expect(setEntityProperty(TEST_ONTOLOGY_ID, '3:화재', 'ontologyId', 'text', '1')).rejects.toThrow();
    expect(runMock).not.toHaveBeenCalled();
  });

  it('대상 노드가 없으면 GraphTargetMissingError를 던진다(#310 무음 유실 방지)', async () => {
    mockGraph(0);
    await expect(setEntityProperty(TEST_ONTOLOGY_ID, '3:없는엔티티', '피해액', 'number', '100'))
      .rejects.toThrow(GraphTargetMissingError);
  });

  it('정정값이 기존 값과 같아 실제 write가 없어도 성공한다 — MATCH 성사 여부로 판정하기 때문', async () => {
    // SET이 같은 값을 써서 propertiesSet이 0이어도 count(n)은 1이다.
    mockGraph(1);
    await expect(setEntityProperty(TEST_ONTOLOGY_ID, '3:화재', '피해액', 'number', '100')).resolves.toBeUndefined();
  });

  // ── 검수에서 합친 노드(WD-1913) — 병합 전에 등록된 항목은 옛 key 를 쥐고 있다. ──
  const set = (key: string) => setEntityProperty(TEST_ONTOLOGY_ID, key, '피해액', 'number', '100');

  it('합쳐 없앤 key 의 정정값은 존치 노드에 쓴다', async () => {
    mockGraph(1, mergeRecords({ key: '3:화재', name: '화재', aliases: ['큰불'] }));

    await set('3:큰불');

    expect(setCall()?.[1].key).toBe('3:화재');
  });

  it('존치 노드에서 이미 다른 값으로 정정한 속성은 덮어쓰지 않고 거절한다', async () => {
    mockGraph(1, mergeRecords({ key: '3:화재', name: '화재', aliases: ['큰불'] }), true);

    await expect(set('3:큰불')).rejects.toThrow(PropertyAlreadyCorrectedError);
    expect(setCall()).toBeUndefined();
    // 노드 락을 잡은 뒤에 판정해야 그사이 커밋된 정정을 놓치지 않는다.
    const judge = runMock.mock.calls.map(([cypher]) => cypher as string).find((cypher) => cypher.includes('AS conflict'));
    expect(judge).toMatch(/SET n\._mergeLock = true .*RETURN .*AS conflict/);
  });

  it('합치지 않은 key 는 이미 정정한 속성도 다시 정정한다', async () => {
    mockGraph(1, mergeRecords({ key: '3:화재', name: '화재', aliases: ['큰불'] }), true);

    await set('3:화재');

    expect(setCall()?.[1].key).toBe('3:화재');
  });

  it('병합이 이어졌으면 끝까지 따라간다', async () => {
    // 큰불 → 화재 → 화재사고 순으로 합쳐진 상태.
    mockGraph(1, mergeRecords(
      { key: '3:화재', name: '화재', aliases: ['큰불'] },
      { key: '3:화재사고', name: '화재사고', aliases: ['화재'] },
    ));

    await set('3:큰불');

    expect(setCall()?.[1].key).toBe('3:화재사고');
  });

  it('병합 기록을 읽은 뒤 커밋된 병합이면 다시 읽어 존치 노드에 쓴다', async () => {
    const merged = mergeRecords({ key: '3:화재', name: '화재', aliases: ['큰불'] });
    let reads = 0;
    runMock.mockImplementation(async (cypher: string, params: { key?: string }) => {
      // 첫 조회 때는 병합이 아직 커밋 전이다.
      if (cypher.includes('AS aliases')) return reads++ === 0 ? mergeRecords() : merged;
      if (cypher.includes('AS conflict')) return { records: [{ get: () => false }] };
      // 옛 노드는 그사이 지워졌다.
      return updatedCount(params.key === '3:화재' ? 1 : 0);
    });

    await set('3:큰불');

    const sets = runMock.mock.calls.filter(([cypher]) => cypher.includes('SET n += $props'));
    expect(sets.map(([, params]) => params.key)).toEqual(['3:큰불', '3:화재']);
  });

  it('돌려도 없으면 GraphTargetMissingError 이고 문구에 입력 key 가 있다', async () => {
    mockGraph(0, mergeRecords({ key: '3:화재', name: '화재', aliases: ['큰불'] }));

    const err = await set('3:큰불').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(GraphTargetMissingError);
    expect((err as Error).message).toContain('key=3:큰불');
  });
});

// #311 — 정정값은 "사람이 대신 정규화한 값"이므로 dataType 규약을 만족해야 한다.
// 검증이 없으면 date에 '작년겨울'이 그대로 적재되어 정규화 검수 자체가 무의미해진다.
describe('coercePropertyValue', () => {
  it('number는 숫자로 강제하고, 숫자가 아니면 거절한다', () => {
    expect(coercePropertyValue('number', ' 30000000 ')).toBe(30000000);
    expect(() => coercePropertyValue('number', '삼천만원 정도')).toThrow(PropertyValueInvalidError);
  });

  // WD-1900: 예시 숫자(30000000)는 속성 단위가 만원이면 틀린 값을 권하게 되어 뺐다.
  it('number 형식 오류는 쉼표·단위 없이 숫자만 입력하라고 안내한다', () => {
    expect(() => coercePropertyValue('number', '삼천만원')).toThrow('쉼표·단위 없이 숫자만');
    expect(() => coercePropertyValue('number', '삼천만원')).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('30000000') }),
    );
  });

  it('number에 공백만 오면 거절한다 — Number("")가 0이라 0이 조용히 적재되던 구멍', () => {
    expect(() => coercePropertyValue('number', '   ')).toThrow(PropertyValueInvalidError);
  });

  it('date는 YYYY-MM-DD로 정규화하고 관용 표기도 받는다', () => {
    expect(coercePropertyValue('date', '2026-01-05')).toBe('2026-01-05');
    expect(coercePropertyValue('date', '2026.1.5')).toBe('2026-01-05');
    expect(coercePropertyValue('date', '2026년 1월 5일')).toBe('2026-01-05');
  });

  it('date에 날짜가 아닌 값은 거절하고 사유에 형식을 안내한다', () => {
    expect(() => coercePropertyValue('date', '작년겨울')).toThrow(/YYYY-MM-DD/);
  });

  it('date에 달력상 존재하지 않는 날짜는 거절한다(Date가 다음 달로 굴려버리는 값)', () => {
    expect(() => coercePropertyValue('date', '2026-02-31')).toThrow(/존재하지 않는 날짜/);
    expect(() => coercePropertyValue('date', '2026-13-01')).toThrow(PropertyValueInvalidError);
  });

  // 모양은 맞는 없는 날짜에는 형식 안내가 아니라 없는 날짜 안내가 나가야 한다(WD-1860).
  it.each(['2026-02-31', '2026.13.45'])('없는 날짜 %s 의 안내는 형식 오류와 구분한다', (raw) => {
    expect(() => coercePropertyValue('date', raw)).toThrow(`존재하지 않는 날짜입니다: "${raw}"`);
  });

  it('text는 앞뒤 공백을 없애고 연속 공백을 한 칸으로 접는다', () => {
    expect(coercePropertyValue('text', '  전기적   요인 ')).toBe('전기적 요인');
  });

  it('text가 공백뿐이거나 상한(1000자)을 넘으면 거절한다', () => {
    expect(() => coercePropertyValue('text', '   ')).toThrow(PropertyValueInvalidError);
    expect(() => coercePropertyValue('text', 'a'.repeat(1001))).toThrow(/1000자/);
  });
});
