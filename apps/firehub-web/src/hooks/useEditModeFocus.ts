import { useEffect, useRef } from 'react';

import { isFocusLost } from '../lib/focus-lost';

/** 값을 고치는 칸 — 숨김·비활성은 건너뛴다. 체크박스·스위치·라디오는 Radix 가 버튼으로 그려 role 로 찾는다 */
const FIELD =
  'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [role="combobox"]:not([disabled]), [contenteditable="true"], button:is([role="checkbox"], [role="switch"], [role="radio"]):not([disabled])';
/** 편집 영역 안에서 포커스할 수 있는 것 — 편집이 버튼으로만 된 화면(대시보드 「차트 추가」)이 있어 버튼도 넣는다 */
const FOCUSABLE = `${FIELD}, button:not([disabled]):not([role="tab"])`;

/**
 * 편집 영역의 첫 포커스 가능한 칸으로 포커스를 옮긴다 — useEditModeFocus 와 같은 대상.
 * 편집 모드가 이미 켜진 채 마운트되거나(목록 토스트 「편집」 이동) 포커스가 토스트 버튼에 있어 훅이 건너뛰는 경우에
 * 호출 쪽이 직접 쓴다 (WD-1026). 옮겼으면 true.
 * @param fieldsOnly 켜면 값을 고치는 칸만 찾는다 — 「더 보기」처럼 편집과 무관한 버튼이 영역에 섞인 화면용(WD-1942)
 */
export function focusFirstEditField(region: HTMLElement | null, fieldsOnly = false): boolean {
  // 숨기기만 한 탭 패널(forceMount)의 칸은 초점을 받지 못하므로 건너뛴다(WD-1942)
  const target = Array.from(region?.querySelectorAll<HTMLElement>(fieldsOnly ? FIELD : FOCUSABLE) ?? []).find(
    (el) => !el.closest('[role="tabpanel"][data-state="inactive"]'),
  );
  if (!target) return false;
  target.focus();
  return true;
}

/**
 * 같은 자리를 보기 ↔ 편집 폼으로 바꾸는 화면의 포커스 이동 (WD-415).
 *
 * 무엇: 「수정」을 누르면 그 버튼이 사라지고 폼이 그려지는데, 포커스를 옮기는 코드가 없어
 *       키보드·스크린리더 사용자의 포커스가 body 로 떨어졌다(다음 Tab 은 페이지 맨 처음부터).
 *       편집으로 바뀌면 편집 영역의 첫 칸으로, 보기로 돌아오면 다시 그려진 「수정」 버튼으로 옮긴다.
 * 왜 조건부인가: 저장이 비동기로 끝나는 사이 사용자가 다른 곳에 포커스를 두었으면 빼앗지 않는다 —
 *       포커스가 body·본문 main(사라진 버튼 자리 — isFocusLost, WD-968)이나 이 화면 영역 안에 있을 때만 옮긴다.
 *
 * @param isEditing 지금 편집 모드인지
 * @param onNoField 주면 값을 고치는 칸만 찾고, 보이는 칸이 없을 때 대신 부른다 — 누른 「수정」이 사라져 잃은 초점을
 *        호출 쪽이 알맞은 자리에 둔다(WD-1942)
 * @returns editButtonRef — 「수정」 버튼, editRegionRef — 편집 폼을 감싼 영역(첫 칸을 여기서 찾는다),
 *          scopeRef — 포커스를 옮겨도 되는 화면 영역(없으면 editRegionRef 로 판단)
 */
export function useEditModeFocus(isEditing: boolean, onNoField?: () => void) {
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const editRegionRef = useRef<HTMLElement>(null);
  const scopeRef = useRef<HTMLElement>(null);
  const prevEditing = useRef(isEditing);

  useEffect(() => {
    if (prevEditing.current === isEditing) return;
    prevEditing.current = isEditing;

    const active = document.activeElement;
    const scope = scopeRef.current ?? editRegionRef.current;
    const focusLost = isFocusLost(active);
    if (!focusLost && !(scope && scope.contains(active))) return;

    if (isEditing) {
      if (!focusFirstEditField(editRegionRef.current, !!onNoField)) onNoField?.();
    } else {
      editButtonRef.current?.focus();
    }
    // onNoField 가 매 렌더 새 함수여도 위 prevEditing 비교가 모드가 바뀐 때만 지나가게 한다
  }, [isEditing, onNoField]);

  return { editButtonRef, editRegionRef, scopeRef };
}
