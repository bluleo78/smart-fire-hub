import { describe, expect, it } from 'vitest';

import type { TemplateSection } from '@/api/proactive';

import { keepRowId, rowIdOf } from './sectionRowId';
import { insertAtPath, removeAtPath } from './useSectionTree';

const sec = (key: string, label = key, children?: TemplateSection[]) =>
  ({ key, type: children ? 'group' : 'text', label, ...(children ? { children } : {}) }) as TemplateSection;

describe('rowIdOf / keepRowId (WD-1263)', () => {
  it('같은 객체는 같은 id, key 가 같은 다른 객체는 다른 id 를 받는다', () => {
    const a = sec('dup', '첫째');
    const b = sec('dup', '둘째');
    expect(rowIdOf(a)).toBe(rowIdOf(a));
    expect(rowIdOf(a)).not.toBe(rowIdOf(b));
  });

  it('keepRowId 로 만든 새 객체는 원래 객체의 id 를 이어받는다', () => {
    const a = sec('a');
    const copy = keepRowId(a, { ...a, label: '바뀜' });
    expect(rowIdOf(copy)).toBe(rowIdOf(a));
  });

  it('하위 섹션을 빼거나 넣어 조상 그룹 객체가 다시 만들어져도 그룹 행 id 가 유지된다', () => {
    const child = sec('c');
    const group = sec('g', '그룹', [child, sec('d')]);
    const tree = [group];
    const groupId = rowIdOf(group);

    const removed = removeAtPath(tree, [0, 1]);
    expect(removed[0]).not.toBe(group);
    expect(rowIdOf(removed[0])).toBe(groupId);

    const inserted = insertAtPath(tree, [0], 0, sec('e'));
    expect(inserted[0]).not.toBe(group);
    expect(rowIdOf(inserted[0])).toBe(groupId);
  });
});
