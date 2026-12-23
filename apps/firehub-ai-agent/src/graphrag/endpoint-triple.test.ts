// endpoint-triple 단위 테스트 — 노드 키의 타입 id 로 (주어타입, 관계, 목적어타입) 조합을 판정하는 규칙(WD-1813).
import { describe, expect, it } from 'vitest';
import { checkEndpointTriple } from './endpoint-triple.js';
import { CORE_ONTOLOGY, Ontology } from './ontology.js';
import { renamedOntology } from './__fixtures__/ontology.js';

const PLACE = renamedOntology({ Building: 'Place' });
// id 2(Building)·3(Cause)의 이름을 서로 맞바꾼 온톨로지 — 저장된 옛 이름이 상대 타입의 지금 이름이 된다.
const SWAPPED = renamedOntology({ Building: 'Cause', Cause: 'Building' });
// id 2 타입을 지우고 같은 이름의 새 타입(id 20)을 만든 온톨로지.
const RECREATED: Ontology = {
  ...CORE_ONTOLOGY,
  entities: CORE_ONTOLOGY.entities.map((e) => (e.id === 2 ? { ...e, id: 20 } : e)),
};

const incident = { key: '1:a', type: 'Incident' };
const building = { key: '2:b', type: 'Building' };

describe('checkEndpointTriple', () => {
  it('허용된 조합이면 관계 정의를 함께 돌려준다', () => {
    const verdict = checkEndpointTriple(CORE_ONTOLOGY, incident, 'OCCURRED_AT', building);

    expect(verdict.allowed).toBe(true);
    expect(verdict.allowed && verdict.def?.id).toBe(1);
  });

  it('방향이 뒤집힌 조합은 허용하지 않고 두 타입을 돌려준다', () => {
    expect(checkEndpointTriple(CORE_ONTOLOGY, building, 'OCCURRED_AT', incident))
      .toEqual({ allowed: false, subjectType: 'Building', objectType: 'Incident' });
  });

  it('타입 이름을 바꾸고 노드에 옛 이름이 남아 있어도 키의 타입 id 로 허용한다', () => {
    const verdict = checkEndpointTriple(PLACE, incident, 'OCCURRED_AT', building);

    expect(verdict.allowed).toBe(true);
    expect(verdict.allowed && verdict.def?.id).toBe(1);
  });

  it('이름을 바꾼 타입의 허용되지 않는 조합은 지금 이름을 돌려준다', () => {
    expect(checkEndpointTriple(PLACE, building, 'OCCURRED_AT', incident))
      .toEqual({ allowed: false, subjectType: 'Place', objectType: 'Incident' });
  });

  it('두 타입의 이름을 맞바꿔도 저장된 이름이 아니라 키의 타입으로 본다', () => {
    // 지금 온톨로지의 관계는 Incident -OCCURRED_AT-> Cause(id 2) — 저장된 이름 Building 으로 보면 거꾸로 판정된다.
    const allowed = checkEndpointTriple(SWAPPED, incident, 'OCCURRED_AT', building);
    expect(allowed).toMatchObject({ allowed: true, def: { id: 1 } });

    // id 3 노드의 저장된 이름 Cause 는 지금 id 2 의 이름이라, 저장된 이름으로 보면 잘못 허용된다.
    expect(checkEndpointTriple(SWAPPED, incident, 'OCCURRED_AT', { key: '3:c', type: 'Cause' }))
      .toEqual({ allowed: false, subjectType: 'Incident', objectType: 'Building' });
  });

  it('지운 타입의 노드는 같은 이름의 새 타입이 있어도 허용하지 않는다', () => {
    expect(checkEndpointTriple(RECREATED, incident, 'OCCURRED_AT', building))
      .toEqual({ allowed: false, subjectType: 'Incident', objectType: 'Building' });
  });

  it('옛 형식 키는 저장된 타입 이름으로 본다(허용)', () => {
    const verdict = checkEndpointTriple(CORE_ONTOLOGY, incident, 'OCCURRED_AT', { key: 'Building:b', type: 'Building' });

    expect(verdict.allowed).toBe(true);
    expect(verdict.allowed && verdict.def?.id).toBe(1);
  });

  it('옛 형식 키는 저장된 타입 이름으로 본다(불가)', () => {
    expect(checkEndpointTriple(PLACE, incident, 'OCCURRED_AT', { key: 'Building:b', type: 'Building' }))
      .toEqual({ allowed: false, subjectType: 'Incident', objectType: 'Building' });
  });

  it.each([null, undefined, ''])('주어의 저장된 타입이 %j 이면 막지 않고 관계 정의도 없다', (type) => {
    expect(checkEndpointTriple(CORE_ONTOLOGY, { key: '1:a', type }, 'OCCURRED_AT', building))
      .toEqual({ allowed: true });
  });

  it.each([null, undefined, ''])('목적어의 저장된 타입이 %j 이면 막지 않고 관계 정의도 없다', (type) => {
    expect(checkEndpointTriple(CORE_ONTOLOGY, incident, 'OCCURRED_AT', { key: '2:b', type }))
      .toEqual({ allowed: true });
  });
});
