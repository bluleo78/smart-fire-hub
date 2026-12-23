import { history } from '@codemirror/commands';
import { Annotation, Compartment, type Extension } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';

/**
 * CodeMirror 편집기 문서를 부모의 값(서버 쿼리·선택한 스텝)에 맞추는 공용 도우미 (WD-560, WD-1761)
 *
 * 쓰는 법: 확장 목록에 history() 대신 externallySyncedHistory 를 넣고, 부모 값은 replaceDocFromOutside 로 넣고,
 * updateListener 에서는 isExternalSync(update) 면 onChange 를 부르지 않는다.
 */

/** 부모의 값을 넣은 변경이라는 표시 — 사용자 입력이 아니다 */
const externalSync = Annotation.define<boolean>();

/** 실행 취소 기록 확장의 자리 — 뺐다 다시 넣어 기록을 비운다(CodeMirror 에는 기록을 지우는 명령이 없다) */
const historyCompartment = new Compartment();

/** history() 자리에 넣는 확장 — replaceDocFromOutside 가 기록을 비울 수 있다 */
export const externallySyncedHistory: Extension = historyCompartment.of(history());

/** 줄바꿈을 CodeMirror 문서와 같은 LF 로 맞춘다 — 편집기 내용과 서버·실행 SQL 을 견줄 때 쓴다 */
export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n');

/** 이 갱신이 부모의 값을 넣은 것인가 — 그렇다면 onChange 로 되돌려 보내지 않는다(사용자 편집으로 세면 안 된다) */
export function isExternalSync(update: ViewUpdate): boolean {
  return update.transactions.some((tr) => tr.annotation(externalSync));
}

/**
 * 편집기 문서를 부모의 값으로 통째로 바꾼다 — 이미 같으면 아무것도 하지 않는다.
 * CodeMirror 는 문서의 줄바꿈을 LF 로 두므로 부모 값도 LF 로 맞춰 비교한다 — 안 그러면 CRLF 로 저장된 같은 내용에
 * 재조회 때마다 커서와 실행 취소 기록을 잃는다.
 *
 * 실행 취소 기록도 비운다. 이 변경만 기록에서 빼면 앞선 편집의 기록이 새 문서로 매핑돼, Ctrl/Cmd+Z 때 앞 내용에서 지운 글이
 * 새 내용에 끼어들고 사용자 편집으로 저장된다. 같은 트랜잭션에서 history 를 빼 기록 상태를 버리고 새 history() 로 다시 넣는다.
 * 편집기를 새로 만들지 않으므로 다른 확장·칸막이·초점은 그대로다.
 */
export function replaceDocFromOutside(view: EditorView, next: string): void {
  const current = view.state.doc.toString();
  const normalized = toLf(next);
  if (current === normalized) return;
  view.dispatch({
    changes: { from: 0, to: current.length, insert: normalized },
    annotations: externalSync.of(true),
    effects: historyCompartment.reconfigure([]),
  });
  view.dispatch({ effects: historyCompartment.reconfigure(history()) });
}
