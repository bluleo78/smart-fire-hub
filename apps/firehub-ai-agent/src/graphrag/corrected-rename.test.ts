// 속성 이름을 바꾼 뒤 정정값을 지금 이름으로 옮기는 계획(planCorrectedRename) 단위 테스트 (WD-1912).
import { describe, it, expect } from 'vitest';
import { planCorrectedRename } from './corrected-rename.js';
import type { Ontology } from './ontology.js';

// 타입 1 의 속성을 [id, 지금 이름] 으로 만든다.
const ontologyOf = (...props: [number, string][]): Ontology => ({
  domain: '시험', schemaVersion: 1, relations: [],
  entities: [{
    id: 1, type: 'Incident', description: '', naming: '', resolution: 'exact',
    properties: props.map(([id, name]) => ({ id, name, description: '', dataType: 'text' as const })),
  }],
});
const node = (corrected: string[], refs: string[], props: Record<string, unknown>, key = '1:화재') =>
  ({ key, type: 'Incident', corrected, refs, props });

describe('planCorrectedRename (WD-1912)', () => {
  it('바꿀 것이 없으면 null — 항목 순서만 달라도 다시 쓰지 않는다', () => {
    expect(planCorrectedRename(node(['A', 'B'], ['6:B', '5:A'], { A: 1, B: 2 }), ontologyOf([5, 'A'], [6, 'B']))).toBeNull();
    expect(planCorrectedRename(node([], [], {}), ontologyOf([5, 'A']))).toBeNull();
  });

  it('타입을 찾지 못하면 null, 옛 형식 key 는 type 이름으로 찾는다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A'], { A: 1 }, '9:화재'), ontologyOf([5, 'B']))).toBeNull();
    expect(planCorrectedRename(node(['A'], ['5:A'], { A: 1 }, 'Incident:화재'), ontologyOf([5, 'B'])))
      .toEqual({ props: { B: 1, A: null }, corrected: ['B'], refs: ['5:B'] });
  });

  it('A→B: 값·표시가 새 이름으로 가고 옛 이름은 없앤다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A'], { A: 9 }), ontologyOf([5, 'B'])))
      .toEqual({ props: { B: 9, A: null }, corrected: ['B'], refs: ['5:B'] });
  });

  it('투영 없이 두 번 바꿔도(A→B→C) id 로 바로 C 로 간다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A'], { A: 9 }), ontologyOf([5, 'C'])))
      .toEqual({ props: { C: 9, A: null }, corrected: ['C'], refs: ['5:C'] });
  });

  it('A↔B 맞바꾸기는 옮기기 전의 값을 서로의 이름에 쓴다', () => {
    const plan = planCorrectedRename(node(['A', 'B'], ['5:A', '6:B'], { A: 1, B: 2 }), ontologyOf([5, 'B'], [6, 'A']));
    expect(plan).toEqual({ props: { B: 1, A: 2 }, corrected: ['B', 'A'], refs: ['5:B', '6:A'] });
  });

  it('새 이름으로 다시 정정한 값이 옮겨 온 옛 값을 이긴다', () => {
    expect(planCorrectedRename(node(['A', 'B'], ['5:A', '5:B'], { A: 1, B: 2 }), ontologyOf([5, 'B'])))
      .toEqual({ props: { A: null }, corrected: ['B'], refs: ['5:B'] });
  });

  it('항목 없는 정정은 지금 온톨로지의 같은 이름으로 항목만 채운다', () => {
    expect(planCorrectedRename(node(['A'], [], { A: 1 }), ontologyOf([5, 'A'])))
      .toEqual({ props: {}, corrected: ['A'], refs: ['5:A'] });
    // 온톨로지에 없는 이름은 채울 id 가 없다 — 그대로다.
    expect(planCorrectedRename(node(['X'], [], { X: 1 }), ontologyOf([5, 'A']))).toBeNull();
  });

  it('지운 속성의 이름을 다른 속성이 이어받으면 옮겨 온 값이 이긴다', () => {
    expect(planCorrectedRename(node(['B', 'A'], ['7:B', '5:A'], { B: '지운 값', A: '옮길 값' }), ontologyOf([5, 'B'])))
      .toEqual({ props: { B: '옮길 값', A: null }, corrected: ['B'], refs: ['5:B'] });
  });

  it("이름에 ':' 가 있어도 첫 ':' 에서 잘라 옮긴다", () => {
    expect(planCorrectedRename(node(['a:b'], ['5:a:b'], { 'a:b': 1 }), ontologyOf([5, 'c:d'])))
      .toEqual({ props: { 'c:d': 1, 'a:b': null }, corrected: ['c:d'], refs: ['5:c:d'] });
  });

  it('새 이름에 있던 정정 아닌 값은 덮는다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A'], { A: 1, B: '표 값' }), ontologyOf([5, 'B']))?.props)
      .toEqual({ B: 1, A: null });
  });

  it('corrected 에 없는 이름의 항목은 버린다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A', '6:B'], { A: 1 }), ontologyOf([5, 'A'], [6, 'B'])))
      .toEqual({ props: {}, corrected: ['A'], refs: ['5:A'] });
  });

  it('값이 없는 정정은 옮기지 않고, 이름이 바뀌었으면 목록에서 뺀다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A'], {}), ontologyOf([5, 'B'])))
      .toEqual({ props: {}, corrected: [], refs: [] });
    expect(planCorrectedRename(node(['A'], ['5:A'], {}), ontologyOf([5, 'A']))).toBeNull();
  });

  it('순위가 같은 둘이 지금 이름으로 모이면 목록에서 뒤의 것을 쓰고 진 값은 없앤다', () => {
    expect(planCorrectedRename(node(['A', 'B'], ['5:A', '5:B'], { A: 1, B: 2 }), ontologyOf([5, 'C'])))
      .toEqual({ props: { C: 2, A: null, B: null }, corrected: ['C'], refs: ['5:C'] });
  });

  it('값 없는 정정의 이름은 거기로 옮겨 오는 정정이 가져간다', () => {
    expect(planCorrectedRename(node(['A', 'B'], ['5:A', '7:B'], { A: 1 }), ontologyOf([5, 'B'])))
      .toEqual({ props: { B: 1, A: null }, corrected: ['B'], refs: ['5:B'] });
    // 값 없는 쪽이 목록에서 앞에 있어도 같다.
    expect(planCorrectedRename(node(['B', 'A'], ['7:B', '5:A'], { A: 1 }), ontologyOf([5, 'B'])))
      .toEqual({ props: { B: 1, A: null }, corrected: ['B'], refs: ['5:B'] });
  });

  it('목표가 예약 이름이면 옮기지 않는다', () => {
    expect(planCorrectedRename(node(['A'], ['5:A'], { A: 1 }), ontologyOf([5, 'name']))).toBeNull();
  });

  it('prototype 에 있는 이름(constructor)도 값이 없으면 없는 것으로 본다', () => {
    expect(planCorrectedRename(node(['constructor'], ['5:constructor'], {}), ontologyOf([5, 'B'])))
      .toEqual({ props: {}, corrected: [], refs: [] });
  });
});
