// 속성 출처 항목의 모양(접두 만들기·되읽기)을 검증한다 (WD-1864). Cypher 절의 동작은 property-sources.integration.test.ts 담당.
import neo4j from 'neo4j-driver';
import { describe, it, expect } from 'vitest';
import {
  PROPERTY_SOURCES_KEY, UNKNOWN_SOURCE_PREFIX, chunkSourcePrefix, mergePropertySources, parsePropertySource, tableSourcePrefix,
  type PropertyNode,
} from './property-sources.js';
import { RESERVED_NODE_KEYS } from './reserved-node-keys.js';

describe('속성 출처 항목 (WD-1864)', () => {
  it('접두 모양이 종류:데이터셋:묶음: 이다', () => {
    expect(chunkSourcePrefix(12, 345)).toBe('c:12:345:');
    expect(tableSourcePrefix(12)).toBe('t:12::');
    expect(UNKNOWN_SOURCE_PREFIX).toBe('u:::');
  });

  it('세 모양을 읽고, 속성명의 : 는 그대로 둔다', () => {
    expect(parsePropertySource('c:12:345:피해액')).toEqual({ kind: 'c', datasetId: 12, chunkId: 345, property: '피해액' });
    expect(parsePropertySource('t:12::피해액')).toEqual({ kind: 't', datasetId: 12, property: '피해액' });
    expect(parsePropertySource('u:::피해액')).toEqual({ kind: 'u', property: '피해액' });
    expect(parsePropertySource('c:1:2:비고:기타')).toEqual({ kind: 'c', datasetId: 1, chunkId: 2, property: '비고:기타' });
  });

  it('모양이 다르면 undefined 다', () => {
    for (const bad of ['abc', 'c:1:2', 'c:1::x', 't:1:2:x', 'u::1:x', 'x:1:2:y', 'u:::']) {
      expect(parsePropertySource(bad)).toBeUndefined();
    }
  });

  it('propertySources 는 예약 키다', () => {
    expect(PROPERTY_SOURCES_KEY).toBe('propertySources');
    expect(RESERVED_NODE_KEYS.has(PROPERTY_SOURCES_KEY)).toBe(true);
  });
});

// 동의어 병합에서 두 노드의 목록을 합치는 규칙 (WD-1864). keeper 가 남는 노드, loser 가 지워지는 노드다.
describe('mergePropertySources (WD-1864)', () => {
  const node = (props: Record<string, unknown>, sources: string[] = [], corrected: string[] = []): PropertyNode =>
    ({ props, sources, corrected });
  const A = 'c:1:10:피해액';
  const B = 't:2::피해액';
  const U = 'u:::피해액';
  const merged = (keeper: PropertyNode, loser: PropertyNode) => mergePropertySources(keeper, loser).sort();

  it('값이 같으면 두 노드 항목의 합집합이다(중복 없음)', () => {
    expect(merged(node({ 피해액: 3500 }, [A, B]), node({ 피해액: 3500 }, [B]))).toEqual([A, B]);
  });

  it('값이 다르면 남는 노드의 항목만 둔다', () => {
    expect(merged(node({ 피해액: 3500 }, [A]), node({ 피해액: 100 }, [B]))).toEqual([A]);
  });

  it('값이 같고 한쪽만 기록이 있으면 알 수 없음을 더한다', () => {
    expect(merged(node({ 피해액: 3500 }, [A]), node({ 피해액: 3500 }))).toEqual([A, U]);
    expect(merged(node({ 피해액: 3500 }), node({ 피해액: 3500 }, [B]))).toEqual([B, U]);
  });

  it('기록 없는 쪽이 정정값이면 알 수 없음을 더하지 않는다', () => {
    expect(merged(node({ 피해액: 3500 }, [A]), node({ 피해액: 3500 }, [], ['피해액']))).toEqual([A]);
    expect(merged(node({ 피해액: 3500 }, [], ['피해액']), node({ 피해액: 3500 }, [B]))).toEqual([B]);
  });

  it('둘 다 기록이 없으면 그 속성의 항목이 없다', () => {
    expect(merged(node({ 피해액: 3500 }), node({ 피해액: 3500 }))).toEqual([]);
  });

  it('지워지는 노드의 정정값이 옮겨지면 지워지는 노드의 항목만 둔다', () => {
    expect(merged(node({ 피해액: 3500 }, [A]), node({ 피해액: 100 }, [B], ['피해액']))).toEqual([B]);
    // 남는 노드가 정정했다는 표시만 있고 값이 없으면 역시 옮겨진다(CARRY_CORRECTED 와 같은 조건).
    expect(merged(node({}, [A], ['피해액']), node({ 피해액: 100 }, [B], ['피해액']))).toEqual([B]);
  });

  it('정정값이 옮겨지고 남는 노드의 옛 값이 같았으면 남는 노드의 항목도 더한다', () => {
    expect(merged(node({ 피해액: 3500 }, [A]), node({ 피해액: 3500 }, [B], ['피해액']))).toEqual([A, B]);
  });

  it('둘 다 정정값이고 다르면 남는 노드의 항목만 둔다', () => {
    expect(merged(node({ 피해액: 3500 }, [A], ['피해액']), node({ 피해액: 100 }, [B], ['피해액']))).toEqual([A]);
  });

  it('INTEGER 3500 과 숫자 3500 은 같은 값이다', () => {
    expect(merged(node({ 피해액: neo4j.int(3500) }, [A]), node({ 피해액: 3500 }, [B]))).toEqual([A, B]);
  });

  it('남는 노드에 없고 정정도 아닌 속성의 항목은 옮기지 않는다', () => {
    expect(merged(node({}), node({ 피해액: 3500 }, [B]))).toEqual([]);
  });

  it('속성명에 : 가 있어도 다른 속성의 항목과 섞이지 않는다', () => {
    expect(merged(
      node({ 기타: '가', '비고:기타': '나' }, ['c:1:1:기타', 'c:1:2:비고:기타']),
      node({ 기타: '다', '비고:기타': '나' }, ['c:2:3:기타', 'c:2:4:비고:기타']),
    )).toEqual(['c:1:1:기타', 'c:1:2:비고:기타', 'c:2:4:비고:기타']);
  });
});
