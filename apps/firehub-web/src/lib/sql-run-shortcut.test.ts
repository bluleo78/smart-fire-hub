/**
 * SQL 실행 단축키의 자동 반복 (WD-2008) — 누르고 있는 Mod-Enter 는 한 번만 실행하고 빈 줄도 넣지 않는다.
 * 실제 키 입력은 E2E(query-editor-run-shortcut.spec.ts)가 두 편집기에서 본다. 여기서는 확장이 이벤트를 가르는 규칙만 본다.
 */
import { defaultKeymap } from '@codemirror/commands';
import { EditorView, keymap } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sqlRunShortcut } from './sql-run-shortcut';

describe('sqlRunShortcut', () => {
  let view: EditorView | undefined;
  afterEach(() => view?.destroy());

  it('처음 누름은 실행하고, 이어지는 반복은 실행도 빈 줄도 없이 버린다', () => {
    const run = vi.fn();
    view = new EditorView({
      doc: 'UPDATE t SET a = 1',
      extensions: [sqlRunShortcut(run), keymap.of(defaultKeymap)],
      parent: document.body,
    });
    const press = (repeat: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, ctrlKey: true, repeat, bubbles: true, cancelable: true });
      view?.contentDOM.dispatchEvent(event);
      return event;
    };

    press(false);
    expect(run).toHaveBeenCalledTimes(1);

    expect(press(true).defaultPrevented).toBe(true);
    press(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe('UPDATE t SET a = 1');

    // 떼고 새로 누르면 다시 실행한다
    press(false);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
