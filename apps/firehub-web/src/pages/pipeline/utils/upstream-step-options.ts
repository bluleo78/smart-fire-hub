import type { SearchableSelectOption } from '@/components/ui/searchable-select';

import { isUnnamedStep, stepDisplayName } from './step-display-name';
import { collectDescendantTempIds } from './step-graph';

/**
 * 스텝 설정 패널 「선행 스텝 추가」의 후보 (WD-1950).
 * 무엇: 자기 자신·이미 선행인 스텝·뒤 스텝(직접·간접으로 이 스텝에 의존)을 뺀 나머지를 편집기 순번 순서로 준다.
 * 왜: 뒤 스텝을 선행으로 이으면 순환이 되고, 이미 선행인 스텝은 다시 이을 것이 없다.
 * 이름 앞에 순번을 붙여 같은 이름의 스텝을 가른다 — value 는 tempId 라 고른 쪽이 그대로 이어진다.
 */
export function upstreamStepOptions(
  steps: ReadonlyArray<{ tempId: string; name: string; dependsOnTempIds: readonly string[] }>,
  tempId: string,
): SearchableSelectOption[] {
  const current = steps.find((s) => s.tempId === tempId);
  if (!current) return [];
  const excluded = collectDescendantTempIds(steps, tempId);
  excluded.add(tempId);
  for (const dep of current.dependsOnTempIds) excluded.add(dep);

  return steps.flatMap((s, index) => {
    if (excluded.has(s.tempId)) return [];
    // 이름 없는 스텝의 표시 이름(「스텝 #n」)에는 이미 순번이 있어 앞에 다시 붙이지 않는다
    const displayName = stepDisplayName(s.name, index);
    return [{ value: s.tempId, label: isUnnamedStep(s.name) ? displayName : `#${index + 1} ${displayName}` }];
  });
}
