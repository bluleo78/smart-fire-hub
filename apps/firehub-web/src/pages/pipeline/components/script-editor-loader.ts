/**
 * ScriptEditor(CodeMirror) 지연 청크 로더 (WD-1292).
 * 설정 패널의 lazy() 와 편집기 페이지의 한가한 때 미리 받기가 같은 import 를 써서 청크를 한 번만 받는다.
 * 컴포넌트 파일에서 함수를 내보내면 react-refresh 규칙에 걸려 따로 둔다.
 */
export const preloadScriptEditor = () => import('./ScriptEditor');
