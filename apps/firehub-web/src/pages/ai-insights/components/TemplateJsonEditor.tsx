import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { type Diagnostic, linter } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { editorFocusRing } from '@/lib/codemirror-focus';
import {
  findSectionsItemLine,
  getTemplateJsonParseError,
  nextAvailableSectionKey,
  SECTION_TYPES,
  type SectionTypeDefinition,
} from '@/lib/template-section-types';

interface TemplateJsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  readonly?: boolean;
  /** JSON 구문·모양 오류와 섹션 Key 형식·중복 오류(WD-1626) 안내 — 있으면 편집기 바로 아래 role=alert 로 보이고 편집기의 aria-describedby 로 잇는다(WD-1540). 저장·탭 전환 토스트와 같은 문구다. */
  errorMessage?: string;
}

/** 인라인 오류 안내 요소 id — 편집 영역(.cm-content)의 aria-describedby 가 가리킨다(WD-1540). */
const JSON_ERROR_ID = 'template-json-error-message';
/** 「섹션 추가」 막힘 토스트의 고정 id — 여러 번 눌러도 한 장만 보이게 바꿔 쓴다(WD-1638 리뷰 후속) */
const INSERT_SECTION_ERROR_TOAST_ID = 'template-insert-section-error';

/**
 * 바깥 value 를 편집기에 되쓰는 트랜잭션 표시(WD-2098) — 사용자 입력이 아니므로 onChange 를 부르지 않는다.
 * lib/codemirror-external-sync 의 replaceDocFromOutside 는 실행 취소 기록을 비워, 왼쪽 편집을 Ctrl/Cmd+Z 로 되돌릴 수 없게 하므로 쓰지 않는다.
 */
const externalSync = Annotation.define<boolean>();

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
          if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalSync))) {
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
        annotations: externalSync.of(true),
      });
    }
  }, [value]);

  const handleInsertSection = (snippet: SectionTypeDefinition['snippet']) => {
    const view = viewRef.current;
    if (!view || readonly) return;

    const doc = view.state.doc.toString();

    // 문서 형태 검사는 저장·탭 전환·편집기 아래 안내와 같은 getTemplateJsonParseError 하나로 한다(WD-1638) —
    // 예전엔 문법 오류를 빈 catch 로 삼키고, 배열 아닌 sections 를 [] 로 갈아끼워 지우고, 최상위 배열을 펼쳐 문서를 망가뜨렸다.
    // 막힌 이유(줄 번호 포함)를 토스트로 알리고 문서는 그대로 둔다.
    // 토스트는 고정 id 로 한 장만 바꿔 쓴다 — 막힌 채 여러 번 눌러도 같은 안내가 쌓이지 않게(WD-1638 리뷰 후속).
    const parseError = getTemplateJsonParseError(doc);
    if (parseError) {
      toast.error(`섹션을 추가할 수 없습니다. ${parseError.message} JSON 을 먼저 고쳐 주세요.`, { id: INSERT_SECTION_ERROR_TOAST_ID });
      return;
    }
    const root = JSON.parse(doc) as { sections?: unknown[] };
    const sections = root.sections ?? [];
    // 객체가 아닌 항목(null·숫자 등)이 있으면 섹션 목록이 망가진 것이다 — 바꾸지 않고 첫 항목의 줄과 함께 알린다(WD-1638).
    const badIndex = sections.findIndex((s: unknown) => typeof s !== 'object' || s === null || Array.isArray(s));
    if (badIndex >= 0) {
      const line = findSectionsItemLine(doc, badIndex);
      toast.error(`섹션을 추가할 수 없습니다. ${line}번째 줄의 sections 항목은 객체({...})여야 합니다. JSON 을 먼저 고쳐 주세요.`, {
        id: INSERT_SECTION_ERROR_TOAST_ID,
      });
      return;
    }

    // 최상위만 보면 그룹 하위의 같은 key 와 겹쳐 저장 시 validateSectionKeys(트리 전체)가
    // 중복으로 막는다 — 트리 전체에서 겹치지 않는 key 를 고른다 (WD-1636).
    const key = nextAvailableSectionKey(snippet.key, sections);

    sections.push({ ...snippet, key });
    const newDoc = JSON.stringify({ ...root, sections }, null, 2);
    onChangeRef.current(newDoc);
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
