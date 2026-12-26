// 누가 말했는지 알 수 없는 값의 판정(WD-2041) — 실 그래프 조회는 dataset-cleanup.integration.test.ts 가 본다.
import { describe, expect, it } from 'vitest';
import { hasUnattributedValue, isUndecidable } from './undecidable-nodes.js';

const node = (sources: string[], corrected: string[] = []) => ({
  key: 'k', type: 'Incident', props: { 피해액: 100 }, sources, corrected, hasTableSource: true,
});

describe('누가 말했는지 알 수 없는 값', () => {
  it.each<[string, string[], string[], boolean]>([
    ['기록이 없다', [], [], true],
    ['알 수 없음만 있다', ['u:::피해액'], [], true],
    ['알 수 없음과 지운 표뿐이다', ['u:::피해액', 't:42::피해액'], [], true],
    ['다른 속성의 기록만 있다', ['t:43::비고:피해액'], [], true],
    ['지운 표만 말했다 — 정리가 지운다', ['t:42::피해액'], [], false],
    ['다른 표도 말했다', ['t:42::피해액', 't:43::피해액'], [], false],
    ['알 수 없음이지만 문서도 말했다', ['u:::피해액', 'c:43:7:피해액'], [], false],
    ['기록이 없지만 사람이 정정했다', [], ['피해액'], false],
  ])('%s', (_name, sources, corrected, expected) => {
    expect(hasUnattributedValue(node(sources, corrected), new Set([42]))).toBe(expected);
  });

  it('속성이 없는 노드는 가릴 값이 없다', () => {
    expect(hasUnattributedValue({ ...node([]), props: {} }, new Set([42]))).toBe(false);
  });
});

describe('지운 데이터셋의 내용이 남았는지 가릴 수 없는 노드', () => {
  const judge = (props: Record<string, unknown>) => isUndecidable('k', 'Incident', props, new Set([42, 43]));
  it.each<[string, Record<string, unknown>, boolean]>([
    ['살아 있는 표와 함께 쓰고 별칭이 있다', { sourceDatasetIds: [42, 44], aliases: ['다른 이름'] }, true],
    ['살아 있는 표와 함께 쓰고 기록 없는 값이 있다', { sourceDatasetIds: [42, 44], 피해액: 1 }, true],
    ['살아 있는 표와 함께 쓰지만 별칭도 값도 없다', { sourceDatasetIds: [42, 44] }, false],
    ['알 수 없음 값을 함께 지운 표만 말했다', { sourceDatasetIds: [42, 43, 44], 피해액: 1, propertySources: ['u:::피해액', 't:43::피해액'] }, true],
    ['남은 출처가 모두 지운 표다', { sourceDatasetIds: [42, 43], aliases: ['다른 이름'], 피해액: 1 }, false],
    ['문서 출처가 있다', { sourceDatasetIds: [42, 43], sourceChunkIds: [], aliases: ['다른 이름'] }, true],
    ['별칭이 문자열 목록이 아닌 옛 값이다', { sourceDatasetIds: [42, 44], aliases: '옛 값' }, false],
  ])('%s', (_name, props, expected) => { expect(judge(props)).toBe(expected); });
});
