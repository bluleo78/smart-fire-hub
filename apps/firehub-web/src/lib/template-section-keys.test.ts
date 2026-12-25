import { describe, expect, it } from 'vitest';

import type { TemplateSection } from '@/api/proactive';
import {
  checkSectionKeys,
  checkSectionsForSave,
  findSaveProblem,
  isDuplicateSectionKey,
  nextAvailableSectionKey,
  SECTION_CHECK_FAILED_MESSAGE,
  sectionDisplayName,
  validateSectionKeys,
  validateSectionLabelAndType,
  validateSectionShape,
} from '@/lib/template-section-types';

/**
 * 섹션 Key 트리 전역 검증 회귀 테스트 (#361)
 * 과거 구현은 최상위 배열만 순회해 그룹 하위 key가 검증을 통째로 우회했다.
 */
describe('validateSectionKeys', () => {
  it('정상 트리는 null을 반환한다', () => {
    const sections = [
      { key: 'summary', type: 'text', label: '요약' },
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: 'detail', type: 'text', label: '상세' }] },
    ] as TemplateSection[];
    expect(validateSectionKeys(sections)).toBeNull();
  });

  it('그룹 하위의 형식 위반 key를 잡아낸다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: 'BAD KEY!', type: 'text', label: '불량키' }] },
    ] as TemplateSection[];
    const error = validateSectionKeys(sections);
    expect(error).toContain('BAD KEY!');
    expect(error).toContain('그룹 하위');
  });

  it('최상위와 그룹 하위에 걸친 중복 key를 잡아낸다', () => {
    const sections = [
      { key: 'summary', type: 'text', label: '요약' },
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: 'summary', type: 'text', label: '중복키' }] },
    ] as TemplateSection[];
    const error = validateSectionKeys(sections);
    expect(error).toContain('중복');
    expect(error).toContain('summary');
  });

  it('그룹 자신의 key도 유일성 검사 대상이다', () => {
    const sections = [
      { key: 'grp', type: 'text', label: '텍스트' },
      { key: 'grp', type: 'group', label: '그룹', children: [] },
    ] as TemplateSection[];
    expect(validateSectionKeys(sections)).toContain('중복');
  });

  it('3단계 중첩까지 순회한다', () => {
    const sections = [
      {
        key: 'a',
        type: 'group',
        label: 'A',
        children: [
          { key: 'b', type: 'group', label: 'B', children: [{ key: 'Bad', type: 'text', label: '깊은 불량키' }] },
        ],
      },
    ] as TemplateSection[];
    expect(validateSectionKeys(sections)).toContain('Bad');
  });

  it('객체가 아닌 섹션·배열이 아닌 children 은 던지지 않고 안내를 돌려준다 (WD-1626)', () => {
    expect(validateSectionKeys([null] as unknown as TemplateSection[])).toContain('섹션 형식이 올바르지 않습니다');
    expect(validateSectionKeys([1] as unknown as TemplateSection[])).toContain('섹션 형식이 올바르지 않습니다');
    const bad = [{ key: 'a', type: 'group', label: '가', children: { length: 1 } }] as unknown as TemplateSection[];
    expect(() => validateSectionKeys(bad)).not.toThrow();
    expect(validateSectionKeys(bad)).toContain('하위 섹션(children)은 목록이어야 합니다');
  });

  // 형태 검사(validateSectionShape)를 먼저 하므로 문자열이 아닌·없는 key 는 위치를 붙인
  // 「섹션 Key가 없습니다 (n번째 섹션).」로 막힌다 — 저장·탭 전환·편집기 안내와 같은 문구 (WD-1625 와 합침)
  it('문자열이 아닌 key 는 형식 오류로 막는다 (숫자 5 포함)', () => {
    expect(validateSectionKeys([{ key: 5, type: 'text', label: '가' }] as unknown as TemplateSection[])).toBe(
      '섹션 Key가 없습니다 (1번째 섹션).',
    );
    expect(validateSectionKeys([{ type: 'text', label: '가' }] as unknown as TemplateSection[])).toBe(
      '섹션 Key가 없습니다 (1번째 섹션).',
    );
  });

  it('children 이 null 이면 없는 것으로 보고 통과한다', () => {
    const sections = [{ key: 'g', type: 'group', label: '그룹', children: null }] as unknown as TemplateSection[];
    expect(validateSectionKeys(sections)).toBeNull();
  });

  it('그룹 하위의 배열 아닌 children 은 조상 경로와 함께 알린다', () => {
    const sections = [
      { key: 'g', type: 'group', label: '그룹', children: [{ key: 'c', type: 'group', label: '하위', children: 'x' }] },
    ] as unknown as TemplateSection[];
    const error = validateSectionKeys(sections);
    expect(error).toContain('그룹 하위');
    expect(error).toContain('섹션 "c"의');
    expect(error).toContain('하위 섹션(children)은 목록이어야 합니다');
  });
});

