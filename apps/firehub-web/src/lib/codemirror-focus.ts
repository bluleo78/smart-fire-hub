import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * CodeMirror 편집기 초점 링 확장 (WD-1591)
 *
 * CodeMirror 기본 초점 표시는 1px 점선(#212121)인데, 어두운 편집기 배경(#282C34) 위에서
 * 대비가 1.15:1 이라 사실상 보이지 않는다. 디자인 가이드의 초점 링(3px --ring 원색)으로 바꾼다.
 * 선택자 `&.cm-focused` 는 CodeMirror 가 초점 유무에 맞춰 붙이고 떼므로 별도 상태 관리가 필요 없다.
 * EditorView.theme 는 baseTheme 보다 우선하므로 !important 가 필요 없다.
 *
 * 편집기 자체에 테두리(border)가 있는 편집기에 쓴다.
 */
export const editorFocusRing: Extension = EditorView.theme({
  '&.cm-focused': {
    outline: 'none',
    borderColor: 'var(--ring)',
    boxShadow: '0 0 0 3px var(--ring)',
  },
});

/**
 * 기본 점선만 지우는 확장 (WD-1591)
 *
 * 테두리·overflow-hidden 을 가진 래퍼 안에 편집기가 들어 있어, 편집기 쪽 box-shadow 는 잘린다.
 * 이런 편집기는 이 확장으로 점선만 없애고, 링은 래퍼의 focus-within 스타일로 그린다.
 */
export const editorFocusOutlineReset: Extension = EditorView.theme({
  '&.cm-focused': { outline: 'none' },
});
