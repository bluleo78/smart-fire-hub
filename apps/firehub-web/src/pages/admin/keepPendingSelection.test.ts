import { describe, expect, it } from 'vitest';

import { keepPendingSelection } from './keepPendingSelection';

describe('keepPendingSelection — 저장 중 바꾼 체크 남기기 (WD-1974)', () => {
  it('요청 뒤 바꾼 것이 없으면 서버 값 그대로다 — 서버가 보탠 항목도 받는다', () => {
    expect(keepPendingSelection([1, 2, 9], [1, 2], [1, 2])).toEqual([1, 2, 9]);
  });

  it('요청 뒤 켠 것과 끈 것만 서버 값 위에 얹는다', () => {
    expect(keepPendingSelection([1, 2], [1, 2], [2, 3])).toEqual([2, 3]);
  });

  it('요청 뒤 켠 항목이 서버 값에 이미 있으면 두 번 넣지 않는다', () => {
    expect(keepPendingSelection([1, 3], [1], [1, 3])).toEqual([1, 3]);
  });
});
