import { describe, it, expect } from 'vitest';
import { formatCorrectedRef, parseCorrectedRef, findPropertyId } from './corrected-property-ids.js';
import { CORE_ONTOLOGY, type Ontology } from './ontology.js';

describe('정정 속성 항목 (WD-1912)', () => {
  it('이름에 ":" 가 있어도 첫 ":" 에서 자른다', () => {
    expect(formatCorrectedRef(5, 'a:b')).toBe('5:a:b');
    expect(parseCorrectedRef('5:a:b')).toEqual({ id: 5, name: 'a:b' });
  });

  it.each(['x', '0:a', 'a:b', ':a'])('모양이 아닌 항목 %s 는 undefined', (ref) => {
    expect(parseCorrectedRef(ref)).toBeUndefined();
  });

  it('entityKey 의 타입 id 로 타입을 찾아 속성 id 를 돌려준다', () => {
    const ontology: Ontology = {
      ...CORE_ONTOLOGY,
      entities: [3, 4].map((id) => ({
        ...CORE_ONTOLOGY.entities[0], id, type: `T${id}`,
        properties: [{ id: id * 10, name: '피해액', description: '', dataType: 'number' as const }],
      })),
    };
    expect(findPropertyId(ontology, '4:화재', '피해액')).toBe(40);
    expect(findPropertyId(ontology, '4:화재', '없음')).toBeUndefined();
    expect(findPropertyId(ontology, '9:화재', '피해액')).toBeUndefined();
    expect(findPropertyId(ontology, '화재', '피해액')).toBeUndefined();
  });
});