describe('checkSectionKeys', () => {
  it('정상 트리는 null 을 돌려준다', () => {
    expect(checkSectionKeys([{ key: 'a', type: 'text', label: '가' }] as TemplateSection[])).toBeNull();
  });

  it('중복 key 는 validateSectionKeys 와 같은 문구를 돌려준다', () => {
    const sections = [
      { key: 'a', type: 'text', label: '가' },
      { key: 'a', type: 'text', label: '나' },
    ] as TemplateSection[];
    expect(checkSectionKeys(sections)).toBe(validateSectionKeys(sections));
    expect(checkSectionKeys(sections)).toContain('중복');
  });

  it('수만 단계 중첩으로 재귀가 RangeError 를 던져도 던짐 안내 문구를 돌려준다', () => {
    // 반복문으로 깊은 트리를 만든다(재귀로 만들면 생성 단계에서 먼저 터진다)
    let node: Record<string, unknown> = { key: 'leaf', type: 'text', label: '끝' };
    for (let i = 0; i < 20000; i++) {
      node = { key: 'g' + i, type: 'group', label: 'G', children: [node] };
    }
    const sections = [node] as unknown as TemplateSection[];
    expect(checkSectionKeys(sections)).toBe(SECTION_CHECK_FAILED_MESSAGE);
  });

  it('형태 오류는 key 검사보다 먼저, 형태 검사와 같은 문구로 돌려준다 (WD-1625 와 합침)', () => {
    const sections = [
      { key: 'Bad', type: 'group', label: '그룹', children: { key: 'x' } },
    ] as unknown as TemplateSection[];
    expect(checkSectionKeys(sections)).toBe(validateSectionShape(sections));
  });
});

describe('checkSectionsForSave', () => {
  it('라벨이 빈 섹션과 같은 key 가 함께 있으면 라벨 오류를 먼저 돌린다 (WD-1626 리뷰 후속)', () => {
    const sections = [
      { key: 'dup', type: 'text', label: '' },
      { key: 'dup', type: 'text', label: '나' },
    ] as TemplateSection[];
    expect(checkSectionsForSave(sections)).toBe('섹션 "dup" (1번째 섹션)의 이름(label)이 비어 있습니다.');
  });

  it('라벨이 모두 있으면 key 중복 오류를, 문제가 없으면 null 을 돌린다', () => {
    const dup = [
      { key: 'dup', type: 'text', label: '가' },
      { key: 'dup', type: 'text', label: '나' },
    ] as TemplateSection[];
    expect(checkSectionsForSave(dup)).toBe('섹션 Key가 중복되었습니다: "dup"');
    expect(checkSectionsForSave([{ key: 'a', type: 'text', label: '가' }] as TemplateSection[])).toBeNull();
  });
});

