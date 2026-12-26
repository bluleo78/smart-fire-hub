import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { TemplateSection } from '@/api/proactive';
import { flattenSections } from '@/lib/template-section-types';

import { rowIdOf } from './sectionRowId';
import type { DropPosition } from './useSectionTree';
import { getAtPath, keepsSameSections, moveSectionInTree, removeAtPath, useSectionTree } from './useSectionTree';

/**
 * 인덱스 경로 기반 삭제 회귀 테스트 (#361)
 *
 * 과거 구현은 `s.key !== key` 로 모든 depth를 필터해서, 중복 key가 있으면
 * 사용자가 지목하지 않은 섹션까지 함께 삭제되는 무음 데이터 유실이 발생했다.
 */
function buildDuplicateKeyTree(): TemplateSection[] {
  return [
    { key: 'summary', type: 'text', label: '요약' },
    {
      key: 'grp',
      type: 'group',
      label: '그룹',
      children: [
        { key: 'detail', type: 'text', label: '상세' },
        { key: 'summary', type: 'text', label: '중복키' },
      ],
    },
  ] as TemplateSection[];
}

describe('removeAtPath', () => {
  it('중복 key가 있어도 경로가 가리키는 노드 하나만 삭제한다', () => {
    const tree = buildDuplicateKeyTree();

    // 그룹(index 1)의 두 번째 자식(index 1) = 중복키 섹션
    const result = removeAtPath(tree, [1, 1]);

    // 최상위 'summary'(요약)는 보존되어야 한다 — 여기가 유실 지점이었다
    expect(result.map((s) => s.label)).toEqual(['요약', '그룹']);
    expect(result[1].children?.map((s) => s.label)).toEqual(['상세']);
  });

  it('최상위 노드를 경로로 삭제하면 그룹 하위 동일 key는 보존된다', () => {
    const tree = buildDuplicateKeyTree();

    const result = removeAtPath(tree, [0]);

    expect(result.map((s) => s.label)).toEqual(['그룹']);
    expect(result[0].children?.map((s) => s.label)).toEqual(['상세', '중복키']);
  });

  it('원본 배열을 변경하지 않는다', () => {
    const tree = buildDuplicateKeyTree();
    removeAtPath(tree, [1, 1]);
    expect(tree[1].children).toHaveLength(2);
  });

  it('범위를 벗어난 경로는 트리를 그대로 반환한다', () => {
    const tree = buildDuplicateKeyTree();
    expect(removeAtPath(tree, [5])).toBe(tree);
    expect(removeAtPath(tree, [])).toBe(tree);
    expect(removeAtPath(tree, [0, 0])).toBe(tree); // children 없는 노드
  });
});

describe('getAtPath', () => {
  it('경로가 가리키는 노드를 반환한다', () => {
    const tree = buildDuplicateKeyTree();
    expect(getAtPath(tree, [1, 1])?.label).toBe('중복키');
    expect(getAtPath(tree, [0])?.label).toBe('요약');
  });

  it('유효하지 않은 경로는 null을 반환한다', () => {
    const tree = buildDuplicateKeyTree();
    expect(getAtPath(tree, [])).toBeNull();
    expect(getAtPath(tree, [9])).toBeNull();
    expect(getAtPath(tree, [0, 0])).toBeNull();
  });
});

/**
 * path 기반 이동 회귀 테스트 (WD-1257, WD-1258, WD-1263)
 *
 * 이동 대상을 섹션 key 가 아니라 행 path 로 찾으므로, key 가 같은 섹션이 있어도
 * 끌던 그 행이 옮겨지고 섹션이 사라지지 않아야 한다.
 * 같은 부모 안에서는 dnd-kit arrayMove 의미(아래로 끌면 over 뒤, 위로 끌면 over 앞)를 따른다.
 */
const mk = (key: string, type = 'text', children?: TemplateSection[], label = key) =>
  ({ key, type, label, ...(children ? { children } : {}) }) as TemplateSection;

/** 놓을 자리(position)를 명시해 옮긴다 */
const move = (t: TemplateSection[], a: number[], o: number[], p: DropPosition) =>
  moveSectionInTree(t, a, o, p);
const keys = (items: TemplateSection[]) => items.map((s) => s.key);
const labels = (items: TemplateSection[]) => items.map((s) => s.label);
const countAll = (items: TemplateSection[]): number =>
  items.reduce((n, s) => n + 1 + countAll(s.children ?? []), 0);

