import { useEffect, useState } from 'react';

import type { MappingDraft } from '../../../lib/mapping-spec';
import { emptyDraft, toDraft } from '../../../lib/mapping-spec';
import type { MappingSpec } from '../../../types/mapping';

/** 초안이 출발한 서버 상태와, 서버와 맞는 초안(clean). spec 은 참조가 아니라 JSON 문자열(내용)로 견준다 — 재조회·저장 응답은 내용이 같아도 객체가 다르다. */
interface DraftBase {
  ontologyId: number | null;
  specKey: string;
  /** 서버와 맞는 초안 — 지금 초안이 이 객체가 아니면 미저장 편집이 있는 것이다 */
  clean: MappingDraft;
  /** 온톨로지 변경으로 편집을 비웠다는 안내를 띄울지. 기준과 함께 옮겨, 옛 기준으로 보낸 저장의 응답이 안내를 지우지 못하게 한다 */
  discarded: boolean;
}

/**
 * 매핑 탭의 편집 초안·미저장 표시·서버 동기화(WD-1792).
 * 저장하지 않은 편집은 밖(AI 채팅 등)에서 매핑이 바뀌어도 버리지 않고 충돌로 알리며,
 * 온톨로지가 바뀌면 옛 온톨로지 기준 편집은 새 온톨로지에 저장할 수 없으므로 비우고 알린다.
 * 데이터셋 하나의 초안만 다룬다 — 다른 데이터셋으로 바뀌면 상세 화면이 탭을 key 로 새로 마운트한다.
 */
export function useMappingDraft({
  ontologyId,
  serverSpec,
  mismatched,
  loading,
  dialogOpen,
  dialogBlocked,
  onReset,
}: {
  ontologyId: number | null;
  /** 지금 온톨로지의 저장 매핑, 없으면 null */
  serverSpec: MappingSpec | null;
  /** 매핑 응답의 온톨로지가 지금 연결과 다름 — 둘 중 하나가 아직 옛 값이다 */
  mismatched: boolean;
  /** 연결·매핑 중 하나라도 첫 조회 중 */
  loading: boolean;
  /** 엔티티·관계 편집 또는 삭제 확인 대화상자가 열림 */
  dialogOpen: boolean;
  /** 열었지만 온톨로지 내용이 없어 화면에 뜨지 못함 — 이 창을 기다리느라 밖에서 온 새 매핑을 미루지 않는다(WD-1792 리뷰 후속) */
  dialogBlocked: boolean;
  /** 초안을 서버 값으로 갈 때, 옛 초안을 가리키는 대화상자 상태를 닫는다 */
  onReset: () => void;
}) {
  const [draft, setDraft] = useState<MappingDraft>(emptyDraft);
  const [base, setBase] = useState<DraftBase | null>(null);
  const specKey = JSON.stringify(serverSpec);
  // 로컬 편집이 서버 저장본과 달라진 상태. 활성화를 막는 근거가 된다.
  // 따로 저장하지 않고 견줘 계산해, 저장 요청 중에 한 편집이 저장 완료와 함께 "저장됨"이 되지 않게 한다.
  const dirty = base !== null && draft !== base.clean;

  /**
   * 서버 값을 받아들인다 — 초안을 서버 저장본으로 갈고 기준을 옮긴다.
   * 옛 초안의 항목을 가리키는 대화상자도 함께 닫는다. 온톨로지를 못 불러와 뜨지 못한 편집 창도 나중에 옛 항목으로 뜨지 않는다.
   */
  const accept = (discarded: boolean) => {
    onReset();
    const next = serverSpec ? toDraft(serverSpec) : emptyDraft();
    setDraft(next);
    setBase({ ontologyId, specKey, clean: next, discarded });
  };

  // 서버 상태와 기준을 견줘 받아들일지 정한다. 위에서부터 처음 맞는 규칙만 적용한다.
  // 연결·매핑 조회가 어느 순서로 도착해도 마지막에는 같은 결과가 된다.
  useEffect(() => {
    if (loading) return;
    if (!base) {
      accept(false);
      return;
    }
    if (base.ontologyId !== ontologyId) {
      // 열려 있던 대화상자의 입력도 사라지므로 미저장 편집과 같이 알린다.
      accept(dirty || dialogOpen || base.discarded);
      return;
    }
    // 연결과 매핑 중 하나가 옛 값이면 견줄 수 없다 — 둘이 맞을 때까지 기다린다.
    if (mismatched || base.specKey === specKey) return;
    // 편집 중이면 그대로 둔다(충돌은 conflict 가 알린다). 대화상자만 열려 있으면 닫힐 때까지 미룬다.
    if (dirty || (dialogOpen && !dialogBlocked)) return;
    accept(base.discarded);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- accept·onReset 은 렌더마다 새 함수다. 실행 조건이 되는 값은 모두 나열했고, serverSpec 은 내용(specKey)으로만 본다
  }, [loading, ontologyId, specKey, mismatched, base, dirty, dialogOpen, dialogBlocked]);

  /** 초안을 갱신하는 유일한 통로. fn 은 새 객체를 돌려줘야 한다 — 그것이 "미저장 변경" 판정의 근거다. */
  const updateDraft = (fn: (prev: MappingDraft) => MappingDraft) => setDraft(fn);

  /**
   * 저장 시작 — 보낼 초안과, 저장이 성공하면 부를 markSaved 를 돌려준다. 성공하면 보낸 초안이 서버와 맞는 초안이 되고,
   * 저장 중에 더 한 편집은 미저장으로 남는다.
   * 응답 전에 초안을 비우거나 갈았으면(밖에서 온 온톨로지 변경, 이 화면의 clear) 보낸 초안은 지금 기준과 상관없으므로 옮기지 않는다.
   * 온톨로지 id 로는 가릴 수 없다 — clear 는 초안만 비우고 기준의 id 는 새 연결을 받아들일 때까지 그대로 둔다.
   */
  const beginSave = () => {
    const sentDraft = draft;
    const cleanAtSend = base?.clean;
    const markSaved = (savedSpec: MappingSpec) =>
      setBase((prev) =>
        prev && prev.clean === cleanAtSend
          ? { ...prev, specKey: JSON.stringify(savedSpec), clean: sentDraft, discarded: false }
          : prev,
      );
    return { sentDraft, markSaved };
  };

  /** 화면에서 직접 온톨로지를 변경 — 안내 없이 비운다. */
  const clear = () => {
    const next = emptyDraft();
    setDraft(next);
    setBase((prev) => prev && { ...prev, clean: next, discarded: false });
  };

  // 충돌은 상태로 저장하지 않고 견줘서 계산한다 — 저장·다시 불러오기 뒤에는 저절로 사라진다.
  // 매핑이 사라진 것은 온톨로지 변경 때뿐이고(삭제 API 없음) 덮어쓸 대상도 없으므로 충돌로 보지 않는다.
  const conflict =
    !mismatched &&
    serverSpec !== null &&
    dirty &&
    base.ontologyId === ontologyId &&
    base.specKey !== specKey;

  return {
    draft,
    dirty,
    updateDraft,
    beginSave,
    clear,
    /** 충돌 배너의 「다시 불러오기」 — 편집을 버리고 서버 값을 받는다 */
    reload: () => accept(false),
    conflict,
    discarded: base?.discarded ?? false,
    dismissDiscarded: () => setBase((prev) => prev && { ...prev, discarded: false }),
  };
}
