import { describe, it, expect } from 'vitest';
import { formatCorrectedRef, parseCorrectedRef, findPropertyId, isPropertyGone } from './corrected-property-ids.js';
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

describe('isPropertyGone (WD-1920)', () => {
  const ontology: Ontology = {
    ...CORE_ONTOLOGY,
    entities: [
      { ...CORE_ONTOLOGY.entities[0], id: 3, type: 'T3', properties: [{ name: '손해액', description: '', dataType: 'number' }] },
      { ...CORE_ONTOLOGY.entities[0], id: 4, type: 'T4', properties: undefined },
    ],
  };

  it.each([
    ['타입에 속성이 있으면(id 가 없어도) false', '3:화재', '손해액', false],
    ['타입에 그 이름의 속성이 없으면 true', '3:화재', '피해액', true],
    ['속성 목록이 없는 타입은 true', '4:화재', '피해액', true],
    ['타입을 못 찾으면 false', '9:화재', '피해액', false],
    ['타입 id 가 없는 옛 키는 false', 'Vehicle:x', '피해액', false],
  ])('%s', (_label, key, name, expected) => {
    expect(isPropertyGone(ontology, key, name)).toBe(expected);
  });
});
