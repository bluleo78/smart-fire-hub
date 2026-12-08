import { describe, expect, it } from 'vitest';

import type { TemplateSection } from '@/api/proactive';

import type { FlatItem } from './useSectionTree';
import { getAtPath, moveSectionInTree, removeAtPath, reorderInArray } from './useSectionTree';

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
 * 같은 부모 안 순서 변경 회귀 테스트 (WD-1257)
 *
 * 과거 구현은 active 를 먼저 빼고 over 앞에 끼워 넣어서, 아래로 끌면 제자리로 돌아왔다.
 * dnd-kit arrayMove 의미(아래로 끌면 over 뒤, 위로 끌면 over 앞)를 고정한다.
 */
describe('reorderInArray', () => {
  const sec = (key: string) => ({ key, type: 'text', label: key }) as TemplateSection;
  const keys = (items: TemplateSection[]) => items.map((s) => s.key);

  it('[a,b] 에서 a 를 b 로 끌면 [b,a] 가 된다', () => {
    expect(keys(reorderInArray([sec('a'), sec('b')], 'a', 'b'))).toEqual(['b', 'a']);
  });

  it('[a,b,c] 에서 a 를 c 로 끌면 [b,c,a] 가 된다 (아래로)', () => {
    expect(keys(reorderInArray([sec('a'), sec('b'), sec('c')], 'a', 'c'))).toEqual(['b', 'c', 'a']);
  });

  it('[a,b,c] 에서 c 를 a 로 끌면 [c,a,b] 가 된다 (위로)', () => {
    expect(keys(reorderInArray([sec('a'), sec('b'), sec('c')], 'c', 'a'))).toEqual(['c', 'a', 'b']);
  });

  it('[a,b,c] 에서 b 를 a 로 끌면 [b,a,c] 가 된다', () => {
    expect(keys(reorderInArray([sec('a'), sec('b'), sec('c')], 'b', 'a'))).toEqual(['b', 'a', 'c']);
  });

  it('없는 id 면 순서를 바꾸지 않는다', () => {
    const items = [sec('a'), sec('b')];
    expect(keys(reorderInArray(items, 'x', 'b'))).toEqual(['a', 'b']);
    expect(keys(reorderInArray(items, 'a', 'x'))).toEqual(['a', 'b']);
  });

  it('원본 배열을 변경하지 않는다', () => {
    const items = [sec('a'), sec('b'), sec('c')];
    reorderInArray(items, 'a', 'c');
    expect(keys(items)).toEqual(['a', 'b', 'c']);
  });
});

/** 다른 부모 간 이동 — dnd-kit 미리보기와 같은 자리에 놓이는지 검증 (WD-1257) */
describe('moveSectionInTree — 다른 부모 간 이동', () => {
  const mk = (key: string, type = 'text', children?: TemplateSection[]) =>
    ({ key, type, label: key, ...(children ? { children } : {}) }) as TemplateSection;
  const tree = (): TemplateSection[] => [
    mk('A'),
    mk('G', 'group', [mk('g1'), mk('g2')]),
    mk('B'),
  ];
  /** 펼친 순서 [A, G, g1, g2, B] */
  const flat = (t: TemplateSection[]): FlatItem[] => {
    const [a, g, b] = t;
    const [g1, g2] = g.children!;
    return [
      { section: a, depth: 0, parentKey: null, path: [0] },
      { section: g, depth: 0, parentKey: null, path: [1] },
      { section: g1, depth: 1, parentKey: 'G', path: [1, 0] },
      { section: g2, depth: 1, parentKey: 'G', path: [1, 1] },
      { section: b, depth: 0, parentKey: null, path: [2] },
    ];
  };
  const run = (active: string, over: string) => {
    const t = tree();
    const moved = moveSectionInTree(t, active, over, flat(t));
    return {
      root: moved.map((s) => s.key),
      children: moved.find((s) => s.key === 'G')!.children!.map((s) => s.key),
    };
  };

  it('A → g1 (아래로): g1 뒤에 들어간다', () => {
    expect(run('A', 'g1')).toEqual({ root: ['G', 'B'], children: ['g1', 'A', 'g2'] });
  });
  it('B → g2 (위로): g2 앞에 들어간다', () => {
    expect(run('B', 'g2')).toEqual({ root: ['A', 'G'], children: ['g1', 'B', 'g2'] });
  });
  it('g1 → B (아래로, 그룹 밖): B 뒤에 들어간다', () => {
    expect(run('g1', 'B')).toEqual({ root: ['A', 'G', 'B', 'g1'], children: ['g2'] });
  });
  it('g2 → A (위로, 그룹 밖): A 앞에 들어간다', () => {
    expect(run('g2', 'A')).toEqual({ root: ['g2', 'A', 'G', 'B'], children: ['g1'] });
  });
  it('A → G (그룹 위 드롭): 그룹 children 끝에 추가된다', () => {
    expect(run('A', 'G')).toEqual({ root: ['G', 'B'], children: ['g1', 'g2', 'A'] });
  });
});