describe('validateSectionLabelAndType', () => {
  it('정상 트리는 null을 반환한다', () => {
    const sections = [
      { key: 'a', type: 'text', label: '요약' },
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: 'b', type: 'list', label: '목록' }] },
    ] as TemplateSection[];
    expect(validateSectionLabelAndType(sections)).toBeNull();
  });

  it('라벨이 비었으면 섹션과 조상 경로를 알려준다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: 'b', type: 'text', label: '  ' }] },
    ] as TemplateSection[];
    const error = validateSectionLabelAndType(sections);
    expect(error).toContain('"b"');
    expect(error).toContain('이름(label)이 비어 있습니다');
    expect(error).toContain('그룹 하위');
  });

  it('알 수 없는 타입을 잡아낸다', () => {
    const sections = [
      { key: 'a', type: 'bogus', label: 'x' },
    ] as unknown as TemplateSection[];
    const error = validateSectionLabelAndType(sections);
    expect(error).toContain('"bogus"');
    expect(error).toContain('알 수 없는 타입');
  });

  it('type 이 생략된 섹션은 저장을 막지 않는다', () => {
    const sections = [
      { key: 'a', label: '요약' },
      { key: 'grp', label: '그룹', children: [{ key: 'b', label: '상세' }] },
    ] as unknown as TemplateSection[];
    expect(validateSectionLabelAndType(sections)).toBeNull();
  });

  it('label 이 문자열이 아니면 예외 없이 막는다', () => {
    const sections = [
      { key: 'a', type: 'text', label: 123 },
    ] as unknown as TemplateSection[];
    const error = validateSectionLabelAndType(sections);
    expect(error).toContain('이름(label)이 비어 있습니다');
  });

  it('섹션이 객체가 아니면 예외 없이 막는다', () => {
    const sections = ['not-an-object'] as unknown as TemplateSection[];
    expect(validateSectionLabelAndType(sections)).toContain('섹션 형식이 올바르지 않습니다');
  });

  it('객체가 아닌 섹션에는 순번·조상 경로를 알려준다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: ['not-object'] },
    ] as unknown as TemplateSection[];
    const error = validateSectionShape(sections);
    expect(error).toContain('1번째 섹션');
    expect(error).toContain('그룹 하위');
  });

  it('그룹의 label 이 문자열이 아니어도 하위 경로 순회에서 예외 없이 막는다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: 123, children: [{ key: 'b', type: 'bogus', label: 'ok' }] },
    ] as unknown as TemplateSection[];
    const error = validateSectionShape(sections);
    expect(error).toContain('"b"');
  });

  it('key 가 없으면 "섹션 Key가 없습니다"로 막는다', () => {
    const sections = [{ label: 'x' }] as unknown as TemplateSection[];
    expect(validateSectionShape(sections)).toContain('섹션 Key가 없습니다');
    expect(validateSectionLabelAndType(sections)).toContain('섹션 Key가 없습니다');
  });

  it('key 가 문자열이 아니어도 위치(순번+조상 경로)를 포함해 막는다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: [{ label: 'x' }] },
    ] as unknown as TemplateSection[];
    const error = validateSectionShape(sections);
    expect(error).toContain('섹션 Key가 없습니다');
    expect(error).toContain('그룹 하위');
    expect(error).toContain('1번째 섹션');
  });

  it('key 가 빈 문자열·공백·숫자여도 센티널 값으로 흘러 "섹션 Key가 없습니다"로 막는다', () => {
    // trim 분기(빈 값 → '')가 회귀하면 공백/숫자 key 가 센티널을 통과해 "undefined" 로 새어 나온다
    const cases = [
      { key: '', label: 'x' },
      { key: '   ', label: 'x' },
      { key: 123, label: 'x' },
    ];
    for (const section of cases) {
      const sections = [section] as unknown as TemplateSection[];
      for (const error of [validateSectionShape(sections), validateSectionLabelAndType(sections)]) {
        expect(error).toContain('섹션 Key가 없습니다');
        expect(error).not.toContain('undefined');
      }
    }
  });

  it('중첩 key 없음은 조상 경로와 순번을 그대로 쓴다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: '   ', label: 'x' }] },
    ] as unknown as TemplateSection[];
    const expected = '섹션 Key가 없습니다 (그룹 하위, 1번째 섹션).';
    expect(validateSectionShape(sections)).toBe(expected);
    expect(validateSectionLabelAndType(sections)).toBe(expected);
  });

  it('최상위 key 없음에도 순번을 붙여 안내한다', () => {
    const sections = [{ label: 'x' }] as unknown as TemplateSection[];
    const expected = '섹션 Key가 없습니다 (1번째 섹션).';
    expect(validateSectionShape(sections)).toBe(expected);
    expect(validateSectionLabelAndType(sections)).toBe(expected);
  });

  it('children 이 배열이 아니면 막는다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: { key: 'x' } },
    ] as unknown as TemplateSection[];
    const error = validateSectionLabelAndType(sections);
    expect(error).toContain('하위 섹션(children)은 목록이어야 합니다');
    expect(error).toContain('grp');
  });
});

