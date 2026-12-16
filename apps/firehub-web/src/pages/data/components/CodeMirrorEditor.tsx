import { autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { PostgreSQL,sql } from '@codemirror/lang-sql';
import { searchKeymap } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useEffect,useRef } from 'react';

import { readableOneDark } from '../../../lib/codemirror-contrast';
import { editorFocusRing } from '../../../lib/codemirror-focus';
import { sqlRunShortcut } from '../../../lib/sql-run-shortcut';

interface CodeMirrorEditorProps {
  value: string;
  onChange: (value: string) => void;
  onExecute: () => void;
  columnNames: string[];
}

export function CodeMirrorEditor({ value, onChange, onExecute, columnNames }: CodeMirrorEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onExecuteRef = useRef(onExecute);

  // Keep refs up to date
  onChangeRef.current = onChange;
  onExecuteRef.current = onExecute;

  useEffect(() => {
    if (!containerRef.current) return;

    const schema: Record<string, string[]> = {
      // Provide column names as table completion context
      '': columnNames,
    };

    const state = EditorState.create({
      doc: value,
      extensions: [
        sql({ dialect: PostgreSQL, schema }),
        // WD-1558: oneDark 주석 색 대비 보정 포함
        readableOneDark,
        history(),
        autocompletion(),
        // WD-420: 실제 입력 요소(.cm-content, role=textbox)에 이름이 없어 스크린리더가 「편집 가능한 텍스트」로만 읽는다.
        EditorView.contentAttributes.of({ 'aria-label': '데이터셋 SQL 쿼리 편집' }),
        // 실행 단축키 — 기본 키맵보다 우선해야 Mod-Enter 가 빈 줄 대신 실행된다(WD-87)
        sqlRunShortcut(() => onExecuteRef.current()),
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        EditorView.theme({
          '&': {
            fontSize: '13px',
            border: '1px solid var(--border)',
            borderRadius: '6px',
            cursor: 'text',
          },
          '.cm-editor': {
            minHeight: '150px',
            maxHeight: '300px',
          },
          '.cm-scroller': {
            overflow: 'auto',
            minHeight: '150px',
            maxHeight: '300px',
          },
          '.cm-content': {
            minHeight: '140px',
          },
        }),
        // WD-1591: 기본 1px 점선 대신 3px --ring 초점 링
        editorFocusRing,
      ],
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Only run on mount; value changes are handled externally
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external value changes into the editor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== value) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
      });
    }
  }, [value]);

  return <div ref={containerRef} />;
}
