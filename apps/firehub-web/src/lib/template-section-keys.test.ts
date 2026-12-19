import { describe, expect, it } from 'vitest';

import type { TemplateSection } from '@/api/proactive';
import {
  nextAvailableSectionKey,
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