describe('moveSectionInTree — 같은 부모 안 순서 변경', () => {
  it('[a,b] 에서 a 를 b 로 끌면 [b,a] 가 된다', () => {
    expect(keys(move([mk('a'), mk('b')], [0], [1], 'after'))).toEqual(['b', 'a']);
  });
  it('[a,b,c] 에서 a 를 c 로 끌면 [b,c,a] 가 된다 (아래로)', () => {
    expect(keys(move([mk('a'), mk('b'), mk('c')], [0], [2], 'after'))).toEqual(['b', 'c', 'a']);
  });
  it('[a,b,c] 에서 c 를 a 로 끌면 [c,a,b] 가 된다 (위로)', () => {
    expect(keys(move([mk('a'), mk('b'), mk('c')], [2], [0], 'before'))).toEqual(['c', 'a', 'b']);
  });
  it('[a,b,c] 에서 b 를 a 로 끌면 [b,a,c] 가 된다', () => {
    expect(keys(move([mk('a'), mk('b'), mk('c')], [1], [0], 'before'))).toEqual(['b', 'a', 'c']);
  });
  it('없는 path 면 순서를 바꾸지 않는다', () => {
    const t = [mk('a'), mk('b')];
    expect(move(t, [5], [1], 'after')).toBe(t);
    expect(move(t, [0], [5], 'after')).toBe(t);
  });
  it('같은 path 면 그대로 반환한다', () => {
    const t = [mk('a'), mk('b')];
    expect(move(t, [1], [1], 'after')).toBe(t);
  });
  it('원본 배열을 변경하지 않는다', () => {
    const t = [mk('a'), mk('b'), mk('c')];
    move(t, [0], [2], 'after');
    expect(keys(t)).toEqual(['a', 'b', 'c']);
  });
  it('그룹 안 형제도 그 그룹 안에서 순서가 바뀐다', () => {
    const t = [mk('G', 'group', [mk('x'), mk('y')])];
    expect(keys(move(t, [0, 0], [0, 1], 'after')[0].children!)).toEqual(['y', 'x']);
  });
  it('그룹을 자기 하위로 옮기려 하면 그대로 반환한다', () => {
    const t = [mk('G', 'group', [mk('x', 'group', [])])];
    expect(move(t, [0], [0, 0], 'after')).toBe(t);
  });
});

/** 다른 부모 간 이동 — dnd-kit 미리보기와 같은 자리에 놓이는지 검증 (WD-1257) */
describe('moveSectionInTree — 다른 부모 간 이동', () => {
  const tree = (): TemplateSection[] => [
    mk('A'),
    mk('G', 'group', [mk('g1'), mk('g2')]),
    mk('B'),
  ];
  const run = (a: number[], o: number[], p: DropPosition) => {
    const moved = move(tree(), a, o, p);
    return {
      root: keys(moved),
      children: keys(moved.find((s) => s.key === 'G')!.children!),
    };
  };

  it('A → g1 (아래로): g1 뒤에 들어간다', () => {
    expect(run([0], [1, 0], 'after')).toEqual({ root: ['G', 'B'], children: ['g1', 'A', 'g2'] });
  });
  it('B → g2 (위로): g2 앞에 들어간다', () => {
    expect(run([2], [1, 1], 'before')).toEqual({ root: ['A', 'G'], children: ['g1', 'B', 'g2'] });
  });
  it('g1 → B (아래로, 그룹 밖): B 뒤에 들어간다', () => {
    expect(run([1, 0], [2], 'after')).toEqual({ root: ['A', 'G', 'B', 'g1'], children: ['g2'] });
  });
  it('g2 → A (위로, 그룹 밖): A 앞에 들어간다', () => {
    expect(run([1, 1], [0], 'before')).toEqual({ root: ['g2', 'A', 'G', 'B'], children: ['g1'] });
  });
  it('A → G (그룹 위 드롭): 그룹 children 끝에 추가된다', () => {
    expect(run([0], [1], 'inside')).toEqual({ root: ['G', 'B'], children: ['g1', 'g2', 'A'] });
  });
});

