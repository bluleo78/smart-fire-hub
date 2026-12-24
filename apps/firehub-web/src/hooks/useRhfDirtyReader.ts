import { useCallback, useEffect, useRef } from 'react';
import type { FieldValues, KeepStateOptions, UseFormReturn } from 'react-hook-form';

import { isSameFormValue } from '../lib/form-equality';

/**
 * useRhfDirtyReader (WD-642, WD-676)
 * - RHF 폼에 미저장 입력이 있는지 「물을 때마다」 판정하는 함수(readIsDirty)를 돌려준다 — useUnsavedChangesGuard 에 그대로 넘긴다.
 * - formState.isDirty 는 setValue 에 shouldDirty 를 빠뜨리면 갱신되지 않아 가드가 조용히 꺼질 수 있다.
 *   대신 현재 값(getValues)을 「저장된 값」 기준선과 직접 비교한다. 비교는 가드가 물을 때(이동 시도·뒤로가기·beforeunload)만 한다.
 * - 기준선은 이 훅이 ref 로 갖는다(WD-676). 첫 값은 마운트 때 폼의 defaultValues 스냅숏이다 — RHF 내부 필드
 *   control._defaultValues 에 기대지 않는다(RHF 를 올리면 사라지거나 바뀔 수 있다).
 *
 * resetToSaved(values): 저장 뒤 폼을 다시 맞출 때는 form.reset 대신 반드시 이것을 부른다. 기준선을 먼저 바꾸고 form.reset 한다 —
 * form.reset 만 부르면 기준선이 옛 값으로 남아 깨끗한 폼을 dirty 로 본다.
 *
 * 두 번째 인자는 form.reset 의 옵션이다 — 쓰던 글을 두고 기준선만 옮길 때 { keepValues: true } 를 준다 (WD-1856).
 *
 * options.project (WD-1580): 비교 전에 현재 값과 기준선 모두에 적용하는 변환. 두 번째 인자 ctx.baseline 은 기준선 투영이면 true, 현재 값이면 false 다
 * (같은 값이어도 기준선과 현재 값을 다르게 바꿔 볼 수 있게). 폼 값 일부(예: 화면에서 바꿀 수 있는 유형)의 변경을
 * 미저장으로 치지 않으려고 그 키를 빼는 데 쓴다. 매번 최신 함수를 ref 로 읽어, 호출부가 렌더마다 새 함수를 넘겨도 readIsDirty 정체성은 유지된다.
 *
 * @param form 판정할 RHF 폼(defaultValues 를 값으로 준 폼 — 비동기 defaultValues 는 지원하지 않는다)
 */
export function useRhfDirtyReader<T extends FieldValues>(
  form: UseFormReturn<T>,
  options?: { project?: (values: T, ctx: { baseline: boolean }) => unknown },
): { readIsDirty: () => boolean; resetToSaved: (values: T, resetOptions?: KeepStateOptions) => void } {
  // 저장된 값 기준선 — 렌더와 무관하게 resetToSaved 즉시 바뀐다(저장 직후 같은 틱에 이동해도 맞게 판정).
  const baselineRef = useRef<T | undefined>(undefined);
  if (baselineRef.current === undefined) {
    baselineRef.current = form.formState.defaultValues as T | undefined;
  }

  // 최신 project 를 ref 로 보관 — 콜백 정체성을 건드리지 않고 항상 현재 함수를 쓴다(WD-1580).
  const projectRef = useRef(options?.project);
  const project = options?.project;
  // 렌더 중 ref 를 쓰지 않도록 커밋 뒤 갱신한다(react-hooks/refs).
  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  const readIsDirty = useCallback(() => {
    // project 가 없으면 값 그대로 비교한다(기존 호출부). 기준선이 없으면(defaultValues 없음) 투영하지 않는다.
    const p = projectRef.current ?? ((v: T) => v);
    const baseline = baselineRef.current;
    return !isSameFormValue(
      p(form.getValues(), { baseline: false }),
      baseline === undefined ? undefined : p(baseline, { baseline: true }),
    );
  }, [form]);

  const resetToSaved = useCallback(
    (values: T, resetOptions?: KeepStateOptions) => {
      // 기준선을 먼저 바꾼다 — reset 이 동기로 구독자를 깨워 판정이 불려도 새 기준을 보게.
      baselineRef.current = values;
      form.reset(values, resetOptions);
    },
    [form],
  );

  return { readIsDirty, resetToSaved };
}
