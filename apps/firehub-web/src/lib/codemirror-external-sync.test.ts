// @vitest-environment happy-dom
/** 부모 값으로 편집기 문서를 맞추는 도우미 — 같은 내용이면 커서·실행 취소 기록을 건드리지 않는지 (WD-1761 리뷰 후속) */
import { undoDepth } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { externallySyncedHistory, replaceDocFromOutside } from './codemirror-external-sync';

describe('replaceDocFromOutside', () => {
  /** 두 줄짜리 문서 끝에 글자를 쳐 커서와 실행 취소 기록이 있는 편집기 */
  function editedView() {
    const view = new EditorView({ state: EditorState.create({ doc: 'SELECT 1', extensions: externallySyncedHistory }) });
    view.dispatch({ changes: { from: 8, insert: '\nFROM t' }, selection: { anchor: 15 } });
    return view;
  }

  it.each([
    ['CRLF', 'SELECT 1\r\nFROM t'],
    ['CR', 'SELECT 1\rFROM t'],
    ['LF', 'SELECT 1\nFROM t'],
  ])('줄바꿈만 %s 인 같은 내용이면 커서와 실행 취소 기록이 남는다', (_, next) => {
    const view = editedView();
    replaceDocFromOutside(view, next);
    expect(view.state.selection.main.head).toBe(15);
    expect(undoDepth(view.state)).toBe(1);
  });

  it('내용이 다르면 바꾸고 실행 취소 기록을 비운다', () => {
    const view = editedView();
    replaceDocFromOutside(view, 'SELECT 2\r\nFROM u');
    expect(view.state.doc.toString()).toBe('SELECT 2\nFROM u');
    expect(undoDepth(view.state)).toBe(0);
  });
});