/** key 가 같은 섹션이 있어도 끌던 그 행이 옮겨지고 섹션이 사라지지 않는다 (WD-1263) */
describe('moveSectionInTree — 중복 key', () => {
  it('둘째 dup 을 s3 로 옮기면 [첫째, s3, 둘째] 가 된다', () => {
    const t = [mk('dup', 'text', undefined, '첫째'), mk('dup', 'text', undefined, '둘째'), mk('s3')];
    expect(labels(move(t, [1], [2], 'after'))).toEqual(['첫째', 's3', '둘째']);
  });
  it('같은 key 두 형제를 바꾼다: [dupA, dupB] 에서 dupB → dupA 면 [dupB, dupA]', () => {
    const t = [mk('dup', 'text', undefined, 'dupA'), mk('dup', 'text', undefined, 'dupB')];
    expect(labels(move(t, [1], [0], 'before'))).toEqual(['dupB', 'dupA']);
  });
  it('같은 key 섹션을 그룹 위에 놓으면 섹션 수 3 이고 children 이 [자식 dup, 최상위 dup]', () => {
    const t = [
      mk('dup', 'text', undefined, '최상위 dup'),
      mk('G', 'group', [mk('dup', 'text', undefined, '자식 dup')]),
    ];
    const moved = move(t, [0], [1], 'inside');
    expect(countAll(moved)).toBe(3);
    expect(labels(moved[0].children!)).toEqual(['자식 dup', '최상위 dup']);
  });
  it('같은 key 섹션을 다른 부모의 형제 앞/뒤로 옮겨도 전체 섹션 수가 유지된다', () => {
    const mkTree = () => [
      mk('dup', 'text', undefined, '최상위 dup'),
      mk('G', 'group', [mk('dup', 'text', undefined, '자식 dup'), mk('x')]),
    ];
    // 아래로: 자식 dup 앞 형제 x 뒤로 / 위로: 자식 dup 앞으로
    const down = move(mkTree(), [0], [1, 1], 'after');
    expect(countAll(down)).toBe(4);
    expect(labels(down[0].children!)).toEqual(['자식 dup', 'x', '최상위 dup']);
    const up = move(mkTree(), [1, 0], [0], 'before');
    expect(countAll(up)).toBe(4);
    expect(labels(up)).toEqual(['자식 dup', '최상위 dup', 'G']);
  });
  it('옮긴 섹션은 복사하지 않고 같은 객체를 쓴다 (행 id 유지)', () => {
    const t = [mk('a'), mk('G', 'group', [mk('g1')]), mk('b')];
    const target = t[0];
    expect(move(t, [0], [2], 'after')[2]).toBe(target);
    expect(move(t, [0], [1, 0], 'after')[0].children![1]).toBe(target);
    expect(move(t, [0], [1], 'inside')[0].children![1]).toBe(target);
  });
});

/** 자기 하위로 끌어 놓기·섹션 손실 안전장치 (WD-1262) */
describe('moveSectionInTree — 자기 하위·섹션 손실 (WD-1262)', () => {
  it('펼친 그룹을 자기 자식 위로 놓으면 트리가 그대로다', () => {
    const t = [mk('G', 'group', [mk('g1'), mk('g2')]), mk('B')];
    expect(move(t, [0], [0, 1], 'after')).toBe(t);
  });
  it('그룹을 손자 위로 놓아도 그대로다', () => {
    const t = [mk('G', 'group', [mk('H', 'group', [mk('h1')]), mk('g2')]), mk('B')];
    expect(move(t, [0], [0, 0, 0], 'after')).toBe(t);
  });
  it('없는 부모 아래 path 로 놓으면 원본', () => {
    const t = [mk('G', 'group', [mk('g1')]), mk('B')];
    expect(move(t, [1], [5, 0], 'before')).toBe(t);
  });
});

