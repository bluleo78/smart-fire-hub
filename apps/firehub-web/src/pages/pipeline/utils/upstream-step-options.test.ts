import { describe, expect, it } from 'vitest';

import { upstreamStepOptions } from './upstream-step-options';

/** 후보 계산에 필요한 필드만 가진 스텝 */
const s = (tempId: string, name: string, dependsOnTempIds: string[] = []) => ({ tempId, name, dependsOnTempIds });

describe('upstreamStepOptions (WD-1950)', () => {
  it('자기 자신·이미 선행·뒤 스텝 전부를 빼고 순번 순으로 준다', () => {
    const steps = [s('a', '추출'), s('b', '변환', ['a']), s('c', '적재', ['b'])];
    expect(upstreamStepOptions(steps, 'a')).toEqual([]);
    expect(upstreamStepOptions(steps, 'c')).toEqual([{ value: 'a', label: '#1 추출' }]);
  });

  it('이름이 비거나 공백뿐이면 「스텝 #n」, 이름이 같으면 순번으로 갈린다', () => {
    const steps = [s('a', ''), s('b', '  '), s('c', '추출'), s('d', '추출'), s('e', '끝')];
    expect(upstreamStepOptions(steps, 'e')).toEqual([
      { value: 'a', label: '스텝 #1' },
      { value: 'b', label: '스텝 #2' },
      { value: 'c', label: '#3 추출' },
      { value: 'd', label: '#4 추출' },
    ]);
  });

  it('이미 순환인 데이터에서도 멈추지 않고 뒤 스텝을 뺀다', () => {
    const steps = [s('a', 'A', ['b']), s('b', 'B', ['a']), s('c', 'C')];
    expect(upstreamStepOptions(steps, 'a')).toEqual([{ value: 'c', label: '#3 C' }]);
  });
});