/**
 * JSON 편집기 「섹션 추가」 새 key 고르기 (WD-1636)
 * 과거 구현은 최상위 sections 만 보고 key 를 골라 그룹 하위의 같은 key 와 겹쳤고,
 * 저장 시 validateSectionKeys(트리 전체)가 중복으로 막았다.
 */
describe('nextAvailableSectionKey (WD-1636)', () => {
  it('겹치는 key 가 없으면 기본 key 를 그대로 쓴다', () => {
    const sections = [{ key: 'summary', type: 'text', label: '요약' }];
    expect(nextAvailableSectionKey('text', sections)).toBe('text');
  });

  it('그룹 하위의 같은 key 를 피한다', () => {
    const sections = [
      { key: 'grp', type: 'group', label: '그룹', children: [{ key: 'text', type: 'text', label: '하위' }] },
    ];
    expect(nextAvailableSectionKey('text', sections)).toBe('text_1');
  });

  it('여러 단계 중첩·번호 붙은 key 까지 피한다', () => {
    const sections = [
      { key: 'text', type: 'text', label: '최상위' },
      {
        key: 'g1',
        type: 'group',
        label: '그룹1',
        children: [
          {
            key: 'g2',
            type: 'group',
            label: '그룹2',
            children: [{ key: 'text_1', type: 'text', label: '깊은 하위' }],
          },
        ],
      },
    ];
    expect(nextAvailableSectionKey('text', sections)).toBe('text_2');
  });

  it('children 이 배열이 아니거나 요소가 객체가 아니어도 던지지 않는다', () => {
    const sections = [{ key: 'g', children: 'x' }, null, 3, { key: 'h', children: null }, { noKey: true }];
    expect(nextAvailableSectionKey('text', sections)).toBe('text');
    expect(nextAvailableSectionKey('text', undefined)).toBe('text');
    // 잘못된 항목 뒤의 실제 충돌도 놓치지 않는다 — 잘못된 항목에서 탐색이 끊기면 'text' 를 돌려 깨진다
    const mixed = [null, { key: 'g', children: 'x' }, { key: 'grp', children: [{ key: 'text' }] }];
    expect(nextAvailableSectionKey('text', mixed)).toBe('text_1');
  });
});