describe('moveSectionInTree — 놓을 자리 (WD-1261)', () => {
  // [요약(s), 지표(G: k, d), 권고(r)]
  const t = (): TemplateSection[] => [mk('s'), mk('G', 'group', [mk('k'), mk('d')]), mk('r')];
  /** 그룹은 G(k1,k2), 그 밖은 key */
  const shape = (items: TemplateSection[]) =>
    items.map((s) => (s.type === 'group' ? `${s.key}(${(s.children ?? []).map((c) => c.key).join(',')})` : s.key));

  it('이미 그 그룹의 마지막 하위인 섹션을 그 그룹 inside 로 놓으면 원본 그대로', () => {
    const src = t();
    expect(moveSectionInTree(src, [1, 1], [1], 'inside')).toBe(src);
  });
  it('그룹 inside: 요약 → G 안 끝', () => expect(shape(move(t(), [0], [1], 'inside'))).toEqual(['G(k,d,s)', 'r']));
  it('그룹 after: 요약 → G 뒤', () => expect(shape(move(t(), [0], [1], 'after'))).toEqual(['G(k,d)', 's', 'r']));
  it('그룹 before: 권고 → G 앞', () => expect(shape(move(t(), [2], [1], 'before'))).toEqual(['s', 'r', 'G(k,d)']));
  it('하위 before: 요약 → 핵심 앞', () => expect(shape(move(t(), [0], [1, 0], 'before'))).toEqual(['G(s,k,d)', 'r']));
  it('하위 after(마지막): 권고 → 상세 뒤', () => expect(shape(move(t(), [2], [1, 1], 'after'))).toEqual(['s', 'G(k,d,r)']));
  it('아래로 before/after', () => {
    const x = () => [mk('a'), mk('b'), mk('c')];
    expect(keys(move(x(), [0], [2], 'before'))).toEqual(['b', 'a', 'c']);
    expect(keys(move(x(), [0], [2], 'after'))).toEqual(['b', 'c', 'a']);
  });
  it('위로 before/after', () => {
    const x = () => [mk('a'), mk('b'), mk('c')];
    expect(keys(move(x(), [2], [0], 'before'))).toEqual(['c', 'a', 'b']);
    expect(keys(move(x(), [2], [0], 'after'))).toEqual(['a', 'c', 'b']);
  });
  it('하위 → 루트 다른 부모: 핵심 → 권고 after = [s, G(d), r, k]', () => {
    expect(shape(move(t(), [1, 0], [2], 'after'))).toEqual(['s', 'G(d)', 'r', 'k']);
  });
  it('빈 그룹 inside: 첫 하위가 된다', () => {
    const x = [mk('a'), mk('E', 'group', [])];
    expect(shape(move(x, [0], [1], 'inside'))).toEqual(['E(a)']);
  });
  it('접힌 그룹 inside 도 끝에 넣는다(접힘은 트리 밖 상태라 결과는 펼친 그룹과 같다)', () => {
    // 접힘은 트리 데이터에 없으므로 같은 트리·같은 인자면 결과가 같다
    expect(shape(move(t(), [0], [1], 'inside'))).toEqual(['G(k,d,s)', 'r']);
  });
  it('active 그룹 inside 는 원본', () => {
    const t2 = [mk('G1', 'group', [mk('x')]), mk('G2', 'group', [mk('y')])];
    expect(move(t2, [0], [1], 'inside')).toBe(t2);
  });
  it('active 그룹을 하위 자리로 before 는 원본', () => {
    const t2 = [mk('G1', 'group', [mk('x')]), mk('G2', 'group', [mk('y')])];
    expect(move(t2, [0], [1, 0], 'before')).toBe(t2);
  });
  it('그룹 아닌 over 에 inside 는 원본', () => {
    const x = [mk('a'), mk('b')];
    expect(move(x, [0], [1], 'inside')).toBe(x);
  });
  it('원래 자리와 같은 자리면 원본: a→b before, b→a after', () => {
    const x = [mk('a'), mk('b')];
    expect(move(x, [0], [1], 'before')).toBe(x);
    expect(move(x, [1], [0], 'after')).toBe(x);
  });
});

