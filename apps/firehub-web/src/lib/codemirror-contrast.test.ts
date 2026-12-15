import { highlightingFor } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { oneDark, oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';

import {
  oneDarkReadableComments,
  readableCommentStyle,
} from './codemirror-contrast';

// WD-1558: oneDark 주석 색이 4.5:1 에 못 미쳐 덮어쓴다 — 덮어쓰기 범위가 주석 계열에 한정되는지 본다.
describe('codemirror-contrast (WD-1558)', () => {
  it('oneDark 와 함께 써도 comment·lineComment·blockComment·meta 태그는 readableCommentStyle 클래스를 받는다', () => {
    const state = EditorState.create({ extensions: [oneDark, oneDarkReadableComments] });
    const expected = readableCommentStyle.style([tags.comment]);
    expect(expected).toBeTruthy();
    for (const tag of [tags.comment, tags.lineComment, tags.blockComment, tags.meta]) {
      expect(highlightingFor(state, [tag])).toContain(expected);
    }
  });

  it('keyword 태그는 덮어쓰지 않는다', () => {
    expect(readableCommentStyle.style([tags.keyword])).toBeNull();
    const state = EditorState.create({ extensions: [oneDark, oneDarkReadableComments] });
    expect(highlightingFor(state, [tags.keyword])).not.toContain(readableCommentStyle.style([tags.comment]));
  });

  // 두 클래스가 함께 붙으므로 색은 CSS 규칙 순서로 갈린다 — 스타일 모듈은 facet 역순으로 붙으니,
  // 덮어쓰기 모듈이 oneDark 강조 모듈보다 facet 앞에 있어야(Prec.high) 나중에 붙어 이긴다.
  it('덮어쓰기 스타일 모듈이 oneDark 강조 모듈보다 우선한다(Prec.high)', () => {
    const state = EditorState.create({ extensions: [oneDark, oneDarkReadableComments] });
    const modules = state.facet(EditorView.styleModule);
    const ours = modules.indexOf(readableCommentStyle.module!);
    const theirs = modules.indexOf(oneDarkHighlightStyle.module!);
    expect(ours).toBeGreaterThanOrEqual(0);
    expect(theirs).toBeGreaterThanOrEqual(0);
    expect(ours).toBeLessThan(theirs);
  });

  it('어두운 테마가 아니면 주석 색을 덮어쓰지 않는다', () => {
    const state = EditorState.create({ extensions: [oneDarkReadableComments] });
    // 어두운 테마 표시가 없으면 강조 클래스가 아예 붙지 않는다(null)
    expect(highlightingFor(state, [tags.comment]) ?? '').not.toContain(readableCommentStyle.style([tags.comment]));
  });
});
