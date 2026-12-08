import { describe, expect, it } from 'vitest';

import type { TemplateSection } from '@/api/proactive';

import {
  buildKeyboardSlots,
  describeSlot,
  indicatorFor,
  mouseDropTarget,
  positionFromPointer,
  stepSlot,
} from './sectionDropSlots';
import type { FlatItem } from './useSectionTree';

const leaf = (key: string, label = key): TemplateSection => ({ key, type: 'text', label });
const group = (key: string, children: TemplateSection[] = [], label = key): TemplateSection => ({
  key,
  type: 'group',
  label,
  children,
});

/** 트리를 보이는 행 목록으로 편다. collapsed 키의 그룹은 하위를 내지 않는다. */
function walk(
  sections: TemplateSection[],
  collapsed: string[] = [],
  parentPath: number[] = [],
  parentKey: string | null = null,
): FlatItem[] {
  const out: FlatItem[] = [];
  sections.forEach((section, i) => {
    const path = [...parentPath, i];
    out.push({ section, depth: parentPath.length, parentKey, path });
    if (section.type === 'group' && section.children && !collapsed.includes(section.key)) {
      out.push(...walk(section.children, collapsed, path, section.key));
    }
  });
  return out;
}

const summary = leaf('summary', '요약');
const metrics = group('metrics', [leaf('core', '핵심'), leaf('detail', '상세')], '지표');
const advice = leaf('advice', '권고');
const tree = [summary, metrics, advice];

describe('buildKeyboardSlots', () => {
  it('요약 끌기 — 펼침', () => {
    expect(buildKeyboardSlots(walk(tree), [0])).toEqual({
      startIndex: 0,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [1, 0], position: 'before' },
        { overPath: [1, 1], position: 'before' },
        { overPath: [1, 1], position: 'after' },
        { overPath: [1], position: 'after' },
        { overPath: [2], position: 'after' },
      ],
    });
  });

  it('권고 끌기 — 시작 자리는 지표 뒤', () => {
    expect(buildKeyboardSlots(walk(tree), [2])).toEqual({
      startIndex: 5,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [1], position: 'before' },
        { overPath: [1, 0], position: 'before' },
        { overPath: [1, 1], position: 'before' },
        { overPath: [1, 1], position: 'after' },
        { overPath: [1], position: 'after' },
      ],
    });
  });

  it('접힌 그룹 — inside 자리가 생긴다', () => {
    expect(buildKeyboardSlots(walk(tree, ['metrics']), [0])).toEqual({
      startIndex: 0,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [1], position: 'inside' },
        { overPath: [1], position: 'after' },
        { overPath: [2], position: 'after' },
      ],
    });
  });

  it('그룹 끌기 — 루트 틈만, inside 없음', () => {
    expect(buildKeyboardSlots(walk(tree), [1])).toEqual({
      startIndex: 1,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [1], position: 'before' },
        { overPath: [2], position: 'after' },
      ],
    });
  });

  it('빈 그룹', () => {
    const flat = walk([leaf('a'), group('G'), leaf('b')]);
    expect(buildKeyboardSlots(flat, [0])).toEqual({
      startIndex: 0,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [1], position: 'inside' },
        { overPath: [1], position: 'after' },
        { overPath: [2], position: 'after' },
      ],
    });
  });

  it('평평한 목록 — 한 번에 한 칸', () => {
    const flat = walk([leaf('a'), leaf('b'), leaf('c')]);
    expect(buildKeyboardSlots(flat, [0])).toEqual({
      startIndex: 0,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [2], position: 'before' },
        { overPath: [2], position: 'after' },
      ],
    });
  });
});