// WD-1261 리뷰 후속: 중첩 그룹(JSON 으로 만든 구조)과 최대 깊이
describe('moveSectionInTree — 중첩 그룹·최대 깊이 (WD-1261 리뷰 후속)', () => {
  const shape = (items: TemplateSection[]): string[] =>
    items.map((s) => (s.type === 'group' ? `${s.key}(${shape(s.children ?? []).join(',')})` : s.key));
  // [G(H(h1), x), r]
  const nested = (): TemplateSection[] => [mk('G', 'group', [mk('H', 'group', [mk('h1')]), mk('x')]), mk('r')];

  it('중첩 그룹을 같은 부모 안에서 뒤로 옮긴다', () =>
    expect(shape(move(nested(), [0, 0], [0, 1], 'after'))).toEqual(['G(x,H(h1))', 'r']));
  it('중첩 그룹을 루트로 꺼낸다', () =>
    expect(shape(move(nested(), [0, 0], [1], 'after'))).toEqual(['G(x)', 'r', 'H(h1)']));
  it('루트 그룹은 다른 그룹 안으로 넣지 않는다(앞·뒤·안 모두 원본)', () => {
    const src: TemplateSection[] = [mk('A', 'group', [mk('a1')]), mk('B', 'group', [mk('b1')])];
    expect(moveSectionInTree(src, [0], [1, 0], 'before')).toBe(src);
    expect(moveSectionInTree(src, [0], [1], 'inside')).toBe(src);
  });
  it('최대 깊이(3단계) 그룹 안으로는 넣지 않는다', () => {
    const src: TemplateSection[] = [mk('A', 'group', [mk('B', 'group', [mk('C', 'group', [])])]), mk('s')];
    expect(moveSectionInTree(src, [1], [0, 0, 0], 'inside')).toBe(src);
    expect(shape(move(src, [1], [0, 0], 'inside'))).toEqual(['A(B(C(),s))']);
  });
});

describe('keepsSameSections', () => {
  it('자리만 바뀌면 true', () => {
    expect(keepsSameSections([mk('a'), mk('G', 'group', [mk('b')])], [mk('G', 'group', [mk('b'), mk('a')])])).toBe(true);
  });
  it('하나가 사라지면 false', () => {
    expect(keepsSameSections([mk('a'), mk('b')], [mk('a')])).toBe(false);
  });
  it('수는 같아도 하나를 잃고 하나가 중복되면 false', () => {
    expect(keepsSameSections([mk('a'), mk('b')], [mk('a'), mk('a')])).toBe(false);
  });
  it('같은 key 가 여럿이어도 개수가 같으면 true', () => {
    expect(keepsSameSections([mk('dup'), mk('dup'), mk('c')], [mk('c'), mk('dup'), mk('dup')])).toBe(true);
  });
});

