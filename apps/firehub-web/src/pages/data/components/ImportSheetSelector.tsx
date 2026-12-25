import { useEffect, useRef } from 'react';

import { FormField } from '../../../components/ui/form-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { isFocusLost } from '../../../lib/focus-lost';
import type { ImportSheetInfo } from '../../../types/dataImport';

interface ImportSheetSelectorProps {
  /** 통합 문서의 모든 시트(문서 순서). CSV 면 null/undefined — 아무것도 그리지 않는다 */
  sheets: ImportSheetInfo[] | null | undefined;
  /** 마지막 미리보기에서 실제로 읽은 시트 */
  sheetName: string | null | undefined;
  /** 미리보기 재요청·검증 중이면 선택을 막는다 */
  disabled: boolean;
  onSheetChange: (sheetName: string) => void;
  /** 마운트 때 켜져 있으면 선택 상자에 초점을 한 번 준다 — 빈 시트로 2단계에 들어온 경우 (WD-1995) */
  focusOnMount?: boolean;
}

/**
 * 엑셀 임포트에서 「어느 시트를 가져오는지」를 보여 주고 바꿀 수 있게 하는 영역 (WD-253).
 * 예전에는 숨김 시트라도 무조건 첫 시트를 읽으면서 화면에는 시트 이름이 전혀 나오지 않았다.
 * - 시트가 2장 이상: 「가져올 시트」 선택 상자(숨김 시트는 「(숨김)」 표시) — 바꾸면 미리보기를 다시 받는다
 * - 시트가 1장: 읽기 전용 안내 한 줄
 * - CSV(시트 정보 없음): 표시하지 않음
 */
export function ImportSheetSelector({ sheets, sheetName, disabled, onSheetChange, focusOnMount = false }: ImportSheetSelectorProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasDisabled = useRef(disabled);
  const pendingMountFocus = useRef(focusOnMount);
  const sheetChanging = useRef(false);

  // 미리보기 재요청 동안 트리거가 비활성화되면 포커스가 body(건너뛰기 뒤면 본문 main — isFocusLost, WD-968)로 빠진다 — 끝나면 트리거로 돌려 놓아
  // 키보드·스크린리더 사용자가 위치를 잃지 않게 한다. (다른 곳으로 포커스를 옮긴 경우는 건드리지 않는다)
  // 시트를 바꿀 때는 닫히는 선택 목록 때문에 대화상자 틀이 포커스를 받으므로 그것도 잃은 것으로 본다. 검증으로 잠겼다 풀릴 때는
  // 틀의 포커스를 끌어오지 않는다 — 아래쪽 검증 결과를 보던 화면이 맨 위로 올라간다 (WD-1995)
  // focusOnMount 의 초점도 여기서 준다 — 미리보기 직후에는 잠깐 비활성으로 뜰 수 있어, 처음으로 활성이 되는 때를 기다린다 (WD-1995)
  useEffect(() => {
    if (!disabled) {
      const trigger = triggerRef.current;
      const onDialogFrame = sheetChanging.current && document.activeElement === trigger?.closest('[role="dialog"]');
      if (onDialogFrame || pendingMountFocus.current || (wasDisabled.current && isFocusLost())) {
        // 틀의 포커스는 기다리는 동안 빈 곳을 눌러서 온 것일 수도 있어, 아래로 내린 화면은 그대로 둔다
        trigger?.focus({ preventScroll: onDialogFrame });
      }
      pendingMountFocus.current = false;
      sheetChanging.current = false;
    }
    wasDisabled.current = disabled;
  }, [disabled]);

  const handleSheetChange = (name: string) => {
    sheetChanging.current = true;
    onSheetChange(name);
  };

  if (!sheets || sheets.length === 0) return null;

  if (sheets.length === 1) {
    return <p className="text-xs text-muted-foreground">가져올 시트: {sheets[0].name}</p>;
  }

  return (
    // 라벨(htmlFor)이 트리거(button)의 이름이 된다 — 선택값만 읽히지 않도록(#331 과 같은 원칙)
    <FormField label="가져올 시트" htmlFor="import-sheet-select">
      <Select value={sheetName ?? undefined} onValueChange={handleSheetChange} disabled={disabled}>
        <SelectTrigger ref={triggerRef} id="import-sheet-select" className="w-full sm:w-64">
          <SelectValue placeholder="시트를 선택하세요" />
        </SelectTrigger>
        <SelectContent>
          {sheets.map((sheet) => (
            <SelectItem key={sheet.name} value={sheet.name}>
              {sheet.hidden ? `${sheet.name} (숨김)` : sheet.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}