describe('buildKeyboardSlots — 중첩·경계 (최종 리뷰)', () => {
  it('지표 안 상세(비그룹)를 끌면 시작 자리는 그 자리이고 바로 뒤 틈은 빠진다', () => {
    // 상세 [1,1] 은 마지막 자식 — 같은 자리(상세 앞 = 핵심 뒤 아님)는 startIndex, 바로 뒤(지표 안 끝)는 건너뛴다
    expect(buildKeyboardSlots(walk(tree), [1, 1])).toEqual({
      startIndex: 3,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [1], position: 'before' },
        { overPath: [1, 0], position: 'before' },
        { overPath: [1, 1], position: 'before' },
        { overPath: [1], position: 'after' },
        { overPath: [2], position: 'after' },
      ],
    });
  });

  it('하위가 하나뿐인 그룹에서 그 하나를 끌면 시작 자리가 있고 뒤 틈은 빠진다', () => {
    const flat = walk([group('G', [leaf('only')]), leaf('z')]);
    expect(buildKeyboardSlots(flat, [0, 0])).toEqual({
      startIndex: 1,
      slots: [
        { overPath: [0], position: 'before' },
        { overPath: [0, 0], position: 'before' },
        { overPath: [0], position: 'after' },
        { overPath: [1], position: 'after' },
      ],
    });
  });

  // WD-1261 리뷰 후속: JSON 으로 만든 중첩 그룹도 제 부모 안 자리를 지난다
  it('그룹 안 중첩 그룹을 끌면 루트·지금 부모 단계의 틈만 내고 시작 자리를 찾는다', () => {
    // [G(H(h1), x), r] — H 를 끈다
    const flat = walk([group('G', [group('H', [leaf('h1')]), leaf('x')]), leaf('r')]);
    const { slots, startIndex } = buildKeyboardSlots(flat, [0, 0]);
    expect(slots).toEqual([
      { overPath: [0], position: 'before' },
      { overPath: [0, 0], position: 'before' },
      { overPath: [0, 1], position: 'after' },
      { overPath: [0], position: 'after' },
      { overPath: [1], position: 'after' },
    ]);
    expect(startIndex).toBe(1);
    // 하위 h1 안·다른 그룹 inside 는 없다
    expect(slots.some((t) => t.position === 'inside')).toBe(false);
  });
  it('최대 깊이(3단계) 그룹은 하위를 받을 수 없어 inside 자리를 내지 않는다', () => {
    // [A(B(C()))] — C 는 3단계 빈 그룹, s 를 끈다
    const flat = walk([group('A', [group('B', [group('C')])]), leaf('s')]);
    const { slots } = buildKeyboardSlots(flat, [1]);
    expect(slots).not.toContainEqual({ overPath: [0, 0, 0], position: 'inside' });
    expect(slots).toContainEqual({ overPath: [0, 0, 0], position: 'before' });
  });
});

describe('positionFromPointer', () => {
  const rect = { top: 100, height: 100 };
  const at = (overAcceptsInside: boolean, activeIsGroup: boolean, pointerY: number) =>
    positionFromPointer({ overAcceptsInside, activeIsGroup, pointerY, rect });

  it('그룹 행 — 위 25% 앞, 가운데 안, 아래 25% 뒤', () => {
    expect(at(true, false, 124)).toBe('before');
    expect(at(true, false, 125)).toBe('inside');
    expect(at(true, false, 174)).toBe('inside');
    expect(at(true, false, 175)).toBe('after');
  });

  it('비그룹 행 — 반반', () => {
    expect(at(false, false, 149)).toBe('before');
    expect(at(false, false, 150)).toBe('after');
  });

  it('그룹을 그룹 행 위에서 — inside 없음', () => {
    expect(at(true, true, 130)).toBe('before');
    expect(at(true, true, 150)).toBe('after');
  });

  it('행 밖', () => {
    expect(at(true, false, 50)).toBe('before');
    expect(at(true, false, 250)).toBe('after');
  });
});