describe('useSectionTree — 행 id 기준 (WD-1265)', () => {
  const fixture = (): TemplateSection[] => [
    { key: 'dup', type: 'text', label: '첫째' },
    { key: 'dup', type: 'text', label: '둘째' },
    { key: 'g', type: 'group', label: '그룹1', children: [{ key: 'c', type: 'text', label: '자식' }] },
    { key: 'g', type: 'group', label: '그룹2', children: [] },
  ];
  const setup = () => renderHook(() => useSectionTree(fixture()));
  const idAt = (r: ReturnType<typeof setup>, i: number) => rowIdOf(r.result.current.sections[i]);

  it('key 가 같아도 고른 행 객체가 선택된다', () => {
    const r = setup();
    act(() => r.result.current.selectSection(idAt(r, 1)));
    expect(r.result.current.selectedSection).toBe(r.result.current.sections[1]);
  });

  it('updateSection 은 그 행만 고치고 행 id 를 유지한다', () => {
    const r = setup();
    const id = idAt(r, 1);
    act(() => r.result.current.updateSection(id, { label: '바꿈' }));
    expect(r.result.current.sections[0].label).toBe('첫째');
    expect(r.result.current.sections[1].label).toBe('바꿈');
    expect(idAt(r, 1)).toBe(id);
  });

  it('고른 섹션의 key 를 바꿔도 선택이 유지된다', () => {
    const r = setup();
    const id = idAt(r, 1);
    act(() => r.result.current.selectSection(id));
    act(() => r.result.current.updateSection(id, { key: 'new' }));
    expect(r.result.current.selectedSection?.key).toBe('new');
  });

  it('toggleCollapsed 는 그 그룹만 접는다', () => {
    const r = setup();
    act(() => r.result.current.toggleCollapsed(idAt(r, 2)));
    expect(r.result.current.flatItems.some((f) => f.section.label === '자식')).toBe(false);
    expect(r.result.current.collapsedRowIds.size).toBe(1);
  });

  it('addSection 은 행 id 로 가리킨 그룹에만 하위를 더하고 새 섹션을 고른다', () => {
    const r = setup();
    act(() => r.result.current.addSection('text', idAt(r, 3)));
    const s = r.result.current.sections;
    expect(s[2].children).toHaveLength(1);
    expect(s[3].children).toHaveLength(1);
    expect(r.result.current.selectedSection).toBe(s[3].children![0]);
  });

  it('행을 옮겨도 선택이 그 행을 따라간다', () => {
    const r = setup();
    act(() => r.result.current.selectSection(idAt(r, 1)));
    act(() => r.result.current.moveSection([1], [3], 'after'));
    expect(r.result.current.selectedSection?.label).toBe('둘째');
  });

  it('선택 노드가 든 그룹을 지우면 선택이 풀린다', () => {
    const r = setup();
    act(() => r.result.current.selectSection(rowIdOf(r.result.current.sections[2].children![0])));
    act(() => r.result.current.removeSection([2]));
    expect(r.result.current.selectedRowId).toBeNull();
  });

  it('setSections 로 같은 내용의 새 객체를 넣으면 선택·접힘을 이어받는다', () => {
    const r = setup();
    act(() => r.result.current.selectSection(idAt(r, 1)));
    act(() => r.result.current.toggleCollapsed(idAt(r, 2)));
    act(() => r.result.current.setSections(JSON.parse(JSON.stringify(r.result.current.sections))));
    expect(r.result.current.selectedSection?.label).toBe('둘째');
    expect(r.result.current.collapsedRowIds.has(idAt(r, 2))).toBe(true);
    expect(r.result.current.flatItems.some((f) => f.section.label === '자식')).toBe(false);
  });

  it('setSections 로 key 가 다른 트리를 넣으면 선택이 풀린다', () => {
    const r = setup();
    act(() => r.result.current.selectSection(idAt(r, 1)));
    const next = JSON.parse(JSON.stringify(r.result.current.sections));
    next[1].key = 'other';
    act(() => r.result.current.setSections(next));
    expect(r.result.current.selectedSection).toBeNull();
  });

  it('JSON 탭에서 앞에 섹션을 넣어 path 가 밀려도 key 로 선택·접힘을 이어받는다 (WD-1265)', () => {
    const r = renderHook(() =>
      useSectionTree([
        { key: 'a', type: 'text', label: 'A' },
        { key: 'b', type: 'text', label: 'B' },
        { key: 'g', type: 'group', label: 'G', children: [{ key: 'c', type: 'text', label: 'C' }] },
      ] as TemplateSection[]),
    );
    act(() => r.result.current.selectSection(rowIdOf(r.result.current.sections[1])));
    act(() => r.result.current.toggleCollapsed(rowIdOf(r.result.current.sections[2])));
    const next = JSON.parse(JSON.stringify(r.result.current.sections)) as TemplateSection[];
    next.unshift({ key: 'x', type: 'text', label: 'X' });
    act(() => r.result.current.setSections(next));
    expect(r.result.current.selectedSection?.label).toBe('B');
    expect(r.result.current.flatItems.some((f) => f.section.label === 'C')).toBe(false);
  });

  it('key 가 겹친 섹션은 path 가 밀리면 key 로 잇지 않는다 (WD-1265)', () => {
    const r = renderHook(() =>
      useSectionTree([
        { key: 'dup', type: 'text', label: '첫째' },
        { key: 'dup', type: 'text', label: '둘째' },
      ] as TemplateSection[]),
    );
    act(() => r.result.current.selectSection(rowIdOf(r.result.current.sections[1])));
    const next = JSON.parse(JSON.stringify(r.result.current.sections)) as TemplateSection[];
    // 두 칸 밀어 같은 path 에 옛 노드가 없게 한다 — key 로만 이을 수 있는 상황
    next.unshift({ key: 'x', type: 'text', label: 'X' }, { key: 'y', type: 'text', label: 'Y' });
    act(() => r.result.current.setSections(next));
    expect(r.result.current.selectedSection).toBeNull();
  });

  it('재사용 객체와 새 객체가 섞여 들어와도 행 id 가 겹치지 않는다 (WD-1265)', () => {
    const r = renderHook(() =>
      useSectionTree([
        { key: 'a', type: 'text', label: 'A' },
        { key: 'b', type: 'text', label: 'B' },
      ] as TemplateSection[]),
    );
    const [, oldB] = r.result.current.sections;
    const idB = rowIdOf(oldB);
    // 0번에 기존 B 객체를 재사용하고 1번에는 key·type 이 같은 새 노드를 둔다
    const fresh = { key: 'b', type: 'text', label: 'B2' } as TemplateSection;
    act(() => r.result.current.setSections([oldB, fresh]));
    const ids = flattenSections(r.result.current.sections).map(rowIdOf);
    expect(new Set(ids).size).toBe(ids.length);
    expect(rowIdOf(fresh)).not.toBe(idB);
  });

  it('부모 key 가 다르면 자식이 옛 자식의 행 id 를 이어받지 않는다 (WD-1265)', () => {
    // 자식 key 'c' 를 최상위에도 두어 key 로 잇기 대상(이전 트리에서 key 가 하나뿐인 노드)에서도 빠지게 한다
    const r = renderHook(() =>
      useSectionTree([
        { key: 'g1', type: 'group', label: 'G1', children: [{ key: 'c', type: 'text', label: 'C' }] },
        { key: 'c', type: 'text', label: '최상위 C' },
      ] as TemplateSection[]),
    );
    const oldChildId = rowIdOf(r.result.current.sections[0].children![0]);
    const next = [
      { key: 'g2', type: 'group', label: 'G2', children: [{ key: 'c', type: 'text', label: 'C' }] },
    ] as TemplateSection[];
    act(() => r.result.current.setSections(next));
    expect(rowIdOf(r.result.current.sections[0].children![0])).not.toBe(oldChildId);
  });
});

