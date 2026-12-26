import { describe, expect, it } from 'vitest';

import {
  DATA_TYPES,
  RESERVED_PROPERTY_NAMES,
  RESOLUTIONS,
  validateDomain,
  validateEntityTypeName,
  validatePropertyName,
  validateRelationName,
} from '@/lib/ontology-validation';

// 문구는 요소 단위 편집 폼(EntityInspector/RelationInspector)이 오늘 실제로 보여주는 것과
// byte-identical해야 한다(공유 대상은 문자열이 아니라 규칙 — 예약어 집합/enum/진단 순서).
// 순서 회귀(#302)를 잡는 것이 핵심이므로 각 그룹은 "blank가 먼저"를 명시적으로 검증한다.

describe('constants', () => {
  it('예약어 집합은 Neo4j 노드 필드 12개다(백엔드와 동일, ontologyId·sourceDatasetIds 포함 — WD-1879, propertySources — WD-1864, correctedPropertyIds — WD-1912)', () => {
    expect(RESERVED_PROPERTY_NAMES).toEqual(new Set(['key', 'type', 'name', 'sourceChunkIds', 'sourceDatasetIds', 'schemaVersion', 'ontologyId', 'aliases', 'correctedProperties', 'mergeRevision', 'propertySources', 'correctedPropertyIds']));
  });

  it('DATA_TYPES/RESOLUTIONS는 백엔드 OntologyRules와 동일한 허용값이다', () => {
    expect(DATA_TYPES).toEqual(['text', 'number', 'date']);
    expect(RESOLUTIONS).toEqual(['embedding', 'exact']);
  });
});

describe('validatePropertyName', () => {
  it('빈 속성명은 빈 이름으로 진단된다(중복이 아니라)', () => {
    expect(validatePropertyName('  ', 'Sensor', ['  '])).toBe('속성명을 입력하세요');
  });

  it('aliases 는 예약어 오류다 (WD-1668)', () => {
    expect(validatePropertyName('aliases', 'Sensor', [])).toBe('예약어는 속성명으로 쓸 수 없습니다(Sensor): aliases');
  });

  // WD-1879: 적재·반영이 노드에 직접 쓰는 필드라 속성이 덮어쓰면 안 된다.
  it.each(['ontologyId', 'sourceDatasetIds'])('%s 는 예약어 오류다 (WD-1879)', (name) => {
    expect(validatePropertyName(name, 'Sensor', [])).toBe(`예약어는 속성명으로 쓸 수 없습니다(Sensor): ${name}`);
  });

  it('예약어는 중복보다 먼저 진단된다', () => {
    expect(validatePropertyName('type', 'Sensor', ['type'])).toBe('예약어는 속성명으로 쓸 수 없습니다(Sensor): type');
  });

  it('같은 스코프 내 중복 속성명을 진단한다', () => {
    expect(validatePropertyName('model', 'Sensor', ['model'])).toBe('중복된 속성명(Sensor): model');
  });

  it('자기 이름으로의 리네임은 중복이 아니다(excludeName)', () => {
    expect(validatePropertyName('model', 'Sensor', ['model'], 'model')).toBeNull();
  });

  it('저장돼 있던 예약 이름을 그대로 두면 오류가 아니다 (WD-1879)', () => {
    expect(validatePropertyName('sourceDatasetIds', 'Sensor', ['sourceDatasetIds'], 'sourceDatasetIds')).toBeNull();
    expect(validatePropertyName('ontologyId', 'Sensor', ['model'], 'model')).toBe(
      '예약어는 속성명으로 쓸 수 없습니다(Sensor): ontologyId',
    );
  });

  it('excludeName은 자기 이름만 빼고 다른 속성과의 충돌은 그대로 잡는다', () => {
    expect(validatePropertyName('serial', 'Sensor', ['model', 'serial'], 'model')).toBe(
      '중복된 속성명(Sensor): serial',
    );
  });

  it('예약어/중복 비교는 trim하지 않는다 — 호출부가 trim해서 넘긴다(서버는 다듬은 값으로 비교, WD-2070)', () => {
    expect(validatePropertyName(' type ', 'Sensor', [])).toBeNull();
  });

  it('문제 없는 속성명은 null을 반환한다', () => {
    expect(validatePropertyName('temperature', 'Sensor', ['humidity'])).toBeNull();
  });
});

describe('validateEntityTypeName', () => {
  it('빈 타입명은 빈 이름으로 진단된다', () => {
    expect(validateEntityTypeName('  ', ['Incident'])).toBe('타입 이름을 입력하세요.');
  });

  it('이미 존재하는 타입명은 중복으로 진단된다', () => {
    expect(validateEntityTypeName('Incident', ['Incident', 'Building'])).toBe('이미 존재하는 타입입니다: Incident');
  });

  it('자기 이름으로의 리네임은 중복이 아니다(excludeName)', () => {
    expect(validateEntityTypeName('Incident', ['Incident', 'Building'], 'Incident')).toBeNull();
  });

  it('excludeName은 자기 이름만 빼고 다른 타입과의 충돌은 그대로 잡는다', () => {
    expect(validateEntityTypeName('Building', ['Incident', 'Building'], 'Incident')).toBe(
      '이미 존재하는 타입입니다: Building',
    );
  });

  it('문제 없는 타입명은 null을 반환한다', () => {
    expect(validateEntityTypeName('Sensor', ['Incident', 'Building'])).toBeNull();
  });
});