describe('mouseDropTarget', () => {
  const flat = walk(tree);
  it('자기 자신·하위 위는 null', () => {
    expect(mouseDropTarget(flat, [1], [1], 'inside')).toBeNull();
    expect(mouseDropTarget(flat, [1], [1, 0], 'before')).toBeNull();
  });
  it('그룹이 다른 그룹의 하위 위 — 루트 조상 뒤', () => {
    const f = walk([group('A', [leaf('x')]), group('B', [leaf('y')])]);
    expect(mouseDropTarget(f, [0], [1, 0], 'before')).toEqual({ overPath: [1], position: 'after' });
  });
  it('그룹을 그룹 위 inside 로 가리키면 방어적으로 뒤로 바꾼다', () => {
    const f = walk([group('A', [leaf('x')]), group('B', [leaf('y')])]);
    expect(mouseDropTarget(f, [0], [1], 'inside')).toEqual({ overPath: [1], position: 'after' });
  });
  it('그 밖은 그대로', () => {
    expect(mouseDropTarget(flat, [0], [1, 0], 'after')).toEqual({ overPath: [1, 0], position: 'after' });
  });
  // WD-1261 리뷰 후속: 중첩 그룹은 제 부모 안 앞·뒤로 옮길 수 있고, 다른 단계 위면 둘 수 있는 조상 뒤로
  it('중첩 그룹 — 같은 부모 안 형제 위는 그대로', () => {
    const f = walk([group('G', [group('H', [leaf('h1')]), leaf('x')])]);
    expect(mouseDropTarget(f, [0, 0], [0, 1], 'after')).toEqual({ overPath: [0, 1], position: 'after' });
  });
  it('중첩 그룹 — 형제 그룹의 하위 위는 그 형제 뒤', () => {
    const f = walk([group('G', [group('H', [leaf('h1')]), group('I', [leaf('i1')])])]);
    expect(mouseDropTarget(f, [0, 0], [0, 1, 0], 'before')).toEqual({ overPath: [0, 1], position: 'after' });
  });
  it('중첩 그룹 — 다른 루트 그룹의 하위 위는 그 루트 그룹 뒤', () => {
    const f = walk([group('G', [group('H', [leaf('h1')])]), group('K', [leaf('k1')])]);
    expect(mouseDropTarget(f, [0, 0], [1, 0], 'before')).toEqual({ overPath: [1], position: 'after' });
  });
  it('최대 깊이 그룹 위 inside 는 뒤로 바꾼다', () => {
    const f = walk([group('A', [group('B', [group('C')])]), leaf('s')]);
    expect(mouseDropTarget(f, [1], [0, 0, 0], 'inside')).toEqual({ overPath: [0, 0, 0], position: 'after' });
    expect(mouseDropTarget(f, [1], [0, 0], 'inside')).toEqual({ overPath: [0, 0], position: 'inside' });
  });
});

describe('stepSlot', () => {
  it('끝에서 자른다', () => {
    expect(stepSlot(0, 4, -1)).toBe(0);
    expect(stepSlot(3, 4, 1)).toBe(3);
    expect(stepSlot(1, 4, 1)).toBe(2);
  });
});

describe('indicatorFor', () => {
  it('펼친 그룹 뒤 — 마지막 자손 행 아래', () => {
    const m = indicatorFor({ overPath: [1], position: 'after' }, walk(tree));
    expect(m.get('1.1')).toEqual({ kind: 'line', edge: 'bottom', depth: 0 });
    expect(m.size).toBe(1);
  });
  it('접힌 그룹 뒤 — 그룹 행 아래', () => {
    const m = indicatorFor({ overPath: [1], position: 'after' }, walk(tree, ['metrics']));
    expect(m.get('1')).toEqual({ kind: 'line', edge: 'bottom', depth: 0 });
  });
  it('before — 행 위, 깊이는 대상 깊이', () => {
    const m = indicatorFor({ overPath: [1, 0], position: 'before' }, walk(tree));
    expect(m.get('1.0')).toEqual({ kind: 'line', edge: 'top', depth: 1 });
  });
  it('inside', () => {
    const m = indicatorFor({ overPath: [1], position: 'inside' }, walk(tree));
    expect(m.get('1')).toEqual({ kind: 'inside' });
  });
  it('null 은 빈 맵', () => {
    expect(indicatorFor(null, walk(tree)).size).toBe(0);
  });
});

describe('describeSlot', () => {
  const flat = walk(tree);
  it('세 문구', () => {
    expect(describeSlot({ overPath: [1], position: 'before' }, flat)).toBe('「지표」 앞');
    expect(describeSlot({ overPath: [1], position: 'after' }, flat)).toBe('「지표」 뒤');
    expect(describeSlot({ overPath: [1], position: 'inside' }, flat)).toBe('「지표」 안');
  });
  it('행을 못 찾으면 빈 문구', () => {
    expect(describeSlot({ overPath: [9], position: 'before' }, flat)).toBe('');
  });
  it('라벨이 비면 화면에 보이는 종류 이름', () => {
    const f = walk([{ key: 'k', type: 'text', label: '  ' }]);
    expect(describeSlot({ overPath: [0], position: 'before' }, f)).toBe('「Text」 앞');
  });
  it('종류 정의가 없으면 type 그대로', () => {
    const f = walk([{ key: 'k', type: 'unknown_type' as TemplateSection['type'], label: '' }]);
    expect(describeSlot({ overPath: [0], position: 'before' }, f)).toBe('「unknown_type」 앞');
  });
});