// WD-1265 리뷰 후속(PR #1591): 재사용 객체의 행 id 겹침·지운/사라진 행의 접힘 정리
describe('useSectionTree 리뷰 후속 (WD-1265)', () => {
  it('아직 행 id 가 없는 재사용 객체와 같은 key 의 새 객체가 함께 들어와도 행 id 가 겹치지 않는다', () => {
    const reused = { key: 'a', type: 'text', label: 'A' } as TemplateSection;
    const r = renderHook(() => useSectionTree([reused]));
    const fresh = { key: 'a', type: 'text', label: 'A2' } as TemplateSection;
    // 새 객체가 앞(옛 객체의 path)에 오면 path 잇기가 새 객체에 옛 객체의 id 를 주려 한다
    act(() => r.result.current.setSections([fresh, reused]));
    const [first, second] = r.result.current.sections;
    expect(rowIdOf(first)).not.toBe(rowIdOf(second));
  });

  it('접힌 그룹을 지우면 접힘 집합에서도 빠진다', () => {
    const r = renderHook(() =>
      useSectionTree([
        { key: 'g', type: 'group', label: 'G', children: [{ key: 'c', type: 'text', label: 'C' }] },
      ] as TemplateSection[]),
    );
    act(() => r.result.current.toggleCollapsed(rowIdOf(r.result.current.sections[0])));
    expect(r.result.current.collapsedRowIds.size).toBe(1);
    act(() => r.result.current.removeSection([0]));
    expect(r.result.current.collapsedRowIds.size).toBe(0);
  });

  it('setSections 로 들어온 새 트리에 없는 행 id 는 접힘 집합에서 지운다', () => {
    const r = renderHook(() =>
      useSectionTree([
        { key: 'g', type: 'group', label: 'G', children: [{ key: 'c', type: 'text', label: 'C' }] },
      ] as TemplateSection[]),
    );
    act(() => r.result.current.toggleCollapsed(rowIdOf(r.result.current.sections[0])));
    act(() => r.result.current.setSections([{ key: 'other', type: 'group', label: 'O', children: [] }] as TemplateSection[]));
    expect(r.result.current.collapsedRowIds.size).toBe(0);
    // 같은 내용으로 다시 넣으면(행 id 이어받음) 접힘은 남는다
    act(() => r.result.current.toggleCollapsed(rowIdOf(r.result.current.sections[0])));
    act(() => r.result.current.setSections(JSON.parse(JSON.stringify(r.result.current.sections))));
    expect(r.result.current.collapsedRowIds.size).toBe(1);
  });
});