/** 저장을 막는 첫 문제의 위치·칸 — 토스트 문구와 초점이 같은 섹션을 가리키게 한 결과로 돌려준다 (WD-1992) */
describe('findSaveProblem (WD-1992)', () => {
  const text = (key: string, label: unknown) => ({ key, type: 'text', label }) as TemplateSection;
  const group = (key: string, label: string, children: TemplateSection[]) =>
    ({ key, type: 'group', label, children }) as TemplateSection;
  const at = (sections: TemplateSection[]) => {
    const problem = findSaveProblem(sections);
    return problem && { path: problem.path, field: problem.field };
  };

  it('문제가 없으면 null', () => {
    expect(findSaveProblem([text('a', '요약'), group('g', '그룹', [text('b', '상세')])])).toBeNull();
  });

  it('이름이 비면(공백만·문자열이 아닌 것 포함) 그 섹션의 label 칸', () => {
    for (const blank of ['', '  ', 123, { ko: '요약' }, undefined]) {
      expect(at([text('a', '요약'), text('b', blank)])).toEqual({ path: [1], field: 'label' });
    }
  });

  it('트리 순서로 첫 섹션을 고른다 — 그룹 자신이 하위보다 먼저다', () => {
    expect(at([group('g', '그룹', [text('a', '가'), text('b', '')])])).toEqual({ path: [0, 1], field: 'label' });
    expect(at([group('g', '', [text('a', '')])])).toEqual({ path: [0], field: 'label' });
    expect(at([group('g', '그룹', [text('a', '')]), text('b', '')])).toEqual({ path: [0, 0], field: 'label' });
  });

  it('겹친 key 는 뒤에 나온 섹션의 key 칸, 형식이 틀린 key 는 그 섹션의 key 칸', () => {
    expect(at([text('dup', '가'), group('g', '그룹', [text('b', '나'), text('dup', '다')])])).toEqual({ path: [1, 1], field: 'key' });
    expect(at([text('a', '가'), text('Bad Key', '나')])).toEqual({ path: [1], field: 'key' });
  });

  it('부모 그룹 이름이 공백뿐이면 key 오류 문구가 그룹을 key 로 부른다', () => {
    // 빌더로 옮길 때는 빈 이름을 막지 않아 이 문구가 그대로 보인다
    expect(checkSectionKeys([text('dup', '가'), group('grp', '  ', [text('dup', '나')])])).toBe('섹션 Key가 중복되었습니다: "dup" (grp 하위)');
  });

  it('없는·빈 key 는 형태 검사가 막지만 key 칸으로 데려간다', () => {
    expect(at([text('a', '가'), text('', '나')])).toEqual({ path: [1], field: 'key' });
    expect(at([group('g', '그룹', [{ type: 'text', label: '나' } as TemplateSection])])).toEqual({ path: [0, 0], field: 'key' });
  });

  it('문구는 checkSectionsForSave 와 같고, 이름 → key 순이다', () => {
    const both = [text('dup', '가'), group('dup', '그룹', [text('b', '나'), text('c', '')])];
    expect(findSaveProblem(both)).toEqual({
      message: '섹션 "c" (그룹 하위, 2번째 섹션)의 이름(label)이 비어 있습니다.',
      path: [1, 1],
      field: 'label',
    });
    expect(checkSectionsForSave(both)).toBe(findSaveProblem(both)?.message);
  });

  it('빌더 칸으로 고칠 수 없는 형태 오류는 field 가 null — 빈 이름이 앞에 있어도 형태가 먼저다', () => {
    expect(at([text('a', ''), { key: 'b', type: 'bogus', label: 'x' } as unknown as TemplateSection])).toEqual({ path: [1], field: null });
  });

  it('수만 단계 중첩에도 던지지 않고 데려갈 칸 없이 안내만 준다', () => {
    let node = text('leaf', '');
    for (let i = 0; i < 50_000; i++) node = group(`g${i}`, '그룹', [node]);
    expect(findSaveProblem([node])).toEqual({ message: SECTION_CHECK_FAILED_MESSAGE, path: [], field: null });
  });
});

describe('isDuplicateSectionKey (WD-1992)', () => {
  const sections = [
    { key: 'a', type: 'text', label: '가' },
    { key: 'g', type: 'group', label: '그룹', children: [{ key: 'a', type: 'text', label: '나' }] },
  ] as TemplateSection[];

  it('그룹 하위까지 보아 둘 이상 쓰는 key 만 겹친 것으로 본다', () => {
    expect(isDuplicateSectionKey('a', sections)).toBe(true);
    expect(isDuplicateSectionKey('g', sections)).toBe(false);
  });
});

describe('sectionDisplayName — 문자열이 아닌 label (WD-1992)', () => {
  it('숫자·객체 label 은 빈 이름으로 보고 종류 이름을 쓴다', () => {
    for (const label of [5, { ko: '요약' }, null]) {
      expect(sectionDisplayName({ key: 'a', type: 'text', label } as unknown as TemplateSection)).toBe('Text');
    }
  });
});
