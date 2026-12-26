import { describe, expect, it } from 'vitest';

import { fitPieLabel, pieLabelRoom } from './pie-label-fit';

/** 코드 포인트 하나를 폭 1로 세는 시험용 측정 함수 */
const len = (s: string) => Array.from(s).length;

describe('fitPieLabel', () => {
  it('다 들어가면 「이름 (비율)」 그대로다', () => {
    expect(fitPieLabel('서울', '60%', 20, len)).toBe('서울 (60%)');
  });
  it('안 들어가면 이름만 줄여 말줄임표를 붙인다', () => {
    expect(fitPieLabel('서울특별시 종로구', '60%', 10, len)).toBe('서울특… (60%)');
  });
  it('이름이 한 글자도 안 들어가면 비율만 남긴다', () => {
    expect(fitPieLabel('서울특별시 종로구', '60%', 7, len)).toBe('60%');
  });
  it('비율도 안 들어가면 빈 문자열이다', () => {
    expect(fitPieLabel('서울특별시 종로구', '60%', 2, len)).toBe('');
  });
  it('서로게이트 쌍은 반으로 자르지 않는다', () => {
    expect(fitPieLabel('🔥🔥🔥🔥', '60%', 9, len)).toBe('🔥🔥… (60%)');
  });
});

describe('pieLabelRoom', () => {
  it('end 는 왼쪽 가장자리까지에서 여유 4px 를 뺀다', () => {
    expect(pieLabelRoom({ x: 60, textAnchor: 'end' }, 300)).toBe(56);
  });
  it('start 는 오른쪽 가장자리까지에서 여유 4px 를 뺀다', () => {
    expect(pieLabelRoom({ x: 200, textAnchor: 'start' }, 300)).toBe(96);
  });
  it('middle 은 가까운 쪽의 두 배에서 양쪽 여유를 뺀다', () => {
    expect(pieLabelRoom({ x: 100, textAnchor: 'middle' }, 300)).toBe(192);
  });
  it('middle 은 오른쪽이 가까우면 오른쪽 거리를 쓴다', () => {
    expect(pieLabelRoom({ x: 200, textAnchor: 'middle' }, 300)).toBe(192);
  });
  it('textAnchor 가 없으면 start 로 본다', () => {
    expect(pieLabelRoom({ x: 200 }, 300)).toBe(96);
  });
  it('음수면 0 이다', () => {
    expect(pieLabelRoom({ x: 2, textAnchor: 'end' }, 300)).toBe(0);
  });
});