describe('validateRelationName', () => {
  it('빈 관계명은 주어/목적어를 포함한 문구로 진단된다', () => {
    expect(validateRelationName('  ', 'Incident', 'Building')).toBe('관계명을 입력하세요(Incident → Building)');
  });

  it('문제 없는 관계명은 null을 반환한다', () => {
    expect(validateRelationName('CAUSED_BY', 'Incident', 'Building')).toBeNull();
  });
});

describe('validateDomain', () => {
  it('빈 도메인명은 빈 이름으로 진단된다', () => {
    expect(validateDomain('  ')).toBe('도메인명을 입력하세요.');
  });

  it('문제 없는 도메인명은 null을 반환한다', () => {
    expect(validateDomain('화재조사 보고서')).toBeNull();
  });

  // WD-1495: 도메인명도 100자 상한 — 서버 OntologyRules.validateDomainLength 와 짝(trim 한 길이).
  it('100자는 통과, 101자는 거부, 앞뒤 공백은 세지 않는다(trim 기준)', () => {
    expect(validateDomain('가'.repeat(100))).toBeNull();
    expect(validateDomain('가'.repeat(101))).toBe('도메인명은 100자 이하여야 합니다.');
    expect(validateDomain(`  ${'가'.repeat(100)}  `)).toBeNull();
  });
});

// WD-1187: 이름 100자 상한 — 서버 OntologyRules.NAME_MAX_LENGTH 와 짝(trim 한 길이). blank 다음, 예약어·중복 전.
describe('이름 길이 상한 (WD-1187)', () => {
  it('타입 이름: 100자는 통과, 101자는 거부, 앞뒤 공백은 세지 않는다(trim 기준)', () => {
    expect(validateEntityTypeName('가'.repeat(100), [])).toBeNull();
    expect(validateEntityTypeName('가'.repeat(101), [])).toBe('타입 이름은 100자 이하여야 합니다.');
    expect(validateEntityTypeName('  ' + '가'.repeat(100) + '  ', [])).toBeNull();
  });

  it('속성 이름: 100자는 통과, 101자는 거부, 앞뒤 공백은 세지 않는다(trim 기준)', () => {
    expect(validatePropertyName('a'.repeat(100), 'T', [])).toBeNull();
    expect(validatePropertyName(' ' + 'a'.repeat(100) + ' ', 'T', [])).toBeNull();
    expect(validatePropertyName('a'.repeat(101), 'T', [])).toBe('속성 이름은 100자 이하여야 합니다.');
  });

  it('관계 이름: 100자는 통과, 101자는 거부, 앞뒤 공백은 세지 않는다(trim 기준)', () => {
    expect(validateRelationName('r'.repeat(100), 'A', 'B')).toBeNull();
    expect(validateRelationName(' ' + 'r'.repeat(100) + ' ', 'A', 'B')).toBeNull();
    expect(validateRelationName('r'.repeat(101), 'A', 'B')).toBe('관계 이름은 100자 이하여야 합니다.');
  });
});

// WD-2069: 보이지 않는 문자만인 이름은 빈 값이다 — 서버 TextRules.hasText 와 같은 기준.
describe('보이는 글자가 없는 이름 (WD-2069)', () => {
  it.each(['\u200B', '\u200B\u200B', '\u00A0', '\u3164'])('%j 는 네 검증 모두 빈 값이다 (WD-2069)', (name) => {
    expect(validateDomain(name)).toBe('도메인명을 입력하세요.');
    expect(validateEntityTypeName(name, [])).toBe('타입 이름을 입력하세요.');
    expect(validatePropertyName(name, 'Sensor', [])).toBe('속성명을 입력하세요');
    expect(validateRelationName(name, 'Incident', 'Building')).toBe('관계명을 입력하세요(Incident → Building)');
  });

  it('보이지 않는 이름끼리 겹쳐도 중복이 아니라 빈 값이다 (WD-2069)', () => {
    expect(validatePropertyName('\u200B', 'Sensor', ['\u200B'])).toBe('속성명을 입력하세요');
  });

  it('글자에 폭 없는 문자가 섞인 이름은 통과한다 (WD-2069)', () => {
    const name = '차트\u200B';
    expect(validateDomain(name)).toBeNull();
    expect(validateEntityTypeName(name, [])).toBeNull();
    expect(validatePropertyName(name, 'Sensor', [])).toBeNull();
    expect(validateRelationName(name, 'Incident', 'Building')).toBeNull();
  });
});
