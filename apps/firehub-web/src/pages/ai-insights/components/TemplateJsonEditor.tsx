import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { type Diagnostic, linter } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { useEffect, useRef } from 'react';

import type { TemplateSection } from '@/api/proactive';
import { Button } from '@/components/ui/button';
import { editorFocusRing } from '@/lib/codemirror-focus';
import { SECTION_TYPES, type SectionTypeDefinition } from '@/lib/template-section-types';

interface TemplateJsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  readonly?: boolean;
  /** JSON 구문·모양 오류와 섹션 Key 형식·중복 오류(WD-1626) 안내 — 있으면 편집기 바로 아래 role=alert 로 보이고 편집기의 aria-describedby 로 잇는다(WD-1540). 저장·탭 전환 토스트와 같은 문구다. */
  errorMessage?: string;
}

/** 인라인 오류 안내 요소 id — 편집 영역(.cm-content)의 aria-describedby 가 가리킨다(WD-1540). */
const JSON_ERROR_ID = 'template-json-error-message';

function jsonLinter() {
  return linter((view) => {
    const diagnostics: Diagnostic[] = [];
    const doc = view.state.doc.toString();
    if (!doc.trim()) return diagnostics;
    try {
      JSON.parse(doc);
    } catch (e) {
      const message = e instanceof SyntaxError ? e.message : 'Invalid JSON';
      const posMatch = message.match(/position (\d+)/);
      const pos = posMatch ? Number(posMatch[1]) : 0;
      diagnostics.push({
        from: Math.min(pos, doc.length),
        to: Math.min(pos + 1, doc.length),
        severity: 'error',
        message,
      });
    }
    return diagnostics;
  });
}

export function TemplateJsonEditor({ value, onChange, readonly = false, errorMessage }: TemplateJsonEditorProps) {
  const showError = !readonly && Boolean(errorMessage);
  const errorDescription = useRef(new Compartment());
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!containerRef.current) return;

    const extensions = [
      json(),
      oneDark,
      lineNumbers(),
      // WD-420: 실제 입력 요소(.cm-content, role=textbox)에 이름이 없어 스크린리더가 「편집 가능한 텍스트」로만 읽는다.
      EditorView.contentAttributes.of({ 'aria-label': readonly ? '양식 JSON (읽기 전용)' : '양식 JSON 편집' }),
      errorDescription.current.of([]),
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      EditorView.theme({
        '&': {
          fontSize: '13px',
          border: '1px solid var(--border)',
          borderRadius: '6px',
        },
        '.cm-scroller': {
          overflow: 'auto',
          minHeight: '200px',
          maxHeight: '500px',
        },
        // WD-1552: oneDark 기본 줄번호 색 #7D8799 는 배경 #282c34 에서 AA(4.5:1) 미달이라 #9da5b4(5.65:1)로 덮어쓴다.
        '.cm-lineNumbers .cm-gutterElement': { color: '#9da5b4' },
      }),
      // WD-1591: 기본 1px 점선 대신 3px --ring 초점 링
      editorFocusRing,
    ];

    if (readonly) {
      extensions.push(EditorView.editable.of(false), EditorState.readOnly.of(true));
    } else {
      extensions.push(
        jsonLinter(),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      );
    }

    const state = EditorState.create({ doc: value, extensions });
    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readonly]);

  // 오류 설명만 바꿔 편집기의 포커스와 커서 위치를 유지한다.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: errorDescription.current.reconfigure(
        showError ? EditorView.contentAttributes.of({ 'aria-describedby': JSON_ERROR_ID }) : [],
      ),
    });
  }, [readonly, showError]);

  // Sync external value changes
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

  const handleInsertSection = (snippet: SectionTypeDefinition['snippet']) => {
    const view = viewRef.current;
    if (!view || readonly) return;

    const doc = view.state.doc.toString();
    try {
      const parsed = JSON.parse(doc);
      const sections = Array.isArray(parsed.sections) ? parsed.sections : [];

      let key = snippet.key;
      let counter = 1;
      while (sections.some((s: TemplateSection) => s.key === key)) {
        key = `${snippet.key}_${counter++}`;
      }

      sections.push({ ...snippet, key });
      const newDoc = JSON.stringify({ ...parsed, sections }, null, 2);
      onChangeRef.current(newDoc);
    } catch {
      // JSON invalid — user should fix before inserting
    }
  };

  return (
    <div className="flex flex-col">
      {!readonly && (
        <div className="flex items-center gap-1.5 p-2 bg-muted border border-b-0 border-border rounded-t-md flex-wrap">
          <span className="text-xs text-muted-foreground mr-1">섹션 추가:</span>
          {SECTION_TYPES.map((st) => (
            <Button
              key={st.type}
              variant="outline"
              size="sm"
              className="px-2 text-xs gap-1"
              onClick={() => handleInsertSection(st.snippet)}
            >
              <st.icon aria-hidden="true" />
              <span>{st.label}</span>
            </Button>
          ))}
        </div>
      )}
      <div ref={containerRef} className={!readonly ? '[&_.cm-editor]:rounded-t-none' : ''} />
      {showError && (
        <p id={JSON_ERROR_ID} role="alert" className="mt-2 text-sm text-destructive">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
