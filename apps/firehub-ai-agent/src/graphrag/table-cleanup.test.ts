// table-cleanup.test.ts — 정리 모듈의 순수 함수.
import { describe, it, expect } from 'vitest';
import { edgeIdsOf } from './table-cleanup.js';

describe('edgeIdsOf', () => {
  it('relationId 가 없으면 「주어|타입|목적어」 하나다', () => {
    expect(edgeIdsOf({ subjectKey: '1:a', type: '원인', objectKey: '2:b' })).toEqual(['1:a|원인|2:b']);
  });

  it('relationId 가 있으면 타입 이름이 바뀌어도 같은 간선으로 볼 이름을 더한다', () => {
    expect(edgeIdsOf({ subjectKey: '1:a', type: '원인', objectKey: '2:b', relationId: 5 }))
      .toEqual(['1:a|원인|2:b', '1:a|#5|2:b']);
  });
});