describe('useSectionTree — expandAncestors (WD-1992)', () => {
  const setup = () => {
    const r = renderHook(() =>
      useSectionTree([
        {
          key: 'a',
          type: 'group',
          label: 'A',
          children: [{ key: 'b', type: 'group', label: 'B', children: [{ key: 'c', type: 'text', label: 'C' }] }],
        },
        { key: 'other', type: 'group', label: '무관', children: [{ key: 'd', type: 'text', label: 'D' }] },
      ] as TemplateSection[]),
    );
    const [a, other] = r.result.current.sections;
    const ids = { a: rowIdOf(a), b: rowIdOf(a.children![0]), other: rowIdOf(other) };
    // 그룹 셋을 모두 접고 시작한다
    act(() => Object.values(ids).forEach((id) => r.result.current.toggleCollapsed(id)));
    return { r, ids };
  };

  it('그 행의 조상 그룹만 펴고 무관한 그룹은 접힌 채 둔다', () => {
    const { r, ids } = setup();
    act(() => r.result.current.expandAncestors([0, 0, 0]));
    expect([...r.result.current.collapsedRowIds]).toEqual([ids.other]);
    expect(r.result.current.flatItems.some((f) => f.section.label === 'C')).toBe(true);
  });

  it('그 행 자신은 펴지 않는다', () => {
    const { r, ids } = setup();
    act(() => r.result.current.expandAncestors([0, 0]));
    expect(r.result.current.collapsedRowIds).toEqual(new Set([ids.b, ids.other]));
  });
});

describe('useSectionTree — setTypedSections (WD-2098)', () => {
  const group = (key: string) =>
    ({ key, type: 'group', label: key, children: [{ key: `${key}_c`, type: 'text', label: '하위' }] }) as TemplateSection;
  const copy = (...sections: TemplateSection[]) => JSON.parse(JSON.stringify(sections)) as TemplateSection[];

  /** a·g 그룹 가운데 g 를 접고 고른다 */
  const setup = () => {
    const r = renderHook(() => useSectionTree([group('a'), group('g')]));
    const id = rowIdOf(r.result.current.sections[1]);
    act(() => {
      r.result.current.toggleCollapsed(id);
      r.result.current.selectSection(id);
    });
    return { r, id };
  };

  it('JSON 에서 잘라 다른 자리에 붙인 그룹은 선택·접힘이 남는다', () => {
    const { r, id } = setup();
    act(() => r.result.current.setTypedSections(copy(group('a'))));
    expect(r.result.current.selectedSection).toBeNull();
    act(() => r.result.current.setTypedSections(copy(group('g'), group('a'))));
    expect(rowIdOf(r.result.current.sections[0])).toBe(id);
    expect(r.result.current.selectedSection?.key).toBe('g');
    expect(r.result.current.collapsedRowIds).toEqual(new Set([id]));
  });

  it('key 를 고쳤다가 되돌려도 선택·접힘이 남는다', () => {
    const { r, id } = setup();
    act(() => r.result.current.setTypedSections(copy(group('a'), group('gx'))));
    act(() => r.result.current.setTypedSections(copy(group('a'), group('g'))));
    expect(r.result.current.selectedSection?.key).toBe('g');
    expect(r.result.current.collapsedRowIds).toEqual(new Set([id]));
  });

  it('JSON 에서 새로 친 그룹을 접은 뒤 잘라 붙여도 접힘이 남는다', () => {
    const { r } = setup();
    act(() => r.result.current.setTypedSections(copy(group('a'), group('g'), group('n'))));
    const typedId = rowIdOf(r.result.current.sections[2]);
    act(() => r.result.current.toggleCollapsed(typedId));
    act(() => r.result.current.setTypedSections(copy(group('a'), group('g'))));
    act(() => r.result.current.setTypedSections(copy(group('n'), group('a'), group('g'))));
    expect(rowIdOf(r.result.current.sections[0])).toBe(typedId);
    expect(r.result.current.collapsedRowIds.has(typedId)).toBe(true);
  });

  it('왼쪽에서 더하고 접은 그룹도 그 뒤에 잘라 붙이면 접힘이 남는다', () => {
    const { r } = setup();
    act(() => r.result.current.setTypedSections(copy(group('a'), group('g'))));
    act(() => r.result.current.addSection('group'));
    const added = r.result.current.sections[2];
    act(() => r.result.current.toggleCollapsed(rowIdOf(added)));
    act(() => r.result.current.setTypedSections(copy(group('a'), group('g'))));
    act(() => r.result.current.setTypedSections(copy(added, group('a'), group('g'))));
    expect(rowIdOf(r.result.current.sections[0])).toBe(rowIdOf(added));
    expect(r.result.current.collapsedRowIds.has(rowIdOf(added))).toBe(true);
  });
});
